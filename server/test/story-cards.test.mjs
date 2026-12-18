// STORY_CARDS (lib/story-cards.mjs) and BORROWED_POST (lib/borrowed-post.mjs, lib/story-index.mjs #touch): the story index on
// Discover's cards, and the guard that keeps a borrowed X post out of a story. Real Db in memory, stub posts, a fake clock,
// no network. The New cards run through the group-rows world (test/helpers/group-world.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIndex, MEMBERS_MAX } from "../lib/story-index.mjs";
import { borrowedVerdict, ownSiteHost, hostsInText } from "../lib/borrowed-post.mjs";
import { StoryCards, CARD_NAMES_MAX } from "../lib/story-cards.mjs";
import { groupNew } from "../lib/new-coins.mjs";
import { storyKey, parseStoryKey } from "../lib/stories.mjs";
import { loadConfig } from "../lib/config.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { M, D, NOW, mintN, world as groupWorld } from "./helpers/group-world.mjs";

const quiet = { info() {}, warn() {}, error() {}, log() {} };
const B = "123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const mk = (i) => `Mint${B[i % 33]}${B[Math.floor(i / 33) % 33]}${B[Math.floor(i / 1089) % 33]}${"x".repeat(29)}pump`;
const T0 = 1_800_000_000_000;
const SNOW = "1900000000000000001", SNOW2 = "1900000000000000002", SNOW3 = "1900000000000000003";

/** The story index over a Db in memory (as test/story-index.test.mjs). */
function indexWorld({ cfg = {} } = {}) {
  const db = new Db(":memory:");
  db.ensureCoinFile();
  const clock = { t: T0 };
  const posts = new Map(), links = new Map(), unread = new Set(), idle = new Set();
  // lib/xposts.mjs state: an unread post is "wait" (being fetched) unless marked idle (not queued: budget spent, paused)
  const P = { look: (id) => (unread.has(id) ? null : { state: "ok", text: posts.get(id) ?? "", handle: "h" }), state: (id) => (unread.has(id) ? (idle.has(id) ? "idle" : "wait") : "ok"), linkOf: (id) => links.get(id) ?? { state: "none", kind: null, toId: null, host: null } };
  const deferred = [];
  const ix = new StoryIndex({ db, fileOf: (m) => db.coinFileGet(m), posts: P, cfg, now: () => clock.t, log: quiet, defer: (fn) => deferred.push(fn) });
  ix.start();
  const drain = () => { while (deferred.length) deferred.shift()(); };
  const launch = (i, { name, symbol = name.slice(0, 5).toUpperCase(), description = null, website = null, post = null } = {}) => {
    const mint = mk(i);
    ix.launched({ mint, creator: `creator${i}`, symbol, timestamp: Math.floor(clock.t / 1000) }, "sol");
    const row = { mint, kind: "sol", seen_at: clock.t, created_at: Math.floor(clock.t / 1000), uri: null, name, symbol, description, twitter: post ? `https://x.com/h/status/${post}` : null, website, telegram: null, image: null, post_id: post, details_at: clock.t, state: "ok", error: null, tries: 1 };
    db.coinFilePutMany([row]);
    ix.onWords(row); drain();
    clock.t += 1000;
    return mint;
  };
  const flush = () => { for (let i = 0; i < 100 && (ix.ops.length || ix.dirty.size); i++) ix.flush(); };
  const member = (m) => { flush(); return db.sxMember(m); };
  const joins = (where = "1=1", ...a) => { flush(); return db.db.prepare(`SELECT * FROM sx_joins WHERE ${where} ORDER BY id`).all(...a); };
  return { db, ix, clock, posts, links, unread, idle, launch, drain, flush, member, joins };
}

// ---------------------------------------------------------------- the guard, pure
test("borrowedVerdict: no shared word and an own separate site holds; a shared or squashed word, no site, a social site, the same site or a site the post names keeps", () => {
  const key = { name: "Snarvel", symbol: "SNARV", description: "the snail that became a marvel", website: "https://snarvel.com" };
  const text = "Snarvel is live: the snail that became a marvel https://t.co/abc";
  const tix = { name: "Tixpad", symbol: "TIX", description: "tickets on chain, fair launch", website: "https://www.tixpad.io/" };
  const v = borrowedVerdict({ coin: tix, key, postText: text });
  assert.deepEqual([v.verdict, v.site, v.keySite], ["hold", "tixpad.io", "snarvel.com"]);
  assert.equal(borrowedVerdict({ coin: { ...tix, website: null }, key, postText: text }).verdict, "keep", "no site of its own");
  for (const s of ["https://x.com/tixpad", "https://pump.fun/coin/abc", "https://t.me/tix", "https://linktr.ee/tix", "https://m.youtube.com/@tix"]) assert.equal(borrowedVerdict({ coin: { ...tix, website: s }, key, postText: text }).verdict, "keep", s);
  assert.equal(borrowedVerdict({ coin: { ...tix, website: "https://snarvel.com/tix" }, key, postText: text }).why, "same_site");
  assert.equal(borrowedVerdict({ coin: tix, key, postText: `${text} tixpad.io` }).why, "post_links_site", "a bare domain in the post text");
  assert.equal(borrowedVerdict({ coin: tix, key, postText: text, postHosts: ["tixpad.io"] }).why, "post_links_site", "the post's read link");
  assert.equal(borrowedVerdict({ coin: { ...tix, description: "the snail of tickets" }, key, postText: text }).why, "shared_word");
  assert.equal(borrowedVerdict({ coin: { name: "dogwifhat", symbol: "DWH", website: "https://dwh.xyz" }, key: { name: "WIF classic" }, postText: "dog wif hat to the moon" }).why, "squashed_word");
  assert.deepEqual([borrowedVerdict({ coin: tix, key: null, postText: text }).verdict, borrowedVerdict({ coin: tix, key, postText: null, postPending: true }).verdict, borrowedVerdict({ coin: tix, key, postText: null }).verdict, borrowedVerdict({ coin: tix, key, postText: "  " }).verdict],
    ["unknown", "unread", "unknown", "unknown"], "matched coin unknown; unread post; gone post; a post of no words");
  assert.equal(borrowedVerdict({ coin: tix, key, postText: "\u{1F49C} \u{1F49C}" }).why, "post_no_words", "an emoji alone (live: Big Floppa / Bunny)");
  assert.equal(borrowedVerdict({ coin: { name: "postquantuminternetmagicmoney", symbol: "PQIMM", website: "https://pqc.market" }, key: { name: "Post-Quantum Magic Internet" }, postText: "not just magic internet money. POST-QUANTUM magic internet money" }).why, "name_of_post_words", "a one-piece name of the post's words (live, Dec 18)");
  assert.equal(borrowedVerdict({ coin: { name: "Roger The Monkey", symbol: "ROGER", website: "https://roger.xyz" }, key: { name: "pacemaker" }, postText: "JUST IN: Florida chimpanzee becomes the first chimp to receive a lifesaving pacemaker" }).verdict, "hold");
  assert.equal(ownSiteHost("https://shop.pump.fun/x"), null, "a subdomain of a launchpad");
  // owner, Dec 18: trading terminals and explorers are no site of a coin's own
  for (const s of ["https://trade.padre.gg/trade/solana/abc", "https://axiom.trade/meme/abc", "https://photon-sol.tinyastro.io/en/lp/abc", "https://neo.bullx.io/terminal?address=abc",
    "https://gmgn.ai/sol/token/abc", "https://dexscreener.com/solana/abc", "https://birdeye.so/token/abc", "https://solscan.io/token/abc", "https://explorer.solana.com/address/abc"]) {
    assert.equal(ownSiteHost(s), null, s);
    assert.equal(borrowedVerdict({ coin: { ...tix, website: s }, key, postText: text }).verdict, "keep", s);
  }
  assert.deepEqual([...hostsInText("see https://www.Foo.io/a and bar.com/x, not e.g or 1.5")].sort(), ["bar.com", "foo.io"]);
});

// ---------------------------------------------------------------- the guard in the index
test("BORROWED_POST: Snarvel / Tixpad is held (a candidate row once, its own story); Otig / Pig / Chud Pigger still join; off joins as before", () => {
  const w = indexWorld();
  w.posts.set(SNOW, "Snarvel is live: the snail that became a marvel");
  const sn = w.launch(1, { name: "Snarvel", description: "the snail that became a marvel", website: "https://snarvel.com", post: SNOW });
  const tx = w.launch(2, { name: "Tixpad", symbol: "TIX", description: "tickets on chain, fair launch", website: "https://tixpad.io", post: SNOW });
  assert.equal(w.member(sn).rule, "start");
  assert.equal(w.member(tx).rule, "start", "held: it starts a story of its own");
  assert.notEqual(w.member(tx).story_id, w.member(sn).story_id);
  const held = w.joins("kind = 'candidate' AND mint = ?", tx);
  assert.equal(held.length, 1);
  const ev = JSON.parse(held[0].evidence);
  assert.deepEqual([held[0].rule, held[0].would_join, ev.reason, ev.matchedMint, ev.site, ev.story], ["post", 0, "borrowed_post", sn, "tixpad.io", w.member(sn).story_id]);
  w.ix.touch(tx); w.drain();
  assert.equal(w.joins("kind = 'candidate' AND mint = ?", tx).length, 1, "a re-touch writes no second row");
  w.flush(); w.ix.launches.delete(tx); w.ix.touch(tx); w.drain();
  assert.equal(w.joins("kind = 'candidate' AND mint = ?", tx).length, 1, "the launch cache let it go (or a restart): the row in sx_joins is found, none written again");
  assert.equal(w.ix.snapshot().borrowedPost.borrowedHeld, 1);
  // Otig: two coins that share no word with the post, with no site of their own (or only a social one), join
  w.posts.set(SNOW2, "Otig!! the one and only");
  const ot = w.launch(3, { name: "Otig", post: SNOW2 }), pig = w.launch(4, { name: "Pig", post: SNOW2 }), chud = w.launch(5, { name: "Chud Pigger", website: "https://x.com/chudpigger", post: SNOW2 });
  assert.deepEqual([w.member(pig).rule, w.member(chud).rule, w.member(pig).story_id, w.member(chud).story_id], ["post", "post", w.member(ot).story_id, w.member(ot).story_id]);
  // Kabomas / doge wif hat: a url join is outside the guard (it reads "post" joins only)
  const kab = w.launch(6, { name: "Kabomas", website: "https://news.example/2026/12/doge-story" });
  const doge = w.launch(7, { name: "doge wif hat", website: "https://news.example/2026/12/doge-story" });
  assert.deepEqual([w.member(doge).rule, w.member(doge).story_id], ["url", w.member(kab).story_id]);
  const s = w.ix.snapshot().borrowedPost;
  assert.deepEqual([s.mode, s.borrowedHeld], ["on", 1]);
  w.ix.stop();
  // BORROWED_POST=off: no guard
  const o = indexWorld({ cfg: { borrowedPost: "off" } });
  o.posts.set(SNOW, "Snarvel is live: the snail that became a marvel");
  const sn2 = o.launch(1, { name: "Snarvel", website: "https://snarvel.com", post: SNOW }), tx2 = o.launch(2, { name: "Tixpad", description: "tickets on chain", website: "https://tixpad.io", post: SNOW });
  assert.deepEqual([o.member(tx2).rule, o.member(tx2).story_id], ["post", o.member(sn2).story_id]);
  assert.deepEqual([o.joins("kind = 'candidate'").length, o.ix.snapshot().borrowedPost.mode], [0, "off"]);
  o.ix.stop();
});

test("BORROWED_POST: an unread post with an own site is skipped until its text is stored, then judged on the fold path (held, or joined on a shared word)", () => {
  const w = indexWorld();
  w.posts.set(SNOW3, "Snarvel is live: the snail that became a marvel");
  w.unread.add(SNOW3);
  // the first coin registers the post (its text not read: it starts the story as ever)
  const sn = w.launch(1, { name: "Snarvel", website: "https://snarvel.com", post: SNOW3 });
  const tx = w.launch(2, { name: "Tixpad", description: "tickets on chain", website: "https://tixpad.io", post: SNOW3 });
  const fan = w.launch(3, { name: "Snail Marvel Fan", website: "https://snailfan.net", post: SNOW3 });
  assert.equal(w.member(tx).rule, "start", "skipped for now: no join through a post nobody read");
  assert.equal(w.member(fan).rule, "start");
  assert.equal(w.ix.snapshot().borrowedPost.borrowedUnread, 2);
  assert.equal(w.joins("kind = 'candidate'").length, 0, "no hold row while unread");
  w.unread.delete(SNOW3);
  w.ix.postStored(SNOW3); w.drain();
  assert.equal(w.member(tx).rule, "start", "read: no shared word, an own site: held");
  assert.equal(w.joins("kind = 'candidate' AND mint = ?", tx).length, 1);
  assert.deepEqual([w.member(fan).rule, w.member(fan).story_id], ["post", w.member(sn).story_id], "read: it shares the post's words: folded into the story");
  w.ix.stop();
});

test("BORROWED_POST: a post not queued (idle: the X budget spent, reading paused) is unknown and joins as before, counted borrowedIdle; never left out for good", () => {
  const w = indexWorld();
  w.posts.set(SNOW3, "Snarvel is live: the snail that became a marvel");
  w.unread.add(SNOW3); w.idle.add(SNOW3);
  const sn = w.launch(1, { name: "Snarvel", website: "https://snarvel.com", post: SNOW3 });
  const tx = w.launch(2, { name: "Tixpad", description: "tickets on chain", website: "https://tixpad.io", post: SNOW3 });
  assert.deepEqual([w.member(tx).rule, w.member(tx).story_id], ["post", w.member(sn).story_id], "joined as before the guard");
  const b = w.ix.snapshot().borrowedPost;
  assert.deepEqual([b.borrowedUnread, b.borrowedUnknown, b.borrowedIdle, b.borrowedHeld], [0, 1, 1, 0]);
  assert.equal(w.joins("kind = 'candidate'").length, 0);
  w.ix.stop();
});

// ---------------------------------------------------------------- the reads STORY_CARDS uses
test("storyOf / membersOfStory: memory first (writes not flushed laid over the table), oldest first, at most MEMBERS_MAX, cached until a member changes", () => {
  const w = indexWorld();
  w.posts.set(SNOW, "A story");
  const a = w.launch(1, { name: "A", post: SNOW }), b = w.launch(2, { name: "B", post: SNOW });
  const s = w.ix.storyOf(a);
  assert.deepEqual([s.rule, s.members, w.ix.storyOf(b).id, w.ix.storyOf(b).rule], ["start", 2, s.id, "post"]);
  assert.equal(typeof w.ix.storyOf(b).decidedAt, "number");
  assert.equal(w.ix.storyOf(mk(99)), null);
  assert.deepEqual(w.ix.membersOfStory(s.id).map((m) => m.mint), [a, b], "before any flush");
  const c = w.launch(3, { name: "C", post: SNOW });
  assert.deepEqual(w.ix.membersOfStory(s.id).map((m) => m.mint), [a, b, c], "a new member clears the list");
  w.flush();
  assert.deepEqual(w.ix.membersOfStory(s.id, 2).map((m) => m.mint), [a, b]);
  for (let i = 10; i < 30; i++) w.launch(i, { name: `N${i}`, post: SNOW });
  assert.equal(w.ix.membersOfStory(s.id, 99).length, MEMBERS_MAX);
  assert.deepEqual(w.ix.membersOfStory(9999), []);
  w.ix.stop();
});

// ---------------------------------------------------------------- New: grouping
const row = (mint, name, extra = {}) => ({ mint, name, createdAt: 100, ...extra });
test("groupNew: the x: key joins a story's names; without storyOf the groups are exactly as before", () => {
  const rows = [row("a", "PopMew"), row("b", "POPCAT MEW"), row("c", "POPCAT $2B - MEW $1B"), row("d", "Other"), row("e", "popmew")];
  const base = groupNew(rows, () => null), same = groupNew(rows, () => null, null);
  assert.deepEqual(same, base);
  assert.deepEqual(base.map((g) => g.map((r) => r.mint)), [["a", "e"], ["b"], ["c"], ["d"]]);
  const sx = { a: 7, b: 7, c: 7 };
  assert.deepEqual(groupNew(rows, () => null, (r) => sx[r.mint] ?? null).map((g) => g.map((r) => r.mint)), [["a", "b", "c", "e"], ["d"]]);
});

const fakeIndex = (stories, { posts = new Map() } = {}) => ({
  storyOf: (m) => { const s = stories.get(m); return s ? { id: s.id, rule: s.rule, at: s.at, members: [...stories.values()].filter((x) => x.id === s.id).length, decidedAt: s.decidedAt ?? null } : null; },
  membersOfStory: (id, n = 12) => [...stories].filter(([, s]) => s.id === id).map(([mint, s]) => ({ mint, rule: s.rule, at: s.at })).sort((x, y) => x.at - y.at).slice(0, n),
  postTextOf: (m) => posts.get(m) ?? null,
});

test("StoryCards.groupNew: off and shadow give groupNew's groups (shadow counts); on merges; too wide is grouped again without x:; conflicts counted", () => {
  const rows = [row("a", "PopMew"), row("b", "POPCAT MEW"), row("c", "Kabomas"), row("d", "Other")];
  const st = new Map([["a", { id: 7, rule: "start", at: 1 }], ["b", { id: 7, rule: "post", at: 2 }], ["c", { id: 7, rule: "url", at: 3 }]]);
  const base = groupNew(rows, () => null);
  const off = new StoryCards({ mode: "off", index: fakeIndex(st), log: quiet });
  assert.deepEqual(off.groupNew(rows, () => null), base); assert.equal(off.cardStory(rows), null); assert.equal(off.snapshot().new.builds, 0);
  const sh = new StoryCards({ mode: "shadow", index: fakeIndex(st), log: quiet });
  assert.deepEqual(sh.groupNew(rows, () => null), base);
  assert.deepEqual([sh.c.cardsWouldMerge, sh.c.coinsMoved, sh.c.conflicts, sh.c.tooWide], [1, 2, 0, 0]);
  const on = new StoryCards({ mode: "on", index: fakeIndex(st), log: quiet });
  assert.deepEqual(on.groupNew(rows, () => null).map((g) => g.map((r) => r.mint)), [["a", "b", "c"], ["d"]]);
  // nine names through one story: too wide, the base groups stand
  const many = Array.from({ length: CARD_NAMES_MAX + 1 }, (_, i) => row(`m${i}`, `Name ${i}`)), st2 = new Map(many.map((r, i) => [r.mint, { id: 9, rule: "post", at: i }]));
  const w9 = new StoryCards({ mode: "on", index: fakeIndex(st2), log: quiet });
  assert.deepEqual(w9.groupNew(many, () => null), groupNew(many, () => null)); assert.equal(w9.c.tooWide, 1);
  // a name chains two stories: one card, a conflict
  const ch = [row("p", "Pig"), row("q", "Pig"), row("r", "Otig"), row("s", "Snarvel")], st3 = new Map([["p", { id: 1, rule: "post", at: 1 }], ["r", { id: 1, rule: "start", at: 0 }], ["q", { id: 2, rule: "start", at: 0 }], ["s", { id: 2, rule: "url", at: 2 }]]);
  const c3 = new StoryCards({ mode: "on", index: fakeIndex(st3), log: quiet });
  assert.deepEqual(c3.groupNew(ch, () => null), groupNew(ch, () => null), "a name never chains two stories: the groups as without x:");
  assert.deepEqual([c3.c.conflicts, c3.c.cardsWouldMerge], [1, 0]);
  // story A's two cards and story B's two cards share a name ("Pepe"): four cards stay four (Trending refuses the same union)
  const pe = [row("a1", "Pepe"), row("a2", "Alpha"), row("b1", "Pepe"), row("b2", "Beta"), row("x", "Loose")];
  const st5 = new Map([["a1", { id: 1, rule: "post", at: 1 }], ["a2", { id: 1, rule: "start", at: 0 }], ["b1", { id: 2, rule: "post", at: 1 }], ["b2", { id: 2, rule: "start", at: 0 }]]);
  const c5 = new StoryCards({ mode: "on", index: fakeIndex(st5), log: quiet });
  assert.deepEqual(c5.groupNew(pe, () => null).map((g) => g.map((r) => r.mint)), groupNew(pe, () => null).map((g) => g.map((r) => r.mint)));
  assert.equal(c5.c.conflicts, 1);
  // no index: nothing runs, health says why
  const none = new StoryCards({ mode: "on", index: null, log: quiet });
  assert.deepEqual(none.groupNew(rows, () => null), base); assert.equal(none.cardStory(rows), null);
  assert.deepEqual([none.snapshot().active, typeof none.snapshot().why], [false, "string"]);
});

test("cardStory: names, earlier coins (not on the card, not newer; one of its names not on it is shown and counted sameName), a borrowed header only without a line; shadow counts and sends nothing", () => {
  const st = new Map([["old", { id: 7, rule: "start", at: 10_000 }], ["same", { id: 7, rule: "post", at: 20_000 }], ["a", { id: 7, rule: "post", at: 90_000 }], ["b", { id: 7, rule: "url", at: 95_000 }], ["late", { id: 7, rule: "post", at: 900_000 }], ["cp", { id: 7, rule: "post", at: 30_000 }]]);
  const names = { old: { name: "dog wif hat", symbol: "DWH" }, same: { name: "doge wif hat", symbol: "DOGE" }, late: { name: "Later", symbol: "L" }, cp: { name: "Copy", symbol: "C" } };
  const posts = new Map([["old", { postId: "1", text: "the doge story" }]]);
  const mkSC = (mode) => new StoryCards({ mode, index: fakeIndex(st, { posts }), nameOf: (m) => names[m] ?? null, log: quiet });
  const coins = [row("a", "doge wif hat", { createdAt: 100 }), row("b", "Kabomas", { createdAt: 99 })];
  const on = mkSC("on");
  on.groupNew(coins, () => null);
  const s = on.cardStory(coins, { copies: [{ mint: "cp" }], hasLine: false });
  assert.deepEqual([s.id, s.names, s.n], [7, ["doge wif hat", "Kabomas"], 2]);
  assert.deepEqual(s.earlier.map((e) => e.mint), ["old", "same"], "a copy on the card and a newer coin are left out; a coin of the card's name not on it is shown, never dropped unseen");
  assert.deepEqual(s.earlier[0], { mint: "old", name: "dog wif hat", ticker: "DWH", rule: "start", at: 10_000 });
  assert.deepEqual([s.earlierN, s.moreInStory, s.header], [2, undefined, { mint: "old", postId: "1", text: "the doge story" }]);
  assert.equal(on.cardStory(coins, { hasLine: true }).header, undefined);
  const nr = on.cardStory(coins, { copies: [{ mint: "cp" }], nameRows: true });
  assert.deepEqual([nr.earlier.map((e) => e.mint), on.c.sameNameRows], [["old"], 1], "GROUP_ROWS on: the coin of the card's name is the name's row in Show all");
  on.endBuild();
  assert.deepEqual([on.c.cardsWithEarlier, on.c.earlierCoins, on.c.headerBorrowed, on.c.cards, on.c.sameName], [3, 6, 1, 3, 2], "the second ask was not told of the copy");
  assert.equal(on.cardStory(coins), null, "after the build: nothing");
  const sh = mkSC("shadow");
  sh.groupNew(coins, () => null);
  assert.equal(sh.cardStory(coins, { hasLine: false }), null);
  assert.deepEqual([sh.c.cardsWithEarlier, sh.c.earlierCoins, sh.c.headerBorrowed], [1, 3, 1], "earlier counted on the groups on would make (no copies known there), the header card by card");
  assert.equal(on.cardStory([row("zz", "Nobody")]), null);
});

test("cardStory: a big story: earlierN counts only the earlier coins read; the members past the 12 read, less the card's own, are moreInStory (none when the last read is already newer)", () => {
  // 30 members: 20 old ones (at 1..20 s), then the card's own 3 coins past the first 12 read (at 21..23 s), then 7 newer
  const st = new Map(), names = {};
  for (let i = 0; i < 20; i++) { st.set(`o${i}`, { id: 4, rule: "post", at: (i + 1) * 1000 }); names[`o${i}`] = { name: `Old ${i}`, symbol: `O${i}` }; }
  const coins = [0, 1, 2].map((i) => row(`c${i}`, `Card ${i}`, { createdAt: 21 + i }));
  coins.forEach((r, i) => st.set(r.mint, { id: 4, rule: "post", at: (21 + i) * 1000 }));
  for (let i = 0; i < 7; i++) st.set(`n${i}`, { id: 4, rule: "post", at: (100 + i) * 1000 });
  const sc = new StoryCards({ mode: "on", index: fakeIndex(st), nameOf: (m) => names[m] ?? null, log: quiet });
  sc.groupNew(coins, () => null);
  const s = sc.cardStory(coins);
  assert.deepEqual([s.earlier.length, s.earlierN, s.moreInStory], [12, 12, 30 - 12 - 3], "never +18: the card's own 3 are not counted");
  assert.equal(sc.c.moreInStory, 15);
  // the 12th read member is newer than the card's newest coin: nothing past it is earlier or counted
  const st2 = new Map([["e", { id: 6, rule: "start", at: 1000 }]]);
  for (let i = 0; i < 20; i++) st2.set(`l${i}`, { id: 6, rule: "post", at: (500 + i) * 1000 });
  const one = [row("e2", "Lead", { createdAt: 50 })]; st2.set("e2", { id: 6, rule: "post", at: 50_000 });
  const sc2 = new StoryCards({ mode: "on", index: fakeIndex(st2), log: quiet });
  sc2.groupNew(one, () => null);
  const s2 = sc2.cardStory(one);
  assert.deepEqual([s2.earlierN, s2.moreInStory], [1, undefined]);
});

test("lag: builds a listed coin went without its story after its join was decided (0 when the index is read at once)", () => {
  const st = new Map(), clock = { t: 1_000 };
  const sc = new StoryCards({ mode: "shadow", index: fakeIndex(st), now: () => clock.t, log: quiet });
  const rows = [row("a", "A")];
  sc.groupNew(rows, () => null); clock.t += 5_000;
  st.set("a", { id: 1, rule: "post", at: 0, decidedAt: clock.t - 1_000 });
  sc.groupNew(rows, () => null);
  assert.deepEqual([sc.lag.samples[0].builds, sc.lag.samples[0].ms, sc.lag.maxBuilds], [0, 1_000, 0]);
  const st2 = new Map([["b", { id: 2, rule: "post", at: 0, decidedAt: 500 }]]), sc2 = new StoryCards({ mode: "shadow", index: fakeIndex(new Map()), now: () => clock.t, log: quiet });
  sc2.groupNew([row("b", "B")], () => null); sc2.groupNew([row("b", "B")], () => null); sc2.index = fakeIndex(st2); sc2.groupNew([row("b", "B")], () => null);
  assert.deepEqual([sc2.lag.maxBuilds, sc2.lag.over1], [2, 1], "listed twice after the join without it");
});

// ---------------------------------------------------------------- New: the whole build (group-rows world)
async function popWorld(mode) {
  const w = groupWorld();
  const a = w.put(1, "PopMew", { age: 4 * M, cap: 9000, v: 9000, t3: 10, b: 40 }), b = w.put(2, "POPCAT MEW", { age: 6 * M, cap: 8000, v: 8000, t3: 10, b: 30 });
  const c = w.put(3, "POPCAT $2B - MEW $1B", { age: 8 * M, cap: 7000, v: 7000, t3: 10, b: 20 }), o = w.put(4, "Elsewhere", { age: 5 * M, cap: 7000 });
  const same = w.put(5, "PopMew", { age: 2 * D, cap: 9000, v: 900, t3: 10, b: 5 }); // an older coin of the name: the name path's
  const early = mintN(77); // a coin the index saw that the model does not follow
  const t = (s) => (NOW - s) * 1000;
  const st = new Map([[early, { id: 7, rule: "start", at: t(3 * D) }], [same, { id: 7, rule: "post", at: t(2 * D) }], [a, { id: 7, rule: "post", at: t(4 * M) }], [b, { id: 7, rule: "quote", at: t(6 * M) }], [c, { id: 7, rule: "url", at: t(8 * M) }]]);
  if (mode) w.nc.storyCards = new StoryCards({ mode, index: fakeIndex(st), nameOf: (m) => (m === early ? { name: "dog wif hat", symbol: "DWH" } : w.model.nameOf(m)), log: quiet });
  return { w, a, b, c, o, same, early };
}
const strip = (body) => JSON.stringify(body);

test("New: off and shadow send the body byte for byte as without STORY_CARDS; on, the PopMew cards are one with Also and Earlier, and the earlier coin is a story row of Show all", async () => {
  const none = await popWorld(null), off = await popWorld("off"), sh = await popWorld("shadow"), on = await popWorld("on");
  const [b0, b1, b2, b3] = [await none.w.body(1), await off.w.body(1), await sh.w.body(1), await on.w.body(1)];
  assert.equal(strip(b1), strip(b0), "off");
  assert.equal(strip(b2), strip(b0), "shadow");
  assert.equal(b0.cards.filter((x) => /pop/i.test(x.coins[0].name)).length, 3, "three PopMew cards without it");
  const sc = sh.w.nc.storyCards.snapshot();
  assert.deepEqual([sc.mode, sc.new.cardsWouldMerge, sc.new.coinsMoved, sc.new.cardsWithEarlier, sc.new.earlierCoins], ["shadow", 1, 2, 1, 1], "the older PopMew is the name's (GROUP_ROWS on)");
  assert.ok(sc.new.maxBuildMs >= 0 && sc.new.maxBuildMs < 50);
  const pop = b3.cards.filter((x) => x.coins.some((r) => /pop/i.test(r.name)));
  assert.equal(pop.length, 1, "one card");
  const card = pop[0];
  assert.deepEqual(card.coins.map((r) => r.mint).sort(), [on.a, on.b, on.c].sort());
  assert.deepEqual([card.story.id, card.story.n, card.story.earlierN, card.story.earlier.map((e) => [e.mint, e.name, e.rule])], [7, 3, 1, [[on.early, "dog wif hat", "start"]]]);
  assert.ok(!card.story.earlier.some((e) => e.mint === on.same), "the older PopMew is the name path's");
  assert.equal(b3.cards.find((x) => x.coins[0].mint === on.o).story, undefined, "a card of no story has none");
  assert.equal(card.group.storyN, 1);
  const opened = await on.w.g.open(card.key);
  assert.equal(opened.story.length, card.group.storyN, "the foot's count is the rows Show all draws");
  assert.deepEqual(opened.story.map((r) => [r.mint, r.tag, r.story.rule, r.name, r.mcapUsd]), [[on.early, "story", "start", "dog wif hat", null]]);
  assert.ok(!opened.rows.some((r) => r.mint === on.early) && !opened.story.some((r) => r.mint === on.same), "a mint shows once: the older PopMew is the name's, never a story row");
  for (const x of [none, off, sh, on]) await x.w.close();
});

// ---------------------------------------------------------------- Trending
const card = (key, coins, extra = {}) => ({ kind: "post", key, post: null, family: null, buyers5m: coins.reduce((s, r) => s + (r.buyers5m ?? 0), 0), coinsN: coins.length, coins, ...extra });
const trow = (mint, name, b = 1) => ({ mint, name, symbol: name.slice(0, 4), buyers5m: b, createdAt: 1000, why: { how: "post", ref: "h" } });

test("Trending: a story's cards and loose coins on one card (the first card keeps its key and header; moved coins say why); shadow counts only; too wide and chains are not made", () => {
  const mkG = () => {
    const cards = [card("100", [trow("a", "EARTH", 5)], { keys: ["100"] }), card("n:3", [trow("b", "MARSCOIN", 3)], { kind: "narrative", newN: 1, olderN: 0 }), card("200", [trow("z", "Other", 9)])];
    const loose = [trow("c", "Earthling", 1), trow("d", "Solo", 1)];
    return { cards, loose, all: cards, looseAll: loose };
  };
  const st = new Map([["a", { id: 5, rule: "start", at: 1 }], ["b", { id: 5, rule: "quote", at: 2 }], ["c", { id: 5, rule: "post", at: 3 }]]);
  const sh = new StoryCards({ mode: "shadow", index: fakeIndex(st), log: quiet }), g1 = mkG(), before = JSON.stringify(g1);
  sh.trendingPass(g1, { nowS: 2000 });
  assert.equal(JSON.stringify(g1), before, "shadow: unchanged");
  assert.deepEqual([sh.t.cardsWouldMerge, sh.t.coinsMoved, sh.t.newCards, sh.t.conflicts, sh.t.tooWide], [1, 2, 0, 0, 0]);
  const on = new StoryCards({ mode: "on", index: fakeIndex(st), log: quiet }), g2 = mkG();
  on.trendingPass(g2, { nowS: 2000 });
  assert.equal(g2.cards, g2.all, "in place");
  assert.deepEqual(g2.cards.map((c) => c.key), ["100", "200"]);
  const m = g2.cards[0];
  assert.deepEqual(m.coins.map((r) => [r.mint, r.why.how, r.why.ref, r.why.story]), [["a", "post", "h", undefined], ["b", "post", "h", "quote"], ["c", "post", "h", "post"]], "a moved coin keeps its own why; the story's rule beside it");
  assert.deepEqual([m.buyers5m, m.coinsN, m.keys, m.storyX], [9, 3, ["100", "n:3"], { id: 5, coinsN: 2 }]);
  assert.deepEqual(g2.loose.map((r) => r.mint), ["d"]); assert.equal(g2.loose, g2.looseAll);
  // two loose coins of one story with no card: a card x:<id>
  const g3 = { cards: [], loose: [trow("p", "Pig", 2), trow("q", "Otig", 3)] };
  new StoryCards({ mode: "on", index: fakeIndex(new Map([["p", { id: 8, rule: "post", at: 1 }], ["q", { id: 8, rule: "start", at: 0 }]])), log: quiet }).trendingPass(g3, { nowS: 2000 });
  assert.deepEqual([g3.cards.length, g3.cards[0].key, g3.cards[0].narrative.title, g3.cards[0].coins.length, g3.loose.length], [1, "x:8", "Otig", 2, 0]);
  // a coin with no why of its own: the story's
  const g6 = { cards: [card("100", [trow("a", "EARTH", 5)])], loose: [{ ...trow("c", "Earthling", 1), why: null }] };
  new StoryCards({ mode: "on", index: fakeIndex(st), log: quiet }).trendingPass(g6, { nowS: 2000 });
  assert.deepEqual(g6.cards[0].coins[1].why, { how: "story", ref: "post" });
  // a card already holding two stories: counted, nothing chained through it
  const st4 = new Map([["a", { id: 1, rule: "start", at: 1 }], ["b", { id: 2, rule: "start", at: 1 }], ["c", { id: 1, rule: "post", at: 2 }], ["d", { id: 2, rule: "post", at: 2 }]]);
  const g4 = { cards: [card("100", [trow("a", "A"), trow("b", "B")])], loose: [trow("c", "C"), trow("d", "D")] }, sc4 = new StoryCards({ mode: "on", index: fakeIndex(st4), log: quiet });
  sc4.trendingPass(g4, { nowS: 2000 });
  assert.deepEqual([g4.cards[0].coins.length, g4.loose.length, sc4.t.conflicts], [2, 2, 1], "one component, counted once");
  const g7 = { cards: [card("100", [trow("a", "A"), trow("b", "B")])], loose: [] }, sc7 = new StoryCards({ mode: "on", index: fakeIndex(st4), log: quiet });
  sc7.trendingPass(g7, { nowS: 2000 });
  assert.equal(sc7.t.conflicts, 1, "a lone card of two stories: one");
  assert.deepEqual([storyKey("x", 8), parseStoryKey("x:8")], ["x:8", null]);
});

test("config: STORY_CARDS off and BORROWED_POST on by default; anything else refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-sc-"));
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    const c = loadConfig(base, { here: dir });
    assert.deepEqual([c.storyCards.mode, c.storyIndex.borrowedPost], ["off", "on"]);
    const d = loadConfig({ ...base, STORY_CARDS: "shadow", BORROWED_POST: "off" }, { here: dir });
    assert.deepEqual([d.storyCards.mode, d.storyIndex.borrowedPost], ["shadow", "off"]);
    assert.throws(() => loadConfig({ ...base, STORY_CARDS: "yes" }, { here: dir }), /STORY_CARDS/);
    assert.throws(() => loadConfig({ ...base, BORROWED_POST: "shadow" }, { here: dir }), /BORROWED_POST/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("scripts/story-borrowed: dry run lists the past post joins the guard would hold (Snarvel / Tixpad) and keeps Otig / Pig, opens the file read-only, writes nothing; --apply refused while a server answers", async () => {
  const { main, parseArgs, reader, replayJoins, estimateNew } = await import("../scripts/story-borrowed.mjs");
  assert.throws(() => parseArgs([]), /--db/);
  assert.deepEqual(parseArgs(["--db", "x"]), { db: "x", hours: 24, list: 30, api: "http://127.0.0.1:8793", apply: false });
  const dir = mkdtempSync(join(tmpdir(), "spore-sb-")), file = join(dir, "s.sqlite");
  try {
    const db = new Db(file);
    db.ensureCoinFile(); db.ensureStoryIndex();
    const now = Date.now(), r = db.db;
    const coin = r.prepare("INSERT INTO coin_file (mint, name, symbol, description, website, post_id) VALUES (?, ?, ?, ?, ?, ?)");
    coin.run(mk(1), "Tixpad", "TIX", "", "https://tixpad.io", SNOW); coin.run(mk(2), "Snarvel", "SNARV", "", "https://snarvel.xyz", SNOW);
    coin.run(mk(3), "Otig", "OTIG", "", null, SNOW2); coin.run(mk(4), "Chud Pigger", "CHUD", "", "https://x.com/chudpigger", SNOW2);
    r.prepare("INSERT INTO x_posts (id, state, text, fetched_at, asked_at, recheck_at) VALUES (?, 'ok', ?, 0, 0, 0)").run(SNOW, "We just shipped the new ticket app, check it out");
    r.prepare("INSERT INTO x_posts (id, state, text, fetched_at, asked_at, recheck_at) VALUES (?, 'ok', ?, 0, 0, 0)").run(SNOW2, "Otig!! the one and only");
    r.prepare("INSERT INTO sx_stories (id, first_at, last_at, members, start_mint, start_rule) VALUES (1, ?, ?, 2, ?, 'start'), (2, ?, ?, 2, ?, 'start')").run(now - 7200_000, now, mk(1), now - 7200_000, now, mk(3));
    const mem = r.prepare("INSERT INTO sx_members (mint, story_id, rule, at, join_id) VALUES (?, ?, ?, ?, ?)");
    mem.run(mk(1), 1, "start", now - 7200_000, null); mem.run(mk(2), 1, "post", now - 3600_000, 1);
    mem.run(mk(3), 2, "start", now - 7200_000, null); mem.run(mk(4), 2, "post", now - 3600_000, 2);
    const join = r.prepare("INSERT INTO sx_joins (id, story_id, mint, rule, evidence, at, kind) VALUES (?, ?, ?, 'post', ?, ?, 'join')");
    join.run(1, 1, mk(2), JSON.stringify({ ids: [SNOW], matchedMint: mk(1) }), now - 3600_000);
    join.run(2, 2, mk(4), JSON.stringify({ ids: [SNOW2], matchedMint: mk(3) }), now - 3600_000);
    db.close();
    const raw = new (await import("node:sqlite")).DatabaseSync(file, { readOnly: true });
    const R = reader(raw), a = replayJoins(R, now - 86_400_000);
    assert.deepEqual([a.joins, a.hold, a.keep, a.holds.map((h) => h.name)], [2, 1, 1, ["Snarvel"]]);
    const e = estimateNew(R, { cards: [{ key: "k1", coins: [{ mint: mk(4), name: "Chud Pigger", symbol: "CHUD", createdAt: Math.floor(now / 1000) }] }, { key: "k2", coins: [{ mint: mk(2), name: "Snarvel", symbol: "SNARV", createdAt: Math.floor(now / 1000) }] }] });
    assert.equal(e.cardsWithEarlier, 2);
    assert.equal(e.viaBorrowed, 1, "Snarvel's card would change through the borrowed join: the bar before on is 0 (undo first)");
    raw.close();
    const out = [], log = { log: (s) => out.push(s), error: (s) => out.push(`E ${s}`) };
    assert.equal(await main(["--db", file, "--no-api"], { log }), 0);
    assert.ok(out.some((s) => s.includes("would hold 1")) && out.some((s) => s.startsWith("dry run")));
    const check = new Db(file, { rebuild: false });
    assert.equal(check.db.prepare("SELECT count(*) n FROM sx_joins WHERE undone_at IS NOT NULL").get().n, 0, "the dry run wrote nothing");
    check.close();
    out.length = 0;
    assert.equal(await main(["--db", file, "--no-api", "--apply"], { log, fetchImpl: async () => ({ status: 200 }) }), 3);
    assert.ok(out.some((s) => s.includes("stop it first")));
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows: a handle closes late */ } }
});
