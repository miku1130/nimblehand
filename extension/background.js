'use strict';

/**
 * Nimblehand Bridge —— 一个「哑」的 CDP 隧道。
 *
 * 它把 chrome.debugger 包成一条 WebSocket 消息通道，所有判断逻辑都留在 CLI 里。
 * 这样做的好处：浏览器通道和调试端口通道可以共用同一套命令实现，
 * 扩展只负责「把 CDP 命令送达这个标签页并回传结果」。
 */

const DEFAULTS = { url: '', token: '' };

// 与 src/constants.js 保持一致：守护进程从这个端口开始找空位
const PORT_BASE = 47821;
const PORT_SCAN = 24;

const RECONNECT_MIN_MS = 500;
// 服务工作线程还活着时，退避上限压到 2 秒：守护进程可能刚被懒启动拉起来，
// 这一轮重试越快，用户第一条命令的等待就越短。
// （工作线程被回收后由 alarm 唤醒，那个下限是 30 秒，浏览器定的，改不了。）
const RECONNECT_MAX_MS = 2000;

// 代理专用的标签组：一眼就能看出哪些页面正被 AI 占用
const GROUP_TITLE = 'nimblehand';
const GROUP_COLOR = 'purple';
// chrome.tabGroups.TAB_GROUP_ID_NONE，写成字面量以免依赖常量表
const NO_GROUP = -1;

let socket = null;
let state = 'idle';
let retryDelay = RECONNECT_MIN_MS;
let reconnectTimer = null;
let discovering = false;
const attached = new Set();

function setState(next) {
  state = next;
}

/**
 * 自动配对：向本地端口段询问守护进程地址与令牌。
 *
 * 这样用户装完扩展就什么都不用填。守护进程只对
 * Origin === chrome-extension://<本扩展 ID> 的请求应答，
 * 网页与其它扩展都拿不到令牌。
 */
async function discoverDaemon() {
  if (discovering) return null;
  discovering = true;
  try {
    for (let port = PORT_BASE; port < PORT_BASE + PORT_SCAN; port += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/pair`, {
          cache: 'no-store'
        });
        if (!res.ok) continue;
        const data = await res.json();
        if (data && data.ok && data.token) {
          const config = { url: `ws://127.0.0.1:${data.port || port}`, token: data.token };
          await chrome.storage.local.set(config);
          return config;
        }
      } catch (_) {
        // 该端口没有守护进程，继续下一个
      }
    }
    return null;
  } finally {
    discovering = false;
  }
}

async function resolveConfig() {
  const stored = await chrome.storage.local.get(['url', 'token']);
  if (stored.token) {
    return { url: stored.url || `ws://127.0.0.1:${PORT_BASE}`, token: stored.token };
  }
  // 没配过令牌就走自动发现；失败则保持 unconfigured 等重试
  return discoverDaemon();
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

/** 清掉已存令牌，让下一次连接重新自动发现 */
async function forgetToken() {
  await chrome.storage.local.remove(['token', 'url']);
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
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
  const config = await resolveConfig().catch(() => null);
  if (!config || !config.token) {
    setState('unconfigured');
    // 守护进程可能还没起来（首次使用、或刚登录），稍后再试
    scheduleReconnect();
    return;
  }
  const { url, token } = config;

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
      // 顺带带上分组标题，CLI 才能标出哪些标签属于本工具
      const titles = await groupTitles(tabs);
      return { ok: true, tabs: tabs.map((tab) => tabInfo(tab, titles)) };
    }

    case 'group': {
      return ensureGroup(msg.tabId);
    }

    case 'open': {
      let tab;
      if (msg.newWindow) {
        // 独立窗口跑任务：用户的当前窗口布局完全不受影响
        tab = await chrome.windows.create({ url: msg.url, focused: true }).then((w) => w.tabs[0]);
      } else {
        tab = await chrome.tabs.create({ url: msg.url });
      }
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

function tabInfo(tab, groupTitlesByTab) {
  const groupId = typeof tab.groupId === 'number' ? tab.groupId : NO_GROUP;
  return {
    id: tab.id,
    title: tab.title || '',
    url: tab.url || tab.pendingUrl || '',
    active: Boolean(tab.active),
    windowId: tab.windowId,
    pinned: Boolean(tab.pinned),
    grouped: groupId !== NO_GROUP,
    group: groupTitlesByTab ? groupTitlesByTab.get(tab.id) || '' : ''
  };
}

/** 每个标签所属分组的标题（只有已分组的标签才查一次） */
async function groupTitles(tabs) {
  const cache = new Map();
  const byTab = new Map();
  for (const tab of tabs) {
    const groupId = typeof tab.groupId === 'number' ? tab.groupId : NO_GROUP;
    if (groupId === NO_GROUP) continue;
    if (!cache.has(groupId)) {
      const group = await chrome.tabGroups.get(groupId).catch(() => null);
      cache.set(groupId, group ? group.title || '' : '');
    }
    byTab.set(tab.id, cache.get(groupId));
  }
  return byTab;
}

/**
 * 把标签页收进代理专属标签组。
 *
 * 两条原则：
 *   1. 绝不拆散用户自己建的分组——已在别人的组里就原样不动，只回报原因。
 *   2. 同一个窗口复用同一个组，不每来一个标签就新建一个。
 */
async function ensureGroup(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const current = typeof tab.groupId === 'number' ? tab.groupId : NO_GROUP;

  if (current !== NO_GROUP) {
    const group = await chrome.tabGroups.get(current).catch(() => null);
    if (group && group.title === GROUP_TITLE) {
      return { ok: true, grouped: true, groupId: current, reused: true };
    }
    // 用户自己的分组：保持原样
    return {
      ok: true,
      grouped: false,
      reason: 'in-user-group',
      groupId: current,
      title: group ? group.title || '' : ''
    };
  }

  // 每个窗口一个组，按窗口号记住：跨窗口复用同一个组会把标签拖到别的窗口去
  const groupId = await groupForWindow(tab.windowId);
  if (groupId !== null) {
    await chrome.tabs.group({ tabIds: [tabId], groupId });
    return { ok: true, grouped: true, groupId, reused: true };
  }

  const created = await chrome.tabs.group({ tabIds: [tabId] });
  await chrome.tabGroups.update(created, {
    title: GROUP_TITLE,
    color: GROUP_COLOR,
    collapsed: false
  });
  await rememberGroup(tab.windowId, created);
  return { ok: true, grouped: true, groupId: created, created: true };
}

/** 取本窗口已存在的本工具分组；组已关闭则返回 null */
async function groupForWindow(windowId) {
  const stored = await chrome.storage.local.get(['groupIds']);
  const saved = (stored.groupIds || {})[windowId];
  if (saved === undefined) return null;
  const group = await chrome.tabGroups.get(saved).catch(() => null);
  if (!group || group.windowId !== windowId) return null;
  return saved;
}

async function rememberGroup(windowId, groupId) {
  const stored = await chrome.storage.local.get(['groupIds']);
  const map = stored.groupIds || {};
  map[windowId] = groupId;
  await chrome.storage.local.set({ groupIds: map });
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
  if (msg.op === 'reconnect') {
    // 手动「重新配对」：丢掉旧令牌，重新向守护进程索取
    (async () => {
      await forgetToken();
      retryDelay = RECONNECT_MIN_MS;
      await connect();
      sendResponse({ ok: true, state });
    })();
    return true;
  }
  if (msg.op === 'disconnect') {
    (async () => {
      await forgetToken();
      closeSocket();
      setState('disconnected');
      sendResponse({ ok: true });
    })();
    return true;
  }
  return false;
});

// 服务工作线程被唤醒时主动恢复连接
connect();
