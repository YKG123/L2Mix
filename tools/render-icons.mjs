// usage: node tools/render-icons.mjs <Lemm2 dir> <out.png> [paletteIndex]
import fs from 'node:fs';
import path from 'node:path';
import { decompress } from '../src/data/gscm.js';
import { parseIcons, parseIFFPalettes } from '../src/data/gfx.js';
import { writePNG } from './png.mjs';
const [dir, out, pi = 1] = process.argv.slice(2);
const L = p => decompress(new Uint8Array(fs.readFileSync(path.join(dir, p))));
const icons = parseIcons(L('ICONS.DAT'));
const pals = parseIFFPalettes(L('FRONTEND/GFXIFFS/PREFS.IFF'));
console.log('palettes', pals.map(p => p.length));
const pal = pals[pi];
const W = 34 * 10, H = 26 * 6, img = new Uint8Array(W * H * 4);
icons.forEach((ic, i) => {
  const ox = (i % 10) * 34, oy = Math.floor(i / 10) * 26;
  for (let y = 0; y < ic.h; y++) for (let x = 0; x < ic.w; x++) {
    const v = ic.pix[y * ic.w + x]; if (!v) continue;
    const c = pal[(v + Number(process.argv[5] || 0)) % pal.length]; const o = ((oy + y) * W + ox + x) * 4;
    img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; img[o + 3] = 255;
  }
});
writePNG(out, W, H, img);
