'use strict';

/**
 * 最小 RFC 6455 实现，只服务本项目的两个场景：
 *   1. 守护进程接受扩展与 CLI 的连接（服务端）
 *   2. CLI 用 Node 内建 WebSocket 连守护进程（客户端，见 client.js）
 * 因此这里只实现：握手、文本帧、分片、ping/pong/close。
 * 不实现扩展协商、二进制帧与压缩，足以支撑 CDP 的 JSON 往返。
 */

const crypto = require('crypto');
const http = require('http');

const ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + ACCEPT_GUID).digest('base64');
}

class WsConnection {
  constructor(socket, meta = {}) {
    this.socket = socket;
    this.meta = meta;
    this._buffer = Buffer.alloc(0);
    this._fragments = [];
    this._fragmentOpcode = 0;
    this.closed = false;
    this._listeners = { message: [], close: [] };
    this.lastSeen = Date.now();

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._destroy());
    socket.on('error', () => this._destroy());
  }

  on(event, fn) {
    if (this._listeners[event]) this._listeners[event].push(fn);
    return this;
  }

  _emit(event, ...args) {
    for (const fn of this._listeners[event] || []) {
      try { fn(...args); } catch (err) { /* 单个监听器异常不能拖垮连接 */ }
    }
  }

  _onData(chunk) {
    this.lastSeen = Date.now();
    this._buffer = Buffer.concat([this._buffer, chunk]);
    this._drain();
  }

  _drain() {
    for (;;) {
      const buf = this._buffer;
      if (buf.length < 2) return;

      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (buf.length < offset + 2) return;
        length = buf.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (buf.length < offset + 8) return;
        length = Number(buf.readBigUInt64BE(offset));
        offset += 8;
      }

      let mask = null;
      if (masked) {
        if (buf.length < offset + 4) return;
        mask = buf.subarray(offset, offset + 4);
        offset += 4;
      }

      if (buf.length < offset + length) return;

      let payload = buf.subarray(offset, offset + length);
      if (mask) {
        const out = Buffer.allocUnsafe(payload.length);
        for (let i = 0; i < payload.length; i += 1) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      }
      this._buffer = buf.subarray(offset + length);
      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    // 控制帧可以夹在分片中间，必须先处理
    if (opcode === 0x8) {
      this._sendFrame(0x8, Buffer.alloc(0));
      this._destroy();
      return;
    }
    if (opcode === 0x9) {
      this._sendFrame(0xa, payload);
      return;
    }
    if (opcode === 0xa) return;

    if (opcode === 0x1 || opcode === 0x2) {
      this._fragmentOpcode = opcode;
      this._fragments = [payload];
    } else if (opcode === 0x0) {
      this._fragments.push(payload);
    } else {
      return;
    }

    if (!fin) return;

    const data = this._fragments.length === 1 ? this._fragments[0] : Buffer.concat(this._fragments);
    const text = data.toString('utf8');
    this._fragments = [];
    if (this._fragmentOpcode === 0x1) this._emit('message', text);
  }

  _sendFrame(opcode, payload) {
    if (this.closed || !this.socket.writable) return;
    const length = payload.length;
    let header;
    if (length < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = length;
    } else if (length < 65536) {
      header = Buffer.allocUnsafe(4);
      header[1] = 126;
      header.writeUInt16BE(length, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    header[0] = 0x80 | opcode;
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch (_) {
      this._destroy();
    }
  }

  send(text) {
    this._sendFrame(0x1, Buffer.from(text, 'utf8'));
  }

  /** 心跳：维持守护进程侧的存活判断，同时让 MV3 服务工作线程保持唤醒 */
  ping() {
    this._sendFrame(0x9, Buffer.alloc(0));
  }

  _destroy() {
    if (this.closed) return;
    this.closed = true;
    try { this.socket.destroy(); } catch (_) { /* 已关闭 */ }
    this._emit('close');
  }

  close() {
    this._sendFrame(0x8, Buffer.alloc(0));
    this._destroy();
  }
}

/**
 * 启动仅监听回环地址的 WebSocket 服务。
 * 连接串：ws://127.0.0.1:PORT/?role=ext|cli&token=...
 *
 * onHttpRequest 用于在升级前处理普通 HTTP 请求（目前只有扩展的自动配对）。
 */
function createServer({ token, onConnection, onListen, onHttpRequest }) {
  const server = http.createServer((req, res) => {
    if (onHttpRequest && onHttpRequest(req, res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('nimblehand daemon\n');
  });

  server.on('upgrade', (req, socket) => {
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch (_) {
      socket.destroy();
      return;
    }

    if (url.searchParams.get('token') !== token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }

    // 回环 + 令牌已足够；仍校验 Origin，避免任意网页借浏览器发起连接
    const origin = req.headers.origin;
    if (origin && !origin.startsWith('chrome-extension://') && !origin.startsWith('moz-extension://') && !origin.startsWith('http://127.0.0.1')) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
    );

    const role = url.searchParams.get('role') || 'cli';
    onConnection(new WsConnection(socket, { role }));
  });

  server.on('error', (err) => {
    if (onListen) onListen(err);
  });

  return server;
}

module.exports = { createServer, WsConnection, acceptKey };
