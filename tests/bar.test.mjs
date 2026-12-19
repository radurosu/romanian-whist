import test from 'node:test';
import assert from 'node:assert/strict';
import { server, buildUser } from '../bar/server.mjs';

test('bar server serves the game and the bar page, never secrets or tooling', async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const code = async p => (await fetch(base + p)).status;
  try {
    assert.equal(await code('/'), 200);
    assert.match(await (await fetch(base + '/')).text(), /js\/bar\.js/);
    for (const p of ['/table.html', '/js/game-engine.js', '/css/bar.css', '/sw.js']) assert.equal(await code(p), 200, p);
    for (const p of ['/.env', '/CLAUDE.md', '/local-secrets.js', '/jev-proxy.mjs', '/arena/run.cjs', '/bar/server.mjs',
      '/js/../.env', '/%2e%2e/etc/passwd', '//etc/passwd', '/.git/config']) assert.equal(await code(p), 404, p);
    assert.equal((await fetch(base + '/api/banter', { method: 'POST', body: '{}' })).status, 403);
  } finally { await new Promise(r => server.close(r)); }
});

test('banter prompt carries only bots with personas and public facts', () => {
  const { text, names } = buildUser({ lang: 'ro', players: [{ name: 'Radu', human: true }, { name: 'Katya' }, { name: 'Viktor' }],
    state: 'Round 2', event: 'Katya trumped Radu', history: [{ who: 'Radu', text: 'hi' }] });
  assert.deepEqual([...names], ['Katya', 'Viktor']);
  assert.match(text, /lang: ro/);
  assert.match(text, /Katya: chain-smoking/);
  assert.match(text, /What just happened: Katya trumped Radu/);
});
