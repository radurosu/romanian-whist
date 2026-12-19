// node summarize.cjs <runDir> — paired results of the test seat across arms.
const fs = require('fs'); const path = require('path');
const dir = process.argv[2];
const HABIT = new Set(['Greedy', 'Timid', 'Wild']);
const sets = {};   // id -> arm -> record
let games = 0;
for (const f of fs.readdirSync(dir).filter(f => /^batch-\d+\.jsonl$/.test(f)).sort())
  for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
    if (!l) continue; const g = JSON.parse(l); games++;
    (sets[g.id] || (sets[g.id] = {}))[g.arm] = g;
  }
const arms = Object.keys(Object.values(sets)[0] || {});
const complete = Object.values(sets).filter(s => arms.every(a => s[a]));
const seatStat = (g) => {
  const me = g.scores[g.seat], mx = Math.max(...g.scores);
  const win = me === mx ? 1 / g.scores.filter(s => s === mx).length : 0;
  let r = 0, made = 0, d = 0;
  for (const [p, cpp, bid, won] of g.rows) if (p === g.seat) { r++; d += won - bid; if (won === bid) made++; }
  return { score: me, win, made, r, d };
};
const ci = xs => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1)); return { m, h: 1.96 * sd / Math.sqrt(xs.length) }; };
const fmt = ({ m, h }) => `${m >= 0 ? '+' : ''}${m.toFixed(2)} ± ${h.toFixed(2)}`;
const out = [];
out.push(`${complete.length} deal sets × ${arms.length} arms = ${complete.length * arms.length} games (${games} played). Test seat only. ± = 95% CI.`);
const slices = [
  ['ALL', s => true],
  ['linear', s => s[arms[0]].mode === 'linear'],
  ['geometric', s => s[arms[0]].mode === 'geometric'],
  ['0 habit bots', s => s[arms[0]].names.filter(n => HABIT.has(n)).length === 0],
  ['1 habit bot', s => s[arms[0]].names.filter(n => HABIT.has(n)).length === 1],
  ['2+ habit bots', s => s[arms[0]].names.filter(n => HABIT.has(n)).length >= 2],
];
const pairs = [['Stochastis', 'Katya'], ['Stochastis', 'StochFlat'], ['StochFlat', 'Katya']].filter(([a, b]) => arms.includes(a) && arms.includes(b));
out.push('\nslice            n    ' + arms.map(a => (a + ' avg/win%/make%').padEnd(30)).join('') + pairs.map(([a, b]) => `${a}−${b}`.padEnd(24)).join(''));
for (const [name, pred] of slices) {
  const S = complete.filter(pred); if (!S.length) continue;
  const cols = arms.map(a => {
    const st = S.map(s => seatStat(s[a]));
    const avg = st.reduce((t, x) => t + x.score, 0) / st.length, win = 100 * st.reduce((t, x) => t + x.win, 0) / st.length;
    const make = 100 * st.reduce((t, x) => t + x.made, 0) / st.reduce((t, x) => t + x.r, 0);
    return `${avg.toFixed(1)} / ${win.toFixed(1)}% / ${make.toFixed(1)}%`.padEnd(30);
  }).join('');
  const ds = pairs.map(([a, b]) => fmt(ci(S.map(s => s[a].scores[s[a].seat] - s[b].scores[s[b].seat]))).padEnd(24)).join('');
  out.push(`${name.padEnd(14)} ${String(S.length).padStart(5)}    ${cols}${ds}`);
}
const winPairs = pairs.map(([a, b]) => `${a}−${b} win%: ${fmt(ci(complete.map(s => 100 * (seatStat(s[a]).win - seatStat(s[b]).win))))}`);
out.push('\n' + winPairs.join('   '));
// habit sanity: opponents' won-bid per round (should be <0 Greedy, >0 Timid, wide Wild)
const H = {};
for (const s of complete) { const g = s[arms[0]]; for (const [p, , bid, won] of g.rows) { if (p === g.seat) continue; const nm = g.names[p]; const h = H[nm] || (H[nm] = { n: 0, d: 0, dd: 0, m: 0 }); h.n++; h.d += won - bid; h.dd += (won - bid) ** 2; if (won === bid) h.m++; } }
out.push('\nopponent habits (Katya arm): ' + Object.entries(H).sort().map(([k, h]) => `${k} won−bid ${(h.d / h.n >= 0 ? '+' : '') + (h.d / h.n).toFixed(2)} E[d²] ${(h.dd / h.n).toFixed(2)} make ${(100 * h.m / h.n).toFixed(0)}%`).join(' | '));
console.log(out.join('\n'));
