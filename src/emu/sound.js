// Sound hardware for the emulated PC: an AdLib/OPL2 chip (ports 388h and
// 228h), a Sound Blaster DSP at 220h (8-bit DMA playback, IRQ 7, DMA 1) and
// the 8237 DMA controller. The game's own drivers (MUSIC/ADLIB.BIN and
// MUSIC/SBLAST.BIN) program this hardware; we only record what they do:
//
//   log entries [t(us), 0, reg, value]      OPL register write
//               [t(us), 1, rate, Uint8Array] start of a sample (8-bit unsigned)
//               [t(us), 2]                   sample playback halted
//
// The audio front end (src/ui/audio.js) turns that log into sound. Everything
// that the CPU can observe (status bits, IRQ timing) depends only on the
// virtual clock, so emulation stays deterministic.

const SB_BASE = 0x220;
const SB_DMA = 1;
const SB_IRQ_VECTOR = 0x0f;      // IRQ 7

export class SoundCard {
  constructor(machine) {
    this.m = machine;
    this.log = [];
    this.logEnabled = false;
    this.reset();
  }

  reset() {
    this.opl = { regs: new Uint8Array(256), addr: 0, t1: Infinity, t2: Infinity, flags: 0 };
    this.dsp = { out: [], cmd: -1, params: [], need: 0, tc: 0xa6, resetHi: false, speaker: false };
    this.dma = { addr: new Uint16Array(4), count: new Uint16Array(4), page: new Uint8Array(4), mask: 0x0f, flip: false };
    this.irqAt = Infinity;       // virtual time of the next SB interrupt
    this.playingUntil = 0;
  }

  emit(e) {
    if (!this.logEnabled) return;
    this.log.push(e);
    if (this.log.length > 200000) this.log.length = 0;   // nobody is listening
  }
  takeLog() { const l = this.log; this.log = []; return l; }

  // ---------------------------------------------------------------- ports
  handles(p) {
    return p === 0x388 || p === 0x389 || p === 0x228 || p === 0x229 ||
      (p >= SB_BASE && p <= SB_BASE + 0x0f) || p <= 0x0f || p === 0x81 || p === 0x82 || p === 0x83 || p === 0x87;
  }

  in(p) {
    const t = this.m.t;
    switch (p) {
      case 0x388: case 0x228: case SB_BASE + 8: return this.oplStatus(t);
      case 0x389: case 0x229: case SB_BASE + 9: return 0xff;
      case SB_BASE + 0x0a: return this.dsp.out.length ? this.dsp.out.shift() : 0xff;
      case SB_BASE + 0x0c: return 0x7f;                                  // ready for a command
      case SB_BASE + 0x0e: return this.dsp.out.length ? 0xff : 0x7f;     // (read also acknowledges the IRQ)
    }
    if (p <= 0x07) {                                                     // DMA address/count, low byte first
      const ch = p >> 1, v = p & 1 ? this.dma.count[ch] : this.dma.addr[ch];
      const r = this.dma.flip ? v >> 8 : v & 0xff;
      this.dma.flip = !this.dma.flip;
      return r;
    }
    if (p === 0x08) return 0;                                            // DMA status
    return 0xff;
  }

  out(p, v) {
    const t = this.m.t;
    switch (p) {
      case 0x388: case 0x228: case SB_BASE + 8: this.opl.addr = v; return;
      case 0x389: case 0x229: case SB_BASE + 9: this.oplWrite(this.opl.addr, v, t); return;
      case SB_BASE + 6:
        if (v & 1) this.dsp.resetHi = true;
        else if (this.dsp.resetHi) { this.dsp.resetHi = false; this.dspReset(t); }
        return;
      case SB_BASE + 0x0c: this.dspWrite(v, t); return;
    }
    if (p <= 0x07) {
      const ch = p >> 1, arr = p & 1 ? this.dma.count : this.dma.addr;
      arr[ch] = this.dma.flip ? (arr[ch] & 0xff) | (v << 8) : (arr[ch] & 0xff00) | v;
      this.dma.flip = !this.dma.flip;
      return;
    }
    switch (p) {
      case 0x0a: if (v & 4) this.dma.mask |= 1 << (v & 3); else this.dma.mask &= ~(1 << (v & 3)); return;
      case 0x0c: this.dma.flip = false; return;
      case 0x0f: this.dma.mask = v & 0x0f; return;
      case 0x87: this.dma.page[0] = v; return;
      case 0x83: this.dma.page[1] = v; return;
      case 0x81: this.dma.page[2] = v; return;
      case 0x82: this.dma.page[3] = v; return;
    }
  }

  // ---------------------------------------------------------------- OPL2
  oplWrite(reg, v, t) {
    const o = this.opl;
    if (reg === 4) {
      if (v & 0x80) { o.flags = 0; return; }        // reset the timer flags
      o.regs[4] = v;
      o.t1 = v & 1 ? (o.t1 === Infinity ? t : o.t1) : Infinity;
      o.t2 = v & 2 ? (o.t2 === Infinity ? t : o.t2) : Infinity;
      return;
    }
    o.regs[reg] = v;
    this.emit([t, 0, reg, v]);
  }
  oplStatus(t) {
    const o = this.opl, r4 = o.regs[4];
    // Drivers time their detection loops with the PC's timer chip; be generous
    // about how long a timer needs (the chip tick is 80 us / 320 us).
    if (!(r4 & 0x40) && t - o.t1 >= (256 - o.regs[2]) * 20) o.flags |= 0x40;
    if (!(r4 & 0x20) && t - o.t2 >= (256 - o.regs[3]) * 80) o.flags |= 0x20;
    return o.flags ? o.flags | 0x80 | 0x06 : 0x06;
  }

  // ---------------------------------------------------------------- DSP
  dspReset(t) {
    const d = this.dsp;
    d.out = [0xaa]; d.cmd = -1; d.params = []; d.need = 0;
    this.stopPlayback(t);
  }
  dspWrite(v, t) {
    const d = this.dsp;
    if (d.cmd >= 0) {
      d.params.push(v);
      if (d.params.length >= d.need) { const c = d.cmd; d.cmd = -1; this.dspCommand(c, d.params, t); }
      return;
    }
    const need = { 0x10: 1, 0x14: 2, 0x16: 2, 0x17: 2, 0x74: 2, 0x75: 2, 0x76: 2, 0x77: 2, 0x40: 1, 0x48: 2, 0xe0: 1, 0xe4: 1, 0x80: 2 }[v] || 0;
    if (need) { d.cmd = v; d.need = need; d.params = []; return; }
    this.dspCommand(v, [], t);
  }
  dspCommand(c, p, t) {
    const d = this.dsp;
    switch (c) {
      case 0x40: d.tc = p[0]; return;
      case 0x14: case 0x16: case 0x17: case 0x74: case 0x75: case 0x76: case 0x77: {
        const len = (p[0] | (p[1] << 8)) + 1;
        this.startDMA(len, t);
        return;
      }
      case 0x80: this.irqAt = t + ((p[0] | (p[1] << 8)) + 1) * this.usPerSample(); return;   // silence block
      case 0xd0: this.stopPlayback(t); return;
      case 0xd4: return;
      case 0xd1: d.speaker = true; return;
      case 0xd3: d.speaker = false; return;
      case 0xd8: d.out.push(d.speaker ? 0xff : 0); return;
      case 0xe0: d.out.push(~p[0] & 0xff); return;
      case 0xe1: d.out.push(2, 1); return;                    // DSP version 2.01
      case 0xf2: this.irqAt = t + 10; return;                 // "raise an interrupt" (driver's IRQ test)
    }
  }
  usPerSample() { return 256 - this.dsp.tc; }
  startDMA(len, t) {
    const ch = SB_DMA, a = (this.dma.page[ch] << 16) + this.dma.addr[ch];
    const n = Math.min(len, this.dma.count[ch] + 1);
    const data = this.m.mem.slice(a, a + n);
    const dur = len * this.usPerSample();
    this.irqAt = t + dur;
    this.playingUntil = t + dur;
    this.emit([t, 1, 1e6 / this.usPerSample(), data]);
  }
  stopPlayback(t) {
    if (this.irqAt !== Infinity || this.playingUntil > t) this.emit([t, 2]);
    this.irqAt = Infinity; this.playingUntil = 0;
  }
  // called by the machine when the interrupt is delivered
  takeIrq() { this.irqAt = Infinity; return SB_IRQ_VECTOR; }

  // ---------------------------------------------------------------- snapshots
  save() {
    return {
      opl: { ...this.opl, regs: this.opl.regs.slice() }, dsp: { ...this.dsp, out: this.dsp.out.slice(), params: this.dsp.params.slice() },
      dma: { addr: this.dma.addr.slice(), count: this.dma.count.slice(), page: this.dma.page.slice(), mask: this.dma.mask, flip: this.dma.flip },
      irqAt: this.irqAt, playingUntil: this.playingUntil,
    };
  }
  load(s) {
    this.opl = { ...s.opl, regs: s.opl.regs.slice() };
    this.dsp = { ...s.dsp, out: s.dsp.out.slice(), params: s.dsp.params.slice() };
    this.dma = { addr: s.dma.addr.slice(), count: s.dma.count.slice(), page: s.dma.page.slice(), mask: s.dma.mask, flip: s.dma.flip };
    this.irqAt = s.irqAt; this.playingUntil = s.playingUntil;
    this.log = [];
  }
}

// The game's L2.INI decides which drivers to load; L2Mix always uses the
// AdLib music driver and the Sound Blaster effects driver it emulates.
export function soundIni(text) {
  const set = { Music: '1', SoundFX: '1', SoundName: '"music\\adlib.bin"', SoundWord1: '544', SoundWord2: '263', FXName: '"music\\sblast.bin"' };
  const lines = text.split(/\r?\n/);
  const seen = new Set();
  const out = lines.map(l => {
    const m = /^\s*(\w+)\s*=/.exec(l);
    if (m && m[1] in set) { seen.add(m[1]); return `${m[1]} = ${set[m[1]]}`; }
    return l;
  });
  for (const k in set) if (!seen.has(k)) out.splice(1, 0, `${k} = ${set[k]}`);
  return out.join('\r\n');
}
