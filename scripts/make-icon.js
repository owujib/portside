// Renders the logo (a circle in branding.json's accentColor + white arrow) to assets/icon.png (512px) and assets/icon.ico.
// No image libraries needed: simple anti-aliased rasterizer + PNG/ICO encoders.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
fs.mkdirSync(out, { recursive: true });

import { loadBranding, hexToRgb } from './branding.js';

const brand = loadBranding();
// your own icon: "iconPng" (512x512 PNG) and "iconIco" (Windows .ico) in branding.json are used as they are
if (brand.iconPng || brand.iconIco) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const src = (k) => {
    const f = path.resolve(root, brand[k] || '');
    if (!brand[k] || !fs.existsSync(f)) throw new Error(`branding.json: ${k} must point to an existing file (both iconPng and iconIco are needed)`);
    return f;
  };
  const png = src('iconPng');
  const ico = src('iconIco');
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
  fs.copyFileSync(png, path.join(root, 'assets', 'icon.png'));
  fs.copyFileSync(ico, path.join(root, 'assets', 'icon.ico'));
  fs.copyFileSync(png, path.join(root, 'client', 'public', 'icon.png'));
  console.log(`icon from branding.json: ${brand.iconPng}, ${brand.iconIco}`);
  process.exit(0);
}
const ORANGE = hexToRgb(brand.accentColor); // branding.json accentColor
// Logo geometry on a 32x32 grid (same as the SVG favicon): circle r=15 at 16,16; arrow strokes width 3, round caps.
const SEGMENTS = [
  [9, 16, 20, 16],
  [20, 16, 16, 12],
  [20, 16, 16, 20],
];
const distSeg = (px, py, [x1, y1, x2, y2]) => {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};

function render(size) {
  const ss = 4; // 4x4 supersampling
  const px = Buffer.alloc(size * size * 4);
  const scale = 32 / size;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let circle = 0, arrow = 0;
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) {
          const gx = (x + (sx + 0.5) / ss) * scale;
          const gy = (y + (sy + 0.5) / ss) * scale;
          if (Math.hypot(gx - 16, gy - 16) <= 15.2) {
            circle++;
            if (Math.min(...SEGMENTS.map((s) => distSeg(gx, gy, s))) <= 1.6) arrow++;
          }
        }
      const n = ss * ss;
      const a = circle / n, w = arrow / Math.max(1, circle);
      const i = (y * size + x) * 4;
      px[i] = Math.round(ORANGE[0] * (1 - w) + 255 * w);
      px[i + 1] = Math.round(ORANGE[1] * (1 - w) + 255 * w);
      px[i + 2] = Math.round(ORANGE[2] * (1 - w) + 255 * w);
      px[i + 3] = Math.round(a * 255);
    }
  return px;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function png(size) {
  const raw = render(size);
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    rows[y * (size * 4 + 1)] = 0;
    raw.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function ico(sizes) {
  const images = sizes.map((s) => ({ s, data: png(s) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ s, data }, i) => {
    const e = 6 + i * 16;
    header[e] = s >= 256 ? 0 : s;
    header[e + 1] = s >= 256 ? 0 : s;
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bpp
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((x) => x.data)]);
}

fs.writeFileSync(path.join(out, 'icon.png'), png(512));
fs.writeFileSync(path.join(out, 'icon.ico'), ico([256, 64, 48, 32, 24, 16]));
fs.copyFileSync(path.join(out, 'icon.png'), path.resolve(out, '..', 'client', 'public', 'icon.png')); // the web app icon
console.log('wrote assets/icon.png, assets/icon.ico and client/public/icon.png');
