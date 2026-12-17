// Coin rows (lib/coinrows.mjs): the trailing timeframes (a trade at the cut is before it, $1+ distinct buyers), p0 and
// chg (the last trade at or before the start, else sqlite, else the first in it), the 2-minute line (steps, carry,
// nulls before the first trade, carry-in), the held hour (older seed rows ignored), the row filters of a family (no
// coin nobody bought in the trailing 5 min, dust, creator facts), /api/trending (order, limits, exclusions, parent and
// family tags), the sniper share from a recorded launch, holder facts in a row, GET /api/trending and ?tf=, the cost
// of one pass over 100 000 trades in slices, and the Nov 20 2026 review's rules: holding (bought and not sold since)
// and the rank by it, the 30m/1h enter-and-stay rule, the 1m floor of 5 buyers, firstSeenAt / graduated / thin; and
// the stories' post lines (lineWorld): one row as a single coin (`line: null`, or no field without a post), the
// server's own line for a post settled thin or refused, a mismatch line only on its own coin's card, `chain`, a
// "Quoted post" line only while that post can be shown, and the second ask once the quoted post can be read.
// A fake clock and sqlite in memory. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { CoinRows, FIRST_ROWS, POST_RESERVE, OLD_POST_S, FRESH_COIN_S, SPEND_CARDS, SPEND_LOOSE, STORY_ROWS, TF_S, SPARK_STEP, SPARK_N, HOLD_S, TREND_MAX, DUST_USD, FLOOR_1M, STALE_MS, STALE_SNAP_MAX_MS, LIVE_IDS, LIVE_EVERY_MS, parseTf, isDust, liveNarrIds } from "../lib/coinrows.mjs";
import { BUCKET_S, BASE_BUCKETS, GRACE_S, DEAD_SOLD_S, SNIPE_S } from "../lib/wakeups.mjs";
import { Holders } from "../lib/holders.mjs";
import { Narrative, postUrl } from "../lib/narrative.mjs";
import { NarrTags, userText } from "../lib/narrtags.mjs";
import { Db } from "../lib/db.mjs";
import { StoryUpdates } from "../lib/story-updates.mjs";
import { Model } from "../lib/model.mjs";
import { createApp } from "../lib/api.mjs";
import { EventHub } from "../lib/events.mjs";
import { ImageCache } from "../lib/meta.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

const B = BUCKET_S, HOUR = 3600, DAY = 86_400;
/** A bucket edge and a 2-minute step edge: the line's first step starts at NOW - 29 x 120. */
const NOW = 1_770_000_000, K0 = NOW / B, FROM = NOW - (SPARK_N - 1) * SPARK_STEP;
const OLD = NOW - 2 * DAY;
const mintN = (i, fill = 6) => { const b = Buffer.alloc(32, fill); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
const PAR = mintN(1, 1);
const OPTS = { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet };

/** A model on a fake clock at NOW with PAR (a SOL coin worth $1e-5; its children $1e-5 too: $10 000 caps). */
function world({ at = NOW } = {}) {
  const clock = fakeClock(at * 1000), db = new Db(":memory:");
  const model = new Model(db, { ...OPTS, now: clock.now });
  model.load(); model.setSolUsd(100);
  model.wakeups.firstK = K0 - BASE_BUCKETS - 100; // well over 6 h of observed history: the rule may fire
  model.wakeups.attach({ hub: { emit() {} } });
  let seq = 0;
  const w = { clock, db, model, rows: model.coinRows, wk: model.wakeups };
  /** A coin; `parent` null makes a SOL root; `vq` its virtual quote reserves (raw): 1e9 under PAR is a $0.01 cap (dust); `extra` more coin fields. */
  w.coin = (mint, symbol, { parent = PAR, createdAt = OLD, launcher = null, vq = null, tracked = true, createdSlot = null, curve = null, extra = {} } = {}) => {
    model.upsertCoin({ mint, curve: curve ?? `C_${mint.slice(0, 8)}`, depth: parent ? 1 : 0, quoteMint: parent, ...base, virtualQuoteReserves: vq ?? (parent ? "1000000000000000" : "100000000000"), createdAt, createdSlot, launcher, tracked, ...extra });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name: `${symbol} coin`, symbol, uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img-${symbol}`, description: null, twitter: null, telegram: null, website: null, fetchedAt: 1, ok: true });
    return mint;
  };
  w.trade = (mint, user, time, { usd = 5, isBuy = true, priceUsd = 1e-5, baseAmount = "1000", slot = null } = {}) =>
    model.recordTrade({ sig: `S${seq++}`, mint, idx: 0, slot: slot ?? seq, time, isBuy, user, baseAmount, quoteAmount: "1", priceQuote: 1, priceUsd, valueUsd: usd });
  /** A row stored in sqlite only (as a restart's older history; `keep` lifts the per-mint trim). */
  w.stored = (mint, time, priceUsd, { user = "s", isBuy = true, baseAmount = "1", slot = 1 } = {}) =>
    db.insertTrade({ sig: `D${seq++}`, mint, idx: 0, slot, time, isBuy, user, baseAmount, quoteAmount: "1", priceQuote: 1, priceUsd, valueUsd: 5 }, 1e9);
  w.snap = (s = NOW) => { clock.t = s * 1000; return w.rows.snapNow(); };
  w.row = (mint, tf = "5m", snap = w.snap()) => w.rows.row(model.get(mint), snap, tf);
  w.close = () => { w.wk.stop(); db.close(); };
  w.coin(PAR, "PAR", { parent: null, createdAt: OLD - DAY });
  return w;
}

test("parseTf: the four timeframes, 5m by default, null for anything else; isDust: a known cap under $1 000", () => {
  assert.deepEqual(["1m", "5m", "30m", "1h", undefined, ""].map(parseTf), ["1m", "5m", "30m", "1h", "5m", "5m"]);
  assert.deepEqual(["2m", "1H", "5", ["5m"], "__proto__", "toString"].map(parseTf), [null, null, null, null, null, null]);
  assert.deepEqual([isDust({ mcapUsd: null }), isDust({ mcapUsd: DUST_USD - 0.01 }), isDust({ mcapUsd: DUST_USD })], [false, true, false]);
  assert.deepEqual(TF_S, { "1m": 60, "5m": 300, "30m": 1800, "1h": 3600 });
});

test("timeframes: the trailing window (now - tf, now]; buys, sells, USD volume, distinct $1+ buyers; one pass serves all four", () => {
  const w = world();
  const A = w.coin(mintN(100), "A");
  w.trade(A, "u0", NOW - 3600, { usd: 7 });               // at the 1 h cut: before it
  w.trade(A, "u1", NOW - 3599, { usd: 2 });
  w.trade(A, "u5", NOW - 300, { usd: 2 });                // at the 5m cut
  w.trade(A, "u6", NOW - 299, { usd: 2 });
  w.trade(A, "u1", NOW - 60, { usd: 5 });                 // at the 1m cut
  w.trade(A, "u2", NOW - 59, { usd: 5 });
  w.trade(A, "u2", NOW - 30, { usd: 3 });                 // the same wallet again: one buyer
  w.trade(A, "u3", NOW - 20, { usd: 4, isBuy: false });   // a sell: no buyer
  w.trade(A, "u4", NOW - 10, { usd: 0.5 });               // under $1: a buy, not a buyer
  const snap = w.snap();
  const tf = (k) => w.rows.row(w.model.get(A), snap, k).tf;
  const pick = (k) => { const t = tf(k); return [t.buys, t.sells, t.volUsd, t.buyers]; };
  assert.deepEqual(pick("1m"), [3, 1, 12.5, 1], "u2 only: u3 sold, u4 bought $0.50, u1 is at the cut");
  assert.deepEqual(pick("5m"), [5, 1, 19.5, 3], "u6, u1, u2");
  assert.deepEqual(pick("30m"), [6, 1, 21.5, 4], "u5, at the 5m cut, is inside 30 min");
  assert.deepEqual(pick("1h"), [7, 1, 23.5, 4], "u1, u6, u5, u2; u0 is at the 1 h cut");
  assert.equal(w.rows.row(w.model.get(A), snap, "1m").buyers5m, 3, "buyers5m: the 5m timeframe's buyers on every timeframe");
  assert.equal(w.rows.stats.snaps, 0, "snapNow is not counted as a served snapshot");
  w.close();
});

test("p0 and chg: the last priced trade at or before the start, else the stored rows, else the first trade in it; chg vs the price now, 1 dp", () => {
  const w = world();
  const [A, Bc, C, D, E] = [0, 1, 2, 3, 4].map((i) => w.coin(mintN(110 + i), `P${i}`));
  // A: 2e-5 at the 5m cut (before the window), then 4e-5 in it: p0 2e-5, the model's price 1e-5: -50 %
  w.trade(A, "a", NOW - 300, { priceUsd: 2e-5 }); w.trade(A, "a", NOW - 100, { priceUsd: 4e-5 });
  // B: traded only inside the window: its first trade there
  w.trade(Bc, "b", NOW - 200, { priceUsd: 8e-6 }); w.trade(Bc, "b", NOW - 100, { priceUsd: 9e-6 });
  // C: a stored trade 2 h back (not held), then one in the window: the stored price
  w.stored(C, NOW - 2 * HOUR, 5e-6); w.trade(C, "c", NOW - 100, { priceUsd: 7e-6 });
  // D: nothing at all; E: an unpriced trade before the cut is passed over
  w.trade(E, "e", NOW - 400, { priceUsd: 4e-6 }); w.trade(E, "e", NOW - 350, { priceUsd: null });
  const snap = w.snap();
  const now = w.model.priceOf(A).priceUsd; // the model's price from reserves: 1e-5 (to a float's last digit)
  assert.ok(Math.abs(now - 1e-5) < 1e-15);
  const t = (m) => { const r = w.rows.row(w.model.get(m), snap, "5m"); return [r.priceUsd, r.tf.p0, r.tf.chg]; };
  assert.deepEqual(t(A), [now, 2e-5, -50]);
  assert.deepEqual(t(Bc), [now, 8e-6, 25]);
  assert.deepEqual(t(C), [now, 5e-6, 100]);
  assert.deepEqual(t(D), [now, null, null]);
  assert.deepEqual(t(E), [now, 4e-6, 150]);
  // the 1m timeframe of A: its 4e-5 at NOW - 100 is before it
  assert.deepEqual(w.rows.row(w.model.get(A), snap, "1m").tf.p0, 4e-5);
  w.close();
});

test("the line: 30 two-minute USD closes over the last hour, oldest first, carried forward, null before the first trade; carry-in from the held hour or sqlite", () => {
  const w = world();
  const [S, T, U, V, N] = [0, 1, 2, 3, 4].map((i) => w.coin(mintN(120 + i), `S${i}`));
  w.trade(S, "s", FROM + 5, { priceUsd: 1 }); w.trade(S, "s", FROM + 130, { priceUsd: 2 }); w.trade(S, "s", FROM + 200, { priceUsd: 3 }); w.trade(S, "s", FROM + 600, { priceUsd: 4 });
  w.trade(S, "s", FROM + 610, { priceUsd: null }); // unpriced: the close stays
  w.trade(T, "t", FROM + 2 * SPARK_STEP + 1, { priceUsd: 5 });
  w.stored(U, NOW - 2 * HOUR, 7);
  w.trade(V, "v", FROM - 20, { priceUsd: 8 }); // before the first step, inside the held hour
  w.trade(S, "s", NOW + 30, { priceUsd: 6 });  // in the current step (the last one)
  const snap = w.snap(NOW + 60);
  const sp = (m) => w.rows.row(w.model.get(m), snap, "5m").spark;
  const s = sp(S);
  assert.deepEqual([s.from, s.step, s.p.length], [FROM, SPARK_STEP, SPARK_N]);
  assert.deepEqual(s.p.slice(0, 7), [1, 3, 3, 3, 3, 4, 4]);
  assert.deepEqual(s.p.slice(-2), [4, 6], "the step now is in: its latest trade");
  assert.deepEqual(sp(T).p.slice(0, 4), [null, null, 5, 5], "null before its first trade");
  assert.ok(sp(U).p.every((x) => x === 7), "carried in from sqlite");
  assert.ok(sp(V).p.every((x) => x === 8), "carried in from the held hour");
  assert.ok(sp(N).p.every((x) => x === null), "never traded");
  w.close();
});

test("the held hour: the seed's older rows and anything past HOLD_S are let go; a restart's seed fills the numbers again", () => {
  const w = world();
  const A = w.coin(mintN(130), "A");
  w.stored(A, NOW - HOLD_S - 1, 1e-5, { user: "old" }); w.stored(A, NOW - 100, 1e-5, { user: "seed" });
  w.trade(A, "live", NOW - 50);
  const again = new Model(w.db, { ...OPTS, now: w.clock.now });
  again.load();
  assert.deepEqual([again.coinRows.snapshot().held, again.coinRows.snapshot().seedRows], [2, 2], "the seed's last hour: two rows");
  const r = again.coinRows.row(again.get(A), again.coinRows.snapNow(), "5m");
  assert.deepEqual([r.tf.buys, r.tf.buyers, r.buyers5m], [2, 2, 2]);
  // an hour later everything is let go
  w.clock.t = (NOW + HOLD_S) * 1000;
  w.trade(A, "next", NOW + HOLD_S - 1);
  assert.equal(w.rows.snapshot().held, 1);
  again.wakeups.stop(); w.close();
});

test("a family's coins: only coins bought ($1+) in the trailing 5 min, never dust (counted), never creator-fact coins (hidden); rows carry the timeframe asked", async () => {
  const w = world();
  const E = [0, 1, 2].map((i) => w.coin(mintN(140 + i), `E${i}`));
  const dust = w.coin(mintN(143), "DUST", { vq: "1000000000" });           // a $0.01 cap
  const sold = w.coin(mintN(144), "SOLD");                                  // bought in the burst only, then sold
  const L = mintN(9, 9);
  w.coin(mintN(145), "DUP", { launcher: L, createdAt: OLD - 100 });
  const relaunch = w.coin(mintN(146), "DUP", { launcher: L });              // a relaunch of its ticker under PAR
  for (let i = 0; i < 50; i++) w.trade([...E, dust, sold, relaunch][i % 6], `b${i}`, K0 * B + i);
  w.trade(sold, "x", K0 * B + 200, { isBuy: false });
  for (const m of [E[0], E[1], dust, relaunch]) w.trade(m, `late${m.slice(0, 4)}`, K0 * B + 250);
  w.clock.t = (K0 * B + 260) * 1000;
  const body = await w.wk.serve("1h");
  const [f] = body.families;
  assert.equal(body.tf, "1h");
  assert.deepEqual(f.coins.map((c) => c.symbol), ["E0", "E1", "SOLD", "E2"], "every one was bought in the trailing 5 min (the burst is inside it): 10, 10, 8 and 8 buyers, SOLD's sale adds to its volume");
  assert.deepEqual([f.hidden, f.dust, f.more], [1, 1, 0]);
  assert.ok(f.coins.every((c) => c.buyers5m >= 1));
  // 4 min later only E0, E1 (and the dust, still left out) were bought within 5 min
  w.wk.forget();
  w.clock.t = (K0 * B + 250 + 240) * 1000;
  const [g] = (await w.wk.serve("5m")).families;
  assert.deepEqual([g.coins.map((c) => c.symbol), g.dust, g.more, g.hidden], [["E0", "E1"], 1, 0, 1], "SOLD was only sold in the 5 min: not in more, which counts coins bought, as the headline does");
  assert.equal(g.coinsTrading, g.coins.length + g.more + g.hidden + g.dust);
  assert.deepEqual(g.coins[0].tf.buyers, 1);
  // once nothing of the family traded in the 5 minutes, the relaunch is no longer counted as hidden (it was counted
  // for as long as the wake-up lasted, beside two counts over 5 minutes)
  w.wk.forget();
  w.clock.t = (K0 * B + 250 + 300 + GRACE_S + 1) * 1000; // the trailing window is moved to 5 s ago: its buys leave up to 5 s after the rows'
  const [h] = (await w.wk.serve("5m")).families;
  assert.deepEqual([h.coins.length, h.hidden, h.more, h.coinsTrading], [0, 0, 0, 0]);
  w.close();
});

test("/api/trending: most buyers who have not sold over the timeframe, then volume, then the mint; at most 50; no coin nobody bought, no dust, no creator-fact coin; parent and family tags", async () => {
  const w = world();
  const E = [0, 1, 2].map((i) => w.coin(mintN(150 + i), `E${i}`));
  const root = w.coin(mintN(160, 2), "ROOT", { parent: null, createdAt: OLD });
  const dust = w.coin(mintN(161), "DUST", { vq: "1000000000" });
  const L = mintN(9, 9);
  w.coin(mintN(162), "DUP", { launcher: L, createdAt: OLD - 100 });
  const relaunch = w.coin(mintN(163), "DUP", { launcher: L });
  const seller = w.coin(mintN(164), "SELL");
  const untracked = w.coin(mintN(165), "UNT", { tracked: false });
  // PAR wakes: 50 buyers over E0-E2 in bucket K0
  for (let i = 0; i < 50; i++) w.trade(E[i % 3], `w${i}`, K0 * B + i);
  for (let i = 0; i < 60; i++) w.trade(root, `r${i}`, K0 * B + 60 + (i % 100)); // 60 buyers: first
  for (let i = 0; i < 80; i++) { w.trade(dust, `d${i}`, K0 * B + 100); w.trade(relaunch, `d${i}`, K0 * B + 100); }
  w.trade(seller, "s", K0 * B + 100, { isBuy: false, usd: 1000 });
  w.trade(untracked, "u", K0 * B + 100);
  w.clock.t = (K0 * B + 200) * 1000;
  const asked = [];
  w.rows.attach({ holders: { get: (c) => { asked.push(c.mint); return { devPct: null, top10Pct: null, state: "pending" }; } } });
  const body = await w.rows.trending("5m");
  assert.deepEqual(Object.keys(body), ["asOf", "tf", "floor", "floor5m", "candidates", "rows"]);
  assert.deepEqual([body.floor, body.floor5m, body.candidates], [0, 0, 6], "5m: no floor; ROOT, E0-E2, the dust coin and the relaunch were bought");
  assert.deepEqual(asked, body.rows.map((r) => r.mint), "holder reads are asked for the listed rows only, in list order (not the dust row)");
  assert.equal(body.rows[0].safety.state, "pending");
  assert.deepEqual(body.rows.map((r) => r.symbol), ["ROOT", "E0", "E1", "E2"], "E0 and E1 have 17 buyers, E2 16");
  const [r0, e0] = body.rows;
  assert.deepEqual([r0.parent, r0.family, r0.tf.buyers, r0.sinceStart], [null, null, 60, null], "a SOL root: no parent");
  assert.deepEqual(e0.parent, { mint: PAR, symbol: "PAR", image: `/api/img?u=${encodeURIComponent("https://ipfs.io/ipfs/img-PAR")}` });
  assert.deepEqual([e0.family, typeof e0.sinceStart], ["live", "number"], "its family is waking: tagged live, sinceStart measured");
  assert.deepEqual(Object.keys(e0), ["mint", "name", "symbol", "image", "createdAt", "existing", "mcapUsd", "priceUsd", "sinceStart", "buyers5m", "tf", "liqUsd", "spark", "safety", "firstSeenAt", "graduated", "thin", "parent", "family"]);
  assert.equal(e0.liqUsd, 0, "no real quote on its curve: its 1e9 PAR of virtual quote is not liquidity");
  // the 1h list is its own build; cached 5 s per timeframe
  assert.deepEqual((await w.rows.trending("1h")).tf, "1h");
  const built = w.rows.stats.trendBuilt;
  await w.rows.trending("5m");
  assert.equal(w.rows.stats.trendBuilt, built, "cached");
  // at most 50, ties by volume then the mint
  const many = Array.from({ length: 60 }, (_, i) => w.coin(mintN(200 + i), `M${i}`));
  many.forEach((m, i) => w.trade(m, `m${i}`, K0 * B + 210, { usd: 1 + i }));
  w.wk.forget();
  w.clock.t = (K0 * B + 220) * 1000;
  const big = await w.rows.trending("5m");
  assert.equal(big.rows.length, TREND_MAX);
  assert.deepEqual(big.rows.slice(0, 6).map((r) => r.symbol), ["ROOT", "E0", "E1", "E2", "M59", "M58"], "1 buyer each: the larger volume first");
  assert.equal(big.candidates, 66, "every coin somebody bought, the ones not listed too");
  w.close();
});

test("the sniper share: buys by others in the creation slot or its first 3 s, from the open launch window, its record, a restart, else the rows while they reach the launch", () => {
  const w = world();
  const L = mintN(7, 9), at = NOW - 100;
  const A = w.coin(mintN(170), "SNP", { launcher: L, createdAt: at, createdSlot: 500 });
  w.trade(A, L, at, { baseAmount: "100000000000000", slot: 500 });               // the creator: never a sniper
  w.trade(A, "bot1", at, { baseAmount: "50000000000000", slot: 500 });           // the launch slot: 5 %
  w.trade(A, "bot2", at + SNIPE_S, { baseAmount: "20000000000000", slot: 501 }); // 3 s: 2 %
  w.trade(A, "late", at + 4, { baseAmount: "90000000000000", slot: 509 });       // after: not counted
  w.trade(A, "slot", at + 6, { baseAmount: "10000000000000", slot: 500 });       // a late print of the launch slot: 1 %
  w.trade(A, "bot1", at + 2, { isBuy: false, baseAmount: "50000000000000", slot: 502 }); // a sale does not lower it
  assert.equal(w.wk.sniperOf(w.model.get(A)), 8, "8 % of the 1e15 supply, from the open window");
  w.wk.tick(at + DEAD_SOLD_S + GRACE_S);
  assert.equal(w.db.launchFlowGet(A).sniped, 80_000_000_000_000);
  w.db.db.exec("DELETE FROM trades");
  const again = new Model(w.db, { ...OPTS, now: () => (at + DAY) * 1000 });
  again.load();
  assert.equal(again.wakeups.sniperOf(again.get(A)), 8, "the record, after the rows are gone and a restart");
  // a coin without a record: its rows decide while they reach the launch, else unknown
  const R = w.coin(mintN(171), "ROWS", { launcher: L, createdAt: OLD, createdSlot: 7 });
  w.stored(R, OLD, 1e-5, { user: "b", baseAmount: "30000000000000", slot: 7 });
  const G = w.coin(mintN(172), "GONE", { launcher: L, createdAt: OLD });
  w.stored(G, OLD + 3600, 1e-5, { user: "b", baseAmount: "30000000000000" });
  const N = w.coin(mintN(173), "NOKEY", { createdAt: OLD });
  assert.deepEqual([w.wk.sniperOf(w.model.get(R)), w.wk.sniperOf(w.model.get(G)), w.wk.sniperOf(w.model.get(N))], [3, null, null]);
  // in a row
  const row = w.rows.row(w.model.get(R), w.snap(), "5m");
  assert.deepEqual(row.safety, { devPct: null, top10Pct: null, sniperPct: 3, state: "unknown" });
  again.wakeups.stop(); w.close();
});

test("an old launch_flow table gets the sniped column on open; its old rows read as unknown", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-snipe-db-")), file = join(dir, "old.db");
  let d = new Db(file);
  d.db.exec("DROP TABLE launch_flow; CREATE TABLE launch_flow (mint TEXT PRIMARY KEY, bought REAL NOT NULL, sold REAL NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID; INSERT INTO launch_flow VALUES ('M', 1, 2, 3)");
  d.close();
  d = new Db(file);
  assert.deepEqual([d.launchFlowGet("M"), d.launchFlowPut("N", 1, 1, 1, 42), d.launchFlowGet("N").sniped], [{ bought: 1, sold: 2, createdAt: 3, sniped: null }, true, 42]);
  d.close(); rmSync(dir, { recursive: true, force: true });
});

test("liqUsd: the real quote side (the curve's real quote reserves, the pool's quote vault once migrated) in USD, never the curve's virtual reserves", () => {
  const w = world();
  // a SOL root 1 minute old: 0.25 SOL of real buys on a curve that started at 30 virtual SOL (SOL at $100)
  const young = w.coin(mintN(190, 2), "YOUNG", { parent: null, vq: "30250000000", extra: { realQuoteReserves: "250000000", initialVirtualQuoteReserves: "30000000000" } });
  const moved = w.coin(mintN(191, 2), "MOVED", { parent: null, extra: { migrated: true, poolQuote: "2000000000", realQuoteReserves: "0" } });
  const child = w.coin(mintN(192), "KID", { extra: { realQuoteReserves: "1000000000" } }); // 1 000 PAR at $1e-5
  const bare = w.coin(mintN(193), "BARE");
  assert.deepEqual([young, moved, child, bare].map((m) => w.row(m).liqUsd), [25, 200, 0.01, 0], "not the 3 025 dollars of virtual quote");
  w.close();
});

test("holder facts in a row: pending until read, then the measured shares (lib/holders.mjs on a fake lane)", async () => {
  const w = world();
  // the 20 largest accounts' owners: the bonding curve (its unsold supply), the dev, two wallets
  const owners = [mintN(31, 5), mintN(8, 9), mintN(32, 5), mintN(33, 5)];
  const A = w.coin(mintN(180), "HOLD", { launcher: owners[1], curve: owners[0] });
  const amounts = ["600000000000000", "40000000000000", "30000000000000", "20000000000000"];
  const rpc = {
    calls: [],
    async call(method, params) {
      this.calls.push(method);
      if (method === "getTokenLargestAccounts") return { value: amounts.map((a, i) => ({ address: mintN(90 + i, 7), amount: a })) };
      if (method === "getMultipleAccounts") return { value: params[0].map((_, i) => ({ data: [new PublicKey(owners[i]).toBuffer().toString("base64"), "base64"] })) };
      throw new Error(`unexpected ${method}`);
    },
  };
  const holders = new Holders({ model: w.model, rpc, now: w.clock.now, log: quiet });
  w.rows.attach({ holders });
  assert.deepEqual(w.row(A).safety, { devPct: null, top10Pct: null, sniperPct: null, state: "pending" });
  await holders.settle();
  assert.deepEqual(w.row(A).safety, { devPct: 4, top10Pct: 9, sniperPct: null, state: "ok" }, "the curve's 60 % left out; the dev is among the 20 largest: 2 calls");
  assert.deepEqual(rpc.calls, ["getTokenLargestAccounts", "getMultipleAccounts"]);
  holders.stop(); w.close();
});

async function serveApp(w, more = {}) {
  const dir = mkdtempSync(join(tmpdir(), "spore-rows-api-"));
  const hub = new EventHub({ heartbeatMs: 60_000 });
  const app = createApp({ model: w.model, indexer: { fetchCoin: async () => null, snapshot: () => ({ phase: "test" }) }, rpc: { call: async () => { throw new Error("no chain in this test"); } }, hub, images: new ImageCache(dir), meta: null,
    platformWallet: PLATFORM, splitBps: [5000, 2500, 1000, 1500], distDir: null, log: quiet, now: w.clock.now, ...more });
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    get: (p, headers = {}) => fetch(url + p, { headers }).then(async (r) => { const text = await r.text(); return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null }; }),
    close: async () => { await new Promise((r) => server.close(r)); hub.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

test("GET /api/trending and ?tf= on /api/discover(/:mint): bodies, 5 s with no stale-while-revalidate, 400 for an unknown timeframe; health carries `coinRows`", async () => {
  const w = world();
  const E = [0, 1, 2].map((i) => w.coin(mintN(190 + i), `E${i}`));
  for (let i = 0; i < 50; i++) w.trade(E[i % 3], `w${i}`, K0 * B + i);
  w.clock.t = (K0 * B + 100) * 1000;
  const app = await serveApp(w);
  try {
    const t = await app.get("/api/trending?tf=30m");
    assert.deepEqual([t.status, t.headers.get("cache-control"), t.body.tf, t.body.rows.map((r) => r.symbol)], [200, "public, max-age=5", "30m", ["E0", "E1", "E2"]]);
    assert.equal((await app.get("/api/trending")).body.tf, "5m");
    for (const p of ["/api/trending?tf=2m", "/api/discover?tf=1d", `/api/discover/${PAR}?tf=x`]) assert.deepEqual([(await app.get(p)).status, (await app.get(p)).body], [400, { error: "tf must be 1m, 5m, 30m or 1h" }], p);
    const d = await app.get("/api/discover?tf=1m");
    assert.deepEqual([d.status, d.body.tf, d.body.families[0].coins[0].tf.buyers >= 0], [200, "1m", true]);
    const one = await app.get(`/api/discover/${PAR}?tf=1h`);
    assert.deepEqual([one.status, one.body.state, one.body.coins[0].tf.buyers], [200, "live", 17]);
    const health = (await app.get("/api/health")).body;
    assert.deepEqual([typeof health.coinRows.held, health.coinRows.holders], ["number", null]);
  } finally { await app.close(); }
  w.close();
});

test("cost: one pass over 100 000 trades of the last hour runs in slices, records are O(1), and the buyer sets are let go", async (t) => {
  const w = world();
  const N = 100_000, COINS = 2_000;
  const mints = Array.from({ length: COINS }, (_, i) => mintN(10_000 + i, 3));
  // straight into the feed (no sqlite): the cost under test is the pass
  const t0 = performance.now();
  for (let i = 0; i < N; i++) w.rows.record({ mint: mints[i % COINS], time: NOW - 3599 + Math.floor((i * 3599) / N), isBuy: i % 3 !== 0, user: `u${i % 7_000}`, valueUsd: 1 + (i % 50), priceUsd: 1e-5 * (1 + (i % 7)) });
  const recMs = performance.now() - t0;
  w.clock.t = NOW * 1000;
  const t1 = performance.now();
  const snap = await w.rows.snap();
  const wall = performance.now() - t1;
  const s = w.rows.snapshot();
  assert.equal(s.held, N);
  assert.equal(snap.per.size, COINS);
  assert.ok(recMs / N < 0.02, `record: ${(recMs / N * 1000).toFixed(2)} µs per trade`);
  assert.ok(s.lastSnapMs < 2_000, `one pass: ${s.lastSnapMs} ms of CPU (wall ${wall.toFixed(0)} ms)`);
  assert.ok(s.maxSliceMs < 60, `longest slice ${s.maxSliceMs} ms`);
  for (const A of snap.per.values()) for (const T of A.tf) { assert.equal(T.w, null); assert.ok(T.holding >= 0 && T.holding <= T.buyers); }
  t.diagnostic(`one pass over ${N} trades: ${s.lastSnapMs} ms CPU, longest slice ${s.maxSliceMs} ms, record ${(recMs / N * 1000).toFixed(2)} us/trade`);
  const T = snap.per.get(mints[1]).tf[3];
  assert.ok(T.buys > 0 && T.buyers > 0 && T.buyers <= T.buys);
  w.close();
});

// ---------------------------------------------------------------- the Nov 20 2026 review: its measured cases

test("holding: the wallets that bought ($1+) in the window and have not sold since their first buy in it; trending ranks by it, then volume, then the mint", async () => {
  const w = world();
  const flip = w.coin(mintN(500), "FLIP"), kept = w.coin(mintN(501), "KEPT"), tie = w.coin(mintN(502), "TIE");
  w.trade(flip, "early", NOW - 1000);                                              // bought before the 5 minutes...
  w.trade(flip, "s", NOW - 250, { isBuy: false });                                 // a sale before its first buy takes nothing away
  for (let i = 0; i < 10; i++) w.trade(flip, `a${i}`, NOW - 200 + i);
  for (let i = 0; i < 6; i++) w.trade(kept, `k${i}`, NOW - 200 + i);
  for (let i = 0; i < 4; i++) w.trade(tie, `t${i}`, NOW - 200 + i);
  for (let i = 0; i < 7; i++) w.trade(flip, `a${i}`, NOW - 100 + i, { isBuy: false, usd: 0.5 }); // any sale counts, a partial one under $1 too
  w.trade(flip, "early", NOW - 90, { isBuy: false });                              // ...and sold inside them: no buyer of the 5 minutes
  w.trade(flip, "a0", NOW - 50);                                                   // buying again after selling does not bring a wallet back
  w.trade(flip, "s", NOW - 40);
  const snap = w.snap();
  const of = (m, tf) => { const t = w.rows.row(w.model.get(m), snap, tf).tf; return [t.buyers, t.holding]; };
  assert.deepEqual([of(flip, "5m"), of(kept, "5m"), of(tie, "5m")], [[11, 4], [6, 6], [4, 4]], "FLIP: a7-a9 and s still hold");
  assert.deepEqual([of(flip, "1h"), of(flip, "1m")], [[12, 4], [2, 2]], "over 1 h `early` is a buyer that sold; over 1m a0 and s bought and did not sell in it");
  const body = await w.rows.trending("5m");
  assert.deepEqual(body.rows.map((r) => [r.symbol, r.tf.buyers, r.tf.holding]), [["KEPT", 6, 6], ["FLIP", 11, 4], ["TIE", 4, 4]], "6 holding before 4; FLIP's larger volume before TIE; most buyers is not first");
  w.close();
});

test("holding goes by the trades' own times: rows read back from the chain arrive late, and an older sale does not cancel a later buy (an older buy still counts a later sale)", () => {
  const w = world();
  const fill = (mint, user, time, isBuy) => w.model.storeFilled({ sig: `F${mint.slice(-4)}${user}${time}`, mint, idx: 0, slot: 1, time, isBuy, user, baseAmount: "1000", quoteAmount: "1", priceQuote: 1, priceUsd: 1e-5, valueUsd: 5 });
  const a = w.coin(mintN(520), "LATE"), b = w.coin(mintN(521), "GAP"), c = w.coin(mintN(522), "TIE");
  // LATE: six wallets bought (seen live); their sales of a minute BEFORE were missed and are filled in afterwards
  for (let i = 0; i < 6; i++) w.trade(a, `h${i}`, NOW - 100 + i);
  for (let i = 0; i < 6; i++) fill(a, `h${i}`, NOW - 160, false);
  // GAP: the sales were seen live, the buys before them were missed: filled in, they are buyers that sold
  for (let i = 0; i < 4; i++) w.trade(b, `g${i}`, NOW - 50, { isBuy: false });
  for (let i = 0; i < 4; i++) fill(b, `g${i}`, NOW - 120, true);
  fill(b, "g0", NOW - 200, true); fill(b, "keep", NOW - 30, true); // an even earlier buy changes nothing; a wallet that only bought holds
  // TIE: a sale in the same second as the first buy counts as sold, whichever arrived first
  w.trade(c, "t0", NOW - 20); w.trade(c, "t0", NOW - 20, { isBuy: false });
  w.trade(c, "t1", NOW - 20, { isBuy: false }); w.trade(c, "t1", NOW - 20);
  w.trade(c, "t2", NOW - 20);
  const snap = w.snap();
  const of = (m, tf = "5m") => { const t = w.rows.row(w.model.get(m), snap, tf).tf; return [t.buyers, t.holding, t.buys, t.sells]; };
  assert.deepEqual([of(a), of(b), of(c)], [[6, 6, 6, 6], [5, 1, 6, 4], [3, 1, 3, 2]]);
  assert.deepEqual(of(a, "1m"), [0, 0, 0, 0], "nothing in the last minute");
  for (const A of snap.per.values()) for (const T of A.tf) assert.equal(T.w, null, "the wallet maps are let go");
  w.close();
});

test("trending over 30m and 1h: every coin with a $1+ buyer in that window, ranked by its buyers who have not sold in it; no 5-minute rule", async () => {
  const w = world();
  const done = w.coin(mintN(510), "DONE"), on = w.coin(mintN(511), "ON"), two = w.coin(mintN(512), "TWO"), old = w.coin(mintN(513), "OLD");
  for (const m of [done, on]) for (let i = 0; i < 10; i++) w.trade(m, `${m.slice(0, 3)}x${i}`, NOW - 1200 + i); // a burst 20 min ago
  for (const [u, s] of [["o1", -290], ["o2", -280], ["o3", -20]]) w.trade(on, u, NOW + s);
  w.trade(two, "t1", NOW - 30); w.trade(two, "t2", NOW - 25);
  for (let i = 0; i < 20; i++) w.trade(old, `old${i}`, NOW - 2400 + i); // 40 min ago: in the hour, not in the 30 minutes
  const at = async (tf) => { const b = await w.rows.trending(tf); return [b.rows.map((r) => r.symbol), b.candidates, b.floor5m]; };
  assert.deepEqual(await at("30m"), [["ON", "DONE", "TWO"], 3, 0], "DONE is listed by its 10 buyers of the 30 min although nobody bought it in the last 5");
  const b = await w.rows.trending("30m");
  assert.deepEqual([b.floor, b.rows[0].tf.buyers, b.rows[0].buyers5m], [0, 13, 3]);
  assert.deepEqual(await at("1h"), [["OLD", "ON", "DONE", "TWO"], 4, 0], "the hour's list ranks OLD's 20 buyers first");
  assert.deepEqual((await at("5m"))[0], ["ON", "TWO"], "the 5m list is every coin bought in it");
  w.close();
});

test("trending over 1m: only coins with 5+ buyers in the last 60 s; the list may be short or empty", async () => {
  const w = world();
  const five = w.coin(mintN(520), "FIVE"), four = w.coin(mintN(521), "FOUR");
  for (let i = 0; i < 3; i++) w.trade(four, `p${i}`, NOW - 100);
  for (let i = 0; i < 5; i++) w.trade(five, `f${i}`, NOW - 30);
  for (let i = 0; i < 4; i++) w.trade(four, `g${i}`, NOW - 30);
  let b = await w.rows.trending("1m");
  assert.deepEqual([b.floor, b.floor5m, b.candidates, b.rows.map((r) => [r.symbol, r.tf.buyers])], [FLOOR_1M, 0, 1, [["FIVE", 5]]], "4 buyers in the minute is under the floor");
  b = await w.rows.trending("5m");
  assert.deepEqual([b.floor, b.candidates, b.rows.map((r) => [r.symbol, r.tf.buyers])], [0, 2, [["FOUR", 7], ["FIVE", 5]]], "no floor on 5m");
  w.clock.t = (NOW + 40) * 1000;
  b = await w.rows.trending("1m");
  assert.deepEqual([b.candidates, b.rows], [0, []], "nobody with 5 in the last minute: an empty list, not one padded with one-buyer rows");
  w.close();
});

test("row facts: firstSeenAt for an undated coin (its first stored trade, remembered), graduated, thin only for a $1M+ cap on under 1 % real liquidity", () => {
  const w = world();
  const undated = w.coin(mintN(530), "NODATE", { createdAt: null }), dated = w.coin(mintN(531), "DATED");
  w.stored(undated, NOW - 2400, 1e-5); w.trade(undated, "u", NOW - 10); w.trade(dated, "u", NOW - 10);
  let r = w.row(undated);
  assert.deepEqual([r.createdAt, r.firstSeenAt, r.existing, w.row(dated).firstSeenAt], [null, NOW - 2400, true, null], "seen for 40 min at least; a dated coin has its age");
  // the trim deletes its oldest rows: the time first read stays (a later one would make "seen 40m+" shrink)
  w.db.db.prepare("DELETE FROM trades WHERE mint = ? AND time < ?").run(undated, NOW - 100);
  assert.deepEqual([w.row(undated).firstSeenAt, w.rows.stats.firstReads], [NOW - 2400, 1]);
  const never = w.coin(mintN(532), "NOTRADE", { createdAt: null });
  assert.equal(w.row(never).firstSeenAt, null, "no stored trade: unknown");
  const grad = w.coin(mintN(533, 2), "GRAD", { parent: null, extra: { migrated: true, poolQuote: "2000000000", realQuoteReserves: "0" } });
  assert.deepEqual([w.row(grad).graduated, w.row(dated).graduated], [true, false]);
  // caps of $2M (virtual quote 2e17) and $10K (1e15); real quote of $0 / $19 999 / $20 000
  const big = (i, real) => w.coin(mintN(540 + i), `BIG${i}`, { vq: "200000000000000000", extra: { realQuoteReserves: real } });
  const rows = [big(0, "0"), big(1, "1999900000000000"), big(2, "2000000000000000"), dated].map((m) => w.row(m));
  assert.deepEqual(rows.map((x) => [x.mcapUsd, x.liqUsd, x.thin]), [[2_000_000, 0, true], [2_000_000, 19_999, true], [2_000_000, 20_000, false], [10_000, 0, false]],
    "over 100x: thin; exactly 100x is not; a $10K child sold back to its start has no real reserves either and is not flagged");
  w.close();
});

test("GET /api/stories: the trending rows as cards (a waking family, a post coins link across parents), the loose rows, bot dust apart; trending and discover unchanged beside it", async () => {
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const links = (mint, id) => w.model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img-${mint.slice(0, 4)}`, description: null, twitter: `https://x.com/anyone/status/${id}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  const T0 = K0 * B, X = idAt(T0 - 600, 1), BAD = idAt(T0 - 500, 2), UNSEEN = idAt(T0 - 400, 3);
  // PAR wakes: 50 wallets on its three old children
  const E = [0, 1, 2].map((i) => w.coin(mintN(190 + i), `E${i}`));
  for (let i = 0; i < 50; i++) w.trade(E[i % 3], `w${i}`, T0 + i);
  // two SOL roots and a coin under another parent link post X; one links a post that is gone (404), one a post nothing is stored of
  const Q = w.coin(mintN(2, 1), "QPAR", { parent: null, createdAt: OLD - DAY });
  const R = [w.coin(mintN(200), "R0", { parent: null }), w.coin(mintN(201), "R1", { parent: null }), w.coin(mintN(202), "R2", { parent: Q })];
  for (const m of R) links(m, X);
  const F = w.coin(mintN(203), "FLAG", { parent: null }), U = w.coin(mintN(204), "UNSEEN", { parent: null });
  links(F, BAD); links(U, UNSEEN);
  const L = w.coin(mintN(205), "LOOSE", { parent: null }), TINY = w.coin(mintN(206), "TINY", { parent: null });
  for (let i = 0; i < 4; i++) w.trade(R[0], `r0${i}`, T0 + 60 + i, { usd: 20 });
  for (let i = 0; i < 2; i++) w.trade(R[1], `r1${i}`, T0 + 60 + i, { usd: 20 });
  w.trade(R[2], "r2", T0 + 61, { usd: 20 });
  w.trade(R[1], "r00", T0 + 65, { usd: 20 }); // a wallet of R0 buys R1 too: one buyer of the card, two of the rows
  w.trade(R[2], "cheap", T0 + 66, { usd: 0.5 }); // under $1: no buyer anywhere
  const UN = w.coin(mintN(207), "UNTRK", { parent: null, tracked: false });
  w.trade(UN, "un0", T0 + 64, { usd: 20 }); // a coin Spore does not track: its wallet is no tracked buyer
  for (const m of [F, U, L]) w.trade(m, `o${m.slice(0, 4)}`, T0 + 62, { usd: 30 });
  for (let i = 0; i < 3; i++) w.trade(TINY, `t${i}`, T0 + 63, { usd: 2 });
  const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "big news", flagged: false }], [BAD, { id: BAD, state: "none", handle: null, text: null }]]);
  const asked = [];
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: (id) => (records.has(id) ? "cached" : "ok"), want: (id, o) => { asked.push([id, o?.low, o?.reserve]); return "ok"; }, state: () => "wait", snapshot: () => ({}), start() {}, stop() {} };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  w.clock.t = (T0 + 100) * 1000;
  const app = await serveApp(w);
  try {
    const s = await app.get("/api/stories");
    assert.deepEqual([s.status, s.headers.get("cache-control"), Object.keys(s.body)], [200, "public, max-age=5", ["asOf", "tf", "floor", "floor5m", "candidates", "cards", "loose", "dust", "hidden", "tagging", "themes", "siteBuyers"]]);
    const b = s.body;
    // no narrative tagger runs here: the body says so and nothing else changes
    assert.deepEqual([b.tagging, b.themes], [{ on: false, tagged: 0, pending: 0, capped: false }, []]);
    assert.ok(!JSON.stringify(b).includes('"narrative"') && !JSON.stringify(b).includes('"isNew"'));
    assert.deepEqual((await app.get("/api/health")).body.narrTags, { on: false });
    assert.deepEqual([b.asOf, b.tf, b.floor, b.floor5m, b.candidates, b.hidden], [T0 + 100, "5m", 0, 0, 10, { dust: 1, cards: 0, loose: 0, rows: 0 }]);
    assert.deepEqual(b.cards.map((c) => [c.kind, c.key, c.buyers5m, c.coinsN, c.coins.map((r) => r.symbol)]), [
      ["family", PAR, 50, 3, ["E0", "E1", "E2"]],
      ["post", X, 8, 3, ["R0", "R1", "R2"]],
    ]);
    assert.deepEqual(b.cards.map((c) => c.buyers), [50, 7], "each card counts its distinct $1+ wallets once (r00 bought two of its coins)");
    assert.equal(b.siteBuyers, 50 + 4 + 2 + 1 + 1 + 3, "the site: every distinct $1+ wallet of a tracked coin, counted once (r00 once; one wallet bought FLAG, UNSEEN and LOOSE; $0.5 not; the untracked coin's wallet not)");
    assert.ok(b.cards.every((c) => c.buyers <= b.siteBuyers));
    const [fam, post] = b.cards;
    assert.deepEqual([fam.post, fam.family.mint, fam.family.symbol, typeof fam.family.image, fam.family.startedAt >= T0 && fam.family.startedAt <= T0 + 100], [null, PAR, "PAR", "string", true]);
    assert.deepEqual([post.post, post.family], [{ id: X, handle: "poster", text: "big news", at: T0 - 600, url: postUrl(X) }, null]);
    assert.deepEqual(b.loose.map((r) => r.symbol).sort(), ["FLAG", "LOOSE", "UNSEEN"], "a gone post and one nothing is stored of make no card");
    assert.deepEqual(b.dust.map((r) => [r.symbol, r.reason, r.safety.state]), [["TINY", "tiny", "unknown"]]);
    assert.ok(asked.some(([id, low, reserve]) => id === UNSEEN && low === false && reserve === POST_RESERVE), "the unstored post of a top row is asked for at full priority, keeping the coin-page reserve");
    // every row is a trending row: the same fields, the safety facts filled
    const t = (await app.get("/api/trending")).body;
    const all = [...b.cards.flatMap((c) => c.coins), ...b.loose, ...b.dust];
    assert.deepEqual(all.map((r) => r.mint).sort(), t.rows.map((r) => r.mint).sort(), "under 50 candidates: the very coins trending lists, each once");
    const tr = t.rows.find((r) => r.mint === R[2]), { storyLine, why, deployer, ...sr } = post.coins[2];
    assert.deepEqual(sr, tr);
    assert.deepEqual(why, { how: "post", ref: "poster" }, "a card's coin row says why it is in the card (lib/stories.mjs)");
    assert.deepEqual([sr.parent.mint, sr.safety.state, Object.keys(b.dust[0]).filter((k) => !(k in tr))], [Q, "unknown", ["reason", "storyLine", "deployer"]]);
    assert.deepEqual(deployer, { wallet: "CR", short: "CR", launches24h: 0 }, "each row names its launching wallet (the test coins' creator)");
    assert.deepEqual([b.cards.map((c) => c.rank), b.loose.map((r) => r.rank).sort()], [[0, 1], [2, 3, 4]], "cards and single coins ranked on one list (the family's 50 buyers, the post's 7, then the loose coins)");
    // every row the body lists carries its story line, never blank; with no tagger it is the server's own: here a
    // picture and a post of two words (too few to quote), neither read by a model
    assert.deepEqual(storyLine, { subject: "R2 coin", happened: "Not read yet: its picture and post", keys: [], by: "server", source: "name" });
    assert.ok(all.every((r) => r.storyLine && r.storyLine.subject && r.storyLine.happened), "no row without a line");
    assert.equal(all.find((r) => r.symbol === "LOOSE").storyLine.happened, "Not read yet: its picture");
    // the family card has no post: its coins head it; none says more than its name, so the header says that (no counted sentence)
    assert.deepEqual(fam.line, { subject: "$PAR", happened: "Not read yet: what these coins say", kind: "thin", by: "server", quote: false, chips: [] });
    // a worded post with the post lines off: never without a header. Its poster's words are too few to quote and no coin
    // says more than its name, so the coins' name-only header (the page shows the poster's words under it)
    assert.deepEqual(post.line, { subject: "R0 coin", happened: "Not read yet: what these coins say", kind: "thin", by: "server", quote: false, chips: [] });
    // the other timeframes and the 400; discover still lists the family
    assert.deepEqual([(await app.get("/api/stories?tf=1h")).body.tf, (await app.get("/api/stories?tf=1h")).body.floor5m, (await app.get("/api/stories?tf=2m")).status], ["1h", 0, 400]);
    assert.deepEqual((await app.get("/api/discover")).body.families.map((f) => f.parent.mint), [PAR]);
    assert.equal((await app.get("/api/health")).body.coinRows.storiesBuilt, 2);
    // STORY_POST_UNREAD: LOOSE links the post nothing is stored of too. Shadow counts it, on makes it one story
    links(L, UNSEEN);
    const again = async (heads) => { w.rows.attach({ heads }); w.clock.t += 6_000; w.wk.forget(); w.rows.story.clear(); return (await app.get("/api/stories")).body; };
    const sh = await again({ fresh: false, unread: "shadow" });
    assert.ok(!sh.cards.some((c) => c.key === UNSEEN), "shadow: no card");
    assert.deepEqual((await app.get("/api/health")).body.coinRows.storyHeads.last.unread, { mode: "shadow", posts: 1, coins: 2, loose: 2 });
    const on = await again({ fresh: false, unread: "on" });
    const uc = on.cards.find((c) => c.key === UNSEEN);
    assert.deepEqual([uc?.kind, uc?.coins.map((r) => r.symbol).sort(), uc?.post], ["post", ["LOOSE", "UNSEEN"], { id: UNSEEN, handle: null, text: "", at: T0 - 400, url: postUrl(UNSEEN), unread: true }]);
    assert.ok(on.loose.some((r) => r.symbol === "FLAG"), "a gone post still makes no card");
    // BURST_DATED and STANDING_AFFAIRS alone attach the heads; health carries their counters
    await again({ fresh: false, unread: "off", dated: "shadow", affairs: "on" });
    const hs = (await app.get("/api/health")).body.coinRows.storyHeads;
    assert.deepEqual([hs.dated, hs.undatedWould, hs.undatedHeld, hs.affairs, hs.affairNarratives], ["shadow", 0, 0, "on", 0]);
    // SAME_NAME: shadow counts on the 5m build (health coinRows.sameName), the page unchanged; off: no counters
    const before = await again({ fresh: false, unread: "off", dated: "shadow", affairs: "on" });
    w.rows.attach({ sameName: "shadow" });
    const snPage = await again({ fresh: false, unread: "off", dated: "shadow", affairs: "on" });
    assert.deepEqual(snPage.cards.map((c) => [c.key, c.coins.map((r) => r.mint)]), before.cards.map((c) => [c.key, c.coins.map((r) => r.mint)]));
    const sn = (await app.get("/api/health")).body.coinRows.sameName;
    assert.deepEqual([sn.mode, sn.builds, sn.groups, sn.coinsWouldMove, sn.cardsWouldMerge, sn.guardCut, sn.nameOnly, sn.last, sn.errors], ["shadow", 1, 0, 0, 0, 0, 0, [], 0]);
    w.rows.attach({ sameName: "off" });
    assert.equal((await app.get("/api/health")).body.coinRows.sameName, undefined);
    await again({ fresh: false, unread: "off", dated: "bogus", affairs: "off" });
    assert.equal((await app.get("/api/health")).body.coinRows.storyHeads, undefined, "nothing on: no heads");
    w.rows.attach({ heads: null });
    assert.equal((await app.get("/api/health")).body.coinRows.storyHeads, undefined);
  } finally { await app.close(); }
  w.close();
});

test("stories: a waking family whose chosen post may be shown joins that post's card (over 1 h too)", async () => {
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X = idAt(T0 - 600, 1);
  const E = [0, 1, 2].map((i) => w.coin(mintN(190 + i), `E${i}`));
  for (const m of E.slice(0, 2)) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (let i = 0; i < 51; i++) w.trade(E[i % 3], `w${i}`, T0 + i);
  const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "big news", flagged: false }]]);
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "cached", state: () => "idle", snapshot: () => ({}), start() {}, stop() {} };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  w.clock.t = (T0 + 100) * 1000;
  let b = await w.rows.stories("1h");
  assert.deepEqual(b.cards.map((c) => [c.kind, c.key, c.post.handle, c.family.mint, c.buyers5m, c.coinsN]), [["post", X, "poster", PAR, 51, 3]], "E2 links nothing: it comes with its family");
  assert.equal(await w.rows.stories("1h"), b, "served while the snapshot is current");
  // the post is deleted (404): the family keeps a card, without the post
  records.set(X, { id: X, state: "none", handle: null, text: null });
  w.wk.forget();
  b = await w.rows.stories("1h");
  assert.deepEqual(b.cards.map((c) => [c.kind, c.key, c.post, c.coinsN]), [["family", PAR, null, 3]]);
  w.close();
});

test("POST_PUSH: a post stored after a stories build is in the body read once postStored settles; a post no body shows builds nothing", async () => {
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X = idAt(T0 - 600, 1);
  const E = [0, 1, 2].map((i) => w.coin(mintN(190 + i), `E${i}`));
  for (const m of E.slice(0, 2)) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (let i = 0; i < 51; i++) w.trade(E[i % 3], `w${i}`, T0 + i);
  const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "old words", flagged: false }]]);
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "cached", state: () => "idle", snapshot: () => ({}), start() {}, stop() {} };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  w.clock.t = (T0 + 100) * 1000;
  const b0 = await w.rows.stories("1h", { stale: true });
  assert.equal(b0.cards[0].post.text, "old words");
  assert.equal(w.rows.postStored("1990000000000000777"), null, "no body shows it");
  records.set(X, { id: X, state: "ok", handle: "poster", text: "new words", flagged: false });
  assert.equal(await w.rows.stories("1h", { stale: true }), b0, "without it the snapshot's body is served unchanged");
  const p = w.rows.postStored(X);
  assert.ok(p && typeof p.then === "function");
  await p;
  const b1 = await w.rows.stories("1h", { stale: true });
  assert.equal(b1.cards[0].post.text, "new words", "the read on the event finds the post");
  assert.deepEqual(w.rows.snapshot().postPush, { asked: 2, shown: 1, builds: 1, errors: 0 });
  w.close();
});

test("stories with post lines: a listed card that shows a post offers it with its coins (the one that links it first), and carries `line` from the next build; nothing else changes", async () => {
  const { PostLines } = await import("../lib/post-lines.mjs");
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X = idAt(T0 - 600, 1);
  const E = [0, 1, 2].map((i) => w.coin(mintN(190 + i), `E${i}`));
  for (const m of E.slice(0, 2)) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: "Deployed using https://j7tracker.io", twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (let i = 0; i < 51; i++) w.trade(E[i % 3], `w${i}`, T0 + i);
  const TEXT = "big news: a wizard cat walks across a wide stage tonight https://t.co/Ab12";
  const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: TEXT, flagged: false }]]);
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "cached", state: () => "idle", snapshot: () => ({}), start() {}, stop() {} };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  w.clock.t = (T0 + 100) * 1000;
  const plain = await w.rows.stories("1h");
  // without post lines a card is headed all the same: no coin says more than its name (its quote of the post is not
  // used: the server's own line quotes that post under the card's subject)
  const OWN = { subject: "$E0", happened: "big news: a wizard cat walks across a wide stage tonight", kind: "thin", by: "server", quote: true, chips: [] };
  assert.deepEqual(plain.cards[0].line, OWN, "without post lines a card is headed all the same");
  const calls = [];
  const client = async () => ({ messages: { create: async (req) => { calls.push(req); return { stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 }, content: [{ type: "text", text: JSON.stringify({ posts: [{ n: 1, subject: "Big news", happened: "Poster says there is big news", kind: "claim", keys: ["big news", "not in it"] }] }) }] }; } } });
  const lines = new PostLines({ db: w.model.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1 }, on: true, clientFactory: client, now: w.clock.now, fillMs: 0, log: quiet });
  w.rows.attach({ lines });
  w.wk.forget(); w.rows.story.clear();
  let b = await w.rows.stories("1h");
  assert.deepEqual([b.cards.length, b.cards[0].line, "quoted" in b.cards[0], lines.pending()], [1, OWN, false, 1], "offered, not written yet: the server's own line meanwhile, never a card without a header");
  await lines.pump();
  const sent = JSON.parse(calls[0].messages[0].content.split("<posts>\n")[1].split("\n</posts>")[0]);
  assert.deepEqual(sent, [{ n: 1, post: { by: "poster", text: "big news: a wizard cat walks across a wide stage tonight", age_days: 0 }, coins: [{ name: "E0 coin", symbol: "E0", parent: "PAR" }, { name: "E1 coin", symbol: "E1", parent: "PAR" }, { name: "E2 coin", symbol: "E2", parent: "PAR" }] }], "the coin that links the post first; no link, no launch tool's line");
  w.wk.forget(); w.rows.story.clear();
  b = await w.rows.stories("1h");
  assert.deepEqual(b.cards[0].line, { subject: "Big news", happened: "Poster says there is big news", kind: "claim", by: "model", quote: false, chips: ["ai"], keys: ["big news"] }, "the key phrases the server kept ride on the line (a phrase not in the sentence is dropped)");
  const { line, ...rest } = b.cards[0], { line: _plainLine, ...plainRest } = plain.cards[0];
  assert.deepEqual(rest, plainRest, "every other field as without post lines");
  assert.equal(calls.length, 1);
  lines.stop();
  w.close();
});

test("stories with post lines: a post of a few words is not sent to a model (the server writes the card's line); with its quoted post read it is, and the card carries `quoted`; a card without a post is headed by its coins' story lines", async () => {
  const { PostLines } = await import("../lib/post-lines.mjs");
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X = idAt(T0 - 600, 1), Q = idAt(T0 - 9000, 2);
  const E = [0, 1, 2].map((i) => w.coin(mintN(190 + i), `E${i}`));
  for (const m of E.slice(0, 2)) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (let i = 0; i < 51; i++) w.trade(E[i % 3], `w${i}`, T0 + i);
  const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "Sending 10%https://t.co/Ab12", flagged: false }]]);
  let quote = { state: "wait", kind: null, host: null, quoted: null, chain: null };
  const asked = [];
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "cached", state: () => "idle", snapshot: () => ({}), start() {}, stop() {}, quoteOf: (id, o) => { asked.push([id, o ?? null]); return quote; } };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  w.clock.t = (T0 + 100) * 1000;
  const calls = [];
  const client = async () => ({ messages: { create: async (req) => { calls.push(req); return { stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 }, content: [{ type: "text", text: JSON.stringify({ posts: [{ n: 1, subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a stage", kind: "claim" }] }) }] }; } } });
  const lines = new PostLines({ db: w.model.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1 }, on: true, clientFactory: client, now: w.clock.now, fillMs: 0, log: quiet });
  w.rows.attach({ lines });
  const build = async () => { w.wk.forget(); w.rows.story.clear(); return (await w.rows.stories("1h")).cards[0]; };
  // the link is not read yet: nothing is sent, and "Sending 10%" is never shown as a story meanwhile
  // the coins' story lines head it (no counted sentence): none has more than its name, nothing is read by a model yet
  const OWN = { subject: "$PAR", happened: "Not read yet: what these coins say", kind: "thin", by: "server", quote: false, chips: [] };
  let c = await build();
  assert.deepEqual([c.kind, c.coinsN, c.line, "quoted" in c, lines.pending()], ["post", 3, OWN, false, 0]);
  assert.deepEqual(asked.at(-1), [X, null], "the quoted post is asked for (lib/xposts.mjs queues the reads)");
  // the link leads to an article: nothing to read, the server's line stays, and no model is asked
  quote = { state: "ok", kind: "article", host: "x.com", quoted: null, chain: null };
  c = await build();
  await lines.pump();
  assert.deepEqual([c.line, lines.pending(), calls.length, lines.snapshot().served > 0], [OWN, 0, 0, true]);
  // the link leads to a post that could be read: it comes with the card, the model is asked with it
  quote = { state: "ok", kind: "post", host: null, quoted: { id: Q, handle: "quotedone", text: "a wizard cat walked across a stage https://t.co/zz", at: T0 - 9000 }, chain: null };
  c = await build();
  assert.deepEqual([c.line, lines.pending()], [OWN, 1], "the server's line while the model's is awaited");
  assert.deepEqual(c.quoted, { id: Q, handle: "quotedone", text: "a wizard cat walked across a stage https://t.co/zz", at: T0 - 9000, url: `https://x.com/i/status/${Q}` });
  await lines.pump();
  const sent = JSON.parse(calls[0].messages[0].content.split("<posts>\n")[1].split("\n</posts>")[0]);
  assert.deepEqual([sent[0].post.text, sent[0].quoted, "link_kind" in sent[0]], ["Sending 10%", { by: "quotedone", text: "a wizard cat walked across a stage", age_days: 0, year: new Date((T0 - 9000) * 1000).getUTCFullYear() }, false]);
  c = await build();
  assert.deepEqual(c.line, { subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a stage", kind: "claim", by: "model", quote: false, chips: ["ai", "via_quoted"] });
  assert.equal(c.quoted.id, Q);
  assert.equal(w.model.db.lineGet(X).quotedId, Q);
  assert.equal(calls.length, 1);
  // the post is deleted (404): the family keeps a card without a post, headed by its coins' story lines (no counted sentence)
  records.set(X, { id: X, state: "none", handle: null, text: null });
  c = await build();
  assert.deepEqual([c.kind, c.post, c.line.subject, c.line.by, c.line.happened.match(/^(?:No story yet|Not read yet)/) != null, "n" in c.line, "quoted" in c], ["family", null, "$PAR", "server", true, false, false]);
  assert.deepEqual(c.coins.slice(0, 2).map((r) => r.storyLine.happened), ["No story yet", "No story yet"], "a deleted post is no post of the coin's own");
  assert.equal(calls.length, 1, "no model call for any of the server's lines");
  lines.stop();
  w.close();
});

test("stories with post lines: over the real post fetcher the post's link is read (one redirect, not followed), the quoted post comes through the embed call, and the model is asked with it", async () => {
  const { PostLines } = await import("../lib/post-lines.mjs");
  const { XPosts } = await import("../lib/xposts.mjs");
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X = idAt(T0 - 600, 1), Q = idAt(T0 - 9000, 2);
  const E = [0, 1, 2].map((i) => w.coin(mintN(190 + i), `E${i}`));
  for (const m of E.slice(0, 2)) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (let i = 0; i < 51; i++) w.trade(E[i % 3], `w${i}`, T0 + i);
  w.clock.t = (T0 + 100) * 1000;
  const embed = (id, handle, p) => new Response(JSON.stringify({ url: `https://twitter.com/${handle}/status/${id}`, author_url: `https://twitter.com/${handle}`, html: `<blockquote><p>${p}</p>&mdash; x (@${handle})</blockquote>` }), { status: 200 });
  const seen = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    seen.push(`${u.hostname}${u.hostname === "t.co" ? u.pathname : ""}:${init.redirect}`);
    if (u.hostname === "t.co") return { status: 301, headers: new Headers({ location: `https://x.com/quotedone/status/${Q}` }), body: { cancel: async () => {} } };
    const id = u.searchParams.get("url").split("/").pop();
    return id === X ? embed(X, "poster", "Sending 10%<a href=\"https://t.co/Ab12\">https://t.co/Ab12</a>") : embed(Q, "quotedone", "a wizard cat walked across a stage");
  };
  const posts = new XPosts({ perMin: 6000, db: w.model.db, fetch, now: w.clock.now, sleep: async (ms) => { w.clock.t += ms; }, log: quiet });
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  const calls = [];
  const client = async () => ({ messages: { create: async (req) => { calls.push(req); return { stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 }, content: [{ type: "text", text: JSON.stringify({ posts: [{ n: 1, subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a stage", kind: "claim" }] }) }] }; } } });
  const lines = new PostLines({ db: w.model.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1 }, on: true, clientFactory: client, now: w.clock.now, fillMs: 0, log: quiet });
  w.rows.attach({ lines });
  const build = async () => { w.wk.forget(); w.rows.story.clear(); const b = await w.rows.stories("1h"); await posts.idle(); return b.cards[0]; };
  // Build after build, as a page polls: the post's text is read, then its link's redirect, then the quoted post; the
  // model is asked once that is there. Until then a card that shows the post carries the server's own line, and the
  // poster's fee line is never the story.
  let c = null, own = 0;
  for (let i = 0; i < 8 && c?.line?.by !== "model"; i++) {
    c = await build();
    if (c?.post && c.line?.by === "server") { own++; assert.deepEqual([c.line.subject, c.line.happened, c.line.chips], ["$PAR", "Not read yet: what these coins say", []]); }
    await lines.pump();
  }
  assert.ok(own >= 1, "the server's own line while the link and the quoted post were read");
  assert.deepEqual(seen, ["publish.x.com:error", "t.co/Ab12:manual", "publish.x.com:error"]);
  assert.deepEqual([c.kind, c.post.text, c.quoted.id, c.quoted.handle, c.quoted.text, c.quoted.url], ["post", "Sending 10%https://t.co/Ab12", Q, "quotedone", "a wizard cat walked across a stage", `https://x.com/i/status/${Q}`]);
  assert.deepEqual(c.line, { subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a stage", kind: "claim", by: "model", quote: false, chips: ["ai", "via_quoted"] });
  const sent = JSON.parse(calls[0].messages[0].content.split("<posts>\n")[1].split("\n</posts>")[0]);
  assert.deepEqual([sent[0].post.text, sent[0].quoted.by, sent[0].quoted.text], ["Sending 10%", "quotedone", "a wizard cat walked across a stage"]);
  assert.deepEqual([calls.length, seen.length, w.model.db.linkGet(X).toId, w.model.db.lineGet(X).quotedId], [1, 3, Q, Q], "one model request, three requests to X in all, and both are stored");
  lines.stop(); posts.stop();
  w.close();
});

/**
 * A world for the post-line cards: SOL-root coins that link posts, a fake post reader whose `quoteOf` answers from
 * `quotes` (post id → what lib/xposts.mjs quoteOf would say; "none" otherwise), and the post lines over a fake model
 * (`answer(card)`: the entry for one sent card). `card(tag, text, { one, copy })` makes the coins of one card: two rows
 * (`<TAG>A` with 5 buyers, which leads, and `<TAG>B` with 3), with `one` a single coin `<TAG>`, with `copy` ONE row
 * with a copy folded under it (the same ticker and image); it returns the post's id. `build()` is one stories build: card key → card.
 */
async function lineWorld(answer = () => null) {
  const { PostLines } = await import("../lib/post-lines.mjs");
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, records = new Map(), quotes = new Map(), mints = new Map(), calls = [];
  const NONE = { state: "none", kind: null, host: null, quoted: null, chain: null, retry: false };
  let seq = 0;
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "cached", state: () => "idle", snapshot: () => ({}), start() {}, stop() {}, quoteOf: (id) => quotes.get(id) ?? NONE };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  const coin = (sym, id, buyers, parent = null) => {
    const m = w.coin(mintN(300 + seq++), sym, { parent });
    if (id) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: `https://ipfs.io/ipfs/img-${sym}`, description: null, twitter: `https://x.com/a/status/${id}`, telegram: null, website: null, fetchedAt: 1, ok: true });
    for (let k = 0; k < buyers; k++) w.trade(m, `b${seq}_${k}`, T0 + 60 + k, { usd: 20 });
    return m;
  };
  const card = (tag, text, { one = false, copy = false } = {}) => {
    const id = idAt(T0 - 600, seq + 1), T = tag.toUpperCase();
    records.set(id, { id, state: "ok", handle: "poster", text, flagged: false });
    mints.set(tag, one ? [coin(T, id, 5)] : copy ? [coin(T, id, 5), coin(T, id, 3)] : [coin(`${T}A`, id, 5), coin(`${T}B`, id, 3)]);
    return id;
  };
  const client = async () => ({ messages: { create: async (req) => {
    const sent = JSON.parse(req.messages[0].content.split("<posts>\n")[1].split("\n</posts>")[0]);
    calls.push(sent);
    return { stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 }, content: [{ type: "text", text: JSON.stringify({ posts: sent.map((p) => ({ n: p.n, ...answer(p) })).filter((e) => e.kind) }) }] };
  } } });
  const lines = new PostLines({ db: w.model.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1 }, on: true, clientFactory: client, now: w.clock.now, perMin: 600, fillMs: 0, log: quiet });
  w.rows.attach({ lines });
  w.clock.t = (T0 + 100) * 1000;
  const build = async () => { w.wk.forget(); w.rows.story.clear(); return new Map((await w.rows.stories("1h")).cards.map((c) => [c.key, c])); };
  /** The model's turn: every waiting request, the fake clock a step on between them. */
  const pump = async (times = 6) => { for (let i = 0; i < times; i++) { await lines.pump(); w.clock.t += 100; } };
  const quoted = (n, text = "a wizard cat walked across a wide stage") => ({ id: idAt(T0 - 9000, 500 + n), handle: `quoted${n}`, text, at: T0 - 9000 });
  return { w, T0, idAt, lines, records, quotes, mints, calls, coin, card, build, pump, quoted, close: () => { lines.stop(); w.close(); } };
}
const tagOfCard = (p) => p.post.text.split(":")[0];
/** A post of more than 8 words that starts with `tag`. */
const LONG = (tag) => `${tag}: a cat in a wizard hat walks across a wide stage`;

test("stories with post lines: a card of ONE row is a single coin, with or without copies folded under it: nothing to quote is the coin's own story line, a quotable post keeps its quote", async () => {
  const L = await lineWorld();
  const { card, coin, build, quotes, lines, calls } = L;
  // single coins: a fee line whose link came back empty, a bare link to a website, a short post that says something
  const noise = card("noise", "SENDING 5%https://t.co/9IXTi6yoBB", { one: true }), link = card("link", "https://t.co/oAQHWDkJWU", { one: true }), says = card("says", "the bears are done for this week", { one: true });
  // the same three with a copy folded under the row (same ticker and image, both link the post)
  const cNoise = card("cnoise", "Sending 10%https://t.co/Ig0v1Mdtkc", { copy: true }), cLink = card("clink", "https://t.co/oAQHWDkJWV", { copy: true }), cSays = card("csays", "a hippo was born at the zoo", { copy: true });
  quotes.set(noise, { state: "unread", kind: null, host: null, quoted: null, chain: null, retry: false });
  quotes.set(cNoise, { state: "unread", kind: null, host: null, quoted: null, chain: null, retry: true });
  for (const id of [link, cLink]) quotes.set(id, { state: "ok", kind: "website", host: "example.org", quoted: null, chain: null, retry: false });
  // a waking family whose ONE row has two copies, and no post (three WHITED under PAR: a family wakes with three coins)
  const fam = [coin("WHITED", null, 20, PAR), coin("WHITED", null, 18, PAR), coin("WHITED", null, 17, PAR)];
  const cards = await build();
  const shape = (c) => [c.kind, c.coins.length, c.coins[0].copies?.length ?? 0, c.coinsN];
  assert.deepEqual([noise, link, says].map((id) => shape(cards.get(id))), [["post", 1, 0, 1], ["post", 1, 0, 1], ["post", 1, 0, 1]]);
  assert.deepEqual([cNoise, cLink, cSays].map((id) => shape(cards.get(id))), [["post", 1, 1, 2], ["post", 1, 1, 2], ["post", 1, 1, 2]], "one row with a copy under it: two coins");
  // nothing to quote: the coin's own story line heads it (here "No story stated" or "Not read yet", never blank and never a counted sentence)
  for (const id of [noise, link, cNoise, cLink]) {
    const c = cards.get(id);
    assert.deepEqual([c.line.by, c.line.quote, c.line.subject, c.line.happened], ["server", false, c.coins[0].storyLine.subject, c.coins[0].storyLine.happened], L.records.get(id).text);
    assert.ok(c.line.happened.match(/^(?:No story yet|Not read yet)/) != null);
  }
  // a quotable post keeps its quote under the coin's own name, also on a row with a copy (never "Both coins are named ...")
  assert.deepEqual(cards.get(says).line, { subject: "$SAYS", happened: "the bears are done for this week", kind: "thin", by: "server", quote: true, chips: [] });
  assert.deepEqual(cards.get(cSays).line, { subject: "$CSAYS", happened: "a hippo was born at the zoo", kind: "thin", by: "server", quote: true, chips: [] });
  // no post: a family of one row (with its copies) is headed by that row's story line, not "All 3 coins are named Whited"
  const f = cards.get(PAR);
  assert.deepEqual([f.kind, f.post, f.coins.length, f.coins[0].copies.length, f.coinsN, f.line.subject, f.line.happened], ["family", null, 1, 2, 3, f.coins[0].storyLine.subject, f.coins[0].storyLine.happened]);
  assert.ok(fam.includes(f.coins[0].mint));
  assert.equal(JSON.stringify([...cards.values()].map((c) => c.line ?? null)).includes("coins are named"), false, "no counted sentence anywhere on this page");
  await L.pump();
  assert.deepEqual([calls.length, lines.pending()], [0, 0], "no model is asked for any of them");
  L.close();
});

test("stories with post lines: a post settled thin or refused gets the server's own line; a mismatch line is carried only by the coin it was written for", async () => {
  // the model: nothing stated in "thin"; a name no text has for "bad", both times
  const L = await lineWorld((p) => (tagOfCard(p) === "thin" ? { subject: "THINA coin", happened: "", kind: "thin" } : tagOfCard(p) === "bad" ? { subject: "Elon Musk", happened: "Elon Musk walks across a wide stage", kind: "event" } : { subject: "Wizard cat", happened: "A cat in a wizard hat walks across a wide stage", kind: "event" }));
  const { w, T0, card, build, lines, calls, mints } = L;
  const thin = card("thin", LONG("thin")), bad = card("bad", LONG("bad")), mine = card("mine", LONG("mine")), other = card("other", LONG("other"));
  // a mismatch line says the post does not name THE COIN IT WAS WRITTEN FOR: stored for the card's lead coin, and for another coin
  const mis = { subject: "Cented", happened: "Poster asks if Cented sent to the wrong person", kind: "mismatch", state: "ok", asks: 1, model: "claude-haiku-5-5", at: T0, source: "post", quotedId: null, chainId: null, chips: ["ai", "mismatch"], rulesV: 4 }; // written under the current line rules: no restyle re-ask
  w.model.db.lineSet({ postId: mine, ...mis, coin: mints.get("mine")[0] });
  w.model.db.lineSet({ postId: other, ...mis, coin: "SomeOtherCoinsMint" });
  let cards = await build();
  assert.deepEqual([thin, bad].map((id) => cards.get(id).line), [
    { subject: "$THINA", happened: "thin: a cat in a wizard hat walks across a wide stage", kind: "thin", by: "server", quote: true, chips: [] },
    { subject: "$BADA", happened: "bad: a cat in a wizard hat walks across a wide stage", kind: "thin", by: "server", quote: true, chips: [] },
  ], "a longer post waits for the model, headed meanwhile by the server's own line (no coin says more than its name)");
  assert.equal(lines.pending(), 2);
  await L.pump(12);
  assert.deepEqual([lines.stateOf(thin), lines.stateOf(bad), calls.length, calls.flat().filter((p) => p.fix).length], ["thin", "rejected", 2, 1], "the batch, then the refused line once more alone with the reason");
  cards = await build();
  // settled without a line: the server's own (here the poster's words in quote marks), no AI chip, and no second request
  assert.deepEqual(cards.get(thin).line, { subject: "$THINA", happened: LONG("thin"), kind: "thin", by: "server", quote: true, chips: [] });
  assert.deepEqual(cards.get(bad).line, { subject: "$BADA", happened: LONG("bad"), kind: "thin", by: "server", quote: true, chips: [] });
  assert.equal(JSON.stringify(cards.get(bad)).includes("Elon"), false, "nothing of the refused line reaches the card");
  // the mismatch line: on its own coin's card as written; on another coin's card the server's line
  assert.deepEqual(cards.get(mine).line, { subject: "Cented", happened: "Poster asks if Cented sent to the wrong person", kind: "mismatch", by: "model", quote: false, chips: ["ai", "mismatch"] });
  assert.deepEqual(cards.get(other).line, { subject: "$OTHERA", happened: LONG("other"), kind: "thin", by: "server", quote: true, chips: [] });
  await L.pump();
  assert.deepEqual([calls.length, lines.pending()], [2, 0], "none of them is asked again");
  L.close();
});

test("stories with post lines: `chain` only for a line that took a name from it and was written with it; a \"Quoted post\" line is carried only while that quoted post can be shown", async () => {
  const L = await lineWorld();
  const { w, T0, card, build, lines, calls, quotes, quoted, idAt } = L;
  const A = card("chain", "no moon in theos imghttps://t.co/a"), Bc = card("other", "no moon in theos imghttps://t.co/b"), C = card("plain", "no moon in theos imghttps://t.co/c"), G = card("gone", "Sending 10%https://t.co/g");
  const qa = quoted(1, "Speed says he wanted to team up with ELON for the space stream"), ch = { id: idAt(T0 - 90_000, 700), handle: "gwrldmedia", text: "IShowSpeed wants to team up with Elon Musk", at: T0 - 90_000 };
  const row = (o) => ({ subject: "IShowSpeed", happened: "Quoted post says he wanted to team up with Elon Musk for a stream from space", kind: "claim", state: "ok", asks: 1, model: "claude-haiku-5-5", at: T0, coin: null, source: "quoted", rulesV: 4, ...o });
  w.model.db.lineSet({ postId: A, ...row({ quotedId: qa.id, chainId: ch.id, chips: ["ai", "via_quoted", "names_chain"] }) });
  w.model.db.lineSet({ postId: Bc, ...row({ quotedId: qa.id, chainId: "1111111111111111111", chips: ["ai", "via_quoted", "names_chain"] }) }); // written with another chain post
  w.model.db.lineSet({ postId: C, ...row({ quotedId: qa.id, chainId: ch.id, chips: ["ai", "via_quoted"] }) }); // took no name from it
  for (const id of [A, Bc, C]) quotes.set(id, { state: "ok", kind: "post", host: null, quoted: qa, chain: ch, retry: false });
  const qg = quoted(2);
  w.model.db.lineSet({ postId: G, subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a wide stage", kind: "claim", state: "ok", asks: 1, model: "claude-haiku-5-5", at: T0, coin: null, source: "quoted", quotedId: qg.id, chainId: null, chips: ["ai", "via_quoted"], rulesV: 4 });
  quotes.set(G, { state: "ok", kind: "post", host: null, quoted: qg, chain: null, retry: false });
  let cards = await build();
  assert.deepEqual(cards.get(A).chain, { id: ch.id, handle: "gwrldmedia", at: T0 - 90_000, url: `https://x.com/i/status/${ch.id}` }, "who and when, never its text");
  assert.deepEqual([cards.get(A).line.chips, "chain" in cards.get(Bc), "chain" in cards.get(C)], [["ai", "via_quoted", "names_chain"], false, false]);
  assert.deepEqual([A, Bc, C].map((id) => cards.get(id).quoted.id), [qa.id, qa.id, qa.id]);
  const VIA = { subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a wide stage", kind: "claim", by: "model", quote: false, chips: ["ai", "via_quoted"] };
  assert.deepEqual([cards.get(G).line, cards.get(G).quoted.id], [VIA, qg.id]);
  // the quoted post turns 404 (or is withheld, or flagged): the read is settled without it, so the summary of a post
  // nobody can open is not shown; the server's own line takes its place (here the coins' story lines: "Sending 10%" is noise)
  const OWN = { subject: "GONEA coin", happened: "Not read yet: what these coins say", kind: "thin", by: "server", quote: false, chips: [] };
  quotes.set(G, { state: "unread", kind: "post", host: null, quoted: null, chain: null, retry: false });
  cards = await build();
  assert.deepEqual([cards.get(G).line, "quoted" in cards.get(G)], [OWN, false]);
  assert.equal(JSON.stringify(cards.get(G)).includes("Quoted post"), false);
  // still being read (its row was pruned and is asked for again): nothing is decided, the line stays
  quotes.set(G, { state: "wait", kind: "post", host: null, quoted: null, chain: null, retry: false });
  assert.deepEqual((await build()).get(G).line, VIA);
  // the link now leads to another post than the one the line was written with: not that line
  quotes.set(G, { state: "ok", kind: "post", host: null, quoted: quoted(3), chain: null, retry: false });
  cards = await build();
  assert.deepEqual([cards.get(G).line, cards.get(G).quoted.id], [OWN, quoted(3).id]);
  // and back: the stored line was never touched
  quotes.set(G, { state: "ok", kind: "post", host: null, quoted: qg, chain: null, retry: false });
  assert.deepEqual((await build()).get(G).line, VIA);
  await L.pump();
  assert.deepEqual([calls.length, lines.pending(), w.model.db.lineGet(G).state], [0, 0, "ok"], "no model request in any of this");
  L.close();
});

test("stories with post lines: a post settled before its link could be read is asked once more when the quoted post is there, and the card then carries the line written with it", async () => {
  const L = await lineWorld((p) => (p.quoted ? { subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a wide stage", kind: "claim" } : tagOfCard(p) === "late" ? { subject: "LATEA coin", happened: "", kind: "thin" } : { subject: "Wizard cat", happened: "A cat in a wizard hat walks across a wide stage", kind: "event" }));
  const { w, card, build, lines, calls, quotes, quoted } = L;
  const late = card("late", LONG("late")), had = card("had", LONG("had")), held = card("held", LONG("held"));
  // the links could not be read and no try is left for two of them; the third has its retry scheduled
  const unread = (retry) => ({ state: "unread", kind: null, host: null, quoted: null, chain: null, retry });
  quotes.set(late, unread(false)); quotes.set(had, unread(false)); quotes.set(held, unread(true));
  let cards = await build();
  assert.deepEqual([lines.pending(), lines.snapshot().waitedLink, cards.get(held).line], [2, 1, { subject: "$HELDA", happened: "held: a cat in a wizard hat walks across a wide stage", kind: "thin", by: "server", quote: true, chips: [] }], "a link whose retry is scheduled is waited for: that post is not sent yet");
  await L.pump();
  assert.deepEqual([calls.length, calls[0].map((p) => "quoted" in p), lines.stateOf(late), lines.stateOf(had), lines.stateOf(held)], [1, [false, false], "thin", "ok", null]);
  cards = await build();
  const OLD_LINE = { subject: "Wizard cat", happened: "A cat in a wizard hat walks across a wide stage", kind: "event", by: "model", quote: false, chips: ["ai"] };
  assert.deepEqual([cards.get(late).line.by, cards.get(late).line.quote, cards.get(had).line], ["server", true, OLD_LINE]);
  assert.equal(lines.pending(), 0, "nothing to ask again while no quoted post can be read");
  // the later retries read the links: every card now has its quoted post
  for (const [i, id] of [late, had, held].entries()) quotes.set(id, { state: "ok", kind: "post", host: null, quoted: quoted(10 + i), chain: null, retry: false });
  cards = await build();
  assert.deepEqual([lines.pending(), lines.snapshot().reasked], [3, 2], "the two settled ones are asked once more, the held one for the first time");
  assert.deepEqual([cards.get(late).line.by, cards.get(had).line, cards.get(held).line?.by, cards.get(held).line?.quote, cards.get(late).quoted.id], ["server", OLD_LINE, "server", true, quoted(10).id], "what each card had stays until the new answer is stored; the held one is headed meanwhile");
  await L.pump();
  assert.deepEqual([calls.length, calls[1].map((p) => p.quoted?.by).sort()], [2, ["quoted10", "quoted11", "quoted12"]]);
  cards = await build();
  const VIA = { subject: "Wizard cat", happened: "Quoted post says a wizard cat walked across a wide stage", kind: "claim", by: "model", quote: false, chips: ["ai", "via_quoted"] };
  assert.deepEqual([late, had, held].map((id) => cards.get(id).line), [VIA, VIA, VIA]);
  assert.deepEqual([late, had, held].map((id) => w.model.db.lineGet(id).quotedId), [quoted(10).id, quoted(11).id, quoted(12).id]);
  // never a third time
  for (let i = 0; i < 2; i++) { await build(); await L.pump(); }
  assert.deepEqual([calls.length, lines.pending()], [2, 0]);
  L.close();
});

test("stories with narrative tags: the snapshot offers coins with 10+ buyers, the page's coins go first, a new tag shows in the next build, and the body carries tagging, themes and narrative cards", async () => {
  const w = world();
  const T0 = K0 * B;
  // three SOL roots with 12, 11 and 10 buyers, one with 3 (under the floor), one untracked with 20
  const A = w.coin(mintN(300), "NEEDLE", { parent: null, createdAt: T0 - 600 }), C = w.coin(mintN(301), "SWAN", { parent: null }), D = w.coin(mintN(302), "OTHER", { parent: null });
  const FEW = w.coin(mintN(303), "FEW", { parent: null }), UN = w.coin(mintN(304), "UNTRK", { parent: null, tracked: false });
  // the two coins the fake model files have text of their own: a coin with a name only would be stored as "none" (the empty-coin guard)
  for (const m of [A, C]) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: "the ai bubble is about to pop", twitter: null, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (const [m, n] of [[A, 12], [C, 11], [D, 10], [FEW, 3], [UN, 20]]) for (let i = 0; i < n; i++) w.trade(m, `${m.slice(0, 4)}w${i}`, T0 + i, { usd: 20 });
  const calls = [];
  const client = async () => ({ messages: { create: async (req) => {
    const coins = JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
    calls.push(coins.map((c) => c.symbol));
    return { stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 90 }, content: [{ type: "text", text: JSON.stringify({ coins: coins.map((c) => (c.symbol === "OTHER" || c.symbol === "FEW" ? { n: c.n, kind: "none", id: 0, title: "", theme: "other" } : { n: c.n, kind: "new", id: 0, title: "AI Bubble Popping", theme: "ai" })) }) }] };
  } } });
  const narr = new NarrTags({ model: w.model, db: w.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, minBuyers: 10 }, clientFactory: client, now: w.clock.now, perMin: 600, hotFillMs: 0, log: quiet });
  w.rows.attach({ narr });
  w.clock.t = (T0 + 100) * 1000;
  let b = await w.rows.stories("5m");
  // nothing is tagged yet: the body is the untagged one, and says the tagger is on with the page's three coins waiting (FEW, on the page with 3 buyers, is under PAGE_MIN_BUYERS)
  assert.deepEqual([b.tagging, b.themes, b.cards.length, b.loose.map((r) => r.symbol).sort()], [{ on: true, tagged: 0, pending: 3, capped: false }, [], 0, ["FEW", "NEEDLE", "OTHER", "SWAN"]]);
  assert.equal(await w.rows.stories("5m"), b, "served while the snapshot is current: a request does not rebuild");
  await narr.pump();
  assert.deepEqual(calls.map((c) => [...c].sort()), [["NEEDLE", "OTHER", "SWAN"]], "one request; the page coin under PAGE_MIN_BUYERS and the untracked one were never offered");
  // the next refresh (a new snapshot) shows the tags
  w.clock.t += 5_000;
  b = await w.rows.stories("5m");
  assert.deepEqual(b.tagging, { on: true, tagged: 2, pending: 0, capped: false });
  assert.deepEqual(b.themes, [{ theme: "ai", cards: 1 }]);
  assert.deepEqual(b.cards.map((c) => [c.kind, c.key, c.narrative, c.post, c.family, c.buyers5m, c.coinsN, c.newN, c.olderN, c.coins.map((r) => [r.symbol, r.isNew, r.narrative.id, r.safety.state])]), [
    ["narrative", "n:1", { id: 1, title: "ai bubble popping", theme: "ai", newCoins1h: 1 }, null, null, 23, 2, 1, 1, [["NEEDLE", true, 1, "unknown"], ["SWAN", false, 1, "unknown"]]],
  ]);
  assert.deepEqual(b.loose.map((r) => [r.symbol, "narrative" in r]).sort(), [["FEW", false], ["OTHER", false]]);
  // trending is untouched by tags
  assert.ok(!JSON.stringify(await w.rows.trending("5m")).includes("narrative"));
  // health names the tagger where the other subsystems report, without anything secret
  const app = await serveApp(w, { narrTags: narr });
  try {
    const h = (await app.get("/api/health")).body.narrTags;
    assert.deepEqual([h.on, h.tagged, h.none, h.narratives, h.pending, h.requestsToday, h.capped, h.lastError], [true, 2, 1, 1, 0, 1, false, null]);
  } finally { await app.close(); }
  narr.stop(); w.close();
});

test("story gate: shadow records a passing story and leaves the body unchanged; on ranks passing stories first and the card carries gate", async () => {
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B;
  for (const mode of ["shadow", "on"]) {
    const w = world();
    const X = idAt(T0 - 600, 1);
    const E = [0, 1, 2].map((i) => w.coin(mintN(290 + i), `G${i}`));
    for (const m of E) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
    for (let i = 0; i < 51; i++) w.trade(E[i % 3], `w${i}`, T0 + i, { usd: 20 });
    const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "big news", flagged: false }]]);
    const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "cached", state: () => "idle", snapshot: () => ({}), start() {}, stop() {} };
    w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
    w.rows.attachStoryGate({ mode, cfg: { minBuyers: 10, minInflowSol: 1 } });
    w.model.attention.liftOf = (k) => (k === X ? { last30: 51, base30: null, old: false } : null); // a young story: the floor
    w.clock.t = (T0 + 100) * 1000;
    const b = await w.rows.stories("5m");
    const rec = w.db.storyGateRecent(0);
    assert.deepEqual(rec.map((r) => [r.key, r.mode, r.buyers, r.coins5, r.why.pass]), [[X, mode, 51, 3, true]], `${mode}: one record`);
    assert.equal(rec[0].title, "@poster: big news");
    const gate = b.cards[0].gate;
    if (mode === "shadow") assert.equal(gate, undefined, "shadow: the body is unchanged");
    else {
      assert.deepEqual([gate.pass, gate.buyers30m, gate.lift, gate.coins5], [true, 51, 17, 3], "on: a young story, 51 against the floor of 3");
      const h = await w.rows.stories("1h");
      assert.deepEqual(h.cards[0].gate, gate, "another timeframe reuses the 5-minute verdict");
      assert.equal(w.db.storyGateRecent(0).length, 1, "and records nothing of its own");
    }
    assert.equal(w.rows.snapshot().storyGate.passing, 1);
    w.rows.stopStoryGate(); w.close();
  }
});

test("story lines in the stories body: a model's line rides on its row and heads a card with no post (the most-bought coin's, marked ai and coin_line); a listed coin tagged before lines is read once more for its line alone", async () => {
  const w = world();
  const T0 = K0 * B;
  const A = w.coin(mintN(300), "NEEDLE", { parent: null, createdAt: T0 - 600 }), C = w.coin(mintN(301), "SWAN", { parent: null }), D = w.coin(mintN(302), "OLDTAG", { parent: null });
  for (const m of [A, C]) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: "the ai bubble is about to pop", twitter: null, telegram: null, website: null, fetchedAt: 1, ok: true });
  w.model.setMeta(`https://ipfs.io/ipfs/${D}`, { image: null, description: "a hippo was born at the zoo", twitter: null, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (const [m, n] of [[A, 12], [C, 11], [D, 10]]) for (let i = 0; i < n; i++) w.trade(m, `${m.slice(0, 4)}w${i}`, T0 + i, { usd: 20 });
  const calls = [];
  const client = async () => ({ messages: { create: async (req) => {
    const coins = JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
    calls.push(coins.map((c) => c.symbol));
    const line = (c) => (c.symbol === "NEEDLE" ? { subject: "AI bubble", happened: "Said to be about to pop", keys: ["about to pop"] } : c.symbol === "OLDTAG" ? { subject: "Zoo hippo", happened: "A hippo was born at the zoo", keys: ["hippo"] } : { subject: "", happened: "", keys: [] });
    return { stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 90 }, content: [{ type: "text", text: JSON.stringify({ coins: coins.map((c) => ({ n: c.n, ...(c.symbol === "OLDTAG" ? { kind: "new", id: 0, title: "some other story", theme: "animals" } : { kind: "new", id: 0, title: "AI Bubble Popping", theme: "ai" }), retitle: "", line: line(c) })) }) }] };
  } } });
  const narr = new NarrTags({ model: w.model, db: w.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, minBuyers: 10 }, clientFactory: client, now: w.clock.now, perMin: 600, hotFillMs: 0, log: quiet });
  // OLDTAG was answered ("none", asked twice) before lines existed: no line, line_v 0
  w.db.tagSet({ mint: D, narrativeId: null, at: T0 - 4000, model: "claude-haiku-5-5", asks: 2 });
  w.rows.attach({ narr });
  w.clock.t = (T0 + 100) * 1000;
  let b = await w.rows.stories("5m");
  const loose = (sym) => b.loose.find((r) => r.symbol === sym);
  // nothing read yet: every row has the server's own line, quoting its description (no model has read it)
  assert.deepEqual(loose("NEEDLE").storyLine, { subject: "NEEDLE coin", happened: "the ai bubble is about to pop", keys: [], by: "server", source: "description", quote: true });
  assert.equal(narr.pending(), 4, "the page's three coins (OLDTAG is let go at its turn: it was answered) and OLDTAG to read once more for its line");
  await narr.pump();
  assert.deepEqual(calls.map((c) => [...c].sort()), [["NEEDLE", "OLDTAG", "SWAN"]], "one request: the line-only re-read shares the batch");
  w.clock.t += 5_000;
  b = await w.rows.stories("5m");
  const card = b.cards[0];
  assert.deepEqual(card.coins.map((r) => [r.symbol, r.storyLine.by, r.storyLine.happened]), [["NEEDLE", "model", "Said to be about to pop"], ["SWAN", "server", "No story yet"]]);
  assert.deepEqual(card.line, { subject: "AI bubble", happened: "Said to be about to pop", kind: "event", by: "model", quote: false, chips: ["ai", "coin_line", "ai_group"], keys: ["about to pop"], of: { mint: A, symbol: "NEEDLE" } });
  // OLDTAG kept its answer ("none": no story card), and now has its line
  assert.deepEqual([loose("OLDTAG").storyLine, w.db.tagGet(D).narrativeId, w.db.narrByKey("some other story")], [{ subject: "Zoo hippo", happened: "A hippo was born at the zoo", keys: ["hippo"], by: "model", source: "description" }, null, null]);
  assert.equal(narr.pending(), 0, "read once: not queued again");
  assert.ok(!JSON.stringify(b).includes("coins are named"));
  narr.stop(); w.close();
});

test("sticky groups in the stories body: a card's header coin is chosen once and kept as buyers move; the memory is per timeframe and starts empty", async () => {
  const w = world();
  const T0 = K0 * B;
  const A = w.coin(mintN(310), "NEEDLE", { parent: null }), C = w.coin(mintN(311), "PIN", { parent: null });
  for (const m of [A, C]) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: "the ai bubble is about to pop", twitter: null, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (const [m, n] of [[A, 12], [C, 11]]) for (let i = 0; i < n; i++) w.trade(m, `${m.slice(0, 4)}w${i}`, T0 + i, { usd: 20 });
  const client = async () => ({ messages: { create: async (req) => {
    const coins = JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
    const line = (c) => (c.symbol === "NEEDLE" ? { subject: "AI bubble", happened: "Said to be about to pop", keys: ["about to pop"] } : { subject: "AI bubble", happened: "Said to be set to pop", keys: ["set to pop"] });
    return { stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 90 }, content: [{ type: "text", text: JSON.stringify({ coins: coins.map((c) => ({ n: c.n, kind: "new", id: 0, title: "AI Bubble Popping", theme: "ai", retitle: "", line: line(c) })) }) }] };
  } } });
  const narr = new NarrTags({ model: w.model, db: w.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, minBuyers: 10 }, clientFactory: client, now: w.clock.now, perMin: 600, hotFillMs: 0, log: quiet });
  w.rows.attach({ narr });
  w.clock.t = (T0 + 100) * 1000;
  assert.equal(w.rows.memory.size, 0, "empty before the first build (and after a restart)");
  await w.rows.stories("5m");
  await narr.pump();
  w.clock.t += 5_000;
  let b = await w.rows.stories("5m");
  const head = () => [b.cards.length, b.cards[0].key, b.cards[0].line?.of?.symbol];
  assert.deepEqual(head(), [1, b.cards[0].key, "NEEDLE"], "the most-bought coin's line heads the card");
  const key = b.cards[0].key;
  // PIN gets more buyers than NEEDLE: without memory its line would head the card
  for (let i = 0; i < 9; i++) w.trade(C, `late${i}`, T0 + 102 + i, { usd: 20 });
  w.clock.t += 5_000;
  b = await w.rows.stories("5m");
  assert.deepEqual([b.cards[0].coins[0].symbol, ...head()], ["PIN", 1, key, "NEEDLE"], "the card keeps its key and its header coin");
  assert.equal(w.rows.memory.get("5m").leadOf(key), A);
  // the memory forgotten (a restart): the grouping alone decides again
  w.rows.memory.clear();
  w.clock.t += 5_000;
  b = await w.rows.stories("5m");
  assert.deepEqual(head(), [1, key, "PIN"]);
  narr.stop(); w.close();
});

test("never a card without a header: every way #cardLine can end (post lines off, offer wait / queued / dropped / null / known / server, settled, a gone quoted post, a throw) leaves card.line; a coin's own line first, the post's line replaces it", async () => {
  const L = await lineWorld();
  const { w, card, build, quotes, mints, quoted } = L;
  // five cards with worded posts (longer than THIN_WORDS but "few"); "model" has a coin whose tagger line says something
  const ids = Object.fromEntries(["model", "plain", "few", "gone", "boom"].map((t) => [t, card(t, t === "few" ? "few: big wizard news" : LONG(t))]));
  const coinLines = new Map([[mints.get("model")[0], { read: true, line: { subject: "Wizard cat", happened: "Cat from the 2016 wizard hat stage meme", keys: ["wizard hat"], source: "description" }, hadImg: false, dropped: false }]]);
  const narr = { on: true, offer() {}, tagOf: () => null, newCoins1h: () => 0, answered: () => false, storyLineOf: (m) => coinLines.get(m) ?? null, reline() {}, pageStats: () => ({ on: true, tagged: 0, pending: 0, capped: false }) };
  w.rows.attach({ narr });
  const COIN = { subject: "Wizard cat", happened: "Cat from the 2016 wizard hat stage meme", kind: "event", by: "model", quote: false, chips: ["ai", "coin_line"], keys: ["wizard hat"], of: { mint: mints.get("model")[0], symbol: "MODELA" } };
  const own = (t) => ({ subject: "$" + t.toUpperCase() + "A", happened: t + ": a cat in a wizard hat walks across a wide stage", kind: "thin", by: "server", quote: true, chips: [] });
  const POST_LINE = { subject: "Wizard cat", happened: "Poster says a wizard cat walks across a stage", kind: "claim", by: "model", quote: false, chips: ["ai"] };
  // a fake post lines object: what offer answers, what is stored, what is settled
  let answer = "queued", stored = new Map(), throwFor = null;
  const settled = new Set();
  const pl = {
    on: true,
    offer: (id) => { if (id === throwFor) throw new Error("boom"); return answer; },
    lineOf: (id) => stored.get(id) ?? null, stateOf: (id) => (settled.has(id) || stored.has(id) ? "ok" : null),
    lacksQuote: () => false, refsOf: () => ({ quotedId: quoted(1).id, chainId: null }),
  };
  w.rows.attach({ lines: pl });
  const heads = async () => { const c = await build(); return Object.fromEntries(Object.entries(ids).map(([t, id]) => [t, c.get(id)?.line ?? null])); };
  for (const a of ["wait", "queued", "dropped", null, "known"]) {
    answer = a;
    const h = await heads();
    assert.deepEqual(h.model, COIN, `offer ${a}: a coin's own line that says more than its name heads the card`);
    for (const t of ["plain", "gone", "boom"]) assert.deepEqual(h[t], own(t), `offer ${a}: no coin says more: the server's own line (${t})`);
    assert.equal(h.few?.by, "server", `offer ${a}: a post of a few words`);
  }
  // "server": the server's own line at once (own(): the poster's words first)
  answer = "server";
  { const h = await heads(); assert.deepEqual([h.plain, h.model?.by, h.model?.quote], [own("plain"), "server", true]); }
  // a throw inside: the card is headed all the same, and the build goes on
  answer = "queued"; throwFor = ids.boom;
  { const h = await heads(); assert.deepEqual([h.boom, h.plain], [own("boom"), own("plain")]); }
  throwFor = null;
  // the post's line arrives: it replaces the fallback
  for (const t of ["model", "plain"]) stored.set(ids[t], POST_LINE);
  { const h = await heads(); assert.deepEqual([h.model, h.plain], [POST_LINE, POST_LINE]); }
  // settled without a line: the server's own (as before)
  settled.add(ids.few);
  assert.equal((await heads()).few?.by, "server");
  // a line written from a quoted post that is gone: the server's own line, never nothing
  stored.set(ids.gone, { ...POST_LINE, chips: ["ai", "via_quoted"] });
  quotes.set(ids.gone, { state: "none", kind: null, host: null, quoted: null, chain: null, retry: false });
  assert.deepEqual((await heads()).gone, own("gone"));
  // post lines off: a worded post is headed by a coin's own line, else the server's own
  w.rows.attach({ lines: null }); stored = new Map();
  { const h = await heads(); assert.deepEqual([h.model, h.plain, h.gone], [COIN, own("plain"), own("gone")]); }
  // nothing on the page is without a header
  assert.ok([...(await build()).values()].every((c) => c.line && c.line.subject && c.line.happened));
  L.close();
});

test("story headers' origin facts: the card's post or the coin's X account, the lead coin's deployer and its launches in 24 h, distinct deployers; every loose coin gets one header (`head`)", async () => {
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const meta = (mint, twitter, description = null) => w.model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img-${mint.slice(0, 4)}`, description, twitter, telegram: null, website: null, fetchedAt: 1, ok: true });
  const T0 = K0 * B, X = idAt(T0 - 7200, 1);
  const W1 = mintN(900, 9), W2 = mintN(901, 9), W3 = mintN(902, 9);
  // W1 launched R0 (3 h ago), another coin an hour ago and one two days ago: 2 in the last 24 h (only coins the index holds)
  const R0 = w.coin(mintN(300), "R0", { parent: null, createdAt: NOW - 3 * HOUR, launcher: W1 });
  w.coin(mintN(301), "W1B", { parent: null, createdAt: NOW - HOUR, launcher: W1 });
  w.coin(mintN(302), "W1C", { parent: null, createdAt: OLD, launcher: W1 });
  // W1 is also the curve creator of a coin another wallet launched, and the second fee share of a coin with no known
  // launcher: the index lists both under W1, but W1 launched neither, so neither is counted
  const W9 = mintN(909, 9);
  w.coin(mintN(305), "W9A", { parent: null, createdAt: NOW - HOUR, launcher: W9, extra: { creator: W1 } });
  w.coin(mintN(306), "W9B", { parent: null, createdAt: NOW - HOUR, extra: { shares: [{ address: W9, bps: 5000 }, { address: W1, bps: 5000 }] } });
  assert.equal(w.model.creators.get(W1)?.size, 5, "the index lists all five under W1");
  const R1 = w.coin(mintN(303), "R1", { parent: null, launcher: W2 });
  const R2 = w.coin(mintN(304), "R2", { parent: null, launcher: W2 });
  for (const m of [R0, R1, R2]) meta(m, `https://x.com/anyone/status/${X}`);
  // loose coins: an X account, a community link (no account), a post nothing is stored of and no account, nothing at all
  const ACC = w.coin(mintN(310), "ACC", { parent: null, launcher: W3 });
  const COM = w.coin(mintN(311), "COM", { parent: null });
  const NONE = w.coin(mintN(312), "NONE", { parent: null });
  meta(ACC, "https://twitter.com/Moo_Deng_Zoo", "the pygmy hippo at Khao Kheow zoo");
  meta(COM, "https://x.com/i/communities/1987654321");
  for (let i = 0; i < 4; i++) w.trade(R0, `r0${i}`, T0 + 60 + i, { usd: 20 });
  for (let i = 0; i < 2; i++) w.trade(R1, `r1${i}`, T0 + 60 + i, { usd: 20 });
  w.trade(R2, "r2", T0 + 61, { usd: 20 });
  for (const m of [ACC, COM, NONE]) w.trade(m, `o${m.slice(0, 4)}`, T0 + 62, { usd: 30 });
  const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "big news about the hippo", flagged: false }]]);
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: (id) => (records.has(id) ? "cached" : "ok"), want: () => "ok", state: () => "wait", snapshot: () => ({}), start() {}, stop() {} };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  // poster roles (lib/posters.mjs): the build queues its coins; a counted handle's role, label and counts join its source
  const noted = new Set();
  w.model.posters = { note: (m) => noted.add(m), of: (h) => (h === "poster" ? { handle: "poster", role: "source", label: "A Poster", coins: 207, deployers: 150, posts: 9 } : null) };
  // narrative records (lib/profiles.mjs): the 5m build hands its cards and loose rows over (memory only)
  const seen = [];
  w.model.profiles = { observe: (cards, nowS, o) => seen.push({ cards, nowS, loose: o.loose, tagOf: o.tagOf }) };
  w.clock.t = (T0 + 100) * 1000;
  const app = await serveApp(w);
  try {
    const b = (await app.get("/api/stories")).body;
    const card = b.cards.find((c) => c.kind === "post");
    assert.deepEqual(card.coins.map((r) => r.symbol), ["R0", "R1", "R2"]);
    for (const m of [R0, R1, R2, ACC]) assert.ok(noted.has(m), "every row of the build is queued for the poster counts");
    assert.ok(seen.length >= 1, "the 5m build is observed");
    assert.deepEqual(seen[0].cards.find((c) => c.kind === "post")?.coins.map((r) => r.symbol), ["R0", "R1", "R2"]);
    assert.deepEqual(seen[0].loose.map((r) => r.symbol).sort(), ["ACC", "COM", "NONE"]);
    assert.equal(seen[0].tagOf, null, "no tagger: no narratives");
    assert.equal(seen[0].nowS, T0 + 100);
    assert.deepEqual(card.origin, {
      source: { kind: "post", handle: "poster", at: T0 - 7200, url: postUrl(X), role: "source", label: "A Poster", coinsFromPosts: 207, deployersFromPosts: 150 },
      deployer: { wallet: W1, short: `${W1.slice(0, 4)}…${W1.slice(-4)}`, launches24h: 2 },
      deployers: 2,
      lead: R0,
    });
    // a loose coin is its own story: one header (its line and origin); the row keeps every row field as before
    const loose = new Map(b.loose.map((r) => [r.symbol, r]));
    assert.deepEqual([...loose.keys()].sort(), ["ACC", "COM", "NONE"]);
    for (const r of b.loose) assert.deepEqual(Object.keys(r.head), ["line", "origin", "storyKind"]);
    assert.deepEqual(loose.get("ACC").head, {
      line: { subject: "ACC coin", happened: "the pygmy hippo at Khao Kheow zoo", kind: "thin", by: "server", quote: true, chips: ["coin_line"], of: { mint: ACC, symbol: "ACC" } },
      origin: { source: { kind: "account", handle: "Moo_Deng_Zoo", url: "https://x.com/Moo_Deng_Zoo" }, deployer: { wallet: W3, short: `${W3.slice(0, 4)}…${W3.slice(-4)}`, launches24h: 0 }, deployers: 1, lead: ACC },
      storyKind: null,
    }, "launched two days ago (OLD): none in the last 24 h");
    // every row carries its own deployer (the same facts as an origin line names), so a card shows who launched each coin
    assert.deepEqual(loose.get("ACC").deployer, { wallet: W3, short: `${W3.slice(0, 4)}…${W3.slice(-4)}`, launches24h: 0 });
    assert.deepEqual(loose.get("COM").head.origin, { source: null, deployer: { wallet: "CR", short: "CR", launches24h: 0 }, deployers: 1, lead: COM }, "a community link is no account; no launcher known: the curve creator stands in");
    assert.deepEqual(loose.get("NONE").head.line, { subject: "NONE coin", happened: "Not read yet: its picture", kind: "thin", by: "server", quote: false, chips: [] });
    // the trending rows are unchanged: no head there
    const t = (await app.get("/api/trending")).body;
    assert.ok(t.rows.every((r) => !("head" in r) && !("origin" in r)));
  } finally { await app.close(); }
  w.close();
});

test("stories with post lines: a stored post line that describes a picture never heads the card; the server's own line does", async () => {
  const L = await lineWorld();
  const { w, T0, card, build, mints } = L;
  const vis = card("vis", LONG("vis"));
  w.model.db.lineSet({ postId: vis, subject: "Wizard cat", happened: "A cat wearing a wizard hat drawn in neon pink", kind: "event", state: "ok", asks: 1, model: "claude-haiku-5-5", at: T0, source: "post", quotedId: null, chainId: null, chips: ["ai"], coin: mints.get("vis")[0], rulesV: 4 });
  const c = (await build()).get(vis);
  assert.deepEqual(c.line, { subject: "$VISA", happened: LONG("vis"), kind: "thin", by: "server", quote: true, chips: [] });
  assert.equal(c.origin.source.kind, "post");
  L.close();
});

// ---------------------------------------------------------------- story links (STORY_LINKS, docs/STORY-LINKS-SPEC.md P3)
/** A world with three coins whose stored named things link two of them (entity 2, specific) and a BTC parody (entity 9, an umbrella). */
function linkWorld() {
  const w = world();
  const T0 = K0 * B;
  const A = w.coin(mintN(410), "WLFI", { parent: null }), U = w.coin(mintN(411), "USD1", { parent: null }), P = w.coin(mintN(412), "BTC", { parent: null });
  w.model.setMint({ mint: P, decimals: 6, tokenProgram: T22, name: "Big Titty Coin", symbol: "BTC", uri: `https://ipfs.io/ipfs/${P}`, onchainAt: 1 });
  for (const [m, n] of [[A, 14], [U, 12], [P, 11]]) for (let i = 0; i < n; i++) w.trade(m, `${m.slice(0, 4)}w${i}`, T0 + i, { usd: 20 });
  const refs = new Map([[A, [{ id: 2, name: "World Liberty Financial", kind: "org", how: "parody" }]], [U, [{ id: 2, name: "World Liberty Financial", kind: "org", how: "parody" }]], [P, [{ id: 9, name: "Bitcoin", kind: "asset", how: "parody" }]]]);
  const narr = {
    on: true, entities: {}, offer() {}, tagOf: () => null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {},
    pageStats: () => ({ on: true, tagged: 0, pending: 0, capped: false }), refsOf: (m) => refs.get(m) ?? [], specific: (id) => id !== 9, parodyOf: (m) => (m === P ? { ticker: "BTC" } : null),
    snapshot: () => ({ refs: { stored: 3, rereadWaiting: 0, kept: 3, dropped: 0, parodies: 3, entities: 2, aliases: 2, days: 1, specificAsked: 2, umbrella: 1 } }),
  };
  w.clock.t = (T0 + 100) * 1000;
  return { w, A, U, P, narr };
}

test("story links off: the stories body is exactly as without them (a named-thing tagger beside it changes nothing)", async () => {
  const one = linkWorld(), two = linkWorld();
  one.w.rows.attach({ narr: one.narr });
  two.w.rows.attach({ narr: two.narr, links: { mode: "off" } });
  const a = await one.w.rows.stories("5m"), b = await two.w.rows.stories("5m");
  assert.deepEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a)));
  assert.equal(two.w.rows.links, null);
  assert.deepEqual(two.w.rows.linksSnapshot(), { mode: "off" });
  assert.ok(a.loose.every((r) => r.why === undefined && r.storyLine.happened !== "Ticker BTC re-expanded as a joke name"));
  assert.equal(one.w.db.db.prepare("SELECT COUNT(*) AS n FROM story_link_diffs").get().n, 0);
  one.w.close(); two.w.close();
});

test("story links shadow: the page is unchanged but for the parody line; the linked grouping is compared once a minute and its diff stored", async () => {
  const off = linkWorld(), sh = linkWorld();
  off.w.rows.attach({ narr: off.narr });
  sh.w.rows.attach({ narr: sh.narr, links: { mode: "shadow", ids: null, headers: null } });
  const a = await off.w.rows.stories("5m"), b = await sh.w.rows.stories("5m");
  // the BTC parody's own line (and the loose header made from it) is the one difference
  const strip = (body) => JSON.parse(JSON.stringify(body, (k, v) => (k === "storyLine" || k === "line" ? undefined : v)));
  assert.deepEqual(strip(b), strip(a), "same cards and rows");
  assert.equal(b.cards.length, 0, "no card on the page: the two WLFI parodies are loose");
  assert.equal(b.loose.find((r) => r.mint === sh.P).storyLine.happened, "Ticker BTC re-expanded as a joke name");
  const rows = sh.w.db.db.prepare("SELECT * FROM story_link_diffs").all();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].cards_now, rows[0].cards_links, rows[0].moved, rows[0].no_why], [0, 1, 2, 0]);
  const h = sh.w.rows.linksSnapshot();
  assert.deepEqual([h.mode, h.shadow.builds, h.shadow.written, h.labels.entity, h.labels.umbrella, h.refs.parodies], ["shadow", 1, 1, 1, 0, 3], "Bitcoin is carried by one coin only: no label, not counted");
  // within the minute: not again
  sh.w.clock.t += 6_000;
  await sh.w.rows.stories("5m");
  assert.equal(sh.w.rows.linksSnapshot().shadow.builds, 1);
  off.w.close(); sh.w.close();
});

test("story links on: the linked card with its story id, each coin's why, the story's header (or the fallback title); ids kept in sqlite", async () => {
  const { StoryIds } = await import("../lib/story-ids.mjs");
  const L = linkWorld(), w = L.w;
  const ids = new StoryIds({ db: w.db, now: w.clock.now, log: quiet });
  let header = null;
  const headers = { on: true, headerOf: () => header, snapshot: () => ({ on: true, waiting: 0 }) };
  w.rows.attach({ narr: L.narr, links: { mode: "on", ids, headers } });
  let b = await w.rows.stories("5m");
  assert.equal(b.cards.length, 1);
  const c = b.cards[0];
  assert.deepEqual([c.key, c.kind, c.entity?.name, c.sid], ["e:2", "narrative", "World Liberty Financial", "s:1"]);
  assert.deepEqual(c.coins.map((r) => r.why), [{ how: "parody", ref: "World Liberty Financial" }, { how: "parody", ref: "World Liberty Financial" }]);
  assert.deepEqual(c.story, { id: "s:1", title: "World Liberty Financial", claim: "", by: "server" }, "no model header: the named thing's title");
  assert.ok(b.loose.some((r) => r.mint === L.P), "the BTC parody joins no Bitcoin story");
  assert.equal(w.db.storiesCount(), 1);
  header = { title: "World Liberty Financial", claim: "Coins spell out its tickers as insults" };
  w.clock.t += 6_000;
  b = await w.rows.stories("5m");
  assert.deepEqual(b.cards[0].line, { subject: "World Liberty Financial", happened: "Coins spell out its tickers as insults", kind: "event", by: "model", quote: false, chips: ["ai", "story"] });
  assert.equal(b.cards[0].story.by, "model");
  // another timeframe reads the id, never writes one
  const b1 = await w.rows.stories("1h");
  assert.equal(b1.cards[0]?.sid ?? "s:1", "s:1");
  const h = w.rows.linksSnapshot();
  assert.deepEqual([h.mode, h.ids.stories, h.headers.model >= 1, h.members.noWhy], ["on", 1, true, 0]);
  w.close();
});

test("story links on, STORY_HEADERS_THIN: a server header heads the card as a server line (no AI chip) in place of the name-only header", async () => {
  const { StoryIds } = await import("../lib/story-ids.mjs");
  const L = linkWorld(), w = L.w;
  const ids = new StoryIds({ db: w.db, now: w.clock.now, log: quiet });
  const before = await (async () => { const W = linkWorld(); const I = new StoryIds({ db: W.w.db, now: W.w.clock.now, log: quiet }); W.w.rows.attach({ narr: W.narr, links: { mode: "on", ids: I, headers: { on: true, headerOf: () => null, snapshot: () => ({ on: true }) } } }); const b = await W.w.rows.stories("5m"); W.w.close(); return b.cards[0].line; })();
  const headers = { on: true, headerOf: () => ({ title: "World Liberty Financial", claim: "Two coins; no texts or posts say more about World Liberty Financial", by: "server", n: 2 }), snapshot: () => ({ on: true, waiting: 0 }) };
  w.rows.attach({ narr: L.narr, links: { mode: "on", ids, headers } });
  const b = await w.rows.stories("5m");
  const c = b.cards[0];
  assert.equal(before?.by ?? "server", "server", "without it the card had the server's own name-only header (or none)");
  // `n`: the coins the claim counts, so the page says its own count when it counts otherwise (web lib/discover.ts lineBase)
  assert.deepEqual(c.line, { subject: "World Liberty Financial", happened: "Two coins; no texts or posts say more about World Liberty Financial", kind: "thin", by: "server", quote: false, chips: [], n: 2 });
  assert.deepEqual(c.story, { id: "s:1", title: "World Liberty Financial", claim: "Two coins; no texts or posts say more about World Liberty Financial", by: "server" });
  assert.equal(w.rows.linksSnapshot().headers.server, 1);
  w.close();
});

test("stories snapshot (P4 eval): the last grouping's inputs and the tagger's facts; replayed, they give the page's cards again, and with links the linked card", async () => {
  const { groupSnapshot, linksOf, placements } = await import("../scripts/story-replay.mjs");
  const L = linkWorld(), w = L.w;
  w.rows.attach({ narr: { ...L.narr, describe: (m) => ({ mint: m, name: "n", symbol: "s", description: null }) }, links: { mode: "shadow", ids: null, headers: null } });
  const b = await w.rows.stories("5m");
  const s = JSON.parse(JSON.stringify(await w.rows.storiesSnapshot("5m")));
  assert.deepEqual([s.v, s.tf, s.links, s.tagging], [1, "5m", "shadow", true]);
  assert.deepEqual(s.rows.map((r) => r.mint).sort(), [L.A, L.U, L.P].sort());
  assert.ok(s.rows.every((r) => r.storyLine === undefined), "the page's own lines are not inputs");
  assert.deepEqual(s.refs[L.A], [{ id: 2, name: "World Liberty Financial", kind: "org", how: "parody" }]);
  assert.deepEqual(s.specific, { 2: true, 9: false });
  assert.deepEqual(s.parody, { [L.P]: { ticker: "BTC" } });
  assert.equal(s.answered[L.A], true);
  assert.equal(s.texts[L.U].mint, L.U);
  // today's grouping replayed is the page's
  const g = groupSnapshot(s);
  assert.deepEqual(g.cards.map((c) => c.key), b.cards.map((c) => c.key));
  assert.deepEqual(g.loose.map((r) => r.mint).sort(), b.loose.map((r) => r.mint).sort());
  // with links: the two WLFI parodies in one card, the BTC parody loose
  const p = placements(groupSnapshot(s, { links: linksOf(s) }));
  assert.equal(p.get(L.A), "e:2");
  assert.equal(p.get(L.U), "e:2");
  assert.equal(p.get(L.P), null);
  w.close();
});

test("stories snapshot: the answers, named things, specifics and starts are the build's, not what the tagger says by the time it is read", async () => {
  const L = linkWorld(), w = L.w;
  let settled = false, wlfiRefs = [{ id: 2, name: "World Liberty Financial", kind: "org", how: "parody" }], spec = true;
  const narr = { ...L.narr, answered: () => settled, refsOf: (m) => (m === L.P ? [{ id: 9, name: "Bitcoin", kind: "asset", how: "parody" }] : wlfiRefs), specific: (id) => id !== 9 && spec };
  w.rows.attach({ narr, links: { mode: "shadow", ids: null, headers: null } });
  await w.rows.stories("5m");
  // after the build: the tagger settles every coin, reads new refs, and the thing turns into an umbrella
  settled = true; wlfiRefs = [{ id: 7, name: "Other", kind: "org", how: "ref" }]; spec = false;
  const s = JSON.parse(JSON.stringify(await w.rows.storiesSnapshot("5m")));
  assert.deepEqual(s.answered, {}, "as the build read them: none settled");
  assert.deepEqual(s.refs[L.A], [{ id: 2, name: "World Liberty Financial", kind: "org", how: "parody" }]);
  assert.deepEqual(s.specific, { 2: true, 9: false });
  w.close();
});

test("stories with burst links: on, coins several deployers named for an open burst are one card headed by the burst's counts, health says so; shadow leaves the page and stores the difference", async () => {
  const T0 = K0 * B;
  const setup = () => {
    const w = world();
    const named = (i, name, symbol, launcher) => {
      const m = w.coin(mintN(400 + i), symbol, { parent: null, createdAt: T0 - 300 + i * 10, launcher });
      w.model.setMint({ mint: m, decimals: 6, tokenProgram: T22, name, symbol, uri: `https://ipfs.io/ipfs/${m}`, onchainAt: 1 });
      return m;
    };
    const ms = [named(0, "Memestock", "MEMESTOCK", "dep0"), named(1, "Pump Stocks", "PSTOCKS", "dep1"), named(2, "Pump Stocks", "PSTOCKS", "dep2"), named(3, "Inu King", "INUK", "dep3")];
    ms.forEach((m, k) => { for (let i = 0; i < 3; i++) w.trade(m, `b${k}w${i}`, T0 + i, { usd: 20 }); });
    w.clock.t = (T0 + 100) * 1000;
    const book = { cfg: { windowS: 600 }, ticks: 0, tick() { this.ticks++; return true; }, openList: () => [{ stem: "stock", since: T0 - 60, creators: 6, share: 0.0002 }], snapshot: () => ({ open: 1, top: [{ stem: "stock", creators: 6, share: 0.0002 }], tested: 3, opened: 1, ticks: 1, rejected: { stop: 1, common: 0, lift: 0, flagged: 0, noBaseline: 0 }, noBaseline: 0, lastAt: T0 }) };
    return { w, ms, book };
  };
  {
    const { w, ms, book } = setup();
    const app = await serveApp(w, { burstLinks: { mode: "on", book, vocab: () => null } });
    try {
      const b = (await app.get("/api/stories")).body;
      const card = b.cards.find((c) => c.key === "b:stock");
      assert.ok(card, JSON.stringify(b.cards.map((c) => c.key)));
      assert.deepEqual(card.coins.flatMap((r) => [r.mint, ...(r.copies ?? []).map((c) => c.mint)]).sort(), ms.slice(0, 3).sort());
      // shown by the word the coins wrote: Memestock carries the stem as an affix (no vocabulary to split it), so the
      // exact carriers' word is the Pump Stocks copies' "stocks"
      assert.deepEqual(card.burst, { stem: "stock", word: "stocks", coinsN: 3, named: 3, deployers: 3, spanS: 20, since: T0 - 60, windowS: 600 });
      assert.equal(card.narrative.title, "stocks");
      assert.deepEqual(card.line, { subject: "stocks", happened: "3 new coins named for this word within 1 min, from 3 deployers", kind: "thin", by: "server", quote: false, chips: ["burst"] });
      assert.ok(card.coins.every((r) => r.why?.how === "burst" && r.why.ref === "stocks"), "the row says the word as written, not the stem");
      assert.deepEqual(b.loose.map((r) => r.symbol), ["INUK"]);
      assert.ok(book.ticks >= 1, "the book is re-tested by the build");
      const h = (await app.get("/api/health")).body.burstLinks;
      assert.deepEqual([h.mode, h.open, h.labels, h.textJoined, h.cut, h.headers >= 1, h.shadow, h.rejected.stop], ["on", 1, 1, 0, 0, true, null, 1]);
    } finally { await app.close(); w.close(); }
  }
  {
    const { w, book } = setup();
    const put = [];
    w.db.storyDiffPut = (r) => put.push(r);
    const app = await serveApp(w, { burstLinks: { mode: "shadow", book, vocab: () => null } });
    try {
      const b = (await app.get("/api/stories")).body;
      assert.equal(b.cards.some((c) => c.key === "b:stock"), false, "shadow: the page is not touched");
      assert.equal(put.length, 1);
      assert.equal(put[0].detail.src, "burst");
      assert.ok(put[0].hash.startsWith("b"));
      assert.ok(put[0].moved >= 3, JSON.stringify(put[0]));
      const h = (await app.get("/api/health")).body.burstLinks;
      assert.deepEqual([h.mode, h.shadow.builds, h.shadow.written, h.labels], ["shadow", 1, 1, 1]);
    } finally { await app.close(); w.close(); }
  }
  {
    const { w } = setup();
    const app = await serveApp(w);
    try { assert.deepEqual((await app.get("/api/health")).body.burstLinks, { mode: "off" }); } finally { await app.close(); w.close(); }
  }
});

test("burst links shadow with story links and the gate off: both groupings are whole, so coins in unlisted cards are never counted as moved", async () => {
  const w = world();
  const T0 = K0 * B;
  // 22 narratives of two coins each: 22 cards, 20 listed (CARDS_MAX), 2 unlisted; no burst open
  const tags = new Map();
  for (let n = 0; n < 22; n++) for (let k = 0; k < 2; k++) {
    const m = w.coin(mintN(600 + n * 2 + k), `N${n}K${k}`, { parent: null });
    tags.set(m, { id: n + 1, title: `story ${n + 1}`, theme: "other" });
    for (let i = 0; i < 2 + (n % 3); i++) w.trade(m, `${m.slice(0, 4)}w${i}`, T0 + i, { usd: 20 });
  }
  w.clock.t = (T0 + 100) * 1000;
  const narr = { on: true, offer() {}, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}) };
  const book = { cfg: { windowS: 600 }, tick() { return true; }, openList: () => [], snapshot: () => ({ open: 0, top: [], tested: 0, opened: 0, ticks: 1, rejected: { stop: 0, common: 0, lift: 0, flagged: 0, noBaseline: 0 }, noBaseline: 0, lastAt: T0 }) };
  const put = [];
  w.db.storyDiffPut = (r) => put.push(r);
  w.rows.attach({ narr, bursts: { mode: "shadow", book, vocab: () => null } });
  assert.equal(w.rows.storyGate ?? null, null, "the gate is off");
  const b = await w.rows.stories("5m");
  assert.equal(b.cards.length, 22, "every card is listed (the page pages them)");
  assert.equal(b.hidden.cards, 0);
  assert.equal(b.all, undefined, "the whole grouping is never sent");
  const sh = w.rows.burstsSnapshot().shadow;
  assert.equal(sh.builds, 1);
  assert.deepEqual([sh.moved, sh.differing], [0, 0], "no burst open: nothing moved");
  assert.deepEqual(put.map((r) => [r.moved, r.merges, r.splits]), [[0, 0, 0]], "the first comparison is stored, with nothing moved");
  w.close();
});

test("the one list (Nov 30 2026): every card and every single coin is sent, ranked together by buyers over the timeframe (`rank`); only the head of it spends; tagging.paused passes through", async () => {
  const w = world();
  const T0 = K0 * B, tags = new Map(), mints = [];
  // 30 narratives of two coins each (2-4 buyers a coin, 4-8 a card), 40 single coins (1-8 buyers): more than the 20 cards and 30
  // single coins a body used to carry
  for (let n = 0; n < 30; n++) for (let k = 0; k < 2; k++) {
    const m = w.coin(mintN(700 + n * 2 + k), `N${n}K${k}`, { parent: null });
    tags.set(m, { id: n + 1, title: `story ${n + 1}`, theme: "other", ...(n === 0 ? { kind: "meme_character", about: "Pepe" } : null) });
    for (let i = 0; i < 2 + (n % 3); i++) w.trade(m, `${m}w${i}`, T0 + i, { usd: 20 });
    mints.push(m);
  }
  for (let j = 0; j < 40; j++) {
    const m = w.coin(mintN(800 + j), `L${j}`, { parent: null });
    for (let i = 0; i < 1 + (j % 8); i++) w.trade(m, `${m.slice(0, 5)}l${i}`, T0 + i, { usd: 20 });
    mints.push(m);
  }
  w.clock.t = (T0 + 100) * 1000;
  const relined = [], hot = [];
  const narr = { on: true, offer: (m, _n, o) => { if (o?.hot) hot.push(m); }, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline: (m) => relined.push(m),
    pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false, paused: { reason: "billing", since: T0 - 600 } }), snapshot: () => ({}) };
  w.rows.attach({ narr });
  const b = await w.rows.stories("5m");
  assert.deepEqual([b.cards.length, b.loose.length, b.hidden], [30, 40, { dust: 0, cards: 0, loose: 0, rows: 0 }]);
  assert.equal(hot.length, 100, "under HOT_ROWS rows: every row goes to the head of the tagger's line");
  // one ranked list: ranks 0..69, each entry's buyers (a card's distinct wallets, a coin's own) never above the one before
  const entries = [...b.cards.map((c) => ({ rank: c.rank, n: c.buyers, key: c.key })), ...b.loose.map((r) => ({ rank: r.rank, n: r.tf.buyers, key: r.mint }))].sort((x, y) => x.rank - y.rank);
  assert.deepEqual(entries.map((e) => e.rank), Array.from({ length: 70 }, (_, i) => i));
  for (let i = 1; i < entries.length; i++) assert.ok(entries[i - 1].n >= entries[i].n, `rank ${i}`);
  assert.ok(b.loose[0].rank < b.cards[b.cards.length - 1].rank, "a single coin with 8 buyers ranks above a story with 4");
  assert.deepEqual([b.cards.map((c) => c.rank), b.loose.map((r) => r.rank)].map((a) => a.every((x, i) => i === 0 || a[i - 1] < x)), [true, true], "each list is in rank order");
  // only the head of the list is read again for its line: the first SPEND_CARDS cards and SPEND_LOOSE single coins in
  // rank order (so the paid per-card work stays at 20 cards however many cards fill the top of the one list)
  const head = new Set();
  b.cards.slice(0, SPEND_CARDS).forEach((c) => c.coins.forEach((r) => head.add(r.mint)));
  b.loose.slice(0, SPEND_LOOSE).forEach((r) => head.add(r.mint));
  assert.deepEqual([SPEND_CARDS, SPEND_LOOSE], [20, 30]);
  assert.deepEqual([...relined].sort(), [...head].sort());
  assert.ok(b.cards.filter((c) => c.rank < 50).length > SPEND_CARDS, "more than 20 cards are in the first 50 entries, and still only 20 cards spend");
  // the kind of a story: its narrative's
  assert.deepEqual(b.cards.find((c) => c.key === "n:1").storyKind, { value: "meme_character", about: "Pepe" });
  assert.equal(b.cards.find((c) => c.key === "n:2").storyKind, null);
  assert.deepEqual(b.tagging.paused, { reason: "billing", since: T0 - 600 }, "the tagger's pause rides in `tagging`");
  w.close();
});

test("stories take candidates most buyers over the timeframe first (Nov 30 2026): past STORY_ROWS only the least-bought are left out, never a coin whose buyers have sold", async () => {
  const w = world();
  const T0 = K0 * B;
  for (let i = 0; i < STORY_ROWS + 5; i++) w.trade(w.coin(mintN(20_000 + i), `Q${i}`, { parent: null }), `q${i}`, T0 - 1200 + (i % 600), { usd: 20 });
  // three buyers, all sold since: no holder left, the most buyers of the hour
  const x = w.coin(mintN(30_000), "SOLD", { parent: null });
  for (let i = 0; i < 3; i++) { w.trade(x, `x${i}`, T0 - 900 + i, { usd: 20 }); w.trade(x, `x${i}`, T0 - 600 + i, { usd: 20, isBuy: false }); }
  w.clock.t = (T0 + 100) * 1000;
  const b = await w.rows.stories("1h");
  assert.equal(b.candidates, STORY_ROWS + 6);
  assert.equal(b.hidden.rows, 6, "past the cap: counted");
  assert.ok([...b.loose, ...b.cards.flatMap((c) => c.coins)].some((r) => r.mint === x), "the coin whose buyers sold is listed");
  assert.equal(b.loose[0].mint, x, "and ranks first, by its buyers");
  w.close();
});

test("a dust copy folded into a card (Nov 30 2026) is shown only: its bot-dust buyers count in neither the card's buyers nor its rank", async () => {
  const w = world();
  const T0 = K0 * B, tags = new Map();
  const a = w.coin(mintN(900), "FOO", { parent: null }), b = w.coin(mintN(901), "BAR", { parent: null });
  for (const m of [a, b]) { tags.set(m, { id: 1, title: "foo story", theme: "other" }); for (let i = 0; i < 4; i++) w.trade(m, `${m}w${i}`, T0 + i, { usd: 20 }); }
  // the same ticker and image as FOO, bought by 40 wallets for $2 each: "tiny" dust
  const d = w.coin(mintN(902), "FOO", { parent: null });
  for (let i = 0; i < 40; i++) w.trade(d, `spray${i}`, T0 + i, { usd: 2 });
  // a single coin with 10 real buyers
  const s = w.coin(mintN(903), "SOLO", { parent: null });
  for (let i = 0; i < 10; i++) w.trade(s, `${s}s${i}`, T0 + i, { usd: 20 });
  w.clock.t = (T0 + 100) * 1000;
  const narr = { on: true, offer() {}, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}) };
  w.rows.attach({ narr });
  const body = await w.rows.stories("5m");
  assert.equal(body.cards.length, 1);
  const card = body.cards[0], foo = card.coins.find((r) => r.mint === a);
  assert.deepEqual(foo.copies.map((c) => [c.mint, c.dust ?? null]), [[d, "tiny"]], "the dust coin is folded under FOO, marked");
  assert.deepEqual([card.buyers, card.coinsN, card.buyers5m], [8, 2, 8], "its 40 spray wallets are no buyers of the card, and it is no coin of the count");
  assert.deepEqual([body.loose[0].mint, body.loose[0].rank, card.rank], [s, 0, 1], "the single coin with 10 real buyers ranks above the card of 8");
  w.close();
});

test("storyKind: the card's narrative's kind, else its runner's (largest market cap), else the most-bought coin's that has one; a guest by name has none", () => {
  const k = (kind, about = null) => ({ id: 1, title: "t", theme: "other", kind, about });
  const r = (mint, mcapUsd, buyers, narrative = null, o = {}) => ({ mint, mcapUsd, tf: { buyers }, buyers5m: buyers, narrative, ...o });
  assert.deepEqual(CoinRows.storyKindOf({ narrative: k("news_event", "Fed"), coins: [r("a", 9, 9, k("person", "X"))] }), { value: "news_event", about: "Fed" });
  assert.deepEqual(CoinRows.storyKindOf({ narrative: null, coins: [r("a", 5, 9, k("animal", "Moo Deng")), r("b", 50, 1, k("person", "Elon Musk"))] }), { value: "person", about: "Elon Musk" }, "the runner's");
  assert.deepEqual(CoinRows.storyKindOf({ coins: [r("a", 5, 2, k("animal")), r("b", 50, 1), r("c", 7, 6, k("person", "Elon Musk"))] }), { value: "person", about: "Elon Musk" }, "the most bought with one");
  assert.equal(CoinRows.storyKindOf({ coins: [r("a", 5, 2, k("animal"), { byName: true })] }), null);
  assert.equal(CoinRows.storyKindOf({ coins: [] }), null);
  // kind "other" (no fitting kind) counts as none at every step
  assert.deepEqual(CoinRows.storyKindOf({ narrative: k("other"), coins: [r("a", 50, 1, k("meme_character", "Elon Musk"))] }), { value: "meme_character", about: "Elon Musk" }, "the card's other gives way to the runner's");
  assert.deepEqual(CoinRows.storyKindOf({ narrative: k("other"), coins: [r("a", 50, 1, k("other", "x")), r("b", 5, 9, k("news_event", "Fed"))] }), { value: "news_event", about: "Fed" }, "the runner's other gives way to the most bought with one");
  assert.equal(CoinRows.storyKindOf({ narrative: k("other"), coins: [r("a", 50, 1, k("other"))] }), null);
  assert.equal(CoinRows.kindOfRow(r("a", 1, 1, k("other", "x"))), null);
});

test("batched first reads: a card's group line heads it in place of a coin's own line, never over a post's model line; the 5m build hands the listed cards and their leads to the tagger", async () => {
  const L = await lineWorld();
  const { w, card, build, mints } = L;
  const ids = { model: card("model", LONG("model")), plain: card("plain", LONG("plain")) };
  const coinLines = new Map([[mints.get("model")[0], { read: true, line: { subject: "Wizard cat", happened: "Cat from the 2016 wizard hat stage meme", keys: ["wizard hat"], source: "description" }, hadImg: false, dropped: false }]]);
  const GL = { subject: "Wizard cat", happened: "Wizard cat walks across a wide stage", keys: ["Wizard cat"] };
  const handed = [];
  const narr = { on: true, quick: {}, offer() {}, tagOf: () => null, newCoins1h: () => 0, answered: () => false, storyLineOf: (m) => coinLines.get(m) ?? null, reline() {}, pageStats: () => ({ on: true, tagged: 0, pending: 0, capped: false }),
    groupLineOf: (key, ms) => (ms.includes(mints.get("model")[0]) ? GL : null), cards: (list) => handed.push(list) };
  const stored = new Map();
  const pl = { on: true, offer: () => "queued", lineOf: (id) => stored.get(id) ?? null, stateOf: (id) => (stored.has(id) ? "ok" : null), lacksQuote: () => false, refsOf: () => ({ quotedId: null, chainId: null }) };
  w.rows.attach({ narr, lines: pl });
  let c = await build();
  assert.deepEqual(c.get(ids.model).line, { subject: "Wizard cat", happened: "Wizard cat walks across a wide stage", kind: "event", by: "model", quote: false, chips: ["ai", "ai_group"], keys: ["Wizard cat"] }, "the group line over the coin's own line");
  assert.equal(c.get(ids.plain).line.by, "server", "no group line for that card");
  assert.equal(handed.length, 0, "only the 5m build hands the cards over");
  // the post's own model line stays
  const POST_LINE = { subject: "Wizard cat", happened: "Poster says a wizard cat walks across a stage", kind: "claim", by: "model", quote: false, chips: ["ai"] };
  stored.set(ids.model, POST_LINE);
  c = await build();
  assert.deepEqual(c.get(ids.model).line, POST_LINE);
  // the 5m build: every listed card with its coins and lead
  w.wk.forget(); w.rows.story.clear();
  await w.rows.stories("5m");
  assert.equal(handed.length, 1);
  const got = new Map(handed[0].map((x) => [x.key, x]));
  assert.deepEqual(got.get(ids.plain).mints, mints.get("plain"));
  assert.ok(mints.get("plain").includes(got.get(ids.plain).lead));
  // a tagger without batched reads (no `quick`): no group line, no cards
  w.rows.attach({ narr: { ...narr, quick: null }, lines: null });
  c = await build();
  assert.notDeepEqual(c.get(ids.model).line?.chips, ["ai", "ai_group"]);
  L.close();
});

test("stale-while-revalidate ({ stale: true }, the HTTP routes): a body under STALE_MS is served at once while its rebuild runs; older ones and callers without the flag wait", async () => {
  const w = world();
  const E = [0, 1].map((i) => w.coin(mintN(290 + i), `S${i}`));
  for (let i = 0; i < 6; i++) w.trade(E[0], `a${i}`, NOW - 30 + i);
  w.clock.t = NOW * 1000;
  const first = await w.rows.trending("5m", { stale: true });
  assert.deepEqual(first.rows.map((r) => r.symbol), ["S0"]);
  for (let i = 0; i < 9; i++) w.trade(E[1], `b${i}`, NOW + 1 + i);
  w.clock.t = (NOW + 10) * 1000; // past SNAP_TTL_MS, under STALE_MS
  const stale0 = w.rows.stats.servedStale;
  const again = await w.rows.trending("5m", { stale: true });
  assert.equal(again, first, "the last body, at once");
  assert.equal(w.rows.stats.servedStale, stale0 + 1);
  const fresh = await w.rows.trending("5m"); // waits for the build the stale answer started
  assert.deepEqual(fresh.rows.map((r) => r.symbol), ["S1", "S0"]);
  assert.equal(await w.rows.trending("5m", { stale: true }), fresh, "the rebuilt body is current now");
  // past STALE_MS the ask waits for the rebuild
  w.trade(E[1], "late", NOW + 40);
  w.clock.t = (NOW + 10) * 1000 + STALE_MS + 1;
  const late = await w.rows.trending("5m", { stale: true });
  assert.notEqual(late, fresh);
  // stories the same
  w.clock.t = (NOW + 60) * 1000;
  const s1 = await w.rows.stories("5m", { stale: true });
  w.clock.t = (NOW + 67) * 1000;
  assert.equal(await w.rows.stories("5m", { stale: true }), s1);
  const s2 = await w.rows.stories("5m");
  assert.notEqual(s2, s1);
  w.close();
});

test("stale-while-revalidate counts a body's age from when its build finished, not from its snapshot: a slow build is still served stale afterwards; the snapshot cap still holds", async () => {
  const w = world();
  const E = [0, 1].map((i) => w.coin(mintN(296 + i), `L${i}`));
  for (let i = 0; i < 6; i++) w.trade(E[0], `a${i}`, NOW - 30 + i);
  // every build is slow: it installs 15 s (`slow`) after its snapshot was taken (set absolutely: stories reads the snapshot twice)
  const snapOf = w.rows.snap.bind(w.rows);
  let slow = 15_000, gate = null;
  w.rows.snap = async () => { const s = await snapOf(); if (gate) await gate.promise; w.clock.t = Math.max(w.clock.t, s.at + slow); return s; };
  for (const kind of ["trending", "stories"]) {
    w.rows.trend.clear(); w.rows.story.clear(); w.rows.hit = null; gate = null;
    w.clock.t = NOW * 1000;
    const first = await w.rows[kind]("5m", { stale: true }); // snapshot at NOW, installed at NOW+15
    assert.equal(w.clock.t, (NOW + 15) * 1000);
    gate = Promise.withResolvers(); // the rebuild is held until released
    w.clock.t = (NOW + 22) * 1000; // the snapshot is 22 s old (over STALE_MS), the body 7 s
    const stale0 = w.rows.stats.servedStale;
    assert.equal(await w.rows[kind]("5m", { stale: true }), first, `${kind}: served at once, the body is young`);
    assert.equal(w.rows.stats.servedStale, stale0 + 1);
    // while that rebuild runs, an ask at NOW+30 (snapshot 30 s old, body 15 s) is still answered at once
    w.clock.t = (NOW + 30) * 1000;
    assert.equal(await w.rows[kind]("5m", { stale: true }), first, `${kind}: still served at once mid-rebuild`);
    assert.equal(w.rows.stats.servedStale, stale0 + 2);
    // past STALE_MS from the install (NOW+15), the ask waits for the rebuild
    w.clock.t = (NOW + 36) * 1000;
    const late = w.rows[kind]("5m", { stale: true });
    gate.resolve(); gate = null;
    assert.notEqual(await late, first, `${kind}: waited for the rebuild`);
    assert.equal(w.rows.stats.servedStale, stale0 + 2);
  }
  // the snapshot cap: a body whose snapshot is over STALE_SNAP_MAX_MS old waits even when it was installed recently
  slow = STALE_SNAP_MAX_MS - 5_000;
  w.rows.trend.clear(); w.rows.hit = null;
  w.clock.t = (NOW + 200) * 1000;
  const old = await w.rows.trending("5m", { stale: true }); // installed STALE_SNAP_MAX_MS - 5 s after its snapshot
  slow = 0;
  w.clock.t += 6_000; // body 6 s old, snapshot over the cap
  const stale1 = w.rows.stats.servedStale;
  assert.notEqual(await w.rows.trending("5m", { stale: true }), old, "waits for the rebuild");
  assert.equal(w.rows.stats.servedStale, stale1);
  w.close();
});

test("liveNarrIds (NARRATIVE_LIVE): the listed rows' own narratives, cards in order first then single coins, each once, capped; untagged rows and other ids skipped", () => {
  const tags = new Map([["a", { id: 7 }], ["b", { id: 7 }], ["c", { id: 3 }], ["d", { id: 9 }], ["e", null], ["f", { id: 3 }], ["g", { id: 11 }]]);
  const tagOf = (m) => tags.get(m) ?? null;
  const cards = [{ coins: [{ mint: "a" }, { mint: "b" }, { mint: "e" }] }, { coins: [{ mint: "c" }] }, { coins: [] }, {}];
  const loose = [{ mint: "f" }, { mint: "d" }, { mint: "x" }, { mint: "g" }];
  assert.deepEqual(liveNarrIds(cards, loose, tagOf), [7, 3, 9, 11]);
  assert.deepEqual(liveNarrIds(cards, loose, tagOf, 2), [7, 3], "the cap: cards first");
  assert.deepEqual(liveNarrIds(cards, loose, tagOf, 3), [7, 3, 9]);
  assert.deepEqual(liveNarrIds([], [], tagOf), []);
  assert.deepEqual(liveNarrIds(null, undefined, tagOf), []);
  // 100 single coins of 100 stories: LIVE_IDS at most
  const many = Array.from({ length: 100 }, (_, i) => ({ mint: `m${i}` }));
  assert.equal(liveNarrIds([], many, (m) => ({ id: Number(m.slice(1)) + 1 })).length, LIVE_IDS);
  assert.equal(LIVE_IDS, 60);
});

test("live stories (NARRATIVE_LIVE): the 5m build hands the listed rows' narratives to the tagger at most once a minute, the cards' first; another timeframe never; a tagger without `live` is never asked", async () => {
  const w = world();
  const T0 = K0 * B, tags = new Map();
  // 3 narratives of two coins each (cards) and 3 single tagged coins of 3 more narratives, plus an untagged single coin
  for (let n = 0; n < 3; n++) for (let k = 0; k < 2; k++) {
    const m = w.coin(mintN(900 + n * 2 + k), `LV${n}K${k}`, { parent: null });
    tags.set(m, { id: n + 1, title: `story ${n + 1}`, theme: "other" });
    for (let i = 0; i < 6 - n; i++) w.trade(m, `${m}w${i}`, T0 + i, { usd: 20 });
  }
  for (let j = 0; j < 4; j++) {
    const m = w.coin(mintN(950 + j), `LS${j}`, { parent: null });
    if (j < 3) tags.set(m, { id: 10 + j, title: `single ${j}`, theme: "other" });
    for (let i = 0; i < 1 + j; i++) w.trade(m, `${m.slice(0, 5)}s${i}`, T0 + i, { usd: 20 });
  }
  w.clock.t = (T0 + 100) * 1000;
  const seen = [];
  const base = { on: true, offer() {}, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}), seenOnPage: (ids) => { seen.push(ids); return ids.length; } };
  // off: the tagger has no `live` (NARRATIVE_LIVE=off): never asked, and the body is the same as with it on
  w.rows.attach({ narr: { ...base, live: null } });
  const off = await w.rows.stories("5m");
  assert.equal(seen.length, 0, "off: nothing handed over");
  w.rows.story.clear();
  w.rows.attach({ narr: { ...base, live: { on: true, lastIds: [], writes: 0 } } });
  const on = await w.rows.stories("5m");
  assert.equal(JSON.stringify(on), JSON.stringify(off), "the body is the same either way");
  assert.equal(seen.length, 1);
  const cardIds = on.cards.flatMap((c) => c.coins.map((r) => tags.get(r.mint)?.id)).filter((x) => x != null);
  const looseIds = on.loose.map((r) => tags.get(r.mint)?.id).filter((x) => x != null);
  assert.deepEqual(seen[0], [...new Set([...cardIds, ...looseIds])], "cards in rank order first, then the single coins");
  assert.deepEqual([...seen[0]].sort((a, b) => a - b), [1, 2, 3, 10, 11, 12]);
  // within the minute: not again; another timeframe: never
  w.rows.story.clear(); w.clock.t += 30_000;
  await w.rows.stories("5m");
  await w.rows.stories("30m");
  assert.equal(seen.length, 1, "at most once a minute, the 5m build only");
  w.rows.story.clear(); w.clock.t += LIVE_EVERY_MS;
  await w.rows.stories("5m");
  assert.equal(seen.length, 2, "a minute later: again");
  w.close();
});

// ---------------------------------------------------------------- story updates (NARRATIVE_UPDATES, docs/STORY-UPDATES-SPEC.md 2)
async function updatesWorld({ on, cues = null, quiet = false }) {
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X1 = idAt(T0 - 9 * HOUR, 1), X2 = idAt(T0 - 600, 2);
  const links = (mint, id) => w.model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img-${mint.slice(0, 4)}`, description: null, twitter: `https://x.com/anyone/status/${id}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  const tags = new Map(), nar = (id, title, about) => ({ id, title, theme: "animals", kind: "animal", about });
  const W1 = w.coin(mintN(900), "WINA", { parent: null }), W2 = w.coin(mintN(901), "WINB", { parent: null });
  const V1 = w.coin(mintN(902), "WINC", { parent: null }), V2 = w.coin(mintN(903), "WIND", { parent: null });
  const P1 = w.coin(mintN(904), "PEPA", { parent: null }), P2 = w.coin(mintN(905), "PEPB", { parent: null });
  links(W1, X1); links(W2, X2);
  for (const m of [W1, W2]) tags.set(m, nar(1, "winston the viral reddit cat", "Winston"));
  for (const m of [V1, V2]) tags.set(m, nar(2, "winston owner new cat", "winston"));
  for (const m of [P1, P2]) tags.set(m, nar(3, "pepe frog returns", "Pepe"));
  // W1 is the runner (most buyers): without updates its post X1 leads the card
  for (let i = 0; i < 6; i++) w.trade(W1, `w1${i}`, T0 + i, { usd: 20 });
  for (const m of [W2, V1, V2, P1, P2]) for (let i = 0; i < 2; i++) w.trade(m, `${m.slice(0, 4)}${i}`, T0 + i, { usd: 20 });
  const records = new Map([[X1, { id: X1, state: "ok", handle: "first", text: "winston went viral on reddit", flagged: false }], [X2, { id: X2, state: "ok", handle: "second", text: "winston memorial today", flagged: false }]]);
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "ok", state: () => "wait", snapshot: () => ({}), start() {}, stop() {} };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  // the stored updates: #1 has two (the latest from X2's wave), #3 one (shows nothing)
  w.db.updateOpen({ story_key: "n:1", at: T0 - 9 * HOUR, coins: 1, lead_mint: W1, post_id: X1, by: "code" });
  w.db.updateOpen({ story_key: "n:1", at: T0 - 600, coins: 9, lead_mint: W2, post_id: X2, subject: "Winston", happened: "Memorial posted for the reddit cat", by: "post" });
  w.db.updateOpen({ story_key: "n:3", at: T0 - 3 * HOUR, coins: 2, lead_mint: P1, by: "code" });
  w.clock.t = (T0 + 100) * 1000;
  const updates = on ? new StoryUpdates({ db: w.db, now: w.clock.now, log: quiet }) : null;
  const narr = { on: true, offer() {}, tagOf: (m) => tags.get(m) ?? null, tagAt: () => T0, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {},
    pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}), ...(on ? { updates } : null) };
  w.rows.attach({ narr });
  // story cues (STORY_CUES): `quiet` files W1 12 days before the latest update, so the story is "back"
  if (quiet) { w.db.narrAdd({ title: "winston the viral reddit cat", theme: "animals", key: "winston", at: T0 - 20 * DAY_S }); w.db.tagSet({ mint: W1, narrativeId: 1, at: T0 - 12 * DAY_S }); w.db.tagSet({ mint: W2, narrativeId: 1, at: T0 - 600 }); }
  if (cues) w.rows.attach({ cues: { mode: cues, store: w.db } });
  const b = await w.rows.stories("5m");
  return { w, b, X1, X2, T0 };
}
const DAY_S = 86_400;

test("story cues (STORY_CUES): off sends nothing and counts nothing; shadow counts and changes no card; on sends the one pill; Back beats Update", async () => {
  const off = await updatesWorld({ on: true });
  const sh = await updatesWorld({ on: true, cues: "shadow" });
  const on = await updatesWorld({ on: true, cues: "on" });
  const back = await updatesWorld({ on: true, cues: "on", quiet: true });
  const offSnap = off.w.rows.snapshot(), shSnap = sh.w.rows.snapshot(), onSnap = on.w.rows.snapshot(), bkSnap = back.w.rows.snapshot();
  assert.equal(offSnap.storyCues, undefined);
  assert.equal(JSON.stringify(off.b).includes('"cue"'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(sh.b)), JSON.parse(JSON.stringify(off.b)), "shadow: the body is exactly the off body");
  assert.deepEqual([shSnap.storyCues.mode, shSnap.storyCues.update, shSnap.storyCues.sent, shSnap.storyCues.raw.update], ["shadow", 1, 0, 1]);
  assert.equal(shSnap.storyCues.cards, sh.b.cards.length);
  const c1 = on.b.cards.find((c) => c.key === "n:1");
  assert.deepEqual(c1.cue, { pill: "update", until: on.T0 - 600 + DAY_S, fresh: { state: "update", at: on.T0 - 600, quietDays: null, coins: 9, startedAt: on.T0 - 9 * HOUR, startedFrom: "updates" } });
  assert.equal(on.b.cards.filter((c) => "cue" in c).length, 1, "only the card with something to say");
  assert.deepEqual([onSnap.storyCues.sent, onSnap.storyCues.update, onSnap.storyCues.last[0].card], [1, 1, "n:1"]);
  const b1 = back.b.cards.find((c) => c.key === "n:1");
  assert.deepEqual([b1.cue.pill, b1.cue.fresh.quietDays], ["back", 11], "12 days less the 10 minutes since: 11 whole days");
  assert.deepEqual([bkSnap.storyCues.back, bkSnap.storyCues.raw.update, bkSnap.storyCues.update], [1, 1, 0], "Back won; Update applied too");
  for (const x of [off, sh, on, back]) x.w.close();
});

test("story updates on: a narrative card with 2+ updates carries `updates` (latest, earlier, n, since) and shows the latest update's post; one update shows nothing; two cards of one about link each other", async () => {
  const { w, b, X1, X2, T0 } = await updatesWorld({ on: true });
  const card = (k) => b.cards.find((c) => c.key === k);
  assert.deepEqual(b.cards.map((c) => c.key).sort(), ["n:1", "n:2", "n:3"]);
  assert.deepEqual(card("n:1").updates, {
    n: 2, since: T0 - 9 * HOUR,
    latest: { at: T0 - 600, subject: "Winston", happened: "Memorial posted for the reddit cat", post: { id: X2, handle: "second", text: "winston memorial today", at: T0 - 600, url: postUrl(X2) }, coins: 9 },
    earlier: [{ at: T0 - 9 * HOUR, subject: null, happened: null, post: { id: X1, handle: "first", text: "winston went viral on reddit", at: T0 - 9 * HOUR, url: postUrl(X1) }, coins: 1 }],
  });
  assert.equal(card("n:1").post.id, X2, "the latest update's post is shown over the runner's");
  assert.equal("updates" in card("n:3"), false, "a story with one update shows nothing new");
  assert.equal("updates" in card("n:2"), false);
  // "Winston" and "winston": the same subject, case-folded
  assert.deepEqual(card("n:1").alsoAbout, [{ key: "n:2", title: "winston owner new cat" }]);
  assert.deepEqual(card("n:2").alsoAbout, [{ key: "n:1", title: "winston the viral reddit cat" }]);
  assert.equal("alsoAbout" in card("n:3"), false, "no other card about Pepe");
  w.close();
});

test("story updates off: no `updates` or `alsoAbout` anywhere, the runner's post as before (stored rows are never read)", async () => {
  const { w, b, X1 } = await updatesWorld({ on: false });
  const s = JSON.stringify(b);
  assert.equal(s.includes('"updates"') || s.includes('"alsoAbout"'), false);
  assert.equal(b.cards.find((c) => c.key === "n:1").post.id, X1);
  w.close();
});

test("timing log (NARRATIVE_TIMING): a coin born inside the held hour gets its 5th / 10th $1+ buyer times from the snapshot, once; a served 5m build hands its grouped coins in; off, neither is asked", async () => {
  const run = async (timing) => {
    const w = world();
    const T0 = K0 * B, tags = new Map();
    const young = w.coin(mintN(950), "YNG", { parent: null, createdAt: T0 - 50 });
    for (let i = 0; i < 12; i++) w.trade(young, `yw${i}`, T0 + i * 3, { usd: 5 });
    w.trade(young, "yw0", T0 + 40, { usd: 5 });   // a buyer counted once, at its first buy
    w.trade(young, "tiny", T0 + 1, { usd: 0.5 }); // under $1: not a buyer
    const old = w.coin(mintN(951), "OLD", { parent: null }); // created long before the held hour: left to the report script
    for (let i = 0; i < 12; i++) w.trade(old, `ow${i}`, T0 + i, { usd: 5 });
    const pair = [0, 1].map((k) => { const m = w.coin(mintN(960 + k), `N7K${k}`, { parent: null }); tags.set(m, { id: 7, title: "story 7", theme: "other" }); for (let i = 0; i < 3; i++) w.trade(m, `${m}p${i}`, T0 + i, { usd: 20 }); return m; });
    w.clock.t = (T0 + 100) * 1000;
    const asked = [], buyers = [], shown = [];
    const narr = { on: true, minBuyers: 10, offer() {}, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}),
      ...(timing ? { timing: {} } : null), timingWants: (m) => { asked.push(m); return !buyers.some((b) => b[0] === m); }, timingBuyers: (m, b5, b10) => buyers.push([m, b5, b10]), timingShown: (ms) => shown.push(...ms) };
    w.rows.attach({ narr });
    await w.rows.stories("5m");
    w.clock.t += 60_000;
    await w.rows.stories("5m");
    w.close();
    return { young, old, pair, asked, buyers, shown, T0 };
  };
  const on = await run(true);
  assert.deepEqual(on.buyers, [[on.young, (on.T0 + 12) * 1000, (on.T0 + 27) * 1000]], "the 5th and 10th distinct $1+ buyers' first buys, once");
  assert.ok(!on.asked.includes(on.old), "an older coin is not looked at");
  assert.ok(on.pair.every((m) => on.shown.includes(m)), "the story card's coins are handed in");
  assert.ok(!on.shown.includes(on.young) && !on.shown.includes(on.old), "single coins are not grouped");
  const off = await run(false);
  assert.deepEqual([off.asked, off.buyers, off.shown], [[], [], []]);
});

test("early builds (the tagger on the local model): a coin's 5th $1+ buyer schedules a tags-only build that offers the page's head and cards to the tagger, and nothing else (no post lines, no served body)", async () => {
  const L = await lineWorld();
  const { w, card, coin, T0 } = L;
  card("model", LONG("model"));
  const hot = [], handed = [], lineOffers = [], timers = [];
  w.rows.later = (ms, fn) => { const h = { ms, fn }; timers.push(h); return h; };
  const narr = { on: true, quick: {}, earlyBuyers: () => 5, offer: (m, _n, o) => { if (o?.hot) hot.push(m); }, tagOf: () => null, newCoins1h: () => 0, answered: () => false, storyLineOf: () => null, reline() {}, pageStats: () => ({ on: true, tagged: 0, pending: 0, capped: false }), groupLineOf: () => null, cards: (list) => handed.push(list) };
  const pl = { on: true, offer: () => { lineOffers.push(1); return "queued"; }, lineOf: () => null, stateOf: () => null, lacksQuote: () => false, refsOf: () => ({ quotedId: null, chainId: null }) };
  w.rows.attach({ narr, lines: pl });
  const m = coin("FRESH", null, 0);
  for (let k = 0; k < 4; k++) w.trade(m, `early${k}`, T0 + 90 + k, { usd: 20 });
  assert.equal(timers.length, 0, "four buyers: nothing yet");
  w.trade(m, "early4", T0 + 95, { usd: 20 });
  assert.equal(timers.length, 1, "the 5th buyer schedules one early build");
  timers.shift().fn();
  for (let i = 0; i < 100 && (w.rows.earlyBusy || !hot.length); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(hot.includes(m), "the new coin is offered as a page coin");
  assert.equal(handed.length, 1, "its cards go to the tagger");
  assert.equal(lineOffers.length, 0, "no post line is offered");
  assert.equal(w.rows.story.get("5m"), undefined, "nothing installed for visitors");
  assert.equal(w.rows.snapshot().early.builds, 1);
  L.close();
});

test("stories with post lines: a card past the head of the list offers its post only when PostLines earlyOf says it is early (a news account, or several launchers)", async () => {
  const L = await lineWorld();
  const ids = Array.from({ length: SPEND_CARDS + 4 }, (_, i) => L.card(`p${i}`, LONG(`p${i}`)));
  const offered = [], orig = L.lines.offer.bind(L.lines);
  L.lines.offer = (id, info) => { offered.push(id); return orig(id, info); };
  let early = new Set();
  L.lines.earlyOf = (id) => (early.has(id) ? "news" : null);
  const order = () => { L.w.wk.forget(); L.w.rows.story.clear(); return L.w.rows.stories("1h").then((b) => b.cards.filter((c) => c.kind === "post").map((c) => c.key)); };
  const keys = await order();
  assert.ok(keys.length > SPEND_CARDS, "more post cards than the head of the list");
  const head = new Set(keys.slice(0, SPEND_CARDS)), past = keys.filter((k) => !head.has(k));
  assert.ok(past.length >= 1 && past.every((k) => !offered.includes(k)), "past the head: not offered");
  offered.length = 0; early = new Set([past[0]]);
  await order();
  assert.ok(offered.includes(past[0]), "an early post past the head is offered");
  assert.ok(past.slice(1).every((k) => !offered.includes(k)), "the others past the head still are not");
  assert.ok(ids.length === SPEND_CARDS + 4);
  L.close();
});

test("event headers (EVENT_HEADERS): on puts a curated header on the tied card (subject tie) and its origin; shadow changes no card; ties are noted on the row", async () => {
  const { StoryIds } = await import("../lib/story-ids.mjs");
  const run = async (mode, header, cues = null) => {
    const L = linkWorld(), w = L.w;
    const ids = new StoryIds({ db: w.db, now: w.clock.now, log: quiet });
    w.rows.attach({ narr: L.narr, links: { mode: "on", ids, headers: { on: true, headerOf: () => null, snapshot: () => ({ on: true }) } } });
    const noted = [];
    const nowS = Math.floor(w.clock.now() / 1000);
    const source = { headers: () => [{ key: "worldlibertyfinancial", subject: "World Liberty Financial", text: header.text, source: header.source, handle: "WatcherGuru", postId: "2128196128474861742", originId: "2128196128474861742", label: header.source, newsType: header.newsType, show: header.newsType === "curated", sourcedAt: nowS - 60, headerAt: nowS - 60, postedAt: nowS - 120 }], noteCards: (k, list) => noted.push([k, list]) };
    if (mode !== "off") w.rows.attach({ events: { mode, source } });
    if (cues) w.rows.attach({ cues: { mode: cues, store: w.db } });
    const b = await w.rows.stories("5m");
    const snap = w.rows.snapshot();
    w.close();
    return { b, noted, snap };
  };
  const curated = { text: "Watcher.Guru reports World Liberty Financial froze a wallet", source: "Watcher.Guru", newsType: "curated" };
  const off = await run("off", curated), sh = await run("shadow", curated), on = await run("on", curated);
  assert.deepEqual(JSON.parse(JSON.stringify(sh.b)), JSON.parse(JSON.stringify(off.b)), "shadow: the body is exactly the off body");
  assert.deepEqual(sh.noted, [["worldlibertyfinancial", [{ key: "e:2", tie: "subject" }]]]);
  assert.deepEqual([sh.snap.eventHeaders.mode, sh.snap.eventHeaders.tied, sh.snap.eventHeaders.wouldShow, sh.snap.eventHeaders.shown], ["shadow", 1, 1, 0]);
  assert.equal(off.snap.eventHeaders, undefined);
  const c = on.b.cards.find((x) => x.key === "e:2");
  assert.deepEqual(c.line, { subject: "World Liberty Financial", happened: "Watcher.Guru reports World Liberty Financial froze a wallet", kind: "event", by: "model", quote: false, chips: ["ai", "story"] });
  assert.equal(c.event.source, "Watcher.Guru");
  assert.deepEqual([c.origin.source?.kind, c.origin.source?.handle, c.origin.source?.url], ["post", "WatcherGuru", "https://x.com/i/status/2128196128474861742"], "the origin names the same post");
  assert.equal(on.snap.eventHeaders.shown, 1);
  // an unlisted source's header is recorded, never shown
  const un = await run("on", { text: "Post by abc says World Liberty Financial froze a wallet", source: "Post by abc", newsType: "independent" });
  assert.deepEqual(JSON.parse(JSON.stringify(un.b)), JSON.parse(JSON.stringify(off.b)));
  assert.equal(un.noted.length, 1);
  // story cues (STORY_CUES=on): the News pill only where the header is on the card; EVENT_HEADERS=shadow holds it
  const cOn = await run("on", curated, "on"), cSh = await run("shadow", curated, "on");
  const e2 = cOn.b.cards.find((x) => x.key === "e:2");
  assert.equal(e2.cue?.pill, "news");
  assert.deepEqual(e2.cue.event, { type: "news", source: { handle: "WatcherGuru", label: "Watcher.Guru", postId: "2128196128474861742", at: e2.cue.event.source.at }, setAt: e2.cue.event.setAt });
  assert.equal(cOn.snap.storyCues.news, 1);
  assert.equal(cSh.b.cards.some((x) => x.cue?.pill === "news"), false, "EVENT_HEADERS=shadow: no News pill");
  assert.deepEqual([cSh.snap.storyCues.newsHeld, cSh.snap.storyCues.raw.news], [1, 1]);
});

test("post lines as header evidence: a coin whose post is only a link shows the post's line (not 'No story stated'), never once its quoted post is gone; the story header is handed each post's line and quoted text, and a model's post line on the story stays the card's line", async () => {
  const { PostLines } = await import("../lib/post-lines.mjs");
  const { StoryIds } = await import("../lib/story-ids.mjs");
  const w = world();
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X = idAt(T0 - 600, 1), Q = idAt(T0 - 9000, 2);
  const E = [0, 1, 2].map((i) => w.coin(mintN(290 + i), `Lumen${i}`));
  for (const m of E.slice(0, 2)) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  for (let i = 0; i < 51; i++) w.trade(E[i % 3], `w${i}`, T0 + i);
  const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "https://t.co/Ab12", flagged: false }]]);
  const QUOTED = { id: Q, handle: "quotedone", text: "Lumen is a new game where players build cities on Mars", at: T0 - 9000 };
  let quote = { state: "ok", kind: "post", host: null, quoted: QUOTED, chain: null };
  const posts = { peek: (id) => records.get(id) ?? null, canQueue: () => "cached", want: () => "cached", state: () => "idle", snapshot: () => ({}), start() {}, stop() {}, quoteOf: () => quote };
  w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
  w.clock.t = (T0 + 100) * 1000;
  const client = async () => ({ messages: { create: async () => ({ stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 }, content: [{ type: "text", text: JSON.stringify({ posts: [{ n: 1, subject: "Lumen", happened: "Quoted post says Lumen is a new game where players build cities on Mars", kind: "claim" }] }) }] }) } });
  const lines = new PostLines({ db: w.model.db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1 }, on: true, clientFactory: client, now: w.clock.now, fillMs: 0, log: quiet });
  w.rows.attach({ lines });
  const build = async () => { w.wk.forget(); w.rows.story.clear(); return (await w.rows.stories("1h")).cards[0]; };
  let c = await build();
  await lines.pump();
  c = await build();
  const LINE = { subject: "Lumen", happened: "Quoted post says Lumen is a new game where players build cities on Mars" };
  assert.deepEqual([c.line.subject, c.line.happened, c.line.by], [LINE.subject, LINE.happened, "model"]);
  const sl = (card, m) => card.coins.find((r) => r.mint === m)?.storyLine ?? null;
  for (const m of E.slice(0, 2)) assert.deepEqual(sl(c, m), { ...LINE, keys: sl(c, m).keys, by: "model", source: "post" }, "the link-only post's line, not 'No story stated'");
  assert.ok(!/^Lumen is|Quoted post/.test(sl(c, E[2])?.happened ?? ""), "a coin linking no post keeps its own line");
  // the quoted post is gone (deleted): a line written from it is no longer carried by the rows
  quote = { state: "ok", kind: "post", host: null, quoted: null, chain: null };
  c = await build();
  for (const m of E.slice(0, 2)) assert.notEqual(sl(c, m).source, "post");
  quote = { state: "ok", kind: "post", host: null, quoted: QUOTED, chain: null };
  // the story header (links on): it is handed the post's line and quoted text; the card keeps the post's own line
  let seen = null;
  const headers = { on: true, headerOf: (card, input) => { seen = input; return { title: "Lumen", claim: "Lumen is a new game where players build cities on Mars" }; }, snapshot: () => ({ on: true, waiting: 0 }) };
  const narr = { on: true, entities: {}, offer() {}, tagOf: () => null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: 0, pending: 0, capped: false }), refsOf: () => [], specific: () => true, parodyOf: () => null, snapshot: () => ({ refs: {} }) };
  w.rows.attach({ narr, lines, links: { mode: "on", ids: new StoryIds({ db: w.db, now: w.clock.now, log: quiet }), headers } });
  w.clock.t += 6_000;
  w.wk.forget(); w.rows.story.clear();
  c = (await w.rows.stories("5m")).cards[0]; // story ids are assigned by the 5m build
  if (c.sid && (c.coinsN ?? 0) >= 2) {
    assert.ok(seen, "the header was asked");
    const { age, ...p0 } = seen.data.posts[0];
    assert.deepEqual(p0, { text: "https://t.co/Ab12", line: `${LINE.subject}: ${LINE.happened}`, quoted: QUOTED.text });
    assert.match(age, /^\d+ (min|h|d)$/, "each post's age goes with it");
    assert.ok(seen.basis.ev >= 1);
    assert.deepEqual([c.line.subject, c.line.happened, c.line.chips.includes("story")], [LINE.subject, LINE.happened, false], "the post's own line stays");
    assert.deepEqual([c.story.title, c.story.claim, c.story.by], ["Lumen", "Lumen is a new game where players build cities on Mars", "model"]);
    assert.ok(w.rows.linksSnapshot().headers.keptPost >= 1);
  } else assert.fail(`no story card to head: ${JSON.stringify({ sid: c.sid, coinsN: c.coinsN, kind: c.kind })}`);
  lines.stop();
  w.close();
});

test("old heads and Discover's post reads: the head's posts are asked at full priority with a reserve; an old post over new coins that do not link it is carried as `earlier` while the new coins lead; new copies of the old post keep it", async () => {
  assert.deepEqual([FIRST_ROWS, POST_RESERVE, OLD_POST_S, FRESH_COIN_S], [40, 150, 86_400, 7_200]);
  const build = async (w) => { w.wk.forget(); w.rows.story.clear(); return (await w.rows.stories("5m")).cards[0]; };
  const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
  const T0 = K0 * B, X = idAt(T0 - 2 * DAY, 1), Y = idAt(T0 - 300, 2);
  const setup = ({ newLinks }) => {
    const w = world();
    const olds = [0, 1].map((i) => w.coin(mintN(388 + i), `OLDJ${i}`, { createdAt: OLD })), old = olds[0];
    const fresh = [0, 1].map((i) => w.coin(mintN(391 + i), `NEWJ${i}`, { createdAt: T0 - 600 }));
    for (const m of olds) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/a/status/${X}`, telegram: null, website: null, fetchedAt: 1, ok: true });
    if (newLinks) for (const m of fresh) w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: null, description: null, twitter: `https://x.com/b/status/${newLinks}`, telegram: null, website: null, fetchedAt: 1, ok: true });
    for (let i = 0; i < 10; i++) w.trade(olds[i % 2], `o${i}`, T0 + i);
    for (let i = 0; i < 40; i++) w.trade(fresh[i % 2], `n${i}`, T0 + i);
    const records = new Map([[X, { id: X, state: "ok", handle: "poster", text: "Jensen returns as CEO of the company today, a big day for everyone", flagged: false }]]);
    const asked = [];
    const posts = { peek: (id) => records.get(id) ?? null, canQueue: (id, o) => (records.has(id) ? "cached" : "ok"), want: (id, o) => { asked.push([id, o ?? null]); return "ok"; }, state: () => "idle", snapshot: () => ({}), start() {}, stop() {}, quoteOf: () => ({ state: "none", quoted: null }) };
    w.wk.attach({ narrative: new Narrative({ model: w.model, posts, now: w.clock.now, log: quiet }) });
    // one narrative over all four coins (as the tagger filed the new Jensen coins under the old Jensen story)
    const tags = new Map([...olds, ...fresh].map((m) => [m, { id: 7, title: "jensen huang", theme: "other" }]));
    w.rows.attach({ narr: { on: true, offer() {}, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}) } });
    w.clock.t = (T0 + 100) * 1000;
    return { w, old, fresh, asked };
  };
  // the new coins link another post (not stored yet): it is asked at full priority with the reserve
  {
    const { w, asked } = setup({ newLinks: Y });
    await build(w);
    assert.ok(asked.some(([id, o]) => id === Y && o?.low === false && o?.reserve === POST_RESERVE), `asked: ${JSON.stringify(asked)}`);
    w.close();
  }
  // new coins of the family that do not link the old post, with most of the buyers: they lead, the old post is `earlier`
  {
    const { w, fresh } = setup({ newLinks: null });
    const c = await build(w);
    assert.equal(c.post?.id, X, "the old post is still the card's post (its origin)");
    assert.deepEqual([c.earlier?.postId, c.earlier?.handle, c.earlier?.at], [X, "poster", c.post.at]);
    assert.ok(/NEWJ/.test(`${c.line?.subject} ${c.line?.happened}`) || c.line?.of?.mint && fresh.includes(c.line.of.mint), `the new coins lead: ${JSON.stringify(c.line)}`);
    assert.ok(!/Jensen returns/.test(`${c.line?.subject} ${c.line?.happened}`));
    assert.ok(w.rows.snapshot().oldHeads.cards >= 1);
    w.close();
  }
  // new copies of the old post itself: the post still leads, no `earlier`
  {
    const { w } = setup({ newLinks: X });
    const c = await build(w);
    assert.equal(c.post?.id, X);
    assert.equal(c.earlier, undefined);
    w.close();
  }
});

test("COIN_LINE_FALLBACK: off, the story lines as before with health counting what on would show; on, a read coin is quoted or filed under its narrative's title; off again, the same body", async () => {
  const w = world();
  const T0 = K0 * B, tags = new Map();
  // four coins the model read without a line: a quotable description, filed under a narrative, a title that only repeats
  // its name, nothing at all; and one the model has not read
  const mk = (i, sym, name, { description = null, title = null } = {}) => {
    const m = w.coin(mintN(900 + i), sym, { parent: null });
    w.model.setMint({ mint: m, decimals: 6, tokenProgram: T22, name, symbol: sym, uri: `https://ipfs.io/ipfs/${m}`, onchainAt: 1 });
    w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: `https://ipfs.io/ipfs/img-${sym}`, description, twitter: null, telegram: null, website: null, fetchedAt: 1, ok: true });
    if (title) tags.set(m, { id: 50 + i, title, theme: "other" });
    for (let k = 0; k < 2 + i; k++) w.trade(m, `${m.slice(0, 5)}f${k}`, T0 + k, { usd: 20 });
    return m;
  };
  const Q = mk(0, "BCAT", "Bonk Cat", { description: "a cat that bonks people on the head", title: "bonking cats" });
  const F = mk(1, "WBT", "Warren Coin", { title: "warren buffett tribute" });
  const N = mk(2, "FIONA", "Fiona the Hippo", { title: "fiona the hippo" });
  const E = mk(3, "NADA", "Nada");
  const U = mk(4, "UNRD", "Unread");
  w.clock.t = (T0 + 100) * 1000;
  const narr = { on: true, offer() {}, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: (m) => (m === U ? null : { read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}) };
  w.rows.attach({ narr });
  const build = async () => { w.clock.t += 6_000; w.wk.forget(); w.rows.story.clear(); return w.rows.stories("5m"); };
  const rowsOf = (b) => [...b.cards.flatMap((c) => c.coins ?? []), ...b.loose];
  const lineOf = (b, m) => rowsOf(b).find((r) => r.mint === m)?.storyLine;
  const headOf = (b, m) => { const c = b.cards.find((c) => c.coins?.length === 1 && c.coins[0].mint === m); return c ? c.line : b.loose.find((r) => r.mint === m)?.head?.line; };
  const view = (b) => JSON.stringify({ cards: b.cards.map((c) => [c.key, c.line, (c.coins ?? []).map((r) => [r.mint, r.storyLine, r.head ?? null])]), loose: b.loose.map((r) => [r.mint, r.storyLine, r.head ?? null]) });
  try {
    // off (the default): every read coin is "No story yet", as today; the counters say what on would give
    const off = await build();
    assert.equal(rowsOf(off).length, 5);
    for (const m of [Q, F, N, E]) assert.equal(lineOf(off, m).happened, "No story yet", m);
    assert.equal(lineOf(off, U).happened, "Not read yet: its picture", "the coin the model has not read");
    assert.deepEqual(w.rows.snapshot().lineFallback, { mode: "off", description: 1, post: 0, filed: 1, none: 2 });
    // on: the quote, the filed line (its header with the ai_group chip, no quote marks), the rest unchanged
    w.rows.attach({ lineFallback: "on" });
    const on = await build();
    assert.deepEqual(lineOf(on, Q), { subject: "Bonk Cat", happened: "a cat that bonks people on the head", keys: [], by: "server", source: "description", quote: true });
    assert.deepEqual(lineOf(on, F), { subject: "Warren Coin", happened: "Filed under: warren buffett tribute", keys: [], by: "server", source: "name", filed: true });
    assert.deepEqual(headOf(on, F), { subject: "Warren Coin", happened: "Filed under: warren buffett tribute", kind: "thin", by: "server", quote: false, chips: ["ai_group"] });
    assert.deepEqual([lineOf(on, N).happened, lineOf(on, E).happened, lineOf(on, U).happened], ["No story yet", "No story yet", lineOf(off, U).happened]);
    assert.deepEqual(w.rows.snapshot().lineFallback, { mode: "on", description: 1, post: 0, filed: 1, none: 2 });
    // off again: the body is what it was
    w.rows.attach({ lineFallback: "off" });
    const again = await build();
    assert.equal(view(again), view(off));
    assert.deepEqual(w.rows.snapshot().lineFallback, { mode: "off", description: 1, post: 0, filed: 1, none: 2 });
  } finally { w.close(); }
});

test("COIN_LINE_FALLBACK on: a read coin with no line of its own and a boilerplate description shows its linked post's stored line, never the post quoted in its place; the quote only without one", async () => {
  const L = await lineWorld();
  const { w, card, mints } = L;
  const id = card("solo", LONG("solo"), { one: true });
  const m = mints.get("solo")[0];
  w.model.setMeta(`https://ipfs.io/ipfs/${m}`, { image: `https://ipfs.io/ipfs/img-SOLO`, description: "Deployed using https://j7tracker.io", twitter: `https://x.com/a/status/${id}`, telegram: null, website: null, fetchedAt: 1, ok: true });
  const narr = { on: true, offer() {}, tagOf: () => ({ id: 9, title: "wizard cat stage", theme: "other" }), newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: 1, pending: 0, capped: false }) };
  const POST_LINE = { subject: "Wizard cat", happened: "Poster says a wizard cat walks across a stage", kind: "claim", by: "model", quote: false, chips: ["ai"], keys: [] };
  const stored = new Map([[id, POST_LINE]]);
  w.rows.attach({ narr, lines: { on: true, offer: () => "known", lineOf: (pid) => stored.get(pid) ?? null, stateOf: () => "ok", lacksQuote: () => false, refsOf: () => ({ quotedId: null, chainId: null }) } });
  const lineOf = async () => { w.clock.t += 6_000; w.wk.forget(); w.rows.story.clear(); const b = await w.rows.stories("5m"); return [...b.cards.flatMap((c) => c.coins ?? []), ...b.loose].find((r) => r.mint === m)?.storyLine; };
  const FROM_POST = { subject: "Wizard cat", happened: "Poster says a wizard cat walks across a stage", keys: [], by: "model", source: "post" };
  try {
    const off = await lineOf();
    assert.deepEqual(off, FROM_POST, "off: the post's stored line, as today");
    w.rows.attach({ lineFallback: "on" });
    assert.deepEqual(await lineOf(), off, "on: the same post line, not the post quoted");
    assert.deepEqual(w.rows.snapshot().lineFallback, { mode: "on", description: 0, post: 0, filed: 0, none: 0 }, "a coin on its post's line is not counted");
    // without a stored post line the fallback quotes the post
    stored.clear();
    const q = await lineOf();
    assert.deepEqual([q.by, q.source, q.quote, q.happened], ["server", "post", true, "solo: a cat in a wizard hat walks across a wide stage"]);
    assert.equal(w.rows.snapshot().lineFallback.post, 1);
  } finally { L.close(); }
});

test("KIND_NEWS: a headline that is a fresh post line stored as \"event\" under line rules 4+ is News; announce, claim, pitch, personal, a 30 h old post and rules 3 are not; off, the lines as before with health counting what on would mark", async () => {
  const L = await lineWorld();
  const { w, T0, card, coin, records, mints, idAt, lines } = L;
  const ROW = { asks: 1, model: "claude-haiku-5-5", at: T0, source: "post", quotedId: null, chainId: null, chips: ["ai"], state: "ok" };
  const put = (id, tag, kind, rulesV = 4) => w.model.db.lineSet({ postId: id, subject: `Subject ${tag}`, happened: `Something new happened to ${tag} today`, kind, coin: mints.get(tag)[0], ...ROW, rulesV });
  const ids = {};
  for (const [tag, kind, v] of [["ev", "event", 4], ["ann", "announce", 4], ["clm", "claim", 4], ["pit", "pitch", 4], ["per", "personal", 4], ["rthree", "event", 3]]) { ids[tag] = card(tag, LONG(tag)); put(ids[tag], tag, kind, v); }
  // a post made 30 h ago, its line stored as "event" under the current rules
  ids.old = idAt(T0 - 30 * 3600, 900);
  records.set(ids.old, { id: ids.old, state: "ok", handle: "poster", text: LONG("old"), flagged: false });
  mints.set("old", [coin("OLDA", ids.old, 5), coin("OLDB", ids.old, 3)]);
  put(ids.old, "old", "event");
  // the narrative kind "news_event" on the "ev" and "clm" coins: "clm" is what the switch hides
  const tags = new Map([...mints.get("ev"), ...mints.get("clm")].map((m) => [m, { id: mints.get("ev").includes(m) ? 71 : 72, title: mints.get("ev").includes(m) ? "ev story" : "clm story", theme: "other", kind: "news_event", about: "Someone" }]));
  w.rows.attach({ narr: { on: true, offer() {}, tagOf: (m) => tags.get(m) ?? null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: tags.size, pending: 0, capped: false }), snapshot: () => ({}) } });
  const build = async () => { w.clock.t += 6_000; w.wk.forget(); w.rows.story.clear(); return w.rows.stories("5m"); };
  const cardOf = (b, tag) => b.cards.find((c) => (c.coins ?? []).some((r) => mints.get(tag).includes(r.mint)));
  const view = (b) => JSON.stringify({ cards: b.cards.map((c) => [c.key, c.line, c.storyKind]), loose: b.loose.map((r) => [r.mint, r.head ?? null]) });
  try {
    assert.deepEqual([lines.storedOf(ids.ann), lines.storedOf(ids.rthree), lines.storedOf("nope")], [{ kind: "announce", rulesV: 4 }, { kind: "event", rulesV: 3 }, null], "the kind as stored");
    // off (the default): no `news` anywhere, no `kindNews` on the body; health counts the one News headline and the
    // news_event card that is not News
    const off = await build();
    for (const tag of Object.keys(ids)) assert.ok(cardOf(off, tag)?.line, `${tag} has a card with a line`);
    assert.equal(cardOf(off, "ann").line.kind, "event", "an announce line is shown as event");
    assert.equal(JSON.stringify(off).includes("\"news\""), false);
    assert.equal(off.kindNews, undefined);
    assert.deepEqual(w.rows.snapshot().kindNews, { mode: "off", news: 1, newsEventHidden: 1 });
    // on: only the fresh "event" line of rules 4 carries `news`
    w.rows.attach({ kindNews: "on" });
    const on = await build();
    assert.equal(on.kindNews, true);
    assert.deepEqual(Object.keys(ids).filter((tag) => cardOf(on, tag).line.news === true), ["ev"]);
    assert.deepEqual(cardOf(on, "ev").line, { ...cardOf(off, "ev").line, news: true });
    assert.deepEqual(cardOf(on, "ev").storyKind, { value: "news_event", about: "Someone" }, "the subject kind stays for its about");
    assert.deepEqual(w.rows.snapshot().kindNews, { mode: "on", news: 1, newsEventHidden: 1 });
    // off again: the lines exactly as before
    w.rows.attach({ kindNews: "off" });
    const again = await build();
    assert.equal(view(again), view(off));
    assert.equal(again.kindNews, undefined);
    assert.deepEqual(w.rows.snapshot().kindNews, { mode: "off", news: 1, newsEventHidden: 1 });
  } finally { L.close(); }
});

test("KIND_NEWS on: a coin alone on its post (a card of one row) is News by the same rule; its post's line restored as a claim is not", async () => {
  const L = await lineWorld();
  const { w, T0, card, mints } = L;
  const id = card("solo", LONG("solo"), { one: true });
  const m = mints.get("solo")[0];
  const store = (kind) => w.model.db.lineSet({ postId: id, subject: "Solo", happened: "Something new happened to solo today", kind, coin: m, asks: 1, model: "claude-haiku-5-5", at: T0, source: "post", quotedId: null, chainId: null, chips: ["ai"], state: "ok", rulesV: 4 });
  store("event");
  w.rows.attach({ kindNews: "on" });
  const headOf = async () => { w.clock.t += 6_000; w.wk.forget(); w.rows.story.clear(); const b = await w.rows.stories("5m"); const c = b.cards.find((c) => c.coins?.some((r) => r.mint === m)); return c ? c.line : b.loose.find((r) => r.mint === m)?.head?.line; };
  try {
    const h = await headOf();
    assert.deepEqual([h.subject, h.kind, h.news], ["Solo", "event", true]);
    assert.deepEqual(w.rows.snapshot().kindNews, { mode: "on", news: 1, newsEventHidden: 0 });
    // a new process reads the row again: stored as a claim, the line is no News
    store("claim");
    L.lines.cache.clear();
    const c = await headOf();
    assert.deepEqual([c.subject, c.kind, c.news], ["Solo", "claim", undefined]);
    assert.deepEqual(w.rows.snapshot().kindNews, { mode: "on", news: 0, newsEventHidden: 0 });
  } finally { L.close(); }
});

test("WAVE_CARDS: off and shadow serve the same body (shadow fills health and topic_hours); on puts the coins of a hot tag on one v: card, its members' keys summed, ranked again, its rows saying their tags", async () => {
  const L = await lineWorld();
  const { w, T0, card, coin, mints } = L;
  // four coins alone on their own posts, one card of two coins, all tagged "wave" (one deployer each, launched now);
  // a card of two untagged coins; 46 untagged coins alone, so "wave" stays under 12% of the page
  const solo = ["sa", "sb", "sc", "sd"].map((t) => { card(t, LONG(t), { one: true }); return mints.get(t)[0]; });
  card("pair", LONG("pair"));
  card("plain", LONG("plain"));
  const pad = Array.from({ length: 46 }, (_, i) => coin(`PD${i}`, null, 1));
  const tagged = [...solo, ...mints.get("pair")];
  const topics = new Map(tagged.map((m) => [m, ["wave", "sea"]]));
  for (const [i, m] of [...tagged, ...mints.get("plain"), ...pad].entries()) { const c = w.model.coins.get(m); c.launcher = `L${i}`; c.createdAt = T0 - 600; }
  w.rows.attach({ narr: { on: true, offer() {}, tagOf: () => null, newCoins1h: () => 0, answered: () => true, storyLineOf: () => ({ read: true, line: null, hadImg: false, dropped: false }), reline() {}, pageStats: () => ({ on: true, tagged: 0, pending: 0, capped: false }), snapshot: () => ({}), topicsOf: (m) => topics.get(m) ?? null } });
  const at = async (s) => { w.clock.t = s * 1000; w.wk.forget(); w.rows.story.clear(); return w.rows.stories("5m"); };
  const t1 = T0 + 110, t2 = t1 + 61;
  try {
    const O1 = await at(t1);
    assert.equal(w.rows.snapshot().waveCards, undefined, "off: no health entry");
    w.rows.attach({ waveCards: "shadow" });
    const S1 = await at(t1);
    assert.equal(JSON.stringify(S1), JSON.stringify(O1), "shadow: the body exactly as off");
    assert.deepEqual(w.rows.snapshot().waveCards, { mode: "shadow", hot: [{ tag: "sea", coins: 6, deployers: 6, lift: null }, { tag: "wave", coins: 6, deployers: 6, lift: null }], waves: 0, entriesWouldJoin: 0, coinsWouldJoin: 0, strays: 0, last: [], header: { mode: "off", withPost: 0, withLead: 0 } }, "hot once: not shown yet");
    const hour = Math.floor(t1 / 3600) * 3600;
    assert.deepEqual(w.model.db.topicHoursAt(hour).map((x) => [x.tag, x.coins, x.pageCoins]).sort(), [["", 54, 54], ["sea", 6, 54], ["wave", 6, 54]].sort(), "the hour written once");
    const S2 = await at(t2);
    const h = w.rows.snapshot().waveCards;
    assert.deepEqual([h.waves, h.entriesWouldJoin, h.coinsWouldJoin, h.strays], [1, 5, 6, 0]);
    assert.deepEqual(h.last[0].subs, [], "sea: as many coins as wave, so neither nests in the other: a coin goes with its first-listed");
    assert.equal(h.last[0].tag, "wave");
    w.rows.attach({ waveCards: "off" });
    const O2 = await at(t2);
    assert.equal(JSON.stringify(S2), JSON.stringify(O2), "shadow with a wave shown: still the body exactly as off");
    assert.equal(w.rows.snapshot().waveCards, undefined);
    // on: shown after two builds a minute apart
    w.rows.attach({ waveCards: "on" });
    const N1 = await at(t2);
    assert.equal(N1.cards.some((c) => c.key.startsWith("v:")), false, "hot once: not shown yet");
    const N2 = await at(t2 + 61);
    const v = N2.cards.find((c) => c.key === "v:wave");
    assert.ok(v, "the wave card");
    assert.deepEqual(v.coins.map((r) => r.mint).sort(), [...tagged].sort());
    assert.equal(N2.cards.some((c) => c !== v && c.coins.some((r) => tagged.includes(r.mint))), false, "its members left the page");
    assert.equal(N2.loose.some((r) => tagged.includes(r.mint)), false);
    const memberKeys = O2.cards.filter((c) => c.coins.some((r) => tagged.includes(r.mint))).map((c) => c.key);
    assert.deepEqual([...v.keys].sort(), [...memberKeys].sort(), "keys: the members'");
    assert.deepEqual(v.parts.map((p) => p.key).sort(), [...memberKeys].sort());
    assert.deepEqual([v.wave.tag, v.wave.coinsN, v.wave.deployers, v.wave.entries], ["wave", 6, 6, 5]);
    assert.deepEqual([v.line.subject, v.line.happened, v.line.by, v.line.chips], ["Wave", "6 coins from 6 deployers: sea 6", "server", ["ai_group"]]);
    assert.ok(v.origin && "deployers" in v.origin, "an origin as any card");
    assert.equal(v.buyers, O2.cards.filter((c) => memberKeys.includes(c.key)).reduce((s, c) => s + c.buyers, 0), "buyers: the members' summed");
    const ranks = [...N2.cards.map((c) => c.rank), ...N2.loose.map((r) => r.rank)].sort((a, b) => a - b);
    assert.deepEqual(ranks, ranks.map((_, i) => i), "one list ranked again");
    assert.deepEqual(v.coins[0].topics, ["wave", "sea"], "on: a row says its own tags");
    assert.equal(N2.cards.find((c) => c.coins.some((r) => r.mint === mints.get("plain")[0])).coins[0].topics, undefined, "an untagged row has none");
    assert.equal(w.rows.snapshot().waveCards.mode, "on");
    assert.deepEqual(w.rows.snapshot().waveCards.header, { mode: "off", withPost: 1, withLead: 0 }, "header off: counted, the card as before");
    // WAVE_HEADER=on: the counts and fresh launches, the tags in `also`; every coin lists "wave" first, so a member's post
    // is the wave's: the pair card's (the most buyers of the one-entry posts)
    w.rows.attach({ waveHeader: "on" });
    const pairPost = O2.cards.find((c) => c.coins.some((r) => r.mint === mints.get("pair")[0])).post;
    const H1 = (await at(t2 + 122)).cards.find((c) => c.key === "v:wave");
    assert.deepEqual([H1.line.happened, H1.wave.also, H1.post?.id, H1.origin.source?.handle], ["6 coins from 6 deployers, 6 launched in the last 6 hours", [{ tag: "sea", coinsN: 6 }], pairPost.id, "poster"]);
    assert.equal("lead" in H1.wave, false);
    assert.deepEqual(w.rows.snapshot().waveCards.header, { mode: "on", withPost: 1, withLead: 0 });
    // no coin lists it first and no post names it: no post, the lead, and no source in the origin (not the lead's post)
    for (const m of tagged) topics.set(m, ["solana", "wave", "sea"]);
    const H2 = (await at(t2 + 183)).cards.find((c) => c.key === "v:wave");
    assert.equal(H2.post, null);
    assert.ok(tagged.includes(H2.wave.lead.mint), "the most-bought coin");
    assert.deepEqual([H2.wave.firstAt, H2.wave.lastAt], [T0 - 600, T0 - 600]);
    assert.equal(H2.origin.source, null);
    assert.equal(H2.origin.lead, H2.wave.lead.mint, "the deployer facts are the lead's");
    assert.deepEqual(w.rows.snapshot().waveCards.header, { mode: "on", withPost: 0, withLead: 1 });
  } finally { L.close(); }
});
