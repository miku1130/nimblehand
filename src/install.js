'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { readToken, paths } = require('./config');

const SKILL_SOURCE = path.join(__dirname, '..', 'skill', 'SKILL.md');
const EXT_SOURCE = path.join(__dirname, '..', 'extension');

function installSkill(overrideDir) {
  const target = overrideDir
    ? path.resolve(overrideDir)
    : path.join(os.homedir(), '.claude', 'skills', 'nimblehand');

  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(SKILL_SOURCE, path.join(target, 'SKILL.md'));
  return path.join(target, 'SKILL.md');
}

async function run({ skillOnly } = {}) {
  const skillPath = installSkill(process.env.NIMBLEHAND_SKILL_DIR);
  process.stdout.write(`✓ 技能已安装：${skillPath}\n`);

  if (skillOnly) return;

  const token = readToken();

  process.stdout.write(`
下一步，把扩展装进浏览器（只需做一次）：

  1. 打开 edge://extensions  （Chrome 用 chrome://extensions）
  2. 打开「开发人员模式 / Developer mode」
  3. 点「加载解压缩的扩展 / Load unpacked」
  4. 选择这个目录：
       ${EXT_SOURCE}
  5. 点扩展图标，按下面的值填写后点「连接」：

       地址   ws://127.0.0.1:47821
       令牌   ${token}

  令牌也可随时用 nimblehand pair 查看，文件在 ${paths.token}

扩展只连本机回环地址，令牌不对一律拒绝；卸载扩展即彻底断开。

开始使用：

  nimblehand doctor
  nimblehand browser tabs
  nimblehand desktop windows
`);
}

module.exports = { run, installSkill };
