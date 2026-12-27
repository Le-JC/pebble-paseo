import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOffer, withSession } from "../phone/relay.js";
import { fakePaseo } from "./fake-paseo.mjs";

const archive = { archive_agent_request: ({ agentId }) => ({ type: "agent_archived", payload: { agentId, archivedAt: "2026-01-01T00:00:00Z" } }) };
const callArchive = (call) => call({ type: "archive_agent_request", agentId: "a1" }, "agent_archived");
function use(options) {
  const server = fakePaseo(options);
  globalThis.WebSocket = server.WebSocket;
  return server;
}

test("parses links and bare codes, refuses anything else", () => {
  const { link, config } = fakePaseo();
  const expected = { serverId: config.serverId, daemonPublicKeyB64: config.daemonPublicKeyB64 };
  assert.deepEqual(parseOffer(link), expected);
  assert.deepEqual(parseOffer(" " + link.split("#offer=")[1] + "\n"), expected);
  for (const bad of ["", "hello", null, "https://app.paseo.sh/#offer=AAAA"]) {
    assert.throws(() => parseOffer(bad), { code: "OFFER" });
  }
  const other = Buffer.from(JSON.stringify({ v: 2, serverId: "s", daemonPublicKeyB64: "k", relay: { endpoint: "evil.example:443", useTls: true } })).toString("base64url");
  assert.throws(() => parseOffer(other), { code: "OFFER" });
});

test("completes an encrypted request and closes the connection", async () => {
  const server = use({ handlers: archive });
  const result = await withSession(server.config, callArchive);
  assert.equal(result.agentId, "a1");
  assert.equal(server.state.error, undefined);
  assert.equal(server.state.closed, 1);
});

test("runs several requests over one connection", async () => {
  const server = use({ handlers: archive });
  await withSession(server.config, async (call) => { await callArchive(call); await callArchive(call); });
  assert.equal(server.requests.length, 2);
  assert.equal(server.state.connections, 1);
});

test("reports a wrong password", async () => {
  const server = use({ password: "right" });
  await assert.rejects(withSession({ ...server.config, password: "wrong" }, callArchive), { code: "AUTH" });
});

test("refuses a different server", async () => {
  const server = use();
  await assert.rejects(withSession({ ...server.config, serverId: "srv_other" }, callArchive), { code: "IDENTITY" });
});

test("marks a request lost in flight as possibly sent", async () => {
  const server = use({ handlers: { archive_agent_request: () => "drop" } });
  await assert.rejects(withSession(server.config, callArchive), { code: "CONNECTION", sent: true });
});

test("surfaces server errors", async () => {
  const server = use({ handlers: { archive_agent_request: () => ({ type: "rpc_error", payload: { error: "nope" } }) } });
  await assert.rejects(withSession(server.config, callArchive), { code: "RPC", message: "nope" });
});
