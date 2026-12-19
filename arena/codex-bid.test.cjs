const assert = require('node:assert/strict');
const vm = require('node:vm');
const { test } = require('node:test');
const { load } = require('./load.cjs');

for (const html of ['index.html', 'multiplayer.html']) {
  test(`${html}: geometric Codex uses the simulated value of legal bids`, () => {
    const ctx = load(html, `
      let fixtureEV;
      pimcBid = function() {
        pimcBid.lastEV = fixtureEV;
        return Object.keys(fixtureEV).map(Number).reduce((best,b) => fixtureEV[b] > fixtureEV[best] ? b : best);
      };
      function fixture(cpp, bids, values, mode = 'geometric', name = 'Codex') {
        G = { numPlayers:5, cardsPerPlayer:cpp, scoringMode:mode,
          playerNames:[name,'Grok','Viktor','Sasha','Katya'], hands:[[],[],[],[],[]], bids };
        fixtureEV = Object.fromEntries(Array.from({length:cpp+1}, (_,b) => [b, values[b] ?? -10]));
        return computeAIBid(0);
      }
    `);
    const bid = (cpp, bids, ev) => ctx.fixture(cpp, bids, ev);

    // A high made-bid bonus is already included in EV; do not add a trick to it.
    for (const cpp of [7,8]) {
      assert.equal(bid(cpp, [null,null,null,null,null], {1:3,2:5,3:1}), 2);
    }
    // Forbidden 2: lower is worth more, upper is worth more, then an exact tie.
    assert.equal(bid(7, [null,2,1,1,1], {1:4,2:5,3:1}), 1);
    assert.equal(bid(7, [null,2,1,1,1], {1:1,2:5,3:4}), 3);
    assert.equal(bid(7, [null,2,1,1,1], {1:3,2:5,3:3}), 1);
    assert.equal(bid(7, [null,2,1,1,0], {1:3,2:5,3:1}), 2);

    // The new branch must not change classic Codex or another player's policy.
    assert.equal(ctx.fixture(8, [null,null,null,null,null], {1:3,2:5,3:1}, 'linear'), 2);
    assert.equal(ctx.fixture(7, [null,2,1,1,1], {1:4,2:5,3:1}, 'linear'), 3);
    assert.equal(ctx.fixture(8, [null,null,null,null,null], {1:3,2:5,3:1}, 'geometric', 'Grok'), 3);

    // Boundary bids and all possible last-bid totals must remain legal.
    for (let cpp=2; cpp<=8; cpp++) {
      for (let forbidden=0; forbidden<=cpp; forbidden++) {
        const bids = [null,cpp-forbidden,0,0,0];
        const chosen = bid(cpp, bids, {[forbidden]:10});
        assert.ok(Number.isInteger(chosen) && chosen>=0 && chosen<=cpp && chosen!==forbidden);
      }
    }
    // One-card bidding retains its probability threshold and forbidden rule.
    vm.runInContext('codexOneCardWinProb = () => 0.8;',ctx);
    assert.equal(bid(1, [null,null,null,null,null], {}), 1);
    assert.equal(bid(1, [null,0,0,0,0], {}), 0);
  });
}
