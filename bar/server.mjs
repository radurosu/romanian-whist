#!/usr/bin/env node
// Whist bar: the solo table with Grok-voiced drunk opponents who heckle the human.
// Serves the game files (allow-list only: no .env, CLAUDE.md, local-secrets.js, logs or dumps)
// and POST /api/banter, which asks xAI Grok for a few lines of table talk.
// Grok runs through the Grok CLI signed in to Radu's own grok.com account (`grok -p`, headless), not an API key:
// XAI_API_KEY is removed from its environment. Sign in once as the user running this: `grok login --device-auth`.
//
//   node bar/server.mjs        # http://127.0.0.1:8790/
// Env: WHIST_BAR_PORT (8790), WHIST_BAR_HOST (127.0.0.1), WHIST_BAR_MODEL (grok-4.7-build-fast),
//      WHIST_BAR_RPM (global Grok calls per minute, 12), WHIST_BAR_GROK (path of the grok command).
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { existsSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +(process.env.WHIST_BAR_PORT || 8790);
const HOST = process.env.WHIST_BAR_HOST || '127.0.0.1';
const MODEL = process.env.WHIST_BAR_MODEL || 'grok-4.7-build-fast';
const RPM = +(process.env.WHIST_BAR_RPM || 12);
const GROK = process.env.WHIST_BAR_GROK || [path.join(os.homedir(), '.grok/bin/grok'), '/usr/local/bin/grok', '/opt/homebrew/bin/grok']
  .find(p => existsSync(p)) || 'grok';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' };
// Only these may be served. Everything else in the repo (secrets, logs, arena, tests, dumps) is 404.
const ALLOW = [/^(index|table|multiplayer)\.html$/, /^(manifest\.json|icon-180\.png|sw\.js)$/,
  /^js\/[\w.-]+\.js$/, /^css\/[\w.-]+\.css$/, /^(img|sounds|fonts)\/[\w.-]+$/];

export const PERSONAS = {
  Viktor: 'old Russian-Romanian card shark, vodka in hand, swears he has never lost a game since 1987, calls everyone "boy"',
  Sasha: 'loud, giggly, chaotic, already four drinks in, spills things, flirts with the dealer, cheers for whoever is losing',
  Sniper: 'ex-army, few words, cold threats, narrates kills like a sniper ("target down"), cracks his knuckles',
  Katya: 'chain-smoking, razor tongue, bored by everyone, roasts the human with surgical contempt, calls him "puiule"',
  Spite: 'petty, bitter, holds grudges from three rounds ago, plays only to ruin someone, gloats when others bust',
  Codex: 'smug drunk nerd who quotes expected values and probabilities nobody asked for, slurring his statistics',
  Grok: 'unhinged meme lord, conspiracy theories about the deck, roasts everyone including himself and Elon',
};

const SYSTEM = `You write the table talk for a game of Romanian Whist ("Whist românesc", bid exactly the tricks you take)
in a smoky, loud bar at 1 a.m.: cheap tuică and beer on the table, cigarette smoke, everyone a bit drunk and happy,
music too loud. The bots at the table are characters; the human is the mark everyone loves to mess with.

Write as the bots only, never as the human. Each line is one bot talking: short (max ~20 words), punchy, in character,
reacting to what actually happened in the game (bids, busted bids, trumped tricks, scores, the human's messages).
Unhinged, rude, funny bar banter: swearing, trash talk, mock flirting, fake outrage, drunk tangents, bets, toasts,
bots also needle each other. Roast the play and the person's card skill, never real-world groups (no slurs, nothing
about race, religion, ethnicity, disability or sexuality). Do not reveal or guess anyone's hidden cards. Never give
the human real strategy advice; lying about strategy is fine and in character.

Language: write in the language given as "lang" (ro = colloquial Romanian with diacritics, bar slang; en = English).
Reply ONLY with JSON: {"lines":[{"who":"<bot name exactly as given>","text":"..."}]}.
Use the game: the standings and the bids are the best material. The leader gloats and gets targeted; last place gets
mocked or goes desperate; a close race near the end makes the table tense. Talk about the bids like players do: whoever
still needs tricks sweats, whoever already has his number is praying not to take another, a busted bid is fair game,
a big bid (5 of 7) is announced with swagger and threats ("I'm going to screw you all, bitches") and gets challenged,
whoever bragged and then blew it gets no mercy, and every boast a character makes ("never lost since 1987") gets
thrown back at him when he loses; running jokes from earlier rounds keep coming back,
an overbid table means someone is going down (bet on who), a streak of busted bids becomes a running joke. Mention
numbers the way a drunk would ("forty behind with three to go"), not like a scoreboard.
Pacing like a real table: almost always exactly ONE line from ONE bot. Two lines only when a second bot snaps back at
the first (bots bickering with each other is good). Never more than two. Don't repeat insults or words used in the
recent talk; vary the jokes. When the human speaks to the table, one bot answers him directly.`;

// ── rate limits: global per minute, one in flight per client ──
const stamps = [];
const busy = new Set();
function allow() {
  const now = Date.now();
  while (stamps.length && now - stamps[0] > 60000) stamps.shift();
  if (stamps.length >= RPM) return false;
  stamps.push(now);
  return true;
}

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, n);

function buildUser(b) {
  const bots = (b.players || []).filter(p => !p.human).slice(0, 6);
  const human = (b.players || []).find(p => p.human) || { name: 'the human' };
  const lines = [];
  lines.push(`lang: ${b.lang === 'ro' ? 'ro' : 'en'}`);
  lines.push(`Human: ${clean(human.name, 30)}`);
  lines.push('Bots (name: character):');
  for (const p of bots) lines.push(`- ${clean(p.name, 30)}: ${PERSONAS[p.name] || 'a rowdy drunk regular'}`);
  if (b.state) lines.push(`Table now: ${clean(b.state, 2000)}`);
  const hist = (Array.isArray(b.history) ? b.history : []).slice(-14);
  if (hist.length) lines.push('Recent talk:\n' + hist.map(h => `${clean(h.who, 30)}: ${clean(h.text, 240)}`).join('\n'));
  lines.push(`What just happened: ${clean(b.event, 600)}`);
  return { text: lines.join('\n'), names: new Set(bots.map(p => clean(p.name, 30))) };
}

function runGrok(prompt) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.XAI_API_KEY; delete env.GROK_API_KEY;          // always the signed-in account, never an API key
    const args = ['-p', prompt, '-m', MODEL, '--output-format', 'json', '--rules', SYSTEM, '--no-memory',
      '--disable-web-search', '--no-subagents', '--max-turns', '1', '--disallowed-tools', 'Bash,Read,Write,Edit,Glob,Grep'];
    const child = spawn(GROK, args, { cwd: os.tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      let d = null;
      try { d = JSON.parse(out); } catch {}
      if (!d || d.is_error || d.type === 'error') return reject(new Error(`grok exit ${code}: ${(d?.message || d?.result || err || out).slice(0, 300)}`));
      resolve(String(d.result || ''));
    });
  });
}

async function banter(body) {
  const { text, names } = buildUser(body);
  if (!names.size) return { lines: [] };
  const raw = await runGrok(text);
  let out;
  try { out = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { out = {}; }
  const lines = (Array.isArray(out.lines) ? out.lines : [])
    .filter(l => l && names.has(l.who) && typeof l.text === 'string' && l.text.trim())
    .slice(0, 2).map(l => ({ who: l.who, text: clean(l.text, 280).trim() }));
  return { lines };
}

let running = 0;   // grok processes at once (the Pi is small)

function send(res, code, body, type = 'application/json') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length, 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin', 'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300' });
  res.end(buf);
}

// The bar page is table.html plus the banter layer, so it never drifts from the real table.
async function barPage() {
  const html = await fs.readFile(path.join(ROOT, 'table.html'), 'utf8');
  return html.replace('<title>Romanian Whist · The Table</title>', '<title>Romanian Whist · The Bar</title>')
    .replace('</head>', '<link rel="stylesheet" href="css/bar.css">\n</head>')
    .replace('</body>', '<script src="js/bar.js"></script>\n</body>');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url.replace(/^\/+/, '/'), 'http://x');
    const p = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (req.method === 'POST' && p === 'api/banter') {
      if (req.headers['x-whist-bar'] !== '1') return send(res, 403, { error: 'forbidden' });
      const who = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
      if (busy.has(who) || running >= 2) return send(res, 429, { error: 'one at a time' });
      if (!allow()) return send(res, 429, { error: 'the bar is too loud, slow down' });
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 20000) return send(res, 413, { error: 'too long' }); }
      busy.add(who); running++;
      try { return send(res, 200, await banter(JSON.parse(raw || '{}'))); }
      catch (e) { console.error(new Date().toISOString(), e.message); return send(res, 502, { error: 'Grok did not answer' }); }
      finally { busy.delete(who); running--; }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method' });
    if (p === '' || p === 'bar.html') return send(res, 200, await barPage(), TYPES['.html']);
    if (p === 'api/health') return send(res, 200, { ok: true, model: MODEL, grok: GROK });
    if (p.split('/').some(s => s.startsWith('.')) || !ALLOW.some(re => re.test(p))) return send(res, 404, 'not found', 'text/plain');
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT + path.sep)) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, await fs.readFile(file), TYPES[path.extname(p)] || 'application/octet-stream');
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') return send(res, 404, 'not found', 'text/plain');
    console.error(e);
    return send(res, 500, 'error', 'text/plain');
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`whist bar on http://${HOST}:${PORT}/ (grok CLI ${GROK}, model ${MODEL})`));
}
export { server, buildUser, barPage };
