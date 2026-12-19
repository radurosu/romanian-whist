#!/usr/bin/env node
/**
 * test_claude.mjs — Claude AI vs Codex + Grok + rotating champion, same table.
 *
 * Does NOT touch index.html / multiplayer.html / test_champions.mjs.
 *
 * Usage:
 *   node test_claude.mjs --games 400
 *   node test_claude.mjs --calibrate --batches 15 --batch 120
 *   node test_claude.mjs --calibrate --batches 12 --batch 100 --eval 400
 *   node test_claude.mjs --seed 42 --players 4
 *
 * Pipeline:
 *   1) Auto-calibrate Claude bias only (Codex/Grok/champs frozen) from won−bid
 *   2) True endgame enumerate at ≤2 cards (not more PIMC)
 *   3) Claude wins if avg score and win% beat Codex AND Grok at the same table
 */

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
}
function has(name) { return argv.includes(name); }

function parseCppBias(raw) {
  const result = { 1:0, 2:0, 3:0, 4:0, 5:0, 6:0, 7:0, 8:0 };
  if (!raw) return result;
  for (const entry of raw.split(',')) {
    const [cpp, value] = entry.split(':');
    if (cpp in result && Number.isFinite(Number(value))) result[cpp] = Number(value);
  }
  return result;
}

const CALIBRATE = has('--calibrate');
const QUIET = has('--quiet');
const DIAGNOSE_BIDS = has('--diagnose-bids');
const NUM_BATCHES = parseInt(arg('--batches', '12'), 10);
const BATCH_SIZE  = parseInt(arg('--batch', '100'), 10);
const EVAL_GAMES  = parseInt(arg('--eval', CALIBRATE ? '0' : '400'), 10);
const NUM_GAMES   = parseInt(arg('--games', String(EVAL_GAMES || 400)), 10);
const FIXED_N     = parseInt(arg('--players', '4'), 10); // 0 = random 3-5
const SEED0       = arg('--seed', null) !== null ? parseInt(arg('--seed', '1'), 10) : null;

// ─── Deterministic RNG (optional) ───
let _rngState = SEED0 == null ? null : (SEED0 >>> 0) || 1;
let _dealRngState = SEED0 == null ? null : (((SEED0 >>> 0) ^ 0x9e3779b9) || 1);
function rand() {
  if (_rngState == null) return Math.random();
  // xorshift32
  let x = _rngState;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  _rngState = x >>> 0;
  return _rngState / 4294967296;
}

function randDeal() {
  if (_dealRngState == null) return Math.random();
  let x = _dealRngState;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  _dealRngState = x >>> 0;
  return _dealRngState / 4294967296;
}

function seedDecision(gameId, roundIndex, phase, player, trickIndex) {
  if (SEED0 == null) return;
  let x = (SEED0 >>> 0) || 1;
  for (const value of [gameId, roundIndex, phase, player, trickIndex]) {
    x ^= (value + 0x9e3779b9 + (x << 6) + (x >>> 2)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  }
  _rngState = x || 1;
}

// ─── Constants ───
const ALL_RANKS = ['A','K','Q','J','10','9','8','7','6','5','4','3','2'];
const SUITS     = ['spades','hearts','diamonds','clubs'];
const RV        = {A:14,K:13,Q:12,J:11,'10':10,'9':9,'8':8,'7':7,'6':6,'5':5,'4':4,'3':3,'2':2};

// Frozen prod-like champion params (from index.html biasMap / PLAYERS — NOT tuned here)
const CHAMPS = {
  Viktor: { style:'void',      noise:0.10, bias:0.229, aggr:1.00, bidSims:40, playSims:40 },
  Sasha:  { style:'tempo',     noise:0.12, bias:0.020, aggr:1.02, bidSims:40, playSims:40 },
  Sniper: { style:'sniper',    noise:0.08, bias:0.070, aggr:1.00, bidSims:40, playSims:40 },
  Katya:  { style:'precision', noise:0.08, bias:0.165, aggr:0.98, bidSims:40, playSims:40 },
  Tempo2: { style:'tempo',     noise:0.15, bias:0.020, aggr:1.02, bidSims:36, playSims:36 },
  Grok:   {
    style:'grok', noise:0.06, bias:0.0476, aggr:1.02, bidSims:72, playSims:72,
    cppBias:{ 1:0, 2:-0.001, 3:-0.017, 4:-0.022, 5:-0.032, 6:-0.020, 7:-0.050, 8:0.055 },
  },
};

// Codex — FROZEN opponent at prod settings (index.html CODEX_CFG).
const CODEX = {
  name: 'Codex',
  noise: 0,
  oneCardSims: 512,
  oneCardThreshold: 0.44,
  oneCardBidEvidence: true,
  bidSims: 72,
  playSims: 72,
  bias: 0,
  aggr: 1,
  useAwareness: true,
  cppBias: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 },
  bidOppWeight: 0,
  predictFutureBids: false,
  playOppWeight: 0,
  matchWeight: 0.25,
  spiteBonus: 2,
  posteriorCandidates: 5,
  posteriorSigma: 1.2,
  importanceSampling: true,
  playEvidenceWeight: 0,
  strategicTrick: false,
  oracle: false,
  useAiSim: false,
  betterMidTrick: true,
  endgameEnumerate: false,
  endgameMaxCards: 0,
  endgameSamples: 48,
};

// Claude — the challenger. Codex core + play-history posterior evidence +
// deeper search + true endgame enumeration at ≤3 cards.
// Only CLAUDE.bias / cppBias move under --calibrate.
const CLAUDE = {
  name: 'Claude',
  noise: 0,
  oneCardSims: parseInt(arg('--one-card-sims', '768'), 10),
  oneCardThreshold: parseFloat(arg('--one-card-threshold', '0.44')),
  oneCardBidEvidence: !has('--no-one-card-evidence'),
  bidSims: parseInt(arg('--bid-sims', '96'), 10),
  playSims: parseInt(arg('--play-sims', '96'), 10),
  bias: parseFloat(arg('--bias', '0')),
  aggr: parseFloat(arg('--aggr', '1')),
  useAwareness: !has('--no-awareness'),
  cppBias: parseCppBias(arg('--cpp-bias', '')),
  tuneCppBias: true,
  bidOppWeight: parseFloat(arg('--bid-opp-weight', '0')),
  predictFutureBids: has('--predict-bids'),
  playOppWeight: parseFloat(arg('--play-opp-weight', '0')),
  matchWeight: parseFloat(arg('--match-weight', '0.25')),
  spiteBonus: parseFloat(arg('--spite', '2')),
  posteriorCandidates: parseInt(arg('--posterior', '5'), 10),
  posteriorSigma: parseFloat(arg('--posterior-sigma', '1.2')),
  importanceSampling: !has('--resample'),
  playEvidenceWeight: parseFloat(arg('--play-evidence', '0.35')),
  strategicTrick: has('--strategic-trick'),
  oracle: false,
  useAiSim: false,
  betterMidTrick: true,
  endgameEnumerate: parseInt(arg('--endgame-cards', '3'), 10) > 0,
  endgameMaxCards: parseInt(arg('--endgame-cards', '3'), 10),
  endgameSamples: parseInt(arg('--endgame-samples', '64'), 10),
};

const CHAMP_NAMES = Object.keys(CHAMPS).filter(name => name !== 'Grok');
const bidDiagnostics = { n: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, se: 0, sae: 0, byCpp: {} };

// ─── Utils ───
function shuffle(a, rng = rand) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}
const cardKey = c => c.rank + c.suit;
const lowest  = cs => cs.reduce((b, c) => RV[c.rank] < RV[b.rank] ? c : b);
const highest = cs => cs.reduce((b, c) => RV[c.rank] > RV[b.rank] ? c : b);
const suitOf  = (hand, s) => hand.filter(c => c.suit === s);

function roundSeq(n) {
  const seq = [], max = 8;
  for (let i = 0; i < n; i++) seq.push(1);
  for (let c = 2; c < max; c++) seq.push(c);
  for (let i = 0; i < n; i++) seq.push(max);
  for (let c = max - 1; c >= 2; c--) seq.push(c);
  for (let i = 0; i < n; i++) seq.push(1);
  return seq;
}

function buildDeck(n) {
  const ranks = ALL_RANKS.slice(0, n * 2), deck = [];
  for (const s of SUITS) for (const r of ranks) deck.push({ rank: r, suit: s });
  return shuffle(deck, randDeal);
}

function beats(c, best, ls, trump) {
  if (c.suit === best.suit) return RV[c.rank] > RV[best.rank];
  if (trump && c.suit === trump && best.suit !== trump) return true;
  return false;
}

function legal(hand, ls, trump) {
  if (!ls) return hand.slice();
  const f = hand.filter(c => c.suit === ls);
  if (f.length) return f;
  if (trump) {
    const t = hand.filter(c => c.suit === trump);
    if (t.length) return t;
  }
  return hand.slice();
}

function unknown(G, hand) {
  const k = new Set([...hand, ...G.played, ...(G.trumpCard ? [G.trumpCard] : [])].map(cardKey));
  return G.fullDeck.filter(c => !k.has(cardKey(c)));
}

function scoreRound(taken, bid) {
  return taken === bid ? 5 + bid : -Math.abs(taken - bid);
}

function isMaster(card, hand, G) {
  const out = unknown(G, hand);
  return !out.some(c => c.suit === card.suit && RV[c.rank] > RV[card.rank]);
}

// ─── Baseline sim (champions) — mirrors test_champions / index roughly ───
function simPlayOutChamp(hands, bids, tw, trump, leader, n, spiteTarget) {
  const h = hands.map(hh => hh.slice());
  const tricksWon = tw.slice();
  let ld = leader;
  const maxT = Math.max(...h.map(hh => hh.length));

  for (let t = 0; t < maxT; t++) {
    if (!h[ld]?.length) break;
    const trick = [];
    let cur = ld;

    for (let p = 0; p < n; p++) {
      if (!h[cur]?.length) { cur = (cur + 1) % n; continue; }
      const ls = trick.length > 0 ? trick[0].card.suit : null;
      const isLast = trick.length === n - 1;
      let leg = h[cur];
      if (ls) {
        const f = leg.filter(c => c.suit === ls); if (f.length) leg = f;
        else if (trump) { const tt = leg.filter(c => c.suit === trump); if (tt.length) leg = tt; }
      }

      const need = tricksWon[cur] < (bids[cur] || 0);
      const made = !need;
      const curBest = trick.length
        ? trick.reduce((b, x) => beats(x.card, b.card, ls, trump) ? x : b)
        : null;
      const myWinners = curBest ? leg.filter(c => beats(c, curBest.card, ls, trump)) : leg.slice();

      let card;
      if (!ls) {
        if (need) {
          const aces = leg.filter(c => c.rank === 'A');
          if (aces.length) card = aces[0];
          else {
            let bestSuit = null, bestLen = 0;
            for (const s of SUITS) {
              if (s === trump) continue;
              const len = suitOf(leg, s).length;
              if (len > bestLen) { bestLen = len; bestSuit = s; }
            }
            if (bestSuit && bestLen >= 3) card = highest(suitOf(leg, bestSuit));
            else {
              let shortSuit = null, shortLen = 99;
              for (const s of SUITS) {
                if (s === trump) continue;
                const len = suitOf(leg, s).length;
                if (len > 0 && len < shortLen) { shortLen = len; shortSuit = s; }
              }
              card = shortSuit ? lowest(suitOf(leg, shortSuit)) : lowest(leg);
            }
          }
        } else card = lowest(leg);
      } else {
        if (need) {
          if (myWinners.length) {
            if (isLast) card = lowest(myWinners);
            else {
              const good = myWinners.filter(c => RV[c.rank] >= 10 || c.suit === trump);
              card = good.length ? lowest(good) : lowest(leg);
            }
          } else card = lowest(leg);
        } else if (made && spiteTarget !== undefined && curBest?.player === spiteTarget && myWinners.length) {
          card = lowest(myWinners);
        } else {
          const nonW = curBest ? leg.filter(c => !beats(c, curBest.card, ls, trump)) : leg;
          card = (nonW.length ? nonW : leg).reduce((b, c) => RV[c.rank] < RV[b.rank] ? c : b);
        }
      }

      h[cur] = h[cur].filter(c => !(c.rank === card.rank && c.suit === card.suit));
      trick.push({ player: cur, card });
      cur = (cur + 1) % n;
    }

    if (!trick.length) break;
    const ls2 = trick[0].card.suit;
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) if (beats(trick[i].card, best.card, ls2, trump)) best = trick[i];
    tricksWon[best.player]++;
    ld = best.player;
  }
  return tricksWon;
}

// ─── Codex sim — state-aware rollout (exact / desperate / blown) ───
function simPlayOutCodex(hands, bids, tw, trump, leader, n, spiteTarget) {
  const h = hands.map(hh => hh.slice());
  const tricksWon = tw.slice();
  let ld = leader;
  const maxT = Math.max(...h.map(hh => hh.length));

  for (let t = 0; t < maxT; t++) {
    if (!h[ld]?.length) break;
    const trick = [];
    let cur = ld;
    const remTricks = maxT - t;

    for (let p = 0; p < n; p++) {
      if (!h[cur]?.length) { cur = (cur + 1) % n; continue; }
      const ls = trick.length > 0 ? trick[0].card.suit : null;
      const isLast = trick.length === n - 1;
      const pos = trick.length;
      let leg = legal(h[cur], ls, trump);

      const bid = bids[cur] || 0;
      const won = tricksWon[cur];
      const need = bid - won; // >0 need, 0 exact, <0 blown
      const exact = need === 0;
      const desperate = need > 0 && need >= h[cur].length;
      const blown = need < 0;

      const curBest = trick.length
        ? trick.reduce((b, x) => beats(x.card, b.card, ls, trump) ? x : b)
        : null;
      const myWinners = curBest
        ? leg.filter(c => beats(c, curBest.card, ls, trump))
        : leg.slice();

      let card;

      if (!ls) {
        // Leading
        if (exact || blown) {
          // Dump lowest from longest non-trump
          let longS = null, longL = 0;
          for (const s of SUITS) {
            if (s === trump) continue;
            const len = suitOf(leg, s).length;
            if (len > longL) { longL = len; longS = s; }
          }
          card = longS ? lowest(suitOf(leg, longS)) : lowest(leg);
        } else if (desperate) {
          // Must win: cash highest / trump ace
          const masters = leg.filter(c => {
            // approximate: high rank or trump
            return RV[c.rank] >= 12 || (trump && c.suit === trump);
          });
          card = masters.length ? highest(masters) : highest(leg);
        } else {
          // Need some tricks: cash ace, else short-suit high to void, else high
          const aces = leg.filter(c => c.rank === 'A' && c.suit !== trump);
          if (aces.length) card = aces[0];
          else {
            let shortS = null, shortL = 99;
            for (const s of SUITS) {
              if (s === trump) continue;
              const len = suitOf(leg, s).length;
              if (len > 0 && len < shortL) { shortL = len; shortS = s; }
            }
            if (shortS && shortL <= 2 && trump && suitOf(h[cur], trump).length) {
              card = highest(suitOf(leg, shortS));
            } else {
              // Lead trump to strip if we have length and need several
              const tr = trump ? suitOf(leg, trump) : [];
              if (tr.length >= 3 && need >= 2) card = highest(tr);
              else card = highest(leg.filter(c => c.suit !== trump).length
                ? leg.filter(c => c.suit !== trump) : leg);
            }
          }
        }
      } else {
        // Following
        if (exact || blown) {
          // Avoid winning if possible
          const losers = curBest
            ? leg.filter(c => !beats(c, curBest.card, ls, trump))
            : [];
          if (losers.length) card = highest(losers); // shed high loser
          else card = lowest(leg); // forced to win — cheapest
        } else if (desperate) {
          if (myWinners.length) card = isLast ? lowest(myWinners) : highest(myWinners);
          else card = lowest(leg);
        } else if (need > 0) {
          if (myWinners.length) {
            if (isLast) card = lowest(myWinners);
            else if (pos === 1 && n >= 4) {
              // 2nd hand low: only rise with sure-looking winner
              const strong = myWinners.filter(c => RV[c.rank] >= 12 || c.suit === trump);
              card = strong.length ? lowest(strong) : lowest(leg);
            } else {
              const good = myWinners.filter(c => RV[c.rank] >= 10 || c.suit === trump);
              card = good.length ? lowest(good) : lowest(leg);
            }
          } else {
            // Can't win this trick — dump lowest non-trump if possible, else lowest
            card = lowest(leg);
          }
        } else if (spiteTarget !== undefined && curBest?.player === spiteTarget && myWinners.length) {
          card = lowest(myWinners);
        } else {
          const losers = curBest
            ? leg.filter(c => !beats(c, curBest.card, ls, trump))
            : leg;
          card = losers.length ? highest(losers) : lowest(leg);
        }
      }

      if (!card) card = leg[0];
      h[cur] = h[cur].filter(c => !(c.rank === card.rank && c.suit === card.suit));
      trick.push({ player: cur, card });
      cur = (cur + 1) % n;
    }

    if (!trick.length) break;
    const ls2 = trick[0].card.suit;
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) if (beats(trick[i].card, best.card, ls2, trump)) best = trick[i];
    tricksWon[best.player]++;
    ld = best.player;
  }
  return tricksWon;
}

// ─── Sampling ───
function sampleOppChamp(G, myHand, pi) {
  const unk = unknown(G, myHand).sort(() => rand() - 0.5);
  const opps = [];
  for (let i = 0; i < G.n; i++) {
    if (i !== pi) opps.push({ idx: i, need: G.hands[i].length, hand: [] });
  }
  let ci = 0;
  const maxN = Math.max(0, ...opps.map(o => o.need));
  for (let r = 0; r < maxN; r++) {
    for (const o of opps) {
      if (o.hand.length >= o.need || ci >= unk.length) continue;
      if (G.voids[o.idx]?.[unk[ci].suit]) {
        for (let j = ci + 1; j < unk.length; j++) {
          if (!G.voids[o.idx]?.[unk[j].suit]) {
            [unk[ci], unk[j]] = [unk[j], unk[ci]];
            break;
          }
        }
      }
      o.hand.push(unk[ci++]);
    }
  }
  const res = {};
  for (const o of opps) res[o.idx] = o.hand;
  return res;
}

function sampleOppUniform(G, myHand, pi) {
  const remaining = unknown(G, myHand);
  for (let i = remaining.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
  }

  const opps = [];
  for (let i = 0; i < G.n; i++) {
    if (i === pi) continue;
    const voidCount = Object.values(G.voids[i] || {}).filter(Boolean).length;
    opps.push({ idx: i, need: G.hands[i].length, voidCount, hand: [] });
  }
  opps.sort((a, b) => b.voidCount - a.voidCount || rand() - 0.5);

  for (const opp of opps) {
    for (let slot = 0; slot < opp.need; slot++) {
      const allowed = [];
      for (let i = 0; i < remaining.length; i++) {
        if (!G.voids[opp.idx]?.[remaining[i].suit]) allowed.push(i);
      }
      if (!allowed.length) break;
      const pick = allowed[Math.floor(rand() * allowed.length)];
      opp.hand.push(remaining[pick]);
      remaining.splice(pick, 1);
    }
  }

  // Void constraints can exhaust legal placements; pad so hand sizes stay exact
  // (endgame search requires full-size hands or the trick loop never closes).
  for (const opp of opps) {
    while (opp.hand.length < opp.need && remaining.length) {
      opp.hand.push(remaining.pop());
    }
  }

  const world = {};
  for (const opp of opps) world[opp.idx] = opp.hand;
  return world;
}

function estimateHandTricks(G, hand) {
  let estimate = 0;
  const trumpCount = G.trump ? suitOf(hand, G.trump).length : 0;

  for (const suit of SUITS) {
    const cards = suitOf(hand, suit);
    if (!cards.length) continue;
    const ranks = new Set(cards.map(c => c.rank));
    const isTrump = suit === G.trump;
    for (const card of cards) {
      if (isTrump) {
        estimate += ({ A:0.96, K:0.82, Q:0.64, J:0.48, '10':0.34, '9':0.23 }[card.rank] || 0.13);
      } else if (card.rank === 'A') {
        estimate += G.trump ? 0.82 : 0.93;
      } else if (card.rank === 'K') {
        estimate += (ranks.has('A') ? 0.55 : 0.34) * (G.trump ? 0.82 : 1);
      } else if (card.rank === 'Q') {
        estimate += (ranks.has('A') || ranks.has('K') ? 0.28 : 0.10) * (G.trump ? 0.82 : 1);
      } else if (card.rank === 'J') {
        estimate += (ranks.has('A') && ranks.has('K') ? 0.14 : 0.04) * (G.trump ? 0.82 : 1);
      }
    }
    if (isTrump && cards.length > 1) estimate += 0.08 * (cards.length - 1);
  }

  if (G.trump && trumpCount) {
    for (const suit of SUITS) {
      if (suit === G.trump) continue;
      const len = suitOf(hand, suit).length;
      if (len === 0) estimate += 0.24 * Math.min(trumpCount, 2);
      else if (len === 1 && hand.length >= 3) estimate += 0.08;
    }
  }
  const scaleByPlayers = {
    3:{ 1:1.06, 2:0.86, 3:0.92, 4:1.00, 5:1.09, 6:1.17, 7:1.13, 8:1.30 },
    4:{ 1:0.80, 2:0.88, 3:0.89, 4:1.03, 5:1.10, 6:1.16, 7:1.19, 8:1.50 },
    5:{ 1:0.78, 2:0.91, 3:0.87, 4:1.07, 5:1.11, 6:1.16, 7:1.21, 8:1.64 },
    6:{ 1:0.79, 2:0.88, 3:0.85, 4:1.07, 5:1.14, 6:1.24, 7:1.28, 8:2.01 },
  };
  const scale = scaleByPlayers[G.n]?.[G.cpp] || 1;
  return estimate * Math.max(0.62, 1 - (G.n - 2) * 0.08) * scale;
}

function posteriorLogWeight(G, hands, pi, cfg) {
  let logWeight = 0;
  for (let i = 0; i < G.n; i++) {
    if (i === pi || G.bids[i] === null) continue;
    const expected = (G.tw[i] || 0) + estimateHandTricks(G, hands[i] || []);
    const sigma = cfg.posteriorSigma * (i === G.dealer ? 1.35 : 1);
    const diff = expected - G.bids[i];
    logWeight -= diff * diff / (2 * sigma * sigma);
  }
  if (cfg.playEvidenceWeight > 0 && G.history?.length) {
    logWeight += cfg.playEvidenceWeight * observedPlayLogLikelihood(G, hands, pi);
  }
  return logWeight;
}

function observedPlayLogLikelihood(G, sampledHands, pi) {
  const hands = Array.from({ length: G.n }, (_, i) =>
    i === pi ? G.hands[i].slice() : (sampledHands[i] || []).slice());
  for (const event of G.history) hands[event.player].push(event.card);

  const tw = new Array(G.n).fill(0);
  let trick = [];
  let logLikelihood = 0;

  for (const event of G.history) {
    const ledSuit = trick.length ? trick[0].card.suit : null;
    const leg = legal(hands[event.player], ledSuit, G.trump);
    if (leg.length > 1) {
      const values = leg.map(card => observedPlayValue(card, event.player, trick, tw, G));
      const maxValue = Math.max(...values);
      const weights = values.map(value => Math.exp((value - maxValue) / 0.8));
      const total = weights.reduce((a, b) => a + b, 0);
      const chosen = leg.findIndex(card => cardKey(card) === cardKey(event.card));
      if (chosen < 0) return -20;
      logLikelihood += Math.log(Math.max(0.03, weights[chosen] / total));
    }

    const idx = hands[event.player].findIndex(card => cardKey(card) === cardKey(event.card));
    if (idx < 0) return -20;
    hands[event.player].splice(idx, 1);
    trick.push(event);

    if (trick.length === G.n) {
      const ls = trick[0].card.suit;
      let best = trick[0];
      for (let i = 1; i < trick.length; i++) {
        if (beats(trick[i].card, best.card, ls, G.trump)) best = trick[i];
      }
      tw[best.player]++;
      trick = [];
    }
  }
  return logLikelihood;
}

function observedPlayValue(card, player, trick, tw, G) {
  const need = tw[player] < (G.bids[player] || 0);
  const rank = (RV[card.rank] - 2) / 12;
  if (!trick.length) {
    if (need) return rank + (card.rank === 'A' ? 0.8 : 0) + (card.suit === G.trump ? 0.15 : 0);
    return 1 - rank;
  }

  const ledSuit = trick[0].card.suit;
  let best = trick[0];
  for (let i = 1; i < trick.length; i++) {
    if (beats(trick[i].card, best.card, ledSuit, G.trump)) best = trick[i];
  }
  const wins = beats(card, best.card, ledSuit, G.trump);
  if (need) return (wins ? 2.2 : 0) - rank * (wins ? 0.25 : 0.05);
  return (wins ? -1.8 : 1.4) + rank * (wins ? -0.1 : 0.25);
}

// Draw valid worlds from the uniform prior, then resample according to how well
// each world explains the opponents' bids. This uses bids as soft evidence,
// avoiding the old deterministic "high bidder gets every high card" distortion.
function sampleOppCodex(G, myHand, pi, cfg) {
  if (cfg.oracle) {
    const world = {};
    for (let i = 0; i < G.n; i++) if (i !== pi) world[i] = G.hands[i].slice();
    return world;
  }
  const candidates = [];
  let maxLogWeight = -Infinity;
  const count = Math.max(1, cfg.posteriorCandidates);
  for (let i = 0; i < count; i++) {
    const world = sampleOppUniform(G, myHand, pi);
    const logWeight = posteriorLogWeight(G, world, pi, cfg);
    candidates.push({ world, logWeight });
    if (logWeight > maxLogWeight) maxLogWeight = logWeight;
  }

  let total = 0;
  for (const candidate of candidates) {
    candidate.weight = Math.exp(candidate.logWeight - maxLogWeight);
    total += candidate.weight;
  }
  let pick = rand() * total;
  for (const candidate of candidates) {
    pick -= candidate.weight;
    if (pick <= 0) return candidate.world;
  }
  return candidates[candidates.length - 1].world;
}

function sampleCodexWorld(G, myHand, pi, cfg) {
  if (!cfg.importanceSampling || cfg.oracle) {
    return { hands: sampleOppCodex(G, myHand, pi, cfg), weight: 1 };
  }
  const hands = sampleOppUniform(G, myHand, pi);
  const logWeight = posteriorLogWeight(G, hands, pi, cfg);
  return { hands, weight: Math.exp(Math.max(-9, logWeight)) };
}

function spiteTarget(bids, tw, me) {
  let tgt = -1, minGap = Infinity;
  for (let i = 0; i < bids.length; i++) {
    if (i === me || bids[i] === null) continue;
    const gap = (bids[i] || 0) - tw[i];
    if (gap > 0 && gap < minGap) { minGap = gap; tgt = i; }
  }
  return tgt >= 0 ? tgt : undefined;
}

function simScore(pi, result, bids, oppWeight) {
  let my = scoreRound(result[pi], bids[pi] || 0);
  let bestOpp = -Infinity;
  for (let i = 0; i < bids.length; i++) {
    if (i === pi || bids[i] === null) continue;
    bestOpp = Math.max(bestOpp, scoreRound(result[i], bids[i] || 0));
  }
  return my - oppWeight * (bestOpp > -Infinity ? bestOpp : 0);
}

function aiSimScore(G, pi, result, bids, cfg) {
  const myRound = scoreRound(result[pi], bids[pi] || 0);
  if (cfg.matchWeight <= 0) {
    return simScore(pi, result, bids, cfg.playOppWeight);
  }

  const progress = G.roundCount > 1 ? G.ri / (G.roundCount - 1) : 0;
  const pressure = cfg.matchWeight * progress * progress;
  const myTotal = (G.scores?.[pi] || 0) + myRound;
  let bestOpponentTotal = -Infinity;
  for (let i = 0; i < G.n; i++) {
    if (i === pi) continue;
    bestOpponentTotal = Math.max(
      bestOpponentTotal,
      (G.scores?.[i] || 0) + scoreRound(result[i], bids[i] || 0)
    );
  }
  return myRound + pressure * (myTotal - bestOpponentTotal);
}

// ─── True endgame (≤2 cards): perfect-info playout under sampled worlds ───
// Each player selfishly maximizes own scoreRound at leaves. Tree depth is tiny
// (n players × ≤2 tricks), so we recurse all legal moves instead of PIMC rollouts.

function cloneHands(hands) {
  return hands.map(h => h.slice());
}

function removeCard(hand, card) {
  const i = hand.findIndex(c => c.rank === card.rank && c.suit === card.suit);
  if (i >= 0) hand.splice(i, 1);
  return hand;
}

/** Recursive multi-player endgame from a position (hands already exclude cards in trick). */
function endgameSearch(hands, bids, tw, trump, leader, n, trick, me, spite, cfg) {
  // Terminal: no cards left anywhere
  const anyLeft = hands.some(h => h.length > 0);
  if (!anyLeft && trick.length === 0) {
    let sc = scoreRound(tw[me], bids[me] || 0);
    if (spite !== undefined && tw[spite] !== (bids[spite] || 0)) sc += cfg.spiteBonus;
    // light relative pressure only if configured
    if (cfg.playOppWeight > 0) {
      let bestOpp = -Infinity;
      for (let i = 0; i < n; i++) {
        if (i === me) continue;
        bestOpp = Math.max(bestOpp, scoreRound(tw[i], bids[i] || 0));
      }
      sc -= cfg.playOppWeight * (bestOpp > -Infinity ? bestOpp : 0);
    }
    return { score: sc, tw };
  }

  // Resolve completed trick
  if (trick.length === n) {
    const ls = trick[0].card.suit;
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) {
      if (beats(trick[i].card, best.card, ls, trump)) best = trick[i];
    }
    const tw2 = tw.slice();
    tw2[best.player]++;
    return endgameSearch(hands, bids, tw2, trump, best.player, n, [], me, spite, cfg);
  }

  const cur = trick.length === 0 ? leader : (trick[trick.length - 1].player + 1) % n;
  const ls = trick.length > 0 ? trick[0].card.suit : null;
  const leg = (!hands[cur] || hands[cur].length === 0) ? [] : legal(hands[cur], ls, trump);
  if (!leg.length) {
    if (trick.length === 0) {
      return endgameSearch(hands, bids, tw, trump, (leader + 1) % n, n, [], me, spite, cfg);
    }
    // Empty hand mid-trick (degenerate world): resolve the trick with the
    // cards already played instead of recursing on the same position forever.
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) {
      if (beats(trick[i].card, best.card, ls, trump)) best = trick[i];
    }
    const tw2 = tw.slice();
    tw2[best.player]++;
    return endgameSearch(hands, bids, tw2, trump, best.player, n, [], me, spite, cfg);
  }

  // Player cur chooses card maximizing THEIR terminal score (selfish)
  // When cur === me we also use this for our decision values.
  let bestScore = -Infinity;
  let bestTw = tw;
  for (const card of leg) {
    const h2 = cloneHands(hands);
    removeCard(h2[cur], card);
    const t2 = trick.concat([{ player: cur, card }]);
    const res = endgameSearch(h2, bids, tw, trump, leader, n, t2, me, spite, cfg);
    // Score from cur's perspective for choice; from me for return when cur!==me still recurse fully
    // We need cur to pick argmax of cur's score. Recompute leaf from stored tw:
    const curSc = scoreRound(res.tw[cur], bids[cur] || 0);
    // Prefer own make, then spite against threats lightly for me only when evaluating me
    const val = cur === me ? res.score : curSc;
    if (val > bestScore) {
      bestScore = val;
      bestTw = res.tw;
    }
  }

  // Return value for `me` at this node (re-score from bestTw)
  let sc = scoreRound(bestTw[me], bids[me] || 0);
  if (spite !== undefined && bestTw[spite] !== (bids[spite] || 0)) sc += cfg.spiteBonus;
  if (cfg.playOppWeight > 0) {
    let bestOpp = -Infinity;
    for (let i = 0; i < n; i++) {
      if (i === me) continue;
      bestOpp = Math.max(bestOpp, scoreRound(bestTw[i], bids[i] || 0));
    }
    sc -= cfg.playOppWeight * (bestOpp > -Infinity ? bestOpp : 0);
  }
  return { score: sc, tw: bestTw };
}

/**
 * Enumerate my legal cards under sampled opponent hands with true endgame search.
 * Used when my remaining cards ≤ endgameMaxCards.
 */
function endgameChooseCard(G, pi, legalMoves, cfg) {
  if (legalMoves.length === 1) return legalMoves[0];
  const hand = G.hands[pi];
  const made = G.tw[pi] >= (G.bids[pi] || 0);
  const spite = made ? spiteTarget(G.bids, G.tw, pi) : undefined;
  const scores = {};
  for (const c of legalMoves) scores[cardKey(c)] = 0;

  const samples = cfg.endgameSamples;
  for (let s = 0; s < samples; s++) {
    const opp = sampleOppCodex(G, hand, pi, cfg);
    for (const card of legalMoves) {
      // Build full hands: me without chosen card yet — put card into trick first
      const allH = Array.from({ length: G.n }, (_, i) => {
        if (i === pi) return hand.filter(c => !(c.rank === card.rank && c.suit === card.suit));
        return (opp[i] || []).slice();
      });
      const trick = G.trick.map(t => ({ player: t.player, card: t.card }));
      trick.push({ player: pi, card });
      const res = endgameSearch(
        allH, G.bids, G.tw.slice(), G.trump, G.trickLeader, G.n, trick, pi, spite, cfg
      );
      scores[cardKey(card)] += res.score;
    }
  }

  let best = legalMoves[0], bestSc = -Infinity;
  for (const c of legalMoves) {
    if (scores[cardKey(c)] > bestSc) { bestSc = scores[cardKey(c)]; best = c; }
  }
  return best;
}

// ─── PIMC bid/play ───
function pimcBid(G, pi, sims, opts) {
  const hand = G.hands[pi], cpp = G.cpp;
  const scores = new Array(cpp + 1).fill(0);
  const sim = (opts.cfg && opts.cfg.useAiSim) ? simPlayOutCodex : simPlayOutChamp;
  const oppW = opts.cfg ? (opts.cfg.bidOppWeight ?? 0) : 0.0;

  for (let s = 0; s < sims; s++) {
    const sampled = opts.cfg
      ? sampleCodexWorld(G, hand, pi, opts.cfg)
      : { hands: sampleOppChamp(G, hand, pi), weight: 1 };
    const opp = sampled.hands;
    const allH = Array.from({ length: G.n }, (_, i) =>
      i === pi ? hand.slice() : (opp[i] || []));
    for (let bid = 0; bid <= cpp; bid++) {
      const bids = opts.cfg && opts.cfg.predictFutureBids
        ? predictRemainingBids(G, allH, pi, bid)
        : G.bids.map((b, i) => b !== null ? b : Math.round(allH[i].length / G.n));
      bids[pi] = bid;
      if (!(opts.cfg && opts.cfg.predictFutureBids)) {
        const sum = bids.reduce((a, b) => a + b, 0);
        if (sum === cpp) {
          for (let i = 0; i < G.n; i++) {
            if (i !== pi && G.bids[i] === null) {
              bids[i] = Math.max(0, bids[i] - 1);
              break;
            }
          }
        }
      }
      const tw = new Array(G.n).fill(0);
      const res = sim(
        allH.map(h => h.slice()), bids, tw, G.trump, (G.dealer + 1) % G.n, G.n, undefined
      );
      const value = opts.cfg && oppW > 0
        ? simScore(pi, res, bids, oppW)
        : scoreRound(res[pi], bid);
      scores[bid] += sampled.weight * value;
    }
  }
  let best = 0;
  for (let b = 1; b <= cpp; b++) if (scores[b] > scores[best]) best = b;
  return best;
}

function predictRemainingBids(G, hands, pi, myBid) {
  const bids = G.bids.slice();
  bids[pi] = myBid;
  let player = (pi + 1) % G.n;

  while (player !== (G.dealer + 1) % G.n) {
    if (bids[player] === null) {
      let estimate = estimateHandTricks(G, hands[player] || []);
      const prior = bids.filter(bid => bid !== null);
      if (prior.length) {
        const fair = G.cpp / G.n;
        const avg = prior.reduce((a, b) => a + b, 0) / prior.length;
        if (avg > fair * 1.25) estimate -= 0.15;
        else if (avg < fair * 0.75) estimate += 0.10;
      }
      let predicted = Math.max(0, Math.min(G.cpp, Math.round(estimate)));
      if (player === G.dealer) {
        const sum = bids.reduce((a, b) => a + (b ?? 0), 0);
        if (sum + predicted === G.cpp) {
          const low = predicted - 1;
          const high = predicted + 1;
          if (low >= 0 && high <= G.cpp) {
            predicted = Math.abs(estimate - low) <= Math.abs(estimate - high) ? low : high;
          } else if (low >= 0) predicted = low;
          else predicted = high;
        }
      }
      bids[player] = predicted;
    }
    player = (player + 1) % G.n;
  }
  return bids;
}

function completeTrickAndSim(G, pi, card, allH, tw0, spite, opts) {
  const sim = (opts.cfg && opts.cfg.useAiSim) ? simPlayOutCodex : simPlayOutChamp;
  const tw = tw0.slice();
  const trick2 = [...G.trick, { player: pi, card }];
  let ldr = G.trickLeader;
  const hands = allH.map(h => h.slice());

  if (trick2.length === G.n) {
    const ls = trick2[0].card.suit;
    let b = trick2[0];
    for (let i = 1; i < trick2.length; i++) if (beats(trick2[i].card, b.card, ls, G.trump)) b = trick2[i];
    tw[b.player]++;
    ldr = b.player;
  } else if (opts.cfg && opts.cfg.strategicTrick) {
    const result = strategicTrickResult(hands, G.bids, tw, G.trump, trick2, G.n);
    let sc = aiSimScore(G, pi, result, G.bids, opts.cfg);
    if (spite !== undefined && result[spite] !== G.bids[spite]) sc += opts.cfg.spiteBonus;
    return sc;
  } else {
    let cur = (pi + 1) % G.n, ct = trick2.slice();
    for (let p = ct.length; p < G.n; p++) {
      if (!hands[cur]?.length) { cur = (cur + 1) % G.n; continue; }
      const ls = ct[0].card.suit;
      let leg = legal(hands[cur], ls, G.trump);
      const curB = ct.reduce((b, t) => beats(t.card, b.card, ls, G.trump) ? t : b);
      const wins = leg.filter(c => beats(c, curB.card, ls, G.trump));
      const needT = tw[cur] < (G.bids[cur] || 0);
      const isLast = ct.length === G.n - 1;
      let pick;
      if (opts.cfg && opts.cfg.betterMidTrick) {
        if (needT) {
          if (wins.length) {
            pick = isLast
              ? lowest(wins)
              : (wins.filter(c => RV[c.rank] >= 10 || c.suit === G.trump).length
                  ? lowest(wins.filter(c => RV[c.rank] >= 10 || c.suit === G.trump))
                  : lowest(leg));
          } else pick = lowest(leg);
        } else {
          const losers = leg.filter(c => !beats(c, curB.card, ls, G.trump));
          pick = losers.length ? lowest(losers) : lowest(leg);
        }
      } else {
        pick = needT ? (wins.length ? lowest(wins) : lowest(leg)) : lowest(leg);
      }
      if (!pick) pick = leg[0];
      hands[cur] = hands[cur].filter(c => !(c.rank === pick.rank && c.suit === pick.suit));
      ct.push({ player: cur, card: pick });
      cur = (cur + 1) % G.n;
    }
    const ls = ct[0].card.suit;
    let b = ct[0];
    for (let i = 1; i < ct.length; i++) if (beats(ct[i].card, b.card, ls, G.trump)) b = ct[i];
    tw[b.player]++;
    ldr = b.player;
  }

  const res = sim(hands, G.bids, tw, G.trump, ldr, G.n, spite);
  let sc;
  if (opts.cfg) {
    sc = aiSimScore(G, pi, res, G.bids, opts.cfg);
    if (spite !== undefined && res[spite] !== G.bids[spite]) sc += opts.cfg.spiteBonus;
  } else {
    sc = scoreRound(res[pi], G.bids[pi] || 0);
    if (spite !== undefined && res[spite] !== G.bids[spite]) sc += 2.0;
  }
  return sc;
}

function strategicTrickResult(hands, bids, tw, trump, trick, n) {
  if (trick.length === n) {
    const ledSuit = trick[0].card.suit;
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) {
      if (beats(trick[i].card, best.card, ledSuit, trump)) best = trick[i];
    }
    const tw2 = tw.slice();
    tw2[best.player]++;
    return simPlayOutChamp(hands, bids, tw2, trump, best.player, n, undefined);
  }

  const cur = (trick[trick.length - 1].player + 1) % n;
  const ledSuit = trick[0].card.suit;
  const leg = legal(hands[cur], ledSuit, trump);
  const options = strategicTrickOptions(leg, trick, bids, tw, cur, trump);
  let bestResult = null;
  let bestValue = -Infinity;

  for (const card of options) {
    const nextHands = hands.map(hand => hand.slice());
    const idx = nextHands[cur].findIndex(c => cardKey(c) === cardKey(card));
    if (idx >= 0) nextHands[cur].splice(idx, 1);
    const result = strategicTrickResult(
      nextHands, bids, tw, trump, trick.concat([{ player: cur, card }]), n
    );
    const value = scoreRound(result[cur], bids[cur] || 0);
    if (value > bestValue) {
      bestValue = value;
      bestResult = result;
    }
  }
  return bestResult || simPlayOutChamp(hands, bids, tw, trump, cur, n, undefined);
}

function strategicTrickOptions(leg, trick, bids, tw, cur, trump) {
  if (leg.length <= 2) return leg;
  const ledSuit = trick[0].card.suit;
  let best = trick[0];
  for (let i = 1; i < trick.length; i++) {
    if (beats(trick[i].card, best.card, ledSuit, trump)) best = trick[i];
  }
  const winners = leg.filter(card => beats(card, best.card, ledSuit, trump));
  const losers = leg.filter(card => !beats(card, best.card, ledSuit, trump));
  const need = tw[cur] < (bids[cur] || 0);
  const primary = need ? winners : losers;
  const pool = primary.length ? primary : leg;
  const picks = need ? [lowest(pool), highest(pool)] : [highest(pool), lowest(pool)];
  return picks.filter((card, index) => picks.findIndex(c => cardKey(c) === cardKey(card)) === index);
}

function pimcCard(G, pi, legalMoves, sims, opts) {
  if (legalMoves.length === 1) return legalMoves[0];
  // Codex endgame: true tree search under samples (not more PIMC)
  if (opts.cfg && opts.cfg.endgameEnumerate && G.hands[pi].length <= opts.cfg.endgameMaxCards) {
    return endgameChooseCard(G, pi, legalMoves, opts.cfg);
  }

  const hand = G.hands[pi];
  const scores = {};
  for (const c of legalMoves) scores[cardKey(c)] = 0;
  const made = G.tw[pi] >= (G.bids[pi] || 0);
  const spite = made ? spiteTarget(G.bids, G.tw, pi) : undefined;

  for (let s = 0; s < sims; s++) {
    const sampled = opts.cfg
      ? sampleCodexWorld(G, hand, pi, opts.cfg)
      : { hands: sampleOppChamp(G, hand, pi), weight: 1 };
    const opp = sampled.hands;
    for (const card of legalMoves) {
      const allH = Array.from({ length: G.n }, (_, i) =>
        i === pi
          ? hand.filter(c => !(c.rank === card.rank && c.suit === card.suit))
          : (opp[i] || []));
      scores[cardKey(card)] += sampled.weight * completeTrickAndSim(G, pi, card, allH, G.tw, spite, opts);
    }
  }

  let best = legalMoves[0], bestSc = -Infinity;
  for (const c of legalMoves) {
    if (scores[cardKey(c)] > bestSc) { bestSc = scores[cardKey(c)]; best = c; }
  }
  return best;
}

// ─── Bid helpers ───
function comb(n, k) {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = r * (n - i) / (i + 1);
  return r;
}

// Exact 1-card hypergeometric (prod index.html)
function prob1Exact(card, n, trump) {
  const val = RV[card.rank];
  const rps = n * 2;
  const used = ALL_RANKS.slice(0, rps);
  const deckSize = rps * 4;
  const pool = deckSize - 1;
  const K = n - 1;
  let beaters = 0;
  for (const s of SUITS) {
    for (const r of used) {
      if (s === card.suit && r === card.rank) continue;
      const v = RV[r];
      if (trump) {
        if (s === trump && card.suit !== trump) { beaters++; continue; }
        if (s !== trump && card.suit === trump) continue;
        if (s === trump && card.suit === trump && v > val) { beaters++; continue; }
      }
      if (s === card.suit && v > val) beaters++;
    }
  }
  if (pool - beaters < K) return 0;
  return comb(pool - beaters, K) / comb(pool, K);
}

// In a one-card round every play is forced. Sampling the other seats therefore
// models leader position and the led suit exactly; the old rank-only formula
// only represented the special case where this player leads.
function aiOneCardWinProb(G, pi, cfg) {
  const myCard = G.hands[pi][0];
  const pool = unknown(G, G.hands[pi]);
  const leader = (G.dealer + 1) % G.n;
  let weightedWins = 0;
  let totalWeight = 0;

  for (let sim = 0; sim < cfg.oneCardSims; sim++) {
    const cards = pool.slice();
    for (let i = 0; i < G.n - 1; i++) {
      const j = i + Math.floor(rand() * (cards.length - i));
      [cards[i], cards[j]] = [cards[j], cards[i]];
    }

    const trick = [];
    const seatCards = new Array(G.n);
    let oi = 0;
    for (let offset = 0; offset < G.n; offset++) {
      const player = (leader + offset) % G.n;
      const card = player === pi ? myCard : cards[oi++];
      seatCards[player] = card;
      trick.push({ player, card });
    }

    const ledSuit = trick[0].card.suit;
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) {
      if (beats(trick[i].card, best.card, ledSuit, G.trump)) best = trick[i];
    }
    let weight = 1;
    if (cfg.oneCardBidEvidence) {
      for (let player = 0; player < G.n; player++) {
        if (player === pi || G.bids[player] === null) continue;
        const profile = CHAMPS[G.names[player]];
        const noise = profile?.noise || 0.1;
        const estimate = prob1Exact(seatCards[player], G.n, G.trump);
        const pBidOne = Math.max(0, Math.min(1, (estimate + noise / 2 - 0.5) / noise));
        const likelihood = G.bids[player] === 1 ? pBidOne : 1 - pBidOne;
        weight *= Math.max(0.02, likelihood);
      }
    }
    totalWeight += weight;
    if (best.player === pi) weightedWins += weight;
  }
  return totalWeight > 0 ? weightedWins / totalWeight : 0;
}

function constrainBid(G, bid, est) {
  if (G.bids.filter(b => b !== null).length < G.n - 1) return bid;
  const sum = G.bids.reduce((a, b) => a + (b ?? 0), 0);
  if (sum + bid === G.cpp) {
    const lo = bid - 1, hi = bid + 1;
    if (lo >= 0 && hi <= G.cpp) bid = Math.abs(est - lo) < Math.abs(est - hi) ? lo : hi;
    else if (lo >= 0) bid = lo;
    else bid = hi;
    bid = Math.max(0, Math.min(G.cpp, bid));
  }
  return bid;
}

function awarenessAdj(G, est) {
  const others = G.bids.filter(b => b !== null);
  if (!others.length) return est;
  const avg = others.reduce((a, b) => a + b, 0) / others.length;
  const fair = G.cpp / G.n;
  if (avg > fair * 1.2) est -= 0.3 + (avg - fair * 1.2) * 0.2;
  else if (avg < fair * 0.8) est += 0.2 + (fair * 0.8 - avg) * 0.15;
  return est;
}

// ─── Player APIs ───
function champBid(G, pi) {
  const name = G.names[pi], p = CHAMPS[name], cpp = G.cpp;
  if (cpp === 1) {
    let est = prob1Exact(G.hands[pi][0], G.n, G.trump) + (rand() - 0.5) * p.noise;
    return constrainBid(G, Math.max(0, Math.min(1, Math.round(est))), est);
  }
  let bid = pimcBid(G, pi, p.bidSims, {}) + p.bias * Math.min(1, cpp / 4);
  bid += p.cppBias?.[cpp] || 0;
  bid = awarenessAdj(G, bid) * p.aggr;
  bid = Math.max(0, Math.min(cpp, Math.round(bid)));
  return constrainBid(G, bid, bid);
}

function aiBid(G, pi, cfg) {
  const cpp = G.cpp;
  if (cpp === 1) {
    const winProb = aiOneCardWinProb(G, pi, cfg);
    // EV(bid 1)=7p-1 and EV(bid 0)=5-6p, so the risk-neutral cutoff is 6/13.
    const bid = winProb > cfg.oneCardThreshold ? 1 : 0;
    return constrainBid(G, bid, winProb);
  }
  // pimc + global bias + per-cpp residual + awareness * aggr
  let bid = pimcBid(G, pi, cfg.bidSims, { cfg });
  bid += cfg.bias * Math.min(1, cpp / 4);
  bid += cfg.cppBias[cpp] || 0;
  if (cfg.useAwareness) bid = awarenessAdj(G, bid);
  bid *= cfg.aggr;
  bid += (rand() - 0.5) * cfg.noise * 0.5;
  bid = Math.max(0, Math.min(cpp, Math.round(bid)));
  return constrainBid(G, bid, bid);
}

function aiCard(G, pi, leg, cfg) {
  return pimcCard(G, pi, leg, cfg.playSims, { cfg });
}

function champCard(G, pi, leg) {
  return pimcCard(G, pi, leg, CHAMPS[G.names[pi]].playSims, {});
}

// ─── Single game: Claude + Codex + Grok always seated + rotating champs ───
function playGame(gameId) {
  const n = FIXED_N > 0 ? FIXED_N : (3 + Math.floor(randDeal() * 3));
  const heroes = ['Claude', 'Codex', 'Grok'].slice(0, Math.min(3, n));
  const champs = shuffle(CHAMP_NAMES, randDeal).slice(0, Math.max(0, n - heroes.length));
  const names = shuffle([...heroes, ...champs], randDeal);

  const seq = roundSeq(n);
  const scores = new Array(n).fill(0);
  const stats = names.map(() => ({ exact: 0, over: 0, under: 0, total: 0, bidSum: 0, wonSum: 0 }));
  // per-cpp calibration for Codex
  const codexCpp = {};
  let dealer = 0;

  for (let ri = 0; ri < seq.length; ri++) {
    const cpp = seq[ri];
    const bids = new Array(n).fill(null);
    const tw = new Array(n).fill(0);
    const deck = buildDeck(n);
    const hands = Array.from({ length: n }, () => []);
    for (let i = 0; i < cpp; i++) for (let p = 0; p < n; p++) hands[p].push(deck[i * n + p]);
    const tot = cpp * n;
    const trumpCard = tot < deck.length ? deck[tot] : null;
    const trump = trumpCard?.suit || null;
    const voids = Array.from({ length: n }, () => ({}));
    const played = [];

    const G = {
      n, names, cpp, bids, tw, hands, trump, trumpCard,
      fullDeck: deck.slice(), voids, played,
      dealer, trick: [], trickLeader: (dealer + 1) % n, history: [],
      scores, roundCount: seq.length, ri,
    };

    let bidder = (dealer + 1) % n;
    for (let i = 0; i < n; i++) {
      seedDecision(gameId, ri, 0, bidder, 0);
      if (names[bidder] === 'Claude') bids[bidder] = aiBid(G, bidder, CLAUDE);
      else if (names[bidder] === 'Codex') bids[bidder] = aiBid(G, bidder, CODEX);
      else bids[bidder] = champBid(G, bidder);
      bidder = (bidder + 1) % n;
    }

    if (DIAGNOSE_BIDS) {
      for (let p = 0; p < n; p++) {
        if (names[p] === 'Claude' || names[p] === 'Codex') continue;
        const x = estimateHandTricks(G, hands[p]);
        const y = bids[p];
        const d = x - y;
        const s = bidDiagnostics;
        s.n++; s.sx += x; s.sy += y; s.sxx += x * x; s.syy += y * y; s.sxy += x * y;
        s.se += d * d; s.sae += Math.abs(d);
        if (!s.byCpp[cpp]) s.byCpp[cpp] = { n: 0, sx: 0, sy: 0, se: 0 };
        const c = s.byCpp[cpp];
        c.n++; c.sx += x; c.sy += y; c.se += d * d;
      }
    }

    let leader = (dealer + 1) % n;
    for (let trick = 0; trick < cpp; trick++) {
      G.trick = [];
      G.trickLeader = leader;
      for (let p = 0; p < n; p++) {
        const pi = (leader + p) % n;
        seedDecision(gameId, ri, 1, pi, trick);
        const ls = G.trick.length > 0 ? G.trick[0].card.suit : null;
        const leg = legal(hands[pi], ls, trump);
        const card = names[pi] === 'Claude'
          ? aiCard(G, pi, leg, CLAUDE)
          : names[pi] === 'Codex'
            ? aiCard(G, pi, leg, CODEX)
            : champCard(G, pi, leg);
        G.history.push({ player: pi, card });
        G.trick.push({ player: pi, card });
        hands[pi] = hands[pi].filter(c => !(c.rank === card.rank && c.suit === card.suit));
        played.push(card);
        if (ls && card.suit !== ls) voids[pi][ls] = true;
      }
      const ls = G.trick[0].card.suit;
      let best = G.trick[0];
      for (let i = 1; i < G.trick.length; i++) {
        if (beats(G.trick[i].card, best.card, ls, trump)) best = G.trick[i];
      }
      tw[best.player]++;
      leader = best.player;
    }

    for (let p = 0; p < n; p++) {
      const b = bids[p], w = tw[p];
      scores[p] += scoreRound(w, b);
      stats[p].total++;
      stats[p].bidSum += b;
      stats[p].wonSum += w;
      if (w === b) stats[p].exact++;
      else if (w > b) stats[p].over++;
      else stats[p].under++;

      if (names[p] === 'Claude') {
        if (!codexCpp[cpp]) codexCpp[cpp] = { n: 0, exact: 0, over: 0, under: 0, bid: 0, won: 0 };
        const g = codexCpp[cpp];
        g.n++; g.bid += b; g.won += w;
        if (w === b) g.exact++;
        else if (w > b) g.over++;
        else g.under++;
      }
    }
    dealer = (dealer + 1) % n;
  }
  return { names, scores, stats, codexCpp };
}

// ─── Aggregate helpers ───
function emptyAgg() {
  const agg = {};
  const ensure = name => {
    if (!agg[name]) {
      agg[name] = {
        score: 0, exact: 0, over: 0, under: 0, total: 0,
        wins: 0, games: 0, bidSum: 0, wonSum: 0,
      };
    }
    return agg[name];
  };
  ensure('Claude');
  ensure('Codex');
  ensure('Grok');
  for (const c of CHAMP_NAMES) ensure(c);
  return { agg, ensure };
}

let nextGameId = 0;

function runGames(nGames, { reportEvery, label, t0 } = {}) {
  const { agg, ensure } = emptyAgg();
  const codexCppAll = {};
  const every = reportEvery || Math.max(25, Math.floor(nGames / 8));
  const start = t0 || Date.now();

  for (let g = 0; g < nGames; g++) {
    const { names, scores, stats, codexCpp } = playGame(nextGameId++);
    const mx = Math.max(...scores);
    const winners = names.filter((_, i) => scores[i] === mx);
    names.forEach((name, i) => {
      const a = ensure(name);
      a.score += scores[i];
      a.exact += stats[i].exact;
      a.over += stats[i].over;
      a.under += stats[i].under;
      a.total += stats[i].total;
      a.bidSum += stats[i].bidSum;
      a.wonSum += stats[i].wonSum;
      a.games++;
      if (scores[i] === mx) a.wins += 1 / winners.length;
    });
    for (const [cpp, s] of Object.entries(codexCpp)) {
      if (!codexCppAll[cpp]) codexCppAll[cpp] = { n: 0, exact: 0, over: 0, under: 0, bid: 0, won: 0 };
      const t = codexCppAll[cpp];
      t.n += s.n; t.exact += s.exact; t.over += s.over; t.under += s.under;
      t.bid += s.bid; t.won += s.won;
    }
    if (!QUIET && ((g + 1) % every === 0 || g === nGames - 1)) {
      const gr = agg.Claude;
      const elapsed = ((Date.now() - start) / 1000).toFixed(0);
      const wr = (100 * gr.wins / gr.games).toFixed(1);
      const acc = gr.total ? (100 * gr.exact / gr.total).toFixed(1) : '—';
      const avg = (gr.score / gr.games).toFixed(1);
      const md = gr.total ? ((gr.wonSum - gr.bidSum) / gr.total) : 0;
      process.stdout.write(
        `  … ${label || ''} ${g + 1}/${nGames}  Claude win%=${wr} make%=${acc} avg=${avg} won-bid=${md >= 0 ? '+' : ''}${md.toFixed(3)}  bias=${CLAUDE.bias.toFixed(3)}  (${elapsed}s)\n`
      );
    }
  }
  return { agg, codexCppAll };
}

function rankAgg(agg) {
  return Object.entries(agg)
    .filter(([, a]) => a.games > 0)
    .map(([name, a]) => ({
      name,
      games: a.games,
      avg: a.score / a.games,
      win: 100 * a.wins / a.games,
      make: a.total ? 100 * a.exact / a.total : 0,
      over: a.total ? 100 * a.over / a.total : 0,
      under: a.total ? 100 * a.under / a.total : 0,
      meanDiff: a.total ? (a.wonSum - a.bidSum) / a.total : 0,
    }))
    .sort((a, b) => b.avg - a.avg);
}

function printStandings(ranked, codexCppAll) {
  console.log('\n── Final standings (by avg score) ──');
  console.log(
    `${'Player'.padEnd(10)} ${'Games'.padStart(6)} ${'AvgSc'.padStart(7)} ${'Win%'.padStart(6)} ${'Make%'.padStart(6)} ${'Over%'.padStart(6)} ${'Under%'.padStart(7)} ${'won-bid'.padStart(8)}`
  );
  console.log('─'.repeat(64));
  for (const p of ranked) {
    const star = p.name === 'Claude' ? ' ◀' : (p.name === 'Codex' || p.name === 'Grok') ? ' •' : '';
    console.log(
      `${p.name.padEnd(10)} ${String(p.games).padStart(6)} ${p.avg.toFixed(1).padStart(7)} ${p.win.toFixed(1).padStart(5)}% ${p.make.toFixed(1).padStart(5)}% ${p.over.toFixed(1).padStart(5)}% ${p.under.toFixed(1).padStart(6)}% ${p.meanDiff >= 0 ? '+' : ''}${p.meanDiff.toFixed(3).padStart(7)}${star}`
    );
  }

  if (codexCppAll && Object.keys(codexCppAll).length) {
    console.log('\n── Claude bid calibration by hand size ──');
    console.log(`${'cpp'.padStart(4)} ${'n'.padStart(6)} ${'Make%'.padStart(6)} ${'avgBid'.padStart(7)} ${'avgWon'.padStart(7)} ${'won-bid'.padStart(8)} ${'cppBias'.padStart(8)}`);
    for (const cpp of Object.keys(codexCppAll).map(Number).sort((a, b) => a - b)) {
      const s = codexCppAll[cpp];
      const make = 100 * s.exact / s.n;
      const ab = s.bid / s.n, aw = s.won / s.n;
      const cb = CLAUDE.cppBias[cpp] || 0;
      console.log(
        `${String(cpp).padStart(4)} ${String(s.n).padStart(6)} ${make.toFixed(1).padStart(5)}% ${ab.toFixed(2).padStart(7)} ${aw.toFixed(2).padStart(7)} ${(aw - ab >= 0 ? '+' : '') + (aw - ab).toFixed(3).padStart(7)} ${cb.toFixed(3).padStart(8)}`
      );
    }
  }
}

function printVerdict(ranked, elapsed, nGames) {
  const me = ranked.find(p => p.name === 'Claude');
  const codex = ranked.find(p => p.name === 'Codex');
  const grok = ranked.find(p => p.name === 'Grok');
  console.log(`\n── Verdict ──`);
  console.log(`  Claude, Codex, Grok seated every game; champs rotate. Fair win share @4p = 25%.`);
  if (me && codex && grok) {
    const dC = me.avg - codex.avg, dG = me.avg - grok.avg;
    console.log(`  Claude avg ${me.avg.toFixed(1)} vs Codex ${codex.avg.toFixed(1)} (Δ ${dC >= 0 ? '+' : ''}${dC.toFixed(1)})  vs Grok ${grok.avg.toFixed(1)} (Δ ${dG >= 0 ? '+' : ''}${dG.toFixed(1)})`);
    console.log(`  Win%: Claude ${me.win.toFixed(1)}  Codex ${codex.win.toFixed(1)}  Grok ${grok.win.toFixed(1)}`);
    console.log(`  Claude bias=${CLAUDE.bias.toFixed(4)} cppBias=${JSON.stringify(CLAUDE.cppBias)}`);
    if (dC > 1.5 && me.win > codex.win && dG > 0) console.log(`  → Claude beats Codex and Grok.`);
    else if (dC > 0 && dG > 0) console.log(`  → Claude ahead of both on avg — margin thin, run more games.`);
    else console.log(`  → Claude NOT clearly ahead yet.`);
  }
  console.log(`  ${nGames} games in ${elapsed}s`);
  console.log(`  Prod files: untouched.\n`);
}

/** Claude-only bias calibration. Codex/Grok/champs frozen. */
function calibrateClaude() {
  console.log(`\n╔══ Claude-only bias calibration ══╗`);
  console.log(`  batches=${NUM_BATCHES} × ${BATCH_SIZE}  table=${FIXED_N || 'rand'}p  seed=${SEED0 ?? 'none'}`);
  console.log(`  endgameEnumerate=${CLAUDE.endgameEnumerate} maxCards=${CLAUDE.endgameMaxCards} samples=${CLAUDE.endgameSamples}`);
  console.log(`  field FROZEN; only CLAUDE.bias / cppBias move\n`);
  console.log(
    `${'B'.padEnd(4)} ${'bias'.padStart(7)} ${'AvgSc'.padStart(7)} ${'Make%'.padStart(6)} ${'Win%'.padStart(6)} ${'won-bid'.padStart(8)} ${'Δbias'.padStart(8)}`
  );
  console.log('─'.repeat(55));

  const t0 = Date.now();
  let lastCpp = null;

  for (let b = 0; b < NUM_BATCHES; b++) {
    const lr = Math.max(0.01, 0.08 * Math.pow(0.88, b));
    const { agg, codexCppAll } = runGames(BATCH_SIZE, {
      reportEvery: BATCH_SIZE + 1, // silence mid-batch
      label: `calB${b + 1}`,
      t0,
    });
    const gr = agg.Claude;
    const meanDiff = gr.total ? (gr.wonSum - gr.bidSum) / gr.total : 0;
    // underbid (won>bid, meanDiff>0) → raise bias; overbid → lower
    const before = CLAUDE.bias;
    CLAUDE.bias += meanDiff * lr * 2.5;
    CLAUDE.bias = Math.max(-0.3, Math.min(0.8, CLAUDE.bias));

    if (CLAUDE.tuneCppBias && codexCppAll) {
      for (const [cppStr, s] of Object.entries(codexCppAll)) {
        const cpp = Number(cppStr);
        if (cpp <= 1 || s.n < 8) continue;
        const md = (s.won - s.bid) / s.n;
        CLAUDE.cppBias[cpp] = (CLAUDE.cppBias[cpp] || 0) + md * lr;
        CLAUDE.cppBias[cpp] = Math.max(-0.4, Math.min(0.5, CLAUDE.cppBias[cpp]));
      }
    }

    const avg = gr.score / gr.games;
    const make = gr.total ? 100 * gr.exact / gr.total : 0;
    const win = 100 * gr.wins / gr.games;
    const dBias = CLAUDE.bias - before;
    console.log(
      `B${String(b + 1).padStart(2)} ${CLAUDE.bias.toFixed(3).padStart(7)} ${avg.toFixed(1).padStart(7)} ${make.toFixed(1).padStart(5)}% ${win.toFixed(1).padStart(5)}% ${meanDiff >= 0 ? '+' : ''}${meanDiff.toFixed(3).padStart(7)} ${dBias >= 0 ? '+' : ''}${dBias.toFixed(3).padStart(7)}`
    );
    lastCpp = codexCppAll;
  }

  console.log(`\n── Calibrated Claude params ──`);
  console.log(`  bias=${CLAUDE.bias.toFixed(4)}  aggr=${CLAUDE.aggr.toFixed(3)}  noise=${CLAUDE.noise}`);
  console.log(`  cppBias=${JSON.stringify(CLAUDE.cppBias)}`);
  console.log(`  copy-ready: CLAUDE.bias = ${CLAUDE.bias.toFixed(4)};`);
  console.log(`  elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
  return lastCpp;
}

function evaluateClaude(nGames) {
  if (!QUIET) {
    console.log(`\n╔══ Claude eval vs Codex + Grok + champs ══╗`);
    console.log(`  games=${nGames}  table=${FIXED_N || 'rand'}p  seed=${SEED0 ?? 'none'}`);
    console.log(`  bias=${CLAUDE.bias.toFixed(4)}  endgame=${CLAUDE.endgameEnumerate}@≤${CLAUDE.endgameMaxCards}`);
    console.log(`  sims bid/play=${CLAUDE.bidSims}/${CLAUDE.playSims}  (prod untouched)\n`);
  }

  const t0 = Date.now();
  const { agg, codexCppAll } = runGames(nGames, { label: 'eval', t0 });
  const ranked = rankAgg(agg);
  if (QUIET) {
    const claude = ranked.find(p => p.name === 'Claude');
    const bestOpponent = ranked.find(p => p.name !== 'Claude');
    const codexByCpp = Object.fromEntries(Object.entries(codexCppAll).map(([cpp, c]) => [cpp, {
      n: c.n, make: 100 * c.exact / c.n,
      avgBid: c.bid / c.n, avgWon: c.won / c.n,
      meanDiff: (c.won - c.bid) / c.n,
    }]));
    const diagnostics = DIAGNOSE_BIDS ? (() => {
      const s = bidDiagnostics;
      const cov = s.sxy - s.sx * s.sy / s.n;
      const vx = s.sxx - s.sx * s.sx / s.n;
      const vy = s.syy - s.sy * s.sy / s.n;
      return {
        n: s.n, rmse: Math.sqrt(s.se / s.n), mae: s.sae / s.n,
        correlation: cov / Math.sqrt(vx * vy),
        slope: cov / vx, intercept: (s.sy - (cov / vx) * s.sx) / s.n,
        byCpp: Object.fromEntries(Object.entries(s.byCpp).map(([cpp, c]) => [cpp, {
          n: c.n, estimate: c.sx / c.n, bid: c.sy / c.n, rmse: Math.sqrt(c.se / c.n),
        }])),
      };
    })() : undefined;
    console.log(JSON.stringify({
      seed: SEED0, players: FIXED_N, games: nGames,
      posterior: CLAUDE.posteriorCandidates, sigma: CLAUDE.posteriorSigma,
      playOppWeight: CLAUDE.playOppWeight, bias: CLAUDE.bias,
      claude, bestOpponent, ranked, codexByCpp, diagnostics,
    }));
  } else {
    printStandings(ranked, codexCppAll);
    printVerdict(ranked, ((Date.now() - t0) / 1000).toFixed(1), nGames);
  }
  return ranked;
}

function main() {
  if (CALIBRATE) {
    calibrateClaude();
    const evalN = parseInt(arg('--eval', '0'), 10);
    if (evalN > 0) evaluateClaude(evalN);
    else {
      console.log(`  (skip eval — pass --eval 400 to measure after calibrate)\n`);
    }
  } else {
    evaluateClaude(NUM_GAMES);
  }
}

main();
