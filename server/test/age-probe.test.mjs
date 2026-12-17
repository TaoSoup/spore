// AGE_PROBE (lib/age-probe.mjs + lib/indexer.mjs): tracked coins with no createdAt (Dec 16 2026: Matrioshka Brain, added by
// the ancestor walk, showed "48m+" while ~10 h old) get one deep look-up of their curve's oldest signature when they trade
// or join the tree. These tests pin the queue (once per coin, tracked and undated only), the outcomes (found, lower bound,
// cut by the day's budget, RPC failure or empty first page with backoff), the page budget shared with the missed-coin
// look-up (its reserve, the per-page stop of both lanes, the count kept across a restart), the queue order, the off switch,
// the created_before column on an old database, and that only the indexer's own (free) RPC is called. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BN, PublicKey, pumpIdl, bondingCurvePda } from "../lib/sdk.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { Indexer, POOL_EVENT_PROGRAMS } from "../lib/indexer.mjs";

import { CoinRows } from "../lib/coinrows.mjs";
import { loadConfig } from "../lib/config.mjs";
import { payload, frame, key, CURVE, AMM, poolEvent } from "./helpers/chain.mjs";
import { PLATFORM, quiet, base } from "./helpers/tree.mjs";

const ZERO = new PublicKey(Buffer.alloc(32));
const P = key(201); // a tracked, dated SOL root
const U = key(202), U2 = key(203), U3 = key(204); // tracked, undated spawns (the start-up probe gave up on them)
const X = key(205); // cached untracked (a coin page look-up)
const D = key(206); // tracked and dated
const G = key(207), GPOOL = key(208); // tracked, undated, graduated: trades on its pool
const T = 1_765_850_000;
const today = () => Math.floor(Date.now() / 1000 / 86_400);

const trade = (mint, user, { quote = P, sol = 0.5 } = {}) => payload(pumpIdl, "TradeEvent", {
  mint: new PublicKey(mint), user: new PublicKey(user), timestamp: new BN(T), is_buy: true, token_amount: new BN("1000000000"), sol_amount: new BN(Math.round(sol * 1e9)),
  quote_mint: quote ? new PublicKey(quote) : ZERO, quote_amount: new BN(Math.round(sol * 1e9)), virtual_quote_reserves: new BN(40e9), virtual_sol_reserves: new BN(40e9), virtual_token_reserves: new BN("900000000000000"),
  real_quote_reserves: new BN(10e9), real_sol_reserves: new BN(10e9), real_token_reserves: new BN("600000000000000"),
});

/**
 * Pages of 1 000 signatures, each page 600 s older than the last (T at the head of page 0); a curve's first signature is on
 * page `first[curve]` (10 signatures there), never when absent. `fail` failures first, each throwing.
 */
function chain({ first = {}, fail = 0 } = {}) {
  const st = { calls: [], fail };
  st.sigs = async (addr, o = {}) => {
    st.calls.push([addr, o]);
    if (st.fail > 0) { st.fail--; throw new Error("429 Too Many Requests"); }
    const n = o.before ? Number(o.before.split("#")[1]) + 1 : 0, t0 = T - n * 600;
    return Array.from({ length: first[addr] === n ? 10 : 1000 }, (_, i) => ({ signature: `${addr}#${n}`, blockTime: t0 - i * 0.5, slot: 10_000 - n }));
  };
  return st;
}
const oldestOf = (page) => T - page * 600 - 999 * 0.5; // a full page's oldest signature

function world({ age = { mode: "on", pages: 5, perMin: 6, reserve: 0 }, ch = chain(), daily = 100, missedCoins = null, trendGate = null, db = null } = {}) {
  db ??= new Db(":memory:");
  const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
  m.load(); m.setGlobal({ maxCurveDepth: 2, initialRealTokenReserves: "793100000000000", createV2Enabled: true, whitelistedQuoteMints: [] }); m.setSolUsd(100);
  if (!m.get(P)) {
    m.upsertCoin({ mint: P, curve: "C_P", depth: 0, quoteMint: null, tracked: true, createdAt: T - 86_400, ...base });
    for (const mint of [U, U2, U3]) m.upsertCoin({ mint, curve: `C_${mint}`, depth: 1, quoteMint: P, tracked: true, createdProbe: true, ...base });
    m.upsertCoin({ mint: X, curve: `C_${X}`, depth: 1, quoteMint: P, tracked: false, ...base });
    m.upsertCoin({ mint: D, curve: `C_${D}`, depth: 1, quoteMint: P, tracked: true, createdAt: T - 100, createdProbe: true, ...base });
    m.upsertCoin({ mint: G, curve: `C_${G}`, depth: 1, quoteMint: P, tracked: true, complete: true, migrated: true, pool: GPOOL, ...base });
  }
  const other = []; // any signature read not on the indexer's own rpc object, or with more than a page cursor in it
  const fakeRpc = { snapshot: () => ({}), concurrency: 1,
    getSignaturesForAddress(a, o = {}) { if (this !== fakeRpc || Object.keys(o).some((k) => k !== "before" && k !== "limit")) other.push([a, o]); return ch.sigs(a, o); },
    getMultipleAccounts: async () => { throw new Error("no accounts in this test"); } };
  const ck = { t: T * 1000 }; ck.now = () => ck.t;
  const ix = new Indexer({ rpc: fakeRpc, model: m, meta: null, hub: { emit() {} }, log: quiet,
    opts: { backfill: false, ageProbe: age, ageNow: ck.now, missedNow: ck.now, missedPagesDaily: daily, missedCoins, trendGate } });
  ix.state.phase = "live";
  return { db, m, ix, ch, ck, other, fakeRpc };
}
let s = 5000;
const feed = (ix, ev, program = CURVE, accept) => ix.onLogs({ slot: (s += 7), signature: `sig${s}`, err: null, logs: frame(program, ev) }, accept);
const poolBuy = (ix, pool, user) => feed(ix, poolEvent("BuyEvent", user, { pool, quote: String(0.2e9) }), AMM, POOL_EVENT_PROGRAMS);

test("queued once per coin: tracked and undated only, from curve and pool trades", async () => {
  const w = world();
  feed(w.ix, trade(U, key(1))); feed(w.ix, trade(U, key(2))); feed(w.ix, trade(U, key(3)));
  feed(w.ix, trade(X, key(4))); // untracked: ignored
  feed(w.ix, trade(D, key(5))); // dated: nothing to look up
  feed(w.ix, trade(P, key(6), { quote: null }));
  poolBuy(w.ix, GPOOL, key(7)); poolBuy(w.ix, GPOOL, key(8)); // graduated: its pool's trades
  const snap = w.ix.snapshot().ageProbe;
  assert.equal(snap.queued, 2);
  assert.equal(snap.counts.queued, 2, "deduped by mint");
  assert.deepEqual([...w.ix.ages.queue.keys()], [U, G]);
  assert.equal(w.ch.calls.length, 0, "queueing reads nothing");
  w.db.close();
});

test("found: createdAt stored, marked done across a restart, never queued again", async () => {
  const ch = chain({ first: { [`C_${U}`]: 2 } });
  const w = world({ ch });
  feed(w.ix, trade(U, key(1)));
  const r = await w.ix.ages.tick();
  assert.equal(r.outcome, "found");
  assert.equal(w.ch.calls.length, 3, "three pages");
  const c = w.m.get(U);
  assert.equal(c.createdAt, T - 2 * 600 - 9 * 0.5);
  assert.equal(c.createdSlot, 10_000 - 2);
  assert.equal(c.createdProbe, 2);
  assert.equal(w.ix.missedPages.n, 3, "its pages count in the shared daily budget");
  const snap = w.ix.snapshot().ageProbe;
  assert.deepEqual([snap.counts.probed, snap.counts.found, snap.counts.pages, snap.queued], [1, 1, 3, 0]);
  // a fresh process over the same database: the coin is dated and done
  const w2 = world({ db: w.db });
  assert.equal(w2.m.get(U).createdProbe, 2);
  assert.equal(w2.m.get(U).createdAt, c.createdAt);
  feed(w2.ix, trade(U, key(2)));
  assert.equal(w2.ix.snapshot().ageProbe.queued, 0);
  w.db.close();
});

test("not found within the pages: the oldest signature is a lower bound the rows use, the coin is done and not re-queued", async () => {
  const w = world(); // U's first signature is on no page
  const rows = new CoinRows({ model: w.m, log: quiet });
  feed(w.ix, trade(U, key(1)));
  // the first stored trade, read before the look-up (remembered): "seen" from it
  const seen = rows.firstSeenOf(U);
  assert.equal(seen, T);
  const r = await w.ix.ages.tick();
  assert.equal(r.outcome, "bound");
  assert.equal(w.ch.calls.length, 5, "AGE_PROBE_PAGES pages");
  const c = w.m.get(U);
  assert.equal(c.createdAt, null, "no creation time is made up");
  assert.equal(c.createdBefore, oldestOf(4));
  assert.equal(c.createdProbe, 2);
  assert.equal(rows.firstSeenOf(U), oldestOf(4), "at least that old: the older bound wins over the remembered first trade");
  assert.equal(rows.firstSeenKnown(U), oldestOf(4));
  assert.equal(rows.firstSeenKnown(D), null, "nothing remembered, no bound: nothing");
  feed(w.ix, trade(U, key(2)));
  assert.equal(w.ix.snapshot().ageProbe.queued, 0, "done: not queued again");
  assert.equal(await w.ix.ages.tick(), null);
  assert.equal(w.ch.calls.length, 5);
  // persisted: a restart keeps the bound and the done mark
  const w2 = world({ db: w.db });
  assert.deepEqual([w2.m.get(U).createdBefore, w2.m.get(U).createdProbe], [oldestOf(4), 2]);
  feed(w2.ix, trade(U, key(3)));
  assert.equal(w2.ix.snapshot().ageProbe.queued, 0);
  assert.equal(w.ix.snapshot().ageProbe.counts.bound, 1);
  w.db.close();
});

test("the daily page budget: a look-up reads no more than the day has left, a cut one waits for the next day", async () => {
  const w = world({ daily: 100 });
  w.ix.missedPages = { day: today(), n: 98 };
  feed(w.ix, trade(U, key(1)));
  const r = await w.ix.ages.tick();
  assert.equal(r.outcome, "cut");
  assert.equal(w.ch.calls.length, 2, "two pages were left");
  assert.equal(w.ix.missedPages.n, 100, "never past the budget");
  const c = w.m.get(U);
  assert.equal(c.createdBefore, oldestOf(1), "what it read is kept as a bound");
  assert.notEqual(c.createdProbe, 2, "not done: the next day reads it whole");
  assert.equal(w.ix.snapshot().ageProbe.queued, 1);
  // spent: nothing runs, the coin stays queued
  assert.equal(await w.ix.ages.tick(), null);
  assert.equal(await w.ix.ages.tick(), null);
  let snap = w.ix.snapshot().ageProbe;
  assert.deepEqual([snap.counts.budgetSpent, snap.queued, snap.budget.left], [1, 1, 0]);
  assert.equal(w.ch.calls.length, 2);
  // the next UTC day: the count starts again and the coin is read whole
  w.ix.missedPages.day = today() - 1;
  const r2 = await w.ix.ages.tick();
  assert.equal(r2.outcome, "bound");
  assert.equal(w.m.get(U).createdBefore, oldestOf(4));
  assert.equal(w.m.get(U).createdProbe, 2);
  snap = w.ix.snapshot().ageProbe;
  assert.deepEqual([snap.counts.cut, snap.counts.bound, snap.queued, w.ix.missedPages.n], [1, 1, 0, 5]);
  w.db.close();
});

test("the budget is shared: the age lane's pages leave the missed-coin look-up only what is left, and the reverse", async () => {
  const w = world({ daily: 100, trendGate: { mode: "on" }, missedCoins: { mode: "on", cfg: { perMin: 100, daily: 1000, buyers: 3, sol: 1 } } });
  const asked = [];
  const real = w.ix.probeCreated.bind(w.ix);
  w.ix.probeCreated = async (curve, o = {}) => { asked.push([curve, o.maxPages, o.rpc === w.fakeRpc]); return curve.startsWith("C_") ? real(curve, o) : null; };
  const R = key(240), R2 = key(241);
  const missedRoot = async (mint) => {
    for (const u of [110, 111, 112]) feed(w.ix, trade(mint, key(u), { quote: null }));
    await w.ix.missed.tick();
  };
  // the age lane spends 97 of 100: the missed lane's deep probe may read 3, so it falls back to its 4-page read
  w.ix.missedPages = { day: today(), n: 92 };
  feed(w.ix, trade(U, key(1)));
  await w.ix.ages.tick();
  assert.equal(w.ix.missedPages.n, 97);
  await missedRoot(R);
  assert.deepEqual(asked.at(-1).slice(1), [4, true], "no deep probe with 3 pages left");
  // a fresh day with 50 left: the missed lane's deep probe is cut to them
  w.ix.missedPages = { day: today(), n: 50 };
  await missedRoot(R2);
  assert.deepEqual(asked.at(-1).slice(1), [50, true]);
  // and once the missed lane spent the day, the age lane waits
  w.ix.missedPages.n = 100;
  feed(w.ix, trade(U2, key(2)));
  assert.equal(await w.ix.ages.tick(), null);
  assert.equal(w.ix.snapshot().ageProbe.queued, 1);
  assert.ok(asked.every((a) => a[2]), "every probe on the indexer's own lane");
  w.db.close();
});

test("the other lane spends the day during a look-up: the look-up stops at once, keeps its bound, waits for the next day", async () => {
  const ch = chain();
  const w = world({ ch, daily: 100 });
  w.ix.missedPages = { day: today(), n: 0 };
  // the missed-coin look-up, beside this one, takes the rest of the day after this look-up's second page
  const sigs = ch.sigs;
  ch.sigs = async (a, o) => { const r = await sigs(a, o); if (ch.calls.length === 2) w.ix.missedPages.n = 100; return r; };
  feed(w.ix, trade(U, key(1)));
  const r = await w.ix.ages.tick();
  assert.equal(r.outcome, "cut");
  assert.equal(ch.calls.length, 2, "no page after the budget ran out");
  assert.equal(w.m.get(U).createdBefore, oldestOf(1));
  assert.notEqual(w.m.get(U).createdProbe, 2);
  assert.equal(w.ix.snapshot().ageProbe.queued, 1);
  assert.equal(w.ix.snapshot().ageProbe.counts.errors, 0, "no RPC error");
  w.db.close();
});

test("an RPC failure is retried with backoff, then given up for this process (no verdict stored)", async () => {
  const ch = chain({ first: { [`C_${U}`]: 0 }, fail: 2 });
  const w = world({ ch });
  feed(w.ix, trade(U, key(1)));
  assert.equal((await w.ix.ages.tick()).outcome, "retry");
  assert.equal(await w.ix.ages.tick(), null, "not due yet");
  w.ck.t += 60_000;
  assert.equal((await w.ix.ages.tick()).outcome, "retry");
  w.ck.t += 60_000;
  assert.equal(await w.ix.ages.tick(), null, "the wait doubled");
  w.ck.t += 60_000;
  assert.equal((await w.ix.ages.tick()).outcome, "found");
  assert.equal(w.m.get(U).createdAt, T - 9 * 0.5);
  assert.equal(w.ix.snapshot().ageProbe.counts.errors, 2);

  // tries run out: given up, not marked done, not queued again in this process
  const ch2 = chain({ fail: 99 });
  const w2 = world({ ch: ch2, age: { mode: "on", pages: 5, perMin: 100 } });
  feed(w2.ix, trade(U, key(1)));
  for (let i = 0; i < 4; i++) { await w2.ix.ages.tick(); w2.ck.t += 3_600_000; }
  const snap = w2.ix.snapshot().ageProbe;
  assert.deepEqual([snap.counts.errors, snap.counts.failed, snap.queued, snap.gaveUp], [4, 1, 0, 1]);
  assert.notEqual(w2.m.get(U).createdProbe, 2, "an RPC failure is no verdict");
  feed(w2.ix, trade(U, key(2)));
  assert.equal(w2.ix.snapshot().ageProbe.queued, 0);
  w.db.close(); w2.db.close();
});

test("at most AGE_PROBE_PER_MIN look-ups a minute, one at a time", async () => {
  const w = world({ age: { mode: "on", pages: 2, perMin: 2 } });
  for (const mint of [U, U2, U3]) feed(w.ix, trade(mint, key(1)));
  const a = w.ix.ages.tick(), b = w.ix.ages.tick();
  assert.equal(await b, null, "one at a time");
  assert.equal((await a).outcome, "bound");
  assert.equal((await w.ix.ages.tick()).outcome, "bound");
  assert.equal(await w.ix.ages.tick(), null, "two this minute");
  w.ck.t += 60_000;
  assert.equal((await w.ix.ages.tick()).outcome, "bound");
  assert.equal(w.ix.snapshot().ageProbe.counts.probed, 3);
  w.db.close();
});

test("off: nothing is queued, no RPC call, health null", async () => {
  const w = world({ age: { mode: "off" } });
  feed(w.ix, trade(U, key(1)));
  poolBuy(w.ix, GPOOL, key(2));
  assert.equal(w.ix.ages, null);
  assert.equal(w.ix.snapshot().ageProbe, null);
  assert.equal(w.ch.calls.length, 0);
  const none = world({ age: null, db: w.db });
  assert.equal(none.ix.ages, null, "not asked for: off");
  w.db.close();
});

test("a coin that joins the tree after start-up is queued; during the backfill only its trades queue it", async () => {
  const w = world();
  const A = key(230);
  w.ix.ensureMintInfo = async () => {}; w.ix.ensureShares = async () => {};
  // the parent was cached untracked by a look-up; a spawn under it pulls it into the tree (#enrich)
  w.m.upsertCoin({ mint: A, curve: `C_${A}`, depth: 0, quoteMint: null, tracked: false, ...base });
  w.m.upsertCoin({ mint: key(231), curve: "C_K", depth: 1, quoteMint: A, tracked: true, createdAt: T, ...base });
  w.ix.state.phase = "backfill:resolve";
  await w.ix.adopt(key(231));
  assert.equal(w.m.get(A).tracked, true);
  assert.equal(w.ix.snapshot().ageProbe.queued, 0, "the start-up probe reads it");
  feed(w.ix, trade(U, key(1)));
  assert.equal(w.ix.snapshot().ageProbe.queued, 1, "a trade queues it in any phase");
  const B = key(232);
  w.m.upsertCoin({ mint: B, curve: `C_${B}`, depth: 0, quoteMint: null, tracked: false, ...base });
  w.m.upsertCoin({ mint: key(233), curve: "C_K2", depth: 1, quoteMint: B, tracked: true, createdAt: T, ...base });
  w.ix.state.phase = "live";
  await w.ix.adopt(key(233));
  assert.deepEqual([...w.ix.ages.queue.keys()], [B, U], "a coin joining the tree goes ahead of the traders");
  w.db.close();
});

test("nothing reaches any lane but the indexer's own", async () => {
  const realFetch = globalThis.fetch; let fetched = 0;
  globalThis.fetch = async () => { fetched++; throw new Error("no network"); };
  try {
    const w = world({ ch: chain({ first: { [`C_${G}`]: 1 } }) });
    feed(w.ix, trade(U, key(1))); poolBuy(w.ix, GPOOL, key(2));
    await w.ix.ages.tick(); await w.ix.ages.tick();
    assert.equal(w.m.get(G).createdAt, T - 600 - 9 * 0.5, "a graduated coin's launch is on its bonding curve");
    assert.ok(w.ch.calls.every(([addr]) => addr === `C_${U}` || addr === `C_${G}`), "the curves only");
    assert.deepEqual(w.other, []);
    assert.equal(fetched, 0);
    w.db.close();
  } finally { globalThis.fetch = realFetch; }
});

test("config: AGE_PROBE follows CREATED_AT_PROBE unless set; pages and rate; the missed lane's page settings", () => {
  const dir = mkdtempSync(join(tmpdir(), "age-probe-"));
  try {
    const at = (env) => loadConfig({ DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta"), ...env }, { here: dir });
    let c = at({});
    assert.deepEqual(c.ageProbe, { mode: "on", pages: 60, perMin: 6, reserve: null });
    assert.equal(at({ AGE_PROBE_RESERVE: "300" }).ageProbe.reserve, 300);
    assert.throws(() => at({ AGE_PROBE_RESERVE: "-1" }), /AGE_PROBE_RESERVE/);
    assert.deepEqual([c.missedCoins.probePages, c.missedCoins.pagesDaily], [60, 5000]);
    assert.equal(at({ CREATED_AT_PROBE: "0" }).ageProbe.mode, "off");
    assert.equal(at({ CREATED_AT_PROBE: "0", AGE_PROBE: "on" }).ageProbe.mode, "on");
    assert.equal(at({ AGE_PROBE: "off" }).ageProbe.mode, "off");
    assert.equal(at({ AGE_PROBE: "0" }).ageProbe.mode, "off");
    c = at({ AGE_PROBE_PAGES: "30", AGE_PROBE_PER_MIN: "3", MISSED_COINS_PROBE_PAGES: "80", MISSED_COINS_PAGES_DAILY: "2000" });
    assert.deepEqual([c.ageProbe.pages, c.ageProbe.perMin, c.missedCoins.probePages, c.missedCoins.pagesDaily], [30, 3, 80, 2000]);
    assert.throws(() => at({ AGE_PROBE: "maybe" }), /AGE_PROBE/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the age lane leaves a quarter of the day (AGE_PROBE_RESERVE) to the missed-coin look-up, whose deep probe still runs", async () => {
  const w = world({ daily: 100, age: { mode: "on", pages: 5, perMin: 100 }, trendGate: { mode: "on" }, missedCoins: { mode: "on", cfg: { perMin: 100, daily: 1000, buyers: 3, sol: 1 } } });
  const asked = [];
  const real = w.ix.probeCreated.bind(w.ix);
  w.ix.probeCreated = async (curve, o = {}) => { asked.push([curve, o.maxPages]); return curve.startsWith("C_") ? real(curve, o) : null; };
  w.ix.missedPages = { day: today(), n: 72 };
  for (const mint of [U, U2]) feed(w.ix, trade(mint, key(1)));
  assert.equal((await w.ix.ages.tick()).outcome, "cut", "3 pages left to it (75 - 72)");
  assert.equal(w.ix.missedPages.n, 75);
  assert.equal(await w.ix.ages.tick(), null, "the last 25 are not its own");
  const snap = w.ix.snapshot().ageProbe;
  assert.deepEqual([snap.budget.left, snap.budget.reserve, snap.budget.daily, snap.queued, snap.counts.budgetSpent], [0, 25, 100, 2, 1]);
  const R = key(242);
  for (const u of [110, 111, 112]) feed(w.ix, trade(R, key(u), { quote: null }));
  await w.ix.missed.tick();
  assert.deepEqual(asked.at(-1), [bondingCurvePda(R).toBase58(), 25], "the missed root still gets a deep probe");
  // an explicit reserve; one past the day leaves the age lane nothing
  const w2 = world({ daily: 100, age: { mode: "on", pages: 5, perMin: 100, reserve: 500 } });
  feed(w2.ix, trade(U, key(1)));
  assert.equal(await w2.ix.ages.tick(), null);
  assert.equal(w2.ch.calls.length, 0);
  w.db.close(); w2.db.close();
});

test("the missed-coin look-up's deep probe stops at the page that spends the day (the age lane read beside it)", async () => {
  const ch = chain();
  const w = world({ ch, daily: 100, trendGate: { mode: "on" }, missedCoins: { mode: "on", cfg: { perMin: 100, daily: 1000, buyers: 3, sol: 1 } } });
  const R = key(243), curve = bondingCurvePda(R).toBase58();
  w.ix.missedPages = { day: today(), n: 40 };
  const sigs = ch.sigs;
  // the first page of the missed probe comes back after the age lane took the day to 99
  ch.sigs = async (a, o) => { const r = await sigs(a, o); if (a === curve && ch.calls.filter(([x]) => x === curve).length === 1) w.ix.missedPages.n = 99; return r; };
  for (const u of [110, 111, 112]) feed(w.ix, trade(R, key(u), { quote: null }));
  await w.ix.missed.tick();
  assert.equal(ch.calls.filter(([x]) => x === curve).length, 1, "no page past the day (it was allowed 60)");
  assert.equal(w.ix.missedPages.n, 100, "never past the budget");
  assert.equal(w.ix.missed.snapshot().counts.skipped, 1, "no creation found: skipped as before");
  assert.deepEqual(w.other, []);
  w.db.close();
});

test("an empty first page is no verdict: retried with backoff, never marked done", async () => {
  const ch = chain({ first: { [`C_${U}`]: 1 } });
  const sigs = ch.sigs; let empties = 2;
  ch.sigs = async (a, o) => { if (empties > 0) { empties--; ch.calls.push([a, o]); return []; } return sigs(a, o); };
  const w = world({ ch });
  feed(w.ix, trade(U, key(1)));
  const r = await w.ix.ages.tick();
  assert.deepEqual([r.outcome, r.why], ["retry", "empty first page"]);
  assert.equal(w.m.get(U).createdProbe, true, "not done");
  assert.equal(w.ix.snapshot().ageProbe.queued, 1);
  w.ck.t += 60_000;
  assert.equal((await w.ix.ages.tick()).outcome, "retry");
  w.ck.t += 120_000;
  assert.equal((await w.ix.ages.tick()).outcome, "found");
  assert.equal(w.m.get(U).createdAt, T - 600 - 9 * 0.5);
  const snap = w.ix.snapshot().ageProbe;
  assert.deepEqual([snap.counts.empty, snap.counts.errors, snap.counts.found], [2, 2, 1]);
  w.db.close();
});

test("the day's page count is kept across a restart (kv deepPages): a restart does not refill the budget", async () => {
  const w = world({ daily: 100 });
  for (const mint of [U, U2, U3]) feed(w.ix, trade(mint, key(1)));
  for (let i = 0; i < 3; i++) await w.ix.ages.tick();
  assert.equal(w.ix.missedPages.n, 15);
  assert.deepEqual(w.db.kvGet("deepPages"), { day: today(), n: 10 }, "written every 10 pages");
  w.ix.stop();
  assert.deepEqual(w.db.kvGet("deepPages"), { day: today(), n: 15 }, "and at stop");
  const w2 = world({ db: w.db, daily: 100 });
  assert.equal(w2.ix.snapshot().ageProbe.budget.left, 85, "today's count read back");
  // yesterday's count is not today's
  w.db.kvSet("deepPages", { day: today() - 1, n: 90 });
  const w3 = world({ db: w.db, daily: 100 });
  assert.equal(w3.ix.snapshot().ageProbe.budget.left, 100);
  w.db.close();
});

test("an old database without coins.created_before gets the column on open, and the values keep through later upserts", () => {
  const dir = mkdtempSync(join(tmpdir(), "age-probe-db-"));
  try {
    const file = join(dir, "spore.db");
    new Db(file).close();
    const raw = new DatabaseSync(file);
    raw.exec("ALTER TABLE coins DROP COLUMN created_before");
    assert.ok(!raw.prepare("PRAGMA table_info(coins)").all().some((c) => c.name === "created_before"));
    raw.close();
    const db = new Db(file);
    const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
    m.load();
    m.upsertCoin({ mint: U, curve: `C_${U}`, depth: 0, quoteMint: null, tracked: true, ...base });
    m.upsertCoin({ mint: U, createdBefore: T - 5000, createdProbe: 2 });
    m.upsertCoin({ mint: U, createdProbe: true, createdBefore: null });
    db.close();
    const db2 = new Db(file);
    const m2 = new Model(db2, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
    m2.load();
    assert.deepEqual([m2.get(U).createdBefore, m2.get(U).createdProbe], [T - 5000, 2]);
    db2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
