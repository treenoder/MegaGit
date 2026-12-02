// Draws media/icon.png (256×256) without any image library: tiny signed-distance rasterizer + PNG encoder.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 256;
const SS = 3; // supersampling
const seg = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
// Branch curve: leaves the main line and rises to the side node.
const curve = [];
for (let i = 0; i <= 40; i++) {
  const t = i / 40, u = 1 - t;
  const P = [[92, 168], [92, 120], [172, 136], [172, 92]];
  curve.push([u ** 3 * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t ** 3 * P[3][0], u ** 3 * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t ** 3 * P[3][1]]);
}
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function sample(x, y) {
  // rounded square background
  const r = 54, h = S / 2;
  const qx = Math.abs(x - h) - (h - r), qy = Math.abs(y - h) - (h - r);
  const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  if (d > 0) return [0, 0, 0, 0];
  let c = mix([37, 99, 235], [23, 37, 84], (x * 0.35 + y) / (S * 1.35));
  const white = [255, 255, 255], amber = [251, 191, 36], green = [74, 222, 128];
  if (seg(x, y, 92, 70, 92, 190) < 8) c = white;
  let dc = 1e9;
  for (let i = 0; i < curve.length - 1; i++) dc = Math.min(dc, seg(x, y, curve[i][0], curve[i][1], curve[i + 1][0], curve[i + 1][1]));
  if (dc < 8) c = amber;
  const node = (cx, cy, col) => {
    const dn = Math.hypot(x - cx, y - cy);
    if (dn < 25) c = dn < 13 ? [23, 37, 84] : col;
  };
  node(92, 62, white);
  node(92, 196, green);
  node(172, 84, amber);
  return [...c, 255];
}
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  for (let x = 0; x < S; x++) {
    const acc = [0, 0, 0, 0];
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const p = sample(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
      acc[0] += p[0] * p[3]; acc[1] += p[1] * p[3]; acc[2] += p[2] * p[3]; acc[3] += p[3];
    }
    const o = y * (S * 4 + 1) + 1 + x * 4;
    const a = acc[3] / (SS * SS);
    raw[o] = acc[3] ? acc[0] / acc[3] : 0; raw[o + 1] = acc[3] ? acc[1] / acc[3] : 0; raw[o + 2] = acc[3] ? acc[2] / acc[3] : 0; raw[o + 3] = a;
  }
}
const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = buf => { let c = -1; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cr]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
writeFileSync('media/icon.png', Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
console.log('media/icon.png written');
