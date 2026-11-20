'use strict';

/**
 * 守护进程与扩展之间的约定常量。
 *
 * EXTENSION_ID 是 manifest 里 "key" 推导出来的 ID，Chrome 会尊重它。
 * 注意：Edge 对「加载解压缩的扩展」忽略 key，实际 ID 由目录路径算出，
 * 所以配对校验不能依赖这个值——见 daemon.js 里 handleHttp 的说明。
 */

const EXTENSION_ID = 'egpmadelaaendifemikncmgaimimaani';
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

const BASE_PORT = Number(process.env.NIMBLEHAND_PORT || 47821);
const PORT_SCAN = 24;

module.exports = {
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  BASE_PORT,
  PORT_SCAN
};
