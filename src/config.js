'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOME = path.join(os.homedir(), '.nimblehand');

const paths = {
  home: HOME,
  token: path.join(HOME, 'token'),
  state: path.join(HOME, 'state.json'),
  daemon: path.join(HOME, 'daemon.json'),
  log: path.join(HOME, 'daemon.log')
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
  nextGeneration
};
