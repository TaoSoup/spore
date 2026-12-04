// Why a coin is in its story (STORY_LINKS, server lib/stories.mjs `why` on each card coin): one plain sentence for the
// row's hover text (web/src/lib/discover.ts whyText); a card's identity by its story id (cardKey); the chart keys of a
// card led by a story link (story-attention.ts chartKeyOf).
import { test } from "node:test";
import assert from "node:assert/strict";
const D = await import("../src/lib/discover.ts");
const A = await import("../src/lib/story-attention.ts");

test("whyText: one plain sentence per reason, facts only", () => {
  assert.equal(D.whyText({ how: "post", ref: "coffeezilla" }), "Links the same post as this story");
  assert.equal(D.whyText({ how: "narrative", ref: "World Liberty Financial" }), "Tagged with the same narrative: World Liberty Financial");
  assert.equal(D.whyText({ how: "subject", ref: "Jensen Huang" }), "Tagged with the same narrative: Jensen Huang");
  assert.equal(D.whyText({ how: "entity", ref: "World Liberty Financial" }), "Names World Liberty Financial");
  assert.equal(D.whyText({ how: "parody", ref: "USD1 stablecoin" }), "Ticker re-expanded from USD1 stablecoin");
  assert.equal(D.whyText({ how: "child", ref: "WLFI" }), "Priced in $WLFI, launched during this story");
  assert.equal(D.whyText({ how: "child", ref: "$WLFI" }), "Priced in $WLFI, launched during this story", "one dollar sign");
  assert.equal(D.whyText({ how: "family", ref: "FAM" }), "Launched under $FAM, a family waking up now");
  assert.equal(D.whyText({ how: "name", ref: "ni hao cat" }), "Placed by name, not read yet");
  assert.equal(D.whyText({ how: "twin", ref: "Falcon" }), "Same name and ticker as another coin on this card", "SAME_NAME: the name is on the row already");
  assert.equal(D.whyText({ how: "held", ref: "gta 6" }), "Placed earlier: gta 6");
  assert.equal(D.whyText({ how: "held", ref: null }), "Placed earlier");
  assert.equal(D.whyText(null), "");
  assert.equal(D.whyText(undefined), "");
  assert.equal(D.whyText({ how: "other" as never, ref: "x" }), "");
  assert.equal(D.whyText({ how: "entity", ref: "a‮b" }).includes("‮"), false, "ref drawn as plain text");
});

test("cardKey: the story id when the server keeps one, else kind and key", () => {
  assert.equal(D.cardKey({ kind: "narrative", key: "e:5", sid: "s:12" }), "s:12");
  assert.equal(D.cardKey({ kind: "narrative", key: "n:5" }), "narrative:n:5");
  assert.equal(D.cardKey({ kind: "post", key: "1", sid: "bogus" }), "post:1", "a malformed id is ignored");
});

test("chartKeyOf: keys with no series (e:, c:, t:) are left out", () => {
  assert.equal(A.chartKeyOf({ key: "e:5", keys: ["e:5", "n:7", "1987238502124409321"] }), "n:7,1987238502124409321");
  assert.equal(A.chartKeyOf({ key: "e:5", keys: ["e:5", "n:7"] }), "n:7");
  assert.equal(A.chartKeyOf({ key: "e:5", keys: ["e:5"] }), null, "no series at all: no chart");
  assert.equal(A.chartKeyOf({ key: "e:5" }), null, "an entity-only card (the two USD1 parodies) has no series");
  assert.equal(A.chartKeyOf({ key: "c:So11111111111111111111111111111111111111112" }), null, "a child-only card has none either");
  assert.equal(A.chartKeyOf({ key: "n:7" }), "n:7");
  assert.equal(A.chartKeyOf({ key: "t:frogs", keys: ["t:frogs"] }), null);
  assert.equal(A.chartKeyOf({ key: "n:7", keys: ["n:7", "c:So11111111111111111111111111111111111111112"] }), "n:7");
  // a same-name card (SAME_NAME, "w:") has no series, as a burst card ("b:")
  assert.equal(A.chartKeyOf({ key: "w:falcon|falcon", keys: ["w:falcon|falcon"] }), null);
  assert.equal(A.chartKeyOf({ key: "n:7", keys: ["n:7", "w:falcon|falcon", "b:stock"] }), "n:7");
  // a wave card (WAVE_CARDS, "v:") has no series of its own: its members' keys are read
  assert.equal(A.chartKeyOf({ key: "v:jewish", keys: ["w:rabbi|rabbi", "2128933606391509453", "n:3161"] }), "2128933606391509453,n:3161");
  assert.equal(A.chartKeyOf({ key: "v:jewish", keys: ["w:rabbi|rabbi"] }), null);
  assert.equal(A.chartKeyOf({ key: "v:jewish" }), null);
});

test("storiesView: a story id a card already took never drops the next card; it goes by its kind and key", () => {
  const coin = (mint: string) => ({ mint, name: mint, symbol: mint.toUpperCase(), image: null, mcapUsd: 1, priceUsd: 1, buyers5m: 1, tf: { p0: 1, chg: 0, volUsd: 1, buys: 1, sells: 0, buyers: 1, holding: 1 }, liqUsd: 1, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, createdAt: 1 });
  const nar = (id: number) => ({ id, title: `n${id}`, theme: "animals", newCoins1h: 0 });
  const v = D.storiesView({ cards: [
    { kind: "narrative", key: "n:1", sid: "s:12", narrative: nar(1), coins: [coin("a"), coin("b")] },
    { kind: "narrative", key: "n:2", sid: "s:12", narrative: nar(2), coins: [coin("c"), coin("d")] },
  ] } as never, null);
  assert.deepEqual(v.cards.map((c) => D.cardKey(c)), ["s:12", "narrative:n:2"]);
  assert.deepEqual(v.cards[1].coins.map((r) => r.mint), ["c", "d"]);
});

test("rowTitle: the why, then the row's own topic tags when the server sends them (WAVE_CARDS=on); waveSubsText: a wave card's sub-tags", () => {
  assert.equal(D.rowTitle({ why: { how: "post", ref: "x" } }), "Links the same post as this story", "no tags: as whyText");
  assert.equal(D.rowTitle({ why: { how: "post", ref: "x" }, topics: ["hanukkah", "jewish"] }), "Links the same post as this story · Tags: hanukkah, jewish");
  assert.equal(D.rowTitle({ topics: ["rabbi", 5, "", "jewish"] }), "Tags: rabbi, jewish", "a coin alone: its tags only; junk left out");
  assert.equal(D.rowTitle({ why: null, topics: [] }), "");
  assert.equal(D.rowTitle({}), "");
  assert.equal(D.waveSubsText({ tag: "jewish", subs: [{ tag: "hanukkah", coinsN: 7 }, { tag: "rabbi", coinsN: 3 }], coinsN: 15, deployers: 15, entries: 9 }), "hanukkah 7 · rabbi 3");
  assert.equal(D.waveSubsText({ tag: "quantum", subs: [], coinsN: 23, deployers: 22, entries: 18 }), null);
  assert.equal(D.waveSubsText(null), null);
  assert.equal(D.waveSubsText({ subs: "x" } as never), null);
});
