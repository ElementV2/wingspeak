// Draws the WingSpeak icon (same geometry as src/web/public/icon.svg) into assets/app.ico.
// Pure TypeScript: 4×4 supersampling, 32-bit BMP entries, no image library needed.
import fs from 'node:fs';

const BG = [0x17, 0x1b, 0x24];
const FG = [0x60, 0x9c, 0xff];

// Arcs in the 64-unit SVG space: centre, radius, side (-1 left, +1 right), half-angle of the span.
const arcs = [
  { cx: 33.8, cy: 32, r: 14, side: -1 },
  { cx: 30.2, cy: 32, r: 14, side: 1 },
  { cx: 33.94, cy: 32, r: 24, side: -1 },
  { cx: 30.06, cy: 32, r: 24, side: 1 },
];
const HALF = (45.6 * Math.PI) / 180;
const STROKE = 2.4;

function distArc(x: number, y: number, a: (typeof arcs)[number]): number {
  const dx = x - a.cx;
  const dy = y - a.cy;
  // angle measured from the arc's middle direction (left = π, right = 0)
  let ang = Math.atan2(dy, dx) - (a.side < 0 ? Math.PI : 0);
  ang = Math.atan2(Math.sin(ang), Math.cos(ang));
  if (Math.abs(ang) <= HALF) return Math.abs(Math.hypot(dx, dy) - a.r);
  const base = a.side < 0 ? Math.PI : 0;
  const ends = [base - HALF, base + HALF].map((t) => [a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t)]);
  return Math.min(...ends.map(([ex, ey]) => Math.hypot(x - ex!, y - ey!)));
}

function inRoundRect(x: number, y: number): boolean {
  const r = 14;
  const qx = Math.max(Math.abs(x - 32) - (32 - r), 0);
  const qy = Math.max(Math.abs(y - 32) - (32 - r), 0);
  return Math.hypot(qx, qy) <= r;
}

function render(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4); // BGRA, top-down
  const ss = 4;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let bg = 0;
      let fg = 0;
      for (let sj = 0; sj < ss; sj++) {
        for (let si = 0; si < ss; si++) {
          const x = ((i + (si + 0.5) / ss) / size) * 64;
          const y = ((j + (sj + 0.5) / ss) / size) * 64;
          if (!inRoundRect(x, y)) continue;
          bg++;
          if (Math.hypot(x - 32, y - 32) <= 5 || arcs.some((a) => distArc(x, y, a) <= STROKE)) fg++;
        }
      }
      const n = ss * ss;
      const alpha = bg / n;
      const t = bg ? fg / bg : 0;
      const o = (j * size + i) * 4;
      px[o] = Math.round(BG[2]! * (1 - t) + FG[2]! * t);
      px[o + 1] = Math.round(BG[1]! * (1 - t) + FG[1]! * t);
      px[o + 2] = Math.round(BG[0]! * (1 - t) + FG[0]! * t);
      px[o + 3] = Math.round(alpha * 255);
    }
  }
  return px;
}

function bmpEntry(size: number): Uint8Array {
  const px = render(size);
  const maskRow = Math.ceil(size / 32) * 4;
  const buf = new Uint8Array(40 + px.length + maskRow * size);
  const v = new DataView(buf.buffer);
  v.setUint32(0, 40, true);
  v.setInt32(4, size, true);
  v.setInt32(8, size * 2, true); // colour + mask
  v.setUint16(12, 1, true);
  v.setUint16(14, 32, true);
  v.setUint32(20, px.length + maskRow * size, true);
  for (let j = 0; j < size; j++) {
    // BMP rows are bottom-up
    buf.set(px.subarray((size - 1 - j) * size * 4, (size - j) * size * 4), 40 + j * size * 4);
  }
  return buf;
}

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const entries = sizes.map(bmpEntry);
const header = new Uint8Array(6 + 16 * sizes.length);
const hv = new DataView(header.buffer);
hv.setUint16(2, 1, true);
hv.setUint16(4, sizes.length, true);
let offset = header.length;
sizes.forEach((s, k) => {
  const o = 6 + 16 * k;
  header[o] = s >= 256 ? 0 : s;
  header[o + 1] = s >= 256 ? 0 : s;
  hv.setUint16(o + 4, 1, true);
  hv.setUint16(o + 6, 32, true);
  hv.setUint32(o + 8, entries[k]!.length, true);
  hv.setUint32(o + 12, offset, true);
  offset += entries[k]!.length;
});
fs.mkdirSync('assets', { recursive: true });
fs.writeFileSync('assets/app.ico', Buffer.concat([header, ...entries]));
console.log('assets/app.ico', offset, 'octets');
