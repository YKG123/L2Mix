// Drives headless Chromium over the DevTools protocol to smoke-test L2Mix.html.
// usage: node tools/browser-test.mjs <Lemm2 dir> <outdir>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const [lemm = '../Lemm2', outDir = '/tmp/l2test'] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const page = process.env.PAGE || ('file://' + path.resolve(path.dirname(new URL(import.meta.url).pathname), '../L2Mix.html'));
const prof = fs.mkdtempSync('/tmp/l2prof-');
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9333', `--user-data-dir=${prof}`, '--window-size=1100,800', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0; const pend = new Map(); const logs = [];
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.result.value;
const shot = async name => { const r = await send('Page.captureScreenshot'); fs.writeFileSync(path.join(outDir, name), Buffer.from(r.result.data, 'base64')); };
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(t => t.type === 'page'); } catch {} }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.push('EXC: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)); };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: page }); await sleep(2500);
  const doc = await send('DOM.getDocument');
  const q = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#pick-folder' });
  await send('DOM.setFileInputFiles', { nodeId: q.result.nodeId, files: [path.resolve(lemm)] });
  for (let i = 0; i < 60; i++) { await sleep(500); if (await ev(`!document.querySelector('#screen-menu').classList.contains('hidden')`)) break; }
  console.log('status:', await ev(`document.querySelector('#load-status').textContent`));
  await shot('1-menu.png');
  // open the second classic level
  await ev(`[...document.querySelectorAll('#tribes li')].find(l => l.title === ${JSON.stringify(process.env.LEVEL || 'LEVEL001.DAT')}).click()`);
  for (let i = 0; i < 40; i++) { await sleep(500); if (await ev(`document.querySelector('#overlay').classList.contains('hidden')`)) break; }
  await sleep(4000);
  await shot('2-playing.png');
  const key = async (code, type) => send('Input.dispatchKeyEvent', { type, code, key: code, windowsVirtualKeyCode: { ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, Digit3: 51, Space: 32 }[code] || 0 });
  const scroll = () => ev(`(() => { const m = window.__l2game?.m; return m ? m.d16(window.__l2game.sym.map) + ',' + m.d16(window.__l2game.sym.map + 2) : 'n/a'; })()`);
  console.log('scroll before', await scroll());
  await key('ArrowRight', 'keyDown'); await sleep(1500); await key('ArrowRight', 'keyUp');
  console.log('scroll after right arrow', await scroll());
  await key('Digit3', 'keyDown'); await key('Digit3', 'keyUp'); await sleep(400);
  await shot('3-skill.png');
  console.log('audio', await ev(`(() => { const a = window.__l2audio; return a.ctx ? a.ctx.state + ' sr ' + a.ctx.sampleRate + ' queued ahead ' + (a.nextTime - a.ctx.currentTime).toFixed(3) + 's, log on ' + window.__l2game.m.sound.logEnabled : 'no context'; })()`));
  await ev(`(() => { const e = new KeyboardEvent('keydown', { code: 'Minus' }); window.dispatchEvent(e); })()`); await sleep(300);
  await shot('4-rewound.png');
  // walk the mouse from the game down onto the "forward 1 frame" button and click it repeatedly
  const ui = JSON.parse(await ev(`JSON.stringify(document.querySelector('#ui').getBoundingClientRect())`));
  const rect = JSON.parse(await ev(`JSON.stringify(document.querySelector('#view').getBoundingClientRect())`));
  const k = rect.width / 320;
  const fx = ui.left + (3 + 3 * 21 + 9) * k, fy = ui.top + 20 * k;     // the 4th button (forward 1 frame), see panel.js
  await key('Space', 'keyDown'); await key('Space', 'keyUp');
  const y0 = rect.top + 100 * k;
  for (let y = y0; y <= fy; y += 7) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fx, y });
  const before = await scroll();
  for (let i = 0; i < 10; i++) for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: fx, y: fy, button: 'left', clickCount: 1 });
  await sleep(300);
  console.log('frame-step x10 from the strip: scroll', before, '->', await scroll(), 'frame', await ev(`window.__l2game.frame`));
  // still paused: hold an arrow key, the view should scroll while lemmings stay put
  const outBefore = await ev(`JSON.stringify(window.__l2game.stats)`), sc0 = await scroll();
  await key('ArrowLeft', 'keyDown'); await sleep(1200); await key('ArrowLeft', 'keyUp'); await sleep(200);
  console.log('paused + left arrow: scroll', sc0, '->', await scroll(), '| game state unchanged', outBefore === await ev(`JSON.stringify(window.__l2game.stats)`), '| paused', await ev(`document.querySelector('#ui') && true`));
  await shot('5-paused-scroll.png');
  // clear physics view: C key toggles it, the panel button lights up
  await key('KeyC', 'keyDown'); await key('KeyC', 'keyUp'); await sleep(300);
  await shot('6-physics.png');
  await key('KeyC', 'keyDown'); await key('KeyC', 'keyUp'); await sleep(300);
  console.log('physics toggled back off', await ev(`localStorage.getItem('l2mix-physics') === ''`));
  // skill shadow: with a skill selected, point at a lemming (still paused)
  const tgt = JSON.parse(await ev(`(() => { const g = window.__l2game, m = g.m, L = g.sym.lemmings, v = g.view;
    for (let i = 0; i < 60; i++) { const b = L + i * 0x42, x = m.d16(b); if (x === 0xffff || !x) continue;
      const sx = x - v.dx, sy = m.d16(b + 2) - v.dy - 4; if (sx > 4 && sx < 316 && sy > 4 && sy < 160 && g.lemmingAt(sx, sy)) return JSON.stringify([sx, sy]); } return 'null'; })()`));
  console.log('ready skill', await ev(`window.__l2game.readySkill`), 'lemming at', tgt);
  if (tgt) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.left + (tgt[0] + .5) * k, y: rect.top + (tgt[1] + .5) * k });
    await sleep(1000);
    console.log('shadow', await ev(`(() => { const r = window.__l2shadow.shown; return r ? JSON.stringify({ none: r.none, done: r.done, path: r.path.length / 2, added: r.added.length / 2, removed: r.removed.length / 2 }) : 'none shown'; })()`));
    await shot('7-shadow.png');
    await key('KeyX', 'keyDown'); await sleep(300); await shot('8-dirselect.png');
    console.log('with X held: shadow', await ev(`JSON.stringify(window.__l2shadow.shown && { none: window.__l2shadow.shown.none })`));
    await key('KeyX', 'keyUp');
  }
} finally { console.log(logs.slice(0, 20).join('\n')); ws?.close(); chrome.kill(); }
