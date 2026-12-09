// Play one level file in L2Mix straight from the command line, e.g. from a
// level editor's "test" button:
//
//   node tools/playtest.mjs path/to/LEVEL.DAT [--game <Lemmings 2 folder>] [--port 8642] [--no-open]
//   node tools/playtest.mjs [--game ...]       just L2Mix, on http://127.0.0.1:8642/
//
// (A page served from there remembers where level packs came from, so "Read again from disk"
// works after a reload, which Chrome doesn't allow for L2Mix.html opened from disk. Keep to
// the same port: the browser keeps the game files, packs and results per address.)
// Serves L2Mix.html on http://127.0.0.1:<port>/ and opens it in the browser with
// the level. The page reads the file from disk again on every Restart (R), so
// save in the editor and press R to try the change. If a playtest server is
// already running on the port, the level is handed to it and this command exits:
// an L2Mix page that server opened switches to the new level (no new tab), or,
// if none is open any more, the browser opens one.
//
// The browser keeps the game files per address, so the first time it asks for
// the Lemmings 2 folder (or give --game and it's found by itself).
// Only L2Mix.html, the game folder and the level files you name are served,
// and only to this computer.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); if (i < 0) return def; const v = args[i + 1]; args.splice(i, 2); return v; };
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const port = +opt('--port', 8642);
const gameDir = opt('--game', null);
const noOpen = flag('--no-open');
const levelArg = args[0];
if (args.length > 1) {
  console.error('usage: node tools/playtest.mjs <level file> [--game <Lemmings 2 folder>] [--port 8642] [--no-open]');
  process.exit(2);
}
const levelPath = levelArg ? path.resolve(levelArg) : null;
if (levelPath && !fs.existsSync(levelPath)) { console.error('No such file: ' + levelPath); process.exit(1); }
if (levelPath && !/\.dat$/i.test(levelPath)) { console.error('Level files end in .DAT: ' + levelPath); process.exit(1); }
const rootUrl = `http://127.0.0.1:${port}/L2Mix.html`;
// L2Mix.html: in the L2Mix folder (tools/..), or right next to this script
const here = path.dirname(new URL(import.meta.url).pathname);
const page = [path.join(root, 'L2Mix.html'), path.join(here, 'L2Mix.html')].find(f => fs.existsSync(f));
if (!page) { console.error('L2Mix.html is missing: put it next to playtest.mjs, or build it with: node tools/build.mjs'); process.exit(1); }

const HELLO = '/__l2mix-playtest';
const levels = new Map();      // id -> absolute path
const register = p => { for (const [id, q] of levels) if (q === p) return id; const id = crypto.randomBytes(6).toString('hex'); levels.set(id, p); return id; };
const levelUrl = id => `/level/${id}/${path.basename(levels.get(id) ?? '')}`;
const pageUrl = id => `http://127.0.0.1:${port}/L2Mix.html?file=${encodeURIComponent(levelUrl(id))}`;
// open L2Mix pages listening for new levels (server-sent events)
const pages = new Set();
const EVENTS = '/__l2mix-events';
setInterval(() => { for (const r of pages) r.write(': still here\n\n'); }, 25000).unref();

function openBrowser(url) {
  console.log(url);
  if (noOpen) return;
  const [cmd, a] = process.env.BROWSER ? [process.env.BROWSER, [url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  spawn(cmd, a, { stdio: 'ignore', detached: true }).on('error', () => console.log('Open that address in your browser.')).unref();
}

// Only answer requests addressed to this server by its own name (no DNS rebinding).
const okHost = h => h === `127.0.0.1:${port}` || h === `localhost:${port}`;
function sendFile(res, file, type) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}
// a path inside the game folder, matched without regard to case (game files are upper case)
function gameFile(rel) {
  let cur = path.resolve(gameDir);
  for (const part of rel.split('/').filter(Boolean)) {
    if (part === '..' || part === '.') return null;
    let names; try { names = fs.readdirSync(cur); } catch { return null; }
    const hit = names.find(n => n === part) ?? names.find(n => n.toLowerCase() === part.toLowerCase());
    if (!hit) return null;
    cur = path.join(cur, hit);
  }
  return cur;
}

const server = http.createServer((req, res) => {
  if (!okHost(req.headers.host)) { res.writeHead(403); res.end(); return; }
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = decodeURIComponent(url.pathname);
  if (p === HELLO && req.method === 'POST') {
    // another playtest command hands over its level
    let body = '';
    req.on('data', c => body += c).on('end', () => {
      let file; try { file = JSON.parse(body).file; } catch { }
      if (typeof file !== 'string' || !path.isAbsolute(file) || !/\.dat$/i.test(file) || !fs.existsSync(file)) { res.writeHead(400); res.end(); return; }
      const id = register(file);
      for (const r of pages) r.write(`data: ${JSON.stringify({ file: levelUrl(id) })}\n\n`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: pageUrl(id), delivered: pages.size > 0 }));
    });
    return;
  }
  if (p === HELLO) { res.writeHead(200); res.end('L2Mix playtest'); return; }
  if (p === EVENTS) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(': hello\n\n');
    pages.add(res); req.on('close', () => pages.delete(res));
    return;
  }
  if (p === '/' || p === '/L2Mix.html') return sendFile(res, page, 'text/html; charset=utf-8');
  const lv = /^\/level\/([0-9a-f]+)\//.exec(p);
  if (lv && levels.has(lv[1])) return sendFile(res, levels.get(lv[1]), 'application/octet-stream');
  if (gameDir && p.startsWith('/Lemm2/')) { const f = gameFile(p.slice(7)); if (f) return sendFile(res, f, 'application/octet-stream'); }
  res.writeHead(404); res.end();
});

server.on('error', async e => {
  if (e.code !== 'EADDRINUSE') { console.error(e.message); process.exit(1); }
  // a playtest server is already running there: hand it the level
  try {
    if (!levelPath) {
      const r = await fetch(`http://127.0.0.1:${port}${HELLO}`);
      if (!r.ok) throw new Error(`it answered ${r.status}`);
      openBrowser(rootUrl); process.exit(0);
    }
    const r = await fetch(`http://127.0.0.1:${port}${HELLO}`, { method: 'POST', body: JSON.stringify({ file: levelPath }) });
    if (!r.ok) throw new Error(`it answered ${r.status}`);
    const a = await r.json();
    if (a.delivered) console.log('Sent to the L2Mix page that is open: ' + path.basename(levelPath));
    else openBrowser(a.url);
    process.exit(0);
  } catch (err) {
    console.error(`Port ${port} is in use by something else (${err.message}). Try --port <another>.`);
    process.exit(1);
  }
});
server.listen(port, '127.0.0.1', () => {
  console.log(`L2Mix playtest server on http://127.0.0.1:${port}/ (Ctrl+C to stop)`);
  if (gameDir) console.log('Game files from ' + path.resolve(gameDir));
  openBrowser(levelPath ? pageUrl(register(levelPath)) : rootUrl);
});
