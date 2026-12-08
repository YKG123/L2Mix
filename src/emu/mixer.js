// Turns the sound card's log (see sound.js) into audio: the OPL2 synthesizer
// for music plus the Sound Blaster's 8-bit samples for effects.
import { OPL2 } from './opl2.js';

export class SoundMixer {
  constructor(sampleRate) {
    this.sr = sampleRate;
    this.opl = new OPL2(sampleRate);
    this.voice = null;              // the SB plays one sample at a time
    this.frac = 0;                  // fractional output samples carried between chunks
    this.musicVol = 1; this.fxVol = 1;
  }

  // Match the machine's current hardware state (after a rewind, level start, ...).
  resync(m) {
    this.opl.loadRegs(m.sound.opl.regs);
    this.voice = null;
    this.frac = 0;
  }

  // Render the virtual time span [t0, t1) (microseconds) with the log entries in it.
  render(log, t0, t1) {
    const exact = (t1 - t0) * this.sr / 1e6 + this.frac;
    const n = Math.max(0, Math.floor(exact));
    this.frac = exact - n;
    const out = new Float32Array(n);
    let cur = 0;
    for (const e of log) {
      const at = Math.max(cur, Math.min(n, Math.floor((e[0] - t0) * this.sr / 1e6)));
      this.segment(out, cur, at); cur = at;
      if (e[1] === 0) this.opl.write(e[2], e[3]);
      else if (e[1] === 1) this.voice = { data: e[3], step: e[2] / this.sr, pos: 0 };
      else if (e[1] === 2) this.voice = null;
    }
    this.segment(out, cur, n);
    for (let i = 0; i < n; i++) { const v = out[i]; out[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
    return out;
  }

  segment(out, a, b) {
    if (b <= a) return;
    if (this.musicVol > 0) {
      if (this.musicVol === 1) this.opl.render(out, a, b - a);
      else { const tmp = new Float32Array(b - a); this.opl.render(tmp, 0, b - a); for (let i = 0; i < tmp.length; i++) out[a + i] += tmp[i] * this.musicVol; }
    } else this.opl.render(new Float32Array(b - a), 0, b - a);   // keep the synth's state moving
    const v = this.voice;
    if (!v) return;
    const d = v.data, k = 0.55 * this.fxVol;
    for (let i = a; i < b; i++) {
      const p = v.pos | 0;
      if (p + 1 >= d.length) { this.voice = null; break; }
      const f = v.pos - p;
      out[i] += ((d[p] + (d[p + 1] - d[p]) * f) - 128) / 128 * k;   // 8-bit unsigned, linear interpolation
      v.pos += v.step;
    }
  }
}
