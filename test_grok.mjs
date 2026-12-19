#!/usr/bin/env node
/**
 * test_grok.mjs — Isolated Grok AI vs frozen champion bots.
 *
 * Does NOT touch index.html / multiplayer.html / test_champions.mjs.
 *
 * Usage:
 *   node test_grok.mjs --games 400
 *   node test_grok.mjs --calibrate --batches 15 --batch 120
 *   node test_grok.mjs --calibrate --batches 12 --batch 100 --eval 400
 *   node test_grok.mjs --seed 42 --players 4
 *
 * Pipeline:
 *   1) Auto-calibrate Grok bias only (champs frozen) from won−bid
 *   2) True endgame enumerate at ≤2 cards (not more PIMC)
 *   3) Port to index.html only after eval shows a clear edge
 */

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
}
function has(name) { return argv.includes(name); }

const CALIBRATE = has('--calibrate');
const NUM_BATCHES = parseInt(arg('--batches', '12'), 10);
const BATCH_SIZE  = parseInt(arg('--batch', '100'), 10);
const EVAL_GAMES  = parseInt(arg('--eval', CALIBRATE ? '0' : '400'), 10);
const NUM_GAMES   = parseInt(arg('--games', String(EVAL_GAMES || 400)), 10);
const FIXED_N     = parseInt(arg('--players', '4'), 10); // 0 = random 3-5
const SEED0       = arg('--seed', null) !== null ? parseInt(arg('--seed', '1'), 10) : null;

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
  bias: 0.05,           // tuned by --calibrate (won−bid)
  aggr: 1.02,
  // Optional per-hand-size residual (also tuned under --calibrate)
  cppBias: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 },
  tuneCppBias: true,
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

// ─── Single game: always includes Grok + (n-1) random champs ───
function playGame() {
  const n = FIXED_N > 0 ? FIXED_N : (3 + Math.floor(rand() * 3));
  const champs = shuffle(CHAMP_NAMES).slice(0, n - 1);
  const names = shuffle(['Grok', ...champs]);

  const seq = roundSeq(n);
  const scores = new Array(n).fill(0);
  const stats = names.map(() => ({ exact: 0, over: 0, under: 0, total: 0, bidSum: 0, wonSum: 0 }));
  // per-cpp calibration for Grok
  const grokCpp = {};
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
      dealer, trick: [], trickLeader: (dealer + 1) % n, ri,
    };

    let bidder = (dealer + 1) % n;
    for (let i = 0; i < n; i++) {
      if (names[bidder] === 'Grok') bids[bidder] = grokBid(G, bidder);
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
        const card = names[pi] === 'Grok'
          ? grokCard(G, pi, leg)
          : champCard(G, pi, leg);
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

      if (names[p] === 'Grok') {
        if (!grokCpp[cpp]) grokCpp[cpp] = { n: 0, exact: 0, over: 0, under: 0, bid: 0, won: 0 };
        const g = grokCpp[cpp];
        g.n++; g.bid += b; g.won += w;
        if (w === b) g.exact++;
        else if (w > b) g.over++;
        else g.under++;
      }
    }
    dealer = (dealer + 1) % n;
  }
  return { names, scores, stats, grokCpp };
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
  ensure('Grok');
  for (const c of CHAMP_NAMES) ensure(c);
  return { agg, ensure };
}

function runGames(nGames, { reportEvery, label, t0 } = {}) {
  const { agg, ensure } = emptyAgg();
  const grokCppAll = {};
  const every = reportEvery || Math.max(25, Math.floor(nGames / 8));
  const start = t0 || Date.now();

  for (let g = 0; g < nGames; g++) {
    const { names, scores, stats, grokCpp } = playGame();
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
    for (const [cpp, s] of Object.entries(grokCpp)) {
      if (!grokCppAll[cpp]) grokCppAll[cpp] = { n: 0, exact: 0, over: 0, under: 0, bid: 0, won: 0 };
      const t = grokCppAll[cpp];
      t.n += s.n; t.exact += s.exact; t.over += s.over; t.under += s.under;
      t.bid += s.bid; t.won += s.won;
    }
    if ((g + 1) % every === 0 || g === nGames - 1) {
      const gr = agg.Grok;
      const elapsed = ((Date.now() - start) / 1000).toFixed(0);
      const wr = (100 * gr.wins / gr.games).toFixed(1);
      const acc = gr.total ? (100 * gr.exact / gr.total).toFixed(1) : '—';
      const avg = (gr.score / gr.games).toFixed(1);
      const md = gr.total ? ((gr.wonSum - gr.bidSum) / gr.total) : 0;
      process.stdout.write(
        `  … ${label || ''} ${g + 1}/${nGames}  Grok win%=${wr} make%=${acc} avg=${avg} won-bid=${md >= 0 ? '+' : ''}${md.toFixed(3)}  bias=${GROK.bias.toFixed(3)}  (${elapsed}s)\n`
      );
    }
  }
  return { agg, grokCppAll };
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

function printStandings(ranked, grokCppAll) {
  console.log('\n── Final standings (by avg score) ──');
  console.log(
    `${'Player'.padEnd(10)} ${'Games'.padStart(6)} ${'AvgSc'.padStart(7)} ${'Win%'.padStart(6)} ${'Make%'.padStart(6)} ${'Over%'.padStart(6)} ${'Under%'.padStart(7)} ${'won-bid'.padStart(8)}`
  );
  console.log('─'.repeat(64));
  for (const p of ranked) {
    const star = p.name === 'Grok' ? ' ◀' : '';
    console.log(
      `${p.name.padEnd(10)} ${String(p.games).padStart(6)} ${p.avg.toFixed(1).padStart(7)} ${p.win.toFixed(1).padStart(5)}% ${p.make.toFixed(1).padStart(5)}% ${p.over.toFixed(1).padStart(5)}% ${p.under.toFixed(1).padStart(6)}% ${p.meanDiff >= 0 ? '+' : ''}${p.meanDiff.toFixed(3).padStart(7)}${star}`
    );
  }

  if (grokCppAll && Object.keys(grokCppAll).length) {
    console.log('\n── Grok bid calibration by hand size ──');
    console.log(`${'cpp'.padStart(4)} ${'n'.padStart(6)} ${'Make%'.padStart(6)} ${'avgBid'.padStart(7)} ${'avgWon'.padStart(7)} ${'won-bid'.padStart(8)} ${'cppBias'.padStart(8)}`);
    for (const cpp of Object.keys(grokCppAll).map(Number).sort((a, b) => a - b)) {
      const s = grokCppAll[cpp];
      const make = 100 * s.exact / s.n;
      const ab = s.bid / s.n, aw = s.won / s.n;
      const cb = GROK.cppBias[cpp] || 0;
      console.log(
        `${String(cpp).padStart(4)} ${String(s.n).padStart(6)} ${make.toFixed(1).padStart(5)}% ${ab.toFixed(2).padStart(7)} ${aw.toFixed(2).padStart(7)} ${(aw - ab >= 0 ? '+' : '') + (aw - ab).toFixed(3).padStart(7)} ${cb.toFixed(3).padStart(8)}`
      );
    }
  }
}

function printVerdict(ranked, elapsed, nGames) {
  const gr = ranked.find(p => p.name === 'Grok');
  const bestChamp = ranked.find(p => p.name !== 'Grok');
  console.log(`\n── Verdict ──`);
  console.log(`  Note: Grok is in every game; champs rotate. Fair win share @4p ≈ 25%.`);
  console.log(`  Prefer AvgSc for ranking.`);
  if (gr && bestChamp) {
    const dAvg = gr.avg - bestChamp.avg;
    const fair = FIXED_N > 0 ? 100 / FIXED_N : 25;
    console.log(`  Grok avg ${gr.avg.toFixed(1)} vs best champ ${bestChamp.name} ${bestChamp.avg.toFixed(1)}  (Δ ${dAvg >= 0 ? '+' : ''}${dAvg.toFixed(1)})`);
    console.log(`  Grok win% ${gr.win.toFixed(1)} (fair≈${fair.toFixed(0)}%, Δ ${gr.win >= fair ? '+' : ''}${(gr.win - fair).toFixed(1)} pp)`);
    console.log(`  Grok bias=${GROK.bias.toFixed(4)} aggr=${GROK.aggr.toFixed(3)}`);
    console.log(`  Grok cppBias=${JSON.stringify(GROK.cppBias)}`);
    if (dAvg > 2 && gr.win > fair + 2) console.log(`  → Grok stronger — candidate to port to index.html.`);
    else if (dAvg < -2 && gr.win < fair - 2) console.log(`  → Grok weaker; do not port yet.`);
    else if (dAvg >= 0 && gr.win >= fair) console.log(`  → Grok edge: at/above pack. Port only if you want optional seat.`);
    else console.log(`  → Roughly even with the pack — no strong port signal.`);
  }
  console.log(`  ${nGames} games in ${elapsed}s`);
  console.log(`  Prod files: untouched.\n`);
}

/** Grok-only bias calibration. Champs frozen. */
function calibrateGrok() {
  console.log(`\n╔══ Grok-only bias calibration ══╗`);
  console.log(`  batches=${NUM_BATCHES} × ${BATCH_SIZE}  table=${FIXED_N || 'rand'}p  seed=${SEED0 ?? 'none'}`);
  console.log(`  endgameEnumerate=${GROK.endgameEnumerate} maxCards=${GROK.endgameMaxCards} samples=${GROK.endgameSamples}`);
  console.log(`  champs FROZEN; only GROK.bias / cppBias move\n`);
  console.log(
    `${'B'.padEnd(4)} ${'bias'.padStart(7)} ${'AvgSc'.padStart(7)} ${'Make%'.padStart(6)} ${'Win%'.padStart(6)} ${'won-bid'.padStart(8)} ${'Δbias'.padStart(8)}`
  );
  console.log('─'.repeat(55));

  const t0 = Date.now();
  let lastCpp = null;

  for (let b = 0; b < NUM_BATCHES; b++) {
    const lr = Math.max(0.01, 0.08 * Math.pow(0.88, b));
    const { agg, grokCppAll } = runGames(BATCH_SIZE, {
      reportEvery: BATCH_SIZE + 1, // silence mid-batch
      label: `calB${b + 1}`,
      t0,
    });
    const gr = agg.Grok;
    const meanDiff = gr.total ? (gr.wonSum - gr.bidSum) / gr.total : 0;
    // underbid (won>bid, meanDiff>0) → raise bias; overbid → lower
    const before = GROK.bias;
    GROK.bias += meanDiff * lr * 2.5;
    GROK.bias = Math.max(-0.3, Math.min(0.8, GROK.bias));

    if (GROK.tuneCppBias && grokCppAll) {
      for (const [cppStr, s] of Object.entries(grokCppAll)) {
        const cpp = Number(cppStr);
        if (cpp <= 1 || s.n < 8) continue;
        const md = (s.won - s.bid) / s.n;
        GROK.cppBias[cpp] = (GROK.cppBias[cpp] || 0) + md * lr;
        GROK.cppBias[cpp] = Math.max(-0.4, Math.min(0.5, GROK.cppBias[cpp]));
      }
    }

    const avg = gr.score / gr.games;
    const make = gr.total ? 100 * gr.exact / gr.total : 0;
    const win = 100 * gr.wins / gr.games;
    const dBias = GROK.bias - before;
    console.log(
      `B${String(b + 1).padStart(2)} ${GROK.bias.toFixed(3).padStart(7)} ${avg.toFixed(1).padStart(7)} ${make.toFixed(1).padStart(5)}% ${win.toFixed(1).padStart(5)}% ${meanDiff >= 0 ? '+' : ''}${meanDiff.toFixed(3).padStart(7)} ${dBias >= 0 ? '+' : ''}${dBias.toFixed(3).padStart(7)}`
    );
    lastCpp = grokCppAll;
  }

  console.log(`\n── Calibrated Grok params ──`);
  console.log(`  bias=${GROK.bias.toFixed(4)}  aggr=${GROK.aggr.toFixed(3)}  noise=${GROK.noise}`);
  console.log(`  cppBias=${JSON.stringify(GROK.cppBias)}`);
  console.log(`  copy-ready: GROK.bias = ${GROK.bias.toFixed(4)};`);
  console.log(`  elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
  return lastCpp;
}

function evaluateGrok(nGames) {
  console.log(`\n╔══ Grok eval vs frozen champs ══╗`);
  console.log(`  games=${nGames}  table=${FIXED_N || 'rand'}p  seed=${SEED0 ?? 'none'}`);
  console.log(`  bias=${GROK.bias.toFixed(4)}  endgame=${GROK.endgameEnumerate}@≤${GROK.endgameMaxCards}`);
  console.log(`  sims bid/play=${GROK.bidSims}/${GROK.playSims}  (prod untouched)\n`);

  const t0 = Date.now();
  const { agg, grokCppAll } = runGames(nGames, { label: 'eval', t0 });
  const ranked = rankAgg(agg);
  printStandings(ranked, grokCppAll);
  printVerdict(ranked, ((Date.now() - t0) / 1000).toFixed(1), nGames);
  return ranked;
}

function main() {
  if (CALIBRATE) {
    calibrateGrok();
    const evalN = parseInt(arg('--eval', '0'), 10);
    if (evalN > 0) evaluateGrok(evalN);
    else {
      console.log(`  (skip eval — pass --eval 400 to measure after calibrate)\n`);
    }
  } else {
    evaluateGrok(NUM_GAMES);
  }
}

main();
