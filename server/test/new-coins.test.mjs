// New launches (lib/new-coins.mjs, GET /api/new) and what NEW_VIEW / REWARDS add to the stories rows (lib/coinrows.mjs
// factsGen): docs/NEW-VIEW-SPEC.md 3.3 and 3.4. A fake clock, sqlite in memory, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NewCoins, CardMemory, groupNew, CARD_KEEP_MS, FLOOR_MCAP, HOLDERS_WAIT_MS, NUDGE_SETTLE_MS, NUDGE_GAP_MS, NUDGE_COIN_MS, WATCH_MS, POST_ASK_MS, LOW_POST_KEEP } from "../lib/new-coins.mjs";
import { HolderBook, CURVE_TOKENS } from "../lib/holder-book.mjs";
import { LaunchRing } from "../lib/launch-ring.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { createApp } from "../lib/api.mjs";
import { EventHub } from "../lib/events.mjs";
import { ImageCache } from "../lib/meta.mjs";
import { loadConfig } from "../lib/config.mjs";
import { postUrl } from "../lib/narrative.mjs";
import { tellingQuote } from "../lib/post-lines.mjs";
import { linkFact, newStoryLine } from "../lib/coin-lines.mjs";
import { PublicKey, pk } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

const NOW = 1_790_000_000, SOL = "So11111111111111111111111111111111111111112";
const mintN = (i, fill = 6) => { const b = Buffer.alloc(32, fill); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
const W1 = "FcbEAMqBvJVsfcFWDbED7geyBLR88ypcY88BoUSgmeT5", W2 = "Chss7bbPVFzC92ncJtac6hWjVJvoxG1cxbutLizwpDTj";

function world({ rewards = null, facts = true } = {}) {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100); model.wakeups.attach({ hub: { emit() {} } });
  const book = new HolderBook({ model, db, now: clock.now, log: quiet });
  if (facts) { model.holderBook = book; model.coinRows.attach({ facts: { rewards, book } }); }
  const gate = { watched: new Map() }, nc = new NewCoins({ model, gate: () => gate, now: clock.now, log: quiet });
  let seq = 0;
  const w = { clock, db, model, book, gate, nc, rows: model.coinRows };
  /** A SOL coin; its cap is `usd` (set on its virtual quote). */
  w.coin = (mint, name, { age = 600, usd = 10_000, launcher = W1, description = null, twitter = null, extra = {} } = {}) => {
    model.upsertCoin({ mint, curve: `C_${mint.slice(-8)}`, depth: 0, quoteMint: null, ...base, virtualTokenReserves: String(CURVE_TOKENS), virtualQuoteReserves: String(Math.round(((usd / 1e9) * 1073e6 / 100) * 1e9)), tokenTotalSupply: "1000000000000000", createdAt: NOW - age, launcher, creator: launcher, tracked: true, ...extra });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name, symbol: name.slice(0, 6).toUpperCase(), uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img${seq++}`, description, twitter, telegram: null, website: null, fetchedAt: 1, ok: true });
    return mint;
  };
  w.trade = (mint, user, { isBuy = true, ago = 60, usd = 5, base: b = "1000000" } = {}) => model.recordTrade({ sig: `S${seq++}`, mint, idx: 0, slot: 1, time: Math.floor(clock.t / 1000) - ago, isBuy, user, baseAmount: b, quoteAmount: "1", priceQuote: 1, priceUsd: 1e-5, valueUsd: usd });
  w.body = async (s = 6) => { clock.t += s * 1000; return nc.serve(); };
  w.close = () => { model.wakeups.stop(); db.close(); };
  return w;
}

test("candidates: tracked coins of the last hour with a cap of $2,500 or more, Discover-only ones included; nothing left out for its words", async () => {
  const w = world();
  w.coin(mintN(1), "Alpha"); w.coin(mintN(2), "Low", { usd: FLOOR_MCAP - 1 }); w.coin(mintN(3), "Old", { age: 3700 }); w.coin(mintN(4), "Hidden", { age: 30 });
  w.model.markDiscoverOnly?.(mintN(4)); w.coin(mintN(5), "Untracked", { extra: { tracked: false } }); w.coin(mintN(6), "Fucking Shitcoin", { age: 50 });
  const b = await w.body();
  assert.deepEqual([b.tf, b.windowS, b.floorMcap, b.launched, b.coins], ["5m", 3600, 2500, null, 3]);
  assert.deepEqual(b.cards.map((c) => c.coins[0].name), ["Hidden", "Fucking Shitcoin", "Alpha"], "newest first");
  w.close();
});

test("a card: rows as the stories rows, a line only when the coin or its post says something, the launcher, sellers, holders", async () => {
  const w = world(), A = w.coin(mintN(1), "Alpha", { description: "A fox that counts cards in Reno every night" }), B = w.coin(mintN(2), "Beta", { age: 100, usd: 5000 });
  const H = w.coin(mintN(3), "Gamma", { age: 50, extra: { holderReward: true } });
  w.trade(A, "u1"); w.trade(A, "u2"); w.trade(A, "u2", { isBuy: false, usd: 0.2, base: "400000" }); w.trade(A, "u2", { isBuy: false, ago: 30, base: "100000" });
  w.trade(A, "u3", { isBuy: false, usd: 0.4, base: "1" }); // under $1: no seller, as a buy under $1 makes no buyer
  const b = await w.body(), by = Object.fromEntries(b.cards.map((c) => [c.coins[0].name, c])), a = by.Alpha, r = a.coins[0];
  assert.deepEqual(Object.keys(a), ["key", "kind", "coins", "line", "post", "origin", "firstAt", "lastAt", "launch", "buyers5m"]);
  assert.deepEqual([a.key, a.kind, a.firstAt, a.lastAt, a.launch, a.buyers5m], [A, "new", NOW - 600, NOW - 600, null, 2]);
  assert.deepEqual([a.line.quote, a.line.by, a.line.of.mint], [true, "server", A]);
  assert.match(a.line.happened, /fox/);
  assert.equal(r.storyLine.quote, true);
  assert.deepEqual([r.tf.buyers, r.tf.sellers, r.tf.sells, r.parent, r.family, r.safety.state], [2, 1, 3, null, null, "unknown"]);
  assert.deepEqual(r.holders, { n: 1, top10Pct: 0 }, "in the first body already; u2 has half a token left");
  assert.deepEqual([a.post, a.origin.source], [null, null], "no coin of it links a post");
  assert.equal("reward" in r, false, "REWARDS is off");
  assert.deepEqual([r.deployer.wallet, a.origin.deployer.wallet, a.origin.deployers], [W1, W1, 1]);
  assert.deepEqual([by.Beta.line, by.Beta.coins[0].storyLine], [null, null], "never \"No story yet\"");
  assert.deepEqual([by.Gamma.coins[0].deployer, by.Gamma.origin.deployer, by.Gamma.origin.deployers], [null, null, 0], "a holder-reward coin's creator is no person");
  assert.ok(!JSON.stringify(b).includes("No story yet"));
  w.close();
});

test("one card per name or linked post; its key and its place hold while coins join, fall out and come back", async () => {
  const w = world(), post = "https://x.com/someone/status/1990000000000000001";
  const A = w.coin(mintN(1), "Moo Deng", { age: 900 }), B = w.coin(mintN(2), "Solo", { age: 500 }), C = w.coin(mintN(3), "MOO-DENG!", { age: 800, launcher: W2 });
  w.coin(mintN(4), "🦊", { age: 700 }); w.coin(mintN(5), "🐸", { age: 701 }); // no letters: never joined
  w.trade(C, "u1"); w.trade(C, "u2"); w.trade(A, "u1");
  let b = await w.body();
  assert.deepEqual(b.cards.map((c) => c.coins.map((r) => r.mint)), [[B], [mintN(4)], [mintN(5)], [C, A]], "most 5-minute buyers first in a card");
  const card = () => b.cards.find((c) => c.key === A);
  assert.deepEqual([card().firstAt, card().lastAt, card().buyers5m, card().origin.deployers], [NOW - 900, NOW - 800, 2, 2], "u1 in two coins is one buyer");
  // a newer coin joins: the card stays last
  const D = w.coin(mintN(6), "moo deng", { age: 5 });
  b = await w.body();
  assert.deepEqual([b.cards.at(-1).key, b.cards.at(-1).lastAt, b.cards.at(-1).coins.length], [A, NOW - 5, 3]);
  // its key coin falls under the floor: same key, same place
  w.coin(A, "Moo Deng", { age: 900, usd: 100 });
  b = await w.body();
  assert.deepEqual([b.cards.at(-1).key, b.cards.at(-1).coins.map((r) => r.mint).sort()], [A, [C, D].sort()]);
  // two coins of different names that link one post
  w.coin(mintN(7), "Left", { age: 20, twitter: post }); w.coin(mintN(8), "Right", { age: 10, twitter: post });
  b = await w.body();
  assert.equal(b.cards[0].key, mintN(7)); assert.equal(b.cards[0].coins.length, 2);
  assert.equal(new Set(b.cards.map((c) => c.key)).size, b.cards.length);
  w.close();
});

test("a card whose coins link an X post says so before the post is read, carries its words once it is, and never another coin's silence", async () => {
  const w = world(), id = (n) => `199000000000000000${n}`, url = (n) => `https://x.com/someone/status/${id(n)}`, stored = new Map();
  const asked = [];
  const narrative = w.model.wakeups.narrative = {
    postState: (p, o) => { asked.push(o.mayQueue()); const r = stored.get(p); return r ? { state: r.state, handle: r.handle, text: r.text } : { state: "idle", handle: null, text: null }; },
    posts: { peek: (p) => stored.get(p) ?? null, state: (p) => stored.get(p)?.state ?? "idle" },
  };
  w.coin(mintN(1), "Left", { age: 20, twitter: url(1) }); w.coin(mintN(2), "Right", { age: 10, twitter: url(1) });
  w.coin(mintN(3), "Solo", { age: 30, description: "A heron that stands on one leg in the rain all day" }); w.coin(mintN(4), "SOLO", { age: 40, twitter: url(2) });
  let by; const read = async () => { by = Object.fromEntries((await w.body()).cards.map((c) => [c.key, c])); };
  await read();
  const p1 = by[mintN(1)], at = p1.post.at;
  assert.ok(at > 0);
  const link = { id: id(1), at, url: postUrl(id(1)), mints: [mintN(2), mintN(1)].sort() };
  assert.deepEqual(p1.post, { ...link, handle: null, text: "", unread: true });
  assert.deepEqual(p1.origin.source, { kind: "post", handle: null, at, url: link.url });
  assert.deepEqual([by[mintN(4)].line.of.mint, by[mintN(4)].post.id, by[mintN(4)].origin.source.kind, by[mintN(4)].post.mints.includes(mintN(3))], [mintN(3), id(2), "post", false], "the lead coin links none, the other one does");
  stored.set(id(1), { state: "ok", handle: "someone", text: "The town's oldest tortoise turned 150 today and got a cake", flagged: false });
  stored.set(id(2), { state: "none", handle: null, text: null, flagged: false });
  await read();
  assert.deepEqual(by[mintN(1)].post, { ...link, handle: "someone", text: "The town's oldest tortoise turned 150 today and got a cake" });
  assert.deepEqual([by[mintN(1)].origin.source.handle, by[mintN(1)].line.quote], ["someone", true]);
  assert.deepEqual([by[mintN(4)].post.text, "unread" in by[mintN(4)].post, by[mintN(4)].origin.source.kind], [null, false, "post"], "X has no such post any more: the link only");
  assert.ok(asked.length > 0 && asked.every((q) => q === false), "no post is queued");
  w.model.wakeups.narrative = null; assert.ok(narrative); w.close();
});

test("the first body after a start, or after ten minutes with no reader, has the holder counts; a slow book does not hold it long", async () => {
  const w = world(), load = w.book.settled.bind(w.book), waits = [];
  for (let i = 1; i <= 8; i++) { w.coin(mintN(i), `Coin ${i}`); for (let k = 0; k < 6; k++) w.trade(mintN(i), `u${k}`); }
  const counts = (b) => b.cards.map((c) => c.coins[0].holders?.n ?? null);
  assert.deepEqual(counts(await w.body()), Array(8).fill(6));
  w.clock.t += 11 * 60_000; w.book.want([]); assert.equal(w.book.coins.size, 0);
  assert.deepEqual(counts(await w.body()), Array(8).fill(6));
  w.clock.t += 11 * 60_000; w.book.want([]);
  w.book.run = () => new Promise(() => {}); w.book.settled = (m, ms) => { waits.push(ms); return load(m, 5); };
  assert.deepEqual(counts(await w.body()), Array(8).fill(null));
  assert.deepEqual([waits, w.nc.snapshot().holdersLate], [[HOLDERS_WAIT_MS], 1]);
  w.book.stop(); w.close();
});

test("CardMemory: a split keeps the key with its coin, a merge keeps the older card, a card gone 10 minutes starts again; groupNew joins through a chain", () => {
  const m = new CardMemory(), r = (mint, createdAt, name = mint) => ({ mint, createdAt, name }), keys = (g, t) => m.assign(g, t).map((x) => [x.key, x.order]);
  assert.deepEqual(keys([[r("a", 1), r("b", 5)], [r("c", 3)]], 0), [["a", 5], ["c", 3]]);
  assert.deepEqual(keys([[r("b", 5)], [r("a", 1)], [r("c", 3)]], 1), [["b", 5], ["a", 5], ["c", 3]]);
  assert.deepEqual(keys([[r("a", 1), r("b", 5), r("c", 3)]], 2), [["a", 5]]);
  assert.deepEqual(keys([[r("a", 1)]], 3 + CARD_KEEP_MS), [["a", 1]]);
  assert.deepEqual(groupNew([r("a", 1, "X"), r("b", 1, "Y"), r("c", 1, "x"), r("d", 1, "y")], (x) => (x.mint === "c" || x.mint === "d" ? "p" : null)).map((g) => g.length), [4]);
});

test("launched and `launch`: every launch of the hour from the launch ring, the dropped SOL ones too; a holder-reward launch counts its signer", async () => {
  const w = world(), waves = new LaunchRing({ db: w.db, model: w.model, now: w.clock.now, log: quiet }), A = w.coin(mintN(1), "Moo Deng", { age: 400 });
  w.model.waves = waves;
  assert.equal(waves.launchesSince(0), null, "not started");
  waves.start();
  const add = (i, name, creator, age, more = {}) => waves.add({ mint: mintN(i), name, symbol: "S", creator, timestamp: NOW - age, quoteMint: SOL, isHolderReward: false, ...more }, 1);
  w.clock.t -= 3_700_000; add(90, "moo deng", W1, 3700); w.clock.t += 3_700_000;
  add(91, "Other", W1, 500); add(1, "Moo Deng", W1, 400); add(92, "MOODENG", W1, 300); add(93, "moo deng", W2, 200);
  add(94, "moo deng", mintN(94, 9), 100, { isHolderReward: true, user: W2 }); add(95, "moo deng", mintN(95, 9), 90, { isHolderReward: true, user: W2 });
  const b = await w.body();
  assert.equal(b.launched, 6, "the one over an hour old is out");
  assert.deepEqual(b.cards[0].launch, { name: "Moo Deng", wallets: 2, coins: 5 });
  assert.equal(b.cards[0].key, A);
  // a ring read back from sqlite has only the creator: a per-coin program account counts as no wallet
  for (const L of waves.launchesSince(NOW - 3600)) delete L.by;
  const offCurve = [94, 95].filter((i) => !PublicKey.isOnCurve(pk(mintN(i, 9)).toBytes())).length;
  assert.equal((await w.body()).cards[0].launch.wallets, 2 + (2 - offCurve));
  await waves.stop(); w.close();
});

test("missed: watched launches at $4,000 or more with 5 holding wallets are counted in health and never listed", async () => {
  const w = world();
  const cand = (i, usd, holders) => w.gate.watched.set(mintN(i), { mint: mintN(i), last: { virtualQuoteReserves: String((usd / 100 / 1e6) * 1e15), virtualTokenReserves: "1000000000000000" }, trades: [
    ...Array.from({ length: holders }, (_, k) => ({ e: { user: `h${k}`, isBuy: true, tokenAmount: "5000000" } })), { e: { user: "out", isBuy: true, tokenAmount: "5000000" } }, { e: { user: "out", isBuy: false, tokenAmount: "5000000" } }] });
  cand(50, 4000, 5); cand(51, 3999, 9); cand(52, 9000, 4); w.gate.watched.set(mintN(53), { mint: mintN(53), last: null, trades: [] });
  const b = await w.body();
  assert.deepEqual([b.cards.length, w.nc.snapshot().missed], [0, 1]);
  w.close();
});

test("the stories rows: with a switch on, sellers, holders and reward on every row and no deployer for a holder-reward coin; off, the body as before; trending never changes", async () => {
  const run = async (facts) => {
    const seen = { noted: [], asked: [] };
    const rewards = { note: (m) => seen.noted.push(...m), rewardOf: (m) => { seen.asked.push(m); return m === mintN(1) ? { kind: "holders", text: "Holder rewards", name: null, pct: null, title: "t" } : null; } };
    const w = world({ rewards, facts });
    w.coin(mintN(1), "Alpha", { extra: { holderReward: true } }); w.coin(mintN(2), "Beta", { launcher: W2 });
    for (const m of [1, 2]) for (let i = 0; i < 6; i++) w.trade(mintN(m), `u${i}`);
    w.trade(mintN(2), "u1", { isBuy: false, ago: 20 }); w.trade(mintN(2), "u2", { isBuy: false, ago: 20, usd: 0.5, base: "1" });
    w.clock.t += 6000; await w.rows.stories("5m"); await w.book.loading; w.clock.t += 6000;
    const s = await w.rows.stories("5m"), t = await w.rows.trending("5m"); w.close();
    return { s, t, seen };
  };
  const on = await run(true), off = await run(false), rows = (s) => [...s.cards.flatMap((c) => c.coins), ...s.loose];
  const by = (s) => Object.fromEntries(rows(s).map((r) => [r.name, r]));
  assert.equal(rows(on.s).length, 2);
  assert.deepEqual([by(on.s).Alpha.reward.kind, by(on.s).Beta.reward, by(on.s).Beta.tf.sellers, by(on.s).Alpha.tf.sellers], ["holders", null, 1, 0]);
  assert.deepEqual(by(on.s).Alpha.holders, { n: 6, top10Pct: 0 });
  assert.deepEqual([by(on.s).Alpha.deployer, by(on.s).Beta.deployer.wallet], [null, W2]);
  assert.deepEqual(new Set(on.seen.noted), new Set([mintN(1), mintN(2)]), "only the listed coins are read");
  assert.equal(by(off.s).Alpha.deployer.wallet, W1);
  for (const r of rows(off.s)) assert.deepEqual(["reward" in r, "holders" in r, "sellers" in r.tf], [false, false, false]);
  assert.deepEqual(off.seen, { noted: [], asked: [] });
  assert.equal(JSON.stringify(on.t), JSON.stringify(off.t));
  // apart from those fields the two bodies are the same
  const strip = (s) => JSON.parse(JSON.stringify(s, (k, v) => (["reward", "holders", "sellers", "deployer", "deployers"].includes(k) ? undefined : v)));
  assert.deepEqual(strip(on.s), strip(off.s));
});

test("copies: the launches of a card's name that are not listed, the largest cap first, then the newest; none named twice", async () => {
  const w = world(), L = (mint, t, name = "Twin") => ({ mint, t: NOW - t, name, symbol: "TWIN", creator: W1, by: W1 });
  w.coin(mintN(1), "Twin", { age: 100 }); w.coin(mintN(2), "twin", { age: 90, usd: 1500 }); w.trade(mintN(2), W2);
  const ring = [L(mintN(9), 20), L(mintN(2), 90), L(mintN(1), 100), L(mintN(8), 300), L(mintN(7), 10, "Other")];
  w.model.waves = { launchesSince: () => ring };
  w.gate.watched.set(mintN(8), { mint: mintN(8), trades: [], last: { virtualTokenReserves: 1e15, virtualQuoteReserves: 2e10 } });
  const [c] = (await w.body()).cards;
  assert.deepEqual([c.coins.map((r) => r.mint), c.copiesN, c.launch.coins], [[mintN(1)], 3, 4]);
  assert.deepEqual(c.copies.map((k) => [k.mint, k.mcapUsd === null ? null : Math.round(k.mcapUsd / 100), k.buyers5m, k.createdAt]), [[mintN(8), 20, null, NOW - 300], [mintN(2), 15, 1, NOW - 90], [mintN(9), null, null, NOW - 20]]);
  w.model.waves = null;
  assert.ok(!("copies" in (await w.body()).cards[0]), "no launches recorded: not said");
  w.close();
});

test("a new launch crossing a minimum while the page is read: built at once and announced, at most one build every 2 s; nothing when nobody reads", async () => {
  const w = world(), sent = [], timers = [];
  const nc = new NewCoins({ model: w.model, now: w.clock.now, log: quiet, hub: { emit: (k, d) => sent.push([k, d]) }, later: (ms, fn) => { timers.push({ ms, fn }); return timers.length; } });
  w.model.newCoins = nc;
  w.coin(mintN(1), "Alpha", { usd: 5000 }); w.coin(mintN(2), "Old", { age: 3700, usd: 5000 });
  const trade = (mint, usd) => w.model.recordTrade({ sig: `N${Math.random()}`, mint, idx: 0, slot: 1, time: Math.floor(w.clock.t / 1000), isBuy: true, user: W2, baseAmount: "1", quoteAmount: "1", priceQuote: 1, priceUsd: usd / 1e9, valueUsd: 5 });
  trade(mintN(1), 5000);
  assert.equal(timers.length, 0, "nobody has asked for the list");
  await nc.serve({ stale: true });
  trade(mintN(1), 5100); trade(mintN(2), 5100);
  assert.equal(timers.length, 0, "already over that minimum in the list, or no new launch");
  w.coin(mintN(3), "Beta", { age: 5, usd: 4100 });
  trade(mintN(3), 2000); assert.equal(timers.length, 0, "under every minimum");
  trade(mintN(3), 4100); trade(mintN(1), 12_000);
  assert.deepEqual(timers.map((t) => t.ms), [NUDGE_SETTLE_MS], "two crossings, one build");
  w.clock.t += 200; timers[0].fn(); await new Promise((r) => setTimeout(r, 50)); await nc.job;
  assert.deepEqual(sent.map(([k]) => k), ["newcoins"]);
  const b = await nc.serve({ stale: true });
  assert.deepEqual([b.asOf, b.cards.map((c) => c.coins[0].name)], [sent[0][1].asOf, ["Beta", "Alpha"]], "the list read after the event has the coin");
  // the next crossing waits out the gap; the same coin is not announced twice within its own
  trade(mintN(3), 3000); trade(mintN(3), 4200); assert.equal(timers.length, 1);
  w.coin(mintN(4), "Gamma", { age: 5, usd: 2600 }); trade(mintN(4), 2600);
  assert.ok(timers[1].ms > NUDGE_SETTLE_MS && timers[1].ms <= NUDGE_GAP_MS);
  nc.stop(); timers[1].fn(); await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.length, 1, "stopped");
  w.clock.t += WATCH_MS + 1; assert.equal(nc.snapshot().nudges, 1);
  w.close();
});

test("a coin the trend gate promotes is announced at once with NEW_ANNOUNCE_PROMOTED; the gap and the settle time are settings", async () => {
  const w = world(), sent = [], timers = [], make = (o) => new NewCoins({ model: w.model, now: w.clock.now, log: quiet, hub: { emit: (k) => sent.push(k) }, later: (ms, fn) => { timers.push({ ms, fn }); return timers.length; }, ...o });
  w.coin(mintN(1), "Alpha", { age: 5, usd: 5000 }); w.coin(mintN(2), "Tiny", { age: 5, usd: 2000 }); w.coin(mintN(3), "Old", { age: 3700, usd: 5000 });
  const off = make({}); await off.serve({ stale: true }); off.caps.clear(); off.promoted(mintN(1));
  assert.equal(timers.length, 0, "off by default");
  const nc = make({ announcePromoted: true, gapMs: 1000, settleMs: 50 });
  nc.promoted(mintN(1)); assert.equal(timers.length, 0, "nobody reads the list");
  await nc.serve({ stale: true }); nc.caps.clear();
  nc.promoted(mintN(2)); nc.promoted(mintN(3)); nc.promoted("unknown"); assert.equal(timers.length, 0, "under every minimum, over an hour old, not known");
  nc.promoted(mintN(1)); assert.deepEqual([timers.map((t) => t.ms), nc.snapshot().promoted], [[50], 1]);
  w.clock.t += 60; timers[0].fn(); await new Promise((r) => setTimeout(r, 50)); await nc.job;
  assert.deepEqual(sent, ["newcoins"]);
  assert.deepEqual(Object.keys(nc.snapshot().wallMs), ["snap", "holders", "build"]);
  nc.promoted(mintN(1)); assert.equal(timers.length, 1, "the list has it: said once");
  w.coin(mintN(4), "Gamma", { age: 1, usd: 4500 }); w.clock.t += 100; nc.promoted(mintN(4));
  assert.equal(timers[1].ms, 900, "the next one waits out the shorter gap");
  nc.stop(); w.close();
});

test("a fast starter is announced at each minimum it passes, one hovering at a minimum once in a while, and a failed build does not lose a crossing", async () => {
  const w = world(), sent = [], timers = [];
  const nc = new NewCoins({ model: w.model, now: w.clock.now, log: quiet, hub: { emit: (k) => sent.push(k) }, later: (ms, fn) => { timers.push({ ms, fn }); return timers.length; } });
  w.model.newCoins = nc;
  const trade = (mint, usd) => w.model.recordTrade({ sig: `F${Math.random()}`, mint, idx: 0, slot: 1, time: Math.floor(w.clock.t / 1000), isBuy: true, user: W2, baseAmount: "1", quoteAmount: "1", priceQuote: 1, priceUsd: usd / 1e9, valueUsd: 5 });
  // the cap the list reads follows the trade, as it does live
  const go = (usd) => { w.coin(mintN(1), "Fast", { age: 5, usd }); trade(mintN(1), usd); };
  const fire = async () => { w.clock.t += 200; timers.at(-1).fn(); await new Promise((r) => setTimeout(r, 50)); await nc.job?.catch(() => {}); await new Promise((r) => setTimeout(r, 5)); };
  w.coin(mintN(2), "Other"); await nc.serve({ stale: true });
  go(3060); assert.equal(timers.length, 1); await fire();
  w.clock.t += 3000; go(4500); assert.equal(timers.length, 2, "three seconds later, over the page's default"); await fire();
  w.clock.t += 5000; go(10_500); assert.equal(timers.length, 3); await fire();
  assert.equal(sent.length, 3);
  w.clock.t += 1000; go(9000); go(10_200); assert.equal(timers.length, 3, "the list already has it over");
  // it dips as the list is built, then comes back for good: said once the wait is over, not lost
  w.clock.t += 6000; go(9000); w.rows.hit = null; nc.hit = null; await nc.serve(); go(12_000); assert.equal(timers.length, 4);
  go(9000); await fire(); assert.equal(sent.length, 4);
  go(12_000); assert.equal(timers.length, 4, "the same minimum within the wait");
  w.clock.t += NUDGE_COIN_MS; go(12_100); assert.equal(timers.length, 5, "and after it, with no new crossing");
  const snap = w.rows.snap; w.rows.snap = async () => { throw new Error("disk"); };
  await fire(); w.rows.snap = snap;
  assert.deepEqual([sent.length, timers.length], [4, 6], "the failed build is tried again"); assert.ok(timers[5].ms > NUDGE_SETTLE_MS);
  w.clock.t += 2000; await fire(); assert.equal(sent.length, 5);
  nc.stop(); w.close();
});

test("GET /api/new: one build for everybody, always asked again, an ETag; 404 and no health keys with the switch off", async () => {
  const w = world(); w.coin(mintN(1), "Alpha");
  const serve = async (more) => {
    const dir = mkdtempSync(join(tmpdir(), "spore-new-")), hub = new EventHub({ heartbeatMs: 60_000 });
    const app = createApp({ model: w.model, indexer: { fetchCoin: async () => null, snapshot: () => ({ phase: "test" }) }, rpc: { call: async () => { throw new Error("no chain in this test"); } }, hub, images: new ImageCache(dir), meta: null, platformWallet: PLATFORM, splitBps: [5000, 2500, 1000, 1500], distDir: null, log: quiet, now: w.clock.now, ...more });
    const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); }), url = `http://127.0.0.1:${server.address().port}`;
    return { get: (p, headers = {}) => fetch(url + p, { headers }), close: async () => { await new Promise((r) => server.close(r)); hub.close(); rmSync(dir, { recursive: true, force: true }); } };
  };
  const on = await serve({ newCoins: w.nc, holderBook: w.book }), off = await serve({});
  try {
    const rs = await Promise.all([1, 2, 3].map(() => on.get("/api/new")));
    assert.deepEqual(rs.map((r) => [r.status, r.headers.get("cache-control")]), Array(3).fill([200, "no-cache"]));
    const b = await rs[0].json(); assert.deepEqual([b.cards.length, w.nc.stats.builds], [1, 1]);
    assert.equal((await on.get("/api/new", { "if-none-match": rs[1].headers.get("etag") })).status, 304);
    // past 5 s the last body is served at once while the next one is built
    w.coin(mintN(2), "Beta", { age: 10 }); w.clock.t += 6000;
    assert.equal((await (await on.get("/api/new")).json()).cards.length, 1);
    await w.nc.job; assert.equal((await (await on.get("/api/new")).json()).cards.length, 2);
    const h = await (await on.get("/api/health")).json();
    assert.deepEqual(Object.keys(h.newView).slice(0, 8), ["mode", "builds", "lastMs", "maxSliceMs", "cards", "coins", "launched", "missed"]);
    assert.deepEqual([h.newView.mode, h.newView.cards, typeof h.holderBook.coins, "rewards" in h], ["on", 2, "number", false]);
    const r404 = await off.get("/api/new"), h2 = await (await off.get("/api/health")).json();
    assert.deepEqual([r404.status, await r404.json(), "newView" in h2, "holderBook" in h2], [404, { error: "not found" }, false, false]);
  } finally { await on.close(); await off.close(); w.close(); }
});

test("config: NEW_VIEW, REWARDS, REWARD_NAMES, REWARDS_RPC_URL; metered endpoints refused without naming the URL", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-new-cfg-"));
  try {
    const c = (env) => loadConfig({ DATA_DIR: join(dir, "d"), ...env }, { here: dir });
    assert.deepEqual([c({}).newView, c({}).rewards], [{ mode: "off", ogTag: false, groupRows: false, sameTicker: false, gapMs: 2000, settleMs: 150, announcePromoted: false, postMcap: 4000, ogWoke: { mode: "off", match: ["tt", "nn", "nt", "tn"], common: 100, tickCommon: 0, tickWord: 300 } }, { mode: "off", rpcUrl: "https://api.mainnet-beta.solana.com", names: true, refused: null }]);
    assert.deepEqual([c({ NEW_VIEW: "on", OG_TAG: "on" }).newView.ogTag, c({ REWARDS: "on", REWARD_NAMES: "off" }).rewards.names], [true, false]);
    assert.throws(() => c({ NEW_VIEW: "shadow" }), /NEW_VIEW="shadow" must be one of off, on/);
    assert.throws(() => c({ REWARDS_RPC_URL: "ftp://x" }), /REWARDS_RPC_URL must be a http\/https URL/);
    const no = (env) => c({ REWARDS: "on", ...env }).rewards.refused;
    assert.equal(no({ REWARDS_RPC_URL: "https://mainnet.helius-rpc.com/?api-key=k" }), "its host is Helius");
    assert.equal(no({ RPC_URL: "https://rpc.example.com/a", REWARDS_RPC_URL: "https://rpc.example.com/b" }), "it is the endpoint of RPC_URL");
    assert.equal(no({ RPC_USER_URL: "https://u.example.com/a", REWARDS_RPC_URL: "https://u.example.com/" }), "it is the endpoint of RPC_USER_URL");
    assert.equal(no({ RPC_URL: "https://mainnet.helius-rpc.com/?api-key=k" }), null, "the public default, whatever RPC_URL is");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the first words: the sentence that names the coin, or the first that says something; refusals over the whole text; a thin model line gives way", () => {
  const q = (text, name, symbol = name) => tellingQuote(text, [{ name, symbol }]);
  assert.equal(q("The biggest coding meme is 'Hello World'\nSending to python charity", "Hello World"), "The biggest coding meme is 'Hello World'");
  assert.equal(q("BREAKING!!\nWow. He is here at last. Pickles is the most viral cat on x right now.pic.twitter.com/abc", "Pickles"), "… Pickles is the most viral cat on x right now.");
  assert.equal(q("solana employee just donated here, we can do the same:https://t.co/abc", "Serbs for Serbs"), "solana employee just donated here, we can do the same");
  assert.equal(q("Mr. Beast just opened a school in Ghana", "School"), "Mr. Beast just opened a school in Ghana");
  assert.equal(q("trenching is genuinely just gambling atp", "Gambling"), "trenching is genuinely just gambling atp");
  for (const t of ["The fox is here. This will pump soon", "https://t.co/x", "LFG", "", null, "SEND THIS NOW PLEASE", "Trending token Fox discovered on solana."]) assert.equal(q(t, "Fox"), null, String(t));
  // never a claim without the words that take it back, before or after it
  assert.equal(q("This is fake news. Moo Deng has died at the zoo in Thailand today.", "Moo Deng"), "This is fake news. Moo Deng has died at the zoo in Thailand today.");
  for (const t of ["FAKE!!\nMoo Deng has died at the zoo today", "Moo Deng has died at the zoo today. Just a rumour that went around", "He said:\nMoo Deng signed a deal with Nike", "Sell your house and put everything in this dog now", "This dog will double by the weekend"]) assert.equal(newStoryLine(null, { name: "Moo Deng", symbol: "MOO", post: t }) ?? null, null, t);
  assert.equal(q("BREAKING:\nMoo Deng gave birth to twins at the Thai zoo", "Moo Deng"), "… Moo Deng gave birth to twins at the Thai zoo");
  assert.equal(q("This did not happen. Moo Deng signed a deal with Nike today.", "Moo Deng"), "This did not happen. Moo Deng signed a deal with Nike today.");
  assert.equal(q("Moo Deng was adopted by Prof. Smith of Bangkok", "Moo Deng"), "Moo Deng was adopted by Prof. Smith of Bangkok");
  const long = q(`${"many words of this sentence go on and ".repeat(5)}end`, "Fox");
  assert.ok([...long].length <= 80 && long.endsWith("…"));
  const f = { name: "Moo Deng", symbol: "MOO", post: "A pygmy hippo bit its keeper in Chonburi", description: "The hippo that the internet loves" };
  const line = (happened, source = "description") => ({ by: "model", subject: "Moo Deng", happened, source, keys: [] });
  assert.equal(newStoryLine(line("Viral pygmy hippo at a Thai zoo"), f).by, "model");
  assert.deepEqual([newStoryLine(line("Hippo coin"), f).source, newStoryLine(line("Says the name again", "name"), f).source, newStoryLine(null, f).source], ["post", "post", "post"], "thin, name only, none");
  assert.deepEqual([newStoryLine(null, { ...f, post: null }).source, newStoryLine(null, { ...f, post: null, description: "moo deng the moo" })], ["description", null], "words the name has already are no line");
  assert.equal(newStoryLine(line("Hippo coin"), { name: "Moo Deng", symbol: "MOO" }).happened, "Hippo coin", "better than nothing");
  assert.equal(newStoryLine(line("US Army deployed robot dogs to patrol the southern border near Texas"), { name: "Robot Dog", symbol: "DOG" })?.by, "model");
  for (const t of ["Deployed using j7tracker", "Launched on notrandom.fun"]) assert.equal(newStoryLine(line(t), { name: "Moo Deng", symbol: "MOO" }), null, t);
});

test("linkFact: what a coin has, from its links' addresses and its post's state only", () => {
  const t = (f) => linkFact(f).text, site = (website) => t({ meta: { website } });
  assert.deepEqual(["https://www.tiktok.com/@a/video/1", "youtu.be/x", "https://old.reddit.com/r/a/comments/1/x", "https://Example.com/a?b=c", "https://x.com/i/communities/1"].map(site), ["links a TikTok video", "links a YouTube video", "links a Reddit post", "links the site example.com", "links an X community"]);
  assert.deepEqual(["javascript:alert(1)", "https://nottiktok.com", "http://[::1]/", "ftp://a.com", `https://${"a".repeat(50)}.com`].map(site), ["no description, post or link", "links the site nottiktok.com", "links a website", "no description, post or link", "links a website"]);
  for (const t of ["none", "N/A", "soon", "TBA", " "]) assert.equal(site(t), "no description, post or link", t);
  assert.deepEqual(["tiktok.com/@a", "youtube.com/@a", "youtube.com/watch?v=1", "instagram.com/a", "instagram.com/reel/1", "reddit.com/r/cats", "t.me/a"].map(site), ["links a TikTok page", "links a YouTube page", "links a YouTube video", "links an Instagram page", "links an Instagram video", "links a Reddit page", "links a Telegram page"], "a post or a video only when the address shows one");
  assert.deepEqual([{ state: "wait" }, { state: "idle" }, { state: "none" }, { state: "ok", handle: "zoo", text: "buy now" }, { state: "ok", handle: "zoo", text: "https://t.co/x pic.twitter.com/y", picture: true }, { state: "ok", handle: "<b>", text: "" }, { state: "ok", handle: "zoo", text: "", flagged: true }].map((post) => t({ post })),
    ["links an X post · reading it", "links an X post · not read yet", "links an X post that cannot be read", "links an X post by @zoo", "links an X post by @zoo with only a picture", "links an X post with no words", "links an X post by @zoo with no words"], "a `flagged` field is never read: an empty text is a post with no words");
  assert.deepEqual([t({ account: "zoo" }), t({ waiting: true }), t({ meta: { ok: false }, failed: true }), t({ meta: { description: "gm all" } })], ["links the X account @zoo", "reading its details", "its details could not be read", "no post or link, only a description"]);
});

test("a header at once: the post asked for at $4k with nobody reading, the list announced when the post, a model's line or the details come, the tagger told once", async () => {
  const w = world(), ID = "1990000000000000001", post = postUrl(ID), stored = new Map(), asks = [], sent = [], told = [], offers = [];
  let answer = "ok";
  const posts = { want: (id, o) => { asks.push([id, o]); return stored.has(id) ? "cached" : answer; }, peek: (id) => stored.get(id) ?? null, state: (id) => stored.get(id)?.state ?? "wait" };
  const narr = { earlyBuyers: () => 5, offer: (...a) => offers.push(a), postCame: (m) => told.push(m) };
  w.model.wakeups.narrative = { posts };
  const timers = [], nc = new NewCoins({ model: w.model, hub: { emit: (e) => sent.push(e) }, posts, narr, now: w.clock.now, log: quiet, later: (ms, fn) => { timers.push(fn); return timers.length; } });
  const fire = async () => { w.clock.t += 3000; for (const f of timers.splice(0)) f(); await new Promise((r) => setTimeout(r, 60)); };
  const A = w.coin(mintN(1), "Hello World", { age: 20, usd: 5000, twitter: post });
  const trade = (priceUsd) => nc.record({ mint: A, priceUsd });
  trade(3.9e-6); assert.equal(asks.length, 0, "under $4k");
  answer = "busy"; trade(4.1e-6); trade(4.2e-6); assert.deepEqual(asks, [[ID, { low: "new" }]], "once, then again after six seconds");
  answer = "ok"; w.clock.t += 6000; trade(4.2e-6); assert.equal(asks.length, 2);
  assert.deepEqual([sent.length, timers.length, nc.stats.postAsked, nc.stats.postRefused.busy], [0, 0, 1, 1]);
  let b = await nc.serve({ stale: true });
  assert.deepEqual([b.cards[0].line, b.cards[0].coins[0].has, offers[0][0], offers[0][2]], [null, { k: 1, text: "links an X post · reading it" }, A, { hot: true }]);
  stored.set(ID, { state: "ok", handle: "zoo", text: "The biggest coding meme is 'Hello World'", flagged: false });
  nc.postCame("1"); assert.equal(timers.length, 0, "no listed coin links that one");
  nc.postCame(ID); nc.postCame(ID); assert.deepEqual([timers.length, told], [1, [A]]);
  await fire(); assert.deepEqual(sent, ["newcoins"]);
  b = nc.hit.body;
  assert.deepEqual([b.cards[0].line.happened, b.cards[0].line.quote, "has" in b.cards[0].coins[0], nc.stats.headers], ["The biggest coding meme is 'Hello World'", true, false, { model: 0, post: 1, desc: 0, link: 0, none: 0 }]);
  nc.lineCame("other"); assert.equal(timers.length, 0); nc.lineCame(A); assert.equal(timers.length, 1); await fire(); assert.equal(sent.length, 2);
  // details that come late
  const B = mintN(2), uri = `https://ipfs.io/ipfs/${B}`; w.coin(B, "Late", { age: 10, usd: 6000 }); w.model.meta.delete(uri);
  w.clock.t += 6000; b = await nc.serve({ stale: true }); await nc.job; b = nc.hit.body;
  assert.equal(b.cards.find((c) => c.coins[0].mint === B).coins[0].has.text, "reading its details");
  w.model.newCoins = nc; w.model.setMeta(uri, { description: null, twitter: null, website: "https://www.tiktok.com/@a/video/1", fetchedAt: 1, ok: true });
  assert.equal(timers.length, 1); await fire();
  assert.equal(nc.hit.body.cards.find((c) => c.coins[0].mint === B).coins[0].has.text, "links a TikTok video");
  // a coin whose mint names no details: said so, and the list is not built over and over for it
  const C = mintN(3); w.coin(C, "Bare", { age: 5, usd: 6000 }); w.model.setMint({ ...w.model.mints.get(C), uri: "" });
  nc.lineCame(A); await fire(); const sentN = sent.length;
  assert.equal(nc.hit.body.cards.find((c) => c.coins[0].mint === C).coins[0].has.text, "no description, post or link");
  for (let i = 0; i < 3; i++) await fire();
  assert.deepEqual([sent.length, timers.length], [sentN, 0]);
  // details that failed: asked for again in a hurry while the coin is new, with the page open or not, and said when the tries are over
  const D = mintN(4), bad = `https://ipfs.io/ipfs/${D}`, hurried = []; let tired = false;
  nc.details = { hurry: (u, until) => hurried.push([u, until]) }; w.model.metaTired = () => tired;
  const d = w.model.coins.get(w.coin(D, "Dropped", { age: 10, usd: 3000 }));
  w.model.setMeta(bad, { description: null, twitter: null, website: null, fetchedAt: 1, ok: false, error: "read ECONNRESET", attempts: 1 });
  const text = () => nc.hit.body.cards.find((c) => c.coins[0].mint === D).coins[0].has.text, until = (d.createdAt + 3600) * 1000;
  nc.lineCame(A); await fire(); assert.equal(text(), "reading its details"); assert.deepEqual(hurried, [[bad, until]], "a listed coin, under $4k too");
  const many = { ...w.model.meta.get(bad), attempts: 4 }; w.model.setMeta(bad, many); nc.lineCame(A); await fire(); assert.equal(text(), "reading its details", "an old file's many failures: still being tried");
  tired = null; nc.lineCame(A); await fire(); assert.equal(text(), "its details could not be read");
  tired = true; nc.lineCame(A); await fire(); assert.equal(text(), "its details could not be read");
  w.clock.t += WATCH_MS + 1; hurried.length = 0; nc.record({ mint: D, priceUsd: 3.9e-6 }); assert.equal(hurried.length, 0);
  nc.record({ mint: D, priceUsd: 4.1e-6 }); nc.record({ mint: D, priceUsd: 4.2e-6 }); assert.deepEqual(hurried, [[bad, until]], "nobody reads: from $4k on");
  // nobody reads: nothing is built or sent
  w.clock.t += WATCH_MS + 1; nc.lineCame(A); assert.equal(timers.length, 0);
  nc.stop(); w.close();
});

test("a coin let in early has its linked post asked for and shown before it passes the gate; the tagger is neither told nor offered it until then", async () => {
  const w = world(), ID = "1990000000000000002", stored = new Map(), asks = [], told = [], offers = [];
  const posts = { want: (id, o) => { asks.push([id, o]); return stored.has(id) ? "cached" : "ok"; }, peek: (id) => stored.get(id) ?? null, state: (id) => stored.get(id)?.state ?? "wait" };
  const narr = { earlyBuyers: () => 5, offer: (m) => offers.push(m), postCame: (m) => told.push(m) };
  w.model.wakeups.narrative = { posts };
  const timers = [], nc = new NewCoins({ model: w.model, hub: { emit() {} }, posts, narr, now: w.clock.now, log: quiet, later: (ms, fn) => { timers.push(fn); return timers.length; } });
  const build = async () => { w.clock.t += 6000; await nc.serve({ stale: true }); await nc.job; return nc.hit.body.cards[0]; };
  const A = w.coin(mintN(1), "Chirin the Ram", { age: 20, usd: 5000, twitter: postUrl(ID) });
  w.model.provisional.add(A);
  nc.record({ mint: A, priceUsd: 5e-6 }); assert.deepEqual(asks, [[ID, { low: "new" }]], "at its first trade over $4k");
  assert.equal((await build()).coins[0].has.text, "links an X post · reading it");
  stored.set(ID, { state: "ok", handle: "zoo", text: "Chirin the Ram escaped a farm in Ohio and walked home", flagged: false });
  nc.postCame(ID); assert.equal(timers.length, 1, "the open page is told");
  assert.equal((await build()).line.quote, true);
  assert.deepEqual([told, offers], [[], []]);
  w.model.provisional.delete(A); await build(); assert.deepEqual([...new Set(offers)], [A], "offered once it passed");
  nc.stop(); w.close();
});

test("LORE_FALLBACK: off as before; shadow counts the lore headers in health with the body unchanged; on sends them (quote, quoted post, description, honest words with a link chip)", async () => {
  const id = (n) => `199000000000000010${n}`, url = (n) => `https://x.com/someone/status/${id(n)}`;
  const stored = new Map([
    [id(1), { state: "ok", handle: "FrFrFrFrrFrFrF", text: "Since Boomers are the majority holders in crypto now.\n\nThey love to invest in their \"401k\"\n\nWe can finally run 401k paired to SPY for the boomers to retire on.", flagged: false }],
    [id(2), { state: "ok", handle: "FolkPepe200", text: "he has wallet https://t.co/Qmt7NPsXN0", flagged: false }],
    [id(3), { state: "ok", handle: "dogimus_ai", text: "Meet Dogimus our official AI robot dog, built 100% with Grok. Feed him, pet him", flagged: false }],
  ]);
  const peeked = { shadow: [], on: [] };
  const make = (mode) => {
    const w = world();
    w.model.wakeups.narrative = {
      postState: (p) => { const r = stored.get(p); return r ? { state: r.state, handle: r.handle, text: r.text } : { state: "idle", handle: null, text: null }; },
      posts: { peek: (p) => { peeked[mode]?.push(p); return stored.get(p) ?? null; }, look: (p) => stored.get(p) ?? null, state: (p) => stored.get(p)?.state ?? "idle", linkOf: (p) => (p === id(2) ? { state: "ok", kind: "post", toId: id(3), host: null } : { state: "none", kind: null, toId: null, host: null }) },
    };
    if (mode) w.rows.setLore(mode);
    w.coin(mintN(1), "buy and retire", { age: 50, twitter: url(1) });
    w.coin(mintN(2), "Dogimus", { age: 40, twitter: url(2) });
    w.coin(mintN(3), "Dog In Bag", { age: 30, extra: {} });
    w.model.setMeta(`https://ipfs.io/ipfs/${mintN(3)}`, { image: null, description: null, twitter: null, telegram: null, website: "https://www.instagram.com/p/Dg-GDsLiK2I/", fetchedAt: 1, ok: true });
    w.coin(mintN(4), "Soljack", { age: 20, description: "Solana wojak" });
    w.coin(mintN(5), "Freefall", { age: 10, description: "spelt wrong mb" });
    return w;
  };
  const heads = (b) => Object.fromEntries(b.cards.map((c) => [c.coins[0].name, { line: c.line, sl: c.coins[0].storyLine, has: c.coins[0].has ?? null }]));
  const off = make(null), sh = make("shadow"), on = make("on");
  const [bOff, bSh, bOn] = [await off.body(), await sh.body(), await on.body()];
  // off: today's headers, nothing counted
  const o = heads(bOff);
  assert.deepEqual([o["buy and retire"].has.text, o["Dog In Bag"].has.text, o.Soljack.has.text, o.Freefall.line.happened], ["links an X post by @FrFrFrFrrFrFrF", "links an Instagram post", "no post or link, only a description", "spelt wrong mb"]);
  assert.deepEqual(off.rows.loreSnapshot(), { mode: "off", new: null, stories: null, last: [] });
  // shadow: the body byte for byte as off; health counts what on would send
  assert.equal(JSON.stringify(bSh), JSON.stringify(bOff));
  const s = sh.rows.loreSnapshot();
  assert.deepEqual([s.mode, s.new.cards, s.new.changed, s.new.placeholdersBefore, s.new.placeholdersAfter, s.new.rungs.post, s.new.rungs.quoted, s.new.rungs.description, s.new.rungs.none], ["shadow", 5, 5, 3, 2, 1, 1, 1, 2]);
  assert.ok(s.last.some((x) => x.list === "new" && x.old === "buy and retire: links an X post by @FrFrFrFrrFrFrF" && x.new === "buy and retire: Since Boomers are the majority holders in crypto now." && x.rung === "post"));
  assert.ok(s.last.some((x) => x.new === "Freefall: No story told" && x.old === "Freefall: spelt wrong mb"), "a side fact is no header");
  // on: the ladder's lines are sent; the old page draws them as quotes
  const n = heads(bOn);
  assert.deepEqual([n["buy and retire"].line.happened, n["buy and retire"].line.quote, n["buy and retire"].line.from, n["buy and retire"].line.handle, n["buy and retire"].sl.source], ["Since Boomers are the majority holders in crypto now.", true, "post", "FrFrFrFrrFrFrF", "post"]);
  assert.deepEqual([n.Dogimus.line.from, n.Dogimus.line.handle, n.Dogimus.sl.source], ["quoted", "dogimus_ai", "quoted"], "not source \"post\": an old page would credit @dogimus_ai's words to the linked post");
  // shadow reads the quoted post read-only (look: no touch, no cache move); on reads it as the page does
  assert.deepEqual([peeked.shadow.includes(id(3)), peeked.on.includes(id(3))], [false, true]);
  assert.match(n.Dogimus.line.happened, /^Meet Dogimus our official AI robot dog/);
  assert.deepEqual([n.Soljack.line.happened, n.Soljack.line.from], ["Solana wojak", "description"]);
  assert.deepEqual([n["Dog In Bag"].line, n["Dog In Bag"].has], [null, { k: 4, text: "No story told", linkKind: "instagram", link: "Instagram" }]);
  assert.deepEqual([n.Freefall.line, n.Freefall.sl, n.Freefall.has.text], [null, null, "No story told"]);
  assert.equal(on.rows.loreSnapshot().new.placeholdersAfter, 2);
  for (const w of [off, sh, on]) w.close();
});

test("NEW_POST_MCAP: the post of a launch under $4k is read from that cap on, only while more than LOW_POST_KEEP New reads are left; over $4k always", async () => {
  const w = world(), ID = "1990000000000000002", asks = [];
  let left = 2000;
  const posts = { want: (id, o) => { asks.push([id, o]); return "ok"; }, peek: () => null, state: () => "wait", newLeft: () => left };
  const nc = new NewCoins({ model: w.model, hub: null, posts, postMcap: 2500, now: w.clock.now, log: quiet });
  const A = w.coin(mintN(1), "Low Cap", { age: 20, usd: 3000, twitter: postUrl(ID) });
  nc.record({ mint: A, priceUsd: 2.4e-6 }); assert.equal(asks.length, 0, "under NEW_POST_MCAP");
  nc.record({ mint: A, priceUsd: 3e-6 }); assert.equal(asks.length, 1, "between $2.5k and $4k with reads left");
  assert.equal(nc.stats.postLowPaused, false);
  left = LOW_POST_KEEP; w.clock.t += POST_ASK_MS;
  nc.record({ mint: A, priceUsd: 3e-6 }); assert.deepEqual([asks.length, nc.stats.postLowPaused], [1, true], "the last reads are kept for the bigger launches");
  nc.record({ mint: A, priceUsd: 4.1e-6 }); assert.equal(asks.length, 2, "over $4k it is read anyway");
  const off = new NewCoins({ model: w.model, hub: null, posts: { ...posts, want: (id, o) => { asks.push([id, o]); return "ok"; } }, now: w.clock.now, log: quiet });
  left = 2000; off.record({ mint: A, priceUsd: 3e-6 }); assert.equal(asks.length, 2, "default: from $4k only");
});

test("HEADER_NOW headerCame: builds and announces only while the list is read, for a listed coin or a tracked launch of the hour; dry builds nothing", async () => {
  const w = world(), sent = [], timers = [];
  const nc = new NewCoins({ model: w.model, hub: { emit: (e) => sent.push(e) }, now: w.clock.now, log: quiet, later: (ms, fn) => { timers.push(fn); return timers.length; } });
  const A = w.coin(mintN(1), "Alpha", { age: 20 }), Old = w.coin(mintN(2), "Old", { age: 3700 }), U = w.coin(mintN(3), "Untracked", { age: 20, extra: { tracked: false } });
  assert.equal(nc.headerCame(A), false, "nobody reads: nothing built");
  await nc.serve({ stale: true });
  assert.equal(nc.headerCame(A, { dry: true }), true);
  assert.equal(timers.length, 0, "dry: nothing built");
  assert.deepEqual([nc.headerCame(Old), nc.headerCame(U), nc.headerCame("nope")], [false, false, false], "older than the hour, untracked, unknown");
  assert.equal(nc.headerCame(A), true);
  assert.equal(nc.headerCame(A), true);
  assert.equal(timers.length, 1, "one build for both (the nudge gap)");
  w.clock.t += WATCH_MS + 1;
  assert.equal(nc.headerCame(A), false, "the page left: nothing built");
  nc.stop(); w.close();
});
