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
const { extensionEverSeen, paths } = require('./config');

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

/**
 * 扩展是否还挂在浏览器里。
 *
 * 「扩展离线」有两种完全不同的成因，而处理方式相反：
 *   - 服务工作线程被回收 → 几十毫秒后自己会醒，值得等
 *   - 扩展被移除（用户卸载，或加载源目录被删）→ 永远等不到，必须让用户重建
 *
 * 浏览器把未打包扩展的位置记在 profile 的 Secure Preferences 里。只有记录中的
 * 路径与我们安装的稳定目录一致，才算「还在」。读不到一律按 unknown 处理，
 * 宁可多等一会儿，也不能误判成「没装」把用户引到错误的方向。
 *
 * 结果缓 5 秒：扩展离线时每条命令都会问一次，反复解析几 MB 的 JSON 没必要。
 */
const PRESENCE_TTL_MS = 5000;
let presenceCache = { at: 0, value: 'unknown' };

function profileDirs(root) {
  const out = [];
  try {
    for (const name of fs.readdirSync(root)) {
      if (name === 'Default' || name.startsWith('Profile ')) out.push(path.join(root, name));
    }
  } catch (_) { /* 浏览器没装或没跑过 */ }
  return out;
}

function extensionPresentInBrowser() {
  const now = Date.now();
  if (now - presenceCache.at < PRESENCE_TTL_MS) return presenceCache.value;

  const wantDir = path.resolve(paths.extDir).toLowerCase();
  let readable = false;
  let present = false;

  for (const profile of BROWSER_PROFILES) {
    for (const dir of profileDirs(profile.dir)) {
      for (const name of ['Secure Preferences', 'Preferences']) {
        let prefs;
        try {
          prefs = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        } catch (_) { continue; }
        readable = true;
        const settings = (prefs.extensions && prefs.extensions.settings) || {};
        for (const entry of Object.values(settings)) {
          if (!entry || entry.location !== 4 || !entry.path) continue;
          if (path.resolve(entry.path).toLowerCase() === wantDir) { present = true; break; }
        }
        if (present) break;
      }
      if (present) break;
    }
    if (present) break;
  }

  const value = present ? 'present' : readable ? 'missing' : 'unknown';
  presenceCache = { at: now, value };
  return value;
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

  async open(url, { newWindow = false } = {}) {
    const { targetId } = await this.raw('Target.createTarget', { url, newWindow: Boolean(newWindow) });
    await this.attach(targetId);
    return { id: targetId, title: '', url };
  }
}

/**
 * 处理浏览器的「是否允许远程调试?」授权弹窗。
 *
 * 默认代点，因为这是用户自己的机器、自己的浏览器、为自己的工具授权——
 * 与用户手动点「允许」完全等价，只是省掉一次打断。
 * 不想让工具代点就设 NIMBLEHAND_NO_AUTO_CONSENT=1，届时只报告不点击。
 *
 * 匹配范围被刻意压到极小：只有浏览器窗口里、名字恰为「允许/Allow/OK」、
 * 且祖先上下文出现「远程调试」字样的按钮才会被点。别的对话框永远够不到这里。
 */
/**
 * 在连接挂起期间持续盯着授权气泡并代点。
 * 返回 { stop() }，连接成功或放弃时调用。
 *
 * 为什么要并发：Edge 只在握手挂起时才把气泡画出来，
 * 串行「先超时再点」永远晚一步。
 */
/**
 * 连接建立之后继续盯一会儿气泡。
 *
 * Edge 的气泡不保证在握手期间画出来：连接已经通了、命令开始跑了，气泡才晚一步
 * 出现是常态。只在「挂起期间」盯，就会漏掉这种迟到的情况——用户看到的是
 * 「弹窗在那儿，工具却不管」，而命令其实已经走通了。
 */
function watchConsentAfterConnect({ durationMs = 6000, intervalMs = 800 } = {}) {
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - startedAt > durationMs) { clearInterval(timer); return; }
    handleConsentDialog({ click: true }).catch(() => { /* 扫描失败不影响主流程 */ });
  }, intervalMs);
  timer.unref();
  return { stop() { clearInterval(timer); } };
}

function clickConsentWhilePending({ intervalMs = 250, maxMs = 12000 } = {}) {
  let stopped = false;
  const startedAt = Date.now();

  (async () => {
    while (!stopped && Date.now() - startedAt < maxMs) {
      try {
        const res = await handleConsentDialog({ click: true });
        if (res.clicked) {
          // 点掉之后给浏览器一点时间放行
          await new Promise((r) => setTimeout(r, 200));
        }
      } catch (_) {
        // 弹窗扫描失败不中断连接等待
      }
      if (stopped) break;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  })();

  return { stop() { stopped = true; } };
}

async function handleConsentDialog({ click = true } = {}) {
  if (process.platform !== 'win32') return { awaiting: false, clicked: false };
  const autoClick = click && process.env.NIMBLEHAND_NO_AUTO_CONSENT !== '1';
  try {
    const { runPs } = require('./desktop');
    const res = await runPs({ action: 'consent', click: autoClick });
    return { awaiting: res.awaiting === true, clicked: res.clicked === true };
  } catch (_) {
    return { awaiting: false, clicked: false };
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

  /**
   * --via 是「这一条命令」的偏好，不是持久设置。
   * 每条命令的 hello 都会重设一次，所以不传时必须清空；
   * 否则一条 `--via cdp` 会把守护进程粘在调试端口上，之后每条默认命令都弹窗。
   */
  setPreference(via) {
    if (via === 'ext' || via === 'cdp') this.prefer = via;
    else this.prefer = null;
  }

  hasExtension(conn) {
    return Boolean(conn && !conn.closed);
  }

  /** 调试端口上是否已有一条活连接（复用它是免费的，不会再次弹窗） */
  hasLiveDirect() {
    return Boolean(this.direct && !this.direct.dead);
  }

  async getDirect() {
    if (this.direct && !this.direct.dead) return this.direct;

    const debug = findDebugPort();
    if (!debug) throw new Error('no-debug-port');

    // 弹窗是在「连接挂起期间」才出现的，所以必须和连接并发处理：
    // 一边等握手，一边盯着授权气泡并代点，超时后再点已经晚了。
    const autoClick = process.env.NIMBLEHAND_NO_AUTO_CONSENT !== '1';
    let lastError = null;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      let clicker = null;
      if (autoClick) clicker = clickConsentWhilePending();

      try {
        const ws = await openWebSocket(`ws://127.0.0.1:${debug.port}${debug.wsPath}`);
        this.direct = new DirectUpstream(ws, debug);
        this.directInfo = debug;
        if (clicker) clicker.stop();
        // 连接通了也要继续盯着：气泡经常比握手晚一步出现
        if (autoClick) watchConsentAfterConnect();
        return this.direct;
      } catch (err) {
        lastError = err;
        if (clicker) clicker.stop();
      }
    }

    if (lastError && lastError.message === 'connect-timeout') {
      const consent = await handleConsentDialog({ click: false });
      if (consent.awaiting && !autoClick) {
        throw new Error(
          'browser-awaiting-consent：浏览器在等「是否允许远程调试?」授权。\n' +
          '  自动代点被 NIMBLEHAND_NO_AUTO_CONSENT=1 关闭了，请手动点一次「允许」。'
        );
      }
      throw new Error(
        'browser-connecting-timeout：浏览器没有在 5 秒内建立调试连接。\n' +
        '  排查：netstat -ano | findstr :9222  看是否有别的工具长期占着调试连接。\n' +
        '  调试端口通道在 Edge 157 上不稳定，推荐改用扩展通道：nimblehand install'
      );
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
        const tab = await ch.open(msg.url, { newWindow: msg.newWindow });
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

  /**
   * 报告「当前请求的那条通道」是否可用。
   *
   * 默认通道的顺序是「扩展优先」而不是「谁先能用谁」：
   * 调试端口通道在 Edge 157 上每连一次都会弹「是否允许远程调试?」，
   * 所以只要这台机器装过扩展，就该等它重连，绝不能因为发现了调试端口
   * 就悄悄连过去——那正是用户明明装了扩展却仍看到弹窗的原因。
   *
   * 强制 --via ext / --via cdp 时按指定通道报告，不漏报也不虚报。
   */
  describe(extConn) {
    const ext = this.hasExtension(extConn);
    const live = Boolean(this.direct && !this.direct.dead);
    const hasPort = Boolean(findDebugPort());
    const cdpOk = live || hasPort;
    const info = ext ? (extConn.meta.info || {}) : (this.directInfo ? { browser: this.directInfo.browser } : {});

    if (this.prefer === 'ext') {
      return { connected: ext, mode: ext ? 'extension' : null, extension: ext, preferred: 'ext', info };
    }
    if (this.prefer === 'cdp') {
      return {
        connected: cdpOk,
        mode: live ? 'cdp' : hasPort ? 'cdp-idle' : null,
        extension: ext,
        preferred: 'cdp',
        info
      };
    }

    if (ext) {
      return { connected: true, mode: 'extension', extension: true, info };
    }

    // 装过扩展但还没连上：报「待重连」，让 CLI 先等，而不是新建一条调试端口
    // 连接触发授权弹窗。等不到时再自动把扩展装回去，然后接着等。
    if (!live && extensionEverSeen()) {
      return { connected: false, mode: 'extension-pending', extension: false, waiting: true, info };
    }

    return {
      connected: cdpOk,
      mode: live ? 'cdp' : hasPort ? 'cdp-idle' : null,
      extension: false,
      info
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
    let res;
    try {
      res = await rpc(this.ws, payload);
    } catch (err) {
      // 回环连接本身断了（守护进程重启/退出）：重连一次再试，别让一次抖动变成失败
      if (payload.op === 'attach' || payload.op === 'close') throw err;
      await this._reconnect();
      res = await rpc(this.ws, payload);
    }

    // extension-not-connected 意味着命令根本没送到浏览器，重发不会重复执行，
    // 所以可以安全地等一次重连后再试。extension-timeout 则可能已经执行过，
    // 绝不能重发。
    if (!res.ok && res.error === 'extension-not-connected') {
      const waited = await this._waitExtension();
      if (waited) res = await rpc(this.ws, payload);
    }

    if (!res.ok) throw new Error(res.error || 'browser-op-failed');
    return res;
  }

  async _reconnect() {
    const { connect } = require('./client');
    try { this.ws.close(); } catch (_) { /* 已断开 */ }
    this.ws = await connect();
  }

  /**
   * 等扩展自己回来；等不到就尝试把它装回去，再等一次。
   *
   * 不靠「浏览器记录里有没有它」来判断——Edge 不会立刻把未打包扩展写进
   * Secure Preferences，那份记录在刚安装/刚卸载后的一段时间内都是旧值，
   * 据此判断只会误报。改为行为驱动：先等，等不到就修，修完再等。
   * Extensions.loadUnpacked 对已装好的扩展是幂等的，重复调用不会出事。
   */
  async _waitExtension() {
    if (await this._pollExtension(20)) return true;

    const res = await rpc(this.ws, { op: 'repair-extension' }).catch(() => null);
    if (!res || !res.ok) return false;

    return this._pollExtension(20);
  }

  async _pollExtension(tries) {
    for (let i = 0; i < tries; i += 1) {
      await sleep(300);
      let hello;
      try {
        hello = await rpc(this.ws, { op: 'hello' });
      } catch (_) {
        try { await this._reconnect(); } catch (_) { return false; }
        continue;
      }
      if (hello.browser && hello.browser.connected) return true;
    }
    return false;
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

  async open(url, { newWindow = false } = {}) {
    const res = await this._call({ op: 'open', url, newWindow });
    this.tabId = res.tab.id;
    return res.tab;
  }

  async closeTab(tabId) {
    await this._call({ op: 'close', tabId });
    if (this.tabId === tabId) this.tabId = null;
  }

  /**
   * 把标签页收进「nimblehand」标签组，让用户一眼看出哪些页面正被代理占用。
   *
   * 这是扩展独有的能力（chrome.tabs.group），调试端口通道没有对应命令，
   * 所以永远不抛错：它只是视觉标注，失败不该连累命令本身。
   */
  async group(tabId) {
    try {
      const res = await this._call({ op: 'group', tabId });
      return { grouped: res.grouped === true, groupId: res.groupId, reason: res.reason };
    } catch (err) {
      return { grouped: false, reason: err.message };
    }
  }

  close() {
    // 连接代表一条命令，关掉即可；上游连接留在守护进程里复用
    try { this.ws.close(); } catch (_) { /* 已断开 */ }
  }
}

const EXT_ATTACH_TIMEOUT_MS = 8000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 扩展在两种情况下会短暂不在线，都值得等一会儿，而不是立刻报错：
 *   - 守护进程刚被这条命令拉起来，扩展还在发现它（退避上限 2 秒）
 *   - 守护进程一直在跑，但扩展的服务工作线程被回收后又醒了过来
 *
 * 判断依据只有一个：daemon 报了 `extension-pending`，也就是「这台机器装过
 * 扩展、此刻没连上」。没有这个标记就是根本没装，直接给安装指引。
 */
async function waitForExtension(ws, via) {
  if (via === 'cdp') return null;

  process.stderr.write('等待浏览器扩展重连…\n');
  const deadline = Date.now() + EXT_ATTACH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(300);
    try {
      const next = await rpc(ws, { op: 'hello', via });
      if (next.browser && next.browser.connected) return next;
    } catch (_) {
      break;
    }
  }
  return null;
}

/**
 * 把被浏览器移除的扩展自动装回去。
 *
 * 浏览器提供 Extensions.loadUnpacked 这个 CDP 命令，效果等同于在
 * edge://extensions 里点「加载解压缩的扩展」。它必须在浏览器级连接上执行，
 * 不能走标签页会话。整条路径只在扩展确实不在浏览器记录里时才会走到，
 * 所以不会有「悄悄换了通道」的问题——装回来之后照旧只走扩展。
 *
 * 失败一律返回 false：修复是锦上添花，绝不能因为它把原本清晰的报错盖掉。
 */
async function repairExtension(ws) {
  try {
    const { installExtension } = require('./install');
    installExtension();       // 保证稳定目录里的文件是最新的一份
  } catch (_) { /* 复制失败时用现有文件，仍值得一试 */ }

  try {
    process.stderr.write('扩展不在浏览器里，正在自动恢复…\n');
    const res = await rpc(ws, { op: 'repair-extension' });
    if (!res.ok) return false;
    presenceCache = { at: 0, value: 'unknown' };
    return true;
  } catch (_) {
    return false;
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

  let hello = await rpc(ws, { op: 'hello', via });

  // 扩展不在线：先等它自己回来，等不到就把它装回去再等一次。
  // 只在这条「扩展优先」的路径上重试，绝不在中途换成调试端口。
  const needsExt = via !== 'cdp' && (!hello.browser || !hello.browser.connected);
  if (needsExt) {
    let waited = await waitForExtension(ws, via);
    if (!waited) {
      const res = await rpc(ws, { op: 'repair-extension' }).catch(() => null);
      if (res && res.ok) waited = await waitForExtension(ws, via);
    }
    if (waited) hello = waited;
    else hello = await rpc(ws, { op: 'hello', via });
  }

  if (!hello.ok || !hello.browser || !hello.browser.connected) {
    try { ws.close(); } catch (_) { /* 忽略 */ }

    // 等到最后仍没有扩展：已经自动装过一次还是没起来，说明是权限或人工确认
    // 卡住了（例如浏览器要求重新确认扩展权限）。这时候给出具体动作，
    // 而不是含糊地报「未连接」。
    if (via !== 'cdp') {
      throw new Error([
        '浏览器扩展没有连上（已自动重装过一次仍未恢复）。',
        '按顺序检查：',
        `  1) 打开 edge://extensions，看 nimblehand 是否在列表里`,
        `  2) 不在就点「加载解压缩的扩展」，选目录：${paths.extDir}`,
        '  3) 在列表里但显示「已停用 / 需要重新启用」→ 打开它的开关',
        '  4) 点扩展图标确认状态是「已连接」，再重跑这条命令',
        '  排查信息：nimblehand doctor'
      ].join('\n'));
    }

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
  extensionPresentInBrowser,
  openWebSocket,
  BROWSER_PROFILES
};
