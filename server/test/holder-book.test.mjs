// The holder book (lib/holder-book.mjs, docs/NEW-VIEW-SPEC.md 3.2): balances from stored trades, read once in pages, kept
// current from the model's feed with no trade counted twice, about right (`approx`) when a little is missing or tokens
// moved between wallets, null when the trades do not add up. sqlite in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HolderBook, CURVE_TOKENS, TRADE_PAGE, KEEP_MS, COINS_MAX, RETRY_MS, tokensOut } from "../lib/holder-book.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { PLATFORM, quiet, base } from "./helpers/tree.mjs";
import { key, fakeClock } from "./helpers/chain.mjs";

const NOW = 1_790_000_000, A = key(90), T = 1e12; // T: 0.1 % of the supply
function world() {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load();
  const book = model.holderBook = new HolderBook({ model, db, now: clock.now, log: quiet });
  let seq = 0; const out = new Map();
  const w = { clock, db, model, book };
  w.coin = (mint = A, createdAt = NOW - 600) => model.upsertCoin({ mint, curve: `C${mint.slice(0, 6)}`, depth: 0, quoteMint: null, ...base, virtualTokenReserves: String(CURVE_TOKENS), createdAt, tracked: true });
  /** A trade of `x` thousandths of the supply (negative: sold), the curve moved with it unless `curve` is false; `how`: recordTrade or storeFilled. */
  w.trade = (user, x, { mint = A, time = NOW - 500, how = "recordTrade", curve = true, sig = `S${seq++}` } = {}) => {
    if (curve) { out.set(mint, (out.get(mint) ?? 0) + x * T); model.upsertCoin({ mint, virtualTokenReserves: String(CURVE_TOKENS - out.get(mint)) }); }
    return model[how]({ sig, mint, idx: 0, slot: 1, time, isBuy: x > 0, user, baseAmount: String(Math.abs(x) * T), quoteAmount: "1", priceQuote: 1, priceUsd: 1e-5, valueUsd: 5 });
  };
  w.load = async (...m) => { book.want(m.length ? m : [A]); while (book.loading) await book.loading; };
  w.close = () => { model.wakeups.stop(); db.close(); };
  return w;
}

test("holders and the ten largest from stored trades, in pages; live and filled rows added, a replayed one never", async () => {
  const w = world(); w.coin();
  const N = TRADE_PAGE + 40;
  for (let i = 0; i < N; i++) w.trade(`u${i}`, i < 10 ? 10 : 0.5, { time: NOW - 500 + (i % 7) });
  assert.equal(w.book.of(A), null, "not loaded yet");
  await w.load();
  assert.deepEqual(w.book.of(A), { n: N, top10Pct: 10 });
  w.trade("u0", -10); assert.deepEqual(w.book.of(A), { n: N - 1, top10Pct: 9.1 }, "a live sale");
  w.trade("late", 20, { how: "storeFilled", time: NOW - 590 }); assert.deepEqual(w.book.of(A), { n: N, top10Pct: 11 }, "a filled row, older than the others");
  assert.equal(w.trade("late", 20, { sig: "S-dup", curve: false }), true);
  assert.equal(w.trade("late", 20, { sig: "S-dup", curve: false }), false);
  assert.equal(w.book.coins.get(A).bal.get("late"), 40 * T, "the replayed row is not counted again");
  w.close();
});

test("trades that arrive while a coin loads are counted once", async () => {
  const w = world(); w.coin();
  for (let i = 0; i < TRADE_PAGE * 3; i++) w.trade(`u${i}`, 0.1);
  // the loader steps by hand: a live row (newer) and a filled row (older than the page position) between its pages
  w.book.run = async (gen) => {
    let n = 0, r;
    while (!(r = gen.next()).done) if (++n === 1) { w.trade("live", 5, { time: NOW - 1 }); w.trade("filled", 5, { how: "storeFilled", time: NOW - 599 }); }
    return { value: r.value, cpuMs: 1, maxSliceMs: 1 };
  };
  await w.load();
  assert.deepEqual([w.book.coins.get(A).bal.get("live"), w.book.coins.get(A).bal.get("filled"), w.book.of(A).n], [5 * T, 5 * T, TRADE_PAGE * 3 + 2]);
  w.close();
});

test("null when the trades do not add up: the launch missed, a wallet that sold more than it bought, no reserves; the fill mends it", async () => {
  const w = world(); w.coin();
  w.trade("a", 30); w.trade("b", 30);
  w.model.upsertCoin({ mint: A, virtualTokenReserves: String(CURVE_TOKENS - 120 * T) }); // 60 more left the curve than stored
  await w.load();
  assert.equal(w.book.of(A), null);
  w.trade("c", 60, { how: "storeFilled", curve: false, time: NOW - 599 });
  assert.deepEqual(w.book.of(A), { n: 3, top10Pct: 12 });
  assert.deepEqual([w.book.snapshot().known, w.book.snapshot().approx, w.book.snapshot().unknown], [1, 0, 0]);
  // more wallets sold what they never bought than two in three of the holders: nobody can say who holds
  for (const [i, u] of ["d", "e", "f"].entries()) { w.trade(u, -1, { curve: false }); w.model.upsertCoin({ mint: A, virtualTokenReserves: String(CURVE_TOKENS - (119 - i) * T) }); }
  assert.equal(w.book.of(A), null);
  assert.deepEqual([w.book.snapshot().known, w.book.snapshot().approx, w.book.snapshot().unknown], [0, 0, 1]);
  assert.equal(tokensOut({ migrated: true, tokenTotalSupply: "1000000000000000", poolBase: "200000000000000" }), 800 * T);
  assert.deepEqual([tokensOut({ migrated: true, poolBase: null }), tokensOut({ virtualTokenReserves: null }), tokensOut(undefined)], [null, null, null]);
  w.close();
});

test("approx: one wallet that got its tokens from another, or a small gap, takes a holder off, not the whole count", async () => {
  const w = world(); w.coin();
  for (let i = 0; i < 40; i++) w.trade(`u${i}`, 10);
  await w.load();
  assert.deepEqual(w.book.of(A), { n: 40, top10Pct: 10 });
  // u0 sends its tokens to x, who sells them: u0 still looks like a holder, so x is taken off; u0 may be a tenth of the top ten
  w.trade("x", -10);
  assert.deepEqual(w.book.of(A), { n: 40, top10Pct: 10 }, "1 % of the supply, one wallet of 40: as before");
  w.trade("x", -5); assert.deepEqual(w.book.of(A), { n: 39, top10Pct: null, approx: true }, "more than 1 % under zero");
  // many small ones are no exact count either
  const q = world(); q.coin(); for (let i = 0; i < 40; i++) q.trade(`u${i}`, 10);
  for (let i = 0; i < 10; i++) q.trade(`x${i}`, -0.5);
  await q.load(); assert.deepEqual(q.book.of(A), { n: 30, top10Pct: null, approx: true });
  // some trades missed: up to 5 % of the supply
  const g = world(); g.coin(); for (let i = 0; i < 1234; i++) g.trade(`u${i}`, 0.2);
  const left = (x) => g.model.upsertCoin({ mint: A, virtualTokenReserves: String(CURVE_TOKENS - (246.8 + x) * T) });
  await g.load(); assert.equal(g.book.of(A).n, 1234);
  left(40); assert.deepEqual(g.book.of(A), { n: 1200, top10Pct: null, approx: true }, "two digits kept");
  left(51); assert.equal(g.book.of(A), null);
  for (const x of [w, q, g]) x.close();
});

test("settled: waits for the loads of the coins named, no longer than told, and ends with the book", async () => {
  const w = world(); w.coin(); w.trade("a", 5);
  assert.equal(await w.book.settled([A], 1), true, "not asked for: nothing to wait for");
  w.book.want([A]); assert.equal(await w.book.settled([A], 60_000), true);
  assert.equal(w.book.of(A).n, 1);
  const h = world(), seen = []; for (const i of [93, 94, 95]) h.coin(key(i)); const load = h.book.run;
  h.book.run = async (g) => { const r = await load(g); seen.push([93, 94, 95].filter((i) => h.book.coins.get(key(i)).state === "ready").length, h.book.coins.get(key(95)).state); return r; };
  h.book.want([key(93), key(94), key(95)]); await h.book.settled([key(95)], 60_000);
  assert.deepEqual(seen, [1, "wait", 2, "ready"], "the coins waited for go next"); h.close();
  const s = world(); s.coin(); s.book.run = () => new Promise(() => {});
  s.book.want([A]); assert.equal(await s.book.settled([A], 5), false);
  const p = s.book.settled([A], 60_000); s.book.stop(); assert.equal(await p, true);
  assert.equal(s.book.waiters.size, 0);
  w.close(); s.close();
});

test("only coins launched in the last 24 h; dropped 10 minutes after the last list; at most 600, one in use never pushed out; a failed load tried again", async () => {
  const w = world(); w.coin(); w.coin(key(91), NOW - 86_500); w.trade("a", 5);
  await w.load(A, key(91), key(92));
  assert.deepEqual([...w.book.coins.keys()], [A]);
  w.clock.t += KEEP_MS + 1; await w.load(key(92));
  assert.equal(w.book.coins.size, 0);
  const many = Array.from({ length: COINS_MAX + 5 }, (_, i) => `m${i}`);
  for (const m of many) w.model.coins.set(m, { mint: m, createdAt: NOW, virtualTokenReserves: String(CURVE_TOKENS) });
  await w.load(...many); await w.load(...many);
  assert.deepEqual([w.book.coins.size, w.book.stats.loads, w.book.coins.has("m0")], [COINS_MAX, COINS_MAX + 1, true]);
  w.clock.t += KEEP_MS + 1;
  const run = w.book.run; w.book.run = async () => { throw new Error("disk"); };
  await w.load(A); assert.deepEqual([w.book.of(A), w.book.stats.errors], [null, 1]);
  w.book.run = run; await w.load(A); assert.equal(w.book.of(A), null, "not at once");
  w.clock.t += RETRY_MS; await w.load(A); assert.deepEqual(w.book.of(A), { n: 1, top10Pct: 0.5 });
  w.close();
});
