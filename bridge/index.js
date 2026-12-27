"use strict";

var text = require("./text.js");
var byteLength = text.byteLength;
var clip = text.clip;
var split = text.split;
var reply = text.reply;

var PLUGIN = "8081dca7-3226-4f34-aeb2-bd1acfa70ff1";

var current = null;

function str(value) {
  return value === undefined || value === null ? "" : String(value);
}

function isCurrent(req) {
  return current === req;
}

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function sendOnce(packet) {
  return new Promise(function (resolve, reject) {
    try {
      Pebble.sendAppMessage(
        packet,
        function () {
          resolve(packet);
        },
        function (error) {
          reject(error);
        }
      );
    } catch (error) {
      reject(error);
    }
  });
}

function send(packet) {
  function attempt(remaining) {
    return sendOnce(packet).catch(function (error) {
      if (remaining <= 0) throw error;
      return delay(300).then(function () {
        return attempt(remaining - 1);
      });
    });
  }
  return attempt(2);
}

function invokeError(message, code, maybeSent) {
  var error = new Error(message);
  error.code = code;
  error.maybeSent = maybeSent;
  return error;
}

function delivers(action) {
  return action === "start_chat" || action === "send_message";
}

// The message reached Paseo. If the watch can't be told, it must not offer a plain resend.
function sendAccepted(req, packet) {
  return sendFor(req, packet).catch(function () {
    throw invokeError("Sent, but the watch lost the connection. Check Paseo.", "", true);
  });
}

function resultError(action, result) {
  var code =
    result && result.code !== undefined && result.code !== null
      ? String(result.code)
      : "";
  var raw =
    result && result.message !== undefined && result.message !== null
      ? String(result.message)
      : "";
  var maybeSent = false;
  if (raw.indexOf("MAYBE_SENT: ") === 0) {
    maybeSent = true;
    raw = raw.slice("MAYBE_SENT: ".length);
  }
  var message = raw;
  if (code === "TIMEOUT" && delivers(action)) {
    maybeSent = true;
    message = "No answer from Paseo. Check there before sending again.";
  } else if (code === "PERMISSION_DENIED") {
    message = "Allow Paseo chat to connect, in the Pebble app on your phone.";
  } else if (!message) {
    message = "Something went wrong. Check the Pebble app.";
  }
  return invokeError(message, code, maybeSent);
}

async function invoke(action, args, timeoutMs) {
  if (typeof Pebble.invokeAction !== "function") {
    throw invokeError("Update the Pebble app on your phone.", "", false);
  }
  var result;
  try {
    result = await Pebble.invokeAction({
      plugin: PLUGIN,
      action: action,
      args: args,
      timeoutMs: timeoutMs
    });
  } catch (caught) {
    throw invokeError("Something went wrong. Check the Pebble app.", "", delivers(action));
  }
  if (result && result.ok) {
    return JSON.parse(result.text);
  }
  throw resultError(action, result);
}

function sendFor(req, packet) {
  if (!isCurrent(req)) return Promise.resolve(false);
  return send(packet).then(function () {
    return isCurrent(req);
  });
}

function errorMessage(error) {
  if (error && typeof error.message === "string" && error.message) {
    return error.message;
  }
  if (typeof error === "string" && error) return error;
  return "Something went wrong. Check the Pebble app.";
}

function reportError(req, error) {
  if (!isCurrent(req)) return Promise.resolve();
  var packet = {
    Op: 15,
    Req: req,
    Text: clip(errorMessage(error), 200),
    Flag: error && error.maybeSent ? 1 : 0
  };
  return send(packet).catch(function () {});
}

function stateFlag(state) {
  if (state === "working") return 1;
  if (state === "approval") return 2;
  if (state === "error") return 3;
  return 0;
}

function age(iso, now) {
  if (now === undefined) now = Date.now();
  var t;
  if (typeof iso === "number") {
    t = iso;
  } else if (typeof iso === "string" && iso !== "") {
    t = Date.parse(iso);
  } else {
    return "";
  }
  if (isNaN(t)) return "";
  var diff = now - t;
  if (diff < 60000) return "now";
  var minutes = Math.floor(diff / 60000);
  if (minutes < 60) return minutes + "m";
  var hours = Math.floor(diff / 3600000);
  if (hours < 24) return hours + "h";
  var days = Math.floor(diff / 86400000);
  if (days < 14) return days + "d";
  var weeks = Math.floor(days / 7);
  return weeks + "w";
}

async function waitReplyWithRetry(req, chatId) {
  var retries = 0;
  while (true) {
    try {
      return await invoke("wait_reply", { chat_id: chatId }, 55000);
    } catch (error) {
      if (!isCurrent(req)) throw error;
      var code = error && error.code;
      if (code === "AUTH_REQUIRED" || code === "PERMISSION_DENIED") {
        throw error;
      }
      if (retries >= 2) throw error;
      retries += 1;
      await delay(2000);
      if (!isCurrent(req)) throw error;
    }
  }
}

async function follow(req, chatId, opening) {
  var rounds = 0;
  var workingSent = false;
  var first = true;
  while (true) {
    var result = await waitReplyWithRetry(req, chatId);
    if (!isCurrent(req)) return;
    if (first && opening) {
      var opened = await sendFor(req, {
        Op: 10,
        Req: req,
        Id: chatId,
        Title: "" // the watch keeps the name it has from the list
      });
      if (!opened) return;
    }
    first = false;
    var state = result && result.state;
    if (state === "working") {
      if (!workingSent) {
        var working = await sendFor(req, { Op: 12, Req: req, Flag: 1 });
        if (!working) return;
        workingSent = true;
      }
      rounds += 1;
      if (rounds >= 60) {
        var late = await sendFor(req, {
          Op: 15,
          Req: req,
          Text: clip("Still working. Open the chat later to see the reply.", 200),
          Flag: 0
        });
        if (!late) return;
        return;
      }
      await delay(1000);
      if (!isCurrent(req)) return;
      continue;
    }
    var flag = 0;
    var fallback = "(No text in the reply.)";
    if (state === "approval") {
      flag = 2;
      fallback = "Paseo is waiting for your approval.";
    } else if (state === "error") {
      flag = 3;
      fallback = "The agent stopped with an error.";
    }
    var body = reply(str(result && result.text));
    if (body === "") body = fallback;
    var parts = split(body, 400);
    for (var i = 0; i < parts.length; i += 1) {
      var partSent = await sendFor(req, {
        Op: 11,
        Req: req,
        Index: i,
        Total: parts.length,
        Text: parts[i]
      });
      if (!partSent) return;
    }
    await sendFor(req, { Op: 12, Req: req, Flag: flag });
    return;
  }
}

async function handleAsk(req, payload) {
  var result = await invoke("start_chat", { message: str(payload.Text) }, 55000);
  if (!isCurrent(req)) return;
  var chatId = str(result && result.id);
  var title = str(result && result.title);
  var accepted = await sendAccepted(req, {
    Op: 10,
    Req: req,
    Id: chatId,
    Title: clip(title, 63)
  });
  if (!accepted) return;
  await follow(req, chatId, false);
}

async function handleSend(req, payload) {
  var watchId = str(payload.Id);
  var result = await invoke(
    "send_message",
    { chat_id: watchId, message: str(payload.Text) },
    55000
  );
  if (!isCurrent(req)) return;
  var chatId = result && result.id !== undefined && result.id !== null ? str(result.id) : "";
  if (chatId === "") chatId = watchId;
  var accepted = await sendAccepted(req, { Op: 10, Req: req, Id: chatId, Title: "" });
  if (!accepted) return;
  await follow(req, chatId, false);
}

function handleOpen(req, payload) {
  return follow(req, str(payload.Id), true);
}

async function handleList(req) {
  var result = await invoke("list_chats", {}, 30000);
  if (!isCurrent(req)) return;
  var rawChats = result && Array.isArray(result.chats) ? result.chats : [];
  var items = [];
  for (var i = 0; i < rawChats.length; i += 1) {
    var chat = rawChats[i] || {};
    var id = str(chat.id);
    if (byteLength(id) > 63) continue;
    var place = str(chat.place);
    var when = age(chat.updatedAt);
    var sub = place && when ? place + " · " + when : place || when;
    items.push({
      Id: id,
      Title: clip(str(chat.title), 63),
      Sub: clip(sub, 47),
      Flag: stateFlag(chat.state)
    });
  }
  var total = items.length;
  if (total === 0) {
    await sendFor(req, { Op: 13, Req: req, Index: 0, Total: 0 });
    return;
  }
  for (var index = 0; index < total; index += 1) {
    var item = items[index];
    var continued = await sendFor(req, {
      Op: 13,
      Req: req,
      Index: index,
      Total: total,
      Id: item.Id,
      Title: item.Title,
      Sub: item.Sub,
      Flag: item.Flag
    });
    if (!continued) return;
  }
}

async function handleArchive(req, payload) {
  var watchId = str(payload.Id);
  var result = await invoke("archive_chat", { chat_id: watchId }, 30000);
  if (!isCurrent(req)) return;
  var id = result && result.id !== undefined && result.id !== null ? str(result.id) : "";
  if (id === "") id = watchId;
  await sendFor(req, { Op: 14, Req: req, Id: id });
}

function runOp(op, req, payload) {
  if (!isCurrent(req)) return Promise.resolve();
  if (op === 1) return handleAsk(req, payload);
  if (op === 2) return handleSend(req, payload);
  if (op === 3) return handleList(req);
  if (op === 4) return handleOpen(req, payload);
  if (op === 5) return handleArchive(req, payload);
  return Promise.resolve();
}

function handleEvent(event) {
  var payload = event && event.payload;
  if (!payload) return Promise.resolve();
  var req = payload.Req;
  var op = payload.Op;
  if (!Number.isInteger(req)) return Promise.resolve();
  if (!Number.isInteger(op) || op < 1 || op > 6) return Promise.resolve();
  current = req;
  if (op === 6) return Promise.resolve();
  return runOp(op, req, payload).catch(function (error) {
    return reportError(req, error);
  });
}

Pebble.addEventListener("ready", function () {
  send({ Op: 16, Req: 0 }).catch(function () {});
});

Pebble.addEventListener("appmessage", function (event) {
  try {
    var work = handleEvent(event);
    if (work && typeof work.then === "function") {
      work.catch(function () {});
    }
  } catch (caught) {
    // The handler must never surface an error to the watch runtime.
  }
});
