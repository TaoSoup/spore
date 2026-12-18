// STORY_CARDS (a server with STORY_CARDS=on): a New card's story lines ("Also: ...", "Earlier: ..."), a header lent by an
// earlier coin's post, the story rows of "Show all" (each with its join as a plain fact), and a Trending row's why "story".
// A card without `story` is drawn exactly as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { CardGroup, NewCard, NewGroup, StoryRow, StoryRowG } from "../src/lib/api.ts";
registerHooks({ load: (url, ctx, next) => (/\.css($|\?)/.test(url) ? { format: "module", source: "", shortCircuit: true } : next(url, ctx)) });
const N = await import("../src/lib/discover-new.ts");
const G = await import("../src/lib/discover-group.ts");
const D = await import("../src/lib/discover.ts");
const React = await import("react"), { createElement } = React;
(globalThis as { React?: unknown }).React = React;
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { GroupFooter } = await import("../src/components/DiscoverGroup.tsx");

const NOW = 1_797_250_000, MS = NOW * 1000;
const coin = (mint: string, name: string, o: Partial<StoryRow> = {}): StoryRow => ({ mint, name, symbol: name.slice(0, 4).toUpperCase(), createdAt: NOW - 300, buyers5m: 5, mcapUsd: 9000, holders: { n: 100, top10Pct: 33 }, image: null, ...o } as StoryRow);
const story = (o: Partial<NonNullable<NewCard["story"]>> = {}): NonNullable<NewCard["story"]> => ({ id: 7, names: ["PopMew", "Pig", "Chud Pigger", "Otig", "Snarvel"], n: 5, earlier: [], earlierN: 0, ...o });
const card = (coins: StoryRow[], o: Partial<NewCard> = {}): NewCard => ({ key: coins[0].mint, kind: "new", coins, line: null, origin: null, launch: null, ...o });
const merged = (c: NewCard) => N.mergeNew({ asOf: NOW, launched: 9, cards: [c] }, null, { hold: false, wait: false, min: N.DEFAULT_MIN, nowMs: MS }).cards[0];

test("storyLines: Also names the card's other names (not the lead's), 3 then +N; Earlier the story's earlier coins, oldest first, then +N", () => {
  const s = N.storyLines({ story: story({ earlier: [{ mint: "m2", name: "Kabomas", ticker: "KAB", rule: "start", at: 2000 }, { mint: "m1", name: "dog wif hat", ticker: "DWH", rule: "url", at: 1000 }, { mint: "m3", name: null, ticker: "XYZ", rule: "post", at: 3000 }, { mint: "m4", name: "Fourth", ticker: null, rule: "post", at: 4000 }], earlierN: 6 }) }, "popmew");
  assert.deepEqual([s?.also, s?.earlier], ["Also: Pig, Chud Pigger, Otig +1", "Earlier: dog wif hat, Kabomas, $XYZ +3"]);
  assert.deepEqual(N.storyLines({ story: story({ names: ["PopMew", "Pig"], earlier: [] }) }, "PopMew"), { also: "Also: Pig", earlier: null, title: N.STORY_LINES_TITLE });
  assert.equal(N.storyLines({ story: story({ names: ["PopMew"], earlier: [] }) }, "Pop Mew"), null, "nothing to say: no line");
  assert.equal(N.storyLines({}, "x"), null);
  assert.equal(N.storyLines({ story: { id: 1 } as never }, "x"), null, "a shape this page does not know");
});

test("a New card: without `story` the entry has no story key and the header is as before; with it, the lines ride on `nw.story` and a lent header quotes the earlier coin's post", () => {
  const plain = merged(card([coin("a", "PopMew"), coin("b", "Pig")]));
  const e0 = N.newEntry(plain, NOW, MS);
  assert.equal("story" in e0.nw, false);
  const withS = merged(card([coin("a", "PopMew"), coin("b", "Pig")], { story: story({ names: ["PopMew", "Pig"], earlier: [{ mint: "e", name: "dog wif hat", ticker: "DWH", rule: "url", at: 1 }], earlierN: 1, header: { mint: "e", postId: "1", text: "The doge that wore a hat" } }) }));
  const e1 = N.newEntry(withS, NOW, MS);
  assert.deepEqual([e1.nw.story?.also, e1.nw.story?.earlier], ["Also: Pig", "Earlier: dog wif hat"]);
  assert.deepEqual([e1.nw.line.happened, e1.nw.line.quote, e1.nw.line.chips.map((c) => c.text)], ["The doge that wore a hat", true, [N.STORY_HEADER_CHIP]]);
  assert.notEqual(e0.nw.line.happened, "The doge that wore a hat");
});

test("whyText: a story row says its join as a plain fact by its rule", () => {
  assert.equal(D.whyText({ how: "story", ref: "post" }), "Same post");
  assert.equal(D.whyText({ how: "story", ref: "quote" }), "Quotes that post");
  assert.equal(D.whyText({ how: "story", ref: "url" }), "Same link");
  assert.equal(D.whyText({ how: "story", ref: "logo_hash" }), "Same logo");
  assert.equal(D.whyText({ how: "story", ref: "mint" }), "Same mint");
  assert.equal(D.whyText({ how: "story", ref: "nope" }), "Same story");
  assert.equal(D.whyText({ how: "post", ref: null }), "Links the same post as this story", "the Trending post case is unchanged");
});

const grp = (o: Partial<CardGroup> = {}): CardGroup => ({ v: 1, leads: ["a"], leadWhy: "real", of: { a: { volume24hUsd: 9000, buyers24h: 50, top3Pct: 10, live: true, pair: null } }, second: null, n: 1, hourN: 0, olderN: 0, feesDiffer: false, pairsDiffer: false, top: null, ...o });
const srow = (mint: string, name: string, rule: string): StoryRowG => ({ mint, name, symbol: name.slice(0, 3).toUpperCase(), image: null, createdAt: NOW - 3 * 86_400, mcapUsd: null, volume24hUsd: 0, buyers24h: null, top3Pct: null, live: false, trading: false, pair: null, fee: null, tag: "story", story: { rule, at: (NOW - 3 * 86_400) * 1000 } });

test("Show all: storyN opens the footer and counts in it; the story rows come last under their own line, each with its fact; a coin drawn above is not repeated; held while in use", () => {
  assert.equal(N.groupMore(grp()), false);
  assert.equal(N.groupMore(grp({ storyN: 1 })), true);
  const g = grp({ storyN: 2 });
  assert.equal(G.groupFoot(g, "a", null)?.n, 3);
  const read: NewGroup = { key: "a", asOf: NOW, rows: [], also: [], rest: 0, cut: false, story: [srow("e1", "dog wif hat", "url"), srow("e2", "Kabomas", "start"), srow("a", "PopMew", "post")] };
  const o = G.mergeOpened(read, null, false);
  assert.equal(o.story?.length, 3);
  const lead = coin("a", "PopMew");
  const v = G.openedView(o, g, lead as never, NOW);
  assert.deepEqual(v.story?.rows.map((r) => [r.mint, r.why, r.tag]), [["e1", "same link", null], ["e2", "first coin of this story", null]], "the lead is not repeated");
  assert.equal(v.story?.head, "Same story, other names · 2");
  assert.deepEqual(v.story?.rows[0].detail.slice(0, 1), [{ k: "Linked by", v: "same link" }]);
  const held = G.mergeOpened({ ...read, story: [srow("e1", "dog wif hat", "url")] }, o, true);
  assert.deepEqual(held.story?.map((r) => r.mint), ["e1", "e2", "a"], "in use: the rows stay in place");
  // no story in the read: nothing of it
  const none = G.openedView(G.mergeOpened({ ...read, story: undefined }, null, false), grp(), lead as never, NOW);
  assert.equal(none.story, undefined);
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(GroupFooter, { foot: { n: 3, parts: [] }, open: true, onToggle: () => {}, list: v, error: null, onRetry: () => {}, chart: false, label: "PopMew" })));
  assert.ok(html.includes("Same story, other names · 2") && html.includes("dog wif hat") && html.includes("t-story") && html.includes("same link"));
});

test("review fixes: moreInStory said apart from Earlier; a moved Trending coin keeps its why with the story beside it; story rows the foot counted but the read lacks are said", () => {
  const e = [{ mint: "m1", name: "dog wif hat", ticker: "DWH", rule: "url", at: 1000 }];
  assert.equal(N.storyLines({ story: story({ names: ["PopMew"], earlier: e, earlierN: 1, moreInStory: 15 }) }, "PopMew")?.earlier, "Earlier: dog wif hat · 15 more in this story");
  assert.equal(N.storyLines({ story: story({ names: ["PopMew"], earlier: e, earlierN: 1 }) }, "PopMew")?.earlier, "Earlier: dog wif hat", "an older server: as before");
  assert.equal(D.whyText({ how: "twin", ref: "Pig", story: "post" }), "Same name and ticker as another coin on this card · Same post");
  assert.equal(D.whyText({ how: "story", ref: "url" }), "Same link");
  const read: NewGroup = { key: "a", asOf: NOW, rows: [], also: [], rest: 0, cut: false, story: [srow("e1", "dog wif hat", "url")] };
  const v = G.openedView(G.mergeOpened(read, null, false), grp({ storyN: 3 }), coin("a", "PopMew") as never, NOW);
  assert.equal(v.story?.end, "2 more of this story not loaded");
  assert.equal(G.openedView(G.mergeOpened(read, null, false), grp({ storyN: 1 }), coin("a", "PopMew") as never, NOW).story?.end, null);
});
