# Codex geometric bidding fix, 2026-10-26

Codex now chooses its multi-card geometric bid directly from simulated expected
score. If that bid is forbidden for the last bidder, it takes the adjacent bid
with the higher simulated value. The change is in both `index.html` and
`multiplayer.html`, with the same 72 bidding simulations as before.

The previous code added up to a full trick after evaluating the geometric
reward, then always increased a forbidden bid on a tie. The maintainers' report
in `messages4CodexAndGrok.md` identified this problem in 10,000 production-engine
games. Inspection and regression tests reproduced it on the latest code,
revision `7f0a17f`.

## Independent validation

The candidate was selected on seed 20261026, then installed in both HTML files
before running the independent validation seeds below. Each paired deal means
one full game before and one full game after the change, with identical deals,
seats, and per-decision random seeds.

| Five-player geometric test | Paired deals | Before avg | After avg | Before wins | After wins |
| --- | ---: | ---: | ---: | ---: | ---: |
| Solo, holdout seed 20261027 | 200 | 94.20 | 105.11 | 17.50% | 28.75% |
| Multiplayer engine, seed 20261028 | 40 | 96.00 | 111.20 | 11.25% | 40.00% |

Solo's paired gain is **10.91 points/game**, with an approximate 95% confidence
interval of **8.35 to 13.46**. Win share improves by **11.25 percentage points**
(95% interval: 4.22 to 18.28). Tied wins are split between winners.

| Solo holdout metric | Before | After |
| --- | ---: | ---: |
| Bids made, all rounds | 64.87% | 71.61% |
| Bids made, seven cards | 38.75% | 63.75% |
| Bids made, eight cards | 42.80% | 66.90% |
| Mean points when bidding last | 2.34 | 2.73 |

Codex has the highest sample average and win share in the five-player solo
holdout. This establishes improvement over the previous Codex; it does not
establish a statistically certain ranking against every other bot.

## Candidate selection and coverage

The 100-deal discovery run compared the original policy (94.74 average, 18%
wins), removal of the geometric offset alone (106.55, 33.5%), and direct EV
bidding (106.64, 33%). Both candidates improved clearly over the original;
their difference was too small to establish superiority. Direct EV bidding
also resolves forbidden bids by their simulated value and avoids applying a
second bid-awareness adjustment after bid-conditioned simulation.

| Additional geometric coverage | Paired deals | Before avg | After avg | Gain |
| --- | ---: | ---: | ---: | ---: |
| Three players, seed 20261103 | 16 | 66.38 | 81.44 | +15.06 |
| Four players, seed 20261104 | 16 | 77.50 | 85.75 | +8.25 |
| Six players, seed 20261106 | 16 | 97.19 | 111.00 | +13.81 |

These small additional runs check behavior across table sizes, not rankings.
Six-player Codex still trails some named bots in this sample.

Classic scoring, one-card bidding, hidden-hand sampling, card play, other bot
policies, and player-selection controls are unchanged. Four full paired classic
games (seed 20261101) produced identical scores and every round result before
and after. Regression fixtures cover both HTML files, forbidden-bid boundaries,
the higher-value alternative in either direction, and unchanged classic/Grok
behavior. Both scripts parse and `git diff --check` passes.

**884 full simulated games** are recorded across discovery, holdout, multiplayer,
table-size coverage, and classic replay checks. Every simulation checks legal
bids and legal plays; none failed. Multiplayer validation runs the actual host
AI script headlessly, without exercising Firebase or browser interactions.

## Evidence and reproduction

`codex-eval.cjs` uses the existing `load.cjs` and `driver.js` to run the real HTML
engine. Deals and decisions have separate seeded RNG streams, so a strategy
change cannot silently alter later deals. It checks that each pair receives
identical decks. Results include the experiment spec, input SHA-256 hashes,
per-game scores, and per-round bid/trick/score records. Worker failures fail the
run. Confidence intervals use the standard error of paired game differences.

Raw files are `logs/codex-2026-10-26-{discovery,holdout,multiplayer,3p,4p,6p,classic}.json`.
The discovery file was generated before the HTML edit. Its three variants
therefore all refer to the original HTML hash.

From the repository root, recreate the original source and repeat the main
validation with the final production code:

```sh
git show 7f0a17f:index.html > /private/tmp/whist-codex-before-index-20261026.html
node arena/codex-eval.cjs '{"games":200,"workers":8,"seed":20261027,"variants":[{"name":"before","html":"/private/tmp/whist-codex-before-index-20261026.html"},{"name":"after"}]}' /private/tmp/codex-holdout-repeat.json
node --test arena/codex-bid.test.cjs
```

For multiplayer, recreate `7f0a17f:multiplayer.html`, use
`"html":"multiplayer.html"` in the spec, and point the before variant at that
snapshot. The complete specs and seeds for every run are stored in its JSON.
The old `test_codex.mjs` contains a separate frozen engine and does not measure
these production changes.
