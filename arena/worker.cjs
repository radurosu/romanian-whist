// Worker: plays `games` arena games and prints one JSON result line per game.
const { load } = require('./load.cjs'); const fs = require('fs'); const vm = require('vm');
const [html, spec] = [process.argv[2], JSON.parse(process.argv[3])];
const ctx = load(html, fs.readFileSync(__dirname + '/driver.js', 'utf8') + '\n' + (spec.setup || ''));
const pick = (arr, k) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, k); };
for (let g = 0; g < spec.games; g++) {
  let names;
  if (spec.pairs) {            // duplicate-style A/B: each chosen personality sits as old and new
    const base = pick(spec.pool, spec.n / 2);
    names = pick(base.flatMap(b => [b, b + spec.suffix]), spec.n);
  } else if (spec.fixed) {     // test seat(s) in every game, rest drawn from the pool
    names = pick(spec.fixed.concat(pick(spec.pool, spec.n - spec.fixed.length)), spec.n);
  } else names = pick(spec.pool, spec.n);
  const mode = spec.mode === 'mixed' ? (Math.random() < 0.5 ? 'linear' : 'geometric') : spec.mode;
  const res = vm.runInContext(`arenaGame(${JSON.stringify(names)}, ${JSON.stringify(mode)})`, ctx);
  process.stdout.write(JSON.stringify({ names, mode, scores: res.scores, rows: res.rows }) + '\n');
}
