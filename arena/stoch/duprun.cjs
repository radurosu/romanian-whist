// node duprun.cjs <html> '<spec>' <dealSets> <batches> <workers> <runDir>
// Plays deal sets in batches; after each batch writes the cumulative summary.
const { spawn, execSync } = require('child_process'); const fs = require('fs'); const path = require('path');
const [html, specJson, dealSets, batches, workers, runDir] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5], +process.argv[6], process.argv[7]];
fs.mkdirSync(runDir, { recursive: true });
fs.writeFileSync(path.join(runDir, 'spec.json'), JSON.stringify({ spec: JSON.parse(specJson), dealSets, batches, workers, started: new Date().toISOString() }, null, 1));
const perBatch = Math.ceil(dealSets / batches);
function runRange(a, b, out) {
  const per = Math.ceil((b - a) / workers); const lines = [];
  return Promise.all(Array.from({ length: workers }, (_, w) => new Promise(res => {
    const s = a + w * per, e = Math.min(b, s + per); if (s >= e) return res();
    const p = spawn('node', [__dirname + '/dupworker.cjs', html, specJson, String(s), String(e)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = ''; p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); } });
    p.on('close', res);
  }))).then(() => fs.writeFileSync(out, lines.join('\n') + '\n'));
}
(async () => {
  for (let k = 0; k < batches; k++) {
    const a = k * perBatch, b = Math.min(dealSets, a + perBatch); if (a >= b) break;
    const t0 = Date.now();
    await runRange(a, b, path.join(runDir, `batch-${String(k + 1).padStart(2, '0')}.jsonl`));
    const summary = execSync(`node ${__dirname}/summarize.cjs ${runDir}`).toString();
    fs.writeFileSync(path.join(runDir, 'summary.txt'), summary);
    fs.appendFileSync(path.join(runDir, 'progress.log'), `batch ${k + 1}/${batches} done (deal sets ${a}-${b - 1}) in ${((Date.now() - t0) / 60000).toFixed(1)} min\n${summary.split('\n').filter(l => l.startsWith('ALL')).join('\n')}\n`);
  }
})();
