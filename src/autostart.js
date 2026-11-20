'use strict';

/**
 * 把守护进程注册为登录自启。
 *
 * 动机很具体：调试端口通道每次「守护进程启动」都要用户在浏览器里点一次授权。
 * 让它随登录启动，这一次就发生在用户刚开机、注意力还在电脑上的时候，
 * 而不是任务跑到一半突然卡住等弹窗。
 *
 * 用计划任务而不是启动文件夹：
 *   - 不弹黑框
 *   - 用户可以在「任务计划程序」里直接看到并删除
 *   - 不需要管理员权限（当前用户级任务）
 */

const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TASK_NAME = 'Nimblehand Daemon';
const DAEMON_ENTRY = path.join(__dirname, 'daemon.js');

function run(args) {
  // stdio 必须收起来：查询不存在的任务时 schtasks 会往 stderr 打中文错误，泄漏到调用方终端
  return execFileSync('schtasks', args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function install() {
  if (process.platform !== 'win32') {
    throw new Error('自启注册目前只支持 Windows');
  }

  const command = [
    `"${process.execPath}"`,
    `"${DAEMON_ENTRY}"`
  ].join(' ');

  // /F 覆盖同名任务，重复安装是幂等的
  run([
    '/Create',
    '/TN', TASK_NAME,
    '/TR', command,
    '/SC', 'ONLOGON',
    '/RL', 'LIMITED',
    '/F'
  ]);

  return TASK_NAME;
}

function uninstall() {
  if (process.platform !== 'win32') return false;
  try {
    run(['/Delete', '/TN', TASK_NAME, '/F']);
    return true;
  } catch (_) {
    return false;
  }
}

function status() {
  if (process.platform !== 'win32') return { installed: false, supported: false };
  try {
    const out = run(['/Query', '/TN', TASK_NAME, '/FO', 'LIST']);
    return { installed: true, supported: true, detail: out.trim() };
  } catch (_) {
    return { installed: false, supported: true };
  }
}

/** 立即拉起（不等下次登录），用于安装后立刻生效 */
function startNow() {
  try {
    run(['/Run', '/TN', TASK_NAME]);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { install, uninstall, status, startNow, TASK_NAME };
