'use strict';

/**
 * 生成扩展图标，不依赖任何图形库：
 * 直接按 PNG 规范拼 IHDR/IDAT/IEND（zlib 用 Node 内建）。
 * 图形是深色圆角方块上一只白色手掌轮廓，寓意「灵巧的手」。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'extension', 'icons');
const SIZES = [16, 48, 128];

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([length, typeBuf, data, crcBuf]);
}

/** 把 RGBA 像素数组编成 PNG */
function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // 位深
  ihdr[9] = 6;   // 颜色类型 RGBA
  ihdr[10] = 0;  // 压缩
  ihdr[11] = 0;  // 滤波
  ihdr[12] = 0;  // 隔行

  // 每行前加一个 filter 字节（0 = None）
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/** 圆角矩形命中测试，坐标为像素中心 */
function insideRoundRect(px, py, x0, y0, x1, y1, r) {
  if (px < x0 || px > x1 || py < y0 || py > y1) return false;
  const nearLeft = px < x0 + r;
  const nearRight = px > x1 - r;
  const nearTop = py < y0 + r;
  const nearBottom = py > y1 - r;
  if ((nearLeft || nearRight) && (nearTop || nearBottom)) {
    const ccx = nearLeft ? x0 + r : x1 - r;
    const ccy = nearTop ? y0 + r : y1 - r;
    const dx = px - ccx;
    const dy = py - ccy;
    return dx * dx + dy * dy <= r * r;
  }
  return true;
}

/**
 * 手掌由圆角矩形拼成：掌身 + 四指 + 拇指。
 * 每像素做 4x4 超采样，边缘才不会有锯齿。
 */
function drawIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;
  const bg = [17, 24, 39];       // #111827
  const palm = [248, 250, 252];  // #f8fafc

  const palmW = size * 0.46;
  const palmH = size * 0.30;
  const palmX = (size - palmW) / 2;
  const palmY = size * 0.50;
  const palmR = size * 0.06;

  const fingerW = size * 0.088;
  const fingerGap = size * 0.018;
  const fingerBase = palmY + size * 0.01;
  // 左起为食指（靠拇指一侧），最后是小指
  const fingerSpecs = [
    size * 0.150, // 食指
    size * 0.172, // 中指
    size * 0.158, // 无名指
    size * 0.112  // 小指
  ];
  const fingers = fingerSpecs.map((height, i) => ({
    x0: palmX + size * 0.035 + i * (fingerW + fingerGap),
    y0: fingerBase - height - size * 0.06,
    y1: fingerBase,
    r: fingerW / 2
  }));

  const thumb = {
    x0: palmX - size * 0.075,
    y0: palmY + size * 0.02,
    x1: palmX + size * 0.02,
    y1: palmY + size * 0.02 + size * 0.19,
    r: size * 0.045
  };

  const SAMPLES = 4;
  const step = 1 / SAMPLES;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      let bgHits = 0;
      let palmHits = 0;

      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const px = x + (sx + 0.5) * step;
          const py = y + (sy + 0.5) * step;

          if (!insideRoundRect(px, py, 0, 0, size, size, radius)) continue;
          bgHits += 1;

          const inPalm = insideRoundRect(px, py, palmX, palmY, palmX + palmW, palmY + palmH, palmR);
          if (inPalm) { palmHits += 1; continue; }

          if (fingers.some((f) => insideRoundRect(px, py, f.x0, f.y0, f.x0 + fingerW, f.y1, f.r))) {
            palmHits += 1;
            continue;
          }

          if (insideRoundRect(px, py, thumb.x0, thumb.y0, thumb.x1, thumb.y1, thumb.r)) {
            palmHits += 1;
          }
        }
      }

      const total = SAMPLES * SAMPLES;
      if (bgHits === 0) continue;

      const bgAlpha = bgHits / total;
      const palmAlpha = palmHits / total;
      // 掌形按比例混进底色，避免半透明边缘偏灰
      const mix = palmAlpha / Math.max(bgAlpha, 1e-6);
      rgba[idx] = Math.round(bg[0] * (1 - mix) + palm[0] * mix);
      rgba[idx + 1] = Math.round(bg[1] * (1 - mix) + palm[1] * mix);
      rgba[idx + 2] = Math.round(bg[2] * (1 - mix) + palm[2] * mix);
      rgba[idx + 3] = Math.round(255 * bgAlpha);
    }
  }

  return rgba;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = encodePng(size, size, drawIcon(size));
  const file = path.join(OUT_DIR, `${size}.png`);
  fs.writeFileSync(file, png);
  process.stdout.write(`${file}  ${png.length} bytes\n`);
}
