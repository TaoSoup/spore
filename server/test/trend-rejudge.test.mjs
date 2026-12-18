// TREND_REJUDGE (lib/trend-rejudge.mjs, lib/indexer.mjs #rejudgePass): a provisional coin past the gate's window and a
// launch the gate dropped are judged again on the gate's own bar over a rolling episode. The pure part first, then the
// indexer: shadow counts only, on confirms / promotes under the gate's caps, off changes nothing; peekIsBuy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TrendRejudge } from "../lib/trend-rejudge.mjs";
import { GATE_DEFAULTS, inTrending } from "../lib/trend-gate.mjs";
import { BN, PublicKey, pumpIdl } from "../lib/sdk.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { Indexer, peekIsBuy, TRADE_IS_BUY_OFFSET } from "../lib/indexer.mjs";
import { decodeEvent } from "../lib/decode.mjs";
import { payload, frame, key, CURVE } from "./helpers/chain.mjs";
import { PLATFORM, quiet } from "./helpers/tree.mjs";

// ---------------------------------------------------------------- the pure part (the live defaults: 12 buyers, 3 SOL, 600 s)
const T0 = 1_795_000_000, SOL = 1e9, H = 3600;
const launch = (mint = "M", creator = "CR", t = T0) => ({ mint, creator, timestamp: t, symbol: "SYM", name: "Sym" });
const tr = (user, sol, { buy = true, t = T0 + H, mint = "M" } = {}) => ({ mint, user, isBuy: buy, quoteAmount: String(Math.round(sol * SOL)), timestamp: t, virtualQuoteReserves: "40000000000", virtualTokenReserves: "1000000000000000" });
const make = (o = {}) => { const passed = []; const r = new TrendRejudge({ mode: "shadow", cfg: {}, onPass: (c, why, L) => passed.push({ c, why, L }), now: () => (T0 + H) * 1000, ...o }); return { r, passed }; };
let sl = 1000;
const feed = (r, e, o) => r.trade(e, `sig${++sl}`, sl, 0, o);
/** `n` distinct wallets buying `base + i * step` SOL each, `gap` s apart from `t`. */
const burst = (r, n, base, { step = 0.01, t = T0 + H, gap = 5, mint = "M", tag = "W" } = {}) => { for (let i = 0; i < n; i++) feed(r, tr(`${tag}${i}`, base + i * step, { t: t + i * gap, mint })); };

test("rejudge: a quiet launch with 12 counted buyers and 3 SOL an hour later passes; 11 buyers or under 3 SOL does not", () => {
  const a = make(); a.r.remember(launch(), 50);
  feed(a.r, tr("X", 0.2, { buy: false }));
  assert.equal(a.r.open("M"), false, "a sell opens no episode");
  burst(a.r, 12, 0.25);
  assert.equal(a.passed.length, 1);
  const { c, why, L } = a.passed[0];
  assert.deepEqual([why.counted, why.rejudge, why.path, c.path, L.create.mint, L.slot, c.launchT], [12, true, "dropped", "dropped", "M", 50, T0]);
  assert.ok(why.inflowSol >= 3);
  assert.equal(a.r.open("M"), false); burst(a.r, 12, 0.25, { tag: "V", t: T0 + H + 100 });
  assert.equal(a.passed.length, 1, "once passed, no second episode");
  const b = make(); b.r.remember(launch(), 50); burst(b.r, 11, 0.3);
  assert.equal(b.passed.length, 0, "11 counted buyers");
  const s = make(); s.r.remember(launch(), 50); burst(s.r, 12, 0.18);
  assert.equal(s.passed.length, 0, "2.82 SOL");
  assert.equal(s.r.gate.cfg.minCounted, GATE_DEFAULTS.minCounted);
  const u = make(); burst(u.r, 12, 0.25);
  assert.deepEqual([u.passed.length, u.r.open("M")], [0, false], "a launch never remembered is not judged");
});

test("rejudge: the gate's filters hold: one wallet, the creator, flippers and uniform sizes do not pass", () => {
  const one = make(); one.r.remember(launch(), 50);
  for (let i = 0; i < 12; i++) feed(one.r, tr("SAME", 0.3 + i * 0.01, { t: T0 + H + i }));
  assert.equal(one.passed.length, 0, "one wallet");
  const cr = make(); cr.r.remember(launch("M", "W0"), 50); burst(cr.r, 12, 0.3);
  assert.deepEqual([cr.passed.length, cr.r.gate.watched.get("M").counted], [0, 11], "the creator is not counted");
  const fl = make(); fl.r.remember(launch(), 50); burst(fl.r, 12, 0.3, { gap: 1 });
  // (it passed at the 12th; a fresh launch where 2 flip first:)
  const f2 = make(); f2.r.remember(launch(), 50);
  for (const w of ["F1", "F2"]) { feed(f2.r, tr(w, 1, { t: T0 + H })); feed(f2.r, tr(w, 0.95, { buy: false, t: T0 + H + 10 })); }
  burst(f2.r, 10, 0.3, { t: T0 + H + 20, gap: 1 });
  assert.equal(f2.passed.length, 0, "flippers are not counted");
  const un = make(); un.r.remember(launch(), 50);
  for (let i = 0; i < 14; i++) feed(un.r, tr(`U${i}`, 0.3, { t: T0 + H + i }));
  assert.equal(un.passed.length, 0, "every buy the same size");
  assert.ok(un.r.gate.demoteOf(un.r.gate.watched.get("M")).fails.includes("size uniformity"));
  assert.equal(fl.passed.length, 1);
});

test("rejudge: buyers spread over 30 minutes never pass; an idle gap starts a new episode that can", () => {
  const sp = make(); sp.r.remember(launch(), 50);
  burst(sp.r, 18, 0.3, { gap: 100 }); // 100 s apart: at most 7 in one 600 s episode
  assert.equal(sp.passed.length, 0);
  const id = make(); id.r.remember(launch(), 50);
  burst(id.r, 12, 0.3, { gap: 150 }); // every gap past idleS: one buyer an episode
  assert.deepEqual([id.passed.length, id.r.c.episodes, id.r.c.ended], [0, 12, 11]);
  const rs = make(); rs.r.remember(launch(), 50);
  feed(rs.r, tr("FIRST", 0.5, { t: T0 + H }));
  burst(rs.r, 12, 0.25, { t: T0 + H + 300, tag: "B" }); // 5 minutes quiet, then a burst
  assert.equal(rs.passed.length, 1);
  assert.deepEqual([rs.passed[0].c.t, rs.r.c.episodes, rs.r.c.ended], [T0 + H + 300, 2, 1]);
  rs.r.sweep(T0 + H + 2000); assert.equal(rs.r.gate.watched.size, 0);
});

test("rejudge: the launch map is a bounded LRU, the episodes are capped, both counted", () => {
  const { r } = make({ mints: 3, episodes: 2 });
  for (const m of ["A", "B", "C"]) r.remember(launch(m), 1);
  feed(r, tr("W", 0.3, { mint: "A" })); // A used: newest
  r.remember(launch("D"), 1);
  assert.deepEqual([[...r.launches.keys()], r.c.dropped, r.knows("B")], [["C", "A", "D"], 1, false]);
  feed(r, tr("W", 0.3, { mint: "C" })); feed(r, tr("W", 0.3, { mint: "D" }));
  assert.deepEqual([r.gate.watched.size, r.gate.stats.dropped, r.open("A")], [2, 1, false], "the third episode pushed the oldest out");
  const s = r.snapshot();
  assert.deepEqual([s.mapSize, s.mapCap, s.dropped, s.episodesOpen, s.episodesPushedOut], [3, 3, 1, 2, 1]);
  // the remembered CreateEvent is a copy (flat strings), the trades kept over every episode are capped
  const ev = launch("Z"); r.remember(ev, 1); assert.notEqual(r.launches.get("Z").create, ev); assert.deepEqual(r.launches.get("Z").create, ev);
  const k = make({ maxKept: 5 }); k.r.remember(launch("K1"), 1); k.r.remember(launch("K2"), 1);
  for (let i = 0; i < 3; i++) feed(k.r, tr(`A${i}`, 0.3 + i * 0.01, { mint: "K1", t: T0 + H + i }));
  for (let i = 0; i < 4; i++) feed(k.r, tr(`B${i}`, 0.3 + i * 0.01, { mint: "K2", t: T0 + H + i }));
  assert.deepEqual([k.r.kept, k.r.c.keptFull, k.r.gate.watched.get("K2").trades.length, k.r.gate.watched.get("K2").nBuys], [5, 1, 2, 4], "past the budget an episode counts on, keeping nothing more");
  k.r.sweep(T0 + H + 10); assert.equal(k.r.snapshot().tradesKept, 5);
  k.r.sweep(T0 + H + 1000); assert.deepEqual([k.r.kept, k.r.gate.watched.size], [0, 0]);
});

test("rejudge: a provisional coin is judged with no launch remembered, its trades not kept; entered() fills health", () => {
  const { r, passed } = make();
  for (let i = 0; i < 12; i++) feed(r, tr(`P${i}`, 0.25 + i * 0.01, { t: T0 + H + i, mint: "P" }), { provisional: true, creator: "CR", symbol: "PRV", name: "Prov", createdAt: T0 });
  assert.equal(passed.length, 1);
  assert.deepEqual([passed[0].c.path, passed[0].c.trades.length, passed[0].L, passed[0].c.launchT], ["provisional", 0, null, T0]);
  r.entered({ mint: "P", name: "Prov", ageS: 3611, buyers: 12, inflowSol: 3.66, mcapUsd: 4000, path: "provisional", top: true });
  r.entered({ mint: "Q", name: "Q", ageS: 7200, buyers: 13, inflowSol: 4, mcapUsd: 9000, path: "dropped", top: false });
  r.slice(12); r.slice(70);
  const s = r.snapshot();
  assert.deepEqual([s.would, s.byPath, s.top, s.ageAtEntry.p50, s.ageAtEntry.p90, s.examples.map((x) => x.mint), s.longestSliceMs, s.slicesOver50], [2, { provisional: 1, dropped: 1 }, 1, 7200, 7200, ["Q", "P"], 70, 1]);
});

// ---------------------------------------------------------------- peekIsBuy
test("peekIsBuy reads the decoded isBuy in place, on the captured fixture and on built buys and sells", () => {
  const fx = JSON.parse(readFileSync(new URL("./fixtures/events.json", import.meta.url), "utf8"));
  for (const f of fx.events.TradeEvent) {
    const b = Buffer.from(f.data, "base64");
    assert.equal(peekIsBuy(b), decodeEvent("TradeEvent", b).isBuy);
    const s = Buffer.from(b); s[TRADE_IS_BUY_OFFSET] = 0; // the same bytes as a sell
    assert.deepEqual([peekIsBuy(s), decodeEvent("TradeEvent", s).isBuy], [false, false]);
  }
  for (const buy of [true, false]) { const b = tradeEv(key(9), 0.5, { buy }); assert.deepEqual([peekIsBuy(b), decodeEvent("TradeEvent", b).isBuy], [buy, buy]); }
  assert.equal(peekIsBuy(Buffer.alloc(10)), false);
});

// ---------------------------------------------------------------- in the indexer
const ZERO = new PublicKey(Buffer.alloc(32)), T = Math.floor(Date.now() / 1000) - 2 * H, CREATOR = key(121);
const createEv = (mint) => payload(pumpIdl, "CreateEvent", {
  name: "Quiet Coin", symbol: "QUIET", uri: "", mint: new PublicKey(mint), bonding_curve: new PublicKey(key(122)), user: new PublicKey(CREATOR), creator: new PublicKey(CREATOR),
  timestamp: new BN(T), virtual_token_reserves: new BN("1073000000000000"), virtual_sol_reserves: new BN("30000000000"), real_token_reserves: new BN("793100000000000"),
  token_total_supply: new BN("1000000000000000"), quote_mint: ZERO, virtual_quote_reserves: new BN(0), depth: 0,
});
let vq = 60e9;
function tradeEv(user, sol, { buy = true, at = T + 30, mint = key(9) } = {}) {
  vq += (buy ? 1 : -1) * sol * 1e9;
  return payload(pumpIdl, "TradeEvent", {
    mint: new PublicKey(mint), user: new PublicKey(user), timestamp: new BN(at), is_buy: buy, token_amount: new BN("1000000000"), sol_amount: new BN(Math.round(sol * 1e9)),
    quote_mint: ZERO, quote_amount: new BN(Math.round(sol * 1e9)), virtual_quote_reserves: new BN(vq), virtual_sol_reserves: new BN(vq), virtual_token_reserves: new BN("1000000000000000"),
    real_quote_reserves: new BN(vq - 30e9), real_sol_reserves: new BN(vq - 30e9), real_token_reserves: new BN("700000000000000"),
  });
}
const CFG = { minCounted: 3, minInflowSol: 1, uni: 1, conc: 1 };
function world(trendGate) {
  const db = new Db(":memory:");
  const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
  m.load(); m.setGlobal({ maxCurveDepth: 2, initialRealTokenReserves: "793100000000000", createV2Enabled: true, whitelistedQuoteMints: [] }); m.setSolUsd(100);
  const told = [];
  m.newCoins = { record() {}, promoted: (x) => told.push(x) };
  const ix = new Indexer({ rpc: { snapshot: () => ({}) }, model: m, meta: null, hub: { emit() {} }, log: quiet, opts: { backfill: false, trendGate } });
  return { db, m, ix, told, rows: (mint) => db.db.prepare("SELECT count(*) n FROM trades WHERE mint = ?").get(mint).n, outcome: (mint) => db.trendGateRecent(0).find((r) => r.mint === mint)?.outcome ?? null };
}
let s = 10_000;
const send = (ix, ev, slot = (s += 10)) => ix.onLogs({ slot, signature: `sig${slot}`, err: null, logs: frame(CURVE, ev) });
/** A dropped launch: created, one buyer in its window, swept by the gate (remembered by TREND_REJUDGE). */
const dropped = (w, mint) => { send(w.ix, createEv(mint)); send(w.ix, tradeEv(key(99), 0.2, { mint })); w.ix.gate.sweep(T + 700); };
const late = (w, mint, users, at = T + H) => users.forEach((u, i) => send(w.ix, tradeEv(u, 0.4 + i * 0.05, { at: at + i, mint })));

test("rejudge in the indexer, shadow: a dropped launch's late burst is counted with an example; nothing else changes; a sell with no episode is not decoded", () => {
  const w = world({ mode: "on", cfg: CFG, rejudge: { mode: "shadow" } }), A = key(140);
  dropped(w, A);
  assert.deepEqual([w.ix.gate.has(A), w.ix.rejudge.knows(A), w.m.coins.has(A)], [false, true, false]);
  send(w.ix, tradeEv(key(98), 0.1, { mint: A, buy: false, at: T + H - 100 }));
  assert.deepEqual([w.ix.rejudge.c.decoded, w.ix.rejudge.open(A)], [0, false], "a sell with no episode: not decoded");
  late(w, A, [key(141), key(142), key(143)]);
  const h = w.ix.snapshot().trendRejudge;
  assert.deepEqual([h.mode, h.would, h.let, h.byPath.dropped, h.decoded, h.mapSize], ["shadow", 1, 0, 1, 3, 1]);
  assert.deepEqual([h.examples[0].mint, h.examples[0].name, h.examples[0].buyers, h.examples[0].path], [A, "Quiet Coin", 3, "dropped"]);
  assert.ok(h.examples[0].ageS >= H && h.examples[0].mcapUsd > 0 && h.examples[0].inflowSol > 1);
  assert.ok(h.longestSliceMs >= 0 && h.slicesOver50 === 0 && h.slices > 0);
  assert.deepEqual([w.m.coins.has(A), w.outcome(A), w.told], [false, null, []], "shadow: the model and trend_gate untouched");
  w.db.close();
});

test("rejudge in the indexer, on: a dropped launch's burst promotes it Discover-only with the episode's trades, into Trending, not told to New", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 10, rejudge: { mode: "on" } }), A = key(150);
  dropped(w, A);
  late(w, A, [key(151), key(152), key(153)]);
  const c = w.m.get(A);
  assert.deepEqual([!!c?.tracked, c?.createdAt, w.m.discoverOnly.has(A), w.m.mapHidden(A), inTrending(w.m, c), w.outcome(A), w.rows(A), w.told], [true, T, true, true, true, "promoted", 3, []]);
  const h = w.ix.snapshot().trendRejudge; assert.deepEqual([h.would, h.let], [1, 1]);
  assert.equal(w.ix.gatePromoted.length, 1, "a place of the hour used");
  send(w.ix, tradeEv(key(154), 0.3, { mint: A, at: T + H + 30 }));
  assert.equal(w.rows(A), 4, "later trades take the normal path");
  // a restart keeps it Discover-only
  const m2 = new Model(w.db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet }); m2.load();
  assert.equal(m2.discoverOnly.has(A), true);
  w.db.close();
});

test("rejudge in the indexer, on: the hourly cap and the hold apply; a capped launch's later pass redoes its row as promoted", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 1, rejudge: { mode: "on" } }), A = key(160), B = key(161), C = key(162);
  send(w.ix, createEv(A)); late(w, A, [key(163), key(164), key(165)], T + 20); // A passes in its window: the hour's one place
  send(w.ix, createEv(B)); late(w, B, [key(166), key(167), key(168)], T + 20); // B passes too: capped, remembered
  assert.deepEqual([w.outcome(A), w.outcome(B), w.ix.rejudge.knows(B)], ["promoted", "capped", true]);
  dropped(w, C);
  late(w, C, [key(170), key(171), key(172)]); // C bursts late: the hour is full, capped
  assert.deepEqual([w.m.coins.has(C), w.outcome(C), w.ix.rejudge.c.capped], [false, "capped", 1]);
  w.ix.gatePromoted = []; // the hour frees
  late(w, B, [key(173), key(174), key(175)]);
  const b = w.m.get(B);
  assert.deepEqual([!!b?.tracked, w.outcome(B), w.m.discoverOnly.has(B)], [true, "promoted", true], "the capped row became promoted");
  const m2 = new Model(w.db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet }); m2.load();
  assert.equal(m2.discoverOnly.has(B), true, "Discover-only after a restart");
  // with a hold, a late pass over the cap waits in the hold, its trades kept there
  const h = world({ mode: "on", cfg: CFG, perHour: 1, holdS: 600, rejudge: { mode: "on" } }), D = key(180), E = key(181);
  send(h.ix, createEv(D)); late(h, D, [key(182), key(183), key(184)], T + 20);
  dropped(h, E); late(h, E, [key(185), key(186), key(187)]);
  assert.deepEqual([h.ix.gateHeld.has(E), h.m.coins.has(E)], [true, false]);
  send(h.ix, tradeEv(key(188), 0.3, { mint: E, at: T + H + 20 }));
  assert.equal(h.ix.gateHeld.get(E).c.trades.length, 4, "a held pass keeps its trades (not judged twice)");
  h.ix.gatePromoted = []; h.ix.gateRelease();
  assert.deepEqual([!!h.m.get(E)?.tracked, h.outcome(E), h.rows(E), h.ix.rejudge.c.let], [true, "promoted", 4, 1]);
  w.db.close(); h.db.close();
});

const EARLY = { mode: "on", mcap: 4000, buyers: 2, perMin: 15, perHour: 300 };
/** A launch let in early (provisional) that never passes inside the gate's window. */
const provisional = (w, mint) => {
  send(w.ix, createEv(mint), 50_000);
  for (const [i, u] of [key(201), key(202), key(203)].entries()) send(w.ix, tradeEv(u, 0.5 + i * 0.1, { at: T + 20 + i, mint }), 50_100 + i * 10);
  w.ix.gate.sweep(T + 700);
};
test("rejudge in the indexer: a provisional coin's late burst confirms it (on) or is counted (shadow); not remembered as dropped", () => {
  for (const mode of ["on", "shadow"]) {
    const w = world({ mode: "on", cfg: { ...CFG, minCounted: 5 }, perHour: 10, early: EARLY, rejudge: { mode } }), P = key(200 + (mode === "on" ? 0 : 50));
    provisional(w, P);
    assert.deepEqual([w.m.provisional.has(P), w.ix.gate.has(P), w.ix.rejudge.knows(P), w.outcome(P)], [true, false, false, "early"]);
    const before = w.rows(P);
    late(w, P, [key(211), key(212), key(213), key(214), key(215)]);
    assert.equal(w.rows(P), before + 5, "stored as ever, once");
    const h = w.ix.snapshot().trendRejudge;
    assert.deepEqual([h.would, h.byPath.provisional], [1, 1]);
    if (mode === "on") {
      assert.deepEqual([w.m.provisional.has(P), w.outcome(P), inTrending(w.m, w.m.get(P)), h.let, w.ix.gatePromoted.length], [false, "promoted", true, 1, 0]);
    } else {
      assert.deepEqual([w.m.provisional.has(P), w.outcome(P), inTrending(w.m, w.m.get(P)), h.let], [true, "early", false, 0]);
    }
    w.db.close();
  }
});

test("rejudge off (the default), or TREND_GATE not on: nothing is built and a dropped launch's burst does nothing", () => {
  const w = world({ mode: "on", cfg: CFG }), A = key(220);
  assert.equal(w.ix.rejudge, null);
  dropped(w, A); late(w, A, [key(221), key(222), key(223)]);
  assert.deepEqual([w.m.coins.has(A), w.outcome(A), w.ix.snapshot().trendRejudge], [false, null, null]);
  const g = world({ mode: "shadow", cfg: CFG, rejudge: { mode: "on" } });
  assert.equal(g.ix.rejudge, null, "needs TREND_GATE=on");
  w.db.close(); g.db.close();
});

// ---------------------------------------------------------------- review fixes
import { TrendGate } from "../lib/trend-gate.mjs";
import * as wk from "../lib/wakeups.mjs";
import * as ixm from "../lib/indexer.mjs";

test("the indexer's dev-dump constants are the wakeups' own", () => { assert.deepEqual([ixm.DEAD_SOLD, ixm.DEAD_SOLD_S], [wk.DEAD_SOLD, wk.DEAD_SOLD_S]); });

test("rejudge: its spray memory is its own: the live gate's is read, never written; a coin judged again is no new coin", () => {
  const live = new TrendGate({ cfg: {} });
  const { r, passed } = make({ liveSpray: live.firstBuys });
  r.remember(launch("M"), 1);
  // one wallet buys the same old coin in 25 episodes (idle gaps): recorded once
  for (let i = 0; i < 25; i++) feed(r, tr("BOT", 0.3, { t: T0 + H + i * 200 }));
  assert.deepEqual([live.firstBuys.size, r.spray.get("BOT").length, r.c.episodes], [0, 1, 25], "the live gate's memory untouched");
  // the live gate judges a young launch exactly as without the rejudge
  live.create(launch("Y", "CR", T0 + 2 * H), 5);
  for (let i = 0; i < 12; i++) live.trade(tr(i === 0 ? "BOT" : `Y${i}`, 0.3 + i * 0.01, { mint: "Y", t: T0 + 2 * H + 10 + i }), `y${i}`, 100 + i, 0);
  assert.equal(live.stats.passed, 1);
  // a wallet the live gate saw first-buy 20 coins in the hour is spray here too
  live.firstBuys.set("SPR", Array.from({ length: 20 }, (_, i) => T0 + 3 * H - 1000 + i));
  r.remember(launch("N"), 1);
  feed(r, tr("SPR", 0.5, { mint: "N", t: T0 + 3 * H }));
  burst(r, 11, 0.3, { mint: "N", t: T0 + 3 * H + 1 });
  assert.deepEqual([passed.length, r.gate.watched.get("N").counted], [0, 11], "the spray wallet is not counted");
  assert.equal(live.firstBuys.get("SPR").length, 20);
  r.sweep(T0 + 10 * H); assert.equal(r.spray.size, 0, "trimmed by its own sweep");
});

test("rejudge: an episode past its maxTrades keeps counting (600 trades of noise, then 12 buyers pass)", () => {
  const { r, passed } = make({ cfg: { tpw: 1e9, two: 1, uni: 1, conc: 1 } });
  r.remember(launch(), 1);
  for (let i = 0; i < 600; i++) feed(r, tr(`N${Math.floor(i / 2) % 60}`, 0.01, { buy: i % 2 === 0, t: T0 + H + Math.floor(i / 2) }));
  const c = r.gate.watched.get("M");
  assert.deepEqual([c.trades.length, c.keptCut, r.c.tradesFull], [500, true, 1]);
  burst(r, 12, 0.3, { t: T0 + H + 320, gap: 2 });
  assert.equal(passed.length, 1, "counted past the kept trades");
});

test("rejudge: episodes overlap: a burst across a window's end on a coin with a steady bot passes", () => {
  const { r, passed } = make();
  r.remember(launch(), 1);
  const E0 = T0 + H, ev = [];
  for (let i = 0; i < 60; i++) ev.push(tr("BOT", 0.03 + (i % 7) * 0.013, { buy: i % 2 === 0, t: E0 + i * 60 }));
  for (let i = 0; i < 12; i++) ev.push(tr(`B${i}`, 0.3 + i * 0.01, { t: E0 + 480 + i * 20 + 1 }));
  ev.sort((a, b) => a.timestamp - b.timestamp);
  for (const e of ev) { feed(r, e); if (passed.length) break; }
  assert.equal(passed.length, 1);
  assert.ok(passed[0].c.t >= E0 + 300 && passed[0].c.t < E0 + 600 && passed[0].why.counted >= 12 && r.c.overlapped >= 1);
});

/** A launch whose creator bought and (`dump`) sold 95% back in its window, swept by the gate. */
const devLaunch = (w, mint, dump) => {
  send(w.ix, createEv(mint));
  send(w.ix, tradeEv(CREATOR, 1, { mint, at: T + 5 }));
  if (dump) send(w.ix, payload(pumpIdl, "TradeEvent", { ...devSell(mint) }));
  w.ix.gate.sweep(T + 700);
};
const devSell = (mint) => ({ mint: new PublicKey(mint), user: new PublicKey(CREATOR), timestamp: new BN(T + 60), is_buy: false, token_amount: new BN("950000000"), sol_amount: new BN(9e8),
  quote_mint: ZERO, quote_amount: new BN(9e8), virtual_quote_reserves: new BN(60e9), virtual_sol_reserves: new BN(60e9), virtual_token_reserves: new BN("1000000000000000"),
  real_quote_reserves: new BN(30e9), real_sol_reserves: new BN(30e9), real_token_reserves: new BN("700000000000000") });
test("rejudge in the indexer, on: a launch whose dev sold at launch is let in by a late burst like any (owner, Dec 18); both launch flows are recorded as facts", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 10, rejudge: { mode: "on" } }), A = key(230), B = key(231);
  devLaunch(w, A, true);
  assert.deepEqual(w.ix.rejudge.launches.get(A).flow, { bought: 1e9, sold: 9.5e8, complete: true });
  late(w, A, [key(232), key(233), key(234)]);
  assert.deepEqual([!!w.m.get(A)?.tracked, w.db.launchFlowGet(A)?.bought, w.db.launchFlowGet(A)?.sold, "devSold" in w.ix.rejudge.c], [true, 1e9, 9.5e8, false]);
  devLaunch(w, B, false);
  late(w, B, [key(235), key(236), key(237)]);
  assert.deepEqual([!!w.m.get(B)?.tracked, w.db.launchFlowGet(B)?.bought, w.db.launchFlowGet(B)?.sold], [true, 1e9, 0]);
  assert.equal(w.m.wakeups?.deadWhy, undefined, "no creator check is left");
  w.db.close();
});

test("rejudge in the indexer, shadow: the live gate's spray memory and its health counters are untouched", () => {
  const w = world({ mode: "on", cfg: CFG, rejudge: { mode: "shadow" } }), A = key(240);
  dropped(w, A);
  const before = JSON.stringify([...w.ix.gate.firstBuys]);
  late(w, A, [key(241), key(242), key(243)]);
  assert.equal(w.ix.rejudge.c.would, 1);
  assert.equal(JSON.stringify([...w.ix.gate.firstBuys]), before);
  const g = w.ix.snapshot().trendGate;
  assert.deepEqual([g.decided.promoted, g.decided.capped, g.decided.held], [0, 0, 0]);
  const h = w.ix.snapshot().trendRejudge;
  assert.ok(h.slices > 0 && h.callLongestMs >= h.longestSliceMs);
  // a passed coin's later buys are not decoded
  const d = h.decoded; late(w, A, [key(244)], T + H + 50);
  assert.equal(w.ix.snapshot().trendRejudge.decoded, d);
  w.db.close();
});
