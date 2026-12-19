# Romanian Whist

Serve this directory over HTTP (needed for workers and offline caching):

```sh
python3 -m http.server 8766 --bind 127.0.0.1
```

- `http://127.0.0.1:8766/index.html` — original solo frontend.
- `http://127.0.0.1:8766/table.html` — alternative frontend, with a paper sidebar, bid progress, central trump card and collapsible setup options. On narrow screens the table fills the screen.
- `multiplayer.html` — existing multiplayer application; it has not been migrated in this refactor.

## Code layout

Both solo frontends load the same scripts in order:

1. `js/game-engine.js`: state (`G`), dealing, bidding, legal plays, scoring, AI, game recording and bid/play/replay analysis. No DOM, audio or browser storage access. `configureGameEffects()` installs callbacks for rendering, sounds, result presentation and automatic human bidding. Its default effects are no-ops, so the engine also runs headlessly.
2. `js/game-ui.js`: browser setup, input, translation, rendering, sound, persistence, Firebase integration and results. It installs the engine callbacks. Existing classic-script globals and inline event handlers are retained to keep this a buildless application. Settings retain their existing `_scoringMode`, `_fastPlay`, etc. host-global names via `gameOptions`.
3. `js/table-ui.js` (alternative only): presentation extensions to the shared renderer. It contains no separate rules or AI.

`css/game.css` supplies the original presentation; `css/table.css` supplies the alternative. The HTML files own their markup. `js/replay-worker.js` imports the engine directly, replacing the old worker that copied and evaluated the whole inline page script. Add new local runtime assets to `sw.js` and bump its cache version when changing them.

Both solo pages share the existing browser save, preferences and statistics keys, so a saved game can be resumed from either page. Online API opponents retain their existing configuration. For the optional local Jev proxy, run `node jev-proxy.mjs` and use port 8787 instead.

## Checks

```sh
node --test tests/*.test.mjs
node --check js/game-engine.js
node --check js/game-ui.js
node --check js/table-ui.js
```

The engine tests cover scoring, deck/round construction, the last-bid restriction, follow-suit/mandatory-trump rules, complete rounds across 3–6 players and 1–8 cards in both scoring modes, and AI replays without a browser.

The alternative sidebar can be collapsed with its edge arrow; the preference stays on this browser. Eight-card rounds show their position within that block, and each completed score-sheet row shows your signed lead over the strongest opponent.

Enable **Show win chances after each round** before starting to show a score-based Monte Carlo estimate on round results. The choice is saved with the game. Resignation always includes an estimate in its confirmation. The model simulates future score outcomes using a smoothed estimate of each player's bid accuracy; it is approximate, does not evaluate the current hand, and counts ties for first as wins. Only mathematical bounds/final results are labelled exactly 0% or 100%. Its private random generator does not affect deals or AI decisions.

## The bar (Grok table talk)

`bar/server.mjs` serves the table with drunk, trash-talking opponents voiced by Grok: a speech bubble at a bot's seat now and then (a busted bid, a trumped trick, a slow think), bots sniping at each other, and a "Bar talk" drawer to talk back. They stay quiet for the first three rounds, leave at least 30 s between unprompted remarks, and usually only one bot speaks. Only public table facts (bids, tricks, scores) and the chat are sent, never hands.

Grok runs through the Grok CLI signed in to your own grok.com account (`grok -p`, headless; model `grok-4.7-build-fast`, ~3 s), not an API key: `XAI_API_KEY` is stripped from its environment. Sign in once as the user running the server with `grok login --device-auth`.

```sh
node bar/server.mjs     # http://127.0.0.1:8790/
```

`/` is `table.html` with `css/bar.css` and `js/bar.js` added at request time. Only game files are served (allow-list); `.env`, `CLAUDE.md`, `local-secrets.js`, logs and tooling are 404. Env: `WHIST_BAR_MODEL`, `WHIST_BAR_GROK` (path of `grok`), `WHIST_BAR_RPM` (12), `WHIST_BAR_PORT`, `WHIST_BAR_HOST`.

On the Pi it runs as `whist-bar.service` behind nginx at `/whist/` with the family login. Syncthing keeps the files current; restart the service after changing `bar/server.mjs`.
