// Headless driver for the emulated original game.
// usage: node tools/emu.mjs <Lemm2 dir> [level] [frames] [out.png]
import fs from 'node:fs';
import path from 'node:path';
import { Machine, normPath, hex } from '../src/emu/machine.js';
import { writePNG } from './png.mjs';

export function loadDir(dir) {
  const files = new Map();
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r); else files.set(normPath(r), new Uint8Array(fs.readFileSync(p)));
    }
  };
  walk(dir, '');
  return files;
}

export function shot(m, out, w = 320, h = 200) {
  const buf = new Uint32Array(w * h);
  m.vga.render(buf, w, h);
  writePNG(out, w, h, new Uint8Array(buf.buffer));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir = '../Lemm2', lvl = '1', frames = '100', out = 'emu.png'] = process.argv.slice(2);
  const m = new Machine(loadDir(dir), { log: s => console.log('[emu]', s) });
  const res = m.bind();
  console.log('bound', m.mods.map(x => `${x.file}@${hex(x.codeSeg)} d${hex(x.dataBase)}`).join(' '), 'heap', hex(m.heapSeg), 'dataEnd', hex(res.dataEnd));
  const cs = m.sym('ColdStart');
  const t0 = Date.now();
  const r = m.callFar(cs.seg, cs.off, {}, 2e8, { seg: m.l2.codeSeg, off: 0x741 });
  console.log('ColdStart ->', r, 'at', hex(m.cpu.s[1]) + ':' + hex(m.cpu.ip), 'vt', (m.t / 1e6).toFixed(2) + 's', Date.now() - t0, 'ms', 'insns', m.cpu.cycles);
  shot(m, out);
}
