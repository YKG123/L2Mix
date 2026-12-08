// Skill shadows (like NeoLemmix): while a skill is selected and the cursor is
// over a lemming, show what that skill would do: the bridge a builder lays,
// the tunnel a basher or miner digs, the hole a digger or bomber makes, the
// glue or sand a pourer leaves, the path a jumper or climber takes, where a
// bazooka's rocket or a mortar's shell blows a hole, and so on.
//
// L2Mix doesn't guess this. A sandbox copy of the emulated game starts from the
// current frame, clicks where the player would click (so the game's own
// CheckCursor picks the lemming and decides whether the skill can be given),
// and then runs the game logic ahead with every other lemming standing still.
// What the shadow shows is the difference that one lemming makes to the
// terrain, plus where it walks.
//
// The look-ahead runs in a Web Worker (shadow-worker.js) when it can, so it
// gets a whole core and the game being played never stutters. Without a
// worker it runs here in short slices. Either way a new shadow grows on
// screen while it's being worked out.

const MAX_FRAMES = 2400;     // longest look-ahead (about 2¼ minutes of game time)
const WALK_FRAMES = 100;     // a skill that doesn't change the action right away (climber,
                             // floater, bomber's fuse, ...): how long to follow the lemming
const STILL_FRAMES = 40;     // standing still, doing the same thing this long (blocker...): done
const SETTLE_FRAMES = 20;    // the lemming's work is over only once the terrain, the game's
                             // flying fill pixels (glue, sand, filler) and its projectiles
                             // (rockets, shells...) stayed unchanged this long
const CHECK_EVERY = 2;       // frames between those checks

// The look-ahead itself, on a sandbox game (L2Game.sandbox()).
export class ShadowEngine {
  constructor(g) {
    this.g = g;
    const m = g.m, P = m.mods.find(x => x.file === 'PROCESS.RKO').dataBase;
    this.P = P;
    // L2.RKO FillTable (b1eah..b98bh): the streams of fill pixels in flight, each
    // a header and {x, y, moving} entries. While glue or sand still falls or
    // slides, something in here changes every frame.
    try {
      const f = m.sym('FillTable'), end = m.sym('SCROLLflags');
      this.fill = f.seg === end.seg && end.off > f.off && end.off - f.off < 0x1000 ? [f.seg * 16 + f.off, end.off - f.off] : null;
    } catch { this.fill = null; }
    // PROCESS.RKO's table of things in flight (data 74h: 10 records of 20h bytes,
    // [+1Ah] set while one is in use; cleared at a74h, taken at a5f5h): the
    // bazooka's rocket, the mortar's shell, arrows, spears... A projectile can
    // fly for a while after the lemming has gone back to walking, and only
    // then hits the terrain, so while it moves the shadow isn't finished.
    this.proj = [0x800 + P + 0x74, 10 * 0x20];    // (DGROUP is at segment 80h)
  }

  // snap: the game being played (L2Game.snapshot()); input: the player's cursor.
  start(snap, hover, frame, input) {
    const g = this.g, m = g.m;
    g.restore(snap);
    g.hookLoadedDrivers();
    g.fast = true; g.only = null; g.finished = false;
    const P = this.P;
    const stride = m.d16(P + 2), mseg = m.d16(P + 8), mapH = m.d16(g.sym.map + 6);
    const maskAt = mseg * 16, maskLen = stride * mapH;
    const before = m.mem.slice(maskAt, maskAt + maskLen);
    // the player's click, as two held frames (like a click while paused)
    g.lastAssigned = null;
    const inp = { x: input.x, y: input.y, buttons: 1, dir: input.dir, hold: 1 };
    g.step(inp); g.step({ ...inp, buttons: 0 });
    const L = g.lastAssigned;
    const j = { hover, frame, done: false, frames: 0, path: [], target: L, before, maskAt, maskLen, stride,
      leftAction: false, still: 0, lastAct: -1, walkAt: -1, lastChange: 0, seen: null, seenFill: null };
    if (L === null) { j.done = true; j.none = true; return j; }
    j.action0 = m.d16(L + 0x10);
    j.path.push(m.d16(L), m.d16(L + 2));
    j.seen = m.mem.slice(maskAt, maskAt + maskLen);
    if (this.fill) j.seenFill = this.fillBytes().slice();
    j.seenProj = this.projBytes().slice();
    g.only = L;
    return j;
  }

  fillBytes() { const [a, n] = this.fill; return this.g.m.mem.subarray(a, a + n); }
  projBytes() { const [a, n] = this.proj; return this.g.m.mem.subarray(a, a + n); }

  // Did the terrain or a fill pixel change since the last check?
  changed(j) {
    const mem = this.g.m.mem;
    let ch = false;
    if (j.seenFill) {
      const now = this.fillBytes(), was = j.seenFill;
      for (let i = 0; i < now.length; i++) if (now[i] !== was[i]) { was.set(now); ch = true; break; }
    }
    {
      const now = this.projBytes(), was = j.seenProj;
      for (let i = 0; i < now.length; i++) if (now[i] !== was[i]) { was.set(now); ch = true; break; }
    }
    const was = j.seen, base = j.maskAt;
    for (let i = 0; i < was.length; i++) if (mem[base + i] !== was[i]) { was.set(mem.subarray(base, base + was.length)); ch = true; break; }
    return ch;
  }

  advance(j, n) {
    const g = this.g, m = g.m, L = j.target;
    for (let i = 0; i < n && !j.done; i++) {
      if (!g.step({ x: 0, y: 0, buttons: 0, dir: 0 })) { j.done = true; break; }
      j.frames++;
      const x = m.d16(L), y = m.d16(L + 2), act = m.d16(L + 0x10);
      if (x === 0xffff) { j.done = true; break; }            // died or got home
      if (j.frames % CHECK_EVERY === 0 && this.changed(j)) j.lastChange = j.frames;
      const settled = j.frames - j.lastChange >= SETTLE_FRAMES;
      const p = j.path, n0 = p.length;
      j.still = p[n0 - 2] === x && p[n0 - 1] === y && act === j.lastAct ? j.still + 1 : 0;
      j.lastAct = act;
      p.push(x, y);
      if (act !== 0) j.leftAction = true;
      // standing still doing the same thing (a blocker), with nothing it made still moving
      if (j.still >= STILL_FRAMES && settled) j.done = true;
      // back to walking after doing something else, or walked for a while without
      // ever doing anything else: the path ends here, but what it made (bricks,
      // glue, sand...) may still be falling or sliding, so wait for that
      if (act === 0 && (j.leftAction || j.frames >= WALK_FRAMES) && j.walkAt < 0) j.walkAt = p.length;
      if (j.walkAt >= 0 && settled) j.done = true;
      if (j.frames >= MAX_FRAMES) j.done = true;
    }
  }

  // What to draw: the path so far and the terrain the lemming added / removed,
  // as flat world-pixel lists [x0, y0, x1, y1, ...].
  collect(j) {
    const r = { hover: j.hover, frame: j.frame, done: j.done, none: !!j.none || !!j.failed, frames: j.frames,
      path: null, added: null, removed: null };
    const path = j.walkAt >= 0 ? j.path.slice(0, j.walkAt) : j.path;
    r.path = Int16Array.from(path);
    const added = [], removed = [];
    if (!r.none) {
      const mem = this.g.m.mem, b = j.before, base = j.maskAt, st = j.stride;
      for (let i = 0; i < j.maskLen; i++) {
        const now = mem[base + i], was = b[i];
        if (now === was) continue;
        const y = (i / st) | 0, x0 = (i - y * st) * 8;
        for (let k = 0; k < 8; k++) {
          const bit = 0x80 >> k, a = was & bit, c = now & bit;
          if (a && !c) removed.push(x0 + k, y);
          else if (!a && c) added.push(x0 + k, y);
        }
      }
    }
    r.added = Int16Array.from(added); r.removed = Int16Array.from(removed);
    return r;
  }

  // Work on a job for at most `ms` milliseconds.
  run(j, ms) {
    const t0 = performance.now();
    try {
      while (!j.done && performance.now() - t0 < ms) this.advance(j, 8);
    } catch (e) {
      console.warn('skill shadow failed', e);
      j.done = true; j.failed = true;
    }
  }
}

// The memory buffers of a fresh snapshot, to hand to the worker without copying.
function snapshotBuffers(s) {
  const out = [];
  for (const a of s.m.mem) out.push(a.buffer);
  for (const p of s.m.vga.planes) out.push(p.buffer);
  return out;
}

// What the UI talks to. makeWorker: () => Worker | null.
export class ShadowSim {
  constructor(game, makeWorker = null) {
    this.main = game;
    this.shown = null;        // what to draw: { hover, frame, done, none, path, added, removed }
    this.worker = null;
    this.engine = null;       // in-page fallback
    this.job = null;          // in-page: the look-ahead being worked on
    this.pending = null;      // worker: { id, hover } of the look-ahead it's working on
    this.id = 0;
    if (makeWorker) {
      try { this.worker = makeWorker(); } catch (e) { console.warn('skill shadows: no worker', e); }
      if (this.worker) {
        this.worker.onmessage = e => this.onResult(e.data);
        this.worker.onerror = e => { console.warn('skill shadows: worker failed, working them out here', e.message || e); this.dropWorker(); };
        this.worker.postMessage({ type: 'init', files: game.m.files, bootSnap: game.bootSnap });
      }
    }
  }

  dropWorker() {
    this.worker?.terminate(); this.worker = null;
    const p = this.pending; this.pending = null;
    if (p) this.shown = null;
  }

  // hover: what the player points at (cursor, skill, direction select);
  // frame: the game frame it's for. While the game runs, the shadow for the
  // same hover is worked out again for newer frames; the last finished one
  // stays on screen meanwhile, so the shadow doesn't flicker.
  request(hover, frame, input) {
    const busy = this.worker ? this.pending : this.job;
    if (busy && busy.hover === hover) return;                 // keep working on it
    if (!busy && this.shown?.hover === hover && this.shown.frame === frame) return;
    if (this.shown?.hover !== hover) this.shown = null;
    const snap = this.main.snapshot();
    if (this.worker) {
      const id = ++this.id;
      this.pending = { id, hover };
      this.worker.postMessage({ type: 'job', id, hover, frame, input, snap }, snapshotBuffers(snap));
    } else {
      this.engine ||= new ShadowEngine(this.main.sandbox());
      this.job = this.engine.start(snap, hover, frame, input);
    }
  }

  cancel() {
    if (this.pending) this.worker.postMessage({ type: 'cancel' });
    this.pending = null; this.job = null; this.shown = null;
  }

  onResult(d) {
    if (d.type !== 'result' || !this.pending || d.id !== this.pending.id) return;
    this.show(d.r);
    if (d.r.done) this.pending = null;
  }

  // a new hover grows on screen as it's worked out; a newer frame of the
  // same hover replaces the old shadow once it's complete
  show(r) { if (r.done || !this.shown || this.shown.hover !== r.hover) this.shown = r; }

  // In-page fallback: work on the current job for at most `ms` milliseconds.
  work(ms) {
    const j = this.job; if (!j || this.worker) return;
    this.engine.run(j, ms);
    this.show(this.engine.collect(j));
    if (j.done) this.job = null;
  }
}

const SH_ADD = [rgbInt(255, 255, 255), rgbInt(255, 240, 150)], SH_DEL = rgbInt(255, 96, 192), SH_PATH = rgbInt(120, 232, 255);
function rgbInt(r, g, b) { return 0xff000000 | (b << 16) | (g << 8) | r; }
// Pixels of a list with a neighbour missing from it (its outline), worked out once per shadow.
function outline(list) {
  const set = new Set(); for (let i = 0; i < list.length; i += 2) set.add(list[i] * 65536 + list[i + 1]);
  const edge = new Uint8Array(list.length >> 1);
  for (let i = 0; i < list.length; i += 2) {
    const k = list[i] * 65536 + list[i + 1];
    edge[i >> 1] = !set.has(k - 65536) || !set.has(k + 65536) || !set.has(k - 1) || !set.has(k + 1) ? 1 : 0;
  }
  return edge;
}
// Draw a shadow over the game picture (buf: W x 200 RGBA words).
export function drawShadow(buf, game, r, W = 320) {
  if (!r || r.none) return;
  const v = game.view, H = v.viewH;
  const put = (wx, wy, c) => { const x = wx - v.dx, y = wy - v.dy; if (x >= 0 && y >= 0 && x < W && y < H) buf[y * W + x] = c; };
  const shade = (wx, wy, f) => {
    const x = wx - v.dx, y = wy - v.dy; if (x < 0 || y < 0 || x >= W || y >= H) return;
    const c = buf[y * W + x]; buf[y * W + x] = 0xff000000 | ((((c >> 16) & 255) * f) << 16) | ((((c >> 8) & 255) * f) << 8) | ((c & 255) * f);
  };
  r.delEdge ||= outline(r.removed);
  r.addEdge ||= outline(r.added);
  // path: a dot every other frame at the lemming's feet
  for (let i = 2; i < r.path.length; i += 4) put(r.path[i], r.path[i + 1], SH_PATH);
  // removed terrain: darkened, with an outline
  for (let i = 0; i < r.removed.length; i += 2) {
    const wx = r.removed[i], wy = r.removed[i + 1];
    if (r.delEdge[i >> 1]) put(wx, wy, SH_DEL); else shade(wx, wy, 0.45);
  }
  // added terrain (bricks, fill, ...): dotted, with an outline
  for (let i = 0; i < r.added.length; i += 2) {
    const wx = r.added[i], wy = r.added[i + 1];
    if (r.addEdge[i >> 1]) put(wx, wy, SH_ADD[0]); else if ((wx + wy) & 1) put(wx, wy, SH_ADD[1]);
  }
}
