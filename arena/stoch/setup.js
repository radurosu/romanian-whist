// Runs inside the game context after the engine + driver.
// StochFlat: Stochastis's sampler with no memory (ablation).
// Habit bots: real engines whose bids drift the way people's do, so there is
// something to learn. Each shifts its engine's bid with probability p.
PLAYERS.StochFlat = Object.assign({}, PLAYERS.Stochastis, { oppModel: 'flat' });
PLAYERS.Greedy = Object.assign({}, PLAYERS.Sasha);   // overbids
PLAYERS.Timid  = Object.assign({}, PLAYERS.Viktor);  // underbids
PLAYERS.Wild   = Object.assign({}, PLAYERS.Sniper);  // over or under at random
const HABIT = { Greedy: { dir: 1, p: 0.6 }, Timid: { dir: -1, p: 0.6 }, Wild: { dir: 0, p: 0.6 } };
const _engineBid = computeAIBid;
computeAIBid = function (p) {
  const bid = _engineBid(p);
  const h = HABIT[G.playerNames[p]];
  if (!h || Math.random() >= h.p) return bid;
  const dir = h.dir || (Math.random() < 0.5 ? -1 : 1);
  const nb = bid + dir;
  if (nb < 0 || nb > G.cardsPerPlayer) return bid;
  const { valid } = getValidBids(G.cardsPerPlayer, G.bids, isLastBidder());
  return valid.includes(nb) ? nb : bid;
};
function arenaCheckNames(names) {
  for (const nm of names) if (!PLAYERS[nm]) throw new Error('unknown player ' + nm + ' (would silently play as Katya)');
  return true;
}
