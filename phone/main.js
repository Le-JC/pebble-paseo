// Phone plugin entry: watch actions and settings page messages.
import { PaseoError, parseOffer, randomId } from "./relay.js";
import {
  archiveChat,
  listChats,
  overview,
  sendMessage,
  startChat,
  waitReply,
} from "./paseo.js";
import { clear, load, save } from "./settings.js";

const AUTH_MESSAGE = "Pair with Paseo in the app settings on your phone.";
const MAYBE_SENT_MESSAGE =
  "MAYBE_SENT: The connection dropped. Check Paseo before sending again.";

function readMessage(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "" || text.length > 4000) return null;
  return text;
}

function readChatId(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function errorCode(error) {
  if (error && error.code === "AUTH") return "AUTH_REQUIRED";
  if (error && error.code === "SETUP") return "INVALID_ARGS";
  return "UNKNOWN";
}

Pebble.registerActionHandler(async (request, respond) => {
  let answered = false;
  const ok = (text) => {
    if (answered) return;
    answered = true;
    respond.ok({ text });
  };
  const fail = (code, message) => {
    if (answered) return;
    answered = true;
    respond.error(code, message);
  };

  const action = request?.action;
  const rawArgs = request?.args;
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  let run;

  switch (action) {
    case "start_chat": {
      const message = readMessage(args.message);
      if (message === null) return fail("INVALID_ARGS", "Say something first.");
      run = (config) => startChat(config, message);
      break;
    }
    case "send_message": {
      const message = readMessage(args.message);
      if (message === null) return fail("INVALID_ARGS", "Say something first.");
      const chatId = readChatId(args.chat_id);
      if (chatId === null) {
        return fail("INVALID_ARGS", "This chat is not available.");
      }
      run = (config) => sendMessage(config, chatId, message);
      break;
    }
    case "wait_reply": {
      const chatId = readChatId(args.chat_id);
      if (chatId === null) {
        return fail("INVALID_ARGS", "This chat is not available.");
      }
      run = (config) => waitReply(config, chatId);
      break;
    }
    case "list_chats": {
      run = (config) => listChats(config);
      break;
    }
    case "archive_chat": {
      const chatId = readChatId(args.chat_id);
      if (chatId === null) {
        return fail("INVALID_ARGS", "This chat is not available.");
      }
      run = (config) => archiveChat(config, chatId);
      break;
    }
    default:
      return fail("INVALID_ARGS", "Unknown action.");
  }

  let config;
  try {
    config = await load();
  } catch {
    return fail("UNKNOWN", "Something went wrong.");
  }
  if (!config) return fail("AUTH_REQUIRED", AUTH_MESSAGE);

  try {
    const result = await run(config);
    ok(JSON.stringify(result));
  } catch (error) {
    const code = errorCode(error);
    if (error && error.sent === true) {
      fail(code, MAYBE_SENT_MESSAGE);
    } else if (error instanceof PaseoError) {
      fail(code, error.message);
    } else {
      fail("UNKNOWN", "Something went wrong.");
    }
  }
});

function baseStatus(config) {
  return {
    paired: true,
    hostname: config.hostname || "",
    hasPassword: Boolean(config.password),
    directory: config.directory || "",
    profileId: config.profileId || "",
  };
}

function statusFromResult(config, result) {
  const directories = Array.isArray(result.directories)
    ? result.directories.map((entry) => ({ ...entry }))
    : [];
  const directory = config.directory || "";
  if (directory && !directories.some((entry) => entry.path === directory)) {
    directories.push({ path: directory, label: directory });
  }
  const profiles = Array.isArray(result.profiles)
    ? result.profiles.map((profile) => ({ ...profile }))
    : [];
  return {
    ...baseStatus(config),
    hostname: result.hostname || "",
    directories,
    profiles,
  };
}

function problemStatus(config, message) {
  return {
    ...baseStatus(config),
    directories: [],
    profiles: [],
    problem: message,
  };
}

async function statusOf(config) {
  if (!config) return { paired: false };
  let result;
  try {
    result = await overview(config);
  } catch (error) {
    if (error instanceof PaseoError) {
      return problemStatus(config, error.message);
    }
    throw error;
  }
  const hostname = result.hostname || "";
  let current = config;
  if (hostname !== (config.hostname || "")) {
    current = { ...config, hostname };
    await save(current);
  }
  return statusFromResult(current, result);
}

async function connectAndSave(config) {
  let result;
  try {
    result = await overview(config);
  } catch (error) {
    if (error instanceof PaseoError) return { error: error.message };
    throw error;
  }
  const hostname = result.hostname || "";
  const saved = { ...config, hostname };
  await save(saved);
  return statusFromResult(saved, result);
}

async function pairWithLink(link, password) {
  let offer;
  try {
    offer = parseOffer(link);
  } catch (error) {
    if (error instanceof PaseoError) return { error: error.message };
    throw error;
  }
  const previous = await load();
  const sameServer = Boolean(previous && previous.serverId === offer.serverId);
  const config = {
    serverId: offer.serverId,
    daemonPublicKeyB64: offer.daemonPublicKeyB64,
    ...(offer.routeId ? { routeId: offer.routeId } : {}),
    clientId: sameServer ? previous.clientId : "pebble-" + randomId(),
    password:
      sameServer && !password ? previous.password || "" : password || "",
    hostname: sameServer ? previous.hostname || "" : "",
    directory: sameServer ? previous.directory || "" : "",
    profileId: sameServer ? previous.profileId || "" : "",
  };
  return connectAndSave(config);
}

async function pairPassword(password) {
  const previous = await load();
  if (!previous) return { error: "Paste your Paseo pairing link." };
  return connectAndSave({ ...previous, password: password || "" });
}

function normalizeDirectory(value) {
  const trimmed = value.trim();
  if (trimmed === "") return "";
  if (!trimmed.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(trimmed)) return null;
  if (/^\/+$/.test(trimmed)) return "/";
  if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) return trimmed.slice(0, 2) + trimmed[2];
  return trimmed.replace(/[\\/]+$/, "");
}

async function saveDefaults(message) {
  const config = await load();
  if (!config) return { error: "Pair with Paseo first." };
  if (typeof message.directory !== "string") {
    return { error: "Enter a full directory path." };
  }
  const directory = normalizeDirectory(message.directory);
  if (directory === null) return { error: "Enter a full directory path." };
  if (typeof message.profileId !== "string") {
    return { error: "Choose a profile." };
  }
  const profileId = message.profileId;
  await save({ ...config, directory, profileId });
  return { paired: true, saved: true, directory, profileId };
}

async function handleConfig(message) {
  const type = message?.type;
  if (type === "status") return statusOf(await load());
  if (type === "pair") {
    const link = typeof message.link === "string" ? message.link.trim() : "";
    const password = message.password || "";
    if (link === "") return pairPassword(password);
    return pairWithLink(link, password);
  }
  if (type === "save") return saveDefaults(message);
  if (type === "forget") {
    await clear();
    return { paired: false };
  }
  return { error: "Unknown request." };
}

Pebble.registerConfigHandler(async (message, respond) => {
  let answered = false;
  const reply = (value) => {
    if (answered) return;
    answered = true;
    respond(value);
  };
  try {
    reply(await handleConfig(message));
  } catch {
    reply({ error: "Something went wrong." });
  }
});
