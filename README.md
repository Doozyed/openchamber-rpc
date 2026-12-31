# openchamber-rpc

Discord Rich Presence for **OpenChamber** and **OpenCode** â€” one tiny daemon, one card, that follows whichever client you are using, with live model, project, tool and token stats, and its own icon set for each client.

[![npm](https://img.shields.io/npm/v/openchamber-rpc)](https://www.npmjs.com/package/openchamber-rpc)
[![license](https://img.shields.io/npm/l/openchamber-rpc)](LICENSE)
[![node](https://img.shields.io/node/v/openchamber-rpc)](package.json)
[![site](https://img.shields.io/badge/site-doozyed.github.io%2FRpcMasters-blue)](https://doozyed.github.io/RpcMasters/)

<p>
  <img src="assets/openchamber-thinking.gif" width="96" alt="OpenChamber thinking icon">
  <img src="assets/openchamber-working.gif" width="96" alt="OpenChamber working icon">
  <img src="assets/openchamber-idle.png" width="96" alt="OpenChamber idle icon">
</p>
<p>
  <img src="assets/opencode-thinking.gif" width="96" alt="OpenCode thinking icon">
  <img src="assets/opencode-working.gif" width="96" alt="OpenCode working icon">
  <img src="assets/opencode-idle.png" width="96" alt="OpenCode idle icon">
</p>

OpenChamber and OpenCode share one engine: the same server, the same database (`opencode.db`), the same work. Which one you are looking at is only a question of which front end wrote the session. **openchamber-rpc detects that per session** and switches the card name, the icons and the branding with it:

| You are using | Card name | Icons |
| --- | --- | --- |
| OpenChamber | `OpenChamber` | the cube â€” <img src="assets/openchamber-idle.png" width="18" valign="middle" alt=""> white hexagon frame with a gray top face on a dark tile; the tile turns blue while working |
| OpenCode | `OpenCode` | the frame â€” <img src="assets/opencode-idle.png" width="18" valign="middle" alt=""> white rectangle with the gray inner block on a dark tile; the tile turns orange while working |

No plugins, no config for the clients themselves, zero npm dependencies, no Discord bot â€” just the Discord desktop app you already have running.

---

## What shows up on your profile

While a turn is running:

```
OpenChamber
Working in Vexia Bot
DeepSeek V4.1 Flash Â· running git status
â± 01:12
```

or, for an OpenCode session:

```
OpenCode
Thinking in notes
GPT-6.3 Astra Â· high effort
â± 00:04
```

- **Working** â€” a tool is executing. The line after the model names the tool in plain words: `running git status`, `editing App.tsx`, `reading config.json`, `searching the code`, `fetching example.com`, `running node`, `subagent: explore the repo`, `compacting context`, `responding`, â€¦
- **Thinking** â€” the model is reasoning, between tool calls or before its first one.
- **Idle** â€” the last turn finished. The card rests on `Idle in Vexia Bot` and cycles every 12 s to `This chat Â· 1.8M tokens` with the input / output / thinking split. After `staleMin` minutes without any session writes (default 10) the card clears itself.
- The big image is an animated GIF: pulsing dots while thinking, the client's glyph bouncing with a little glow under it while working.
- The hover text under the image carries the session counters: `DeepSeek V4.1 Flash Â· max effort Â· 2.1M tokens` / `Reasoning with DeepSeek V4.1 Flash` / `1.8M tokens in this chat`.

Nothing is sent to any server of ours â€” the daemon reads the local database and talks to Discord over its local socket.

## Requirements

- **Node.js 22.5 or newer** (uses the built-in `node:sqlite`; no native modules to compile)
- **Windows, macOS or Linux** — autostart is the registry `Run` key on Windows, a LaunchAgent on macOS and a systemd user unit on Linux (`systemctl --user`). Windows and Linux (Node 24, Debian container) were exercised end-to-end; the macOS LaunchAgent is implemented but untested.
- **Discord desktop app running** on the same machine (RPC does not work through the web client or on phones)
- **OpenChamber** and/or **OpenCode** installed, with at least one session in the last `staleMin` minutes when you want the card to show
- A Discord **Application ID** of your own (free, takes a minute â€” see below)

## Install

One command, no clone:

```bash
npx -y openchamber-rpc setup
```

or install it globally and run setup:

```bash
npm install -g openchamber-rpc
openchamber-rpc setup
```

`setup` installs the package globally when run through `npx` (so autostart keeps working after the npx cache is cleaned), writes `~/.openchamber-rpc/config.json`, registers autostart (Windows `Run` key, macOS LaunchAgent, Linux systemd user unit â€” Linux needs `systemctl --user`), and starts the daemon.

From a clone (development or your own fork):

```bash
git clone https://github.com/Doozyed/openchamber-rpc.git
cd openchamber-rpc
node bin/openchamber-rpc.js setup
node --test test/
```

That's it for the daemon. Now give it a face.

## Your Discord application (the Application ID)

Discord only shows a Rich Presence for a registered application, and shows that application's name/icon in the activity and as the badge in voice channels. Create one â€” it is free and takes a minute:

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) â†’ **New Application**.
2. Name it `OpenChamber` and upload [`assets/openchamber-app-icon.png`](assets/openchamber-app-icon.png) as the app icon (or name it `OpenCode` with [`assets/opencode-app-icon.png`](assets/opencode-app-icon.png) â€” see the note below).
3. Copy the **Application ID** from the General Information page.
4. Tell openchamber-rpc about it and restart:

```bash
openchamber-rpc client 123456789012345678
openchamber-rpc restart
```

> **One application per client ID.** The card name (`OpenChamber` / `OpenCode`) and the card's large image switch per session, but the little badge Discord paints next to you in a voice channel is the icon of the Discord application whose ID the daemon connects with, so it stays whatever you uploaded. Pick the icon of the client you use most. Nothing else in the card depends on which app icon you uploaded â€” the `openchamber-*` / `opencode-*` artwork in `assets/` is what the card itself shows.

The daemon only needs the ID while connecting. If the ID is missing or wrong, `openchamber-rpc doctor` says so and the card stays off; everything else (session detection, stats) still works.

## Commands

```
openchamber-rpc setup            Install (globally when run via npx), write config, add autostart, start the daemon
openchamber-rpc start            Start the daemon
openchamber-rpc stop             Stop the daemon and clear the Discord card
openchamber-rpc restart          Stop, then start
openchamber-rpc status           Show daemon, Discord and live session state
openchamber-rpc preview          Print the card that would be sent right now
openchamber-rpc private [on|off] Hide project names on the card
openchamber-rpc client [id]      Show or set the Discord application id used for the card
openchamber-rpc doctor           Check everything the daemon needs
openchamber-rpc uninstall        Stop the daemon and remove autostart (--purge deletes config/logs too)
openchamber-rpc version          Print the version
openchamber-rpc help             Show this help
```

`preview` is the fastest way to see what the daemon would send right now without touching Discord:

```bash
$ openchamber-rpc preview
{
  "name": "OpenChamber",
  "details": "Working in Vexia Bot",
  "state": "DeepSeek V4.1 Flash Â· running git status",
  "largeImageKey": "https://raw.githubusercontent.com/Doozyed/openchamber-rpc/main/assets/openchamber-working.gif",
  "largeImageText": "DeepSeek V4.1 Flash Â· max effort Â· 1.8M tokens",
  "startTimestamp": 1798645123456
}
```

## Configuration

`~/.openchamber-rpc/config.json` (the folder is overridden with `OPENCHAMBER_RPC_HOME`). Everything is optional; unknown keys are kept. `openchamber-rpc setup` creates it from `config.example.json`.

| Key | Default | Meaning |
| --- | --- | --- |
| `clientId` | `""` | Discord **Application ID** used for the RPC handshake. Set it with `openchamber-rpc client <id>`. |
| `appName` | `"auto"` | Name printed on the card. `"auto"` follows the detected client (`OpenChamber` / `OpenCode`); any other string is used for both. |
| `private` | `false` | Hide project / session titles; the second line falls back to the client name. |
| `showElapsed` | `true` | Show the running turn timer while working or thinking. |
| `pollMs` | `2000` | How often the database is checked for a new state. |
| `staleMin` | `10` | Clear the card once no session has been written for this many minutes, unless a turn is still running. |
| `minWriteGapMs` | `4000` | Minimum time between two card updates. |
| `maxWritesPerWindow` | `4` | Maximum card updates per `writeWindowMs`. |
| `writeWindowMs` | `20000` | Window for the limit above. Discord drops the whole presence if pushed past ~5 writes / 20 s. |
| `keepaliveSec` | `60` | Re-send an unchanged card after this many seconds; `0` turns it off. |
| `rotationMs` | `12000` | Idle cards cycle through their info frames at this interval. |
| `buttons` | `[]` | Up to 2 link buttons: `[{ "label": "â€¦", "url": "https://â€¦" }]`. |
| `images.openchamber` | cube icons | `{ idle, thinking, working }` URLs for OpenChamber sessions. |
| `images.opencode` | frame icons | `{ idle, thinking, working }` URLs for OpenCode sessions. |

A custom mirror for the icons is just three URLs per client:

```json
{
  "images": {
    "openchamber": {
      "idle": "https://example.com/oc-idle.png",
      "thinking": "https://example.com/oc-thinking.gif",
      "working": "https://example.com/oc-working.gif"
    },
    "opencode": {
      "idle": "https://example.com/code-idle.png",
      "thinking": "https://example.com/code-thinking.gif",
      "working": "https://example.com/code-working.gif"
    }
  }
}
```

## How it works

- **Source of truth: the OpenCode server database.** `node:sqlite` in read-only mode opens `~/.local/share/opencode/opencode.db` (also checked: `$XDG_DATA_HOME/opencode/opencode.db`, on Windows `%LOCALAPPDATA%\opencode\opencode.db`, on macOS `~/Library/Application Support/opencode/opencode.db`; overridable with `OPENCODE_DB` or `OPENCODE_DATA_DIR`). Nothing in the database is ever modified.
- **Which client wrote a session.** OpenChamber tags its sessions with an `openchamber` key in `session_v2.metadata` (its turn/recap/permission state) and keeps ad-hoc chats under `.../openchamber/chats/<date>/session-<id>`. A session carrying either marker is `OpenChamber`; every other session in the shared database is `OpenCode`. That is the whole rule â€” no process scanning, no window titles, no config.
- **Which session is live.** `time_busy > time_idle` (the same rule OpenCode's own session projector uses for "running"). A busy session always wins over an idle one, top-level sessions beat subagent children, and silence clears the card after `staleMin` minutes.
- **What the session is doing.** For a busy session the daemon reads the newest message: a running tool part gives **working** plus the tool label; a trailing reasoning part or a fresh user/server-side message gives **thinking**; a trailing text part gives **responding**; a running compaction gives **compacting context**. Idle sessions land on the resting card.
- **Discord transport.** Zero-dependency IPC client: named pipes `\\?\pipe\discord-ipc-0â€¦9` on Windows, `$TMPDIR/discord-ipc-N` (and flatpak/snap dirs) on Linux/macOS. Handshake, `SET_ACTIVITY`, clearing on exit, backoff and reconnect all handled; writes are paced (`minWriteGapMs` / `maxWritesPerWindow` / `keepaliveSec`).

## Troubleshooting

- `openchamber-rpc doctor` â€” Node version, config, database path and newest session, client id, Discord socket, daemon, autostart, icon URLs.
- `openchamber-rpc status` â€” daemon state, Discord connection, the live session and what the card would show.
- **No card at all** â†’ Discord desktop not running, `clientId` not set, or no session written in the last `staleMin` minutes. Check `openchamber-rpc status`; `openchamber-rpc preview` should always print a card if a recent session exists.
- **`database` line says nothing found** â†’ check the path `doctor` prints, or point `OPENCODE_DB` at your `opencode.db`.
- **Card shows `OpenCode` icons for an OpenChamber session** â†’ the session has neither an `openchamber` metadata key nor an `openchamber/chats` directory; that is how OpenChamber wrote it.
- **Nothing after a Discord restart** â†’ the daemon reconnects on its own within a minute; `openchamber-rpc restart` forces it immediately.

## Uninstall

```bash
openchamber-rpc stop
openchamber-rpc uninstall          # stops the daemon, removes autostart
openchamber-rpc uninstall --purge  # also deletes ~/.openchamber-rpc (config, logs, state)
npm uninstall -g openchamber-rpc
```

## Credits & license

MIT. Built on a fork of [rar-file/claude-rpc](https://github.com/rar-file/claude-rpc) â€” the write pacing, reconnect strategy and activity field hygiene follow its work; the Claude session reader is replaced with an OpenCode/OpenChamber database reader, and the presence, icons and card design are new. The Discord IPC client is original to the claude-rpc family of tools (zero dependencies). Icon artwork is original to this project; the OpenCode mark follows the OpenCode project's logo, the OpenChamber cube follows the OpenChamber app icon.

See [LICENSE](LICENSE).
