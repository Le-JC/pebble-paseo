import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { fakePaseo } from "./fake-paseo.mjs";

const entry = fileURLToPath(new URL("../phone/main.js", import.meta.url));
const noTimers = fileURLToPath(new URL("../phone/no-timers.js", import.meta.url));

const built = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  target: "es2020",
  define: { self: "globalThis" },
  inject: [noTimers],
  write: false,
});
const bundle = built.outputFiles[0].text;

const SETTINGS_KEY = "paseo-chat.settings";
const AUTH_MESSAGE = "Pair with Paseo in the app settings on your phone.";
const MAYBE_SENT = "MAYBE_SENT: The connection dropped. Check Paseo before sending again.";

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function createPlugin(options = {}) {
  const storage = new Map();
  if (options.settings !== undefined) {
    storage.set(
      SETTINGS_KEY,
      typeof options.settings === "string"
        ? options.settings
        : JSON.stringify(options.settings),
    );
  }
  const logs = [];
  const socketHolder = { current: null };
  let actionHandler;
  let configHandler;

  const fakeConsole = {
    log: (...args) => logs.push(args),
    warn: (...args) => logs.push(args),
    error: (...args) => logs.push(args),
    info: (...args) => logs.push(args),
    debug: (...args) => logs.push(args),
  };

  function WebSocket(...args) {
    if (!socketHolder.current) throw new Error("No WebSocket server");
    return new socketHolder.current(...args);
  }

  const sandbox = {
    Pebble: {
      secureStorage: {
        getItem: async (key) => {
          if (options.getItemError) throw new Error("storage failure");
          return storage.has(key) ? storage.get(key) : null;
        },
        setItem: async (key, value) => {
          if (options.setItemError) throw new Error("storage failure");
          storage.set(key, String(value));
        },
        removeItem: async (key) => {
          storage.delete(key);
        },
      },
      registerActionHandler(handler) {
        actionHandler = handler;
      },
      registerConfigHandler(handler) {
        configHandler = handler;
      },
    },
    WebSocket,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    console: fakeConsole,
    queueMicrotask,
    URL,
    ArrayBuffer,
    Uint8Array,
    DataView,
    Array,
    Error,
    JSON,
    Promise,
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(bundle, context, { filename: "plugin.js" });
  assert.equal(typeof actionHandler, "function");
  assert.equal(typeof configHandler, "function");

  return {
    storage,
    logs,
    context,
    useServer(server) {
      socketHolder.current = server.WebSocket;
      return server;
    },
    async action(request) {
      const calls = [];
      await actionHandler(request, {
        ok: (payload) => {
          calls.push({
            ok: true,
            text: payload && typeof payload.text === "string" ? payload.text : undefined,
            raw: clone(payload),
          });
        },
        error: (code, message) => {
          calls.push({ ok: false, code, message });
        },
      });
      await Promise.resolve();
      assert.equal(calls.length, 1, "action reply called once");
      return calls[0];
    },
    async config(message) {
      const replies = [];
      await configHandler(message, (reply) => {
        replies.push(clone(reply));
      });
      await Promise.resolve();
      assert.equal(replies.length, 1, "config reply called once");
      return replies[0];
    },
    stored() {
      const raw = storage.get(SETTINGS_KEY);
      return raw === undefined ? null : JSON.parse(raw);
    },
  };
}

function actionResult(reply) {
  assert.equal(reply.ok, true, reply.message);
  return JSON.parse(reply.text);
}

function actionError(reply, code, message) {
  assert.equal(reply.ok, false);
  assert.equal(reply.code, code);
  if (message !== undefined) assert.equal(reply.message, message);
}

function agent(overrides = {}) {
  return {
    id: "a1",
    provider: "codex",
    cwd: "/home/me/repo",
    model: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    lastUserMessageAt: null,
    status: "idle",
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    pendingPermissions: [],
    persistence: null,
    title: "Chat",
    currentModeId: null,
    availableModes: [],
    ...overrides,
  };
}

function workspace(overrides = {}) {
  return {
    id: "w1",
    projectId: null,
    projectDisplayName: "Repo",
    projectRootPath: "/work/repo",
    workspaceDirectory: "/work/repo",
    projectKind: "git",
    workspaceKind: "directory",
    name: "repo",
    status: "done",
    activityAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const daemonConfig = (profiles) => ({
  type: "get_daemon_config_response",
  payload: {
    config: {
      mcp: { injectIntoAgents: false },
      ...(profiles === undefined ? {} : { agentProfiles: profiles }),
    },
  },
});

const workspaces = (entries, nextCursor = null) => ({
  type: "fetch_workspaces_response",
  payload: {
    entries,
    pageInfo: {
      nextCursor,
      prevCursor: null,
      hasMore: Boolean(nextCursor),
      totalCount: entries.length,
    },
  },
});

const agentsReply = (list) => ({
  type: "fetch_agents_response",
  payload: {
    entries: list.map((item) => ({ agent: item, project: null })),
    pageInfo: {
      nextCursor: null,
      prevCursor: null,
      hasMore: false,
      totalCount: list.length,
    },
  },
});

const agentCreateReply = (agentValue, error = null) => ({
  type: "agent.create.response",
  payload: { agent: agentValue, error },
});

const workspaceCreateReply = (workspaceValue, error = null) => ({
  type: "workspace.create.response",
  payload: { workspace: workspaceValue, setupTerminalId: null, error },
});

const sendReply = (agentId, accepted, error = null) => ({
  type: "send_agent_message_response",
  payload: { agentId, accepted, error },
});

const waitFinishReply = (status, { final = null, error = null, lastMessage = null } = {}) => ({
  type: "wait_for_finish_response",
  payload: { status, final, error, lastMessage },
});

const archiveReply = (agentId) => ({
  type: "agent_archived",
  payload: { agentId, archivedAt: "2026-01-05T00:00:00Z" },
});

const PROFILES = [{ id: "p1", name: "Reviewer", provider: "codex", model: "gpt-5" }];

function overviewHandlers(extra = {}) {
  return {
    get_daemon_config_request: () => daemonConfig(PROFILES),
    fetch_workspaces_request: () =>
      workspaces([
        workspace({
          id: "w1",
          workspaceDirectory: "/work/repo",
          projectRootPath: "/work/repo",
          projectDisplayName: "Repo",
        }),
      ]),
    ...extra,
  };
}

function savedSettings(server, extra = {}) {
  return {
    ...server.config,
    password: server.config.password ?? "",
    hostname: "test-host",
    directory: "/work/repo",
    profileId: "p1",
    ...extra,
  };
}

function assertNoSecrets(reply, secrets, logs = []) {
  const text = `${JSON.stringify(reply)}\n${JSON.stringify(logs)}`;
  for (const secret of secrets) {
    if (!secret) continue;
    assert.equal(text.includes(secret), false, `reply or log contains ${secret}`);
  }
}

test("plugin bundle runs with only the allowed globals and no timers", () => {
  const plugin = createPlugin();
  const globals = vm.runInContext(
    `[
      typeof setTimeout,
      typeof setInterval,
      typeof clearInterval,
      typeof process,
      typeof Buffer,
      typeof window,
      typeof document
    ]`,
    plugin.context,
  );
  assert.deepEqual([...globals], [
    "undefined",
    "undefined",
    "undefined",
    "undefined",
    "undefined",
    "undefined",
    "undefined",
  ]);
});

test("start_chat starts a chat with the trimmed message", async () => {
  const server = fakePaseo({
    handlers: overviewHandlers({
      "agent.create.request": () => agentCreateReply(agent({ id: "a_new", title: "New work" })),
    }),
  });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  const reply = await plugin.action({
    action: "start_chat",
    args: { message: "  hello there  " },
  });
  assert.deepEqual(actionResult(reply), { id: "a_new", title: "New work" });
  const create = server.requests.find((request) => request.type === "agent.create.request");
  assert.equal(create.initialPrompt, "hello there");
  assert.equal(server.state.error, undefined);
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("send_message sends the trimmed message and returns the chat id", async () => {
  const server = fakePaseo({
    handlers: {
      send_agent_message_request: (request) => sendReply(request.agentId, true),
    },
  });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  const reply = await plugin.action({
    action: "send_message",
    args: { chat_id: "a1", message: "  hi  " },
  });
  assert.deepEqual(actionResult(reply), { id: "a1" });
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].agentId, "a1");
  assert.equal(server.requests[0].text, "hi");
  assert.equal(server.state.error, undefined);
  assert.equal(server.state.closed, 1);
});

test("wait_reply returns the chat state and text", async () => {
  const server = fakePaseo({
    handlers: {
      wait_for_finish_request: () =>
        waitFinishReply("idle", {
          final: agent({ title: "My chat" }),
          lastMessage: "Finished",
        }),
    },
  });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  const reply = await plugin.action({
    action: "wait_reply",
    args: { chat_id: "a1" },
  });
  assert.deepEqual(actionResult(reply), {
    id: "a1",
    title: "My chat",
    state: "done",
    text: "Finished",
  });
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].timeoutMs, 40000);
  assert.equal(server.state.error, undefined);
});

test("list_chats returns the active chats", async () => {
  const server = fakePaseo({
    handlers: {
      fetch_agents_request: () =>
        agentsReply([
          agent({ id: "a1", title: "Chat A", updatedAt: "2026-01-02T00:00:00Z" }),
        ]),
    },
  });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  const reply = await plugin.action({ action: "list_chats", args: {} });
  const result = actionResult(reply);
  assert.equal(result.chats.length, 1);
  assert.equal(result.chats[0].id, "a1");
  assert.equal(result.chats[0].title, "Chat A");
  assert.equal(server.state.error, undefined);
  assert.equal(server.state.closed, 1);
});

test("archive_chat archives the chat", async () => {
  const server = fakePaseo({
    handlers: {
      archive_agent_request: (request) => archiveReply(request.agentId),
    },
  });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  const reply = await plugin.action({
    action: "archive_chat",
    args: { chat_id: "a1" },
  });
  assert.deepEqual(actionResult(reply), { id: "a1" });
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].type, "archive_agent_request");
  assert.equal(server.requests[0].agentId, "a1");
  assert.equal(server.state.error, undefined);
});

test("action validation runs before settings and without a connection", async () => {
  const server = fakePaseo({ handlers: overviewHandlers() });
  const plugin = createPlugin();
  plugin.useServer(server);

  const cases = [
    [{ action: "nope", args: {} }, "Unknown action."],
    [{ action: "start_chat", args: {} }, "Say something first."],
    [{ action: "start_chat", args: { message: "   " } }, "Say something first."],
    [{ action: "start_chat", args: { message: 42 } }, "Say something first."],
    [{ action: "start_chat", args: { message: "a".repeat(4001) } }, "Say something first."],
    [{ action: "send_message", args: { chat_id: "a1", message: "" } }, "Say something first."],
    [{ action: "send_message", args: { message: "hi" } }, "This chat is not available."],
    [{ action: "send_message", args: { chat_id: "", message: "hi" } }, "This chat is not available."],
    [{ action: "send_message", args: { chat_id: 42, message: "hi" } }, "This chat is not available."],
    [{ action: "wait_reply", args: {} }, "This chat is not available."],
    [{ action: "archive_chat", args: { chat_id: "" } }, "This chat is not available."],
  ];
  for (const [request, message] of cases) {
    const reply = await plugin.action(request);
    actionError(reply, "INVALID_ARGS", message);
  }

  const start = await plugin.action({ action: "start_chat", args: { message: "hi" } });
  actionError(start, "AUTH_REQUIRED", AUTH_MESSAGE);
  const list = await plugin.action({ action: "list_chats", args: {} });
  actionError(list, "AUTH_REQUIRED", AUTH_MESSAGE);

  assert.equal(server.state.connections, 0);
});

test("action maps AUTH, SETUP, RPC and unexpected errors", async () => {
  // AUTH -> AUTH_REQUIRED
  {
    const server = fakePaseo({ password: "right", handlers: overviewHandlers() });
    const plugin = createPlugin({
      settings: savedSettings(server, { password: "wrong" }),
    });
    plugin.useServer(server);
    const reply = await plugin.action({ action: "list_chats", args: {} });
    actionError(reply, "AUTH_REQUIRED", "The Paseo password is missing or wrong.");
  }

  // SETUP -> INVALID_ARGS
  {
    const server = fakePaseo({ handlers: overviewHandlers() });
    const plugin = createPlugin({
      settings: savedSettings(server, { directory: "" }),
    });
    plugin.useServer(server);
    const reply = await plugin.action({ action: "start_chat", args: { message: "hi" } });
    actionError(
      reply,
      "INVALID_ARGS",
      "Choose a default directory in the app settings on your phone.",
    );
    assert.equal(server.state.connections, 0);
  }

  // RPC -> UNKNOWN with the PaseoError message
  {
    const server = fakePaseo({
      handlers: {
        send_agent_message_request: () => sendReply("a1", false, "No such chat."),
      },
    });
    const plugin = createPlugin({ settings: savedSettings(server) });
    plugin.useServer(server);
    const reply = await plugin.action({
      action: "send_message",
      args: { chat_id: "a1", message: "hi" },
    });
    actionError(reply, "UNKNOWN", "No such chat.");
  }

  // Unexpected error -> UNKNOWN with a generic sentence
  {
    const plugin = createPlugin({ getItemError: true });
    const reply = await plugin.action({ action: "list_chats", args: {} });
    actionError(reply, "UNKNOWN", "Something went wrong.");
  }
});

test("start_chat reports MAYBE_SENT when the connection drops after agent.create", async () => {
  const server = fakePaseo({
    handlers: overviewHandlers({
      "agent.create.request": () => "drop",
    }),
  });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  const reply = await plugin.action({
    action: "start_chat",
    args: { message: "hello" },
  });
  actionError(reply, "UNKNOWN", MAYBE_SENT);
  assert.equal(server.state.error, undefined);
});

test("starting a chat creates a workspace when none matches", async () => {
  const server = fakePaseo({
    handlers: overviewHandlers({
      fetch_workspaces_request: () => workspaces([]),
      "workspace.create.request": () =>
        workspaceCreateReply(workspace({ id: "w_created" })),
      "agent.create.request": () => agentCreateReply(agent({ id: "a1", title: "Chat" })),
    }),
  });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  const reply = await plugin.action({
    action: "start_chat",
    args: { message: "start" },
  });
  assert.deepEqual(actionResult(reply), { id: "a1", title: "Chat" });
  assert.ok(server.requests.some((request) => request.type === "workspace.create.request"));
});

test("pair with a first link saves settings and replies with status in one connection", async () => {
  const server = fakePaseo({
    password: "secret",
    handlers: overviewHandlers(),
  });
  const plugin = createPlugin();
  plugin.useServer(server);
  const reply = await plugin.config({
    type: "pair",
    link: `  ${server.link}  `,
    password: "secret",
  });
  assert.deepEqual(reply, {
    paired: true,
    hostname: "test-host",
    hasPassword: true,
    directory: "",
    profileId: "",
    directories: [{ path: "/work/repo", label: "Repo" }],
    profiles: [{ id: "p1", name: "Reviewer", detail: "codex · gpt-5" }],
  });
  const stored = plugin.stored();
  assert.equal(stored.serverId, server.config.serverId);
  assert.equal(stored.daemonPublicKeyB64, server.config.daemonPublicKeyB64);
  assert.match(stored.clientId, /^pebble-[0-9a-f]{32}$/);
  assert.equal(stored.password, "secret");
  assert.equal(stored.hostname, "test-host");
  assert.equal(stored.directory, "");
  assert.equal(stored.profileId, "");
  assert.deepEqual(Object.keys(stored).sort(), [
    "clientId",
    "daemonPublicKeyB64",
    "directory",
    "hostname",
    "password",
    "profileId",
    "serverId",
  ]);
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
  assert.deepEqual(
    server.requests.map((request) => request.type),
    ["get_daemon_config_request", "fetch_workspaces_request"],
  );
  assertNoSecrets(
    reply,
    [
      server.config.daemonPublicKeyB64,
      server.config.clientId,
      stored.clientId,
      "secret",
      server.link,
      server.config.serverId,
    ],
    plugin.logs,
  );
});

test("pair on the same server keeps client id, defaults and the saved password", async () => {
  const server = fakePaseo({
    password: "old-password",
    handlers: overviewHandlers(),
  });
  const plugin = createPlugin();
  plugin.useServer(server);
  const first = await plugin.config({
    type: "pair",
    link: server.link,
    password: "old-password",
  });
  assert.equal(first.paired, true);
  const clientId = plugin.stored().clientId;

  const saved = await plugin.config({
    type: "save",
    directory: "/work/repo///",
    profileId: "p1",
  });
  assert.deepEqual(saved, {
    paired: true,
    saved: true,
    directory: "/work/repo",
    profileId: "p1",
  });

  const again = await plugin.config({
    type: "pair",
    link: server.link,
    password: "",
  });
  assert.equal(again.paired, true);
  assert.equal(again.hasPassword, true);
  assert.equal(again.directory, "/work/repo");
  assert.equal(again.profileId, "p1");
  assert.equal(again.problem, undefined);
  assert.deepEqual(again.directories, [{ path: "/work/repo", label: "Repo" }]);
  const stored = plugin.stored();
  assert.equal(stored.clientId, clientId);
  assert.equal(stored.directory, "/work/repo");
  assert.equal(stored.profileId, "p1");
  assert.equal(stored.password, "old-password");
  assert.equal(server.state.connections, 2);
});

test("pair on a different server resets defaults and generates a new client id", async () => {
  const oldConfig = {
    serverId: "srv_old",
    daemonPublicKeyB64: "old-key-material",
    routeId: "old-route",
    clientId: "old-client-id",
    password: "old-password",
    hostname: "old-host",
    directory: "/old/dir",
    profileId: "old-profile",
  };
  const server = fakePaseo({
    serverId: "srv_new",
    password: "new-password",
    handlers: overviewHandlers(),
  });
  const plugin = createPlugin({ settings: oldConfig });
  plugin.useServer(server);
  const reply = await plugin.config({
    type: "pair",
    link: server.link,
    password: "new-password",
  });
  assert.equal(reply.paired, true);
  assert.equal(reply.hostname, "test-host");
  assert.equal(reply.hasPassword, true);
  assert.equal(reply.directory, "");
  assert.equal(reply.profileId, "");
  assert.deepEqual(reply.directories, [{ path: "/work/repo", label: "Repo" }]);
  const stored = plugin.stored();
  assert.equal(stored.serverId, "srv_new");
  assert.equal(stored.daemonPublicKeyB64, server.config.daemonPublicKeyB64);
  assert.notEqual(stored.clientId, "old-client-id");
  assert.match(stored.clientId, /^pebble-[0-9a-f]{32}$/);
  assert.equal(stored.password, "new-password");
  assert.equal(stored.hostname, "test-host");
  assert.equal(stored.directory, "");
  assert.equal(stored.profileId, "");
  assert.equal("routeId" in stored, false);
  assertNoSecrets(
    reply,
    [server.config.daemonPublicKeyB64, "old-key-material", "new-password", "old-password", "old-client-id", stored.clientId, server.config.serverId, server.link],
    plugin.logs,
  );
});

test("pair with a wrong password leaves saved settings untouched", async () => {
  const server = fakePaseo({
    password: "right",
    handlers: overviewHandlers(),
  });
  const before = {
    ...savedSettings(server, {
      password: "stale-password",
      clientId: "saved-client",
      directory: "/saved/dir",
      profileId: "saved-profile",
    }),
    hostname: "old-host",
  };
  const plugin = createPlugin({ settings: before });
  plugin.useServer(server);

  const badLink = await plugin.config({
    type: "pair",
    link: server.link,
    password: "wrong",
  });
  assert.deepEqual(badLink, { error: "The Paseo password is missing or wrong." });
  assert.deepEqual(plugin.stored(), before);

  const badPassword = await plugin.config({
    type: "pair",
    link: "",
    password: "also-wrong",
  });
  assert.deepEqual(badPassword, { error: "The Paseo password is missing or wrong." });
  assert.deepEqual(plugin.stored(), before);

  const fresh = createPlugin();
  fresh.useServer(server);
  const firstBad = await fresh.config({
    type: "pair",
    link: server.link,
    password: "wrong",
  });
  assert.deepEqual(firstBad, { error: "The Paseo password is missing or wrong." });
  assert.equal(fresh.storage.has(SETTINGS_KEY), false);
});

test("pair with an empty link changes only the password", async () => {
  const server = fakePaseo({
    password: "new-password",
    handlers: overviewHandlers(),
  });
  const before = savedSettings(server, {
    password: "old-password",
    clientId: "saved-client",
    directory: "/work/repo",
    profileId: "p1",
  });
  const plugin = createPlugin({ settings: before });
  plugin.useServer(server);

  const reply = await plugin.config({
    type: "pair",
    link: "   ",
    password: "new-password",
  });
  assert.equal(reply.paired, true);
  assert.equal(reply.hasPassword, true);
  assert.equal(reply.directory, "/work/repo");
  assert.equal(reply.profileId, "p1");
  const stored = plugin.stored();
  assert.deepEqual(stored, { ...before, password: "new-password" });
  assert.equal(server.state.connections, 1);
  assertNoSecrets(reply, ["old-password", "new-password", "saved-client"], plugin.logs);

  const unpaired = createPlugin();
  unpaired.useServer(server);
  const paste = await unpaired.config({ type: "pair", link: "", password: "x" });
  assert.deepEqual(paste, { error: "Paste your Paseo pairing link." });
  assert.equal(server.state.connections, 1);
});

test("pair rejects an invalid pairing link", async () => {
  const plugin = createPlugin();
  const reply = await plugin.config({
    type: "pair",
    link: "not-a-pairing-link",
    password: "x",
  });
  assert.deepEqual(reply, { error: "This is not a Paseo pairing link." });
  assert.equal(plugin.storage.has(SETTINGS_KEY), false);
});

test("status handles unpaired, invalid JSON, missing directory and unknown profile", async () => {
  const unpaired = createPlugin();
  assert.deepEqual(await unpaired.config({ type: "status" }), { paired: false });

  const badJson = createPlugin({ settings: "{not json" });
  assert.deepEqual(await badJson.config({ type: "status" }), { paired: false });

  const server = fakePaseo({ password: "pw", handlers: overviewHandlers() });
  const plugin = createPlugin({
    settings: savedSettings(server, {
      hostname: "old-host",
      directory: "/extra/dir",
      profileId: "missing-profile",
    }),
  });
  plugin.useServer(server);
  const reply = await plugin.config({ type: "status" });
  assert.deepEqual(reply, {
    paired: true,
    hostname: "test-host",
    hasPassword: true,
    directory: "/extra/dir",
    profileId: "missing-profile",
    directories: [
      { path: "/work/repo", label: "Repo" },
      { path: "/extra/dir", label: "/extra/dir" },
    ],
    profiles: [{ id: "p1", name: "Reviewer", detail: "codex · gpt-5" }],
  });
  assert.equal(plugin.stored().hostname, "test-host");
  assert.equal(plugin.stored().directory, "/extra/dir");
  assert.equal(plugin.stored().profileId, "missing-profile");
  assert.equal(server.state.connections, 1);

  const listedPlugin = createPlugin({
    settings: savedSettings(server, { directory: "/work/repo" }),
  });
  listedPlugin.useServer(server);
  const listed = await listedPlugin.config({ type: "status" });
  assert.deepEqual(listed.directories, [{ path: "/work/repo", label: "Repo" }]);
  assert.equal(listed.problem, undefined);
});

test("status with a problem returns empty lists and saved details", async () => {
  const server = fakePaseo({
    password: "right-password",
    handlers: overviewHandlers(),
  });
  const before = savedSettings(server, {
    password: "wrong-password",
    hostname: "old-host",
    directory: "/saved/dir",
    profileId: "saved-profile",
  });
  const plugin = createPlugin({ settings: before });
  plugin.useServer(server);
  const reply = await plugin.config({ type: "status" });
  assert.deepEqual(reply, {
    paired: true,
    hostname: "old-host",
    hasPassword: true,
    directory: "/saved/dir",
    profileId: "saved-profile",
    directories: [],
    profiles: [],
    problem: "The Paseo password is missing or wrong.",
  });
  assert.deepEqual(plugin.stored(), before);
});

test("save validates paths and profile, strips trailing slashes and never connects", async () => {
  const server = fakePaseo({ handlers: overviewHandlers() });
  const unpaired = createPlugin();
  unpaired.useServer(server);
  assert.deepEqual(
    await unpaired.config({ type: "save", directory: "/work/repo", profileId: "p1" }),
    { error: "Pair with Paseo first." },
  );

  const initial = {
    serverId: "srv_test",
    daemonPublicKeyB64: "key-material",
    routeId: "route-id",
    clientId: "client-id",
    password: "pass",
    hostname: "host",
    directory: "",
    profileId: "",
    extra: "must be stripped",
  };
  const plugin = createPlugin({ settings: initial });
  plugin.useServer(server);

  for (const directory of ["work/repo", "relative/path", "C:relative", 42, null]) {
    const reply = await plugin.config({ type: "save", directory, profileId: "p1" });
    assert.deepEqual(reply, { error: "Enter a full directory path." });
  }
  const badProfile = await plugin.config({
    type: "save",
    directory: "/work/repo",
    profileId: 42,
  });
  assert.equal(typeof badProfile.error, "string");
  assert.equal(badProfile.paired, undefined);
  assert.equal(plugin.stored().directory, "");

  const saved = await plugin.config({
    type: "save",
    directory: "  /work/repo///  ",
    profileId: "p1",
  });
  assert.deepEqual(saved, {
    paired: true,
    saved: true,
    directory: "/work/repo",
    profileId: "p1",
  });
  const stored = plugin.stored();
  assert.deepEqual(stored, {
    serverId: "srv_test",
    daemonPublicKeyB64: "key-material",
    routeId: "route-id",
    clientId: "client-id",
    password: "pass",
    hostname: "host",
    directory: "/work/repo",
    profileId: "p1",
  });

  const root = await plugin.config({ type: "save", directory: "///", profileId: "p1" });
  assert.deepEqual(root, { paired: true, saved: true, directory: "/", profileId: "p1" });
  assert.equal(plugin.stored().directory, "/");

  const windows = await plugin.config({
    type: "save",
    directory: "C:\\Users\\me\\",
    profileId: "p1",
  });
  assert.deepEqual(windows, {
    paired: true,
    saved: true,
    directory: "C:\\Users\\me",
    profileId: "p1",
  });

  const empty = await plugin.config({ type: "save", directory: "", profileId: "" });
  assert.deepEqual(empty, { paired: true, saved: true, directory: "", profileId: "" });
  assert.equal(plugin.stored().directory, "");
  assert.equal(plugin.stored().profileId, "");

  assert.equal(server.state.connections, 0);
});

test("forget clears settings and unknown config requests are refused", async () => {
  const server = fakePaseo({ handlers: overviewHandlers() });
  const plugin = createPlugin({ settings: savedSettings(server) });
  plugin.useServer(server);
  assert.deepEqual(await plugin.config({ type: "forget" }), { paired: false });
  assert.equal(plugin.storage.has(SETTINGS_KEY), false);
  const reply = await plugin.action({ action: "list_chats", args: {} });
  actionError(reply, "AUTH_REQUIRED", AUTH_MESSAGE);
  assert.equal(server.state.connections, 0);

  assert.deepEqual(await plugin.config({ type: "nope" }), { error: "Unknown request." });
  assert.deepEqual(await plugin.config(null), { error: "Unknown request." });
});

test("config handler replies with a generic error on unexpected exceptions", async () => {
  const plugin = createPlugin({ getItemError: true });
  assert.deepEqual(await plugin.config({ type: "status" }), {
    error: "Something went wrong.",
  });
  assert.deepEqual(await plugin.config({ type: "save", directory: "/work", profileId: "" }), {
    error: "Something went wrong.",
  });
});

test("no reply or log contains secrets after pairing, save and status", async () => {
  const server = fakePaseo({
    password: "hunter2-secret",
    handlers: overviewHandlers(),
  });
  const plugin = createPlugin();
  plugin.useServer(server);
  const first = await plugin.config({
    type: "pair",
    link: server.link,
    password: "hunter2-secret",
  });
  const stored = plugin.stored();
  const secrets = [
    server.config.daemonPublicKeyB64,
    stored.daemonPublicKeyB64,
    stored.clientId,
    server.config.clientId,
    stored.password,
    server.link,
    server.config.serverId,
  ];
  assertNoSecrets(first, secrets, plugin.logs);

  const saved = await plugin.config({
    type: "save",
    directory: "/work/repo",
    profileId: "p1",
  });
  assertNoSecrets(saved, secrets, plugin.logs);

  const status = await plugin.config({ type: "status" });
  assertNoSecrets(status, secrets, plugin.logs);

  const same = await plugin.config({ type: "pair", link: server.link, password: "" });
  assertNoSecrets(same, secrets, plugin.logs);
  assert.equal(plugin.logs.length, 0);
});
