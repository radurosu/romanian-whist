import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../js/game-engine.js', import.meta.url), 'utf8');
function engine() {
  const timers = [];
  const ctx = vm.createContext({ console, setTimeout: fn => (timers.push(fn), timers.length), clearTimeout() {} });
  vm.runInContext(source, ctx);
  return { run: code => vm.runInContext(code, ctx), timers };
}
test('engine loads without a browser, DOM, storage or presentation', () => {
  const { run } = engine();
  assert.equal(run('scoreRound(3, 3)'), 8);
  assert.equal(run('scoreRound(1, 3)'), -2);
  assert.equal(run("scoreRound(3, 3, 'geometric')"), 11);
  assert.equal(run("scoreRound(0, 3, 'geometric')"), -6);
  for (let n = 3; n <= 6; n++) {
    assert.equal(run(`buildDeck(${n}).length`), n * 8);
    assert.equal(run(`new Set(buildDeck(${n}).map(cardKey)).size`), n * 8);
    assert.equal(run(`computeRoundSequence(${n}).length`), 12 + 3 * n);
  }
});
test('last-bid restriction, following suit and mandatory trump', () => {
  const { run } = engine();
  assert.equal(run('JSON.stringify(getValidBids(3, [1, 1, null], true).valid)'), '[0,2,3]');
  run("globalThis.hand = [{rank:'A',suit:'hearts'},{rank:'K',suit:'spades'},{rank:'Q',suit:'clubs'}]");
  assert.equal(run("getLegalMoves(hand,'hearts','spades')[0].rank"), 'A');
  assert.equal(run("getLegalMoves(hand,'diamonds','spades')[0].rank"), 'K');
  assert.equal(run("getLegalMoves(hand,'diamonds',null).length"), 3);
});
test('complete rounds with 3–6 players, both scoring modes and all hand sizes', () => {
  const { run, timers } = engine();
  for (const mode of ['linear', 'geometric']) for (let n = 3; n <= 6; n++) for (let cards = 1; cards <= 8; cards++) {
    run(`gameOptions._scoringMode='${mode}'; gameOptions._forceCards=${cards}; initState(${n}); initGameLog(); startRound();`);
    timers.length = 0;
    run(`while(G.phase === 'bidding') { const valid=getValidBids(G.cardsPerPlayer,G.bids,isLastBidder()).valid; placeBid(G.currentBidderIndex,valid[0]); }`);
    timers.length = 0;
    for (let t = 0; t < cards; t++) {
      run(`for(let i=0;i<G.numPlayers;i++) { const p=currentPlayerToAct(); const led=G.currentTrick[0]?.card.suit; playCard(p,getLegalMoves(G.hands[p],led,G.trumpSuit)[0]); }`);
      assert.equal(run('currentPlayerToAct()'), -1);
      assert.equal(run('G.currentTrick.length'), n);
      timers.length = 0;
      run('resolveTrick()');
      timers.shift()();
      timers.length = 0;
    }
    assert.equal(run('G.phase'), 'roundResult');
    assert.equal(run('G.tricksWon.reduce((a,b)=>a+b,0)'), cards);
    assert.equal(run('G.hands.every(h=>h.length===0)'), true);
    assert.equal(run('G.gameLog.rounds.length'), 1);
    assert.equal(run('G.roundHistory.length'), 1);
    assert.equal(run('G.scores.every((s,p)=>s===scoreRound(G.tricksWon[p],G.bids[p]))'), true);
  }
});
test('replay worker runs the shared AI engine', () => {
  const { run } = engine();
  const result = run(`JSON.stringify(replayDeals([{round:0,dealer:0,cpp:1,trump:'Jhearts',hands:[['Aspades'],['Kspades'],['Qspades']]}],[1],['Viktor','Sasha','Sniper'],'linear'))`);
  const replay = JSON.parse(result);
  assert.equal(replay.scores.length, 3);
  assert.deepEqual(replay.scores, replay.perRound[0]);
});

test('eight-card block counts rounds, not tricks; score gaps include a positive lead', () => {
  const { run } = engine();
  for (let n = 3; n <= 6; n++) {
    run(`initState(${n}); G.currentRoundIndex = G.roundSequence.indexOf(8);`);
    assert.equal(run('eightCardRoundPosition().current'), 1);
    assert.equal(run('eightCardRoundPosition().total'), n);
    assert.equal(run(`eightCardRoundPosition(G.currentRoundIndex + ${n - 1}).current`), n);
    assert.equal(run('eightCardRoundPosition(0)'), null);
  }
  assert.equal(run('scoreGap([5, 30, 10])'), -25);
  assert.equal(run('scoreGap([42, 30, 10])'), 12);
  assert.equal(run('scoreGap([30, 30, 10])'), 0);
});
test('win estimates respect exact bounds and include the unfinished round', () => {
  const { run } = engine();
  run('initState(3); G.roundSequence=[1]; G.scores=[0,0,0];');
  assert.equal(run('estimateWinChance().remaining'), 1);
  assert.equal(run('estimateWinChance().certain'), false);
  run('G.scores=[100,0,0]');
  assert.equal(run('estimateWinChance().chance'), 1);
  assert.equal(run('estimateWinChance().certain'), true);
  run('G.scores=[0,100,0]');
  assert.equal(run('estimateWinChance().chance'), 0);
  run('G.roundHistory=[{bids:[0,0,1],tricksWon:[0,1,0]}]; G.scores=[10,10,0]');
  assert.equal(run('estimateWinChance().remaining'), 0);
  assert.equal(run('estimateWinChance().chance'), 1);
});
test('win estimates are stable, preserve state and react to a score lead', () => {
  const { run } = engine();
  run('initState(4); G.roundSequence=[8,1,1]; G.scores=[0,0,0,0]');
  const state = run('JSON.stringify(G)');
  const chance = run('estimateWinChance().chance');
  assert.equal(chance, run('estimateWinChance().chance'));
  assert.equal(state, run('JSON.stringify(G)'));
  run('G.scores[0]=10');
  assert.ok(run('estimateWinChance().chance') > chance);
  run("G.scoringMode='geometric'");
  assert.ok(run('estimateWinChance().chance') >= 0);
  assert.ok(run('estimateWinChance().chance') <= 1);
});
