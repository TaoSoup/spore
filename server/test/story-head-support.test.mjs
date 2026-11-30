// A remembered card head stands only while a coin of the card carries its evidence now (lib/stories.mjs head 6): the Nov
// 30 live card that kept the Captain X post (@JakeRobinsonGov) as its key, post, origin and line after the identity
// rules moved every Captain X coin out, holding only $INFINITE coins that link @jerzadev's post. With nothing carrying
// the remembered story, the card is its members' own story (runner first); a remembered head some coin still carries
// keeps leading; a stored model header no member supports is not served (lib/story-headers.mjs basisShared).
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupStories } from "../lib/stories.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";
import { basisShared } from "../lib/story-headers.mjs";

const NOW_S = 1_796_049_653;
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
const row = (mint, o = {}) => ({
  mint, name: `${mint} coin`, symbol: mint.toUpperCase(), image: `img-${mint}`, createdAt: NOW_S - 1200, firstSeenAt: null, mcapUsd: 3_000, priceUsd: 0.000003, buyers5m: 3,
  tf: { p0: 0.000002, chg: 25, volUsd: 900, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o,
});
const mints = (rows) => rows.map((r) => r.mint).sort();
const build = (rows, { links = {}, posts = {}, tags = {}, refs = {}, answered = () => true, mem = null, nowS = NOW_S } = {}) => {
  const g = groupStories({
    rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: nowS * 1000, tagOf: (r) => tags[r.mint] ?? null, answeredOf: answered, keepAll: true,
    ...(mem ? { sticky: mem.view(nowS) } : null),
    links: { refsOf: (r) => refs[r.mint] ?? [], specific: () => true, startedOf: () => null },
  });
  assert.equal(g.stats.noWhy, 0);
  if (mem) mem.record(g, nowS);
  return g;
};
const cardOf = (g, mint) => g.cards.find((c) => c.coins.some((r) => r.mint === mint || r.copies?.some((x) => x.mint === mint))) ?? null;
/** Every card's head is carried by one of its coins: post (a coin's post, or the coins' `why` handle), narrative (a coin's tag or held ref). */
const headCarried = (card, links) => {
  if (card.kind === "post") return card.coins.some((r) => String(links[r.mint]) === String(card.post?.id));
  return true;
};

const P_JERZA = idAt(NOW_S - 2400, 1), P_JAKE = idAt(NOW_S - 9000, 2);
const POSTS = {
  [P_JERZA]: { handle: "jerzadev", text: "fortnite 2 name?https://t.co/x" },
  [P_JAKE]: { handle: "JakeRobinsonGov", text: "CAPTAIN X IS DRAKE??\n\nthis will go so viralhttps://t.co/y" },
};
const infRows = () => [
  row("inf1", { name: "FORTNITE INFINITE", symbol: "INFINITE", mcapUsd: 261_000, buyers5m: 300, createdAt: NOW_S - 2200 }),
  row("inf2", { name: "FORTNITE INFINITE", symbol: "INFINITE", image: "img-inf2", mcapUsd: 72_000, buyers5m: 40, createdAt: NOW_S - 2190 }),
  row("inf3", { name: "Infinite", symbol: "∞", mcapUsd: 2_700, buyers5m: 1 }),
];
const infLinks = { inf1: P_JERZA, inf2: P_JERZA, inf3: P_JERZA };
/** The memory as it was live: the Captain X card (key P_JAKE, head its post) holding the $INFINITE coins by their own (jerzadev) post. */
const jakeMemory = (atS = NOW_S - 300) => {
  const mem = new StoryMemory();
  const hold = (mint) => ({ mint, key: P_JAKE, how: "post", ref: "jerzadev", nid: null, postId: P_JERZA, parent: null, at: atS - 3000, seenAt: atS });
  mem.load({
    cards: [{ key: P_JAKE, firstAt: atS - 9000, labelAt: atS - 600, seenAt: atS, head: { kind: "post", id: P_JAKE, title: "JakeRobinsonGov" }, postId: P_JAKE, lead: "drake1" }],
    coins: [hold("inf1"), hold("inf2"), hold("inf3")],
  }, atS);
  return mem;
};

test("Captain X live bug: a post-head card whose coins all link another post now is that post's story (key, post, parts), not the remembered one", () => {
  const mem = jakeMemory();
  const g = build(infRows(), { links: infLinks, posts: POSTS, mem });
  const c = cardOf(g, "inf1");
  assert.deepEqual([c.key, c.kind, c.post?.handle, mints(c.coins)], [P_JERZA, "post", "jerzadev", ["inf1", "inf2", "inf3"]]);
  assert.equal(g.cards.some((x) => x.key === P_JAKE || x.post?.id === P_JAKE), false, "no card shows the Captain X post");
  assert.equal(c.parts, undefined, "no remembered part for a story none of its coins carries");
  for (const r of c.coins) assert.deepEqual(r.why, { how: "post", ref: "jerzadev" });
  assert.equal(g.stats.headsDropped, 1);
  // the memory now has the card under its own key and head; the next build is the same
  assert.deepEqual(mem.cards.get(P_JERZA)?.head, { kind: "post", id: P_JERZA, title: "jerzadev" });
  const g2 = build(infRows(), { links: infLinks, posts: POSTS, mem, nowS: NOW_S + 60 });
  assert.deepEqual([cardOf(g2, "inf1").key, cardOf(g2, "inf1").post.handle, g2.stats.headsDropped], [P_JERZA, "jerzadev", undefined]);
});

test("Captain X: with the Captain X coins listed again in a card of their own, each card is its own post's", () => {
  const mem = jakeMemory();
  const rows = [...infRows(), row("drake1", { name: "Captain X", symbol: "DRAKE", mcapUsd: 3_366, buyers5m: 4 }), row("drake2", { name: "Captain X", symbol: "DRAKE", image: "img-d2", mcapUsd: 2_159, buyers5m: 3 })];
  const links = { ...infLinks, drake1: P_JAKE, drake2: P_JAKE };
  const g = build(rows, { links, posts: POSTS, mem });
  for (const c of g.cards) assert.ok(headCarried(c, links), `${c.key} shows a post one of its coins links`);
  assert.equal(cardOf(g, "inf1").post.handle, "jerzadev");
  assert.equal(cardOf(g, "drake1").post.handle, "JakeRobinsonGov");
});

test("a remembered head a coin still carries keeps leading (a narrative held by an unread coin; a post one coin still links)", () => {
  const N1 = { id: 11, title: "frog king", theme: "animals" };
  const mem = new StoryMemory();
  build([row("a"), row("b"), row("c")], { tags: { a: N1, b: N1, c: N1 }, mem, nowS: NOW_S - 120 });
  // nobody re-read: all three held by the narrative they are tagged with
  let g = build([row("a"), row("b"), row("c")], { answered: () => false, mem, nowS: NOW_S - 60 });
  assert.deepEqual([g.cards.length, g.cards[0].key, g.cards[0].narrative.title, g.stats.headsDropped], [1, "n:11", "frog king", undefined]);
  // a post card: the minor coin still links the post, the runner a post of its own now: the card keeps its key
  const m2 = new StoryMemory(), X = P_JAKE, Y = P_JERZA;
  build([row("p", { mcapUsd: 1_000 }), row("q", { mcapUsd: 90_000 })], { links: { p: X, q: X }, posts: POSTS, mem: m2, nowS: NOW_S - 60 });
  g = build([row("p", { mcapUsd: 1_000 }), row("q", { mcapUsd: 90_000 })], { links: { p: X, q: X }, posts: POSTS, mem: m2 });
  assert.equal(cardOf(g, "q").key, X);
});

test("a narrative head no coin carries any more: a held coin's own post leads the card", () => {
  const N1 = { id: 11, title: "frog king", theme: "animals" }, X = P_JERZA;
  const mem = new StoryMemory();
  // a, b tagged frog king, a also links X; d links X only (untagged): one card under the narrative, d placed there by its post
  build([row("a"), row("b"), row("d")], { tags: { a: N1, b: N1 }, links: { a: X, d: X }, posts: POSTS, mem, nowS: NOW_S - 120 });
  assert.deepEqual([mem.coins.get("d").key, mem.coins.get("d").how], ["n:11", "post"]);
  // a and b are gone; d still links X (its hold stands), nothing carries frog king
  const g = build([row("d")], { links: { d: X }, posts: POSTS, mem });
  const c = cardOf(g, "d");
  assert.deepEqual([c.key, c.kind, c.post?.handle, c.narrative?.title ?? null], [X, "post", "jerzadev", null]);
});

test("held coins only, and their card's story stands no more: the runner's own reason leads, under its own key", () => {
  const N2 = { id: 12, title: "frog queen", theme: "animals" }, X = P_JAKE;
  const mem = new StoryMemory();
  build([row("a")], { links: { a: X }, posts: POSTS, mem, nowS: NOW_S - 180 });
  // b and c join by a frog queen tag shared with a: the card keeps X (placed first); b, c are remembered by the narrative
  build([row("a"), row("b", { mcapUsd: 20_000 }), row("c")], { links: { a: X }, tags: { a: N2, b: N2, c: N2 }, posts: POSTS, mem, nowS: NOW_S - 120 });
  assert.deepEqual([mem.coins.get("b").key, mem.coins.get("b").how], [X, "narrative"]);
  // a is gone, b and c are not read again (unread: their narrative hold stands), nothing labels them now
  const g = build([row("b", { mcapUsd: 20_000 }), row("c")], { posts: POSTS, answered: () => false, mem });
  const c = cardOf(g, "b");
  assert.deepEqual([c.key, c.kind, c.narrative.title, c.post, mints(c.coins)], ["n:12", "narrative", "frog queen", null, ["b", "c"]]);
});

/** The memory of the review case: card A (post @alice) holding x by the narrative 11 ("frog king") it was tagged with. */
const P_ALICE = idAt(NOW_S - 5000, 3);
const ALICE_POSTS = { ...POSTS, [P_ALICE]: { handle: "alice", text: "the frog king returns" } };
const aliceMemory = (atS = NOW_S - 300) => {
  const mem = new StoryMemory();
  mem.load({
    cards: [{ key: P_ALICE, firstAt: atS - 9000, labelAt: atS - 600, seenAt: atS, head: { kind: "post", id: P_ALICE, title: "alice" }, postId: P_ALICE, lead: "w0" }],
    coins: [{ mint: "x", key: P_ALICE, how: "narrative", ref: "frog king", nid: 11, postId: null, parent: null, at: atS - 3000, seenAt: atS }],
  }, atS);
  return mem;
};

test("a dropped story's key never names a card of another head: a held coin joins its reason's live card, and stays out of the old post's card", () => {
  const N1 = { id: 11, title: "frog king", theme: "animals" };
  const mem = aliceMemory();
  // x unread and untagged now (its hold stands); y, z are tagged frog king: the live label n:11
  const answered = (r) => r.mint !== "x";
  const g = build([row("x", { mcapUsd: 50_000 }), row("y"), row("z")], { tags: { y: N1, z: N1 }, posts: ALICE_POSTS, answered, mem });
  assert.equal(g.cards.length, 1, "one frog king card, not two");
  const c = cardOf(g, "x");
  assert.deepEqual([c.key, c.narrative.title, mints(c.coins)], ["n:11", "frog king", ["x", "y", "z"]]);
  assert.equal(g.cards.some((k) => k.key === P_ALICE), false, "no card under the dropped post's key");
  assert.equal(mem.coins.get("x").key, "n:11");
  // later a coin w links post A again: x (does not link A) stays in the frog king card, the @alice card is w's alone
  const g2 = build([row("x", { mcapUsd: 50_000 }), row("y"), row("z"), row("w")], { tags: { y: N1, z: N1 }, links: { w: P_ALICE }, posts: ALICE_POSTS, answered, mem, nowS: NOW_S + 60 });
  assert.deepEqual([cardOf(g2, "x").key, mints(cardOf(g2, "w").coins), cardOf(g2, "w").key], ["n:11", ["w"], P_ALICE]);
});

test("held coins only, the dropped story a post, the reason a narrative with no live label: a card under the narrative's own key, never the dropped key", () => {
  const mem = aliceMemory();
  // x alone, its narrative 11 hold standing, and no live n:11 label: a card under n:11 of its own (the reason's key)
  const g = build([row("x")], { posts: ALICE_POSTS, answered: () => false, mem });
  const c = cardOf(g, "x");
  assert.deepEqual([c.key, c.narrative.title], ["n:11", "frog king"]);
  for (const k of g.cards) assert.notEqual(k.key, P_ALICE);
});

test("a remembered named thing no coin carries: the card is its coins' own story", () => {
  const X = P_JERZA, E = { id: 30, name: "Jensen Huang", kind: "person", how: "ref" };
  const mem = new StoryMemory();
  // e1, e2 carry the thing, e1 links X too; p links X only: the thing leads (its rank), p placed there by its post
  build([row("e1"), row("e2"), row("p", { mcapUsd: 50_000 })], { links: { e1: X, p: X }, posts: POSTS, refs: { e1: [E], e2: [E] }, mem, nowS: NOW_S - 120 });
  assert.deepEqual([mem.coins.get("p").key, mem.coins.get("p").how], ["e:30", "post"]);
  // e1, e2 are gone: p still links X, nothing carries the thing
  const g = build([row("p", { mcapUsd: 50_000 })], { links: { p: X }, posts: POSTS, mem });
  assert.deepEqual([cardOf(g, "p").key, cardOf(g, "p").entity ?? null, cardOf(g, "p").post.handle], [X, null, "jerzadev"]);
});

test("basisShared: a stored header is served only while the card shares a coin, a named thing or a narrative with its basis", () => {
  const prev = { ents: [2], nids: [7], mints: ["a", "b", "c"] };
  assert.equal(basisShared(null, { ents: [], nids: [], mints: ["x"] }), true);
  assert.equal(basisShared(prev, { ents: [], nids: [], mints: ["c", "x"] }), true);
  assert.equal(basisShared(prev, { ents: [2], nids: [], mints: ["x"] }), true);
  assert.equal(basisShared(prev, { ents: [], nids: [7], mints: ["x"] }), true);
  assert.equal(basisShared(prev, { ents: [3], nids: [8], mints: ["x", "y"] }), false);
});
