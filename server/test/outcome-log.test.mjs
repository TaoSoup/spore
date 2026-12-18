// OUTCOME_LOG (lib/outcome-log.mjs): entry per surface, checkpoints, peak / dip math, the dead rule, migration,
// snapshots without later data, the bounded map, reload of open rows, off, and a hot-path bench.
import { test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { Db } from "../lib/db.mjs";
import { OutcomeLog, makeOutcomeLog, heldPct, passesNewMin, NEW_MIN_MCAP, SNAP5_MS } from "../lib/outcome-log.mjs";
import { CURVE_TOKENS, SUPPLY } from "../lib/holder-book.mjs";
import { EventHub } from "../lib/events.mjs";

const T0 = 1_800_000_000_000;
const CFG = { mode: "shadow", keepDays: 90, closeH: 24, maxOpen: 30_000, maxRows: 1_000_000, deadHeldPct: 7, deadQuietMin: 30, deadHolders: 5, selfView: "off", wide: "off" };
const MIN = 60_000;

/** A model with what the recorder reads; prices in a Map; a curve coin's reserves set from `held` (share of supply). */
function world({ cfg = {}, db = new Db(":memory:"), clock = { t: T0 }, livePools = true } = {}) {
  const prices = new Map(), coins = new Map();
  const model = {
    coins,
    priceOf: (m) => (coins.has(m) ? { priceUsd: prices.get(m) ?? null } : null),
    coinRows: { capAt: (c, p) => p * 1e9, story: new Map() },
    newCoins: { hit: null },
    holderBook: { known: new Map(), of(m) { return this.known.get(m) ?? null; } },
    wakeups: { launch: new Map() },
    storyIndex: null,
  };
  const log = new OutcomeLog({ cfg: { ...CFG, ...cfg }, db, model, livePools, now: () => clock.t, log: { warn() {}, info() {} } });
  const addCoin = (mint, { px = 5e-6, ageS = 60, held = 0.3, ...rest } = {}) => {
    coins.set(mint, { mint, createdAt: Math.floor(clock.t / 1000) - ageS, tokenTotalSupply: SUPPLY, virtualTokenReserves: CURVE_TOKENS - held * SUPPLY, quoteMint: "So11111111111111111111111111111111111111112", ...rest });
    prices.set(mint, px);
  };
  const showNew = (mints) => { model.newCoins.hit = { body: { cards: [{ key: mints[0], kind: "new", coins: mints.map((m) => ({ mint: m, priceUsd: prices.get(m), mcapUsd: Math.max(prices.get(m) * 1e9, NEW_MIN_MCAP), holders: { n: 10 }, buyers5m: 3, tf: { buys: 4, sells: 1, buyers: 3 } })), launch: 2 }] }, builtAt: clock.t }; };
  const showStories = (cards, loose = []) => { model.coinRows.story.set("5m", { body: { cards: cards.map((ms) => ({ key: ms[0], kind: "post", coins: ms.map((m) => ({ mint: m })) })), loose: loose.map((m) => ({ mint: m })), dust: [{ mint: "DUST" }] }, builtAt: clock.t }); };
  const trade = (mint, px, isBuy = true, valueUsd = 10, priceQuote) => { prices.set(mint, px); log.trade({ mint, priceUsd: px, priceQuote, isBuy, valueUsd, time: Math.floor(clock.t / 1000) }); };
  const row = (mint, surface) => db.db.prepare("SELECT r.*, s.snap, s.snap5 FROM outcome_rows r LEFT JOIN outcome_snaps s USING (mint, surface) WHERE r.mint = ? AND r.surface = ?").get(mint, surface);
  return { db, model, log, clock, prices, coins, addCoin, showNew, showStories, trade, row };
}

test("entry: once per surface (same body twice, a new body, after a restart); stories give trending + story; dust never", async () => {
  const w = world();
  w.addCoin("A"); w.addCoin("B"); w.addCoin("C"); w.addCoin("DUST");
  w.showNew(["A"]);
  w.log.pollTick(); w.log.flush();
  assert.equal(w.row("A", "new").entry_px, 5e-6);
  w.log.pollTick(); w.showNew(["A"]); w.log.pollTick(); w.log.flush();
  assert.equal(w.db.db.prepare("SELECT COUNT(*) n FROM outcome_rows").get().n, 1);
  w.showStories([["A", "B"]], ["C"]);
  w.log.pollTick(); w.log.flush();
  const rows = w.db.db.prepare("SELECT mint, surface FROM outcome_rows ORDER BY mint, surface").all().map((r) => `${r.mint}:${r.surface}`);
  assert.deepEqual(rows, ["A:new", "A:story", "A:trending", "B:story", "B:trending", "C:trending"]);
  assert.equal(w.row("DUST", "trending"), undefined);
  // a new recorder over the same database: nothing entered twice
  const w2 = world({ db: w.db, clock: w.clock });
  for (const m of ["A", "B", "C"]) w2.addCoin(m);
  await w2.log.start({ timers: false });
  assert.equal(w2.log.openRows, 6);
  w2.showNew(["A"]); w2.showStories([["A", "B"]], ["C"]);
  w2.log.pollTick(); w2.log.flush();
  assert.equal(w.db.db.prepare("SELECT COUNT(*) n FROM outcome_rows").get().n, 6);
  assert.equal(w2.log.snapshot().entered, undefined);
  assert.equal(w2.log.snapshot().bySurface.new.entered, 0);
});

test("entry: no price is skipped and counted; at most ENTRY_MAX a tick, the rest next tick", () => {
  const w = world();
  w.addCoin("NP"); w.prices.set("NP", null);
  const many = Array.from({ length: 70 }, (_, i) => `M${i}`);
  for (const m of many) w.addCoin(m);
  w.showNew(["NP", ...many]);
  w.log.pollTick();
  assert.equal(w.log.stats.noPrice, 1);
  assert.equal(w.log.openRows, 50);
  w.log.pollTick();
  assert.equal(w.log.openRows, 70);
});

test("peak and dip: 5K -> 3K -> 18K is peak 3.6 after a 0.6 dip, 2x set, 5x not; a dip after the peak moves dip_all only", () => {
  const w = world();
  w.addCoin("A", { px: 5e-6 }); w.showNew(["A"]); w.log.pollTick();
  w.clock.t += MIN; w.trade("A", 3e-6, false);
  w.clock.t += MIN; w.trade("A", 18e-6);
  w.clock.t += MIN; w.trade("A", 2e-6, false);
  w.log.flush();
  const r = w.row("A", "new");
  assert.equal(r.peak, 3.6); assert.equal(r.peak_at, T0 + 2 * MIN);
  assert.equal(r.dip_pre, 0.6); assert.equal(r.dip_all, 0.4); assert.equal(r.dip_all_at, T0 + 3 * MIN);
  assert.equal(r.t2, T0 + 2 * MIN); assert.equal(r.t5, null); assert.equal(r.t10, null);
  assert.equal(r.buys, 1); assert.equal(r.sells, 2); assert.equal(r.buy_usd, 10);
});

test("checkpoints: best so far and the multiple then at 10/20/30 min, 1 h, 6 h, 24 h; a late one is null; the row closes at 24 h", () => {
  const w = world();
  w.addCoin("A", { px: 1e-6, held: 0.5 }); w.showNew(["A"]); w.log.pollTick();
  w.clock.t += 5 * MIN; w.trade("A", 4e-6);
  w.clock.t += 5 * MIN; w.prices.set("A", 2e-6); // no trade: the checkpoint reads the price
  w.log.checkpoints();
  w.clock.t += 10 * MIN; w.log.checkpoints();
  w.clock.t += 14 * MIN; w.log.checkpoints(); // 30 min checkpoint 4 min late (> 10 % of 30 min): null
  w.log.flush();
  let r = w.row("A", "new");
  assert.equal(r.b10, 4); assert.equal(r.l10, 2); assert.equal(r.b20, 4); assert.equal(r.l20, 2);
  assert.equal(r.b30, null); assert.equal(r.l30, null);
  assert.equal(w.log.stats.checkpointsFilled, 2); assert.equal(w.log.stats.checkpointsLate, 1);
  for (const m of [60, 360, 1440]) { w.clock.t = T0 + m * MIN + 1000; w.log.checkpoints(); }
  w.log.scan(); w.log.flush();
  r = w.row("A", "new");
  assert.equal(r.b60, 4); assert.equal(r.b1440, 4); assert.equal(r.closed, 1); assert.equal(r.closed_at, w.clock.t);
  assert.equal(w.log.openRows, 0); assert.equal(w.log.open.size, 0);
  assert.equal(w.log.snapshot().peakMultiple.p50, 4);
  assert.equal(w.log.stats.errors, 0);
});

test("dead: held share, quiet time and (when known) holders all needed; a dip alone is not dead; dead then a new peak both show", () => {
  const w = world();
  w.addCoin("A", { px: 5e-6, held: 0.3 }); w.showNew(["A"]); w.log.pollTick();
  // a 70 % dip with wallets still holding 30 %: not dead
  w.clock.t += 40 * MIN; w.trade("A", 1.5e-6, false); w.log.scan(); w.log.scan();
  assert.equal(w.log.open.get("A").rows[0].dead, null);
  // back to the floor: wallets hold 5 %, but a buy 10 min ago
  w.coins.get("A").virtualTokenReserves = CURVE_TOKENS - 0.05 * SUPPLY;
  w.clock.t += 10 * MIN; w.trade("A", 1.1e-6, true);
  w.clock.t += 10 * MIN; w.log.scan(); w.log.scan();
  assert.equal(w.log.open.get("A").rows[0].dead, null);
  // quiet long enough, but the holder book knows 12 holders
  w.clock.t += 25 * MIN; w.model.holderBook.known.set("A", { n: 12, top10Pct: 50 });
  w.log.open.get("A").deadNext = 0; w.log.scan(); w.log.scan();
  assert.equal(w.log.open.get("A").rows[0].dead, null);
  w.model.holderBook.known.set("A", { n: 3, top10Pct: 90 });
  w.log.open.get("A").deadNext = 0; w.log.scan(); w.log.scan();
  const d = w.log.open.get("A").rows[0].dead;
  assert.ok(d); assert.equal(d.holders, 3); assert.equal(d.held, 5); assert.equal(d.quiet, 35);
  // revives later: a new peak after dead_at, and dead_at stays the first
  w.clock.t += 60 * MIN; w.trade("A", 40e-6);
  w.log.flush();
  const r = w.row("A", "new");
  assert.ok(r.dead_at < r.peak_at); assert.equal(r.peak, 8); assert.equal(r.dead_holders, 3); assert.equal(r.dead_held_pct, 5);
  assert.ok(Math.abs(heldPct({ virtualTokenReserves: CURVE_TOKENS - 0.07 * SUPPLY, tokenTotalSupply: SUPPLY }) - 7) < 1e-9);
});

test("dead: quiet time counts from the reload, never through downtime", async () => {
  const w = world();
  w.addCoin("A", { px: 5e-6, held: 0.03 }); w.showNew(["A"]); w.log.pollTick(); w.log.flush();
  w.clock.t += 120 * MIN; // the server was down two hours
  const w2 = world({ db: w.db, clock: w.clock });
  w2.addCoin("A", { px: 5e-6, held: 0.03 });
  await w2.log.start({ timers: false });
  w2.log.scan(); w2.log.scan();
  assert.equal(w2.log.open.get("A").rows[0].dead, null);
  assert.equal(w2.log.open.get("A").rows[0].gaps, 1);
  w2.clock.t += 31 * MIN; w2.log.open.get("A").deadNext = 0; w2.log.scan(); w2.log.scan();
  assert.equal(w2.log.open.get("A").rows[0].dead.quiet, 31);
});

test("migration: the running peak continues from curve to pool prices; migrated_at and complete_at recorded; pool_feed kept", () => {
  const w = world({ livePools: true });
  w.addCoin("A", { px: 10e-6 }); w.showNew(["A"]); w.log.pollTick();
  w.clock.t += MIN; w.trade("A", 60e-6);
  w.coins.get("A").complete = true; w.clock.t += 1000; w.log.scan(); w.log.scan();
  w.coins.get("A").migrated = true; w.coins.get("A").poolBase = 0.8 * SUPPLY;
  w.clock.t += 1000; w.log.scan(); w.log.scan();
  w.clock.t += MIN; w.trade("A", 90e-6); // first pool trade, same hub event
  w.log.flush();
  const r = w.row("A", "new");
  assert.equal(r.peak, 9); assert.equal(r.t5, T0 + MIN); assert.equal(r.migrated_at, T0 + MIN + 2000); assert.equal(r.complete_at, T0 + MIN + 1000); assert.equal(r.pool_feed, 1);
  // shown after it graduated: the time is not known (0)
  w.addCoin("G", { migrated: true, complete: true, poolBase: 0.5 * SUPPLY }); w.showNew(["G"]); w.log.pollTick(); w.log.flush();
  assert.equal(w.row("G", "new").migrated_at, 0);
  assert.equal(JSON.parse(w.row("G", "new").snap).gr, 1);
});

test("snapshot: a young coin's creator flow is the open window (final 0); nothing in it is dated after the entry; later trades leave it unchanged", () => {
  const w = world();
  w.addCoin("A", { px: 5e-6, ageS: 120, mayhem: true });
  w.model.wakeups.launch.set("A", { bought: 100, sold: 0, snipe: 5 });
  w.showNew(["A"]); w.log.pollTick();
  w.clock.t += 5 * MIN + 10_000; w.model.wakeups.launch.set("A", { bought: 100, sold: 100, snipe: 5 }); w.trade("A", 9e-6);
  w.log.scan(); w.log.scan(); w.log.flush();
  const r = w.row("A", "new"), s = JSON.parse(r.snap), s5 = JSON.parse(r.snap5);
  assert.equal(s.at, T0); assert.equal(s.age, 120); assert.deepEqual(s.cf, { b: 100, s: 0, sn: 5, final: 0 }); assert.equal(s.my, 1);
  assert.equal(s.card.k, "new"); assert.equal(s.card.ln, 2); assert.equal(s.b5, 3); assert.equal(s.mcap, 5000);
  assert.ok(!JSON.stringify(s).includes(String(T0 + 5 * MIN + 10_000)));
  assert.equal(s5.at, T0 + 5 * MIN + 10_000); assert.equal(s5.mult, 1.8); assert.equal(s5.cf.s, 100); assert.equal(s5.buys, 1);
  // an older coin with a stored window: final 1
  w.db.launchFlowPut?.("B", 7, 3, Math.floor(T0 / 1000) - 3600, 1);
  w.addCoin("B", { ageS: 3600 }); w.showNew(["B"]); w.log.pollTick(); w.log.flush();
  const sb = JSON.parse(w.row("B", "new").snap);
  if (w.db.launchFlowPut) assert.deepEqual(sb.cf, { b: 7, s: 3, sn: 1, final: 1 });
});

test("bounded: at MAX_OPEN new entries are dropped and counted; open rows are never evicted", () => {
  const w = world({ cfg: { maxOpen: 3 } });
  for (const m of ["A", "B", "C", "D"]) w.addCoin(m);
  w.showNew(["A", "B", "C", "D"]); w.log.pollTick();
  assert.equal(w.log.openRows, 3); assert.equal(w.log.stats.dropped, 1);
  assert.deepEqual([...w.log.open.keys()], ["A", "B", "C"]);
});

test("restart: open rows reload with their peak and counters; checkpoints missed while down are late; rows past CLOSE_H close", async () => {
  const w = world();
  w.addCoin("A", { px: 1e-6 }); w.addCoin("OLD", { px: 1e-6 });
  w.showNew(["A", "OLD"]); w.log.pollTick();
  w.clock.t += MIN; w.trade("A", 3e-6);
  w.log.stop(); // final flush
  w.clock.t += 15 * MIN; // down 15 min: the 10 min checkpoint is missed
  w.db.db.prepare("UPDATE outcome_rows SET entry_at = ? WHERE mint = 'OLD'").run(w.clock.t - 25 * 3600_000);
  const w2 = world({ db: w.db, clock: w.clock });
  w2.addCoin("A", { px: 3e-6 }); w2.addCoin("OLD");
  await w2.log.start({ timers: false });
  assert.equal(w2.log.openRows, 1);
  const r = w2.log.open.get("A").rows[0];
  assert.equal(r.max, 3); assert.equal(r.buys, 1); assert.equal(r.gaps, 1);
  assert.equal(w2.log.stats.checkpointsLateReload, 1); assert.equal(w2.log.stats.checkpointsLate, 0);
  assert.equal(w2.row("OLD", "new").closed, 1);
  w2.clock.t = T0 + 20 * MIN; w2.log.checkpoints(); w2.log.flush();
  assert.equal(w2.row("A", "new").b20, 3); assert.equal(w2.row("A", "new").b10, null); assert.equal(w2.row("A", "new").gaps, 1);
  assert.equal(w2.log.snapshot().rows, 2);
  assert.equal(w.log.stats.errors + w2.log.stats.errors, 0);
});

test("trim: closed rows older than KEEP_DAYS go; over MAX_ROWS the oldest closed go", () => {
  const w = world({ cfg: { keepDays: 1, maxRows: 2 } });
  for (const m of ["A", "B", "C"]) w.addCoin(m);
  w.showNew(["A", "B", "C"]); w.log.pollTick(); w.log.flush();
  w.log.rowsCounted = true;
  w.db.db.prepare("UPDATE outcome_rows SET closed = 1").run();
  w.db.db.prepare("UPDATE outcome_rows SET entry_at = ? WHERE mint = 'A'").run(T0 - 3 * 86_400_000);
  w.log.trim();
  assert.equal(w.row("A", "new"), undefined); assert.equal(w.log.rows, 2);
  w.addCoin("D"); w.showNew(["D"]); w.log.pollTick(); w.log.flush();
  w.log.trim();
  assert.equal(w.log.rows, 2); assert.equal(w.row("B", "new"), undefined);
});

test("off: nothing constructed, no table, no timer, no subscriber", () => {
  const db = new Db(":memory:"), hub = new EventHub({ heartbeatMs: 1e9 });
  const log = makeOutcomeLog({ cfg: { ...CFG, mode: "off" }, db, model: {} });
  assert.equal(log, null);
  if (log) hub.subscribe(() => {});
  assert.equal(hub.listeners.size, 0);
  assert.equal(db.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'outcome%'").all().length, 0);
  hub.close();
  assert.ok(makeOutcomeLog({ cfg: CFG, db, model: {} }) instanceof OutcomeLog);
});

test("health: the snapshot's fields", () => {
  const w = world();
  const s = w.log.snapshot();
  for (const k of ["mode", "open", "closed", "bySurface", "checkpointsFilled", "checkpointsLate", "dead", "migrated", "peakMultiple", "rows", "bytesEstimate", "longestSliceMs", "slicesOver50", "dropped", "noPrice", "errors", "selfView"]) assert.ok(k in s, k);
  w.addCoin("A"); w.showNew(["A"]); w.log.tick();
  assert.equal(w.log.snapshot().written, 1); assert.ok(w.log.snapshot().meanRowBytes > 400);
});

test("bench: 1M trades over 20k open rows under 1 s", () => {
  const w = world();
  const N = 20_000;
  for (let i = 0; i < N; i++) { const m = `M${i}`; w.addCoin(m, { px: 1e-6 }); }
  const many = [...w.coins.keys()];
  for (let i = 0; i < N; i += 1000) { w.showNew(many.slice(i, i + 1000)); w.log.pollTick(); while (w.log.pending.length) w.log.pollTick(); }
  assert.equal(w.log.openRows, N);
  const d = { mint: "", priceUsd: 0, isBuy: true, valueUsd: 5 };
  const t = performance.now();
  for (let i = 0; i < 1_000_000; i++) { d.mint = many[i % N]; d.priceUsd = 1e-6 * (1 + (i % 97) / 10); d.isBuy = (i & 1) === 0; w.log.trade(d); }
  const ms = performance.now() - t;
  assert.ok(ms < 1000, `${ms} ms`);
});

test("scripts/outcome-sample.mjs: read-only sample spread over surfaces, with checkpoints, peak, dips and dead inputs", async () => {
  const { sample, parseArgs, main } = await import("../scripts/outcome-sample.mjs");
  const { mkdtempSync, rmSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "outcome-sample-"));
  try {
    const file = join(dir, "s.sqlite"), db = new Db(file);
    const w = world({ db });
    for (const m of ["A", "B", "C"]) w.addCoin(m, { px: 5e-6 });
    w.showNew(["A"]); w.showStories([["B", "C"]]); w.log.pollTick();
    w.clock.t += MIN; w.trade("A", 3e-6, false); w.clock.t += MIN; w.trade("A", 18e-6);
    w.log.flush();
    db.db.prepare("UPDATE outcome_rows SET dead_at = ?, dead_held_pct = 4 WHERE mint = 'C' AND surface = 'story'").run(w.clock.t);
    db.close();
    const ro = new (await import("node:sqlite")).DatabaseSync(file, { readOnly: true });
    const rep = sample(ro, { n: 50, dead: 5, now: w.clock.t });
    ro.close();
    assert.equal(rep.rows.length, 5); assert.deepEqual(rep.counts, { new: 1, trending: 2, story: 2 }); assert.equal(rep.dead.length, 1);
    const a = rep.rows.find((r) => r.mint === "A");
    assert.equal(a.peak.mult, 3.6); assert.equal(a.peak.minAfter, 2); assert.equal(a.dip.beforePeak, 0.6); assert.equal(a.firstX.x2, 2); assert.equal(a.page, "/coin/A"); assert.equal(a.snapAtEntry, true);
    assert.ok("10m" in a.checkpoints && "24h" in a.checkpoints);
    assert.throws(() => parseArgs(["--db", file]), /--out/);
    const out = join(dir, "o.json"), logs = [];
    assert.equal(main(["--db", file, "--n", "3", "--out", out], { log: { log: (s) => logs.push(s), error: (s) => logs.push(s) }, now: () => w.clock.t }), 0);
    assert.equal(JSON.parse(readFileSync(out, "utf8")).rows.length, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("new: entered only once the row passes the page's default minimums ($4k, 5 holders); the next body brings it back", () => {
  const w = world();
  w.addCoin("A", { px: 2.6e-6 });
  const body = (mcapUsd, n) => ({ body: { cards: [{ key: "A", kind: "new", coins: [{ mint: "A", priceUsd: w.prices.get("A"), mcapUsd, holders: { n } }] }] }, builtAt: w.clock.t });
  w.model.newCoins.hit = body(2600, 1); w.log.pollTick(); w.log.flush();
  assert.equal(w.row("A", "new"), undefined);
  w.model.newCoins.hit = body(4500, 3); w.log.pollTick(); w.log.flush();
  assert.equal(w.row("A", "new"), undefined);
  w.clock.t += MIN; w.prices.set("A", 5e-6);
  w.model.newCoins.hit = body(5000, 6); w.log.pollTick(); w.log.flush();
  assert.equal(w.row("A", "new").entry_px, 5e-6); assert.equal(w.row("A", "new").entry_at, T0 + MIN);
  assert.equal(passesNewMin({ mcapUsd: 4000, holders: { n: 5 } }), true); assert.equal(passesNewMin({ mcapUsd: 3999, holders: { n: 50 } }), false);
});

test("own-unit peak: a child coin whose parent moves keeps peak_q 1 while the USD peak moves; depth and quote_mint stored; snaps in their own table", () => {
  const w = world();
  w.addCoin("K", { px: 1e-6, depth: 1, quoteMint: "PARENT" });
  w.model.priceOf = (m) => (w.coins.has(m) ? { priceUsd: w.prices.get(m) ?? null, priceQuote: m === "K" ? 2e-3 : null } : null);
  w.showNew(["K"]); w.log.pollTick();
  w.clock.t += 10 * MIN; w.prices.set("K", 3e-6); w.log.checkpoints(); // the parent tripled, K traded nothing
  w.clock.t += MIN; w.trade("K", 3.3e-6, true, 10, 2.2e-3); // K's own move: +10 %
  w.log.flush();
  const r = w.row("K", "new");
  assert.equal(r.peak, 3.3); assert.equal(r.b10, 3); assert.equal(r.entry_pxq, 2e-3); assert.equal(r.peak_q, 1.1); assert.equal(r.peak_q_at, T0 + 11 * MIN);
  assert.equal(r.depth, 1); assert.equal(r.quote_mint, "PARENT"); assert.equal(JSON.parse(r.snap).d, 1);
  assert.equal(w.db.db.prepare("SELECT COUNT(*) n FROM pragma_table_info('outcome_rows') WHERE name IN ('snap', 'snap5')").get().n, 0);
});

test("checkpoint with no USD price now carries the last known price (cp_carried bit), not null", () => {
  const w = world();
  w.addCoin("A", { px: 1e-6 }); w.showNew(["A"]); w.log.pollTick();
  w.clock.t += 5 * MIN; w.trade("A", 2e-6);
  w.clock.t += 5 * MIN; w.prices.set("A", null); w.log.checkpoints(); w.log.flush();
  const r = w.row("A", "new");
  assert.equal(r.l10, 2); assert.equal(r.b10, 2); assert.equal(r.cp_carried, 1); assert.equal(w.log.stats.checkpointsCarried, 1);
});

test("restart: snap5 not taken before the shutdown stays null when the reload is past its window; a missed checkpoint is not counted again on a second restart; gaps written with the page", async () => {
  const w = world();
  w.addCoin("A", { px: 1e-6 }); w.showNew(["A"]); w.log.pollTick(); w.log.stop();
  w.clock.t += 15 * MIN;
  const w2 = world({ db: w.db, clock: w.clock }); w2.addCoin("A", { px: 1e-6 });
  await w2.log.start({ timers: false });
  assert.equal(w2.log.stats.checkpointsLateReload, 1);
  assert.equal(w2.log.dirty.size, 0); assert.equal(w2.row("A", "new").gaps, 1); assert.equal(w2.row("A", "new").cp_done, 1);
  w2.log.scan(); w2.log.flush();
  assert.equal(w2.row("A", "new").snap5, null);
  w2.log.stop();
  w2.clock.t += MIN;
  const w3 = world({ db: w.db, clock: w.clock }); w3.addCoin("A", { px: 1e-6 });
  await w3.log.start({ timers: false });
  assert.equal(w3.log.stats.checkpointsLateReload, 0); assert.equal(w3.row("A", "new").gaps, 2);
  // a scan late in a live run: snap5 skipped too
  const w4 = world(); w4.addCoin("B"); w4.showNew(["B"]); w4.log.pollTick();
  w4.clock.t += SNAP5_MS * 2; w4.log.scan(); w4.log.flush();
  assert.equal(w4.row("B", "new").snap5, null); assert.equal(w4.log.stats.snap5Late, 1);
});

test("entry drain: attempts are bounded and a no-price key is not retried (nor counted) for SKIP_MS", () => {
  const w = world();
  const many = Array.from({ length: 1000 }, (_, i) => `N${i}`);
  for (const m of many) { w.addCoin(m); w.prices.set(m, null); }
  w.model.newCoins.hit = { body: { cards: [{ key: "x", kind: "new", coins: many.map((m) => ({ mint: m, mcapUsd: 5000, holders: { n: 9 } })) }] }, builtAt: w.clock.t };
  w.log.pollTick();
  assert.ok(w.log.stats.noPriceTries <= 300, String(w.log.stats.noPriceTries));
  while (w.log.pending.length) w.log.pollTick();
  assert.equal(w.log.stats.noPrice, 1000);
  w.model.newCoins.hit = { ...w.model.newCoins.hit, body: { ...w.model.newCoins.hit.body } }; // a rebuilt body
  w.log.pollTick();
  assert.equal(w.log.pending.length, 0); assert.equal(w.log.stats.noPriceTries, 1000);
  const s = w.log.snapshot();
  for (const k of ["longestTickMs", "ticksOver50", "tickDeferred", "checkpointsLateReload", "bytesNote"]) assert.ok(k in s, k);
});
