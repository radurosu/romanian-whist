// Runs paired experiments on the real HTML engine with independent deal and
// decision RNG streams. Example: node arena/codex-eval.cjs '<spec JSON>' out.json
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { load } = require('./load.cjs');

function random(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// Experimental policies live here, not in the shipping player.
function policySource(variant) {
  if (!variant.policy) return '';
  return `
    const originalBid = computeAIBid;
    computeAIBid = function(p) {
      if (getStyle(p) !== 'codex' || G.cardsPerPlayer === 1 ||
          (${variant.onlyGeometric !== false} && G.scoringMode !== 'geometric')) return originalBid(p);
      const cpp = G.cardsPerPlayer;
      const k = (${JSON.stringify(variant.kappa || {})})[cpp] || 0;
      let bid = pimcBid(p, CODEX_CFG.bidSims, k);
      if (${JSON.stringify(variant.policy)} === 'no-bias') {
        const others = G.bids.filter(b => b !== null);
        if (others.length) {
          const avg = others.reduce((a,b) => a+b, 0) / others.length, fair = cpp / G.numPlayers;
          if (avg > fair * 1.2) bid -= 0.3 + (avg - fair * 1.2) * 0.2;
          else if (avg < fair * 0.8) bid += 0.2 + (fair * 0.8 - avg) * 0.15;
        }
        bid = Math.max(0, Math.min(cpp, Math.round(bid)));
        return constrainBid(bid, bid, cpp);
      }
      if (${JSON.stringify(variant.policy)} === 'legal-ev') {
        const valid = getValidBids(cpp, G.bids, isLastBidder()).valid;
        return valid.reduce((best,b) => pimcBid.lastEV[b]+k*b > pimcBid.lastEV[best]+k*best ? b : best);
      }
      return constrainBidEV(bid, cpp, pimcBid.lastEV, k);
    };
  `;
}

function makeEngine(html, variant = {}) {
  const ctx = load(html, fs.readFileSync(path.join(__dirname, 'driver.js'), 'utf8') + policySource(variant));
  vm.runInContext(`
    const seededRandom = ${random.toString()};
    let gameSeed = 0;
    function withRandom(seed, fn) {
      const prior = Math.random;
      Math.random = seededRandom(seed >>> 0);
      try { return fn(); } finally { Math.random = prior; }
    }
    const originalDeck = buildDeck, checkedBid = computeAIBid, checkedCard = chooseAICard;
    let dealSignature = [];
    buildDeck = function(n) {
      const deck = withRandom(gameSeed + Math.imul(G.currentRoundIndex+1, 0x9e3779b1), () => originalDeck(n));
      dealSignature.push(deck.map(cardStr).join(','));
      return deck;
    };
    computeAIBid = function(p) {
      const bid = withRandom(gameSeed ^ Math.imul(G.currentRoundIndex+1, 15485863) ^ Math.imul(p+1, 32452843), () => checkedBid(p));
      if (!getValidBids(G.cardsPerPlayer, G.bids, isLastBidder()).valid.includes(bid)) throw Error('Illegal bid: '+bid);
      return bid;
    };
    chooseAICard = function(p, legal, led) {
      const turn = G.cardsPerPlayer - G.hands[p].length;
      const card = withRandom(gameSeed ^ Math.imul(G.currentRoundIndex+1, 49979687) ^ Math.imul(p+1, 67867967) ^ Math.imul(turn+1, 86028121), () => checkedCard(p, legal, led));
      if (!card || !legal.some(c => c.rank === card.rank && c.suit === card.suit)) throw Error('Illegal card');
      return card;
    };
    function pairedGame(seed, names, mode) {
      gameSeed = seed; dealSignature = [];
      const result = arenaGame(names, mode);
      result.deals = dealSignature.join('|');
      return result;
    }
  `, ctx);
  return ctx;
}

function shuffle(values, rng) {
  const a = values.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i+1)); [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function interval(values) {
  const n = values.length, mean = values.reduce((a,b) => a+b, 0) / n;
  const se = n > 1 ? Math.sqrt(values.reduce((a,b) => a+(b-mean)**2, 0) / (n-1) / n) : 0;
  return { mean, ci95: [mean-1.96*se, mean+1.96*se] };
}

function summarize(records, spec) {
  const summary = {};
  for (const variant of spec.variants) {
    const games = records.filter(r => r.variant === variant.name), stats = {};
    for (const g of games) {
      const top = Math.max(...g.scores), ties = g.scores.filter(s => s === top).length;
      g.names.forEach((name,p) => {
        const s = stats[name] ||= { games:0, scores:0, wins:0, rounds:0, made:0, lastRounds:0, lastPoints:0, byCards:{} };
        s.games++; s.scores += g.scores[p]; if (g.scores[p] === top) s.wins += 1/ties;
      });
      for (const [p,cpp,bid,won,points,last] of g.rows) {
        const s = stats[g.names[p]], c = s.byCards[cpp] ||= {rounds:0,made:0,diff:0,points:0};
        s.rounds++; s.made += +(bid===won); c.rounds++; c.made += +(bid===won); c.diff += won-bid; c.points += points;
        if (last) { s.lastRounds++; s.lastPoints += points; }
      }
    }
    const standings = Object.entries(stats).map(([name,s]) => ({
      name, games:s.games, avg:s.scores/s.games, winPct:100*s.wins/s.games, makePct:100*s.made/s.rounds,
      lastPoints:s.lastPoints/s.lastRounds,
      byCards:Object.fromEntries(Object.entries(s.byCards).map(([cpp,c]) => [cpp,{ rounds:c.rounds, makePct:100*c.made/c.rounds, diff:c.diff/c.rounds, points:c.points/c.rounds }]))
    })).sort((a,b) => b.avg-a.avg);
    const baseline = new Map(records.filter(r => r.variant === spec.variants[0].name).map(r => [r.id,r]));
    const scores = [], margins = [], wins = [];
    const winShare = (g,p) => g.scores[p] === Math.max(...g.scores) ? 1/g.scores.filter(s => s===g.scores[p]).length : 0;
    for (const g of games) {
      const b = baseline.get(g.id), p = g.names.indexOf('Codex');
      const other = x => (x.scores.reduce((a,v) => a+v,0)-x.scores[p])/(x.scores.length-1);
      scores.push(g.scores[p]-b.scores[p]); margins.push(g.scores[p]-other(g)-b.scores[p]+other(b));
      wins.push(100*(winShare(g,p)-winShare(b,p)));
    }
    summary[variant.name] = { standings, pairedScore:interval(scores), pairedMargin:interval(margins), pairedWinPP:interval(wins) };
  }
  return summary;
}

async function main() {
  const spec = { html:'index.html', games:100, workers:6, players:5, mode:'geometric', seed:20261026,
    variants:[{name:'baseline'},{name:'no-bias',policy:'no-bias'},{name:'ev',policy:'ev'}], ...JSON.parse(process.argv[2] || '{}') };
  if (!Number.isInteger(spec.games) || spec.games < 1 || !Number.isInteger(spec.workers) || spec.workers < 1 ||
      ![3,4,5,6].includes(spec.players) || !['linear','geometric'].includes(spec.mode)) throw Error('Invalid experiment spec');
  if (!spec.variants.length || new Set(spec.variants.map(v => v.name)).size !== spec.variants.length) throw Error('Unique variant names required');
  const hashes = Object.fromEntries([...new Set(spec.variants.map(v => v.html || spec.html))].map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
  const records = [], started = Date.now(), running = [];
  let completed = 0;
  const progress = setInterval(() => console.error(`${completed}/${spec.games} paired deals, ${((Date.now()-started)/1000).toFixed(0)}s`), 30000);
  try {
    await Promise.all(Array.from({length:Math.min(spec.games,spec.workers)}, (_,offset) => new Promise((resolve,reject) => {
      const worker = new Worker(__filename, {workerData:{spec,offset}}); running.push(worker);
      worker.on('message', batch => { records.push(...batch); completed++; });
      worker.on('error', reject);
      worker.on('exit', code => code === 0 ? resolve() : reject(Error('Worker exit '+code)));
    })));
  } finally {
    clearInterval(progress);
    await Promise.all(running.map(w => w.terminate()));
  }
  if (completed !== spec.games) throw Error('Incomplete run');
  records.sort((a,b) => a.id-b.id || a.variant.localeCompare(b.variant));
  const report = { spec, hashes, seconds:(Date.now()-started)/1000, summary:summarize(records,spec), records };
  if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(report)+'\n');
  console.log(`${spec.games} paired deals / ${records.length} games, ${spec.players}p ${spec.mode}, seed ${spec.seed}, ${report.seconds.toFixed(1)}s`);
  for (const [name,s] of Object.entries(report.summary)) {
    console.log(name);
    console.table(s.standings.map(({byCards,...p}) => p));
    console.log(JSON.stringify({ pairedScore:s.pairedScore, pairedMargin:s.pairedMargin, pairedWinPP:s.pairedWinPP,
      codexByCards:s.standings.find(p => p.name === 'Codex').byCards }));
  }
}

function work() {
  const {spec,offset} = workerData;
  const engines = spec.variants.map(v => makeEngine(v.html || spec.html, v));
  for (let id = offset; id < spec.games; id += spec.workers) {
    const seed = (spec.seed + Math.imul(id,2654435761)) >>> 0, rng = random(seed);
    const pool = shuffle(['Viktor','Sasha','Sniper','Katya','Spite'],rng);
    const names = shuffle(['Codex','Grok',...pool.slice(0,spec.players-2)],rng), batch = [];
    let deals;
    for (let i=0; i<engines.length; i++) {
      const g = engines[i].pairedGame(seed,names,spec.mode);
      if (deals !== undefined && deals !== g.deals) throw Error('Paired deals differ');
      deals = g.deals;
      batch.push({id,seed,names,variant:spec.variants[i].name,scores:g.scores,rows:g.rows});
    }
    parentPort.postMessage(batch);
  }
}

if (require.main === module) {
  if (isMainThread) main().catch(e => { console.error(e); process.exitCode=1; });
  else work();
}
module.exports = { makeEngine, policySource, random, summarize };
