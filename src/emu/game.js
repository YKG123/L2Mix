// High-level wrapper: the original Lemmings 2 level code running on the
// emulated machine, driven one game frame at a time.
//
//   const g = new L2Game(files); g.boot();
//   g.start(levelNumber, lemmings);
//   g.step({ x, y, buttons, scroll, hold });   // screen coords 0..320 / 0..200
//   g.render(uint32Array320x200);
//
// A game frame is one pass of the game's MainLoop (4 VGA retraces,
// 17.5 frames per second, exactly like the DOS game).

import { Machine, BOOT_MODULES } from './machine.js';
import { SI, DI } from './cpu.js';
import { parseLevel } from '../data/level.js';
import { parseStyle, STYLE_NAMES } from '../data/style.js';
import { decompress } from '../data/gscm.js';

const DGROUP = 0x0080;
const MENU = 0x741;            // L2.RKO: ColdStart's call into the front-end menu
const FRAME_TOP = 0x400;       // L2.RKO: MainLoop, just after the frame wait
export const FRAME_MS = 4000 / 70.086;
export const SCREEN_W = 320, SCREEN_H = 200;

// Original files the emulated game reads.
export const GAME_FILES = [...BOOT_MODULES, 'L2.INI', 'MASKS.DAT', 'INTERN.DAT', 'POINTER.DAT', 'PANEL.DAT', 'ICONS.DAT', 'VLEMMS.DAT'];

export class L2Game {
  constructor(files, opts = {}) {
    this.m = new Machine(files, opts);
    this.frame = 0;
    this.finished = false;
  }

  boot() {
    const m = this.m;
    m.bind();
    this.L2 = m.l2.codeSeg;
    this.installDriverHooks();
    const cs = m.sym('ColdStart');
    const r = m.callFar(cs.seg, cs.off, {}, 5e7, { seg: this.L2, off: MENU });
    if (r !== 'stop') throw new Error('the game did not reach its menu');
    this.bootSnap = m.snapshot();
    this.installHooks();
    return this;
  }

  // A second copy of the game that shares the booted one's code and data, for
  // looking ahead (skill shadows) without touching the game being played.
  // Its state comes from restore(other.snapshot()).
  sandbox() { return L2Game.sandbox(this.m.files, this.bootSnap); }
  // The same from just the game files and a booted game's bootSnap (the
  // skill-shadow worker makes its sandbox this way).
  static sandbox(files, bootSnap) {
    const g = new L2Game(files, { log: () => {} });
    g.m.bind();
    g.L2 = g.m.l2.codeSeg;
    g.installDriverHooks();
    g.bootSnap = bootSnap;
    g.installHooks();
    // time still passes as in the real game (the timer interrupt runs game
    // timers such as a bomber's fuse), but GetInputButtons' wait for the
    // retrace interrupt is skipped like MainLoop's own frame wait
    g.m.idle.points.add(0x28db);
    return g;
  }

  installHooks() {
    const m = this.m;
    this.installScrollHook();
    this.installHoldHooks();
    this.installBugfixHooks();
    this.installSelectHooks();
    this.installLookaheadHooks();
    this.sym = {
      lemmings: m.sym('Lemmings').off, released: m.sym('TotalReleased').off, total: m.sym('TotalLemmings').off,
      home: m.sym('TotalHome').off, inLevel: m.sym('TotalIn').off, map: m.sym('MAP').off, iconVals: m.sym('IconVals').off,
      iconsType: m.sym('IconsType').off, collIndex: m.sym('CollIndex').off,
      objList: m.sym('ObjList').off, objListEnd: m.sym('pObjList').off,
      teleporters: m.sym('TeleporterBase').off, nTeleporters: m.sym('nTeleporter').off,
    };
  }

  // Lemming records (PROCESS.RKO "Lemmings", 60 x 42h bytes): +0 x (FFFFh =
  // gone), +2 y, +4 facing (1 right, FFFFh left), +6/+8 hit box size,
  // +10h action, +12h permanent-skill flags (climber 2000h, floater 400h, ...),
  // +1Ah/+1Ch hit box offset.
  //
  // CheckCursor (PROCESS b9f2h) first lists the lemmings under the cursor
  // (baa9h: one per priority class, a later lemming replacing an earlier one in
  // the same class), then tries to assign the selected skill to them, best
  // class first. NeoLemmix-style direction select: with dirSelect set (1 right,
  // -1 left) lemmings facing the other way are left out of that list, so they
  // can't be picked (or boxed by the cursor) at all.
  installSelectHooks() {
    const m = this.m, P = m.mods.find(x => x.file === 'PROCESS.RKO').codeSeg;
    this.dirSelect = 0;
    this.lastAssigned = null;
    if (m.mem[P * 16 + 0xbb1f] === 0x8b && m.mem[P * 16 + 0xbb38] === 0x59) {
      m.hooks.set(0xbb1f, { seg: P, fn: () => {
        if (this.dirSelect && (m.d16(m.cpu.r[SI] + 4) << 16 >> 16) !== this.dirSelect) m.cpu.ip = 0xbb38;
      } });
    }
    // ba85h: reached when a skill was just given to the lemming at SI
    m.hooks.set(0xba85, { seg: P, fn: () => { this.lastAssigned = m.cpu.r[SI]; } });
  }

  // Look-ahead mode for skill shadows (only used in a sandbox()):
  //  fast:  MainLoop without its drawing (screen, panel, sprites, objects' BOBs)
  //         and without waiting for the retrace: only the game logic runs
  //  only:  ProcessLemmings moves just these lemmings (a Set of record offsets);
  //         everyone else stands still, so what changes is their doing.
  installLookaheadHooks() {
    const m = this.m, L2 = this.L2, P = m.mods.find(x => x.file === 'PROCESS.RKO').codeSeg;
    this.fast = false; this.only = null;

    m.hooks.set(0x400, { seg: L2, fn: () => { if (this.fast) m.cpu.ip = 0x419; } });   // MoveScreen .. PrepareForDraw
    // after the logic MainLoop draws: panel text, objects, fill pixels, then
    // DrawLemmSprites, which isn't only drawing (it burns bombers' fuses and
    // sets them off), so that one stays; so does ResetBOBLst (the sprite queue)
    m.hooks.set(0x4e3, { seg: L2, fn: () => { if (this.fast) m.cpu.ip = 0x4ee; } });
    m.hooks.set(0x4f3, { seg: L2, fn: () => { if (this.fast) m.cpu.ip = 0x4f8; } });   // DrawBOBs
    m.hooks.set(0x4fd, { seg: L2, fn: () => { if (this.fast) m.cpu.ip = 0x507; } });   // DrawLemmings, DrawPanel
    // the retrace interrupt's screen work: hardware scroll, cursor, sound effect
    m.hooks.set(0x64a, { seg: L2, fn: () => { if (this.fast) m.cpu.ip = 0x64f; } });
    m.hooks.set(0x67c, { seg: L2, fn: () => { if (this.fast) m.cpu.ip = 0x681; } });
    m.hooks.set(0x688, { seg: L2, fn: () => { if (this.fast) m.cpu.ip = 0x68d; } });
    m.hooks.set(0x26b, { seg: P, fn: () => { if (this.only !== null && !this.only.has(m.cpu.r[SI])) m.cpu.ip = 0x27a; } });
    m.hooks.set(0xa6f, { seg: P, fn: () => { if (this.only !== null && !this.only.has(m.cpu.r[SI])) m.cpu.ip = 0xc80; } });   // DrawLemmSprites' loop
  }

  // The sound drivers wait after each hardware write with a busy loop on PIT
  // channel 2 (it reprograms the timer every pass, so how long it runs depends on
  // timer-chip details). Run those delays on the host: just advance the clock.
  // L2.RKO 43BA / 44AE are the calls into the music / effects driver's init;
  // by then the driver is loaded and we know where.
  installDriverHooks() {
    const m = this.m, L2 = this.L2;
    const delayAt = (seg, off) => {
      const a = seg * 16 + off;
      // b0 b6 e6 43 = mov al,0B6h / out 43h,al  (both drivers' delay routines start like this, after push ax)
      if (m.mem[a] !== 0x50 || ![[1, 0xb0], [2, 0xb6]].every(([i, v]) => m.mem[a + i] === v || m.mem[a + i + 2] === v)) return;
      m.hooks.set(off, { seg, fn: () => {
        const c = m.cpu, bx = c.r[3];
        const counts = Math.max(0, 0x1fff - bx);
        m.t += counts / 2 / 1.193182;              // mode 3 counts down by 2 per 1.19 MHz clock
        c.ip = c.pop();                            // ret
      } });
    };
    const adlib = () => delayAt(m.d16(m.l2d(0x5d26)), 0x5f2), sblast = () => delayAt(m.d16(m.l2d(0x5d30)), 0x59f);
    m.hooks.set(0x43ba, { seg: L2, fn: adlib });   // ADLIB.BIN
    m.hooks.set(0x44ae, { seg: L2, fn: sblast });  // SBLAST.BIN
    // for a sandbox that starts from a state where the drivers are already loaded
    this.hookLoadedDrivers = () => { adlib(); sblast(); };
  }

  // See step(): in a held frame the pause button is selected only from just after
  // CheckCursor (L2.RKO 423) to where MainLoop has skipped the lemming processing
  // (4BB), so the clock stops too, and the panel never draws it as selected.
  // Fixes for bugs in the original game that only stayed hidden on real DOS.
  installBugfixHooks() {
    const m = this.m, P = m.mods.find(x => x.file === 'PROCESS.RKO').codeSeg;
    // Roper: when a rope starts (PROCESS a8a2h) the game clears 256 bytes at
    // DGROUP:[2ACh], which at that moment holds the rope's length (<= 40h),
    // not a buffer address. On DOS the start of DGROUP held nothing that
    // mattered; here it is VGA.RKO's data, and wiping it (the terrain block
    // counter among it) corrupts the level: stripes, ropes losing their hook,
    // and finally the game's own "out of blocks" halt. Send the clear to unused
    // DGROUP space instead.
    // The game's fatal-error halts (VGA.RKO: "loop $ / jmp $" after showing an
    // error colour). Stop at once instead of spinning through the budget.
    const V = m.mods.find(x => x.file === 'VGA.RKO').codeSeg;
    for (const off of [0xb87, 0x1038]) {
      if (m.mem[V * 16 + off] === 0xe2 && m.mem[V * 16 + off + 1] === 0xfe) {
        m.hooks.set(off, { seg: V, fn: () => { const e = new Error(`the game halted itself (fatal error at VGA ${off.toString(16)}h)`); e.gameHalt = true; throw e; } });
      }
    }
    // Roper, part 2: when a finished rope is baked into the terrain (PROCESS
    // b4fah) the game calls b534h, which leaves DI past the end of the two rope
    // records; back at b51bh it then reads "the rope's object" from the temp
    // point buffer and zeroes [that + 1Ch]: one word of VGA.RKO's private data
    // per finished rope, chosen by a rope coordinate. Send it to unused space.
    const PD = m.mods.find(x => x.file === 'PROCESS.RKO').dataBase;
    const at2 = P * 16 + 0xb51e;
    if (m.mem[at2] === 0xc7 && m.mem[at2 + 1] === 0x44 && m.mem[at2 + 2] === 0x1c) {
      m.hooks.set(0xb51e, { seg: P, fn: () => {
        const di = m.cpu.r[DI];
        if (di !== PD + 0x2b2 && di !== PD + 0x2b2 + 0x10e) m.cpu.r[SI] = 0xf100;
      } });
    }
    // Skier: the skis are drawn by DrawPointList (VGA 38aah) straight into the
    // page, marking 8x8 cells for ReplaceBack to restore. A point lands at page
    // byte x/4 + [2E08h] (2 after an odd 8-pixel scroll step) but marks cell
    // x/8. Later points are clipped at x > 160h, but the first only at x > 180h:
    // a left-facing ski starting there is drawn past the end of the 96-byte
    // row, into the next line's hidden left margin, with no mark. Nothing
    // erases it, and scrolling brings it into view as a stray line in the sky.
    // Clip the first point at 160h like the rest (all off-screen anyway).
    // Both vertical tests also let y = D0h through: row 26 of a 26-row
    // map, one line past the page. Clip that too.
    const vflag = (bit, sign) => { const a = m.cpu.s[2] * 16 + ((m.cpu.r[5] + 0xd) & 0xffff); m.mem[a] = sign ? m.mem[a] | bit : m.mem[a] & ~bit; };
    const sx = r => m.cpu.r[r] << 16 >> 16;
    const vb = (off, hex) => [...hex.match(/../g)].every((h, i) => m.mem[V * 16 + off + i] === parseInt(h, 16));
    if (vb(0x3912, '81f980017e04') && vb(0x3924, '81fad0007e04') && vb(0x3ac1, '81fad0007e05')) {
      m.hooks.set(0x3912, { seg: V, fn: () => { if (sx(1) > 0x160) vflag(4, true); m.cpu.ip = 0x391c; } });
      m.hooks.set(0x3924, { seg: V, fn: () => { if (sx(2) >= 0xd0) vflag(2, true); m.cpu.ip = 0x392e; } });
      m.hooks.set(0x3ac1, { seg: V, fn: () => { if (sx(2) >= 0xd0) { vflag(2, true); m.cpu.ip = 0x3acb; } else m.cpu.ip = 0x3acc; } });
    }
    const at = P * 16 + 0xa8c9;
    if (m.mem[at] === 0x8b && m.mem[at + 1] === 0xf0 && m.mem[at - 3] === 0xb9 && m.mem[at - 2] === 0x40) {
      m.hooks.set(0xa8c9, { seg: P, fn: () => { m.cpu.r[SI] = 0xf000; m.cpu.ip = 0xa8cb; } });
    }
  }

  installHoldHooks() {
    const m = this.m, SEL = m.l2d(0x4c27);
    this.holdSel = null;
    m.hooks.set(0x423, { seg: this.L2, fn: () => {
      if (this.holdSel === null) return;
      this.holdSel = m.d16(SEL);              // (a panel click this frame may have picked another button)
      m.setD16(SEL, 8);
    } });
    m.hooks.set(0x4bb, { seg: this.L2, fn: () => {
      if (this.holdSel !== null) m.setD16(SEL, this.holdSel);
    } });
    // DrawLemmSprites (PROCESS a53h, after 4BB) burns bombers' fuses unless the
    // game is paused (a7ah): in a held frame they must not burn either
    const P = m.mods.find(x => x.file === 'PROCESS.RKO').codeSeg;
    if (m.mem[P * 16 + 0xa7a] === 0x83)
      m.hooks.set(0xa7a, { seg: P, fn: () => { if (this.holdSel !== null) m.cpu.ip = 0xacd; } });
  }

  // Arrow-key scrolling. The game scrolls when the cursor sits on a screen
  // edge (MoveScreen compares CURSOR x/y with the edge values), so while
  // MoveScreen runs we present it a cursor on the wanted edge, then put the
  // real one back.  scroll bits: 1 left, 2 right, 4 up, 8 down.
  installScrollHook() {
    const m = this.m, ms = m.sym('MoveScreen'), cur = m.sym('CURSOR').off;
    this.scroll = 0; let saved = null;
    m.hooks.set(ms.off, { seg: ms.seg, fn: () => {
      saved = null;
      const k = this.scroll; if (!k) return;
      saved = [m.d16(cur), m.d16(cur + 2)];
      if (k & 1) m.setD16(cur, 0x18); else if (k & 2) m.setD16(cur, 0x158);
      if (k & 4) m.setD16(cur + 2, 0x08); else if (k & 8) m.setD16(cur + 2, 0xd0);
    } });
    m.hooks.set(ms.off + 0x3d, { seg: ms.seg, fn: () => {   // the sti; retf at the end
      if (saved) { m.setD16(cur, saved[0]); m.setD16(cur + 2, saved[1]); saved = null; }
    } });
  }

  // Start level n (0..119, 904..910) with the given number of lemmings.
  start(n, lemmings = 60) {
    const m = this.m;
    m.restore(this.bootSnap);
    m.setD8(m.l2d(0x2cb7), Math.floor(n / 100));
    m.setD8(m.l2d(0x2cb8), Math.floor(n / 10) % 10);
    m.setD8(m.l2d(0x2cb9), n % 10);
    m.setD16(m.l2d(0x2afd), 0);          // normal (not practice) mode: skills from the level
    m.setD16(m.l2d(0x2b01), lemmings);   // lemmings in this tribe
    m.mouse.x = (160 + 24) * 2; m.mouse.y = (80 + 8) * 2; m.mouse.buttons = 0;
    const sn = m.sym('StartNewGame');
    const r = m.callFar(sn.seg, sn.off, { ds: DGROUP }, 5e8, { seg: this.L2, off: FRAME_TOP });
    if (r !== 'stop') throw new Error('level did not start');
    this.level = n; this.lemmings = lemmings;
    this.frame = 0; this.finished = false;
    this.levelName = this.str(m.l2d(0x2c9a), 24).trim();
    return this;
  }

  // Advance one game frame. input: { x, y, buttons } in screen pixels.
  step(input) {
    if (this.finished) return false;
    const m = this.m;
    if (input) {
      // x 320 / y 200 mean "pushed against the right/bottom edge" (scrolls, like the real mouse)
      m.mouse.x = clamp(Math.round(input.x) + 24, 24, 344) * 2;
      m.mouse.y = clamp(Math.round(input.y) + 8, 8, 208) * 2;
      m.mouse.buttons = input.buttons | 0;
      this.scroll = input.scroll | 0;
      this.dirSelect = input.dir | 0;
    }
    // input.hold: run this frame "held". The game handles input (panel, scrolling,
    // clicks on lemmings via CheckCursor) as usual, and then, where MainLoop decides
    // whether to move the lemmings, the selected panel button is the game's own
    // pause (paws) button: lemmings, objects and the clock stay put while the
    // screen still redraws. So clicks assign skills while paused, like NeoLemmix.
    const SEL = m.l2d(0x4c27);
    this.holdSel = input?.hold && m.d16(SEL) !== 8 ? m.d16(SEL) : null;
    const r = m.runUntil(() => m.returned, 5e7, { seg: this.L2, off: FRAME_TOP });
    this.holdSel = null;
    this.frame++;
    if (r !== 'stop') { this.finished = true; m.returned = false; }
    return !this.finished;
  }

  render(out) { this.m.vga.render(out, SCREEN_W, SCREEN_H); }

  // Entrances and teleporters, from the game's own object list (L2.RKO ObjList:
  // records of [parts, size, type, type data...] at 0, 2, 4, 6.., then 8-byte
  // parts from 16h, each starting with its level x, y). In level pixels.
  //   entrances: { x, y, w, h, spawnX, spawnY }: the hatch's tile block and where lemmings appear
  //   teleporters: { x, y, pair, partner }: CreateObjectList lists the first 10
  //     teleporters in TeleporterBase, and the teleport trigger (PROCESS 6BEh)
  //     sends a lemming from entry i to entry i^1. pair: 1 for entries 0/1, 2 for
  //     2/3...; null when it goes nowhere (an 11th one, or the last of an odd count).
  physicsObjects() {
    const m = this.m, end = m.d16(this.sym.objListEnd), hatch = this.hatchSize();
    const entrances = [], teleporters = [], table = [];
    const n = Math.min(10, m.d16(this.sym.nTeleporters));
    for (let i = 0; i < n; i++) table.push(m.d16(this.sym.teleporters + i * 2));
    for (let p = this.sym.objList, k = 0; p < end && k < 256; k++) {
      const size = m.d16(p + 2), type = m.d16(p + 4), x = m.d16(p + 0x16) << 16 >> 16, y = m.d16(p + 0x18) << 16 >> 16;
      if (type === 2) entrances.push({ x, y, w: hatch.w, h: hatch.h, spawnX: x + m.d16(p + 6), spawnY: y + m.d16(p + 8) });
      if (type === 14) {
        const i = table.indexOf(p), j = i ^ 1;
        teleporters.push({ p, x, y, pair: i >= 0 && j < table.length ? (i >> 1) + 1 : null });
      }
      if (size < 0x16) break;
      p += size;
    }
    return { entrances, teleporters };
  }
  // The entrance hatch's size: its style's entrance object draws tile animation
  // number <part's gfx>, a block of w x h 16x8 tiles. Read once per style.
  hatchSize() {
    const lf = this.m.getFile(`LEVELS/LEVEL${String(this.level).padStart(3, '0')}.DAT`);
    if (this.hatchFor === lf) return this.hatch;      // (a pack or level file can put another level in the same slot)
    this.hatchFor = lf; this.hatch = { w: 48, h: 24 };
    try {
      const style = STYLE_NAMES[parseLevel(decompress(lf)).mapStyle];
      const st = (this.styleCache ??= {})[style] ??= parseStyle(decompress(this.m.getFile(`STYLES/${style.toUpperCase()}.DAT`)));
      const ent = st.objects.find(o => o.typeName === 'Entrance'), a = ent && st.tileAnims[ent.comps[0]?.gfx];
      if (a) this.hatch = { w: a.w * 16, h: a.h * 8 };
    } catch (e) { console.warn('hatch size', e); }
    return this.hatch;
  }

  // "Clear physics" view (like NeoLemmix): the level area drawn from the game's
  // own collision data instead of its graphics. Each 16x8 map cell has two
  // words (GetCollision, L2.RKO 3688h):
  //   w1: 1000h steel (unless 4000h), 2000h tribe hazard, bits 6-11 trigger
  //       index, bits 4-5 trigger shape, low bits + w2>>13 its pixel
  //   w2 bits 11-12: 1 = object trigger (traps etc., via CollIndex),
  //                  2 = level trigger (kind 0 exit, 1 water/deadly, ...)
  // Terrain itself is PROCESS's 1-bit collision bitmap. Trigger areas are where
  // a lemming's foot point sets them off, in the exact shape the game tests.
  renderPhysics(out) {
    const m = this.m, W = SCREEN_W;
    this.idxBuf ||= new Uint8Array(SCREEN_W * SCREEN_H);
    const idx = this.idxBuf;
    m.vga.render(out, SCREEN_W, SCREEN_H, idx);
    const P = this.procData ??= m.mods.find(x => x.file === 'PROCESS.RKO').dataBase;
    const stride = m.d16(P + 2), mseg = m.d16(P + 8);
    const MAP = this.sym.map, sg = v => v << 16 >> 16;
    const scx = sg(m.d16(MAP)), scy = sg(m.d16(MAP + 2)), mapW = m.d16(MAP + 4), mapH = m.d16(MAP + 6);
    const cseg = m.d16(MAP + 0xc), rows = m.d16(MAP + 0x10);
    const VIEW_H = Math.min(SCREEN_H, Math.floor((m.vga.lineCompare + 1) / Math.max(1, m.vga.scanDouble)));
    const mem = m.mem, maskBase = mseg * 16;
    const solid = (x, y) => x >= 0 && y >= 0 && x < mapW && y < mapH && (mem[maskBase + y * stride + (x >> 3)] & (0x80 >> (x & 7)));
    const inShape = (w1, w2, x, y) => {
      const mode = (w1 >> 4) & 3; if (!mode) return true;
      const px = ((w1 & 1) << 3) | (w2 >> 13), py = (w1 >> 1) & 7;
      const r = mode === 1 ? 0 : mode === 2 ? 2 : 4;
      return Math.abs((x & 15) - px) <= r && Math.abs((y & 7) - py) <= r;
    };
    // object triggers: CollIndex entry = [object, handler type]. Handler types
    // 2 and 5 (PROCESS 4f1h/524h) also need the lemming's x to equal the
    // object's x + 8 / + 18h exactly, so only that column of the area counts.
    const CI = this.sym.collIndex;
    const objHit = (w1, wx) => {
      const e = CI + ((w1 >> 6) & 63) * 4, t = m.d16(e + 2);
      if (t !== 2 && t !== 5) return true;
      return wx === m.d16(m.d16(m.d16(e) + 8)) + (t === 2 ? 8 : 0x18);
    };
    const rgb = (r, g, b) => 0xff000000 | (b << 16) | (g << 8) | r;
    const BG = rgb(0, 0, 0);
    const TERRAIN = [rgb(112, 112, 112), rgb(168, 168, 168)], STEEL = [rgb(64, 96, 168), rgb(120, 160, 232)];
    const HAZARD = rgb(255, 140, 0), TRAP = rgb(216, 64, 255), EXIT = rgb(64, 232, 96), DEADLY = rgb(48, 96, 255), OTHER = rgb(255, 96, 200);
    const blend = (a, b, t) => { const f = s => ((a >> s & 255) * (1 - t) + (b >> s & 255) * t) | 0; return rgb(f(0), f(8), f(16)); };
    const orig = this.origBuf ??= new Uint32Array(SCREEN_W * SCREEN_H);
    orig.set(out.subarray(0, orig.length));
    for (let y = 0; y < VIEW_H; y++) {
      const wy = y + scy + 16;
      let rowOff = -1;
      if (wy >= 0 && wy < mapH) rowOff = m.d16(rows + (wy >> 3) * 2);
      for (let x = 0; x < W; x++) {
        const wx = x + scx + 48, chk = (wx + wy) & 1;
        let c = BG;
        if (rowOff < 0 || wx < 0 || wx >= mapW) { out[y * W + x] = c; continue; }
        const a = cseg * 16 + ((rowOff + (wx >> 4) * 4) & 0xffff);
        const w1 = (mem[a] << 8) | mem[a + 1], w2 = (mem[a + 2] << 8) | mem[a + 3];
        if (solid(wx, wy)) c = ((w1 & 0x5000) === 0x1000 ? STEEL : TERRAIN)[chk];
        const type = (w2 >> 11) & 3;
        // 2000h: a walker here has a 1-in-4 chance each frame of the tribe's own
        // trap death (PROCESS 4a5h); the whole cell counts
        if (w1 & 0x2000) c = blend(c, HAZARD, c === BG ? 0.75 : 0.55);
        if (type && inShape(w1, w2, wx, wy) && (type !== 1 || objHit(w1, wx))) {
          const k = (w1 >> 6) & 63;
          const col = type === 1 ? TRAP : k === 0 ? EXIT : k === 1 ? DEADLY : OTHER;
          c = blend(c, col, c === BG ? 0.9 : 0.8);
        }
        out[y * W + x] = c;
      }
    }
    // single-pixel triggers (e.g. L2's exits) get a ring so they can be seen
    for (let y = -8; y < VIEW_H + 8; y += 8) {
      const wy = (y + scy + 16) & ~7;
      if (wy < 0 || wy >= mapH) continue;
      const rowOff = m.d16(rows + (wy >> 3) * 2);
      for (let wx = (scx + 48) & ~15; wx < scx + 48 + W + 16; wx += 16) {
        if (wx < 0 || wx >= mapW) continue;
        const a = cseg * 16 + ((rowOff + (wx >> 4) * 4) & 0xffff);
        const w1 = (mem[a] << 8) | mem[a + 1], w2 = (mem[a + 2] << 8) | mem[a + 3], type = (w2 >> 11) & 3;
        if (!type || ((w1 >> 4) & 3) !== 1) continue;
        const k = (w1 >> 6) & 63, col = type === 1 ? TRAP : k === 0 ? EXIT : k === 1 ? DEADLY : OTHER;
        const px = wx + (((w1 & 1) << 3) | (w2 >> 13)) - scx - 48, py = wy + ((w1 >> 1) & 7) - scy - 16;
        for (let d = -3; d <= 3; d++) for (const [qx, qy] of [[px + d, py - 3], [px + d, py + 3], [px - 3, py + d], [px + 3, py + d]])
          if (qx >= 0 && qy >= 0 && qx < W && qy < VIEW_H) out[qy * W + qx] = col;
        if (px >= 0 && py >= 0 && px < W && py < VIEW_H) out[py * W + px] = rgb(255, 255, 255);
      }
    }
    // entrance hatches: their own pixels from the normal picture (outside terrain),
    // and a small arrow where the lemmings drop out
    const objs = this.physicsObjects();
    for (const e of objs.entrances) {
      const x0 = e.x - scx - 48, y0 = e.y - scy - 16;
      for (let y = Math.max(0, y0); y < Math.min(VIEW_H, y0 + e.h); y++)
        for (let x = Math.max(0, x0); x < Math.min(W, x0 + e.w); x++)
          if (!solid(x + scx + 48, y + scy + 16)) out[y * W + x] = orig[y * W + x];
      const sx = e.spawnX - scx - 48, sy = e.spawnY - scy - 16;
      for (let d = 0; d < 4; d++) for (let k = -3 + d; k <= 3 - d; k++) {
        const qx = sx + k, qy = sy - 3 + d;
        if (qx >= 0 && qy >= 0 && qx < W && qy < VIEW_H) out[qy * W + qx] = rgb(255, 255, 255);
      }
    }
    this.physicsObjs = objs;
    // lemmings: their pixels from the normal picture (sprite colours 1-7, not inside terrain)
    const L = this.sym.lemmings;
    for (let i = 0; i < 60; i++) {
      const b = L + i * 0x42, lx = m.d16(b); if (lx === 0xffff) continue;
      const ly = m.d16(b + 2), x0 = lx - scx - 48, y0 = ly - scy - 16;
      for (let y = y0 - 13; y <= y0 + 1; y++) for (let x = x0 - 6; x <= x0 + 6; x++) {
        if (x < 0 || y < 0 || x >= W || y >= VIEW_H) continue;
        const k = idx[y * W + x];
        if (k >= 1 && k <= 7 && !solid(x + scx + 48, y + scy + 16)) out[y * W + x] = orig[y * W + x];
      }
    }
  }

  // ---- state for the UI ----
  str(off, n) { let s = ''; for (let i = 0; i < n; i++) { const c = this.m.d8(off + i); if (!c) break; s += String.fromCharCode(c); } return s; }
  get stats() {
    const m = this.m;
    return {
      released: m.d16(this.sym.released), total: m.d16(this.sym.total),
      saved: m.d16(this.sym.home), active: m.d16(this.sym.inLevel),
      timeLeft: this.str(m.l2d(0x2835), 3),       // "m ss" digits as the game shows them
    };
  }
  get paused() { return this.m.d16(this.m.l2d(0x4c27)) === 8; }
  // Lemmings waiting for the player's second click: a roper (action 2Dh) or an
  // archer (5) in its aiming state ([+24h] = 2). Those are the only two actions
  // that read the mouse button (PROCESS 479Ch, 4D5Eh): the next click fires the
  // rope's hook or the arrow toward the cursor, or is refused if the game
  // doesn't accept that direction. With ready: also those still getting their
  // rope gun or bow ready ([+24h] = 0, 15-20 frames after the skill is given),
  // which ignore clicks until they aim. Record offsets.
  aimingLemmings(ready = false) {
    const m = this.m, L = this.sym.lemmings, out = [];
    for (let i = 0; i < 60; i++) {
      const b = L + i * 0x42, x = m.d16(b); if (x === 0xffff || !x) continue;
      const act = m.d16(b + 0x10), sub = m.d16(b + 0x24);
      if ((act === 0x2d || act === 5) && (sub === 2 || ready && sub === 0)) out.push(b);
    }
    return out;
  }
  // Run game frames (lemmings moving, the cursor at x, y) until a roper or archer
  // that's getting ready is aiming, at most 60. Returns whether one is aiming.
  readyAim(x, y, step = inp => this.step(inp)) {
    for (let i = 0; i < 60 && !this.aimingLemmings().length && this.aimingLemmings(true).length && !this.finished; i++)
      step({ x, y, buttons: 0 });
    return this.aimingLemmings().length > 0;
  }
  // the selected panel button, if it's a skill that has uses left (0..7), else -1
  get readySkill() {
    const m = this.m, sel = m.d16(m.l2d(0x4c27));
    return sel < 8 && m.d8(this.sym.iconVals + sel) > 0 ? sel : -1;
  }
  // screen (0..319, 0..199) <-> level pixels
  get view() {
    const m = this.m, MAP = this.sym.map, sg = v => v << 16 >> 16;
    return { dx: sg(m.d16(MAP)) + 48, dy: sg(m.d16(MAP + 2)) + 16, viewH: 168 };
  }
  // Is there a lemming that CheckCursor would consider at screen point x, y
  // (the same hit box test as PROCESS baa9h, and the direction filter)?
  lemmingAt(x, y, dir = 0) {
    const m = this.m, L = this.sym.lemmings, v = this.view, sg = w => w << 16 >> 16;
    if (y >= v.viewH) return false;
    const wx = x + v.dx, wy = y + v.dy, n = m.d16(this.sym.released);
    for (let i = 0; i < n; i++) {
      const b = L + i * 0x42, lx = m.d16(b); if (lx === 0xffff) continue;
      const x0 = sg(lx + m.d16(b + 0x1a)), y0 = sg(m.d16(b + 2) + m.d16(b + 0x1c));
      if (x0 <= wx && x0 + sg(m.d16(b + 6)) >= wx && y0 <= wy && y0 + sg(m.d16(b + 8)) >= wy && (!dir || sg(m.d16(b + 4)) === dir)) return true;
    }
    return false;
  }

  // ---- snapshots (for rewind) ----
  snapshot() { return { m: this.m.snapshot(), frame: this.frame, finished: this.finished }; }
  restore(s) { this.m.restore(s.m); this.frame = s.frame; this.finished = s.finished; }
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
