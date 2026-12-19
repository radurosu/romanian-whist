// Calibrate NAMED_CFG.kappa[mode][cpp] so v2 named bots' mean (won - bid) ~ 0 per hand size.
const { execFileSync } = require('child_process'); const fs = require('fs');
const [html, mode, iters, games] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5]];
const NAMED = ['Viktor', 'Sasha', 'Sniper', 'Katya', 'Tempo2'];
let kappa = JSON.parse(process.argv[6] || '{"2":0,"3":0,"4":0,"5":0,"6":0,"7":0,"8":0}');
for (let it = 0; it < iters; it++) {
  const lr = Math.max(0.6, 2.5 * Math.pow(0.75, it));
  const setup = `NAMED_CFG.kappa.${mode} = ${JSON.stringify(kappa)};`;
  const out = `${__dirname}/calib_${mode}.jsonl`;
  execFileSync('node', [__dirname + '/run.cjs', html, JSON.stringify({ pool: [...NAMED, 'Codex', 'Grok'], n: 4, mode, setup }), String(games), '10', out]);
  const by = {}; let pts = 0, rounds = 0, made = 0;
  for (const line of fs.readFileSync(out, 'utf8').trim().split('\n')) {
    const g = JSON.parse(line);
    for (const [p, cpp, bid, won, s] of g.rows) {
      if (!NAMED.includes(g.names[p])) continue;
      const b = by[cpp] || (by[cpp] = { n: 0, d: 0 }); b.n++; b.d += won - bid; pts += s; rounds++; if (won === bid) made++;
    }
  }
  const diffs = {};
  for (let c = 2; c <= 8; c++) { diffs[c] = by[c] ? by[c].d / by[c].n : 0; kappa[c] = +(kappa[c] + lr * diffs[c]).toFixed(3); }
  console.log(`it${it} lr=${lr.toFixed(2)} named make ${(100 * made / rounds).toFixed(1)}% pts/rnd ${(pts / rounds).toFixed(3)} | won-bid ${Object.values(diffs).map(d => (d >= 0 ? '+' : '') + d.toFixed(2)).join(' ')} -> kappa ${JSON.stringify(kappa)}`);
}
