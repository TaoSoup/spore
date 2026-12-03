// Stories (lib/stories.mjs): the bot-dust floor (paper cap, tiny buys), which card a coin goes to (its post, its waking
// family, loose; a family whose post may be shown joins that post's card), the fold of same-ticker same-image copies
// (lead by liquidity), the card totals, order and caps. Plain rows and look-ups: no index, no sqlite, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupStories, dustWhy, foldCopies, copyKey, totals, DUST_MAX, NEW_S, HEAD_OLD_S, UNREAD_POST_MIN } from "../lib/stories.mjs";
import { PAPER_RATIO, TINY_USD } from "../lib/rowshared.mjs";
import { BurstBook, burstStems, nameWords, textStems } from "../lib/burst-links.mjs";
import { WordBursts } from "../lib/word-bursts.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";
import { burstHeader } from "../lib/coin-lines.mjs";

const NOW_MS = 1_770_000_000_000;
/** A snowflake id made at unix s `s`. */
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
/** A coin row with healthy numbers: $50K cap on $5K of liquidity, 10 buyers and $200 over the timeframe. */
const row = (mint, o = {}) => ({
  mint, name: `${mint} coin`, symbol: mint, image: `img-${mint}`, createdAt: 1000, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10,
  tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o,
});
const under = (p) => ({ mint: p, symbol: p, image: `img-${p}` });
const group = (rows, { links = {}, posts = {}, wakes = [], wideOf } = {}) => groupStories({
  rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, wakes: new Map(wakes.map((w) => [w.mint, w])), nowMs: NOW_MS,
  ...(wideOf ? { wideOf } : null),
});
const mints = (rows) => rows.map((r) => r.mint);

test("the dust floor: a cap over 100x its real liquidity is paper, under $5 of volume per buyer is tiny; unknown numbers are not dust", () => {
  assert.deepEqual([PAPER_RATIO, TINY_USD], [100, 5]);
  assert.equal(dustWhy(row("a")), null);
  assert.equal(dustWhy(row("a", { mcapUsd: 500_000.01, liqUsd: 5_000 })), "paper");
  assert.equal(dustWhy(row("a", { mcapUsd: 500_000, liqUsd: 5_000 })), null, "exactly 100x is not over it");
  assert.equal(dustWhy(row("a", { mcapUsd: 9e9, liqUsd: 0 })), null, "no liquidity read is no verdict");
  assert.equal(dustWhy(row("a", { mcapUsd: 9e9, liqUsd: null })), null);
  assert.equal(dustWhy(row("a", { mcapUsd: null, liqUsd: 1 })), null);
  const tf = (volUsd, buyers) => row("a", { tf: { volUsd, buyers } });
  assert.equal(dustWhy(tf(49.99, 10)), "tiny");
  assert.equal(dustWhy(tf(50, 10)), null, "exactly $5 a buyer is not under it");
  assert.equal(dustWhy(tf(0, 0)), null, "no buyer: nothing to divide by");
  assert.equal(dustWhy(row("a", { mcapUsd: 1e9, liqUsd: 1, tf: { volUsd: 1, buyers: 9 } })), "paper", "paper is named first");
});

test("dust rows leave the cards and the loose list, come back apart with a reason, and are all counted", () => {
  const rows = [row("a"), row("p", { mcapUsd: 1e9, liqUsd: 10 }), row("t", { tf: { volUsd: 3, buyers: 4 } }), row("b")];
  // the paper coin links a post that may be shown: it still gets no card
  const g = group(rows, { links: { p: "9" }, posts: { 9: { handle: "who", text: "hi" } } });
  assert.deepEqual([g.cards, mints(g.loose), g.dust.map((r) => [r.mint, r.reason]), g.hidden.dust], [[], ["a", "b"], [["p", "paper"], ["t", "tiny"]], 2]);
  assert.equal(g.dust[0].symbol, "p", "a dust row is the coin row plus its reason");
  assert.equal(rows[1].reason, undefined, "the rows handed in are not changed");
  const many = group(Array.from({ length: DUST_MAX + 5 }, (_, i) => row(`d${i}`, { tf: { volUsd: 1, buyers: 1 } })));
  assert.deepEqual([many.dust.length, many.hidden.dust, many.loose.length], [DUST_MAX, DUST_MAX + 5, 0]);
});

test("a post card: coins that link a post whose handle and text are stored, across parents; its time read from the id", () => {
  const X = idAt(1_769_999_000, 7);
  const rows = [row("a", { parent: under("P1"), buyers5m: 30 }), row("b", { parent: under("P2"), buyers5m: 12 }), row("c"), row("d", { buyers5m: 1 })];
  const g = group(rows, { links: { a: X, b: X, d: X, c: "5" }, posts: { [X]: { handle: "poster", text: "the news" } } });
  assert.equal(g.cards.length, 1);
  const [card] = g.cards;
  assert.deepEqual({ ...card, coins: mints(card.coins) }, {
    kind: "post", key: X, post: { id: X, handle: "poster", text: "the news", at: 1_769_999_000, url: `https://x.com/i/status/${X}` }, family: null,
    buyers5m: 43, coinsN: 3, coins: ["a", "b", "d"],
  });
  assert.deepEqual(mints(g.loose), ["c"], "c links a post nothing is stored of: no story found");
  assert.equal(card.coins[0].tf.buyers, 10, "a card's coins are the coin rows");
  // an id from before snowflakes carries no time
  assert.equal(group([row("a")], { links: { a: "12345" }, posts: { 12345: { handle: "old", text: "" } } }).cards[0].post.at, null);
});

test("a post that may not be shown makes no card: nothing stored, no handle, no text, or the look-up fails", () => {
  const rows = [row("a"), row("b")];
  for (const p of [null, undefined, { handle: null, text: "x" }, { handle: "", text: "x" }, { handle: "h", text: null }]) {
    const g = group(rows, { links: { a: "7", b: "7" }, posts: { 7: p } });
    assert.deepEqual([g.cards.length, mints(g.loose)], [0, ["a", "b"]], JSON.stringify(p));
  }
  const g = groupStories({ rows, postIdOf: () => "7", postOf: () => { throw new Error("store down"); }, nowMs: NOW_MS });
  assert.deepEqual([g.cards.length, g.loose.length], [0, 2]);
  // a post of media only has an empty text and a handle: it is shown
  assert.equal(group(rows, { links: { a: "7" }, posts: { 7: { handle: "h", text: "" } } }).cards[0].post.text, "");
  // the look-up is asked once per post
  let asked = 0;
  groupStories({ rows: [row("a"), row("b"), row("c")], postIdOf: () => "7", postOf: () => { asked++; return { handle: "h", text: "t" }; }, nowMs: NOW_MS });
  assert.equal(asked, 1);
});

// Changed with the linking step: before it, c (family P1, linking post 7) was split off into a card of its own; one
// family's coins are one story, so c now joins the family's card, which is led by the post (post > family).
test("a family card: coins under a waking family with no post of their own; a family coin that links a post joins the family under that post", () => {
  const wake = { mint: "P1", symbol: "PONE", image: "img-P1", startedAt: 1_769_999_400, postId: null };
  const rows = [row("a", { parent: under("P1"), buyers5m: 40 }), row("b", { parent: under("P1"), buyers5m: 20 }), row("c", { parent: under("P1"), buyers5m: 5 }), row("d", { parent: under("P2") }), row("root")];
  const g0 = group(rows.filter((r) => r.mint !== "c"), { wakes: [wake] });
  assert.deepEqual(g0.cards.map((c) => [c.kind, c.key, c.buyers5m, c.coinsN, mints(c.coins), c.post, "keys" in c]), [["family", "P1", 60, 2, ["a", "b"], null, false]]);
  assert.deepEqual(g0.cards[0].family, { mint: "P1", symbol: "PONE", image: "img-P1", startedAt: 1_769_999_400 });
  const g = group(rows, { links: { c: "7" }, posts: { 7: { handle: "h", text: "t" } }, wakes: [wake] });
  assert.deepEqual(g.cards.map((c) => [c.kind, c.key, c.buyers5m, c.coinsN, mints(c.coins), c.keys]), [["post", "7", 65, 3, ["a", "b", "c"], ["7", "P1"]]]);
  assert.deepEqual(g.cards[0].parts, [{ kind: "post", key: "7", title: "h", coinsN: 1, buyers5m: 5 }, { kind: "family", key: "P1", title: "PONE", coinsN: 3, buyers5m: 65 }]);
  assert.deepEqual([g.cards[0].post.id, g.cards[0].family.mint], ["7", "P1"]);
  assert.deepEqual(mints(g.loose), ["d", "root"], "a family that is not waking, and a coin with no parent");
  // every coin is in one place only
  const all = [...g.cards.flatMap((c) => mints(c.coins)), ...mints(g.loose)];
  assert.deepEqual([all.length, new Set(all).size], [5, 5]);
  // the parent coin of a waking family joins its family's card; alone (none of its coins listed) it stays loose
  const withRoot = group([row("P1", { buyers5m: 30 }), ...rows.slice(0, 2)], { wakes: [wake] });
  assert.deepEqual(withRoot.cards.map((c) => [c.kind, c.key, mints(c.coins)]), [["family", "P1", ["P1", "a", "b"]]]);
  const alone = group([row("P1"), row("q")], { wakes: [wake] });
  assert.deepEqual([alone.cards.length, mints(alone.loose)], [0, ["P1", "q"]]);
});

// Changed with the linking step: y (family P1, linking post 8) joined its family's card, post 8 one of its stories. Changed
// again with the identities (lib/stories.mjs 3b): a family is a weaker link and y has a post of its own, so y is post 8's card.
test("merge: a waking family joins its chosen post's card only through a coin that links that post itself", () => {
  const wake = { mint: "P1", symbol: "PONE", image: "img-P1", startedAt: 500, postId: "7" };
  const rows = [row("a", { parent: under("P1"), buyers5m: 40 }), row("b", { parent: under("P1"), buyers5m: 20 }), row("x", { parent: under("P9"), buyers5m: 9 }), row("y", { parent: under("P1"), buyers5m: 3 })];
  const links = { a: "7", x: "7", y: "8" };
  const posts = { 7: { handle: "h", text: "t" }, 8: { handle: "other", text: "t8" } };
  const g = group(rows, { links, posts, wakes: [wake] });
  // b links nothing: it comes with its family (a links the family's post 7, so the family sides with post 7); x is under
  // another parent; y links another post: a story of its own. The family keeps its own key (the series files b there).
  assert.deepEqual(g.cards.map((c) => [c.kind, c.key, c.buyers5m, c.coinsN, mints(c.coins), c.family?.mint ?? null, c.post?.handle ?? null, c.keys]), [
    ["post", "7", 69, 3, ["a", "b", "x"], "P1", "h", ["7", "P1"]],
    ["post", "8", 3, 1, ["y"], "P1", "other", undefined],
  ]);
  assert.deepEqual(g.stats.bridges, { cut: 1, held: 0 });
  // a family whose coins link no post, the parent coin on the page too: the family's own card; its chosen post (one none
  // of these coins links) neither labels nor heads it
  const solo = group([row("a", { parent: under("P1"), buyers5m: 4 }), row("b", { parent: under("P1"), buyers5m: 2 }), row("P1", { buyers5m: 40 })], { posts, wakes: [wake] });
  assert.deepEqual(solo.cards.map((c) => [c.kind, c.key, mints(c.coins), c.family?.mint, c.post ?? null, "keys" in c, "parts" in c]), [["family", "P1", ["a", "b", "P1"], "P1", null, false, false]]);
  // the family's post is not stored (or flagged): the coins linking it stay with the family, under y's post (post > family)
  const g2 = group(rows, { links, posts: { 8: posts[8] }, wakes: [wake] });
  assert.deepEqual(g2.cards.map((c) => [c.kind, c.key, mints(c.coins), c.post?.id ?? null, c.family?.mint ?? null, c.keys]), [["post", "8", ["a", "b", "y"], "8", "P1", ["8", "P1"]]]);
  assert.deepEqual(mints(g2.loose), ["x"]);
  // two families showing the same post, no coin linking it: the post glues nothing, each family is its own card
  const g3 = group([row("a", { parent: under("P1"), buyers5m: 5 }), row("b", { parent: under("P2"), buyers5m: 6 })], { posts, wakes: [wake, { mint: "P2", symbol: "PTWO", image: null, startedAt: 600, postId: "7" }] });
  assert.deepEqual(g3.cards.map((c) => [c.key, mints(c.coins), c.post?.id ?? null]), [["P2", ["b"], null], ["P1", ["a"], null]]);
  // the same, a coin of each family linking post 7: one card under post 7, carrying both families' keys
  const g4 = group([row("a", { parent: under("P1"), buyers5m: 5 }), row("a2", { parent: under("P1"), buyers5m: 1 }), row("b", { parent: under("P2"), buyers5m: 6 }), row("b2", { parent: under("P2"), buyers5m: 1 })], { links: { a: "7", b: "7" }, posts, wakes: [wake, { mint: "P2", symbol: "PTWO", image: null, startedAt: 600, postId: "7" }] });
  assert.deepEqual(g4.cards.map((c) => [c.key, mints(c.coins).sort(), [...(c.keys ?? [])].sort(), c.family?.mint]), [["7", ["a", "a2", "b", "b2"], ["7", "P1", "P2"], "P2"]]);
});

test("wide parents: a pair coin with thousands of children (WBTC, USDC) glues no story", () => {
  const W = "WBTC1", wake = { mint: W, symbol: "WBTC", image: null, startedAt: 500, postId: "7" };
  const posts = { 7: { handle: "Polymarket", text: "trump coins" } };
  const rows = [row("lmeow", { parent: under(W), buyers5m: 9 }), row("prawns", { parent: under(W), buyers5m: 8 }), row("trump1", { parent: under(W), buyers5m: 7 }), row("shoebill", { parent: under(W), buyers5m: 6 })];
  const links = { trump1: "7" };
  // as before the fix: one family card glues the four coins under the family's chosen post
  const narrow = group(rows, { links, posts, wakes: [wake] });
  assert.deepEqual(narrow.cards.map((c) => [c.key, mints(c.coins).length]), [["7", 4]]);
  // wide: nothing glues; the coin that links the post keeps that post's card, alone, and names no family
  const g = group(rows, { links, posts, wakes: [wake], wideOf: (m) => m === W });
  assert.deepEqual(g.cards.map((c) => [c.key, mints(c.coins), c.family]), [["7", ["trump1"], null]]);
  assert.deepEqual(mints(g.loose).sort(), ["lmeow", "prawns", "shoebill"]);
  // a throwing wideOf reads as narrow (never breaks a build)
  assert.equal(group(rows, { links, posts, wakes: [wake], wideOf: () => { throw new Error("x"); } }).cards.length, 1);
});

test("copies: same ticker (any case) and same image fold into the row with the most liquidity; the others are listed, never ranked as real", () => {
  const rows = [
    row("a1", { symbol: "DOG", image: "i", liqUsd: 100, buyers5m: 9, createdAt: 10 }),
    row("z", { symbol: "CAT" }),
    row("a2", { symbol: " dog ", image: "i", liqUsd: 900, buyers5m: 4, createdAt: 30 }),
    row("a3", { symbol: "Dog", image: "i", liqUsd: null, buyers5m: 2, createdAt: null, firstSeenAt: 77 }),
    row("a4", { symbol: "DOG", image: "other", liqUsd: 5_000 }),
    row("n1", { symbol: "NOPIC", image: null }), row("n2", { symbol: "NOPIC", image: null }),
  ];
  const out = foldCopies(rows);
  assert.deepEqual(mints(out), ["a2", "z", "a4", "n1", "n2"], "the lead stands where the best-ranked of them stood; another image, or no image, does not fold");
  assert.deepEqual(out[0].copies, [{ mint: "a1", createdAt: 10, firstSeenAt: null, liqUsd: 100, buyers5m: 9, buyers: 10 }, { mint: "a3", createdAt: null, firstSeenAt: 77, liqUsd: null, buyers5m: 2, buyers: 10 }]);
  // a copy also carries its buyers over the timeframe of the read (its tf.buyers), so the page can add up any timeframe
  assert.deepEqual(foldCopies([row("c1", { symbol: "Q", image: "i", liqUsd: 9, tf: { buyers: 31 } }), row("c2", { symbol: "Q", image: "i", liqUsd: 1, tf: { buyers: 4 } }), row("c3", { symbol: "Q", image: "i", liqUsd: 0, tf: undefined })])[0].copies.map((c) => [c.mint, c.buyers]), [["c2", 4], ["c3", 0]]);
  assert.deepEqual([out[0].symbol, out[0].liqUsd, "copies" in out[1], rows[2].copies], [" dog ", 900, false, undefined]);
  assert.deepEqual(Object.keys(out[0]).filter((k) => /real|orig|official/i.test(k)), []);
  assert.deepEqual(totals(out), { buyers5m: 9 + 4 + 2 + 10 * 4, coinsN: 7 });
  assert.deepEqual([copyKey({ symbol: "A", image: "i" }), copyKey({ symbol: "", image: "i" }), copyKey({ symbol: "A", image: null }), copyKey({})], ["a\ni", null, null, null]);
  // equal liquidity: more 5-minute buyers leads, then the mint
  const tie = foldCopies([row("m2", { symbol: "T", image: "i", buyers5m: 3 }), row("m1", { symbol: "T", image: "i", buyers5m: 3 }), row("m3", { symbol: "T", image: "i", buyers5m: 8 })]);
  assert.deepEqual([tie[0].mint, mints(tie[0].copies)], ["m3", ["m1", "m2"]]);
});

test("copies fold inside a card and inside the loose list; a loose or dust copy of a card's coin joins that card under it; a card's numbers count its copies", () => {
  const dog = (m, o) => row(m, { symbol: "DOG", image: "i", ...o });
  const rows = [dog("a", { liqUsd: 500, buyers5m: 7 }), dog("b", { liqUsd: 600, buyers5m: 2 }), dog("c", { liqUsd: 700, buyers5m: 1 }), dog("d", { liqUsd: 800, buyers5m: 1 })];
  const g = group(rows, { links: { a: "7", b: "7" }, posts: { 7: { handle: "h", text: "t" } } });
  // the card's coin b keeps leading (it is the story's coin); the loose copies c and d (folded under d) join it, deepest first
  assert.deepEqual([g.cards[0].coins.length, g.cards[0].coins[0].mint, mints(g.cards[0].coins[0].copies), g.cards[0].buyers5m, g.cards[0].coinsN], [1, "b", ["d", "c", "a"], 11, 4]);
  assert.deepEqual(g.loose, []);
  // without a card the loose copies stay one loose row
  const solo = group(rows.slice(2));
  assert.deepEqual([solo.cards, solo.loose.length, solo.loose[0].mint, mints(solo.loose[0].copies)], [[], 1, "d", ["c"]]);
  // a dust copy (a $1e9 cap on $10 of liquidity) joins the card marked with its reason; other dust stays dust. It is
  // shown only: its 40 bot-dust buyers and the coin itself count in neither the card's buyers5m nor its coinsN
  const dusty = group([...rows.slice(0, 2), dog("p", { mcapUsd: 1e9, liqUsd: 10, buyers5m: 40 }), row("q", { mcapUsd: 1e9, liqUsd: 10 })], { links: { a: "7", b: "7" }, posts: { 7: { handle: "h", text: "t" } } });
  assert.deepEqual(dusty.cards[0].coins[0].copies.map((c) => [c.mint, c.dust ?? null]), [["a", null], ["p", "paper"]]);
  assert.deepEqual([mints(dusty.dust), dusty.hidden.dust, dusty.cards[0].coinsN, dusty.cards[0].buyers5m], [["q"], 1, 2, 9]);
  assert.deepEqual(totals([{ buyers5m: 1, copies: [{ mint: "x", buyers5m: 5 }, { mint: "y", buyers5m: 50, dust: "tiny" }] }]), { buyers5m: 6, coinsN: 2 });
});

test("cards: most 5-minute buyers first, then most coins, then the key; every card and every loose row is listed", () => {
  const posts = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(100 + i), { handle: `h${i}`, text: "t" }]));
  const rows = [row("a", { buyers5m: 5 }), row("b1", { buyers5m: 3 }), row("b2", { buyers5m: 2 }), row("c", { buyers5m: 5 }), row("d", { buyers5m: 50 })];
  const g = group(rows, { links: { a: "102", b1: "101", b2: "101", c: "100", d: "103" }, posts });
  assert.deepEqual(g.cards.map((c) => c.key), ["103", "101", "100", "102"], "50; then 5 buyers over 2 coins; then 5 over 1 coin, by key");
  const many = group(Array.from({ length: 25 }, (_, i) => row(`m${i}`, { buyers5m: 100 - i })), { links: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`m${i}`, String(100 + i)])), posts });
  assert.deepEqual([many.cards.length, many.hidden.cards, many.cards[0].key, many.cards[24].key], [25, 0, "100", "124"]);
  const loose = group(Array.from({ length: 34 }, (_, i) => row(`l${i}`)));
  assert.deepEqual([loose.loose.length, loose.loose[0].mint, loose.hidden], [34, "l0", { dust: 0, cards: 0, loose: 0 }]);
  const folded = group([row("x1", { symbol: "X", image: "i" }), row("x2", { symbol: "x", image: "i" }), ...Array.from({ length: 31 }, (_, i) => row(`l${i}`))]);
  assert.deepEqual([folded.loose.length, folded.loose[0].copies.length, folded.hidden.loose], [32, 1, 0]);
  assert.deepEqual(groupStories(), { cards: [], loose: [], dust: [], themes: [], hidden: { dust: 0, cards: 0, loose: 0 }, stats: { byName: 0, released: 0, noWhy: 0 } });
});

// ---------------------------------------------------------------- narrative tags (lib/narrtags.mjs gives the tags; the grouping is pure)
const NOW_S = NOW_MS / 1000;
const AI = { id: 7, title: "ai bubble popping", theme: "ai" }, DOG = { id: 9, title: "dog in a hat", theme: "animals" }, CAT = { id: 4, title: "office cat", theme: "animals" };
const tagsOf = (map) => (r) => map[r.mint] ?? null;

test("without tags the result is what it was: no narrative field anywhere, themes empty", () => {
  const rows = [row("a", { parent: under("P") }), row("b"), row("c"), row("d", { mcapUsd: 600_000 })];
  const opts = { links: { b: idAt(1_769_999_000) }, posts: { [idAt(1_769_999_000)]: { handle: "h", text: "t" } }, wakes: [{ mint: "P", symbol: "P", image: "i", startedAt: 5, postId: null }] };
  const g = group(rows, opts);
  assert.deepEqual(g.themes, []);
  assert.deepEqual(g.cards.map((c) => [c.kind, Object.keys(c)]), [["post", ["kind", "key", "post", "family", "buyers5m", "coinsN", "coins"]], ["family", ["kind", "key", "post", "family", "buyers5m", "coinsN", "coins"]]].sort((x, y) => (x[0] === g.cards[0].kind ? -1 : 1)));
  assert.ok(!JSON.stringify(g).includes("narrative") && !JSON.stringify(g).includes("isNew"));
  assert.equal(g.loose[0], rows[2], "an untagged row is listed as it came");
  // a tagger that knows none of the coins changes one thing: post and family cards say `narrative: null`
  const off = groupStories({ rows, postIdOf: (r) => opts.links[r.mint] ?? null, postOf: (id) => opts.posts[id] ?? null, wakes: new Map(opts.wakes.map((w) => [w.mint, w])), nowMs: NOW_MS, tagOf: () => null });
  assert.deepEqual(off.cards.map((c) => c.narrative), [null, null]);
  assert.deepEqual({ ...off, cards: off.cards.map(({ narrative, ...c }) => c) }, g);
});

test("narrative cards: two or more coins of one narrative, new and older counted, the rows marked; one coin alone stays where it was", () => {
  const rows = [
    row("a", { buyers5m: 30, createdAt: NOW_S - 60 }),
    row("b", { buyers5m: 5, createdAt: NOW_S - NEW_S }),      // exactly an hour old: older
    row("c", { buyers5m: 8, createdAt: null, firstSeenAt: NOW_S - 30 }), // no creation time: older
    row("d", { buyers5m: 2 }),                                  // the only dog coin: loose
    row("e"),
  ];
  const g = groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI, c: AI, d: DOG }), newCoins1hOf: (id) => (id === 7 ? 12 : 0) });
  assert.equal(g.cards.length, 1);
  const [card] = g.cards;
  assert.deepEqual(Object.keys(card), ["kind", "key", "narrative", "post", "family", "buyers5m", "coinsN", "newN", "olderN", "coins"]);
  assert.deepEqual([card.kind, card.key, card.narrative, card.post, card.family, card.buyers5m, card.coinsN, card.newN, card.olderN],
    ["narrative", "n:7", { id: 7, title: "ai bubble popping", theme: "ai", newCoins1h: 12 }, null, null, 43, 3, 1, 2]);
  assert.deepEqual(card.coins.map((r) => [r.mint, r.isNew, r.narrative]), [["a", true, AI], ["b", false, AI], ["c", false, AI]]);
  assert.deepEqual(g.loose.map((r) => [r.mint, r.narrative, "isNew" in r]), [["d", DOG, false], ["e", undefined, false]]);
  assert.ok(!("narrative" in g.loose[1]), "an untagged row gets no narrative field");
  assert.deepEqual(g.themes, [{ theme: "ai", cards: 1 }]);
  assert.equal(rows[0].narrative, undefined, "the rows handed in are not changed");
});

test("narrative cards: copies count once, so two copies of one coin make no card; dust rows never count but keep their tag", () => {
  const twin = { symbol: "TWIN", image: "same" };
  const copies = [row("a", { ...twin, liqUsd: 9_000 }), row("b", { ...twin, liqUsd: 1_000 })];
  let g = groupStories({ rows: copies, nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI }) });
  assert.deepEqual([g.cards.length, g.loose.map((r) => [r.mint, r.narrative.id, r.copies.map((c) => c.mint)]), g.themes], [0, [["a", 7, ["b"]]], []]);
  // a third, different coin makes it two: the card counts all three coins, the copy folded under its lead
  g = groupStories({ rows: [...copies, row("c", { buyers5m: 4 })], nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI, c: AI }) });
  assert.deepEqual([g.cards[0].coinsN, g.cards[0].buyers5m, g.cards[0].coins.map((r) => [r.mint, (r.copies ?? []).map((c) => c.mint)]), g.cards[0].olderN], [3, 24, [["a", ["b"]], ["c", []]], 3]);
  // dust: a paper cap is out before the count
  g = groupStories({ rows: [row("a"), row("p", { mcapUsd: 600_000 })], nowMs: NOW_MS, tagOf: tagsOf({ a: AI, p: AI }) });
  assert.deepEqual([g.cards.length, mints(g.loose), g.dust.map((r) => [r.mint, r.reason, r.narrative])], [0, ["a"], [["p", "paper", AI]]]);
});

// Changed with the linking step: c links the same post as a and b and used to be left alone on a post card beside their
// narrative card; it now shares their card. f1 is a lone bridge from the AI narrative into family P (the guard): it
// stays with its family, which it used to leave.
test("narrative cards: a narrative and the post its coins link are one card; a lone tagged coin of a family stays with the family", () => {
  const X = idAt(1_769_999_000), Y = idAt(1_769_999_500);
  const posts = { [X]: { handle: "poster", text: "big news" }, [Y]: { handle: "other", text: "second" } };
  const wakes = new Map([["P", { mint: "P", symbol: "P", image: "i", startedAt: 5, postId: null }]]);
  const rows = [
    row("a", { buyers5m: 3 }), row("b", { buyers5m: 9 }),    // link X, tagged AI
    row("c", { buyers5m: 20 }),                              // links X, tagged CAT alone
    row("f1", { parent: under("P"), buyers5m: 7 }),          // family P, tagged AI, links Y
    row("f2", { parent: under("P") }), row("f3", { parent: under("P") }), // family P: DOG and untagged
    row("z"),
  ];
  const links = { a: X, b: X, c: X, f1: Y };
  const g = groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, wakes, nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI, f1: AI, c: CAT, f2: DOG }) });
  assert.deepEqual(g.cards.map((c) => [c.kind, c.key, c.coins.map((r) => r.mint), c.narrative?.id ?? null, c.keys]), [
    ["narrative", "n:7", ["a", "b", "c"], 7, ["n:7", X]], // 32 buyers: the narrative leads (narrative > post)
    ["post", Y, ["f1", "f2", "f3"], null, [Y, "P"]],      // 27 buyers: f1's own post leads its family (post > family)
  ]);
  const card = g.cards[0];
  // the post shown is the one linked by its most-bought coin that links a usable one: c (20 buyers) links X
  assert.deepEqual([card.buyers5m, card.post, card.family], [32, { id: X, handle: "poster", text: "big news", at: 1_769_999_000, url: `https://x.com/i/status/${X}` }, null]);
  assert.deepEqual(card.coins.map((r) => [r.mint, r.narrative?.id ?? null, r.isNew]), [["a", 7, false], ["b", 7, false], ["c", 4, false]], "each row keeps its own tag");
  assert.deepEqual([g.cards[1].family.mint, g.cards[1].coins[0].narrative, mints(g.loose)], ["P", AI, ["z"]]);
  // without a usable post on any coin the narrative card has none, and the family keeps its own card
  const bare = groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: () => null, wakes, nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI }) });
  assert.equal(bare.cards.find((c) => c.kind === "narrative").post, null);
  assert.deepEqual(bare.cards.map((c) => [c.kind, c.key, "keys" in c]), [["family", "P", false], ["narrative", "n:7", false]]);
});

test("narrative cards sort with the others; themes count every narrative card; a broken tag look-up tags nothing", () => {
  const rows = [], tags = {};
  for (let i = 0; i < 22; i++) {
    for (const s of ["x", "y"]) { const m = `${s}${String(i).padStart(2, "0")}`; rows.push(row(m, { buyers5m: 100 - i })); tags[m] = { id: i + 1, title: `story ${i}`, theme: i % 3 === 0 ? "ai" : i % 3 === 1 ? "animals" : "politics" }; }
  }
  const g = groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags) });
  assert.deepEqual([g.cards.length, g.hidden.cards, g.cards[0].key, g.cards[0].buyers5m, g.cards[21].key], [22, 0, "n:1", 200, "n:22"]);
  assert.deepEqual(g.themes, [{ theme: "ai", cards: 8 }, { theme: "animals", cards: 7 }, { theme: "politics", cards: 7 }]);
  const broken = groupStories({ rows: rows.slice(0, 4), nowMs: NOW_MS, tagOf: () => { throw new Error("store down"); } });
  assert.deepEqual([broken.cards.length, broken.loose.length, broken.themes], [0, 4, []]);
  const odd = groupStories({ rows: rows.slice(0, 2), nowMs: NOW_MS, tagOf: () => ({ id: "7", title: 5 }) });
  assert.deepEqual([odd.cards.length, "narrative" in odd.loose[0]], [0, false], "a tag that is not { id, title, theme } is no tag");
});

test("subject blocks (rule 2c): narratives of one story subject fold into one card keyed t:..., even one-coin narratives; quiet subjects and lone narratives stay as they were", async () => {
  const { subjectMatcher } = await import("../lib/subjects.mjs");
  const J1 = { id: 925, title: "jensen the white leather jacket", theme: "tech" }, J2 = { id: 1021, title: "nvidia reinstates jensen huang ceo", theme: "tech" };
  const J3 = { id: 513, title: "nvidia ceo gooner exposed", theme: "tech" }, NV = { id: 1037, title: "2006 nvidia frog mascot", theme: "tech" }, NV2 = { id: 1028, title: "ninja nvidia office dog", theme: "tech" };
  const G1 = { id: 23, title: "gta 6", theme: "games" };
  const subjectOf = subjectMatcher({ subjects: [
    { key: "t:huang-jensen", title: "Jensen Huang", anchors: ["jensen", "huang"], include: [513] },
    { key: "t:nvidia", title: "Nvidia", anchors: ["nvidia"], quiet: true },
    { key: "t:gta", title: "GTA 6", anchors: ["gta"] },
  ] });
  assert.deepEqual(subjectOf(J2), { key: "t:huang-jensen", title: "Jensen Huang", quiet: false }, "a story row beats a quiet row");
  assert.deepEqual(subjectOf(J3)?.key, "t:huang-jensen", "an include needs none of the words");
  assert.deepEqual(subjectOf(NV), { key: "t:nvidia", title: "Nvidia", quiet: true });
  assert.equal(subjectOf({ id: 1, title: "xiaohuang friends" }), null);
  const rows = [
    row("a", { buyers5m: 30 }), row("b", { buyers5m: 10 }), row("c", { buyers5m: 6 }), row("d", { buyers5m: 2 }),
    row("n1", { buyers5m: 9 }), row("n2", { buyers5m: 4 }), row("n3", { buyers5m: 3 }), row("g1", { buyers5m: 5 }), row("g2", { buyers5m: 1 }),
  ];
  const tags = { a: J1, b: J1, c: J2, d: J3, n1: NV, n2: NV, n3: NV2, g1: G1, g2: G1 };
  const g = groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags), newCoins1hOf: (id) => ({ 925: 4, 1021: 2 })[id] ?? 0, subjectOf });
  const j = g.cards.find((c) => c.key === "t:huang-jensen");
  assert.ok(j, "one Jensen block");
  assert.deepEqual([j.kind, j.narrative, j.buyers5m, j.coinsN], ["narrative", { id: 925, title: "Jensen Huang", theme: "tech", newCoins1h: 6 }, 48, 4]);
  assert.deepEqual(j.subject.angles.map((x) => [x.id, x.buyers5m, x.coinsN]), [[925, 40, 2], [1021, 6, 1], [513, 2, 1]], "one-coin narratives join the block");
  assert.deepEqual(j.coins.map((r) => [r.mint, r.narrative.id]), [["a", 925], ["b", 925], ["c", 1021], ["d", 513]]);
  assert.ok(g.cards.some((c) => c.key === "n:1037") && !g.cards.some((c) => c.key === "t:nvidia"), "a quiet subject: its narratives keep their own cards");
  assert.ok(g.loose.some((r) => r.mint === "n3"), "and a one-coin quiet narrative stays loose");
  assert.ok(g.cards.some((c) => c.key === "n:23") && !g.cards.some((c) => c.key === "t:gta"), "a subject reached by one narrative: the narrative card, as before");
  assert.ok(!g.cards.some((c) => c.key === "n:925" || c.key === "n:1021"), "no Jensen narrative card beside the block");
  // SUBJECT_UPDATES: the card knows every narrative of its subject (not sent), and with subjectUpdates its latest update's post is asked with them
  assert.deepEqual([...j.subject.nids].sort((x, y) => x - y), [513, 925, 1021]);
  assert.ok(!JSON.stringify(j).includes("nids"), "never sent");
  const asked = [];
  groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags), subjectOf, updatePostOf: (x) => { asked.push(x); return null; } });
  assert.ok(!asked.some(Array.isArray), "off: a subject card asks nothing");
  groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags), subjectOf, subjectUpdates: true, updatePostOf: (x) => { asked.push(x); return null; } });
  assert.deepEqual(asked.filter(Array.isArray).map((x) => [...x].sort((p, q) => p - q)), [[513, 925, 1021]]);
  const off = groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags) });
  assert.deepEqual(groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags), subjectOf: () => { throw new Error("x"); } }), off, "a failing subjectOf changes nothing");
});

test("by name (rule 2d): an untagged loose coin named by exactly one narrative card's title joins it, marked byName; a tagged coin, two fits or no tagging keep it loose", () => {
  const JS = { id: 31, title: "jensen spy affair", theme: "tech" }, CT = { id: 32, title: "turkey pardon", theme: "news" }, OT = { id: 33, title: "other thing", theme: "news" };
  const rows = [
    row("j1", { name: "Jensen Spy", symbol: "JSPY", buyers5m: 50 }), row("j2", { name: "Jensen Affair", symbol: "JAFF", buyers5m: 40 }),
    row("t1", { name: "Free Turkey", symbol: "TURK", buyers5m: 30 }), row("t2", { name: "Turkey Pardon", symbol: "PARDON", buyers5m: 20 }),
    row("new", { name: "Jensen Spy Wife", symbol: "WIFE", buyers5m: 15, createdAt: Math.floor(NOW_MS / 1000) - 60 }), // untagged, named by the Jensen story
    row("both", { name: "Jensen Turkey", symbol: "JT", buyers5m: 12 }), // names both stories: stays loose
    row("tagd", { name: "Jensen Spy", symbol: "JS2", buyers5m: 11 }), // tagged with another narrative: its tag wins
    row("plain", { name: "Moon Dog", symbol: "MDOG", buyers5m: 9 }),
  ];
  const tags = { j1: JS, j2: JS, t1: CT, t2: CT, tagd: OT };
  const g = groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags) });
  const js = g.cards.find((c) => c.key === "n:31");
  assert.deepEqual(js.coins.map((c) => [c.mint, c.byName === true]), [["j1", false], ["j2", false], ["new", true]]);
  // each card coin says why it is there; the guest by name counts in no part of the story
  assert.deepEqual(js.coins.map((c) => c.why), [{ how: "narrative", ref: "jensen spy affair" }, { how: "narrative", ref: "jensen spy affair" }, { how: "name", ref: "jensen spy affair" }]);
  assert.deepEqual(g.stats, { byName: 1, released: 0, noWhy: 0 });
  assert.deepEqual([js.coinsN, js.buyers5m, js.newN], [3, 105, 1]);
  assert.equal(js.coins[2].narrative.id, 31);
  assert.deepEqual(g.loose.map((r) => r.mint).sort(), ["both", "plain", "tagd"]);
  const off = groupStories({ rows, nowMs: NOW_MS });
  assert.equal(off.cards.length, 0, "no tagging: no narrative cards, nothing placed by name");
  const none = groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags), answeredOf: (r) => r.mint === "new" });
  assert.ok(none.loose.some((r) => r.mint === "new"), "a coin the tagger answered 'none' for stays loose");
  // a by-name coin with the same ticker and image as a card coin folds under it as a copy
  const cp = groupStories({ rows: [...rows, row("j1b", { name: "Jensen Spy", symbol: "JSPY", image: "img-j1", buyers5m: 1 })].map((r) => (r.mint === "j1" ? { ...r, image: "img-j1" } : r)), nowMs: NOW_MS, tagOf: tagsOf(tags) });
  const jc = cp.cards.find((c) => c.key === "n:31");
  assert.deepEqual(jc.coins.map((c) => [c.mint, (c.copies ?? []).map((x) => x.mint)]), [["j1", ["j1b"]], ["j2", []], ["new", []]]);
});

test("narrative cards: a post that is only a link or a picture never leads the card; the next post with words does, else none", () => {
  const rows = [row("a", { buyers5m: 30 }), row("b", { buyers5m: 20 }), row("c", { buyers5m: 5 })];
  const posts = { 1: { handle: "empty", text: "https://t.co/XuCyuPCzYc pic.twitter.com/IGobK4KxZN" }, 2: { handle: "said", text: "Merry Dogemas, tag a business https://t.co/x" } };
  const card = (links) => groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI, c: AI }) }).cards[0];
  const p = card({ a: "1", c: "2" }).post;
  assert.deepEqual([p.id, p.handle], ["2", "said"], "the most-bought coin's post has no words: the next one that has words");
  assert.equal(card({ a: "1", b: "1" }).post, null, "only wordless posts: the card has no post (its counted line says more)");
  posts[3] = { handle: "quoter", text: "https://t.co/Ab12", quotes: true };
  assert.equal(card({ a: "3", c: "2" }).post.id, "3", "a wordless post that quotes a post with words may lead (the card gets the quoted line)");
});

// ---------------------------------------------------------------- the linking step (one card per connected story)
const MINT = (c) => c.repeat(44);
test("linking: the Enu case — a narrative, its coins' waking family and the family's parent coin are one card led by the narrative", () => {
  const ENU = MINT("E"), GOLD = MINT("G"), ENUN = { id: 501, title: "enu", theme: "memes" };
  const wake = { mint: ENU, symbol: "enu", image: "img-enu", startedAt: 1_769_990_000, postId: null };
  const rows = [
    row("AENU", { parent: under(ENU), buyers5m: 30 }),
    row(ENU, { symbol: "enu", buyers5m: 25 }),
    row("Denu", { parent: under(GOLD), buyers5m: 12 }),   // its own parent is not waking
    row(GOLD, { symbol: "Goldenu", parent: under(ENU), buyers5m: 9 }),
    row("Enuf", { parent: under(ENU), buyers5m: 4 }),
    row("other", { buyers5m: 50 }),
  ];
  const g = groupStories({ rows, nowMs: NOW_MS, wakes: new Map([[ENU, wake]]), tagOf: tagsOf({ AENU: ENUN, [ENU]: ENUN, Denu: ENUN }) });
  assert.equal(g.cards.length, 1, "one card, not a narrative card beside a family card");
  const [c] = g.cards;
  assert.deepEqual([c.kind, c.key, c.keys, mints(c.coins), c.coinsN, c.buyers5m, c.family], ["narrative", "n:501", ["n:501", ENU], ["AENU", ENU, "Denu", GOLD, "Enuf"], 5, 80, { mint: ENU, symbol: "enu", image: "img-enu", startedAt: 1_769_990_000 }]);
  assert.deepEqual(c.parts, [{ kind: "narrative", key: "n:501", title: "enu", coinsN: 3, buyers5m: 67 }, { kind: "family", key: ENU, title: "enu", coinsN: 4, buyers5m: 68 }]);
  assert.deepEqual([c.narrative.id, c.newN, c.olderN, c.coins.every((r) => "isNew" in r)], [501, 0, 5, true]);
  assert.deepEqual(mints(g.loose), ["other"], "a coin with no label stays loose");
});

test("linking: the Zerocoin case — a post card and the narrative its tagged coin belongs to are one card", () => {
  const P = idAt(1_769_999_000), ZRC = { id: 77, title: "zerocoin", theme: "crypto" };
  const rows = [row("ZERO", { buyers5m: 40 }), row("ZRC1", { buyers5m: 20 }), row("ZRC2", { buyers5m: 8 }), row("ZRC3", { buyers5m: 6 })];
  const links = { ZERO: P, ZRC1: P };
  const posts = { [P]: { handle: "chamath", text: "https://t.co/abc" } }; // a link-only post
  const g = groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: NOW_MS, tagOf: tagsOf({ ZRC1: ZRC, ZRC2: ZRC, ZRC3: ZRC }) });
  assert.equal(g.cards.length, 1);
  const [c] = g.cards;
  assert.deepEqual([c.kind, c.key, c.keys, mints(c.coins), c.coinsN, c.buyers5m], ["narrative", "n:77", ["n:77", P], ["ZERO", "ZRC1", "ZRC2", "ZRC3"], 4, 74]);
  assert.equal(c.post, null, "a link-only post never leads a grouped card (as before)");
  // without the tags it is the post card it was, with no keys or parts
  const off = groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: NOW_MS });
  assert.deepEqual(off.cards.map((x) => [x.kind, x.key, mints(x.coins), "keys" in x, "parts" in x]), [["post", P, ["ZERO", "ZRC1"], false, false]]);
});

test("linking: the chaining guard — one tagged coin does not glue two stories together; two do, and a small side joins", () => {
  const X = idAt(1_769_999_000), N = { id: 12, title: "frog", theme: "animals" };
  const posts = { [X]: { handle: "poster", text: "news" } };
  const run = (rows, links, tags) => groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: NOW_MS, tagOf: tagsOf(tags) });
  const rows = [row("p1", { buyers5m: 30 }), row("p2", { buyers5m: 20 }), row("p3", { buyers5m: 10 }), row("n1", { buyers5m: 9 }), row("n2", { buyers5m: 8 })];
  // p3 is the only frog coin of post X's three: a lone bridge between a 2-coin post story and a 2-coin frog story
  let g = run(rows, { p1: X, p2: X, p3: X }, { p3: N, n1: N, n2: N });
  assert.deepEqual(g.cards.map((c) => [c.kind, c.key, mints(c.coins), c.keys ?? null]), [["post", X, ["p1", "p2", "p3"], null], ["narrative", "n:12", ["n1", "n2"], null]]);
  assert.deepEqual(g.cards[0].coins[2].narrative, N, "the bridge coin keeps its tag on its row");
  // two frog coins in the post story: not a lone bridge, one card
  g = run(rows, { p1: X, p2: X, p3: X }, { p2: N, p3: N, n1: N, n2: N });
  assert.deepEqual(g.cards.map((c) => [c.kind, c.key, mints(c.coins), c.keys]), [["narrative", "n:12", ["p1", "p2", "p3", "n1", "n2"], ["n:12", X]]]);
  // the post story is only one other coin: it joins the frog story
  g = run(rows.filter((r) => r.mint !== "p2"), { p1: X, p3: X }, { p3: N, n1: N, n2: N });
  assert.deepEqual(g.cards.map((c) => [c.key, mints(c.coins)]), [["n:12", ["p1", "p3", "n1", "n2"]]]);
  // the frog story has only one coin outside: it joins the post story
  g = run(rows.filter((r) => r.mint !== "n2"), { p1: X, p2: X, p3: X }, { p3: N, n1: N });
  assert.deepEqual(g.cards.map((c) => [c.key, mints(c.coins)]), [["n:12", ["p1", "p2", "p3", "n1"]]]);
  // a copy of the bridge coin is still one coin: the bridge is cut
  const twin = { symbol: "TW", image: "tw" };
  g = run([...rows, row("p3b", { ...twin, buyers5m: 1 })].map((r) => (r.mint === "p3" ? { ...r, ...twin } : r)), { p1: X, p2: X, p3: X, p3b: X }, { p3: N, p3b: N, n1: N, n2: N });
  assert.deepEqual(g.cards.map((c) => [c.key, mints(c.coins)]), [[X, ["p1", "p2", "p3"]], ["n:12", ["n1", "n2"]]]);
  // a narrative cut from two big stories with one coin left over has no card: that coin is loose
  const Y = idAt(1_769_999_100);
  posts[Y] = { handle: "y", text: "y" };
  const two = [...rows.slice(0, 3), row("q1"), row("q2"), row("q3"), row("lone", { buyers5m: 1 })];
  g = run(two, { p1: X, p2: X, p3: X, q1: Y, q2: Y, q3: Y }, { p3: N, q3: N, lone: N });
  assert.deepEqual([g.cards.map((c) => [c.key, mints(c.coins), c.keys ?? null]), mints(g.loose)], [[[X, ["p1", "p2", "p3"], null], [Y, ["q1", "q2", "q3"], null]], ["lone"]]);
  // a 2-coin narrative whose coins sit in two big post stories joins neither: two post cards, the frog label dropped
  g = run(two.filter((r) => r.mint !== "lone"), { p1: X, p2: X, p3: X, q1: Y, q2: Y, q3: Y }, { p3: N, q3: N });
  assert.deepEqual([g.cards.map((c) => [c.kind, c.key, mints(c.coins), c.keys ?? null]), mints(g.loose)], [[["post", X, ["p1", "p2", "p3"], null], ["post", Y, ["q1", "q2", "q3"], null]], []]);
  // a small post holding one coin of each of two big narratives glues neither: each narrative its own card, the post its own
  const N2 = { id: 13, title: "toad", theme: "animals" };
  const ab = ["a1", "a2", "a3", "a4", "b1", "b2", "b3", "b4"].map((m) => row(m));
  g = run(ab, { a1: X, b1: X }, { a1: N, a2: N, a3: N, a4: N, b1: N2, b2: N2, b3: N2, b4: N2 });
  assert.deepEqual(g.cards.map((c) => [c.kind, c.key, mints(c.coins), c.keys ?? null]).sort((x, y) => (x[1] < y[1] ? -1 : 1)),
    [["post", X, ["a1", "b1"], null], ["narrative", "n:12", ["a2", "a3", "a4"], null], ["narrative", "n:13", ["b2", "b3", "b4"], null]].sort((x, y) => (x[1] < y[1] ? -1 : 1)));
  // the same with the post holding a second coin of one narrative: that narrative and the post are one story, the other stays apart
  g = run(ab, { a1: X, a2: X, b1: X }, { a1: N, a2: N, a3: N, a4: N, b1: N2, b2: N2, b3: N2, b4: N2 });
  assert.deepEqual(g.cards.map((c) => [c.key, mints(c.coins)]).sort(), [["n:12", ["a1", "a2", "a3", "a4", "b1"]], ["n:13", ["b2", "b3", "b4"]]].sort());
});

test("linking: a card of one story is what it was (no keys, no parts); dust never links; the dust cap holds", () => {
  const X = idAt(1_769_999_000);
  const posts = { [X]: { handle: "h", text: "t" } };
  const g = group([row("a"), row("b"), row("d", { mcapUsd: 1e9, liqUsd: 10, parent: under("P") })], { links: { a: X, d: X }, posts, wakes: [{ mint: "P", symbol: "P", image: null, startedAt: 1, postId: null }] });
  assert.deepEqual(g.cards.map((c) => [c.kind, Object.keys(c), mints(c.coins)]), [["post", ["kind", "key", "post", "family", "buyers5m", "coinsN", "coins"], ["a"]]], "the dust coin brings no family label");
  assert.deepEqual([mints(g.loose), mints(g.dust)], [["b"], ["d"]]);
  assert.equal(DUST_MAX, 30);
});

// ---------------------------------------------------------------- burst links (BURST_LINKS, lib/burst-links.mjs)
// The live failure of Nov 28: pump.fun removed stock pairings and traders launched meme replacements. Memestock (its own
// post), seven copies of Pump Stocks (no post, not read) and Meme Inu (a post saying "STOCKS GOT REMOVED ...") split into
// three cards. With the burst of "stock" they are one card, before any model read.
const B_NOW = Math.floor(NOW_MS / 1000);
const BX = idAt(B_NOW - 400, 1), BY = idAt(B_NOW - 300, 2);
const B_POSTS = { [BX]: { handle: "BoolishOnChain", text: "memestock is live" }, [BY]: { handle: "EXRDEV", text: "STOCKS GOT REMOVED. why don't we send $MI Meme Inu and pair a bunch of OG memes" } };
/** The rows of the scenario: deployers by `creator`, launch times in the last minutes. */
const stockRows = () => [
  row("memestock", { name: "Memestock", symbol: "MEMESTOCK", creator: "A", createdAt: B_NOW - 420, buyers5m: 40 }),
  ...Array.from({ length: 7 }, (_, i) => row(`ps${i}`, { name: "Pump Stocks", symbol: "PSTOCKS", image: "img-ps", creator: `B${i}`, createdAt: B_NOW - 300 + i * 10, liqUsd: 5_000 - i, buyers5m: 5 })),
  row("memeinu", { name: "Meme Inu", symbol: "MI", creator: "C", createdAt: B_NOW - 280, buyers5m: 20 }),
  row("inuking", { name: "Inu King", symbol: "INUK", creator: "D", createdAt: B_NOW - 200 }),
  row("other", { name: "Nothing Here", symbol: "NOPE", creator: "E", createdAt: B_NOW - 100 }),
];
/** A ready baseline of 1M launches: stock rare and a known token, "rally" common over the past weeks. */
const bBase = () => Baseline.of({ hours: 700, launches: 1_000_000, at: NOW_MS, features: { stock: { C: 200, W: 500, known: true }, rally: { C: 5_000, W: 5_000, known: true } } });
/** Every launch of the window into the word counts (the rows' and 200 others), then the book's test at B_NOW. */
const bookOf = (rows) => {
  const wb = new WordBursts({ cfg: { words: false, stems: { windowS: 600, vocab: () => bBase().vocab() } } });
  for (const r of rows) wb.add({ name: r.name, symbol: r.symbol, creator: r.creator, timestamp: r.createdAt });
  for (let i = 0; i < 200; i++) wb.add({ name: `q${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}zz`, symbol: "", creator: `n${i}`, timestamp: B_NOW - 120 });
  const book = new BurstBook({ words: wb, baseline: bBase, flag: () => false });
  book.tick(B_NOW);
  return book;
};
/** groupStories' `bursts` over plain rows (description in `r.description`, deployer in `r.creator`). */
const burstsOf = (book) => ({
  open: book.openList(B_NOW), windowS: 600,
  stemsOf: (r) => burstStems(r.name, r.symbol, bBase().vocab()), wordsOf: (r) => nameWords(r.name, r.symbol), textStemsOf: (r) => textStems(r.description ?? ""), creatorOf: (r) => r.creator ?? null,
  known: (w) => bBase().vocab().known(w),
});
const bGroup = (rows, { bursts = null, links = { memestock: BX, memeinu: BY }, tags = null, sticky = null } = {}) => groupStories({
  rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => B_POSTS[id] ?? null, nowMs: NOW_MS, ...(tags ? { tagOf: (r) => tags[r.mint] ?? null } : null), ...(bursts ? { bursts } : null), ...(sticky ? { sticky } : null),
});

// Changed with the identities (lib/stories.mjs 3b): Meme Inu has a post of its own and carries the word by that post's text
// only, so the burst (a weaker link) stays with Memestock, named for it; Meme Inu is its own post's card.
test("burst links, the stock scenario: Memestock and the Pump Stocks copies are one card; Meme Inu (its own post) is not glued to it; 'inu' links nothing", () => {
  const rows = stockRows(), book = bookOf(rows);
  assert.deepEqual(book.openList(B_NOW).map((b) => b.stem), ["stock"], "8 deployers named coins for stock in 10 min; inu, meme and pump are stop words");
  const before = bGroup(rows);
  assert.deepEqual(before.cards.map((c) => c.key).sort(), [BX, BY].sort(), "without bursts: two post cards, the copies loose");
  const g = bGroup(rows, { bursts: burstsOf(book) });
  assert.deepEqual(g.cards.map((c) => c.key).sort(), ["b:stock", BY].sort());
  const card = g.cards.find((c) => c.key === "b:stock");
  assert.equal(card.kind, "narrative");
  assert.deepEqual(card.narrative, { id: 0, title: "stock", theme: "other", newCoins1h: 0 });
  assert.deepEqual(card.burst, { stem: "stock", word: "stock", coinsN: 8, named: 8, deployers: 8, spanS: 180, since: B_NOW, windowS: 600 });
  assert.deepEqual(card.keys, ["b:stock", BX]);
  assert.deepEqual(card.coins.map((r) => [r.mint, r.why]), [["memestock", { how: "burst", ref: "stock" }], ["ps0", { how: "burst", ref: "stock" }]]);
  assert.equal(card.coins.find((r) => r.mint === "ps0").copies.length, 6, "the seven copies fold into one row");
  assert.equal(card.post.handle, "BoolishOnChain", "the runner's worded post shows");
  assert.deepEqual(mints(g.cards.find((c) => c.key === BY).coins), ["memeinu"], "Meme Inu: its own post's card");
  assert.deepEqual(mints(g.loose).sort(), ["inuking", "other"], "Inu King shares only 'inu' with Meme Inu: no link");
  assert.deepEqual(g.stats.bursts, { labels: 1, textJoined: 1, cut: 0 });
  assert.deepEqual(g.stats.bridges, { cut: 1, held: 0 });
});

test("burst links: a week-common word never links; all carriers from one deployer, or text carriers without two name carriers, make no label", () => {
  // "rally": 9 deployers in the window, but its forms are 0.5% of the baseline's launches
  const rally = Array.from({ length: 9 }, (_, i) => row(`r${i}`, { name: `Rally ${i}`, symbol: `RL${i}`, creator: `R${i}`, createdAt: B_NOW - 100 }));
  const book = bookOf(rally);
  assert.equal(book.open("rally", B_NOW), false);
  assert.equal(book.snapshot(B_NOW).rejected.common, 1);
  assert.equal(bGroup(rally, { bursts: burstsOf(book) }).cards.length, 0);
  const forced = { ...burstsOf(book), open: [{ stem: "stock", since: B_NOW }] };
  // one deployer launched every stock coin on the page
  const one = stockRows().map((r) => ({ ...r, creator: "A" }));
  assert.equal(bGroup(one, { bursts: forced }).cards.some((c) => c.key === "b:stock"), false, "a burst needs two deployers on the page");
  // Memestock by name and Meme Inu by its post's text: one name carrier only
  const two = stockRows().filter((r) => r.mint === "memestock" || r.mint === "memeinu");
  const g = bGroup(two, { bursts: forced });
  assert.deepEqual(g.cards.map((c) => c.key).sort(), [BX, BY].sort(), "text alone never makes a label");
  assert.equal(g.stats.bursts.labels, 0);
});

test("burst links: one carrier between the burst and another story of 2+ coins glues neither (the lone-bridge guard)", () => {
  const rows = [...stockRows(), row("frogstock", { name: "Stock Frog", symbol: "SFROG", creator: "F", createdAt: B_NOW - 150 }), row("f1", { name: "Frog One", creator: "G", createdAt: B_NOW - 150 }), row("f2", { name: "Frog Two", creator: "H", createdAt: B_NOW - 150 })];
  const N = { id: 7, title: "frog", theme: "animals" };
  const g = bGroup(rows, { bursts: burstsOf(bookOf(rows)), tags: { frogstock: N, f1: N, f2: N } });
  const by = new Map(g.cards.map((c) => [c.key, mints(c.coins).sort()]));
  assert.deepEqual(by.get("b:stock"), ["memestock", "ps0"]);
  assert.deepEqual(by.get("n:7"), ["f1", "f2"], "the two stories are not glued: read against the same uncut labels, the bridge leaves both");
  assert.ok(mints(g.loose).includes("frogstock"));
  assert.equal(g.stats.bursts.cut, 1);
});

test("burst links: no bursts (null) is exactly today's grouping; no open burst changes no card", () => {
  const rows = stockRows();
  assert.deepEqual(bGroup(rows, { bursts: null }), bGroup(rows));
  const none = bGroup(rows, { bursts: { ...burstsOf(bookOf(rows)), open: [] } });
  const { stats, ...rest } = none, { stats: s0, ...rest0 } = bGroup(rows);
  assert.deepEqual(rest, rest0);
  assert.deepEqual(stats, { ...s0, bursts: { labels: 0, textJoined: 0, cut: 0 } });
});

test("burst links, sticky: a burst card holds its coins while the burst is open and they carry its word; a closed burst lets them go", () => {
  const rows = stockRows(), bursts = burstsOf(bookOf(rows)), mem = new StoryMemory();
  const g1 = bGroup(rows, { bursts, sticky: mem.view(B_NOW) });
  mem.record(g1, B_NOW);
  assert.equal(mem.coins.get("ps3").how, "burst");
  assert.equal(mem.coins.get("ps3").ref, "stock");
  assert.deepEqual(mem.cards.get("b:stock").head.b, { stem: "stock", since: B_NOW, word: "stock" }, "the shown word is remembered with the stem");
  // still open: held, the card keeps its key
  const g2 = bGroup(rows, { bursts, sticky: mem.view(B_NOW + 60) });
  assert.equal(g2.cards.find((c) => c.key === "b:stock")?.coins.length, 2);
  mem.record(g2, B_NOW + 60);
  // closed: the coins are placed afresh (their posts' cards; the copies loose)
  const g3 = bGroup(rows, { bursts: { ...bursts, open: [] }, sticky: mem.view(B_NOW + 120) });
  assert.equal(g3.cards.some((c) => c.key === "b:stock"), false);
  assert.ok(g3.stats.released >= 8, `${g3.stats.released} released`);
  assert.deepEqual(g3.cards.map((c) => c.key).sort(), [BX, BY].sort());
  assert.ok(mints(g3.loose).includes("ps0"));
});

// The live case of Nov 29: "Everything" stems to everyth (the stemmer cuts -ing). Every place a reader sees shows the word.
const evRows = () => Array.from({ length: 5 }, (_, i) => row(`ev${i}`, { name: "Everything", symbol: `EVERY${i}`, creator: `E${i}`, createdAt: B_NOW - 300 + i * 10, buyers5m: 10 - i }));

test("burst links: the stem is only a key: card title, burst.word, header, part title, the rows' why and a held coin's why show the word as written", () => {
  const rows = evRows(), book = bookOf(rows), bursts = burstsOf(book);
  assert.deepEqual(book.openList(B_NOW).map((b) => b.stem), ["everyth"]);
  assert.equal(book.snapshot(B_NOW).top[0].word, "everything", "health shows the word too");
  const mem = new StoryMemory();
  const g = bGroup(rows, { bursts, links: {}, sticky: mem.view(B_NOW) });
  const card = g.cards.find((c) => c.key === "b:everyth");
  assert.equal(card.narrative.title, "everything");
  assert.equal(card.burst.word, "everything");
  assert.equal(card.burst.stem, "everyth", "the stem stays the key");
  assert.equal(burstHeader(card.burst).subject, "everything");
  assert.ok(card.coins.every((r) => r.why.how === "burst" && r.why.ref === "everything"), JSON.stringify(card.coins.map((r) => r.why)));
  mem.record(g, B_NOW);
  assert.equal(mem.coins.get("ev0").ref, "everyth", "the memory keeps the stem: it checks the coin still carries it");
  assert.equal(mem.cards.get("b:everyth").head.title, "everything");
  // one Everything coin and a post card on the page: no live burst label (one coin), the coin is held by its prior card
  const g2 = bGroup([rows[0], ...stockRows().filter((r) => r.mint === "memestock")], { bursts, sticky: mem.view(B_NOW + 60) });
  const held = g2.cards.find((c) => c.key === "b:everyth");
  assert.ok(held, JSON.stringify(g2.cards.map((c) => c.key)));
  assert.equal(held.narrative.title, "everything");
  assert.deepEqual(held.coins[0].why, { how: "held", ref: "everything" });
  // a card of two stories: the burst part is titled by the word
  const both = bGroup([...rows, row("vamp0", { name: "Vamp Everything", symbol: "VE", creator: "Z", createdAt: B_NOW - 50 })], { bursts: { ...bursts, open: [...bursts.open, { stem: "vamp", since: B_NOW }] }, links: {} });
  for (const c of both.cards) for (const p of c.parts ?? []) if (p.kind === "burst") assert.ok(p.title === "everything" || p.title === "vamp", p.title);
});

test("burst links, the $Everything case: a coin named Everything whose post says 'Vamp as ticker ...' carries everyth by name and vamp by text; name beats text, so it stays with everything and bridges nothing", () => {
  const P = idAt(B_NOW - 250, 9);
  const rows = [
    ...evRows().slice(0, 3),
    row("v0", { name: "Vamp", symbol: "VAMP", creator: "V0", createdAt: B_NOW - 200 }), row("v1", { name: "Vamp Lord", symbol: "VAMPL", creator: "V1", createdAt: B_NOW - 190 }), row("v2", { name: "Vamp Club", symbol: "VCLUB", creator: "V2", createdAt: B_NOW - 180 }),
  ];
  const bursts = { ...burstsOf(bookOf(rows)), open: [{ stem: "everyth", since: B_NOW - 300 }, { stem: "vamp", since: B_NOW - 300 }] };
  const g = groupStories({ rows, postIdOf: (r) => (r.mint === "ev0" ? P : null), postOf: (id) => (id === P ? { handle: "someone", text: "Vamp as ticker for narrative is so weak" } : null), nowMs: NOW_MS, bursts });
  const by = new Map(g.cards.map((c) => [c.key, mints(c.coins).sort()]));
  // labelled: everyth {ev0, ev1, ev2} by name, vamp {v0, v1, v2} by name. ev0 is held by name, so its post's "Vamp"
  // joins nothing (name beats text): no bridge to cut, and ev0 leads the everything card with its post
  const ev = g.cards.find((c) => c.coins.some((m) => m.mint === "ev0"));
  assert.deepEqual(mints(ev.coins).sort(), ["ev0", "ev1", "ev2"]);
  assert.deepEqual(by.get("b:vamp"), ["v0", "v1", "v2"]);
  assert.equal(g.stats.bursts.textJoined, 0);
  assert.equal(g.stats.bursts.cut, 0);
});

test("STORY_HEAD_FRESH: a grouped card's post a day old or older leads only when no coin links a younger one; off, the runner's post leads as before", () => {
  const OLD = idAt(NOW_S - 19 * 86_400, 1), FRESH = idAt(NOW_S - 3_600, 2), OLDER = idAt(NOW_S - 30 * 86_400, 3);
  const posts = { [OLD]: { handle: "toly", text: "Jensen the White" }, [FRESH]: { handle: "AutismCapital", text: "a closeup of Jensen Huang's notes during the hearing" }, [OLDER]: { handle: "x", text: "an older post" } };
  const rows = [row("a", { mcapUsd: 400_000, liqUsd: 40_000, buyers5m: 30 }), row("b", { buyers5m: 20 }), row("c", { buyers5m: 5 })];
  const links = { a: OLD, b: FRESH };
  const run = (headFresh, l = links) => groupStories({ rows, postIdOf: (r) => l[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI, c: AI }), headFresh });
  assert.equal(HEAD_OLD_S, 86_400);
  const off = run(false), on = run(true);
  assert.equal(off.cards[0].post.id, OLD, "off: the biggest coin's post, whatever its age");
  assert.equal(on.cards[0].post.id, FRESH, "on: the younger post leads");
  assert.equal(on.cards[0].key, off.cards[0].key, "the card's key does not change");
  assert.equal(on.stats.headFresh, 1);
  assert.equal(off.stats.headFresh, undefined);
  // every post old: the runner's still leads
  const allOld = run(true, { a: OLD, b: OLDER });
  assert.equal(allOld.cards[0].post.id, OLD);
  assert.equal(allOld.stats.headFresh, undefined);
});

test("STORY_POST_UNREAD: coins linking the same post nothing is stored of are one story (on) or counted (shadow); gone or flagged posts, one coin, or copies of one coin make none", () => {
  const U = idAt(NOW_S - 300, 4), G = idAt(NOW_S - 400, 5);
  const rows = [row("a", { buyers5m: 30 }), row("b", { buyers5m: 20 }), row("c", { buyers5m: 10 }), row("d", { buyers5m: 9 }), row("e", { buyers5m: 8 }), row("f", { buyers5m: 7 })];
  const links = { a: U, b: U, c: U, d: G, e: G, f: idAt(NOW_S - 500, 6) };
  const unread = new Set([U, idAt(NOW_S - 500, 6)]); // G was fetched: gone or flagged (postOf null, not unread)
  const run = (unreadPosts) => groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: () => null, nowMs: NOW_MS, unreadPosts, unreadPostOf: (id) => unread.has(id) });
  assert.equal(UNREAD_POST_MIN, 2);
  const off = run("off"), shadow = run("shadow"), on = run("on");
  assert.deepEqual([off.cards.length, off.loose.length], [0, 6]);
  assert.equal(off.stats.unread, undefined);
  assert.deepEqual({ ...shadow, stats: { ...shadow.stats, unread: undefined } }, { ...off, stats: { ...off.stats, unread: undefined } }, "shadow: the page is as off");
  assert.deepEqual(shadow.stats.unread, { mode: "shadow", posts: 1, coins: 3, loose: 3 });
  assert.equal(on.cards.length, 1);
  const c = on.cards[0];
  assert.deepEqual([c.kind, c.key, mints(c.coins).sort()], ["post", U, ["a", "b", "c"]]);
  assert.deepEqual(c.post, { id: U, handle: null, text: "", at: NOW_S - 300, url: `https://x.com/i/status/${U}`, unread: true });
  assert.deepEqual(mints(on.loose).sort(), ["d", "e", "f"], "a fetched post that may not be shown, and one coin alone, make no card");
  assert.ok(c.coins.every((r) => r.why?.how === "post"));
  // copies of one coin (same ticker and picture) count once
  const copies = [row("a", { symbol: "SAME", image: "img-same", buyers5m: 30 }), row("b", { symbol: "SAME", image: "img-same", buyers5m: 20 })];
  const g = groupStories({ rows: copies, postIdOf: () => U, postOf: () => null, nowMs: NOW_MS, unreadPosts: "on", unreadPostOf: () => true });
  assert.equal(g.cards.length, 0);
  // once the text is read, the card keeps the same key
  const read = groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => (id === U ? { handle: "AutismCapital", text: "notes" } : null), nowMs: NOW_MS, unreadPosts: "on", unreadPostOf: (id) => unread.has(id) && id !== U });
  assert.deepEqual([read.cards[0].key, read.cards[0].post.handle, read.cards[0].post.unread], [U, "AutismCapital", undefined]);
});

test("story heads review: a post with no time never beats a dated old one; an unread post's card holds its coins across builds (sticky)", () => {
  // headFresh: an id from before 2010 (no time) is not the younger post
  const OLD = idAt(NOW_S - 3 * 86_400, 1), EARLY = "1110302988";
  const posts = { [OLD]: { handle: "a", text: "three days ago" }, [EARLY]: { handle: "halfin", text: "Running bitcoin" } };
  const rows = [row("a", { mcapUsd: 400_000, liqUsd: 40_000 }), row("b")];
  const g = groupStories({ rows, postIdOf: (r) => ({ a: OLD, b: EARLY })[r.mint], postOf: (id) => posts[id] ?? null, nowMs: NOW_MS, tagOf: tagsOf({ a: AI, b: AI }), headFresh: true });
  assert.equal(g.cards[0].post.id, OLD);
  assert.equal(g.stats.headFresh, undefined);
  // sticky: coins kept in an unread post's card are not let go while the post stays unread
  const U = idAt(NOW_S - 300, 4), mem = new StoryMemory();
  const urows = [row("u1", { buyers5m: 30 }), row("u2", { buyers5m: 20 })];
  const run = (t) => groupStories({ rows: urows, postIdOf: () => U, postOf: () => null, nowMs: t * 1000, unreadPosts: "on", unreadPostOf: () => true, sticky: mem.view(t) });
  const g1 = run(NOW_S); mem.record(g1, NOW_S);
  const g2 = run(NOW_S + 60);
  assert.deepEqual([g2.cards.length, g2.cards[0].key, g2.stats.released], [1, U, 0]);
});

test("STANDING_AFFAIRS: newestAffair chains narratives from the newest while each is made within AFFAIR_GAP_S of the next; undated ones leave", async () => {
  const { newestAffair, AFFAIR_GAP_S } = await import("../lib/stories.mjs");
  const H = 3_600, T = 1_800_000_000, made = { 1: T - 30 * 24 * H, 2: T - 5 * 24 * H, 3: T - 3 * H, 4: T - H, 5: null };
  assert.equal(AFFAIR_GAP_S, 6 * H);
  const r = newestAffair([1, 2, 3, 4, 5], (id) => made[id]);
  assert.deepEqual([[...r.keep].sort(), r.left.sort()], [[3, 4], [1, 2, 5]]);
  // a chain: 8 h apart overall, each step under 6 h
  const c = newestAffair([7, 8, 9], (id) => ({ 7: T, 8: T - 4 * H, 9: T - 8 * H })[id]);
  assert.deepEqual([[...c.keep].sort(), c.left], [[7, 8, 9], []]);
  assert.deepEqual(newestAffair([1], () => { throw new Error("x"); }), { keep: new Set(), left: [1] });
});

test("STANDING_AFFAIRS on groupStories: a standing figure's subject card keeps its newest affair; older narratives are their own cards again; shadow counts; other subjects untouched", async () => {
  const { subjectMatcher } = await import("../lib/subjects.mjs");
  const H = 3_600, nowS = Math.floor(NOW_MS / 1000);
  const OLD1 = { id: 1021, title: "nvidia reinstates jensen huang ceo", theme: "tech" }, OLD2 = { id: 101, title: "stand with jensen huang", theme: "tech" };
  const HEAR = { id: 3728, title: "jensen huang senate testimony", theme: "tech" }, HEAR2 = { id: 3730, title: "jensen huang affair hearing", theme: "tech" };
  const G1 = { id: 23, title: "gta 6 trailer", theme: "games" }, G2 = { id: 24, title: "gta 6 delay", theme: "games" };
  const subjectOf = subjectMatcher({ subjects: [{ key: "t:huang-jensen", title: "Jensen Huang", anchors: ["jensen", "huang"] }, { key: "t:gta", title: "GTA 6", anchors: ["gta"] }] });
  const made = { 1021: nowS - 30 * 24 * H, 101: nowS - 40 * 24 * H, 3728: nowS - 5 * H, 3730: nowS - 2 * H, 23: nowS - 90 * 24 * H, 24: nowS - H };
  const rows = [row("o1", { buyers5m: 30 }), row("o2", { buyers5m: 20 }), row("p1", { buyers5m: 8 }), row("p2", { buyers5m: 7 }), row("h1", { buyers5m: 10 }), row("h2", { buyers5m: 9 }), row("g1", { buyers5m: 5 }), row("g2", { buyers5m: 4 })];
  const tags = { o1: OLD1, o2: OLD1, p1: OLD2, p2: OLD2, h1: HEAR, h2: HEAR2, g1: G1, g2: G2 };
  const standingOf = (s) => s?.title === "Jensen Huang";
  const base = { rows, nowMs: NOW_MS, tagOf: tagsOf(tags), subjectOf, standingOf, narrCreatedOf: (id) => made[id] };
  const off = groupStories({ rows, nowMs: NOW_MS, tagOf: tagsOf(tags), subjectOf });
  const j0 = off.cards.find((c) => c.key === "t:huang-jensen");
  assert.deepEqual([...j0.subject.nids].sort((a, b) => a - b), [101, 1021, 3728, 3730], "off: every Jensen narrative in one card");
  const on = groupStories({ ...base, affairs: "on" });
  const j = on.cards.find((c) => c.key === "t:huang-jensen");
  assert.deepEqual([...j.subject.nids].sort((a, b) => a - b), [3728, 3730], "the hearing affair only");
  assert.deepEqual(j.coins.map((r) => r.mint).sort(), ["h1", "h2"]);
  assert.ok(on.cards.some((c) => c.key === "n:1021") && on.cards.some((c) => c.key === "n:101"), "the older affairs are their own stories again");
  assert.ok(on.cards.some((c) => c.key === "t:gta"), "a subject that is no standing figure keeps every narrative");
  assert.deepEqual(on.stats.affairs, { mode: "on", subjects: 1, narratives: 2, coins: 4 });
  const sh = groupStories({ ...base, affairs: "shadow" });
  assert.deepEqual(sh.cards.map((c) => [c.key, c.coinsN]), off.cards.map((c) => [c.key, c.coinsN]), "shadow: the page as off");
  assert.deepEqual(sh.stats.affairs, { mode: "shadow", subjects: 1, narratives: 2, coins: 4 });
  assert.equal("affairs" in off.stats, false);
  // the newest affair of one narrative: the subject label falls apart, each narrative its own (the hearing's lone coin loose)
  const one = groupStories({ ...base, affairs: "on", narrCreatedOf: (id) => ({ ...made, 3728: nowS - 50 * H })[id] });
  assert.ok(!one.cards.some((c) => c.key === "t:huang-jensen"));
  // no creation times or no standing test: nothing changes
  assert.deepEqual(groupStories({ ...base, affairs: "on", narrCreatedOf: null }).cards.map((c) => c.key), off.cards.map((c) => c.key));
});

test("BURST_DATED on groupStories: an undated coin does not make a burst card; with two dated carriers it joins but is not among its deployers or span", () => {
  const a = row("a", { name: "Ignore Moon", symbol: "IGN", buyers5m: 30, createdAt: B_NOW - 120, creator: "A" });
  const old = row("old", { name: "Tryna Ignore", symbol: "TRY", buyers5m: 10, createdAt: null, firstSeenAt: B_NOW - 30, creator: "B" }); // 16 days old, no launch time
  const c = row("c", { name: "Ignore Frog", symbol: "ICN", buyers5m: 5, createdAt: B_NOW - 400, creator: "C" });
  const stem = burstStems("Ignore Moon", "IGN", bBase().vocab()).find((x) => /^ignor/.test(x.stem))?.stem;
  assert.ok(stem, "the word stems");
  const bursts = { ...burstsOf(bookOf([])), open: [{ stem, since: B_NOW - 60 }] };
  const card = (g) => g.cards.find((x) => x.key === `b:${stem}`) ?? null;
  const g0 = bGroup([a, old], { bursts, links: {} });
  assert.deepEqual(mints(card(g0)?.coins ?? []).sort(), ["a", "old"], "off: the old coin is the second carrier");
  const on = groupStories({ rows: [a, old], nowMs: NOW_MS, bursts, burstDated: "on" });
  assert.equal(card(on), null);
  assert.equal(on.stats.bursts.undatedHeld, 1);
  const sh = groupStories({ rows: [a, old], nowMs: NOW_MS, bursts, burstDated: "shadow" });
  assert.deepEqual([mints(card(sh)?.coins ?? []).sort(), sh.stats.bursts.undatedWould, card(sh).burst.deployers], [["a", "old"], 1, 2], "shadow: the page as off");
  const three = groupStories({ rows: [a, old, c], nowMs: NOW_MS, bursts, burstDated: "on" });
  const b = card(three);
  assert.deepEqual(mints(b.coins).sort(), ["a", "c", "old"], "two dated carriers make it; the undated coin joins by its name");
  assert.deepEqual([b.burst.deployers, b.burst.spanS], [2, 280], "not among its deployers, and its first trade is no launch time");
});

test("BURST_DATED: a burst label the chaining guard leaves with one dated coin and the undated one is no burst (on); shadow counts it once", () => {
  const a = row("a", { name: "Ignore Moon", symbol: "IGN", buyers5m: 30, createdAt: B_NOW - 120, creator: "A" });
  const old = row("old", { name: "Tryna Ignore", symbol: "TRY", buyers5m: 10, createdAt: null, firstSeenAt: B_NOW - 30, creator: "B" });
  const c = row("c", { name: "Ignore Frog", symbol: "ICN", buyers5m: 5, createdAt: B_NOW - 400, creator: "C" });
  const f1 = row("f1", { name: "Frog One", creator: "G", createdAt: B_NOW - 150 }), f2 = row("f2", { name: "Frog Two", creator: "H", createdAt: B_NOW - 150 });
  const N = { id: 7, title: "frog", theme: "animals" }, tags = { c: N, f1: N, f2: N };
  const stem = burstStems("Ignore Moon", "IGN", bBase().vocab()).find((x) => /^ignor/.test(x.stem)).stem;
  const bursts = { ...burstsOf(bookOf([])), open: [{ stem, since: B_NOW - 60 }] };
  const rows = [a, old, c, f1, f2];
  const go = (burstDated) => groupStories({ rows, nowMs: NOW_MS, bursts, tagOf: (r) => tags[r.mint] ?? null, ...(burstDated ? { burstDated } : null) });
  const card = (g) => g.cards.find((x) => x.key === `b:${stem}`) ?? null;
  const off = go(null);
  assert.deepEqual(mints(card(off)?.coins ?? []).sort(), ["a", "old"], "off: c is cut as a lone bridge, a + the old coin stay a burst");
  const on = go("on");
  assert.equal(card(on), null);
  assert.equal(on.stats.bursts.undatedHeld, 1);
  assert.deepEqual(mints(on.cards.find((x) => x.key === "n:7").coins).sort(), mints(off.cards.find((x) => x.key === "n:7").coins).sort(), "the frog story as off");
  const sh = go("shadow");
  assert.deepEqual([mints(card(sh).coins).sort(), sh.stats.bursts.undatedWould], [["a", "old"], 1]);
});

test("STANDING_AFFAIRS with sticky memory: a remembered subject card does not take the older affair back, nor keep an affair a newer one replaced", async () => {
  const { subjectMatcher } = await import("../lib/subjects.mjs");
  const H = 3_600, nowS = Math.floor(NOW_MS / 1000);
  const subjectOf = subjectMatcher({ subjects: [{ key: "t:huang-jensen", title: "Jensen Huang", anchors: ["jensen", "huang"] }] });
  const N = (id, title) => ({ id, title, theme: "tech" });
  const OLD = N(1021, "nvidia reinstates jensen huang ceo"), HEAR = N(3728, "jensen huang senate testimony"), HEAR2 = N(3730, "jensen huang affair hearing");
  const NEW1 = N(3800, "jensen huang resigns"), NEW2 = N(3801, "jensen huang resignation letter");
  const made = { 1021: nowS - 30 * 24 * H, 3728: nowS - 5 * H, 3730: nowS - 2 * H, 3800: nowS + 4.5 * H, 3801: nowS + 4.6 * H };
  const tags = { o1: OLD, h1: HEAR, h2: HEAR2, j1: NEW1, j2: NEW2 };
  const at = (s, extra = {}) => ({ nowMs: s * 1000, tagOf: (r) => tags[r.mint] ?? null, subjectOf, standingOf: (x) => x?.title === "Jensen Huang", narrCreatedOf: (id) => made[id], ...extra });
  const jensen = (g) => mints(g.cards.find((c) => c.key === "t:huang-jensen")?.coins ?? []).sort();
  // 1. a memory made with the switch off holds the old affair's coin in the subject card
  const mem = new StoryMemory();
  const r1 = [row("o1", { buyers5m: 30 }), row("h1", { buyers5m: 10 }), row("h2", { buyers5m: 9 })];
  const g0 = groupStories({ rows: r1, ...at(nowS), sticky: mem.view(nowS) });
  assert.deepEqual(jensen(g0), ["h1", "h2", "o1"]);
  mem.record(g0, nowS);
  for (let k = 1; k <= 3; k++) {
    const g = groupStories({ rows: r1, ...at(nowS + k * 60, { affairs: "on" }), sticky: mem.view(nowS + k * 60) });
    assert.deepEqual(jensen(g), ["h1", "h2"], `build ${k}: the old affair's coin is let go`);
    mem.record(g, nowS + k * 60);
  }
  // 2. a newer affair: the hearing coins leave the subject card (their own stories now)
  const t2 = nowS + 5 * H, r2 = [...r1, row("j1", { buyers5m: 40 }), row("j2", { buyers5m: 35 })];
  const g2 = groupStories({ rows: r2, ...at(t2, { affairs: "on" }), sticky: mem.view(t2) });
  assert.deepEqual(jensen(g2), ["j1", "j2"]);
});
