// usage: node tools/upscale.mjs in.png out.png factor  (nearest neighbour, RGBA PNG from writePNG)
import fs from 'node:fs'; import zlib from 'node:zlib'; import { writePNG } from './png.mjs';
const [i, o, k = 3] = process.argv.slice(2); const d = fs.readFileSync(i);
const w = d.readUInt32BE(16), h = d.readUInt32BE(20);
let p = 8, idat = [];
while (p < d.length) { const len = d.readUInt32BE(p), t = d.toString('ascii', p + 4, p + 8); if (t === 'IDAT') idat.push(d.subarray(p + 8, p + 8 + len)); p += 12 + len; }
const raw = zlib.inflateSync(Buffer.concat(idat)); const K = +k;
const out = new Uint8Array(w * K * h * K * 4);
for (let y = 0; y < h * K; y++) for (let x = 0; x < w * K; x++) {
  const s = Math.floor(y / K) * (w * 4 + 1) + 1 + Math.floor(x / K) * 4; const t = (y * w * K + x) * 4;
  out[t] = raw[s]; out[t + 1] = raw[s + 1]; out[t + 2] = raw[s + 2]; out[t + 3] = raw[s + 3];
}
writePNG(o, w * K, h * K, out);
