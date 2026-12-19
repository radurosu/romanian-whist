"""Read arena run logs.  Usage:  python3 readlogs.py logs/<run> [analysis]

    from readlogs import games
    for g in games('logs/2026-10-20-5p-codex-grok-10k'):
        g['names'], g['mode'], g['scores'], g['seed']
        for r in g['rounds']:   # r: cpp, dealer, trump, hands[seat], order, bids, won, score, tricks[[leader,[cards],winner]]
            ...
Replay any game exactly:  node replay.cjs ../index.html logs/<run> <id>
"""
import gzip, json, os, sys, collections, statistics as st

def games(run_dir):
    man = json.load(open(os.path.join(run_dir, 'manifest.json')))
    for part in man['parts']:
        with gzip.open(os.path.join(run_dir, part), 'rt') as f:
            for line in f:
                if line.strip():
                    yield json.loads(line)

def big_contracts(run_dir, min_bid=4):
    """Bids of min_bid+: how often each player makes them, and what they're worth, per scoring mode."""
    agg = collections.defaultdict(lambda: [0, 0, 0])      # (mode, name) -> [count, made, points]
    for g in games(run_dir):
        for r in g['rounds']:
            for p, bid in enumerate(r['bids']):
                if bid >= min_bid:
                    a = agg[(g['mode'], g['names'][p])]; a[0] += 1; a[1] += r['won'][p] == bid; a[2] += r['score'][p]
    print(f'bids of {min_bid}+ by player')
    for (mode, name), (n, made, pts) in sorted(agg.items()):
        print(f'  {mode:9} {name:7} {n:6d} bids  made {100*made/n:5.1f}%  avg {pts/n:+6.2f} pts')

if __name__ == '__main__':
    run = sys.argv[1]
    {'big': big_contracts}.get(sys.argv[2] if len(sys.argv) > 2 else 'big')(run)
