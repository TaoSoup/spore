// New launches (lib/new-coins.mjs, GET /api/new) and what NEW_VIEW / REWARDS add to the stories rows (lib/coinrows.mjs
// factsGen): docs/NEW-VIEW-SPEC.md 3.3 and 3.4. A fake clock, sqlite in memory, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NewCoins, CardMemory, groupNew, CARD_KEEP_MS, FLOOR_MCAP, HOLDERS_WAIT_MS } from "../lib/new-coins.mjs";
import { HolderBook, CURVE_TOKENS } from "../lib/holder-book.mjs";
import { NameWaves } from "../lib/waves.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { createApp } from "../lib/api.mjs";
import { EventHub } from "../lib/events.mjs";
import { ImageCache } from "../lib/meta.mjs";
import { loadConfig } from "../lib/config.mjs";
import { postUrl } from "../lib/narrative.mjs";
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

test("launched and `launch`: every launch of the hour from the name waves' ring, the dropped SOL ones too; a holder-reward launch counts its signer", async () => {
  const w = world(), waves = new NameWaves({ db: w.db, model: w.model, now: w.clock.now, log: quiet }), A = w.coin(mintN(1), "Moo Deng", { age: 400 });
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

test("GET /api/new: one build for everybody, cached 5 s, an ETag; 404 and no health keys with the switch off", async () => {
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
    assert.deepEqual(rs.map((r) => [r.status, r.headers.get("cache-control")]), Array(3).fill([200, "public, max-age=5"]));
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
    assert.deepEqual([c({}).newView, c({}).rewards], [{ mode: "off" }, { mode: "off", rpcUrl: "https://api.mainnet-beta.solana.com", names: true, refused: null }]);
    assert.deepEqual([c({ NEW_VIEW: "on" }).newView.mode, c({ REWARDS: "on", REWARD_NAMES: "off" }).rewards.names], ["on", false]);
    assert.throws(() => c({ NEW_VIEW: "shadow" }), /NEW_VIEW="shadow" must be one of off, on/);
    assert.throws(() => c({ REWARDS_RPC_URL: "ftp://x" }), /REWARDS_RPC_URL must be a http\/https URL/);
    const no = (env) => c({ REWARDS: "on", ...env }).rewards.refused;
    assert.equal(no({ REWARDS_RPC_URL: "https://mainnet.helius-rpc.com/?api-key=k" }), "its host is Helius");
    assert.equal(no({ RPC_URL: "https://rpc.example.com/a", REWARDS_RPC_URL: "https://rpc.example.com/b" }), "it is the endpoint of RPC_URL");
    assert.equal(no({ RPC_USER_URL: "https://u.example.com/a", REWARDS_RPC_URL: "https://u.example.com/" }), "it is the endpoint of RPC_USER_URL");
    assert.equal(no({ RPC_URL: "https://mainnet.helius-rpc.com/?api-key=k" }), null, "the public default, whatever RPC_URL is");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
