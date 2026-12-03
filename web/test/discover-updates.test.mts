// Story updates on Discover (a server with NARRATIVE_UPDATES=on): the quiet line under a story's header (lib/discover.ts
// updatesView: "Update 2 h ago · 9 new coins · story since Nov 27"), its list oldest first, "Also about ..." lines
// (alsoAboutView), the chart's update ticks (lib/story-attention.ts timesPx), and the markup (components/DiscoverLine.tsx).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { StoryUpdate, StoryUpdates } from "../src/lib/api.ts";
const D = await import("../src/lib/discover.ts");
const A = await import("../src/lib/story-attention.ts");
const L = await import("../src/components/DiscoverLine.tsx");

const NOW = Date.UTC(2026, 11, 1, 12) / 1000, H = 3600, DAY = 86_400;
const SINCE = Date.UTC(2026, 10, 27, 9) / 1000;
const post = (id: string, handle: string | null) => ({ id, handle, text: "t", at: NOW - 2 * H, url: "x" });
const up = (o: Partial<StoryUpdate> = {}): StoryUpdate => ({ at: NOW - 2 * H, subject: null, happened: null, post: null, coins: 1, ...o });
const ups = (o: Partial<StoryUpdates> = {}): StoryUpdates => ({
  n: 3, since: SINCE,
  latest: up({ coins: 9, subject: "Winston", happened: "Owner adopts a new cat named Luna", post: post("1895000000000000001", "catowner") }),
  earlier: [up({ at: NOW - 1 * DAY, coins: 4, subject: "Winston", post: post("1895000000000000002", null) }), up({ at: SINCE, coins: 1 })],
  ...o,
});

test("absent, one update or unreadable: nothing", () => {
  assert.equal(D.updatesView(undefined, NOW), null);
  assert.equal(D.updatesView(null, NOW), null);
  assert.equal(D.updatesView(ups({ n: 1 }), NOW), null);
  assert.equal(D.updatesView(ups({ latest: { at: "x" } as unknown as StoryUpdate }), NOW), null);
});

test("the line: when, new coins (singular), since", () => {
  assert.equal(D.updatesView(ups(), NOW)!.line, "Update 2 h ago · 9 new coins · story since Nov 27");
  assert.equal(D.updatesView(ups({ latest: up({ coins: 1 }) }), NOW)!.line, "Update 2 h ago · 1 new coin · story since Nov 27");
  assert.equal(D.updatesView(ups({ latest: up({ coins: 0 }) }), NOW)!.line, "Update 2 h ago · story since Nov 27");
  assert.doesNotMatch(D.updatesView(ups(), NOW)!.line + D.updatesView(ups(), NOW)!.title, /\b(back|reviv|hot|heating|new!)/i);
});

test("the list: oldest first, happened else subject else nothing, handle linked", () => {
  const v = D.updatesView(ups(), NOW)!;
  assert.deepEqual(v.items.map((x) => x.at), [SINCE, NOW - DAY, NOW - 2 * H]);
  assert.deepEqual(v.items.map((x) => x.text), ["", "Winston", "Owner adopts a new cat named Luna"]);
  assert.deepEqual(v.items.map((x) => x.coins), ["1 coin", "4 coins", "9 coins"]);
  assert.equal(v.items[2].who, "@catowner");
  assert.match(v.items[2].href ?? "", /^https:\/\/x\.com\/.*1895000000000000001$/);
  assert.equal(v.items[1].who, null);
  // earlier capped at 4
  const many = D.updatesView(ups({ n: 9, earlier: Array.from({ length: 7 }, (_, i) => up({ at: NOW - (i + 1) * DAY })) }), NOW)!;
  assert.equal(many.items.length, 5);
});

test("also about: the about words, else a plain fallback; at most 2; bad rows dropped", () => {
  assert.deepEqual(D.alsoAboutView([{ key: "n:2", title: "Trump tariffs" }], "Trump"), [{ key: "n:2", text: "Also about Trump: Trump tariffs" }]);
  assert.equal(D.alsoAboutView([{ key: "n:2", title: "x" }], null)[0].text, "Also about the same subject: x");
  assert.equal(D.alsoAboutView([{ key: "n:2", title: "a" }, { key: "", title: "b" }, { key: "n:3", title: "c" }, { key: "n:4", title: "d" }], "T").length, 1); // the first two only, the keyless one dropped
  assert.deepEqual(D.alsoAboutView(undefined, "T"), []);
});

test("chart ticks: only times inside the series", () => {
  const a = { mode: "buyers" as const, origin: 1000, originKind: "start" as const, points: [], postX: null, from: 0 };
  const geo = { w: 108, h: 100, xs: [], ys: [], line: "", oneY: null, postPx: null, max: 5, x0: 0, x1: 1000 };
  assert.deepEqual(A.timesPx(a, geo, [1000, 1500, 2000, 3000, 500]), [4, 54, 104]);
  assert.deepEqual(A.timesPx(a, geo, undefined), []);
});

test("markup: a closed button with the line; also-about only when on the page", () => {
  const html = renderToStaticMarkup(createElement(L.UpdatesLine, { u: D.updatesView(ups(), NOW) }));
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*>Update 2 h ago · 9 new coins · story since Nov 27<\/button>/);
  assert.equal(renderToStaticMarkup(createElement(L.UpdatesLine, { u: null })), "");
  const items = D.alsoAboutView([{ key: "n:2", title: "Trump tariffs" }, { key: "n:3", title: "Trump coin" }], "Trump");
  const also = renderToStaticMarkup(createElement(L.AlsoAbout, { items, has: (k: string) => k === "n:3", go: () => {} }));
  assert.doesNotMatch(also, /tariffs/);
  assert.match(also, /Also about Trump: Trump coin/);
  assert.equal(renderToStaticMarkup(createElement(L.AlsoAbout, { items, has: () => false, go: () => {} })), "");
});

test("earlier: an old post whose new coins lead is one quiet 'Earlier' line with its age, its line when stored, and the poster linked to it on X", () => {
  const e = { at: NOW - 19 * DAY, handle: "toly", postId: "2121576664559993160", subject: "Jensen Huang", happened: "Poster proposes that Jensen wears a white leather jacket" };
  const v = D.earlierView(e, NOW)!;
  assert.deepEqual([v.text, v.who, v.href], ["Earlier, 19 d ago: Jensen Huang: Poster proposes that Jensen wears a white leather jacket", "@toly", "https://x.com/i/status/2121576664559993160"]);
  assert.equal(D.earlierView({ ...e, subject: null, happened: null }, NOW)!.text, "Earlier post, 19 d ago");
  assert.equal(D.earlierView({ ...e, handle: "not a handle!", postId: "x" }, NOW)!.who, null);
  assert.equal(D.earlierView({ ...e, postId: "javascript:alert(1)" }, NOW)!.href, null);
  for (const bad of [undefined, null, { ...e, at: "x" }]) assert.equal(D.earlierView(bad as never, NOW), null);
  const html = renderToStaticMarkup(createElement(L.EarlierLine, { e: v }));
  assert.match(html, /class="dsc-earlier"/);
  assert.match(html, /href="https:\/\/x\.com\/i\/status\/2121576664559993160"/);
  assert.match(html, /Earlier, 19 d ago: Jensen Huang/);
  assert.equal(renderToStaticMarkup(createElement(L.EarlierLine, { e: null })), "");
});
