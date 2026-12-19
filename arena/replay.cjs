// Replay one logged game from its seed and check it reproduces: node replay.cjs <html> <runDir> <gameId>
const { load } = require('./load.cjs'); const fs = require('fs'); const vm = require('vm'); const zlib = require('zlib'); const path = require('path');
const [html, runDir, id] = [process.argv[2], process.argv[3], +process.argv[4]];
const man = JSON.parse(fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8'));
let rec = null;
for (const part of man.parts) {
  for (const line of zlib.gunzipSync(fs.readFileSync(path.join(runDir, part))).toString().split('\n')) {
    if (line && JSON.parse(line).id === id) { rec = JSON.parse(line); break; }
  }
  if (rec) break;
}
const ctx = load(html, fs.readFileSync(__dirname + '/driver.js', 'utf8') + '\n' + (man.spec.setup || ''));
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const rnd = mulberry32(rec.seed); ctx.Math.random = rnd;
// consume the same draws the worker used to pick the lineup and mode
const pick = (arr, k) => { const a = arr.slice(); for (let j = a.length - 1; j > 0; j--) { const x = Math.floor(rnd() * (j + 1)); [a[j], a[x]] = [a[x], a[j]]; } return a.slice(0, k); };
const names = pick(man.spec.fixed.concat(pick(man.spec.pool, man.spec.n - man.spec.fixed.length)), man.spec.n);
const mode = man.spec.mode === 'mixed' ? (rnd() < 0.5 ? 'linear' : 'geometric') : man.spec.mode;
const res = vm.runInContext(`arenaGame(${JSON.stringify(names)}, ${JSON.stringify(mode)}, true)`, ctx);
const same = JSON.stringify(res.scores) === JSON.stringify(rec.scores) && JSON.stringify(res.rounds) === JSON.stringify(rec.rounds);
console.log(`game ${id}: logged ${rec.names.join(',')} ${rec.mode} ${rec.scores} | replay ${names.join(',')} ${mode} ${res.scores} -> ${same ? 'IDENTICAL (every card)' : 'DIFFERENT'}`);
