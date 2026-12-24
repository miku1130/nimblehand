'use strict';

/**
 * 守护进程：唯一常驻进程，也是唯一持有浏览器连接的进程。
 *
 * 为什么必须有它：
 *   浏览器（Edge 157+）对每一条新的 CDP 连接都会弹「是否允许远程调试?」。
 *   CLI 若是短命进程，每条命令都会新建连接 = 每次都弹窗。
 *   把连接留在常驻进程里，授权就从「每条命令一次」变成「每个守护进程一次」。
 *
 * 职责刻意压到最小——只做转发与路由，不含任何浏览器智能，
 * 这样扩展通道与调试端口通道能共用同一套命令实现。
 */

const fs = require('fs');
const { createServer } = require('./ws');
const { paths, readToken, writeJson, extensionEverSeen } = require('./config');
const { BrowserRouter } = require('./cdp');
const { BASE_PORT, PORT_SCAN } = require('./constants');
const SWEEP_MS = 30000;
const IDLE_EXIT_MS = 1000 * 60 * 60 * 12;

let extConn = null;
let lastActivity = Date.now();
let forwarded = 0;

const router = new BrowserRouter();

function log(...args) {
  if (process.env.NIMBLEHAND_DEBUG) console.error('[daemon]', ...args);
}

function writeDaemonInfo(port) {
  writeJson(paths.daemon, {
    pid: process.pid,
    port,
    version: require('../package.json').version,
    startedAt: new Date().toISOString()
  });
}

/** 经扩展的 chrome.debugger 转发，id 需要重编号以免多客户端串号 */
function forwardToExtension(conn, msg) {
  forwarded += 1;
  const fwdId = `f${forwarded}`;
  extConn._pending = extConn._pending || {};
  extConn._pending[fwdId] = { cli: conn, cliId: msg.id };

  // 发送本身失败 = 命令一个字节都没出去，可以安全地让 CLI 重试；
  // 这和「发出去了但没等到回执」是两种不同的事，不能混成 extension-timeout。
  try {
    extConn.send(JSON.stringify({ ...msg, id: fwdId }));
  } catch (_) {
    delete extConn._pending[fwdId];
    if (!conn.closed) {
      conn.send(JSON.stringify({ id: msg.id, ok: false, error: 'extension-not-connected' }));
    }
    return;
  }

  // 防止扩展端无响应把 CLI 挂死
  const timer = setTimeout(() => {
    if (extConn && extConn._pending && extConn._pending[fwdId]) {
      delete extConn._pending[fwdId];
      if (!conn.closed) {
        conn.send(JSON.stringify({ id: msg.id, ok: false, error: 'extension-timeout' }));
      }
    }
  }, 30000);
  timer.unref();
}

async function handleCli(conn, msg) {
  if (msg.op === 'hello') {
    // 并发命令不能共享 --via，否则一次显式调试会让其他命令也触发授权。
    conn.meta.via = msg.via;
    conn.send(JSON.stringify({
      id: msg.id,
      ok: true,
      pid: process.pid,
      browser: router.describe(extConn, conn.meta.via),
      ext: { connected: Boolean(extConn && !extConn.closed), info: extConn ? extConn.meta.info || {} : {} }
    }));
    return;
  }

  if (msg.op === 'shutdown') {
    conn.send(JSON.stringify({ id: msg.id, ok: true }));
    cleanupAndExit(0);
    return;
  }

  // 扩展被浏览器移除后的自动恢复：复用守护进程手里已有的调试连接，
  // 避免为了修复再新建一条（那会多弹一次授权）。
  if (msg.op === 'repair-extension') {
    if (extConn && !extConn.closed) {
      conn.send(JSON.stringify({ id: msg.id, ok: true, already: true }));
      return;
    }
    if (!router.hasLiveDirect() || !extensionEverSeen()) {
      conn.send(JSON.stringify({ id: msg.id, ok: false, error: 'extension-not-connected' }));
      return;
    }
    try {
      await router.direct.raw('Extensions.loadUnpacked', { path: paths.extDir });
      conn.send(JSON.stringify({ id: msg.id, ok: true }));
    } catch (err) {
      conn.send(JSON.stringify({ id: msg.id, ok: false, error: err.message }));
    }
    return;
  }

  // 标签组只存在于扩展 API 里，调试端口协议没有对应命令：
  // 无论当前页面走哪条通道，标注都只能经扩展完成。
  if (msg.op === 'group') {
    if (!(extConn && !extConn.closed)) {
      conn.send(JSON.stringify({ id: msg.id, ok: false, error: 'extension-not-connected' }));
      return;
    }
    forwardToExtension(conn, msg);
    return;
  }

  const extLive = Boolean(extConn && !extConn.closed);
  const useExt = conn.meta.via !== 'cdp' && extLive;
  if (useExt) {
    forwardToExtension(conn, msg);
    return;
  }

  // 装过扩展就不许偷偷换通道：调试端口这条路上每建一次连接都会弹
  // 「是否允许远程调试?」，而且它连的可能是另一个浏览器实例。
  // 注意这里连「已有一条活的调试连接」也不再复用——那同样是悄悄换了通道，
  // 用户看到的仍是「扩展明明装过，怎么跑到别的地方去了」。
  if (!extLive && conn.meta.via !== 'cdp' && extensionEverSeen()) {
    conn.send(JSON.stringify({ id: msg.id, ok: false, error: 'extension-not-connected' }));
    return;
  }

  if (conn.meta.via === 'ext' && !extLive) {
    conn.send(JSON.stringify({ id: msg.id, ok: false, error: 'extension-not-connected' }));
    return;
  }

  try {
    const reply = await router.handleDirect(msg);
    if (!conn.closed) conn.send(JSON.stringify({ ...reply, id: msg.id }));
  } catch (err) {
    if (!conn.closed) {
      conn.send(JSON.stringify({ id: msg.id, ok: false, error: err.message }));
    }
  }
}

function onConnection(conn) {
  lastActivity = Date.now();

  conn.on('close', () => {
    if (conn === extConn) {
      extConn = null;
      log('extension disconnected');

      // 断线时把还在等回执的请求立刻回掉。否则 CLI 只能干等到 35 秒的
      // rpc 超时，用户看到的就是「卡很久然后失败」，也拿不到可重试的信号。
      // 这些请求是否已被执行无法确定，所以统一回 extension-timeout，
      // 由 CLI 决定不重发有副作用的命令。
      const pending = conn._pending || {};
      conn._pending = {};
      for (const [fwdId, entry] of Object.entries(pending)) {
        if (entry.cli && !entry.cli.closed) {
          entry.cli.send(JSON.stringify({
            id: entry.cliId,
            ok: false,
            error: 'extension-timeout'
          }));
        }
        delete pending[fwdId];
      }
    }
  });

  conn.on('message', (raw) => {
    lastActivity = Date.now();
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return;
    }

    // 扩展的 hello / 心跳回执没有 id
    if (!msg.id) {
      if (msg.op === 'hello' && conn.meta.role === 'ext') {
        extConn = conn;
        conn.meta.info = msg.info || {};
        // 留下「这台机器装过扩展」的痕迹：守护进程重启后，CLI 靠它决定
        // 是该等扩展重连，还是直接告诉用户去装扩展
        try { fs.writeFileSync(paths.extMarker, new Date().toISOString() + '\n'); } catch (_) { /* 只影响等待策略 */ }
        log('extension connected', JSON.stringify(msg.info || {}));
        conn.send(JSON.stringify({ op: 'hello-ack', ok: true }));
      }
      return;
    }

    if (conn.meta.role === 'ext') {
      const pending = conn._pending || {};
      const entry = pending[msg.id];
      if (!entry) return;
      delete pending[msg.id];
      const { cli, cliId } = entry;
      if (!cli.closed) cli.send(JSON.stringify({ ...msg, id: cliId }));
      return;
    }

    handleCli(conn, msg).catch((err) => log('handler error', err.message));
  });
}

/**
 * 自动配对：把令牌发给本机的浏览器扩展。
 *
 * 为什么按「来源类型」而不是按固定扩展 ID 校验：
 *   扩展 ID 并不稳定——Edge 加载解压缩的扩展时，ID 由目录路径或 manifest 的 key
 *   决定，同一份代码换个机器、甚至重载一次就可能变。按固定 ID 校验必然失配。
 *
 * 谁来判定「这是浏览器扩展」，靠的是响应可读性而不是 Origin：
 *   - 网页发起跨域 fetch 一定带 Origin（http/https 或 null），携带它就回 403，
 *     这类请求拿不到令牌。
 *   - 网页若用 no-cors 发起，不带 Origin，但响应是不透明的，同样读不到。
 *   - 扩展声明了 host_permissions，Chromium 对它整体跳过 CORS，
 *     fetch 既不送 Origin 也不需要 Access-Control-Allow-Origin，因此「没有
 *     Origin，且能读到 JSON」这一组合实际只有扩展能成立。
 *
 * 本机进程当然也能直接取走令牌，但它本来就能读 ~/.nimblehand/token——
 * 进程边界没有因为这个接口而变弱。
 */
function handleHttp(req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://127.0.0.1');
  } catch (_) {
    return false;
  }
  if (url.pathname !== '/pair') return false;

  const origin = req.headers.origin || '';
  const isExtension = origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://');
  // 带了 Origin 又不是扩展 = 网页，直接拒绝；不带 Origin 的交给响应可读性把关
  if (origin && !isExtension) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'origin-not-allowed' }));
    return true;
  }

  const port = req.socket.localPort;
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  // 只有扩展才需要显式 CORS 头；不给网页留可读通道
  if (isExtension) headers['Access-Control-Allow-Origin'] = origin;

  res.writeHead(200, headers);
  res.end(JSON.stringify({ ok: true, port, token: readToken(), pid: process.pid }));
  return true;
}

function start(port, attempt = 0) {
  const server = createServer({
    token: readToken(),
    onConnection,
    onHttpRequest: handleHttp
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < PORT_SCAN) {
      start(port + 1, attempt + 1);
      return;
    }
    log('server error', err.message);
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    writeDaemonInfo(port);
    log('listening on', port);
  });

  // 定期心跳，顺带让扩展的 MV3 服务工作线程不被回收
  const sweep = setInterval(() => {
    try {
      if (extConn && !extConn.closed) {
        extConn.ping();
        extConn.send(JSON.stringify({ op: 'tick' }));
      }
    } catch (_) { /* 心跳失败由 close 事件兜底 */ }

    // 扩展连着就不空转退出：一旦退出，扩展要重新发现守护进程，
    // 下一条命令就得等它重连。只有浏览器关了（扩展断开）才按空闲计时。
    const extensionLive = Boolean(extConn && !extConn.closed);
    if (!extensionLive && Date.now() - lastActivity > IDLE_EXIT_MS) cleanupAndExit(0);
  }, SWEEP_MS);
  sweep.unref();

  return server;
}

function cleanupAndExit(code) {
  try {
    const info = JSON.parse(fs.readFileSync(paths.daemon, 'utf8'));
    if (info.pid === process.pid) fs.unlinkSync(paths.daemon);
  } catch (_) { /* 文件可能已被清理 */ }
  process.exit(code);
}

process.on('SIGINT', () => cleanupAndExit(0));
process.on('SIGTERM', () => cleanupAndExit(0));
process.on('uncaughtException', (err) => log('uncaught', err.stack || err.message));

start(BASE_PORT);
