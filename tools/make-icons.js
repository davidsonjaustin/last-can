#!/usr/bin/env node
'use strict';
// Generates the "Last Can" app icons (PNG + SVG) with no dependencies.
// PNGs are encoded by hand: signature, IHDR, IDAT (zlib), IEND, CRC32.
// Every pixel is computed with math, using 4x4 supersampling for anti-aliasing.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'icons');

// Palette
const BG_TOP = [0x12, 0x16, 0x1c];
const BG_BOTTOM = [0x0b, 0x0d, 0x11];
const TRACK = [0x1f, 0x26, 0x30];
const TEAL = [0x5a, 0xd1, 0xb0];

// Geometry (fractions of the icon size)
const RING_OUTER = 0.34;
const RING_THICK = 0.075;
const DOT_RADIUS = 0.045;
const ARC_DEG = 300; // progress arc, clockwise from 12 o'clock
const SUPERSAMPLE = 4;

// ---------- PNG encoding ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

// rgb: Buffer of width*height*3 bytes. Output is 8-bit RGB (color type 2), fully opaque.
function encodePNG(width, height, rgb) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB, no alpha
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace

  // Each scanline is prefixed with filter type 0 (None).
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- Rendering ----------

function render(size, scale) {
  const cx = size / 2;
  const cy = size / 2;
  const R = RING_OUTER * size * scale; // outer radius
  const T = RING_THICK * size * scale; // ring thickness
  const Rm = R - T / 2; // centerline radius of the arc
  const capR = T / 2; // round cap radius
  const dotR = DOT_RADIUS * size * scale;
  const sweep = (ARC_DEG * Math.PI) / 180;

  // Round cap centers: start at 12 o'clock, end at the sweep angle
  const startX = cx;
  const startY = cy - Rm;
  const endX = cx + Rm * Math.sin(sweep);
  const endY = cy - Rm * Math.cos(sweep);

  const out = Buffer.alloc(size * size * 3);
  const n = SUPERSAMPLE * SUPERSAMPLE;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let sr = 0, sg = 0, sb = 0;

      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const x = px + (sx + 0.5) / SUPERSAMPLE;
          const y = py + (sy + 0.5) / SUPERSAMPLE;
          const dx = x - cx;
          const dy = y - cy;
          const d = Math.hypot(dx, dy);

          let col;
          if (d <= dotR) {
            col = TEAL;
          } else {
            // Is this sample on the progress arc (body or round cap)?
            let onArc = false;
            if (Math.abs(d - Rm) <= capR) {
              // Clockwise angle from 12 o'clock, in [0, 2*PI)
              let theta = Math.atan2(dx, -dy);
              if (theta < 0) theta += 2 * Math.PI;
              if (theta <= sweep) onArc = true;
            }
            if (!onArc) {
              if (Math.hypot(x - startX, y - startY) <= capR) onArc = true;
              else if (Math.hypot(x - endX, y - endY) <= capR) onArc = true;
            }

            if (onArc) {
              col = TEAL;
            } else if (d >= R - T && d <= R) {
              col = TRACK;
            } else {
              // Vertical background gradient, top to bottom
              const t = Math.min(Math.max(y / size, 0), 1);
              col = [
                BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t,
                BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t,
                BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t,
              ];
            }
          }

          sr += col[0];
          sg += col[1];
          sb += col[2];
        }
      }

      const o = (py * size + px) * 3;
      out[o] = Math.round(sr / n);
      out[o + 1] = Math.round(sg / n);
      out[o + 2] = Math.round(sb / n);
    }
  }

  return out;
}

// ---------- SVG ----------

function hex(c) {
  return '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

function buildSVG() {
  const S = 512;
  const c = S / 2;
  const R = RING_OUTER * S;
  const T = RING_THICK * S;
  const Rm = R - T / 2;
  const dotR = DOT_RADIUS * S;
  const sweep = (ARC_DEG * Math.PI) / 180;
  const ex = c + Rm * Math.sin(sweep);
  const ey = c - Rm * Math.cos(sweep);
  const f = (v) => v.toFixed(3);
  const largeArc = ARC_DEG > 180 ? 1 : 0;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${hex(BG_TOP)}"/>
      <stop offset="1" stop-color="${hex(BG_BOTTOM)}"/>
    </linearGradient>
  </defs>
  <rect width="${S}" height="${S}" fill="url(#bg)"/>
  <circle cx="${f(c)}" cy="${f(c)}" r="${f(Rm)}" fill="none" stroke="${hex(TRACK)}" stroke-width="${f(T)}"/>
  <path d="M ${f(c)} ${f(c - Rm)} A ${f(Rm)} ${f(Rm)} 0 ${largeArc} 1 ${f(ex)} ${f(ey)}" fill="none" stroke="${hex(TEAL)}" stroke-width="${f(T)}" stroke-linecap="round"/>
  <circle cx="${f(c)}" cy="${f(c)}" r="${f(dotR)}" fill="${hex(TEAL)}"/>
</svg>
`;
}

// ---------- Main ----------

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const jobs = [
    { file: 'icon-180.png', size: 180, scale: 1 },
    { file: 'icon-192.png', size: 192, scale: 1 },
    { file: 'icon-512.png', size: 512, scale: 1 },
    { file: 'icon-maskable-512.png', size: 512, scale: 0.8 }, // mark inside maskable safe zone
  ];

  for (const job of jobs) {
    const rgb = render(job.size, job.scale);
    const png = encodePNG(job.size, job.size, rgb);
    const target = path.join(OUT_DIR, job.file);
    fs.writeFileSync(target, png);
    console.log(`${job.file}  ${job.size}x${job.size}  ${png.length} bytes`);
  }

  const svgPath = path.join(OUT_DIR, 'icon.svg');
  fs.writeFileSync(svgPath, buildSVG());
  console.log(`icon.svg  ${fs.statSync(svgPath).size} bytes`);
}

main();
