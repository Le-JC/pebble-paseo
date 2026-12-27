// The Pebble plugin runtime has no JavaScript timers. The relay library only uses an interval to
// repeat its first handshake message, so doing nothing is safe: Pebble enforces the deadline.
export function setInterval() {
  return null;
}
export function clearInterval() {}
