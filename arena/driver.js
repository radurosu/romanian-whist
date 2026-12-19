// Runs inside the game context: a full game with the production AI in every seat.
// arenaGame(names, mode, detail): detail=true also returns per-round hands, bids,
// bidding order, every trick card by card - enough to replay or re-score later.
// Duplicate runs: deals come from their own RNG so every arm sees the same cards.
function arenaWithRandom(rng, f) { const old = Math.random; Math.random = rng; try { return f(); } finally { Math.random = old; } }
function cardStr(c) { return c.rank + c.suit[0]; }
function arenaGame(names, scoringMode, detail) {
  const n = names.length;
  G = { numPlayers: n, scoringMode, playerNames: names.slice(), roundSequence: computeRoundSequence(n),
    currentRoundIndex: 0, dealerIndex: 0, cardsPerPlayer: 0, trumpCard: null, trumpSuit: null,
    bids: new Array(n).fill(null), currentBidderIndex: 0, biddingComplete: false, hands: [], currentTrick: [],
    trickLeaderIndex: 0, tricksWon: new Array(n).fill(0), scores: new Array(n).fill(0), roundHistory: [],
    phase: 'dealing', trickWinnerIndex: -1, playedCards: [], fullDeck: [], knownVoids: {}, opponentStats: {},
    gameLog: null, trickHistory: [], lastTrick: null };
  for (let i = 0; i < n; i++) G.opponentStats[i] = { bids: 0, made: 0, bidSum: 0, wonSum: 0 };
  const rows = [], rounds = [];
  for (let r = 0; r < G.roundSequence.length; r++) {
    G.currentRoundIndex = r; G.dealerIndex = r % n;
    const cpp = G.roundSequence[r]; G.cardsPerPlayer = cpp;
    const deck = typeof ARENA_DEAL_RNG === 'function' ? arenaWithRandom(ARENA_DEAL_RNG, () => buildDeck(n)) : buildDeck(n); G.fullDeck = deck.slice(); G.playedCards = []; G.trickHistory = []; G.lastTrick = null;
    G.knownVoids = {}; for (let i = 0; i < n; i++) G.knownVoids[i] = {};
    G.hands = Array.from({ length: n }, () => []);
    for (let i = 0; i < cpp; i++) for (let p = 0; p < n; p++) G.hands[p].push(deck[i * n + p]);
    const tot = cpp * n;
    if (tot < n * 8) { G.trumpCard = deck[tot]; G.trumpSuit = G.trumpCard.suit; } else { G.trumpCard = null; G.trumpSuit = null; }
    const rec = detail ? { r, cpp, dealer: G.dealerIndex, trump: G.trumpCard ? cardStr(G.trumpCard) : null,
      hands: G.hands.map(h => h.map(cardStr)), order: [], bids: null, won: null, score: null, tricks: [] } : null;
    G.bids = new Array(n).fill(null); G.tricksWon = new Array(n).fill(0); G.biddingComplete = false; G.currentTrick = [];
    G.phase = 'bidding';
    for (let k = 0; k < n; k++) {
      const p = (G.dealerIndex + 1 + k) % n; G.currentBidderIndex = p;
      G.bids[p] = computeAIBid(p);
      if (rec) rec.order.push(p);
    }
    G.biddingComplete = true; G.phase = 'playing'; G.trickLeaderIndex = (G.dealerIndex + 1) % n;
    for (let t = 0; t < cpp; t++) {
      G.currentTrick = [];
      for (let k = 0; k < n; k++) {
        const p = (G.trickLeaderIndex + k) % n;
        const led = G.currentTrick.length ? G.currentTrick[0].card.suit : null;
        const legal = getLegalMoves(G.hands[p], led, G.trumpSuit);
        const card = chooseAICard(p, legal, led);
        const idx = G.hands[p].findIndex(c => c.rank === card.rank && c.suit === card.suit);
        G.hands[p].splice(idx, 1); G.currentTrick.push({ playerIndex: p, card }); G.playedCards.push(card);
        if (G.currentTrick.length > 1 && card.suit !== G.currentTrick[0].card.suit) G.knownVoids[p][G.currentTrick[0].card.suit] = true;
      }
      const w = currentWinner().playerIndex;
      G.tricksWon[w]++;
      if (rec) rec.tricks.push([G.trickLeaderIndex, G.currentTrick.map(e => cardStr(e.card)), w]);
      G.lastTrick = { entries: G.currentTrick.slice(), winnerIndex: w, leaderIndex: G.trickLeaderIndex };
      G.trickHistory.push(G.lastTrick);
      G.trickLeaderIndex = w;
    }
    G.currentTrick = [];
    const last = G.dealerIndex; // dealer bids last
    const roundScores = [];
    for (let p = 0; p < n; p++) {
      const s = scoreRound(G.tricksWon[p], G.bids[p]);
      roundScores.push(s);
      G.scores[p] += s;
      const st = G.opponentStats[p]; st.bids++; st.bidSum += G.bids[p]; st.wonSum += G.tricksWon[p]; if (G.tricksWon[p] === G.bids[p]) st.made++;
      rows.push([p, cpp, G.bids[p], G.tricksWon[p], s, p === last ? 1 : 0]);
    }
    if (rec) { rec.bids = G.bids.slice(); rec.won = G.tricksWon.slice(); rec.score = roundScores; rounds.push(rec); }
    G.roundHistory.push({ cardsPerPlayer: cpp, bids: G.bids.slice(), tricksWon: G.tricksWon.slice() });
  }
  return detail ? { scores: G.scores.slice(), rows, rounds } : { scores: G.scores.slice(), rows };
}
