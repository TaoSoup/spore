// Grouped coins on a New card (lib/group-rows.mjs, lib/wallet-spread.mjs, GROUP_ROWS=on; docs/NEW-VIEW-SPEC.md 9). The
// cards are live ones of Dec 14 2026, 12:41 UTC, with their measured figures. A fake clock, sqlite in memory, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINDOW_S } from "../lib/new-coins.mjs";
import { FAIL_LOG_MS, broadOf, leadOrder, secondRow, tagOf, holdTag, saysOf, LEAD_HOLD_MS, SECOND_HOLD_MS, TAG_HOLD_MS, OG_TAG_HOLD_MS, UNKNOWN_WAIT_MS, OPEN_MAX, OPEN_TTL_MS, OPEN_ASK, VIEW_KEEP_MS } from "../lib/group-rows.mjs";
import { SpreadBook, SpreadWorker, reduceSpread, SPREAD_SQL, TTL_MS, MAX_AGE_MS, RETRY_MS, QUEUE_MAX, RESTARTS, RESTART_MS } from "../lib/wallet-spread.mjs";
import { Rewards } from "../lib/rewards.mjs";
import { RewardNames } from "../lib/reward-names.mjs";
import { Db } from "../lib/db.mjs";
import { loadConfig } from "../lib/config.mjs";
import { postUrl } from "../lib/narrative.mjs";
import { feeSharingConfigPda, pk } from "../lib/sdk.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";
import { D, H, M, MCDX, MSFTX, NOW, USDC, W, WBTC, http, mintN, world } from "./helpers/group-world.mjs";

const gh = (name) => ({ kind: "github", text: "GitHub account", name, pct: null, title: "t" }), kind = (k, name = null) => ({ kind: k, text: k, name, pct: null, title: "t" });

test("Inscribe: the newest launch with real buying leads; the hour's most traded coin is second, \"most\", never the OG under an hour", async () => {
  const w = world();
  const a = w.put(1, "Inscribe", { age: 12 * M, cap: 24_000, v: 21_800, t3: 17, b: 728 }), b = w.put(2, "Inscribe", { age: 6 * M, cap: 3200, v: 2000, t3: 20, b: 76 });
  const c = w.put(3, "Inscribe", { age: 9 * M, cap: 7000, v: 4000, t3: 99, b: 9 }), d = w.put(4, "Inscribe", { age: 34 * M, cap: 192_000, v: 506_000, t3: 7, b: 2837 });
  const { group: g, coins } = await w.card("Inscribe", 1);
  assert.deepEqual([g.v, g.leads, g.leadWhy], [1, [a, d, c, b], "real"], "the two with real buying, the newest first; then the one over $4K, then the one under it");
  assert.deepEqual([g.second.mint, g.second.tag, g.second.why, g.second.buyers24h, g.second.top3Pct, g.second.trading], [d, "most", "young", 2837, 7, true]);
  assert.deepEqual([g.n, g.hourN, g.olderN, g.top, g.feesDiffer, g.pairsDiffer], [4, 2, 0, null, false, false]);
  assert.deepEqual(Object.keys(g.of).sort(), coins.map((r) => r.mint).sort());
  assert.deepEqual(g.of[c], { volume24hUsd: 4000, buyers24h: 9, top3Pct: 99, live: true, pair: null });
  assert.deepEqual(Object.keys(g.second), ["mint", "name", "symbol", "image", "createdAt", "mcapUsd", "volume24hUsd", "buyers24h", "top3Pct", "live", "trading", "pair", "fee", "tag", "why"]);
  assert.deepEqual([w.reads, w.noted.at(-1)], [[], [d]], "a coin under an hour old is read from memory; the fee reader hears of the second row");
  await w.close();
});

test("q-proof: the older coin with twice everybody's broad volume is the OG; the pairs differ", async () => {
  const w = world();
  const a = w.put(1, "Quantum Proof", { age: 46 * M, cap: 5300, v: 75_700, t3: 11, b: 553, quote: WBTC });
  const b = w.put(2, "quantum-proof", { age: 11 * H, cap: 5310, v: 220_000, t3: 4, b: 900 }); w.put(3, "Quantum Proof", { age: 2 * D, cap: 9000, v: 28_400, t3: 0, b: 300 });
  const { group: g } = await w.card("Quantum Proof", 1);
  assert.deepEqual([g.leads, g.second.mint, g.second.tag, "why" in g.second, g.second.pair, g.pairsDiffer], [[a], b, "og", false, null, true]);
  assert.deepEqual([g.of[a].pair.mint, g.of[a].pair.symbol, g.of[a].pair.name], [WBTC, "WBTC", "Wrapped BTC (Wormhole)"]);
  assert.deepEqual([g.n, g.hourN, g.olderN, w.reads.sort()], [3, 0, 1, [b, mintN(3)].sort()]);
  await w.close();
});

test("NEXT STRANGER, Rex and Bitcoin Cat: why the second row is not the OG; a quiet coin that traded more is named, with and without a second row (MM Coin)", async () => {
  const w = world();
  w.put(1, "NEXT STRANGER", { age: 46 * M, cap: 9000, v: 140_900, t3: 4, b: 700 }); const n2 = w.put(2, "NEXT STRANGER", { age: 3 * D, cap: 8000, v: 18_600, t3: 11, b: 161 });
  w.put(11, "Rex", { age: 5 * M, cap: 4060, v: 14_000, t3: 17, b: 201 }); const r2 = w.put(12, "Rex", { age: 27 * D, cap: 9000, v: 7900, t3: 30, b: 60 }), r3 = w.put(13, "Rex", { age: 5.6 * H, cap: 9000, v: 73_500, t3: 20, b: 300, ago: 92 * M });
  w.put(21, "Bitcoin Cat", { age: 10 * M, cap: 5000, v: 9000, t3: 10, b: 90 }); const c2 = w.put(22, "Bitcoin Cat", { age: 2 * D, cap: 500_000, v: 686_000, t3: 1, b: 900 }); w.put(23, "Bitcoin Cat", { age: 2 * D, cap: 400_000, v: 524_000, t3: 20, b: 600, quote: WBTC });
  w.put(31, "MM Coin", { age: 10 * M, cap: 5000, v: 9000, t3: 98, b: 90 }); const m2 = w.put(32, "MM Coin", { age: 2 * D, cap: 5000, v: 75_700, t3: 5, b: 400, ago: 3 * H });
  const b = await w.body(1), g = Object.fromEntries(b.cards.map((c) => [c.coins[0].name, c.group]));
  assert.deepEqual([g["NEXT STRANGER"].second.mint, g["NEXT STRANGER"].second.tag, g["NEXT STRANGER"].second.why], [n2, "also", "small"]);
  assert.deepEqual([g.Rex.second.mint, g.Rex.second.tag, g.Rex.second.why, g.Rex.top], [r2, "also", "small", { mint: r3, volume24hUsd: 73_500, live: false, buyers24h: 300, top3Pct: 20 }]);
  const s = g["Bitcoin Cat"].second; assert.deepEqual([s.mint, s.tag, s.why, s.rivalUsd], [c2, "most", "close", 524_000]);
  assert.deepEqual([g["MM Coin"].second, g["MM Coin"].top.mint, g["MM Coin"].leadWhy, g["MM Coin"].n], [null, m2, "buyers", 2]);
  await w.close();
});

test("Magic Computer Swarm: the launch the page lists leads, with no buyer; the one under $4K that people buy is second", async () => {
  const w = world(), a = w.put(1, "Magic Computer Swarm", { age: 9 * M, cap: 4060 }), b = w.put(2, "Magic Computer Swarm", { age: 51 * M, cap: 3730, v: 44_700, t3: 12, b: 256 });
  w.put(3, "Magic Computer Swarm", { age: 11 * H, cap: 9000, v: 36_200, t3: 12, b: 368 });
  const { group: g } = await w.card("Magic Computer Swarm", 1);
  assert.deepEqual([g.leads, g.leadWhy, g.of[a].buyers24h, g.second.mint, g.second.tag, g.second.why], [[a, b], "buyers", 0, b, "most", "young"]);
  await w.close();
});

test("UNITED GOLD RESERVE: nobody bought the one new launch: it leads by buyers; the older one is the OG; the pairs differ", async () => {
  const w = world(), a = w.put(1, "UNITED GOLD RESERVE", { age: 20 * M, cap: 3000, quote: MCDX });
  w.trade(a, 0.5, { cap: 3000, isBuy: false }); // its price, for the list
  const o = w.put(2, "UNITED GOLD RESERVE", { age: 4 * D, cap: 1_320_000, v: 149_000, t3: 14, b: 1370, quote: USDC }); w.put(3, "UNITED GOLD RESERVE", { age: 4 * D, cap: 4000, v: 2600, t3: 0, b: 40 });
  const { group: g } = await w.card("UNITED GOLD RESERVE", 1);
  assert.deepEqual([g.leads, g.leadWhy, g.of[a].buyers24h, g.second.mint, g.second.tag, g.second.pair.symbol, g.of[a].pair.name, g.pairsDiffer], [[a], "buyers", 0, o, "og", "USDC", "McDonald's xStock", true]);
  await w.close();
});

test("Quantkid: $698K from 3 buyers is never second, only named; the other one is \"unknown\" until its wallets are counted, then by the rule", async () => {
  const w = world(); w.put(1, "Quantkid", { age: 10 * M, cap: 5000, v: 9000, t3: 10, b: 90 });
  const big = w.put(2, "Quantkid", { age: D, cap: 50_000, v: 698_000, t3: 100, b: 3 }), sol = w.put(3, "Quantkid", { age: D, cap: 50_000, v: 363_000, t3: 5, b: 800 });
  // the big one's answer comes, the other's hangs
  let go; const read = w.book.reader.read; w.book.reader.read = async (m, s) => { if (m === sol) await new Promise((r) => { go = r; }); return read(m, s); };
  w.book.settled = async (m, ms) => { assert.ok(m.length === 2 && ms === 1500); await new Promise((r) => setTimeout(r, 20)); return false; };
  let g = (await w.card("Quantkid", 1)).group;
  assert.deepEqual([g.second, g.top, w.g.stats.late], [null, { mint: big, volume24hUsd: 698_000, live: true, buyers24h: 3, top3Pct: 100 }, 1], "not counted: it waits; the named one traded 8 s ago");
  for (let t = 0; t < UNKNOWN_WAIT_MS; t += 10_000) g = (await w.card("Quantkid", 10)).group;
  assert.deepEqual([g.second.mint, g.second.tag, g.second.why, g.second.buyers24h, g.second.top3Pct, g.top.mint], [sol, "also", "unknown", null, null, big]);
  go(); await new Promise((r) => setTimeout(r, 5));
  g = (await w.card("Quantkid", 6)).group;
  assert.deepEqual([g.second.mint, g.second.tag, "why" in g.second, g.second.buyers24h, g.top.mint], [sol, "og", false, 800, big], "set once it is known: $344.9K and nothing near it");
  // reads fail from here on: the old shares serve for a while, then nothing is known, whoever still asks
  w.book.reader.read = async () => { throw new Error("broken"); }; delete w.book.settled; w.trade(sol, 24_000_000, { cap: 50_000, user: "whale" });
  g = (await w.card("Quantkid", TTL_MS / 1000 + 1)).group; assert.deepEqual([g.second.tag, g.second.top3Pct], ["og", 5]);
  for (let t = TTL_MS; t < MAX_AGE_MS; t += 60_000) { w.trade(sol, 10_000, { cap: 50_000 }); g = (await w.card("Quantkid", 60)).group; }
  assert.deepEqual([g.second.mint, g.second.tag, g.second.why, g.second.top3Pct, g.second.buyers24h], [sol, "also", "unknown", null, null]);
  await w.close();
});

test("MoltBunker: a coin whose launch was not seen belongs by its first stored trade, may be second, never leads, and is never the OG in its first hour", async () => {
  const w = world(), a = w.put(1, "MoltBunker", { age: 41 * M, cap: 5160, v: 38_700, t3: 10, b: 328, quote: MSFTX });
  const u = w.coin(2, "MOLTBUNKER", { cap: 17_800, dated: false }); w.trade(u, 5, { ago: 22 * M, cap: 17_800 }); w.vol(u, 105_000, 7, 910, { cap: 17_800 });
  const { group: g, coins } = await w.card("MoltBunker", 1), s = g.second;
  assert.deepEqual([coins.length, g.leads, s.mint, s.tag, s.why, s.createdAt, s.firstSeenAt], [1, [a], u, "most", "young", null, NOW - 22 * M]);
  assert.deepEqual([g.n, g.hourN, g.olderN, w.model.coinRows.stats.firstReads], [2, 0, 0, 1]);
  await w.card("MoltBunker", 6); assert.equal(w.model.coinRows.stats.firstReads, 1, "its first trade is read once");
  await w.close();
});

test("an older rival whose wallets are not counted: no OG while its plain volume is near; none of it waits twice; a failed read is asked again later", async () => {
  const w = world(); w.put(1, "Wait", { age: 10 * M, cap: 5000, v: 9000, t3: 10, b: 90 });
  const o = w.put(2, "Wait", { age: D, cap: 50_000, v: 100_000, t3: 5, b: 300 }); w.broken = true;
  let g = (await w.card("Wait", 1)).group; assert.equal(g.second, null);
  g = (await w.card("Wait", 21)).group; assert.deepEqual([g.second.tag, g.second.why, w.reads.length, w.book.snapshot().errors], ["also", "unknown", 1, 1]);
  w.broken = false; w.clock.t += RETRY_MS; await w.card("Wait", 1); await new Promise((r) => setTimeout(r, 5));
  g = (await w.card("Wait", 6)).group; assert.deepEqual([g.second.mint, g.second.tag, w.reads.length], [o, "og", 2]);
  await w.card("Wait", TTL_MS / 1000 + 1); await new Promise((r) => setTimeout(r, 5)); assert.equal(w.reads.length, 3, "again after five minutes");
  await w.close();
});

test("leadOrder: a new leader must have qualified for 20 s without a break; the old one keeps its place within $2.4K and 60 %; a tie keeps it too", () => {
  const c = (mint, createdAt, mcapUsd = 5000, buyers = 50, top3Pct = 10) => ({ mint, createdAt, mcapUsd, buyers, top3Pct });
  let s = leadOrder([c("a", 1)], null, 0); assert.deepEqual([s.order, s.why], [["a"], "real"]);
  s = leadOrder([c("a", 1), c("b", 2)], s, 1000); assert.deepEqual(s.order, ["a", "b"]);
  s = leadOrder([c("a", 1), c("b", 2, 3000)], s, 15_000); s = leadOrder([c("a", 1), c("b", 2)], s, 16_000);
  assert.equal(leadOrder([c("a", 1), c("b", 2)], s, 16_000 + LEAD_HOLD_MS - 1).mint, "a", "it dipped: the wait began again");
  s = leadOrder([c("a", 1), c("b", 2)], s, 16_000 + LEAD_HOLD_MS); assert.equal(s.mint, "b");
  s = leadOrder([c("a", 1), c("b", 2, 2400, 5, 60)], s, 40_000); assert.deepEqual([s.mint, s.why], ["b", "kept"], "it leads on what it had");
  assert.equal(leadOrder([c("a", 1), c("b", 2, 2399)], s, 41_000).mint, "a"); assert.equal(leadOrder([c("a", 1), c("b", 2, 9000, 50, 61)], s, 41_000).mint, "a");
  // nobody has real buying: the most buyers, a new one after 20 s
  const z = (mint, createdAt, buyers) => c(mint, createdAt, 3000, buyers);
  s = leadOrder([z("a", 1, 3), z("b", 2, 3)], null, 0); assert.deepEqual([s.mint, s.why], ["b", "buyers"], "first sight: the newest of two alike");
  s = leadOrder([z("a", 1, 3), z("b", 2, 3), z("d", 3, 3)], s, 5000); assert.deepEqual(s.order, ["b", "d", "a"], "a tie keeps the one that leads");
  s = leadOrder([z("a", 1, 4), z("b", 2, 3)], s, 10_000); assert.equal(s.mint, "b");
  s = leadOrder([z("a", 1, 4), z("b", 2, 3)], s, 10_000 + LEAD_HOLD_MS); assert.equal(s.mint, "a");
  // what the page lists by default first (Magic Computer Swarm: $4.06K, nobody bought; $3.73K, 256 buyers)
  assert.deepEqual(leadOrder([c("a", 1, 3730, 256), c("b", 2, 4060, 0, null)], null, 0).order, ["b", "a"]);
  assert.deepEqual(leadOrder([c("a", 1), { ...c("b", 2), holders: 4 }, { ...c("d", 3, 4500, 3), holders: 5 }], null, 0).order, ["a", "d", "b"]);
  // unknown wallets are no real buying
  assert.equal(leadOrder([c("a", 1), c("b", 2, 9000, 900, null)], null, 0).mint, "a");
  assert.equal(leadOrder([z("a", 1, 4), c("q", 3)], s, 31_000).mint, "a", "the first with real buying waits too");
});

test("secondRow and the tag: a change holds 3 min, the OG tag 15 min, at once when the shown one stopped trading or the figures no longer bear the tag", () => {
  const c = (mint, broad, usd = broad ?? 0) => ({ mint, broad, usd });
  let s = secondRow([c("a", 10), c("b", 5)], null, 0); assert.equal(s.mint, "a");
  s = secondRow([c("a", 10), c("b", 50)], s, 1000); assert.equal(s.mint, "a");
  assert.equal(secondRow([c("a", 10), c("b", 50)], s, 1000 + SECOND_HOLD_MS - 1).mint, "a");
  assert.equal(secondRow([c("a", 10), c("b", 50)], s, 1000 + SECOND_HOLD_MS).mint, "b");
  assert.equal(secondRow([c("b", 50)], s, 1001).mint, "b"); assert.equal(secondRow([], s, 1001).mint, null);
  s = secondRow([c("u", null, 900)], null, 0); assert.equal(s.mint, null); s = secondRow([c("u", null, 900)], s, UNKNOWN_WAIT_MS); assert.equal(s.mint, "u");
  assert.equal(secondRow([c("u", null, 900), c("k", 5)], s, UNKNOWN_WAIT_MS + 1).mint, "k", "a counted one is never kept waiting by it");
  const x = (broad, o = {}) => ({ mint: "x", usd: broad, broad, ageS: 2 * H, ...o }), r = (broad) => ({ mint: "r", usd: broad, broad });
  assert.deepEqual(tagOf(x(50_000), r(25_000), [r(10)]), { tag: "og" });
  assert.deepEqual(tagOf(x(50_000), r(25_001), [r(10)]), { tag: "most", why: "lead", rivalUsd: 25_001 });
  assert.deepEqual(tagOf(x(50_000, { ageS: H }), r(0), []), { tag: "most", why: "young" }); assert.deepEqual(tagOf(x(24_999), r(0), []), { tag: "most", why: "small" });
  assert.deepEqual(tagOf(x(50_000), r(0), [{ mint: "q", usd: 60_000, broad: null }]), { tag: "also", why: "close", rivalUsd: 60_000 }, "a rival not counted has all its volume");
  assert.deepEqual([tagOf(x(15_000), r(12_500), [], { og: true }).tag, tagOf(x(14_999), r(0), [], { og: true }).tag, tagOf(x(15_000), r(12_501), [], { og: true }).tag], ["og", "most", "most"]);
  let t = holdTag({ tag: "also", why: "unknown" }, null, 0); t = holdTag({ tag: "og" }, t, 1); assert.equal(t.tag, "og", "the first known tag is at once");
  for (const [was, now] of [["og", { tag: "most", why: "lead" }], ["og", { tag: "also", why: "lead" }], ["og", { tag: "also", why: "unknown" }], ["most", { tag: "also", why: "lead" }], ["most", { tag: "also", why: "unknown" }]]) assert.equal(holdTag(now, { tag: was, known: true, next: null }, 1000).tag, now.tag, "a claim is taken back at once");
  t = holdTag({ tag: "also", why: "lead" }, t, 1000); t = holdTag({ tag: "most" }, t, 2000); assert.equal(holdTag({ tag: "most" }, t, 1999 + TAG_HOLD_MS).tag, "also"); t = holdTag({ tag: "most" }, t, 2000 + TAG_HOLD_MS); assert.equal(t.tag, "most");
  t = holdTag({ tag: "og" }, t, 2e6); assert.equal(holdTag({ tag: "og" }, t, 2e6 + OG_TAG_HOLD_MS - 1).tag, "most"); assert.equal(holdTag({ tag: "og" }, t, 2e6 + OG_TAG_HOLD_MS).tag, "og");
  t = holdTag({ tag: "also", why: "unknown" }, { tag: "og", known: true, next: null }, 0); assert.equal(holdTag({ tag: "og" }, t, 1).tag, "also", "lost for want of figures: it holds again before it returns");
  assert.deepEqual([broadOf(698_000, 100), broadOf(100, null), broadOf(0, null), broadOf(200, 25)], [0, null, 0, 150]);
});

test("the held OG and second row on real cards: 0.6 of the figures keep the tag, a coin passing its first hour keeps its wallets", async () => {
  const w = world(); w.put(1, "Keep", { age: 5 * M, cap: 3000, v: 100, t3: 0, b: 10 });
  const y = w.put(2, "Keep", { age: 59 * M, cap: 90_000, v: 60_000, t3: 5, b: 400 });
  let c = await w.card("Keep", 1); assert.deepEqual([c.group.leads[0], c.group.second], [y, null], "it leads while it is the one with real buying");
  let release; w.hang = new Promise((r) => { release = r; });
  c = await w.card("Keep", 2 * M); let g = c.group;
  assert.deepEqual([g.leads, g.second.mint, g.second.tag, g.second.top3Pct, w.reads], [[mintN(1)], y, "og", 5, []], "its figures of a moment ago stand");
  release(); await w.close();
});

test("the new coin overtakes: Most traded and OG go with the read that shows it, and the reason given is the tag's own", async () => {
  const w = world(), a = w.put(1, "Pass", { age: 5 * M, cap: 9000, v: 20_000, t3: 5, b: 90 }), o = w.put(2, "Pass", { age: 2 * D, cap: 90_000, v: 30_000, t3: 5, b: 400 });
  const p = w.put(11, "Crown", { age: 5 * M, cap: 9000, v: 10_000, t3: 5, b: 90 }), q = w.put(12, "Crown", { age: 2 * D, cap: 90_000, v: 100_000, t3: 5, b: 400 });
  const tags = async (s) => { const b = await w.body(s), of = (m) => { const x = b.cards.find((c) => c.coins[0].mint === m).group.second; return [x.mint, x.tag, x.why]; }; return [of(a), of(p)]; };
  assert.deepEqual(await tags(1), [[o, "most", "lead"], [q, "og", undefined]]);
  w.vol(a, 400_000, 5, 300, { cap: 9000 }); w.vol(p, 400_000, 5, 300, { cap: 9000 });
  assert.deepEqual(await tags(6), [[o, "also", "lead"], [q, "also", "lead"]]);
  await w.close();
});

test("a card of several names (one post): only the lead's name can be second; the others count and are opened", async () => {
  const w = world(), post = "https://x.com/a/status/1990000000000000001";
  const a = w.put(1, "Left", { age: 5 * M, cap: 5000, v: 9000, t3: 10, b: 90, twitter: post }); w.put(2, "Right", { age: 8 * M, cap: 3000, v: 50, t3: 0, b: 4, twitter: post });
  const r = w.put(3, "Right", { age: D, cap: 90_000, v: 90_000, t3: 0, b: 500 }), l = w.put(4, "Left", { age: D, cap: 9000, v: 9100, t3: 0, b: 50 });
  const c = await w.card("Left", 1), g = c.group;
  assert.deepEqual([g.leads[0], g.second.mint, g.second.tag, g.top.mint, g.n], [a, l, "also", r, 4]);
  const o = await w.g.open(c.key); assert.deepEqual([o.rows.map((x) => x.mint), o.rest, o.cut], [[mintN(2), r], 0, false]);
  await w.close();
});

test("what is counted: launches of the hour nobody follows, older coins nobody trades; fees and pairs over the whole group", async () => {
  const fees = { [mintN(1)]: kind("creator"), [mintN(8)]: kind("holders") }, w = world({ fees });
  w.put(1, "THESA", { age: 10 * M, cap: 3000, v: 2, t3: 0, b: 1 }); w.put(8, "THESA", { age: 3 * D, cap: 3000, quote: USDC }); w.put(9, "Thesa", { age: 4 * D, cap: 3000 });
  w.model.waves = { launchesSince: () => [1, 50, 51].map((i) => ({ mint: mintN(i), t: NOW - 10 * M, name: "THESA", symbol: "T", creator: W, by: W })) };
  w.older.count = () => null;
  let g = (await w.card("THESA", 1)).group; assert.deepEqual([g.n, g.hourN, g.olderN, g.feesDiffer, g.pairsDiffer], [3, 2, 0, false, false], "the old ones are not counted yet");
  delete w.older.count; w.older.count(); await w.older.counting; g = (await w.card("THESA", 6)).group;
  assert.deepEqual([g.n, g.hourN, g.olderN, g.feesDiffer, g.pairsDiffer], [5, 2, 2, true, true]);
  const card = await w.card("THESA", 6); assert.deepEqual([card.launch.coins, card.group.n - 1 - card.group.hourN - card.group.olderN], [3, 0]);
  w.model.waves = null; await w.close();
});

test("says: its own post's words about its own fee; nothing near, taken back, another kind or another coin's post: nothing", async () => {
  const s = (f, t) => saysOf(f, t), cyber = kind("charity", "Cybersecurity Reach Foundation");
  assert.equal(s(gh("x"), "Dev is broke, ALL FEES to his\nGithub https://t.co/a"), "fees to his github");
  assert.equal(s(cyber, "100% of fees to cyber, lets go"), "fees to cyber");
  assert.equal(s(kind("charity", "Concerns Of Police Survivors"), "the police shot her. we want justice"), null);
  assert.equal(s(kind("charity", "Doctors Without Borders"), "proceeds go to Doctors!"), "proceeds go to doctors");
  for (const [f, t] of [[kind("creator"), "charity not suported anymore"], [cyber, "charity not suported anymore"], [gh("x"), "no fees to github, ever"], [gh("x"), "fees are locked. Github is down"], [gh("x"), "fees go to my old friend on github"], [gh("x"), null], [gh("x"), ""], [null, "fees to github"], [kind("charity"), "fees to charity"]]) assert.equal(s(f, t), null, String(t));
  const id = "1990000000000000001", id2 = "1990000000000000002", stored = new Map([[id, { state: "ok", handle: "a", text: "all fees to his github", flagged: false }]]);
  const posts = { peek: (i) => stored.get(i) ?? null, state: (i) => stored.get(i)?.state ?? "idle", want: () => assert.fail("a post was asked for") };
  const w = world({ posts, fees: { [mintN(1)]: gh("dev"), [mintN(2)]: gh("dev") } });
  w.put(1, "Says", { age: 5 * M, cap: 5000, v: 9000, t3: 10, b: 90, twitter: postUrl(id) }); w.put(2, "Says", { age: D, cap: 9000, v: 9100, t3: 0, b: 50, twitter: postUrl(id2) });
  const g = (await w.card("Says", 1)).group;
  assert.deepEqual([g.of[mintN(1)].says, "says" in g.second, g.second.fee.name], ["fees to his github", false, "dev"]);
  await w.close();
});

test("the switch: off the body is as before, there is no route and nothing is counted; on only `group` is added; a fault drops the field, never the list", async () => {
  const run = async (groups) => {
    const w = world({ groups }); w.put(1, "Twin", { age: 5 * M, cap: 5000, v: 9000, t3: 10, b: 90 }); w.put(2, "Twin", { age: D, cap: 90_000, v: 90_000, t3: 0, b: 500 }); w.put(3, "Solo", { age: 9 * M, cap: 5000 });
    const h = await http(w); w.clock.t += 31_000;
    const body = await (await h.get("/api/new")).json(), r = await h.get(`/api/new/group/${mintN(1)}`), health = (await (await h.get("/api/health")).json()).newView;
    const out = { body, status: r.status, error: await r.json(), health }; await h.close();
    return { w, out };
  };
  const off = await run(false), on = await run(true), strip = JSON.parse(JSON.stringify(on.out.body)); for (const c of strip.cards) { assert.equal(c.group.v, 1); delete c.group; }
  assert.deepEqual(strip, off.out.body); assert.equal(JSON.stringify(strip), JSON.stringify(off.out.body));
  assert.deepEqual([off.out.status, off.out.error, "groups" in off.out.health, off.w.older.keepMints, off.w.reads, "groups" in off.w.nc.stats.wallMs], [404, { error: "not found" }, false, false, [], false]);
  assert.ok([...off.w.older.counts.values()].every((c) => !("mints" in c)));
  assert.deepEqual([on.out.status, on.out.health.groups.cards, on.out.health.groups.og, on.out.health.groups.spreads.reads, on.out.health.groups.spreads.queue, on.out.health.groups.errors], [200, 2, 1, 1, 0, 0]);
  const solo = on.out.body.cards.find((c) => c.coins[0].name === "Solo").group; assert.deepEqual([solo.n, solo.second, solo.top, solo.hourN + solo.olderN], [1, null, null, 0]);
  // one card's fault, then the whole pass's
  const w = on.w; w.model.imageOfMint = () => { throw new Error("no"); };
  let b = await w.body(6); assert.deepEqual([b.cards.length, b.cards.map((c) => "group" in c).sort(), w.g.stats.errors], [2, [false, true], 1]);
  const said = []; w.g.log = { warn: (x) => said.push(x) };
  for (let i = 0; i < 20; i++) await w.body(6);
  assert.deepEqual([said.length, w.g.stats.errors, w.g.stats.lastError], [0, 21, "no"], "a lasting fault was logged once and is counted");
  delete w.model.imageOfMint; w.older.namesOf = () => { throw new Error("other"); };
  b = await w.body(6); assert.deepEqual([b.cards.length, b.cards.some((c) => "group" in c), said], [2, false, ["group rows: list: other"]]);
  w.older.namesOf = () => { throw new Error("no"); }; await w.body(6); assert.equal(said.length, 1); await w.body(FAIL_LOG_MS / 1000); assert.equal(said.length, 2);
  await on.w.close(); await off.w.close();
});

test("GET /api/new/group/:key: 400, 404, the order, 20 rows, what is left out, one answer for 15 s, at most six coins asked for, no request", async () => {
  const w = world(), name = "Open", a = w.put(1, name, { age: 2 * M, cap: 5000, v: 9000, t3: 10, b: 90 }), og = w.put(2, name, { age: 3 * D, cap: 900_000, v: 900_000, t3: 0, b: 500 });
  const late = w.put(3, name, { age: 9 * M, cap: 3000, v: 40, t3: 0, b: 4 }), soon = w.put(4, name, { age: 5 * M, cap: 2000, v: 30, t3: 0, b: 4 }); w.put(5, name, { age: 4 * M, cap: 3000 }); // nobody bought 5
  const live = [], quietOnes = [];
  for (let i = 0; i < 12; i++) live.push(w.put(20 + i, name, { age: 2 * D, cap: 9000, v: 20_000 + i * 1000, t3: 10, b: 30 }));
  for (let i = 0; i < 10; i++) quietOnes.push(w.put(40 + i, name, { age: 2 * D, cap: 9000, v: 50_000 + i * 1000, t3: 10, b: 30, ago: 2 * H }));
  w.put(60, name, { age: 2 * D, cap: 9000, v: 400, t3: 10, b: 30 });
  const h = await http(w);
  try {
    assert.deepEqual([(await h.get("/api/new/group/nope")).status, (await h.get(`/api/new/group/${a}`)).status], [400, 404], "no list was built yet");
    const c = await w.card(name, 1), before = w.reads.length; assert.deepEqual([c.key, c.group.leads[0], c.group.second.mint, before], [late, a, og, 4]);
    const [r, r2] = await Promise.all([h.get(`/api/new/group/${c.key}`), h.get(`/api/new/group/${c.key}`)]), o = await r.json();
    assert.deepEqual([r.status, r.headers.get("cache-control"), o.key, o.asOf, w.g.stats.opens], [200, "no-cache", c.key, NOW + 1, 1], "two asks, one build");
    assert.equal((await h.get(`/api/new/group/${c.key}`, { "if-none-match": r2.headers.get("etag") })).status, 304);
    assert.deepEqual(w.reads.slice(before).sort(), live.slice(-OPEN_ASK).sort(), "the trading ones first");
    const got = o.rows.map((x) => x.mint), known = o.rows.filter((x) => x.createdAt < NOW - H && x.trading && x.top3Pct !== null).map((x) => x.volume24hUsd);
    assert.deepEqual(o.also.map((x) => [x.mint, x.volume24hUsd, "tag" in x]), [[a, 9000, false], [og, 900_000, false]], "the two that are on the card, for a page that draws others");
    assert.deepEqual([got.length, got.slice(0, 2), got.slice(2, 14).sort(), got.slice(14).every((m) => quietOnes.includes(m))], [OPEN_MAX, [soon, late], [...live].sort(), true]);
    assert.deepEqual(known, [...known].sort((x, y) => y - x)); assert.ok(!got.includes(a) && !got.includes(og) && !got.includes(mintN(5)));
    assert.deepEqual([o.cut, o.rest, o.rest + o.rows.length], [true, c.group.n - 2 - OPEN_MAX, c.group.hourN + c.group.olderN]);
    assert.ok(!("tag" in o.rows[0]) && o.rows.at(-1).trading === false); assert.deepEqual([w.peeked.at(-1), w.noted.flat().includes(late)], [[a, og, ...got], true]);
    assert.ok(!w.noted.flat().includes(live[0]), "the opened rows are never asked for");
    w.clock.t += OPEN_TTL_MS; await h.get(`/api/new/group/${c.key}`); assert.equal(w.g.stats.opens, 2);
    w.clock.t += VIEW_KEEP_MS; assert.equal((await h.get(`/api/new/group/${c.key}`)).status, 404);
  } finally { await h.close(); await w.close(); }
});

test("rewards.peek: the stored label and the name read before show; nothing is asked or queued", async () => {
  const db = new Db(":memory:"), m = mintN(1), m2 = mintN(2), m3 = mintN(3), pda = feeSharingConfigPda(pk(m)).toBase58(), at = Date.UTC(2026, 11, 1) / 1000;
  const coins = new Map([[m, { mint: m, creator: pda, createdAt: at, launcher: W }], [m2, { mint: m2, creator: W, createdAt: at, refreshedAt: at + 9 }], [m3, { mint: m3, creator: feeSharingConfigPda(pk(m3)).toBase58(), createdAt: at, launcher: W }]]);
  const never = () => assert.fail("a request"), names = new RewardNames({ db, fetchImpl: never, now: () => NOW * 1000 });
  const r = new Rewards({ model: { coins }, db, rpc: { call: never }, names, now: () => NOW * 1000, log: quiet, later: never });
  db.db.prepare("INSERT INTO coin_rewards VALUES (?, ?, 1, ?)").run(m, JSON.stringify([{ a: W, bps: 10_000, k: "social", id: "7", p: 2 }]), NOW - 100);
  db.db.prepare("INSERT INTO reward_names VALUES ('github', '7', 'octo', NULL, 1, ?, ?)").run(NOW - 100, NOW + 100);
  assert.deepEqual([m, m2, m3].map((x) => r.rewardOf(x)), [null, null, null]);
  await r.peek([m, m2, m3, "unknown"]);
  assert.deepEqual([r.rewardOf(m).kind, r.rewardOf(m).name, r.rewardOf(m2).kind, r.rewardOf(m3), r.queued], ["github", "octo", "creator", null, 0]);
  r.stop(); db.close();
});

test("SpreadBook: the most volume first, one at a time, 200 waiting at most; a dead worker rejects and comes back at most five times", async () => {
  const clock = fakeClock(1e12), order = [], gates = [], reader = { read: (m) => new Promise((r) => { order.push(m); gates.push(() => r({ usd: 1, top3Usd: 1, buyers: 1 })); }) };
  const b = new SpreadBook({ reader, now: clock.now, log: quiet }), tick = () => new Promise((r) => setTimeout(r, 1));
  b.want([{ mint: "first", usd: 1 }]); await tick();
  const asked = b.want(Array.from({ length: QUEUE_MAX + 50 }, (_, i) => ({ mint: `m${i}`, usd: i }))); b.want([{ mint: "m240", usd: 240 }]);
  assert.deepEqual([b.snapshot().queue, b.stats.dropped, asked.length, asked.includes("m49")], [QUEUE_MAX + 1, 50, QUEUE_MAX, false]);
  gates.shift()(); await tick(); gates.shift()(); await tick(); assert.deepEqual(order, ["first", "m249", "m248"]);
  assert.equal(await b.settled(["m249"], 5), true); assert.equal(await b.settled(["m1", "m240"], 5), false);
  b.stop(); gates.shift()?.();
  const made = []; class W2 { constructor() { this.on2 = {}; made.push(this); } on(k, f) { this.on2[k] = f; } postMessage(m) { this.last = m; } terminate() { return Promise.resolve(); } }
  const sw = new SpreadWorker({ file: "x", Worker: W2, now: clock.now });
  assert.equal(made.length, 0, "no worker before the first question");
  for (let i = 0; i <= RESTARTS; i++) { const p = sw.read("a", 1); made.at(-1).on2.error(new Error("boom")); made.at(-1).on2.exit(1); await assert.rejects(p, /boom/); await assert.rejects(sw.read("a", 1), /ended|given up/); clock.t += RESTART_MS; }
  await assert.rejects(sw.read("a", 1), /given up/); assert.equal(made.length, RESTARTS + 1); await sw.stop();
  // an answer in between and the count starts again: a few ends spread over weeks are no reason to give up
  made.length = 0; const s2 = new SpreadWorker({ file: "x", Worker: W2, now: clock.now });
  for (let i = 0; i < RESTARTS * 3; i++) { const p = s2.read("a", 1), k = made.at(-1); k.on2.message({ id: k.last.id, usd: 1, top3Usd: 1, buyers: 1 }); await p; k.on2.exit(1); clock.t += RESTART_MS; }
  assert.equal(made.length, RESTARTS * 3); await s2.stop();
});

test("the worker reads a coin's 24 h on its own connection; a busy coin and a full hour of trades hold no step of the list over 8 ms", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-spread-")), file = join(dir, "spore.sqlite"), db = new Db(file), now = Math.floor(Date.now() / 1000);
  const ins = db.db.prepare("INSERT INTO trades (sig, mint, idx, slot, time, is_buy, user, base_amount, quote_amount, price_quote, price_usd, value_usd) VALUES (?, 'BUSY', 0, 1, ?, ?, ?, '1', '1', 1, 1, ?)");
  db.transaction(() => { for (let i = 0; i < 50_000; i++) ins.run(`s${i}`, now - (i % 80_000), i % 2, `w${i % 9000}`, i % 9000 < 3 ? 100 : 0.5); ins.run("old", now - 90_000, 1, "gone", 1e6); });
  const sw = new SpreadWorker({ file });
  try {
    const r = await sw.read("BUSY", now - D), want = reduceSpread(db.db.prepare(SPREAD_SQL).all("BUSY", now - D));
    assert.deepEqual([r.usd, r.top3Usd, r.buyers], [want.usd, want.top3Usd, want.buyers]); assert.ok(r.top3Usd > 1000 && r.ms > 0);
    assert.deepEqual([(await sw.read("NONE", 0)).usd], [0]);
  } finally { await sw.stop(); db.close(); rmSync(dir, { recursive: true, force: true }); }
  // the list's side: a held hour of 120,000 trades, 40 cards
  const w = world(), rows = w.model.coinRows; for (let i = 0; i < 40; i++) { w.put(100 + i, `Load ${i}`, { age: 30 * M, cap: 5000, v: 6000, t3: 5, b: 20 }); w.put(200 + i, `Load ${i}`, { age: D, cap: 90_000, v: 90_000, t3: 0, b: 20 }); }
  for (let i = 0; i < 120_000; i++) rows.record({ mint: mintN(100 + (i % 40)), time: w.nowS() - 60, isBuy: true, user: `w${i % 30_000}`, valueUsd: 1, priceUsd: 5e-6 });
  const prepared = []; const prep = w.db.db.prepare.bind(w.db.db); w.db.db.prepare = (sql) => { prepared.push(sql); return prep(sql); };
  for (let i = 0; i < 5; i++) await w.body(6);
  // compiled by now; the longest step of each build, the best of five (the whole suite runs beside this one)
  const steps = []; for (let i = 0; i < 5; i++) { w.g.stats.maxStepMs = 0; await w.body(6); steps.push(w.g.stats.maxStepMs); }
  assert.equal(w.g.stats.cards, 40); assert.equal(w.reads.length, 40); assert.ok(!prepared.some((s) => /FROM trades/.test(s) && /GROUP BY/.test(s)), "the reader is the only one that reads a coin's trades");
  assert.ok(Math.min(...steps) < 8, `${steps.join(", ")} ms at ${w.g.stats.lastStep}`);
  await w.close();
});

test("config: GROUP_ROWS is off by default", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-grp-cfg-"));
  try {
    const c = (env) => loadConfig({ DATA_DIR: join(dir, "d"), ...env }, { here: dir }).newView.groupRows;
    assert.deepEqual([c({}), c({ GROUP_ROWS: "on" }), WINDOW_S], [false, true, 3600]); assert.throws(() => c({ GROUP_ROWS: "yes" }), /GROUP_ROWS="yes" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- SAME_TICKER (lib/same-ticker.mjs; docs/NEW-VIEW-SPEC.md 9.1)
/** A card "Skydive" ($SKY, a new launch with buyers) beside coins of other names: rule D's counts come with the list after the first. */
const tickWorld = (o = {}) => {
  const w = world({ ticks: true, ...o });
  w.lead = w.put(1, "Skydive", { age: 10 * M, cap: 6000, v: 9000, t3: 10, b: 90, symbol: "SKY", twitter: "https://x.com/a/status/42", extra: { launcher: "L1", creator: "L1" } });
  for (let i = 0; i < 5; i++) w.coin(100 + i, `Sky old ${i}`, { age: 5 * D, symbol: "SKY" }); // five older coins of the ticker: it is rare
  return w;
};
const two = async (w, name = "Skydive", s = 31) => { await w.card(name, 1); return w.card(name, s); };

test("same ticker: with no coin of the name trading, the coin D links is the second row, tagged \"tick\" with its reasons, never OG", async () => {
  const w = tickWorld();
  const o = w.put(2, "OpenAI Skydive", { age: 3 * D, cap: 900_000, v: 900_000, t3: 0, b: 500, symbol: "sky", extra: { launcher: "L2", creator: "L2" } });
  w.put(3, "Noise", { age: 3 * H, cap: 50_000, v: 80_000, t3: 10, b: 400, symbol: "SKY", quote: WBTC, extra: { launcher: "L3", creator: "L3" } }); // another pair, nothing shared
  const first = await w.card("Skydive", 1); assert.deepEqual([first.group.second, "tickN" in first.group], [null, false], "not counted yet: nothing said");
  const { group: g } = await w.card("Skydive", 31);
  assert.deepEqual([g.second.mint, g.second.tag, g.second.reasons, g.second.most, "why" in g.second, g.tickN, g.n], [o, "tick", ["rare"], true, false, 1, 1]);
  assert.deepEqual(Object.keys(g.second).slice(-3), ["tag", "reasons", "most"]);
  assert.ok(!w.noted.flat().includes(o), "the reward reader is not told of a same-ticker row");
  const h = w.g.snapshot().ticks; assert.deepEqual([h.ready, h.tickCards, h.tickRows, h.errors, h.ticks, h.index], [1, 1, 1, 0, 1, 1]);
  // a fault in a same-ticker row of "Show all" leaves `tick` off; the rows of the name stand
  const nameOf = w.model.nameOf.bind(w.model); w.model.nameOf = (m) => { if (m === o) throw new Error("row fault"); return nameOf(m); };
  const b = await w.g.open(first.key);
  assert.deepEqual([b.also.map((x) => x.mint), "tick" in b, w.t.stats.lastError], [[w.lead], false, "row fault"]);
  await w.close();
});

test("same ticker: fill-only: a coin of the name that trades keeps the second row; the linked coin is only in \"Show all\", after the name's", async () => {
  const w = tickWorld();
  const s = w.put(2, "Skydive", { age: 2 * D, cap: 20_000, v: 20_000, t3: 10, b: 60, symbol: "SKYD" });
  const o = w.put(3, "OpenAI Skydive", { age: 3 * D, cap: 900_000, v: 900_000, t3: 0, b: 500, symbol: "SKY", extra: { launcher: "L2", creator: "L2" } });
  const c = await two(w), g = c.group;
  assert.deepEqual([g.second.mint, g.second.tag, "reasons" in g.second, g.tickN, g.n], [s, "most", false, 1, 2], "chosen and tagged as without the switch: among the coins of the name");
  const b = await w.g.open(c.key);
  assert.deepEqual([b.rows.length, b.also.map((x) => x.mint).sort(), b.tick.map((x) => [x.mint, x.reasons]), b.tickCut, b.rest], [0, [w.lead, s].sort(), [[o, ["rare"]]], false, 0]);
  await w.close();
});

test("same ticker: \"most\" only with more broad volume than the lead and every other coin; the reasons in their order", async () => {
  const cid = "QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco", w = tickWorld();
  w.model.setMeta(`https://ipfs.io/ipfs/${w.lead}`, { ...w.model.metaFor({ mint: w.lead }), image: `https://ipfs.io/ipfs/${cid}` });
  // the lead's picture (another gateway) and launch wallet, launched in its hour on its pair: picture, launcher, rare, hour
  const y = w.put(2, "Sky Dive Official", { age: 30 * M, cap: 7000, v: 7000, t3: 10, b: 50, symbol: "$SKY", image: `https://cf-ipfs.com/ipfs/${cid}?img=1`, extra: { launcher: "L1", creator: "L1" } });
  // the lead's post, two hours old (a launch of the hour linking it would be on the card): post, rare
  const z = w.put(3, "Sky Fan", { age: 2 * H, cap: 7000, v: 6000, t3: 10, b: 50, symbol: "SKY", twitter: "https://twitter.com/b/status/42?s=20", extra: { launcher: "L3", creator: "L3" } });
  const c = await two(w), g = c.group;
  assert.deepEqual([g.second.mint, g.second.tag, g.second.reasons, "most" in g.second, g.tickN], [y, "tick", ["picture", "launcher", "rare", "hour"], false, 2], "the lead has $9K");
  const b = await w.g.open(c.key); assert.deepEqual(b.tick.map((x) => [x.mint, x.reasons]), [[y, ["picture", "launcher", "rare", "hour"]], [z, ["post", "rare"]]], "this hour's launch first");
  await w.close();
});

test("same ticker: the switch: off nothing of it is constructed or said; a fault drops only the same-ticker part", async () => {
  const run = async (ticks) => {
    const w = world({ ticks }); w.put(1, "Skydive", { age: 10 * M, cap: 6000, v: 9000, t3: 10, b: 90, symbol: "SKY" });
    w.put(2, "OpenAI Skydive", { age: 3 * D, cap: 900_000, v: 900_000, t3: 0, b: 500, symbol: "SKY" });
    const a = await w.card("Skydive", 1), b = await w.card("Skydive", 31);
    return { w, a, b, open: await w.g.open(b.key) };
  };
  const off = await run(false), on = await run(true);
  for (const x of [off.a, off.b, off.open]) assert.ok(!/"(tickN|reasons|tick|tickCut|most)"/.test(JSON.stringify(x)), "no new field");
  assert.deepEqual([off.b.group.second, off.w.g.ticks, "ticks" in off.w.g.snapshot()], [null, null, false]);
  assert.deepEqual([on.b.group.second.tag, on.b.group.tickN, on.open.tick.length], ["tick", 1, 1]);
  // the same list with the switch on but nothing linked: the body is the one the switch off makes, `tickN` aside
  const strip = (b) => JSON.parse(JSON.stringify(b, (k, v) => (k === "tickN" ? undefined : v)));
  const w = on.w; w.t.need = () => { throw new Error("tick fault"); };
  const c = await w.card("Skydive", 31);
  assert.deepEqual([c.group.second, "tickN" in c.group, c.group.n, w.t.stats.errors, w.t.stats.lastError, w.g.stats.errors], [null, false, 1, 1, "tick fault", 0]);
  assert.deepEqual(strip(c), strip((await off.w.card("Skydive", 31))));
  await on.w.close(); await off.w.close();
});

test("config: SAME_TICKER is off by default", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-tick-cfg-"));
  try {
    const c = (env) => loadConfig({ DATA_DIR: join(dir, "d"), ...env }, { here: dir }).newView.sameTicker;
    assert.deepEqual([c({}), c({ SAME_TICKER: "on" })], [false, true]); assert.throws(() => c({ SAME_TICKER: "yes" }), /SAME_TICKER="yes" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("same ticker: a coin of the name still waiting for its wallets holds the place: no linked row meanwhile", async () => {
  const w = tickWorld();
  const s = w.put(2, "Skydive", { age: 2 * D, cap: 20_000, v: 20_000, t3: 10, b: 60, symbol: "SKYD" });
  w.put(3, "OpenAI Skydive", { age: 3 * D, cap: 900_000, v: 900_000, t3: 0, b: 500, symbol: "SKY", extra: { launcher: "L2", creator: "L2" } });
  w.hang = new Promise(() => {}); // the worker does not answer
  const c = await two(w, "Skydive", 10);
  assert.deepEqual([c.group.second, c.group.tickN], [null, 1], "the name's coin waits UNKNOWN_WAIT_MS; the linked one does not fill in");
  const c2 = await w.card("Skydive", UNKNOWN_WAIT_MS / 1000); assert.deepEqual([c2.group.second.mint, c2.group.second.why], [s, "unknown"]);
  await w.close();
});
