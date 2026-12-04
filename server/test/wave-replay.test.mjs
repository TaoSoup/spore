// scripts/wave-replay.mjs: the waves WAVE_CARDS would form on a frozen build, tags and history read from a database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs, storeOf, replaySnapshot } from "../scripts/wave-replay.mjs";
import { WaveMemory } from "../lib/wave-cards.mjs";

const NOW_S = 1_770_000_000;
const row = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), image: `img-${mint}`, createdAt: NOW_S - 600, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10, tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o });

test("wave replay: arguments, tags and launchers from the database, a wave of single coins, the lift history, --stable", () => {
  assert.throws(() => parseArgs([]), /--snaps/);
  assert.throws(() => parseArgs(["--snaps", "d"]), /--db/);
  assert.deepEqual(parseArgs(["--snaps", "d", "--db", "x.sqlite", "--stable", "--json"]), { snaps: "d", db: "x.sqlite", stable: true, json: true });
  const dir = mkdtempSync(join(tmpdir(), "wave-replay-"));
  const db = new DatabaseSync(join(dir, "t.sqlite"));
  try {
    db.exec("CREATE TABLE coin_tags (mint TEXT PRIMARY KEY, topics TEXT, topics_v INTEGER NOT NULL DEFAULT 0); CREATE TABLE coins (mint TEXT PRIMARY KEY, launcher TEXT, creator TEXT)");
    const rows = [];
    for (let i = 0; i < 40; i++) {
      const m = `c${i}`;
      rows.push(row(m, i === 0 ? { deployer: { wallet: "from-snapshot" } } : {}));
      db.prepare("INSERT INTO coins VALUES (?, ?, ?)").run(m, i === 1 ? null : `L${i}`, `C${i}`);
      if (i < 4) db.prepare("INSERT INTO coin_tags VALUES (?, ?, ?)").run(m, JSON.stringify(["hanukkah", "jewish"]), 1);
    }
    db.prepare("INSERT INTO coin_tags VALUES (?, ?, ?)").run("c4", JSON.stringify(["hanukkah"]), 0); // never asked: no tags
    const store = storeOf(db);
    assert.deepEqual([store.topicsOf("c0"), store.topicsOf("c4"), store.topicsOf("nope")], [["hanukkah", "jewish"], null, null]);
    assert.deepEqual([store.launcherOf("c1"), store.launcherOf("c2")], ["C1", "L2"]);
    assert.deepEqual(store.historyAt(NOW_S), [], "no topic_hours table yet: no history");
    const s = { v: 1, at: NOW_S * 1000, nowS: NOW_S, tf: "5m", links: "off", tagging: false, rows, ids: {}, posts: {}, wakes: {}, tags: {}, answered: {}, subjects: {}, newCoins1h: {}, wide: [] };
    const r = replaySnapshot(s, store);
    assert.equal(r.waves.length, 1);
    assert.deepEqual([r.waves[0].tag, r.waves[0].rows, r.waves[0].entries.length, r.waves[0].line], ["hanukkah", 4, 4, "Hanukkah: 4 coins from 4 deployers: jewish 4"]);
    // a history of 3 days at this hour where "hanukkah" had 10% of the page: a lift of 1, not hot
    db.exec("CREATE TABLE topic_hours (hour INTEGER NOT NULL, tag TEXT NOT NULL, coins INTEGER NOT NULL, deployers INTEGER NOT NULL, page_coins INTEGER NOT NULL, PRIMARY KEY (hour, tag))");
    const H = Math.floor(NOW_S / 3600) * 3600;
    for (const d of [1, 2, 3]) for (const [tag, n] of [["", 40], ["hanukkah", 4], ["jewish", 4]]) db.prepare("INSERT INTO topic_hours VALUES (?, ?, ?, ?, ?)").run(H - d * 86_400, tag, n, n, 40);
    const r2 = replaySnapshot(s, storeOf(db));
    assert.deepEqual([r2.waves.length, r2.stats.hot.length], [0, 0]);
    // --stable: the first snapshot alone shows nothing, the next one a minute on shows the wave
    db.exec("DELETE FROM topic_hours");
    const mem = new WaveMemory(), st = storeOf(db);
    assert.equal(replaySnapshot(s, st, mem).waves.length, 0);
    assert.equal(replaySnapshot({ ...s, nowS: NOW_S + 60, at: (NOW_S + 60) * 1000 }, st, mem).waves.length, 1);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
