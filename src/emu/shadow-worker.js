// Skill shadows' look-ahead, off the page's thread (see shadow.js). It keeps
// its own sandbox copy of the game, made from the game files and the booted
// game's state that the page sends once.
//   page -> worker  { type: 'init', files, bootSnap }
//                   { type: 'job', id, hover, frame, input, snap }   (a newer job replaces the current one)
//                   { type: 'cancel' }
//   worker -> page  { type: 'result', id, r }   (r as ShadowEngine.collect; the last one has r.done)
import { L2Game } from './game.js';
import { ShadowEngine } from './shadow.js';

const SLICE_MS = 25;          // work between progress reports (and checks for a newer job)
let engine = null, job = null;

// yield to the message queue without setTimeout's clamping
const ch = new MessageChannel();
ch.port1.onmessage = () => work();
const later = () => ch.port2.postMessage(0);

self.onmessage = e => {
  const d = e.data;
  if (d.type === 'init') engine = new ShadowEngine(L2Game.sandbox(d.files, d.bootSnap));
  else if (d.type === 'cancel') job = null;
  else if (d.type === 'job') {
    let j;
    try { j = engine.start(d.snap, d.hover, d.frame, d.input); }
    catch (err) { console.warn('skill shadow failed', err); j = { hover: d.hover, frame: d.frame, done: true, none: true, failed: true, path: [] }; }
    j.id = d.id;
    const fresh = !job;
    job = j;
    if (fresh) later();
  }
};

function work() {
  const j = job; if (!j) return;
  if (!j.none) engine.run(j, SLICE_MS);
  if (job !== j) { later(); return; }          // (can't happen while run() is synchronous; kept for safety)
  const r = j.none ? { hover: j.hover, frame: j.frame, done: true, none: true, path: new Int16Array(0), added: new Int16Array(0), removed: new Int16Array(0), proj: new Int16Array(0) } : engine.collect(j);
  self.postMessage({ type: 'result', id: j.id, r }, [r.path.buffer, r.added.buffer, r.removed.buffer, r.proj.buffer]);
  if (j.done) job = null; else later();
}
