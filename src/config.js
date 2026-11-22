'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOME = path.join(os.homedir(), '.nimblehand');

// 浏览器加载的是「解压缩的扩展」，它会记住源目录。源目录一旦被删（项目被挪走、
// npm 包被覆盖、临时目录被清理、甚至终端被重装），浏览器下次启动就会静默把扩展
// 移除——用户看到的现象就是「扩展总是自己没了」。所以扩展必须从一个稳定目录加载。
//
// 刻意用主目录而不是 %LOCALAPPDATA%：在打包/沙箱化的终端里，LOCALAPPDATA 会被
// 重定向到该应用的私有缓存（例如 ...\AppData\Local\Packages\<App>_xxx\LocalCache\...），
// 浏览器进程根本看不见那个路径，加载会直接报 File path cannot be resolved。
const EXT_DIR = path.join(HOME, 'extension');

const paths = {
  home: HOME,
  token: path.join(HOME, 'token'),
  state: path.join(HOME, 'state.json'),
  daemon: path.join(HOME, 'daemon.json'),
  log: path.join(HOME, 'daemon.log'),
  // 扩展成功连上过就留下这个标记，用来区分「扩展稍后会重连」和「根本没装扩展」
  extMarker: path.join(HOME, 'extension.seen'),
  // 稳定的扩展加载目录（不随项目或临时文件变化）
  extDir: EXT_DIR
};

function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true });
}

/** 首次调用时生成配对令牌；扩展弹窗里粘贴的即是它 */
function readToken() {
  ensureHome();
  try {
    const t = fs.readFileSync(paths.token, 'utf8').trim();
    if (t) return t;
  } catch (_) { /* 首次运行，落到下面生成 */ }
  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(paths.token, token + '\n', { mode: 0o600 });
  return token;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureHome();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * 这台机器上是不是装过扩展（守护进程曾在某次连上时写下标记）。
 *
 * 用途只有一个：区分「扩展稍后会重连」和「用户根本没装扩展」。
 * 前者应当等它，绝不要偷偷退回调试端口——那条路会弹「是否允许远程调试?」。
 */
function extensionEverSeen() {
  try {
    return fs.existsSync(paths.extMarker);
  } catch (_) {
    return false;
  }
}

function readState() {
  return readJson(paths.state, {});
}

function writeState(next) {
  writeJson(paths.state, next);
}

/** 每次快照都会推进代号；引用（@e3 / @w7）只在同一代号内有效 */
function nextGeneration(state) {
  state.generation = (state.generation || 0) + 1;
  return state.generation;
}

module.exports = {
  HOME,
  paths,
  ensureHome,
  readToken,
  readJson,
  writeJson,
  readState,
  writeState,
  nextGeneration,
  extensionEverSeen
};

