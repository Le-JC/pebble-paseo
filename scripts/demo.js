// Demo replacement for the phone plugin: canned answers, no network. Built by `scripts/build.sh --demo`.
// Say (or `pebble transcribe`) "slow", "approval", "cards", "fail" or "lost" to see those states.
var waits = {};
var now = Date.now();
var chats = [
  ["demo-1", "Fix the login form", "website", "idle", 4],
  ["demo-2", "Why is the backup slow?", "homelab", "working", 26],
  ["demo-3", "Plan the garden sensors", "home-assistant", "approval", 180],
  ["demo-4", "Rename the invoice fields and update every report that uses them", "billing", "error", 1600],
  ["demo-5", "Résumé en français", "notes", "idle", 9000],
  ["demo-6", "Clean up old containers", "homelab", "idle", 30000],
].map(function (c) {
  return { id: c[0], title: c[1], place: c[2], state: c[3], updatedAt: new Date(now - c[4] * 60000).toISOString() };
});
var REPLY =
  "The backup is slow because it **compresses** every file again.\n\n" +
  "- Last night: 3 h 12 min\n- With incremental mode: about 20 min\n\n" +
  "I can turn on incremental mode and run a test tonight. Do you want me to?";
var CARDS =
  "Two backups need a look.\n\n```ui\nCard(\"Backups\", [Table([\"Name\", \"State\"], [[\"Photos\", Badge(\"failed\")], [\"Music\", Badge(\"late\")]]), Button(\"Run both\")])\n```";
var last = "";

function answer(call) {
  var args = call.args;
  if (call.action === "list_chats") return { chats: chats };
  if (call.action === "archive_chat") {
    chats = chats.filter(function (chat) { return chat.id !== args.chat_id; });
    return { id: args.chat_id };
  }
  if (call.action === "start_chat" || call.action === "send_message") {
    last = args.message.toLowerCase();
    if (last === "fail") throw { code: "UNKNOWN", message: "Could not reach your Paseo server." };
    if (last === "lost") throw { code: "UNKNOWN", message: "MAYBE_SENT: The connection dropped. Check Paseo before sending again." };
    waits.left = last === "slow" ? 3 : 1;
    return { id: args.chat_id || "demo-1", title: "Why is the backup slow?" };
  }
  var chat = chats.filter(function (c) { return c.id === args.chat_id; })[0] || chats[0];
  if (waits.left > 0) {
    waits.left -= 1;
    return { id: chat.id, title: chat.title, state: "working", text: "" };
  }
  if (last === "approval") return { id: chat.id, title: chat.title, state: "approval", text: "I need to restart the backup service." };
  if (last === "cards") return { id: chat.id, title: chat.title, state: "done", text: CARDS };
  if (last === "long") return { id: chat.id, title: chat.title, state: "done", text: new Array(60).join(REPLY + "\n\n") };
  return { id: chat.id, title: chat.title, state: "done", text: REPLY };
}

Pebble.invokeAction = function (call) {
  return new Promise(function (resolve) {
    setTimeout(function () {
      try {
        resolve({ ok: true, text: JSON.stringify(answer(call)) });
      } catch (error) {
        resolve({ ok: false, code: error.code || "UNKNOWN", message: error.message });
      }
    }, 700);
  });
};

require("../bridge/index.js");
