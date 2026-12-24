'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { paths, readToken } = require('./config');
const { connect, rpc } = require('./client');
const { findDebugPort, BROWSER_PROFILES } = require('./cdp');

function mark(ok) {
  return ok === true ? '✓' : ok === false ? '✗' : '·';
}

function line(ok, label, detail) {
  process.stdout.write(`  ${mark(ok)} ${label}${detail ? `  —  ${detail}` : ''}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkDaemon() {
  try {
    const ws = await connect();
    const hello = await rpc(ws, { op: 'hello' });
    ws.close();
    return { ok: true, ext: hello.ext, pid: hello.pid };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function checkDesktop() {
  try {
    const startedAt = Date.now();
    const { runPs } = require('./desktop');
    const res = await runPs({ action: 'windows' });
    const elapsed = Date.now() - startedAt;
    return { ok: true, windows: (res.windows || []).length, elapsed };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function checkSkill() {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.claude', 'skills', 'nimblehand', 'SKILL.md'),
    path.join(home, '.codex', 'skills', 'nimblehand', 'SKILL.md')
  ];
  return candidates.find((p) => {
    try { return fs.existsSync(p); } catch (_) { return false; }
  });
}

async function run() {
  process.stdout.write(`nimblehand 医生检查\n\n`);

  process.stdout.write('运行环境\n');
  line(true, 'Node', process.version);
  line(process.platform === 'win32', '平台', process.platform);

  process.stdout.write('\n浏览器通道\n');
  const debug = findDebugPort();
  line(debug ? true : null,
    '调试端口',
    debug ? `${debug.label} :${debug.port}` : '未发现 DevToolsActivePort（只有扩展通道也能工作）');

  const daemon = await checkDaemon();
  const spawned = require('./client').wasSpawned();
  line(daemon.ok, '守护进程',
    daemon.ok ? `pid ${daemon.pid}${spawned ? ' · 本次按需启动' : ''}` : daemon.error);

  if (daemon.ok) {
    const ext = daemon.ext || {};
    if (ext.connected) {
      line(true, '浏览器扩展', `${ext.info.browser || 'connected'} · ${ext.info.version || ''}`.trim());
    } else {
      // 不在线时不要只说「未连接」：浏览器记录里已经没有它，说明要重新加载；
      // 记录里有它，则多半只是服务工作线程睡着了。两者动作完全不同。
      const { extensionPresentInBrowser } = require('./cdp');
      const presence = extensionPresentInBrowser();
      if (presence === 'missing') {
        line(false, '浏览器扩展', `未找到扩展记录，若未自动恢复，请加载解压缩的扩展 · ${paths.extDir}`);
      } else {
        line(false, '浏览器扩展', '已安装但当前离线 · 打开一次扩展图标即可重连');
      }
    }
  } else {
    line(false, '浏览器扩展', '守护进程不可用');
  }

  process.stdout.write('\n桌面通道\n');
  const desktop = await checkDesktop();
  line(desktop.ok, 'UI Automation',
    desktop.ok ? `${desktop.windows} 个窗口 · ${desktop.elapsed}ms` : desktop.error);

  process.stdout.write('\n安装状态\n');
  const skill = checkSkill();
  line(Boolean(skill), '技能', skill || '未安装，运行 nimblehand install');

  // 自启是可选项，不是缺失项：守护进程本来就会在第一条命令时自动启动
  const autostart = require('./autostart').status();
  if (autostart.supported) {
    line(null, '开机自启',
      autostart.installed ? '已注册' : '未注册 · 可选，守护进程按需自动启动');
  }

  const consent = await (async () => {
    try {
      const { runPs } = require('./desktop');
      return (await runPs({ action: 'consent' })).awaiting;
    } catch (_) {
      return false;
    }
  })();
  if (consent) {
    line(false, '调试授权', '浏览器正在等「允许」，点一次即可；装扩展后不再出现');
  }

  line(true, '令牌', paths.token);
  line(true, '状态文件', paths.state);

  process.stdout.write('\n');
  if (!daemon.ok) {
    process.stdout.write('提示：守护进程会在第一次浏览器命令时自动拉起。\n');
  }
  if (daemon.ok && !(daemon.ext && daemon.ext.connected) && !debug) {
    process.stdout.write('两条浏览器通道都不可用。运行 nimblehand install 看扩展安装步骤。\n');
  }
  process.stdout.write('');
}

module.exports = { run, checkDaemon, checkDesktop, checkSkill };
