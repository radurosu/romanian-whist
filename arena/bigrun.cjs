// node bigrun.cjs <html> '<spec json>' <totalGames> <workers> <runDir>
// spec: { pool, fixed, n, mode: 'linear'|'geometric'|'mixed', seed, setup? }
const { spawn, execSync } = require('child_process'); const fs = require('fs'); const path = require('path');
const [html, specJson, total, workers, runDir] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5], process.argv[6]];
const spec = JSON.parse(specJson); fs.mkdirSync(runDir, { recursive: true });
let commit = 'unknown'; try { commit = execSync('git rev-parse --short HEAD', { cwd: path.dirname(path.resolve(html)) }).toString().trim(); } catch (e) {}
const t0 = Date.now(); let done = 0, msSum = 0;
const S = {};       // stats[mode][name]
const H = {};       // head-to-head[mode]["A|B"] = { n, a, b, tie }
const st = (mode, nm) => { const m = S[mode] || (S[mode] = {}); return m[nm] || (m[nm] = { games: 0, score: 0, sq: 0, wins: 0, place: 0, rounds: 0, made: 0, over: 0, diff: 0, pts: 0, byCpp: {}, last: { r: 0, made: 0, pts: 0 }, scores: [] }); };
function take(g) {
  done++; msSum += g.ms;
  for (const mode of [g.mode, 'all']) {
    const mx = Math.max(...g.scores); const winners = g.scores.filter(s => s === mx).length;
    g.names.forEach((nm, i) => {
      const a = st(mode, nm); a.games++; a.score += g.scores[i]; a.sq += g.scores[i] ** 2; a.scores.push(g.scores[i]);
      if (g.scores[i] === mx) a.wins += 1 / winners;
      a.place += 1 + g.scores.filter(s => s > g.scores[i]).length;
    });
    for (const [p, cpp, bid, won, s, isLast] of g.rows) {
      const a = st(mode, g.names[p]); a.rounds++; a.pts += s; a.diff += won - bid; if (won === bid) a.made++; if (won > bid) a.over++;
      const c = a.byCpp[cpp] || (a.byCpp[cpp] = { r: 0, m: 0, d: 0, pts: 0 }); c.r++; c.d += won - bid; c.pts += s; if (won === bid) c.m++;
      if (isLast) { a.last.r++; a.last.pts += s; if (won === bid) a.last.made++; }
    }
    const hm = H[mode] || (H[mode] = {});
    for (let i = 0; i < g.names.length; i++) for (let j = 0; j < g.names.length; j++) {
      if (i === j) continue; const k = g.names[i] + '|' + g.names[j];
      const h = hm[k] || (hm[k] = { n: 0, ahead: 0, tie: 0 }); h.n++;
      if (g.scores[i] > g.scores[j]) h.ahead++; else if (g.scores[i] === g.scores[j]) h.tie++;
    }
  }
  if (done % 250 === 0 || done === total) {
    const el = (Date.now() - t0) / 1000;
    fs.writeFileSync(path.join(runDir, 'progress.txt'), `${done}/${total} games, ${el.toFixed(0)}s elapsed, ~${((total - done) * el / done / 60).toFixed(1)} min left\n`);
  }
}
const per = Math.ceil(total / workers); const parts = [];
const procs = Array.from({ length: workers }, (_, w) => new Promise(res => {
  const start = w * per, end = Math.min(total, start + per); if (start >= end) return res();
  const out = path.join(runDir, `part-${String(w).padStart(2, '0')}.jsonl.gz`); parts.push(path.basename(out));
  const p = spawn('node', [__dirname + '/bigworker.cjs', html, JSON.stringify(spec), String(start), String(end), out], { stdio: ['ignore', 'pipe', 'inherit'] });
  let buf = '';
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { take(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  p.on('close', res);
}));
const pct = (arr, q) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(q * a.length))]; };
Promise.all(procs).then(() => {
  const secs = (Date.now() - t0) / 1000;
  const report = [];
  const log = s => { report.push(s); console.log(s); };
  log(`${done} games, ${spec.n} players, mode ${spec.mode}, code ${commit}, ${(secs / 60).toFixed(1)} min wall, ${(msSum / done).toFixed(0)} ms/game per core`);
  const stats = {};
  for (const mode of Object.keys(S).sort((a, b) => (a === 'all') - (b === 'all'))) {
    const games = Object.values(S[mode])[0] ? Math.round(Object.values(S[mode]).reduce((t, a) => t + a.games, 0) / spec.n) : 0;
    log(`\n=== ${mode} (${games} games) — fair win share ${(100 / spec.n).toFixed(0)}%`);
    log('player    games   avg    sd   p10  p50  p90   win%  place  make%  over% under%  won-bid  pts/rnd  last make%/pts');
    const rows = Object.entries(S[mode]).sort((a, b) => b[1].score / b[1].games - a[1].score / a[1].games);
    stats[mode] = {};
    for (const [nm, a] of rows) {
      const avg = a.score / a.games, sd = Math.sqrt(a.sq / a.games - avg * avg);
      const under = a.rounds - a.made - a.over;
      log(`${nm.padEnd(8)} ${String(a.games).padStart(6)} ${avg.toFixed(1).padStart(6)} ${sd.toFixed(1).padStart(5)} ${String(pct(a.scores, .1)).padStart(5)} ${String(pct(a.scores, .5)).padStart(4)} ${String(pct(a.scores, .9)).padStart(4)}  ${(100 * a.wins / a.games).toFixed(1).padStart(5)}  ${(a.place / a.games).toFixed(2)}  ${(100 * a.made / a.rounds).toFixed(1).padStart(5)}  ${(100 * a.over / a.rounds).toFixed(1).padStart(5)}  ${(100 * under / a.rounds).toFixed(1).padStart(5)}  ${(a.diff / a.rounds >= 0 ? '+' : '') + (a.diff / a.rounds).toFixed(3)}  ${(a.pts / a.rounds).toFixed(2).padStart(6)}   ${(100 * a.last.made / a.last.r).toFixed(1)}/${(a.last.pts / a.last.r).toFixed(2)}`);
      stats[mode][nm] = { games: a.games, avg, sd, p10: pct(a.scores, .1), p50: pct(a.scores, .5), p90: pct(a.scores, .9), winPct: 100 * a.wins / a.games, avgPlace: a.place / a.games,
        makePct: 100 * a.made / a.rounds, overPct: 100 * a.over / a.rounds, underPct: 100 * under / a.rounds, wonMinusBid: a.diff / a.rounds, ptsPerRound: a.pts / a.rounds,
        lastBidder: { rounds: a.last.r, makePct: 100 * a.last.made / a.last.r, pts: a.last.pts / a.last.r },
        byCards: Object.fromEntries(Object.entries(a.byCpp).map(([c, v]) => [c, { rounds: v.r, makePct: 100 * v.m / v.r, wonMinusBid: v.d / v.r, pts: v.pts / v.r }])) };
    }
    log('\nmake% by cards in hand:  ' + [1, 2, 3, 4, 5, 6, 7, 8].map(c => String(c).padStart(5)).join(''));
    for (const [nm, a] of rows) log(`  ${nm.padEnd(8)}               ` + [1, 2, 3, 4, 5, 6, 7, 8].map(c => a.byCpp[c] ? (100 * a.byCpp[c].m / a.byCpp[c].r).toFixed(0).padStart(5) : '    -').join(''));
    log('\nhead-to-head: % of shared games the row player finished ahead of the column player');
    const names = rows.map(r => r[0]);
    log('          ' + names.map(n => n.slice(0, 7).padStart(8)).join(''));
    for (const a of names) log(a.padEnd(10) + names.map(b => { if (a === b) return '       -'; const h = H[mode][a + '|' + b]; return h ? (100 * h.ahead / h.n).toFixed(0).padStart(7) + '%' : '       .'; }).join(''));
    stats[mode].__h2h = H[mode];
  }
  fs.writeFileSync(path.join(runDir, 'stats.json'), JSON.stringify(stats, null, 1));
  fs.writeFileSync(path.join(runDir, 'report.txt'), report.join('\n') + '\n');
  fs.writeFileSync(path.join(runDir, 'manifest.json'), JSON.stringify({
    created: new Date().toISOString(), commit, html: path.resolve(html), games: done, workers, spec, parts: parts.sort(),
    seedRule: 'game i uses seed (spec.seed + i * 2654435761) >>> 0 for Math.random in the game context (mulberry32)',
    record: '{id, seed, names, mode, scores, ms, rounds:[{r, cpp, dealer, trump, hands[seat][cards], order[bidding seats], bids[seat], won[seat], score[seat], tricks:[[leader,[cards in play order],winner]]}]}',
    cards: 'rank + suit initial, e.g. 10h, As, Qd, 7c',
  }, null, 1));
  console.log(`\nlogs, stats.json, report.txt, manifest.json in ${runDir}`);
});
