#!/usr/bin/env node
'use strict';

const { main } = require('../src/cli');

/**
 * CLI 是短命进程，退出必须确定。
 * 连接超时的 WebSocket 会拖住事件循环，所以这里显式结账，避免命令跑完还挂着。
 */
main(process.argv.slice(2))
  .then((code) => {
    process.exit(code || 0);
  })
  .catch((err) => {
    process.stderr.write(`nimblehand: ${err.message}\n`);
    if (process.env.NIMBLEHAND_DEBUG && err.stack) {
      process.stderr.write(err.stack + '\n');
    }
    process.exit(1);
  });
