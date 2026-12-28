# AGENTS.md

"Paseo chat" is a Pebble watch app plus its phone plugin, in one `.pbw`. It lets the user talk to agents on one Paseo server from the watch. GPL-3.0.

**Never copy code from `coredevices/pebble-apps`** (it has no licence). Write from the docs: https://developer.repebble.com/llms.txt and Paseo's npm packages.

## Layout

| Path | Runs on | What |
|---|---|---|
| `phone/*.js` | phone plugin runtime | ES modules, bundled by esbuild into `src/plugin/index.js` (generated, git-ignored) |
| `src/config.html` | phone settings page | one self-contained file, no external resources |
| `bridge/*.js` | phone (PebbleKit JS), while the watch app is open | CommonJS, bridges the watch and the plugin; converted by esbuild into `src/pkjs/index.js` (generated), because the SDK bundler cannot parse async functions |
| `src/c/*.c` | watch | C99, Pebble SDK 4.44 |
| `test/*.test.mjs` | Node | `node --test`; `test/fake-paseo.mjs` is a fake server with real encryption and schemas |

## Commands

- `npm test`: JS tests
- `scripts/build.sh`: bundles the plugin and builds `build/pebble-paseo.pbw`
- `scripts/build.sh --test`: builds `build/paseo-chat-test.pbw`, a separate app ("Paseo test", its own id and settings) that installs next to the published one
- `scripts/build.sh --demo`: same with canned replies, for the emulator (which has no phone plugins). Never ship a demo build

## Releases

Every push to `main` runs `.github/workflows/publish.yml` on GitHub: tests and build. When the version in `package.json` is not in the Pebble appstore yet, the run then waits for the owner's approval (GitHub environment `appstore`) and releases it live. The appstore has no review of its own. Never remove the approval.

To release: raise the version in `package.json` and `package-lock.json`, and add a line `x.y.z: notes for users` at the top of the release notes in `store/listing.md`. A version can't be used twice. Keep the workflow's file name and branch: the appstore only accepts those.

## Rules

- No new dependencies.
- The plugin runtime has NO timers (`setTimeout`, `setInterval`), no DOM and no Node APIs. It starts fresh for each request: keep state in `Pebble.secureStorage` only.
- Never resend a chat message automatically. An error with `sent: true` means the server may already have it.
- Never log or return the pairing link, public key or password.
- Watch colors come from `src/c/theme.c`, which follows the watch's dark mode setting; never hard-code a background or text color. It calls firmware functions that SDK 4.44 lacks through the firmware's function table, only on firmware 4.45 or later. The emulator shipped with the SDK has no dark mode: test with the `qemu_<platform>` images of a PebbleOS release.
- UI text: short plain English, sentence case.

## Settings (`phone/settings.js`)

One JSON document in `Pebble.secureStorage`, key `paseo-chat.settings`:
`{ serverId, daemonPublicKeyB64, routeId?, clientId, password, hostname, directory, profileId }`.
`directory` is an absolute path on the server; `profileId` is a Paseo agent profile id. Both are `""` when not chosen.

## Plugin actions (called by pkjs with `Pebble.invokeAction`)

Success: `respond.ok({ text: JSON.stringify(result) })`. Failure: `respond.error(code, message)`, code `AUTH_REQUIRED` (not paired, wrong password), `INVALID_ARGS`, or `UNKNOWN`. When the message may already have reached the server, the error message starts with `MAYBE_SENT: `.

| Action | Args | Result |
|---|---|---|
| `start_chat` | `message` | `{ id, title }` |
| `send_message` | `chat_id`, `message` | `{ id }` |
| `wait_reply` | `chat_id` | `{ id, state, text }`; state `done`, `working` (40 s passed), `approval` or `error`; text is the last reply, `""` while working |
| `list_chats` | none | `{ chats: [{ id, title, place, state, updatedAt }] }`, newest first, at most 30; `title` is the workspace name shown in Paseo, or the agent title when the workspace has no name; state `idle`, `working`, `approval` or `error` |
| `archive_chat` | `chat_id` | `{ id }`; also archives the workspace when only this chat (and its subagents) uses it, never a worktree, a folder managed by Paseo, or one with a running script |

## Watch messages (AppMessage)

Keys: `Op`, `Req`, `Index`, `Total`, `Flag` (int32); `Id`, `Title`, `Sub`, `Text` (cstring).
`Req` is a number the watch increases for each request. Replies carry the same `Req`; the watch ignores any other `Req`, and pkjs stops working on older ones.

Watch to phone:

| Op | Name | Fields |
|---|---|---|
| 1 | ASK (new chat) | `Text` |
| 2 | SEND | `Id`, `Text` |
| 3 | LIST | |
| 4 | OPEN | `Id` |
| 5 | ARCHIVE | `Id` |
| 6 | CANCEL (screen closed) | |

Phone to watch:

| Op | Name | Fields |
|---|---|---|
| 10 | CHAT (message accepted, or chat opened) | `Id`, `Title` |
| 11 | REPLY part | `Index`, `Total`, `Text` (at most 400 bytes) |
| 12 | STATE | `Flag`: 0 done, 1 working, 2 needs approval, 3 agent error |
| 13 | ITEM of the list | `Index`, `Total`, `Id`, `Title`, `Sub`, `Flag` (0 idle, 1 working, 2 approval, 3 error); an empty list is one ITEM with `Total` 0 |
| 14 | DONE (archived) | `Id` |
| 15 | ERROR | `Text`, `Flag`: 1 when the message may already have been sent |
| 16 | READY (pkjs started, `Req` 0) | |

`bridge/ui.js` turns the cards in a reply (`ui` and `app` code blocks, drawn by Paseo) into plain text before `bridge/text.js` strips Markdown and applies the limits. A card must never fail a reply or show as code.

Limits in UTF-8 bytes, never cutting a character: `Id` 63, `Title` 63, `Sub` 47, error `Text` 200, one whole reply 4000 (then "… More in Paseo."). Dictated text is at most 511 bytes.

## Settings page messages (`src/config.html` to `phone/main.js`)

`Pebble.sendMessage("plugin", message)` resolves with the reply. Every reply is a STATUS, or `{ error }` with a sentence for the user.

STATUS: `{ paired: false }`, or `{ paired: true, hostname, hasPassword, directory, profileId, directories: [{ path, label }], profiles: [{ id, name, detail }] }`. When the server can't be reached, the lists are empty and `problem` holds a sentence for the user.

| Message | Meaning |
|---|---|
| `{ type: "status" }` | Read the settings and refresh both lists |
| `{ type: "pair", link, password }` | Connect with a pairing link. An empty `link` keeps the saved server and changes only the password |
| `{ type: "save", directory, profileId }` | Save the defaults |
| `{ type: "forget" }` | Delete all settings on this phone |
