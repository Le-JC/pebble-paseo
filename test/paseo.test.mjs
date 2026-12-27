import assert from "node:assert/strict";
import { test } from "node:test";
import {
  archiveChat,
  listChats,
  overview,
  sendMessage,
  startChat,
  waitReply,
} from "../phone/paseo.js";
import { fakePaseo } from "./fake-paseo.mjs";

function use(options) {
  const server = fakePaseo(options);
  globalThis.WebSocket = server.WebSocket;
  return server;
}

function settings(server, extra = {}) {
  return { ...server.config, directory: "/work/repo", profileId: "p1", ...extra };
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

test("overview lists profiles and unique directories across workspace pages", async () => {
  const profiles = [
    { id: "p1", name: "Reviewer", provider: "codex", model: "gpt-5" },
    { id: "p2", name: "Plain", provider: "claude" },
  ];
  const handlers = {
    get_daemon_config_request: () => daemonConfig(profiles),
    fetch_workspaces_request: (request) => {
      if (!request.page?.cursor) {
        return workspaces(
          [
            workspace({
              id: "w_a",
              workspaceDirectory: "/work/repo",
              projectRootPath: "/work/repo",
              projectDisplayName: "Alpha",
            }),
            workspace({
              id: "w_a_dup",
              workspaceDirectory: "/work/repo",
              projectRootPath: "/work/repo",
              projectDisplayName: "Different",
            }),
            workspace({
              id: "w_arch",
              workspaceDirectory: "/work/arch",
              projectDisplayName: "Archived",
              archivingAt: "2026-01-01T00:00:00Z",
            }),
            workspace({ id: "w_bg", workspaceDirectory: "/work/bg", projectDisplayName: "Background", background: true }),
            workspace({ id: "w_int", workspaceDirectory: "/work/int", projectDisplayName: "Internal", internal: true }),
            workspace({
              id: "w_none",
              workspaceDirectory: "",
              projectRootPath: null,
              projectDisplayName: "No path",
            }),
          ],
          "page-2",
        );
      }
      return workspaces([
        workspace({
          id: "w_b1",
          workspaceDirectory: "/work/beta",
          projectRootPath: "/work/beta",
          projectDisplayName: "Beta",
          name: "beta",
        }),
        workspace({
          id: "w_b2",
          workspaceDirectory: "/work/beta-two",
          projectRootPath: "/work/beta-two",
          projectDisplayName: "Beta",
          name: "beta-two",
        }),
        workspace({
          id: "w_g",
          workspaceDirectory: undefined,
          projectRootPath: "/work/gamma",
          projectDisplayName: null,
          name: "Gamma",
        }),
      ]);
    },
  };
  const server = use({ handlers });
  const result = await overview(server.config);
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, {
    hostname: "test-host",
    profiles: [
      { id: "p1", name: "Reviewer", detail: "codex · gpt-5" },
      { id: "p2", name: "Plain", detail: "claude" },
    ],
    directories: [
      { path: "/work/repo", label: "Alpha" },
      { path: "/work/beta", label: "Beta (/work/beta)" },
      { path: "/work/beta-two", label: "Beta (/work/beta-two)" },
      { path: "/work/gamma", label: "Gamma" },
    ],
  });
  assert.deepEqual(
    server.requests.map((request) => request.type),
    ["get_daemon_config_request", "fetch_workspaces_request", "fetch_workspaces_request"],
  );
  assert.deepEqual(server.requests[1].page, { limit: 200 });
  assert.deepEqual(server.requests[2].page, { limit: 200, cursor: "page-2" });
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("overview allows a daemon config without agent profiles", async () => {
  const server = use({
    handlers: {
      get_daemon_config_request: () => daemonConfig(undefined),
      fetch_workspaces_request: () => workspaces([]),
    },
  });
  const result = await overview(server.config);
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, { hostname: "test-host", profiles: [], directories: [] });
});

test("startChat reuses the most recent active workspace for the directory", async () => {
  const profile = { id: "p1", name: "Default", provider: "codex", model: "gpt-5" };
  const handlers = {
    get_daemon_config_request: () => daemonConfig([profile]),
    fetch_workspaces_request: () =>
      workspaces([
        workspace({
          id: "w_old",
          workspaceDirectory: "/work/repo",
          projectRootPath: "/work/repo",
          activityAt: "2026-01-01T00:00:00Z",
        }),
        workspace({
          id: "w_project",
          workspaceDirectory: undefined,
          projectRootPath: "/work/repo",
          activityAt: "2026-03-01T00:00:00Z",
        }),
        workspace({
          id: "w_missing",
          workspaceDirectory: "/work/repo",
          projectRootPath: "/work/repo",
          activityAt: null,
        }),
        workspace({
          id: "w_other",
          workspaceDirectory: "/elsewhere",
          projectRootPath: "/elsewhere",
          activityAt: "2026-09-01T00:00:00Z",
        }),
        workspace({
          id: "w_archived",
          workspaceDirectory: "/work/repo",
          projectRootPath: "/work/repo",
          activityAt: "2026-10-01T00:00:00Z",
          archivingAt: "2026-10-02T00:00:00Z",
        }),
      ]),
    "agent.create.request": () => agentCreateReply(agent({ id: "a_new", title: "New work" })),
  };
  const server = use({ handlers });
  const result = await startChat(settings(server), "hello");
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, { id: "a_new", title: "New work" });
  assert.deepEqual(
    server.requests.map((request) => request.type),
    ["get_daemon_config_request", "fetch_workspaces_request", "agent.create.request"],
  );
  const create = server.requests[2];
  assert.equal(create.workspaceId, "w_project");
  assert.equal(create.initialPrompt, "hello");
  assert.deepEqual(create.labels, {});
  assert.deepEqual(create.config, { provider: "codex", cwd: "/work/repo", model: "gpt-5" });
  assert.equal(typeof create.idempotencyKey, "string");
  assert.ok(create.idempotencyKey.length > 0);
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("startChat creates a workspace when no active one matches", async () => {
  const profile = { id: "p1", name: "Default", provider: "codex" };
  const handlers = {
    get_daemon_config_request: () => daemonConfig([profile]),
    fetch_workspaces_request: () =>
      workspaces([
        workspace({ id: "w_other", workspaceDirectory: "/elsewhere", projectRootPath: "/elsewhere" }),
      ]),
    "workspace.create.request": () =>
      workspaceCreateReply(
        workspace({ id: "w_created", workspaceDirectory: "/work/repo", projectRootPath: "/work/repo" }),
      ),
    "agent.create.request": () => agentCreateReply(agent({ id: "a1", title: null })),
  };
  const server = use({ handlers });
  const result = await startChat(settings(server), "start here");
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, { id: "a1", title: "New chat" });
  assert.deepEqual(
    server.requests.map((request) => request.type),
    [
      "get_daemon_config_request",
      "fetch_workspaces_request",
      "workspace.create.request",
      "agent.create.request",
    ],
  );
  const created = server.requests[2];
  assert.deepEqual(created.source, { kind: "directory", path: "/work/repo" });
  assert.equal(typeof created.idempotencyKey, "string");
  assert.ok(created.idempotencyKey.length > 0);
  const create = server.requests[3];
  assert.equal(create.workspaceId, "w_created");
  assert.deepEqual(create.config, { provider: "codex", cwd: "/work/repo" });
  assert.equal(server.state.connections, 1);
});

test("startChat sends every set profile field and omits unset ones", async () => {
  const profile = {
    id: "p1",
    name: "Full",
    provider: "codex",
    model: "gpt-5.2",
    modeId: "plan",
    thinkingOptionId: "high",
    systemPrompt: "Be brief.",
    options: { fast_mode: true },
    featureValues: { legacy: true },
  };
  const handlers = {
    get_daemon_config_request: () => daemonConfig([profile]),
    fetch_workspaces_request: () => workspaces([workspace({ id: "w1" })]),
    "agent.create.request": () => agentCreateReply(agent({ id: "a1", title: "Chat" })),
  };
  const server = use({ handlers });
  await startChat(settings(server), "hi");
  assert.equal(server.state.error, undefined);
  const config = server.requests[2].config;
  assert.deepEqual(config, {
    provider: "codex",
    cwd: "/work/repo",
    model: "gpt-5.2",
    modeId: "plan",
    thinkingOptionId: "high",
    systemPrompt: "Be brief.",
    providerOptions: { fast_mode: true },
  });
  assert.equal("featureValues" in config, false);
});

test("startChat omits unset profile fields and falls back to featureValues", async () => {
  const profile = { id: "p1", name: "Minimal", provider: "claude", featureValues: { legacy: true } };
  const handlers = {
    get_daemon_config_request: () => daemonConfig([profile]),
    fetch_workspaces_request: () => workspaces([workspace({ id: "w1" })]),
    "agent.create.request": () => agentCreateReply(agent({ id: "a1", title: "Chat" })),
  };
  const server = use({ handlers });
  await startChat(settings(server), "hi");
  assert.equal(server.state.error, undefined);
  const config = server.requests[2].config;
  assert.deepEqual(config, {
    provider: "claude",
    cwd: "/work/repo",
    providerOptions: { legacy: true },
  });
  for (const key of ["model", "modeId", "thinkingOptionId", "systemPrompt", "featureValues"]) {
    assert.equal(key in config, false);
  }
});

test("startChat checks default directory and profile before connecting", async () => {
  const server = use({ handlers: {} });
  await assert.rejects(startChat(settings(server, { directory: "" }), "hi"), {
    code: "SETUP",
    message: "Choose a default directory in the app settings on your phone.",
  });
  await assert.rejects(startChat(settings(server, { profileId: "" }), "hi"), {
    code: "SETUP",
    message: "Choose a default profile in the app settings on your phone.",
  });
  assert.equal(server.state.connections, 0);
  assert.equal(server.state.error, undefined);
});

test("startChat reports a missing default profile", async () => {
  const handlers = {
    get_daemon_config_request: () =>
      daemonConfig([{ id: "other", name: "Other", provider: "codex" }]),
  };
  const server = use({ handlers });
  await assert.rejects(startChat(settings(server, { profileId: "p1" }), "hi"), {
    code: "SETUP",
    message: "Your default profile no longer exists. Choose another one in the settings.",
  });
  assert.equal(server.state.error, undefined);
  assert.deepEqual(
    server.requests.map((request) => request.type),
    ["get_daemon_config_request"],
  );
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("startChat marks a connection lost during agent.create as possibly sent", async () => {
  const handlers = {
    get_daemon_config_request: () =>
      daemonConfig([{ id: "p1", name: "Default", provider: "codex" }]),
    fetch_workspaces_request: () => workspaces([workspace({ id: "w1" })]),
    "agent.create.request": () => "drop",
  };
  const server = use({ handlers });
  await assert.rejects(startChat(settings(server), "hello"), (error) => {
    assert.equal(error.code, "CONNECTION");
    assert.equal(error.sent, true);
    return true;
  });
  assert.equal(server.state.error, undefined);
  assert.equal(server.state.closed, 1);
});

test("startChat marks a connection lost during workspace.create as not sent", async () => {
  const handlers = {
    get_daemon_config_request: () =>
      daemonConfig([{ id: "p1", name: "Default", provider: "codex" }]),
    fetch_workspaces_request: () => workspaces([]),
    "workspace.create.request": () => "drop",
  };
  const server = use({ handlers });
  await assert.rejects(startChat(settings(server), "hello"), (error) => {
    assert.equal(error.code, "CONNECTION");
    assert.equal(error.sent, false);
    return true;
  });
  assert.equal(server.state.error, undefined);
  assert.deepEqual(
    server.requests.map((request) => request.type),
    ["get_daemon_config_request", "fetch_workspaces_request", "workspace.create.request"],
  );
  assert.equal(server.state.closed, 1);
});

test("sendMessage sends a queued message and returns the chat id", async () => {
  const server = use({
    handlers: {
      send_agent_message_request: (request) => sendReply(request.agentId, true),
    },
  });
  const result = await sendMessage(server.config, "a1", "hello");
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, { id: "a1" });
  assert.equal(server.requests.length, 1);
  const request = server.requests[0];
  assert.equal(request.type, "send_agent_message_request");
  assert.equal(request.agentId, "a1");
  assert.equal(request.text, "hello");
  assert.equal(request.activeTurnBehavior, "queue");
  assert.match(request.messageId, /^[0-9a-f]{32}$/);
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("sendMessage refuses a message Paseo did not accept", async () => {
  const cases = [
    ["No such chat.", "No such chat."],
    [null, "Paseo did not accept the message."],
  ];
  for (const [error, expected] of cases) {
    const server = use({
      handlers: {
        send_agent_message_request: () => sendReply("a1", false, error),
      },
    });
    await assert.rejects(sendMessage(server.config, "a1", "hello"), {
      code: "RPC",
      message: expected,
      sent: false,
    });
    assert.equal(server.state.error, undefined);
    assert.equal(server.state.closed, 1);
  }
});

test("waitReply maps every finish status to a watch state", async () => {
  const cases = [
    {
      status: "idle",
      payload: { final: agent({ title: "My chat" }), error: null, lastMessage: "Finished" },
      expected: { id: "chat1", title: "My chat", state: "done", text: "Finished" },
    },
    {
      status: "timeout",
      payload: { final: null, error: null, lastMessage: "Partial" },
      expected: { id: "chat1", title: "Chat", state: "working", text: "" },
    },
    {
      status: "permission",
      payload: { final: agent({ title: "Needs ok" }), error: null, lastMessage: "May I?" },
      expected: { id: "chat1", title: "Needs ok", state: "approval", text: "May I?" },
    },
    {
      status: "error",
      payload: { final: agent({ title: "Oops" }), error: "Agent failed", lastMessage: "Partial" },
      expected: { id: "chat1", title: "Oops", state: "error", text: "Agent failed" },
    },
    {
      status: "error",
      payload: { final: null, error: null, lastMessage: "Old reply" },
      expected: { id: "chat1", title: "Chat", state: "error", text: "Old reply" },
    },
  ];
  for (const entry of cases) {
    const server = use({
      handlers: {
        wait_for_finish_request: () => waitFinishReply(entry.status, entry.payload),
      },
    });
    const result = await waitReply(server.config, "chat1");
    assert.equal(server.state.error, undefined);
    assert.deepEqual(result, entry.expected);
    assert.equal(server.requests.length, 1);
    assert.equal(server.requests[0].agentId, "chat1");
    assert.equal(server.requests[0].timeoutMs, 40000);
    assert.equal(server.state.connections, 1);
    assert.equal(server.state.closed, 1);
  }
});

test("listChats sorts active chats, filters hidden agents and maps fields", async () => {
  const entries = [
    agent({ id: "archived", archivedAt: "2026-01-05T00:00:00Z" }),
    agent({ id: "background", background: true }),
    agent({ id: "internal", internal: true }),
    agent({ id: "subagent", labels: { "paseo.parent-agent-id": "parent-1" } }),
    agent({
      id: "a",
      title: "Chat A",
      cwd: "/home/me/alpha/",
      updatedAt: "2026-01-01T10:00:00Z",
      lastUserMessageAt: "2026-01-03T10:00:00Z",
      status: "idle",
      pendingPermissions: [],
    }),
    agent({
      id: "b",
      title: null,
      cwd: "C:\\Users\\me\\beta\\",
      updatedAt: "2026-01-02T10:00:00Z",
      lastUserMessageAt: null,
      status: "running",
      pendingPermissions: [],
    }),
    agent({
      id: "c",
      title: "Chat C",
      cwd: "/home/me/gamma",
      updatedAt: "2026-01-04T10:00:00Z",
      lastUserMessageAt: "2026-01-03T12:00:00Z",
      status: "initializing",
      pendingPermissions: [],
    }),
    agent({
      id: "d",
      title: "Approval",
      cwd: "/srv/delta",
      updatedAt: "2026-01-04T12:00:00Z",
      lastUserMessageAt: "2000-01-01T00:00:00Z",
      status: "running",
      pendingPermissions: [{ id: "perm1", provider: "codex", name: "Run command", kind: "tool" }],
    }),
    agent({
      id: "e",
      title: "Error",
      cwd: "/srv/epsilon",
      updatedAt: "2026-01-04T11:00:00Z",
      lastUserMessageAt: "not-a-date",
      status: "error",
      pendingPermissions: [],
    }),
    agent({
      id: "f",
      title: "",
      cwd: "/srv/zeta",
      updatedAt: "2025-12-31T00:00:00Z",
      lastUserMessageAt: null,
      status: "closed",
      pendingPermissions: [],
      labels: { "paseo.parent-agent-id": "" },
    }),
  ];
  const server = use({
    handlers: { fetch_agents_request: () => agentsReply(entries) },
  });
  const result = await listChats(server.config);
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, {
    chats: [
      { id: "d", title: "Approval", place: "delta", state: "approval", updatedAt: "2026-01-04T12:00:00Z" },
      { id: "e", title: "Error", place: "epsilon", state: "error", updatedAt: "2026-01-04T11:00:00Z" },
      { id: "c", title: "Chat C", place: "gamma", state: "working", updatedAt: "2026-01-04T10:00:00Z" },
      { id: "a", title: "Chat A", place: "alpha", state: "idle", updatedAt: "2026-01-03T10:00:00Z" },
      { id: "b", title: "Untitled chat", place: "beta", state: "working", updatedAt: "2026-01-02T10:00:00Z" },
      { id: "f", title: "Untitled chat", place: "zeta", state: "idle", updatedAt: "2025-12-31T00:00:00Z" },
    ],
  });
  assert.equal(server.requests.length, 1);
  const request = server.requests[0];
  assert.equal(request.type, "fetch_agents_request");
  assert.equal(request.scope, "active");
  assert.deepEqual(request.filter, { excludeSubagents: true });
  assert.deepEqual(request.sort, [{ key: "updated_at", direction: "desc" }]);
  assert.deepEqual(request.page, { limit: 60 });
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("listChats asks for one page and keeps the 30 newest chats", async () => {
  const all = Array.from({ length: 35 }, (_, index) =>
    agent({
      id: `a${index}`,
      title: `Chat ${index}`,
      cwd: `/work/p${index}`,
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    }),
  );
  const server = use({
    handlers: { fetch_agents_request: () => agentsReply(all) },
  });
  const result = await listChats(server.config);
  assert.equal(server.state.error, undefined);
  assert.equal(result.chats.length, 30);
  const expectedIds = Array.from({ length: 30 }, (_, index) => `a${34 - index}`);
  assert.deepEqual(
    result.chats.map((chat) => chat.id),
    expectedIds,
  );
  assert.equal(server.requests.length, 1);
  assert.deepEqual(server.requests[0].page, { limit: 60 });
  assert.equal(server.state.connections, 1);
});

test("archiveChat archives a chat on one connection", async () => {
  const server = use({
    handlers: {
      archive_agent_request: (request) => archiveReply(request.agentId),
    },
  });
  const result = await archiveChat(server.config, "a1");
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, { id: "a1" });
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].type, "archive_agent_request");
  assert.equal(server.requests[0].agentId, "a1");
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("archiveChat reports a dropped connection as not sent", async () => {
  const server = use({
    handlers: { archive_agent_request: () => "drop" },
  });
  await assert.rejects(archiveChat(server.config, "a1"), (error) => {
    assert.equal(error.code, "CONNECTION");
    assert.equal(error.sent, false);
    return true;
  });
  assert.equal(server.state.error, undefined);
});
