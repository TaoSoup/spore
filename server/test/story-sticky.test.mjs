// Sticky groups (lib/stories.mjs head 6, lib/story-memory.mjs): once placed, a coin stays in its card while it is listed
// and the reason it was placed for still stands (its post, family, narrative); later information adds coins or merges
// cards (under the older key) but never renames a card; a coin re-read to another narrative or to none is let go; a coin
// placed by name is never remembered; every card coin says why it is there; the post a card shows stays; stickiness
// ends after 60 min unlisted or 6 h without the card's label; memory is bounded; with no memory the grouping is exactly
// what it was. Plain rows and look-ups, a clock in seconds: no index, no sqlite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupStories } from "../lib/stories.mjs";
import { StoryMemory, UNLISTED_S, UNLABELLED_S } from "../lib/story-memory.mjs";

const NOW_S = 1_770_000_000;
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
const row = (mint, o = {}) => ({
  mint, name: `${mint} coin`, symbol: mint, image: `img-${mint}`, createdAt: 1000, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10,
  tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o,
});
const mints = (rows) => rows.map((r) => r.mint);
const N1 = { id: 11, title: "frog king", theme: "animals" }, N2 = { id: 12, title: "frog queen", theme: "animals" }, N3 = { id: 13, title: "toad", theme: "animals" };
const X = idAt(NOW_S - 900, 1), Y = idAt(NOW_S - 800, 2);
const POSTS = { [X]: { handle: "x", text: "frogs are back" }, [Y]: { handle: "y", text: "toads too" } };

/** One build at `nowS` with memory `mem` (null: no memory at all). */
const build = (mem, nowS, rows, { links = {}, tags = {}, posts = POSTS, answered = [] } = {}) => {
  const g = groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: nowS * 1000, tagOf: (r) => tags[r.mint] ?? null,
    answeredOf: (r) => answered.includes(r.mint), ...(mem ? { sticky: mem.view(nowS) } : null) });
  // every build: no card coin without a reason
  assert.equal(g.stats.noWhy, 0);
  for (const c of g.cards) for (const r of c.coins) assert.ok(r.why && typeof r.why.how === "string", `${r.mint} has a why`);
  if (mem) mem.record(g, nowS);
  return g;
};
const whys = (card) => card.coins.map((r) => [r.mint, r.why]);
const shape = (g) => g.cards.map((c) => [c.key, mints(c.coins).sort(), c.keys ?? null]).sort((a, b) => (a[0] < b[0] ? -1 : 1));

test("no memory, or an empty one: the grouping is exactly what it was (the memory's fields aside)", () => {
  const rows = [row("a", { buyers5m: 30 }), row("b"), row("c"), row("n1"), row("n2"), row("loose")];
  const o = { links: { a: X, b: X, c: X }, tags: { c: N1, n1: N1, n2: N1 } };
  const plain = build(null, NOW_S, rows, o);
  const { placed, kept, liveKeys, ...withMem } = build(new StoryMemory(), NOW_S, rows, o);
  assert.deepEqual(withMem, plain);
  assert.deepEqual([[...placed].map(([m, p]) => [m, p.key]).sort(), [...kept.keys()].sort(), [...liveKeys].sort()], [[["a", X], ["b", X], ["c", X], ["n1", "n:11"], ["n2", "n:11"]], [X, "n:11"].sort(), [X, "n:11"].sort()]);
  // what is remembered of each coin: the reason it stands on (c is cut from frog king by the guard: its post holds it)
  assert.deepEqual([placed.get("c"), placed.get("n1")], [
    { key: X, how: "post", ref: "x", nid: 11, postId: X, parent: null },
    { key: "n:11", how: "narrative", ref: "frog king", nid: 11, postId: null, parent: null },
  ]);
  assert.equal("placed" in plain, false);
});

test("a coin re-read to another narrative leaves its card (its reason is gone); one whose tag is unchanged stays, its card keeping its key", () => {
  const mem = new StoryMemory();
  const rows = [row("a"), row("b"), row("c"), row("n1"), row("n2")];
  // first: a, b, c are frog king; n1, n2 untagged and loose
  let g = build(mem, NOW_S, rows, { tags: { a: N1, b: N1, c: N1 } });
  assert.deepEqual([shape(g), mints(g.loose)], [[["n:11", ["a", "b", "c"], null]], ["n1", "n2"]]);
  // then c is re-read as frog queen, with n1 and n2: the tag it was placed for is gone, so it goes where its tag is now
  const later = { tags: { a: N1, b: N1, c: N2, n1: N2, n2: N2 } };
  g = build(mem, NOW_S + 60, rows, later);
  assert.deepEqual(shape(g), [["n:11", ["a", "b"], null], ["n:12", ["c", "n1", "n2"], null]]);
  assert.equal(g.stats.released, 1);
  // b is re-read too: frog king has one coin left and no label any more; a's tag is unchanged, so its card holds it
  // (the story as the memory has it), and the row says so
  g = build(mem, NOW_S + 120, rows, { tags: { a: N1, b: N2, c: N2, n1: N2, n2: N2 } });
  assert.deepEqual(shape(g), [["n:11", ["a"], null], ["n:12", ["b", "c", "n1", "n2"], null]]);
  const k = g.cards.find((c) => c.key === "n:11");
  assert.deepEqual([k.kind, k.narrative.title, whys(k)], ["narrative", "frog king", [["a", { how: "held", ref: "frog king" }]]]);
  assert.ok(!g.liveKeys.has("n:11"));
  assert.equal(mem.coins.get("a").how, "narrative", "a held coin keeps the reason it was first remembered for");
});

test("a remembered coin stays only while its reason stands: unread it stays; answered none, re-tagged or linking another post it is let go", () => {
  const mem = new StoryMemory();
  const rows = [row("a"), row("b"), row("c")];
  build(mem, NOW_S, rows, { tags: { a: N1, b: N1, c: N1 } });
  // nobody re-read but a (unchanged): frog king is below two coins, yet all three are held
  let g = build(mem, NOW_S + 60, rows, { tags: { a: N1 } });
  assert.deepEqual(shape(g), [["n:11", ["a", "b", "c"], null]]);
  assert.deepEqual(whys(g.cards[0]), [["a", { how: "held", ref: "frog king" }], ["b", { how: "held", ref: "frog king" }], ["c", { how: "held", ref: "frog king" }]]);
  // the tagger answers none for b: it is let go
  g = build(mem, NOW_S + 120, rows, { tags: { a: N1 }, answered: ["b"] });
  assert.deepEqual([shape(g), mints(g.loose), g.stats.released], [[["n:11", ["a", "c"], null]], ["b"], 1]);
  // c is re-read to another narrative (alone): let go too
  g = build(mem, NOW_S + 180, rows, { tags: { a: N1, c: N2 }, answered: ["b"] });
  assert.deepEqual([shape(g), mints(g.loose).sort()], [[["n:11", ["a"], null]], ["b", "c"]]);
  // a post card: a coin that links another post now leaves it for that post's card
  const m2 = new StoryMemory(), pr = [row("p"), row("q")];
  build(m2, NOW_S, pr, { links: { p: X, q: X } });
  g = build(m2, NOW_S + 60, pr, { links: { p: X, q: Y } });
  assert.deepEqual([shape(g), g.stats.released], [[[X, ["p"], null], [Y, ["q"], null]].sort((a, b) => (a[0] < b[0] ? -1 : 1)), 1]);
  assert.deepEqual(whys(g.cards.find((c) => c.key === Y)), [["q", { how: "post", ref: "y" }]]);
});

test("a coin placed by name says so on every build, is never remembered, and leaves once the tagger answers none", () => {
  const mem = new StoryMemory();
  const rows = [row("a"), row("b"), row("fk", { name: "Frog King Baby", symbol: "FKB" })];
  const tags = { a: N1, b: N1 };
  for (const t of [NOW_S, NOW_S + 60, NOW_S + 120]) {
    const g = build(mem, t, rows, { tags });
    assert.deepEqual(shape(g), [["n:11", ["a", "b", "fk"], null]]);
    const r = g.cards[0].coins.find((x) => x.mint === "fk");
    assert.deepEqual([r.byName, r.why, g.stats.byName], [true, { how: "name", ref: "frog king" }, 1]);
    assert.deepEqual([g.placed.has("fk"), mem.coins.has("fk")], [false, false], "never remembered");
    assert.deepEqual(g.cards[0].coinsN, 3);
  }
  const g = build(mem, NOW_S + 180, rows, { tags, answered: ["fk"] });
  assert.deepEqual([shape(g), mints(g.loose), g.stats.byName], [[["n:11", ["a", "b"], null]], ["fk"], 0]);
});

test("two cards joined by a new link merge under the older key; keys still list every member story", () => {
  const mem = new StoryMemory();
  const A = [row("a1", { buyers5m: 30 }), row("a2")], B = [row("b1", { buyers5m: 50 }), row("b2", { buyers5m: 40 })];
  const links = { a1: X, a2: X, b1: Y, b2: Y };
  build(mem, NOW_S, A, { links });
  let g = build(mem, NOW_S + 60, [...A, ...B], { links });
  assert.deepEqual(shape(g), [[X, ["a1", "a2"], null], [Y, ["b1", "b2"], null]]);
  // all four coins are tagged toad: a story of its own on each side, so the link holds
  const tags = { a1: N3, a2: N3, b1: N3, b2: N3 };
  assert.deepEqual(shape(build(null, NOW_S + 120, [...A, ...B], { links, tags })), [["n:13", ["a1", "a2", "b1", "b2"], ["n:13", Y, X]]], "without memory the narrative leads");
  g = build(mem, NOW_S + 120, [...A, ...B], { links, tags });
  assert.deepEqual(shape(g), [[X, ["a1", "a2", "b1", "b2"], [X, "n:13", Y]]], "X was placed first: its key leads, toad and Y are parts");
  const c = g.cards[0];
  assert.deepEqual([c.kind, c.post.handle, c.parts.map((p) => [p.key, p.coinsN])], ["post", "x", [[X, 2], ["n:13", 4], [Y, 2]]]);
  // the tags go away again: the memory alone never bridges two posts (lib/stories.mjs 3b), Y's coins are let go from X
  g = build(mem, NOW_S + 180, [...A, ...B], { links });
  assert.deepEqual(shape(g), [[X, ["a1", "a2"], null], [Y, ["b1", "b2"], null]]);
  assert.deepEqual(g.stats.bridges, { cut: 0, held: 2 });
});

test("a lone new link does not glue a coin's prior card to another story (the bridge is cut, nobody moves)", () => {
  const mem = new StoryMemory();
  const rows = [row("a"), row("b"), row("c"), row("p1"), row("p2")];
  build(mem, NOW_S, rows, { tags: { a: N1, b: N1, c: N1 } });
  // c's post is read later; p1 and p2 link it too
  const g = build(mem, NOW_S + 60, rows, { tags: { a: N1, b: N1, c: N1 }, links: { c: X, p1: X, p2: X } });
  assert.deepEqual(shape(g), [[X, ["p1", "p2"], null], ["n:11", ["a", "b", "c"], null]]);
});

test("the post a narrative card shows stays while a coin still links it, whoever has the most buyers", () => {
  const mem = new StoryMemory();
  const tags = { a: N1, b: N1 }, links = { a: X, b: Y };
  let g = build(mem, NOW_S, [row("a", { buyers5m: 30 }), row("b", { buyers5m: 5 })], { tags, links });
  assert.equal(g.cards[0].post.id, X);
  const flipped = [row("a", { buyers5m: 5 }), row("b", { buyers5m: 30 })];
  assert.equal(build(null, NOW_S + 60, flipped, { tags, links }).cards[0].post.id, Y, "without memory: the most-bought coin's post");
  g = build(mem, NOW_S + 60, flipped, { tags, links });
  assert.equal(g.cards[0].post.id, X);
  // the coin that links X leaves the list: the next post takes over
  g = build(mem, NOW_S + 120, [row("b", { buyers5m: 30 }), row("c")], { tags: { b: N1, c: N1 }, links });
  assert.equal(g.cards[0].post.id, Y);
});

test("a post card whose post may no longer be shown holds nothing: its coins are placed afresh", () => {
  const mem = new StoryMemory();
  const rows = [row("a"), row("b"), row("c")];
  build(mem, NOW_S, rows, { links: { a: X, b: X, c: X } });
  const g = build(mem, NOW_S + 60, rows, { links: { a: X, b: X, c: X }, posts: {} });
  assert.deepEqual([g.cards.length, mints(g.loose), g.stats.released], [0, ["a", "b", "c"], 3]);
});

test("stickiness ends: a coin unlisted for 60 min is placed afresh; a card whose key had no label for 6 h lets its coins go", () => {
  const mem = new StoryMemory();
  const rows = [row("a"), row("b"), row("c")];
  build(mem, NOW_S, rows, { tags: { a: N1, b: N1, c: N1 } });
  // c is off the list for over an hour, then comes back tagged frog queen with two others: it goes there
  build(mem, NOW_S + 60, rows.slice(0, 2), { tags: { a: N1, b: N1 } });
  let t = NOW_S + 60 + UNLISTED_S - 30;
  build(mem, t, rows.slice(0, 2), { tags: { a: N1, b: N1 } });
  t += 60;
  assert.equal(mem.coins.has("c"), false);
  const back = [...rows, row("n1"), row("n2")], tags = { a: N1, b: N1, c: N2, n1: N2, n2: N2 };
  assert.deepEqual(shape(build(mem, t, back, { tags })), [["n:11", ["a", "b"], null], ["n:12", ["c", "n1", "n2"], null]]);
  // frog king loses its label (a and b re-read as nothing) but they stay listed: held together for 6 h, then let go
  const t2 = t + 60;
  let g = build(mem, t2, back, { tags: { c: N2, n1: N2, n2: N2 } });
  assert.deepEqual(shape(g), [["n:11", ["a", "b"], null], ["n:12", ["c", "n1", "n2"], null]]);
  for (let s = t2 + 1800; s < t + UNLABELLED_S; s += 1800) build(mem, s, back, { tags: { c: N2, n1: N2, n2: N2 } });
  g = build(mem, t + UNLABELLED_S + 60, back, { tags: { c: N2, n1: N2, n2: N2 } });
  assert.deepEqual([shape(g), mints(g.loose)], [[["n:12", ["c", "n1", "n2"], null]], ["a", "b"]]);
});

test("memory is bounded: least recently refreshed coins and cards go first; the header coin is kept per card", () => {
  const mem = new StoryMemory({ coinsMax: 4, cardsMax: 2 });
  build(mem, NOW_S, [row("a"), row("b")], { tags: { a: N1, b: N1 } });
  build(mem, NOW_S + 10, [row("c"), row("d")], { tags: { c: N2, d: N2 } });
  mem.setLead("n:12", "d");
  build(mem, NOW_S + 20, [row("e"), row("f")], { tags: { e: N3, f: N3 } });
  assert.deepEqual([[...mem.cards.keys()], [...mem.coins.keys()]], [["n:12", "n:13"], ["c", "d", "e", "f"]]);
  assert.deepEqual([mem.leadOf("n:12"), mem.leadOf("n:11"), mem.leadOf("n:13")], ["d", null, null]);
  mem.setLead("gone", "x");
  assert.equal(mem.cards.has("gone"), false);
});

test("one key, one card: a prior card whose coins moved on and new coins under its key's live label come out as one card", () => {
  const mem = new StoryMemory();
  const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
  let g = build(mem, NOW_S, rows, { tags: { a: N1, b: N1, c: N1 } });
  assert.deepEqual(shape(g), [["n:11", ["a", "b", "c"], null]]);
  // a, b, c not read again (held by their card); d, e new under frog king: the held card and frog king's live label
  // share key n:11
  g = build(mem, NOW_S + 60, rows, { tags: { d: N1, e: N1 } });
  const keys = g.cards.map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length, `no key twice: ${JSON.stringify(shape(g))}`);
  assert.deepEqual(shape(g), [["n:11", ["a", "b", "c", "d", "e"], null]]);
  assert.deepEqual([...g.placed.values()].map((p) => p.key), ["n:11", "n:11", "n:11", "n:11", "n:11"]);
  // and the next build agrees
  assert.deepEqual(shape(build(mem, NOW_S + 120, rows, { tags: { d: N1, e: N1 } })), [["n:11", ["a", "b", "c", "d", "e"], null]]);
  // a, b, c re-read as frog queen: their reason is gone, they go there
  assert.deepEqual(shape(build(mem, NOW_S + 180, rows, { tags: { a: N2, b: N2, c: N2, d: N1, e: N1 } })), [["n:11", ["d", "e"], null], ["n:12", ["a", "b", "c"], null]]);
});

test("family holds: a family remembered beside its chosen post leaves it once no coin of the family links that post; a wide parent holds nothing", () => {
  const P = "P1", Z = idAt(NOW_S - 700, 3);
  const posts = { ...POSTS, [Z]: { handle: "z", text: "the family's post" } };
  const wakes = new Map([[P, { mint: P, symbol: "PONE", image: null, startedAt: NOW_S - 600, postId: Z }]]);
  const run = (mem, nowS, rows, links, wideOf) => {
    const g = groupStories({ rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, wakes, nowMs: nowS * 1000, ...(wideOf ? { wideOf } : null), ...(mem ? { sticky: mem.view(nowS) } : null) });
    assert.equal(g.stats.noWhy, 0);
    if (mem) mem.record(g, nowS);
    return g;
  };
  const fam = (m, o = {}) => row(m, { parent: { mint: P, symbol: "PONE", image: null }, ...o });
  const all = [fam("a", { buyers5m: 30 }), fam("b"), fam("c"), row("d", { buyers5m: 5 })];
  const mem = new StoryMemory();
  // a (a child) and d (no relation) link Z: the family sides with Z, b and c come along
  const g1 = run(mem, NOW_S, all, { a: Z, d: Z });
  assert.deepEqual(shape(g1), [[Z, ["a", "b", "c", "d"], [Z, P]]]);
  // a leaves the page: no coin of the family links Z any more, so b and c are not held beside d's post
  const rest = all.filter((r) => r.mint !== "a");
  const g2 = run(mem, NOW_S + 60, rest, { d: Z });
  assert.deepEqual(shape(g2), [[Z, ["d"], null], [P, ["b", "c"], null]]);
  assert.deepEqual(shape(g2), shape(run(null, NOW_S + 60, rest, { d: Z })), "the same as with no memory");
  // a family held under its own key, then counted wide: released, nothing glues
  const mem2 = new StoryMemory();
  const own = [fam("b"), fam("c")];
  assert.deepEqual(shape(run(mem2, NOW_S, own, {})), [[P, ["b", "c"], null]]);
  const g3 = run(mem2, NOW_S + 60, own, {}, (m) => m === P);
  assert.deepEqual([g3.cards.length, mints(g3.loose).sort()], [0, ["b", "c"]]);
});

test("a held coin leaves a card where nobody carries the reason it was remembered for (the Dec 4 'jewdog' on Ni Hao Cat)", () => {
  // b (frog king, and it names Hanukkah) bridged j (names Hanukkah only, answered none) into the frog king card; j was
  // remembered there for Hanukkah. Once b is gone nobody else on that card carries Hanukkah: j is let go, not held under
  // frog king; when another coin carries Hanukkah elsewhere, j goes with it.
  const HK = { id: 40, name: "Hanukkah", kind: "event", how: "ref" };
  const run = (mem, nowS, rows, tags, refs) => {
    const g = groupStories({ rows, postIdOf: () => null, postOf: () => null, nowMs: nowS * 1000, tagOf: (r) => tags[r.mint] ?? null, answeredOf: () => true,
      sticky: mem.view(nowS), links: { refsOf: (r) => refs[r.mint] ?? [], specific: () => true, startedOf: () => null } });
    assert.equal(g.stats.noWhy, 0);
    mem.record(g, nowS);
    return g;
  };
  const mem = new StoryMemory();
  const tags = { n1: N1, n2: N1, b: N1 };
  let g = run(mem, NOW_S, [row("n1"), row("n2"), row("b"), row("j")], tags, { b: [HK], j: [HK] });
  assert.deepEqual(shape(g), [["n:11", ["b", "j", "n1", "n2"], ["n:11", "e:40"]]]);
  assert.deepEqual(whys(g.cards[0]).find(([m]) => m === "j")[1], { how: "entity", ref: "Hanukkah" });
  assert.deepEqual([mem.coins.get("j").key, mem.coins.get("j").how, mem.coins.get("j").eid], ["n:11", "entity", 40]);
  // b leaves: j still names Hanukkah (its own reason stands) but no coin of frog king does
  g = run(mem, NOW_S + 60, [row("n1"), row("n2"), row("j")], tags, { j: [HK] });
  assert.deepEqual([shape(g), mints(g.loose)], [[["n:11", ["n1", "n2"], null]], ["j"]]);
  assert.equal(g.stats.released, 1);
  // another coin names Hanukkah now: j goes with it, frog king stays as it was
  g = run(mem, NOW_S + 120, [row("n1"), row("n2"), row("j"), row("k")], tags, { j: [HK], k: [HK] });
  assert.deepEqual(shape(g), [["e:40", ["j", "k"], null], ["n:11", ["n1", "n2"], null]]);
});
