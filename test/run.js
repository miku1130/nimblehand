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

async function main() {
  process.stdout.write('nimblehand 测试\n\n单测\n');

  const { buildSnapshot } = require('../src/snapshot');
  const { parseArgs } = require('../src/cli');
  const { resolveKey } = require('../src/browser');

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

  await test('按键解析覆盖命名键与组合键', () => {
    assert.strictEqual(resolveKey('enter').key, 'Enter');
    assert.strictEqual(resolveKey('a').code, 'KeyA');
    assert.strictEqual(resolveKey('7').vk, 55);
    assert.strictEqual(resolveKey('f5').key, 'F5');
    assert.strictEqual(resolveKey('ArrowUp').key, 'ArrowUp');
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
      env: { ...process.env, NIMBLEHAND_PORT: String(port), HOME: home, USERPROFILE: home }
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
