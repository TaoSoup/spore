// HEADER_NOW (lib/header-now.mjs, slice 2c): each launch's header worked out from stored words as its reads land. Stubs
// for the coin_file rows, posts, sites and pairs; the lists through a real Model and NewCoins (sqlite in memory, a fake
// clock, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HeaderNow, CHUNK, RUNGS, warmHeaderNow } from "../lib/header-now.mjs";
import { loreLine } from "../lib/coin-lines.mjs";
import { NewCoins } from "../lib/new-coins.mjs";
import { HolderBook, CURVE_TOKENS } from "../lib/holder-book.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { postUrl } from "../lib/narrative.mjs";
import { loadConfig } from "../lib/config.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

const NOW = 1_790_000_000;
const mintN = (i, fill = 7) => { const b = Buffer.alloc(32, fill); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
const pid = (n) => `19900000000000${String(n).padStart(5, "0")}`;

/** A HeaderNow over stub stores: `files` mint → coin_file row, `stored` post id → record, `links` post id → linkOf answer, `pages` url → site record. */
function stubs({ mode = "shadow", max = 20_000, siteLive = true, pair = null, filed = null } = {}) {
  const files = new Map(), stored = new Map(), links = new Map(), pages = new Map(), wanted = [], deferred = [], byPostCalls = [];
  const clock = { t: NOW * 1000 };
  const posts = { look: (id) => stored.get(id) ?? null, linkOf: (id) => links.get(id) ?? { state: "none", kind: null, toId: null, host: null } };
  const sites = { look: (u) => pages.get(u) ?? null, want: (u, h) => { wanted.push([u, h]); return "ok"; } };
  const coins = new Map();
  const model = { coins, nameOf: () => ({ name: null, symbol: null }), metaFor: () => null };
  const told = [], marks = [];
  const nc = { headerCame: (m, o) => { told.push([m, !!o?.dry]); return true; }, lag: { mark: (...a) => marks.push(a) } };
  const db = { coinFileByPost: (id) => { byPostCalls.push(id); return [...files.values()].filter((r) => r.post_id === id); } };
  const hn = new HeaderNow({ mode, max, fileOf: (m) => files.get(m) ?? null, posts, sites, siteLive, rows: { pairFor: (c) => (pair ? pair(c) : null) }, model, filedOf: (m) => filed?.(m) ?? null, newCoins: () => nc, db, now: () => clock.t, log: quiet, defer: (fn) => deferred.push(fn) });
  const file = (mint, o = {}) => { const r = { mint, kind: "sol", seen_at: clock.t - 2000, created_at: NOW - 3, uri: null, name: "Zorbo", symbol: "ZORB", description: null, twitter: null, website: null, telegram: null, image: null, post_id: null, details_at: clock.t - 1000, state: "ok", error: null, tries: 0, ...o }; if (r.post_id && !r.twitter) r.twitter = postUrl(r.post_id); files.set(mint, r); return r; };
  return { hn, files, stored, links, pages, wanted, deferred, byPostCalls, clock, coins, told, marks, file, drain: () => { while (deferred.length) deferred.shift()(); } };
}

test("each trigger gives the right rung: words, post, the quoted post, the site, the pair, the narrative, none", () => {
  warmHeaderNow(); // as index.mjs at boot: the first calls compile the ladder
  const s = stubs({ pair: (c) => (c.quoteMint === "PARENT" ? { mint: "PARENT", symbol: "DOGM", name: "Dog Mayor", text: "The first dog to run for mayor of a small mountain town", count: 3 } : null), filed: (m) => (m === mintN(6) ? "talking dog mayors" : null) });
  const { hn } = s;
  // words: a description
  hn.onWords(s.file(mintN(1), { description: "Zorbo paints murals of cats on every wall of the old harbour" }));
  assert.equal(hn.look(mintN(1)).rung, "description");
  // a post stored later: its words head (the post rung ranks first)
  const P = pid(1);
  s.file(mintN(2), { post_id: P, twitter: postUrl(P) });
  hn.onWords(s.files.get(mintN(2)));
  assert.equal(hn.look(mintN(2)).rung, "none", "the post is not stored yet");
  s.stored.set(P, { state: "ok", handle: "zoo", text: "The harbour cat mural festival opens this weekend with forty painters", fetchedAt: NOW });
  hn.postStored(P);
  assert.deepEqual([hn.look(mintN(2)).rung, hn.look(mintN(2)).line.handle], ["post", "zoo"]);
  // the quoted post: the starting post only links; its link read, then the quoted post stored
  const S = pid(2), Q = pid(3);
  hn.onWords(s.file(mintN(3), { post_id: S }));
  s.stored.set(S, { state: "ok", handle: "a", text: "https://t.co/abc", fetchedAt: NOW });
  hn.postStored(S);
  assert.equal(hn.look(mintN(3)).rung, "none");
  s.links.set(S, { state: "ok", kind: "post", toId: Q, host: null });
  hn.linked(S, "post", Q);
  assert.equal(hn.look(mintN(3)).rung, "none", "the quoted post is not stored yet: nothing worked out again");
  s.stored.set(Q, { state: "ok", handle: "b", text: "Our town elected a golden retriever as honorary mayor today", fetchedAt: NOW });
  hn.postStored(Q);
  assert.deepEqual([hn.look(mintN(3)).rung, hn.look(mintN(3)).line.handle], ["quoted", "b"]);
  // the site: no words of its own, a plain website; asked for once (shadow: counted), then its page is stored
  const url = "https://zorbo.xyz/";
  hn.onWords(s.file(mintN(4), { website: "https://zorbo.xyz" }));
  assert.deepEqual([hn.look(mintN(4)).rung, s.wanted.length, hn.snapshot().siteWould], ["none", 0, 1]);
  s.pages.set(url, { url, host: "zorbo.xyz", state: "ok", text: "Zorbo is a community art project painting murals in public parks across the city.", title: "Zorbo", siteName: "" });
  hn.siteStored(url, "ok");
  assert.equal(hn.look(mintN(4)).rung, "site");
  // the pair: a tracked coin priced in another
  s.coins.set(mintN(5), { mint: mintN(5), quoteMint: "PARENT", createdAt: NOW - 3 });
  s.file(mintN(5), { kind: "pair" });
  hn.touch(mintN(5));
  assert.equal(hn.look(mintN(5)).rung, "pair");
  // the narrative it is filed under
  hn.touch((s.file(mintN(6)), mintN(6)));
  assert.deepEqual([hn.look(mintN(6)).rung, hn.look(mintN(6)).line.happened], ["narrative", "Filed under: talking dog mayors"]);
  // nothing
  hn.touch((s.file(mintN(7)), mintN(7)));
  assert.equal(hn.look(mintN(7)).rung, "none");
  // no coin_file row: counted, nothing kept
  hn.touch(mintN(99));
  const snap = hn.snapshot();
  assert.deepEqual([snap.size, snap.noFile, snap.byRung], [7, 1, { post: 1, quoted: 1, description: 1, site: 1, pair: 1, narrative: 1, none: 1 }]);
  assert.equal(Object.keys(snap.byRung).join(), RUNGS.join());
  assert.ok(snap.lastReadToHeaderMs.n >= 6 && snap.lastReadToHeaderMs.max < 100, "worked out in the same turn as the read");
  assert.equal(snap.launchToHeaderS.n, 4, "a header with words: the four quotes (post, quoted, description, site), not the pair's line or a filed title");
  assert.deepEqual([snap.slicesOver50, snap.launchToDetailsS.n, snap.launchToPostS.n], [0, 7, 2]);
  // shadow: the New list is asked whether it would build, never told
  assert.ok(s.told.length > 0 && s.told.every(([, dry]) => dry));
  assert.equal(s.marks.length, 0);
});

test("a shared post updates every launch that links it: CHUNK now, the rest in later turns; the launches found in coin_file once", () => {
  const s = stubs(), P = pid(9), n = 3 * CHUNK + 3;
  for (let i = 0; i < n; i++) s.file(mintN(100 + i), { post_id: P });
  s.stored.set(P, { state: "ok", handle: "zoo", text: "Forty painters cover the harbour wall with cat murals this weekend", fetchedAt: NOW });
  s.hn.postStored(P);
  assert.equal(s.hn.snapshot().size, CHUNK, "one chunk in this turn");
  assert.equal(s.deferred.length, 1);
  s.drain();
  const snap = s.hn.snapshot();
  assert.deepEqual([snap.size, snap.byRung.post, snap.chunks, s.byPostCalls.length], [n, n, 3, 1]);
  // the post stored again (a recheck): the launches are known, no coin_file read, nothing changed
  s.hn.postStored(P); s.drain();
  assert.deepEqual([s.byPostCalls.length, s.hn.snapshot().changed], [1, n]);
});

test("the map is bounded: the oldest worked out first out, the rung counts follow", () => {
  const s = stubs({ max: 100 });
  for (let i = 0; i < 150; i++) s.hn.onWords(s.file(mintN(1000 + i), { description: i % 2 ? "Zorbo paints murals of cats on every wall of the harbour" : null }));
  const snap = s.hn.snapshot();
  assert.equal(snap.size, 100);
  assert.equal(Object.values(snap.byRung).reduce((a, b) => a + b, 0), 100);
  assert.equal(s.hn.look(mintN(1000)), null);
  assert.ok(s.hn.look(mintN(1149)));
});

test("on: a header with words tells the New list and marks it ready; a launch with no words asks its site once; lineFor gives quotes only, never the quoted post's to Trending", () => {
  const s = stubs({ mode: "on" });
  s.coins.set(mintN(1), { mint: mintN(1), createdAt: NOW - 3, tracked: true });
  s.hn.onWords(s.file(mintN(1), { description: "Zorbo paints murals of cats on every wall of the old harbour" }));
  assert.deepEqual(s.told, [[mintN(1), false]]);
  assert.deepEqual(s.marks.map((m) => [m[0], m[1], m[2]]), [[mintN(1), NOW - 3, "ready"]]);
  assert.equal(s.hn.snapshot().nudges, 1);
  s.hn.touch(mintN(1));
  assert.equal(s.told.length, 1, "the same header again: nobody told");
  assert.equal(s.hn.lineFor(mintN(1)).rung, "description");
  s.hn.onWords(s.file(mintN(2), { website: "zorbo.xyz" }));
  s.hn.touch(mintN(2));
  assert.deepEqual([s.wanted, s.hn.snapshot().siteAsked, s.hn.lineFor(mintN(2))], [[["https://zorbo.xyz/", "zorbo.xyz"]], 1, null]);
  // a quoted header: New takes it, Trending does not
  const S = pid(4), Q = pid(5);
  s.file(mintN(3), { post_id: S });
  s.stored.set(S, { state: "ok", handle: "a", text: "https://t.co/abc" });
  s.links.set(S, { state: "ok", kind: "post", toId: Q, host: null });
  s.stored.set(Q, { state: "ok", handle: "b", text: "Our town elected a golden retriever as honorary mayor today" });
  s.hn.linked(S, "post", Q);
  assert.equal(s.hn.lineFor(mintN(3)).rung, "quoted");
  assert.equal(s.hn.lineFor(mintN(3), { trending: true }), null);
  // shadow gives no line to the lists
  const sh = stubs();
  sh.hn.onWords(sh.file(mintN(1), { description: "Zorbo paints murals of cats on every wall of the old harbour" }));
  assert.equal(sh.hn.lineFor(mintN(1)), null);
});

test("a row whose own read failed takes the tracked coin's words (memory)", () => {
  const s = stubs();
  s.coins.set(mintN(1), { mint: mintN(1), createdAt: NOW - 3 });
  s.hn.model.metaFor = () => ({ ok: true, description: "Zorbo paints murals of cats on every wall of the old harbour", twitter: null, website: null });
  s.hn.touch((s.file(mintN(1), { state: "error", details_at: null }), mintN(1)));
  assert.equal(s.hn.look(mintN(1)).rung, "description");
});

// ---------------------------------------------------------------- the lists
function world() {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100); model.wakeups.attach({ hub: { emit() {} } });
  const book = new HolderBook({ model, db, now: clock.now, log: quiet });
  model.holderBook = book; model.coinRows.attach({ facts: { rewards: null, book } });
  const nc = new NewCoins({ model, gate: () => ({ watched: new Map() }), now: clock.now, log: quiet });
  const files = new Map();
  let seq = 0;
  const coin = (mint, name, { age = 60, usd = 10_000, description = null, twitter = null } = {}) => {
    model.upsertCoin({ mint, curve: `C_${mint.slice(-8)}`, depth: 0, quoteMint: null, ...base, virtualTokenReserves: String(CURVE_TOKENS), virtualQuoteReserves: String(Math.round(((usd / 1e9) * 1073e6 / 100) * 1e9)), tokenTotalSupply: "1000000000000000", createdAt: NOW - age, launcher: PLATFORM, creator: PLATFORM, tracked: true });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name, symbol: name.slice(0, 6).toUpperCase(), uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img${seq++}`, description, twitter, telegram: null, website: null, fetchedAt: 1, ok: true });
    const id = twitter ? twitter.split("/status/")[1] : null;
    files.set(mint, { mint, kind: "sol", seen_at: (NOW - age) * 1000, created_at: NOW - age, name, symbol: name.slice(0, 6).toUpperCase(), description, twitter, website: null, telegram: null, post_id: id, details_at: (NOW - age + 1) * 1000, state: "ok" });
    return mint;
  };
  return { clock, db, model, nc, rows: model.coinRows, files, coin, body: async () => { clock.t += 6000; return nc.serve(); }, close: () => { model.wakeups.stop(); db.close(); } };
}
const P1 = pid(11), P2 = pid(12), P3 = pid(13);
const STORED = new Map([
  [P1, { state: "ok", handle: "FrFr", text: "Since Boomers are the majority holders in crypto now. We can finally run 401k paired to SPY for the boomers to retire on.", fetchedAt: NOW }],
  [P2, { state: "ok", handle: "Folk", text: "he has wallet https://t.co/Qmt7NPsXN0", fetchedAt: NOW }],
  [P3, { state: "ok", handle: "dogimus_ai", text: "Meet Dogimus our official AI robot dog, built 100% with Grok. Feed him, pet him", fetchedAt: NOW }],
]);
function listWorld(mode) {
  const w = world();
  const posts = { peek: (p) => STORED.get(p) ?? null, look: (p) => STORED.get(p) ?? null, state: (p) => STORED.get(p)?.state ?? "idle", linkOf: (p) => (p === P2 ? { state: "ok", kind: "post", toId: P3, host: null } : { state: "none", kind: null, toId: null, host: null }) };
  w.model.wakeups.narrative = { posts, postState: (p) => { const r = STORED.get(p); return r ? { state: r.state, handle: r.handle, text: r.text } : { state: "idle", handle: null, text: null }; } };
  w.rows.setHeaderOne("on");
  w.coin(mintN(1), "buy and retire", { age: 50, twitter: postUrl(P1) });
  w.coin(mintN(2), "Dogimus", { age: 40, twitter: postUrl(P2) });
  w.coin(mintN(4), "Soljack", { age: 20, description: "Solana wojak meme drawn by hand every day" });
  w.coin(mintN(5), "Freefall", { age: 10 });
  let hn = null;
  if (mode) {
    hn = new HeaderNow({ mode, fileOf: (m) => w.files.get(m) ?? null, posts, rows: w.rows, model: w.model, newCoins: () => w.nc, now: w.clock.now, log: quiet });
    w.rows.setHeaderNow(hn);
    for (const r of w.files.values()) hn.onWords(r);
  }
  return { ...w, hn };
}

test("shadow leaves every row as it was and counts agreement; on rows equal the ladder's own output", async () => {
  const off = listWorld(null), sh = listWorld("shadow"), on = listWorld("on");
  const [bOff, bSh, bOn] = [await off.body(), await sh.body(), await on.body()];
  assert.equal(JSON.stringify(bSh), JSON.stringify(bOff), "shadow: the New body byte for byte as without it");
  assert.equal(JSON.stringify(bOn), JSON.stringify(bOff), "on: the same stored words give the same rows");
  const s = sh.hn.snapshot();
  assert.deepEqual([s.agree, s.differ, s.mapNone], [3, 0, 1]);
  const heads = Object.fromEntries(bOn.cards.map((c) => [c.coins[0].name, c.coins[0].storyLine?.happened ?? c.coins[0].has?.text]));
  assert.match(heads["buy and retire"], /^Since Boomers are the majority holders/);
  assert.match(heads.Dogimus, /^Meet Dogimus/);
  // the line itself is HEADER_ONE's ladder: the same answer as loreLine `one` over the same facts
  const x = on.hn.facts(mintN(4));
  assert.equal(on.hn.look(mintN(4)).line.happened, loreLine(x.f, { one: true }).line.happened);
  for (const w of [off, sh, on]) w.close();
});

test("on: a row takes the map's quote even when the list's own facts lag (its tracked details not read yet)", async () => {
  const w = listWorld("on");
  const M = mintN(9);
  w.coin(M, "Zorbo", { age: 5, description: null });
  // READ_ALL read its words; the tracked read has nothing yet
  w.files.set(M, { ...w.files.get(M), description: "Zorbo paints murals of cats on every wall of the old harbour" });
  w.hn.onWords(w.files.get(M));
  const b = await w.body();
  const row = b.cards.find((c) => c.coins[0].mint === M).coins[0];
  assert.equal(row.storyLine.happened, "Zorbo paints murals of cats on every wall of the old harbour");
  w.close();
});

test("config: HEADER_NOW off by default, shadow|on, HEADER_NOW_MAX; anything else refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "hn-")), env = (o) => ({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), ...o });
  try {
    assert.deepEqual(loadConfig(env({}), { here: dir }).headerNow, { mode: "off", max: 20_000 });
    assert.deepEqual(loadConfig(env({ HEADER_NOW: "shadow", HEADER_NOW_MAX: "500" }), { here: dir }).headerNow, { mode: "shadow", max: 500 });
    assert.throws(() => loadConfig(env({ HEADER_NOW: "maybe" }), { here: dir }), /HEADER_NOW/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the post id is worked out as the rows do (postOf): an x.com/i/web/status link, not the coin_file column", () => {
  const s = stubs(), P = pid(40);
  s.hn.onWords(s.file(mintN(1), { post_id: null, twitter: `https://x.com/i/web/status/${P}` }));
  s.stored.set(P, { state: "ok", handle: "zoo", text: "The harbour cat mural festival opens this weekend with forty painters", fetchedAt: NOW });
  s.hn.postStored(P);
  assert.equal(s.hn.look(mintN(1)).rung, "post");
});

test("a pairing note is never handed to a row: a filed title that comes later wins in the row's own ladder", () => {
  let title = null;
  const s = stubs({ mode: "on", filed: () => title }), P = pid(41), T = "Paired to the heartbeat coin";
  s.hn.onWords(s.file(mintN(1), { post_id: P }));
  s.stored.set(P, { state: "ok", handle: "zoo", text: T, fetchedAt: NOW });
  s.hn.postStored(P);
  assert.deepEqual([s.hn.look(mintN(1)).rung, s.hn.look(mintN(1)).line.happened], ["post", T], "the note is all there is: the map has it");
  assert.equal(s.hn.lineFor(mintN(1)), null, "a note-tier quote is not handed to the rows");
  title = "dog pairs"; // filed later, with no trigger: the row's own ladder shows it
  assert.equal(loreLine({ name: "Zorbo", symbol: "ZORB", post: T, handle: "zoo", filedTitle: title }, { one: true }).rung, "narrative");
});

test("the site is not asked while the launch's post can still answer; asked once the post gave nothing", () => {
  const s = stubs({ mode: "on" }), P = pid(42);
  s.hn.onWords(s.file(mintN(1), { post_id: P, website: "https://zorbo.xyz" }));
  assert.deepEqual([s.wanted.length, s.hn.snapshot().siteAsked], [0, 0], "the post is not stored yet");
  s.stored.set(P, { state: "none", fetchedAt: NOW });
  s.hn.postStored(P);
  assert.deepEqual([s.wanted.length, s.hn.snapshot().siteAsked], [1, 1]);
  // shadow counts the same way
  const sh = stubs(), Q = pid(43);
  sh.hn.onWords(sh.file(mintN(2), { post_id: Q, website: "https://zorbo.xyz" }));
  assert.equal(sh.hn.snapshot().siteWould, 0);
});

test("launch timings: an old launch an old post brings in is not timed; on rows built record read → row once per line", () => {
  const s = stubs({ mode: "on" }), P = pid(44);
  s.file(mintN(1), { post_id: P, created_at: NOW - 86_400 }); // a day old, before this boot
  s.stored.set(P, { state: "ok", handle: "zoo", text: "The harbour cat mural festival opens this weekend with forty painters", fetchedAt: NOW });
  s.hn.postStored(P);
  const snap = s.hn.snapshot();
  assert.equal(s.hn.look(mintN(1)).rung, "post");
  assert.deepEqual([snap.launchToHeaderS?.n ?? 0, snap.launchToDetailsS?.n ?? 0], [0, 0]);
  s.clock.t += 40;
  s.hn.shown(mintN(1)); s.hn.shown(mintN(1));
  const r = s.hn.snapshot().readToRowMs;
  assert.deepEqual([r.n, r.max], [1, 40]);
});
