// Post links (lib/coinrows.mjs linkPostCards): a post-keyed card and the narrative card holding most of its read coins
// link each other through `alsoAbout`, display only; the n:-to-n: links stay first and the cap holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkPostCards, postLinkTitle, POST_LINK_MIN_COINS, POST_LINK_SHARE, ALSO_ABOUT_MAX } from "../lib/coinrows.mjs";
import { groupStories } from "../lib/stories.mjs";

const POST = "2007000000000000001";
const ncard = (id, title, about, extra) => ({ kind: "narrative", key: `n:${id}`, narrative: { id, title, about }, coins: [], ...extra });
const pcard = (key, mints, extra) => ({ kind: "post", key, post: { id: key, handle: "cnnbrk", text: "obituary" }, coins: mints.map((mint) => ({ mint })), ...extra });
const tagsOf = (o) => (m) => o[m] ?? null;

test("constants", () => {
  assert.equal(POST_LINK_MIN_COINS, 2);
  assert.equal(POST_LINK_SHARE, 0.6);
});

test("thresholds hold: the post card links the narrative card and the narrative card links back (keyed by post id)", () => {
  const n = ncard(7, "warren buffett dies", "Warren Buffett"), p = pcard(POST, ["a", "b", "c", "d"]);
  // 3 of 4 read coins in #7 (75%), one untagged coin is not read and does not count
  const k = linkPostCards([n, p], tagsOf({ a: 7, b: 7, c: 7, d: 9 }));
  assert.equal(k, 1);
  assert.deepEqual(p.alsoAbout, [{ key: "n:7", title: "warren buffett dies" }]);
  assert.deepEqual(n.alsoAbout, [{ key: POST, title: "Post by @cnnbrk" }]);
  const p2 = pcard(POST, ["a", "b", "x"]), n2 = ncard(7, "warren buffett dies", "Warren Buffett");
  linkPostCards([n2, p2], tagsOf({ a: 7, b: 7 }));
  assert.equal(p2.alsoAbout[0].key, "n:7", "2 of 2 read coins: untagged coins are not read");
});

test("below the thresholds, or the narrative card not listed: no link", () => {
  const run = (tags, cards) => { const n = ncard(7, "t", "A"), p = pcard(POST, Object.keys(tags).concat("z")); linkPostCards(cards ? cards(n, p) : [n, p], tagsOf(tags)); return [n, p]; };
  for (const [n, p] of [run({ a: 7 }), run({ a: 7, b: 7, c: 8, d: 9 }), run({ a: 7, b: 8 }), run({ a: 7, b: 7 }, (n, p) => [p])]) {
    assert.equal("alsoAbout" in p, false);
    assert.equal("alsoAbout" in n, false);
  }
  // exactly 60%: 3 of 5
  const n = ncard(7, "t", "A"), p = pcard(POST, ["a", "b", "c", "d", "e"]);
  linkPostCards([n, p], tagsOf({ a: 7, b: 7, c: 7, d: 8, e: 9 }));
  assert.equal(p.alsoAbout.length, 1);
  // only post cards: a family card (a mint key) or a burst card is never linked
  const f = { ...pcard("So1anaMint111", ["a", "b"]), kind: "family" }, b = { ...pcard("b:rip", ["a", "b"]), kind: "burst" }, n3 = ncard(7, "t", "A");
  linkPostCards([n3, f, b], tagsOf({ a: 7, b: 7 }));
  assert.equal("alsoAbout" in f || "alsoAbout" in b || "alsoAbout" in n3, false);
});

test("n:-to-n: links stay first and unchanged; the cap holds; several post cards rank by coins in the narrative", () => {
  const n1 = ncard(1, "winston cat", "Winston", { alsoAbout: [{ key: "n:2", title: "winston owner" }] });
  const n2 = ncard(2, "winston owner", "Winston", { alsoAbout: [{ key: "n:1", title: "winston cat" }] });
  const pA = pcard("111", ["a", "b"]), pB = pcard("222", ["c", "d", "e"], { story: { title: "Winston memorial" } });
  linkPostCards([n1, n2, pA, pB], tagsOf({ a: 1, b: 1, c: 1, d: 1, e: 1 }));
  assert.deepEqual(n1.alsoAbout, [{ key: "n:2", title: "winston owner" }, { key: "222", title: "Winston memorial" }], "the n: link first, then the post with more coins, at most ALSO_ABOUT_MAX");
  assert.equal(n1.alsoAbout.length, ALSO_ABOUT_MAX);
  assert.deepEqual(n2.alsoAbout, [{ key: "n:1", title: "winston cat" }]);
  assert.deepEqual(pA.alsoAbout, [{ key: "n:1", title: "winston cat" }]);
  assert.deepEqual(pB.alsoAbout, [{ key: "n:1", title: "winston cat" }]);
  // a full card stays as it was
  const full = ncard(3, "x", "X", { alsoAbout: [{ key: "n:4", title: "a" }, { key: "n:5", title: "b" }] }), p = pcard("333", ["a", "b"]);
  linkPostCards([full, p], tagsOf({ a: 3, b: 3 }));
  assert.deepEqual(full.alsoAbout, [{ key: "n:4", title: "a" }, { key: "n:5", title: "b" }]);
  assert.deepEqual(p.alsoAbout, [{ key: "n:3", title: "x" }]);
});

test("post link title: the story header's, else a model line, else whose post it is", () => {
  assert.equal(postLinkTitle({ story: { title: " Buffett dies " } }), "Buffett dies");
  assert.equal(postLinkTitle({ line: { by: "model", subject: "Warren Buffett", happened: "Died at 96" }, post: { handle: "cnnbrk" } }), "Warren Buffett: Died at 96");
  assert.equal(postLinkTitle({ line: { by: "server", subject: "RIP", happened: "quoted words", quote: true }, post: { handle: "cnnbrk" } }), "Post by @cnnbrk");
  assert.equal(postLinkTitle({ post: null }), null);
  // a server header that is only the poster's handle (the Buffett rows were titled "cnnbrk") falls through
  assert.equal(postLinkTitle({ story: { title: "cnnbrk", by: "server" }, post: { handle: "cnnbrk" } }), "Post by @cnnbrk");
  assert.equal(postLinkTitle({ story: { title: "@CNNbrk", by: "server" }, line: { by: "model", subject: "Warren Buffett", happened: "Died at 96" }, post: { handle: "cnnbrk" } }), "Warren Buffett: Died at 96");
  assert.equal(postLinkTitle({ story: { title: "Buffett dies", by: "server" }, post: { handle: "cnnbrk" } }), "Buffett dies");
  assert.equal(postLinkTitle({ story: { title: "cnnbrk", by: "model" }, post: { handle: "cnnbrk" } }), "cnnbrk", "a model's title stays");
});

test("the narrative held inside another card (its `keys`): the post links that card's key; a post card holding it itself links nothing", () => {
  const t = { kind: "narrative", key: "t:buffett", keys: ["t:buffett", "n:7", "e:3"], narrative: { id: 7, title: "Warren Buffett", about: null }, coins: [] };
  const p = pcard(POST, ["a", "b", "c"]);
  assert.equal(linkPostCards([t, p], tagsOf({ a: 7, b: 7, c: 7 })), 1);
  assert.deepEqual(p.alsoAbout, [{ key: "t:buffett", title: "Warren Buffett" }]);
  assert.deepEqual(t.alsoAbout, [{ key: POST, title: "Post by @cnnbrk" }]);
  // a card's own key wins over another card's member key
  const n = ncard(7, "own", "A"), t2 = { ...t, alsoAbout: undefined }, p2 = pcard(POST, ["a", "b"]);
  linkPostCards([t2, n, p2], tagsOf({ a: 7, b: 7 }));
  assert.equal(p2.alsoAbout[0].key, "n:7");
  // the post card itself holds n:7 (a merged card led by its post): no link to itself
  const self = pcard(POST, ["a", "b"], { keys: [POST, "n:7"], narrative: { id: 7, title: "x" } });
  assert.equal(linkPostCards([self], tagsOf({ a: 7, b: 7 })), 0);
  assert.equal("alsoAbout" in self, false);
});

test("a tie for the most links nothing, whatever the share", () => {
  const n7 = ncard(7, "seven", "A"), n8 = ncard(8, "eight", "B"), p = pcard(POST, ["a", "b", "c", "d"]);
  assert.equal(linkPostCards([n7, n8, p], tagsOf({ a: 7, b: 7, c: 8, d: 8 }), { share: 0.5 }), 0);
  assert.equal("alsoAbout" in p || "alsoAbout" in n7 || "alsoAbout" in n8, false);
  // not a tie: 3 to 2 at share 0.5
  const p2 = pcard(POST, ["a", "b", "c", "d", "e"]);
  linkPostCards([n7, n8, p2], tagsOf({ a: 7, b: 7, c: 7, d: 8, e: 8 }), { share: 0.5 });
  assert.equal(p2.alsoAbout[0].key, "n:7");
});

test("no one-way link: a full post card does not get linked back", () => {
  const n = ncard(7, "t", "A"), p = pcard(POST, ["a", "b"], { alsoAbout: [{ key: "111", title: "x" }, { key: "222", title: "y" }] });
  assert.equal(linkPostCards([n, p], tagsOf({ a: 7, b: 7 })), 0);
  assert.equal("alsoAbout" in n, false);
  // already linked (an earlier step): the link back is still made
  const n2 = ncard(7, "t", "A"), p2 = pcard(POST, ["a", "b"], { alsoAbout: [{ key: "n:7", title: "t" }] });
  assert.equal(linkPostCards([n2, p2], tagsOf({ a: 7, b: 7 })), 0);
  assert.deepEqual(n2.alsoAbout, [{ key: POST, title: "Post by @cnnbrk" }]);
});

// Through the grouping (lib/stories.mjs): coins carrying one narrative's label are one card, so a post card next to that
// narrative's card holds only the one coin the chaining guard cut. With the defaults nothing is linked; the post and the
// narrative sharing two coins are one card (the narrative in its `keys`), which links nothing either.
test("the grouping case: what linkPostCards sees on groupStories output", () => {
  const NOW_S = 1_770_000_000;
  const X = String(((BigInt(NOW_S - 900) * 1000n - 1288834974657n) << 22n) + 1n);
  const row = (mint) => ({ mint, name: `${mint} coin`, symbol: mint, image: `img-${mint}`, createdAt: 1000, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10,
    tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null });
  const N = { id: 11, title: "frog king", theme: "animals" };
  const group = (links, tags) => groupStories({ rows: ["a", "b", "c", "d", "n1", "n2"].map(row), postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => (id === X ? { handle: "x", text: "frogs are back" } : null),
    nowMs: NOW_S * 1000, tagOf: (r) => tags[r.mint] ?? null }).cards;
  const narrOf = (tags) => (m) => tags[m]?.id ?? null;
  // one post coin of the narrative: the guard cuts it, two cards, read 1 of 1 (below POST_LINK_MIN_COINS)
  let tags = { c: N, n1: N, n2: N };
  let cards = group({ a: X, b: X, c: X }, tags);
  assert.deepEqual(cards.map((c) => [c.key, c.coins.map((r) => r.mint).sort()]).sort(), [[X, ["a", "b", "c"]], ["n:11", ["n1", "n2"]]]);
  assert.equal(linkPostCards(cards, narrOf(tags)), 0);
  // with one coin enough (a looser setting) that cut coin links them
  assert.equal(linkPostCards(cards, narrOf(tags), { minCoins: 1 }), 1);
  assert.deepEqual(cards.find((c) => c.key === X).alsoAbout, [{ key: "n:11", title: "frog king" }]);
  assert.deepEqual(cards.find((c) => c.key === "n:11").alsoAbout, [{ key: X, title: "Post by @x" }]);
  // two post coins of the narrative: one card led by the narrative, the post in its keys; nothing to link
  tags = { c: N, d: N, n1: N, n2: N };
  cards = group({ a: X, b: X, c: X, d: X }, tags);
  assert.deepEqual(cards.map((c) => [c.key, c.keys]), [["n:11", ["n:11", X]]]);
  assert.equal(linkPostCards(cards, narrOf(tags)), 0);
});
test("by subject: one coin in each of two narratives of the same person links the biggest listed card of that subject", () => {
  // the Warren Currency card (Dec 2): $Warren filed under "playing trumpet", $BUFFETT under "tribute", both about Warren Buffett
  const tribute = ncard(3032, "warren buffett tribute", "Warren Buffett", { coins: [{ mint: "t1" }, { mint: "t2" }, { mint: "t3" }] });
  const trumpet = ncard(3060, "warren buffett playing trumpet", "Warren Buffett", { coins: [{ mint: "u1" }] });
  const p = pcard(POST, ["w", "b"]);
  const about = { w: "Warren Buffett", b: "warren buffett " };
  assert.equal(linkPostCards([tribute, trumpet, p], tagsOf({ w: 3060, b: 3032 }), { aboutOf: tagsOf(about) }), 1);
  assert.equal(p.alsoAbout.length, 1, "one link, not a tie between the two narratives");
  assert.ok(["n:3032", "n:3060"].includes(p.alsoAbout[0].key));
  // without the subjects the same card is a 1-1 tie and links nothing
  const q = pcard(POST, ["w", "b"]);
  assert.equal(linkPostCards([ncard(3032, "t", "Warren Buffett"), ncard(3060, "u", "Warren Buffett"), q], tagsOf({ w: 3060, b: 3032 })), 0);
  // neither narrative listed as its own card: the biggest listed card with that about
  const other = ncard(3304, "buffett not an icon", "Warren Buffett", { coins: [{ mint: "x" }] });
  const r = pcard(POST, ["w", "b"]);
  linkPostCards([other, r], tagsOf({ w: 3060, b: 3032 }), { aboutOf: tagsOf(about) });
  assert.deepEqual(r.alsoAbout, [{ key: "n:3304", title: "buffett not an icon" }]);
  // two subjects, one coin each: a tie, no link
  const t2 = pcard(POST, ["w", "z"]);
  linkPostCards([tribute, t2], tagsOf({ w: 3060, z: 9 }), { aboutOf: tagsOf({ w: "Warren Buffett", z: "Jimmy Buffett" }) });
  assert.equal("alsoAbout" in t2, false);
});
