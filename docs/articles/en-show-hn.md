# Show HN: Nimblehand – let an AI agent drive your real browser in 200 ms

**The login is the whole problem.**

Every agent browser stack starts from the same assumption: give the agent *a* browser. Playwright launches one, Selenium launches one, computer-use agents screenshot one and click pixels. It works right up to the moment the user says "go change that setting in my dashboard" — and the agent lands on a login page.

The only tab worth operating is the one the user is already signed into. That's the premise of [Nimblehand](https://github.com/miku1130/nimblehand).

## What it actually costs

Windows 11, Edge 157, extension channel, daemon warm, median of seven runs:

| Action | Light page | Heavy page |
|---|---|---|
| `browser tabs` | 198 ms | 225 ms |
| `browser text` | 192 ms | 236 ms |
| `browser js` | 192 ms | 235 ms |
| `browser snap` | 195 ms | 228 ms |

**About 71 ms of each number is Node starting up.** The browser round trip itself is 120–160 ms. Cold start — daemon not running — is 0.72 s, almost all of it the browser handshake.

Same page, three ways to represent it:

| Representation | Size |
|---|---|
| Full accessibility tree (582 nodes) | 239.6 KB |
| `nimblehand browser snap` | 3.7 KB |
| Screenshot, PNG | 201 KB (275 KB as base64) |

A snapshot is **65× smaller** than the full AX tree and about 50× smaller than a screenshot.

## Where the speed comes from

Not from tight loops. From removing two things that shouldn't happen.

**The connection is not rebuilt per command.** A loopback daemon is the only long-lived process and the only holder of a browser connection. The CLI is short-lived, but each command is a single local round trip — the browser side is already attached.

```mermaid
flowchart LR
    A[Agent] -->|one command| B[CLI]
    B -->|loopback WebSocket| C[daemon]
    C -->|extension tunnel| D[browser tab]
    C -->|DevTools protocol| D
```

**No screenshots.** A screenshot is expensive *and* unclickable. A 1080p page is ~200 KB before base64, and buttons in it have no names — the agent can only guess coordinates, which break on the first scroll.

Nimblehand sends a compressed accessibility tree instead:

```
[ref=e1] RootWebArea "Example Domain"
  [ref=e2] link "More information..."
```

Interactive nodes only, each with a stable `@eN` ref bound to the element rather than to a coordinate. The agent reads a list, not a pixel matrix — and the list is directly actionable.

## One interface for the browser *and* Windows

This is the part I think is most underrated. An agent driving a computer faces two different worlds: the DOM inside a web page, and controls inside a native app. Most tools pick one.

```bash
nimblehand browser snap          # web page, interactive elements
nimblehand browser click @e12

nimblehand desktop snap          # native app, accessibility tree
nimblehand desktop click @w9
```

The desktop channel runs a PowerShell script against the .NET UI Automation assemblies that ship with Windows — **no Python, no pip, no native module**. The cost is a PowerShell process per command (770–890 ms measured); the payoff is zero installation surface.

A real run, driving Calculator:

```
$ nimblehand desktop use "计算器"
$ nimblehand desktop snap
[@w37] Button "一"
$ nimblehand desktop click @w37
已点击 @w37（Button "一"，方式 invoke）
$ nimblehand desktop snap | grep 显示为
        [@w12] Text "显示为 408"
```

No coordinates, no screenshots in the loop, result read back from the same tree.

## The consent popup, and a mistake worth admitting

Edge 157 asks for **"Allow remote debugging?" on every new CDP connection** and holds the handshake until answered. Chromium 136+ also binds the debug port to a non-default profile.

Nimblehand ships two channels:

- **Extension (recommended).** A thin MV3 extension wraps `chrome.debugger` into a WebSocket tunnel. `chrome.debugger` is governed by extension permissions, not the remote-debugging gate, so it never produces that prompt and survives restarts.
- **Debug port (fallback).** Auto-discovered through `DevToolsActivePort`.

My first implementation picked whichever channel was available. The result: when the extension was briefly offline, the daemon quietly opened a debug-port connection — and the user got the popup they'd installed the extension to avoid. Their report was "the extension is installed, why is this still popping up?"

The fix was to invert the fallback entirely. **Once the extension has connected once, Nimblehand never opens a debug-port connection on its own.** It waits for the extension to come back (1.6 s measured) instead of silently taking a path with a side effect. The debug port is opt-in only (`--via cdp`).

The general lesson: implicit fallback to a channel with side effects looks robust and is not. It trades a recoverable transient for something that requires the user to act.

## Making the agent visible

Tabs the agent touches get pulled into a purple `nimblehand` tab group, so you can see at a glance what it's driving. It never breaks up groups you created, and uses one group per window.

## Setup

Three steps, one of them manual:

```powershell
npm install -g nimblehand
nimblehand install
```

Then load the extension unpacked at `edge://extensions` (or `chrome://extensions`). That's the one thing browsers won't let a program do.

There is no service to start. The first `nimblehand` command spawns the daemon; the extension finds it and pairs itself — no token to paste.

```bash
nimblehand doctor
nimblehand browser tabs
nimblehand browser snap
nimblehand browser click @e5
```

## What it is not

- Not for scraping public data. `curl` is a hundred times cheaper than a browser.
- Not cross-platform for desktop automation — that channel is Windows-only today.
- Not for running dozens of isolated browsers in parallel. It attaches to the one you're already using; that's the point.

## Zero dependencies

No Playwright, no Puppeteer, no Python — `node_modules` is empty. The test suite is dependency-free too: it spins up a real daemon and a fake extension and exercises the full forwarding path.

```bash
git clone https://github.com/miku1130/nimblehand.git
cd nimblehand
node test/run.js
```

MIT licensed. Issues and PRs welcome — if you hit a browser build that behaves differently, `nimblehand doctor --json` is the most useful thing to include.

https://github.com/miku1130/nimblehand
