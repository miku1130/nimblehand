'use strict';

/**
 * 浏览器命令实现。所有通道共享这里的逻辑：
 * 先 snap 拿到 @eN，再 click/fill 这些引用，坐标在动作时重新解算。
 */

const fs = require('fs');
const path = require('path');
const { openChannel } = require('./cdp');
const { buildSnapshot } = require('./snapshot');
const { readState, writeState, nextGeneration } = require('./config');

const MODIFIERS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, super: 4, shift: 8 };

const NAMED_KEYS = {
  // Enter/Tab/Space 必须带 text，否则页面收到的 keyDown 不带字符，表单不会提交
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', vk: 9, text: '\t' },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 }
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveKey(token) {
  const lower = token.toLowerCase();
  if (NAMED_KEYS[lower]) return NAMED_KEYS[lower];
  if (/^f([1-9]|1[0-2])$/.test(lower)) {
    const n = Number(lower.slice(1));
    return { key: `F${n}`, code: `F${n}`, vk: 111 + n };
  }
  if (/^[a-z]$/.test(lower)) {
    return { key: lower, code: `Key${lower.toUpperCase()}`, vk: lower.toUpperCase().charCodeAt(0), text: lower };
  }
  if (/^[0-9]$/.test(lower)) {
    return { key: lower, code: `Digit${lower}`, vk: lower.charCodeAt(0), text: lower };
  }
  return { key: token, code: token, vk: 0 };
}

async function pressCombo(channel, combo) {
  const parts = combo.split('+').map((s) => s.trim()).filter(Boolean);
  let modifiers = 0;
  const rest = [];
  for (const part of parts) {
    const mod = MODIFIERS[part.toLowerCase()];
    if (mod !== undefined) modifiers |= mod;
    else rest.push(part);
  }
  const base = rest.length ? resolveKey(rest[rest.length - 1]) : null;
  if (!base) throw new Error(`无法解析按键：${combo}`);

  const common = {
    modifiers,
    key: base.key,
    code: base.code,
    windowsVirtualKeyCode: base.vk,
    nativeVirtualKeyCode: base.vk
  };

  // 带字符的键要用 keyDown 并附 text；纯功能键用 rawKeyDown，否则页面会当成文本输入
  if (base.text && modifiers === 0) {
    await channel.send('Input.dispatchKeyEvent', {
      ...common,
      type: 'keyDown',
      text: base.text,
      unmodifiedText: base.text
    });
  } else {
    await channel.send('Input.dispatchKeyEvent', { ...common, type: 'rawKeyDown' });
  }
  await channel.send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' });
}

async function centerOf(channel, backendNodeId) {
  await channel.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
  const { model } = await channel.send('DOM.getBoxModel', { backendNodeId });
  const quad = model.border || model.content;
  if (!quad || quad.length !== 8) throw new Error('元素没有可点击区域');
  const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
  const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
  return { x: Math.round(x), y: Math.round(y) };
}

async function clickAt(channel, x, y) {
  const base = { x, y, button: 'left', clickCount: 1, modifiers: 0 };
  await channel.send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved', button: 'none' });
  await channel.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
  await sleep(20);
  await channel.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
}

async function waitReady(channel, timeoutMs = 15000) {
  const startedAt = Date.now();
  for (;;) {
    try {
      const res = await channel.send('Runtime.evaluate', {
        expression: 'document.readyState',
        returnByValue: true
      });
      if (res && res.result && res.result.value === 'complete') return true;
    } catch (_) {
      // 页面正在切换上下文，重试
    }
    if (Date.now() - startedAt > timeoutMs) return false;
    await sleep(150);
  }
}

function requireRef(state, ref) {
  const bucket = state.browser && state.browser.refs;
  if (!bucket || !bucket[ref]) {
    throw new Error(`引用 ${ref} 不存在或已失效，先运行 nimblehand browser snap`);
  }
  return bucket[ref];
}

/**
 * 把正在使用的标签页收进「nimblehand」标签组。
 *
 * 用户得随时能看出自己的浏览器里哪些页面正被代理占用，这正是标签组的作用。
 * 属于扩展 API，调试端口通道没有对应能力，因此全程尽力而为：
 * 失败只是少一个视觉标注，绝不影响命令本身，也不会在输出里报错。
 */
async function ensureGrouped(channel, state, tabId) {
  const bucket = state.browser && state.browser.tabId === tabId ? state.browser : null;
  if (bucket && bucket.groupChecked) return null;
  const res = await channel.group(tabId);
  // 只有「确实处理过」才记下，扩展没连上或版本旧时留待下一条命令重试
  if (bucket && res && (res.grouped || res.reason === 'in-user-group')) bucket.groupChecked = true;
  return res;
}

async function ensureTab(channel, state, explicitTab) {
  const target = explicitTab !== undefined ? explicitTab : state.browser && state.browser.tabId;
  if (target !== undefined && target !== null) {
    await channel.attach(target);
    await ensureGrouped(channel, state, target);
    return target;
  }
  const tabs = await channel.tabs();
  const active = tabs.find((t) => t.active) || tabs[0];
  if (!active) throw new Error('浏览器里没有可用的标签页');
  await channel.attach(active.id);
  await ensureGrouped(channel, state, active.id);
  return active.id;
}

function stateForTab(state, tabId) {
  if (!state.browser || state.browser.tabId !== tabId) {
    state.browser = { tabId, generation: 0, refs: {} };
  }
  return state.browser;
}

// ------------------------------------------------------------------- 命令

async function cmdTabs(ctx) {
  const channel = await openChannel({ via: ctx.flags.via });
  const tabs = await channel.tabs();
  channel.close();

  if (ctx.flags.json) {
    process.stdout.write(JSON.stringify(tabs, null, 2) + '\n');
    return;
  }
  if (!tabs.length) {
    process.stdout.write('没有标签页\n');
    return;
  }
  const activeId = ctx.state.browser && ctx.state.browser.tabId;
  tabs.forEach((tab, index) => {
    const marker = tab.id === activeId ? '*' : ' ';
    const tag = tab.group === 'nimblehand' ? '  ⟨nimblehand⟩' : '';
    process.stdout.write(`${marker} [${index + 1}] ${tab.title || '(无标题)'}${tag}\n      ${tab.url}\n`);
  });
}

async function cmdUse(ctx) {
  const channel = await openChannel({ via: ctx.flags.via });
  const tabs = await channel.tabs();
  const wanted = ctx.args[0];

  let picked = null;
  if (/^\d+$/.test(wanted)) {
    const index = Number(wanted) - 1;
    if (index >= 0 && index < tabs.length) picked = tabs[index];
  }
  if (!picked) picked = tabs.find((t) => String(t.id) === wanted);
  if (!picked) {
    const needle = String(wanted || '').toLowerCase();
    picked = tabs.find((t) => (t.title || '').toLowerCase().includes(needle) || (t.url || '').toLowerCase().includes(needle));
  }
  if (!picked) {
    channel.close();
    throw new Error(`找不到标签页：${wanted}，先运行 nimblehand browser tabs`);
  }

  await channel.attach(picked.id);
  ctx.state.browser = { tabId: picked.id, generation: 0, refs: {} };
  await ensureGrouped(channel, ctx.state, picked.id);
  writeState(ctx.state);
  channel.close();
  process.stdout.write(`已切换：${picked.title || '(无标题)'}\n${picked.url}\n`);
}

async function cmdOpen(ctx) {
  const url = ctx.args[0];
  if (!url) throw new Error('用法：nimblehand browser open <url>');

  // 只给了域名时补上协议，省掉一次「找不到页面」的往返。
  // 协议名允许连字符，否则 chrome-extension:// 之类会被误补成 https://
  const target = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`;
  const channel = await openChannel({ via: ctx.flags.via });
  // --new-window：另开一个窗口跑任务，不打断用户当前窗口的标签布局
  const tab = await channel.open(target, { newWindow: Boolean(ctx.flags['new-window']) });
  ctx.state.browser = { tabId: tab.id, generation: 0, refs: {} };
  // 代理自己开的页面，直接归到自己名下，别混进用户的标签里
  await ensureGrouped(channel, ctx.state, tab.id);
  await waitReady(channel);
  writeState(ctx.state);
  channel.close();
  process.stdout.write(`已打开 [${tab.id}] ${tab.title || target}\n`);
}

async function cmdClose(ctx) {
  const channel = await openChannel({ via: ctx.flags.via });
  const tabs = await channel.tabs();
  const wanted = ctx.args[0];

  let targetId = ctx.state.browser && ctx.state.browser.tabId;
  if (wanted) {
    if (/^\d+$/.test(wanted)) {
      const tab = tabs[Number(wanted) - 1];
      if (tab) targetId = tab.id;
    } else {
      const tab = tabs.find((t) => String(t.id) === wanted) ||
        tabs.find((t) => (t.title || '').toLowerCase().includes(wanted.toLowerCase()));
      if (tab) targetId = tab.id;
    }
  }
  if (!targetId) {
    channel.close();
    throw new Error('没有可关闭的标签页；用 browser close <序号> 指定');
  }

  await channel.closeTab(targetId);
  if (ctx.state.browser && ctx.state.browser.tabId === targetId) {
    ctx.state.browser = { tabId: null, generation: 0, refs: {} };
    writeState(ctx.state);
  }
  channel.close();
  process.stdout.write(`已关闭标签页 ${targetId}\n`);
}

async function cmdSnap(ctx) {
  const channel = await openChannel({ via: ctx.flags.via });
  const tabId = await ensureTab(channel, ctx.state, ctx.flags.tab);
  await channel.send('DOM.enable', {}).catch(() => {});

  const { nodes } = await channel.send('Accessibility.getFullAXTree', {});
  const result = buildSnapshot(nodes, {
    interactiveOnly: !ctx.flags.all,
    includeContent: Boolean(ctx.flags.all),
    maxNodes: ctx.flags.max ? Number(ctx.flags.max) : undefined
  });

  const bucket = stateForTab(ctx.state, tabId);
  bucket.generation = nextGeneration(ctx.state);
  bucket.refs = result.refs;
  bucket.url = channel.info && channel.info.url;
  writeState(ctx.state);
  channel.close();

  if (ctx.flags.json) {
    process.stdout.write(JSON.stringify({ tabId, generation: bucket.generation, ...result }, null, 2) + '\n');
    return;
  }
  if (!result.text) {
    process.stdout.write('（没有可交互元素，试试 --all 看完整结构）\n');
    return;
  }
  process.stdout.write(result.text + '\n');
  if (result.truncated) {
    process.stdout.write(`\n… 已截断，共渲染 ${result.count} 个节点；用 --max 调高上限\n`);
  }
}

async function cmdClick(ctx) {
  const ref = ctx.args[0];
  if (!ref) throw new Error('用法：nimblehand browser click @eN');
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);
  const target = requireRef(ctx.state, ref.replace(/^@/, ''));

  const { x, y } = await centerOf(channel, target.backendNodeId);
  await clickAt(channel, x, y);
  channel.close();
  process.stdout.write(`已点击 ${ref}（${target.role}${target.name ? ` "${target.name}"` : ''}）@ ${x},${y}\n`);
}

async function cmdFill(ctx) {
  const ref = ctx.args[0];
  const text = ctx.args.slice(1).join(' ');
  if (!ref) throw new Error('用法：nimblehand browser fill @eN "文本"');
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);
  const target = requireRef(ctx.state, ref.replace(/^@/, ''));

  await channel.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: target.backendNodeId }).catch(() => {});
  try {
    await channel.send('DOM.focus', { backendNodeId: target.backendNodeId });
  } catch (_) {
    // 部分元素不支持 DOM.focus，退回点击聚焦
    const { x, y } = await centerOf(channel, target.backendNodeId);
    await clickAt(channel, x, y);
  }
  await pressCombo(channel, 'Ctrl+A');
  await channel.send('Input.insertText', { text });
  channel.close();
  process.stdout.write(`已填入 ${ref}：${text.length > 60 ? text.slice(0, 59) + '…' : text}\n`);
}

async function cmdType(ctx) {
  const text = ctx.args.join(' ');
  if (!text) throw new Error('用法：nimblehand browser type "文本"');
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);
  if (ctx.flags.slow) {
    // 需要逐键事件（受控组件监听 keydown）时才用
    for (const ch of text) {
      await channel.send('Input.dispatchKeyEvent', { type: 'char', text: ch });
    }
  } else {
    await channel.send('Input.insertText', { text });
  }
  channel.close();
  process.stdout.write(`已输入 ${text.length} 个字符\n`);
}

async function cmdKey(ctx) {
  const combo = ctx.args.join(' ') || 'Enter';
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);
  await pressCombo(channel, combo);
  channel.close();
  process.stdout.write(`已按键：${combo}\n`);
}

async function cmdNav(ctx) {
  const url = ctx.args[0];
  if (!url) throw new Error('用法：nimblehand browser nav <url>');
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);
  await channel.send('Page.enable', {}).catch(() => {});
  await channel.send('Page.navigate', { url });
  const ok = await waitReady(channel);
  channel.close();
  process.stdout.write(`${ok ? '已加载' : '已发出跳转（等待超时）'}：${url}\n`);
}

async function cmdText(ctx) {
  const limit = ctx.flags.max ? Number(ctx.flags.max) : 8000;
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);
  const res = await channel.send('Runtime.evaluate', {
    expression: 'document.body ? document.body.innerText : ""',
    returnByValue: true
  });
  channel.close();
  const text = (res && res.result && res.result.value) || '';
  const out = text.length > limit ? text.slice(0, limit) + `\n…（已截断，原文 ${text.length} 字符）` : text;
  process.stdout.write(out + '\n');
}

async function cmdJs(ctx) {
  const expression = ctx.args.join(' ');
  if (!expression) throw new Error('用法：nimblehand browser js "<表达式>"');
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);
  const res = await channel.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  channel.close();
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text || 'JS 执行异常');
  }
  const value = res.result && res.result.value;
  process.stdout.write((typeof value === 'string' ? value : JSON.stringify(value, null, 2)) + '\n');
}

async function cmdShot(ctx) {
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);

  // 被遮挡的后台标签页要等到下一次渲染帧才能截图，实测会卡住几十秒。
  // 先提到前台；引擎拒绝时退回 fromSurface:false，从渲染进程直接取帧。
  await channel.send('Page.bringToFront', {}).catch(() => {});
  let data;
  try {
    ({ data } = await channel.send('Page.captureScreenshot', { format: 'png' }));
  } catch (_) {
    ({ data } = await channel.send('Page.captureScreenshot', { format: 'png', fromSurface: false }));
  }
  channel.close();
  const out = path.resolve(ctx.args[0] || `shot-${Date.now()}.png`);
  fs.writeFileSync(out, Buffer.from(data, 'base64'));
  process.stdout.write(`${out}\n`);
}

async function cmdWait(ctx) {
  const spec = ctx.args[0];
  if (!spec) throw new Error('用法：nimblehand browser wait <毫秒|CSS 选择器|@eN>');
  const channel = await openChannel({ via: ctx.flags.via });
  await ensureTab(channel, ctx.state);

  if (/^\d+$/.test(spec)) {
    await sleep(Number(spec));
    channel.close();
    process.stdout.write(`已等待 ${spec}ms\n`);
    return;
  }

  let expression;
  if (spec.startsWith('@')) {
    const ref = requireRef(ctx.state, spec.slice(1));
    expression = `!!document.querySelector('*')`;
    // 引用已经解算过坐标，这里改为等待该节点仍可点击
    const startedAt = Date.now();
    for (;;) {
      try {
        await centerOf(channel, ref.backendNodeId);
        channel.close();
        process.stdout.write(`${spec} 已可点击\n`);
        return;
      } catch (_) {
        if (Date.now() - startedAt > 15000) {
          channel.close();
          throw new Error(`等待 ${spec} 超时`);
        }
        await sleep(200);
      }
    }
  } else {
    expression = `!!document.querySelector(${JSON.stringify(spec)})`;
  }

  const startedAt = Date.now();
  for (;;) {
    const res = await channel.send('Runtime.evaluate', { expression, returnByValue: true });
    if (res && res.result && res.result.value) {
      channel.close();
      process.stdout.write(`元素已出现：${spec}\n`);
      return;
    }
    if (Date.now() - startedAt > 15000) {
      channel.close();
      throw new Error(`等待 ${spec} 超时`);
    }
    await sleep(200);
  }
}

module.exports = {
  cmdTabs,
  cmdUse,
  cmdOpen,
  cmdClose,
  cmdSnap,
  cmdClick,
  cmdFill,
  cmdType,
  cmdKey,
  cmdNav,
  cmdText,
  cmdJs,
  cmdShot,
  cmdWait,
  pressCombo,
  centerOf,
  clickAt,
  waitReady,
  resolveKey
};
