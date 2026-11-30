// Story links (lib/story-links.mjs, docs/STORY-LINKS-SPEC.md P3) through lib/stories.mjs groupStories: a specific named
// thing two coins carry and a parent's children launched during its story join cards; an umbrella thing joins nothing;
// one shared thing never glues two stories of 2+ coins (the chaining guard), two independent links do; every card coin
// says why. The WLFI fixture is the Nov 28 page: the story was split over four cards. Plain rows, fake look-ups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupStories, parseStoryKey, storyKey, KIND_RANK } from "../lib/stories.mjs";
import { linkLabels, diffGroupings } from "../lib/story-links.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";
import { coinStoryLine } from "../lib/coin-lines.mjs";

const NOW_S = 1_770_000_000;
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
const row = (mint, o = {}) => ({
  mint, name: `${mint} coin`, symbol: mint.toUpperCase(), image: `img-${mint}`, createdAt: NOW_S - 7200, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10,
  tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o,
});
const P_ZILLA = idAt(NOW_S - 900, 1), P_SETH = idAt(NOW_S - 800, 2), P_A = idAt(NOW_S - 700, 3), P_B = idAt(NOW_S - 600, 4);
const POSTS = { [P_ZILLA]: { handle: "coffeezilla", text: "World Liberty Financial insiders sold" }, [P_SETH]: { handle: "sethmeyers", text: "I am not corrupt" }, [P_A]: { handle: "aa", text: "story a" }, [P_B]: { handle: "bb", text: "story b" } };
// entities: 1 USD1 stablecoin, 2 World Liberty Financial, 4 WLFI, 9 Bitcoin (umbrella), 10 Christmas (umbrella), 20/21 specific things
const ENT = { 1: "USD1 stablecoin", 2: "World Liberty Financial", 4: "WLFI", 9: "Bitcoin", 10: "Christmas", 20: "Acme Robot", 21: "Acme Labs" };
const ref = (id, how = "ref") => ({ id, name: ENT[id], kind: "org", how });
const UMBRELLA = new Set([9, 10]);

const build = (rows, { links = {}, refs = {}, tags = {}, started = {}, mem = null, nowS = NOW_S, withLinks = true } = {}) => {
  const g = groupStories({
    rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => POSTS[id] ?? null, nowMs: nowS * 1000, tagOf: (r) => tags[r.mint] ?? null, answeredOf: () => true, keepAll: true,
    ...(mem ? { sticky: mem.view(nowS) } : null),
    ...(withLinks ? { links: { refsOf: (r) => refs[r.mint] ?? [], specific: (id) => !UMBRELLA.has(id), startedOf: (m) => started[m] ?? null } } : null),
  });
  assert.equal(g.stats.noWhy, 0, "no card coin without a why");
  for (const c of g.cards) for (const r of c.coins) assert.ok(r.why && typeof r.why.how === "string", `${r.mint} has a why`);
  if (mem) mem.record(g, nowS);
  return g;
};
const cardOf = (g, mint) => g.cards.find((c) => c.coins.some((r) => r.mint === mint || r.copies?.some((x) => x.mint === mint))) ?? null;
const whyOf = (g, mint) => cardOf(g, mint)?.coins.find((r) => r.mint === mint)?.why ?? null;

// The Nov 28 page: the Coffeezilla post card ($WLFI "We Literally Fuck Investors", $tremp), two loose USD1 parodies, a
// child of $WLFI launched during the story; a $BTC and an $XMAS parody beside real Bitcoin and Christmas stories.
const wlfi = () => {
  const rows = [
    row("wlfi", { name: "We Literally Fuck Investors", symbol: "WLFI", buyers5m: 40 }), row("tremp", { name: "tremp", symbol: "tremp" }),
    row("usd1a", { name: "Useless Shitty Dollar 1", symbol: "USD1" }), row("usd1b", { name: "United States Dog Shit 1", symbol: "USD1" }),
    row("kid", { name: "I Am Not Corrupt", symbol: "TRUMP", parent: { mint: "wlfi", symbol: "WLFI" }, createdAt: NOW_S - 600 }),
    row("btcp", { name: "Big Titty Coin", symbol: "BTC" }), row("btc1", { name: "Bitcoin pizza", symbol: "PIZZA" }), row("btc2", { name: "Satoshi", symbol: "SATO" }),
    row("xmasp", { name: "Xtra Massive Ass Season", symbol: "XMAS" }), row("x1", { name: "Santa", symbol: "SANTA" }), row("x2", { name: "Elf", symbol: "ELF" }),
  ];
  const BTC = { id: 31, title: "bitcoin", theme: "crypto native" }, XM = { id: 32, title: "christmas", theme: "culture & memes" };
  return {
    rows,
    links: { wlfi: P_ZILLA, tremp: P_ZILLA },
    tags: { btc1: BTC, btc2: BTC, x1: XM, x2: XM },
    refs: {
      // $tremp names World Liberty Financial through the post it links (the tagger reads the linked post's text)
      wlfi: [ref(4, "parody"), ref(2, "parody")], tremp: [ref(2)], usd1a: [ref(1, "parody"), ref(2, "parody")], usd1b: [ref(1, "parody"), ref(2, "parody")],
      btcp: [ref(9, "parody")], btc1: [ref(9)], btc2: [ref(9)], xmasp: [ref(10, "parody")], x1: [ref(10)], x2: [ref(10)],
    },
    started: { wlfi: NOW_S - 3600 },
  };
};

test("keys: e:<id> and c:<mint> are story keys with no series of their own; the precedence puts a named thing between narratives and posts", () => {
  assert.equal(storyKey("entity", 5), "e:5");
  assert.equal(storyKey("child", "So11111111111111111111111111111111111111112"), "c:So11111111111111111111111111111111111111112");
  assert.equal(parseStoryKey("e:5"), null);
  assert.equal(parseStoryKey("c:So11111111111111111111111111111111111111112"), null);
  assert.ok(KIND_RANK.subject < KIND_RANK.narrative && KIND_RANK.narrative < KIND_RANK.entity && KIND_RANK.entity < KIND_RANK.post && KIND_RANK.post < KIND_RANK.family && KIND_RANK.family < KIND_RANK.child);
});

test("WLFI: the post card, both USD1 parodies and the WLFI child end in one card; BTC and XMAS parodies stay out", () => {
  const f = wlfi();
  const g = build(f.rows, f);
  const c = cardOf(g, "wlfi");
  assert.deepEqual(c.coins.map((r) => r.mint).sort(), ["kid", "tremp", "usd1a", "usd1b", "wlfi"]);
  assert.equal(c.key, "e:2", "led by the named thing most of its coins carry");
  assert.equal(c.kind, "narrative");
  assert.deepEqual(c.entity, { id: 2, name: "World Liberty Financial", kind: "org" });
  assert.equal(c.narrative.title, "World Liberty Financial");
  assert.equal(c.narrative.theme, "other");
  assert.ok(c.keys.includes(P_ZILLA) && c.keys.includes("c:wlfi"));
  assert.deepEqual(c.parts.map((p) => p.kind).sort(), ["child", "entity", "entity", "post"]);
  assert.deepEqual(whyOf(g, "wlfi"), { how: "parody", ref: "World Liberty Financial" });
  assert.deepEqual(whyOf(g, "tremp"), { how: "entity", ref: "World Liberty Financial" }, "a named thing ranks before a post");
  assert.equal(whyOf(g, "usd1a").how, "parody");
  assert.deepEqual(whyOf(g, "kid"), { how: "child", ref: "WLFI" });
  // umbrellas link nothing: the parodies are loose, the real stories keep their own cards
  assert.ok(g.loose.some((r) => r.mint === "btcp") && g.loose.some((r) => r.mint === "xmasp"));
  assert.equal(cardOf(g, "btc1").key, "n:31");
  assert.equal(cardOf(g, "x1").key, "n:32");
  assert.equal(g.stats.links.umbrella, 2);
  assert.equal(g.stats.links.child, 1);
  // a BTC parody's line is a fact about its ticker
  assert.equal(coinStoryLine({ read: true, line: null }, { name: "Big Titty Coin", symbol: "BTC", parody: { ticker: "BTC" } }).happened, "Ticker BTC re-expanded as a joke name");
});

test("without links the same page is four cards' worth of pieces: links=null leaves the grouping exactly as before", () => {
  const f = wlfi();
  const a = build(f.rows, { ...f, withLinks: false });
  const { stats: sa, ...ra } = a;
  const { stats: sb, ...rb } = groupStories({ rows: f.rows, postIdOf: (r) => f.links[r.mint] ?? null, postOf: (id) => POSTS[id] ?? null, nowMs: NOW_S * 1000, tagOf: (r) => f.tags[r.mint] ?? null, answeredOf: () => true, keepAll: true });
  assert.deepEqual(ra, rb);
  assert.equal(sa.links, undefined);
  assert.ok(a.loose.some((r) => r.mint === "usd1a"), "the USD1 parodies were loose");
  assert.equal(cardOf(a, "wlfi").key, P_ZILLA);
});

test("the child link needs the parent's story start: launched before it, or no start known, no label", () => {
  const f = wlfi();
  const early = f.rows.map((r) => (r.mint === "kid" ? { ...r, createdAt: NOW_S - 9000 } : r));
  assert.ok(build(early, f).loose.some((r) => r.mint === "kid"));
  assert.ok(build(f.rows, { ...f, started: {} }).loose.some((r) => r.mint === "kid"));
  // a remembered card's first placement stands in for the start (no persisted story yet)
  const mem = new StoryMemory();
  build(f.rows, { ...f, started: {}, mem, nowS: NOW_S - 1200 });
  const g = build(f.rows, { ...f, started: {}, mem });
  assert.equal(cardOf(g, "kid")?.key, cardOf(g, "wlfi").key);
});

test("a child label is anchored at its parent: any number of children join the parent's card; a child in another story stays there", () => {
  const rows = [row("wlfi", { symbol: "WLFI", buyers5m: 40 }), row("tremp"), row("x")];
  const links = { wlfi: P_A, tremp: P_A, x: P_A };
  const kids = (n) => Array.from({ length: n }, (_, k) => row(`k${k}`, { symbol: `K${k}`, parent: { mint: "wlfi", symbol: "WLFI" }, createdAt: NOW_S - 600 }));
  for (const n of [1, 2, 4]) {
    const g = build([...rows, ...kids(n)], { links, started: { wlfi: NOW_S - 3600 } });
    assert.equal(g.cards.length, 1, `${n} children: one card`);
    assert.equal(g.cards[0].key, P_A);
    assert.equal(g.cards[0].coins.length, 3 + n);
    assert.equal(g.stats.links.cut, 0);
    for (const k of kids(n)) assert.deepEqual(whyOf(g, k.mint), { how: "child", ref: "WLFI" });
  }
  // a child that is a member of another story of 2+ coins (post B) is cut from the child label and stays in its own story;
  // the parent is never cut and the other children still join it
  const more = [...rows, ...kids(2), row("b1"), row("b2")];
  const g = build(more, { links: { ...links, k1: P_B, b1: P_B, b2: P_B }, started: { wlfi: NOW_S - 3600 } });
  assert.equal(cardOf(g, "k0").key, P_A);
  assert.equal(cardOf(g, "k1").key, P_B);
  assert.equal(whyOf(g, "k1").how, "post");
  assert.equal(cardOf(g, "wlfi").key, P_A);
});

test("one shared named thing between two stories of 2+ coins is cut (lone bridge); two independent ones never join two posts either", () => {
  const rows = [row("a1"), row("a2"), row("a3"), row("b1"), row("b2"), row("b3")];
  const links = { a1: P_A, a2: P_A, a3: P_A, b1: P_B, b2: P_B, b3: P_B };
  const one = build(rows, { links, refs: { a1: [ref(20)], b1: [ref(20)] } });
  assert.notEqual(cardOf(one, "a1").key, cardOf(one, "b1").key);
  assert.equal(one.stats.links.cut, 2);
  assert.equal(whyOf(one, "a1").how, "post");
  // two named things shared across: still weaker links between two stories with posts of their own (lib/stories.mjs 3b)
  const two = build(rows, { links, refs: { a1: [ref(20)], b1: [ref(20)], a2: [ref(21)], b2: [ref(21)] } });
  assert.notEqual(cardOf(two, "a1").key, cardOf(two, "b1").key);
  assert.equal(two.stats.bridges.cut, 4, "a tie (one coin on each side): each thing stays with neither");
});

test("an umbrella makes no label; a thing one coin carries makes none either", () => {
  const ll = linkLabels({ live: [row("p"), row("q"), row("r")], refsOf: (r) => ({ p: [ref(9)], q: [ref(9)], r: [ref(20)] })[r.mint], specific: (id) => !UMBRELLA.has(id) });
  assert.deepEqual([ll.entity.length, ll.stats.umbrella], [0, 1]);
  // copies are one coin
  const cp = linkLabels({ live: [row("p"), row("q")], refsOf: () => [ref(20)], specific: () => true, copyKeyOf: () => "same" });
  assert.equal(cp.entity.length, 0);
});

test("sticky: a coin held for a named thing is let go once its refs no longer carry it", () => {
  const rows = [row("u1"), row("u2"), row("u3")];
  const mem = new StoryMemory();
  const refs = { u1: [ref(20)], u2: [ref(20)], u3: [ref(20)] };
  const g1 = build(rows, { refs, mem, nowS: NOW_S - 300 });
  assert.equal(cardOf(g1, "u1").key, "e:20");
  assert.equal(mem.view(NOW_S).holdOf("u1").eid, 20);
  // u3 read again without the thing: released, loose; u1 and u2 stay
  const g2 = build(rows, { refs: { ...refs, u3: [ref(21)] }, mem });
  assert.equal(g2.stats.released, 1);
  assert.ok(g2.loose.some((r) => r.mint === "u3"));
  assert.deepEqual(cardOf(g2, "u1").coins.map((r) => r.mint).sort(), ["u1", "u2"]);
});

test("diffGroupings: merges, splits and moved coins between the page's grouping and the linked one", () => {
  const f = wlfi();
  const a = build(f.rows, { ...f, withLinks: false }), b = build(f.rows, f);
  const d = diffGroupings(a, b);
  assert.equal(d.merges, 0, "loose coins joining a card are moves, not a merge");
  assert.equal(d.splits, 0);
  assert.equal(d.moved, 3, "two USD1 parodies and the child joined a card");
  assert.ok(d.largestLinks > d.largestNow);
  assert.equal(d.noWhy, 0);
  assert.ok(d.detail.some((x) => x.mint === "usd1a" && x.from === null && x.to === "e:2"));
  assert.equal(diffGroupings(a, b).hash, d.hash, "the same diff, the same hash");
  assert.equal(diffGroupings(a, a).moved, 0);
  // two cards of the page made one by two independent links: a merge (two narrative cards: named things never join two posts)
  const rows = [row("a1"), row("a2"), row("a3"), row("b1"), row("b2"), row("b3")];
  const NA = { id: 41, title: "acme a", theme: "tech" }, NB = { id: 42, title: "acme b", theme: "tech" };
  const tags = { a1: NA, a2: NA, a3: NA, b1: NB, b2: NB, b3: NB };
  const m = diffGroupings(build(rows, { tags, withLinks: false }), build(rows, { tags, refs: { a1: [ref(20)], b1: [ref(20)], a2: [ref(21)], b2: [ref(21)] } }));
  assert.deepEqual([m.merges, m.splits, m.cardsNow, m.cardsLinks], [0, 0, 2, 2], "two confirmed narratives: no merge either");
  const free = [row("a1"), row("a2"), row("a3"), row("b1"), row("b2"), row("b3")];
  const m2 = diffGroupings(build(free, { links: { a1: P_A, a2: P_A, a3: P_A }, withLinks: false }), build(free, { links: { a1: P_A, a2: P_A, a3: P_A }, refs: { a1: [ref(20)], b1: [ref(20)], b2: [ref(20)], b3: [ref(20)] } }));
  assert.deepEqual([m2.merges, m2.splits, m2.cardsNow, m2.cardsLinks], [0, 0, 1, 2], "a1 is a lone bridge (the guard): the thing's three other coins are a card of their own");
  assert.equal(m2.moved, 3);
});
