import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const indexUrl = new URL("../src/pkjs/index.js", import.meta.url);
const indexPath = fileURLToPath(indexUrl);
const loadText = createRequire(indexUrl);
const text = loadText("./text.js");

const PLUGIN = "8081dca7-3226-4f34-aeb2-bd1acfa70ff1";

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate, turns = 2000) {
  for (let i = 0; i < turns; i += 1) {
    if (predicate()) return;
    await tick();
  }
  throw new Error("waitFor timed out");
}

async function drain(turns = 20) {
  for (let i = 0; i < turns; i += 1) await tick();
}

function ok(data) {
  return { ok: true, text: JSON.stringify(data) };
}

function fail(code, message) {
  return { ok: false, code, message };
}

function loadIndex(options = {}) {
  const listeners = {};
  const sent = [];
  const calls = [];
  const invokes = [];
  const delays = [];
  const badPackets = [];
  let inflight = 0;
  let concurrent = false;
  let attempts = 0;

  const pebble = {
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    sendAppMessage(packet, onSuccess, onFailure) {
      const attempt = attempts;
      attempts += 1;
      for (const key of Object.keys(packet)) {
        if (packet[key] === undefined || packet[key] === null) badPackets.push(JSON.parse(JSON.stringify(packet)));
      }
      const copy = JSON.parse(JSON.stringify(packet));
      calls.push(copy);
      if (inflight > 0) concurrent = true;
      inflight += 1;
      const shouldFail = options.failSend ? !!options.failSend(copy, attempt) : false;
      setImmediate(() => {
        inflight -= 1;
        if (shouldFail) {
          if (typeof onFailure === "function") onFailure(new Error("send failed"));
        } else {
          sent.push(JSON.parse(JSON.stringify(packet)));
          if (typeof onSuccess === "function") onSuccess();
        }
      });
    }
  };

  if (!options.noInvokeAction) {
    pebble.invokeAction = function (call) {
      const recorded = {
        plugin: call.plugin,
        action: call.action,
        args: call.args === undefined ? undefined : JSON.parse(JSON.stringify(call.args)),
        timeoutMs: call.timeoutMs
      };
      invokes.push(recorded);
      if (!options.invoke) return Promise.resolve(ok({}));
      return options.invoke(recorded, invokes.length - 1);
    };
  }

  const vmRequire = createRequire(indexUrl);
  function fakeRequire(id) {
    if (id === "./text.js" || id === "./text") return vmRequire("./text.js");
    throw new Error("Unexpected require: " + id);
  }

  function fakeSetTimeout(fn, ms) {
    delays.push(ms);
    return setImmediate(fn);
  }

  const context = vm.createContext({
    Pebble: pebble,
    require: fakeRequire,
    setTimeout: fakeSetTimeout,
    console
  });
  vm.runInContext(fs.readFileSync(indexPath, "utf8"), context, { filename: indexPath });

  function dispatch(type, event) {
    for (const fn of listeners[type] || []) fn(event);
  }

  return {
    pebble,
    listeners,
    sent,
    calls,
    invokes,
    delays,
    badPackets,
    get concurrent() {
      return concurrent;
    },
    ready() {
      dispatch("ready", {});
    },
    appmessage(payload) {
      dispatch("appmessage", { payload });
    },
    dispatch,
    clean() {
      assert.deepEqual(badPackets, []);
      assert.equal(concurrent, false);
    }
  };
}

test("text.byteLength counts UTF-8 bytes from code points", () => {
  assert.equal(text.byteLength(""), 0);
  assert.equal(text.byteLength("abc"), 3);
  assert.equal(text.byteLength("é"), 2);
  assert.equal(text.byteLength("€"), 3);
  assert.equal(text.byteLength("😀"), 4);
  assert.equal(text.byteLength("aé😀€"), 10);
  assert.equal(text.byteLength("\0"), 1);
});

test("text.clip keeps the longest prefix within the byte limit and never splits a code point", () => {
  assert.equal(text.clip("abcdef", 3), "abc");
  assert.equal(text.clip("abcdef", 0), "");
  assert.equal(text.clip("abc", 10), "abc");
  assert.equal(text.clip("éé", 3), "é");
  assert.equal(text.clip("éé", 4), "éé");
  assert.equal(text.clip("aé😀b", 4), "aé");
  assert.equal(text.clip("aé😀b", 6), "aé");
  assert.equal(text.clip("aé😀b", 7), "aé😀");
  assert.equal(text.clip("aé😀b", 8), "aé😀b");
  assert.equal(text.clip("aé😀b", 10), "aé😀b");
  assert.equal(text.clip("😀😀", 3), "");
  assert.equal(text.clip("😀😀", 4), "😀");
  assert.equal(text.clip("😀😀", 8), "😀😀");
});

test("text.split cuts by bytes without splitting code points and prefers breaks in the second half", () => {
  assert.deepEqual(text.split("", 10), [""]);
  assert.deepEqual(text.split("abc", 10), ["abc"]);
  assert.deepEqual(text.split("abcdef", 2), ["ab", "cd", "ef"]);
  assert.deepEqual(text.split("hello world", 8), ["hello ", "world"]);
  assert.deepEqual(text.split("hello\nworld", 8), ["hello\n", "world"]);
  assert.deepEqual(text.split("abcd efgh", 6), ["abcd ", "efgh"]);
  assert.deepEqual(text.split("a b c d", 4), ["a b ", "c d"]);
  assert.deepEqual(text.split("aé😀b", 4), ["aé", "😀", "b"]);
  assert.deepEqual(text.split("😀😀😀", 4), ["😀", "😀", "😀"]);

  const sample = "éé😀 hello world\n" + "x".repeat(30) + " 😀 accents é";
  for (const limit of [4, 7, 12]) {
    const parts = text.split(sample, limit);
    assert.equal(parts.join(""), sample);
    for (const part of parts) {
      assert.ok(text.byteLength(part) <= limit);
      assert.equal(part.includes("\uFFFD"), false);
    }
  }
});

test("text.plain cleans markdown for a small screen and preserves snake_case and lone stars", () => {
  const input =
    "\0# Title\n## Sub title\n\nA **bold** __strong__ `code` and snake_case, 2 * 3 stays.\n\n- one\n* two\n  + nested\n\n![alt](http://x/y.png) and [label](http://x)\n\n\n\nEnd";
  assert.equal(
    text.plain(input),
    "Title\nSub title\n\nA bold strong code and snake_case, 2 * 3 stays.\n\n• one\n• two\n  • nested\n\nalt and label\n\nEnd"
  );
  assert.equal(text.plain("keep snake_case_name and * star and __bold__"), "keep snake_case_name and * star and bold");
  assert.equal(text.plain("   \n\n  trim me  \n\n"), "trim me");
});

test("text.plain handles code fences and tables", () => {
  const input = [
    "| Name | Value |",
    "| --- | ---: |",
    "| alpha | **beta** |",
    "| gamma | delta |",
    "",
    "```js",
    "const snake_case = 1;",
    "```",
    "",
    "Done"
  ].join("\n");
  assert.equal(
    text.plain(input),
    "Name · Value\nalpha · beta\ngamma · delta\n\nconst snake_case = 1;\n\nDone"
  );
  assert.equal(text.plain("| :--- | ---: |\n| a | b |"), "a · b");
});

test("text.reply clips long plain text with the More in Paseo suffix", () => {
  assert.equal(text.reply("**hi**"), "hi");
  const suffix = "\n\n… More in Paseo.";
  const long = "a".repeat(4100);
  const clipped = text.reply(long);
  assert.ok(text.byteLength(clipped) <= 4000);
  assert.equal(clipped, "a".repeat(3980) + suffix);
  assert.equal(text.byteLength(clipped), 4000);

  const emoji = "a" + "😀".repeat(1100);
  const clippedEmoji = text.reply(emoji);
  assert.ok(text.byteLength(clippedEmoji) <= 4000);
  assert.equal(clippedEmoji, "a" + "😀".repeat(994) + suffix);
  assert.equal(clippedEmoji.includes("\uFFFD"), false);
});

test("index sends READY on ready", async () => {
  const h = loadIndex();
  h.ready();
  await waitFor(() => h.sent.length === 1);
  assert.deepEqual(h.sent, [{ Op: 16, Req: 0 }]);
  h.clean();
});

test("index ignores malformed appmessage payloads", async () => {
  const h = loadIndex();
  h.dispatch("appmessage", {});
  h.appmessage(null);
  h.appmessage({ Op: 1, Req: "1", Text: "x" });
  h.appmessage({ Op: 1, Req: 1.5, Text: "x" });
  h.appmessage({ Op: 7, Req: 1 });
  h.appmessage({ Op: 0, Req: 1 });
  h.appmessage({ Op: 1.5, Req: 1 });
  await drain(10);
  assert.equal(h.invokes.length, 0);
  assert.equal(h.sent.length, 0);
  assert.equal(h.calls.length, 0);
  h.clean();
});

test("Op 1 ASK invokes start_chat, sends CHAT, REPLY parts and STATE in order", async () => {
  const longTitle = "T".repeat(80);
  const longReply = "**" + "a".repeat(410) + "**";
  const h = loadIndex({
    invoke: (call) => {
      if (call.action === "start_chat") return ok({ id: "chat-1", title: longTitle });
      if (call.action === "wait_reply") {
        return ok({ id: "chat-1", title: "ignored", state: "done", text: longReply });
      }
      throw new Error("unexpected action " + call.action);
    }
  });
  h.appmessage({ Op: 1, Req: 1, Text: "hello" });
  await waitFor(() => h.sent.length === 4);
  assert.deepEqual(h.invokes, [
    { plugin: PLUGIN, action: "start_chat", args: { message: "hello" }, timeoutMs: 55000 },
    { plugin: PLUGIN, action: "wait_reply", args: { chat_id: "chat-1" }, timeoutMs: 55000 }
  ]);
  assert.deepEqual(h.sent, [
    { Op: 10, Req: 1, Id: "chat-1", Title: "T".repeat(63) },
    { Op: 11, Req: 1, Index: 0, Total: 2, Text: "a".repeat(400) },
    { Op: 11, Req: 1, Index: 1, Total: 2, Text: "a".repeat(10) },
    { Op: 12, Req: 1, Flag: 0 }
  ]);
  assert.deepEqual(h.delays, []);
  h.clean();
});

test("Op 2 SEND invokes send_message, sends CHAT with empty title and follows the returned id", async () => {
  const h = loadIndex({
    invoke: (call) => {
      if (call.action === "send_message") return ok({ id: "chat-2" });
      if (call.action === "wait_reply") {
        return ok({ id: "chat-2", title: "ignored", state: "done", text: "" });
      }
      throw new Error("unexpected action " + call.action);
    }
  });
  h.appmessage({ Op: 2, Req: 2, Id: "watch-id-2", Text: "hi there" });
  await waitFor(() => h.sent.length === 3);
  assert.deepEqual(h.invokes, [
    {
      plugin: PLUGIN,
      action: "send_message",
      args: { chat_id: "watch-id-2", message: "hi there" },
      timeoutMs: 55000
    },
    { plugin: PLUGIN, action: "wait_reply", args: { chat_id: "chat-2" }, timeoutMs: 55000 }
  ]);
  assert.deepEqual(h.sent, [
    { Op: 10, Req: 2, Id: "chat-2", Title: "" },
    { Op: 11, Req: 2, Index: 0, Total: 1, Text: "(No text in the reply.)" },
    { Op: 12, Req: 2, Flag: 0 }
  ]);
  h.clean();
});

test("Op 4 OPEN waits first and sends CHAT with the title from the first result", async () => {
  const h = loadIndex({
    invoke: () => ok({ id: "chat-4", title: "Opened title", state: "approval", text: "" })
  });
  h.appmessage({ Op: 4, Req: 4, Id: "chat-4" });
  await waitFor(() => h.sent.length === 3);
  assert.deepEqual(h.invokes, [
    { plugin: PLUGIN, action: "wait_reply", args: { chat_id: "chat-4" }, timeoutMs: 55000 }
  ]);
  assert.deepEqual(h.sent, [
    { Op: 10, Req: 4, Id: "chat-4", Title: "Opened title" },
    { Op: 11, Req: 4, Index: 0, Total: 1, Text: "Paseo is waiting for your approval." },
    { Op: 12, Req: 4, Flag: 2 }
  ]);
  h.clean();
});

test("reply states map to flags and empty-text fallbacks", async () => {
  const cases = [
    ["done", "", "(No text in the reply.)", 0],
    ["approval", "", "Paseo is waiting for your approval.", 2],
    ["error", "", "The agent stopped with an error.", 3],
    ["approval", "Need **ok**", "Need ok", 2]
  ];
  for (const [state, input, expectedText, flag] of cases) {
    const h = loadIndex({
      invoke: () => ok({ id: "c", title: "C", state, text: input })
    });
    h.appmessage({ Op: 4, Req: 9, Id: "c" });
    await waitFor(() => h.sent.length === 3);
    assert.deepEqual(h.sent, [
      { Op: 10, Req: 9, Id: "c", Title: "C" },
      { Op: 11, Req: 9, Index: 0, Total: 1, Text: expectedText },
      { Op: 12, Req: 9, Flag: flag }
    ]);
    h.clean();
  }
});

test("Op 5 ARCHIVE invokes archive_chat and sends DONE", async () => {
  const h = loadIndex({
    invoke: () => ok({ id: "chat-5" })
  });
  h.appmessage({ Op: 5, Req: 5, Id: "chat-5" });
  await waitFor(() => h.sent.length === 1);
  assert.deepEqual(h.invokes, [
    { plugin: PLUGIN, action: "archive_chat", args: { chat_id: "chat-5" }, timeoutMs: 30000 }
  ]);
  assert.deepEqual(h.sent, [{ Op: 14, Req: 5, Id: "chat-5" }]);
  h.clean();
});

test("Op 3 LIST sends ITEM packets with clipped fields, flags, ages and skipped long ids", async () => {
  const now = Date.now();
  const isoAgo = (ms) => new Date(now - ms).toISOString();
  const longId = "x".repeat(64);
  const accentedLongId = "é".repeat(32);
  const id63 = "é".repeat(31) + "a";
  const chats = [
    { id: "c1", title: "T".repeat(80), place: "Kitchen", updatedAt: isoAgo(5 * 60000 + 5000), state: "working" },
    { id: "c2", title: "Second", place: "", updatedAt: isoAgo(3 * 3600000 + 5000), state: "approval" },
    { id: longId, title: "Too long", place: "Skip", updatedAt: isoAgo(1000), state: "idle" },
    { id: accentedLongId, title: "Too long too", place: "Skip", updatedAt: isoAgo(1000), state: "idle" },
    { id: id63, title: "Ok", place: "P".repeat(60), updatedAt: "not-a-date", state: "idle" },
    { id: "c5", title: "New", place: "", updatedAt: isoAgo(20000), state: "error" },
    { id: "c6", title: "Two days", place: "Garden", updatedAt: isoAgo(2 * 86400000 + 10000), state: "idle" },
    { id: "c7", title: "Weeks", place: "Home", updatedAt: isoAgo(28 * 86400000 + 10000), state: "idle" },
    { id: "c8", title: "Two weeks", place: "Den", updatedAt: isoAgo(14 * 86400000 + 10000), state: "working" },
    { id: "c9", title: "Thirteen days", place: "", updatedAt: isoAgo(13 * 86400000 + 10000), state: "idle" }
  ];
  const h = loadIndex({
    invoke: () => ok({ chats })
  });
  h.appmessage({ Op: 3, Req: 3 });
  await waitFor(() => h.sent.length === 8);
  assert.deepEqual(h.invokes, [
    { plugin: PLUGIN, action: "list_chats", args: {}, timeoutMs: 30000 }
  ]);
  assert.deepEqual(h.sent, [
    { Op: 13, Req: 3, Index: 0, Total: 8, Id: "c1", Title: "T".repeat(63), Sub: "Kitchen · 5m", Flag: 1 },
    { Op: 13, Req: 3, Index: 1, Total: 8, Id: "c2", Title: "Second", Sub: "3h", Flag: 2 },
    { Op: 13, Req: 3, Index: 2, Total: 8, Id: id63, Title: "Ok", Sub: "P".repeat(47), Flag: 0 },
    { Op: 13, Req: 3, Index: 3, Total: 8, Id: "c5", Title: "New", Sub: "now", Flag: 3 },
    { Op: 13, Req: 3, Index: 4, Total: 8, Id: "c6", Title: "Two days", Sub: "Garden · 2d", Flag: 0 },
    { Op: 13, Req: 3, Index: 5, Total: 8, Id: "c7", Title: "Weeks", Sub: "Home · 4w", Flag: 0 },
    { Op: 13, Req: 3, Index: 6, Total: 8, Id: "c8", Title: "Two weeks", Sub: "Den · 2w", Flag: 1 },
    { Op: 13, Req: 3, Index: 7, Total: 8, Id: "c9", Title: "Thirteen days", Sub: "13d", Flag: 0 }
  ]);
  h.clean();
});

test("Op 3 LIST sends one empty ITEM for an empty list or only skipped ids", async () => {
  for (const chats of [[], [{ id: "x".repeat(64), title: "Skip", place: "", updatedAt: "", state: "idle" }]]) {
    const h = loadIndex({
      invoke: () => ok({ chats })
    });
    h.appmessage({ Op: 3, Req: 7 });
    await waitFor(() => h.sent.length === 1);
    assert.deepEqual(h.sent, [{ Op: 13, Req: 7, Index: 0, Total: 0 }]);
    h.clean();
  }
});

test("working then done sends STATE working once, waits 1000 ms and sends STATE done", async () => {
  let calls = 0;
  const h = loadIndex({
    invoke: () => {
      calls += 1;
      if (calls <= 2) return ok({ id: "c", title: "Work", state: "working", text: "" });
      return ok({ id: "c", title: "Work", state: "done", text: "Finished" });
    }
  });
  h.appmessage({ Op: 4, Req: 1, Id: "c" });
  await waitFor(() => h.sent.length === 4);
  assert.equal(h.invokes.length, 3);
  for (const call of h.invokes) {
    assert.deepEqual(call, { plugin: PLUGIN, action: "wait_reply", args: { chat_id: "c" }, timeoutMs: 55000 });
  }
  assert.deepEqual(h.sent, [
    { Op: 10, Req: 1, Id: "c", Title: "Work" },
    { Op: 12, Req: 1, Flag: 1 },
    { Op: 11, Req: 1, Index: 0, Total: 1, Text: "Finished" },
    { Op: 12, Req: 1, Flag: 0 }
  ]);
  assert.deepEqual(h.delays, [1000, 1000]);
  h.clean();
});

test("follow stops after 60 working rounds with the still working error", async () => {
  const h = loadIndex({
    invoke: () => ok({ id: "c60", title: "Busy", state: "working", text: "" })
  });
  h.appmessage({ Op: 4, Req: 60, Id: "c60" });
  await waitFor(() => h.sent.length === 3, 1000);
  assert.equal(h.invokes.length, 60);
  for (const call of h.invokes) {
    assert.deepEqual(call, { plugin: PLUGIN, action: "wait_reply", args: { chat_id: "c60" }, timeoutMs: 55000 });
  }
  assert.deepEqual(h.sent, [
    { Op: 10, Req: 60, Id: "c60", Title: "Busy" },
    { Op: 12, Req: 60, Flag: 1 },
    { Op: 15, Req: 60, Text: "Still working. Open the chat later to see the reply.", Flag: 0 }
  ]);
  assert.equal(h.delays.length, 59);
  assert.ok(h.delays.every((ms) => ms === 1000));
  await drain(10);
  assert.equal(h.sent.length, 3);
  assert.equal(h.invokes.length, 60);
  h.clean();
});

test("a newer Req cancels older work without interrupting an in-flight start_chat", async () => {
  let releaseStart;
  const h = loadIndex({
    invoke: (call) => {
      if (call.action === "start_chat") {
        return new Promise((resolve) => {
          releaseStart = resolve;
        });
      }
      if (call.action === "list_chats") {
        return ok({
          chats: [{ id: "new", title: "New", place: "", updatedAt: new Date().toISOString(), state: "idle" }]
        });
      }
      throw new Error("unexpected action " + call.action);
    }
  });
  h.appmessage({ Op: 1, Req: 1, Text: "old" });
  await waitFor(() => h.invokes.length === 1);
  assert.equal(releaseStart !== undefined, true);
  h.appmessage({ Op: 3, Req: 2 });
  await waitFor(() => h.sent.length === 1);
  assert.deepEqual(h.sent, [
    { Op: 13, Req: 2, Index: 0, Total: 1, Id: "new", Title: "New", Sub: "now", Flag: 0 }
  ]);
  assert.equal(h.invokes.filter((call) => call.action === "start_chat").length, 1);
  releaseStart(ok({ id: "old-chat", title: "Old chat" }));
  await drain(20);
  assert.equal(h.invokes.some((call) => call.action === "wait_reply"), false);
  assert.equal(h.invokes.filter((call) => call.action === "start_chat").length, 1);
  assert.equal(h.sent.length, 1);
  h.clean();
});

test("CANCEL (Op 6) stops older work silently and sends nothing", async () => {
  let releaseWait;
  const h = loadIndex({
    invoke: () =>
      new Promise((resolve) => {
        releaseWait = resolve;
      })
  });
  h.appmessage({ Op: 4, Req: 1, Id: "chat-cancel" });
  await waitFor(() => h.invokes.length === 1);
  h.appmessage({ Op: 6, Req: 2 });
  releaseWait(ok({ id: "chat-cancel", title: "Should not show", state: "done", text: "secret" }));
  await drain(20);
  assert.equal(h.invokes.length, 1);
  assert.equal(h.sent.length, 0);
  assert.equal(h.calls.length, 0);
  h.clean();
});

test("MAYBE_SENT error sets Flag 1, strips the prefix and calls start_chat once", async () => {
  const h = loadIndex({
    invoke: () => fail("UNKNOWN", "MAYBE_SENT: The message may have been sent.")
  });
  h.appmessage({ Op: 1, Req: 1, Text: "hello" });
  await waitFor(() => h.sent.length === 1);
  assert.equal(h.invokes.filter((call) => call.action === "start_chat").length, 1);
  assert.deepEqual(h.invokes[0], {
    plugin: PLUGIN,
    action: "start_chat",
    args: { message: "hello" },
    timeoutMs: 55000
  });
  assert.deepEqual(h.sent, [
    { Op: 15, Req: 1, Text: "The message may have been sent.", Flag: 1 }
  ]);
  assert.deepEqual(h.delays, []);
  h.clean();
});

test("TIMEOUT on start_chat sets Flag 1 with the Paseo check message and calls start_chat once", async () => {
  const h = loadIndex({
    invoke: () => fail("TIMEOUT", "")
  });
  h.appmessage({ Op: 1, Req: 2, Text: "hello" });
  await waitFor(() => h.sent.length === 1);
  assert.equal(h.invokes.filter((call) => call.action === "start_chat").length, 1);
  assert.deepEqual(h.sent, [
    {
      Op: 15,
      Req: 2,
      Text: "No answer from Paseo. Check there before sending again.",
      Flag: 1
    }
  ]);
  assert.deepEqual(h.delays, []);
  h.clean();
});

test("invoke errors use the specified user messages", async () => {
  {
    const h = loadIndex({ invoke: () => fail("PERMISSION_DENIED", "ignored") });
    h.appmessage({ Op: 1, Req: 1, Text: "x" });
    await waitFor(() => h.sent.length === 1);
    assert.deepEqual(h.sent, [
      {
        Op: 15,
        Req: 1,
        Text: "Allow Paseo chat to connect, in the Pebble app on your phone.",
        Flag: 0
      }
    ]);
    assert.equal(h.invokes.length, 1);
    h.clean();
  }
  {
    const h = loadIndex({ invoke: () => fail("UNKNOWN", "") });
    h.appmessage({ Op: 1, Req: 1, Text: "x" });
    await waitFor(() => h.sent.length === 1);
    assert.deepEqual(h.sent, [
      { Op: 15, Req: 1, Text: "Something went wrong. Check the Pebble app.", Flag: 0 }
    ]);
    h.clean();
  }
  {
    const h = loadIndex({ noInvokeAction: true });
    h.appmessage({ Op: 1, Req: 1, Text: "x" });
    await waitFor(() => h.sent.length === 1);
    assert.deepEqual(h.sent, [
      { Op: 15, Req: 1, Text: "Update the Pebble app on your phone.", Flag: 0 }
    ]);
    assert.equal(h.invokes.length, 0);
    h.clean();
  }
});

test("a failed wait_reply is retried after 2000 ms", async () => {
  let calls = 0;
  const h = loadIndex({
    invoke: () => {
      calls += 1;
      if (calls === 1) return fail("UNKNOWN", "Temporary failure");
      return ok({ id: "c", title: "After retry", state: "done", text: "Recovered" });
    }
  });
  h.appmessage({ Op: 4, Req: 1, Id: "c" });
  await waitFor(() => h.sent.length === 3);
  assert.equal(h.invokes.length, 2);
  assert.deepEqual(h.delays, [2000]);
  assert.deepEqual(h.sent, [
    { Op: 10, Req: 1, Id: "c", Title: "After retry" },
    { Op: 11, Req: 1, Index: 0, Total: 1, Text: "Recovered" },
    { Op: 12, Req: 1, Flag: 0 }
  ]);
  h.clean();
});

test("wait_reply gives up after two retries and reports the error", async () => {
  const h = loadIndex({
    invoke: () => fail("UNKNOWN", "Still down")
  });
  h.appmessage({ Op: 4, Req: 1, Id: "c" });
  await waitFor(() => h.sent.length === 1);
  assert.equal(h.invokes.length, 3);
  assert.deepEqual(h.delays, [2000, 2000]);
  assert.deepEqual(h.sent, [{ Op: 15, Req: 1, Text: "Still down", Flag: 0 }]);
  h.clean();
});

test("AUTH_REQUIRED and PERMISSION_DENIED wait_reply errors are not retried", async () => {
  {
    const h = loadIndex({ invoke: () => fail("AUTH_REQUIRED", "Pair again.") });
    h.appmessage({ Op: 4, Req: 1, Id: "c" });
    await waitFor(() => h.sent.length === 1);
    assert.equal(h.invokes.length, 1);
    assert.deepEqual(h.delays, []);
    assert.deepEqual(h.sent, [{ Op: 15, Req: 1, Text: "Pair again.", Flag: 0 }]);
    h.clean();
  }
  {
    const h = loadIndex({ invoke: () => fail("PERMISSION_DENIED", "ignored") });
    h.appmessage({ Op: 4, Req: 2, Id: "c" });
    await waitFor(() => h.sent.length === 1);
    assert.equal(h.invokes.length, 1);
    assert.deepEqual(h.delays, []);
    assert.deepEqual(h.sent, [
      {
        Op: 15,
        Req: 2,
        Text: "Allow Paseo chat to connect, in the Pebble app on your phone.",
        Flag: 0
      }
    ]);
    h.clean();
  }
});

test("sendAppMessage retries the same packet up to 2 times with 300 ms between attempts", async () => {
  let failuresLeft = 2;
  const h = loadIndex({
    failSend: () => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        return true;
      }
      return false;
    },
    invoke: () =>
      ok({
        chats: [{ id: "c1", title: "One", place: "Lab", updatedAt: new Date().toISOString(), state: "idle" }]
      })
  });
  h.appmessage({ Op: 3, Req: 1 });
  await waitFor(() => h.sent.length === 1);
  const packet = { Op: 13, Req: 1, Index: 0, Total: 1, Id: "c1", Title: "One", Sub: "Lab · now", Flag: 0 };
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.calls, [packet, packet, packet]);
  assert.deepEqual(h.sent, [packet]);
  assert.deepEqual(h.delays, [300, 300]);
  h.clean();
});

test("when send itself fails there is no unhandled rejection and packets stay sequential", async () => {
  let unhandled = null;
  const onUnhandled = (reason) => {
    unhandled = reason;
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const h = loadIndex({
      failSend: () => true,
      invoke: () => ok({ chats: [] })
    });
    h.appmessage({ Op: 3, Req: 1 });
    await drain(40);
    assert.equal(unhandled, null);
    assert.equal(h.sent.length, 0);
    assert.equal(h.calls.length, 6);
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual(h.calls[i], { Op: 13, Req: 1, Index: 0, Total: 0 });
      assert.deepEqual(h.calls[i + 3], { Op: 15, Req: 1, Text: "send failed", Flag: 0 });
    }
    assert.deepEqual(h.delays, [300, 300, 300, 300]);
    h.clean();
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
  }
});

test("a chat that started but could not be shown is reported as possibly sent", async () => {
  const h = loadIndex({
    invoke: () => Promise.resolve(ok({ id: "c1", title: "T" })),
    failSend: (packet) => packet.Op === 10,
  });
  h.appmessage({ Op: 1, Req: 1, Text: "hi" });
  await waitFor(() => h.sent.some((packet) => packet.Op === 15));
  assert.equal(h.sent.find((packet) => packet.Op === 15).Flag, 1);
  assert.equal(h.invokes.length, 1);
});
