// Story recall (lib/narr-recall.mjs, NARRATIVE_CONTINUE; docs/STORY-CONTINUE-SPEC.md stage 2): a narrative's anchor
// stems (title and about words, minus standing names, shared common words, short words and stems too many narratives
// carry), recall by the coin's own words (never the coin it is priced in), deterministic ranking, an index kept up to
// date, the replay's "as of" rows, and the one guard every filing path uses. Pure: no store, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NarrRecall, continueGuard, anchorStemsOf, coinStems, textStemsOf, isUmbrella, rowsBefore, stemUsable, RECALL_DF_MAX, RECALL_PER_COIN, CONTINUE_OLD_S, JOIN_AGE_S, copiesTitle } from "../lib/narr-recall.mjs";

const T = 1_764_500_000, H = 3_600;
const WINSTON = { id: 1803, title: "winston the viral reddit cat", about: "Winston", kind: "animal", created: T - 80 * H, seen: T - 76 * H, liveAt: null };
const LUNA = { id: 2766, title: "luna the shelter cat", about: "Luna", kind: "animal", created: T - 2 * H, seen: T - H, liveAt: null };
const ELON = { id: 40, title: "elon musk tariff remarks", about: "Elon Musk", kind: "person", created: T - 90 * H, seen: T - 80 * H, liveAt: null };
const coin = (name, symbol, description = null, o = {}) => ({ mint: `${symbol}mint`, name, symbol, description, website: null, twitter: null, post: null, parent: null, ...o });

test("anchor stems: about and title words, minus standing names, shared common words (cat, viral, coin, meme ...) and short words", () => {
  assert.deepEqual(anchorStemsOf(WINSTON).sort(), ["reddit", "winston"]);
  assert.deepEqual(anchorStemsOf(ELON), ["tariff", "remark"], "elon and musk are standing names: never an anchor");
  assert.deepEqual(anchorStemsOf({ title: "the ai coin meme on solana" }), [], "nothing but shared words");
  assert.deepEqual(anchorStemsOf({ title: "gta 6 trailer drops" }).sort(), ["drop", "gta"], "3 letters count; a digit or 2 letters never");
  assert.deepEqual(anchorStemsOf({ title: "moo deng the hippo", about: "Moo Deng" }).sort(), ["deng", "moo"]);
  for (const w of ["cat", "dog", "inu", "ai", "coin", "meme", "trump", "elon", "viral", "pump", "solana", "christmas", "ing"]) assert.equal(stemUsable(w), false, w);
  assert.equal(stemUsable("winston"), true);
});

test("coin stems: name, symbol, description, site, x and post text, camelCase parts and $tickers; never the coin it is priced in", () => {
  assert.ok(coinStems(coin("RIPWinston", "WINSTON")).has("winston"));
  assert.ok(coinStems(coin("Forever", "FRVR", "a memorial for the reddit cat")).has("reddit"));
  assert.ok(coinStems(coin("Kitty", "KIT", null, { post: { handle: "x", text: "RIP $winston, the internet's cat" } })).has("winston"));
  assert.ok(!coinStems(coin("Kitty", "KIT", null, { parent: { name: "Winston", symbol: "WIN", narrative: "winston the viral reddit cat" } })).has("winston"), "paired_with is another coin's text");
  assert.deepEqual(textStemsOf("Popping BUBBLES!"), ["pop", "bubble"]);
});

test("recall: by matched anchors, then the most recently filed or listed, then the higher id; excluded ids never; at most RECALL_PER_COIN; deterministic", () => {
  const rows = [WINSTON, LUNA, ELON, { id: 7, title: "winston churchill speech", about: "Winston Churchill", kind: "person", created: T - 300 * H, seen: T - 200 * H }, { id: 8, title: "winston reddit fame", created: T - 300 * H, seen: T - 250 * H }];
  const r = new NarrRecall().load(rows);
  const w = coin("RIP Winston", "WINSTON", "memorial for the reddit cat");
  assert.deepEqual(r.recall(w), [1803, 8, 7], "two anchors (winston, reddit) before one; ties by the later filing");
  assert.deepEqual(r.recall(w), r.recall(w), "the same coin, the same answer");
  assert.deepEqual(r.recall(w, { exclude: new Set([1803]) }), [8, 7]);
  assert.deepEqual(r.recall(w, { max: 1 }), [1803]);
  assert.equal(RECALL_PER_COIN, 3);
  assert.deepEqual(r.recall(coin("Luna", "LUNA", "our new shelter kitty")), [2766]);
  assert.deepEqual(r.recall(coin("Cat", "CAT", "the viral cat coin")), [], "shared words recall nothing");
  // a live listing moves a story up among equals
  r.live([7], T);
  assert.deepEqual(r.recall(coin("Winston", "WIN")), [7, 1803, 8], "one anchor each: #7 is the most recently listed");
});

test("the df cut: a stem more than RECALL_DF_MAX narratives carry anchors none of them; stats report the distribution", () => {
  const rows = Array.from({ length: RECALL_DF_MAX + 1 }, (_, i) => ({ id: i + 1, title: `frogbert saga part${i}`, created: T - H, seen: T - H }));
  const r = new NarrRecall().load(rows);
  assert.deepEqual(r.recall(coin("Frogbert", "FROGB")), [], "frogbert is carried by 13 narratives");
  assert.deepEqual(r.anchors(1), ["part0"], "frogbert and saga are both over the cut");
  const s = r.stats();
  assert.deepEqual([s.narratives, s.dfMax, s.overDf, s.largestDf], [13, RECALL_DF_MAX, 2, 13]);
  // one fewer and it anchors again
  const r2 = new NarrRecall().load(rows.slice(1));
  assert.equal(r2.recall(coin("Frogbert", "FROGB")).length, 3);
});

test("the index follows the writes: put (narrAdd), setKind, retitle, touch and live; a replay's rows as of a time", () => {
  const r = new NarrRecall().load([WINSTON]);
  r.put({ id: 9, title: "zorblax saga", created: T, seen: T });
  assert.deepEqual(r.recall(coin("Zorblax", "ZRB")), [9]);
  r.setKind(9, "meme_character", "Zorblax");
  r.setKind(9, "person", "Other"); // once
  assert.deepEqual([r.narr.get(9).kind, r.narr.get(9).about], ["meme_character", "Zorblax"]);
  r.retitle(9, "zorblax");
  assert.deepEqual(r.anchors(9), ["zorblax"]);
  r.touch(1803, T - 10); r.touch(1803, T - 20);
  assert.equal(r.lastAt(1803), T - 10, "never moved back");
  r.live([1803], T - 5); r.live([1803], T - 100);
  assert.equal(r.lastAt(1803), T - 5);
  const rows = [WINSTON, { id: 2724, title: "winston reddit pet memorial", created: T + 10, seen: T + 50, liveAt: T + 60 }, { ...LUNA, liveAt: T + 5, seen: T + 7 }];
  const before = rowsBefore(rows, T);
  assert.deepEqual(before.map((n) => n.id), [1803, 2766], "a story made after the time is not there");
  assert.deepEqual([before[1].liveAt, before[1].seen], [null, T], "a listing after the time is not; the last filing is capped at it");
});

test("umbrellas: a standing name in the about or the title, or a title of NEVER words only", () => {
  assert.equal(isUmbrella(ELON), true);
  assert.equal(isUmbrella({ title: "rocket launch", about: "Elon Musk" }), true);
  assert.equal(isUmbrella({ title: "viral cat" }), true);
  assert.equal(isUmbrella(WINSTON), false);
  assert.equal(isUmbrella({ title: "bitcoin to the moon" }), true, "a standing asset");
});

test("the guard: a recent story stands; an OLD one only with an anchor in the coin's text and no umbrella; a recalled id only for its own coin", () => {
  const r = new NarrRecall().load([WINSTON, LUNA, ELON]);
  const nowS = T, w = coin("RIP Winston", "WINSTON", "farewell to winston the reddit cat"), nameOnly = coin("RIP Winston", "WINSTON", "farewell"), bare = coin("Kitty", "KIT", "a sad day for cats");
  assert.equal(CONTINUE_OLD_S, 6 * H);
  assert.deepEqual(continueGuard({ id: 2766, coin: bare, recall: r, nowS }), { ok: true, why: null, old: false, recalled: false }, "a recent story: no text test");
  assert.deepEqual(continueGuard({ id: 1803, coin: w, recall: r, nowS, recalledFor: new Set([1803]), recalled: new Set([1803]) }), { ok: true, why: null, old: true, recalled: true });
  assert.deepEqual(continueGuard({ id: 1803, coin: bare, recall: r, nowS }), { ok: false, why: "no_anchor", old: true, recalled: false });
  assert.deepEqual(continueGuard({ id: 1803, coin: nameOnly, recall: r, nowS, recalledFor: new Set([1803]), recalled: new Set([1803]) }), { ok: false, why: "name_only", old: true, recalled: true }, "only the name carries the story's word: an old story needs text beyond it");
  assert.equal(continueGuard({ id: 1803, coin: w, recall: r, nowS, recalledFor: new Set(), recalled: new Set([1803]) }).why, "not_recalled", "recalled for another coin of the request");
  assert.equal(continueGuard({ id: 40, coin: coin("Musk Tariff", "MTAR", "elon tariff remarks again"), recall: r, nowS }).why, "umbrella");
  // live on the page: not old
  r.live([1803], T - 60);
  assert.equal(continueGuard({ id: 1803, coin: bare, recall: r, nowS }).ok, true);
  // a replay judges "old" at its own time
  const at = new NarrRecall({ at: T - 79 * H }).load([WINSTON]);
  assert.equal(at.isOld(1803, T + 1e6), false);
  // no index: every answer stands
  assert.equal(continueGuard({ id: 1803, coin: bare, recall: null, nowS }).ok, true);
});

test("recall ranking: a story the coin's own name carries comes first; rare shared words outrank common ones", async () => {
  const { NarrRecall } = await import("../lib/narr-recall.mjs");
  const r = new NarrRecall().load([
    { id: 1803, title: "winston the viral reddit cat", created: 1, seen: 1 },
    { id: 2564, title: "tierz creator fee holder sharing", created: 2, seen: 900 },
    { id: 2449, title: "holder fee sharing launchpad", created: 3, seen: 900 },
    { id: 2349, title: "diamond fee sharing launchpad", created: 4, seen: 900 },
  ]);
  const coin = { mint: "m1", name: "Winston", symbol: "WINSTON", description: "Launched on a launchpad with fee sharing", post: { handle: "Reddit", text: "Winston was here, and man, was he loved. Thank you for sharing his story" } };
  const ids = r.recall(coin);
  assert.equal(ids[0], 1803, "the name match leads although the fee-sharing stories match more words and were filed later");
  const plain = { mint: "m2", name: "Fees", symbol: "FEE", description: "diamond holder launchpad" };
  assert.equal(r.recall(plain)[0], 2349, "no name match: the rarer shared words decide (diamond is carried by one story)");
});

test("subject index (SUBJECT_JOIN): the first narrative of a subject is its one story; an older narrative that gets its about later does not take over; the same after a reload", () => {
  const rows = [
    { id: 10, title: "old untitled saga", about: null, kind: null, created: T - 10 * H, seen: T - 10 * H, liveAt: null, kindAt: null },
    { id: 20, title: "warren buffett tribute", about: "Warren Buffett", kind: "person", created: T - 5 * H, seen: T - H, liveAt: null, kindAt: T - 5 * H },
    { id: 30, title: "buffett playing trumpet", about: "Warren Buffett", kind: "person", created: T - 4 * H, seen: T - H, liveAt: null, kindAt: T - 4 * H },
    { id: 40, title: "buffett alone", about: "Buffett", kind: "person", created: T - 3 * H, seen: T - H, liveAt: null, kindAt: T - 3 * H },
  ];
  const r = new NarrRecall().load(rows);
  assert.equal(r.subjectStory("warren buffett"), 20);
  assert.equal(r.primaryOf(30), 20); assert.equal(r.primaryOf(20), 20); assert.equal(r.primaryOf(40), 40, "one word: no subject");
  r.setKind(10, "person", "Warren Buffett", T);
  assert.equal(r.subjectStory("warren buffett"), 20, "first come, first kept");
  assert.equal(r.primaryOf(10), 20);
  const again = new NarrRecall().load([{ ...rows[0], kind: "person", about: "Warren Buffett", kindAt: T }, ...rows.slice(1)].reverse());
  assert.equal(again.subjectStory("warren buffett"), 20, "sorted by when the about was set");
  r.retitle(30, "buffett trumpet");
  assert.equal(r.primaryOf(30), 20);
});

test("NARRATIVE_ANSWER_CHECKS aged: a live story a day old or older takes a coin only on its own words; shadow only says so", () => {
  // CEO: made 30 h ago, filed an hour ago (not OLD); a recent story stays free
  const CEO = { id: 3700, title: "jensen huang returns as nvidia ceo", about: "Jensen Huang", kind: "person", created: T - 30 * H, seen: T - H, liveAt: null };
  const r = new NarrRecall().load([CEO, LUNA]);
  const bare = coin("Leather Jacket", "JACKET", "the jacket"), own = coin("Jensen CEO", "JCEO", "jensen is back at nvidia");
  assert.equal(JOIN_AGE_S, 24 * H);
  assert.equal(r.isAged(3700, T), true);
  assert.equal(r.isAged(2766, T), false, "two hours old");
  assert.equal(r.isOld(3700, T), false);
  assert.deepEqual(continueGuard({ id: 3700, coin: bare, recall: r, nowS: T }), { ok: true, why: null, old: false, recalled: false }, "off by default");
  assert.deepEqual(continueGuard({ id: 3700, coin: bare, recall: r, nowS: T, aged: "on" }), { ok: false, why: "aged_no_words", old: false, recalled: false });
  assert.deepEqual(continueGuard({ id: 3700, coin: bare, recall: r, nowS: T, aged: "shadow" }), { ok: true, why: null, old: false, recalled: false, agedWould: true });
  assert.deepEqual(continueGuard({ id: 3700, coin: own, recall: r, nowS: T, aged: "on" }), { ok: true, why: null, old: false, recalled: false }, "the coin's own words carry the story");
  assert.equal(continueGuard({ id: 2766, coin: bare, recall: r, nowS: T, aged: "on" }).ok, true, "a story under a day old: no word test");
  // a replay judges age at its own time
  assert.equal(new NarrRecall({ at: T - 10 * H }).load([CEO]).isAged(3700, T), false);
  // an OLD story keeps its own reasons (no_anchor), aged or not
  const r2 = new NarrRecall().load([WINSTON]);
  assert.equal(continueGuard({ id: 1803, coin: bare, recall: r2, nowS: T, aged: "on" }).why, "no_anchor");
});

test("copiesTitle: a line that says every word of an offered title the coin's own words mostly lack", () => {
  const title = "nvidia reinstates jensen huang as ceo";
  const line = { subject: "Jensen Huang", happened: "Nvidia reinstates Jensen Huang as CEO" };
  const bare = coinStems(coin("Leather Jacket", "JACKET", "the jacket"));
  assert.equal(copiesTitle(line, [title], bare), title);
  assert.equal(copiesTitle(line, [title], coinStems(coin("Jensen CEO", "JCEO", "nvidia brings jensen huang back"))), null, "the coin says it itself");
  assert.equal(copiesTitle({ subject: "Jensen Huang", happened: "testifies to congress" }, [title], bare), null, "not every title word");
  assert.equal(copiesTitle(line, ["jensen huang"], bare), null, "a title of fewer than 3 words is not checked");
  assert.equal(copiesTitle(null, [title], bare), null);
  assert.equal(copiesTitle(line, [null, "", title], null), title, "junk titles skipped; no coin words");
});
