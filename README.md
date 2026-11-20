# Nimblehand

**Let an AI agent drive the browser you are already signed into — and any Windows application — from one shell command.**

No virtual browser. No lost cookies. No restarting Edge with a debug flag.

[中文](README.zh-CN.md) · [![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org) [![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6?logo=windows&logoColor=white)](#requirements) [![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE) ![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

```bash
nimblehand browser snap        # interactive elements, with refs
nimblehand browser click @e12
nimblehand desktop app notepad
nimblehand desktop set @w4 "hello"
```

---

## Contents

- [Why this exists](#why-this-exists)
- [Requirements](#requirements)
- [Get started](#get-started)
  - [Option A — let your AI agent do it](#option-a--let-your-ai-agent-do-it)
  - [Option B — by hand](#option-b--by-hand)
- [Use it](#use-it)
  - [Browser](#browser)
  - [Desktop](#desktop)
- [Commands](#commands)
- [Refs and output](#refs-and-output)
- [How it works](#how-it-works)
- [Performance](#performance)
- [Security model](#security-model)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Community](#community)
- [Sponsor](#sponsor)
- [License](#license)

---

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

---

## Requirements

| | |
|---|---|
| Node.js | 22 or newer |
| OS | Windows 10 / 11 (browser channel also works on any OS with a Chromium browser) |
| Browser | Edge or Chrome, already signed in — nothing to configure |

---

## Get started

There are three steps in total. Exactly one of them is manual, and it is a one-time browser action that no program is permitted to perform for you.

### Option A — let your AI agent do it

This project is built for agents, so the fastest install is to let the agent install itself. Copy the block below into any agent that can run shell commands (Claude Code, Codex, Cursor, …) and send it:

```text
Install and configure Nimblehand for me.

1. npm install -g nimblehand
2. nimblehand install
3. nimblehand browser tabs
4. nimblehand doctor

The only step I have to do myself is loading the browser extension:
edge://extensions → turn on Developer mode → Load unpacked → select the
`extension` folder inside the global npm module (find it with `npm root -g`).

Do everything else yourself. Verify with `nimblehand doctor`, fix what you
can on your own, and tell me exactly which steps are left for me. When it
works, show me the channels that are live and one command I can try.
```

The agent will install the CLI and the skill, start the daemon, and hand you a single browser step. Everything after that is automatic.

### Option B — by hand

#### 1. Install the CLI and the skill

```powershell
npm install -g nimblehand
nimblehand install
```

This puts `nimblehand` on `PATH` and copies the agent skill to `~/.claude/skills/nimblehand/`.

#### 2. Load the extension — the only manual step

Browsers deliberately forbid programs from installing extensions on their behalf. You do this once:

1. Open `edge://extensions` (Chrome: `chrome://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select the `extension` folder. Find it with:

   ```powershell
   npm root -g
   ```

   The folder is `<that path>\nimblehand\extension` — for example
   `C:\Users\you\AppData\Roaming\npm\node_modules\nimblehand\extension`.
5. Done. **Do not configure anything.** The popup shows `waiting for daemon`; that is expected.

#### 3. Start the daemon

```powershell
nimblehand browser tabs
```

That single command starts the daemon, and the extension finds it within about a second — no token to copy, no address to type. Run `nimblehand doctor`; the extension line should read `connected`.

**Pairing is automatic.** When the extension has no stored token, it asks the daemon for one on `http://127.0.0.1:47821/pair`. The daemon answers only when the request carries a browser-extension `Origin` — a header the browser sets and a web page cannot forge. Once paired, the token lives in `chrome.storage.local` and is reused forever.

> Why not pin one extension ID? Chrome honors the `key` field in `manifest.json`, so an ID can be derived from it; Edge ignores `key` for unpacked extensions and derives the ID from the folder path instead. Pinning an ID would therefore break on Edge. The local-process boundary is unchanged either way — any program that can read `~/.nimblehand/token` already wins, and a hostile extension has far more power than this endpoint.

#### The consent prompt is handled for you

On Edge 157 and later, a new CDP connection to the debug port makes the browser show an **"Allow remote debugging?"** bubble and hold the handshake until it is answered. Nimblehand answers it automatically:

- While a connection is pending, a concurrent watcher looks for that specific bubble and invokes its **Allow** button.
- The match is deliberately narrow — a button named exactly `Allow`/`允许`/`OK`, inside a browser window, whose ancestor context mentions remote debugging. No other dialog is reachable through this code path.
- Every click is logged in the command output, so you can always see it happened.

This is equivalent to you clicking Allow yourself for a tool you chose to install. If you would rather click it yourself, set `NIMBLEHAND_NO_AUTO_CONSENT=1` and Nimblehand will only report the prompt.

**The extension channel never produces this prompt at all**, because `chrome.debugger` is not governed by the remote-debugging gate. If the prompt bothers you, install the extension and it disappears forever.

#### Optional: start at login

Registering the daemon at login means any startup work happens at boot, not in the middle of a task:

```powershell
nimblehand daemon install
```

---

## Use it

The loop is always the same: **act, snapshot, verify**.

### Browser

```bash
nimblehand browser tabs        # * marks the active tab
nimblehand browser use 3       # or: use "Order" — title substring works
nimblehand browser snap        # interactive elements with @eN refs
nimblehand browser click @e5
nimblehand browser snap        # verify what changed
```

Reading, filling, navigating:

```bash
nimblehand browser text --max 4000        # visible page text, no refs
nimblehand browser js "document.title"    # any expression, JSON-returned
nimblehand browser fill @e3 "Jane Doe"    # focus, clear, insert
nimblehand browser key Enter              # or Ctrl+Enter to submit
nimblehand browser open https://example.com
nimblehand browser nav https://example.com
nimblehand browser wait ".result-table"   # selector, ref, or milliseconds
```

### Desktop

```bash
nimblehand desktop windows     # visible windows, numbered
nimblehand desktop use 2       # or: use "Calculator"
nimblehand desktop snap        # accessibility tree with @wN refs
nimblehand desktop click @w9
nimblehand desktop set @w4 "hello"
```

Prefer `click @wN` and `set @wN`: they wait for the target to exist and work even when the window is behind another. Use `desktop shot` plus coordinates only for canvas apps and anything that reports no tree.

---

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

Both channels accept `--via ext` and `--via cdp` to force one when both are live.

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

| Command | Purpose |
|---|---|
| `doctor` | Channel-by-channel health check |
| `pair` | Print the token (only needed for custom clients) |
| `install` | Install the agent skill |
| `daemon install` | Start the daemon at login |
| `daemon uninstall` | Remove the login entry |
| `stop` | Stop the daemon |

---

## Refs and output

`@eN` and `@wN` are bound to elements, not coordinates, so scrolling does not invalidate them. They are invalidated by navigation, DOM rebuilds, or a new snapshot.

Snapshots keep only interactive elements, which is why a 1752-node page becomes a 4 KB list. Add `--json` to any command for structured output when parsing; text stays text, so filter in the shell rather than pulling a whole page into context.

---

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

### The two browser channels

**Channel A — extension (recommended).** A thin Manifest V3 extension wraps `chrome.debugger` into a WebSocket tunnel. It needs no debug port, so Chromium never shows the remote-debugging prompt, and it survives restarts. Load it once; it pairs itself.

**Channel B — debug port (fallback).** Already have a browser running with `--remote-debugging-port=9222`? Nimblehand finds it through `DevToolsActivePort` and uses it automatically. No configuration.

The extension only dials `ws://127.0.0.1`, and a wrong token is rejected at the handshake. Uninstalling it removes the capability entirely.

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

---

## Performance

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

The gap between warm and cold is the browser handshake. Keeping the connection in the daemon is what removes it.

---

## Security model

- The daemon binds `127.0.0.1` only.
- Every connection must present the token from `~/.nimblehand/token` (mode 0600, generated on first run).
- WebSocket `Origin` must be a browser-extension origin; ordinary web pages are rejected.
- The extension requests `debugger` + `<all_urls>` because that is what driving an arbitrary tab requires. It is inert until you connect it.
- Nothing leaves the machine. There is no telemetry, no cloud, no account.

An agent with these commands can act as you in any logged-in site. Treat the token like a password, and stop the daemon (`nimblehand stop`) when you are done with a session.

---

## Troubleshooting

**"browser-awaiting-consent"** — only appears if you set `NIMBLEHAND_NO_AUTO_CONSENT=1`. Click **Allow** once, or switch to the extension channel to never see it again.

**"browser-connecting-timeout"** — a handshake hung past the retry budget. Check whether another tool is holding the debug connection (`netstat -ano | findstr :9222`); a browser serves one automation client at a time. The extension channel does not compete for that connection.

**"no-debug-port"** — no browser exposes a debug port and the extension is not connected. Run `nimblehand install`.

**Desktop clicks do nothing** — the target window is elevated and the CLI is not. Windows blocks unelevated processes from driving elevated ones. Run the terminal elevated as well.

**`unknown-op` after upgrading** — the daemon is running old code. It restarts automatically on the next command; if not, `nimblehand stop`.

**A control has no tree** — canvas apps and some Electron shells expose nothing. Use `desktop shot` and coordinates.

---

## Development

```bash
git clone https://github.com/miku1130/nimblehand.git
cd nimblehand
node test/run.js       # unit + end-to-end, no dependencies
node tools/make-icons.js
```

The test suite spins up a real daemon and a fake extension, so it exercises the full forwarding path without a browser.

```
bin/          CLI entry
src/          daemon, channels, commands
desktop/      PowerShell UI Automation bridge
extension/    Manifest V3 extension
skill/        the agent skill installed into ~/.claude/skills
test/         unit + end-to-end tests
tools/        icon generator
```

Issues and pull requests are welcome. If you hit a browser build that behaves differently, `nimblehand doctor --json` is the most useful thing to include.

---

## Community

Questions, bug reports, or just want to see what other people are building with it — join the group.

欢迎加入 AI 编程开源技术交流群：**1076144676**

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/qq-group.jpg" width="320" alt="QQ group 1076144676">
</p>

---

## Sponsor

If Nimblehand saved you some time, you can buy me a coffee. It goes straight into more browser builds tested and more late-night fixes.

如果这个项目帮你省下了时间，欢迎请我喝杯咖啡。

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/sponsor.png" width="320" alt="Sponsor">
</p>

---

## License

[MIT](LICENSE)
