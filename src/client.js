'use strict';

/**
 * CLI 到守护进程的传输层。
 * 使用 Node 22+ 内建的全局 WebSocket，不引入第三方依赖。
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { paths, readToken, readJson } = require('./config');

const CONNECT_TIMEOUT_MS = 2500;
const DAEMON_BOOT_TIMEOUT_MS = 6000;

function isAlive(info) {
  if (!info || !info.pid || !info.port) return false;
  try {
    process.kill(info.pid, 0);
    return true;
  } catch (_) {
    return false;
  }
}

function openSocket(port) {
  const token = readToken();
  const url = `ws://127.0.0.1:${port}/?role=cli&token=${token}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(url);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch (_) { /* 连接尚未建立 */ }
      reject(new Error('daemon-timeout'));
    }, CONNECT_TIMEOUT_MS);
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
      reject(new Error('daemon-unreachable'));
    });
  });
}

function spawnDaemon() {
  const entry = path.join(__dirname, 'daemon.js');
  const child = spawn(process.execPath, [entry], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env }
  });
  child.unref();
}

async function waitForDaemon() {
  const startedAt = Date.now();
  while (Date.now() - startedAt < DAEMON_BOOT_TIMEOUT_MS) {
    const info = readJson(paths.daemon, null);
    if (isAlive(info)) {
      try {
        return await openSocket(info.port);
      } catch (_) {
        // 端口已写入但还没进入监听，继续等
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('daemon-boot-timeout');
}

// 本次进程是否亲手拉起过守护进程：拉起来的那一刻扩展还没连上，
// 上层要靠它决定「等扩展重连」还是「直接报错」
let spawnedLast = false;

/** 懒启动：有存活的守护进程就复用，否则拉一个起来 */
async function connect() {
  spawnedLast = false;
  const info = readJson(paths.daemon, null);
  const expected = require('../package.json').version;

  // 升级后旧守护进程仍在跑旧代码，必须换掉，否则新命令会报 unknown-op
  if (isAlive(info) && info.version && info.version !== expected) {
    try { process.kill(info.pid); } catch (_) { /* 可能刚好退出 */ }
    try { fs.unlinkSync(paths.daemon); } catch (_) { /* 忽略 */ }
  } else if (isAlive(info)) {
    try {
      return await openSocket(info.port);
    } catch (_) {
      // 进程在但端口不通，视为陈旧记录
      try { fs.unlinkSync(paths.daemon); } catch (_) { /* 忽略 */ }
    }
  }
  spawnDaemon();
  spawnedLast = true;
  return waitForDaemon();
}

function wasSpawned() {
  return spawnedLast;
}

/**
 * 单个请求往返。CLI 是短生命周期进程，每条命令连一次即可。
 * 返回 {ok, ...}；连接层故障抛出异常由上层转换成可读错误。
 */
function rpc(ws, payload) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1e9);
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMessage);
      reject(new Error('daemon-rpc-timeout'));
    }, 35000);
    timer.unref();

    function onMessage(event) {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      resolve(msg);
    }

    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ ...payload, id }));
  });
}

async function withDaemon(fn) {
  const ws = await connect();
  try {
    return await fn(ws);
  } finally {
    try { ws.close(); } catch (_) { /* 已断开 */ }
  }
}

module.exports = { connect, rpc, withDaemon, isAlive, openSocket, waitForDaemon, wasSpawned };
