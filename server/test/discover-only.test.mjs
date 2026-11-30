// Discover-only coins (lib/model.mjs DISCOVER_ONLY, lib/indexer.mjs #promote): a plain SOL launch the trending gate promotes
// is in everything Discover reads (the coin endpoints, /api/trending, /api/stories) and left out of the map's surfaces (the
// map bodies, since= deltas, the heat sidecar, /api/map/family, `mapdelta` and the SSE "coin" event) until a tracked coin
// is quoted in it; then it is drawn like any parent. The flag is the trend_gate row, so it survives a model reload.
// The hourly cap (TREND_GATE_PER_HOUR) with the holding queue (TREND_GATE_HOLD_S): passes over the cap wait, the most
// counted buyers go first as room frees, their trades are kept while they wait, and one waiting too long is recorded capped.
// A pass whose coin joined the tree another way (a child launched in it) is recorded "tree": no slot, no flag, trades kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BN, PublicKey, pumpIdl } from "../lib/sdk.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { Indexer } from "../lib/indexer.mjs";
import { createApp } from "../lib/api.mjs";
import { EventHub } from "../lib/events.mjs";
import { ImageCache } from "../lib/meta.mjs";
import { payload, frame, key, CURVE } from "./helpers/chain.mjs";
import { PLATFORM, quiet } from "./helpers/tree.mjs";

const ZERO = new PublicKey(Buffer.alloc(32)), T = Math.floor(Date.now() / 1000) - 120;
const CREATOR = key(201);
const createEv = (mint, symbol = "GATE") => payload(pumpIdl, "CreateEvent", {
  name: `${symbol} Coin`, symbol, uri: "", mint: new PublicKey(mint), bonding_curve: new PublicKey(key(202 + (mint.charCodeAt(0) % 40))), user: new PublicKey(CREATOR), creator: new PublicKey(CREATOR),
  timestamp: new BN(T), virtual_token_reserves: new BN("1073000000000000"), virtual_sol_reserves: new BN("30000000000"), real_token_reserves: new BN("793100000000000"),
  token_total_supply: new BN("1000000000000000"), quote_mint: ZERO, virtual_quote_reserves: new BN(0), depth: 0,
});
let vq = 30e9;
const buyEv = (mint, user, sol, at = T + 30) => { vq += sol * 1e9; return payload(pumpIdl, "TradeEvent", {
  mint: new PublicKey(mint), user: new PublicKey(user), timestamp: new BN(at), is_buy: true, token_amount: new BN("1000000000"), sol_amount: new BN(Math.round(sol * 1e9)),
  quote_mint: ZERO, quote_amount: new BN(Math.round(sol * 1e9)), virtual_quote_reserves: new BN(vq), virtual_sol_reserves: new BN(vq), virtual_token_reserves: new BN("1000000000000000"),
  real_quote_reserves: new BN(vq - 30e9), real_sol_reserves: new BN(vq - 30e9), real_token_reserves: new BN("700000000000000"),
}); };

const GLOBAL = { maxCurveDepth: 2, initialRealTokenReserves: "793100000000000", createV2Enabled: true, whitelistedQuoteMints: [] };
function modelOf(db, now = Date.now) {
  const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", now, log: quiet });
  m.load(); m.setGlobal(GLOBAL); m.setSolUsd(100);
  return m;
}
function world(trendGate) {
  const db = new Db(":memory:");
  const m = modelOf(db);
  const events = [];
  const ix = new Indexer({ rpc: { snapshot: () => ({}) }, model: m, meta: null, hub: { emit: (n, x) => events.push([n, x]) }, log: quiet, opts: { backfill: false, trendGate } });
  return { db, m, ix, events };
}
const CFG = { minCounted: 3, minInflowSol: 1, uni: 1, conc: 1 };
let s = 5000, u = 300;
const feed = (ix, ev, slot = (s += 10)) => ix.onLogs({ slot, signature: `sig${slot}`, err: null, logs: frame(CURVE, ev) });
/** A launch passing the gate: `n` buyers of `sol` each (the pass comes once `n` reach 1 SOL capped inflow with 3 counted). */
const pass = (ix, mint, n = 3, sol = 0.5, symbol = "GATE") => { feed(ix, createEv(mint, symbol)); for (let i = 0; i < n; i++) feed(ix, buyEv(mint, key(u++), sol)); };

async function serve(model) {
  const dir = mkdtempSync(join(tmpdir(), "spore-donly-"));
  const hub = new EventHub({ heartbeatMs: 1000 });
  const app = createApp({ model, indexer: { fetchCoin: async () => null, snapshot: () => ({ phase: "test" }) }, rpc: { call: async () => { throw new Error("no chain"); } }, hub, images: new ImageCache(dir), meta: null,
    platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], distDir: null, origins: [], log: quiet });
  const server = await new Promise((r) => { const sv = app.listen(0, "127.0.0.1", () => r(sv)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    get: async (p) => { const r = await fetch(url + p); const text = await r.text(); let body = null; try { body = JSON.parse(text); } catch {} return { status: r.status, body, text }; },
    close: () => { hub.close(); server.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}
const mapMints = (body) => { const out = []; const walk = (n) => { out.push(n.coin.mint); n.children.forEach(walk); }; body.roots.forEach(walk); return out; };

test("a promoted coin is Discover-only: in the coin endpoints, trending and stories; out of the map bodies, heat, family, mapdelta and the SSE coin event", async () => {
  const w = world({ mode: "on", cfg: CFG });
  const ROOT = key(220);
  pass(w.ix, ROOT);
  for (let i = 0; i < 4; i++) feed(w.ix, buyEv(ROOT, key(u++), 0.5)); // live trades after the pass take the normal path
  assert.equal(w.m.get(ROOT)?.tracked, true);
  assert.equal(w.m.discoverOnly.has(ROOT), true);
  assert.equal(w.m.mapHidden(ROOT), true);
  assert.equal(w.events.filter(([n, x]) => n === "coin" && x.mint === ROOT).length, 0, "no SSE coin event for it");
  assert.equal(w.events.filter(([n]) => n === "trade").length, 4, "its live trades are sent (the coin page and Discover hear them)");
  const delta = w.ix.flushMapDelta();
  assert.ok(!(delta?.updated ?? []).some((e) => e.mint === ROOT), "no mapdelta row");
  const app = await serve(w.m);
  try {
    const coin = await app.get(`/api/coin/${ROOT}`);
    assert.equal(coin.status, 200); assert.equal(coin.body.coin.mint, ROOT); assert.ok(coin.body.coin.priceUsd > 0);
    assert.ok(coin.body.trades.length >= 7, "kept and live trades on the coin page");
    assert.equal((await app.get(`/api/candles/${ROOT}?tf=1m&scope=all`)).status, 200);
    const found = (await app.get("/api/search?q=GATE")).body.coins.find((c) => c.mint === ROOT);
    assert.ok(found, "the site search finds it (it opens the coin page)");
    assert.equal(found.onMap, false, "the search says it is not on the map (the header search's Map action is off)");
    assert.ok((await app.get("/api/trending")).text.includes(ROOT), "in trending");
    const st = await app.get("/api/stories");
    assert.ok(JSON.stringify(st.body.loose).includes(ROOT) && !JSON.stringify(st.body.dust).includes(ROOT), "a Discover row (no story yet: the loose list), not dust");
    assert.ok(st.text.includes(ROOT), "in the stories body");
    const full = await app.get("/api/map?limit=all&scope=all");
    assert.equal(mapMints(full.body).includes(ROOT), false, "not in the map");
    assert.equal((await app.get("/api/map?limit=all&scope=all&since=0")).body.nodes.some((n) => n.mint === ROOT), false, "not in a since= delta");
    assert.equal((await app.get("/api/map/heat")).body.mint.includes(ROOT), false, "not in the heat sidecar");
    assert.equal((await app.get(`/api/map/family/${ROOT}`)).status, 404, "no map family");
    assert.equal((await app.get("/v1/heat")).text.includes(ROOT), false, "not in /v1/heat");
    const h = (await app.get("/api/health")).body.discoverOnly;
    assert.deepEqual(h, { flagged: 1, hidden: 1, parents: 0, untracked: 0 });
  } finally { app.close(); }
  w.db.close();
});

test("the flag survives a model reload, and the coin shows on the map once it is a parent", async () => {
  const w = world({ mode: "on", cfg: CFG });
  const ROOT = key(230);
  pass(w.ix, ROOT);
  feed(w.ix, buyEv(ROOT, key(u++), 0.5));
  // a restart: a new model over the same database
  const clock = { t: Date.now() };
  const m2 = modelOf(w.db, () => clock.t);
  assert.equal(m2.get(ROOT)?.tracked, true);
  assert.equal(m2.mapHidden(ROOT), true, "still Discover-only after the reload");
  assert.equal(m2.mapAll({ all: true }).body.roots.some((r) => r.coin.mint === ROOT), false);
  const events = [];
  const ix2 = new Indexer({ rpc: { snapshot: () => ({}) }, model: m2, meta: null, hub: { emit: (n, x) => events.push([n, x]) }, log: quiet, opts: { backfill: false, trendGate: { mode: "on", cfg: CFG } } });
  ix2.flushMapDelta();
  // a coin launched quoted in it: it is a parent now
  const KID = key(231);
  ix2.onCreate({ mint: KID, bondingCurve: key(232), depth: 1, quoteMint: ROOT, creator: CREATOR, timestamp: T + 200, name: "Kid", symbol: "KID", uri: "", tokenProgram: null,
    virtualTokenReserves: "1073000000000000", virtualQuoteReserves: "30000000000000", virtualSolReserves: "0", realTokenReserves: "793100000000000", tokenTotalSupply: "1000000000000000", creatorFeeBps: 0 }, 9000);
  assert.equal(m2.mapHidden(ROOT), false);
  assert.equal(m2.onMap(ROOT), true, "a parent now: on the map");
  clock.t += 11_000; // past the map cache (MAP_CACHE_MS)
  const pair = events.find(([n]) => n === "pair");
  assert.ok(pair, "a pair event brings both to an open map");
  assert.deepEqual([pair[1].coin.mint, pair[1].parent.mint], [KID, ROOT]);
  const roots = m2.mapAll({ all: true }).body.roots;
  const r = roots.find((x) => x.coin.mint === ROOT);
  assert.ok(r, "drawn as a root");
  assert.deepEqual(r.children.map((c) => c.coin.mint), [KID]);
  assert.ok(m2.mapSince({ all: true, since: 0 }).body.nodes.some((n) => n.mint === ROOT), "in since= deltas");
  assert.ok(ix2.flushMapDelta().updated.some((e) => e.mint === ROOT), "in mapdelta");
  assert.ok(m2.familyEntry(ROOT), "a map family");
  assert.deepEqual(m2.discoverOnlyStats(), { flagged: 1, hidden: 0, parents: 1, untracked: 0 });
  await new Promise((res) => setTimeout(res, 20)); // the create's enrich settles (no chain here)
  w.db.close();
});

test("hourly cap with a holding queue: over the cap passes wait with their trades, the most counted buyers go first, a long wait is capped", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 1, holdS: 600 });
  const A = key(240), B = key(241), C = key(242), D = key(243);
  pass(w.ix, A);
  assert.equal(w.m.get(A)?.tracked, true, "under the cap: promoted at once");
  pass(w.ix, B, 3, 0.5, "BBB"); // passes with 3 counted buyers (1.5 SOL)
  pass(w.ix, C, 10, 0.11, "CCC"); // passes with 10 counted buyers (1.1 SOL)
  assert.deepEqual([w.m.coins.has(B), w.m.coins.has(C)], [false, false], "over the cap: held, not inserted");
  assert.equal(w.db.trendGateRecent(0).some((r) => r.mint === B || r.mint === C), false, "nothing recorded while waiting");
  feed(w.ix, buyEv(B, key(u++), 0.2)); // a trade of a held pass is kept
  let snap = w.ix.snapshot().trendGate;
  assert.deepEqual([snap.holding, snap.decided.held, snap.decided.promoted], [2, 2, 1]);
  // the hour frees one place: the stronger pass (C, 10 counted buyers) goes first though it passed later
  w.ix.gatePromoted[0] -= 4000;
  w.ix.gateRelease();
  assert.equal(w.m.get(C)?.tracked, true);
  assert.equal(w.m.coins.has(B), false);
  assert.equal(w.m.mapHidden(C), true, "Discover-only like any promotion");
  // room for B: it is promoted with the trade it drew while it waited
  w.ix.gatePerHour = 2;
  w.ix.gateRelease();
  assert.equal(w.m.get(B)?.tracked, true);
  assert.equal(w.db.db.prepare("SELECT count(*) n FROM trades WHERE mint = ?").get(B).n, 4, "3 kept by the gate + 1 while held");
  // a pass that waits past TREND_GATE_HOLD_S is recorded capped
  pass(w.ix, D, 3, 0.5, "DDD");
  assert.equal(w.ix.gateHeld.has(D), true);
  w.ix.gateRelease(Math.floor(Date.now() / 1000) + 601);
  assert.equal(w.ix.gateHeld.size, 0);
  assert.equal(w.db.trendGateRecent(0).find((r) => r.mint === D)?.outcome, "capped");
  assert.equal(w.m.coins.has(D), false);
  snap = w.ix.snapshot().trendGate;
  assert.deepEqual([snap.decided.promoted, snap.decided.released, snap.decided.capped, snap.decided.expired, snap.total.promoted, snap.total.capped], [3, 2, 1, 1, 3, 1]);
  w.db.close();
});

test("a pass whose coin joined the tree another way is recorded 'tree': no cap slot, not Discover-only, its kept trades stored", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 1, holdS: 600 });
  const A = key(260), B = key(261), C = key(262), E = key(263);
  const count = (mint) => w.db.db.prepare("SELECT count(*) n FROM trades WHERE mint = ?").get(mint).n;
  const outcome = (mint) => w.db.trendGateRecent(0).find((r) => r.mint === mint)?.outcome;
  // as ensureAncestors does when a coin is launched quoted in it: upserted tracked from its curve, no trades
  const joinTree = (mint) => w.m.upsertCoin({ mint, curve: key(270 + (mint.charCodeAt(1) % 20)), depth: 0, quoteMint: null, creator: CREATOR, virtualQuoteReserves: String(vq), virtualTokenReserves: "1000000000000000", realQuoteReserves: String(vq - 30e9), realTokenReserves: "700000000000000", tokenTotalSupply: "1000000000000000", tracked: true });
  pass(w.ix, A);
  assert.equal(w.m.get(A)?.tracked, true, "the hour's one place");
  pass(w.ix, B, 10, 0.11, "BBB"); // held, the strongest waiting
  feed(w.ix, buyEv(B, key(u++), 0.2)); // kept while held
  joinTree(B);
  assert.equal(count(B), 0, "in the tree with no trades yet");
  feed(w.ix, buyEv(B, key(u++), 0.2)); // live now: stored by the normal path (and also kept by the hold)
  assert.equal(count(B), 1);
  pass(w.ix, C, 3, 0.5, "CCC"); // held, weaker than B
  assert.deepEqual([w.ix.gateHeld.has(B), w.ix.gateHeld.has(C)], [false, true], "B left the hold on the next release, before taking a place");
  assert.equal(outcome(B), "tree");
  assert.equal(count(B), 12, "10 kept by the gate + 1 while held + 1 live (stored once)");
  assert.equal(w.m.discoverOnly.has(B), false, "not flagged: a normal tree coin");
  assert.equal(w.ix.gatePromoted.length, 1, "no slot used");
  // the hour frees its place: C, the only one waiting, gets it
  w.ix.gatePromoted[0] -= 4000;
  w.ix.gateRelease();
  assert.equal(w.m.get(C)?.tracked, true);
  assert.equal(outcome(C), "promoted");
  // a pass of a coin already in the tree when the gate hands it over: recorded 'tree' at once, never held
  pass(w.ix, E, 3, 0.5, "EEE");
  const h = w.ix.gateHeld.get(E); assert.ok(h);
  w.ix.gateHeld.delete(E);
  joinTree(E);
  w.ix.gate.onPass(h.c, h.why);
  assert.equal(w.ix.gateHeld.has(E), false);
  assert.equal(outcome(E), "tree");
  assert.equal(count(E), 3);
  assert.equal(w.m.discoverOnly.has(E), false);
  const snap = w.ix.snapshot().trendGate;
  assert.deepEqual([snap.decided.tree, snap.decided.promoted, snap.total.tree, snap.total.promoted, snap.promotedLastHour], [2, 2, 2, 2, 1]);
  // after a restart neither is flagged: only 'promoted' rows are
  const m2 = modelOf(w.db);
  assert.deepEqual([m2.discoverOnly.has(B), m2.discoverOnly.has(E), m2.discoverOnly.has(C)], [false, false, true]);
  w.db.close();
});

test("hourly cap without a hold (TREND_GATE_HOLD_S=0): first come, the rest recorded capped at once", () => {
  const w = world({ mode: "on", cfg: CFG, perHour: 1, holdS: 0 });
  const A = key(250), B = key(251);
  pass(w.ix, A); pass(w.ix, B);
  assert.equal(w.m.get(A)?.tracked, true);
  assert.equal(w.db.trendGateRecent(0).find((r) => r.mint === B)?.outcome, "capped");
  assert.equal(w.ix.gateHeld.size, 0);
  w.db.close();
});
