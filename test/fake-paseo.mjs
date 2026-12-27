// In-process stand-in for a Paseo server: real relay encryption, real protocol schemas, no network.
import { openDaemonSecureChannel, generateKeyPair, exportPublicKey } from "@getpaseo/relay/e2ee";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "@getpaseo/protocol/messages";

// handlers: { [requestType]: (request) => ({ type, payload }) | "drop" | undefined }
// "drop" closes the socket without answering. undefined never answers.
export function fakePaseo({ handlers = {}, password, serverId = "srv_test" } = {}) {
  const keys = generateKeyPair();
  const requests = [];
  const state = { connections: 0, closed: 0 };

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      state.connections += 1;
      state.url = url;
      const server = {
        send: async (data) => queueMicrotask(() => this.onmessage?.({ data })),
        close: (code = 1000, reason = "") => this.drop(code, reason),
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      this.server = server;
      this.pending = [];
      let channel;
      const reply = (message) => channel.send(JSON.stringify(message));
      const onmessage = async (raw) => {
        const frame = JSON.parse(raw);
        if (frame.type === "hello") {
          state.hello = frame;
          if (password && frame.auth?.password !== password) {
            return reply({ type: "hello.rejected", reason: "password_required" });
          }
          return reply({
            type: "session",
            message: { type: "status", payload: { status: "server_info", serverId, hostname: "test-host" } },
          });
        }
        const request = SessionInboundMessageSchema.parse(frame.message);
        requests.push(request);
        const answer = await handlers[request.type]?.(request);
        if (answer === "drop") return this.drop(1006, "");
        if (!answer) return;
        const message = { type: answer.type, payload: { ...answer.payload, requestId: request.requestId } };
        if (!answer.unchecked) SessionOutboundMessageSchema.parse(message);
        return reply({ type: "session", message });
      };
      setTimeout(() => {
        const opening = openDaemonSecureChannel(server, {
          daemonKeyPair: keys,
          events: { onmessage: (raw) => void onmessage(raw).catch((error) => { state.error = error; this.drop(1011, "test error"); }) },
        });
        opening.then((opened) => { channel = opened; }).catch(() => {});
        this.onopen?.();
      }, 0);
    }
    send(data) {
      setTimeout(() => this.server.onmessage?.({ data, isBinary: typeof data !== "string" }), 0);
    }
    drop(code, reason) {
      if (this.gone) return;
      this.gone = true;
      state.closed += 1;
      setTimeout(() => this.onclose?.({ code, reason }), 0);
    }
    close() {
      this.drop(1000, "");
    }
  }

  const config = { serverId, daemonPublicKeyB64: exportPublicKey(keys.publicKey), clientId: "test-client", password };
  const offer = {
    v: 2, serverId, daemonPublicKeyB64: config.daemonPublicKeyB64,
    relay: { endpoint: "relay.paseo.sh:443", useTls: true },
  };
  const link = "https://app.paseo.sh/#offer=" + Buffer.from(JSON.stringify(offer)).toString("base64url");
  return { WebSocket: FakeWebSocket, config, link, requests, state };
}
