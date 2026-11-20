# Nimblehand

[中文](README.zh-CN.md)

One skill, two worlds: let an AI agent drive **the browser you are already signed into**, and **any Windows application**, from a single shell command.

No virtual browser. No losing cookies. No relaunching Edge with a debug flag.

```bash
nimblehand browser snap
nimblehand browser click @e12
nimblehand desktop click @w7
```

## Why this exists

Every browser automation stack forces the same trade-off:

| Approach | What it costs |
|---|---|
| Headless / Playwright-owned browser | Logs out. Every task starts at a login page. |
| Attach to your real browser over CDP | Needs `--remote-debugging-port`, and Edge 157 asks for consent **on every new connection** — including every time an automation process restarts |
| Screenshot + coordinates | Expensive in tokens, brittle on scroll, blind to structure |
| Windows UI Automation only | Cannot see inside a web page — a browser reports one opaque web area |

Nimblehand takes the two channels that actually work and puts them behind one interface:

- **Browser** — the real tab, real session, addressed by accessible element refs.
- **Desktop** — the real window, addressed through the Windows accessibility tree.

The agent gets short, deterministic commands. The user keeps their logins. Nothing is emulated.

## Install

Requires Node 22 or newer. Windows 10/11 for desktop commands.

```bash
npm install -g nimblehand
nimblehand install
```

`nimblehand install` copies the agent skill to `~/.claude/skills/nimblehand/` and prints the extension setup.

## Setup, end to end

There are three steps. Only the second one is manual, and it is a one-time browser action that no program is allowed to perform for you.

### 1. Install the CLI and the skill

```powershell
npm install -g nimblehand
nimblehand install
```

This puts `nimblehand` on `PATH` and copies the agent skill to `~/.claude/skills/nimblehand/`. Nothing else is needed for the debug-port channel.

### 2. Load the extension — the only manual step

Browsers deliberately forbid programs from installing extensions on their behalf. You do this once:

1. Open `edge://extensions` (Chrome: `chrome://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder:
   ```
   C:\Users\MIKUfan\Desktop\danzi\nimblehand\extension
   ```
   (or `<your npm global prefix>/node_modules/nimblehand/extension`)
5. Done. **Do not configure anything.** The popup shows `waiting for daemon`; that is expected.

### 3. Start the daemon

```powershell
nimblehand browser tabs
```

That single command starts the daemon, and the extension finds it within about a second — no token to copy, no address to type. Run `nimblehand doctor` and the extension should show `connected`.

**Pairing is automatic.** When the extension's stored token is empty, it asks the daemon for one on `http://127.0.0.1:47821/pair`. The daemon answers only when the request carries a browser-extension `Origin` — a header the browser sets and a web page cannot forge. Once paired, the token is stored in `chrome.storage.local` and reused forever.

> Why not pin one extension ID? Chrome honors the `key` field in `manifest.json`, so an ID can be derived from it; Edge ignores `key` for unpacked extensions and derives the ID from the folder path instead. Pinning an ID would therefore break on Edge. The local-process boundary is unchanged either way — any program that can read `~/.nimblehand/token` already wins, and a hostile extension has far more power than this endpoint.

### The consent prompt is handled for you

On Edge 157 and later, a new CDP connection to the debug port makes the browser show an **"Allow remote debugging?"** bubble and hold the handshake until it is answered. Nimblehand answers it automatically:

- While a connection is pending, a concurrent watcher looks for that specific bubble and invokes its **Allow** button.
- The match is deliberately narrow — a button named exactly `Allow`/`允许`/`OK`, inside a browser window, whose ancestor context mentions remote debugging. No other dialog is reachable through this code path.
- Every click is logged in the command output, so you can always see it happened.

This is equivalent to you clicking Allow yourself for a tool you chose to install. If you would rather click it yourself, set `NIMBLEHAND_NO_AUTO_CONSENT=1` and Nimblehand will only report the prompt.

**The extension channel never produces this prompt at all**, because `chrome.debugger` is not governed by the remote-debugging gate. If the prompt bothers you, install the extension and it disappears forever.

### Optional: start at login

Registering the daemon at login means any startup work happens at boot, not in the middle of a task:

```powershell
nimblehand daemon install
```

### What the token actually is

You may never see it, but it is worth knowing what protects the daemon:

- **Generated** on first use from the OS CSPRNG: `crypto.randomBytes(24).toString('hex')` — 48 hex characters, 192 bits.
- **Stored** in `~/.nimblehand/token`, mode `0600`, never transmitted off the machine.
- **Checked** on every WebSocket upgrade; a wrong token gets `401` and the socket is destroyed.
- **Printed** by `nimblehand pair` if you ever need it, for example to wire up a client other than the bundled extension.

**Rotating it** — deleting the file invalidates every existing pairing:

```powershell
nimblehand stop
Remove-Item ~\.nimblehand\token
nimblehand browser tabs   # mints a new token, starts the daemon
```

Then click **Reconnect** in the extension popup; it re-pairs itself.

Treat it as a password: anyone with this token and local access to your machine can drive every tab you are signed into.

## Two browser channels

The CLI never talks to the browser directly. A loopback daemon does, which is what makes commands fast and consent rare.

### Channel A — extension (recommended)

A thin Manifest V3 extension wraps `chrome.debugger` into a WebSocket tunnel. It needs no debug port, so Chromium never shows the remote-debugging prompt, and it survives restarts. Setup is in [Setup, end to end](#setup-end-to-end) above — load it once, and it pairs itself.

The extension only dials `ws://127.0.0.1`, and a wrong token is rejected at the handshake. Uninstalling it removes the capability entirely.

### Channel B — debug port (fallback)

Already have a browser running with `--remote-debugging-port=9222`? Nimblehand finds it through `DevToolsActivePort` and uses it automatically. No configuration.

> Chromium 136+ binds the debugging port to a non-default profile, and Edge 157 asks for consent on **every new CDP connection**. A short-lived CLI would therefore prompt you on every command. The daemon holds one connection and keeps it, so you answer once — when the daemon starts — and never again while it lives. That is why `nimblehand daemon install` registers it to start at login: the prompt happens once, at a moment you choose, not in the middle of a task.
>
> **The extension removes the prompt entirely.** `chrome.debugger` is governed by extension permissions, not by the remote-debugging gate, so channel A never asks.

Force a channel when both exist:

```bash
nimblehand browser tabs --via ext
nimblehand browser tabs --via cdp
```

## Quick start

```bash
nimblehand doctor              # check every channel

nimblehand browser tabs        # * marks the active tab
nimblehand browser use 3
nimblehand browser snap        # interactive elements with @eN refs
nimblehand browser click @e5
nimblehand browser snap        # verify what changed
```

Native apps:

```bash
nimblehand desktop windows
nimblehand desktop use 2       # or: use "Calculator"
nimblehand desktop snap        # accessibility tree with @wN refs
nimblehand desktop click @w9
nimblehand desktop set @w4 "hello"
```

## Commands

### browser

| Command | Purpose |
|---|---|
| `tabs` | List tabs; `*` marks the working one |
| `use <n\|id\|title>` | Switch the working tab |
| `open <url>` | New tab, becomes active |
| `close [n\|id]` | Close a tab |
| `snap [-i] [--all] [--max N]` | Snapshot with refs |
| `click <@eN>` | Click a ref (scrolls it into view first) |
| `fill <@eN> <text>` | Focus, clear, insert |
| `type <text>` | Type into the focused element (`--slow` for per-key events) |
| `key <combo>` | `Enter`, `Ctrl+Enter`, `Escape`, `ArrowDown` |
| `nav <url>` | Navigate and wait for load |
| `text [--max N]` | Visible page text |
| `js <expr>` | Evaluate an expression, JSON-encoded result |
| `shot [path]` | PNG screenshot |
| `wait <ms\|selector\|@eN>` | Wait for a condition |

### desktop

| Command | Purpose |
|---|---|
| `windows` | List visible windows |
| `use <n\|title>` | Select a window |
| `snap [--depth N] [--max N]` | Accessibility tree with refs |
| `click <@wN>` | Invoke / toggle / select, else a real mouse click |
| `set <@wN> <text>` | Write into a control |
| `type <text>` | Type into the focused control |
| `key <combo>` | e.g. `Ctrl+S` |
| `app <exe\|name>` | Launch and select |
| `shot [path]` | Capture the window |

### maintenance

```bash
nimblehand doctor             # channel-by-channel health check
nimblehand pair               # print the token (only needed for custom clients)
nimblehand install            # install the agent skill
nimblehand daemon install     # start the daemon at login
nimblehand daemon uninstall   # remove the login entry
nimblehand stop               # stop the daemon
```

## Refs

`@eN` and `@wN` are bound to elements, not coordinates, so scrolling does not invalidate them. They are invalidated by navigation, DOM rebuilds, or a new snapshot. Act, snapshot, verify — in that order.

`--json` on any command returns structured output for parsing.

## How it works

```mermaid
flowchart LR
    A[Agent] -->|one short command| B[nimblehand CLI]
    B -->|loopback WebSocket| C[daemon]
    C -->|A: chrome.debugger tunnel| D[extension]
    C -->|B: DevTools protocol| E[browser debug port]
    D --> F[real tab]
    E --> F
    B -->|PowerShell + .NET UIA| G[Windows accessibility tree]
    G --> H[native window]
```

- The **daemon** is the only long-lived process and the only holder of a browser connection. Every CLI call is one loopback round trip.
- The **extension** is a dumb tunnel: it forwards CDP methods and returns results. All logic lives in the CLI, so both channels behave identically.
- The **desktop channel** runs a small PowerShell script against the .NET UI Automation assemblies that ship with Windows — no Python, no pip, no native module.

## Measured on a real machine

Windows 11, Edge 157, i7, 14 tabs open:

| Action | Time |
|---|---|
| Browser command, warm daemon | **0.19 – 0.31 s** |
| Browser command, cold start | 1.6 – 4.8 s |
| `browser snap` (3.9 KB, 26 elements) | 0.28 s |
| `browser text` | 0.26 s |
| `desktop windows` | 0.85 s |
| `desktop snap` (Notepad, ~90 nodes) | 2.4 s |
| `desktop app` (launch + select) | 2.3 s |

Snapshots are compressed to interactive elements only, which is why a 1752-node page becomes a 4 KB list.

## Security model

- The daemon binds `127.0.0.1` only.
- Every connection must present the token from `~/.nimblehand/token` (mode 0600, generated on first run).
- WebSocket `Origin` must be a browser-extension origin; ordinary web pages are rejected.
- The extension requests `debugger` + `<all_urls>` because that is what driving an arbitrary tab requires. It is inert until you connect it.
- Nothing leaves the machine. There is no telemetry, no cloud, no account.

An agent with these commands can act as you in any logged-in site. Treat the token like a password, and stop the daemon (`nimblehand stop`) when you are done with a session.

## Troubleshooting

**"browser-awaiting-consent"** — only appears if you set `NIMBLEHAND_NO_AUTO_CONSENT=1`. Click **Allow** once, or switch to the extension channel to never see it again.

**"browser-connecting-timeout"** — a handshake hung past the retry budget. Check whether another tool is holding the debug connection (`netstat -ano | findstr :9222`); a browser serves one automation client at a time. The extension channel does not compete for that connection.

**"no-debug-port"** — no browser exposes a debug port and the extension is not connected. Run `nimblehand install`.

**Desktop clicks do nothing** — the target window is elevated and the CLI is not. Windows blocks unelevated processes from driving elevated ones. Run the terminal elevated as well.

**`unknown-op` after upgrading** — the daemon is running old code. It restarts automatically on the next command; if not, `nimblehand stop`.

**A control has no tree** — canvas apps and some Electron shells expose nothing. Use `desktop shot` and coordinates.

## Development

```bash
git clone https://github.com/miku1130/nimblehand.git
cd nimblehand
node test/run.js       # unit + end-to-end, no dependencies
node tools/make-icons.js
```

The test suite spins up a real daemon and a fake extension, so it exercises the full forwarding path without a browser.

## License

MIT
