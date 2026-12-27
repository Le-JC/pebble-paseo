// Encrypted connection to a Paseo server through relay.paseo.sh.
import { openClientSecureChannel } from "@getpaseo/relay/e2ee";

const RELAY_ENDPOINTS = ["relay.paseo.sh:443", "relay.paseo.sh"];

export class PaseoError extends Error {
  // code: OFFER | CONNECTION | AUTH | REJECTED | IDENTITY | RPC
  // sent: true when the request that failed may already have reached the server.
  constructor(code, message, sent = false) {
    super(message);
    this.code = code;
    this.sent = sent;
  }
}

export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// Accepts the full pairing link or only the code after "#offer=".
export function parseOffer(text) {
  const code = String(text ?? "").trim().split("#offer=").pop();
  let offer;
  try {
    const base64 = code.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    offer = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new PaseoError("OFFER", "This is not a Paseo pairing link.");
  }
  const relay = offer?.relay;
  if (![2, 3].includes(offer?.v) || !offer.serverId || !offer.daemonPublicKeyB64) {
    throw new PaseoError("OFFER", "This pairing link is not supported. Update the app or Paseo.");
  }
  if (!RELAY_ENDPOINTS.includes(relay?.endpoint) || relay.useTls === false) {
    throw new PaseoError("OFFER", "Only the relay.paseo.sh relay is supported.");
  }
  if (offer.v === 3 && !relay.routeId) {
    throw new PaseoError("OFFER", "This pairing link is incomplete.");
  }
  return {
    serverId: offer.serverId,
    daemonPublicKeyB64: offer.daemonPublicKeyB64,
    ...(offer.v === 3 ? { routeId: relay.routeId } : {}),
  };
}

function relayUrl({ serverId, routeId }) {
  return `wss://relay.paseo.sh/ws?serverId=${encodeURIComponent(routeId ?? serverId)}&role=client&v=2`;
}

// Opens one connection, runs work(call, serverInfo), then closes it.
// call(request, responseType) resolves with the response payload.
export function withSession(config, work) {
  return new Promise((resolve, reject) => {
    const pending = new Map();
    let channel;
    let ready = false;
    let finished = false;
    let connectionLost = false;

    const socket = new WebSocket(relayUrl(config));
    socket.binaryType = "arraybuffer";

    function finish(settle, value) {
      if (finished) return;
      finished = true;
      for (const waiter of pending.values()) {
        waiter.reject(new PaseoError("CONNECTION", "The connection to Paseo was lost.", true));
      }
      pending.clear();
      socket.close();
      settle(value);
    }
    const fail = (code, message) => finish(reject, new PaseoError(code, message));
    const lost = () => {
      if (connectionLost) return;
      connectionLost = true;
      if (!ready) return fail("CONNECTION", "Could not reach your Paseo server.");
      // work() is running: its request in flight rejects, and it decides what to report.
      for (const waiter of pending.values()) {
        waiter.reject(new PaseoError("CONNECTION", "The connection to Paseo was lost.", true));
      }
      pending.clear();
    };

    function call(message, responseType) {
      if (finished || connectionLost) return Promise.reject(new PaseoError("CONNECTION", "The connection is closed."));
      const requestId = randomId();
      return new Promise((resolveCall, rejectCall) => {
        pending.set(requestId, { responseType, resolve: resolveCall, reject: rejectCall });
        channel
          .send(JSON.stringify({ type: "session", message: { ...message, requestId } }))
          .catch(lost);
      });
    }

    function receive(data) {
      if (finished || typeof data !== "string") return;
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      const message = frame?.type === "session" ? frame.message : frame;
      const payload = message?.payload;
      if (message?.type === "hello.rejected") {
        return /password/i.test(message.reason)
          ? fail("AUTH", "The Paseo password is missing or wrong.")
          : fail("REJECTED", "Paseo refused this connection.");
      }
      if (!ready) {
        if (message?.type !== "status" || payload?.status !== "server_info") return;
        if (payload.serverId !== config.serverId) {
          return fail("IDENTITY", "A different Paseo server answered. Pair again.");
        }
        ready = true;
        Promise.resolve()
          .then(() => work(call, payload))
          .then(
            (value) => finish(resolve, value),
            (error) => finish(reject, error),
          );
        return;
      }
      const waiter = pending.get(payload?.requestId);
      if (!waiter) return;
      if (message.type === "rpc_error") {
        pending.delete(payload.requestId);
        waiter.reject(new PaseoError("RPC", payload.error));
      } else if (message.type === waiter.responseType) {
        pending.delete(payload.requestId);
        waiter.resolve(payload);
      }
    }

    const transport = {
      send: (data) => socket.send(data),
      close: () => socket.close(),
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    socket.onmessage = ({ data }) =>
      transport.onmessage?.({ data, isBinary: typeof data !== "string" });
    socket.onerror = lost;
    socket.onclose = ({ code, reason }) => {
      transport.onclose?.(code, reason);
      lost();
    };
    socket.onopen = async () => {
      try {
        channel = await openClientSecureChannel(transport, {
          daemonPublicKeyB64: config.daemonPublicKeyB64,
          minimumMode: "protected",
          events: { onmessage: receive, onclose: lost, onerror: lost },
        });
        await channel.send(
          JSON.stringify({
            type: "hello",
            clientId: config.clientId,
            clientType: "mobile",
            protocolVersion: 1,
            capabilities: { hello_rejection: true, evolvable_hello_rejection: true },
            ...(config.password ? { auth: { kind: "password", password: config.password } } : {}),
          }),
        );
      } catch {
        lost();
      }
    };
  });
}
