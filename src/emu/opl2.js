// A Yamaha YM3812 (OPL2 / AdLib) FM synthesizer, rendering at any sample rate.
// 9 two-operator channels: ADSR envelopes, 4 waveforms, feedback, FM/AM
// connection, key scaling, tremolo and vibrato, and the percussion mode.

const OPL_RATE = 49716;                       // the chip's native sample rate (14.318 MHz / 288)
const MULT = [0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15];
const KSL_DB = [0, 18, 24, 27, 30, 32.25, 33.75, 35.25, 36, 37.5, 38.25, 39, 39.75, 40.5, 41.25, 42];   // block 7, 6 dB/oct
// envelope times (ms) for rate = 4*R (R = 1..15), from the datasheet
const ATTACK_MS = [Infinity, 2826, 1413, 706, 353, 176, 88, 44, 22, 11, 5.5, 2.76, 1.38, 0.69, 0.34, 0];
const DECAY_MS = [Infinity, 39280, 19640, 9820, 4910, 2455, 1227, 613, 306, 153, 76.7, 38.4, 19.2, 9.6, 4.8, 2.4];
const SLOT_OF_OFFSET = [0, 1, 2, 3, 4, 5, -1, -1, 6, 7, 8, 9, 10, 11, -1, -1, 12, 13, 14, 15, 16, 17];
// channel -> its two slots
const CH_SLOTS = [[0, 3], [1, 4], [2, 5], [6, 9], [7, 10], [8, 11], [12, 15], [13, 16], [14, 17]];

const SIN = new Float32Array(1024);
for (let i = 0; i < 1024; i++) SIN[i] = Math.sin((i + 0.5) * Math.PI / 512);
const WAVES = [0, 1, 2, 3].map(w => {
  const t = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) {
    const s = SIN[i];
    t[i] = w === 0 ? s : w === 1 ? Math.max(0, s) : w === 2 ? Math.abs(s) : ((i & 256) ? 0 : Math.abs(s));
  }
  return t;
});
// attenuation (dB) -> linear, in 1/16 dB steps up to 128 dB
const ATT = new Float32Array(128 * 16 + 1);
for (let i = 0; i < ATT.length; i++) ATT[i] = Math.pow(10, -i / 16 / 20);

const ATTACK = 1, DECAY = 2, SUSTAIN = 3, RELEASE = 4, OFF = 0;

class Slot {
  constructor() {
    this.phase = 0; this.env = 96; this.stage = OFF; this.out = 0; this.out1 = 0; this.keyOn = 0;
    this.am = 0; this.vib = 0; this.egt = 0; this.ksr = 0; this.mult = 1; this.ksl = 0; this.tl = 0;
    this.ar = 0; this.dr = 0; this.sl = 0; this.rr = 0; this.ws = 0;
    this.kslAtt = 0; this.attackK = 0; this.decayStep = 0; this.releaseStep = 0;
  }
}

export class OPL2 {
  constructor(sampleRate) {
    this.sr = sampleRate;
    this.regs = new Uint8Array(256);
    this.slots = Array.from({ length: 18 }, () => new Slot());
    this.ch = Array.from({ length: 9 }, () => ({ fnum: 0, block: 0, key: 0, fb: 0, con: 0 }));
    this.amPhase = 0; this.vibPhase = 0;
    this.rhythm = 0; this.noise = 1;
  }

  reset() { for (let r = 0; r < 256; r++) this.write(r, 0); for (const s of this.slots) { s.env = 96; s.stage = OFF; } }
  // Load a complete register state (after a rewind): notes that were on start again.
  loadRegs(regs) {
    for (const s of this.slots) { s.env = 96; s.stage = OFF; s.phase = 0; s.keyOn = 0; }
    for (const c of this.ch) c.key = 0;
    for (let r = 0; r < 256; r++) if ((r & 0xf0) !== 0xb0) this.write(r, regs[r]);
    for (let r = 0xb0; r <= 0xb8; r++) this.write(r, regs[r]);
    this.write(0xbd, regs[0xbd]);
  }

  write(reg, v) {
    this.regs[reg] = v;
    const hi = reg & 0xe0;
    if (hi >= 0x20 && hi <= 0x80 || hi === 0xe0) {
      const si = SLOT_OF_OFFSET[reg & 0x1f]; if (si === undefined || si < 0) return;
      const s = this.slots[si];
      switch (hi) {
        case 0x20: s.am = v >> 7; s.vib = (v >> 6) & 1; s.egt = (v >> 5) & 1; s.ksr = (v >> 4) & 1; s.mult = MULT[v & 15]; break;
        case 0x40: s.ksl = v >> 6; s.tl = (v & 63) * 0.75; break;
        case 0x60: s.ar = v >> 4; s.dr = v & 15; break;
        case 0x80: s.sl = (v >> 4) === 15 ? 93 : (v >> 4) * 3; s.rr = v & 15; break;
        case 0xe0: s.ws = (this.regs[1] & 0x20) ? v & 3 : 0; break;
      }
      this.updateSlot(si);
      return;
    }
    if (reg >= 0xa0 && reg <= 0xa8 || reg >= 0xb0 && reg <= 0xb8) {
      const c = this.ch[reg & 15];
      if (reg >= 0xb0) {
        c.fnum = (c.fnum & 0xff) | ((v & 3) << 8); c.block = (v >> 2) & 7;
        const key = (v >> 5) & 1;
        if (key !== c.key) { c.key = key; for (const si of CH_SLOTS[reg & 15]) this.keySlot(si, key, 1); }
      } else c.fnum = (c.fnum & 0x300) | v;
      for (const si of CH_SLOTS[reg & 15]) this.updateSlot(si);
      return;
    }
    if (reg >= 0xc0 && reg <= 0xc8) { const c = this.ch[reg & 15]; c.fb = (v >> 1) & 7; c.con = v & 1; return; }
    if (reg === 0xbd) {
      this.rhythm = (v >> 5) & 1;
      if (this.rhythm) {
        // BD: ch6 both slots; SD: slot 16; TOM: slot 14; CY: slot 17; HH: slot 13
        this.keySlot(12, (v >> 4) & 1, 2); this.keySlot(15, (v >> 4) & 1, 2);
        this.keySlot(16, (v >> 3) & 1, 2); this.keySlot(14, (v >> 2) & 1, 2);
        this.keySlot(17, (v >> 1) & 1, 2); this.keySlot(13, v & 1, 2);
      } else for (const si of [12, 13, 14, 15, 16, 17]) this.keySlot(si, 0, 2);
      return;
    }
    if (reg === 1) for (let i = 0; i < 18; i++) this.slots[i].ws = (v & 0x20) ? this.regs[0xe0 + [0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 21][i]] & 3 : 0;
  }

  keySlot(si, on, src) {
    const s = this.slots[si], was = s.keyOn;
    s.keyOn = on ? s.keyOn | src : s.keyOn & ~src;
    if (!was && s.keyOn) { s.stage = ATTACK; s.phase = 0; if (s.attackK === Infinity) s.env = 0; }
    else if (was && !s.keyOn && s.stage !== OFF) s.stage = RELEASE;
  }

  chOfSlot(si) { return CH_SLOTS.findIndex(p => p.includes(si)); }

  updateSlot(si) {
    const s = this.slots[si], c = this.ch[this.chOfSlot(si)];
    const nts = (this.regs[8] >> 6) & 1;
    const keycode = (c.block << 1) | ((c.fnum >> (nts ? 8 : 9)) & 1);
    const rks = s.ksr ? keycode : keycode >> 2;
    const rate = (r) => r ? Math.min(63, r * 4 + rks) : 0;
    const time = (tab, r) => { if (!r) return Infinity; const q = Math.min(15, r >> 2); return tab[q] * 4 / (4 + (r & 3)); };
    const sr = this.sr;
    const ta = time(ATTACK_MS, rate(s.ar));
    s.attackK = s.ar === 15 || ta === 0 ? Infinity : ta === Infinity ? 0 : Math.log(97) / (ta / 1000 * sr);
    const td = time(DECAY_MS, rate(s.dr)), tr = time(DECAY_MS, rate(s.rr));
    s.decayStep = td === Infinity ? 0 : 96 / (td / 1000 * sr);
    s.releaseStep = tr === Infinity ? 0 : 96 / (tr / 1000 * sr);
    // key scale level: dB at 6 dB/octave, then halved per KSL setting (01 = 3, 10 = 1.5, 11 = 6 dB/oct)
    if (s.ksl) {
      const db6 = Math.max(0, KSL_DB[c.fnum >> 6] - 6 * (7 - c.block));
      s.kslAtt = db6 / [1, 2, 4, 1][s.ksl];
    } else s.kslAtt = 0;
    s.inc = c.fnum * Math.pow(2, c.block) * OPL_RATE / 1048576 * s.mult / sr;   // cycles per output sample
  }

  envStep(s) {
    switch (s.stage) {
      case ATTACK:
        if (s.attackK === Infinity) s.env = 0;
        else s.env -= (s.env + 1) * s.attackK;
        if (s.env <= 0) { s.env = 0; s.stage = DECAY; }
        break;
      case DECAY:
        s.env += s.decayStep;
        if (s.env >= s.sl) { s.env = s.sl; s.stage = SUSTAIN; }
        break;
      case SUSTAIN:
        if (!s.egt) { s.env += s.releaseStep; if (s.env >= 96) { s.env = 96; s.stage = OFF; } }
        break;
      case RELEASE:
        s.env += s.releaseStep;
        if (s.env >= 96) { s.env = 96; s.stage = OFF; }
        break;
    }
  }

  // Render n samples (mono) into out[off..off+n), adding.
  render(out, off, n) {
    const amDepth = (this.regs[0xbd] & 0x80) ? 4.8 : 1.0, vibDepth = (this.regs[0xbd] & 0x40) ? 14 : 7;
    const amInc = 3.7 / this.sr, vibInc = 6.07 / this.sr;
    const slots = this.slots, chs = this.ch;
    const active = [];
    for (let c = 0; c < 9; c++) {
      const [a, b] = CH_SLOTS[c];
      if (slots[a].stage !== OFF || slots[b].stage !== OFF) active.push(c);
    }
    if (!active.length && !this.rhythm) { this.amPhase = (this.amPhase + amInc * n) % 1; this.vibPhase = (this.vibPhase + vibInc * n) % 1; return; }
    for (let i = 0; i < n; i++) {
      const amAtt = (1 - Math.cos(this.amPhase * 2 * Math.PI)) / 2 * amDepth;
      const vibMul = Math.pow(2, Math.sin(this.vibPhase * 2 * Math.PI) * vibDepth / 1200);
      this.amPhase += amInc; if (this.amPhase >= 1) this.amPhase -= 1;
      this.vibPhase += vibInc; if (this.vibPhase >= 1) this.vibPhase -= 1;
      let mix = 0;
      for (let k = 0; k < 9; k++) {
        if (this.rhythm && k >= 6) continue;
        const c = chs[k], [a, b] = CH_SLOTS[k];
        const m = slots[a], car = slots[b];
        if (m.stage === OFF && car.stage === OFF) continue;
        const fbOff = c.fb ? (m.out + m.out1) * Math.pow(2, c.fb - 7) : 0;
        const mo = this.op(m, fbOff, amAtt, vibMul);
        m.out1 = m.out; m.out = mo;
        if (c.con) mix += mo + this.op(car, 0, amAtt, vibMul);
        else mix += this.op(car, mo * 4, amAtt, vibMul);
      }
      if (this.rhythm) mix += this.renderRhythm(amAtt, vibMul);
      out[off + i] += mix * 0.13;
    }
  }

  op(s, mod, amAtt, vibMul) {
    this.envStep(s);
    s.phase += s.inc * (s.vib ? vibMul : 1);
    if (s.phase >= 1) s.phase -= Math.floor(s.phase);
    if (s.stage === OFF) return 0;
    const att = s.env + s.tl + s.kslAtt + (s.am ? amAtt : 0);
    if (att >= 120) return 0;
    let p = s.phase + mod; p -= Math.floor(p);
    return WAVES[s.ws][(p * 1024) | 0] * ATT[(att * 16) | 0];
  }

  renderRhythm(amAtt, vibMul) {
    const S = this.slots, c6 = this.ch[6];
    let mix = 0;
    // bass drum: normal 2-op channel 6
    {
      const m = S[12], car = S[15];
      const fbOff = c6.fb ? (m.out + m.out1) * Math.pow(2, c6.fb - 7) : 0;
      const mo = this.op(m, fbOff, amAtt, vibMul); m.out1 = m.out; m.out = mo;
      mix += 2 * (c6.con ? this.op(car, 0, amAtt, vibMul) : this.op(car, mo * 4, amAtt, vibMul));
    }
    // noise generator
    this.noise = (this.noise >> 1) | (((this.noise ^ (this.noise >> 14)) & 1) << 22);
    const nz = this.noise & 1;
    const hh = S[13], sd = S[16], tom = S[14], cy = S[17];
    const env = s => { this.envStep(s); s.phase += s.inc; if (s.phase >= 1) s.phase -= Math.floor(s.phase); return s.stage === OFF ? 0 : ATT[Math.min(2048, ((s.env + s.tl + s.kslAtt) * 16) | 0)]; };
    const hA = env(hh), sA = env(sd), tA = env(tom), cA = env(cy);
    const bit = (s, b) => ((s.phase * 1024) | 0) >> b & 1;
    const ph = (bit(hh, 2) ^ bit(hh, 7)) | (bit(hh, 3)) | (bit(cy, 3) ^ bit(cy, 5));
    mix += 2 * hA * (ph ? (nz ? 0.7 : -0.7) : (nz ? 0.2 : -0.2));
    mix += 2 * sA * (bit(hh, 8) ? (nz ? 1 : 0.5) : (nz ? -0.5 : -1)) * 0.6;
    mix += 2 * tA * WAVES[tom.ws][(tom.phase * 1024) | 0];
    mix += 2 * cA * (ph ? 0.6 : -0.6);
    return mix;
  }
}
