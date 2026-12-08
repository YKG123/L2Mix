// VGA emulation sufficient for 256-colour modes (13h and unchained "mode X"):
// planar memory, map mask / read map, write modes 0-3 with latches, CRTC
// start address, offset, line compare (split screen), pel panning and the DAC.

export class VGA {
  constructor() {
    this.planes = [0, 1, 2, 3].map(() => new Uint8Array(0x10000));
    this.latch = new Uint8Array(4);
    this.seq = new Uint8Array(8); this.seqIdx = 0;
    this.gc = new Uint8Array(16); this.gcIdx = 0;
    this.crtc = new Uint8Array(32); this.crtcIdx = 0;
    this.attr = new Uint8Array(32); this.attrIdx = 0; this.attrFlip = false;
    this.dac = new Uint8Array(768);
    this.dacW = 0; this.dacR = 0; this.dacSub = 0;
    this.misc = 0x63;
    this.setMode(0x03);
  }

  setMode(mode) {
    this.mode = mode;
    this.planes.forEach(p => p.fill(0));
    this.seq.fill(0); this.gc.fill(0); this.crtc.fill(0); this.attr.fill(0);
    if (mode === 0x13) {
      this.seq[2] = 0x0f; this.seq[4] = 0x0e; // chain 4
      this.gc[5] = 0x40; this.gc[6] = 0x05; this.gc[8] = 0xff;
      this.crtc[0x09] = 0x41; this.crtc[0x12] = 0x8f; this.crtc[0x07] = 0x1f; this.crtc[0x13] = 0x28;
      this.crtc[0x14] = 0x40; this.crtc[0x17] = 0xa3; this.crtc[0x18] = 0xff;
      this.attr[0x10] = 0x41;
    } else {
      this.seq[2] = 0x03; this.seq[4] = 0x02; this.gc[8] = 0xff; this.crtc[0x13] = 0x28;
    }
    // default palette: keep whatever was there (BIOS would load defaults)
  }

  get chain4() { return (this.seq[4] & 0x08) !== 0; }

  read(a) {
    if (this.chain4) return this.planes[a & 3][a >> 2 & 0xffff];
    for (let i = 0; i < 4; i++) this.latch[i] = this.planes[i][a];
    if (this.gc[5] & 0x08) { // read mode 1: colour compare
      const cc = this.gc[2], care = this.gc[7]; let r = 0;
      for (let bit = 0; bit < 8; bit++) {
        let match = true;
        for (let i = 0; i < 4; i++) if (care & (1 << i)) { const b = (this.latch[i] >> bit) & 1; if (b !== ((cc >> i) & 1)) { match = false; break; } }
        if (match) r |= 1 << bit;
      }
      return r;
    }
    return this.latch[this.gc[4] & 3];
  }

  write(a, v) {
    if (this.chain4) {
      if (this.seq[2] & (1 << (a & 3))) this.planes[a & 3][a >> 2 & 0xffff] = v;
      return;
    }
    const mask = this.seq[2] & 0x0f;
    const wm = this.gc[5] & 3;
    if (wm === 1) { // latch copy
      for (let i = 0; i < 4; i++) if (mask & (1 << i)) this.planes[i][a] = this.latch[i];
      return;
    }
    const bm = this.gc[8], fn = (this.gc[3] >> 3) & 3, rot = this.gc[3] & 7;
    if (wm === 0 && bm === 0xff && fn === 0 && rot === 0 && (this.gc[1] & 0x0f) === 0) {
      for (let i = 0; i < 4; i++) if (mask & (1 << i)) this.planes[i][a] = v;
      return;
    }
    if (rot) v = ((v >> rot) | (v << (8 - rot))) & 0xff;
    for (let i = 0; i < 4; i++) {
      if (!(mask & (1 << i))) continue;
      let d;
      if (wm === 0) d = (this.gc[1] & (1 << i)) ? ((this.gc[0] & (1 << i)) ? 0xff : 0) : v;
      else if (wm === 2) d = (v & (1 << i)) ? 0xff : 0;
      else { d = (this.gc[0] & (1 << i)) ? 0xff : 0; } // mode 3
      let m = bm;
      if (wm === 3) m &= v;
      const l = this.latch[i];
      switch (fn) { case 1: d &= l; break; case 2: d |= l; break; case 3: d ^= l; break; }
      this.planes[i][a] = (d & m) | (l & ~m);
    }
  }

  portIn(port) {
    switch (port) {
      case 0x3c4: return this.seqIdx;
      case 0x3c5: return this.seq[this.seqIdx & 7];
      case 0x3ce: return this.gcIdx;
      case 0x3cf: return this.gc[this.gcIdx & 15];
      case 0x3d4: return this.crtcIdx;
      case 0x3d5: return this.crtc[this.crtcIdx & 31];
      case 0x3c1: return this.attr[this.attrIdx & 31];
      case 0x3c7: return 0;
      case 0x3c8: return this.dacW;
      case 0x3c9: { const v = this.dac[this.dacR * 3 + this.dacSub]; if (++this.dacSub === 3) { this.dacSub = 0; this.dacR = (this.dacR + 1) & 255; } return v; }
      case 0x3cc: return this.misc;
    }
    return 0xff;
  }

  portOut(port, v) {
    switch (port) {
      case 0x3c0:
        if (!this.attrFlip) this.attrIdx = v & 0x3f; else this.attr[this.attrIdx & 31] = v;
        this.attrFlip = !this.attrFlip; return;
      case 0x3c2: this.misc = v; return;
      case 0x3c4: this.seqIdx = v; return;
      case 0x3c5: this.seq[this.seqIdx & 7] = v; return;
      case 0x3ce: this.gcIdx = v; return;
      case 0x3cf: this.gc[this.gcIdx & 15] = v; return;
      case 0x3d4: this.crtcIdx = v; return;
      case 0x3d5: this.crtc[this.crtcIdx & 31] = v; return;
      case 0x3c7: this.dacR = v; this.dacSub = 0; return;
      case 0x3c8: this.dacW = v; this.dacSub = 0; return;
      case 0x3c9: this.dac[this.dacW * 3 + this.dacSub] = v & 63; if (++this.dacSub === 3) { this.dacSub = 0; this.dacW = (this.dacW + 1) & 255; } return;
    }
  }
  portOut16(port, v) { this.portOut(port, v & 0xff); this.portOut(port + 1, v >> 8); }
  resetAttrFlip() { this.attrFlip = false; }

  // Display geometry
  get startAddr() { return (this.crtc[0x0c] << 8) | this.crtc[0x0d]; }
  get lineCompare() { return this.crtc[0x18] | ((this.crtc[0x07] & 0x10) << 4) | ((this.crtc[0x09] & 0x40) << 3); }
  get scanDouble() { return (this.crtc[0x09] & 0x1f) + 1 + ((this.crtc[0x09] & 0x80) ? 1 : 0); }
  get vDisplayEnd() { return this.crtc[0x12] | ((this.crtc[0x07] & 0x02) << 7) | ((this.crtc[0x07] & 0x40) << 3); }

  // Render the visible screen into an RGBA Uint32Array of width w (default 320x200).
  // idx (optional Uint8Array): also receives the palette index of every pixel.
  render(out, w = 320, h = 200, idx = null) {
    const pal = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      const r = this.dac[i * 3] * 255 / 63 | 0, g = this.dac[i * 3 + 1] * 255 / 63 | 0, b = this.dac[i * 3 + 2] * 255 / 63 | 0;
      pal[i] = 0xff000000 | (b << 16) | (g << 8) | r;
    }
    if (this.mode !== 0x13 && !(this.seq[4] & 0x08) && this.mode < 0x13) { out.fill(0xff000000); if (idx) idx.fill(0); return; }
    const chain = this.chain4;
    const pitch = this.crtc[0x13] * 2 * (chain ? 4 : 1); // in VGA addresses (chain: per byte address)
    const sd = Math.max(1, this.scanDouble);
    const lc = this.lineCompare;
    const pan = (this.attr[0x13] & 7) >> 1;
    let addr = this.startAddr * (chain ? 4 : 1);
    const p = this.planes;
    for (let y = 0; y < h; y++) {
      const scan = y * sd;
      if (scan >= lc + 1 && lc < 0x3ff && (y === 0 || (y - 1) * sd < lc + 1)) addr = 0; // split screen
      const usePan = !(scan >= lc + 1 && lc < 0x3ff && (this.attr[0x10] & 0x20));
      const pp = usePan ? pan : 0;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const px = x + pp;
        let c;
        if (chain) { const a = addr + px; c = p[a & 3][(a >> 2) & 0xffff]; }
        else { c = p[px & 3][(addr + (px >> 2)) & 0xffff]; }
        out[row + x] = pal[c];
        if (idx) idx[row + x] = c;
      }
      addr += pitch;
    }
  }

  save() {
    return { planes: this.planes.map(p => p.slice()), latch: this.latch.slice(), seq: this.seq.slice(), seqIdx: this.seqIdx, gc: this.gc.slice(), gcIdx: this.gcIdx,
      crtc: this.crtc.slice(), crtcIdx: this.crtcIdx, attr: this.attr.slice(), attrIdx: this.attrIdx, attrFlip: this.attrFlip, dac: this.dac.slice(),
      dacW: this.dacW, dacR: this.dacR, dacSub: this.dacSub, misc: this.misc, mode: this.mode };
  }
  load(s) {
    s.planes.forEach((p, i) => this.planes[i].set(p));
    this.latch.set(s.latch); this.seq.set(s.seq); this.gc.set(s.gc); this.crtc.set(s.crtc); this.attr.set(s.attr); this.dac.set(s.dac);
    Object.assign(this, { seqIdx: s.seqIdx, gcIdx: s.gcIdx, crtcIdx: s.crtcIdx, attrIdx: s.attrIdx, attrFlip: s.attrFlip, dacW: s.dacW, dacR: s.dacR, dacSub: s.dacSub, misc: s.misc, mode: s.mode });
  }
}
