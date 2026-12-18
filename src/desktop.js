'use strict';

/**
 * 桌面通道：把 PowerShell 里的 .NET UIA 包装成命令行。
 * 选 PowerShell 而不是 Python，是因为它在 Windows 上必定存在，
 * 且实测冷启约 150ms——比装 Python 包再冷启快一个数量级。
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { writeState, nextGeneration } = require('./config');

const SCRIPT = path.join(__dirname, '..', 'desktop', 'uia.ps1');
const MAX_BUFFER = 32 * 1024 * 1024;
const TIMEOUT_MS = 45000;

function runPs(payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: payload.action !== 'assist' }
    );

    const outChunks = [];
    const errChunks = [];
    let size = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch (_) { /* 已退出 */ }
      reject(new Error('PowerShell 执行超时'));
    }, payload.action === 'assist' ? 60000 : TIMEOUT_MS);
    timer.unref();

    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BUFFER) {
        try { child.kill(); } catch (_) { /* 已退出 */ }
        return;
      }
      outChunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => errChunks.push(chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`无法启动 PowerShell：${err.message}`));
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const text = Buffer.concat(outChunks).toString('utf8').trim();
      if (!text) {
        const err = Buffer.concat(errChunks).toString('utf8').trim();
        reject(new Error(err || 'PowerShell 没有返回结果'));
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed.ok === false) reject(new Error(parsed.error || 'UIA 操作失败'));
        else resolve(parsed);
      } catch (_) {
        reject(new Error(`无法解析 UIA 输出：${text.slice(0, 300)}`));
      }
    });

    try {
      child.stdin.write(JSON.stringify(payload), 'utf8');
      child.stdin.end();
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`写入 PowerShell 失败：${err.message}`));
      }
    }
  });
}

function requireWindow(state) {
  const desktop = state.desktop;
  if (!desktop || !desktop.hwnd) {
    throw new Error('还没有选中窗口，先运行 nimblehand desktop windows 再 desktop use <序号>');
  }
  return desktop;
}

function requireRef(state, ref) {
  const bucket = state.desktop && state.desktop.refs;
  const key = ref.replace(/^@/, '');
  if (!bucket || !bucket[key]) {
    throw new Error(`引用 ${ref} 不存在或已失效，先运行 nimblehand desktop snap`);
  }
  return bucket[key];
}

function truncate(text, limit) {
  if (!text) return '';
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat;
}

async function listWindows() {
  const res = await runPs({ action: 'windows' });
  return (res.windows || []).filter((w) => w.title && !w.offscreen);
}

async function cmdWindows(ctx) {
  const windows = await listWindows();

  // 把这次列出的顺序记下来：窗口枚举按 z-order 走，随时会变；
  // 不记的话「windows 里看到 3 号是 Edge，use 3 却是别的窗口」。
  ctx.state.windows = windows.map((w) => ({ hwnd: w.hwnd, title: w.title }));
  writeState(ctx.state);

  if (ctx.flags.json) {
    process.stdout.write(JSON.stringify(windows, null, 2) + '\n');
    return;
  }
  if (!windows.length) {
    process.stdout.write('没有可见窗口\n');
    return;
  }
  const activeHwnd = ctx.state.desktop && ctx.state.desktop.hwnd;
  windows.forEach((w, index) => {
    const marker = w.hwnd === activeHwnd ? '*' : ' ';
    process.stdout.write(`${marker} [${index + 1}] ${w.title}\n      ${w.role} · ${w.class} · pid ${w.pid}\n`);
  });
}

async function cmdUse(ctx) {
  const wanted = ctx.args[0];
  if (!wanted) throw new Error('用法：nimblehand desktop use <序号|标题关键词>');

  const saved = Array.isArray(ctx.state.windows) ? ctx.state.windows : [];
  const fresh = await listWindows();
  const alive = new Set(fresh.map((w) => w.hwnd));

  let picked = null;
  if (/^\d+$/.test(wanted)) {
    const index = Number(wanted) - 1;
    const fromSaved = saved[index];
    // 优先按上次列出的顺序取，序号才对得上用户屏幕上看到的那一份
    if (fromSaved && alive.has(fromSaved.hwnd)) {
      picked = fresh.find((w) => w.hwnd === fromSaved.hwnd);
    } else if (fromSaved && !alive.has(fromSaved.hwnd)) {
      throw new Error(`[${wanted}]「${fromSaved.title}」已关闭，重新运行 nimblehand desktop windows`);
    }
    if (!picked && index >= 0 && index < fresh.length) picked = fresh[index];
  }
  if (!picked) {
    const needle = String(wanted).toLowerCase();
    picked = fresh.find((w) => w.title.toLowerCase().includes(needle));
  }
  if (!picked) throw new Error(`找不到窗口：${wanted}`);

  ctx.state.desktop = { hwnd: picked.hwnd, pid: picked.pid, title: picked.title, generation: 0, refs: {} };
  writeState(ctx.state);
  process.stdout.write(`已选中：${picked.title}（hwnd ${picked.hwnd}）\n`);
}

async function cmdSnap(ctx) {
  const win = requireWindow(ctx.state);
  const res = await runPs({
    action: 'tree',
    hwnd: win.hwnd,
    depth: ctx.flags.depth ? Number(ctx.flags.depth) : 10,
    max: ctx.flags.max ? Number(ctx.flags.max) : 800
  });

  const nodes = res.nodes || [];
  const refs = {};
  const lines = [];

  for (const node of nodes) {
    // 纯容器且无名的情况已在 PowerShell 侧过滤，这里补一层空文本兜底。
    // fullName 用于路径失效后按身份重新定位，所以不截断。
    const ref = `w${Object.keys(refs).length + 1}`;
    refs[ref] = {
      path: node.path,
      role: node.role,
      name: truncate(node.name, 60),
      fullName: node.name
    };

    const parts = [`[@${ref}]`, node.role];
    if (node.name) parts.push(`"${truncate(node.name, 60)}"`);
    if (node.value) parts.push(`value="${truncate(node.value, 40)}"`);
    if (node.enabled === false) parts.push('[disabled]');
    lines.push(`${'  '.repeat(Math.min(node.depth, 12))}${parts.join(' ')}`);
  }

  ctx.state.desktop = {
    hwnd: win.hwnd,
    pid: win.pid,
    title: win.title,
    generation: nextGeneration(ctx.state),
    refs
  };
  writeState(ctx.state);

  if (ctx.flags.json) {
    process.stdout.write(JSON.stringify({ window: res.window, nodes, refs }, null, 2) + '\n');
    return;
  }
  if (!lines.length) {
    process.stdout.write('（此窗口没有可读的无障碍节点，改用 desktop shot 看画面）\n');
    return;
  }
  process.stdout.write(`${win.title}\n${lines.join('\n')}\n`);
}

async function cmdAssist(ctx) {
  const { flags, args } = ctx;
  const text = args.join(' ').trim();
  const voice = flags.voice === true;
  const usage = '用法：nimblehand desktop assist ("点击 保存" | --voice) [--lang zh-CN|en-US] [--ocr] [--preview] [--json]';
  if (voice === Boolean(text) || text.length > 140) throw new Error(usage);
  for (const [key, value] of Object.entries(flags)) {
    if (key === 'lang' && ['zh-CN', 'en-US'].includes(value)) continue;
    if (!['voice', 'preview', 'ocr', 'json'].includes(key) || value !== true) throw new Error(usage);
  }
  const win = requireWindow(ctx.state);
  if (!win.pid) throw new Error('请重新运行 desktop use 选中窗口，再使用 assist');
  if (voice) process.stderr.write('提示音后说「点击 / 标出」加名称，或 “click / mark” + label (en-US)…\n');
  const res = await runPs({
    action: 'assist', hwnd: win.hwnd, pid: win.pid, text, voice,
    lang: flags.lang, ocr: !!flags.ocr, preview: !!flags.preview
  });
  if (flags.json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return;
  }
  const status = { preview: '仅预览', cancelled: '已取消', clicked: '已点击' };
  const detail = res.label ? `：${res.label}（${res.source}，${res.x},${res.y}）` : '';
  process.stdout.write(`${status[res.status]}${detail}\n`);
}

async function cmdClick(ctx) {
  const ref = ctx.args[0];
  if (!ref) throw new Error('用法：nimblehand desktop click @wN');
  const win = requireWindow(ctx.state);
  const target = requireRef(ctx.state, ref);
  const res = await runPs({
    action: 'click',
    hwnd: win.hwnd,
    path: target.path,
    role: target.role,
    name: target.fullName
  });
  process.stdout.write(`已点击 ${ref}（${target.role}${target.name ? ` "${target.name}"` : ''}，方式 ${res.via}）\n`);
}

async function cmdSet(ctx) {
  const ref = ctx.args[0];
  const text = ctx.args.slice(1).join(' ');
  if (!ref) throw new Error('用法：nimblehand desktop set @wN "文本"');
  const win = requireWindow(ctx.state);
  const target = requireRef(ctx.state, ref);
  const res = await runPs({
    action: 'set',
    hwnd: win.hwnd,
    path: target.path,
    role: target.role,
    name: target.fullName,
    text
  });
  process.stdout.write(`已写入 ${ref}（方式 ${res.via}）\n`);
}

async function cmdType(ctx) {
  const text = ctx.args.join(' ');
  if (!text) throw new Error('用法：nimblehand desktop type "文本"');
  const win = requireWindow(ctx.state);
  await runPs({ action: 'focus', hwnd: win.hwnd, path: '' }).catch(() => {});
  const res = await runPs({ action: 'type', hwnd: win.hwnd, text });
  process.stdout.write(`已输入 ${text.length} 个字符（方式 ${res.via}）\n`);
}

async function cmdKey(ctx) {
  const combo = ctx.args.join(' ') || 'Enter';
  requireWindow(ctx.state);
  await runPs({ action: 'key', combo });
  process.stdout.write(`已按键：${combo}\n`);
}

async function cmdApp(ctx) {
  const name = ctx.args.join(' ');
  if (!name) throw new Error('用法：nimblehand desktop app <可执行文件或应用名>');
  const res = await runPs({ action: 'launch', target: name });
  process.stdout.write(`已启动 ${name}（pid ${res.pid}）\n`);
  if (res.hwnd) {
    ctx.state.desktop = { hwnd: res.hwnd, pid: res.pid, title: res.title || name, generation: 0, refs: {} };
    writeState(ctx.state);
    process.stdout.write(`已选中窗口：${res.title || name}\n`);
  }
}

async function cmdShot(ctx) {
  const win = requireWindow(ctx.state);
  const out = path.resolve(ctx.args[0] || `desktop-${Date.now()}.png`);
  const res = await runPs({ action: 'shot', hwnd: win.hwnd, out });
  process.stdout.write(`${out} (${res.width}x${res.height})\n`);
}

module.exports = {
  runPs,
  cmdWindows,
  cmdUse,
  cmdSnap,
  cmdAssist,
  cmdClick,
  cmdSet,
  cmdType,
  cmdKey,
  cmdApp,
  cmdShot
};
