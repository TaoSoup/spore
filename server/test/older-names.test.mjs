// Older coins of a New card's name (lib/older-names.mjs, OG_TAG=on): which one is tagged, when the tag moves, what is counted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NewCoins } from "../lib/new-coins.mjs";
import { OlderNames, OG_HOLD_MS, COUNT_GAP_MS } from "../lib/older-names.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

const NOW = 1_790_000_000, H = 3600, D = 86_400;
const mintN = (i) => { const b = Buffer.alloc(32, 6); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
const W = "FcbEAMqBvJVsfcFWDbED7geyBLR88ypcY88BoUSgmeT5";

function world() {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100); model.wakeups.attach({ hub: { emit() {} } });
  const older = new OlderNames({ model, now: clock.now, log: quiet }), nc = new NewCoins({ model, older, now: clock.now, log: quiet });
  let seq = 0;
  const w = { clock, model, older, nc, nowS: () => Math.floor(clock.t / 1000) };
  w.cap = (mint, usd) => String(Math.round(((usd / 1e9) * 1073e6 / 100) * 1e9));
  w.coin = (i, name, { age = 600, usd = 10_000, symbol = "TA" } = {}) => {
    const mint = mintN(i);
    model.upsertCoin({ mint, curve: `C_${mint.slice(-8)}`, depth: 0, quoteMint: null, ...base, virtualTokenReserves: "1073000000000000", virtualQuoteReserves: w.cap(mint, usd), tokenTotalSupply: "1000000000000000", createdAt: w.nowS() - age, launcher: W, tracked: true });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name, symbol, uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    return mint;
  };
  /** One buy of `usd`, `ago` s before now; the price keeps the coin's cap at `cap`. */
  w.trade = (mint, usd, { ago = 60, cap = 100_000 } = {}) => model.recordTrade({ sig: `S${seq++}`, mint, idx: 0, slot: 1, time: w.nowS() - ago, isBuy: true, user: `u${seq}`, baseAmount: "1000000", quoteAmount: "1", priceQuote: cap / 1e9 / 100, priceUsd: cap / 1e9, valueUsd: usd });
  w.old = (i, name, vol, o = {}) => { const m = w.coin(i, name, { age: 2 * D, usd: 100_000, ...o }); if (vol) w.trade(m, vol, { cap: o.usd ?? 100_000, ago: o.ago ?? 60 }); return m; };
  /** The card of `name` after `s` seconds. */
  w.card = async (name = "Trump Accounts", s = 31) => { clock.t += s * 1000; const b = await nc.serve(); return b.cards.find((c) => c.coins.some((r) => r.name === name)); };
  w.close = () => { nc.stop(); model.wakeups.stop(); db.close(); };
  return w;
}
const tags = (c) => (c.older ?? []).map((r) => [r.mint, r.tag]);

test("the OG is the most traded older coin of the name, not the first launched; a second still trading is named; a ticker alone joins nothing", async () => {
  const w = world(); w.coin(1, "Trump Accounts"); w.coin(2, "Ragatha's Horse", { symbol: "Horse" });
  const first = w.old(10, "Trump Accounts", 900, { age: 17 * D, usd: 3000 }), og = w.old(11, "trump accounts!", 1_000_000, { usd: 260_000 }), second = w.old(12, "Trump Accounts", 9_000, { usd: 7000 });
  w.old(13, "Something Else", 5_000_000); w.old(14, "Trump Accounts", 0);
  const c = await w.card();
  assert.deepEqual(tags(c), [[og, "og"], [second, "also"]]);
  const r = c.older[0];
  assert.deepEqual(Object.keys(r), ["mint", "name", "symbol", "image", "createdAt", "mcapUsd", "volume24hUsd", "tag"]);
  assert.deepEqual([r.symbol, r.createdAt, r.volume24hUsd], ["TA", NOW - 2 * D, 1_000_000]);
  assert.ok(Math.abs(r.mcapUsd - 260_000) < 3000, String(r.mcapUsd));
  assert.equal("olderN" in c, false, "not counted yet: nothing is said");
  await w.older.counting;
  const c2 = await w.card();
  assert.deepEqual([c2.olderN, c2.olderLive], [2, 0], `the first one (${first}) and the dead one`);
  const h = await w.card("Ragatha's Horse", 0);
  assert.equal("older" in h, false, "no older one known: the card says nothing");
  w.close();
});

test("what is no OG: too small, too little traded, not traded lately, launched within the hour", async () => {
  const w = world(); w.coin(1, "Trump Accounts", { age: 3000 });
  const small = w.old(10, "Trump Accounts", 80_000, { usd: 12_000 });
  w.old(11, "Trump Accounts", 900_000, { ago: 2400 }); w.old(12, "Trump Accounts", 4_000);
  w.old(13, "Trump Accounts", 700_000, { age: 3500 }); // still the list's own hour
  assert.deepEqual(tags(await w.card()), [[small, "also"]]);
  const near = w.old(14, "Trump Accounts", 600_000, { age: 5000 }); // older than the hour, but only 33 min before the card's coin
  assert.deepEqual(tags(await w.card()), [[small, "also"], [near, "also"]], "a place once given is kept");
  w.close();
});

test("two near each other: neither is the OG until one leaves the other behind for 15 minutes", async () => {
  const w = world(); w.coin(1, "Trump Accounts", { age: 60 });
  const a = w.old(10, "Trump Accounts", 100_000), b = w.old(11, "Trump Accounts", 60_000);
  assert.deepEqual(tags(await w.card()), [[a, "older"], [b, "older"]]);
  w.trade(b, 300_000);
  assert.deepEqual(tags(await w.card()), [[a, "older"], [b, "older"]], "not at once, and no place moves");
  for (let t = 0; t < OG_HOLD_MS; t += 5 * 60_000) { w.trade(a, 1, { ago: 1 }); w.trade(b, 1, { ago: 1 }); await w.card("Trump Accounts", 300); }
  assert.deepEqual(tags(await w.card()), [[b, "og"], [a, "also"]]);
  w.close();
});

test("the tag: kept through a dip and a short rival, gone when it stops trading, and the row stays, quiet", async () => {
  const w = world(); w.coin(1, "Trump Accounts", { age: 60 });
  const a = w.old(10, "Trump Accounts", 60_000, { usd: 21_000 });
  assert.deepEqual(tags(await w.card()), [[a, "og"]]);
  w.trade(a, 10, { cap: 14_000 }); w.model.upsertCoin({ ...w.model.get(a), virtualQuoteReserves: w.cap(a, 14_000) });
  assert.deepEqual(tags(await w.card()), [[a, "og"]], "under $20K for a moment");
  const b = w.old(11, "Trump Accounts", 500_000);
  assert.deepEqual(tags(await w.card()), [[a, "og"], [b, "also"]], "a rival must hold for 15 minutes");
  // nobody trades a any more; b goes on
  for (let i = 0; i < 4; i++) { w.trade(b, 10, { ago: 1 }); await w.card("Trump Accounts", 480); }
  const c = await w.card();
  assert.deepEqual([tags(c), c.older.map((r) => r.quiet ?? false)], [[[b, "og"], [a, "older"]], [false, true]]);
  w.close();
});

test("a launch that was not seen: its age from the first stored trade, never taken for an old coin without one", async () => {
  const w = world(); w.coin(1, "Trump Accounts", { age: 60 });
  const a = w.old(10, "Trump Accounts", 0), b = w.old(11, "Trump Accounts", 0);
  for (const m of [a, b]) w.model.coins.get(m).createdAt = null;
  w.trade(a, 400_000, { ago: 5 * H }); w.trade(a, 10); w.trade(b, 900_000, { ago: 1800 });
  const c = await w.card(), r = c.older[0];
  assert.deepEqual([tags(c), r.createdAt, r.firstSeenAt], [[[a, "og"]], null, NOW - 5 * H], "b was first seen half an hour ago");
  await w.older.counting;
  assert.equal("olderN" in (await w.card()) && w.older.counts.get("trumpaccounts").n, 0);
  w.close();
});

test("review: a coin far behind is not called near; a multi-name card keeps its rows' places and no count; a fault costs the rows, not the list", async () => {
  const w = world(); w.coin(1, "Trump Accounts", { age: 60 });
  const a = w.old(10, "Trump Accounts", 1_000_000), c = w.old(12, "Trump Accounts", 100_000);
  assert.deepEqual(tags(await w.card()), [[a, "og"], [c, "also"]]);
  const b = w.old(11, "Trump Accounts", 900_000);
  for (let i = 0; i < 5; i++) { for (const m of [a, b, c]) w.trade(m, 1, { ago: 1 }); await w.card("Trump Accounts", 240); }
  assert.deepEqual(tags(await w.card()), [[a, "older"], [b, "older"]], "the two near ones, not the third");
  // two names on one card, whichever leads
  const n1 = w.old(20, "Alpha", 9_000), n2 = w.old(21, "Beta", 8_000), n3 = w.old(22, "Beta", 7_000), A = { mint: "A", name: "Alpha", createdAt: w.nowS() - 60 }, B = { ...A, mint: "B", name: "Beta" };
  const ctx = w.model.coinRows.listCtx(), read = (g) => { let r; const it = w.older.groupsGen([g], { nowS: w.nowS() }, ctx, ["k"]); do r = it.next(); while (!r.done); return r.value[0]; };
  w.clock.t += 31_000;
  const one = read([A, B]), two = read([B, A]);
  assert.deepEqual([tags(one), tags(two), "olderN" in one], [[[n1, "also"], [n2, "also"]], [[n1, "also"], [n2, "also"]], false], `${n3} has no place`);
  w.older.groupsGen = function* () { throw new Error("broken"); };
  const card = await w.card();
  assert.deepEqual([!!card, "older" in card, w.older.stats.errors], [true, false, 1]);
  w.close();
});

test("the count: taken again after half an hour, a coin that became older since is not subtracted from it", async () => {
  const w = world(); w.coin(1, "Trump Accounts", { age: 60 }); w.old(10, "Trump Accounts", 0);
  const b = w.coin(11, "Trump Accounts", { age: 3500, usd: 2000 });
  await w.card(); await w.older.counting;
  w.clock.t += 200_000; w.trade(b, 9_000);
  const c = await w.card();
  assert.deepEqual([tags(c), c.olderN], [[[b, "also"]], 1]);
  for (let i = 0; i < 4; i++) { w.trade(b, 1, { ago: 1 }); await w.card("Trump Accounts", 480); await w.older.counting; }
  const d = await w.card();
  assert.deepEqual([w.older.stats.counts, w.older.counts.get("trumpaccounts").n, d.olderN], [2, 2, 1]);
  w.close();
});

test("counting: every name asked for once, at most one run a minute, coins of the last hour left out; three still trading", async () => {
  const w = world(); w.coin(1, "Trump Accounts", { age: 60 }); w.coin(2, "Trump Accounts", { age: 50 });
  for (let i = 0; i < 4; i++) w.old(10 + i, "Trump Accounts", 200_000 / 3 ** i);
  for (let i = 0; i < 5; i++) w.old(20 + i, "TRUMP accounts", 0);
  await w.card(); await w.older.counting;
  const c = await w.card();
  assert.deepEqual([c.older.length, c.olderN, c.olderLive], [2, 7, 2]);
  w.coin(3, "New Name"); w.old(30, "New Name", 0);
  await w.card("New Name", 6);
  assert.equal(w.older.stats.counts, 1, "within the minute");
  await w.card("New Name", COUNT_GAP_MS / 1000); await w.older.counting;
  const n = await w.card("New Name");
  assert.deepEqual([w.older.stats.counts, n.older, n.olderN, n.olderLive], [2, [], 1, 0], "only quiet ones: counted, not named");
  assert.equal(w.nc.snapshot().older.errors, 0);
  w.close();
});
