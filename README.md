# Nimblehand

**Let an AI agent drive the browser you are already signed into — and any Windows application — from one shell command.**

No virtual browser. No lost cookies. No restarting Edge with a debug flag.

[中文](README.zh-CN.md) · [![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org) [![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6?logo=windows&logoColor=white)](#requirements) [![License](https://img.shields.io/badge/license-MIT%20%2B%20Apache--2.0-blue)](LICENSE) ![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

```bash
nimblehand browser snap        # interactive elements, with refs
nimblehand browser click @e12
nimblehand desktop app notepad
nimblehand desktop set @w4 "hello"
```

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/images/tab-group-strip.png" width="820" alt="The agent's tabs, collected into a purple nimblehand tab group">
</p>

<p align="center"><sub>Every tab the agent touches lands in one visible group — yours stay yours.</sub></p>

---

## Contents

- [Why this exists](#why-this-exists)
- [See it](#see-it)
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

## See it

**A real window, mid-task.** The agent opened two tabs; Edge filed them under a purple `nimblehand` group. Nothing about the rest of the window changes.

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/images/browser-window.png" width="760" alt="Edge window with a nimblehand tab group holding two tabs">
</p>

**A native app, driven by structure.** The agent clicked `1 2 × 3 4 =` through the Windows accessibility tree — no coordinates, no screenshots in the loop — then read `408` back from the same tree.

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/images/desktop-calculator.png" width="290" alt="Windows Calculator showing 12 × 34 = 408">
</p>

The commands that produced it:

```console
$ nimblehand browser open https://example.com --new-window
已打开 [786166271] https://example.com
$ nimblehand browser open https://developer.mozilla.org
已打开 [786166272] https://developer.mozilla.org

$ nimblehand desktop use "计算器"
已选中：计算器（hwnd 2298416）
$ nimblehand desktop snap
计算器
[@w24] Button "清除"
[@w32] Button "乘以"
[@w35] Button "等于"
[@w38] Button "一"
...
$ nimblehand desktop click @w38   # 1
已点击 @w38（Button "一"，方式 invoke）
$ nimblehand desktop snap | grep 显示为
        [@w12] Text "显示为 408"
```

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
edge://extensions → turn on Developer mode → Load unpacked → select
`%USERPROFILE%\.nimblehand\extension` (npm install puts a stable copy there).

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
4. Select this folder:

   ```
   %USERPROFILE%\.nimblehand\extension
   ```

   `nimblehand install` keeps a copy there on purpose. Browsers remember the
   *path* of an unpacked extension and silently remove it if that path ever
   disappears — loading straight from the npm module means the next
   `npm update`, or any cleanup of a temp folder, uninstalls it for you.
5. Done. **Do not configure anything.** The popup shows `waiting for daemon`; that is expected.

#### 3. Start the daemon

```powershell
nimblehand browser tabs
```

That single command starts the daemon, and the extension finds it within about a second — no token to copy, no address to type. Run `nimblehand doctor`; the extension line should read `connected`.

**Pairing is automatic.** When the extension has no stored token, it asks the daemon for one on `http://127.0.0.1:47821/pair`. Once paired, the token lives in `chrome.storage.local` and is reused forever.

The endpoint decides by *who can read the answer*, not by who sent the request:

- A **web page** making a cross-origin request always carries an `Origin` header (an `http(s)://` one, or `null`). Carrying one gets it a `403`, so the token never reaches page JavaScript.
- A page using `mode: 'no-cors'` can send the request, but the response is opaque — it cannot read the body.
- An **extension** that declares `host_permissions` has CORS bypassed by Chromium entirely: its `fetch` carries no `Origin` and needs no CORS header. "No Origin **and** a readable JSON body" is therefore something only an extension can produce.

> Why not pin one extension ID? An unpacked extension's ID is not stable: it can come from the manifest `key`, from the folder path, or change when the extension is reloaded. Pinning an ID breaks on exactly the machine where you least want it to. The process boundary is unchanged either way — anything that can read `~/.nimblehand/token` already wins, and a hostile extension has far more power than this endpoint.

#### The consent prompt is handled for you

On Edge 157 and later, a new CDP connection to the debug port makes the browser show an **"Allow remote debugging?"** bubble and hold the handshake until it is answered. Nimblehand answers it automatically:

- While a connection is pending, a concurrent watcher looks for that specific bubble and invokes its **Allow** button.
- The match is deliberately narrow — a button named exactly `Allow`/`允许`/`OK`, inside a browser window, whose ancestor context mentions remote debugging. No other dialog is reachable through this code path.
- Every click is logged in the command output, so you can always see it happened.

This is equivalent to you clicking Allow yourself for a tool you chose to install. If you would rather click it yourself, set `NIMBLEHAND_NO_AUTO_CONSENT=1` and Nimblehand will only report the prompt.

**The extension channel never produces this prompt at all**, because `chrome.debugger` is not governed by the remote-debugging gate. If the prompt bothers you, install the extension and it disappears forever.

#### Nothing else to start

There is no service to install and no daemon to run. **The first `nimblehand` command starts it**, and it stays up until the browser is closed or you run `nimblehand stop`. If it was stopped, the next command starts it again and waits for the extension to reconnect — measured at 1.6–1.7 s, against 0.13 s once warm.

`nimblehand daemon install` is optional: it registers the daemon at login so the very first command of the day is warm. Nothing about how the tool works depends on it.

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

Every tab the agent touches is pulled into a purple **`nimblehand` tab group**, so you can see at a glance which pages it is driving and which ones are yours. Tabs you already put in a group of your own are left exactly where they are — Nimblehand never rearranges your setup. Grouping is a visual label only; commands behave the same with or without it, and `browser tabs` marks members with `⟨nimblehand⟩`.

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

Prefer `click @wN` and `set @wN` when you have a ref. Use `desktop assist` to show the user the target before they decide whether to act.

#### Mark or click by voice or text

Select a non-minimized window with `desktop use`. Replace Save with the full name of a visible control:

```powershell
nimblehand desktop assist "mark Save"
nimblehand desktop assist "click Save" --preview --json
nimblehand desktop assist "click Save"
nimblehand desktop assist --voice --lang en-US
```

- **Mark** and `--preview` draw a purple outline without clicking. **Click** opens a local confirmation dialog. Cancel is the default; Esc, losing focus or 20 seconds without confirmation cancels. With `--json`, check `status`: `preview`, `cancelled` or `clicked`.
- Only `--voice` opens the default microphone. After the cue, say one command: `mark Save`, `click Save` or `stop`. For `--lang zh-CN`, say `标出保存`, `点击保存` or `取消`. Listening stops before the prompt. Install the corresponding Windows offline speech recognition pack or use text.
- UI Automation matches a unique visible control by default. For canvases, explicitly pass `--ocr` to read whole lines with Windows OCR in the selected window only. `--lang` also selects the OCR language. Audio and frames stay in memory; nothing is uploaded. OCR clicks move the real pointer and recheck the text after hover.
- Ambiguous, covered, changed or sensitive targets are refused. Label filters cannot catch every dangerous action. Check the window and outline yourself; never automate the prompt. These safeguards apply to `assist`, not the existing direct commands.

---

## Commands

### browser

| Command | Purpose |
|---|---|
| `tabs` | List tabs; `*` marks the working one |
| `use <n\|id\|title>` | Switch the working tab |
| `open <url> [--new-window]` | New tab, becomes active; `--new-window` opens a separate window |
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
| `assist <command or --voice> [--lang zh-CN\|en-US] [--ocr] [--preview]` | Highlight or confirm a click in the selected window |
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
| `daemon install` | Optional: start the daemon at login |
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

One command, end to end. Note that the browser handshake happens once, when the daemon starts — not per command:

```mermaid
sequenceDiagram
    autonumber
    participant A as Agent
    participant C as CLI
    participant D as Daemon
    participant X as Extension
    participant T as Real tab

    Note over D,X: once, at daemon start
    X->>D: discover /pair → token → attach
    D-->>X: hello-ack

    A->>C: nimblehand browser click @e5
    C->>D: WebSocket + token
    D->>X: CDP method (Input.dispatchMouseEvent)
    X->>T: chrome.debugger.sendCommand
    T-->>X: result
    X-->>D: reply
    D-->>C: reply
    C-->>A: 已点击 @e5 · 0.2s

    Note over C,D: one loopback round trip per command — the browser connection is already open
```

- The **daemon** is the only long-lived process and the only holder of a browser connection. Every CLI call is one loopback round trip.
- The **extension** is a dumb tunnel: it forwards CDP methods and returns results. All logic lives in the CLI, so both channels behave identically.

**Lifecycle.** The daemon starts on demand — the first command spawns it, and it stays up while the extension is attached, because exiting would force the extension to rediscover it. When the browser closes, the extension disconnects and the daemon exits after 12 hours of idleness. If a command does have to start it again, the CLI waits a moment for the extension to reconnect instead of failing, and says so on stderr. Nothing needs to run at boot.
- The **desktop channel** runs a small PowerShell script against the .NET UI Automation assemblies that ship with Windows — no Python, no pip, no native module.

### The two browser channels

**Channel A — extension (recommended).** A thin Manifest V3 extension wraps `chrome.debugger` into a WebSocket tunnel. It needs no debug port, so Chromium never shows the remote-debugging prompt, and it survives restarts. Load it once; it pairs itself.

It also owns tab grouping (`chrome.tabs.group`), which is why the `nimblehand` tab group needs this channel. With the debug port alone the agent still works — the tabs just are not labelled.

**Once the extension has connected at least once, Nimblehand will never open a debug-port connection on its own.** It waits for the extension to come back instead, because a new debug-port connection is exactly what makes Edge ask for consent. The debug port is used only if you have never connected the extension, or if you explicitly pass `--via cdp`.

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

Windows 11, Edge 157, extension channel, daemon warm. Median of seven runs.

| Action | Light page | Heavy page |
|---|---|---|
| `browser tabs` | 198 ms | 225 ms |
| `browser text` | 192 ms | 236 ms |
| `browser js` | 192 ms | 235 ms |
| `browser snap` | 195 ms | 228 ms |

About **71 ms of every number is Node starting up**. The actual browser round trip is ~120–160 ms. Cold start — daemon not running — is 0.72 s, most of it the browser handshake.

| Desktop (PowerShell + UIA) | Time |
|---|---|
| `desktop windows` | 770 ms |
| `desktop snap` (Calculator, 36 controls) | 889 ms |
| `desktop click` | 769 ms |
| `desktop app` (launch + select) | 2.3 s |

Desktop commands pay for a PowerShell process each time; that floor is the price of needing no Python, no pip, and no native module.

**Why snapshots instead of screenshots.** On the same page:

| Representation | Size |
|---|---|
| Full accessibility tree (582 nodes) | 239.6 KB |
| `nimblehand browser snap` | 3.7 KB (**65×** smaller) |
| Screenshot, PNG | 201 KB (275 KB as base64) |

Fifty to sixty times fewer tokens, and the result can be clicked by name instead of by coordinate.

---

## Security model

- The daemon binds `127.0.0.1` only.
- Every connection must present the token from `~/.nimblehand/token` (mode 0600, generated on first run).
- Every WebSocket upgrade must carry the token, and any request with a web-page `Origin` is rejected — a hostile site cannot even open the socket.
- The extension requests `debugger` + `<all_urls>` because that is what driving an arbitrary tab requires. It is inert until you connect it.
- Nothing leaves the machine. There is no telemetry, no cloud, no account.

An agent with these commands can act as you in any logged-in site. Treat the token like a password, and stop the daemon (`nimblehand stop`) when you are done with a session.

---

## Troubleshooting

**The "Allow remote debugging?" popup still appears even though the extension is installed.** It should not. Since 1.1.1 the default channel is extension-only once the extension has connected once, so check which channel actually ran: `nimblehand doctor` reports the mode, and `browser tabs` marks grouped tabs with `⟨nimblehand⟩` when the extension served the command. If the popup comes back, you either passed `--via cdp` or something else on the machine is opening a debug connection. If you have *never* connected the extension, the popup is expected — that is the debug-port path doing its job.

**"browser-awaiting-consent"** — only appears if you set `NIMBLEHAND_NO_AUTO_CONSENT=1`. Click **Allow** once, or switch to the extension channel to never see it again.

**"browser-connecting-timeout"** — a handshake hung past the retry budget. Check whether another tool is holding the debug connection (`netstat -ano | findstr :9222`); a browser serves one automation client at a time. The extension channel does not compete for that connection.

**"no-debug-port"** — no browser exposes a debug port and the extension is not connected. Run `nimblehand install`.

**Desktop clicks do nothing** — the target window is elevated and the CLI is not. Windows blocks unelevated processes from driving elevated ones. Run the terminal elevated as well.

**`unknown-op` after upgrading** — the daemon is running old code. It restarts automatically on the next command; if not, `nimblehand stop`.

**A control has no tree** — canvas apps and some Electron shells expose nothing. Use `desktop shot` and coordinates.

**`ref-stale` on desktop** — the window's layout shifted since your snapshot. Every `@wN` is verified against its role and name before it is acted on, so a moved control fails loudly instead of clicking the wrong thing. Re-run `desktop snap`.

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

Nimblehand is MIT licensed. `desktop assist` adapts [OpenSkydive's intent and sensitive-label rules](https://github.com/Valen-Team/open-skydive/blob/08a2cd6163390f510f7b582719308aa66532abb5/desktop/voice-intent.mjs) (Apache-2.0) and [Freefall's](https://github.com/walidboulanouar/freefall/tree/8fc22dd0255aebf05d1aa777dd2920ebdcdd472a) stop phrases and target revalidation (MIT). See [licenses and attribution](LICENSE). No OpenAI Skydive account or service is required.
