// MISSED_COINS (lib/missed-coins.mjs + lib/indexer.mjs #resolveMissed): coins launched while the curve stream was silent
// (Dec 16 2026, $Matrioshka in the 23:11-04:13 UTC outage) are never learned, and their later trades were dropped. These
// tests pin the queue (once per mint, never a known one, bounded), shadow (no RPC at all), and "on": the add through the
// existing look-up (fetchCoin on the indexer's own lane) under the caps, with backoff, and a no-op once the launch path has
// the coin. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BN, PublicKey, pumpIdl, bondingCurvePda } from "../lib/sdk.mjs";
import { POOL_DISCRIMINATOR } from "../lib/decode.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { Indexer, POOL_EVENT_PROGRAMS } from "../lib/indexer.mjs";
import { MissedCoins } from "../lib/missed-coins.mjs";
import { loadConfig } from "../lib/config.mjs";
import { payload, frame, key, CURVE, AMM, poolEvent } from "./helpers/chain.mjs";
import { PLATFORM, quiet, base } from "./helpers/tree.mjs";

const ZERO = new PublicKey(Buffer.alloc(32));
const P = key(201); // a tracked SOL root, parent of the spawns below
const T = 1_765_850_000; // a fixed time, ~02:33 UTC (the day caps are UTC days)

/** A curve TradeEvent of `mint` quoted in `quote` (null: SOL), `sol` SOL by `user`. */
const trade = (mint, user, { quote = P, sol = 0.5, buy = true, tokens = "1000000000" } = {}) => payload(pumpIdl, "TradeEvent", {
  mint: new PublicKey(mint), user: new PublicKey(user), timestamp: new BN(T), is_buy: buy, token_amount: new BN(tokens), sol_amount: new BN(Math.round(sol * 1e9)),
  quote_mint: quote ? new PublicKey(quote) : ZERO, quote_amount: new BN(Math.round(sol * 1e9)), virtual_quote_reserves: new BN(40e9), virtual_sol_reserves: new BN(40e9), virtual_token_reserves: new BN("900000000000000"),
  real_quote_reserves: new BN(10e9), real_sol_reserves: new BN(10e9), real_token_reserves: new BN("600000000000000"),
});
const createEv = (mint, quote = null, depth = 0) => payload(pumpIdl, "CreateEvent", {
  name: "Launch", symbol: "LNCH", uri: "", mint: new PublicKey(mint), bonding_curve: new PublicKey(key(250)), user: new PublicKey(key(251)), creator: new PublicKey(key(251)),
  timestamp: new BN(T), virtual_token_reserves: new BN("1073000000000000"), virtual_sol_reserves: new BN("30000000000"), real_token_reserves: new BN("793100000000000"),
  token_total_supply: new BN("1000000000000000"), quote_mint: quote ? new PublicKey(quote) : ZERO, virtual_quote_reserves: new BN(quote ? "30000000000" : 0), depth,
});

/** A fake clock (ms) the queue reads. */
function clock(start = T * 1000) { const c = { t: start, now: () => c.t }; return c; }

/**
 * An indexer with MISSED_COINS in `mode`; its RPC counts every call and refuses them unless the test gives answers.
 * fetchCoin (the existing look-up) is wrapped so the test sees the lane it was called with.
 */
function world({ mode = "on", cfg = {}, trendGate = null, rpc = {} } = {}) {
  const db = new Db(":memory:");
  const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
  m.load(); m.setGlobal({ maxCurveDepth: 2, initialRealTokenReserves: "793100000000000", createV2Enabled: true, whitelistedQuoteMints: [] }); m.setSolUsd(100);
  m.upsertCoin({ mint: P, curve: "C_P", depth: 0, quoteMint: null, tracked: true, ...base });
  const calls = [];
  const fakeRpc = { snapshot: () => ({}), concurrency: 1,
    getMultipleAccounts: async (keys) => { calls.push(["getMultipleAccounts", keys]); if (rpc.getMultipleAccounts) return rpc.getMultipleAccounts(keys); throw new Error("no RPC in this test"); },
    getSignaturesForAddress: async (addr, o) => { calls.push(["getSignaturesForAddress", addr]); if (rpc.getSignaturesForAddress) return rpc.getSignaturesForAddress(addr, o); throw new Error("no RPC in this test"); } };
  const events = [], ck = clock();
  const ix = new Indexer({ rpc: fakeRpc, model: m, meta: null, hub: { emit: (n, x) => events.push([n, x]) }, log: quiet,
    opts: { backfill: false, trendGate, missedCoins: { mode, cfg: { perMin: 100, daily: 1000, ...cfg } }, missedNow: ck.now } });
  // the enrich steps after the add read mint records and sharing configs: not this test's subject
  ix.ensureMintInfo = async () => {}; ix.ensureShares = async () => {};
  const looked = [];
  const realFetch = ix.fetchCoin.bind(ix);
  ix.fetchCoin = async (mint, o = {}) => { looked.push([mint, o.rpc]); return rpc.fetchCoin ? rpc.fetchCoin(mint, o, m) : realFetch(mint, o); };
  return { db, m, ix, calls, events, ck, looked, fakeRpc };
}
let s = 5000;
const feed = (ix, ev, program = CURVE) => ix.onLogs({ slot: (s += 7), signature: `sig${s}`, err: null, logs: frame(program, ev) });
/** What fetchCoin stores for an unknown spawn quoted in P: the curve, untracked (as the real look-up leaves it). */
const spawnOf = (mint, m, extra = {}) => m.upsertCoin({ mint, curve: `C_${mint.slice(0, 4)}`, depth: 1, quoteMint: P, tracked: false, ...base, ...extra });

test("an unknown mint's trades are queued once; known mints and launches this process saw never are", () => {
  const w = world({ mode: "shadow" });
  const K = key(210), K2 = key(211);
  feed(w.ix, trade(K, key(1)));
  feed(w.ix, trade(K, key(2)));
  feed(w.ix, trade(K, key(3), { buy: false }));
  let snap = w.ix.snapshot().missedCoins;
  assert.equal(snap.queued, 1, "deduped by mint");
  assert.equal(snap.counts.queued, 1);
  assert.deepEqual([snap.examples[0].key, snap.examples[0].cls, snap.examples[0].stream, snap.examples[0].trades], [K, "spawn", "curve", 3]);
  // a tracked coin's trades take the normal path and are never queued
  feed(w.ix, trade(P, key(4), { quote: null }));
  assert.equal(w.ix.snapshot().missedCoins.queued, 1);
  // a launch the curve stream delivered: the launch path has it, its trades are not missed
  feed(w.ix, createEv(K2, P, 1));
  feed(w.ix, trade(K2, key(5)));
  assert.equal(w.m.get(K2)?.tracked, true);
  snap = w.ix.snapshot().missedCoins;
  assert.equal(snap.queued, 1);
  assert.equal(snap.launchesSeen, 1);
  // a trade with no tokens moved is no real swap
  feed(w.ix, trade(key(212), key(6), { tokens: "0" }));
  assert.equal(w.ix.snapshot().missedCoins.queued, 1);
  w.db.close();
});

test("shadow makes no RPC call and adds nothing, however long it runs", async () => {
  const w = world({ mode: "shadow" });
  for (let i = 0; i < 5; i++) feed(w.ix, trade(key(220 + i), key(1)));
  for (let i = 0; i < 20; i++) { w.ck.t += 5_000; await w.ix.missed.tick(); }
  assert.equal(w.calls.length, 0, "no RPC");
  assert.equal(w.looked.length, 0, "no look-up");
  const snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.mode, snap.queued, snap.counts.added, snap.budget.today], ["shadow", 5, 0, 0]);
  for (let i = 0; i < 5; i++) assert.equal(w.m.coins.has(key(220 + i)), false);
  w.db.close();
});

test("on: a missed spawn is added through fetchCoin on the indexer's own lane, tracked, with its true creation time", async () => {
  const w = world({ rpc: { fetchCoin: async (mint, o, m) => spawnOf(mint, m), getSignaturesForAddress: async () => [{ signature: "new", blockTime: T + 50, slot: 9 }, { signature: "old", blockTime: T - 3600, slot: 7 }] } });
  const K = key(230);
  feed(w.ix, trade(K, key(1)));
  await w.ix.missed.tick();
  assert.equal(w.looked.length, 1);
  assert.equal(w.looked[0][1], w.fakeRpc, "the indexer's own RPC (the free lane), never a user lane");
  const c = w.m.get(K);
  assert.ok(c?.tracked, "tracked like a coin seen at launch");
  assert.deepEqual([c.createdAt, c.createdSlot], [T - 3600, 7], "the curve's oldest signature");
  assert.ok(w.events.some(([n, x]) => n === "coin" && x.mint === K), "announced as a launch would be");
  const snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.queued, snap.counts.added, snap.budget.today], [0, 1, 1]);
  // its later trades take the normal path, and it is never queued again
  feed(w.ix, trade(K, key(2)));
  assert.equal(w.db.db.prepare("SELECT count(*) n FROM trades WHERE mint = ?").get(K).n, 1);
  assert.equal(w.ix.snapshot().missedCoins.counts.queued, 1);
  w.db.close();
});

test("on: a coin the launch path (or anything else) tracked meanwhile makes the queued entry a no-op", async () => {
  const w = world({ rpc: { fetchCoin: async (mint, o, m) => spawnOf(mint, m) } });
  const K = key(231), K2 = key(232);
  feed(w.ix, trade(K, key(1)));
  feed(w.ix, trade(K2, key(1)));
  // K: its CreateEvent arrives late (a reordered stream): dropped from the queue at once
  feed(w.ix, createEv(K, P, 1));
  assert.equal(w.ix.snapshot().missedCoins.queued, 1);
  // K2: tracked by another path before its turn
  w.m.upsertCoin({ mint: K2, curve: "C_K2", depth: 1, quoteMint: P, tracked: true, createdAt: T, ...base });
  await w.ix.missed.tick();
  assert.equal(w.looked.length, 0, "no look-up");
  assert.equal(w.calls.length, 0, "no RPC");
  assert.equal(w.m.get(K2).createdAt, T, "untouched");
  const snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.queued, snap.counts.known, snap.counts.added, snap.counts.launchSkips], [0, 1, 0, 1]);
  w.db.close();
});

test("on: at most MISSED_COINS_PER_MIN look-ups a minute and MISSED_COINS_DAILY a day; one at a time", async () => {
  const w = world({ cfg: { perMin: 2, daily: 3 }, rpc: { fetchCoin: async (mint, o, m) => spawnOf(mint, m), getSignaturesForAddress: async () => [] } });
  for (let i = 0; i < 5; i++) feed(w.ix, trade(key(240 + i), key(1)));
  const first = w.ix.missed.tick();
  assert.equal(w.ix.missed.tick(), null, "one in flight at a time");
  await first;
  await w.ix.missed.tick();
  assert.equal(w.ix.missed.tick(), null, "the minute is spent");
  assert.equal(w.looked.length, 2);
  w.ck.t += 61_000;
  await w.ix.missed.tick();
  w.ck.t += 61_000;
  assert.equal(w.ix.missed.tick(), null, "the day is spent");
  const snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.counts.added, snap.queued, snap.budget.today, snap.budget.daily], [3, 2, 3, 3]);
  // a new UTC day has room again; the day's count is kept in kv across restarts
  assert.equal(w.db.kvGet("missedCoins").n, 3);
  w.ck.t += 86_400_000;
  await w.ix.missed.tick();
  assert.equal(w.ix.snapshot().missedCoins.counts.added, 4);
  w.db.close();
});

test("on: a failed look-up is retried after a doubling wait, then given up; a mint with no pump curve is remembered as skipped", async () => {
  let fail = true;
  const w = world({ cfg: { tries: 3, backoffS: 60 }, rpc: { fetchCoin: async (mint, o, m) => { if (fail) throw new Error("429"); return null; } } });
  const K = key(250);
  feed(w.ix, trade(K, key(1)));
  await w.ix.missed.tick();
  assert.equal(w.ix.missed.tick(), null, "waits");
  w.ck.t += 59_000; assert.equal(w.ix.missed.tick(), null, "still waits");
  w.ck.t += 2_000; await w.ix.missed.tick();
  w.ck.t += 61_000; assert.equal(w.ix.missed.tick(), null, "the second wait is twice as long");
  w.ck.t += 60_000; await w.ix.missed.tick();
  let snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.counts.retried, snap.counts.failed, snap.queued], [2, 1, 0]);
  feed(w.ix, trade(K, key(2)));
  assert.equal(w.ix.snapshot().missedCoins.queued, 0, "given up: not queued again");
  fail = false;
  const N = key(251);
  feed(w.ix, trade(N, key(1)));
  w.ck.t += 1_000; await w.ix.missed.tick();
  snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.counts.skipped, snap.skippedWhy["not-pump"]], [1, 1]);
  feed(w.ix, trade(N, key(2)));
  assert.equal(w.ix.snapshot().missedCoins.queued, 0);
  assert.equal(w.m.coins.has(N), false);
  w.db.close();
});

test("the queue holds MISSED_COINS_QUEUE entries: the oldest goes and is counted", () => {
  const w = world({ mode: "shadow", cfg: { queueMax: 2 } });
  const [A, B, C] = [key(260), key(261), key(262)];
  for (const k of [A, B, C]) feed(w.ix, trade(k, key(1)));
  const snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.queued, snap.counts.dropped], [2, 1]);
  assert.deepEqual([...w.ix.missed.queue.keys()], [B, C]);
  w.db.close();
});

test("plain SOL coins: left out without TREND_GATE=on; with it, queued only after real buyers, and added only when launched in a stream gap", async () => {
  const R = key(270), R2 = key(271);
  const off = world({ mode: "shadow", trendGate: { mode: "shadow" } });
  for (let i = 0; i < 5; i++) feed(off.ix, trade(R, key(100 + i), { quote: null }));
  assert.deepEqual([off.ix.snapshot().missedCoins.queued, off.ix.snapshot().missedCoins.watching], [0, 0], "the gate is not on: SOL roots never join the tree");
  off.db.close();

  const created = { [R]: T - 600, [R2]: T - 30 * 86400 };
  const w = world({ trendGate: { mode: "on" }, cfg: { buyers: 3, sol: 1 }, rpc: {
    fetchCoin: async (mint, o, m) => m.upsertCoin({ mint, curve: mint === R ? "R_CURVE" : "R2_CURVE", depth: 0, quoteMint: null, tracked: false, ...base }),
  } });
  w.ix.probeCreated = async (curve, o) => { assert.equal(o.rpc, w.fakeRpc); return { createdAt: curve === bondingCurvePda(R).toBase58() ? created[R] : created[R2], createdSlot: 3 }; };
  // the outage: the curve stream reported a silent stretch around R's launch
  w.ix.curveGaps().onGap((T - 3000) * 1000, (T - 100) * 1000);
  for (const mint of [R, R2]) {
    feed(w.ix, trade(mint, key(110), { quote: null }));
    assert.equal(w.ix.snapshot().missedCoins.queued, mint === R ? 0 : 1, "watched first, not queued");
    feed(w.ix, trade(mint, key(111), { quote: null }));
    feed(w.ix, trade(mint, key(112), { quote: null }));
  }
  let snap = w.ix.snapshot().missedCoins;
  assert.equal(snap.queued, 2);
  assert.deepEqual(snap.examples.map((e) => [e.cls, e.why.counted]), [["root", 3], ["root", 3]]);
  await w.ix.missed.tick();
  await w.ix.missed.tick();
  const c = w.m.get(R);
  assert.ok(c?.tracked, "launched in the gap: added");
  assert.equal(c.createdAt, created[R]);
  assert.equal(w.m.mapHidden(R), true, "Discover-only, as a gate promotion");
  assert.equal(w.db.trendGateOutcome(R), "missed", "the flag survives restarts");
  assert.ok(w.db.trendGatePromoted().includes(R));
  assert.equal(w.m.get(R2)?.tracked ?? false, false, "launched while the stream was up: the gate saw it");
  snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.counts.added, snap.skippedWhy["launched-while-up"]], [1, 1]);
  assert.equal(w.looked.length, 1, "the skipped one never reached the look-up");
  // the gap is kept for the next process
  assert.equal(w.db.kvGet("missedCoins").gaps.length, 1);
  w.db.close();
});

test("an unknown pump-amm pool is watched from the pool stream and resolved to its coin by the look-up", async () => {
  const POOL = key(280), K = key(281);
  // a pool account: discriminator + bump + index + creator + base mint + quote mint (P) + lp mint + vaults
  const w = world({ cfg: { buyers: 2, sol: 0 }, rpc: { fetchCoin: async (mint, o, m) => spawnOf(mint, m, { migrated: true, complete: true }), getSignaturesForAddress: async () => [] } });
  const buf = Buffer.alloc(300);
  POOL_DISCRIMINATOR.copy(buf, 0);
  new PublicKey(K).toBuffer().copy(buf, 43); new PublicKey(P).toBuffer().copy(buf, 75);
  const accounts = { getMultipleAccounts: async (keys) => keys.map((k) => (k === POOL ? { owner: AMM, data: buf } : null)) };
  w.fakeRpc.getMultipleAccounts = async (keys) => { w.calls.push(["getMultipleAccounts", keys]); return accounts.getMultipleAccounts(keys); };
  w.ix.livePools = { snapshot: () => ({}), stop() {} }; // the pool stream runs
  const pe = (u) => poolEvent("BuyEvent", u, { pool: POOL, quote: String(0.2e9) });
  w.ix.onLogs({ slot: 1, signature: "p1", err: null, logs: frame(AMM, pe(key(1))) }, POOL_EVENT_PROGRAMS);
  w.ix.onLogs({ slot: 2, signature: "p2", err: null, logs: frame(AMM, pe(key(2))) }, POOL_EVENT_PROGRAMS);
  const snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.queued, snap.examples[0]?.kind, snap.examples[0]?.stream], [1, "pool", "pools"]);
  await w.ix.missed.tick();
  assert.equal(w.looked[0]?.[0], K, "the pool's base mint is looked up");
  assert.ok(w.m.get(K)?.tracked);
  w.db.close();
});

test("config: MISSED_COINS defaults off, its caps parse and bad values are refused", () => {
  const c = loadConfig({ DATA_DIR: process.env.TEMP ?? "/tmp" });
  assert.equal(c.missedCoins.mode, "off");
  assert.deepEqual([c.missedCoins.cfg.perMin, c.missedCoins.cfg.daily, c.missedCoins.cfg.queueMax], [20, 3000, 500]);
  const on = loadConfig({ DATA_DIR: process.env.TEMP ?? "/tmp", MISSED_COINS: "on", MISSED_COINS_PER_MIN: "5", MISSED_COINS_DAILY: "100", MISSED_COINS_QUEUE: "50" });
  assert.deepEqual([on.missedCoins.mode, on.missedCoins.cfg.perMin, on.missedCoins.cfg.daily, on.missedCoins.cfg.queueMax], ["on", 5, 100, 50]);
  assert.throws(() => loadConfig({ DATA_DIR: process.env.TEMP ?? "/tmp", MISSED_COINS: "yes" }), /MISSED_COINS/);
});

test("MissedCoins alone: off-window watches go quiet; a gap check covers the gate's window before the gap", () => {
  const ck = clock();
  const mc = new MissedCoins({ mode: "shadow", roots: true, cfg: { buyers: 3, sol: 1, windowS: 600 }, now: ck.now, log: quiet });
  const R = key(290);
  mc.curve(R, () => ({ tokenAmount: "1", quoteAmount: String(1e9), isBuy: true, user: key(1), quoteMint: null }));
  assert.equal(mc.watch.size, 1);
  ck.t += 601_000; mc.tick();
  assert.deepEqual([mc.watch.size, mc.quiet.size], [0, 1]);
  mc.curve(R, () => ({ tokenAmount: "1", quoteAmount: String(1e9), isBuy: true, user: key(2), quoteMint: null }));
  assert.equal(mc.watch.size, 0, "quiet for an hour");
  mc.gap((T + 1000) * 1000, (T + 2000) * 1000);
  assert.equal(mc.inGap(T + 1500), true);
  assert.equal(mc.inGap(T + 1000 - 600), true, "within the gate's window before the gap");
  assert.equal(mc.inGap(T - 100), false);
  assert.equal(mc.inGap(T + 2100), false);
  // the trade fill's stored gaps and the owner's list count too
  const other = new MissedCoins({ mode: "shadow", now: ck.now, log: quiet, extraGaps: () => [[T - 5000, T - 4000]] });
  assert.equal(other.inGap(T - 4500), true);
  assert.equal(other.inGap(T), false);
  assert.equal(other.snapshot().otherGaps, 1);
});

test("config: MISSED_COINS_GAPS parses from/to ISO times and refuses a bad entry", () => {
  const c = loadConfig({ DATA_DIR: process.env.TEMP ?? "/tmp", MISSED_COINS: "on", MISSED_COINS_GAPS: "2026-12-15T23:11Z/2026-12-16T04:13Z" });
  assert.deepEqual(c.missedCoins.gaps, [[Date.parse("2026-12-15T23:11Z") / 1000, Date.parse("2026-12-16T04:13Z") / 1000]]);
  assert.throws(() => loadConfig({ DATA_DIR: process.env.TEMP ?? "/tmp", MISSED_COINS_GAPS: "2026-12-16T04:13Z/2026-12-15T23:11Z" }), /MISSED_COINS_GAPS/);
});

test("on: the trade fill's stored gaps count for the plain-SOL rule (an outage from before the switch was on)", async () => {
  const R = key(295);
  const w = world({ trendGate: { mode: "on" }, cfg: { buyers: 1, sol: 0 }, rpc: { fetchCoin: async (mint, o, m) => m.upsertCoin({ mint, curve: "RC", depth: 0, quoteMint: null, tracked: false, ...base }) } });
  w.m.tradeFill = { gaps: { gaps: [{ id: 1, from: T - 7200, to: T - 3600 }] } };
  w.ix.probeCreated = async () => ({ createdAt: T - 5000, createdSlot: 1 });
  feed(w.ix, trade(R, key(1), { quote: null }));
  await w.ix.missed.tick();
  assert.equal(w.m.get(R)?.tracked, true);
  w.db.close();
});

// ---------------------------------------------------------------- review fixes (Dec 16)
const WSOL = "So11111111111111111111111111111111111111112";
/** A pump-amm pool account of `base` quoted in `quote`, and an RPC answer that serves it. */
function poolAccount(w, POOL, base, quote) {
  const buf = Buffer.alloc(300);
  POOL_DISCRIMINATOR.copy(buf, 0);
  new PublicKey(base).toBuffer().copy(buf, 43); new PublicKey(quote).toBuffer().copy(buf, 75);
  w.fakeRpc.getMultipleAccounts = async (keys) => { w.calls.push(["getMultipleAccounts", keys]); return keys.map((k) => (k === POOL ? { owner: AMM, data: buf } : null)); };
}
const poolBuy = (w, POOL, user, quote = String(0.2e9)) => w.ix.onLogs({ slot: (s += 7), signature: `ps${s}`, err: null, logs: frame(AMM, poolEvent("BuyEvent", user, { pool: POOL, quote })) }, POOL_EVENT_PROGRAMS);

test("a missed coin someone looked at (cached untracked by fetchCoin) that keeps trading is still queued and added", async () => {
  const w = world({ rpc: { fetchCoin: async (mint, o, m) => spawnOf(mint, m), getSignaturesForAddress: async () => [{ signature: "old", blockTime: T - 3600, slot: 7 }] } });
  const K = key(300);
  spawnOf(K, w.m); // a /api/coin page view, Portfolio, eligibility or quick trade put it in the model, untracked
  feed(w.ix, trade(K, key(1)));
  assert.equal(w.ix.snapshot().missedCoins.queued, 1, "queued although the model has it");
  await w.ix.missed.tick();
  assert.equal(w.m.get(K)?.tracked, true, "added");
  assert.equal(w.ix.snapshot().missedCoins.counts.added, 1);
  w.db.close();
});

test("a pool mapped to a coin cached untracked is queued and looked up, not taken as known", async () => {
  const POOL = key(301), K = key(302);
  const w = world({ cfg: { buyers: 2, sol: 0 }, rpc: { fetchCoin: async (mint, o, m) => spawnOf(mint, m, { migrated: true, complete: true }), getSignaturesForAddress: async () => [] } });
  poolAccount(w, POOL, K, P);
  w.ix.livePools = { snapshot: () => ({}), stop() {} };
  spawnOf(K, w.m, { migrated: true, complete: true, pool: POOL });
  w.m.pools.set(POOL, K); // the look-up mapped its pool
  poolBuy(w, POOL, key(1)); poolBuy(w, POOL, key(2));
  assert.equal(w.ix.snapshot().missedCoins.queued, 1);
  await w.ix.missed.tick();
  assert.equal(w.m.get(K)?.tracked, true);
  assert.deepEqual([w.ix.snapshot().missedCoins.counts.added, w.ix.snapshot().missedCoins.counts.known], [1, 0]);
  w.db.close();
});

test("pool candidates count distinct net-buying wallets, not SOL: a USDC pool's small buys pass, two huge parent-coin buys do not", () => {
  const w = world({ mode: "shadow", cfg: { buyers: 12, sol: 3, poolBuyers: 12 } });
  w.ix.livePools = { snapshot: () => ({}), stop() {} };
  const USDC_POOL = key(303), PARENT_POOL = key(304);
  for (let i = 0; i < 11; i++) poolBuy(w, USDC_POOL, key(10 + i), String(30e6)); // $30 each in USDC base units
  assert.equal(w.ix.snapshot().missedCoins.queued, 0, "11 wallets: still watched");
  poolBuy(w, USDC_POOL, key(21), String(30e6));
  let snap = w.ix.snapshot().missedCoins;
  assert.equal(snap.queued, 1, "12 distinct buyers: queued, whatever the amounts");
  assert.equal(snap.examples[0].why.inflowSol, undefined, "no SOL figure for a pool");
  poolBuy(w, PARENT_POOL, key(1), "900000000000000"); poolBuy(w, PARENT_POOL, key(2), "900000000000000");
  snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.queued, snap.watching], [1, 1], "two wallets are two wallets, however big the amounts");
  w.db.close();
});

test("an old busy WSOL pool: one 1-signature read skips it as launched while up, and the verdict survives a restart", async () => {
  const POOL = key(305), R = key(306);
  const sigCalls = [];
  const w = world({ trendGate: { mode: "on" }, cfg: { buyers: 1, sol: 0 }, rpc: { getSignaturesForAddress: async (a, o) => { sigCalls.push(o); return [{ signature: "n", blockTime: T - 40 * 86400, slot: 1 }]; } } });
  poolAccount(w, POOL, R, WSOL);
  w.ix.livePools = { snapshot: () => ({}), stop() {} };
  w.ix.probeCreated = async () => { throw new Error("the full probe is not needed"); };
  w.ix.curveGaps().onGap((T - 3000) * 1000, (T - 100) * 1000);
  poolBuy(w, POOL, key(1));
  await w.ix.missed.tick();
  assert.deepEqual(sigCalls.map((o) => o?.limit), [1], "one small read");
  assert.equal(w.ix.snapshot().missedCoins.skippedWhy["launched-while-up"], 1);
  assert.equal(w.looked.length, 0);
  w.ix.stop(); // writes the kept verdicts
  assert.ok(w.db.kvGet("missedVerdicts").v.some((r) => r[0] === `pool:${POOL}` && r[1] === "skipped:launched-while-up"));
  // the next process: the pool is not watched, looked up or charged again
  const ix2 = new Indexer({ rpc: w.fakeRpc, model: w.m, meta: null, hub: null, log: quiet, opts: { backfill: false, trendGate: { mode: "on" }, missedCoins: { mode: "on", cfg: { buyers: 1, sol: 0 } }, missedNow: w.ck.now } });
  ix2.livePools = { snapshot: () => ({}), stop() {} };
  ix2.onLogs({ slot: 9, signature: "again", err: null, logs: frame(AMM, poolEvent("BuyEvent", key(2), { pool: POOL, quote: String(1e9) })) }, POOL_EVENT_PROGRAMS);
  const snap = ix2.snapshot().missedCoins;
  assert.deepEqual([snap.queued, snap.watching, snap.counts.restored], [0, 0, 1]);
  w.db.close();
});

test("kept verdicts: gate-off is dropped once the gate is on, launched-while-up once a gap covers it, and old ones expire", () => {
  const ck = clock(); const nowS = Math.floor(ck.t / 1000);
  let saved = { v: [["pool:A", "skipped:gate-off", nowS, nowS, 1], ["M1", "skipped:launched-while-up", nowS, T - 5000, 1], ["M2", "skipped:launched-while-up", nowS, T - 90_000, 0], ["M6", "skipped:launched-while-up", nowS, T - 5500, 0],
    ["M3", "skipped:not-pump", nowS - 8 * 86400, nowS, 1], ["M4", "skipped:not-pump", nowS, nowS, 1], ["M5", "skipped:age-unknown", nowS, nowS, 1]] };
  const store = { get: () => saved, set: (v) => { saved = v; } };
  const off = new MissedCoins({ mode: "on", roots: false, verdicts: store, now: ck.now, log: quiet });
  assert.deepEqual([...off.kept.keys()].sort(), ["M1", "M2", "M4", "M6", "pool:A"], "TTL and non-definitive tags dropped");
  const on = new MissedCoins({ mode: "on", roots: true, verdicts: store, now: ck.now, log: quiet, extraGaps: () => [[T - 6000, T - 4000]] });
  assert.equal(on.done.has("pool:A"), false, "gate-off does not hold with the gate on");
  on.tick(); // the first turn checks against every gap known by then
  assert.equal(on.done.has("M1"), false, "created inside a gap known now: looked at again");
  assert.equal(on.done.has("M6"), false, "newest signature after a gap's start (less the window): no longer proves anything");
  assert.equal(on.done.get("M2"), "skipped:launched-while-up", "newest signature before every gap: still launched while up");
  assert.equal(on.done.get("M4"), "skipped:not-pump");
  on.flush();
  assert.deepEqual(saved.v.map((r) => r[0]).sort(), ["M2", "M4"], "the rewrite keeps only what still holds");
});

test("a SOL-root add whose coin insert failed after its trend_gate row is retried and added, not skipped as gate-decided", async () => {
  const R = key(307);
  const w = world({ trendGate: { mode: "on" }, cfg: { buyers: 1, sol: 0, backoffS: 1 }, rpc: { fetchCoin: async (mint, o, m) => m.upsertCoin({ mint, curve: "RC7", depth: 0, quoteMint: null, tracked: false, ...base }) } });
  w.ix.probeCreated = async () => ({ createdAt: T - 2000, createdSlot: 1 });
  w.ix.curveGaps().onGap((T - 3000) * 1000, (T - 100) * 1000);
  const real = w.m.upsertCoin.bind(w.m);
  let failOnce = true;
  w.m.upsertCoin = (c) => { if (failOnce && c.mint === R && c.tracked === true) { failOnce = false; throw new Error("SQLITE_BUSY"); } return real(c); };
  feed(w.ix, trade(R, key(1), { quote: null }));
  await w.ix.missed.tick();
  assert.equal(w.db.trendGateOutcome(R), "missed", "the row was written before the insert failed");
  assert.equal(w.m.get(R)?.tracked ?? false, false);
  w.ck.t += 2_000;
  await w.ix.missed.tick();
  assert.equal(w.m.get(R)?.tracked, true, "the retry goes on with the add");
  const snap = w.ix.snapshot().missedCoins;
  assert.deepEqual([snap.counts.added, snap.skippedWhy["gate-decided"] ?? 0], [1, 0]);
  w.db.close();
});

test("a spawn's WSOL side pool skipped as gate-off does not block the spawn's own curve trades", async () => {
  const POOL = key(308), K = key(309);
  const w = world({ cfg: { buyers: 1, sol: 0 }, rpc: { fetchCoin: async (mint, o, m) => spawnOf(mint, m), getSignaturesForAddress: async () => [] } });
  poolAccount(w, POOL, K, WSOL);
  w.ix.livePools = { snapshot: () => ({}), stop() {} };
  poolBuy(w, POOL, key(1));
  await w.ix.missed.tick();
  assert.equal(w.ix.snapshot().missedCoins.skippedWhy["gate-off"], 1);
  assert.equal(w.ix.missed.done.has(K), false, "the verdict is the pool's, not the coin's");
  feed(w.ix, trade(K, key(2)));
  assert.equal(w.ix.snapshot().missedCoins.queued, 1, "the spawn's curve trade is queued");
  w.ck.t += 1_000;
  await w.ix.missed.tick();
  assert.equal(w.m.get(K)?.tracked, true);
  w.db.close();
});

test("a busy coin's launch time: the probe pages further back on its own cap, and stops once past the earliest long outage", async () => {
  // pages of 1 000 signatures, each page 600 s older than the last; the coin's first signature is on page 9
  const page = (before) => { const n = before ? Number(before.slice(1)) + 1 : 0; const t0 = T - n * 600;
    return Array.from({ length: n === 8 ? 10 : 1000 }, (_, i) => ({ signature: `p${n}`, blockTime: t0 - i * 0.5, slot: 100 - n })); };
  const w = world({ rpc: { getSignaturesForAddress: async (a, o) => page(o?.before) } });
  let n = 0;
  assert.equal(await w.ix.probeCreated("C", { rpc: w.fakeRpc }), null, "the default four pages cannot reach it");
  const deep = await w.ix.probeCreated("C", { rpc: w.fakeRpc, maxPages: 60, onPage: () => n++ });
  assert.equal(n, 9); assert.ok(deep.createdAt <= T - 8 * 600 && !deep.olderThan);
  const cut = await w.ix.probeCreated("C", { rpc: w.fakeRpc, maxPages: 60, stopBefore: T - 2 * 600 });
  assert.ok(cut.olderThan && cut.createdAt < T - 2 * 600, "past the outage: older than it, no need to read further");
});
