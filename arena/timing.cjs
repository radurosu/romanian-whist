const { load } = require('./load.cjs'); const fs = require('fs'); const vm = require('vm');
const ctx = load(process.argv[2], fs.readFileSync(__dirname + '/driver.js', 'utf8') + `
for (const nm of ['Viktor','Sasha','Sniper','Katya','Tempo2']) PLAYERS[nm + 'Old'] = Object.assign({}, PLAYERS[nm], { v2: false });
const T = {}; const wrap = (name) => { const f = globalThis[name]; globalThis[name] = function(p, ...a) {
  const key = getPlayer(p).v2 ? 'v2' : (getStyle(p) === 'codex' || getStyle(p) === 'grok' ? 'cg' : 'old'); const t0 = performance.now();
  const r = f(p, ...a); const dt = performance.now() - t0; const s = T[name + ':' + key] || (T[name + ':' + key] = { n: 0, sum: 0, max: 0 }); s.n++; s.sum += dt; s.max = Math.max(s.max, dt); return r; }; };
wrap('computeAIBid'); wrap('chooseAICard'); globalThis.__T = T;`);

ctx.performance = { now: () => Number(process.hrtime.bigint()) / 1e6 };
for (let g = 0; g < 12; g++) {
  const names = g % 2 ? ['Viktor', 'SashaOld', 'Katya', 'TempoOld'.replace('TempoOld','Tempo2Old')] : ['ViktorOld', 'Sasha', 'KatyaOld', 'Tempo2'];
  vm.runInContext(`arenaGame(${JSON.stringify(names.concat([]).slice(0,4))}, 'geometric')`, ctx);
}
const T = vm.runInContext('__T', ctx);
for (const [k, s] of Object.entries(T).sort()) console.log(k.padEnd(20), 'calls', String(s.n).padStart(5), ' avg', (s.sum / s.n).toFixed(1).padStart(6), 'ms   max', s.max.toFixed(0).padStart(5), 'ms');
