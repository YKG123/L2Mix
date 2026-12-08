// usage: node tools/write-watch.mjs <firstLevel> <endLevel> <out.txt>   (env FRAMES, default 1800)
// Fuzz levels with skill assignments and log writes that cross module boundaries.
import { L2Game } from '/home/justice/Downloads/lemmingsworkspace/L2Mix/src/emu/game.js';
import { loadDir } from '/home/justice/Downloads/lemmingsworkspace/L2Mix/tools/emu.mjs';
import fs from 'node:fs';
import { parseRKO } from '/home/justice/Downloads/lemmingsworkspace/L2Mix/src/emu/rko.js';
const [from, to, outFile] = [+process.argv[2], +process.argv[3], process.argv[4]];
const FRAMES = +(process.env.FRAMES || 1800);
const g = new L2Game(loadDir('/home/justice/Downloads/lemmingsworkspace/Lemm2'), { log: () => {} }).boot();
const m = g.m, c = m.cpu;
const mods = m.mods.slice().sort((a, b) => a.codeSeg - b.codeSeg);
const dataMods = m.mods.slice().sort((a, b) => a.dataBase - b.dataBase);
const codeOwner = cs => { let r = null; for (const md of mods) if (cs >= md.codeSeg) r = md; return r ? r.file.replace('.RKO', '') : '?' + cs.toString(16); };
const dataOwner = off => {
  if (off >= m.dataEnd) return off >= 0xff00 ? 'EXTERN' : 'FREE';
  let r = null; for (const md of dataMods) if (off >= md.dataBase) r = md; return r.file.replace('.RKO', '');
};
const DG = 0x80 * 16;
// exported data symbols (sorted) and each module's imports
const dsyms = [...m.symbols].filter(([, v]) => v.seg === 0x80).map(([k, v]) => [v.off, k]).sort((a, b) => a[0] - b[0]);
const symAt = off => { let r = null; for (const s of dsyms) { if (s[0] <= off) r = s; else break; } return r; };
const importsOf = {};
for (const md of m.mods) importsOf[md.file.replace('.RKO', '')] = new Set(parseRKO(m.file(md.file), md.file).imports.map(i => i.name));
const exportsOf = {};
for (const md of m.mods) exportsOf[md.file.replace('.RKO', '')] = new Set(Object.keys(parseRKO(m.file(md.file), md.file).exports || {}));
const legit = (w, d) => {
  const s = symAt(d); if (!s || d - s[0] > 0x1000) return false;
  return importsOf[w]?.has(s[1]) || exportsOf[w]?.has(s[1]);
};
const hits = new Map();
let inPush = false;
const push0 = c.push.bind(c); c.push = v => { inPush = true; try { push0(v); } finally { inPush = false; } };
const wr0 = c.wr8.bind(c);
let level = -1, frame = 0;
c.wr8 = (seg, off, v) => {
  if (!inPush) {
    const lin = (seg * 16 + off) & 0xfffff;
    const w = codeOwner(c.s[1]);
    let kind = null, tgt;
    if (lin < 0x500) { kind = 'IVT/BIOS'; tgt = lin; }
    else if (lin >= DG && lin < DG + 0x10000) {
      const d = lin - DG, o = dataOwner(d);
      if (o === 'FREE' && d >= 0xfe00) {}            // boot-time stack
      else if (o !== w && !legit(w, d) && !(w === 'TEXT' && o === 'LOAD') && !(w === 'LOAD' && o === 'TEXT') && !(w === 'BOBS256' && o === 'GAL') && !(w === 'GAL' && o === 'BOBS256')) { kind = 'data:' + o; tgt = d; }
    } else if (lin >= DG + 0x10000 && lin < m.heapSeg * 16) { kind = 'CODE'; tgt = lin; }
    if (kind) {
      const k = `${w} ${c.ip.toString(16)} -> ${kind}`;
      let h = hits.get(k);
      if (!h) { h = { sym: kind.startsWith('data') ? (symAt(tgt) || [0, '-'])[1] : '', n: 0, lo: tgt, hi: tgt, first: `lv${level} f${frame}`, levels: new Set() }; hits.set(k, h); }
      h.n++; h.lo = Math.min(h.lo, tgt); h.hi = Math.max(h.hi, tgt); h.levels.add(level);
    }
  }
  wr0(seg, off, v);
};
let seed = 1; const rnd = n => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) % n; };
const sg = v => v << 16 >> 16, L = g.sym.lemmings;
for (level = from; level < to; level++) {
  try { g.start(level, 60); } catch { continue; }
  seed = level * 7919 + 1;
  let target = null;
  try {
    for (frame = 0; frame < FRAMES && !g.finished; frame++) {
      let inp = { x: 160, y: 80, buttons: 0 };
      const ph = frame % 24;
      if (ph === 0) inp = { x: 16 + 32 * rnd(8), y: 184, buttons: 1 };      // pick a skill slot
      else if (ph === 6 || ph === 8) {                                       // click a lemming (any state)
        const live = []; for (let i = 0; i < 60; i++) { const b = L + i * 0x42; if (m.d16(b) !== 0xffff && m.d16(b) !== 0) live.push(b); }
        if (live.length) { const b = live[rnd(live.length)]; inp = { x: m.d16(b) - sg(m.d16(g.sym.map)) - 48, y: m.d16(b + 2) - sg(m.d16(g.sym.map + 2)) - 20, buttons: 1 }; }
      } else if (ph === 14 || ph === 18) inp = { x: rnd(320), y: rnd(160), buttons: 1 };   // aim / fire / random click
      inp.scroll = (frame >> 6) % 5 === 4 ? [1, 2, 4, 8][rnd(4)] : 0;
      g.step(inp);
    }
  } catch (e) { const k = `HALT/ERROR lv${level}: ${e.message}`; hits.set(k, { n: 1, lo: 0, hi: 0, first: `lv${level} f${frame}`, levels: new Set([level]) }); }
  fs.writeFileSync(outFile, [...hits].map(([k, h]) => `${k} near ${h.sym}  n=${h.n} range=${h.lo.toString(16)}-${h.hi.toString(16)} first=${h.first} levels=${[...h.levels].slice(0, 12).join(',')}`).join('\n') + `\n# done through level ${level}\n`);
}
