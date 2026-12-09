// Timeline for the emulated game: per-frame input recording, rewind via
// snapshots + re-simulation, and replays.  Inputs are mouse states in screen
// coordinates; recording only stores frames where the input changed.
import { compactSnapshot, expandSnapshot } from './machine.js';

const SNAP_EVERY = 20;       // frames between snapshots
const KEEP_DENSE = 60;       // recent snapshots kept at full density

export class EmuSession {
  constructor(game) {
    this.g = game;
    this.base = game.m.snapshot();
    this.snaps = new Map([[0, { m: this.base, finished: false }]]);
    this.inputs = [];         // sorted [{f, x, y, b, k, h, d}]  (k: arrow-key scroll bits, h: frame run with the game paused,
                              //  d: direction select, 1 right-facing only / -1 left-facing only)
    this.live = { x: 160, y: 80, b: 0 };
  }
  get frame() { return this.g.frame; }
  get finished() { return this.g.finished; }
  get replayEnd() { return this.inputs.length ? this.inputs[this.inputs.length - 1].f : 0; }
  get inReplay() { return this.inputs.some(i => i.f >= this.frame && i.b); }

  inputAt(f) {
    // last recorded input at or before frame f
    let lo = 0, hi = this.inputs.length - 1, r = null;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (this.inputs[mid].f <= f) { r = this.inputs[mid]; lo = mid + 1; } else hi = mid - 1; }
    return r || { x: 160, y: 80, b: 0, k: 0, h: 0, d: 0 };
  }

  // Advance one frame. If `live` is given it's recorded (cutting off any
  // future part of the replay when it differs from what was recorded).
  step(live) {
    if (this.g.finished) return false;
    const f = this.frame;
    let inp;
    if (live) {
      const rec = this.inputAt(f);
      const ahead = this.inputs.length && this.inputs[this.inputs.length - 1].f >= f;
      const same = rec.x === live.x && rec.y === live.y && rec.b === live.b && (rec.k | 0) === (live.k | 0) && (rec.h | 0) === (live.h | 0) && (rec.d | 0) === (live.d | 0);
      if (!same || !ahead) {
        // snapshots past f were made with other input (a replay's, or the last input held
        // on by stepping past the end of the recording): they no longer hold
        if (!same) this.truncate(f);
        if (!same) this.inputs.push({ f, x: live.x, y: live.y, b: live.b, k: live.k | 0, h: live.h | 0, d: live.d | 0 });
      }
      inp = live;
    } else inp = this.inputAt(f);
    this.g.step({ x: inp.x, y: inp.y, buttons: inp.b, scroll: inp.k | 0, hold: inp.h | 0, dir: inp.d | 0 });
    const nf = this.frame;
    if (nf % SNAP_EVERY === 0 && !this.snaps.has(nf)) { this.snaps.set(nf, { m: compactSnapshot(this.g.m.snapshot(), this.base), finished: this.g.finished }); this.prune(); }
    return true;
  }

  truncate(f) {
    this.inputs = this.inputs.filter(i => i.f < f);
    for (const k of [...this.snaps.keys()]) if (k > f) this.snaps.delete(k);
  }

  prune() {
    const ks = [...this.snaps.keys()].sort((a, b) => a - b);
    const dense = new Set(ks.slice(-KEEP_DENSE));
    for (const k of ks) if (k && !dense.has(k) && k % (SNAP_EVERY * 10)) this.snaps.delete(k);
  }

  // Jump to frame `target` (replaying recorded inputs).
  seek(target) {
    target = Math.max(0, target | 0);
    let best = 0;
    for (const k of this.snaps.keys()) if (k <= target && k > best) best = k;
    if (!(target >= this.frame && target - this.frame <= target - best)) {
      const s = this.snaps.get(best);
      this.g.m.restore(expandSnapshot(s.m, this.base));
      this.g.frame = best; this.g.finished = s.finished;
    }
    while (this.frame < target && !this.g.finished) this.step(null);
  }

  // Save states: the whole machine at this frame, plus the replay as it is now
  // (including any part of it ahead of this frame).
  saveState() {
    return { frame: this.frame, finished: this.g.finished, m: compactSnapshot(this.g.m.snapshot(), this.base), inputs: this.inputs.map(i => ({ ...i })) };
  }
  loadState(st) {
    // rewind snapshots up to the first frame where the two replays differ stay valid
    // (a snapshot at frame k only depends on the inputs of frames before k)
    const a = this.inputs, b = st.inputs, n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i].f === b[i].f && a[i].x === b[i].x && a[i].y === b[i].y && a[i].b === b[i].b && a[i].k === b[i].k && a[i].h === b[i].h && a[i].d === b[i].d) i++;
    const div = i < n ? Math.min(a[i].f, b[i].f) : i < a.length ? a[i].f : i < b.length ? b[i].f : Infinity;
    for (const k of [...this.snaps.keys()]) if (k > div) this.snaps.delete(k);
    this.inputs = b.map(x => ({ ...x }));
    this.g.m.restore(expandSnapshot(st.m, this.base));
    this.g.frame = st.frame; this.g.finished = st.finished;
  }

  toReplay() {
    return { format: 'L2Mix-emu-replay', version: 1, level: this.g.level, levelName: this.g.levelName, lemmings: this.g.lemmings, inputs: this.inputs };
  }
  loadReplay(r) {
    this.inputs = (r.inputs || []).map(i => ({ f: i.f, x: i.x, y: i.y, b: i.b, k: i.k | 0, h: i.h | 0, d: i.d | 0 }));
    this.seek(0);
  }
}
