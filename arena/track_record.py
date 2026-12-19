import json, collections, statistics as st
games = json.load(open('all_games.json'))
BOTS = {'Codex','Grok','Viktor','Sasha','Sniper','Katya','Tempo2','Gemini','Jev'}
ME_NAMES = {'You','radu','rr','r','Radu'}

def rounds_of(g):
    rs = g.get('rounds') or []
    if isinstance(rs, dict): rs = [rs[k] for k in sorted(rs, key=int)]
    return rs
def arr(x, n, d=None):
    if isinstance(x, list): return (x + [d]*n)[:n]
    if isinstance(x, dict): return [x.get(str(i), x.get(i, d)) for i in range(n)]
    return [d]*n

def clean_round(g, r):
    n = g['numPlayers']; res = arr(r.get('results'), n)
    if any(x is None for x in res): return None
    tricks = r.get('tricks') or []
    if isinstance(tricks, dict): tricks = list(tricks.values())
    won = [x['won'] for x in res]
    if sum(won) != r['cardsPerPlayer']: return None
    for t in tricks:
        plays = t.get('plays') or []
        if isinstance(plays, dict): plays = list(plays.values())
        if len(plays) != n: return None
    return res

me_rows, bot_rows = [], []      # per player-round records
game_rows = []
corrupt = 0; total_rounds = 0
for gi, g in enumerate(games):
    names = g.get('players') or []
    n = g.get('numPlayers') or len(names)
    me = next((i for i, x in enumerate(names) if x in ME_NAMES), None)
    if me is None: continue
    fs = arr(g.get('finalScores'), n)
    scores = [x['score'] if isinstance(x, dict) else x for x in fs]
    if any(s is None for s in scores): continue
    mx = max(scores); rank = 1 + sum(1 for s in scores if s > scores[me])
    bots = [i for i in range(n) if names[i] in BOTS]
    game_rows.append(dict(ts=g['timestamp'], n=n, mode=g.get('scoringMode', 'linear'), kind=g.get('mode', 'solo'),
        me=scores[me], win=scores[me] == mx, tie=sum(1 for s in scores if s == mx), rank=rank,
        botavg=st.mean(scores[i] for i in bots) if bots else None, best=mx,
        lineup=[names[i] for i in range(n) if i != me]))
    for r in rounds_of(g):
        total_rounds += 1
        res = clean_round(g, r)
        if res is None: corrupt += 1; continue
        cpp = r['cardsPerPlayer']; bids = [x['bid'] for x in res]
        # bidding order: dealer is (roundIdx % n) under the engine's rotation; first bidder dealer+1
        dealer = r.get('roundIdx', 0) % n
        order = [(dealer + 1 + k) % n for k in range(n)]
        tricks = r.get('tricks') or []
        if isinstance(tricks, dict): tricks = list(tricks.values())
        for p in range(n):
            row = dict(g=gi, name=names[p], n=n, cpp=cpp, bid=res[p]['bid'], won=res[p]['won'], score=res[p]['score'],
                       mode=g.get('scoringMode', 'linear'), pos=order.index(p) + 1, trump=bool(r.get('trumpSuit')),
                       sumbids=sum(bids))
            # ducking: tricks taken after already reaching the bid (bust after satisfied)
            got = 0; extra_after_made = 0; chances_after_made = 0
            for t in tricks:
                plays = t.get('plays') or []
                if isinstance(plays, dict): plays = list(plays.values())
                if got >= row['bid']: chances_after_made += 1
                w = t.get('winner')
                if w == p:
                    if got >= row['bid']: extra_after_made += 1
                    got += 1
            row['dodge_chances'] = chances_after_made; row['dodge_fail'] = extra_after_made
            (me_rows if p == me else bot_rows).append(row)

print(f'games with you: {len(game_rows)}  rounds: {total_rounds}  corrupted/skipped rounds: {corrupt}')
def summ(rows, label):
    if not rows: return
    k = len(rows); made = sum(r['won'] == r['bid'] for r in rows); over = sum(r['won'] > r['bid'] for r in rows)
    md = st.mean(r['won'] - r['bid'] for r in rows); avg = st.mean(r['score'] for r in rows)
    dc = sum(r['dodge_chances'] for r in rows); df = sum(r['dodge_fail'] for r in rows)
    print(f'{label:<24} rounds {k:5d}  make {100*made/k:5.1f}%  over {100*over/k:5.1f}%  under {100*(k-made-over)/k:5.1f}%  won-bid {md:+.2f}  pts/round {avg:+.2f}  extra-trick-after-made {100*df/max(1,dc):4.1f}%')

print('\n== Results ==')
for kind in ['solo', 'multiplayer']:
    gs = [g for g in game_rows if g['kind'] == kind]
    if not gs: continue
    w = sum(g['win'] for g in gs); fair = st.mean(1 / g['n'] for g in gs)
    print(f'{kind}: {len(gs)} games, wins {w} ({100*w/len(gs):.0f}%, fair share {100*fair:.0f}%), avg rank {st.mean(g["rank"] for g in gs):.2f}, '
          f'avg score {st.mean(g["me"] for g in gs):.1f} vs bot avg {st.mean(g["botavg"] for g in gs if g["botavg"] is not None):.1f}')
for mode in ['linear', 'geometric']:
    gs = [g for g in game_rows if g['kind'] == 'solo' and g['mode'] == mode]
    if gs: print(f'  solo {mode:9}: {len(gs):3d} games, win {100*sum(g["win"] for g in gs)/len(gs):3.0f}%, avg rank {st.mean(g["rank"] for g in gs):.2f}, you {st.mean(g["me"] for g in gs):6.1f} vs bots {st.mean(g["botavg"] for g in gs):6.1f}, winner avg {st.mean(g["best"] for g in gs):6.1f}')
for n in [3, 4, 5, 6]:
    gs = [g for g in game_rows if g['kind'] == 'solo' and g['n'] == n]
    if gs: print(f'  solo {n}p: {len(gs):3d} games, win {100*sum(g["win"] for g in gs)/len(gs):3.0f}% (fair {100/n:.0f}%), avg rank {st.mean(g["rank"] for g in gs):.2f}')
print('\nby month (solo):')
bym = collections.defaultdict(list)
for g in game_rows:
    if g['kind'] == 'solo': bym[g['ts'][:7]].append(g)
for m, gs in sorted(bym.items()):
    print(f'  {m}: {len(gs):3d} games, win {100*sum(g["win"] for g in gs)/len(gs):3.0f}%, avg rank {st.mean(g["rank"] for g in gs):.2f}, you-minus-bots {st.mean(g["me"]-g["botavg"] for g in gs):+6.1f}')

print('\n== Bidding & play (clean rounds) ==')
summ(me_rows, 'YOU')
summ(bot_rows, 'bots (all)')
for b in ['Codex','Grok','Viktor','Sasha','Sniper','Katya','Tempo2']:
    summ([r for r in bot_rows if r['name'] == b], '  ' + b)
print('\nYou by cards in hand:')
for c in range(1, 9):
    summ([r for r in me_rows if r['cpp'] == c], f'  {c} card(s)')
print('\nBots by cards in hand:')
for c in range(1, 9):
    summ([r for r in bot_rows if r['cpp'] == c], f'  {c} card(s)')
print('\nYou by your bid:')
for b in range(0, 6):
    summ([r for r in me_rows if r['bid'] == b], f'  bid {b}')
summ([r for r in me_rows if r['bid'] >= 6], '  bid 6+')
print('\nBots by bid:')
for b in range(0, 6):
    summ([r for r in bot_rows if r['bid'] == b], f'  bid {b}')
print('\nYou by bidding position:')
for pos in range(1, 7):
    rows = [r for r in me_rows if r['pos'] == pos]
    if rows: summ(rows, f'  bid #{pos}' + (' (last)' if rows and all(r['pos'] == r['n'] for r in rows) else ''))
summ([r for r in me_rows if r['pos'] == r['n']], '  you bid last')
summ([r for r in bot_rows if r['pos'] == r['n']], '  bots bid last')
print('\nTrump vs no trump:')
summ([r for r in me_rows if r['trump']], '  you, trump rounds'); summ([r for r in me_rows if not r['trump']], '  you, no-trump')
summ([r for r in bot_rows if r['trump']], '  bots, trump rounds'); summ([r for r in bot_rows if not r['trump']], '  bots, no-trump')
print('\nTable overbid vs underbid (sum of bids vs cards):')
summ([r for r in me_rows if r['sumbids'] > r['cpp']], '  you, overbid table'); summ([r for r in me_rows if r['sumbids'] < r['cpp']], '  you, underbid table')
summ([r for r in bot_rows if r['sumbids'] > r['cpp']], '  bots, overbid table'); summ([r for r in bot_rows if r['sumbids'] < r['cpp']], '  bots, underbid table')
json.dump({'me': me_rows, 'bots': bot_rows, 'games': game_rows}, open('rows.json', 'w'))
