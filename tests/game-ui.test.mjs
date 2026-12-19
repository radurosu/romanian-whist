import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
function browser() {
  const noop = () => {};
  const elements = new Map();
  const element = () => ({ childNodes: [], style: { setProperty: noop }, dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, setAttribute: noop, checked: false });
  const ctx = vm.createContext({ console: { warn: noop }, setTimeout: noop, clearTimeout: noop,
    window: { addEventListener: noop }, navigator: {}, location: { hostname: 'test', port: '' },
    localStorage: { getItem: () => null, setItem: noop },
    document: { title: 'Whist', documentElement: element(), body: element(),
      addEventListener: noop, querySelector: () => null, querySelectorAll: () => [],
      getElementById: id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
      fonts: { ready: { then: noop } } },
    confirm: message => { ctx.confirmation = message; return false; }
  });
  for (const file of ['game-engine.js', 'game-ui.js']) vm.runInContext(readFileSync(new URL('../js/' + file, import.meta.url), 'utf8'), ctx);
  return code => vm.runInContext(code, ctx);
}
test('score sheet shows signed human gap and eight-card block position', () => {
  const run = browser();
  run(`initState(3); G.scores=[42,30,10]; G.roundHistory=[{cardsPerPlayer:1,bids:[0,0,1],tricksWon:[0,1,0],roundScores:[5,-1,-1],cumulativeScores:[42,30,10]}]`);
  const html = run('sheetTableHTML()');
  assert.match(html, /\(\+12\)/);
  assert.match(html, /eight-index">\(1\/3\)/);
  assert.match(html, /eight-index">\(3\/3\)/);
  run('G.roundHistory[0].cumulativeScores=[5,30,10]');
  assert.match(run('sheetTableHTML()'), /\(−25\)/);
});
test('cancel resignation shows chance and preserves game state', () => {
  const run = browser();
  run('initState(3); G.phase="bidding"; G.scores=[0,0,0]; openSheet=(id,head,body,foot)=>{ globalThis.confirmation=head+body+foot; }; resignGame()');
  assert.match(run('confirmation'), /Chance of finishing first:/);
  assert.equal(run('G.phase'), 'bidding');
  assert.equal(run('!!G.resigned'), false);
});
test('round-result win estimate follows the saved game option', () => {
  const run = browser();
  run(`initState(3); G.cardsPerPlayer=1; G.phase='roundResult'; G.bids=[0,0,1]; G.tricksWon=[0,1,0];
    G.roundHistory=[{cardsPerPlayer:1,bids:G.bids,tricksWon:G.tricksWon,roundScores:[5,-1,-1],cumulativeScores:[5,-1,-1]}];
    G.scores=[5,-1,-1]; openSheet=(id,head,body)=>{ globalThis.body=body; };`);
  run('G.showWinChances=false; showRoundResult([5,-1,-1])');
  assert.doesNotMatch(run('body'), /win-row/);
  run('G.showWinChances=true; showRoundResult([5,-1,-1])');
  assert.match(run('body'), /win-row/);
});
