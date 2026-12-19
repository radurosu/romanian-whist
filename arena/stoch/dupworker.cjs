// Duplicate A/B worker: for each deal set i, the same seat, opponents, scoring
// mode, deals and AI random stream are played once per arm.
// node dupworker.cjs <html> '<spec>' <start> <end>
// spec: { arms:[names], pool:[names], n, mode:'linear'|'geometric'|'mixed', seed }
const { load } = require('../load.cjs'); const fs = require('fs'); const vm = require('vm');
const [html, specJson, start, end] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5]];
const spec = JSON.parse(specJson);
const ctx = load(html, fs.readFileSync(__dirname + '/../driver.js', 'utf8') + '\n' + fs.readFileSync(__dirname + '/setup.js', 'utf8'));
vm.runInContext(`arenaCheckNames(${JSON.stringify(spec.arms.concat(spec.pool))})`, ctx);
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
for (let i = start; i < end; i++) {
  const seed = (spec.seed + i * 2654435761) >>> 0;
  const rnd = mulberry32(seed);
  const pool = spec.pool.slice();
  for (let j = pool.length - 1; j > 0; j--) { const x = Math.floor(rnd() * (j + 1)); [pool[j], pool[x]] = [pool[x], pool[j]]; }
  const opps = pool.slice(0, spec.n - 1);
  const seat = Math.floor(rnd() * spec.n);
  const mode = spec.mode === 'mixed' ? (rnd() < 0.5 ? 'linear' : 'geometric') : spec.mode;
  for (const arm of spec.arms) {
    const names = opps.slice(); names.splice(seat, 0, arm);
    ctx.ARENA_DEAL_RNG = mulberry32(seed ^ 0x5bd1e995);
    ctx.Math.random = mulberry32((seed + 0x9e3779b9) >>> 0);
    const t0 = Date.now();
    const res = vm.runInContext(`arenaGame(${JSON.stringify(names)}, ${JSON.stringify(mode)}, false)`, ctx);
    process.stdout.write(JSON.stringify({ id: i, arm, seat, names, mode, scores: res.scores, rows: res.rows, ms: Date.now() - t0 }) + '\n');
  }
}
