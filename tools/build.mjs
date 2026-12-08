// Bundles the ES modules into one self-contained HTML file (works from file://).
// usage: node tools/build.mjs  ->  L2Mix.html
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// One script with the modules `entry` needs (entry last).
function bundle(entry) {
  const order = []; const seen = new Set();
  function visit(rel) {
    if (seen.has(rel)) return; seen.add(rel);
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const m of src.matchAll(/^import\s+[^;]*?from\s+'([^']+)';/gm)) visit(path.join(path.dirname(rel), m[1]));
    order.push(rel);
  }
  visit(entry);
  let out = 'const __m = {};\n';
  for (const rel of order) {
    let src = fs.readFileSync(path.join(root, rel), 'utf8');
    const exports = [];
    src = src.replace(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';/gm, (_, names, from) => {
      const dep = path.join(path.dirname(rel), from);
      return `const {${names.replace(/\bas\b/g, ':')}} = __m[${JSON.stringify(dep)}];`;
    });
    // export const A = 1, B = 2;  (one level of nesting is enough for our sources)
    src = src.replace(/^export\s+(const|let)\s+([^;]*);/gm, (all, kw, body) => {
      let depth = 0, cur = '', parts = [];
      for (const ch of body) { if ('([{'.includes(ch)) depth++; if (')]}'.includes(ch)) depth--; if (ch === ',' && !depth) { parts.push(cur); cur = ''; } else cur += ch; }
      parts.push(cur);
      for (const p of parts) { const m = /^\s*([A-Za-z_$][\w$]*)\s*=/.exec(p); if (m) exports.push(m[1]); }
      return `${kw} ${body};`;
    });
    src = src.replace(/^export\s+(async\s+function|function|class)\s+([A-Za-z_$][\w$]*)/gm, (_, kw, name) => { exports.push(name); return `${kw} ${name}`; });
    if (/^\s*(import|export)\s/m.test(src)) throw new Error('unhandled import/export in ' + rel);
    out += `__m[${JSON.stringify(rel)}] = (() => {\n${src}\nreturn { ${exports.join(', ')} };\n})();\n`;
  }
  return { out: out.replace(/<\/script/g, '<\\/script'), order };
}
const { out, order } = bundle('src/ui/app.js');
// the skill-shadow worker (src/emu/shadow-worker.js) runs from a Blob made of this
const worker = bundle('src/emu/shadow-worker.js').out;
let html = fs.readFileSync(path.join(root, 'dev.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
html = html.replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${css}</style>`);
html = html.replace('<script type="module" src="src/ui/app.js"></script>', () =>
  `<script type="text/plain" id="shadow-worker-src">\n${worker}</script>\n<script>\n${out}</script>`);
fs.writeFileSync(path.join(root, 'L2Mix.html'), html);
console.log('L2Mix.html', (html.length / 1024).toFixed(0) + ' KB', order.length, 'modules');
