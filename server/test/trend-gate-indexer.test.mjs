// The trending gate in the indexer: a plain SOL launch the indexer drops is watched; its curve trades are decoded and
// counted; a pass is recorded in trend_gate. In shadow mode nothing else changes; with mode "on" the launch is inserted
// into the tree with the trades the gate kept (priced, no SSE trade events for them), under an hourly cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BN, PublicKey, pumpIdl } from "../lib/sdk.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { Indexer } from "../lib/indexer.mjs";
import { inTrending } from "../lib/trend-gate.mjs";
import { payload, frame, key, CURVE } from "./helpers/chain.mjs";
import { PLATFORM, quiet } from "./helpers/tree.mjs";

const ZERO = new PublicKey(Buffer.alloc(32)), T = Math.floor(Date.now() / 1000) - 120;
const ROOT = key(120), CREATOR = key(121);
const createEv = (mint = ROOT) => payload(pumpIdl, "CreateEvent", {
  name: "Root Coin", symbol: "ROOT", uri: "", mint: new PublicKey(mint), bonding_curve: new PublicKey(key(122)), user: new PublicKey(CREATOR), creator: new PublicKey(CREATOR),
  timestamp: new BN(T), virtual_token_reserves: new BN("1073000000000000"), virtual_sol_reserves: new BN("30000000000"), real_token_reserves: new BN("793100000000000"),
  token_total_supply: new BN("1000000000000000"), quote_mint: ZERO, virtual_quote_reserves: new BN(0), depth: 0,
});
let vq = 30e9;
const buyEv = (user, sol, at = T + 30, mint = ROOT) => { vq += sol * 1e9; return payload(pumpIdl, "TradeEvent", {
  mint: new PublicKey(mint), user: new PublicKey(user), timestamp: new BN(at), is_buy: true, token_amount: new BN("1000000000"), sol_amount: new BN(Math.round(sol * 1e9)),
  quote_mint: ZERO, quote_amount: new BN(Math.round(sol * 1e9)), virtual_quote_reserves: new BN(vq), virtual_sol_reserves: new BN(vq), virtual_token_reserves: new BN("1000000000000000"),
  real_quote_reserves: new BN(vq - 30e9), real_sol_reserves: new BN(vq - 30e9), real_token_reserves: new BN("700000000000000"),
}); };

function world(trendGate) {
  const db = new Db(":memory:");
  const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
  m.load(); m.setGlobal({ maxCurveDepth: 2, initialRealTokenReserves: "793100000000000", createV2Enabled: true, whitelistedQuoteMints: [] }); m.setSolUsd(100);
  const events = [];
  const ix = new Indexer({ rpc: { snapshot: () => ({}) }, model: m, meta: null, hub: { emit: (n, x) => events.push([n, x]) }, log: quiet, opts: { backfill: false, trendGate } });
  return { db, m, ix, events };
}
const CFG = { minCounted: 3, minInflowSol: 1, uni: 1, conc: 1 };
let s = 1000;
const feed = (ix, ev, slot = (s += 10)) => ix.onLogs({ slot, signature: `sig${slot}`, err: null, logs: frame(CURVE, ev) });

test("trend gate in the indexer, shadow: a dropped SOL launch is watched, passes on real buyers, is recorded, and the tree is unchanged", () => {
  const w = world({ mode: "shadow", cfg: CFG });
  feed(w.ix, createEv(), 1000);
  assert.equal(w.m.coins.has(ROOT), false, "still dropped from the tree");
  assert.equal(w.ix.gate.has(ROOT), true);
  for (const u of [key(130), key(131), key(132)]) feed(w.ix, buyEv(u, 0.5));
  const rec = w.db.trendGateRecent(0);
  assert.deepEqual(rec.map((r) => [r.mint, r.outcome, r.symbol, r.why.counted]), [[ROOT, "shadow", "ROOT", 3]]);
  assert.ok(rec[0].mcapUsd > 0);
  assert.equal(w.m.coins.has(ROOT), false, "shadow changes nothing");
  assert.equal(w.ix.snapshot().trendGate.passed, 1);
  w.db.close();
});

test("trend gate in the indexer, on: the passing launch is inserted with its kept trades, priced, without live trade events; the hourly cap holds", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 1 });
  feed(w.ix, createEv(), 1000);
  for (const u of [key(140), key(141), key(142)]) feed(w.ix, buyEv(u, 0.5));
  const c = w.m.get(ROOT);
  assert.ok(c && c.tracked, "inserted and tracked");
  assert.equal(c.depth, 0);
  const rows = w.db.db.prepare("SELECT sig, price_usd, value_usd FROM trades WHERE mint = ? ORDER BY slot").all(ROOT);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.price_usd > 0 && r.value_usd > 0));
  assert.equal(w.events.filter(([n]) => n === "trade").length, 0, "kept trades are not sent as live prints");
  feed(w.ix, buyEv(key(143), 0.2));
  assert.equal(w.db.db.prepare("SELECT count(*) n FROM trades WHERE mint = ?").get(ROOT).n, 4, "later trades take the normal path");
  assert.equal(w.events.filter(([n]) => n === "trade").length, 1);
  // a second launch passes inside the same hour: over the cap of 1, recorded as capped and not inserted
  const R2 = key(150);
  feed(w.ix, createEv(R2), (s += 10));
  for (const u of [key(151), key(152), key(153)]) feed(w.ix, buyEv(u, 0.5, T + 30, R2));
  assert.equal(w.db.trendGateRecent(0).find((r) => r.mint === R2)?.outcome, "capped");
  assert.equal(w.m.coins.has(R2), false);
  w.db.close();
});

test("trend gate off: nothing is watched and nothing is recorded", () => {
  const w = world(null);
  feed(w.ix, createEv(), 1000);
  assert.equal(w.ix.gate, null);
  for (const u of [key(160), key(161), key(162)]) feed(w.ix, buyEv(u, 0.5));
  assert.equal(w.db.trendGateRecent(0).length, 0);
  w.db.close();
});

test("trend gate in the indexer: a launch already cached by a look-up (untracked) is still watched and promoted", () => {
  const w = world({ mode: "on", cfg: CFG });
  const R3 = key(170);
  feed(w.ix, createEv(R3), (s += 10));
  w.m.upsertCoin({ mint: R3, depth: 0, quoteMint: null, tracked: false, virtualTokenReserves: "1", virtualQuoteReserves: "1", realTokenReserves: "0", realQuoteReserves: "0", tokenTotalSupply: "1000000000000000" });
  for (const u of [key(171), key(172), key(173)]) feed(w.ix, buyEv(u, 0.5, T + 30, R3));
  assert.equal(w.db.trendGateRecent(0).find((r) => r.mint === R3)?.outcome, "promoted");
  assert.equal(w.m.get(R3)?.tracked, true);
  w.db.close();
});

test("trend gate in the indexer: a promoted coin is offered to the narrative tagger at once, at the head of its line", () => {
  const w = world({ mode: "on", cfg: CFG });
  const offers = [];
  w.m.coinRows.narr = { on: true, offer: (m, buyers, o) => offers.push([m, buyers, o?.hot === true]) };
  const R4 = key(180);
  feed(w.ix, createEv(R4), (s += 10));
  for (const u of [key(181), key(182), key(183)]) feed(w.ix, buyEv(u, 0.5, T + 30, R4));
  assert.deepEqual(offers, [[R4, 3, true]]);
  w.m.coinRows.narr = null;
  w.db.close();
});

test("trend gate in the indexer: TREND_GATE_PER_MIN holds a burst and lets it go when a minute has room; the New list is told of each promotion", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 400, holdS: 600, perMin: 1 }), told = [];
  w.m.newCoins = { record() {}, promoted: (mint) => told.push([mint, w.m.get(mint)?.tracked, w.m.priceOf(mint)?.priceUsd > 0]) };
  const A = key(180), B = key(181), C = key(182), users = [key(183), key(184), key(185)], outcome = (m) => w.db.trendGateRecent(0).find((r) => r.mint === m)?.outcome;
  for (const m of [A, B, C]) { feed(w.ix, createEv(m), (s += 10)); for (const u of users) feed(w.ix, buyEv(u, 0.5, T + 30, m)); }
  assert.deepEqual([outcome(A), outcome(B), outcome(C)], ["promoted", undefined, undefined]);
  assert.deepEqual([w.ix.gateHeld.size, w.ix.snapshot().trendGate.perMin], [2, 1]);
  w.ix.gateRelease(); assert.equal(w.ix.gateHeld.size, 2, "the minute is still full");
  w.ix.gatePromoted = w.ix.gatePromoted.map((t) => t - 61);
  w.ix.gateRelease(); assert.equal(w.ix.gateHeld.size, 1, "one place a minute");
  w.ix.gatePromoted = w.ix.gatePromoted.map((t) => t - 61);
  w.ix.gateRelease(); assert.deepEqual([outcome(B), outcome(C)], ["promoted", "promoted"]);
  assert.deepEqual(told.map(([m]) => m).sort(), [A, B, C].sort());
  assert.ok(told.every(([, tracked, priced]) => tracked && priced), "told after its kept trades are stored");
  // a fault in the list does not undo the promotion
  w.m.newCoins = { record() {}, promoted() { throw new Error("x"); } };
  w.ix.gatePromoted = [];
  const D = key(186); feed(w.ix, createEv(D), (s += 10)); for (const u of users) feed(w.ix, buyEv(u, 0.5, T + 30, D));
  assert.deepEqual([outcome(D), w.m.get(D)?.tracked], ["promoted", true]);
  w.db.close();
});

test("trend gate in the indexer: with no minute rule (the default) only the hour counts", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 3, holdS: 600 });
  const mints = [key(190), key(191), key(192), key(193)];
  for (const m of mints) { feed(w.ix, createEv(m), (s += 10)); for (const u of [key(194), key(195), key(196)]) feed(w.ix, buyEv(u, 0.5, T + 30, m)); }
  assert.deepEqual([w.ix.gatePromoted.length, w.ix.gateHeld.size, w.ix.gateReleaseMs], [3, 1, 15_000]);
  w.db.close();
});

const EARLY = { mode: "on", mcap: 4000, buyers: 2, perMin: 15, perHour: 300 };
test("early lane: a launch over the minimum with a few late buyers is let in provisional, Trending leaves it out, and its pass makes it a promoted coin", () => {
  const w = world({ mode: "on", cfg: { ...CFG, minCounted: 4 }, perHour: 400, holdS: 600, early: EARLY }), told = [], offered = [];
  w.m.newCoins = { record() {}, promoted: (mint) => told.push(mint) }; w.m.coinRows.narr = { offer: (m) => offered.push(m) };
  const A = key(200), u = [201, 202, 203, 204, 205].map(key); vq = 60e9; // $6k at $100 a SOL
  const outcome = () => w.db.trendGateRecent(0).find((r) => r.mint === A)?.outcome;
  feed(w.ix, createEv(A), 5000);
  feed(w.ix, buyEv(u[0], 0.5, T + 1, A), 5002); // in the launch's own slots: not a late buyer
  feed(w.ix, buyEv(CREATOR, 0.5, T + 20, A), 5050); feed(w.ix, buyEv(u[1], 0.5, T + 20, A), 5060);
  assert.equal(w.m.coins.has(A), false, "one late buyer");
  feed(w.ix, buyEv(u[2], 0.5, T + 21, A), 5070);
  const c = w.m.get(A), n = () => w.db.db.prepare("SELECT count(*) n FROM trades WHERE mint = ?").get(A).n;
  assert.deepEqual([c?.tracked, w.m.provisional.has(A), w.m.mapHidden(A), outcome(), n(), told, offered], [true, true, true, "early", 4, [A], []]);
  assert.equal(inTrending(w.m, c), false);
  feed(w.ix, buyEv(u[3], 0.5, T + 22, A), 5080);
  assert.deepEqual([n(), w.ix.gate.watched.get(A).counted, w.ix.gate.watched.get(A).trades.length], [5, 3, 0], "stored once, still counted by the gate");
  // a restart meanwhile knows it as provisional
  const m2 = new Model(w.db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet }); m2.load();
  assert.deepEqual([m2.provisional.has(A), m2.discoverOnly.has(A)], [true, true]);
  assert.deepEqual(w.db.trendGateIn(0, T + 1e6), [], "not a pass on the timeline");
  feed(w.ix, buyEv(u[4], 0.5, T + 23, A), 5090);
  assert.deepEqual([outcome(), w.m.provisional.size, w.m.discoverOnly.has(A), inTrending(w.m, c), told, offered, n()], ["promoted", 0, true, true, [A, A], [A], 6]);
  assert.equal(w.ix.gatePromoted.length, 0, "no place of the hour used");
  const e = w.ix.snapshot().trendGate.early; assert.deepEqual([e.mode, e.let, e.confirmed, e.provisional], ["on", 1, 1, 0]);
  w.db.close();
});

test("early lane: its own limits retry at the next trade, shadow only counts, off does nothing, a low cap is never let in", () => {
  const mints = [key(210), key(211)], users = [key(212), key(213), key(214)];
  const run = (early, v = 60e9) => { const w = world({ mode: "on", cfg: { ...CFG, minCounted: 9 }, perHour: 400, early }); vq = v;
    for (const m of mints) { feed(w.ix, createEv(m)); for (const u of users) feed(w.ix, buyEv(u, 0.1, T + 30, m)); } return w; };
  const a = run({ ...EARLY, perMin: 1 });
  assert.deepEqual(mints.map((m) => a.m.coins.has(m)), [true, false]); assert.equal(a.ix.earlyCounts.waited, 1);
  a.ix.earlyAt = [a.ix.earlyAt[0] - 61]; feed(a.ix, buyEv(key(215), 0.1, T + 31, mints[1]));
  assert.equal(a.m.coins.has(mints[1]), true);
  const s1 = run({ ...EARLY, mode: "shadow" }); assert.deepEqual([s1.m.coins.size, s1.ix.earlyCounts.let, s1.db.trendGateRecent(0).length], [0, 2, 0]);
  const off = run(null); assert.deepEqual([off.m.coins.size, off.ix.earlyMode, "early" in off.ix.snapshot().trendGate], [0, "off", false]);
  assert.equal(run(EARLY, 30e9).m.coins.size, 0, "$3k");
  for (const w of [a, s1, off]) w.db.close();
});

test("early lane: the stories and trending bodies are the same with a provisional coin trading as without it", async () => {
  const now = Math.floor(Date.now() / 1000), w = world(null), P = key(221), Q = key(222);
  const coin = (mint, name) => { w.m.upsertCoin({ mint, curve: key(name.length + 230), depth: 0, quoteMint: null, tracked: true, creator: key(name.length + 250 - 6), virtualTokenReserves: "1000000000000000", virtualQuoteReserves: "60000000000", realTokenReserves: "1", realQuoteReserves: "1", tokenTotalSupply: "1000000000000000", createdAt: now - 300 }); w.m.setMint({ mint, decimals: 6, name, symbol: name, uri: null, onchainAt: 1 }); };
  coin(Q, "Quokka");
  const trade = (mint, i) => w.m.recordTrade({ sig: `E${mint.slice(0, 4)}${i}`, mint, idx: 0, slot: i, time: now - 60 + i, isBuy: true, user: key(240 + i), baseAmount: "1000000", quoteAmount: "1", priceQuote: 1, priceUsd: 6e-6, valueUsd: 20 });
  for (let i = 0; i < 6; i++) trade(Q, i);
  const bodies = async () => { w.m.coinRows.snapNow(); const s = await w.m.coinRows.stories("5m"), t = await w.m.coinRows.trending("5m"); return JSON.stringify([s, t], (k, v) => (["asOf", "at", "generatedAt"].includes(k) ? undefined : v)); };
  const before = await bodies();
  w.m.provisional.add(P); coin(P, "Pangolin"); for (let i = 0; i < 6; i++) trade(P, i);
  const during = await bodies();
  assert.ok(before.includes(Q) && !during.includes(P));
  assert.equal(during, before);
  w.m.provisional.delete(P); assert.ok((await bodies()).includes(P), "once it passed it is there");
  w.db.close();
});

test("early lane, the review's cases: the pass gives the early build its trigger back, a confirmation sqlite refused is written again, the launcher's index leaves provisional coins out, a release lets a few go", () => {
  const w = world({ mode: "on", cfg: { ...CFG, minCounted: 3 }, perHour: 400, holdS: 600, early: EARLY }), A = key(160), u = [161, 162, 163].map(key); vq = 60e9;
  feed(w.ix, createEv(A)); feed(w.ix, buyEv(u[0], 0.5, T + 20, A)); feed(w.ix, buyEv(u[1], 0.5, T + 21, A));
  assert.equal(w.m.provisional.has(A), true);
  const spree = () => { const c = w.m.get(A); w.m.wakeups.deadWhy(c, Date.now()); return w.m.wakeups.creatorIdx.get(CREATOR)?.times.length ?? null; };
  assert.equal(spree(), 0, "not among its launcher's launches yet");
  w.m.coinRows.early.set(A, { at: T, users: null });
  const real = w.db.trendGateConfirm.bind(w.db); w.db.trendGateConfirm = () => { throw new Error("database is locked"); };
  feed(w.ix, buyEv(u[2], 0.5, T + 22, A));
  const outcome = () => w.db.trendGateRecent(0).find((r) => r.mint === A).outcome;
  assert.deepEqual([w.m.provisional.has(A), outcome(), w.ix.unconfirmed.size, w.m.coinRows.early.has(A)], [false, "early", 1, false]);
  w.db.trendGateConfirm = real; w.ix.confirmRetry();
  assert.deepEqual([outcome(), w.ix.unconfirmed.size], ["promoted", 0]);
  w.m.wakeups.facts.clear(); assert.equal(spree(), 1);
  w.db.close();
  const b = world({ mode: "on", cfg: CFG, perHour: 400, holdS: 600, perMin: 5 }); vq = 30e9;
  for (let i = 0; i < 12; i++) { const m = new PublicKey(Buffer.alloc(32, 60 + i)).toBase58(); feed(b.ix, createEv(m)); for (const x of u) feed(b.ix, buyEv(x, 0.5, T + 30, m)); }
  assert.equal(b.ix.gateHeld.size, 7);
  b.ix.gatePromoted = b.ix.gatePromoted.map((t) => t - 61); b.ix.gateRelease();
  assert.equal(b.ix.gateHeld.size, 4, "three a call, though five places are free");
  b.ix.gateRelease(); assert.equal(b.ix.gateHeld.size, 2);
  b.db.close();
});

// READ_ALL (lib/read-all.mjs) in the indexer: a dropped plain SOL launch gets its row at sight; at promotion shadow still
// asks the tracked read (wouldSave counted), on takes the stored words with no second read; off leaves the path as before.
test("read all in the indexer: shadow reads at sight and still asks at promotion; on adopts with no fetch; off asks as before", async () => {
  const { ReadAll } = await import("../lib/read-all.mjs");
  const { HostPacer } = await import("../lib/meta.mjs");
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  const URI = "https://m.example.com/m/root";
  const withUri = (mint) => payload(pumpIdl, "CreateEvent", {
    name: "Root Coin", symbol: "ROOT", uri: URI, mint: new PublicKey(mint), bonding_curve: new PublicKey(key(122)), user: new PublicKey(CREATOR), creator: new PublicKey(CREATOR),
    timestamp: new BN(T), virtual_token_reserves: new BN("1073000000000000"), virtual_sol_reserves: new BN("30000000000"), real_token_reserves: new BN("793100000000000"),
    token_total_supply: new BN("1000000000000000"), quote_mint: ZERO, virtual_quote_reserves: new BN(0), depth: 0,
  });
  const run = async (mode) => {
    const db = new Db(":memory:");
    const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
    m.load(); m.setGlobal({ maxCurveDepth: 2, initialRealTokenReserves: "793100000000000", createV2Enabled: true, whitelistedQuoteMints: [] }); m.setSolUsd(100);
    const asked = [], calls = [];
    const meta = { request: (u, o) => asked.push([u, o]), snapshot: () => ({}) };
    const pacer = new HostPacer({ fetchImpl: async (u) => { calls.push(u); return new Response(JSON.stringify({ description: "root words", image: "https://img.example.com/r.png" }), { status: 200 }); }, sleep: async () => {}, spacingMs: 0 });
    const readAll = mode === "off" ? null : new ReadAll({ db, model: m, meta, pacer, cfg: { mode }, log: quiet });
    m.readAll = readAll;
    const ix = new Indexer({ rpc: { snapshot: () => ({}) }, model: m, meta, hub: { emit: () => {} }, log: quiet, opts: { backfill: false, trendGate: { mode: "on", cfg: CFG }, readAll } });
    const mint = key(160 + ["off", "shadow", "on"].indexOf(mode));
    feed(ix, withUri(mint), (s += 10));
    await settle(); readAll?.flush();
    if (readAll) {
      const row = db.coinFileGet(mint);
      assert.equal(row.kind, "sol"); assert.equal(row.state, "ok"); assert.equal(row.description, "root words");
      assert.equal(m.meta.has(URI), false, "the untracked launch leaves model.meta alone"); assert.equal(m.mints.has(mint), false);
    } else assert.equal(db.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'coin_file'").get(), undefined, "off: no table, no row");
    const before = calls.length;
    for (const u of [key(170), key(171), key(172)]) feed(ix, buyEv(u, 0.5, T + 30, mint));
    assert.ok(m.get(mint)?.tracked, "promoted");
    const out = { asked, fetchesAtPromotion: calls.length - before, meta: m.meta.get(URI), snap: readAll?.snapshot() };
    db.close();
    return out;
  };
  const off = await run("off");
  assert.deepEqual(off.asked, [[URI, { front: true }]], "off: the bare request as before");
  const shadow = await run("shadow");
  assert.deepEqual(shadow.asked, [[URI, { front: true }]], "shadow: still asked at promotion");
  assert.equal(shadow.snap.wouldSave.n, 1); assert.equal(shadow.meta, undefined);
  const on = await run("on");
  assert.deepEqual(on.asked, [], "on: no tracked read asked");
  assert.equal(on.fetchesAtPromotion, 0);
  assert.equal(on.meta.ok, true); assert.equal(on.meta.description, "root words"); assert.equal(on.meta.image, "https://img.example.com/r.png");
});
