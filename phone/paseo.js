// High-level Paseo actions used by the phone plugin: overview, chat start/send/wait/list/archive.
import { PaseoError, randomId, withSession } from "./relay.js";

const PARENT = "paseo.parent-agent-id"; // label of a subagent

async function notSent(promise) {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof PaseoError) error.sent = false;
    throw error;
  }
}

async function pages(call, request, responseType) {
  const entries = [];
  let cursor = "";
  for (;;) {
    const page = cursor ? { limit: 200, cursor } : { limit: 200 };
    const payload = await notSent(call({ ...request, page }, responseType));
    entries.push(...(payload.entries ?? []));
    cursor = payload.pageInfo?.nextCursor;
    if (!cursor) return entries;
  }
}

async function activeWorkspaces(call) {
  const workspaces = await pages(
    call,
    { type: "fetch_workspaces_request" },
    "fetch_workspaces_response",
  );
  return workspaces.filter((workspace) => !workspace.archivingAt && !workspace.background && !workspace.internal);
}

export async function overview(config) {
  return withSession(config, async (call, info) => {
    const configPayload = await notSent(
      call({ type: "get_daemon_config_request" }, "get_daemon_config_response"),
    );
    const profiles = (configPayload.config?.agentProfiles ?? []).map((profile) => ({
      id: profile.id,
      name: profile.name,
      detail: [profile.provider, profile.model].filter(Boolean).join(" · "),
    }));

    const workspaces = await activeWorkspaces(call);
    const byPath = new Map();
    for (const workspace of workspaces) {
      const path = workspace.workspaceDirectory || workspace.projectRootPath;
      if (!path) continue;
      if (!byPath.has(path)) {
        byPath.set(path, {
          path,
          label: workspace.projectDisplayName || workspace.name || path,
        });
      }
    }
    const directories = [...byPath.values()].sort((a, b) => a.label.localeCompare(b.label));
    const labelCounts = new Map();
    for (const directory of directories) {
      labelCounts.set(directory.label, (labelCounts.get(directory.label) ?? 0) + 1);
    }
    for (const directory of directories) {
      if (labelCounts.get(directory.label) > 1) {
        directory.label = `${directory.label} (${directory.path})`;
      }
    }

    return { hostname: info.hostname || "", profiles, directories };
  });
}

export async function startChat(config, message) {
  if (!config.directory) {
    throw new PaseoError("SETUP", "Choose a default directory in the app settings on your phone.");
  }
  if (!config.profileId) {
    throw new PaseoError("SETUP", "Choose a default profile in the app settings on your phone.");
  }
  return withSession(config, async (call) => {
    const configPayload = await notSent(
      call({ type: "get_daemon_config_request" }, "get_daemon_config_response"),
    );
    const profile = (configPayload.config?.agentProfiles ?? []).find(
      (candidate) => candidate.id === config.profileId,
    );
    if (!profile) {
      throw new PaseoError(
        "SETUP",
        "Your default profile no longer exists. Choose another one in the settings.",
      );
    }

    const agentConfig = { provider: profile.provider, cwd: config.directory };
    for (const key of ["model", "modeId", "thinkingOptionId", "systemPrompt"]) {
      if (profile[key] !== undefined && profile[key] !== null) {
        agentConfig[key] = profile[key];
      }
    }
    const providerOptions = profile.options ?? profile.featureValues;
    if (providerOptions !== undefined && providerOptions !== null) {
      agentConfig.providerOptions = providerOptions;
    }

    // Like a new chat in Paseo: its own workspace, which Paseo then names from the first message.
    const payload = await call(
      {
        type: "workspace.create.request",
        idempotencyKey: randomId(),
        source: { kind: "directory", path: config.directory },
        agent: { config: agentConfig, initialPrompt: message, labels: {} },
      },
      "workspace.create.response",
    );
    if (!payload.agent) {
      throw new PaseoError("RPC", payload.error || "Paseo did not start the chat.");
    }
    return { id: payload.agent.id, title: payload.agent.title || "New chat" };
  });
}

export async function sendMessage(config, chatId, message) {
  return withSession(config, async (call) => {
    const payload = await call(
      {
        type: "send_agent_message_request",
        agentId: chatId,
        text: message,
        messageId: randomId(),
        activeTurnBehavior: "queue",
      },
      "send_agent_message_response",
    );
    if (payload.accepted !== true) {
      throw new PaseoError("RPC", payload.error || "Paseo did not accept the message.");
    }
    return { id: chatId };
  });
}

const WAIT_STATES = { idle: "done", timeout: "working", permission: "approval", error: "error" };

export async function waitReply(config, chatId) {
  return withSession(config, async (call) => {
    const payload = await notSent(
      call(
        { type: "wait_for_finish_request", agentId: chatId, timeoutMs: 40000 },
        "wait_for_finish_response",
      ),
    );
    const state = WAIT_STATES[payload.status];
    const text =
      state === "working"
        ? ""
        : state === "error"
          ? payload.error || payload.lastMessage || ""
          : payload.lastMessage || "";
    return { id: chatId, state, text };
  });
}

function laterTimestamp(updatedAt, lastUserMessageAt) {
  const updated = Date.parse(updatedAt ?? "");
  const last = Date.parse(lastUserMessageAt ?? "");
  if (Number.isNaN(updated)) {
    if (!Number.isNaN(last)) return lastUserMessageAt;
    return updatedAt ?? lastUserMessageAt ?? "";
  }
  if (Number.isNaN(last)) return updatedAt;
  return last > updated ? lastUserMessageAt : updatedAt;
}

function placeFromCwd(cwd) {
  const segments = String(cwd ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : "";
}

function chatState(agent) {
  if (agent.pendingPermissions?.length > 0) return "approval";
  if (agent.status === "running" || agent.status === "initializing") return "working";
  if (agent.status === "error") return "error";
  return "idle";
}

// The name Paseo shows for a chat is its workspace's name. "" when nobody named the workspace: Paseo
// then falls back to the branch or folder, which says nothing about the chat.
function workspaceName(agent, project) {
  const name = project?.workspaceName?.trim() ?? "";
  const checkout = project?.checkout;
  const unnamed = [
    "main",
    "master",
    project?.projectName,
    checkout?.currentBranch,
    placeFromCwd(checkout?.cwd),
    placeFromCwd(agent.cwd),
  ];
  return unnamed.includes(name) ? "" : name;
}

// When chats share a workspace, its name belongs to the oldest one; the others keep their own title.
function chatTitles(items) {
  const oldest = new Map();
  for (const { agent } of items) {
    const current = oldest.get(agent.workspaceId);
    if (!current || Date.parse(agent.createdAt) < Date.parse(current.createdAt)) {
      oldest.set(agent.workspaceId, agent);
    }
  }
  return ({ agent, project }) => {
    const named = !agent.workspaceId || oldest.get(agent.workspaceId) === agent;
    return (named && workspaceName(agent, project)) || agent.title || "Untitled chat";
  };
}

export async function listChats(config) {
  return withSession(config, async (call) => {
    const payload = await notSent(
      call(
        {
          type: "fetch_agents_request",
          scope: "active",
          filter: { excludeSubagents: true },
          sort: [{ key: "updated_at", direction: "desc" }],
          page: { limit: 60 },
        },
        "fetch_agents_response",
      ),
    );
    const items = [];
    for (const entry of payload.entries ?? []) {
      const agent = entry?.agent;
      if (!agent) continue;
      if (agent.archivedAt || agent.background || agent.internal) continue;
      if (agent.labels?.[PARENT]) continue;
      const updatedAt = laterTimestamp(agent.updatedAt, agent.lastUserMessageAt);
      const parsed = Date.parse(updatedAt);
      items.push({
        agent,
        project: entry.project,
        updatedAt,
        time: Number.isNaN(parsed) ? -Infinity : parsed,
      });
    }
    items.sort((a, b) => b.time - a.time);
    const titleOf = chatTitles(items);
    return {
      chats: items.slice(0, 30).map(({ agent, project, updatedAt }) => ({
        id: agent.id,
        title: titleOf({ agent, project }),
        place: placeFromCwd(agent.cwd),
        state: chatState(agent),
        updatedAt,
      })),
    };
  });
}

// The workspace to archive together with a chat, or "" to archive only the chat. Never one that Paseo
// could delete a folder for (worktrees, managed folders), nor one that something else still uses.
async function ownWorkspace(call, chatId) {
  const { agent, project } = await call(
    { type: "fetch_agent_request", agentId: chatId },
    "fetch_agent_response",
  );
  const id = agent?.workspaceId;
  const checkout = project?.checkout;
  if (!id || !checkout || checkout.isPaseoOwnedWorktree) return "";
  if (checkout.mainRepoRoot && checkout.mainRepoRoot !== checkout.worktreeRoot) return "";

  const { workspace } = await call(
    { type: "fetch_workspace_request", workspaceId: id },
    "fetch_workspace_response",
  );
  if (!workspace?.projectId || workspace.workspaceKind === "worktree" || workspace.worktreeSlug) return "";
  if (workspace.scripts?.some((script) => script.lifecycle === "running")) return "";

  const entries = await pages(
    call,
    { type: "fetch_agents_request", filter: { workspaceId: id, includeBackground: true } },
    "fetch_agents_response",
  );
  const agents = entries.map((entry) => entry.agent).filter((a) => a.workspaceId === id && !a.archivedAt);
  // The chat's own subagents, at any depth, go with it. Anything else keeps the workspace open.
  const family = new Set([chatId]);
  for (let size = 0; size !== family.size; ) {
    size = family.size;
    for (const a of agents) if (family.has(a.labels?.[PARENT])) family.add(a.id);
  }
  return agents.every((a) => family.has(a.id)) ? id : "";
}

export async function archiveChat(config, chatId) {
  return withSession(config, async (call) => {
    try {
      const workspaceId = await ownWorkspace(call, chatId);
      if (workspaceId) {
        // Archives the chat too, as one step that Paseo can undo.
        const payload = await call(
          { type: "archive_workspace_request", workspaceId },
          "archive_workspace_response",
        );
        if (payload.archivedAt && !payload.error) return { id: chatId };
      }
    } catch {
      // Tidying up is optional: the chat itself is archived below, or that reports the problem.
    }
    await notSent(call({ type: "archive_agent_request", agentId: chatId }, "agent_archived"));
    return { id: chatId };
  });
}
