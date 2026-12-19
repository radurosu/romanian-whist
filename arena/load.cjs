// Loads the real game script from index.html into a Node vm context with DOM stubs,
// so the production AI (computeAIBid / chooseAICard / ...) runs unmodified.
const fs = require('fs'), vm = require('vm');
function extractScript(htmlPath) {
  if (htmlPath.endsWith('.js')) return fs.readFileSync(htmlPath, 'utf8');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const m = html.match(/\n<script>\n([\s\S]*?)\n<\/script>/);
  if (m) return m[1];
  // index.html since aa5ee08: rules + AI live in js/game-engine.js (DOM-free)
  if (html.includes('js/game-engine.js')) return fs.readFileSync(require('path').join(require('path').dirname(htmlPath), 'js/game-engine.js'), 'utf8');
  throw new Error('main script not found');
}
function makeContext() {
  const el = () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    set innerHTML(v) {}, get innerHTML() { return ''; }, insertAdjacentHTML() {}, appendChild() {}, querySelector() { return null; },
    querySelectorAll() { return []; }, addEventListener() {}, setProperty() {}, focus() {}, remove() {}, dataset: {}, value: '', checked: false });
  const store = new Map();
  const ctx = {
    console: Object.assign(Object.create(console), { warn: (...a) => { if (!String(a[0]).includes('Firebase')) console.warn(...a); } }),
    Math: Object.create(Math), JSON,   // own Math so a run can seed Math.random Date, Promise, Array, Object, Set, Map, Number, String, Boolean, Error, RegExp, parseInt, parseFloat, isNaN,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0,
    document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], createElement: el, addEventListener() {}, body: el(), documentElement: el(), title: '', fonts: { ready: Promise.resolve() } },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    navigator: {}, location: { search: '', hostname: 'arena', port: '', pathname: '/', origin: 'http://arena' },
    fetch: () => Promise.reject(new Error('no network')), AbortController: class { abort() {} get signal() { return {}; } },
    URLSearchParams, alert() {}, confirm() { return true; },
  };
  ctx.window = ctx; ctx.addEventListener = () => {};
  return vm.createContext(ctx);
}
function load(htmlPath, extra = '') {
  const ctx = makeContext();
  vm.runInContext(extractScript(htmlPath), ctx, { filename: 'game.js' });
  // silence UI/sound side effects
  vm.runInContext(`renderAll = () => {}; for (const f of ['sfxCardPlay','sfxDeal','sfxBid','sfxTrickWin','sfxRoundEnd','sfxGameOver','sfxForbidden','sfxAutoPlay']) { try { globalThis[f] = () => {}; } catch (e) {} }`, ctx);
  if (extra) vm.runInContext(extra, ctx);
  return ctx;
}
module.exports = { load };
