'use strict';

/**
 * 无外部依赖的测试：
 *   - 纯函数单测（快照压缩、参数解析、按键解析）
 *   - 守护进程 + WebSocket 端到端（起一个假扩展，跑通一轮往返）
 */

const assert = require('assert');
const net = require('net');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.then(
        () => { passed += 1; process.stdout.write(`  ✓ ${name}\n`); },
        (err) => { failed += 1; process.stdout.write(`  ✗ ${name}\n      ${err.message}\n`); }
      );
    }
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (err) {
    failed += 1;
    process.stdout.write(`  ✗ ${name}\n      ${err.message}\n`);
  }
  return Promise.resolve();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

async function waitFor(fn, timeoutMs = 6000) {
  const startedAt = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 60));
  }
}

/**
 * 在 vm 里跑真的 background.js，用最小 chrome 桩驱动标签组逻辑。
 * 扩展没有构建步骤，也不需要真浏览器——这样分组规则可以被逐条断言。
 */
function loadExtensionInVm() {
  const vm = require('vm');
  const source = fs.readFileSync(path.join(ROOT, 'extension', 'background.js'), 'utf8');

  const store = { url: 'ws://127.0.0.1:1', token: 'vm-token' };
  const tabs = [];
  const groups = [];
  let nextGroupId = 100;

  const event = () => ({ addListener() {} });

  const chrome = {
    storage: {
      local: {
        async get(keys) {
          const out = {};
          for (const key of keys) if (key in store) out[key] = store[key];
          return out;
        },
        async set(values) { Object.assign(store, values); },
        async remove(keys) { for (const key of keys) delete store[key]; }
      }
    },
    tabs: {
      onRemoved: event(),
      async query() { return tabs.map((t) => ({ ...t })); },
      async get(id) {
        const tab = tabs.find((t) => t.id === id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return { ...tab };
      },
      async create({ url }) {
        const tab = {
          id: 900 + tabs.length,
          title: url,
          url,
          active: true,
          windowId: 10,
          pinned: false,
          groupId: -1
        };
        tabs.push(tab);
        return { ...tab };
      },
      async remove(id) {
        const index = tabs.findIndex((t) => t.id === id);
        if (index >= 0) tabs.splice(index, 1);
      },
      async group({ tabIds, groupId }) {
        let target = groupId;
        if (target === undefined) {
          target = nextGroupId++;
          const owner = tabs.find((t) => t.id === tabIds[0]);
          groups.push({ id: target, title: '', color: 'grey', windowId: owner.windowId });
        }
        for (const id of tabIds) {
          const tab = tabs.find((t) => t.id === id);
          if (tab.pinned) throw new Error('Cannot group a pinned tab');
          tab.groupId = target;
        }
        return target;
      }
    },
    tabGroups: {
      async get(id) {
        const group = groups.find((g) => g.id === id);
        if (!group) throw new Error(`No group with id: ${id}`);
        return { ...group };
      },
      async update(id, props) {
        const group = groups.find((g) => g.id === id);
        if (!group) throw new Error(`No group with id: ${id}`);
        Object.assign(group, props);
        return { ...group };
      }
    },
    debugger: {
      onDetach: event(),
      async attach() {},
      async detach() {},
      async sendCommand() { return {}; }
    },
    alarms: { create() {}, onAlarm: event() },
    runtime: {
      getManifest: () => ({ version: '1.1.0' }),
      onStartup: event(),
      onInstalled: event(),
      onMessage: event()
    }
  };

  const sandbox = {
    chrome,
    console,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Edg/157.0' },
    setTimeout,
    clearTimeout,
    fetch: async () => { throw new Error('offline'); },
    WebSocket: class {
      constructor() { this.readyState = 0; }
      close() {}
      send() {}
    }
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'extension/background.js' });
  return { ctx: sandbox, tabs, groups, store };
}

async function main() {
  process.stdout.write('nimblehand 测试\n\n单测\n');

  const { buildSnapshot } = require('../src/snapshot');
  const { parseArgs } = require('../src/cli');
  const { resolveKey } = require('../src/browser');

  await test('已配对的扩展离线时，已有 CDP 连接不应跳过扩展恢复', () => {
    const { BrowserRouter } = require('../src/cdp');
    const { paths } = require('../src/config');
    const marker = paths.extMarker;
    try {
      paths.extMarker = __filename;
      const router = new BrowserRouter();
      router.direct = { dead: false };
      assert.equal(router.describe(null, 'cdp').mode, 'cdp');
      const status = router.describe(null);
      assert.equal(status.mode, 'extension-pending');
      assert.equal(status.connected, false);
    } finally { paths.extMarker = marker; }
  });

  await test('快照只保留可交互节点', () => {
    const nodes = [
      { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: '' }, childIds: ['2', '3'] },
      { nodeId: '2', parentId: '1', role: { value: 'button' }, name: { value: '保存' }, backendDOMNodeId: 101 },
      { nodeId: '3', parentId: '1', role: { value: 'paragraph' }, name: { value: '说明文字' }, backendDOMNodeId: 102 }
    ];
    const snap = buildSnapshot(nodes, { interactiveOnly: true });
    assert.strictEqual(snap.count, 1, '只应保留按钮');
    assert.ok(snap.text.includes('保存'));
    assert.ok(!snap.text.includes('说明文字'));
    assert.strictEqual(snap.refs.e1.backendNodeId, 101);
  });

  await test('--all 会带上内容节点', () => {
    const nodes = [
      { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: '' }, childIds: ['2', '3'] },
      { nodeId: '2', parentId: '1', role: { value: 'button' }, name: { value: '确定' }, backendDOMNodeId: 1 },
      { nodeId: '3', parentId: '1', role: { value: 'heading' }, name: { value: '标题' }, backendDOMNodeId: 2 }
    ];
    const snap = buildSnapshot(nodes, { interactiveOnly: false, includeContent: true });
    assert.strictEqual(snap.count, 2);
    assert.ok(snap.text.includes('标题'));
  });

  await test('节点上限会置 truncated', () => {
    const childIds = [];
    const nodes = [{ nodeId: '1', role: { value: 'RootWebArea' }, name: { value: '' }, childIds }];
    for (let i = 2; i < 40; i += 1) {
      childIds.push(String(i));
      nodes.push({ nodeId: String(i), parentId: '1', role: { value: 'button' }, name: { value: `b${i}` }, backendDOMNodeId: i });
    }
    const snap = buildSnapshot(nodes, { interactiveOnly: true, maxNodes: 10 });
    assert.strictEqual(snap.truncated, true);
    assert.ok(snap.count <= 10);
  });

  await test('长名字会截断', () => {
    const long = 'x'.repeat(300);
    const nodes = [
      { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: '' }, childIds: ['2'] },
      { nodeId: '2', parentId: '1', role: { value: 'button' }, name: { value: long }, backendDOMNodeId: 1 }
    ];
    const snap = buildSnapshot(nodes, { interactiveOnly: true });
    assert.ok(snap.text.length < 150, `实际 ${snap.text.length}`);
    assert.ok(snap.text.includes('…'));
  });

  await test('参数解析支持 --flag value 与 --flag=value', () => {
    const { positionals, flags } = parseArgs(['browser', 'snap', '--max', '50', '--via=ext', '-i', '--json']);
    assert.deepStrictEqual(positionals, ['browser', 'snap']);
    assert.strictEqual(flags.max, '50');
    assert.strictEqual(flags.via, 'ext');
    assert.strictEqual(flags.interactive, true);
    assert.strictEqual(flags.json, true);
  });

  await test('assist 只接受一种输入，不允许绕开确认或静默误开麦克风', async () => {
    const { cmdAssist } = require('../src/desktop');
    for (const argv of [[], ['--voice', 'click Save'], ['--voice=false'], ['--voice', '--lang'],
      ['--voice', '--lang', 'fr-FR'], ['click Save', '--yes'], ['click Save', '--preview=false']]) {
      const { positionals: args, flags } = parseArgs(argv);
      await assert.rejects(cmdAssist({ args, flags, state: {} }), /用法/);
    }
    await assert.rejects(cmdAssist({ args: ['mark Save'], flags: {}, state: { desktop: { hwnd: 1 } } }), /desktop use/);
  });

  await test('按键解析覆盖命名键与组合键', () => {
    assert.strictEqual(resolveKey('enter').key, 'Enter');
    assert.strictEqual(resolveKey('a').code, 'KeyA');
    assert.strictEqual(resolveKey('7').vk, 55);
    assert.strictEqual(resolveKey('f5').key, 'F5');
    assert.strictEqual(resolveKey('ArrowUp').key, 'ArrowUp');
  });

  await test('标签组：新建、复用、避开用户分组、按窗口隔离', async () => {
    const { ctx, tabs, groups } = loadExtensionInVm();

    // 1) 未分组的标签 → 新建紫色 nimblehand 组
    tabs.push({ id: 1, title: 'A', url: 'https://a', active: true, windowId: 10, pinned: false, groupId: -1 });
    const first = await ctx.ensureGroup(1);
    assert.strictEqual(first.grouped, true);
    const created = groups.find((g) => g.id === first.groupId);
    assert.strictEqual(created.title, 'nimblehand');
    assert.strictEqual(created.color, 'purple');
    assert.strictEqual(tabs[0].groupId, first.groupId);

    // 2) 同窗口的第二个标签直接并组，不新建
    tabs.push({ id: 2, title: 'B', url: 'https://b', active: false, windowId: 10, pinned: false, groupId: -1 });
    const second = await ctx.ensureGroup(2);
    assert.strictEqual(second.groupId, first.groupId);
    assert.ok(!second.created, '不应新建组');
    assert.strictEqual(groups.length, 1);

    // 3) 用户自己的分组绝不动
    groups.push({ id: 77, title: '工作', color: 'blue', windowId: 10 });
    tabs.push({ id: 3, title: 'C', url: 'https://c', active: false, windowId: 10, pinned: false, groupId: 77 });
    const third = await ctx.ensureGroup(3);
    assert.strictEqual(third.grouped, false);
    assert.strictEqual(third.reason, 'in-user-group');
    assert.strictEqual(tabs[2].groupId, 77, '用户的组不应被拆散');

    // 4) 另一个窗口各建各的组，避免把标签搬窗口
    tabs.push({ id: 4, title: 'D', url: 'https://d', active: true, windowId: 20, pinned: false, groupId: -1 });
    const fourth = await ctx.ensureGroup(4);
    assert.strictEqual(fourth.grouped, true);
    assert.notStrictEqual(fourth.groupId, first.groupId);
    assert.strictEqual(groups.find((g) => g.id === fourth.groupId).windowId, 20);

    // 5) tabs 列表带上分组标题，CLI 才能标出来
    const listed = await ctx.dispatch({ op: 'tabs' });
    assert.strictEqual(listed.tabs.find((t) => t.id === 1).group, 'nimblehand');
    assert.strictEqual(listed.tabs.find((t) => t.id === 3).group, '工作');
    assert.strictEqual(listed.tabs.find((t) => t.id === 4).group, 'nimblehand');
  });

  process.stdout.write('\n端到端\n');

  const token = 'test-token-' + Date.now();
  const port = await freePort();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nimblehand-test-'));
  // 守护进程从 ~/.nimblehand/token 读令牌，先把测试令牌放进去
  fs.mkdirSync(path.join(home, '.nimblehand'), { recursive: true });
  fs.writeFileSync(path.join(home, '.nimblehand', 'token'), token + '\n');

  const rpcRoundTrip = await test('守护进程转发 CLI ↔ 扩展', async () => {
    const daemon = spawn(process.execPath, [path.join(ROOT, 'src', 'daemon.js')], {
      stdio: 'ignore',
      env: { ...process.env, NIMBLEHAND_PORT: String(port), HOME: home, USERPROFILE: home, LOCALAPPDATA: home }
    });

    try {
      const wsBase = `ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;

      // 假扩展：反复尝试直到守护进程开始监听
      const ext = await waitFor(async () => {
        return new Promise((resolve) => {
          let ws;
          try {
            ws = new WebSocket(`${wsBase}&role=ext`);
          } catch (_) {
            resolve(null);
            return;
          }
          ws.addEventListener('open', () => resolve(ws));
          ws.addEventListener('error', () => resolve(null));
        });
      }, 8000);

      ext.send(JSON.stringify({ op: 'hello', info: { browser: 'edge', version: '1.0.0' } }));

      await new Promise((resolve) => {
        ext.addEventListener('message', function onAck(event) {
          const msg = JSON.parse(event.data);
          if (msg.op === 'hello-ack') { ext.removeEventListener('message', onAck); resolve(); }
        });
      });

      const cli = await new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBase}&role=cli`);
        ws.addEventListener('open', () => resolve(ws));
        ws.addEventListener('error', () => reject(new Error('cli connect failed')));
      });

      const hello = await new Promise((resolve) => {
        cli.addEventListener('message', function onMsg(event) {
          const msg = JSON.parse(event.data);
          if (msg.id === 1) { cli.removeEventListener('message', onMsg); resolve(msg); }
        });
        cli.send(JSON.stringify({ id: 1, op: 'hello' }));
      });
      assert.strictEqual(hello.ext.connected, true);
      assert.strictEqual(hello.ext.info.browser, 'edge');

      // 扩展收到 cdp 请求后回包，CLI 必须拿到同一个 id
      ext.addEventListener('message', (event) => {
        const msg = JSON.parse(event.data);
        if (msg.op === 'cdp') {
          ext.send(JSON.stringify({ id: msg.id, ok: true, result: { echo: msg.method } }));
        }
        if (msg.op === 'group') {
          ext.send(JSON.stringify({ id: msg.id, ok: true, grouped: true, groupId: 42 }));
        }
      });

      const result = await new Promise((resolve) => {
        cli.addEventListener('message', function onMsg(event) {
          const msg = JSON.parse(event.data);
          if (msg.id === 2) { cli.removeEventListener('message', onMsg); resolve(msg); }
        });
        cli.send(JSON.stringify({ id: 2, op: 'cdp', tabId: 1, method: 'Page.navigate', params: {} }));
      });
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.result.echo, 'Page.navigate');

      // 标签组是扩展独有能力，必须经扩展转发（页面自身走哪条通道无关）
      const grouped = await new Promise((resolve) => {
        cli.addEventListener('message', function onMsg(event) {
          const msg = JSON.parse(event.data);
          if (msg.id === 3) { cli.removeEventListener('message', onMsg); resolve(msg); }
        });
        cli.send(JSON.stringify({ id: 3, op: 'group', tabId: 7 }));
      });
      assert.strictEqual(grouped.grouped, true);
      assert.strictEqual(grouped.groupId, 42);

      // 强制走调试端口时，标签组仍然要经扩展完成
      cli.send(JSON.stringify({ id: 4, op: 'hello', via: 'cdp' }));
      const groupedViaCdp = await new Promise((resolve) => {
        cli.addEventListener('message', function onMsg(event) {
          const msg = JSON.parse(event.data);
          if (msg.id === 5) { cli.removeEventListener('message', onMsg); resolve(msg); }
        });
        setTimeout(() => cli.send(JSON.stringify({ id: 5, op: 'group', tabId: 7 })), 100);
      });
      assert.strictEqual(groupedViaCdp.grouped, true, '--via cdp 时标签组仍应走扩展');

      // 另一个客户端指定 CDP，不得改变这个客户端的路由。
      const { rpc } = require('../src/client');
      const peer = new WebSocket(`${wsBase}&role=cli`);
      await new Promise((resolve, reject) => {
        peer.addEventListener('open', resolve);
        peer.addEventListener('error', reject);
      });
      await rpc(peer, { op: 'hello' });
      await rpc(cli, { op: 'hello', via: 'cdp' });
      const reply = await rpc(peer, { op: 'cdp', tabId: 1, method: 'Page.getFrameTree' });
      assert.equal(reply.result.echo, 'Page.getFrameTree');
      peer.close();
      const closed = new Promise(resolve => ext.addEventListener('close', resolve));
      ext.close();
      await closed;
      const repair = await rpc(cli, { op: 'repair-extension' });
      assert.equal(repair.error, 'extension-not-connected', '没有现成连接时，修复不能发起调试');

      // 错误令牌必须被拒
      const rejected = await new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=wrong&role=cli`);
        ws.addEventListener('open', () => resolve(false));
        ws.addEventListener('error', () => resolve(true));
        ws.addEventListener('close', () => resolve(true));
      });
      assert.strictEqual(rejected, true, '错误令牌应被拒绝');

      cli.close();
      ext.close();
    } finally {
      daemon.kill();
      try { fs.rmSync(home, { recursive: true, force: true }); } catch (_) { /* 忽略 */ }
    }
  });

  if (process.platform === 'win32') {
    await test('assist 中英文意图、停止词、敏感操作、歧义和目标变化保护', () => {
      require('child_process').execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'assist.ps1')
      ], { windowsHide: true, timeout: 15000 });
    });

    await test('桌面通道返回窗口列表', async () => {
      const { runPs } = require('../src/desktop');
      const res = await runPs({ action: 'windows' });
      assert.ok(Array.isArray(res.windows), 'windows 应为数组');
    });
  }

  process.stdout.write(`\n通过 ${passed}，失败 ${failed}\n`);
  process.exitCode = failed ? 1 : 0;
  // 守护进程与假扩展的连接可能让事件循环挂住
  setTimeout(() => process.exit(process.exitCode), 300).unref();
}

main().catch((err) => {
  process.stderr.write(`测试崩溃：${err.stack || err.message}\n`);
  process.exit(1);
});
