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
const { paths, readToken, writeJson } = require('./config');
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
  extConn.send(JSON.stringify({ ...msg, id: fwdId }));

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
    if (msg.via) router.setPreference(msg.via);
    conn.send(JSON.stringify({
      id: msg.id,
      ok: true,
      pid: process.pid,
      browser: router.describe(extConn),
      ext: { connected: Boolean(extConn && !extConn.closed), info: extConn ? extConn.meta.info || {} : {} }
    }));
    return;
  }

  if (msg.op === 'shutdown') {
    conn.send(JSON.stringify({ id: msg.id, ok: true }));
    cleanupAndExit(0);
    return;
  }

  const useExt = router.prefer !== 'cdp' && extConn && !extConn.closed;
  if (useExt) {
    forwardToExtension(conn, msg);
    return;
  }

  if (router.prefer === 'ext' && !(extConn && !extConn.closed)) {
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
        router.prefer = null;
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
 *   Chrome 尊重 manifest 里的 key，可以从公钥推导出稳定 ID；
 *   但 Edge 对「加载解压缩的扩展」忽略 key，ID 由目录路径算出，
 *   同一份扩展换台机器就是另一个 ID。按固定 ID 校验会直接失配。
 *
 * 这样做的安全性仍然成立：
 *   - 端口只监听回环，外部网络够不到
 *   - Origin 是浏览器加上的头，普通网页无法把它伪造成 chrome-extension://
 *   - 恶意扩展虽然能拿到令牌，但它本来就能读 ~/.nimblehand/token——
 *     本机进程边界没有因为这个接口而变弱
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
  const fromExtension = origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://');
  if (!fromExtension) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'origin-not-allowed' }));
    return true;
  }

  const port = req.socket.localPort;
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin,
    'Cache-Control': 'no-store'
  });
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

    if (Date.now() - lastActivity > IDLE_EXIT_MS) cleanupAndExit(0);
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
