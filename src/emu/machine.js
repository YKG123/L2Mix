// A small, deterministic PC built just for Lemmings 2: it binds the game's own
// .RKO modules (replacing the L2.EXE kernel) and runs them on an emulated
// 8086 with high-level DOS/BIOS/mouse services and VGA.
//
// Time is virtual and derived from the instruction count, so a run is exactly
// reproducible from the same inputs (that's what makes rewind/replays work).

import { CPU, AX, CX, DX, BX, SP, BP, SI, DI, ES, CS, SS, DS, CF, ZF, IF } from './cpu.js';
import { VGA } from './vga.js';
import { parseRKO, link } from './rko.js';
import { SoundCard, soundIni } from './sound.js';

const ROM_SEG = 0xf000;          // interrupt stubs F000:n*4
const KERN_SEG = 0xf100;         // kernel / host call stubs
const DGROUP = 0x0080;           // shared data segment
const CODE_SEG0 = 0x1080;        // modules' code
const US_PER_INSN = 0.05;        // virtual CPU speed (~20 MIPS)
const PIT_HZ = 1193182;
const FRAME_US = 1e6 / 70.086;   // VGA 320x200 refresh
const RETRACE_US = 600;
const XMS_WINDOW = 0xb000;       // where "extended memory" blocks are mapped in (64 KB)
const XMS_MIN = 0x10000;         // AllocMem(flag 1) blocks bigger than this live outside the 1 MB space

export const BOOT_MODULES = ['AUTORUN.RKO', 'VGA.RKO', 'TEXT.RKO', 'LOAD.RKO', 'PROCESS.RKO', 'L2.RKO', 'BOBS256.RKO', 'GAL.RKO'];

const KERNEL_FUNCS = ['AllocMem', 'GetMemPointer', 'FreeMem', 'CheckPublic', 'PrintF', 'MEMError', 'DOSError',
  'KernelError', 'GetFreeMem', 'RedirectCharOutput', 'BOB', 'SoundStub'];
const H_RET = 0xff00;            // return trap for host-initiated calls

export class Machine {
  constructor(files, opts = {}) {
    this.hooks = new Map();   // ip -> {seg, fn}: host code run when the CPU reaches seg:ip
    this.files = files;          // Map/obj: uppercase path ('LEVELS/LEVEL000.DAT') -> Uint8Array
    this.sound = new SoundCard(this);
    this.pit2 = { mode: 3, reload: 0x10000, start: 0, counting: false, wlow: null, latch: 0, rlow: true };
    this.port61 = 0;
    this.xmsWin = null;          // { h, base } block currently mapped at XMS_WINDOW
    { // use the emulated AdLib + Sound Blaster no matter what the player's L2.INI says
      const ini = this.getFile('L2.INI');
      if (ini && this.getFile('MUSIC/ADLIB.BIN') && this.getFile('MUSIC/SBLAST.BIN') && this.getFile('MUSIC/SBLAST.VOC'))
        this.setFile('L2.INI', new TextEncoder().encode(soundIni(new TextDecoder('latin1').decode(ini))));
    }
    this.log = opts.log || (() => {});
    this.mem = new Uint8Array(0x110000);
    this.vga = new VGA();
    this.cpu = new CPU({
      mem: this.mem,
      vgaRead: a => this.vga.read(a),
      vgaWrite: (a, v) => this.vga.write(a, v),
      portIn: (p, size) => this.portIn(p, size),
      portOut: (p, v, size) => this.portOut(p, v, size),
      hle: (id, cpu) => this.hle(id, cpu),
    });
    this.t = 0;                  // virtual microseconds
    this.pit = { reload: 0x10000, start: 0, mode: 3, latch: null, latched: false, wlow: null, rlow: true };
    this.nextIrq0 = Infinity;
    this.picMask = 0;
    this.kbd = { port60: 0, queue: [] };
    this.mouse = { x: 320, y: 100, buttons: 0, handler: null, mask: 0, minX: 0, maxX: 639, minY: 0, maxY: 199, mx: 0, my: 0 };
    this.handles = new Map(); this.nextHandle = 5;
    this.mcb = [];               // allocated blocks [{seg, paras, handle}]
    this.memHandles = new Map(); this.nextMemHandle = 1;
    this.returned = false;
    this.events = [];            // sound effect / misc notifications
    this.setupROM();
  }

  // ---------------------------------------------------------------- setup
  setupROM() {
    const m = this.mem;
    for (let n = 0; n < 256; n++) {
      const a = ROM_SEG * 16 + n * 4;
      m[a] = 0xf1; m[a + 1] = n; m[a + 2] = 0; m[a + 3] = 0xcf; // HLE int n; iret
      m[n * 4] = (n * 4) & 0xff; m[n * 4 + 1] = (n * 4) >> 8; m[n * 4 + 2] = ROM_SEG & 0xff; m[n * 4 + 3] = ROM_SEG >> 8;
    }
    // kernel stubs: F1 id; retf
    this.kernelAddr = new Map();
    KERNEL_FUNCS.forEach((name, i) => {
      const off = i * 4, a = KERN_SEG * 16 + off, id = 0x100 + i;
      m[a] = 0xf1; m[a + 1] = id & 0xff; m[a + 2] = id >> 8; m[a + 3] = 0xcb;
      this.kernelAddr.set(name, { seg: KERN_SEG, off });
    });
    // sound driver stub (called with pushf; call far -> must iret)
    { const a = KERN_SEG * 16 + 0x200; m[a] = 0xf1; m[a + 1] = 0x80; m[a + 2] = 0x01; m[a + 3] = 0xcf; this.soundStub = { seg: KERN_SEG, off: 0x200 }; }
    // host return trap
    { const a = KERN_SEG * 16 + 0x300; m[a] = 0xf1; m[a + 1] = H_RET & 0xff; m[a + 2] = H_RET >> 8; m[a + 3] = 0xf4; this.retTrap = { seg: KERN_SEG, off: 0x300 }; }
    // BIOS data area
    m[0x463] = 0xd4; m[0x464] = 0x03;    // CRTC base 3D4
    m[0x449] = 0x03;                      // video mode
    m[0x413] = 640 & 0xff; m[0x414] = 640 >> 8;
  }

  // Bind the game modules (equivalent of BOOT.RKB's "bind" lines).
  bind(moduleFiles = BOOT_MODULES) {
    const mods = moduleFiles.map(f => parseRKO(this.file(f), f));
    const extern = new Map(this.kernelAddr);
    // symbols nobody exports: give them private storage in high DGROUP
    extern.set('fLeavingIce', { seg: DGROUP, off: 0xff00 });
    const res = link(this.mem, mods, { dataSeg: DGROUP, codeSegStart: CODE_SEG0, extern });
    this.symbols = res.symbols; this.mods = res.mods;
    this.heapSeg = (res.nextSeg + 0xff) & ~0xff;
    this.dataEnd = res.dataEnd;
    if (res.unresolved.length) this.log('unresolved symbols: ' + res.unresolved.join(', '));
    this.l2 = this.mods.find(m => m.file === 'L2.RKO');
    // MainLoop's wait for the next frame: the backward conditional jumps of its two spin loops
    this.idle = { seg: this.l2.codeSeg, points: new Set([0x3f0, 0x3f8]) };
    // CPU initial state like the kernel leaves it
    const c = this.cpu;
    c.s[SS] = DGROUP; c.r[SP] = 0xfefe; c.s[DS] = DGROUP; c.s[ES] = DGROUP;
    c.flags = 0x0202;
    return res;
  }

  sym(name) { const s = this.symbols.get(name); if (!s) throw new Error('no symbol ' + name); return s; }
  // address helpers in DGROUP
  d8(off) { return this.mem[DGROUP * 16 + off]; }
  d16(off) { const a = DGROUP * 16 + off; return this.mem[a] | (this.mem[a + 1] << 8); }
  setD8(off, v) { this.mem[DGROUP * 16 + off] = v; }
  setD16(off, v) { const a = DGROUP * 16 + off; this.mem[a] = v & 0xff; this.mem[a + 1] = (v >> 8) & 0xff; }
  // L2 module data offset -> DGROUP offset
  l2d(off) { return this.l2.dataBase + off; }

  file(path) {
    const k = normPath(path);
    const f = this.files instanceof Map ? this.files.get(k) : this.files[k];
    if (!f) throw new Error('missing game file ' + k);
    return f;
  }

  // ---------------------------------------------------------------- running
  // Far-call seg:off with the given registers and run until it returns.
  callFar(seg, off, regs = {}, budget = 5e8, stopAt = null) {
    const c = this.cpu;
    const saved = c.save();
    for (const [k, v] of Object.entries(regs)) setReg(c, k, v);
    c.push(this.retTrap.seg); c.push(this.retTrap.off);
    c.s[CS] = seg; c.ip = off;
    const r = this.runUntil(() => this.returned, budget, stopAt);
    if (r === 'stop') return r;
    this.returned = false;
    const out = c.save();
    c.load(saved);
    return out;
  }

  // Execute instructions, delivering timer interrupts on the virtual clock.
  // stopAt: {seg, off} breakpoint -> returns 'stop' when reached.
  runUntil(done, budget = 5e8, stopAt = null) {
    const c = this.cpu;
    const idle = this.idle;
    for (let n = 0; n < budget; n++) {
      if (done()) return 'done';
      if (stopAt && c.ip === stopAt.off && c.s[CS] === stopAt.seg && n > 0) return 'stop';
      if (c.irqShadow) { /* the instruction after MOV SS can't be interrupted */ }
      else if (this.t >= this.nextIrq0 && (c.flags & IF) && !(this.picMask & 1)) {
        this.scheduleIrq0(this.nextIrq0);
        this.irqCount = (this.irqCount || 0) + 1;
        c.halted = false;
        c.interrupt(8);
      } else if (this.kbd.pending && (c.flags & IF) && !(this.picMask & 2)) {
        this.kbd.pending = false; c.interrupt(9);
      } else if (this.t >= this.sound.irqAt && (c.flags & IF) && !(this.picMask & 0x80)) {
        c.halted = false; c.interrupt(this.sound.takeIrq());
      }
      if (this.hooks.size) { const h = this.hooks.get(c.ip); if (h && c.s[CS] === h.seg) h.fn(); }
      if (c.halted) { this.t = Math.max(this.t, Math.min(this.nextIrq0, this.sound.irqAt)); if (this.nextIrq0 === Infinity) throw new Error('CPU halted with no interrupt pending'); continue; }
      // skip busy-wait loops: when the loop's backward jcc is about to be taken, jump to the next interrupt
      if (idle && c.s[CS] === idle.seg && idle.points.has(c.ip) && this.nextIrq0 !== Infinity) {
        const op = this.mem[c.s[CS] * 16 + c.ip];
        if (op >= 0x70 && op <= 0x7f && c.cond(op & 15)) this.t = Math.max(this.t, Math.min(this.nextIrq0, this.sound.irqAt));
      }
      c.step();
      this.t += US_PER_INSN;
    }
    throw new Error(`instruction budget exhausted at ${hex(c.s[CS])}:${hex(c.ip)}`);
  }

  scheduleIrq0(from) {
    const period = (this.pit.reload || 0x10000) * 1e6 / PIT_HZ;
    this.nextIrq0 = from + period;
    if (this.nextIrq0 < this.t) this.nextIrq0 = this.t + period;
  }

  // ---------------------------------------------------------------- ports
  portIn(p, size) {
    if (size === 2) return this.portIn(p, 1) | (this.portIn(p + 1, 1) << 8);
    switch (p) {
      case 0x3da: case 0x3ba: {
        this.t += 0.5;
        { const ph0 = this.t % FRAME_US; if (ph0 < FRAME_US - RETRACE_US) this.t += Math.min(40, FRAME_US - RETRACE_US - ph0); }
        this.vga.resetAttrFlip();
        const ph = this.t % FRAME_US;
        const vr = ph >= FRAME_US - RETRACE_US ? 8 : 0;
        const de = vr || (this.t % 31.78) < 6 ? 1 : 0;
        return vr | de;
      }
      case 0x40: {
        this.t += 0.5;
        let v;
        if (this.pit.latched) v = this.pit.latch; else v = this.pitCount();
        const out = this.pit.rlow ? v & 0xff : v >> 8;
        this.pit.rlow = !this.pit.rlow;
        if (this.pit.rlow) this.pit.latched = false;
        return out;
      }
      case 0x41: return 0;
      case 0x42: {
        this.t += 0.5;
        const q = this.pit2;
        if (q.rlow && !q.latched) { q.latch = this.pit2Count(); }
        const out = q.rlow ? q.latch & 0xff : q.latch >> 8;
        q.rlow = !q.rlow; if (q.rlow) q.latched = false;
        return out;
      }
      case 0x60: return this.kbd.port60;
      case 0x61: return (this.port61 & 0x0f) | 0x20;
      case 0x64: return 0x14;
      case 0x21: return this.picMask;
      case 0x20: return 0;
      case 0x201: return 0xff; // no joystick
    }
    if (this.sound.handles(p)) { this.t += 1; return this.sound.in(p); }
    if (p >= 0x3c0 && p <= 0x3df) return this.vga.portIn(p);
    return 0xff;
  }
  portOut(p, v, size) {
    if (size === 2) {
      if (p === 0x3c4 || p === 0x3ce || p === 0x3d4) { this.vga.portOut16(p, v); return; }
      this.portOut(p, v & 0xff, 1); this.portOut(p + 1, v >> 8, 1); return;
    }
    switch (p) {
      case 0x43: {
        const ch = v >> 6;
        if (ch === 2) {
          const q = this.pit2;
          if ((v & 0x30) === 0) { q.latch = this.pit2Count(); q.latched = true; q.rlow = true; return; }
          q.mode = (v >> 1) & 7; q.wlow = null; q.rlow = true; q.counting = false; return;
        }
        if (ch !== 0) return;
        if ((v & 0x30) === 0) { this.pit.latch = this.pitCount(); this.pit.latched = true; this.pit.rlow = true; return; }
        this.pit.mode = (v >> 1) & 7; this.pit.wlow = null; this.pit.rlow = true;
        return;
      }
      case 0x40:
        if (this.pit.wlow === null) { this.pit.wlow = v; return; }
        this.pit.reload = this.pit.wlow | (v << 8) || 0x10000;
        this.pit.wlow = null;
        this.pit.start = this.t;
        this.scheduleIrq0(this.t);
        return;
      case 0x42: {
        const q = this.pit2;
        if (q.wlow === null) { q.wlow = v; return; }
        const n = (q.wlow | (v << 8)) || 0x10000; q.wlow = null;
        // a new count only restarts the counter after a control word (else it applies at the next reload)
        if (!q.counting) { q.reload = n; q.start = this.t; q.counting = true; }
        return;
      }
      case 0x21: this.picMask = v; return;
      case 0x61: this.port61 = v; return;
      case 0x20: return;
    }
    if (this.sound.handles(p)) { this.t += 1; this.sound.out(p, v); return; }
    if (p >= 0x3c0 && p <= 0x3df) this.vga.portOut(p, v);
  }
  pit2Count() {
    const q = this.pit2;
    if (!q.counting) return q.reload & 0xffff;
    const el = Math.floor((this.t - q.start) * PIT_HZ / 1e6) * (q.mode === 3 ? 2 : 1);
    return (q.reload - (el % q.reload)) & 0xffff;
  }
  pitCount() {
    const period = this.pit.reload || 0x10000;
    const el = Math.floor((this.t - this.pit.start) * PIT_HZ / 1e6);
    return (period - (el % period)) & 0xffff;
  }

  // ---------------------------------------------------------------- HLE
  hle(id, c) {
    if (id < 0x100) return this.interruptHLE(id, c);
    if (id === H_RET) { this.returned = true; return; }
    if (id === 0x180) return; // sound driver stub
    const name = KERNEL_FUNCS[id - 0x100];
    const r = c.r;
    switch (name) {
      case 'AllocMem': {
        const size = r[DX] * 65536 + r[AX];
        if ((r[BX] & 1) && size > XMS_MIN) {
          // "extended" memory: kept outside the PC's address space, mapped in on GetMemPointer
          const h = this.nextMemHandle++;
          this.memHandles.set(h, { xms: true, size, data: new Uint8Array(size) });
          r[BX] = h; c.flags &= ~CF; return;
        }
        const paras = Math.ceil(size / 16) + 1;
        const seg = this.allocParas(paras);
        this.allocLog?.push({ size, flags: r[BX], seg, from: this.where() });
        if (seg < 0) { this.log(`AllocMem(${size}) failed`); c.flags |= CF; return; }
        const h = this.nextMemHandle++;
        this.memHandles.set(h, { seg, size });
        r[BX] = h; c.flags &= ~CF; return;
      }
      case 'GetMemPointer': {
        const h = this.memHandles.get(r[BX]);
        if (!h) { this.log(`GetMemPointer bad handle ${r[BX]}`); c.flags |= CF; return; }
        const off = r[DX] * 65536 + r[AX];
        if (h.xms) {
          const base = off & ~15;
          this.mapXms(r[BX], base);
          c.s[ES] = XMS_WINDOW; r[DI] = off - base; c.flags &= ~CF; return;
        }
        c.s[ES] = h.seg + (off >> 4); r[DI] = off & 15; c.flags &= ~CF; return;
      }
      case 'FreeMem': {
        const h = this.memHandles.get(r[BX]);
        if (h && h.xms) { if (this.xmsWin?.h === r[BX]) this.xmsWin = null; this.memHandles.delete(r[BX]); }
        else if (h) { this.freeSeg(h.seg); this.memHandles.delete(r[BX]); }
        c.flags &= ~CF; return;
      }
      case 'CheckPublic': {
        let s = '', a = c.s[DS] * 16 + r[SI];
        while (this.mem[a]) s += String.fromCharCode(this.mem[a++]);
        const sym = this.symbols.get(s) || [...this.symbols.entries()].find(([k]) => k.toLowerCase() === s.toLowerCase())?.[1];
        if (!sym) { c.flags |= CF; return; }
        const p = KERN_SEG * 16 + 0x400;
        this.mem[p] = sym.off & 0xff; this.mem[p + 1] = sym.off >> 8; this.mem[p + 2] = sym.seg & 0xff; this.mem[p + 3] = sym.seg >> 8;
        // place pointer in writable RAM instead of ROM
        const ra = 0x700; this.mem.copyWithin(ra, p, p + 4);
        c.s[ES] = 0; r[DI] = ra; c.flags &= ~CF; return;
      }
      case 'GetFreeMem': r[AX] = 0xffff; r[DX] = 0x7; c.flags &= ~CF; return;
      case 'PrintF': case 'RedirectCharOutput': return;
      default: {
        const err = new Error(`game called ${name} (AX=${hex(r[AX])} BX=${hex(r[BX])}) from ${this.where()}`);
        err.gameError = true; throw err;
      }
    }
  }

  // Map 64 KB of an extended block at XMS_WINDOW:0, writing the previous view back first.
  mapXms(hid, base) {
    const W = XMS_WINDOW * 16, w = this.xmsWin;
    if (w && w.h === hid && w.base === base) return;
    if (w) { const o = this.memHandles.get(w.h); if (o) { const n = Math.min(0x10000, o.size - w.base); o.data.set(this.mem.subarray(W, W + n), w.base); } }
    const h = this.memHandles.get(hid);
    const n = Math.max(0, Math.min(0x10000, h.size - base));
    this.mem.fill(0, W, W + 0x10000);
    this.mem.set(h.data.subarray(base, base + n), W);
    this.xmsWin = { h: hid, base };
  }

  where() {
    const c = this.cpu;
    const sp = c.r[SP], ss = c.s[SS];
    const ret = [this.cpu.rd16(ss, sp), this.cpu.rd16(ss, sp + 2)];
    const m = this.mods.find(m => m.codeSeg === ret[1]);
    return `${m ? m.file : hex(ret[1])}:${hex(ret[0])}`;
  }

  allocParas(paras) {
    // first fit in conventional memory, then in the (otherwise unused) C000-EFFF area
    for (const [lo, hi] of [[this.heapSeg, 0xa000], [0xc000, 0xf000]]) {
      const blocks = this.mcb.filter(b => b.seg >= lo && b.seg < hi).sort((a, b) => a.seg - b.seg);
      let s = lo;
      for (const b of blocks) {
        if (b.seg - s >= paras) break;
        s = Math.max(s, b.seg + b.paras);
      }
      if (s + paras > hi) continue;
      this.mcb.push({ seg: s, paras });
      this.mem.fill(0, s * 16, (s + paras) * 16);
      return s;
    }
    return -1;
  }
  freeSeg(seg) { this.mcb = this.mcb.filter(b => b.seg !== seg); }

  stackFlags(c, f, on) { // modify FLAGS image that IRET will restore
    const a = c.s[SS] * 16 + ((c.r[SP] + 4) & 0xffff);
    let v = this.mem[a] | (this.mem[a + 1] << 8);
    v = on ? v | f : v & ~f;
    this.mem[a] = v & 0xff; this.mem[a + 1] = v >> 8;
  }

  interruptHLE(n, c) {
    const r = c.r, ah = r[AX] >> 8, al = r[AX] & 0xff;
    switch (n) {
      case 0x08: return;                 // BIOS timer tick
      case 0x09: return;                 // BIOS keyboard
      case 0x1c: return;
      case 0x10: return this.int10(c, ah, al);
      case 0x16: if (ah === 0x01 || ah === 0x11) this.stackFlags(c, ZF, true); else if (ah === 0x00 || ah === 0x10) r[AX] = 0; else if (ah === 0x02) r[AX] &= 0xff00; return;
      case 0x15: this.stackFlags(c, CF, true); r[AX] = (r[AX] & 0xff) | 0x8600; return;
      case 0x1a: { const ticks = Math.floor(this.t * 18.2065 / 1e6); r[CX] = ticks >>> 16; r[DX] = ticks & 0xffff; r[AX] &= 0xff00; return; }
      case 0x11: r[AX] = 0x0026; return;
      case 0x12: r[AX] = 640; return;
      case 0x21: return this.int21(c, ah, al);
      case 0x2f: r[AX] &= 0xff00; return;  // no XMS etc.
      case 0x33: return this.int33(c);
      case 0x25: case 0x26: {
        // absolute disk read/write: return a blank sector; DOS returns with RETF
        // and leaves the caller's FLAGS on the stack.
        if (n === 0x25) { const a = c.s[DS] * 16 + r[BX]; this.mem.fill(0, a, a + 512 * Math.max(1, r[CX] === 0xffff ? 1 : r[CX])); }
        c.ip = c.pop(); c.s[CS] = c.pop();
        c.flags &= ~CF; r[AX] = 0;
        return;
      }
      case 0x67: r[AX] = 0x8400; return;
      case 0x00: throw new Error(`divide error at ${this.where()}`);
    }
    this.log(`unhandled int ${hex(n)} AX=${hex(r[AX])}`);
  }

  int10(c, ah, al) {
    const r = c.r;
    switch (ah) {
      case 0x00: this.vga.setMode(al & 0x7f); this.mem[0x449] = al & 0x7f; if (al === 0x13) this.defaultPalette(); return;
      case 0x0f: r[AX] = (40 << 8) | this.mem[0x449]; r[BX] &= 0x00ff; return;
      case 0x10: {
        const v = this.vga;
        if (al === 0x12) { let a = c.s[ES] * 16 + r[DX]; for (let i = 0; i < r[CX]; i++) for (let k = 0; k < 3; k++) v.dac[((r[BX] + i) & 255) * 3 + k] = this.mem[a++] & 63; }
        else if (al === 0x10) { const i = r[BX] & 255; v.dac[i * 3] = r[DX] >> 8 & 63; v.dac[i * 3 + 1] = r[CX] >> 8 & 63; v.dac[i * 3 + 2] = r[CX] & 63; }
        else if (al === 0x17) { let a = c.s[ES] * 16 + r[DX]; for (let i = 0; i < r[CX]; i++) for (let k = 0; k < 3; k++) this.mem[a++] = v.dac[((r[BX] + i) & 255) * 3 + k]; }
        return;
      }
      case 0x1a: r[AX] = 0x001a; r[BX] = 0x0008; return;
      case 0x12: if ((r[BX] & 0xff) === 0x10) { r[BX] = 0x0003; r[CX] = 0x0009; } return;
      default: return;
    }
  }
  defaultPalette() { for (let i = 0; i < 256; i++) { this.vga.dac[i * 3] = this.vga.dac[i * 3 + 1] = this.vga.dac[i * 3 + 2] = (i & 63); } }

  int33(c) {
    const r = c.r, m = this.mouse;
    switch (r[AX]) {
      case 0x00: r[AX] = 0xffff; r[BX] = 2; return;
      case 0x01: case 0x02: return;
      case 0x03: r[BX] = m.buttons; r[CX] = m.x; r[DX] = m.y; return;
      case 0x04: m.x = clamp(r[CX], m.minX, m.maxX); m.y = clamp(r[DX], m.minY, m.maxY); return;
      case 0x07: m.minX = r[CX]; m.maxX = r[DX]; m.x = clamp(m.x, m.minX, m.maxX); return;
      case 0x08: m.minY = r[CX]; m.maxY = r[DX]; m.y = clamp(m.y, m.minY, m.maxY); return;
      case 0x0b: r[CX] = m.mx & 0xffff; r[DX] = m.my & 0xffff; m.mx = m.my = 0; return;
      case 0x0c: m.handler = { seg: c.s[ES], off: r[DX] }; m.mask = r[CX]; return;
      case 0x0f: case 0x1a: case 0x1d: return;
      case 0x14: { const old = m.handler; m.handler = { seg: c.s[ES], off: r[DX] }; m.mask = r[CX]; c.s[ES] = old ? old.seg : 0; r[DX] = old ? old.off : 0; r[CX] = 0; return; }
      case 0x24: r[BX] = 0x0626; r[CX] = 0x0400; return;
      default: this.log(`int33 ${hex(r[AX])}`); return;
    }
  }

  int21(c, ah, al) {
    const r = c.r;
    const str = (seg, off) => { let s = '', a = seg * 16 + off; while (this.mem[a]) s += String.fromCharCode(this.mem[a++]); return s; };
    const ok = () => this.stackFlags(c, CF, false);
    const fail = code => { r[AX] = code; this.stackFlags(c, CF, true); };
    switch (ah) {
      case 0x02: case 0x09: case 0x06: return;
      case 0x19: r[AX] = (r[AX] & 0xff00) | 2; return;   // C:
      case 0x0e: r[AX] = (r[AX] & 0xff00) | 26; return;
      case 0x1a: this.dta = { seg: c.s[DS], off: r[DX] }; return;
      case 0x2f: c.s[ES] = this.dta?.seg ?? 0; r[BX] = this.dta?.off ?? 0x80; return;
      case 0x25: { const a = al * 4; this.mem[a] = r[DX] & 0xff; this.mem[a + 1] = r[DX] >> 8; this.mem[a + 2] = c.s[DS] & 0xff; this.mem[a + 3] = c.s[DS] >> 8; return; }
      case 0x35: { const a = al * 4; r[BX] = this.mem[a] | (this.mem[a + 1] << 8); c.s[ES] = this.mem[a + 2] | (this.mem[a + 3] << 8); return; }
      case 0x2a: r[CX] = 1993; r[DX] = 0x0601; r[AX] = (r[AX] & 0xff00) | 2; return;
      case 0x2c: { const s = Math.floor(this.t / 1e6); r[CX] = (12 << 8) | (Math.floor(s / 60) % 60); r[DX] = ((s % 60) << 8) | (Math.floor(this.t / 1e4) % 100); return; }
      case 0x30: r[AX] = 0x0005; r[BX] = 0; r[CX] = 0; return;
      case 0x3b: ok(); return;
      case 0x47: this.mem[c.s[DS] * 16 + r[SI]] = 0; ok(); return;
      case 0x3c: case 0x5b: { // create
        const name = normPath(str(c.s[DS], r[DX]));
        const f = new Uint8Array(0);
        this.setFile(name, f);
        const h = this.nextHandle++;
        this.handles.set(h, { name, pos: 0, write: true });
        r[AX] = h; ok(); return;
      }
      case 0x3d: { // open
        const name = normPath(str(c.s[DS], r[DX]));
        if (!this.hasFile(name)) { this.log(`open missing "${name}" from ${this.where()}`); fail(2); return; }
        const h = this.nextHandle++;
        this.handles.set(h, { name, pos: 0, write: (al & 3) !== 0 });
        this.openLog?.push(name);
        r[AX] = h; ok(); return;
      }
      case 0x3e: this.handles.delete(r[BX]); ok(); return;
      case 0x3f: { // read
        const h = this.handles.get(r[BX]); if (!h) { fail(6); return; }
        const f = this.getFile(h.name);
        const n = Math.max(0, Math.min(r[CX], f.length - h.pos));
        const dst = c.s[DS] * 16 + r[DX];
        for (let i = 0; i < n; i++) this.memWrite(dst + i, f[h.pos + i]);
        h.pos += n; r[AX] = n; ok(); return;
      }
      case 0x40: { // write
        if (r[BX] <= 4) { r[AX] = r[CX]; ok(); return; }
        const h = this.handles.get(r[BX]); if (!h) { fail(6); return; }
        let f = this.getFile(h.name);
        const end = h.pos + r[CX];
        if (end > f.length) { const g = new Uint8Array(end); g.set(f); f = g; }
        const src = c.s[DS] * 16 + r[DX];
        for (let i = 0; i < r[CX]; i++) f[h.pos + i] = this.mem[src + i];
        this.setFile(h.name, f);
        h.pos = end; r[AX] = r[CX]; ok(); return;
      }
      case 0x42: { // seek
        const h = this.handles.get(r[BX]); if (!h) { fail(6); return; }
        const f = this.getFile(h.name);
        let off = (r[CX] << 16 | r[DX]) >> 0;
        const base = al === 0 ? 0 : al === 1 ? h.pos : f.length;
        h.pos = Math.max(0, base + off);
        r[DX] = h.pos >>> 16; r[AX] = h.pos & 0xffff; ok(); return;
      }
      case 0x44: r[DX] = 0; ok(); return;
      case 0x48: { const s = this.allocParas(r[BX]); if (s < 0) { r[BX] = Math.max(0, 0xa000 - this.heapSeg - 1); fail(8); return; } r[AX] = s; ok(); return; }
      case 0x49: this.freeSeg(c.s[ES]); ok(); return;
      case 0x4a: { const b = this.mcb.find(b => b.seg === c.s[ES]); if (b) b.paras = r[BX]; ok(); return; }
      case 0x4c: throw new Error('game exited (int 21h/4Ch)');
      case 0x4e: case 0x4f: fail(18); return;
      case 0x41: ok(); return;
    }
    this.log(`unhandled int21 AH=${hex(ah)}`);
  }

  memWrite(a, v) {
    if (a >= 0xa0000 && a < 0xb0000) this.vga.write(a - 0xa0000, v); else this.mem[a] = v;
  }
  hasFile(k) { return this.files instanceof Map ? this.files.has(k) : k in this.files; }
  getFile(k) { return this.files instanceof Map ? this.files.get(k) : this.files[k]; }
  setFile(k, v) { if (this.files instanceof Map) this.files.set(k, v); else this.files[k] = v; }

  // ---------------------------------------------------------------- input
  // Deliver a mouse event to the game's int 33h handler (like the driver would).
  mouseEvent(x, y, buttons) {
    const m = this.mouse;
    const nx = clamp(x, m.minX, m.maxX), ny = clamp(y, m.minY, m.maxY);
    let ev = 0;
    if (nx !== m.x || ny !== m.y) ev |= 1;
    const ch = buttons ^ m.buttons;
    if (ch & 1) ev |= buttons & 1 ? 2 : 4;
    if (ch & 2) ev |= buttons & 2 ? 8 : 16;
    m.mx += nx - m.x; m.my += ny - m.y;
    m.x = nx; m.y = ny; m.buttons = buttons;
    if (ev && m.handler && (m.mask & ev)) {
      this.callFar(m.handler.seg, m.handler.off, { ax: ev, bx: buttons, cx: nx, dx: ny, si: 0, di: 0 }, 1e6);
    }
  }
  keyEvent(scan, down) {
    this.kbd.port60 = down ? scan : scan | 0x80;
    const c = this.cpu;
    const vec = { off: this.mem[0x24] | (this.mem[0x25] << 8), seg: this.mem[0x26] | (this.mem[0x27] << 8) };
    if (vec.seg === ROM_SEG) return;
    // run the game's keyboard ISR now
    const saved = c.save();
    c.push(c.flags); c.push(this.retTrap.seg); c.push(this.retTrap.off);
    c.s[CS] = vec.seg; c.ip = vec.off; c.flags &= ~IF;
    this.runUntil(() => this.returned, 1e6);
    this.returned = false;
    c.load(saved);
  }

  // ---------------------------------------------------------------- snapshots
  // RAM regions that hold game state: conventional memory and the C000-EFFF heap.
  static REGIONS = [[0, 0xa0000], [0xb0000, 0xf0000]];
  snapshot() {
    // extended-memory blocks live outside this.mem: flush the mapped window, then copy them
    const w = this.xmsWin;
    if (w) { const o = this.memHandles.get(w.h), W = XMS_WINDOW * 16; if (o) { const n = Math.min(0x10000, o.size - w.base); o.data.set(this.mem.subarray(W, W + n), w.base); } }
    const xms = [...this.memHandles].filter(([, v]) => v.xms).map(([k, v]) => [k, v.data.slice()]);
    return {
      xms,
      mem: Machine.REGIONS.map(([a, b]) => this.mem.slice(a, b)), cpu: this.cpu.save(), vga: this.vga.save(), t: this.t,
      pit: { ...this.pit }, nextIrq0: this.nextIrq0, picMask: this.picMask, kbd: { ...this.kbd, queue: [] },
      mouse: { ...this.mouse }, handles: [...this.handles].map(([k, v]) => [k, { ...v }]), nextHandle: this.nextHandle,
      mcb: this.mcb.map(b => ({ ...b })), memHandles: [...this.memHandles].map(([k, v]) => [k, { ...v }]), nextMemHandle: this.nextMemHandle,
      sound: this.sound.save(), pit2: { ...this.pit2 }, port61: this.port61, xmsWin: this.xmsWin && { ...this.xmsWin },
    };
  }
  restore(s) {
    Machine.REGIONS.forEach(([a], i) => this.mem.set(s.mem[i], a));
    this.cpu.load(s.cpu); this.vga.load(s.vga); this.t = s.t;
    this.pit = { ...s.pit }; this.nextIrq0 = s.nextIrq0; this.picMask = s.picMask; this.kbd = { ...s.kbd, queue: [] };
    this.mouse = { ...s.mouse }; this.handles = new Map(s.handles.map(([k, v]) => [k, { ...v }])); this.nextHandle = s.nextHandle;
    this.mcb = s.mcb.map(b => ({ ...b })); this.memHandles = new Map(s.memHandles.map(([k, v]) => [k, { ...v }])); this.nextMemHandle = s.nextMemHandle;
    for (const [k, d] of s.xms || []) { const h = this.memHandles.get(k); if (h) h.data = d.slice(); }
    this.sound.load(s.sound); this.pit2 = { ...s.pit2 }; this.port61 = s.port61; this.xmsWin = s.xmsWin && { ...s.xmsWin };
    this.returned = false;
  }
}

// Compact snapshots: keep only the 1 KB pages that differ from a base snapshot.
const PAGE = 1024;
function diffBytes(cur, base) {
  const pages = [];
  for (let o = 0; o < cur.length; o += PAGE) {
    const e = Math.min(o + PAGE, cur.length);
    for (let i = o; i < e; i++) if (cur[i] !== base[i]) { pages.push([o, cur.slice(o, e)]); break; }
  }
  return pages;
}
function patchBytes(base, pages) { const out = base.slice(); for (const [o, d] of pages) out.set(d, o); return out; }
function baseXms(base, k) { return base.xms?.find(e => e[0] === k)?.[1]; }
export function compactSnapshot(s, base) {
  const xms = (s.xms || []).map(([k, d]) => { const b = baseXms(base, k); return b && b.length === d.length ? [k, diffBytes(d, b), true] : [k, d, false]; });
  return { ...s, xms, mem: s.mem.map((r, i) => diffBytes(r, base.mem[i])), vga: { ...s.vga, planes: s.vga.planes.map((p, i) => diffBytes(p, base.vga.planes[i])) }, compact: true };
}
export function expandSnapshot(c, base) {
  if (!c.compact) return c;
  const xms = (c.xms || []).map(([k, d, diffed]) => [k, diffed ? patchBytes(baseXms(base, k), d) : d]);
  return { ...c, xms, mem: c.mem.map((pages, i) => patchBytes(base.mem[i], pages)), vga: { ...c.vga, planes: c.vga.planes.map((pages, i) => patchBytes(base.vga.planes[i], pages)) }, compact: false };
}

export function normPath(p) {
  return p.replace(/\\/g, '/').replace(/^[a-z]:/i, '').replace(/^\.?\/+/, '').toUpperCase();
}
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
export function hex(v) { return (v >>> 0).toString(16).padStart(4, '0'); }
function setReg(c, k, v) {
  const R = { ax: AX, cx: CX, dx: DX, bx: BX, sp: SP, bp: BP, si: SI, di: DI };
  const S = { es: ES, cs: CS, ss: SS, ds: DS };
  if (k in R) c.r[R[k]] = v; else if (k in S) c.s[S[k]] = v; else if (k === 'flags') c.flags = v;
}
