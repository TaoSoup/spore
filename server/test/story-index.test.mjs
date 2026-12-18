// STORY_INDEX (lib/story-index.mjs, slice 4): stories grown launch by launch from hard links, word links logged only,
// outcomes per launch. A real Db in memory (coin_file rows, post_links), stub posts, a fake clock, deferred chunks drained
// by hand. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIndex, CHUNK, KEY_LRU, foldTicker, tickersIn, mintsIn, articleLabel, undoJoins, recomputeMembers, mcapOf } from "../lib/story-index.mjs";
import { urlLabelOf } from "../lib/xposts.mjs";
import { TrendGate } from "../lib/trend-gate.mjs";
import { DatabaseSync } from "node:sqlite";
import { sample, shares } from "../scripts/story-sample.mjs";
import { main as undoMain, parseArgs as undoArgs } from "../scripts/story-undo.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const quiet = { info() {}, warn() {}, error() {}, log() {} };
const B = "123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const mk = (i) => `Mint${B[i % 33]}${B[Math.floor(i / 33) % 33]}${B[Math.floor(i / 1089) % 33]}${"x".repeat(29)}pump`;
const T0 = 1_800_000_000_000;

function world({ cfg = {}, db = null, model = null, holders = null, tickerTraded = null } = {}) {
  db ??= new Db(":memory:");
  db.ensureCoinFile();
  const clock = { t: T0 };
  const posts = new Map(), links = new Map(), unread = new Set();
  const P = {
    // a post not set reads as an empty one (read, no words), unless marked unread
    look: (id) => (unread.has(id) ? null : { state: "ok", text: posts.get(id) ?? "", handle: "h" }),
    linkOf: (id) => links.get(id) ?? { state: "none", kind: null, toId: null, host: null },
  };
  const deferred = [];
  const ix = new StoryIndex({ db, fileOf: (m) => db.coinFileGet(m), posts: P, model, holders, tickerTraded, cfg, now: () => clock.t, log: quiet, defer: (fn) => deferred.push(fn) });
  ix.start();
  const drain = () => { while (deferred.length) deferred.shift()(); };
  /** A launch: seen, its coin_file row written, its words told. */
  const launch = (i, { name = `Coin ${i}`, symbol = `C${B[i % 33]}${B[Math.floor(i / 33) % 33]}`, description = null, website = null, post = null, creator = `creator${i}`, told = true } = {}) => {
    const mint = mk(i);
    ix.launched({ mint, creator, symbol, timestamp: Math.floor(clock.t / 1000) }, "sol");
    const row = { mint, kind: "sol", seen_at: clock.t, created_at: Math.floor(clock.t / 1000), uri: null, name, symbol, description, twitter: post ? `https://x.com/h/status/${post}` : null, website, telegram: null, image: null, post_id: post, details_at: clock.t, state: "ok", error: null, tries: 1 };
    db.coinFilePutMany([row]);
    if (told) { ix.onWords(row); drain(); }
    return mint;
  };
  const flush = () => { for (let i = 0; i < 100 && (ix.ops.length || ix.dirty.size); i++) ix.flush(); };
  const member = (m) => { flush(); return db.sxMember(m); };
  const joins = (where = "1=1", ...a) => { flush(); return db.db.prepare(`SELECT * FROM sx_joins WHERE ${where} ORDER BY id`).all(...a); };
  const advance = (ms) => { clock.t += ms; };
  return { db, ix, clock, posts, links, unread, launch, drain, flush, member, joins, advance };
}

test("pure helpers: tickers, mints, article labels", () => {
  assert.deepEqual(tickersIn("buy $foo and $BAR, not US$5 or $5 or $$x or $SOL"), ["FOO", "BAR"]);
  assert.deepEqual(tickersIn("$1M mcap, $100K, $10B, $2x but $A1 counts"), ["A1"], "an amount is no ticker");
  assert.equal(foldTicker("ab"), "AB"); assert.equal(foldTicker("a"), null); assert.equal(foldTicker("123"), null); assert.equal(foldTicker("usdc"), null);
  assert.deepEqual(mintsIn(`ca: ${mk(1)} and ${mk(2)}.`), [mk(1), mk(2)]);
  assert.deepEqual(mintsIn("short 4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4"), ["4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4"]);
  assert.equal(articleLabel(urlLabelOf("https://news.example/a/b?utm_source=x#top")), "news.example/a/b");
  for (const home of ["https://pump.fun/", "https://foo.fun", "https://x.com/someone/status/1", "https://twitter.com/abc", "https://news.example/?p=3",
    "https://t.me/somegroup", "https://linktr.ee/someone", "https://linktr.ee/someone/x", "https://www.tiktok.com/@x", "https://youtube.com/@x", "https://youtube.com/@x/videos",
    "https://www.youtube.com/channel/UC123", "https://instagram.com/x/", "https://github.com/x", "https://discord.gg/abc", "https://discord.com/invite/abc",
    "https://pump.fun/profile/Wallet1", "https://pump.fun/board", "https://dexscreener.com/solana", "https://reddit.com/r/solana", "https://news.example/@writer"]) assert.equal(articleLabel(urlLabelOf(home)), null, home);
  for (const art of ["https://x.com/i/article/1234567890", "https://twitter.com/someone/article/99", "https://t.me/somegroup/123", "https://www.tiktok.com/@x/video/77",
    "https://medium.com/@x/a-post-1", "https://github.com/x/repo", "https://dexscreener.com/solana/pairaddr"]) assert.ok(articleLabel(urlLabelOf(art)), art);
});

test("post: a launch with the same X post joins, the evidence stored; the first starts the story", () => {
  const w = world();
  const a = w.launch(1, { post: "100" }), b = w.launch(2, { post: "100" });
  const ma = w.member(a), mb = w.member(b);
  assert.equal(ma.rule, "start"); assert.equal(mb.rule, "post"); assert.equal(ma.story_id, mb.story_id);
  const j = w.joins("mint = ?", b)[0];
  assert.deepEqual([j.kind, j.rule, JSON.parse(j.evidence).ids], ["join", "post", ["100"]]);
  assert.equal(w.db.sxStory(ma.story_id).members, 2);
  assert.equal(w.db.sxStory(ma.story_id).start_mint, a);
  const s = w.ix.snapshot();
  assert.deepEqual([s.joinsByRule.start, s.joinsByRule.post, s.launches, s.joinedShare], [1, 1, 2, 0.5]);
  w.ix.stop();
});

test("quote: its post quotes a story's post, or a story's post quotes its post (post_links_to)", () => {
  const w = world();
  const a = w.launch(1, { post: "100" });
  w.posts.set("200", "look at this https://t.co/Ab12"); w.links.set("200", { state: "ok", kind: "post", toId: "100", host: null });
  const b = w.launch(2, { post: "200" });
  assert.deepEqual([w.member(b).rule, w.member(b).story_id], ["quote", w.member(a).story_id]);
  assert.deepEqual(JSON.parse(w.joins("mint = ?", b)[0].evidence).ids, ["200", "100"]);
  // the other way: C's post 300 quotes post 400, which D links later
  const c = w.launch(3, { post: "300" });
  w.db.linkSet({ postId: "300", kind: "post", toId: "400", tries: 1, at: 1 });
  const d = w.launch(4, { post: "400" });
  assert.deepEqual([w.member(d).rule, w.member(d).story_id], ["quote", w.member(c).story_id]);
  assert.equal(JSON.parse(w.joins("mint = ?", d)[0].evidence).dir, "quoted_by");
  w.ix.stop();
});

test("url: same article from the post's link (via post) or the coin's website (via site); a home page never links", () => {
  const w = world();
  w.posts.set("100", "read https://t.co/a"); w.links.set("100", { state: "ok", kind: "website", host: "news.example", url: "news.example/story/1" });
  w.posts.set("200", "read https://t.co/b"); w.links.set("200", { state: "ok", kind: "article", host: "news.example", url: "news.example/story/1" });
  const a = w.launch(1, { post: "100" }), b = w.launch(2, { post: "200" });
  assert.equal(w.member(b).rule, "url");
  const ev = JSON.parse(w.joins("mint = ?", b)[0].evidence);
  assert.deepEqual([ev.urls, ev.via, ev.keys.includes("p:200")], [["news.example/story/1"], "post", true]);
  assert.equal(w.member(a).story_id, w.member(b).story_id);
  const c = w.launch(3, { website: "https://www.paper.example/news/9?utm_campaign=x" }), d = w.launch(4, { website: "https://paper.example/news/9/" });
  assert.deepEqual([w.member(c).rule, w.member(d).rule, JSON.parse(w.joins("mint = ?", d)[0].evidence).via], ["start", "url", "site"]);
  assert.equal(w.db.sxStory(w.member(c).story_id).start_rule, "url");
  const e = w.launch(5, { website: "https://pump.fun/" }), f = w.launch(6, { website: "https://pump.fun" }), g = w.launch(7, { website: "https://x.com/someone" });
  assert.deepEqual([w.member(e), w.member(f), w.member(g)], [null, null, null], "no post, no article: outcome row only");
  w.ix.stop();
});

test("mint: the text names a member's mint; ticker: names one live story's ticker; an ambiguous ticker never joins", () => {
  const w = world();
  const a = w.launch(1, { post: "100", symbol: "FOO" });
  const b = w.launch(2, { post: "500", description: `the real one is ${a}` });
  assert.deepEqual([w.member(b).rule, w.member(b).story_id], ["mint", w.member(a).story_id]);
  w.posts.set("600", "$foo to the moon");
  const c = w.launch(3, { post: "600", symbol: "BAR" });
  assert.deepEqual([w.member(c).rule, w.member(c).story_id], ["ticker", w.member(a).story_id]);
  // its own ticker is no link
  w.posts.set("610", "$ZED is here"); const own = w.launch(4, { post: "610", symbol: "ZED" });
  assert.equal(w.member(own).rule, "start");
  // a second live story with $QUX and a third: a launch naming $QUX joins neither
  const q1 = w.launch(10, { post: "700", symbol: "QUX" }), q2 = w.launch(11, { post: "710", symbol: "QUX" });
  w.posts.set("720", "$QUX season"); const d = w.launch(12, { post: "720", symbol: "NEW" });
  assert.equal(w.member(d).rule, "start");
  assert.ok(![w.member(q1).story_id, w.member(q2).story_id].includes(w.member(d).story_id));
  const cand = w.joins("mint = ? AND kind = 'candidate'", d);
  assert.ok(cand.length >= 2 && cand.every((r) => JSON.parse(r.evidence).signs.includes("ticker_ambiguous")));
  // a ticker story quiet for longer than RECENT_H: no join
  w.advance(7 * 3_600_000);
  w.posts.set("800", "$foo again"); const e = w.launch(13, { post: "800", symbol: "EEE" });
  assert.equal(w.member(e).rule, "start");
  w.ix.stop();
});

test("word signs: one sign or two are logged as candidates and never joined; would_join needs 2+", () => {
  const w = world();
  const a = w.launch(1, { post: "100", name: "Hanukkah Dog", creator: "dev1" });
  w.advance(11 * 60_000); // no burst
  const b = w.launch(2, { post: "200", name: "Hanukkah Cat", creator: "dev2" });
  const c1 = w.joins("mint = ? AND kind = 'candidate'", b);
  assert.equal(c1.length, 1); assert.deepEqual([c1[0].signs, c1[0].would_join, c1[0].story_id], [1, 0, w.member(a).story_id]);
  assert.deepEqual(JSON.parse(c1[0].evidence).words, ["hanukkah"]);
  assert.notEqual(w.member(b).story_id, w.member(a).story_id);
  w.advance(11 * 60_000);
  const c = w.launch(3, { post: "300", name: "Hanukkah Frog", creator: "dev1" });
  const c2 = w.joins("mint = ? AND kind = 'candidate' AND story_id = ?", c, w.member(a).story_id);
  assert.deepEqual([c2[0].signs, c2[0].would_join], [2, 1]);
  assert.deepEqual(JSON.parse(c2[0].evidence).signs.sort(), ["deployer", "word"]);
  assert.equal(w.member(c).rule, "start", "never joined");
  const s = w.ix.snapshot();
  assert.ok(s.candidatesBySigns[1] >= 1 && s.candidatesBySigns[2] >= 1 && s.wouldJoin >= 1);
  w.ix.stop();
});

test("a bridge between two multi-coin stories does not merge them; a one-coin story folds into the one its starter links", () => {
  const w = world();
  const a = w.launch(1, { post: "100" }); w.launch(2, { post: "100" });
  const c = w.launch(3, { post: "200", website: "https://news.example/x/1" }); w.launch(4, { post: "200" });
  const d = w.launch(5, { post: "100", website: "https://news.example/x/1" });
  const s1 = w.member(a).story_id, s2 = w.member(c).story_id;
  assert.deepEqual([w.member(d).story_id, w.member(d).rule], [s1, "post"]);
  const br = w.joins("kind = 'bridge'");
  assert.equal(br.length, 1); assert.deepEqual([br[0].story_id, br[0].rule, JSON.parse(br[0].evidence).other], [s2, "url", s1]);
  assert.deepEqual([w.db.sxStory(s1).members, w.db.sxStory(s2).members, w.db.sxStory(s2).merged_into], [3, 2, null]);
  // E starts its own story; its link, read later, quotes story 1's post: it folds
  const e = w.launch(6, { post: "700" });
  const s3 = w.member(e).story_id;
  w.posts.set("700", "https://t.co/q"); w.links.set("700", { state: "ok", kind: "post", toId: "100", host: null });
  w.ix.linked("700", "post", "100", null); w.drain();
  assert.deepEqual([w.member(e).story_id, w.member(e).rule], [s1, "quote"]);
  assert.deepEqual([w.db.sxStory(s3).members, w.db.sxStory(s3).merged_into, w.db.sxStory(s1).members], [0, s1, 4]);
  assert.equal(JSON.parse(w.joins("mint = ? AND rule = 'quote'", e)[0].evidence).folded, s3);
  assert.equal(w.db.sxKey("p:700").story_id, s1, "its keys moved with it");
  // a later launch with post 700 finds story 1
  const f = w.launch(7, { post: "700" });
  assert.equal(w.member(f).story_id, s1);
  assert.equal(w.ix.snapshot().folds, 1);
  w.ix.stop();
});

test("a chapter is flagged when a story was quiet for 6 h", () => {
  const w = world();
  const a = w.launch(1, { post: "100" });
  w.advance(5 * 3_600_000); const b = w.launch(2, { post: "100" });
  w.advance(6 * 3_600_000 + 1_000); const c = w.launch(3, { post: "100" });
  assert.deepEqual([w.joins("mint = ?", b)[0].chapter, w.joins("mint = ?", c)[0].chapter], [0, 1]);
  assert.equal(w.db.sxStory(w.member(a).story_id).chapters, 1);
  w.ix.stop();
});

test("undo by rule and by id, then recompute, gives the same membership", () => {
  const w = world();
  const a = w.launch(1, { post: "100", symbol: "FOO" }); w.launch(2, { post: "100" });
  w.posts.set("600", "$FOO"); const t1 = w.launch(3, { post: "600" });
  w.posts.set("610", "$FOO!"); const t2 = w.launch(4, { post: "610" });
  const e = w.launch(5, { post: "700" });
  w.posts.set("700", "https://t.co/q"); w.links.set("700", { state: "ok", kind: "post", toId: "100", host: null });
  w.ix.linked("700", "post", "100", null); w.drain();
  w.flush();
  const s1 = w.member(a).story_id, s3 = w.db.sxKey("p:100") && w.joins("mint = ? AND rule = 'start'", e)[0].story_id;
  const members = () => w.db.db.prepare("SELECT mint, story_id, rule FROM sx_members ORDER BY mint").all().map((r) => ({ ...r }));
  const dry = undoJoins(w.db, { rule: "ticker" });
  assert.deepEqual([dry.rows, dry.applied], [2, false]);
  const r = w.ix.undo({ rule: "ticker" });
  assert.deepEqual([r.rows, r.applied], [2, true]);
  assert.deepEqual([w.db.sxMember(t1), w.db.sxMember(t2)], [null, null]);
  assert.equal(w.db.sxKey("p:600"), null, "the keys it registered are gone");
  assert.equal(w.db.sxStory(s1).members, 3);
  const after = members();
  assert.deepEqual(recomputeMembers(w.db, { apply: true }).changed, 0);
  assert.deepEqual(members(), after);
  // undo the fold by id: E goes back to its own story
  const fold = w.joins("mint = ? AND rule = 'quote'", e)[0];
  w.ix.undo({ id: fold.id });
  assert.deepEqual([w.db.sxMember(e).story_id, w.db.sxMember(e).rule], [s3, "start"]);
  assert.deepEqual([w.db.sxStory(s3).members, w.db.sxStory(s3).merged_into, w.db.sxStory(s1).members], [1, null, 2]);
  assert.equal(w.db.sxKey("p:700").story_id, s3);
  const after2 = members();
  w.ix.recompute();
  assert.deepEqual(members(), after2);
  // undone rows stay, marked
  assert.equal(w.joins("undone_at IS NOT NULL").length, 3);
  // the live index keeps working on the undone state
  w.posts.set("900", "$FOO"); const t3 = w.launch(9, { post: "900" });
  assert.equal(w.member(t3).story_id, s1);
  w.ix.stop();
});

test("outcomes: watching, never and dropped from the gate, tracked with the 1 / 6 / 24 h checks, also after a restart", () => {
  const coins = new Map();
  const model = { coins, priceOf: () => ({ priceUsd: 0.00001 }), decimalsOf: () => 6 };
  const holders = { of: () => ({ n: 42 }) };
  const db = new Db(":memory:");
  const w = world({ db, model, holders });
  const never = w.launch(1, { told: false }), dropped = w.launch(2, { told: false }), tracked = w.launch(3, { told: false });
  coins.set(tracked, { tokenTotalSupply: "1000000000000000" });
  assert.equal(mcapOf(model, tracked), 10_000);
  // the gate's own expiry calls (lib/trend-gate.mjs onExpire)
  const gate = new TrendGate({ cfg: { maxWatched: 1, windowS: 10 }, onExpire: (c, why) => w.ix.swept(c, why), now: () => w.clock.t });
  gate.create({ mint: dropped, creator: "x", timestamp: Math.floor(w.clock.t / 1000) }, 1);
  gate.create({ mint: never, creator: "x", timestamp: Math.floor(w.clock.t / 1000) }, 1);
  gate.sweep(Math.floor(w.clock.t / 1000) + 100);
  w.ix.tracked(tracked); w.ix.tracked(tracked);
  w.ix.swept({ mint: tracked, counted: 3, inflow: 1.5, nTrades: 9, nBuys: 7, t: 0 }, "never"); // an early coin's watch ending later stays tracked
  w.flush();
  const o = (m) => w.db.sxOutcome(m);
  assert.deepEqual([o(never).bar, o(dropped).bar, o(tracked).bar, o(tracked).counted, o(tracked).buys], ["never", "dropped", "tracked", 3, 7]);
  assert.deepEqual([o(never).trades, o(never).counted], [0, 0]);
  w.advance(3_600_000 + 1_000); w.ix.tick(); w.flush();
  assert.deepEqual([o(tracked).mcap_1h, o(tracked).holders_1h, o(tracked).checked, o(tracked).mcap_6h], [10_000, 42, 1, null]);
  w.ix.stop();
  // a restart: the 6 h and 24 h checks come back from the table
  w.clock.t += 4 * 3_600_000; // 5 h after launch
  const t = w.clock;
  const ix2 = new StoryIndex({ db, fileOf: (m) => db.coinFileGet(m), model, holders, now: () => t.t, log: quiet, defer: (fn) => fn() }).start();
  assert.equal(ix2.snapshot().outcomes.due, 2);
  t.t += 3_600_000; ix2.tick(); ix2.stop();
  assert.deepEqual([o(tracked).mcap_6h, o(tracked).checked], [10_000, 3]);
  // stopped through the 24 h mark and long past it: marked done without a value
  t.t += 20.5 * 3_600_000; // 26.5 h after launch: past the 24 h check's 2 h late window
  const ix3 = new StoryIndex({ db, fileOf: () => null, model, holders, now: () => t.t, log: quiet, defer: (fn) => fn() }).start();
  ix3.stop();
  assert.deepEqual([o(tracked).mcap_24h, o(tracked).checked], [null, 7]);
  const snap = w.ix.snapshot();
  assert.deepEqual([snap.outcomes.watching, snap.outcomes.never, snap.outcomes.dropped, snap.outcomes.tracked], [3, 1, 1, 1]);
});

test("500 launches on one post run in chunks with no slice over 50 ms", () => {
  const db = new Db(":memory:");
  db.ensureCoinFile();
  const rows = [];
  for (let i = 0; i < 500; i++) rows.push({ mint: mk(i), kind: "sol", seen_at: T0, name: `Same ${i}`, symbol: "SAME", description: "the same words", post_id: "100", state: "ok", tries: 1 });
  db.coinFilePutMany(rows);
  const dbx = new Proxy(db, { get(t, k) { if (k === "coinFileByPost") return () => rows; const v = t[k]; return typeof v === "function" ? v.bind(t) : v; } });
  const deferred = [];
  const ix = new StoryIndex({ db: dbx, fileOf: (m) => db.coinFileGet(m), posts: { look: () => ({ state: "ok", text: "same post" }), linkOf: () => ({ state: "none" }) }, now: () => T0, log: quiet, defer: (fn) => deferred.push(fn) }).start();
  ix.postStored("100");
  assert.equal(deferred.length, 1, "queued: one drain deferred");
  assert.equal(ix.snapshot().touched, 0, "nothing ran in the caller's slice");
  let turns = 0; while (deferred.length) { deferred.shift()(); turns++; }
  assert.equal(turns, Math.ceil(500 / CHUNK));
  const s = ix.snapshot();
  assert.deepEqual([s.joinsByRule.start, s.joinsByRule.post, s.slicesOver50], [1, 499, 0]);
  assert.ok(s.longestSliceMs < 50, `longest ${s.longestSliceMs} ms`);
  for (let i = 0; i < 5 && ix.ops.length; i++) ix.flush();
  assert.equal(db.sxStory(db.sxMember(mk(0)).story_id).members, 500);
  ix.stop();
});

test("the LRU caps hold; trimming by age and by row cap", () => {
  const w = world({ cfg: { keepDays: 1, maxRows: 1_000 } });
  for (let i = 0; i < 1_200; i++) w.launch(i, { post: String(1_000 + i), told: true });
  w.flush();
  const s = w.ix.snapshot();
  assert.ok(s.memory.keys <= KEY_LRU && s.memory.mints <= 50_000 && s.memory.stories <= 20_000 && s.memory.creators <= 20_000 && s.memory.stems <= 20_000);
  // a small LRU holds its cap
  const lru = new (w.ix.keyLru.constructor)(3); for (let i = 0; i < 10; i++) lru.set(i, i); assert.equal(lru.size, 3); assert.equal(lru.get(0), undefined); assert.equal(lru.get(9), 9);
  assert.equal(s.rows.sx_stories, null, "not counted before its tick");
  const ticks = (n) => { for (let i = 0; i < n; i++) w.ix.trimTick(); };
  ticks(5); // one table a tick: each counted on its first
  assert.equal(w.ix.rows.sx_stories, 1_200);
  ticks(5); // over the cap: counted again first
  ticks(5); // then 200 of the oldest a table (members with their join rows)
  assert.equal(w.ix.rows.sx_stories, 1_000);
  assert.deepEqual([w.db.sxCounts().sx_stories, w.db.sxCounts().sx_members, w.db.sxCounts().sx_joins], [1_000, 1_000, 1_000]);
  assert.equal(recomputeMembers(w.db, { apply: false }).changed, 0, "every member held keeps its reason");
  w.advance(2 * 86_400_000);
  ticks(40);
  assert.deepEqual(w.db.sxCounts(), { sx_stories: 0, sx_members: 0, sx_keys: 0, sx_joins: 0, sx_outcomes: 0 });
  assert.ok(w.ix.snapshot().trimmed > 0);
  w.ix.stop();
});

test("STORY_INDEX=off creates nothing: no sx_ table, no post_links index; the url column migration and linkGet/linkSet", () => {
  const db = new Db(":memory:");
  const names = () => db.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'sx_%' OR name IN ('post_links_to', 'post_links_url')").all().map((r) => r.name);
  assert.deepEqual(names(), []);
  assert.ok(db.db.prepare("PRAGMA table_info(post_links)").all().some((c) => c.name === "url"));
  db.linkSet({ postId: "1", kind: "article", host: "news.example", url: "news.example/a", tries: 1, at: 5 });
  db.linkSet({ postId: "2", kind: "post", toId: "1", tries: 1, at: 5 });
  assert.deepEqual([db.linkGet("1").url, db.linkGet("2").url], ["news.example/a", null]);
  db.ensureStoryIndex();
  assert.deepEqual(names().filter((n) => !/_(at|mint|rule|story|seen|last|kind|due)$/.test(n)).sort(), ["post_links_to", "post_links_url", "sx_joins", "sx_keys", "sx_members", "sx_outcomes", "sx_stories"]);
  assert.deepEqual([db.sxLinksTo("1"), db.sxLinksUrl("news.example/a")], [["2"], ["1"]]);
  // an older file: post_links without the column gets it, its rows NULL
  const dir = mkdtempSync(join(tmpdir(), "sx-"));
  try {
    const file = join(dir, "old.sqlite");
    const raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE post_links (post_id TEXT PRIMARY KEY, to_kind TEXT, to_post_id TEXT, host TEXT, tries INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID; INSERT INTO post_links VALUES ('9', 'website', NULL, 'a.example', 1, 0, 1);");
    raw.close();
    const old = new Db(file, { rebuild: false });
    assert.deepEqual([old.linkGet("9").host, old.linkGet("9").url], ["a.example", null]);
    old.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("story-sample: joins spread over the rules, candidates apart, side by side with the start coin; story-undo dry run and apply", async () => {
  assert.deepEqual(shares(100, { post: 500, quote: 3, url: 0, mint: 10, ticker: 500 }), { post: 44, quote: 3, url: 0, mint: 10, ticker: 43 });
  const dir = mkdtempSync(join(tmpdir(), "sx-"));
  try {
    const file = join(dir, "spore.sqlite");
    const db = new Db(file);
    const w = world({ db });
    w.posts.set("100", "the first post"); db.xpostSet?.({ id: "100", state: "ok", handle: "h", text: "the first post", flagged: 0, fetchedAt: 1, askedAt: 1, recheckAt: 1 });
    const a = w.launch(1, { post: "100", symbol: "FOO", name: "Hanukkah Dog" });
    for (let i = 2; i < 6; i++) w.launch(i, { post: "100" });
    w.posts.set("600", "$FOO"); w.launch(6, { post: "600" });
    w.launch(7, { post: "700", name: "Hanukkah Cat" });
    w.flush(); w.ix.stop(); db.close();
    const raw = new DatabaseSync(file, { readOnly: true });
    const rep = sample(raw, { n: 3, seed: 1, now: w.clock.t + 1 });
    raw.close();
    assert.deepEqual([rep.counts.joins.post, rep.counts.joins.ticker, rep.counts.joins.start], [4, 1, 2]);
    assert.equal(rep.joins.length, 3);
    assert.ok(rep.joins.some((j) => j.rule === "ticker"));
    const j = rep.joins.find((x) => x.rule === "post");
    assert.deepEqual([j.start.mint, j.start.ticker, j.verdict, j.launch.postId], [a, "FOO", "", "100"]);
    assert.ok(rep.candidates[1].length + rep.candidates["2+"].length >= 1);
    // undo: dry run writes nothing; --apply refused while a server answers
    const logs = [];
    const log = { log: (x) => logs.push(x), error: (x) => logs.push(`E ${x}`) };
    assert.throws(() => undoArgs(["--db", file]), /--rule, --id or --recompute/);
    assert.equal(await undoMain(["--db", file, "--rule", "post"], { log }), 0);
    assert.match(logs.join("\n"), /would undo: \{"rows":4/);
    const up = async () => ({ status: 200 });
    assert.equal(await undoMain(["--db", file, "--rule", "post", "--apply"], { log, fetchImpl: up }), 3);
    const down = async () => { const e = new Error("fetch failed"); e.cause = { code: "ECONNREFUSED" }; throw e; };
    assert.equal(await undoMain(["--db", file, "--rule", "post", "--recompute", "--apply"], { log, fetchImpl: down }), 0, logs.join("\n"));
    const db2 = new Db(file, { rebuild: false });
    assert.equal(db2.db.prepare("SELECT count(*) n FROM sx_members WHERE rule = 'post'").get().n, 0);
    db2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ticker: decided by one bounded query of LIVE stories, not the first 50 keys; more than 50 stories of a ticker after the caches are cleared", () => {
  const w = world();
  // 60 stories of ticker PEPE, written straight to the tables; only 9 and 10 are live ("t:PEPE:9" sorts after "t:PEPE:10".."t:PEPE:59")
  const ops = [];
  for (let id = 1; id <= 60; id++) {
    const live = id === 9 || id === 10;
    ops.push(["storyPut", { id, first_at: T0 - 86_400_000, last_at: live ? T0 : T0 - 86_400_000, members: 1, chapters: 0, merged_into: null, start_mint: `pepe${id}`, start_rule: "post" }]);
    ops.push(["keyPut", { key: `t:PEPE:${id}`, story_id: id, at: T0, join_id: null, mint: `pepe${id}` }]);
    ops.push(["memberPut", { mint: `pepe${id}`, story_id: id, rule: "start", at: T0, join_id: null }]);
  }
  w.db.sxPutMany(ops);
  w.ix.nextId = 100;
  w.posts.set("900", "$PEPE again");
  const a = w.launch(200, { post: "900", symbol: "NEW" });
  assert.equal(w.member(a).rule, "start", "two live PEPE stories: no join");
  const cand = w.joins("mint = ? AND kind = 'candidate'", a);
  assert.deepEqual(cand.map((r) => r.story_id).sort((x, y) => x - y), [9, 10]);
  assert.ok(w.ix.snapshot().tickerAmbiguous.stories >= 1);
  // story 10 goes quiet: only 9 (sorting last) is live and holds every PEPE coin: the join
  w.db.sxPutMany([["storyPut", { id: 10, first_at: 1, last_at: T0 - 86_400_000, members: 1, chapters: 0, merged_into: null, start_mint: "pepe10", start_rule: "post" }]]);
  w.ix.undo({ rule: "ticker" }); // clears the caches (nothing to undo)
  w.posts.set("901", "$PEPE"); const b = w.launch(201, { post: "901", symbol: "NEW2" });
  assert.deepEqual([w.member(b).rule, w.member(b).story_id], ["ticker", 9]);
  const ev = JSON.parse(w.joins("mint = ? AND kind = 'join'", b)[0].evidence);
  assert.deepEqual([ev.matchedMint, ev.keys], ["pepe9", []], "the coin holding the ticker; a ticker join registers no keys");
  w.ix.stop();
});

test("ticker: another recent launch of the ticker, or another traded coin of it, outside the story makes it ambiguous; $TICKER in a description is no link", () => {
  const traded = new Map();
  const w = world({ tickerTraded: (t) => traded.get(t) ?? [] });
  const a = w.launch(1, { post: "100", symbol: "TRUMP" });
  w.launch(2, { symbol: "TRUMP" }); // a second TRUMP launch, no post: in no story
  w.posts.set("600", "next $TRUMP");
  const b = w.launch(3, { post: "600" });
  assert.equal(w.member(b).rule, "start");
  const c1 = w.joins("mint = ? AND kind = 'candidate'", b)[0];
  assert.deepEqual([c1.story_id, JSON.parse(c1.evidence).ambiguous], [w.member(a).story_id, ["launches"]]);
  // a traded coin of the ticker outside the story (an established token)
  const c = w.launch(4, { post: "200", symbol: "BONK" });
  traded.set("BONK", ["EstablishedBonkMint"]);
  w.posts.set("610", "aped $BONK"); const d = w.launch(5, { post: "610" });
  assert.equal(w.member(d).rule, "start");
  assert.deepEqual(JSON.parse(w.joins("mint = ? AND kind = 'candidate'", d)[0].evidence).ambiguous, ["traded"]);
  traded.set("BONK", [c]);
  w.posts.set("620", "$BONK"); const e = w.launch(6, { post: "620" });
  assert.deepEqual([w.member(e).rule, w.member(e).story_id], ["ticker", w.member(c).story_id]);
  // a description naming the ticker: no link (the post text only)
  const f = w.launch(7, { post: "630", description: "the next $BONK" });
  assert.equal(w.member(f).rule, "start");
  w.ix.stop();
});

test("word + burst: burst is evidence only (signs 1, would_join 0)", () => {
  const w = world();
  const a = w.launch(1, { post: "100", name: "Hanukkah Dog", creator: "dev1" });
  const b = w.launch(2, { post: "200", name: "Hanukkah Cat", creator: "dev2" }); // same minute: the story had a join just now
  const c1 = w.joins("mint = ? AND kind = 'candidate'", b);
  assert.equal(c1.length, 1);
  assert.deepEqual([c1[0].story_id, c1[0].signs, c1[0].would_join, c1[0].rule], [w.member(a).story_id, 1, 0, "word"]);
  const ev = JSON.parse(c1[0].evidence);
  assert.deepEqual([ev.signs, ev.burst], [["word"], true]);
  w.ix.stop();
});

test("weak joins register no keys; undo cascades through via_join; keys learnt later get a 'key' row that undo removes", () => {
  const w = world();
  const a = w.launch(1, { post: "100", symbol: "FOO" });
  w.posts.set("600", "$FOO"); const t1 = w.launch(2, { post: "600" });
  assert.equal(w.member(t1).rule, "ticker");
  assert.equal(w.db.sxKey("p:600"), null, "a ticker join puts no p: key into the story");
  const sib = w.launch(3, { post: "600" }); // a sibling on that post: only its own text's ticker can join it, never the post key
  assert.equal(w.member(sib).rule, "ticker");
  // E starts a story on post 700; it folds into story 1 (its post quotes 100); G on post 700 then joins via the fold's key
  const e = w.launch(5, { post: "700" });
  w.posts.set("700", "https://t.co/q"); w.links.set("700", { state: "ok", kind: "post", toId: "100", host: null });
  w.ix.linked("700", "post", "100", null); w.drain();
  const g = w.launch(6, { post: "700" });
  const fold = w.joins("mint = ? AND rule = 'quote'", e)[0], gj = w.joins("mint = ? AND kind = 'join'", g)[0];
  assert.equal(gj.via_join, fold.id);
  assert.deepEqual([JSON.parse(gj.evidence).via_join, JSON.parse(gj.evidence).matchedMint], [fold.id, e]);
  const dry = undoJoins(w.db, { id: fold.id });
  assert.deepEqual([dry.rows, dry.cascade, dry.applied], [1, 1, false]);
  const r = w.ix.undo({ id: fold.id });
  assert.deepEqual([r.rows, r.cascade], [1, 1]);
  assert.equal(w.db.sxMember(g), null, "G joined through the undone fold's key: undone with it");
  assert.equal(w.db.sxMember(e).rule, "start");
  // A learns a website (an article) later: a 'key' row holds the u: key
  w.db.coinFilePutMany([{ ...w.db.coinFileGet(a), website: "https://news.example/a/1" }]);
  w.ix.touch(a); w.drain();
  const k = w.joins("mint = ? AND kind = 'key'", a)[0];
  assert.deepEqual(JSON.parse(k.evidence).keys, ["u:news.example/a/1"]);
  assert.equal(w.db.sxKey("u:news.example/a/1").join_id, k.id);
  w.ix.undo({ id: k.id });
  assert.equal(w.db.sxKey("u:news.example/a/1"), null);
  assert.equal(recomputeMembers(w.db, { apply: false }).changed, 0);
  w.ix.stop();
});

test("account pages and placeholder post ids never join", () => {
  const w = world();
  const a = w.launch(1, { website: "https://t.me/samegroup" }), b = w.launch(2, { website: "https://t.me/samegroup" });
  const c = w.launch(3, { website: "https://linktr.ee/dev" }), d = w.launch(4, { website: "https://linktr.ee/dev" });
  assert.deepEqual([w.member(a), w.member(b), w.member(c), w.member(d)], [null, null, null, null]);
  // a short id never read: no key, no story; a snowflake-range id: a key even unread
  w.unread.add("123"); w.unread.add("1900000000000000001");
  const e = w.launch(5, { post: "123" }), f = w.launch(6, { post: "123" });
  assert.deepEqual([w.member(e), w.member(f)], [null, null]);
  const g = w.launch(7, { post: "1900000000000000001" }), h = w.launch(8, { post: "1900000000000000001" });
  assert.deepEqual([w.member(g).rule, w.member(h).rule], ["start", "post"]);
  w.ix.stop();
});

test("times are the launch's own: a launch read late is no chapter and does not push last_at past its launch", () => {
  const w = world();
  const a = w.launch(1, { post: "100" });
  const b = w.launch(2, { post: "100", told: false }); // launched with A
  w.advance(7 * 3_600_000); // its words read 7 h later
  w.ix.onWords(w.db.coinFileGet(b)); w.drain();
  const j = w.joins("mint = ? AND kind = 'join'", b)[0];
  assert.deepEqual([j.rule, j.chapter, j.at], ["post", 0, T0]);
  assert.equal(JSON.parse(j.evidence).decided_at, T0 + 7 * 3_600_000);
  assert.equal(w.db.sxStory(w.member(a).story_id).last_at, T0);
  w.ix.stop();
});

test("triggers only queue: 50 onWords calls inside one caller slice run nothing at once", () => {
  const w = world();
  const rows = [];
  for (let i = 0; i < 50; i++) { w.launch(i, { post: String(5_000 + i), told: false }); rows.push(w.db.coinFileGet(mk(i))); }
  for (const r of rows) w.ix.onWords(r);
  for (let i = 0; i < 5; i++) w.ix.postStored(String(5_000 + i));
  assert.equal(w.ix.snapshot().touched, 0);
  assert.equal(w.ix.snapshot().pending.mints, 50);
  w.drain();
  assert.ok(w.ix.snapshot().touched >= 50 && w.ix.snapshot().touched <= 55, "each once, a post's launches again only when not pending");
  for (let i = 0; i < 50; i++) assert.equal(w.member(mk(i)).rule, "start");
  w.ix.stop();
});

test("tracked(): a launch the cache let go is found by its outcome row", () => {
  const db = new Db(":memory:");
  const w = world({ db });
  const m = w.launch(1, { told: false });
  w.flush(); w.ix.stop();
  const ix2 = new StoryIndex({ db, now: () => w.clock.t, log: quiet, defer: (fn) => fn() }).start();
  ix2.tracked(m); ix2.tracked("NoRowMint");
  ix2.stop();
  assert.equal(db.sxOutcome(m).bar, "tracked");
  assert.equal(db.sxOutcome("NoRowMint"), null);
  assert.equal(ix2.snapshot().outcomes.tracked, 1);
});
