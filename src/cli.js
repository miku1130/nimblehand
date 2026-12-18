'use strict';

const fs = require('fs');
const path = require('path');
const { readState, writeState, readToken, paths, ensureHome } = require('./config');
const { withDaemon } = require('./client');

const VERSION = require('../package.json').version;

const VALUE_FLAGS = new Set(['--max', '--depth', '--tab', '--via', '--out', '--lang']);

const BROWSER_COMMANDS = {
  tabs: () => require('./browser').cmdTabs,
  use: () => require('./browser').cmdUse,
  open: () => require('./browser').cmdOpen,
  close: () => require('./browser').cmdClose,
  snap: () => require('./browser').cmdSnap,
  click: () => require('./browser').cmdClick,
  fill: () => require('./browser').cmdFill,
  type: () => require('./browser').cmdType,
  key: () => require('./browser').cmdKey,
  nav: () => require('./browser').cmdNav,
  text: () => require('./browser').cmdText,
  js: () => require('./browser').cmdJs,
  shot: () => require('./browser').cmdShot,
  wait: () => require('./browser').cmdWait
};

const DESKTOP_COMMANDS = {
  windows: () => require('./desktop').cmdWindows,
  use: () => require('./desktop').cmdUse,
  snap: () => require('./desktop').cmdSnap,
  assist: () => require('./desktop').cmdAssist,
  click: () => require('./desktop').cmdClick,
  set: () => require('./desktop').cmdSet,
  type: () => require('./desktop').cmdType,
  key: () => require('./desktop').cmdKey,
  app: () => require('./desktop').cmdApp,
  shot: () => require('./desktop').cmdShot
};

const HELP = `nimblehand ${VERSION} — one skill, three channels

USAGE
  nimblehand <group> <command> [args] [flags]

BROWSER  (real Edge/Chrome via extension or debug port)
  browser tabs                   list tabs; * marks the active one
  browser use <n|id|title>       switch the working tab
  browser open <url> [--new-window]  open a new tab (or a separate window)
  browser close [n|id]           close a tab (default: the active one)
  browser snap [-i|--all]        snapshot with @eN refs (default: interactive only)
  browser click <@eN>            click a ref
  browser fill <@eN> <text>      focus, clear, then fill
  browser type <text>            type into the focused element
  browser key <combo>            e.g. Ctrl+Enter, Escape, ArrowDown
  browser nav <url>              navigate and wait for load
  browser text [--max N]         visible text of the page
  browser js <expr>              evaluate JS, returns JSON value
  browser shot [path]            screenshot to PNG
  browser wait <ms|selector|@eN> wait for a condition

DESKTOP  (any Windows app via UI Automation)
  desktop windows                list visible windows
  desktop use <n|title>          select a window
  desktop snap [--depth N]       snapshot with @wN refs
  desktop assist "mark Save"     highlight a label without clicking
  desktop assist "click Save"    locate a label and ask before clicking
  desktop assist --voice         listen once offline (--lang zh-CN|en-US)
                                 --ocr reads window pixels instead of controls
                                 --preview locates without clicking
  desktop click <@wN>            invoke / toggle / select, else real mouse
  desktop set <@wN> <text>       write into a control
  desktop type <text>            type into the focused control
  desktop key <combo>            e.g. Ctrl+S
  desktop app <exe|name>         launch and select a window
  desktop shot [path]            capture the selected window

SETUP
  nimblehand doctor              check every channel
  nimblehand pair                print the token the extension needs
  nimblehand install             install the agent skill + extension steps
  nimblehand daemon install      optional: start the daemon at login (otherwise it starts on demand)
  nimblehand daemon uninstall    remove the login entry
  nimblehand stop                stop the background daemon

FLAGS
  --via ext|cdp    force a browser channel (default: extension, then debug port)
  --json           machine-readable output
  --tab <id>       act on a specific tab without changing the active one
  --all            snapshot every node, not just interactive ones
  --max <n>        snapshot node cap
  --slow           type character by character

Refs (@eN / @wN) are valid until the page navigates or you take a new snapshot.
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      if (VALUE_FLAGS.has(token)) {
        flags[token.slice(2)] = argv[i + 1];
        i += 1;
      } else if (token.includes('=')) {
        const [key, value] = token.slice(2).split('=');
        flags[key] = value;
      } else {
        flags[token.slice(2)] = true;
      }
    } else if (token === '-i') {
      flags.interactive = true;
    } else if (token === '-h') {
      flags.help = true;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

async function stopDaemon() {
  try {
    const res = await withDaemon((ws) => require('./client').rpc(ws, { op: 'shutdown' }));
    process.stdout.write(res.ok ? '守护进程已停止\n' : '守护进程未响应\n');
  } catch (_) {
    process.stdout.write('守护进程本来就没在运行\n');
  }
}

async function main(argv) {
  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write(`nimblehand ${VERSION}\n`);
    return 0;
  }

  const { positionals, flags } = parseArgs(argv);
  const [group, command, ...args] = positionals;

  if (!group || flags.help || group === 'help') {
    process.stdout.write(HELP);
    return 0;
  }

  ensureHome();

  const ctx = { args, flags, state: readState(), version: VERSION };

  switch (group) {
    case 'browser': {
      const loader = BROWSER_COMMANDS[command];
      if (!loader) throw new Error(`未知的浏览器命令：${command}\n运行 nimblehand browser --help 查看用法`);
      await loader()(ctx);
      return 0;
    }
    case 'desktop': {
      const loader = DESKTOP_COMMANDS[command];
      if (!loader) throw new Error(`未知的桌面命令：${command}\n运行 nimblehand desktop --help 查看用法`);
      await loader()(ctx);
      return 0;
    }
    case 'doctor':
      await require('./doctor').run();
      return 0;
    case 'install':
      await require('./install').run({ skillOnly: Boolean(flags.skill) });
      return 0;
    case 'pair': {
      const token = readToken();
      process.stdout.write(`配对令牌：\n${token}\n\n`);
      process.stdout.write('把令牌和 ws://127.0.0.1:47821 填进扩展弹窗，点「连接」。\n');
      process.stdout.write(`令牌文件：${paths.token}\n`);
      return 0;
    }
    case 'stop':
      await stopDaemon();
      return 0;
    case 'daemon': {
      const autostart = require('./autostart');
      if (command === 'install') {
        const name = autostart.install();
        const started = autostart.startNow();
        process.stdout.write(`✓ 已注册开机自启：${name}\n`);
        process.stdout.write(started
          ? '✓ 守护进程已启动\n'
          : '· 守护进程会在下次登录时启动（现在也可以先跑一条 browser 命令）\n');
        process.stdout.write('\n提示：调试端口通道首次启动会在浏览器里问一次授权，点「允许」即可；\n装扩展后这一步完全免除。\n');
        return 0;
      }
      if (command === 'uninstall') {
        const removed = autostart.uninstall();
        process.stdout.write(removed ? '✓ 已移除开机自启\n' : '· 没有找到自启任务\n');
        return 0;
      }
      const st = autostart.status();
      if (!st.supported) {
        process.stdout.write('· 自启注册只支持 Windows\n');
      } else if (st.installed) {
        process.stdout.write(`✓ 已注册：${autostart.TASK_NAME}\n`);
      } else {
        process.stdout.write('· 未注册，运行 nimblehand daemon install\n');
      }
      return 0;
    }
    default:
      throw new Error(`未知命令：${group}\n运行 nimblehand --help 查看用法`);
  }
}

module.exports = { main, HELP, parseArgs };
