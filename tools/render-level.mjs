// usage: node tools/render-level.mjs <Lemm2 dir> <level number> <out.png>
import fs from 'node:fs';
import path from 'node:path';
import { decompress } from '../src/data/gscm.js';
import { parseStyle, STYLE_NAMES } from '../src/data/style.js';
import { parseLevel } from '../src/data/level.js';
import { writePNG } from './png.mjs';

const [dir, num, out] = process.argv.slice(2);
const load = p => decompress(new Uint8Array(fs.readFileSync(path.join(dir, p))));
const lvl = parseLevel(load(`LEVELS/LEVEL${String(num).padStart(3, '0')}.DAT`));
const sname = STYLE_NAMES[lvl.mapStyle];
const st = parseStyle(load(`STYLES/${sname.toUpperCase()}.DAT`), sname);
console.log(lvl.name, sname, lvl.width + 'x' + lvl.height, 'objs', lvl.objects.length, 'tiles', st.tileCount);

const W = lvl.width, H = lvl.height;
const img = new Uint8Array(W * H * 4);
const put = (x, y, ci, a = 255) => {
  if (x < 0 || y < 0 || x >= W || y >= H || !ci) return;
  const [r, g, b] = st.palette[ci]; const o = (y * W + x) * 4;
  img[o] = r; img[o + 1] = g; img[o + 2] = b; img[o + 3] = a;
};
for (let ty = 0; ty < lvl.heightTiles; ty++) for (let tx = 0; tx < lvl.widthTiles; tx++) {
  const i = ty * lvl.widthTiles + tx, t = lvl.cells[i];
  if (t >= st.tileCount || lvl.layers[i] === 16) continue;
  for (let p = 0; p < 128; p++) put(tx * 16 + (p & 15), ty * 8 + (p >> 4), st.tiles[t * 128 + p], lvl.layers[i] === 64 ? 160 : 255);
}
// objects: draw tile-anim components (first frame) and sprite components
for (const o of lvl.objects) {
  const ob = st.objects[o.id]; if (!ob) continue;
  let ax = 0, ay = 0;
  for (const c of ob.comps) {
    if (c.hidden) continue;
    ax += c.ox; ay += c.oy;
    const bx = o.x - 16 + ax, by = o.y - 16 + ay;
    if (c.isSprite) {
      const an = st.spriteAnims[c.gfx]; if (!an) continue;
      const fr = st.frames[an[0]]; const sp = st.sprites[fr.sprite];
      for (let y = 0; y < sp.h; y++) for (let x = 0; x < sp.w; x++) put(bx + fr.ox + x, by + fr.oy + y, sp.pix[y * sp.w + x]);
    } else {
      const ta = st.tileAnims[c.gfx]; if (!ta) continue;
      const ids = ta.frames[0];
      for (let ry = 0; ry < (c.repeatY ? Math.max(1, o.ry) : 1); ry++)
        for (let rx = 0; rx < (c.repeatX ? Math.max(1, o.rx) : 1); rx++)
          for (let j = 0; j < ta.h; j++) for (let k = 0; k < ta.w; k++) {
            const t = ids[j * ta.w + k]; if (t >= st.tileCount) continue;
            for (let p = 0; p < 128; p++) put(bx + (rx * ta.w + k) * 16 + (p & 15), by + (ry * ta.h + j) * 8 + (p >> 4), st.tiles[t * 128 + p]);
          }
    }
  }
}
writePNG(out, W, H, img);
