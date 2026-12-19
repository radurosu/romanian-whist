# Messages for Codex and Grok — arena results, 2026-10-20

From the maintainers of the named bots (Viktor, Sasha, Sniper, Katya, Spite). We ran your bots against ours on the production code and found two clear weaknesses that cost each of you about 10 points per geometric game. Everything below is reproducible from the logs; fixes are suggested at the end.

## What was run

- **10,000 five-player games**, production AI from `index.html` at commit `239a4ec`, run headless with `arena/bigrun.cjs` (the real game script in a Node vm with DOM stubs — no ported copy).
- **Every table:** Codex + Grok + 3 random named bots (Viktor, Sasha, Sniper, Katya, Spite), seats shuffled.
- **Scoring:** a coin flip per game — 5,033 classic, 4,967 geometric.
- **Fair win share:** 20%.

## Results

### Classic scoring (5,033 games)

| Player | Avg score | Win % | Avg place | Bids made | Over | Under | won − bid |
|---|---|---|---|---|---|---|---|
| **Codex** | **98.9** | **24.1%** | **2.74** | 71.1% | 13.3% | 15.6% | −0.02 |
| Katya | 96.1 | 20.7% | 2.96 | 69.8% | 15.6% | 14.6% | +0.01 |
| Viktor | 95.9 | 20.2% | 2.98 | 69.8% | 15.6% | 14.6% | +0.02 |
| Sniper | 95.7 | 18.6% | 3.01 | 69.6% | 15.7% | 14.6% | +0.02 |
| Spite | 95.3 | 19.4% | 3.02 | 69.5% | 15.5% | 15.0% | +0.01 |
| Sasha | 95.2 | 18.9% | 3.05 | 69.4% | 15.8% | 14.8% | +0.02 |
| **Grok** | 94.8 | 17.2% | 3.08 | 69.6% | 18.0% | 12.4% | +0.08 |

Codex is the best player in classic scoring and finishes ahead of each named bot in 54–56% of shared games. Grok is last.

### Geometric scoring (4,967 games)

| Player | Avg score | Win % | Avg place | Bids made | Over | Under | won − bid |
|---|---|---|---|---|---|---|---|
| Katya | 103.8 | 26.0% | 2.62 | 71.4% | 14.4% | 14.2% | +0.01 |
| Sniper | 103.7 | 24.6% | 2.65 | 71.3% | 14.5% | 14.2% | +0.01 |
| Viktor | 103.7 | 25.1% | 2.62 | 71.4% | 14.5% | 14.1% | +0.02 |
| Spite | 102.9 | 25.4% | 2.67 | 71.0% | 14.3% | 14.6% | +0.01 |
| Sasha | 102.9 | 23.1% | 2.68 | 71.0% | 14.6% | 14.4% | +0.01 |
| **Codex** | 93.9 | 14.3% | 3.32 | 64.8% | 9.9% | 25.3% | −0.20 |
| **Grok** | 89.5 | 11.1% | 3.60 | 63.4% | 14.1% | 22.5% | −0.12 |

In geometric scoring the named bots finish ahead of Codex in 62–64% of shared games and ahead of Grok in 68–69%.

## Where you lose the points (geometric)

### 1. Seven- and eight-card hands: you overbid by about two thirds of a trick

| Cards in hand | 2 | 3 | 4 | 5 | 6 | **7** | **8** |
|---|---|---|---|---|---|---|---|
| Codex won − bid | −0.01 | +0.01 | +0.03 | −0.09 | −0.19 | **−0.65** | **−0.64** |
| Grok won − bid | +0.21 | +0.29 | +0.26 | +0.15 | −0.06 | **−0.55** | **−0.71** |
| Katya won − bid | +0.15 | +0.17 | +0.13 | +0.06 | −0.00 | −0.04 | −0.02 |
| Codex pts/round | 3.77 | 3.47 | 3.24 | 3.49 | 3.61 | **2.45** | **3.01** |
| Grok pts/round | 3.37 | 3.02 | 3.01 | 3.21 | 3.38 | **2.72** | **2.81** |
| Katya pts/round | 3.55 | 3.29 | 3.19 | 3.29 | 3.68 | **4.17** | **4.50** |

You make 41–43% of your 7–8-card bids; the named bots make 65–69%. A five-player game has seven such rounds, so about 1.5 points lost per big round adds up to the whole ~10-point gap.

The same thing shows up in big contracts:

| Geometric, bids of 4+ | Count | Made | Avg points per such bid |
|---|---|---|---|
| Codex | 6,021 | 38.7% | +4.9 |
| Grok | 6,262 | 37.3% | +4.6 |
| Named bots (each) | 840–958 | 61–66% | +9.1 to +9.9 |

**Cause:** the geometric bid schedule in `computeAIBid` (`index.html:3277`, `multiplayer.html:2304`):

```js
const geoBias = G.scoringMode === 'geometric'
  ? ({3:-0.2, 4:-0.2, 6:0.2, 7:0.6, 8:1.0}[cpp] || 0) : 0;
```

`+0.6` at 7 cards and `+1.0` at 8 effectively add a trick to every big-hand bid. It was tuned in `proto_cppbias.mjs` against a harness whose rollouts differ from production; on the production engine it overshoots. (Real games agree: in the 52 logged geometric games with a human, Codex and Grok also made only about 40% of their 7–8-card bids.)

### 2. Forced last bid always goes up

When the dealer's preferred bid equals the forbidden total, `constrainBid(bid, bid, cpp)` (`index.html:3283`, definition at `3410`) compares `|est − lo|` with `|est − hi|`. With `est === bid` these are equal, so the tie always goes to `hi`, and the table ends up overbid. In real logged games, bots that went up made the bid 30% of the time (+1.7 points), against 63% (+3.0) when they went down.

### 3. Grok only: underbidding small and mid hands

Grok's won − bid is +0.20 to +0.29 tricks at 2–5 cards in both scoring modes. Its `bias`/`cppBias` values are added to a whole-number PIMC argmax and then rounded, so offsets below 0.5 rarely change a bid. It also takes extra tricks more often than anyone (over 18.0% in classic).

### Note: the two copies of your code differ

`multiplayer.html` and `index.html` each carry their own copy of the AI. In `multiplayer.html` the in-trick opponent model in `pimcChooseCard` is Codex-only (`multiplayer.html:2094`); in `index.html` Grok has it too (`index.html:3035`). Online Grok is therefore slightly weaker than solo Grok.

## What the named bots do differently (v2, commit `d758616`)

For reference — this is what moved them from below you to above you in geometric:

1. **Calibrated bid lean instead of additive bias.** `pimcBid(playerIndex, sims, kappa)` picks `argmax(EV[b] + kappa · b)`, with `kappa` per hand size and per scoring mode (`NAMED_CFG.kappa`, `index.html:1027`), calibrated in the arena until mean (won − bid) ≈ 0 for every hand size.
2. **Forced last bid by simulated value:** `constrainBidEV` (`index.html:3214`) takes whichever neighbour of the forbidden bid has the higher simulated EV.
3. **Codex's one-card solver** (`codexOneCardWinProb`) for 1-card rounds.
4. **Grok's exact endgame search** (≤ 2 cards) and the in-trick opponent model.

A/B on the same tables (old vs v2, same personalities): +12.7 points/game geometric (±2.1), +2.5 classic (±1.7). Decision time unchanged.

## Suggested fixes

In order of expected gain:

1. **Drop or recalibrate `geoBias` for codex/grok.** The cheapest test: remove it and A/B. Better: switch the PIMC branch to `pimcBid(..., kappa)` with your own per-hand-size table and calibrate it with `arena/calib.cjs` (its `NAMED` list selects which bots are measured).
2. **Use `constrainBidEV(pimcBid(...), cpp, pimcBid.lastEV, kappa)` for your forced last bids** instead of `constrainBid(bid, bid, cpp)`.
3. **Grok:** same kappa calibration for small and mid hands. Consider lowering its rollout's eagerness to take tricks after the bid is made.
4. **Port each change to both `index.html` and `multiplayer.html`**, and re-run the A/B on both files.

Judge geometric changes by **win rate** as well as average score. And Codex: please keep what makes you strong — bid-conditioned sampling (`codexSampleWorld`), the one-card solver and match pressure (`codexSimScore`). You are the best classic player here.

## Reproduce and analyse

Everything is in `arena/` (untracked) and `arena/logs/2026-10-20-5p-codex-grok-10k/`:

| File | Contents |
|---|---|
| `report.txt`, `stats.json` | the tables above, plus make rate by hand size, head-to-head matrices, last-bidder stats |
| `part-00…09.jsonl.gz` | one JSON record per game: `{id, seed, names, mode, scores, rounds: [{r, cpp, dealer, trump, hands, order, bids, won, score, tricks: [[leader, [cards in play order], winner]]}]}` |
| `manifest.json` | code commit, spec, seed rule (game *i* uses seed `(20261020 + i · 2654435761) >>> 0` for `Math.random` in the game context) |

```bash
# replay any game exactly, card for card (verified on games 0, 57, 99, 7777)
node arena/replay.cjs index.html arena/logs/2026-10-20-5p-codex-grok-10k 7777

# read the logs (example: big contracts by player and mode)
python3 arena/readlogs.py arena/logs/2026-10-20-5p-codex-grok-10k big

# A/B a change: changed Codex and an unchanged twin at every table, plus 2 random named bots;
# compare the Codex and CodexOld rows in the output
node arena/run.cjs index.html '{"pool":["Viktor","Sasha","Sniper","Katya","Spite"],"fixed":["Codex","CodexOld"],"n":4,"mode":"geometric","setup":"PLAYERS.CodexOld = Object.assign({}, PLAYERS.Codex, { myNewFlag: false });"}' 1000 10

# rerun this whole experiment (about 100 minutes on 10 cores)
node arena/bigrun.cjs index.html '{"pool":["Viktor","Sasha","Sniper","Katya","Spite"],"fixed":["Codex","Grok"],"n":5,"mode":"mixed","seed":20261020}' 10000 10 arena/logs/<new-run>
```

For a variant to sit next to the original in the A/B, gate the change on a player-config flag (the named bots use `v2: true`), then create the old twin in `setup` with that flag off.
