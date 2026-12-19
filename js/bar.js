// The bar: Grok-voiced opponents heckle you while you play (bar/server.mjs, POST api/banter).
// Wraps engine functions (startRound, placeBid, resolveTrick, endRound); never changes game logic.
// Sends only public table facts (bids, tricks, scores) and the chat - never anyone's hand.
(() => {
  if (window.whistBar) return;
  window.whistBar = true;
  const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } };
  const QUIET_ROUNDS = 3;      // nobody talks unprompted in the first rounds: let the game settle
  const GAP = 30000;           // at least this long between unprompted remarks
  const bar = { name: store('wist-bar-name') || 'Radu', muted: store('wist-bar-muted') === '1', history: [], busy: false,
    pending: null, lastCall: 0, brags: {}, jokes: [], idleTimer: null, heckledTurn: '' };
  const live = () => typeof G !== 'undefined' && G && !G.practice && !G.resigned;
  const names = () => G.playerNames.map((n, i) => i === ME ? bar.name : n);
  const ro = () => typeof LANG !== 'undefined' && LANG === 'ro';
  const card = c => `${c.rank}${SUIT_SYMBOL[c.suit]}`;

  // ── UI ──
  const layer = Object.assign(document.createElement('div'), { id: 'bar-bubbles' });
  const panel = document.createElement('section');
  panel.id = 'bar-panel';
  panel.innerHTML = `<button type="button" class="bar-tab" aria-expanded="false">🍺 <span></span></button>
    <div class="bar-body" hidden><div class="bar-head"><b>🍺 ${ro() ? 'La masă' : 'Table talk'}</b>
      <button type="button" data-act="mute"></button><button type="button" data-act="name">${ro() ? 'Nume' : 'Name'}</button>
      <button type="button" data-act="close" aria-label="Close">✕</button></div>
      <div class="bar-log" aria-live="polite"></div>
      <form class="bar-form"><input maxlength="240" autocomplete="off" placeholder="${ro() ? 'Zi-le ceva…' : 'Talk back…'}"><button>➤</button></form></div>`;
  document.body.append(layer, panel);
  const tab = panel.querySelector('.bar-tab'), body = panel.querySelector('.bar-body'), log = panel.querySelector('.bar-log'),
        form = panel.querySelector('form'), input = form.querySelector('input'), muteBtn = panel.querySelector('[data-act=mute]');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function paintTab() {
    tab.querySelector('span').textContent = bar.muted ? (ro() ? 'liniște' : 'muted') : (ro() ? 'La masă' : 'Bar talk');
    muteBtn.textContent = bar.muted ? (ro() ? 'Lasă-i să vorbească' : 'Let them talk') : (ro() ? 'Gura!' : 'Shut up');
  }
  paintTab();
  function openPanel(open) {
    body.hidden = !open; tab.hidden = open; tab.setAttribute('aria-expanded', open);
    if (open) { log.scrollTop = log.scrollHeight; input.focus(); }
  }
  tab.addEventListener('click', () => openPanel(true));
  panel.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') openPanel(false);
    if (act === 'mute') { bar.muted = !bar.muted; store('wist-bar-muted', bar.muted ? '1' : '0'); paintTab(); }
    if (act === 'name') {
      const n = (window.prompt(ro() ? 'Cum te strigă la masă?' : 'What does the table call you?', bar.name) || '').trim().slice(0, 24);
      if (n) { bar.name = n; store('wist-bar-name', n); }
    }
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    say(bar.name, text, true);
    if (live()) request(`${bar.name} says to the table: "${text}"`, 4);
  });

  function seatEl(p) {
    if (p === ME) return document.getElementById('me-strip') || document.getElementById('me-area');
    const seats = document.querySelectorAll('#seats .seat');
    return seats[p - (p > ME ? 1 : 0)] || null;
  }
  function bubble(p, text) {
    const el = seatEl(p);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const b = Object.assign(document.createElement('div'), { className: 'bar-bubble' + (p === ME ? ' me' : ''), textContent: text });
    layer.append(b);
    const w = Math.min(260, innerWidth - 24);
    b.style.maxWidth = w + 'px';
    const x = Math.max(12, Math.min(innerWidth - b.offsetWidth - 12, r.left + r.width / 2 - b.offsetWidth / 2));
    const above = r.top > b.offsetHeight + 16;
    b.style.left = x + 'px';
    b.style.top = (above ? r.top - b.offsetHeight - 8 : r.bottom + 8) + 'px';
    b.classList.add(above ? 'up' : 'down');
    setTimeout(() => b.classList.add('gone'), 3200 + text.length * 55);
    setTimeout(() => b.remove(), 4000 + text.length * 55);
  }
  function say(who, text, human = false) {
    bar.history.push({ who, text });
    if (bar.history.length > 40) bar.history.splice(0, bar.history.length - 40);
    const div = document.createElement('div');
    div.className = 'bar-line' + (human ? ' me' : '');
    div.innerHTML = `<b>${esc(who)}</b> ${esc(text)}`;
    log.append(div);
    while (log.children.length > 80) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
    if (!live()) return;
    const p = human ? ME : G.playerNames.indexOf(who);
    if (p >= 0) bubble(p, text);
  }

  // ── what the table can see ──
  function tableState() {
    const n = names(), N = G.numPlayers, cards = G.cardsPerPlayer;
    const left = G.roundSequence.length - G.currentRoundIndex - 1;
    const trump = G.trumpSuit ? SUIT_SYMBOL[G.trumpSuit] : 'none';
    const out = [`Round ${G.currentRoundIndex + 1} of ${G.roundSequence.length} (${left} left after this), ${cards} cards each, trump ${trump}.`];

    // standings: who leads, gaps, where the human is
    const order = [...Array(N).keys()].sort((a, b) => G.scores[b] - G.scores[a]);
    const top = G.scores[order[0]];
    out.push('Standings: ' + order.map((i, k) => `${k + 1}. ${n[i]} ${G.scores[i]}${k ? ` (${G.scores[i] - top})` : ''}`).join(', ') + '.');
    const place = order.indexOf(ME) + 1;
    const gap = place === 1 ? G.scores[ME] - G.scores[order[1]] : top - G.scores[ME];
    out.push(place === 1 ? `${bar.name} leads by ${gap}.` : `${bar.name} is ${place} of ${N}, ${gap} behind the leader.`);
    if (left <= 3 && N > 1 && Math.abs(G.scores[order[0]] - G.scores[order[1]]) <= 10) out.push('It is close and the game is nearly over.');

    // this round's bids
    if (G.bids.some(b => b != null)) {
      out.push('Bids this round: ' + n.map((x, i) => {
        const b = G.bids[i];
        if (b == null) return `${x} not bid yet`;
        const w = G.tricksWon[i];
        const st = w > b ? `BUSTED, over by ${w - b}` : w === b ? (b === 0 ? 'clean so far' : 'has exactly his tricks, must take no more') : `needs ${b - w} more`;
        return `${x} bid ${b}, took ${w} (${st})`;
      }).join('; ') + '.');
      if (G.bids.every(b => b != null)) {
        const total = G.bids.reduce((a, b) => a + b, 0);
        out.push(total > cards ? `The table bid ${total} for ${cards} tricks: overbid by ${total - cards}, somebody must go down.`
          : `The table bid ${total} for ${cards} tricks: underbid by ${cards - total}, somebody will be forced to take extra.`);
      }
    }

    // habits and streaks from earlier rounds
    const hist = G.roundHistory || [];
    if (hist.length >= 2) {
      const notes = [];
      for (let i = 0; i < N; i++) {
        let streak = 0, made = null;
        for (let r = hist.length - 1; r >= 0; r--) {
          const ok = hist[r].tricksWon[i] === hist[r].bids[i];
          if (made === null) made = ok;
          if (ok !== made) break;
          streak++;
        }
        if (streak >= (made ? 5 : 3)) notes.push(`${n[i]} ${made ? 'made' : 'missed'} his bid ${streak} rounds in a row`);
      }
      const mine = hist.map(h => h.tricksWon[ME] - h.bids[ME]);
      const madeN = mine.filter(d => d === 0).length, over = mine.filter(d => d > 0).length, under = mine.filter(d => d < 0).length;
      let habit = `${bar.name} made ${madeN} of ${hist.length} bids`;
      if (over >= 2 && over > under) habit += ', usually takes more than he bids (bids too low)';
      else if (under >= 2 && under > over) habit += ', usually falls short (bids too high)';
      notes.push(habit);
      out.push(notes.join('; ') + '.');
    }
    if (bar.jokes.length) out.push('Running jokes at this table: ' + bar.jokes.slice(-4).join('; ') + '.');
    return out.join(' ');
  }

  window.whistBarState = () => tableState();   // for checking what Grok is told

  // priority: 4 = the human spoke (always answered), 3 = game over, 2 = juicy, 1 = filler
  function request(event, prio = 1) {
    if (prio < 4) {
      if (bar.muted) return;                                    // muted: they only answer when spoken to
      if (prio < 3 && G.currentRoundIndex < QUIET_ROUNDS) return;
      if (prio < 3 && Date.now() - bar.lastCall < (prio >= 2.9 ? 0 : prio >= 2.5 ? 12000 : GAP)) return;   // big bids: shorter wait
    }
    const job = { event, prio, state: tableState() };
    if (bar.busy) { if (prio >= 2.9) bar.pending = job; return; }  // a missed moment is just missed, like at a real table
    run(job);
  }
  async function run(job) {
    bar.busy = true; bar.lastCall = Date.now();
    try {
      const players = names().map((name, i) => ({ name, human: i === ME }));
      const r = await fetch('api/banter', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Whist-Bar': '1' },
        body: JSON.stringify({ lang: ro() ? 'ro' : 'en', players, state: job.state, event: job.event, history: bar.history.slice(-14) }) });
      if (r.ok) {
        const { lines = [] } = await r.json();
        for (const [i, l] of lines.entries()) setTimeout(() => say(l.who, l.text), i * 2800);
        await new Promise(res => setTimeout(res, lines.length * 2800));
      }
    } catch {}
    bar.busy = false;
    const next = bar.pending; bar.pending = null;
    if (next) run(next);
  }

  // ── game hooks ──
  const chance = p => Math.random() < p;
  const wrap = (name, after) => {
    const orig = window[name];
    if (typeof orig !== 'function') return;
    window[name] = function (...args) { const before = live() ? snapshot() : null; const out = orig.apply(this, args); try { if (before) after(before, ...args); } catch (e) { console.warn('bar', e); } return out; };
  };
  const snapshot = () => ({ bids: [...G.bids], tricks: [...G.tricksWon], trick: [...(G.currentTrick || [])] });

  wrap('startRound', () => {
    if (G.currentRoundIndex === 0) { bar.jokes = []; bar.brags = {}; }
    if (chance(0.06)) request(`New deal: ${G.cardsPerPlayer} cards each, trump ${G.trumpSuit ? SUIT_SYMBOL[G.trumpSuit] : 'none'}. Someone shuffles badly / orders a round.`, 1);
  });
  wrap('placeBid', (before, p, bid) => {
    const n = names(), cards = G.cardsPerPlayer;
    const big = cards >= 3 && bid >= Math.max(3, Math.ceil(cards * 0.6));
    if (big && p !== ME && chance(0.6)) {
      bar.brags[p] = bid;
      return request(`${n[p]} just bid ${bid} of ${cards}: a big bid. ${n[p]} announces it with drunk bravado and threats ("I'm going to screw all of you"); someone may scoff.`, 2.5);
    }
    if (big && p === ME && chance(0.5)) {
      bar.brags[p] = bid;
      return request(`${bar.name} just bid ${bid} of ${cards}: a big bid. The bots scoff, doubt him, or swear to make him fail.`, 2.5);
    }
    if (!G.biddingComplete) return;
    const total = G.bids.reduce((a, b) => a + b, 0);
    const hb = G.bids[ME];
    const juicy = hb === 0 || hb >= Math.ceil(G.cardsPerPlayer * 0.6) || G.cardsPerPlayer === 1;
    if (chance(juicy ? 0.35 : 0.08)) request(`Bidding done: ${n.map((x, i) => `${x} ${G.bids[i]}`).join(', ')} (total ${total} of ${G.cardsPerPlayer} tricks). ${bar.name} bid ${hb}.`, juicy ? 2 : 1);
  });
  wrap('resolveTrick', before => {
    if (!G.lastTrick || before.trick.length !== G.numPlayers) return;
    const n = names(), w = G.lastTrick.winnerIndex, entries = G.lastTrick.entries;
    const mine = entries.find(e => e.playerIndex === ME), win = entries.find(e => e.playerIndex === w);
    const played = entries.map(e => `${n[e.playerIndex]} ${card(e.card)}`).join(', ');
    const bid = G.bids[ME], took = G.tricksWon[ME];
    let why = '';
    if (w === ME && took > bid) why = `${bar.name} just took one trick too many: his bid of ${bid} is busted.`;
    else if (w !== ME && mine && G.trumpSuit && win.card.suit === G.trumpSuit && mine.card.suit !== G.trumpSuit) why = `${n[w]} trumped ${bar.name}'s ${card(mine.card)}.`;
    else if (w !== ME && G.tricksWon[w] > G.bids[w]) why = `${n[w]} is now over his bid (busted).`;
    else if (w === ME && took === bid) why = `${bar.name} now has exactly his ${bid}.`;
    if (why && chance(0.2)) request(`Trick: ${played}. ${n[w]} won it. ${why}`, 2);
  });
  wrap('endRound', () => {
    const n = names(), last = G.roundHistory[G.roundHistory.length - 1];
    const res = n.map((x, i) => `${x} bid ${last.bids[i]} took ${last.tricksWon[i]} (${last.roundScores[i] >= 0 ? '+' : ''}${last.roundScores[i]})`).join('; ');
    const done = G.currentRoundIndex + 1 >= G.roundSequence.length;
    const order = n.map((x, i) => [x, G.scores[i]]).sort((a, b) => b[1] - a[1]).map(([x, s]) => `${x} ${s}`).join(', ');
    const brags = Object.entries(bar.brags); bar.brags = {};
    for (const [ps, b] of brags) {
      const i = +ps, w = last.tricksWon[i];
      if (w !== b) {
        bar.jokes.push(`${n[i]} bragged about bidding ${b} in round ${G.currentRoundIndex + 1} and took ${w}`);
        if (!done) return request(`${n[i]} bragged loudly about his bid of ${b} and took ${w}: he blew it. The table piles on him; he makes excuses, blames the deck or the drinks, or threatens revenge. Round: ${res}. Standings: ${order}.`, 2.9);
      } else if (!done && chance(0.6)) {
        return request(`${n[i]} bragged about bidding ${b} and actually made it. He gloats unbearably; the others are sour. Round: ${res}. Standings: ${order}.`, 2.9);
      }
    }
    if (done) return request(`GAME OVER. Final: ${order}. Last round: ${res}. The winner gloats or a loser demands a rematch.`, 3);
    const bust = last.tricksWon.some((w, i) => Math.abs(w - last.bids[i]) >= 2) || last.tricksWon[ME] !== last.bids[ME];
    if (chance(bust ? 0.45 : 0.12)) request(`Round over. ${res}. Standings: ${order}.`, 2);
  });

  // a heckle when the human takes long on his turn
  setInterval(() => {
    if (!live() || bar.muted) return;
    const myTurn = (G.phase === 'bidding' && G.currentBidderIndex === ME) ||
      (G.phase === 'playing' && G.biddingComplete && (G.trickLeaderIndex + (G.currentTrick || []).length) % G.numPlayers === ME);
    const key = `${G.currentRoundIndex}:${G.phase}:${(G.trickHistory || []).length}:${(G.currentTrick || []).length}`;
    if (!myTurn) { bar.idleSince = 0; return; }
    if (!bar.idleSince || bar.idleKey !== key) { bar.idleSince = Date.now(); bar.idleKey = key; return; }
    if (Date.now() - bar.idleSince > 35000 && bar.heckledTurn !== key) {
      bar.heckledTurn = key;
      request(`${bar.name} has been thinking for ages on his ${G.phase === 'bidding' ? 'bid' : 'card'}. Hurry him up.`, 2);
    }
  }, 2000);
})();
