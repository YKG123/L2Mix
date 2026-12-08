// 8086/80186 real-mode CPU interpreter (enough of a 286 for Lemmings 2).
// Deterministic: no timing, interrupts are delivered only when the host asks.

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) { let b = i, p = 1; while (b) { p ^= b & 1; b >>= 1; } PARITY[i] = p; }

export const CF = 0x1, PF = 0x4, AF = 0x10, ZF = 0x40, SF = 0x80, TF = 0x100, IF = 0x200, DF = 0x400, OF = 0x800;
export const AX = 0, CX = 1, DX = 2, BX = 3, SP = 4, BP = 5, SI = 6, DI = 7;
export const ES = 0, CS = 1, SS = 2, DS = 3;

export class CPU {
  constructor(bus) {
    // bus: { mem: Uint8Array (>= 1MB+64K), readHook(addr) / writeHook(addr, v) for 0xA0000-0xAFFFF,
    //        portIn(port, size), portOut(port, val, size), hle(id, cpu) }
    this.bus = bus;
    this.mem = bus.mem;
    this.r = new Uint16Array(8);
    this.s = new Uint16Array(4);
    this.ip = 0;
    this.flags = 0x0002;
    this.halted = false;
    this.cycles = 0;
    this.trapHLE = 0xf1; // opcode used for host calls: F1 lo hi
  }

  // ---------- state ----------
  save() { return { r: Array.from(this.r), s: Array.from(this.s), ip: this.ip, flags: this.flags, halted: this.halted }; }
  load(st) { this.r.set(st.r); this.s.set(st.s); this.ip = st.ip; this.flags = st.flags; this.halted = st.halted; }

  // ---------- memory ----------
  lin(seg, off) { return ((seg << 4) + off) & 0xfffff; }
  rd8(seg, off) {
    const a = ((seg << 4) + (off & 0xffff)) & 0xfffff;
    if (a >= 0xa0000 && a < 0xb0000) return this.bus.vgaRead(a - 0xa0000);
    return this.mem[a];
  }
  wr8(seg, off, v) {
    const a = ((seg << 4) + (off & 0xffff)) & 0xfffff;
    if (a >= 0xa0000 && a < 0xc0000) { if (a < 0xb0000) this.bus.vgaWrite(a - 0xa0000, v & 0xff); else this.mem[a] = v; return; }
    if (a >= 0xf0000) return; // ROM
    this.mem[a] = v;
  }
  rd16(seg, off) { return this.rd8(seg, off) | (this.rd8(seg, (off + 1) & 0xffff) << 8); }
  wr16(seg, off, v) { this.wr8(seg, off, v & 0xff); this.wr8(seg, (off + 1) & 0xffff, (v >> 8) & 0xff); }

  fetch8() { const v = this.rd8(this.s[CS], this.ip); this.ip = (this.ip + 1) & 0xffff; return v; }
  fetch16() { const v = this.rd16(this.s[CS], this.ip); this.ip = (this.ip + 2) & 0xffff; return v; }
  fetchS8() { const v = this.fetch8(); return v & 0x80 ? v - 256 : v; }

  push(v) { this.r[SP] -= 2; this.wr16(this.s[SS], this.r[SP], v); }
  pop() { const v = this.rd16(this.s[SS], this.r[SP]); this.r[SP] += 2; return v; }

  // 8-bit registers: 0..3 = AL CL DL BL, 4..7 = AH CH DH BH
  g8(i) { return i < 4 ? this.r[i] & 0xff : this.r[i - 4] >> 8; }
  s8(i, v) { if (i < 4) this.r[i] = (this.r[i] & 0xff00) | (v & 0xff); else this.r[i - 4] = (this.r[i - 4] & 0xff) | ((v & 0xff) << 8); }

  // ---------- modrm ----------
  modrm() {
    const b = this.fetch8();
    this.mod = b >> 6; this.reg = (b >> 3) & 7; this.rmi = b & 7;
    if (this.mod === 3) return;
    let off, seg = DS;
    const r = this.r;
    switch (this.rmi) {
      case 0: off = r[BX] + r[SI]; break;
      case 1: off = r[BX] + r[DI]; break;
      case 2: off = r[BP] + r[SI]; seg = SS; break;
      case 3: off = r[BP] + r[DI]; seg = SS; break;
      case 4: off = r[SI]; break;
      case 5: off = r[DI]; break;
      case 6: if (this.mod === 0) { off = this.fetch16(); } else { off = r[BP]; seg = SS; } break;
      case 7: off = r[BX]; break;
    }
    if (this.mod === 1) off += this.fetchS8();
    else if (this.mod === 2) off += this.fetch16();
    this.eaOff = off & 0xffff;
    this.eaSeg = this.s[this.seg >= 0 ? this.seg : seg];
  }
  rmR8() { return this.mod === 3 ? this.g8(this.rmi) : this.rd8(this.eaSeg, this.eaOff); }
  rmW8(v) { if (this.mod === 3) this.s8(this.rmi, v); else this.wr8(this.eaSeg, this.eaOff, v); }
  rmR16() { return this.mod === 3 ? this.r[this.rmi] : this.rd16(this.eaSeg, this.eaOff); }
  rmW16(v) { if (this.mod === 3) this.r[this.rmi] = v; else this.wr16(this.eaSeg, this.eaOff, v); }
  rmR(w) { return w ? this.rmR16() : this.rmR8(); }
  rmW(w, v) { if (w) this.rmW16(v); else this.rmW8(v); }
  regR(w) { return w ? this.r[this.reg] : this.g8(this.reg); }
  regW(w, v) { if (w) this.r[this.reg] = v & 0xffff; else this.s8(this.reg, v); }

  // ---------- flags ----------
  setF(f, on) { if (on) this.flags |= f; else this.flags &= ~f; }
  getF(f) { return (this.flags & f) !== 0; }
  szp(v, w) {
    const m = w ? 0xffff : 0xff;
    v &= m;
    let f = this.flags & ~(ZF | SF | PF);
    if (v === 0) f |= ZF;
    if (v & (w ? 0x8000 : 0x80)) f |= SF;
    if (PARITY[v & 0xff]) f |= PF;
    this.flags = f;
  }
  alu(op, a, b, w) {
    const m = w ? 0xffff : 0xff, sb = w ? 0x8000 : 0x80;
    let res, c;
    switch (op) {
      case 0: case 2: { // add / adc
        c = op === 2 && (this.flags & CF) ? 1 : 0;
        res = a + b + c;
        this.setF(CF, res > m);
        this.setF(AF, ((a ^ b ^ res) & 0x10) !== 0);
        this.setF(OF, ((a ^ res) & (b ^ res) & sb) !== 0);
        break;
      }
      case 3: case 5: case 7: { // sbb / sub / cmp
        c = op === 3 && (this.flags & CF) ? 1 : 0;
        res = a - b - c;
        this.setF(CF, res < 0);
        this.setF(AF, ((a ^ b ^ res) & 0x10) !== 0);
        this.setF(OF, ((a ^ b) & (a ^ res) & sb) !== 0);
        break;
      }
      case 1: res = a | b; this.flags &= ~(CF | OF | AF); break;
      case 4: res = a & b; this.flags &= ~(CF | OF | AF); break;
      case 6: res = a ^ b; this.flags &= ~(CF | OF | AF); break;
    }
    res &= m;
    this.szp(res, w);
    return res;
  }
  inc(v, w) { const cf = this.flags & CF; const r = this.alu(0, v, 1, w); this.flags = (this.flags & ~CF) | cf; return r; }
  dec(v, w) { const cf = this.flags & CF; const r = this.alu(5, v, 1, w); this.flags = (this.flags & ~CF) | cf; return r; }

  shift(op, v, cnt, w) {
    const bits = w ? 16 : 8, m = w ? 0xffff : 0xff, sb = w ? 0x8000 : 0x80;
    cnt &= 0x1f;
    if (cnt === 0) return v;
    let cf = (this.flags & CF) ? 1 : 0, r = v;
    switch (op) {
      case 0: // rol
        for (let i = 0; i < cnt; i++) { cf = (r & sb) ? 1 : 0; r = ((r << 1) | cf) & m; }
        this.setF(CF, cf); this.setF(OF, ((r & sb) ? 1 : 0) !== cf);
        return r;
      case 1: // ror
        for (let i = 0; i < cnt; i++) { cf = r & 1; r = (r >> 1) | (cf ? sb : 0); }
        this.setF(CF, cf); this.setF(OF, (((r << 1) ^ r) & sb) !== 0);
        return r;
      case 2: // rcl
        for (let i = 0; i < cnt; i++) { const nc = (r & sb) ? 1 : 0; r = ((r << 1) | cf) & m; cf = nc; }
        this.setF(CF, cf); this.setF(OF, ((r & sb) ? 1 : 0) !== cf);
        return r;
      case 3: // rcr
        for (let i = 0; i < cnt; i++) { const nc = r & 1; r = (r >> 1) | (cf ? sb : 0); cf = nc; }
        this.setF(CF, cf); this.setF(OF, (((r << 1) ^ r) & sb) !== 0);
        return r;
      case 4: case 6: // shl / sal
        if (cnt > bits) { r = 0; cf = 0; }
        else { cf = (v >> (bits - cnt)) & 1; r = (v << cnt) & m; }
        this.setF(CF, cf); this.setF(OF, ((r & sb) ? 1 : 0) !== cf);
        this.szp(r, w); return r;
      case 5: // shr
        if (cnt > bits) { r = 0; cf = 0; }
        else { cf = (v >> (cnt - 1)) & 1; r = v >> cnt; }
        this.setF(CF, cf); this.setF(OF, cnt === 1 && (v & sb) !== 0);
        this.szp(r, w); return r;
      case 7: { // sar
        const sv = v & sb ? v - (m + 1) : v;
        const c = Math.min(cnt, bits);
        cf = (sv >> (c - 1)) & 1; r = (sv >> c) & m;
        this.setF(CF, cf); this.setF(OF, false);
        this.szp(r, w); return r;
      }
    }
    return r;
  }

  // ---------- interrupts ----------
  interrupt(n) {
    this.push(this.flags);
    this.push(this.s[CS]);
    this.push(this.ip);
    this.flags &= ~(IF | TF);
    this.ip = this.mem[n * 4] | (this.mem[n * 4 + 1] << 8);
    this.s[CS] = this.mem[n * 4 + 2] | (this.mem[n * 4 + 3] << 8);
  }

  cond(c) {
    const f = this.flags;
    switch (c) {
      case 0: return (f & OF) !== 0;
      case 1: return (f & OF) === 0;
      case 2: return (f & CF) !== 0;
      case 3: return (f & CF) === 0;
      case 4: return (f & ZF) !== 0;
      case 5: return (f & ZF) === 0;
      case 6: return (f & (CF | ZF)) !== 0;
      case 7: return (f & (CF | ZF)) === 0;
      case 8: return (f & SF) !== 0;
      case 9: return (f & SF) === 0;
      case 10: return (f & PF) !== 0;
      case 11: return (f & PF) === 0;
      case 12: return ((f & SF) !== 0) !== ((f & OF) !== 0);
      case 13: return ((f & SF) !== 0) === ((f & OF) !== 0);
      case 14: return (f & ZF) !== 0 || (((f & SF) !== 0) !== ((f & OF) !== 0));
      case 15: return (f & ZF) === 0 && (((f & SF) !== 0) === ((f & OF) !== 0));
    }
  }

  divErr() { this.ip = this.opIP; this.interrupt(0); }

  // ---------- string ops ----------
  strOp(op) {
    const w = op & 1, d = (this.flags & DF) ? -(w + 1) : (w + 1);
    const srcSeg = this.s[this.seg >= 0 ? this.seg : DS];
    const rep = this.rep;
    const r = this.r;
    const base = op & 0xfe;
    if (rep && r[CX] === 0) return;
    for (;;) {
      switch (base) {
        case 0xa4: // movs
          if (w) this.wr16(this.s[ES], r[DI], this.rd16(srcSeg, r[SI])); else this.wr8(this.s[ES], r[DI], this.rd8(srcSeg, r[SI]));
          r[SI] += d; r[DI] += d; break;
        case 0xa6: { // cmps
          const a = w ? this.rd16(srcSeg, r[SI]) : this.rd8(srcSeg, r[SI]);
          const b = w ? this.rd16(this.s[ES], r[DI]) : this.rd8(this.s[ES], r[DI]);
          this.alu(7, a, b, w); r[SI] += d; r[DI] += d; break;
        }
        case 0xaa: // stos
          if (w) this.wr16(this.s[ES], r[DI], r[AX]); else this.wr8(this.s[ES], r[DI], r[AX] & 0xff);
          r[DI] += d; break;
        case 0xac: // lods
          if (w) r[AX] = this.rd16(srcSeg, r[SI]); else this.s8(0, this.rd8(srcSeg, r[SI]));
          r[SI] += d; break;
        case 0xae: { // scas
          const b = w ? this.rd16(this.s[ES], r[DI]) : this.rd8(this.s[ES], r[DI]);
          this.alu(7, w ? r[AX] : r[AX] & 0xff, b, w); r[DI] += d; break;
        }
        case 0x6c: { // ins
          const v = this.bus.portIn(r[DX], w ? 2 : 1);
          if (w) this.wr16(this.s[ES], r[DI], v); else this.wr8(this.s[ES], r[DI], v);
          r[DI] += d; break;
        }
        case 0x6e: // outs
          this.bus.portOut(r[DX], w ? this.rd16(srcSeg, r[SI]) : this.rd8(srcSeg, r[SI]), w ? 2 : 1);
          r[SI] += d; break;
      }
      if (!rep) return;
      r[CX]--;
      if (r[CX] === 0) return;
      if (base === 0xa6 || base === 0xae) {
        const z = (this.flags & ZF) !== 0;
        if (rep === 0xf3 && !z) return;
        if (rep === 0xf2 && z) return;
      }
    }
  }

  // ---------- main ----------
  // Runs until `stop()` returns true (checked before each instruction) or the budget runs out.
  run(budget, stop) {
    for (let n = 0; n < budget; n++) {
      if (stop && stop(this)) return n;
      if (this.halted) return n;
      this.step();
    }
    return budget;
  }

  step() {
    this.seg = -1; this.rep = 0;
    this.irqShadow = false;      // set after loading SS: no interrupt before the next instruction
    this.opIP = this.ip;
    let op;
    for (;;) {
      op = this.fetch8();
      if (op === 0x26) this.seg = ES; else if (op === 0x2e) this.seg = CS;
      else if (op === 0x36) this.seg = SS; else if (op === 0x3e) this.seg = DS;
      else if (op === 0xf2 || op === 0xf3) this.rep = op;
      else if (op === 0xf0) { /* lock */ }
      else break;
    }
    this.cycles++;
    const r = this.r, s = this.s;
    if (op < 0x40 && (op & 7) < 6) {
      // ALU group 00-3D
      const alu = op >> 3, w = op & 1;
      switch (op & 7) {
        case 0: case 1: { this.modrm(); const res = this.alu(alu, this.rmR(w), this.regR(w), w); if (alu !== 7) this.rmW(w, res); return; }
        case 2: case 3: { this.modrm(); const res = this.alu(alu, this.regR(w), this.rmR(w), w); if (alu !== 7) this.regW(w, res); return; }
        case 4: { const res = this.alu(alu, r[AX] & 0xff, this.fetch8(), 0); if (alu !== 7) this.s8(0, res); return; }
        case 5: { const res = this.alu(alu, r[AX], this.fetch16(), 1); if (alu !== 7) r[AX] = res; return; }
      }
    }
    switch (op) {
      case 0x06: this.push(s[ES]); return;
      case 0x07: s[ES] = this.pop(); return;
      case 0x0e: this.push(s[CS]); return;
      case 0x16: this.push(s[SS]); return;
      case 0x17: s[SS] = this.pop(); this.irqShadow = true; return;
      case 0x1e: this.push(s[DS]); return;
      case 0x1f: s[DS] = this.pop(); return;
      case 0x27: { // daa
        let al = r[AX] & 0xff; const oc = this.flags & CF; const oal = al;
        if ((al & 0xf) > 9 || (this.flags & AF)) { al += 6; this.flags |= AF; } else this.flags &= ~AF;
        if (oal > 0x99 || oc) { al += 0x60; this.flags |= CF; } else this.flags &= ~CF;
        this.s8(0, al); this.szp(al & 0xff, 0); return;
      }
      case 0x2f: { // das
        let al = r[AX] & 0xff; const oc = this.flags & CF; const oal = al;
        if ((al & 0xf) > 9 || (this.flags & AF)) { al -= 6; this.flags |= AF; } else this.flags &= ~AF;
        if (oal > 0x99 || oc) { al -= 0x60; this.flags |= CF; } else this.flags &= ~CF;
        this.s8(0, al); this.szp(al & 0xff, 0); return;
      }
      case 0x37: { // aaa
        if ((r[AX] & 0xf) > 9 || (this.flags & AF)) { r[AX] = (r[AX] + 0x106) & 0xffff; this.flags |= AF | CF; }
        else this.flags &= ~(AF | CF);
        r[AX] &= 0xff0f; return;
      }
      case 0x3f: { // aas
        if ((r[AX] & 0xf) > 9 || (this.flags & AF)) { r[AX] = (r[AX] - 6) & 0xffff; r[AX] = (r[AX] & 0xff) | (((r[AX] >> 8) - 1 & 0xff) << 8); this.flags |= AF | CF; }
        else this.flags &= ~(AF | CF);
        r[AX] &= 0xff0f; return;
      }
    }
    if (op >= 0x40 && op <= 0x47) { r[op & 7] = this.inc(r[op & 7], 1); return; }
    if (op >= 0x48 && op <= 0x4f) { r[op & 7] = this.dec(r[op & 7], 1); return; }
    if (op >= 0x50 && op <= 0x57) { const v = op === 0x54 ? r[SP] - 2 & 0xffff : r[op & 7]; this.push(op === 0x54 ? r[SP] : v); if (op === 0x54) this.wr16(s[SS], r[SP], r[SP] + 2 & 0xffff); return; }
    if (op >= 0x58 && op <= 0x5f) { r[op & 7] = this.pop(); return; }
    if (op >= 0x70 && op <= 0x7f) { const d = this.fetchS8(); if (this.cond(op & 15)) this.ip = (this.ip + d) & 0xffff; return; }
    if (op >= 0x91 && op <= 0x97) { const t = r[AX]; r[AX] = r[op & 7]; r[op & 7] = t; return; }
    if (op >= 0xb0 && op <= 0xb7) { this.s8(op & 7, this.fetch8()); return; }
    if (op >= 0xb8 && op <= 0xbf) { r[op & 7] = this.fetch16(); return; }

    switch (op) {
      case 0x60: { const sp = r[SP]; this.push(r[AX]); this.push(r[CX]); this.push(r[DX]); this.push(r[BX]); this.push(sp); this.push(r[BP]); this.push(r[SI]); this.push(r[DI]); return; }
      case 0x61: { r[DI] = this.pop(); r[SI] = this.pop(); r[BP] = this.pop(); this.pop(); r[BX] = this.pop(); r[DX] = this.pop(); r[CX] = this.pop(); r[AX] = this.pop(); return; }
      case 0x62: { this.modrm(); return; } // bound: assume in range
      case 0x68: this.push(this.fetch16()); return;
      case 0x6a: this.push(this.fetchS8() & 0xffff); return;
      case 0x69: case 0x6b: {
        this.modrm();
        const a = this.rmR16(); const sa = a & 0x8000 ? a - 0x10000 : a;
        const b = op === 0x69 ? this.fetch16() : this.fetchS8();
        const sbv = op === 0x69 && (b & 0x8000) ? b - 0x10000 : b;
        const res = sa * sbv;
        r[this.reg] = res & 0xffff;
        const fits = res >= -32768 && res <= 32767;
        this.setF(CF, !fits); this.setF(OF, !fits);
        return;
      }
      case 0x6c: case 0x6d: case 0x6e: case 0x6f: this.strOp(op); return;
      case 0x80: case 0x81: case 0x82: case 0x83: {
        this.modrm();
        const w = op & 1;
        const a = this.rmR(w);
        let b = op === 0x81 ? this.fetch16() : this.fetch8();
        if (op === 0x83 && (b & 0x80)) b |= 0xff00;
        const res = this.alu(this.reg, a, b, w);
        if (this.reg !== 7) this.rmW(w, res);
        return;
      }
      case 0x84: case 0x85: { const w = op & 1; this.modrm(); this.alu(4, this.rmR(w), this.regR(w), w); return; }
      case 0x86: case 0x87: { const w = op & 1; this.modrm(); const a = this.rmR(w), b = this.regR(w); this.rmW(w, b); this.regW(w, a); return; }
      case 0x88: case 0x89: { const w = op & 1; this.modrm(); this.rmW(w, this.regR(w)); return; }
      case 0x8a: case 0x8b: { const w = op & 1; this.modrm(); this.regW(w, this.rmR(w)); return; }
      case 0x8c: this.modrm(); this.rmW16(s[this.reg & 3]); return;
      case 0x8d: this.modrm(); r[this.reg] = this.eaOff; return;
      case 0x8e: this.modrm(); s[this.reg & 3] = this.rmR16(); if ((this.reg & 3) === SS) this.irqShadow = true; return;
      case 0x8f: this.modrm(); { const v = this.pop(); this.rmW16(v); } return;
      case 0x90: return;
      case 0x98: r[AX] = (r[AX] & 0x80) ? (r[AX] | 0xff00) : (r[AX] & 0xff); return;
      case 0x99: r[DX] = (r[AX] & 0x8000) ? 0xffff : 0; return;
      case 0x9a: { const o = this.fetch16(), sg = this.fetch16(); this.push(s[CS]); this.push(this.ip); s[CS] = sg; this.ip = o; return; }
      case 0x9b: return;
      case 0x9c: this.push((this.flags & 0x0fd5) | 0x0002); return;
      case 0x9d: this.flags = (this.pop() & 0x0fd5) | 0x0002; return;
      case 0x9e: this.flags = (this.flags & 0xff00) | ((r[AX] >> 8) & 0xd5) | 2; return;
      case 0x9f: this.s8(4, (this.flags & 0xd5) | 2); return;
      case 0xa0: this.s8(0, this.rd8(s[this.seg >= 0 ? this.seg : DS], this.fetch16())); return;
      case 0xa1: r[AX] = this.rd16(s[this.seg >= 0 ? this.seg : DS], this.fetch16()); return;
      case 0xa2: this.wr8(s[this.seg >= 0 ? this.seg : DS], this.fetch16(), r[AX] & 0xff); return;
      case 0xa3: this.wr16(s[this.seg >= 0 ? this.seg : DS], this.fetch16(), r[AX]); return;
      case 0xa4: case 0xa5: case 0xa6: case 0xa7: case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf: this.strOp(op); return;
      case 0xa8: this.alu(4, r[AX] & 0xff, this.fetch8(), 0); return;
      case 0xa9: this.alu(4, r[AX], this.fetch16(), 1); return;
      case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3: {
        const w = op & 1; this.modrm();
        const v = this.rmR(w);
        const cnt = op <= 0xc1 ? this.fetch8() : op <= 0xd1 ? 1 : r[CX] & 0xff;
        this.rmW(w, this.shift(this.reg, v, cnt, w));
        return;
      }
      case 0xc2: { const n = this.fetch16(); this.ip = this.pop(); r[SP] += n; return; }
      case 0xc3: this.ip = this.pop(); return;
      case 0xc4: case 0xc5: { this.modrm(); r[this.reg] = this.rd16(this.eaSeg, this.eaOff); s[op === 0xc4 ? ES : DS] = this.rd16(this.eaSeg, this.eaOff + 2 & 0xffff); return; }
      case 0xc6: case 0xc7: { const w = op & 1; this.modrm(); this.rmW(w, w ? this.fetch16() : this.fetch8()); return; }
      case 0xc8: { // enter
        const size = this.fetch16(), lvl = this.fetch8() & 31;
        this.push(r[BP]); const fp = r[SP];
        for (let i = 1; i < lvl; i++) { r[BP] -= 2; this.push(this.rd16(s[SS], r[BP])); }
        if (lvl) this.push(fp);
        r[BP] = fp; r[SP] -= size; return;
      }
      case 0xc9: r[SP] = r[BP]; r[BP] = this.pop(); return;
      case 0xca: { const n = this.fetch16(); this.ip = this.pop(); s[CS] = this.pop(); r[SP] += n; return; }
      case 0xcb: this.ip = this.pop(); s[CS] = this.pop(); return;
      case 0xcc: this.interrupt(3); return;
      case 0xcd: this.interrupt(this.fetch8()); return;
      case 0xce: if (this.flags & OF) this.interrupt(4); return;
      case 0xcf: this.ip = this.pop(); s[CS] = this.pop(); this.flags = (this.pop() & 0x0fd5) | 2; return;
      case 0xd4: { const b = this.fetch8(); if (!b) { this.divErr(); return; } const al = r[AX] & 0xff; r[AX] = ((Math.floor(al / b) & 0xff) << 8) | (al % b); this.szp(r[AX] & 0xff, 0); return; }
      case 0xd5: { const b = this.fetch8(); const v = ((r[AX] & 0xff) + (r[AX] >> 8) * b) & 0xff; r[AX] = v; this.szp(v, 0); return; }
      case 0xd6: this.s8(0, (this.flags & CF) ? 0xff : 0); return;
      case 0xd7: this.s8(0, this.rd8(s[this.seg >= 0 ? this.seg : DS], (r[BX] + (r[AX] & 0xff)) & 0xffff)); return;
      case 0xe0: case 0xe1: case 0xe2: {
        const d = this.fetchS8(); r[CX]--;
        const z = (this.flags & ZF) !== 0;
        if (r[CX] !== 0 && (op === 0xe2 || (op === 0xe1 && z) || (op === 0xe0 && !z))) this.ip = (this.ip + d) & 0xffff;
        return;
      }
      case 0xe3: { const d = this.fetchS8(); if (r[CX] === 0) this.ip = (this.ip + d) & 0xffff; return; }
      case 0xe4: this.s8(0, this.bus.portIn(this.fetch8(), 1)); return;
      case 0xe5: r[AX] = this.bus.portIn(this.fetch8(), 2); return;
      case 0xe6: this.bus.portOut(this.fetch8(), r[AX] & 0xff, 1); return;
      case 0xe7: this.bus.portOut(this.fetch8(), r[AX], 2); return;
      case 0xe8: { const d = this.fetch16(); this.push(this.ip); this.ip = (this.ip + d) & 0xffff; return; }
      case 0xe9: { const d = this.fetch16(); this.ip = (this.ip + d) & 0xffff; return; }
      case 0xea: { const o = this.fetch16(), sg = this.fetch16(); this.ip = o; s[CS] = sg; return; }
      case 0xeb: { const d = this.fetchS8(); this.ip = (this.ip + d) & 0xffff; return; }
      case 0xec: this.s8(0, this.bus.portIn(r[DX], 1)); return;
      case 0xed: r[AX] = this.bus.portIn(r[DX], 2); return;
      case 0xee: this.bus.portOut(r[DX], r[AX] & 0xff, 1); return;
      case 0xef: this.bus.portOut(r[DX], r[AX], 2); return;
      case 0xf1: { const id = this.fetch16(); this.bus.hle(id, this); return; }
      case 0xf4: this.halted = true; return;
      case 0xf5: this.flags ^= CF; return;
      case 0xf6: case 0xf7: this.group3(op & 1); return;
      case 0xf8: this.flags &= ~CF; return;
      case 0xf9: this.flags |= CF; return;
      case 0xfa: this.flags &= ~IF; return;
      case 0xfb: this.flags |= IF; return;
      case 0xfc: this.flags &= ~DF; return;
      case 0xfd: this.flags |= DF; return;
      case 0xfe: {
        this.modrm();
        if (this.reg === 0) this.rmW8(this.inc(this.rmR8(), 0));
        else if (this.reg === 1) this.rmW8(this.dec(this.rmR8(), 0));
        else this.bad(op);
        return;
      }
      case 0xff: {
        this.modrm();
        switch (this.reg) {
          case 0: this.rmW16(this.inc(this.rmR16(), 1)); return;
          case 1: this.rmW16(this.dec(this.rmR16(), 1)); return;
          case 2: { const t = this.rmR16(); this.push(this.ip); this.ip = t; return; }
          case 3: { const o = this.rd16(this.eaSeg, this.eaOff), sg = this.rd16(this.eaSeg, this.eaOff + 2 & 0xffff); this.push(s[CS]); this.push(this.ip); s[CS] = sg; this.ip = o; return; }
          case 4: this.ip = this.rmR16(); return;
          case 5: { const o = this.rd16(this.eaSeg, this.eaOff), sg = this.rd16(this.eaSeg, this.eaOff + 2 & 0xffff); s[CS] = sg; this.ip = o; return; }
          case 6: this.push(this.rmR16()); return;
        }
        this.bad(op); return;
      }
      case 0x0f: { // a few 286 opcodes
        const op2 = this.fetch8();
        if (op2 >= 0x80 && op2 <= 0x8f) { const d = this.fetch16(); if (this.cond(op2 & 15)) this.ip = (this.ip + d) & 0xffff; return; }
        this.bad(0x0f00 | op2); return;
      }
    }
    if (op >= 0xd8 && op <= 0xdf) { this.modrm(); return; } // FPU escape: ignore
    this.bad(op);
  }

  group3(w) {
    this.modrm();
    const r = this.r;
    const v = this.rmR(w);
    switch (this.reg) {
      case 0: case 1: this.alu(4, v, w ? this.fetch16() : this.fetch8(), w); return;
      case 2: this.rmW(w, ~v); return;
      case 3: { const res = this.alu(5, 0, v, w); this.setF(CF, v !== 0); this.rmW(w, res); return; }
      case 4: { // mul
        if (w) { const p = r[AX] * v; r[AX] = p & 0xffff; r[DX] = (p / 65536) & 0xffff; const hi = r[DX] !== 0; this.setF(CF, hi); this.setF(OF, hi); }
        else { const p = (r[AX] & 0xff) * v; r[AX] = p; const hi = (p & 0xff00) !== 0; this.setF(CF, hi); this.setF(OF, hi); }
        return;
      }
      case 5: { // imul
        if (w) { const a = r[AX] << 16 >> 16, b = v << 16 >> 16; const p = a * b; r[AX] = p & 0xffff; r[DX] = (p >> 16) & 0xffff; const ok = p >= -32768 && p <= 32767; this.setF(CF, !ok); this.setF(OF, !ok); }
        else { const a = (r[AX] & 0xff) << 24 >> 24, b = v << 24 >> 24; const p = a * b; r[AX] = p & 0xffff; const ok = p >= -128 && p <= 127; this.setF(CF, !ok); this.setF(OF, !ok); }
        return;
      }
      case 6: { // div
        if (v === 0) { this.divErr(); return; }
        if (w) { const n = r[DX] * 65536 + r[AX]; const q = Math.floor(n / v); if (q > 0xffff) { this.divErr(); return; } r[DX] = n % v; r[AX] = q; }
        else { const n = r[AX]; const q = Math.floor(n / v); if (q > 0xff) { this.divErr(); return; } r[AX] = ((n % v) << 8) | q; }
        return;
      }
      case 7: { // idiv
        if (v === 0) { this.divErr(); return; }
        if (w) {
          const n = (r[DX] << 16) | r[AX]; const d = v << 16 >> 16;
          const q = Math.trunc(n / d); if (q > 32767 || q < -32768) { this.divErr(); return; }
          r[AX] = q & 0xffff; r[DX] = (n - q * d) & 0xffff;
        } else {
          const n = r[AX] << 16 >> 16; const d = v << 24 >> 24;
          const q = Math.trunc(n / d); if (q > 127 || q < -128) { this.divErr(); return; }
          r[AX] = ((n - q * d) & 0xff) << 8 | (q & 0xff);
        }
        return;
      }
    }
  }

  bad(op) {
    const e = new Error(`Unsupported opcode ${op.toString(16)} at ${this.s[CS].toString(16)}:${this.opIP.toString(16)}`);
    e.cpuFault = true;
    throw e;
  }
}
