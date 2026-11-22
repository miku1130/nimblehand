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

/**
 * 把扩展复制到一个不会被连带删除的目录。
 *
 * 浏览器的「加载解压缩的扩展」会记住源路径；路径消失后浏览器重启就会把扩展
 * 移除，而且不会提示。直接从项目目录加载，等于把扩展的寿命绑在项目目录上
 * （改了名、挪了位置、重装了 npm 包，扩展就没了）。
 *
 * 复制而不是引用，才能保证扩展的存活与项目位置无关。原目录只是安装源。
 */
function installExtension() {
  const target = paths.extDir;
  // 只就地覆盖，绝不删目录：浏览器可能正从这个目录加载扩展，
  // 目录被删会当场把扩展弄掉，等于安装动作自己把用户的东西删了。
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(EXT_SOURCE, { withFileTypes: true })) {
    const from = path.join(EXT_SOURCE, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(from, to, { recursive: true, force: true });
    } else {
      fs.copyFileSync(from, to);
    }
  }
  return target;
}

async function run({ skillOnly } = {}) {
  const skillPath = installSkill(process.env.NIMBLEHAND_SKILL_DIR);
  process.stdout.write(`✓ 技能已安装：${skillPath}\n`);

  if (skillOnly) return;

  const extDir = installExtension();
  process.stdout.write(`✓ 扩展已就位：${extDir}\n`);

  const token = readToken();

  process.stdout.write(`
下一步，把扩展装进浏览器（只需做一次）：

  1. 打开 edge://extensions  （Chrome 用 chrome://extensions）
  2. 打开「开发人员模式 / Developer mode」
  3. 点「加载解压缩的扩展 / Load unpacked」
  4. 选择这个目录：
       ${extDir}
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

module.exports = { run, installSkill, installExtension };
