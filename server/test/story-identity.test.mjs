// Identities (lib/stories.mjs 3b): a weaker link (a child, a waking family, a named thing, a burst word, a prior card)
// never joins two stories that each have their own identity (a post a coin links itself, or a narrative two or more coins
// share); the weaker-linked coin stays with the side its link belongs to (the parent's, the label's own posts', the
// side with most of its coins) or with its own story. Real stories stay together. The header comes from the card's
// runner (largest market cap) or its shared narrative, never from a minor member (lib/coin-lines.mjs headerLine `from`,
// lib/coinrows.mjs CoinRows.runnerStory). Fixtures: the Nov 30 "Captain X" card (two $INFINITE coins, Captain X and
// Anomaly Coin, all children of $INFINITE) and the Debt Coins / Porncoin / Big Titty Coin / rescue dog card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupStories, namesCoin } from "../lib/stories.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";
import { headerLine } from "../lib/coin-lines.mjs";
import { CoinRows } from "../lib/coinrows.mjs";

const NOW_S = 1_796_049_653;
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
const row = (mint, o = {}) => ({
  mint, name: `${mint} coin`, symbol: mint.toUpperCase(), image: `img-${mint}`, createdAt: NOW_S - 1200, firstSeenAt: null, mcapUsd: 3_000, priceUsd: 0.000003, buyers5m: 3,
  tf: { p0: 0.000002, chg: 25, volUsd: 900, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o,
});
const mints = (rows) => rows.map((r) => r.mint);
const build = (rows, { links = {}, posts = {}, tags = {}, refs = {}, started = {}, mem = null, nowS = NOW_S } = {}) => {
  const g = groupStories({
    rows, postIdOf: (r) => links[r.mint] ?? null, postOf: (id) => posts[id] ?? null, nowMs: nowS * 1000, tagOf: (r) => tags[r.mint] ?? null, answeredOf: () => true, keepAll: true,
    ...(mem ? { sticky: mem.view(nowS) } : null),
    links: { refsOf: (r) => refs[r.mint] ?? [], specific: () => true, startedOf: (m) => started[m] ?? null },
  });
  assert.equal(g.stats.noWhy, 0);
  for (const c of g.cards) for (const r of c.coins) assert.ok(r.why && typeof r.why.how === "string", `${r.mint} has a why`);
  if (mem) mem.record(g, nowS);
  return g;
};
const cardOf = (g, mint) => g.cards.find((c) => c.coins.some((r) => r.mint === mint || r.copies?.some((x) => x.mint === mint))) ?? null;

// ---------------------------------------------------------------- the Captain X card
const P_JERZA = idAt(NOW_S - 2400, 1), P_JAKE = idAt(NOW_S - 9000, 2), P_CRUNCH = idAt(NOW_S - 1300, 3), P_LEX = idAt(NOW_S - 1000, 4);
const CAPTAIN_POSTS = {
  [P_JERZA]: { handle: "jerzadev", text: "fortnite 2 name?https://t.co/x" },
  [P_JAKE]: { handle: "JakeRobinsonGov", text: "CAPTAIN X IS DRAKE??\n\nthis will go so viralhttps://t.co/y" },
  [P_CRUNCH]: { handle: "captain__crunch", text: "New anomalies are appearing around the world on a countdown pic.twitter.com/z" },
  [P_LEX]: { handle: "LexLuthorDev_", text: "director said peely is the meme so im pairing peely to the fortnite infinite coin that bonded first" },
};
const under = (m) => ({ mint: m, symbol: "INFINITE" });
const captain = () => ({
  rows: [
    row("inf1", { name: "FORTNITE INFINITE", symbol: "INFINITE", image: "img-inf1", mcapUsd: 206_763, buyers5m: 659, createdAt: NOW_S - 2200 }),
    row("inf2", { name: "FORTNITE INFINITE", symbol: "INFINITE", image: "img-inf2", mcapUsd: 68_073, buyers5m: 542, createdAt: NOW_S - 2190 }),
    row("drake1", { name: "Captain X", symbol: "DRAKE", image: "img-drake1", mcapUsd: 3_366, buyers5m: 4, parent: under("inf1") }),
    row("drake2", { name: "Captain X", symbol: "DRAKE", image: "img-drake2", mcapUsd: 2_159, buyers5m: 3, parent: under("inf2") }),
    row("anomaly", { name: "Anomaly Coin", symbol: "ANOMALY", mcapUsd: 3_617, buyers5m: 1, parent: under("inf1") }),
    row("peely", { name: "Peely", symbol: "PEELY", mcapUsd: 1_547, buyers5m: 4, parent: under("inf1") }), // its post not stored
    row("peely2", { name: "Peely", symbol: "PEELY", image: "img-peely2", mcapUsd: 1_826, buyers5m: 2, parent: under("inf1") }), // its post names the parent
  ],
  links: { inf1: P_JERZA, inf2: P_JERZA, drake1: P_JAKE, drake2: P_JAKE, anomaly: P_CRUNCH, peely: idAt(NOW_S - 1100, 9), peely2: P_LEX },
  posts: CAPTAIN_POSTS,
  started: { inf1: NOW_S - 3000, inf2: NOW_S - 3000 },
});

test("Captain X: children of $INFINITE with posts of their own are not glued to its card; a child with none, or whose post names the parent, is", () => {
  const f = captain(), g = build(f.rows, f);
  const inf = cardOf(g, "inf1");
  assert.equal(inf.key, P_JERZA);
  assert.deepEqual(mints(inf.coins).sort(), ["inf1", "inf2", "peely", "peely2"]);
  assert.deepEqual(inf.coins.find((r) => r.mint === "peely").why, { how: "child", ref: "INFINITE" });
  assert.deepEqual(inf.coins.find((r) => r.mint === "peely2").why, { how: "post", ref: "LexLuthorDev_" }, "its own post is a story of the same card");
  assert.equal(inf.post.handle, "jerzadev", "the header's post is the runner's");
  const drake = cardOf(g, "drake1");
  assert.deepEqual([drake.key, mints(drake.coins).sort(), drake.post.handle], [P_JAKE, ["drake1", "drake2"], "JakeRobinsonGov"]);
  assert.deepEqual([cardOf(g, "anomaly").key, mints(cardOf(g, "anomaly").coins)], [P_CRUNCH, ["anomaly"]]);
  assert.ok(g.stats.bridges.cut >= 3, `${g.stats.bridges.cut} cut`);
});

test("Captain X: the same rows with no posts of their own on the children stay one family story (the parent's)", () => {
  const f = captain();
  const g = build(f.rows, { ...f, links: { inf1: P_JERZA, inf2: P_JERZA } });
  assert.equal(g.cards.length, 1);
  assert.deepEqual(mints(g.cards[0].coins).sort(), ["anomaly", "drake1", "drake2", "inf1", "inf2", "peely", "peely2"]);
  assert.equal(g.stats.bridges, undefined, "nothing was cut");
});

test("namesCoin: the ticker as a word of its own (with or without $), or the whole name", () => {
  const inf = { symbol: "INFINITE", name: "FORTNITE INFINITE" };
  assert.equal(namesCoin(CAPTAIN_POSTS[P_LEX].text, inf), true);
  assert.equal(namesCoin(CAPTAIN_POSTS[P_JAKE].text, inf), false);
  assert.equal(namesCoin("buy $infinite now", inf), true);
  assert.equal(namesCoin("infinitely good", inf), false);
  assert.equal(namesCoin("hunting for fortnite infinitehttps://t.co/q", inf), true, "the whole name");
  assert.equal(namesCoin("the A team", { symbol: "A", name: "A" }), false, "a one-letter ticker or a short name never counts");
  assert.equal(namesCoin(null, inf), false);
});

test("namesCoin: an everyday word never counts as naming the coin (short bare tickers, launchpad words, a name inside a word)", () => {
  const it = { symbol: "IT", name: "It" };
  assert.equal(namesCoin("my cat wears a hat, buy it now", it), false, "a 2-letter ticker needs its $");
  assert.equal(namesCoin("buy $IT now", it), true);
  assert.equal(namesCoin("go up to the moon", { symbol: "GO", name: "Go Up" }), false, "a short bare ticker; the name is not there whole");
  assert.equal(namesCoin("launched on pump.fun today", { symbol: "PUMP", name: "Pump" }), false);
  assert.equal(namesCoin("best memecoin of the week, a real moonshot", { symbol: "MOON", name: "Moon" }), false);
  assert.equal(namesCoin("this memecoin is fun", { symbol: "MEME", name: "Memecoin" }), false, "a launchpad word as the name");
  assert.equal(namesCoin("peely to the fortnite infinite coin", { symbol: "INF", name: "Fortnite Infinite" }), true, "a whole name of two words");
  assert.equal(namesCoin("the fortnite infinitely coin", { symbol: "INF", name: "Fortnite Infinite" }), false, "the name inside a longer word");
  assert.equal(namesCoin("peely is here", { symbol: "PEELY", name: "Peely" }), true, "a long bare ticker");
  assert.equal(namesCoin("run red panda plushie to the Riku https://t.co/x", { symbol: "RIKU", name: "りくくん" }), true, "a bare ticker of four letters");
  assert.equal(namesCoin("this is the one, to the moon", { symbol: "THIS", name: "This" }), false, "an everyday four-letter word");
  assert.equal(namesCoin("send it to the moon", { symbol: "MOON", name: "Moon Cat" }), false, "a launchpad word, and not the whole name");
});

test("a child's post naming its parent still folds it when its only other story is its copies'", () => {
  const PA = idAt(NOW_S - 900, 51), PB = idAt(NOW_S - 800, 52), PC = idAt(NOW_S - 700, 53);
  const rows = [
    row("par", { name: "Fortnite Infinite", symbol: "INFINITE", mcapUsd: 90_000, buyers5m: 30 }),
    row("sib", { name: "Fortnite Infinite", symbol: "INFINITE", image: "img-sib", mcapUsd: 9_000 }),
    row("kid", { name: "Peely", symbol: "PEELY", image: "img-peely", mcapUsd: 3_000, parent: { mint: "par", symbol: "INFINITE" } }),
    row("kid2", { name: "Peely", symbol: "PEELY", image: "img-peely", mcapUsd: 2_000 }), // a copy, not a child, with a post of its own
    row("kid3", { name: "Jonesy", symbol: "JONESY", mcapUsd: 1_000, parent: { mint: "par", symbol: "INFINITE" } }), // a child, no post
  ];
  const posts = { [PA]: { handle: "epic", text: "fortnite 2 name?" }, [PB]: { handle: "lex", text: "pairing peely to the fortnite infinite coin" }, [PC]: { handle: "x", text: "peely" } };
  const g = build(rows, { links: { par: PA, sib: PA, kid: PB, kid2: PC }, posts, started: { par: NOW_S - 3000 } });
  assert.deepEqual(mints(cardOf(g, "par").coins).sort(), ["kid", "kid3", "par", "sib"], "the copy's own post is the same coin's story");
  // the same child, its post not naming the parent: cut from the parent's card
  const g2 = build(rows, { links: { par: PA, sib: PA, kid: PB, kid2: PC }, posts: { ...posts, [PB]: { handle: "lex", text: "peely forever" } }, started: { par: NOW_S - 3000 } });
  assert.deepEqual(mints(cardOf(g2, "par").coins).sort(), ["kid3", "par", "sib"]);
});

test("a child's post naming its parent never glues the parent's post story to a narrative the child shares with other coins", () => {
  const N = { id: 9, title: "cat with hat", theme: "animals" };
  const PA = idAt(NOW_S - 900, 41), PB = idAt(NOW_S - 800, 42);
  const kid = { mint: "par", symbol: "IT" };
  const rows = [
    row("par", { name: "It", symbol: "IT", mcapUsd: 50_000, buyers5m: 20 }),
    row("sib", { name: "It Two", symbol: "IT2", mcapUsd: 9_000 }),
    row("ch", { name: "Cat Hat", symbol: "CATHAT", mcapUsd: 4_000, parent: kid }),
    row("ch2", { name: "Hat Cat", symbol: "HATCAT", mcapUsd: 3_000, parent: kid }),
    row("o1", { name: "Hat Kitty", symbol: "HK", mcapUsd: 2_000 }),
    row("o2", { name: "Kitty Hat", symbol: "KH", mcapUsd: 1_500 }),
  ];
  const tags = { ch: N, ch2: N, o1: N, o2: N };
  const run = (text) => build(rows, { links: { par: PA, sib: PA, ch: PB }, posts: { [PA]: { handle: "itguy", text: "it is happening" }, [PB]: { handle: "catguy", text } }, tags, started: { par: NOW_S - 3000 } });
  for (const text of ["my cat wears a hat", "my cat wears a hat, buy it now", "my cat wears a hat, buy $IT now"]) {
    const g = run(text);
    assert.deepEqual(mints(cardOf(g, "par").coins).sort(), ["par", "sib"], `${text}: the parent's post story`);
    assert.deepEqual(mints(cardOf(g, "ch").coins).sort(), ["ch", "ch2", "o1", "o2"], `${text}: the narrative`);
  }
});

// ---------------------------------------------------------------- the Debt Coins card
const P_DEBT = idAt(NOW_S - 800, 11), P_PORN = idAt(NOW_S - 700, 12), P_DOG = idAt(NOW_S - 600, 13);
const DEBT_POSTS = { [P_DEBT]: { handle: "debtwatch", text: "US debt just passed 40 trillion" }, [P_PORN]: { handle: "pornhub_fan", text: "porncoin is back" }, [P_DOG]: { handle: "shelter", text: "this rescue dog found a home" } };
const TITTY = { id: 77, title: "big titty bull", theme: "culture & memes" };
const coinThing = [{ id: 20, name: "Coin", kind: "concept", how: "ref" }];
const debt = () => ({
  rows: [
    row("debt", { name: "Debt Coins", symbol: "DEBT", mcapUsd: 40_000, buyers5m: 30 }),
    row("porn", { name: "Porncoin", symbol: "PORN", mcapUsd: 20_000, buyers5m: 20 }),
    row("btc", { name: "Big Titty Coin", symbol: "BTC", mcapUsd: 9_000, buyers5m: 8 }),
    row("btb", { name: "Big Titty Bull", symbol: "BTB", mcapUsd: 5_000, buyers5m: 2 }),
    row("dog", { name: "Rescue Dog", symbol: "RESCUE", mcapUsd: 4_000, buyers5m: 5 }),
    row("free1", { name: "Coin One", symbol: "C1", mcapUsd: 1_000 }),
  ],
  links: { debt: P_DEBT, porn: P_PORN, dog: P_DOG },
  posts: DEBT_POSTS, tags: { btc: TITTY, btb: TITTY },
  refs: { debt: coinThing, porn: coinThing, btc: coinThing, dog: coinThing, free1: coinThing },
});

test("Debt Coins: one named thing over four stories (three posts, one narrative of two coins) joins none of them", () => {
  const f = debt(), g = build(f.rows, f);
  const keyOf = (m) => cardOf(g, m)?.key ?? null;
  assert.equal(new Set(["debt", "porn", "btc", "dog"].map(keyOf)).size, 4, "four stories, four cards");
  assert.deepEqual(mints(cardOf(g, "btc").coins).sort(), ["btb", "btc"], "the narrative holds");
  assert.equal(keyOf("free1"), null, "a tie: the thing's coin of no story stays loose");
  assert.ok(g.loose.some((r) => r.mint === "free1"));
});

test("Debt Coins: a prior card never bridges two posts (sticky holds), and a coin of no story still joins the side it was held in", () => {
  const f = debt(), mem = new StoryMemory();
  // first build: the posts are not stored yet, so nothing but the named thing (and the narrative) holds the coins
  const g1 = build(f.rows, { ...f, posts: {}, mem, nowS: NOW_S - 120 });
  const k1 = cardOf(g1, "debt").key;
  assert.equal(cardOf(g1, "porn").key, k1, "one card before the posts were read");
  // the posts are read now: Debt Coins and Porncoin each have a post of their own; the memory may not glue them
  const g2 = build(f.rows, { ...f, mem });
  assert.notEqual(cardOf(g2, "debt").key, cardOf(g2, "porn").key);
  assert.notEqual(cardOf(g2, "debt").key, cardOf(g2, "dog").key);
  assert.ok(g2.stats.bridges.held >= 2, `${JSON.stringify(g2.stats.bridges)}`);
  assert.equal(k1, "n:77", "the narrative led the first card");
  assert.equal(cardOf(g2, "free1")?.key, cardOf(g2, "btc").key, "held there, with no story of its own: it stays");
});

test("real stories stay together: a narrative over several posts, a burst-free family under its parent's post, a shared thing within one story", () => {
  const N = { id: 5, title: "jensen ceo return", theme: "tech" };
  const P1 = idAt(NOW_S - 500, 21), P2 = idAt(NOW_S - 400, 22);
  const rows = [row("j1", { mcapUsd: 9_000 }), row("j2", { mcapUsd: 7_000 }), row("j3"), row("t1", { mcapUsd: 1_000 })];
  const g = build(rows, { links: { j1: P1, j2: P2 }, posts: { [P1]: { handle: "a", text: "jensen is back" }, [P2]: { handle: "b", text: "jensen returns" } }, tags: { j1: N, j2: N, j3: N }, refs: { j1: [{ id: 30, name: "Jensen Huang", kind: "person", how: "ref" }], t1: [{ id: 30, name: "Jensen Huang", kind: "person", how: "ref" }] } });
  assert.equal(g.cards.length, 1);
  assert.deepEqual(mints(g.cards[0].coins).sort(), ["j1", "j2", "j3", "t1"], "the thing's other coin has no story of its own: it joins");
  assert.equal(g.cards[0].post.handle, "a", "the runner's post");
});

test("the post a grouped card shows is its runner's (largest market cap), not the most-bought minor coin's", () => {
  const N = { id: 6, title: "frog", theme: "animals" };
  const P1 = idAt(NOW_S - 500, 31), P2 = idAt(NOW_S - 400, 32);
  const rows = [row("big", { mcapUsd: 500_000, buyers5m: 5 }), row("small", { mcapUsd: 3_000, buyers5m: 90 })];
  const g = build(rows, { links: { big: P1, small: P2 }, posts: { [P1]: { handle: "runner", text: "frogs everywhere" }, [P2]: { handle: "minor", text: "my frog" } }, tags: { big: N, small: N } });
  assert.equal(g.cards[0].post.handle, "runner");
});

// ---------------------------------------------------------------- the header
const line = (l) => ({ subject: "S", happened: l, keys: [], by: "model", source: "model" });
test("header: only the runner's story may head a card (CoinRows.runnerStory + headerLine `from`)", () => {
  const ids = new Map([["inf1", "p1"], ["inf2", "p1"], ["drake", "p2"]]);
  const card = {
    kind: "post", key: "p1",
    coins: [
      { mint: "inf1", name: "FORTNITE INFINITE", symbol: "INFINITE", mcapUsd: 206_000, buyers5m: 600, tf: { buyers: 4000 }, storyLine: { subject: "FORTNITE INFINITE", happened: "", by: "server", source: "name" } },
      { mint: "inf2", name: "FORTNITE INFINITE", symbol: "INFINITE", mcapUsd: 68_000, buyers5m: 500, tf: { buyers: 3000 }, storyLine: { subject: "FORTNITE INFINITE", happened: "", by: "server", source: "name" } },
      { mint: "drake", name: "Captain X", symbol: "DRAKE", mcapUsd: 3_000, buyers5m: 4, tf: { buyers: 40 }, storyLine: { ...line("\"CAPTAIN X IS DRAKE??\" this will go so viral"), subject: "Captain" } },
    ],
  };
  const from = CoinRows.runnerStory(card, ids);
  assert.deepEqual([...from].sort(), ["inf1", "inf2"], "the runner and the coins linking its post");
  const h = headerLine(card.coins, { from });
  assert.equal(h.mint, null, "the minor member's line does not head the card");
  assert.notEqual(h.line.subject, "Captain");
  assert.equal(headerLine(card.coins).mint, "drake", "without `from`, as before: the only coin with a line");
  // the runner's own story has a line: it heads the card
  card.coins[1].storyLine = line("Epic named the next season Fortnite Infinite");
  assert.equal(headerLine(card.coins, { from: CoinRows.runnerStory(card, ids) }).mint, "inf2");
  // a narrative card: every coin of its narrative may head it
  const nc = { kind: "narrative", narrative: { id: 9 }, coins: [{ mint: "a", mcapUsd: 9, narrative: { id: 9 } }, { mint: "b", mcapUsd: 1, narrative: { id: 9 } }, { mint: "c", mcapUsd: 2, narrative: { id: 8 } }] };
  assert.deepEqual([...CoinRows.runnerStory(nc, new Map())].sort(), ["a", "b"]);
  assert.equal(CoinRows.runnerStory({ coins: [] }), null);
});
