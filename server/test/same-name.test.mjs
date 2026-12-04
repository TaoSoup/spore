// Same-name coins on one card (lib/stories.mjs, SAME_NAME, docs/SAME-NAME-SPEC.md): coins with the same name and ticker
// (twinKey) carry the label "w:<name>|<ticker>", guarded like a narrative in step 3 (one pair never glues two stories of
// 2+ other coins each; two pairs do) and strong in 3b (a coin alone on its own post joins its namesake). A card held by
// nothing else is a "narrative" card under the w: key with `twin`; its coins say why ("twin"). Dust makes no label.
// shadow returns the page exactly as off and only counts. Plain rows and look-ups: no index, no sqlite, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupStories, twinKey, storyKey, parseStoryKey, KIND_RANK } from "../lib/stories.mjs";
import { twinHeader } from "../lib/coin-lines.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";

const NOW_S = 1_796_049_653;
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
const row = (mint, o = {}) => ({
  mint, name: `${mint} coin`, symbol: mint.toUpperCase(), image: `img-${mint}`, createdAt: NOW_S - 1200, firstSeenAt: null, mcapUsd: 3_000, priceUsd: 0.000003, buyers5m: 3,
  tf: { p0: 0.000002, chg: 25, volUsd: 900, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o,
});
const N1 = { id: 1, title: "AI agents", theme: "ai" }, N2 = { id: 2, title: "Dogs", theme: "animals" };
const build = (rows, { links = {}, posts = {}, tags = {}, creators = {}, sameName = "on", mem = null } = {}) => {
  const g = groupStories({
    rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: NOW_S * 1000, tagOf: (r) => tags[r.mint] ?? null, answeredOf: () => true, keepAll: true,
    creatorOf: (r) => creators[r.mint] ?? null, ...(sameName != null ? { sameName } : null), ...(mem ? { sticky: mem.view(NOW_S) } : null),
  });
  assert.equal(g.stats.noWhy, 0);
  return g;
};
const cardOf = (g, mint) => g.cards.find((c) => c.coins.some((r) => r.mint === mint || r.copies?.some((x) => x.mint === mint))) ?? null;
const rowIn = (g, mint) => cardOf(g, mint)?.coins.find((r) => r.mint === mint) ?? null;
const mints = (rows) => rows.map((r) => r.mint).sort();
/** The grouping without its counters (what the page is made of). */
const body = (g) => { const { stats, ...rest } = g; const { sameName, ...s } = stats; return { ...rest, stats: s }; };

test("1. a loose coin joins its namesake's 3-coin narrative card: one card of 4, the loose coin's why is twin", () => {
  const rows = [row("a", { buyers5m: 9 }), row("b"), row("c", { name: "Falcon", symbol: "FALCON" }), row("z", { name: "Falcon", symbol: "FALCON" })];
  const tags = { a: N1, b: N1, c: N1 };
  const off = build(rows, { tags, sameName: "off" });
  assert.deepEqual([off.cards.length, off.cards[0].coinsN, mints(off.loose)], [1, 3, ["z"]]);
  const g = build(rows, { tags });
  assert.equal(g.cards.length, 1);
  const [card] = g.cards;
  assert.deepEqual([card.key, card.kind, card.coinsN, mints(card.coins), card.keys], ["n:1", "narrative", 4, ["a", "b", "c", "z"], ["n:1", "w:falcon|falcon"]]);
  assert.deepEqual(rowIn(g, "z").why, { how: "twin", ref: "Falcon" });
  assert.deepEqual(rowIn(g, "c").why, { how: "narrative", ref: "AI agents" }, "a narrative comes first by precedence");
  assert.equal(card.twin, undefined, "a narrative heads the card: the twins are just coins in it");
  assert.deepEqual(g.stats.sameName, { mode: "on", groups: 1, guardCut: 0, nameOnly: 0 });
});

test("2. two single-coin post cards with the same name and ticker join: head is the more-bought coin's post, keys list both posts and the w: key", () => {
  const P1 = idAt(NOW_S - 600, 1), P2 = idAt(NOW_S - 500, 2);
  const posts = { [P1]: { handle: "first", text: "tima is here" }, [P2]: { handle: "second", text: "tima again" } };
  const rows = [row("s1", { name: "Tima", symbol: "TIMA", buyers5m: 2 }), row("s2", { name: "Tima", symbol: "TIMA", buyers5m: 9 })];
  const links = { s1: P1, s2: P2 };
  assert.equal(build(rows, { links, posts, sameName: "off" }).cards.length, 2);
  const g = build(rows, { links, posts });
  assert.equal(g.cards.length, 1);
  const [card] = g.cards;
  assert.deepEqual([card.kind, card.key, card.post.handle, card.keys, mints(card.coins)], ["post", P2, "second", [P2, P1, "w:tima|tima"], ["s1", "s2"]]);
  assert.deepEqual(card.parts.map((p) => [p.kind, p.title]), [["post", "second"], ["post", "first"], ["twin", "Tima"]]);
  assert.deepEqual([rowIn(g, "s1").why, rowIn(g, "s2").why], [{ how: "post", ref: "first" }, { how: "post", ref: "second" }]);
});

test("3. two loose twins the tagger answered none for: one w: card headed by the server's counted line", () => {
  const rows = [row("m1", { name: "MicroDuck", symbol: "MDUCK", buyers5m: 7 }), row("m2", { name: "Microduck", symbol: "mduck", buyers5m: 2 })];
  assert.deepEqual(build(rows, { sameName: "off" }).cards, []);
  const g = build(rows, { creators: { m1: "dep1", m2: "dep2" } });
  assert.equal(g.cards.length, 1);
  const [card] = g.cards;
  assert.deepEqual([card.kind, card.key, card.narrative, card.twin, card.keys], ["narrative", "w:microduck|mduck", { id: 0, title: "MicroDuck", theme: "other", newCoins1h: 0 }, { name: "MicroDuck", symbol: "MDUCK", coinsN: 2, deployers: 2 }, undefined]);
  assert.deepEqual(rowIn(g, "m2").why, { how: "twin", ref: "MicroDuck" }, "the name as the most-bought coin wrote it");
  assert.deepEqual(twinHeader(card.twin), { subject: "MicroDuck", happened: "2 coins with this name and ticker, from 2 deployers", kind: "thin", by: "server", quote: false, chips: [] });
  assert.equal(twinHeader({ ...card.twin, deployers: 1 }).happened, "2 coins with this name and ticker, from 1 deployer");
  assert.equal(twinHeader({ ...card.twin, deployers: 0 }).happened, "2 coins with this name and ticker");
  assert.equal(twinHeader({ ...card.twin, coinsN: 1 }), null);
  // a tagged namesake gives the card its narrative id and theme, the name stays the title
  const t = build(rows, { tags: { m2: N2 } }).cards[0];
  assert.deepEqual([t.key, t.narrative], ["w:microduck|mduck", { id: 2, title: "MicroDuck", theme: "animals", newCoins1h: 0 }]);
});

test("4. one twin pair across two post cards of 3+ other coins each: not merged, the pair stays apart, counted as guardCut", () => {
  const P1 = idAt(NOW_S - 600, 1), P2 = idAt(NOW_S - 500, 2);
  const posts = { [P1]: { handle: "one", text: "block inu one" }, [P2]: { handle: "two", text: "block inu two" } };
  const rows = [row("a1"), row("a2"), row("a3"), row("A", { name: "Block Inu", symbol: "BLOCK" }), row("b1"), row("b2"), row("b3"), row("B", { name: "Block Inu", symbol: "BLOCK" })];
  const links = { a1: P1, a2: P1, a3: P1, A: P1, b1: P2, b2: P2, b3: P2, B: P2 };
  const g = build(rows, { links, posts });
  assert.deepEqual(g.cards.map((c) => [c.key, c.coinsN]).sort(), [[P1, 4], [P2, 4]].sort());
  assert.deepEqual([rowIn(g, "A").why.how, rowIn(g, "B").why.how], ["post", "post"]);
  assert.deepEqual(g.stats.sameName, { mode: "on", groups: 1, guardCut: 1, nameOnly: 0 });
  assert.deepEqual(body(g), body(build(rows, { links, posts, sameName: "off" })), "the page is what it is without the switch");
});

// the narrative guard reads the other labels without the same-name ones: the pair is no lone bridge of n:1 / n:2, so
// each coin keeps its own card; only the same-name label is cut
test("4b. one twin pair across two narrative cards of 3+ other coins each: not merged, the pair stays in its cards", () => {
  const rows = [row("a1"), row("a2"), row("a3"), row("A", { name: "Block Inu", symbol: "BLOCK" }), row("b1"), row("b2"), row("b3"), row("B", { name: "Block Inu", symbol: "BLOCK" })];
  const tags = { a1: N1, a2: N1, a3: N1, A: N1, b1: N2, b2: N2, b3: N2, B: N2 };
  const g = build(rows, { tags });
  assert.deepEqual(g.cards.map((c) => [c.key, c.coinsN]).sort(), [["n:1", 4], ["n:2", 4]]);
  assert.deepEqual([rowIn(g, "A").why.how, rowIn(g, "B").why.how], ["narrative", "narrative"]);
  assert.deepEqual(g.stats.sameName, { mode: "on", groups: 1, guardCut: 1, nameOnly: 0 });
  assert.deepEqual(body(g), body(build(rows, { tags, sameName: "off" })), "the page is what it is without the switch");
});

test("5. two twin pairs between the same two cards merge them", () => {
  const rows = [row("a1"), row("a2"), row("A1", { name: "Falcon", symbol: "FALCON" }), row("A2", { name: "So Did Jesus", symbol: "JESUS" }),
    row("b1"), row("b2"), row("B1", { name: "Falcon", symbol: "FALCON" }), row("B2", { name: "So Did Jesus", symbol: "JESUS" })];
  const tags = { a1: N1, a2: N1, A1: N1, A2: N1, b1: N2, b2: N2, B1: N2, B2: N2 };
  assert.equal(build(rows, { tags, sameName: "off" }).cards.length, 2);
  const g = build(rows, { tags });
  assert.equal(g.cards.length, 1);
  assert.deepEqual([g.cards[0].coinsN, g.cards[0].keys.slice(0, 2).sort(), g.stats.sameName.guardCut], [8, ["n:1", "n:2"], 0]);
});

test("6. twins priced in different parents join; a coin of another name with the same ticker does not, and is not counted", () => {
  const rows = [row("x", { name: "Suzy", symbol: "SUZY", parent: { mint: "P1", symbol: "SOL1" } }), row("y", { name: "Suzy", symbol: "SUZY", parent: { mint: "P2", symbol: "USD1" } }),
    row("z", { name: "หมูชาซู", symbol: "SUZY" })];
  const g = build(rows);
  assert.deepEqual([g.cards.length, g.cards[0].key, mints(g.cards[0].coins), mints(g.loose)], [1, "w:suzy|suzy", ["x", "y"], ["z"]]);
  assert.equal(g.stats.sameName.nameOnly, 0, "same ticker, other name: neither joined nor counted");
  // the same name on two tickers: not joined, counted
  const n = build([row("z1", { name: "Zatoshi", symbol: "ZAT" }), row("z2", { name: "Zatoshi", symbol: "ZIT" })]);
  assert.deepEqual([n.cards.length, n.stats.sameName], [0, { mode: "on", groups: 0, guardCut: 0, nameOnly: 1 }]);
});

test("7. a dust twin stays dust and makes no label; a dust copy of a card coin still folds under it (5b)", () => {
  const dust = { tf: { p0: 0.000002, chg: 0, volUsd: 1, buys: 9, sells: 0, buyers: 9, holding: 9 } };
  const g = build([row("f1", { name: "Falcon", symbol: "FALCON" }), row("f2", { name: "Falcon", symbol: "FALCON", ...dust })]);
  assert.deepEqual([g.cards.length, mints(g.loose), g.dust.map((r) => [r.mint, r.reason]), g.stats.sameName.groups], [0, ["f1"], [["f2", "tiny"]], 0]);
  // two live twins make the card; a dust namesake with another image stays dust, one with a card coin's ticker and image is its copy
  const h = build([row("f1", { name: "Falcon", symbol: "FALCON" }), row("f3", { name: "Falcon", symbol: "FALCON" }), row("f2", { name: "Falcon", symbol: "FALCON", ...dust }),
    row("f4", { name: "Falcon", symbol: "FALCON", image: "img-f1", ...dust })]);
  const [card] = h.cards;
  assert.deepEqual([h.cards.length, card.coinsN, mints(h.dust), rowIn(h, "f1").copies.map((c) => [c.mint, c.dust])], [1, 2, ["f2"], [["f4", "tiny"]]]);
});

test("8. the key: OP_CAT / OPCAT are one; Thai keeps its marks; a 1-character name or no ticker gives none; w: keys have no series", () => {
  assert.equal(twinKey({ name: "OP_CAT", symbol: "OP_CAT" }), "w:opcat|opcat");
  assert.equal(twinKey({ name: "OP_CAT", symbol: "$OPCAT" }), twinKey({ name: "OP_CAT", symbol: "OP_CAT" }));
  assert.equal(twinKey({ name: "ＦＡＬＣＯＮ", symbol: "Falcon" }), "w:falcon|falcon", "NFKC folds full-width letters");
  const thai = twinKey({ name: "หมูชาซู", symbol: "SUZY" });
  assert.equal(thai, "w:หมูชาซู|suzy");
  assert.ok(thai.includes("ู"), "the vowel sign (a combining mark) stays");
  assert.notEqual(thai, twinKey({ name: "Suzy", symbol: "SUZY" }));
  for (const r of [{ name: "X", symbol: "X" }, { name: "$", symbol: "DOLLAR" }, { name: "Falcon", symbol: "" }, { name: "Falcon", symbol: "$_" }, { name: null, symbol: "A" }, null]) assert.equal(twinKey(r), null, JSON.stringify(r));
  assert.equal(twinKey({ name: "Hi", symbol: "H" }), "w:hi|h");
  assert.deepEqual([storyKey("twin", "falcon|falcon"), parseStoryKey("w:falcon|falcon")], ["w:falcon|falcon", null]);
  assert.ok(KIND_RANK.post < KIND_RANK.twin && KIND_RANK.twin < KIND_RANK.family);
});

test("9. shadow: the grouping is exactly off's (with and without memory) and the counters are filled", () => {
  const P1 = idAt(NOW_S - 600, 1), P2 = idAt(NOW_S - 500, 2);
  const posts = { [P1]: { handle: "first", text: "tima is here" }, [P2]: { handle: "second", text: "tima again" } };
  const rows = [row("a", { buyers5m: 9 }), row("b"), row("c", { name: "Falcon", symbol: "FALCON" }), row("z", { name: "Falcon", symbol: "FALCON" }),
    row("s1", { name: "Tima", symbol: "TIMA", buyers5m: 2 }), row("s2", { name: "Tima", symbol: "TIMA", buyers5m: 9 })];
  const o = { tags: { a: N1, b: N1, c: N1 }, links: { s1: P1, s2: P2 }, posts };
  const off = build(rows, { ...o, sameName: "off" }), sh = build(rows, { ...o, sameName: "shadow" });
  assert.equal(off.stats.sameName, undefined);
  assert.deepEqual(body(sh), body(off));
  assert.deepEqual(sh.stats.sameName, {
    mode: "shadow", groups: 2, coinsWouldMove: 1, cardsWouldMerge: 1, guardCut: 0, nameOnly: 0,
    last: [{ key: "w:falcon|falcon", from: ["n:1", "loose"], to: "n:1", coins: ["c", "z"] }, { key: "w:tima|tima", from: [P1, P2], to: P2, coins: ["s1", "s2"] }],
  });
  // with a memory: both read it as it is, neither records
  const mem = new StoryMemory();
  mem.record(build(rows, { ...o, sameName: "off", mem }), NOW_S);
  const offM = build(rows, { ...o, sameName: "off", mem }), shM = build(rows, { ...o, sameName: "shadow", mem });
  assert.deepEqual(body(shM), body(offM));
  assert.equal(shM.stats.sameName.groups, 2);
  // nothing to count: still filled, nothing listed
  assert.deepEqual(build([row("a")], { sameName: "shadow" }).stats.sameName, { mode: "shadow", groups: 0, coinsWouldMove: 0, cardsWouldMerge: 0, guardCut: 0, nameOnly: 0, last: [] });
});

test("10. off (the default) is the grouping without the switch: twins stay apart, no counters", () => {
  const rows = [row("c", { name: "Falcon", symbol: "FALCON" }), row("z", { name: "Falcon", symbol: "FALCON" }), row("a"), row("b")];
  const tags = { a: N1, b: N1, c: N1 };
  const none = build(rows, { tags, sameName: null }), off = build(rows, { tags, sameName: "off" });
  assert.deepEqual(none, off);
  assert.deepEqual([off.cards.map((c) => c.key), mints(off.loose), off.stats.sameName], [["n:1"], ["z"], undefined]);
  assert.deepEqual(build(rows, { tags, sameName: "bogus" }), off, "anything but shadow or on is off");
});

test("memory: a coin placed for its same name is remembered as twin and held while its namesake is on the page", () => {
  const rows = [row("m1", { name: "Microduck", symbol: "MDUCK", buyers5m: 7 }), row("m2", { name: "Microduck", symbol: "MDUCK", buyers5m: 2 })];
  const mem = new StoryMemory();
  const g = build(rows, { mem });
  mem.record(g, NOW_S);
  assert.deepEqual([g.placed.get("m2").how, g.placed.get("m2").ref, g.placed.get("m2").key], ["twin", "microduck|mduck", "w:microduck|mduck"]);
  assert.deepEqual(build(rows, { mem }).cards.map((c) => [c.key, c.coinsN]), [["w:microduck|mduck", 2]]);
  // its namesake gone: the reason no longer stands, the coin is placed afresh (loose)
  const alone = build([rows[1]], { mem });
  assert.deepEqual([alone.cards.length, mints(alone.loose), alone.stats.released], [0, ["m2"], 1]);
});
