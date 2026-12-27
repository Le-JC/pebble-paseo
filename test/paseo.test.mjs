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

const createReply = (agentValue, error = null) => ({
  type: "workspace.create.response",
  payload: { workspace: workspace(), agent: agentValue, setupTerminalId: null, error },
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

test("startChat gives each chat its own workspace, named by Paseo from the message", async () => {
  const profile = { id: "p1", name: "Default", provider: "codex", model: "gpt-5" };
  const server = use({
    handlers: {
      get_daemon_config_request: () => daemonConfig([profile]),
      "workspace.create.request": () => createReply(agent({ id: "a_new", title: "hello" })),
    },
  });
  const result = await startChat(settings(server), "hello");
  assert.equal(server.state.error, undefined);
  assert.deepEqual(result, { id: "a_new", title: "hello" });
  assert.deepEqual(
    server.requests.map((request) => request.type),
    ["get_daemon_config_request", "workspace.create.request"],
  );
  const create = server.requests[1];
  assert.deepEqual(create.source, { kind: "directory", path: "/work/repo" });
  assert.equal("title" in create, false);
  assert.equal(create.agent.initialPrompt, "hello");
  assert.deepEqual(create.agent.labels, {});
  assert.deepEqual(create.agent.config, { provider: "codex", cwd: "/work/repo", model: "gpt-5" });
  assert.ok(create.idempotencyKey.length > 0);
  assert.equal(server.state.connections, 1);
  assert.equal(server.state.closed, 1);
});

test("startChat reports why Paseo did not start the chat", async () => {
  const server = use({
    handlers: {
      get_daemon_config_request: () => daemonConfig([{ id: "p1", name: "Default", provider: "codex" }]),
      "workspace.create.request": () => createReply(undefined, "Directory not found: /work/repo"),
    },
  });
  await assert.rejects(startChat(settings(server), "hello"), { code: "RPC", message: "Directory not found: /work/repo" });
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
    "workspace.create.request": () => createReply(agent({ id: "a1", title: "Chat" })),
  };
  const server = use({ handlers });
  await startChat(settings(server), "hi");
  assert.equal(server.state.error, undefined);
  const config = server.requests[1].agent.config;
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
    "workspace.create.request": () => createReply(agent({ id: "a1", title: "Chat" })),
  };
  const server = use({ handlers });
  await startChat(settings(server), "hi");
  assert.equal(server.state.error, undefined);
  const config = server.requests[1].agent.config;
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

test("startChat marks a connection lost while starting as possibly sent", async () => {
  const handlers = {
    get_daemon_config_request: () =>
      daemonConfig([{ id: "p1", name: "Default", provider: "codex" }]),
    "workspace.create.request": () => "drop",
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
      expected: { id: "chat1", state: "done", text: "Finished" },
    },
    {
      status: "timeout",
      payload: { final: null, error: null, lastMessage: "Partial" },
      expected: { id: "chat1", state: "working", text: "" },
    },
    {
      status: "permission",
      payload: { final: agent({ title: "Needs ok" }), error: null, lastMessage: "May I?" },
      expected: { id: "chat1", state: "approval", text: "May I?" },
    },
    {
      status: "error",
      payload: { final: agent({ title: "Oops" }), error: "Agent failed", lastMessage: "Partial" },
      expected: { id: "chat1", state: "error", text: "Agent failed" },
    },
    {
      status: "error",
      payload: { final: null, error: null, lastMessage: "Old reply" },
      expected: { id: "chat1", state: "error", text: "Old reply" },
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

// A server with one chat, "a1", in workspace "w1".
function archiving({ checkout = {}, space = {}, others = [], project = {}, extra = {} } = {}) {
  const a1 = agent({ workspaceId: "w1", cwd: "/work/repo" });
  return use({
    handlers: {
      fetch_agent_request: () => ({
        type: "fetch_agent_response",
        payload: {
          agent: a1,
          project: project && {
            projectKey: "p",
            projectName: "Repo",
            checkout: { cwd: "/work/repo", isGit: true, currentBranch: "main", remoteUrl: null, worktreeRoot: "/work/repo", isPaseoOwnedWorktree: false, mainRepoRoot: null, ...checkout },
          },
          error: null,
        },
      }),
      fetch_workspace_request: () => ({
        type: "fetch_workspace_response",
        payload: { workspace: workspace({ projectId: "p", workspaceKind: "local_checkout", ...space }), error: null },
      }),
      fetch_agents_request: () => agentsReply([a1, ...others.map((o) => agent({ workspaceId: "w1", ...o }))]),
      archive_workspace_request: (request) => ({
        type: "archive_workspace_response",
        payload: { workspaceId: request.workspaceId, archivedAt: "2026-01-05T00:00:00Z", error: null },
      }),
      archive_agent_request: (request) => archiveReply(request.agentId),
      ...extra,
    },
  });
}

const archived = (server) =>
  server.requests.filter((r) => r.type.startsWith("archive_")).map((r) => r.workspaceId ?? r.agentId);

test("archiveChat archives the workspace with its only chat", async () => {
  const child = { id: "child", labels: { "paseo.parent-agent-id": "a1" } };
  const grandchild = { id: "grandchild", labels: { "paseo.parent-agent-id": "child" } };
  for (const others of [[], [grandchild, child], [{ id: "old", archivedAt: "2026-01-01T00:00:00Z" }], [{ id: "elsewhere", workspaceId: "w2" }]]) {
    const server = archiving({ others });
    assert.deepEqual(await archiveChat(server.config, "a1"), { id: "a1" });
    assert.equal(server.state.error, undefined);
    assert.deepEqual(archived(server), ["w1"]);
    assert.equal("force" in server.requests.at(-1), false);
    assert.equal(server.state.connections, 1);
    assert.equal(server.state.closed, 1);
  }
});

test("archiveChat archives only the chat when the workspace must stay", async () => {
  const running = { scriptName: "dev", hostname: "h", port: null, lifecycle: "running", health: null };
  const cases = {
    "another chat": { others: [{ id: "a2" }] },
    "another chat's subagent": { others: [{ id: "c", labels: { "paseo.parent-agent-id": "gone" } }] },
    "Paseo worktree": { checkout: { isPaseoOwnedWorktree: true, mainRepoRoot: "/work/main" } },
    "other git worktree": { checkout: { mainRepoRoot: "/work/main" } },
    "worktree kind": { space: { workspaceKind: "worktree" } },
    "worktree slug": { space: { worktreeSlug: "x" } },
    "managed folder": { space: { projectId: null } },
    "no project": { project: null },
    "running script": { space: { scripts: [running] } },
  };
  for (const [name, options] of Object.entries(cases)) {
    const server = archiving(options);
    assert.deepEqual(await archiveChat(server.config, "a1"), { id: "a1" }, name);
    assert.equal(server.state.error, undefined, name);
    assert.deepEqual(archived(server), ["a1"], name);
  }
});

test("archiveChat still archives the chat when Paseo refuses to archive the workspace", async () => {
  const server = archiving({
    extra: {
      archive_workspace_request: () => ({
        type: "archive_workspace_response",
        payload: { workspaceId: "w1", archivedAt: null, error: "Blocked" },
      }),
    },
  });
  assert.deepEqual(await archiveChat(server.config, "a1"), { id: "a1" });
  assert.equal(server.state.error, undefined);
  assert.deepEqual(archived(server), ["w1", "a1"]);
});

test("archiveChat reports a dropped connection as not sent", async () => {
  const server = use({
    handlers: { fetch_agent_request: () => "drop" },
  });
  await assert.rejects(archiveChat(server.config, "a1"), (error) => {
    assert.equal(error.code, "CONNECTION");
    assert.equal(error.sent, false);
    return true;
  });
  assert.equal(server.state.error, undefined);
});

test("listChats uses the names shown in Paseo", async () => {
  const chat = (id, title, name, extra = {}, checkout = {}) => ({
    agent: agent({ id, title, workspaceId: "w_" + id, cwd: "/work/repo", ...extra }),
    project: name === null ? null : {
      projectKey: "p",
      projectName: "Repo",
      workspaceName: name,
      checkout: { cwd: "/work/repo", isGit: true, currentBranch: "feature-x", remoteUrl: null, isPaseoOwnedWorktree: false, ...checkout },
    },
  });
  const entries = [
    chat("named", "/jc-build I want to build a", "Build Pebble watch app"),
    chat("folder", "First words", "repo"),
    chat("branch", "On a branch", "feature-x"),
    chat("main", "On main", "main"),
    chat("none", "No project", null),
    chat("second", "Second question", "Shared work", { workspaceId: "w_shared", createdAt: "2026-01-02T00:00:00Z" }),
    chat("first", "First question", "Shared work", { workspaceId: "w_shared", createdAt: "2026-01-01T00:00:00Z" }),
    chat("empty", null, "repo"),
  ];
  const server = use({
    handlers: {
      fetch_agents_request: () => {
        const reply = agentsReply([]);
        reply.payload.entries = entries;
        return reply;
      },
    },
  });
  const { chats } = await listChats(server.config);
  assert.equal(server.state.error, undefined);
  assert.deepEqual(Object.fromEntries(chats.map((c) => [c.id, c.title])), {
    named: "Build Pebble watch app",
    folder: "First words",
    branch: "On a branch",
    main: "On main",
    none: "No project",
    second: "Second question",
    first: "Shared work",
    empty: "Untitled chat",
  });
});
