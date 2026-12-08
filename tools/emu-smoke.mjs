// Starts levels in the emulated original game and plays them with random input.
// usage: node tools/emu-smoke.mjs <Lemm2 dir> [frames] [level ...]
import { L2Game } from '../src/emu/game.js';
import { EmuSession } from '../src/emu/session.js';
import { loadDir } from './emu.mjs';
import { shot } from './emu.mjs';
const [dir = '../Lemm2', framesArg = '400', ...lv] = process.argv.slice(2);
const levels = lv.length ? lv.map(Number) : [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 904];
const g = new L2Game(loadDir(dir), { log: () => {} }).boot();
let seed = 1; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
for (const n of levels) {
  const t0 = Date.now();
  try {
    g.start(n, 60);
    const s = new EmuSession(g);
    const t1 = Date.now();
    let f = 0;
    for (; f < +framesArg && !s.finished; f++) s.step({ x: Math.floor(rnd() * 320), y: Math.floor(rnd() * 200), b: rnd() < 0.05 ? 1 : 0 });
    const st = g.stats;
    console.log(String(n).padStart(3), g.levelName.padEnd(26), `start ${t1 - t0}ms`, `${f} frames ${((Date.now() - t1) / Math.max(1, f)).toFixed(1)}ms/f`, `out ${st.released} saved ${st.saved}`, s.finished ? 'FINISHED' : '');
    shot(g.m, `/tmp/smoke_${n}.png`);
  } catch (e) { console.log(String(n).padStart(3), 'ERROR', e.message); }
}
