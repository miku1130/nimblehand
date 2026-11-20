'use strict';

/**
 * Nimblehand Bridge —— 一个「哑」的 CDP 隧道。
 *
 * 它把 chrome.debugger 包成一条 WebSocket 消息通道，所有判断逻辑都留在 CLI 里。
 * 这样做的好处：浏览器通道和调试端口通道可以共用同一套命令实现，
 * 扩展只负责「把 CDP 命令送达这个标签页并回传结果」。
 */

const DEFAULTS = { url: 'ws://127.0.0.1:47821', token: '' };
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30000;

let socket = null;
let state = 'idle';
let retryDelay = RECONNECT_MIN_MS;
let reconnectTimer = null;
const attached = new Set();

function setState(next) {
  state = next;
}

function browserName() {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'edge';
  if (/OPR\//.test(ua)) return 'opera';
  if (/Chrome\//.test(ua)) return 'chrome';
  return 'chromium';
}

async function getConfig() {
  const stored = await chrome.storage.local.get(['url', 'token']);
  return { url: stored.url || DEFAULTS.url, token: stored.token || DEFAULTS.token };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    const { token } = await getConfig();
    if (token) connect();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, RECONNECT_MAX_MS);
}

function closeSocket() {
  if (!socket) return;
  try {
    socket.onclose = null;
    socket.close();
  } catch (_) { /* 已关闭 */ }
  socket = null;
}

async function connect() {
  const { url, token } = await getConfig();
  if (!token) {
    setState('unconfigured');
    return;
  }

  closeSocket();
  const target = `${url.replace(/\/$/, '')}/?role=ext&token=${encodeURIComponent(token)}`;

  let next;
  try {
    next = new WebSocket(target);
  } catch (_) {
    setState('disconnected');
    scheduleReconnect();
    return;
  }
  socket = next;

  next.onopen = () => {
    retryDelay = RECONNECT_MIN_MS;
    setState('connected');
    next.send(JSON.stringify({
      op: 'hello',
      info: { browser: browserName(), version: chrome.runtime.getManifest().version }
    }));
  };

  next.onmessage = (event) => {
    handleMessage(event.data).catch(() => { /* 单条消息失败不影响连接 */ });
  };

  next.onclose = () => {
    if (socket === next) socket = null;
    setState('disconnected');
    scheduleReconnect();
  };

  next.onerror = () => {
    // onclose 会跟着触发，这里只确保状态可读
    if (state !== 'connected') setState('disconnected');
  };
}

async function handleMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (_) {
    return;
  }

  // 守护进程心跳，用来保持 MV3 服务工作线程存活
  if (msg.op === 'tick' || msg.op === 'hello-ack') return;
  if (!msg.id) return;

  let reply;
  try {
    reply = await dispatch(msg);
  } catch (err) {
    reply = { ok: false, error: err && err.message ? err.message : String(err) };
  }
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ ...reply, id: msg.id }));
  }
}

async function dispatch(msg) {
  switch (msg.op) {
    case 'tabs': {
      const tabs = await chrome.tabs.query({});
      return { ok: true, tabs: tabs.map(tabInfo) };
    }

    case 'open': {
      const tab = await chrome.tabs.create({ url: msg.url });
      await ensureAttached(tab.id);
      return { ok: true, tab: tabInfo(tab) };
    }

    case 'close': {
      await safeDetach(msg.tabId);
      await chrome.tabs.remove(msg.tabId);
      return { ok: true };
    }

    case 'attach': {
      await ensureAttached(msg.tabId);
      return { ok: true };
    }

    case 'detach': {
      await safeDetach(msg.tabId);
      return { ok: true };
    }

    case 'cdp': {
      await ensureAttached(msg.tabId);
      try {
        const result = await chrome.debugger.sendCommand({ tabId: msg.tabId }, msg.method, msg.params || {});
        return { ok: true, result };
      } catch (err) {
        return { ok: false, error: `${msg.method}: ${err.message}`, detail: { code: err.code } };
      }
    }

    default:
      return { ok: false, error: `unknown-op:${msg.op}` };
  }
}

function tabInfo(tab) {
  return {
    id: tab.id,
    title: tab.title || '',
    url: tab.url || tab.pendingUrl || '',
    active: Boolean(tab.active),
    windowId: tab.windowId,
    pinned: Boolean(tab.pinned)
  };
}

async function ensureAttached(tabId) {
  if (attached.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (err) {
    // 已附着（例如上一轮没清理干净）不视为失败；真正冲突是 DevTools 占用
    if (!/already attached/i.test(err.message)) {
      throw new Error(`无法附着标签页 ${tabId}：${err.message}`);
    }
  }
  attached.add(tabId);
}

async function safeDetach(tabId) {
  if (!attached.has(tabId)) return;
  try {
    await chrome.debugger.detach({ tabId });
  } catch (_) {
    // 标签页可能已经关闭
  }
  attached.delete(tabId);
}

chrome.debugger.onDetach.addListener((source) => {
  if (source && source.tabId !== undefined) attached.delete(source.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attached.delete(tabId);
});

chrome.alarms.create('nh-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => {
  if (!socket || socket.readyState !== WebSocket.OPEN) connect();
});

chrome.runtime.onStartup.addListener(() => connect());
chrome.runtime.onInstalled.addListener(() => connect());

// 弹窗查询状态 / 触发操作
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.op === 'status') {
    sendResponse({
      state,
      tabs: attached.size,
      browser: browserName(),
      version: chrome.runtime.getManifest().version
    });
    return false;
  }
  if (msg.op === 'connect') {
    retryDelay = RECONNECT_MIN_MS;
    connect().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.op === 'disconnect') {
    getConfig().then(async (cfg) => {
      await chrome.storage.local.set({ url: cfg.url, token: cfg.token, wantConnect: false });
      closeSocket();
      setState('disconnected');
      sendResponse({ ok: true });
    });
    return true;
  }
  return false;
});

// 服务工作线程被唤醒时主动恢复连接
connect();
