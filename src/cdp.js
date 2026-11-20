'use strict';

/**
 * 浏览器通道。
 *
 * 连接由常驻守护进程持有，CLI 每次只做一次本地往返——这是把单条命令
 * 从 1.7s 压到 0.15s 的关键（重复与浏览器握手是主要开销）。
 *
 * 守护进程内部有两种上游：
 *   extension —— 经扩展的 chrome.debugger，无需调试端口
 *   cdp       —— 直连浏览器的 --remote-debugging-port
 * 对 CLI 而言两者是同一个接口，命令逻辑因此完全共用。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { rpc } = require('./client');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

const BROWSER_PROFILES = [
  { name: 'edge', label: 'Microsoft Edge', dir: path.join(LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data') },
  { name: 'chrome', label: 'Google Chrome', dir: path.join(LOCALAPPDATA, 'Google', 'Chrome', 'User Data') }
];

function isListening(port) {
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    return new RegExp(`127\\.0\\.0\\.1:${port}\\s+[^\\n]*LISTENING`).test(out);
  } catch (_) {
    return false;
  }
}

/** 浏览器启动时把调试端口写进 DevToolsActivePort，比猜端口可靠 */
function findDebugPort() {
  for (const profile of BROWSER_PROFILES) {
    const file = path.join(profile.dir, 'DevToolsActivePort');
    try {
      const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
      const port = Number(lines[0]);
      const wsPath = (lines[1] || '').trim();
      if (!port || !wsPath) continue;
      if (isListening(port)) {
        return { browser: profile.name, label: profile.label, port, wsPath };
      }
    } catch (_) {
      continue;
    }
  }
  return null;
}

function openWebSocket(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch (_) { /* 未建立 */ }
      reject(new Error('connect-timeout'));
    }, timeoutMs);
    timer.unref();
    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('connect-failed'));
    });
  });
}

// ------------------------------------------------- 直连浏览器（守护进程内部用）

class DirectUpstream {
  constructor(ws, info) {
    this.kind = 'cdp';
    this.ws = ws;
    this.info = info;
    this.tabId = null;
    this.sessionId = null;
    this._seq = 0;
    this._pending = new Map();

    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (!msg.id || !this._pending.has(msg.id)) return;
      const { resolve, reject } = this._pending.get(msg.id);
      this._pending.delete(msg.id);
      if (msg.error) reject(Object.assign(new Error(msg.error.message), { cdp: msg.error }));
      else resolve(msg.result);
    });

    ws.addEventListener('close', () => {
      for (const { reject } of this._pending.values()) {
        reject(new Error('browser-disconnected'));
      }
      this._pending.clear();
      this.dead = true;
    });
  }

  raw(method, params, sessionId) {
    const id = ++this._seq;
    const payload = { id, method, params: params || {} };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`${method} timeout`));
      }, 20000);
      timer.unref();
      this._pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  async tabs() {
    const { targetInfos } = await this.raw('Target.getTargets');
    return targetInfos
      .filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'))
      .map((t) => ({
        id: t.targetId,
        title: t.title || '',
        url: t.url || '',
        active: false,
        windowId: undefined
      }));
  }

  async attach(tabId) {
    if (this.tabId === tabId && this.sessionId) return;
    if (this.sessionId) {
      try { await this.raw('Target.detachFromTarget', { sessionId: this.sessionId }); } catch (_) { /* 目标可能已关闭 */ }
      this.sessionId = null;
    }
    const { sessionId } = await this.raw('Target.attachToTarget', { targetId: tabId, flatten: true });
    this.tabId = tabId;
    this.sessionId = sessionId;
  }

  send(method, params) {
    if (!this.sessionId) return Promise.reject(new Error('no-tab'));
    return this.raw(method, params, this.sessionId);
  }

  async open(url) {
    const { targetId } = await this.raw('Target.createTarget', { url });
    await this.attach(targetId);
    return { id: targetId, title: '', url };
  }
}

/**
 * 判断浏览器是否弹着远程调试授权。
 * 只做检测、绝不代点：同意安全授权是用户的权利，不是工具的决定。
 */
async function detectConsentDialog() {
  if (process.platform !== 'win32') return false;
  try {
    const { runPs } = require('./desktop');
    const res = await runPs({ action: 'consent' });
    return res.awaiting === true;
  } catch (_) {
    return false;
  }
}

/**
 * 守护进程侧路由：有扩展走扩展，否则直连调试端口。
 * 两条上游对 CLI 暴露同一套 op。
 */
class BrowserRouter {
  constructor() {
    this.direct = null;
    this.directInfo = null;
    this.prefer = null;
  }

  setPreference(via) {
    if (via === 'ext' || via === 'cdp') this.prefer = via;
  }

  hasExtension(conn) {
    return Boolean(conn && !conn.closed);
  }

  async getDirect() {
    if (this.direct && !this.direct.dead) return this.direct;

    const debug = findDebugPort();
    if (!debug) throw new Error('no-debug-port');

    // 浏览器对新连接可能先挂起几秒等授权，首次超时后重试一次通常就通过
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const ws = await openWebSocket(`ws://127.0.0.1:${debug.port}${debug.wsPath}`);
        this.direct = new DirectUpstream(ws, debug);
        this.directInfo = debug;
        return this.direct;
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError && lastError.message === 'connect-timeout') {
      // 超时几乎总是因为浏览器在等授权；确认一下再报，免得误导
      const waiting = await detectConsentDialog();
      throw new Error(waiting
        ? 'browser-awaiting-consent：浏览器正在等「是否允许远程调试?」授权，请点一次「允许」。\n' +
          '  装扩展后这个弹窗完全不出现：nimblehand install'
        : 'browser-connecting-timeout：浏览器没有在 5 秒内建立调试连接。\n' +
          '  可能原因：调试端口被其它工具占用，或浏览器无响应。');
    }
    throw new Error(`cdp:${lastError ? lastError.message : 'connect-failed'}`);
  }

  async handleDirect(msg) {
    const ch = await this.getDirect();
    switch (msg.op) {
      case 'tabs':
        return { ok: true, tabs: await ch.tabs() };
      case 'attach':
        await ch.attach(msg.tabId);
        return { ok: true };
      case 'open': {
        const tab = await ch.open(msg.url);
        return { ok: true, tab };
      }
      case 'close':
        await ch.raw('Target.closeTarget', { targetId: msg.tabId });
        if (ch.tabId === msg.tabId) { ch.tabId = null; ch.sessionId = null; }
        return { ok: true };
      case 'cdp': {
        if (ch.tabId !== msg.tabId) await ch.attach(msg.tabId);
        const result = await ch.send(msg.method, msg.params);
        return { ok: true, result };
      }
      case 'detach':
        ch.sessionId = null;
        ch.tabId = null;
        return { ok: true };
      default:
        return { ok: false, error: `unknown-op:${msg.op}` };
    }
  }

  describe(extConn) {
    const ext = this.hasExtension(extConn);
    const live = Boolean(this.direct && !this.direct.dead);
    const available = ext || live || Boolean(findDebugPort());
    return {
      connected: available,
      mode: ext ? 'extension' : live ? 'cdp' : available ? 'cdp-idle' : null,
      extension: ext,
      info: ext ? (extConn.meta.info || {}) : (this.directInfo ? { browser: this.directInfo.browser } : {})
    };
  }
}

// ------------------------------------------------- CLI 侧：统一门面

class DaemonChannel {
  constructor(ws, info) {
    this.kind = info.extension ? 'extension' : 'cdp';
    this.ws = ws;
    this.info = info.info || {};
    this.tabId = null;
  }

  async _call(payload) {
    const res = await rpc(this.ws, payload);
    if (!res.ok) throw new Error(res.error || 'browser-op-failed');
    return res;
  }

  async tabs() {
    const res = await this._call({ op: 'tabs' });
    return res.tabs || [];
  }

  async attach(tabId) {
    await this._call({ op: 'attach', tabId });
    this.tabId = tabId;
    return { tabId };
  }

  async send(method, params) {
    if (this.tabId === null) throw new Error('no-tab');
    const res = await this._call({ op: 'cdp', tabId: this.tabId, method, params: params || {} });
    return res.result;
  }

  async open(url) {
    const res = await this._call({ op: 'open', url });
    this.tabId = res.tab.id;
    return res.tab;
  }

  async closeTab(tabId) {
    await this._call({ op: 'close', tabId });
    if (this.tabId === tabId) this.tabId = null;
  }

  close() {
    // 连接代表一条命令，关掉即可；上游连接留在守护进程里复用
    try { this.ws.close(); } catch (_) { /* 已断开 */ }
  }
}

async function openChannel({ via } = {}) {
  const { connect } = require('./client');
  let ws;
  try {
    ws = await connect();
  } catch (err) {
    throw new Error(`守护进程不可用：${err.message}`);
  }

  const hello = await rpc(ws, { op: 'hello', via });
  if (!hello.ok || !hello.browser || !hello.browser.connected) {
    try { ws.close(); } catch (_) { /* 忽略 */ }
    throw new Error([
      '没有可用的浏览器通道。二选一：',
      '  1) 安装扩展后点「连接」（推荐，无需调试端口）：nimblehand install',
      '  2) 给浏览器加 --remote-debugging-port=9222 启动',
      hello.browser ? `  通道状态：${JSON.stringify(hello.browser)}` : ''
    ].filter(Boolean).join('\n'));
  }

  return new DaemonChannel(ws, hello.browser);
}

module.exports = {
  openChannel,
  DaemonChannel,
  BrowserRouter,
  DirectUpstream,
  findDebugPort,
  openWebSocket,
  BROWSER_PROFILES
};
