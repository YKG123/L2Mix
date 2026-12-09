// Rebindable controls. A binding is a key, by its physical position
// (KeyboardEvent.code), with optional modifiers ("Ctrl+KeyS"), or a mouse
// button: "Mouse3" (middle), "Mouse4" (back), "Mouse5" (forward). A modifier
// key on its own ("ShiftLeft") is a key like any other. Held actions
// (scrolling, direction select, rewind) only look at the key, not modifiers.
// Changes are kept in localStorage; only actions that differ from the
// defaults are stored, so new defaults in later versions still arrive.

export const ACTIONS = [
  { id: 'scrollLeft', label: 'Scroll left', held: true, keys: ['ArrowLeft'] },
  { id: 'scrollRight', label: 'Scroll right', held: true, keys: ['ArrowRight'] },
  { id: 'scrollUp', label: 'Scroll up', held: true, keys: ['ArrowUp'] },
  { id: 'scrollDown', label: 'Scroll down', held: true, keys: ['ArrowDown'] },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map(i => ({ id: 'skill' + i, label: `Skill ${i} on the game’s panel`, keys: ['Digit' + i, 'Numpad' + i] })),
  { id: 'fan', label: 'Fan (the game’s fan button)', keys: ['KeyW'] },
  { id: 'dirLeft', label: 'Only pick left-facing lemmings (hold)', held: true, keys: ['KeyZ'] },
  { id: 'dirRight', label: 'Only pick right-facing lemmings (hold)', held: true, keys: ['KeyX'] },
  { id: 'pause', label: 'Pause', keys: ['Space', 'KeyP'] },
  { id: 'back1', label: 'Step one frame back', keys: ['Comma'] },
  { id: 'fwd1', label: 'Step one frame forward', keys: ['Period'] },
  { id: 'back10', label: 'Skip one second back', keys: ['Minus'] },
  { id: 'fwd10', label: 'Skip one second forward', keys: ['Equal'] },
  { id: 'rewind', label: 'Rewind (hold)', held: true, keys: ['Backspace'] },
  { id: 'ff', label: 'Fast forward ×4', keys: ['KeyF'] },
  { id: 'restart', label: 'Restart, keeping the replay (an opened level file is read again)', keys: ['KeyR'] },
  { id: 'shadow', label: 'Skill shadows on/off', keys: ['KeyS'] },
  { id: 'phys', label: 'Clear physics view on/off', keys: ['KeyC'] },
  { id: 'sound', label: 'Sound on/off', keys: ['KeyM'] },
  { id: 'saveState', label: 'Save state (next free slot; the oldest when all are full)', keys: ['KeyQ'] },
  { id: 'loadState', label: 'Load state (the one last saved or loaded)', keys: ['KeyE'] },
  { id: 'states', label: 'Save state list', keys: ['KeyT'] },
  { id: 'save', label: 'Save replay', keys: ['Ctrl+KeyS'] },
  { id: 'load', label: 'Load replay', keys: ['Ctrl+KeyO'] },
  { id: 'help', label: 'Controls (this window)', keys: ['KeyH', 'Slash'] },
  { id: 'menu', label: 'Level select', keys: ['Escape'] },
];
const BY_ID = new Map(ACTIONS.map(a => [a.id, a]));
const STORE = 'l2mix-keys';
const MOD_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)$/;

let bindings = {};          // id -> [binding]
let lookup = new Map();     // binding -> id
const listeners = new Set();

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { }
  bindings = {};
  for (const a of ACTIONS) bindings[a.id] = Array.isArray(saved[a.id]) ? saved[a.id].filter(b => typeof b === 'string') : [...a.keys];
  reindex();
}
function reindex() {
  lookup = new Map();
  for (const a of ACTIONS) for (const b of bindings[a.id]) if (!lookup.has(b)) lookup.set(b, a.id);
  for (const f of listeners) f();
}
function persist() {
  const out = {};
  for (const a of ACTIONS) if (JSON.stringify(bindings[a.id]) !== JSON.stringify(a.keys)) out[a.id] = bindings[a.id];
  localStorage.setItem(STORE, JSON.stringify(out));
  reindex();
}
load();

export const onBindingsChange = f => listeners.add(f);
export const bindingsOf = id => bindings[id] || [];

// The binding a key press makes ("Ctrl+Shift+KeyS"); a modifier key alone is just its code.
export function comboOf(e) {
  if (MOD_CODES.test(e.code)) return e.code;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta'].filter(Boolean);
  return [...mods, e.code].join('+');
}
export const mouseBinding = button => ({ 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' })[button] || null;
const codeOf = b => b.split('+').pop();

// The action a key press triggers. With Shift or Alt held (say, because one
// is bound to something held) an unbound combination falls back to the bare
// key; with Ctrl or Meta it doesn't, so the browser's own shortcuts still work.
export function actionFor(combo) {
  if (lookup.has(combo)) return lookup.get(combo);
  const parts = combo.split('+');
  if (parts.some(p => p === 'Ctrl' || p === 'Meta')) return null;
  return lookup.get(parts.pop()) ?? null;
}
// Is a held action's key down? `down`: the set of codes / mouse bindings currently pressed.
export const isHeld = (id, down) => bindingsOf(id).some(b => down.has(codeOf(b)));
// Does releasing `code` end the held action `id`?
export const releases = (id, code) => bindingsOf(id).some(b => codeOf(b) === code);

export function addBinding(id, b) {
  const a = BY_ID.get(id); if (!a) return;
  if (a.held) b = codeOf(b);                     // held actions ignore modifiers
  for (const k of Object.keys(bindings)) bindings[k] = bindings[k].filter(x => x !== b);   // one action per binding
  bindings[id].push(b);
  persist();
}
export function removeBinding(id, b) { bindings[id] = bindingsOf(id).filter(x => x !== b); persist(); }
export function resetBindings() { localStorage.removeItem(STORE); load(); }

// "Ctrl+KeyS" -> "Ctrl+S". Uses the keyboard's own layout where the browser tells it.
let layout = null;
navigator.keyboard?.getLayoutMap?.().then(m => { layout = m; for (const f of listeners) f(); }).catch(() => { });
const NAMES = {
  Space: 'Space', Backspace: 'Backspace', Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', CapsLock: 'Caps Lock',
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Comma: ',', Period: '.', Minus: '-', Equal: '=',
  Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backquote: '`',
  ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl',
  AltLeft: 'Left Alt', AltRight: 'Right Alt', MetaLeft: 'Left Meta', MetaRight: 'Right Meta',
  Mouse3: 'Middle click', Mouse4: 'Mouse back', Mouse5: 'Mouse forward',
  PageUp: 'Page Up', PageDown: 'Page Down', Home: 'Home', End: 'End', Insert: 'Insert', Delete: 'Delete',
};
function codeName(c) {
  if (NAMES[c]) return NAMES[c];
  const l = layout?.get(c);
  if (l && l.trim()) return l.toUpperCase();
  let m;
  if ((m = /^Key(.)$/.exec(c)) || (m = /^Digit(.)$/.exec(c))) return m[1];
  if ((m = /^Numpad(.+)$/.exec(c))) return 'Num ' + m[1];
  return c;
}
export const bindingName = b => { const p = b.split('+'); return [...p.slice(0, -1), codeName(p[p.length - 1])].join('+'); };
export const keysLabel = id => bindingsOf(id).map(bindingName).join(' / ');
