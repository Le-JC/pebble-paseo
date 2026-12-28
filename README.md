# Paseo chat

Talk to your [Paseo](https://paseo.sh) agents from a Pebble watch.

- **New chat**: say a question, read the answer, then press Select to continue.
- **Chats**: your active chats, most recent first. Open one to continue it, or hold Select to archive it.
- **Dark mode**: the app follows the dark mode setting of your watch (PebbleOS 4.45 or later).
- **Shortcut**: opened from a Quick Launch button, the app starts listening at once.

It connects to one Paseo server. New chats use the default directory and agent profile that you choose on your phone.

This is an independent project. It is not made by Paseo, Core Devices or the author of the "Paseo" app in the Pebble appstore.

![A reply](store/screenshots/emery_1-reply.png) ![The chat list](store/screenshots/emery_3-chats.png)

## What you need

- A Pebble watch with a microphone: Pebble Time, Time Steel, Time Round, Pebble 2 (HR), Pebble 2 Duo, Pebble Time 2 or Pebble Round 2.
- The current Pebble phone app, with plugin support.
- A running Paseo server with its relay turned on. The app was written for Paseo 0.22.

### Tested devices

The app is used on a real Pebble Time 2 with an Android phone. The other watches were only checked in the emulator, and iPhone has not been tested yet. Reports from other devices are welcome.

## Set up

1. Install [Paseo chat from the Pebble appstore](https://apps.repebble.com/e31b4804704e4eda913232d7), then open its settings in the Pebble phone app.
2. On the computer that runs Paseo, run `paseo daemon pair`. Copy the pairing link into **Pairing link**. If your server has a password, enter it too, then tap **Pair**.
3. Under **Defaults**, choose a directory and an agent profile, then tap **Save**.
4. For the shortcut: on the watch, open the Quick Launch settings and assign **Paseo chat** to a button. Holding that button on the watchface starts a new chat.

Pebble's Quick Launch opens an app, not an action inside it. The app therefore treats every Quick Launch as "ask a new question". Press Back while it listens to close it.

## Good to know

- If an agent needs an approval, the watch tells you. Approve it in Paseo.
- Cards in replies are shown as plain text. A button appears as `[its label]`: say it as your answer. Charts and tables become lists; diagrams and file changes say "open in Paseo".
- Archiving a chat also archives its Paseo workspace if nothing else uses it, which closes the workspace's terminals. Worktrees are left alone. You can restore it in Paseo.
- Long replies are cut at about 4000 bytes, ending with "More in Paseo".
- If the connection drops while sending, the app says the message may already have been sent. It never sends a message again by itself.

## Privacy

Your phone talks to your server through `relay.paseo.sh`, with Paseo's end-to-end encryption. The pairing link's key and your password stay in the plugin's secure storage on your phone. **Forget this server** deletes them. Speech is turned into text by the Pebble app's own dictation service.

Anyone with your pairing link (and password, if set) can control your Paseo server. Keep both private.

## Build

You need Node 22 or later, and the [Pebble SDK](https://developer.repebble.com/sdk/) 4.44.

```sh
npm ci
npm test
scripts/build.sh
pebble install --phone <your phone's IP address>
```

The app is written to `build/pebble-paseo.pbw`. `scripts/build.sh --demo` builds a version with canned replies for the emulator; never publish that one. `AGENTS.md` describes the code and the messages between the watch, the phone and the plugin.

## Licence

[GPL-3.0](LICENSE). The plugin includes parts of [Paseo's relay package](https://www.npmjs.com/package/@getpaseo/relay) (Apache-2.0) and its dependencies.
