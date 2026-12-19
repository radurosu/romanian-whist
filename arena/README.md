# Arena

Runs the real game AI from `index.html` / `multiplayer.html` headless in Node (vm + DOM stubs), so bot changes are measured on production code, not on a hand-ported copy.

    # 400 games, 4 players drawn from the pool, 10 worker processes
    node arena/run.cjs index.html '{"pool":["Viktor","Sasha","Sniper","Katya","Tempo2","Codex","Grok"],"n":4,"mode":"geometric"}' 400 10

    # A/B: each table seats two personalities twice, current vs a variant made in `setup`
    node arena/run.cjs index.html '{"pool":["Viktor","Sasha","Sniper","Katya","Tempo2"],"n":4,"mode":"linear","pairs":true,"suffix":"Old","setup":"for (const nm of [\"Viktor\",\"Sasha\",\"Sniper\",\"Katya\",\"Tempo2\"]) PLAYERS[nm + \"Old\"] = Object.assign({}, PLAYERS[nm], { v2: false });"}' 400 10

    # recalibrate NAMED_CFG.kappa for one scoring mode (6 iterations x 200 games)
    node arena/calib.cjs index.html geometric 6 200

`track_record.py` profiles a player's game logs (expects `all_games.json`: merged Firebase `gameLogs` + local dumps).
