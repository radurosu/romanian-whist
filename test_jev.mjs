#!/usr/bin/env node
/**
 * test_jev.mjs — TypeSafe Jev (live API) vs frozen champions + prod Grok.
 *
 * Engine forked from test_grok.mjs (champs + Grok params frozen at prod values).
 * Jev plays via https://api.typesafe.ai/v1/systemone with the same state /
 * question shapes as index.html. Does NOT touch prod files.
 *
 * Usage:
 *   node test_jev.mjs --games 60 --players 4 --concurrency 6
 *   node test_jev.mjs --games 40 --seed 7
 *   node test_jev.mjs --games 40 --exact1        # Jev uses exact 1-card formula, API for cpp>=2
 *   node test_jev.mjs --games 40 --jev-play-only # Jev bids like Grok, API for card play only
 *   node test_jev.mjs --games 40 --jev-bid-only  # Jev bids via API, plays like Grok
 *
 * Reads TYPESAFE_API_KEY from env or .env.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
}
function has(name) { return argv.includes(name); }

const NUM_GAMES   = parseInt(arg('--games', '40'), 10);
const FIXED_N     = parseInt(arg('--players', '4'), 10); // 0 = random 3-5
const CONCURRENCY = parseInt(arg('--concurrency', '6'), 10);
const SEED0       = arg('--seed', null) !== null ? parseInt(arg('--seed', '1'), 10) : null;
const EXACT1      = has('--exact1');
const PLAY_ONLY   = has('--jev-play-only');
const BID_ONLY    = has('--jev-bid-only');
const VERBOSE     = has('--verbose');
const RICH        = has('--rich');
const PRIMER      = has('--primer');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function loadKey() {
  if (process.env.TYPESAFE_API_KEY) return process.env.TYPESAFE_API_KEY.trim();
  try {
    const m = fs.readFileSync(path.join(__dirname, '.env'), 'utf8').match(/^TYPESAFE_API_KEY=(.*)$/m);
    return m ? m[1].trim() : '';
  } catch { return ''; }
}
const KEY = loadKey();
if (!KEY) { console.error('TYPESAFE_API_KEY missing (env or .env)'); process.exit(1); }
// ─── Deterministic RNG (optional) ───
let _rngState = SEED0 == null ? null : (SEED0 >>> 0) || 1;
function rand() {
  if (_rngState == null) return Math.random();
  // xorshift32
  let x = _rngState;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  _rngState = x >>> 0;
  return _rngState / 4294967296;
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
};

// Grok v4 — Sasha+ core + auto-calibrated bias + true ≤2-card endgame.
// Champs stay frozen. Only GROK.bias / cppBias move under --calibrate.
const GROK = {
  name: 'Grok',
  noise: 0.06,
  bidSims: 72,
  playSims: 72,
  bias: 0.0476,         // prod (index.html GROK_CFG)
  aggr: 1.02,
  cppBias: { 1: 0, 2: -0.001, 3: -0.017, 4: -0.022, 5: -0.032, 6: -0.020, 7: -0.050, 8: 0.055 },
  tuneCppBias: false,
  bidOppWeight: 0.0,
  playOppWeight: 0.0,
  spiteBonus: 2.0,
  useGrokSim: false,
  useBidWeightedSample: false,
  betterMidTrick: true,
  // True endgame: enumerate remaining tree under sampled worlds (not extra PIMC)
  endgameEnumerate: true,
  endgameMaxCards: 2,   // trigger when my hand size ≤ this
  endgameSamples: 48,   // worlds for imperfect-info endgame
};

const CHAMP_NAMES = Object.keys(CHAMPS);

// ─── Utils ───
function shuffle(a) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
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
  return shuffle(deck);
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

// ─── Grok sim — state-aware rollout (exact / desperate / blown) ───
function simPlayOutGrok(hands, bids, tw, trump, leader, n, spiteTarget) {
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

// Bid-weighted sample (Grok): stronger cards prefer high bidders; respect voids
function sampleOppGrok(G, myHand, pi) {
  const unk = unknown(G, myHand).slice();
  unk.sort((a, b) => {
    const sa = RV[a.rank] + rand() * 4 + (G.trump && a.suit === G.trump ? 3 : 0);
    const sb = RV[b.rank] + rand() * 4 + (G.trump && b.suit === G.trump ? 3 : 0);
    return sb - sa;
  });
  const opps = [];
  for (let i = 0; i < G.n; i++) {
    if (i === pi) continue;
    opps.push({
      idx: i,
      need: G.hands[i].length,
      bid: G.bids[i] ?? Math.round(G.cpp / G.n),
      hand: [],
    });
  }
  opps.sort((a, b) => b.bid - a.bid);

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
function endgameSearch(hands, bids, tw, trump, leader, n, trick, me, spite) {
  // Terminal: no cards left anywhere
  const anyLeft = hands.some(h => h.length > 0);
  if (!anyLeft && trick.length === 0) {
    let sc = scoreRound(tw[me], bids[me] || 0);
    if (spite !== undefined && tw[spite] !== (bids[spite] || 0)) sc += GROK.spiteBonus;
    // light relative pressure only if configured
    if (GROK.playOppWeight > 0) {
      let bestOpp = -Infinity;
      for (let i = 0; i < n; i++) {
        if (i === me) continue;
        bestOpp = Math.max(bestOpp, scoreRound(tw[i], bids[i] || 0));
      }
      sc -= GROK.playOppWeight * (bestOpp > -Infinity ? bestOpp : 0);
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
    return endgameSearch(hands, bids, tw2, trump, best.player, n, [], me, spite);
  }

  const cur = trick.length === 0 ? leader : (trick[trick.length - 1].player + 1) % n;
  // Skip empty hands (shouldn't happen mid-trick if dealing correct)
  if (!hands[cur] || hands[cur].length === 0) {
    // advance as if pass — shouldn't occur
    const t2 = trick.slice();
    // If somehow empty at lead, move leader
    if (trick.length === 0) {
      return endgameSearch(hands, bids, tw, trump, (leader + 1) % n, n, [], me, spite);
    }
  }

  const ls = trick.length > 0 ? trick[0].card.suit : null;
  const leg = legal(hands[cur], ls, trump);
  if (!leg.length) {
    // no legal — treat as empty
    return endgameSearch(hands, bids, tw, trump, (cur + 1) % n, n, trick, me, spite);
  }

  // Player cur chooses card maximizing THEIR terminal score (selfish)
  // When cur === me we also use this for our decision values.
  let bestScore = -Infinity;
  let bestTw = tw;
  for (const card of leg) {
    const h2 = cloneHands(hands);
    removeCard(h2[cur], card);
    const t2 = trick.concat([{ player: cur, card }]);
    const res = endgameSearch(h2, bids, tw, trump, leader, n, t2, me, spite);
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
  if (spite !== undefined && bestTw[spite] !== (bids[spite] || 0)) sc += GROK.spiteBonus;
  if (GROK.playOppWeight > 0) {
    let bestOpp = -Infinity;
    for (let i = 0; i < n; i++) {
      if (i === me) continue;
      bestOpp = Math.max(bestOpp, scoreRound(bestTw[i], bids[i] || 0));
    }
    sc -= GROK.playOppWeight * (bestOpp > -Infinity ? bestOpp : 0);
  }
  return { score: sc, tw: bestTw };
}

/**
 * Enumerate my legal cards under sampled opponent hands with true endgame search.
 * Used when my remaining cards ≤ endgameMaxCards.
 */
function endgameChooseCard(G, pi, legalMoves) {
  if (legalMoves.length === 1) return legalMoves[0];
  const hand = G.hands[pi];
  const made = G.tw[pi] >= (G.bids[pi] || 0);
  const spite = made ? spiteTarget(G.bids, G.tw, pi) : undefined;
  const scores = {};
  for (const c of legalMoves) scores[cardKey(c)] = 0;

  const samples = GROK.endgameSamples;
  for (let s = 0; s < samples; s++) {
    const opp = sampleOppChamp(G, hand, pi);
    for (const card of legalMoves) {
      // Build full hands: me without chosen card yet — put card into trick first
      const allH = Array.from({ length: G.n }, (_, i) => {
        if (i === pi) return hand.filter(c => !(c.rank === card.rank && c.suit === card.suit));
        return (opp[i] || []).slice();
      });
      const trick = G.trick.map(t => ({ player: t.player, card: t.card }));
      trick.push({ player: pi, card });
      const res = endgameSearch(
        allH, G.bids, G.tw.slice(), G.trump, G.trickLeader, G.n, trick, pi, spite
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
  const sample = sampleOppChamp;
  const sim = (opts.grok && GROK.useGrokSim) ? simPlayOutGrok : simPlayOutChamp;
  const oppW = opts.grok ? (GROK.bidOppWeight ?? 0) : 0.0;

  for (let s = 0; s < sims; s++) {
    const opp = sample(G, hand, pi);
    const allH = Array.from({ length: G.n }, (_, i) =>
      i === pi ? hand.slice() : (opp[i] || []));
    for (let bid = 0; bid <= cpp; bid++) {
      const bids = G.bids.map((b, i) =>
        b !== null ? b : Math.round(allH[i].length / G.n));
      bids[pi] = bid;
      // Soft last-bidder constraint for sampled missing bids: nudge if sum==cpp
      const sum = bids.reduce((a, b) => a + b, 0);
      if (sum === cpp) {
        for (let i = 0; i < G.n; i++) {
          if (i !== pi && G.bids[i] === null) {
            bids[i] = Math.max(0, bids[i] - 1);
            break;
          }
        }
      }
      const tw = new Array(G.n).fill(0);
      const res = sim(
        allH.map(h => h.slice()), bids, tw, G.trump, (G.dealer + 1) % G.n, G.n, undefined
      );
      if (opts.grok && oppW > 0) scores[bid] += simScore(pi, res, bids, oppW);
      else scores[bid] += scoreRound(res[pi], bid);
    }
  }
  let best = 0;
  for (let b = 1; b <= cpp; b++) if (scores[b] > scores[best]) best = b;
  return best;
}

function completeTrickAndSim(G, pi, card, allH, tw0, spite, opts) {
  const sim = (opts.grok && GROK.useGrokSim) ? simPlayOutGrok : simPlayOutChamp;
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
      if (opts.grok && GROK.betterMidTrick) {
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
  if (opts.grok) {
    sc = simScore(pi, res, G.bids, GROK.playOppWeight ?? 0.3);
    if (spite !== undefined && res[spite] !== G.bids[spite]) sc += GROK.spiteBonus;
  } else {
    sc = scoreRound(res[pi], G.bids[pi] || 0);
    if (spite !== undefined && res[spite] !== G.bids[spite]) sc += 2.0;
  }
  return sc;
}

function pimcCard(G, pi, legalMoves, sims, opts) {
  if (legalMoves.length === 1) return legalMoves[0];
  // Grok endgame: true tree search under samples (not more PIMC)
  if (opts.grok && GROK.endgameEnumerate && G.hands[pi].length <= GROK.endgameMaxCards) {
    return endgameChooseCard(G, pi, legalMoves);
  }

  const hand = G.hands[pi];
  const scores = {};
  for (const c of legalMoves) scores[cardKey(c)] = 0;
  const made = G.tw[pi] >= (G.bids[pi] || 0);
  const spite = made ? spiteTarget(G.bids, G.tw, pi) : undefined;
  const sample = (opts.grok && GROK.useBidWeightedSample) ? sampleOppGrok : sampleOppChamp;

  for (let s = 0; s < sims; s++) {
    const opp = sample(G, hand, pi);
    for (const card of legalMoves) {
      const allH = Array.from({ length: G.n }, (_, i) =>
        i === pi
          ? hand.filter(c => !(c.rank === card.rank && c.suit === card.suit))
          : (opp[i] || []));
      scores[cardKey(card)] += completeTrickAndSim(G, pi, card, allH, G.tw, spite, opts);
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
  let bid = pimcBid(G, pi, p.bidSims, { grok: false }) + p.bias * Math.min(1, cpp / 4);
  bid = awarenessAdj(G, bid) * p.aggr;
  bid = Math.max(0, Math.min(cpp, Math.round(bid)));
  return constrainBid(G, bid, bid);
}

function grokBid(G, pi) {
  const cpp = G.cpp;
  if (cpp === 1) {
    let est = prob1Exact(G.hands[pi][0], G.n, G.trump) + (rand() - 0.5) * GROK.noise;
    return constrainBid(G, Math.max(0, Math.min(1, Math.round(est))), est);
  }
  // pimc + global bias + per-cpp residual + awareness * aggr
  let bid = pimcBid(G, pi, GROK.bidSims, { grok: true });
  bid += GROK.bias * Math.min(1, cpp / 4);
  bid += GROK.cppBias[cpp] || 0;
  bid = awarenessAdj(G, bid) * GROK.aggr;
  bid += (rand() - 0.5) * GROK.noise * 0.5;
  bid = Math.max(0, Math.min(cpp, Math.round(bid)));
  return constrainBid(G, bid, bid);
}

function champCard(G, pi, leg) {
  return pimcCard(G, pi, leg, CHAMPS[G.names[pi]].playSims, { grok: false });
}

function grokCard(G, pi, leg) {
  return pimcCard(G, pi, leg, GROK.playSims, { grok: true });
}


// ═══════════════════════════════════════════════════════════════════
//  JEV — TypeSafe System One via live API (same state shape as index.html)
// ═══════════════════════════════════════════════════════════════════
const RANK_NAMES = {A:'Ace',K:'King',Q:'Queen',J:'Jack','10':'10','9':'9','8':'8','7':'7','6':'6','5':'5','4':'4','3':'3','2':'2'};
const SUIT_NAMES = {spades:'Spades',hearts:'Hearts',diamonds:'Diamonds',clubs:'Clubs'};
const cardToText = c => `${RANK_NAMES[c.rank]} of ${SUIT_NAMES[c.suit]}`;
const cardId = c => c.rank + '_' + c.suit;

const JEV = {
  url: 'https://api.typesafe.ai/v1/systemone',
  model: 'jev-latest',
  timeoutMs: 8000,
  maxRetries: 4,
};
const jevStats = {
  calls: 0, ok: 0, fail: 0, retries: 0, latSum: 0, latMax: 0,
  inTok: 0, outTok: 0,
  bidConf: [], playConf: [],
  bidTop: 0, bidN: 0,          // how often chosen bid == argmax (always, sanity)
  fallbackBid: 0, fallbackPlay: 0,
  // agreement with Grok's choice on the same state
  agreeBid: 0, agreeBidN: 0, agreePlay: 0, agreePlayN: 0,
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function callJev(state, questions) {
  for (let attempt = 0; attempt <= JEV.maxRetries; attempt++) {
    const t0 = Date.now();
    jevStats.calls++;
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), JEV.timeoutMs);
      const resp = await fetch(JEV.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, model: JEV.model, questions }),
        signal: ctl.signal,
      });
      clearTimeout(to);
      const lat = Date.now() - t0;
      if (resp.status === 429 || resp.status >= 500) {
        jevStats.retries++;
        const ra = parseFloat(resp.headers.get('retry-after') || '0');
        await sleep(Math.max(ra * 1000, 500 * Math.pow(2, attempt)));
        continue;
      }
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        console.warn(`Jev HTTP ${resp.status}: ${txt.slice(0, 200)}`);
        jevStats.fail++;
        return null;
      }
      const data = await resp.json();
      jevStats.ok++; jevStats.latSum += lat; jevStats.latMax = Math.max(jevStats.latMax, lat);
      if (data.usage) { jevStats.inTok += data.usage.input_tokens || 0; jevStats.outTok += data.usage.output_tokens || 0; }
      return data;
    } catch (e) {
      jevStats.retries++;
      await sleep(500 * Math.pow(2, attempt));
    }
  }
  jevStats.fail++;
  return null;
}

const scoringBlurb = 'Linear: make bid B = 5+B points. Miss by d = -d. Exact contract — extra tricks are as bad as missing.';

function playerRow(G, i) {
  const bid = G.bids[i], won = G.tw[i];
  let status = 'not yet bid';
  if (bid !== null) {
    const n = bid - won;
    status = n > 0 ? `needs ${n} more` : n === 0 ? 'DONE — will try to lose extra tricks' : `OVER — made ${won}, bid ${bid}`;
  }
  const voids = Object.keys(G.voids[i] || {}).filter(s => G.voids[i][s]).map(s => SUIT_NAMES[s]);
  return { name: G.names[i], isMe: false, bid, tricksWon: won, status, matchScore: G.scores[i], voids };
}

function buildBidState(G, pi, validBids, forbidden) {
  const bidderPos = G.bids.filter(b => b !== null).length + 1;
  return {
    game: 'Romanian Whist',
    rules: {
      followSuit: 'Must follow the led suit if possible.',
      voidMustTrump: 'If void in led suit, MUST play trump if you have any.',
      lastBidder: 'The last bidder cannot make the sum of bids equal the number of tricks this round.',
      scoring: scoringBlurb,
      trumpCardOutOfPlay: 'The face-up trump card is removed from the deck and cannot be played. The next-highest trump in hand is the top trump.',
    },
    round: {
      index: G.ri + 1, of: G.seqLen, cardsPerPlayer: G.cpp,
      trumpSuit: G.trump ? SUIT_NAMES[G.trump] : 'No Trump',
      trumpCard: G.trumpCard ? `${cardToText(G.trumpCard)} (OUT OF PLAY)` : 'none (no trump this round)',
    },
    me: {
      name: G.names[pi], bidderPosition: bidderPos, of: G.n,
      isLastBidder: bidderPos === G.n, hand: G.hands[pi].map(cardToText),
    },
    bidsSoFar: G.bids.map((b, i) => b === null ? null : { name: G.names[i], bid: b }).filter(Boolean),
    forbiddenBid: forbidden,
    validBids,
    standings: G.scores.map((s, i) => ({ name: G.names[i], score: s })),
  };
}

function currentWinner(G) {
  const ls = G.trick[0].card.suit;
  return G.trick.reduce((b, t) => beats(t.card, b.card, ls, G.trump) ? t : b);
}

function describeCard(G, card, pi, ls) {
  const bits = [cardToText(card)];
  if (G.trump && card.suit === G.trump) bits.push('trump');
  if (ls && card.suit === ls) bits.push('follows led suit');
  else if (ls) bits.push('does not follow');
  if (isMaster(card, G.hands[pi], G)) bits.push('master of this suit among remaining cards');
  if (G.trick.length > 0) {
    const win = currentWinner(G);
    bits.push(beats(card, win.card, ls, G.trump) ? 'beats current winner' : 'loses to current winner');
  }
  return bits.join(' — ');
}

function buildPlayState(G, pi, leg, ls) {
  const bid = G.bids[pi], won = G.tw[pi], need = bid - won;
  const trickPos = G.trick.length;
  const posNames = ['leading', '2nd', '3rd', '4th', '5th', '6th'];
  const goal = need > 0 ? `need ${need} more trick${need > 1 ? 's' : ''}` : need === 0 ? 'DONE, avoid winning extra tricks' : 'OVER bid, minimize further damage';
  const history = G.trickHistory.map((t, ti) => {
    const plays = t.entries.map(e => `${G.names[e.player]} ${cardToText(e.card)}`).join(', ');
    return `Trick ${ti + 1} (led by ${G.names[t.leader]}): ${plays} → won by ${G.names[t.winner]}`;
  });
  const table = G.bids.map((_, i) => { const r = playerRow(G, i); r.isMe = i === pi; return r; });
  return {
    game: 'Romanian Whist',
    rules: {
      followSuit: 'Must follow the led suit if possible.',
      voidMustTrump: 'If void in led suit, MUST play trump if you have any.',
      win: 'Highest card of led suit wins unless trumped — highest trump wins.',
      scoring: scoringBlurb,
      trumpCardOutOfPlay: 'The face-up trump card is out of play.',
    },
    round: {
      index: G.ri + 1, of: G.seqLen, cardsPerPlayer: G.cpp,
      trumpSuit: G.trump ? SUIT_NAMES[G.trump] : 'No Trump',
      trumpCard: G.trumpCard ? `${cardToText(G.trumpCard)} (OUT OF PLAY)` : 'none',
    },
    me: { name: G.names[pi], hand: G.hands[pi].map(cardToText), bid, tricksWon: won, goal },
    table,
    trickHistory: history,
    currentTrick: {
      position: posNames[trickPos] || `${trickPos + 1}th`,
      isLast: trickPos === G.n - 1,
      ledSuit: ls ? SUIT_NAMES[ls] : null,
      plays: G.trick.map(e => ({ name: G.names[e.player], card: cardToText(e.card) })),
    },
  };
}


// ─── Rich state: precomputed features our PIMC bots use implicitly ───
function deckInfo(G) {
  const ranks = ALL_RANKS.slice(0, G.n * 2);
  return {
    totalCards: G.n * 8,
    ranksInDeck: `${ranks.join(', ')} (${ranks.length} ranks per suit; ${ranks[ranks.length - 1]} is the LOWEST card in this deck)`,
    playersCount: G.n,
  };
}
function bySuit(cards) {
  const out = {};
  for (const s of SUITS) {
    const cs = cards.filter(c => c.suit === s).sort((a, b) => RV[b.rank] - RV[a.rank]);
    if (cs.length) out[SUIT_NAMES[s]] = cs.map(c => c.rank).join(' ');
  }
  return out;
}
function handFeatures(G, pi) {
  const hand = G.hands[pi];
  const out = unknown(G, hand);
  let masters = 0, probable = 0;
  const trumps = G.trump ? hand.filter(c => c.suit === G.trump) : [];
  const voids = [];
  for (const s of SUITS) {
    const mine = hand.filter(c => c.suit === s).sort((a, b) => RV[b.rank] - RV[a.rank]);
    const outS = out.filter(c => c.suit === s);
    if (!mine.length) { if (G.trump && s !== G.trump && trumps.length) voids.push(SUIT_NAMES[s]); continue; }
    // masters: my top cards that no unseen card of the suit beats
    let k = 0;
    for (const c of mine) { if (!outS.some(o => RV[o.rank] > RV[c.rank])) k++; else break; }
    masters += k;
    // probable: second-tier honors (one card above still out)
    for (const c of mine.slice(k)) {
      const above = outS.filter(o => RV[o.rank] > RV[c.rank]).length;
      if (above === 1) probable++;
    }
  }
  const trumpsOut = G.trump ? out.filter(c => c.suit === G.trump).length : 0;
  return {
    sureWinners: masters,
    probableWinners: probable,
    trumpsInHand: trumps.length,
    trumpsStillUnseen: trumpsOut,
    voidSuitsWithTrumpsToRuff: voids,
    fairShareOfTricks: +(G.cpp / G.n).toFixed(2),
    handBySuit: bySuit(hand),
    unseenCardsBySuit: bySuit(out),
    unseenCount: out.length,
  };
}
function oppHistory(G) {
  const rows = [];
  for (let i = 0; i < G.n; i++) {
    const s = G.oppStats?.[i];
    if (!s || !s.bids) continue;
    rows.push({ name: G.names[i], roundsBid: s.bids, madeRate: +(s.made / s.bids).toFixed(2), avgOverUnder: +((s.wonSum - s.bidSum) / s.bids).toFixed(2) });
  }
  return rows;
}
function enrichBidState(G, pi, st) {
  st.deck = deckInfo(G);
  st.analysis = handFeatures(G, pi);
  const placed = G.bids.filter(b => b !== null);
  st.bidding = {
    sumOfBidsSoFar: placed.reduce((a, b) => a + b, 0),
    tricksAvailable: G.cpp,
    tricksNotYetClaimed: G.cpp - placed.reduce((a, b) => a + b, 0),
    note: 'Total bids above tricks available means someone will fail; below means tricks are up for grabs.',
  };
  st.opponentTrackRecord = oppHistory(G);
  return st;
}
function enrichPlayState(G, pi, st) {
  st.deck = deckInfo(G);
  st.analysis = handFeatures(G, pi);
  st.round.tricksPlayed = G.trickHistory.length;
  st.round.tricksRemaining = G.cpp - G.trickHistory.length;
  const need = G.bids[pi] - G.tw[pi];
  st.me.tricksStillNeeded = need;
  st.me.mustWinEveryRemainingTrick = need > 0 && need === G.cpp - G.trickHistory.length;
  st.me.mustLoseEveryRemainingTrick = need <= 0;
  st.opponentTrackRecord = oppHistory(G);
  return st;
}


// Compressed strategy primer (Katya/Sniper hand-valuation, in prose). --primer
const BID_PRIMER = {
  method: 'Estimate expected tricks by summing card values below, then round to the nearest whole number. Do NOT default to the fair share; hands vary a lot.',
  trumpCards: 'Ace 0.95, King 0.85, Queen 0.6, Jack 0.4, each lower trump 0.1. Add 0.15 for each trump beyond the second (length wins tricks).',
  nonTrumpCards: 'Ace 0.85 (0.65 if a trump suit exists). King 0.45, or 0.6 if you also hold the Ace of that suit. Queen 0.2 only if you also hold the Ace or King of that suit, else 0.05. Jack and below: 0.',
  shape: 'Each suit where you hold no cards (a void) and you hold at least one trump: add 0.3 per trump you hold, max 0.6. A singleton non-trump with trumps in hand: add 0.1.',
  noTrumpRound: 'Multiply the total by 1.1; long suits with top cards are worth more.',
  competition: 'Divide the total by (1 + 0.08 x (players - 2)) because more players means more chances someone holds a higher card.',
  tableAwareness: 'If bids placed so far already exceed the tricks available, shade your bid down; if they are well below, shade up. Small rounds (1-3 cards): prefer bidding 0 unless you hold a sure winner.',
  examples: [
    { hand: 'Ace, King of trumps; Ace of a side suit; three low cards', estimate: '0.95+0.85+0.65 = 2.45', bid: 2 },
    { hand: 'One Queen of trumps; Queen and Jack of one side suit; four low cards', estimate: '0.6+0.05 = 0.65', bid: 1 },
    { hand: 'No trumps; King, Queen of one side suit; rest low', estimate: '0.45+0.2 = 0.65', bid: 1 },
    { hand: 'Void in a side suit with three trumps (Q, 9, 8); Ace of a side suit', estimate: '0.6+0.1+0.1+0.15+0.6(void)+0.65 = 2.2', bid: 2 },
  ],
};
const PLAY_PRIMER = {
  needTricks: 'Lead your sure winners (masters) first. When following, win with the cheapest card that beats the current winner; if you cannot win, throw your lowest card. When last to play and a cheap winner exists, take it.',
  bidMade: 'Play your lowest card that does not win. Lead low cards in suits where opponents still hold higher cards. Dump high cards only when you are certain they lose (someone already played higher or trumped).',
  voidCreation: 'If you still need tricks and hold trumps, shedding a short side suit early lets you trump that suit later.',
  secondHand: 'Second to play: play low unless your card is a sure winner.',
  counting: 'Use unseenCardsBySuit: a card is safe to dump if higher cards of that suit are unseen and likely to appear; a card is a master if nothing higher is unseen.',
};

function validBids(G, pi) {
  const cpp = G.cpp;
  const all = []; for (let b = 0; b <= cpp; b++) all.push(b);
  const isLast = G.bids.filter(b => b !== null).length === G.n - 1;
  if (!isLast) return { valid: all, forbidden: null };
  const sum = G.bids.reduce((a, b) => a + (b ?? 0), 0);
  const forbidden = cpp - sum;
  return { valid: all.filter(b => b !== forbidden), forbidden: forbidden >= 0 && forbidden <= cpp ? forbidden : null };
}

async function jevBid(G, pi) {
  const cpp = G.cpp;
  if (PLAY_ONLY) return grokBid(G, pi);
  if (EXACT1 && cpp === 1) return grokBid(G, pi);
  const { valid, forbidden } = validBids(G, pi);
  if (valid.length === 1) return valid[0];
  const criteria = {};
  for (const b of valid) criteria[String(b)] = b === 0 ? 'Bid zero tricks (nil)' : `Bid exactly ${b} trick${b === 1 ? '' : 's'}`;
  let bst = buildBidState(G, pi, valid, forbidden); if (RICH) bst = enrichBidState(G, pi, bst);
  if (PRIMER) bst.strategyGuide = BID_PRIMER;
  const data = await callJev(bst, {
    bid: {
      type: 'choice',
      instructions: 'Choose the bid that maximizes my expected round score. Hit the bid exactly. Never pick a forbidden last-bidder value. If last to bid, use already-placed bids. Prefer a bid I can actually make over an ambitious one.',
      criteria,
    },
  });
  const ans = data?.answers?.bid;
  const bid = parseInt(ans?.choice, 10);
  if (!Number.isInteger(bid) || !valid.includes(bid)) { jevStats.fallbackBid++; return grokBid(G, pi); }
  jevStats.bidConf.push(ans.confidence ?? 0);
  // agreement check vs Grok on the identical state
  const g = grokBid(G, pi);
  jevStats.agreeBidN++; if (g === bid) jevStats.agreeBid++;
  if (VERBOSE) console.log(`  [bid] cpp=${cpp} hand=${G.hands[pi].map(c=>c.rank+c.suit[0]).join(' ')} trump=${G.trump} jev=${bid} grok=${g} conf=${ans.confidence} p=${JSON.stringify(ans.probabilities)}`);
  return bid;
}

async function jevCard(G, pi, leg) {
  if (leg.length === 1) return leg[0];
  if (BID_ONLY) return grokCard(G, pi, leg);
  const ls = G.trick.length > 0 ? G.trick[0].card.suit : null;
  const criteria = {};
  for (const c of leg) criteria[cardId(c)] = describeCard(G, c, pi, ls);
  let pst = buildPlayState(G, pi, leg, ls); if (RICH) pst = enrichPlayState(G, pi, pst);
  if (PRIMER) pst.strategyGuide = PLAY_PRIMER;
  const data = await callJev(pst, {
    card: {
      type: 'choice',
      instructions: 'Which legal card should I play to maximize my expected round score? If I still need tricks, win when it is cheap and likely. If I have already made my bid, dump a loser and do not take extras. Last to play: use perfect information — cheapest winner or safest dump.',
      criteria,
    },
  });
  const ans = data?.answers?.card;
  const card = leg.find(c => cardId(c) === ans?.choice);
  if (!card) { jevStats.fallbackPlay++; return grokCard(G, pi, leg); }
  jevStats.playConf.push(ans.confidence ?? 0);
  const g = grokCard(G, pi, leg);
  jevStats.agreePlayN++; if (cardId(g) === cardId(card)) jevStats.agreePlay++;
  return card;
}

// ═══════════════════════════════════════════════════════════════════
//  Async game loop: Jev + Grok + (n-2) random champs
// ═══════════════════════════════════════════════════════════════════
async function playGame(gameId) {
  const n = FIXED_N > 0 ? FIXED_N : (3 + Math.floor(rand() * 3));
  const champs = shuffle(CHAMP_NAMES).slice(0, n - 2);
  const names = shuffle(['Jev', 'Grok', ...champs]);
  const seq = roundSeq(n);
  const scores = new Array(n).fill(0);
  const stats = names.map(() => ({ exact: 0, over: 0, under: 0, total: 0, bidSum: 0, wonSum: 0 }));
  const jevCpp = {};
  const oppStats = names.map(() => ({ bids: 0, made: 0, bidSum: 0, wonSum: 0 }));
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
      fullDeck: deck.slice(), voids, played, scores, seqLen: seq.length,
      dealer, trick: [], trickLeader: (dealer + 1) % n, ri, trickHistory: [], oppStats,
    };

    let bidder = (dealer + 1) % n;
    for (let i = 0; i < n; i++) {
      if (names[bidder] === 'Jev') bids[bidder] = await jevBid(G, bidder);
      else if (names[bidder] === 'Grok') bids[bidder] = grokBid(G, bidder);
      else bids[bidder] = champBid(G, bidder);
      bidder = (bidder + 1) % n;
    }

    let leader = (dealer + 1) % n;
    for (let trick = 0; trick < cpp; trick++) {
      G.trick = [];
      G.trickLeader = leader;
      for (let p = 0; p < n; p++) {
        const pi = (leader + p) % n;
        const ls = G.trick.length > 0 ? G.trick[0].card.suit : null;
        const leg = legal(hands[pi], ls, trump);
        const card = names[pi] === 'Jev' ? await jevCard(G, pi, leg)
          : names[pi] === 'Grok' ? grokCard(G, pi, leg)
          : champCard(G, pi, leg);
        G.trick.push({ player: pi, card });
        hands[pi] = hands[pi].filter(c => !(c.rank === card.rank && c.suit === card.suit));
        played.push(card);
        if (ls && card.suit !== ls) voids[pi][ls] = true;
      }
      const ls = G.trick[0].card.suit;
      let best = G.trick[0];
      for (let i = 1; i < G.trick.length; i++) if (beats(G.trick[i].card, best.card, ls, trump)) best = G.trick[i];
      tw[best.player]++;
      G.trickHistory.push({ leader, entries: G.trick.slice(), winner: best.player });
      leader = best.player;
    }

    for (let p = 0; p < n; p++) {
      const b = bids[p], w = tw[p];
      scores[p] += scoreRound(w, b);
      stats[p].total++; stats[p].bidSum += b; stats[p].wonSum += w;
      if (w === b) stats[p].exact++; else if (w > b) stats[p].over++; else stats[p].under++;
      oppStats[p].bids++; oppStats[p].bidSum += b; oppStats[p].wonSum += w; if (w === b) oppStats[p].made++;
      if (names[p] === 'Jev') {
        const j = jevCpp[cpp] || (jevCpp[cpp] = { n: 0, exact: 0, over: 0, under: 0, bid: 0, won: 0 });
        j.n++; j.bid += b; j.won += w;
        if (w === b) j.exact++; else if (w > b) j.over++; else j.under++;
      }
    }
    dealer = (dealer + 1) % n;
  }
  return { names, scores, stats, jevCpp };
}

function emptyAgg() {
  const agg = {};
  const ensure = name => agg[name] || (agg[name] = { score: 0, exact: 0, over: 0, under: 0, total: 0, wins: 0, games: 0, bidSum: 0, wonSum: 0 });
  ['Jev', 'Grok', ...CHAMP_NAMES].forEach(ensure);
  return { agg, ensure };
}

async function runGames(nGames) {
  const { agg, ensure } = emptyAgg();
  const jevCppAll = {};
  const t0 = Date.now();
  let next = 0, done = 0;
  const results = [];
  async function worker() {
    while (next < nGames) {
      const id = next++;
      const r = await playGame(id);
      results.push(r);
      done++;
      const { names, scores, stats, jevCpp } = r;
      const mx = Math.max(...scores);
      const winners = names.filter((_, i) => scores[i] === mx);
      names.forEach((name, i) => {
        const a = ensure(name);
        a.score += scores[i]; a.exact += stats[i].exact; a.over += stats[i].over; a.under += stats[i].under;
        a.total += stats[i].total; a.bidSum += stats[i].bidSum; a.wonSum += stats[i].wonSum; a.games++;
        if (scores[i] === mx) a.wins += 1 / winners.length;
      });
      for (const [cpp, s] of Object.entries(jevCpp)) {
        const t = jevCppAll[cpp] || (jevCppAll[cpp] = { n: 0, exact: 0, over: 0, under: 0, bid: 0, won: 0 });
        t.n += s.n; t.exact += s.exact; t.over += s.over; t.under += s.under; t.bid += s.bid; t.won += s.won;
      }
      const j = agg.Jev, g = agg.Grok;
      const line = names.map((nm, i) => `${nm}:${scores[i]}`).join(' ');
      console.log(`  game ${String(done).padStart(3)}/${nGames}  ${line}  | Jev avg=${(j.score / j.games).toFixed(1)} win%=${(100 * j.wins / j.games).toFixed(0)}  Grok avg=${(g.score / g.games).toFixed(1)}  api ok/fail=${jevStats.ok}/${jevStats.fail} lat=${(jevStats.latSum / Math.max(1, jevStats.ok)).toFixed(0)}ms  (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, nGames) }, worker));
  return { agg, jevCppAll, elapsed: (Date.now() - t0) / 1000 };
}

function rankAgg(agg) {
  return Object.entries(agg).filter(([, a]) => a.games > 0).map(([name, a]) => ({
    name, games: a.games, avg: a.score / a.games, win: 100 * a.wins / a.games,
    make: a.total ? 100 * a.exact / a.total : 0, over: a.total ? 100 * a.over / a.total : 0,
    under: a.total ? 100 * a.under / a.total : 0, meanDiff: a.total ? (a.wonSum - a.bidSum) / a.total : 0,
  })).sort((a, b) => b.avg - a.avg);
}

function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function quant(a, q) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }

async function main() {
  const mode = (PRIMER ? 'PRIMER ' : '') + (RICH ? 'RICH ' : '') + (PLAY_ONLY ? 'play-only (bids=Grok)' : BID_ONLY ? 'bid-only (play=Grok)' : EXACT1 ? 'full, exact 1-card' : 'full (bid+play via API)');
  console.log(`\n╔══ Jev (TypeSafe) vs prod Grok + frozen champs ══╗`);
  console.log(`  games=${NUM_GAMES} table=${FIXED_N || 'rand'}p concurrency=${CONCURRENCY} seed=${SEED0 ?? 'none'} mode=${mode}\n`);
  const { agg, jevCppAll, elapsed } = await runGames(NUM_GAMES);
  const ranked = rankAgg(agg);

  console.log('\n── Final standings (by avg score) ──');
  console.log(`${'Player'.padEnd(10)} ${'Games'.padStart(6)} ${'AvgSc'.padStart(7)} ${'Win%'.padStart(6)} ${'Make%'.padStart(6)} ${'Over%'.padStart(6)} ${'Under%'.padStart(7)} ${'won-bid'.padStart(8)}`);
  console.log('─'.repeat(64));
  for (const p of ranked) {
    const star = p.name === 'Jev' ? ' ◀' : p.name === 'Grok' ? ' ·' : '';
    console.log(`${p.name.padEnd(10)} ${String(p.games).padStart(6)} ${p.avg.toFixed(1).padStart(7)} ${p.win.toFixed(1).padStart(5)}% ${p.make.toFixed(1).padStart(5)}% ${p.over.toFixed(1).padStart(5)}% ${p.under.toFixed(1).padStart(6)}% ${(p.meanDiff >= 0 ? '+' : '') + p.meanDiff.toFixed(3).padStart(7)}${star}`);
  }

  console.log('\n── Jev bid calibration by hand size ──');
  console.log(`${'cpp'.padStart(4)} ${'n'.padStart(6)} ${'Make%'.padStart(6)} ${'avgBid'.padStart(7)} ${'avgWon'.padStart(7)} ${'won-bid'.padStart(8)}`);
  for (const cpp of Object.keys(jevCppAll).map(Number).sort((a, b) => a - b)) {
    const s = jevCppAll[cpp];
    const ab = s.bid / s.n, aw = s.won / s.n;
    console.log(`${String(cpp).padStart(4)} ${String(s.n).padStart(6)} ${(100 * s.exact / s.n).toFixed(1).padStart(5)}% ${ab.toFixed(2).padStart(7)} ${aw.toFixed(2).padStart(7)} ${((aw - ab >= 0 ? '+' : '') + (aw - ab).toFixed(3)).padStart(8)}`);
  }

  const js = jevStats;
  console.log('\n── Jev API stats ──');
  console.log(`  calls=${js.calls} ok=${js.ok} fail=${js.fail} retries=${js.retries}  fallback bid/play=${js.fallbackBid}/${js.fallbackPlay}`);
  console.log(`  latency avg=${(js.latSum / Math.max(1, js.ok)).toFixed(0)}ms max=${js.latMax}ms   tokens in=${js.inTok} out=${js.outTok}  est cost=$${(js.inTok / 1e6 * 0.042).toFixed(4)}`);
  console.log(`  bid confidence  mean=${mean(js.bidConf).toFixed(3)} p25=${quant(js.bidConf, .25).toFixed(2)} p50=${quant(js.bidConf, .5).toFixed(2)} p75=${quant(js.bidConf, .75).toFixed(2)}  (n=${js.bidConf.length})`);
  console.log(`  play confidence mean=${mean(js.playConf).toFixed(3)} p25=${quant(js.playConf, .25).toFixed(2)} p50=${quant(js.playConf, .5).toFixed(2)} p75=${quant(js.playConf, .75).toFixed(2)}  (n=${js.playConf.length})`);
  console.log(`  agreement with Grok: bids ${js.agreeBidN ? (100 * js.agreeBid / js.agreeBidN).toFixed(1) : '—'}%  plays ${js.agreePlayN ? (100 * js.agreePlay / js.agreePlayN).toFixed(1) : '—'}%`);

  const jv = ranked.find(p => p.name === 'Jev'), gk = ranked.find(p => p.name === 'Grok');
  const fair = FIXED_N > 0 ? 100 / FIXED_N : 25;
  console.log(`\n── Verdict ──`);
  console.log(`  Jev avg ${jv.avg.toFixed(1)} vs Grok ${gk.avg.toFixed(1)} (Δ ${(jv.avg - gk.avg >= 0 ? '+' : '') + (jv.avg - gk.avg).toFixed(1)});  Jev win% ${jv.win.toFixed(1)} (fair≈${fair.toFixed(0)}%)`);
  console.log(`  ${NUM_GAMES} games in ${elapsed.toFixed(0)}s\n`);
}

main().catch(e => { console.error(e); process.exit(1); });
