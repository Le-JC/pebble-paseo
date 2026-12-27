// Settings stored on the phone in Pebble.secureStorage.
const KEY = "paseo-chat.settings";

export async function load() {
  const raw = await Pebble.secureStorage.getItem(KEY);
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function save(config) {
  const stored = {
    serverId: config.serverId,
    daemonPublicKeyB64: config.daemonPublicKeyB64,
    ...(config.routeId ? { routeId: config.routeId } : {}),
    clientId: config.clientId,
    password: config.password ?? "",
    hostname: config.hostname ?? "",
    directory: config.directory ?? "",
    profileId: config.profileId ?? "",
  };
  await Pebble.secureStorage.setItem(KEY, JSON.stringify(stored));
}

export async function clear() {
  await Pebble.secureStorage.removeItem(KEY);
}
