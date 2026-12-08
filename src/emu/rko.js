// Loader/linker for Lemmings 2 ".RKO" modules (the game's own relocatable
// object format, normally bound at start-up by the L2.EXE kernel).
//
// Layout (all little endian):
//   u16 nSym, u16 nExp, u32 dataSize, u16 nX, u16 codeSize, u16 nImp, u16 nLoc
//   nSym x { u8 len, char name[len] (NUL terminated) }      symbol 0 = module name
//   nExp x { u8 sym, u8 seg (0 data, 1 code), u16 offset }  exports (incl. symbol 0)
//   data[dataSize]
//   nX x { u8 kind, u16 dataOffset }                     relocations inside the data
//   code[codeSize]
//   nImp x { u8 sym, u8 kind (0xA0 offset, 0x60 segment), u16 codeOffset }
//   nLoc x { u8 kind (0 data seg, 1 data offset, 2 code seg), u16 codeOffset }
// All modules share one data segment (DGROUP); data offsets are relocated by
// the module's base within it.

export function parseRKO(bytes, fileName) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nSym = dv.getUint16(0, true), nExp = dv.getUint16(2, true), dsz = dv.getUint32(4, true);
  const nX = dv.getUint16(8, true), csz = dv.getUint16(10, true), nImp = dv.getUint16(12, true), nLoc = dv.getUint16(14, true);
  let p = 0x10;
  const names = [];
  for (let i = 0; i < nSym; i++) {
    const n = bytes[p];
    names.push(String.fromCharCode(...bytes.subarray(p + 1, p + n)));
    p += 1 + n;
  }
  const exports = new Map();
  for (let i = 0; i < nExp; i++) {
    const s = bytes[p], seg = bytes[p + 1], off = dv.getUint16(p + 2, true);
    exports.set(names[s], { seg: seg ? 'code' : 'data', off });
    p += 4;
  }
  const data = bytes.slice(p, p + dsz); p += dsz;
  const dataRelocs = [];
  for (let i = 0; i < nX; i++) { dataRelocs.push({ kind: bytes[p], off: dv.getUint16(p + 1, true) }); p += 3; }
  const code = bytes.slice(p, p + csz); p += csz;
  const imports = [];
  for (let i = 0; i < nImp; i++) {
    imports.push({ name: names[bytes[p]], kind: bytes[p + 1], off: dv.getUint16(p + 2, true) });
    p += 4;
  }
  const locals = [];
  for (let i = 0; i < nLoc; i++) { locals.push({ kind: bytes[p], off: dv.getUint16(p + 1, true) }); p += 3; }
  if (p !== bytes.length) throw new Error(`${fileName}: RKO parse mismatch (${p} != ${bytes.length})`);
  return { file: fileName, name: names[0], names, exports, data, dataRelocs, code, imports, locals };
}

// Link a list of parsed modules into machine memory.
//   mem: Uint8Array; dataSeg: DGROUP segment; codeSegStart: first free segment for code
//   extern: Map name -> { seg, off } for kernel/host symbols
// Returns { symbols: Map name -> {seg, off, module}, mods: [{name, codeSeg, dataBase}], nextSeg, dataEnd }
export function link(mem, mods, { dataSeg, codeSegStart, dataStart = 0, extern = new Map() }) {
  const symbols = new Map();
  let dptr = dataStart, cseg = codeSegStart;
  const placed = [];
  for (const m of mods) {
    dptr = (dptr + 15) & ~15;
    const dataBase = dptr;
    if (dataBase + m.data.length > 0x10000) throw new Error('DGROUP overflow linking ' + m.file);
    mem.set(m.data, dataSeg * 16 + dataBase);
    dptr += m.data.length;
    const codeSeg = cseg;
    mem.set(m.code, codeSeg * 16);
    cseg += (m.code.length + 15) >> 4;
    placed.push({ m, name: m.name, file: m.file, dataBase, codeSeg });
    for (const [n, e] of m.exports) {
      if (symbols.has(n)) continue; // first definition wins
      symbols.set(n, e.seg === 'code' ? { seg: codeSeg, off: e.off, module: m.file } : { seg: dataSeg, off: dataBase + e.off, module: m.file, data: true });
    }
  }
  const unresolved = new Set();
  for (const p of placed) {
    const base = p.codeSeg * 16;
    const w16 = (o, v) => { mem[base + o] = v & 0xff; mem[base + o + 1] = (v >> 8) & 0xff; };
    const r16 = o => mem[base + o] | (mem[base + o + 1] << 8);
    for (const l of p.m.locals) {
      if (l.kind === 0) w16(l.off, dataSeg);
      else if (l.kind === 1) w16(l.off, r16(l.off) + p.dataBase);
      else if (l.kind === 2) w16(l.off, p.codeSeg);
      else throw new Error(`${p.file}: unknown local fixup kind ${l.kind}`);
    }
    const dbase = dataSeg * 16 + p.dataBase;
    for (const l of p.m.dataRelocs) {
      const a = dbase + l.off, v = mem[a] | (mem[a + 1] << 8);
      const nv = l.kind === 0 ? dataSeg : l.kind === 1 ? v + p.dataBase : l.kind === 2 ? p.codeSeg : (() => { throw new Error(`${p.file}: unknown data reloc kind ${l.kind}`); })();
      mem[a] = nv & 0xff; mem[a + 1] = (nv >> 8) & 0xff;
    }
    for (const im of p.m.imports) {
      const s = symbols.get(im.name) || extern.get(im.name);
      if (!s) { unresolved.add(im.name); continue; }
      if (im.kind === 0xa0) w16(im.off, r16(im.off) + s.off);
      else if (im.kind === 0x60) w16(im.off, s.seg);
      else throw new Error(`${p.file}: unknown import kind ${im.kind}`);
    }
  }
  return { symbols, mods: placed.map(({ m, ...rest }) => rest), nextSeg: cseg, dataEnd: dptr, unresolved: [...unresolved] };
}
