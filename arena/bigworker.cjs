// Plays games [start, end) with per-game seeds; full logs to a gzip JSONL part file,
// compact per-game rows to stdout for the aggregator.
const { load } = require('./load.cjs'); const fs = require('fs'); const vm = require('vm'); const zlib = require('zlib');
const [html, specJson, start, end, outFile] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5], process.argv[6]];
const spec = JSON.parse(specJson);
const ctx = load(html, fs.readFileSync(__dirname + '/driver.js', 'utf8') + '\n' + (spec.setup || ''));
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const gz = zlib.createGzip(); gz.pipe(fs.createWriteStream(outFile));
(async () => {
for (let i = start; i < end; i++) {
  if (i % 5 === 0) await new Promise(r => setImmediate(r));   // let the log stream reach disk as we go
  const seed = (spec.seed + i * 2654435761) >>> 0;
  const rnd = mulberry32(seed);
  ctx.Math.random = rnd;   // the whole game (deal, sampling, noise) is reproducible from the seed
  const pick = (arr, k) => { const a = arr.slice(); for (let j = a.length - 1; j > 0; j--) { const x = Math.floor(rnd() * (j + 1)); [a[j], a[x]] = [a[x], a[j]]; } return a.slice(0, k); };
  const names = pick(spec.fixed.concat(pick(spec.pool, spec.n - spec.fixed.length)), spec.n);
  const mode = spec.mode === 'mixed' ? (rnd() < 0.5 ? 'linear' : 'geometric') : spec.mode;
  const t0 = Date.now();
  const res = vm.runInContext(`arenaGame(${JSON.stringify(names)}, ${JSON.stringify(mode)}, true)`, ctx);
  const ms = Date.now() - t0;
  gz.write(JSON.stringify({ id: i, seed, names, mode, scores: res.scores, ms, rounds: res.rounds }) + '\n');
  process.stdout.write(JSON.stringify({ id: i, names, mode, scores: res.scores, rows: res.rows, ms }) + '\n');
}
gz.end();
})();
