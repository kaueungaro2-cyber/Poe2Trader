/**
 * Generates crisp 256x256 PNG and ICO icons for ExileVault (Wraeclast Gold Diamond + Divine Core)
 * Zero external dependencies — pure Node.js zlib PNG + ICO writer.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateIconPng(size = 256) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = Math.abs(x - cx) / cx;
      const dy = Math.abs(y - cy) / cy;
      const manhattan = dx + dy;
      const radial = Math.sqrt(dx * dx + dy * dy);

      // Rounded square dark obsidian background
      const rx = Math.max(0, dx - 0.72);
      const ry = Math.max(0, dy - 0.72);
      const cornerDist = Math.sqrt(rx * rx + ry * ry);

      if (cornerDist > 0.28) {
        raw[idx] = 0; raw[idx + 1] = 0; raw[idx + 2] = 0; raw[idx + 3] = 0;
        continue;
      }

      // Base obsidian
      let r = 14, g = 17, b = 26, a = 255;

      // Subtle gold outer border
      if (cornerDist > 0.235) {
        r = 212; g = 175; b = 55;
      }

      // Outer gold diamond
      if (manhattan < 0.76) {
        const shade = 1 - manhattan * 0.35;
        r = Math.round(235 * shade);
        g = Math.round(190 * shade);
        b = Math.round(75 * shade);
      }

      // Inner dark facet
      if (manhattan < 0.56) {
        r = 20; g = 24, b = 38;
      }

      // Bright gold bevel
      if (manhattan >= 0.50 && manhattan < 0.56) {
        r = 248; g = 218; b = 128;
      }

      // Divine blue glowing orb core
      if (radial < 0.25) {
        const glow = 1 - radial / 0.25;
        r = Math.round(60 + 165 * glow);
        g = Math.round(145 + 100 * glow);
        b = Math.round(248);
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function wrapPngAsIco(pngBuf) {
  // Modern Windows ICO format directly embeds a 256x256 PNG payload
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(1, 4); // 1 image

  const dir = Buffer.alloc(16);
  dir[0] = 0; // 256px width
  dir[1] = 0; // 256px height
  dir[2] = 0; // color palette
  dir[3] = 0; // reserved
  dir.writeUInt16LE(1, 4); // color planes
  dir.writeUInt16LE(32, 6); // bpp
  dir.writeUInt32LE(pngBuf.length, 8); // size
  dir.writeUInt32LE(22, 12); // offset (6 + 16)

  return Buffer.concat([header, dir, pngBuf]);
}

const outDir = path.join(__dirname, '..', 'assets');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

const png = generateIconPng(256);
const ico = wrapPngAsIco(png);
fs.writeFileSync(path.join(outDir, 'icon.png'), png);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log(`Generated assets/icon.png (${png.length} B) and assets/icon.ico (${ico.length} B)`);
