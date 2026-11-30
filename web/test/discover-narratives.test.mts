// Narrative tags on the Discover page (web/src/lib/discover.ts, GET /api/stories with tagging on): the title as shown,
// the theme as words, a narrative card's totals and head, the held order, live prices, and a body without tagging
// reading exactly as before. (The theme pills, the theme filter and the size pills were trimmed from the page, Nov 30.)
// No DOM, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Stories, StoryCard, StoryRow } from "../src/lib/api.ts";
const D = await import("../src/lib/discover.ts");

const NOW = 1_770_000_100;
const row = (mint: string, o: Partial<StoryRow> = {}): StoryRow => ({
  mint, name: "Dog", symbol: mint, image: null, createdAt: NOW - 7200, existing: true, mcapUsd: 41_000, priceUsd: 0.000041, sinceStart: null, buyers5m: 10,
  tf: { p0: 0.00003, chg: 38, volUsd: 900, buys: 52, sells: 9, buyers: 40, holding: 33 }, liqUsd: 5_200, parent: null, family: null, ...o,
});
const N1 = { id: 7, title: "trump tariff panic", theme: "politics" }, N2 = { id: 9, title: "robot dogs", theme: "ai" };
const POST = { id: "1895000000000000001", handle: "poster", text: "big news", at: NOW - 6 * 60 - 10, url: "https://evil.example/x" };
const ncard = (o: Partial<StoryCard> = {}): StoryCard => ({
  kind: "narrative", key: "n:7", narrative: { ...N1, newCoins1h: 5 }, post: POST, family: null, buyers5m: 60, coinsN: 4, newN: 2, olderN: 2,
  coins: [row("A", { narrative: N1, isNew: true, buyers5m: 30, copies: [{ mint: "A2", createdAt: NOW - 60, firstSeenAt: null, liqUsd: 10, buyers5m: 5 }] }), row("B", { narrative: N1, isNew: false, buyers5m: 15, mcapUsd: 9_000_000 }), row("C", { narrative: N1, isNew: true, buyers5m: 10 })], ...o,
});
const body = (o: Partial<Stories> = {}): Stories => ({
  asOf: NOW, tf: "5m", hidden: { dust: 9, cards: 1, loose: 4 }, tagging: { on: true, tagged: 40, pending: 3, capped: false },
  themes: [{ theme: "politics", cards: 1 }, { theme: "ai", cards: 1 }],
  cards: [
    ncard(),
    ncard({ key: "n:9", narrative: { ...N2, newCoins1h: 1 }, post: null, buyers5m: 20, coinsN: 2, coins: [row("D", { narrative: N2, isNew: false }), row("E", { narrative: N2, isNew: false })] }),
    { kind: "post", key: POST.id, post: POST, family: null, narrative: N2, buyers5m: 10, coinsN: 1, coins: [row("F", { narrative: N2 })] },
    { kind: "family", key: "Par", post: null, family: { mint: "Par", symbol: "PAR", image: null, startedAt: NOW - 300 }, narrative: null, buyers5m: 10, coinsN: 1, coins: [row("G")] },
  ],
  loose: [row("L1", { narrative: N1 }), row("L2"), row("L3", { narrative: N2, mcapUsd: 200_000 })],
  dust: [{ ...row("T", { narrative: N1 }), reason: "tiny" }, { ...row("P"), reason: "paper" }],
  ...o,
});

test("n1. a title as shown: title-cased, capitals kept, joining words small, made plain, cut, never empty", () => {
  assert.equal(D.narrativeTitle("trump tariff panic"), "Trump Tariff Panic");
  assert.equal(D.narrativeTitle("the return of the AI iPhone"), "The Return of the AI iPhone");
  assert.equal(D.narrativeTitle("  cats\n\tvs   dogs "), "Cats vs Dogs");
  assert.equal(D.narrativeTitle("$doge to the moon"), "$Doge to the Moon");
  assert.equal(D.narrativeTitle("élan 2026"), "Élan 2026");
  // markup stays text (the page draws a text node); control and direction-override characters are dropped
  assert.equal(D.narrativeTitle("<img src=x onerror=alert(1)>"), "<Img Src=x Onerror=alert(1)>");
  assert.equal(D.narrativeTitle("safe‮evil\u0000​ name"), "Safe Evil Name");
  const long = D.narrativeTitle("word ".repeat(40));
  assert.ok(long.length <= D.TITLE_MAX && long.endsWith("…"), long);
  for (const none of [null, undefined, "", "   ", 7, {}, "\u0000​"]) assert.equal(D.narrativeTitle(none), "Untitled story");
});

test("n2. a theme as words", () => {
  assert.equal(D.themeLabel("ai"), "AI");
  assert.equal(D.themeLabel("market crash"), "Market crash");
  assert.equal(D.themeLabel(" Tech & Products "), "Tech & products");
  for (const none of [null, undefined, "", 3, "x".repeat(41)]) assert.equal(D.themeLabel(none), "");
});

test("n4. the view: narrative cards are kept with their rows' narrative and isNew; one without a narrative is dropped", () => {
  const v = D.storiesView(body({ cards: [...body().cards, ncard({ key: "n:1", narrative: null, coins: [row("Z")] }), ncard({ key: "n:2", narrative: { id: "x", title: 3 } as never, coins: [row("Y")] })] }), null);
  assert.deepEqual(v.cards.map((c) => D.cardKey(c)), ["narrative:n:7", "narrative:n:9", `post:${POST.id}`, "family:Par"]);
  assert.equal(v.tagging, true);
  assert.equal(v.cards[0].coins[0].isNew, true);
  assert.deepEqual(v.cards[0].coins[0].narrative, N1);
  assert.equal(D.narrativesOn(v), true);
  assert.deepEqual(D.narrativeOf(v.loose[0]), N1);
  assert.equal(D.narrativeOf(v.loose[1]), null);
  assert.equal(D.narrativeOf({ narrative: { id: NaN, title: "x" } }), null);
});

test("n5. tagging off, absent, or no narrative card: nothing of the narratives is shown and the view is as before", () => {
  const old = body({ tagging: undefined, themes: undefined, cards: body().cards.filter((c) => c.kind !== "narrative") });
  const v = D.storiesView(old, null);
  assert.equal(v.tagging, false);
  assert.equal(D.narrativesOn(v), false);
  assert.equal(D.narrativesOn(D.storiesView({ ...old, tagging: { on: false } }, null)), false);
  assert.equal(D.narrativesOn(D.storiesView({ ...old, tagging: { on: true, tagged: 3, pending: 0, capped: false }, themes: [] }, null)), false, "tagging on, no narrative card yet");
  assert.equal(D.narrativesOn(D.storiesView({ ...body(), tagging: { on: false } }, null)), false);
  assert.equal(D.narrativesOn(null), false);
  assert.equal(D.shownStories(v).dustN, 9);
});

test("n7. a narrative card: totals with copies, and its head", () => {
  const c = D.storiesView(body(), null).cards[0];
  assert.deepEqual(D.cardTotals(c.coins), { buyers5m: 30 + 5 + 15 + 10, coinsN: 4 });
  const h = D.narrativeHead(c, NOW);
  assert.deepEqual(h, { title: "Trump Tariff Panic", theme: "Politics", newCoins: 5, post: { text: "@poster · 6 min ago", href: "https://x.com/i/status/1895000000000000001" } });
  assert.ok(!h.post!.href!.includes("evil"), "the link is rebuilt from the id, never the body's url");
  assert.equal(D.narrativeHead({ narrative: { ...N2, newCoins1h: -3 }, post: null }, NOW).post, null);
  assert.equal(D.narrativeHead({ narrative: { ...N2 }, post: null }, NOW).newCoins, 0);
  const bad = D.narrativeHead({ narrative: N1, post: { ...POST, id: "javascript:alert(1)", handle: null, at: null } }, NOW);
  assert.deepEqual(bad.post, { text: "Linked post", href: null });
  assert.equal(D.MODEL_NOTE, "Stories are grouped by a language model reading each coin's public text. It can be wrong.");
  assert.doesNotMatch(D.MODEL_NOTE, /recommend|good|likely|early|signal|alpha/i);
});

test("n8. held: a narrative card keeps its place and its rows theirs; live trades move its coins; idle, the server's shape", () => {
  const v = D.storiesView(body(), null);
  const next = body({
    cards: [
      ncard({ key: "n:9", narrative: { ...N2, newCoins1h: 2 }, post: null, coins: [row("D", { narrative: N2, isNew: false }), row("E", { narrative: N2, isNew: false })] }),
      // A turned an hour old and crossed $100K; C left; a new coin N came
      ncard({ coins: [row("N", { narrative: N1, isNew: true }), row("A", { narrative: N1, isNew: false, mcapUsd: 150_000, buyers5m: 31 }), row("B", { narrative: N1, isNew: false, mcapUsd: 9_000_000 })] }),
    ],
    loose: [], dust: [],
  });
  const held = D.storiesView(next, v, true);
  assert.deepEqual(held.cards.map((c) => [c.key, !!c.left]), [["n:7", false], ["n:9", false], [POST.id, true], ["Par", true]]);
  const c = held.cards[0];
  assert.deepEqual(c.coins.map((r) => [r.mint, r.isNew, r.mcapUsd, !!r.left]), [["A", false, 150_000, false], ["B", false, 9_000_000, false], ["C", true, 41_000, true], ["N", true, 41_000, false]]);
  assert.equal(c.coins[0].buyers5m, 31, "fresh numbers in place");
  assert.equal(held.cards[1].narrative?.newCoins1h, 2);
  const idle = D.storiesView(next, held, false);
  assert.deepEqual(idle.cards.map((x) => x.key), ["n:9", "n:7"]);
  assert.deepEqual(idle.cards[1].coins.map((r) => [r.mint, r.isNew]), [["N", true], ["A", false], ["B", false]]);
  // live: a trade of a narrative card's coin moves its price and nothing else
  assert.ok(D.storyMints(v).has("A") && D.storyMints(v).has("D"));
  const live = D.liveStories(v, D.tradesByMint([{ mint: "A", time: NOW + 1, priceUsd: 0.000082, at: 1 }]));
  assert.notEqual(live, v);
  assert.equal(live.cards[0].kind, "narrative");
  assert.equal(Math.round(live.cards[0].coins[0].mcapUsd as number), 82_000);
  assert.equal(live.cards[0].coins[0].isNew, true);
  assert.equal(live.cards[1], v.cards[1]);
  assert.equal(live.tagging, true);
  const carried = D.carryLiveStories(D.storiesView(body(), live, false), live, 1000);
  assert.equal(carried.cards[0].coins[0].priceUsd, 0.000082);
  assert.equal(D.liveStories(v, D.tradesByMint([{ mint: "nope", time: NOW, priceUsd: 1 }])), v);
});

test("n12. held: a coin that joins a story card is marked moved where it was, not dropped; idle, the server's shape", () => {
  const X = row("X"), Y = row("Y"), Z = row("Z");
  const before = D.storiesView(body({ cards: [ncard()], themes: [{ theme: "politics", cards: 1 }], loose: [X, Y, Z], dust: [] }), null);
  // tags arrived: X and Y share a story now and get a card; the politics card fell off the page
  const N5 = { id: 5, title: "robot uprising", theme: "ai" };
  const read2 = body({ cards: [ncard({ key: "n:5", narrative: { ...N5, newCoins1h: 0 }, post: null, coins: [row("X", { narrative: N5 }), row("Y", { narrative: N5 })] })], themes: [{ theme: "ai", cards: 1 }], loose: [Z], dust: [] });
  const held = D.storiesView(read2, before, true);
  assert.deepEqual(held.loose.map((r) => [r.mint, !!r.left, !!r.moved]), [["X", true, true], ["Y", true, true], ["Z", false, false]]);
  assert.deepEqual(held.cards.map((c) => [c.key, !!c.left, !!c.moved, c.coins.map((r) => !!r.left)]), [["n:7", true, false, [false, false, false]], ["n:5", false, false, [false, false]]]);
  assert.deepEqual([D.MOVED_PILL, D.REGROUPED_PILL, D.LEFT_PILL], ["Moved to another story", "Regrouped", "No longer listed"]);
  assert.equal(D.cardTotals(held.loose).coinsN, 1, "a moved row is counted once, on its card");
  // the next read under hold: X dropped out altogether (plain left again), Y went back to the loose list (listed, in place)
  const read3 = body({ cards: [], themes: [], loose: [Z, row("Y", { narrative: N5 })], dust: [] });
  const held3 = D.storiesView(read3, held, true);
  assert.deepEqual(held3.loose.map((r) => [r.mint, !!r.left, !!r.moved]), [["X", true, false], ["Y", false, false], ["Z", false, false]]);
  // the story card dissolved: its coin Y is listed elsewhere, X is not, so the card is not called regrouped
  assert.deepEqual(held3.cards.map((c) => [c.key, !!c.left, !!c.moved]), [["n:7", true, false], ["n:5", true, false]]);
  // a whole card whose coins were all regrouped onto other cards
  const two = D.storiesView(body({ cards: [{ kind: "post", key: POST.id, post: POST, family: null, narrative: null, buyers5m: 10, coinsN: 2, coins: [row("X"), row("Y")] }], themes: [], loose: [], dust: [] }), null);
  const regrouped = D.storiesView(read2, two, true);
  assert.deepEqual(regrouped.cards.map((c) => [c.key, !!c.left, !!c.moved]), [[POST.id, true, true], ["n:5", false, false]]);
  // idle: exactly what the server sent
  const idle = D.storiesView(read2, held, false);
  assert.deepEqual([idle.cards.map((c) => c.key), idle.loose.map((r) => [r.mint, r.left, r.moved])], [["n:5"], [["Z", undefined, undefined]]]);
  for (const w of [D.MOVED_PILL, D.MOVED_TITLE, D.REGROUPED_PILL, D.REGROUPED_TITLE]) assert.doesNotMatch(w, /recommend|good|likely|early|signal|alpha/i);
});
