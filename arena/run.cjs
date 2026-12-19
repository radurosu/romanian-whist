// node run.cjs <html> '<spec json>' <totalGames> <workers> [out.jsonl]
const { spawn } = require('child_process'); const fs = require('fs');
const [html, specJson, total, workers, out] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5], process.argv[6]];
const spec = JSON.parse(specJson); const per = Math.ceil(total / workers);
let lines = [], done = 0; const t0 = Date.now();
const procs = Array.from({ length: workers }, () => new Promise(res => {
  const p = spawn('node', [__dirname + '/worker.cjs', html, JSON.stringify({ ...spec, games: per })], { stdio: ['ignore', 'pipe', 'ignore'] });
  let buf = '';
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); done++; } });
  p.on('close', res);
}));
Promise.all(procs).then(() => {
  if (out) fs.writeFileSync(out, lines.join('\n') + '\n');
  const G = lines.map(l => JSON.parse(l));
  const agg = {};
  const A = name => agg[name] || (agg[name] = { games: 0, score: 0, wins: 0, rounds: 0, made: 0, over: 0, diff: 0, pts: 0, byCpp: {}, last: { r: 0, made: 0, pts: 0 } });
  for (const g of G) {
    const mx = Math.max(...g.scores); const winners = g.scores.filter(s => s === mx).length;
    g.names.forEach((nm, i) => { const a = A(nm); a.games++; a.score += g.scores[i]; if (g.scores[i] === mx) a.wins += 1 / winners; });
    for (const [p, cpp, bid, won, s, isLast] of g.rows) {
      const a = A(g.names[p]); a.rounds++; a.pts += s; a.diff += won - bid; if (won === bid) a.made++; if (won > bid) a.over++;
      const c = a.byCpp[cpp] || (a.byCpp[cpp] = { r: 0, d: 0, m: 0 }); c.r++; c.d += won - bid; if (won === bid) c.m++;
      if (isLast) { a.last.r++; a.last.pts += s; if (won === bid) a.last.made++; }
    }
  }
  const rowsOut = Object.entries(agg).sort((a, b) => b[1].score / b[1].games - a[1].score / a[1].games);
  console.log(`${G.length} games in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  console.log('player       games  avg    win%   make%  over%  won-bid  pts/rnd  last:make%/pts   won-bid by cards 1..8');
  for (const [nm, a] of rowsOut) {
    const fair = 100 / spec.n;
    const by = [1,2,3,4,5,6,7,8].map(c => a.byCpp[c] ? (a.byCpp[c].d / a.byCpp[c].r).toFixed(2).padStart(5) : '    -').join(' ');
    console.log(`${nm.padEnd(12)} ${String(a.games).padStart(5)} ${(a.score / a.games).toFixed(1).padStart(6)} ${(100 * a.wins / a.games).toFixed(1).padStart(6)} ${(100 * a.made / a.rounds).toFixed(1).padStart(6)} ${(100 * a.over / a.rounds).toFixed(1).padStart(6)} ${(a.diff / a.rounds >= 0 ? '+' : '') + (a.diff / a.rounds).toFixed(3)}  ${(a.pts / a.rounds).toFixed(2).padStart(6)}   ${(100 * a.last.made / a.last.r).toFixed(1)}/${(a.last.pts / a.last.r).toFixed(2)}   ${by}`);
  }
  if (spec.pairs) {   // paired comparison new vs old at the same tables
    let diffs = [];
    for (const g of G) {
      const sum = (pred) => g.names.reduce((t, nm, i) => t + (pred(nm) ? g.scores[i] : 0), 0);
      diffs.push((sum(nm => !nm.endsWith(spec.suffix)) - sum(nm => nm.endsWith(spec.suffix))) / (spec.n / 2));
    }
    const m = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const sd = Math.sqrt(diffs.reduce((a, b) => a + (b - m) ** 2, 0) / (diffs.length - 1));
    console.log(`\nBASE minus ${spec.suffix} (same personality, same table): ${m >= 0 ? '+' : ''}${m.toFixed(2)} pts/game  (±${(1.96 * sd / Math.sqrt(diffs.length)).toFixed(2)} 95% CI, n=${diffs.length})`);
  }
});
