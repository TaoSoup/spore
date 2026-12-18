// An older coin on a New card (a server with OG_WOKE=on): the second row tagged "Older · woke now" or "Older · trading", its age
// from the time Spore has known it when its launch was not seen ("35d+"), its live market cap, kept whichever coin leads, never
// "this hour" for its first trade here, counted in "Show all", and its own part of the opened list. The GiGi case of Dec 18 2026.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { CardGroup, GroupFacts, GroupPair, GroupRow, GroupSecond, NewCard, NewGroup, OldFacts, OldRow, StoryRow } from "../src/lib/api.ts";
registerHooks({ load: (url, ctx, next) => (/\.css($|\?)/.test(url) ? { format: "module", source: "", shortCircuit: true } : next(url, ctx)) });
const N = await import("../src/lib/discover-new.ts");
const G = await import("../src/lib/discover-group.ts");
const React = await import("react"), { createElement } = React;
(globalThis as { React?: unknown }).React = React;
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { SlimRow } = await import("../src/components/DiscoverGroup.tsx");

const NOW = 1_797_250_000, MS = NOW * 1000, MIN = N.DEFAULT_MIN, M = 60, H = 3600, D = 86_400;
type F = { live?: boolean; v?: number | null; b?: number | null; t3?: number | null; pair?: GroupPair | null };
const facts = (o: F): GroupFacts & { pair: GroupPair | null } => ({ volume24hUsd: o.v ?? 0, buyers24h: o.b ?? null, top3Pct: o.t3 ?? null, live: o.live ?? true, pair: o.pair ?? null });
const coin = (mint: string, age: number, mcapUsd: number | null, o: Partial<StoryRow> = {}): StoryRow => ({ mint, name: "GiGi", symbol: "GIGI", createdAt: NOW - age, buyers5m: 5, mcapUsd, holders: { n: 100, top10Pct: 33 }, reward: null, image: null, tf: { p0: null, chg: 1, volUsd: 5, buys: 3, sells: 1, buyers: 3, sellers: 1 }, ...o } as StoryRow);
const row = (mint: string, o: Partial<GroupRow> & F = {}): GroupRow => { const { v, b, t3, live, ...x } = o; return { mint, name: "Gigi the cat", symbol: "GIGI", image: null, createdAt: null, firstSeenAt: NOW - 20 * M, mcapUsd: 3241, trading: false, fee: null, ...facts({ v, b, t3, live }), ...x, pair: x.pair ?? null }; };
const WOKE: OldFacts = { state: "woke", match: "tt", of: "copy", knownSince: NOW - 38 * D };
const oldRow = (mint: string, old: OldFacts = WOKE, o: Partial<GroupRow> & F = {}): OldRow & GroupSecond => ({ ...row(mint, { v: 900, b: 14, t3: 40, ...o }), tag: "old", old });
const group = (leads: string[], of: Record<string, F>, o: Partial<CardGroup> = {}): CardGroup => ({ v: 1, leads, leadWhy: "real", of: Object.fromEntries(Object.entries(of).map(([k, x]) => [k, facts(x)])), second: null, n: leads.length, hourN: 0, olderN: 0, feesDiffer: false, pairsDiffer: false, top: null, ...o });
const card = (coins: StoryRow[], g: CardGroup): NewCard => ({ key: "g", kind: "new", coins, line: null, origin: null, launch: null, group: g });
const merge = (cards: NewCard[]) => N.mergeNew({ asOf: NOW, launched: 9, cards }, null, { hold: false, wait: false, min: MIN, nowMs: MS });
const html = (e: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(createElement(MemoryRouter, null, e)).replaceAll("&#x27;", "'");
const second = (v: ReturnType<typeof merge>) => { const c = v.cards[0]; return G.slimView(c.group!.second!, G.leadView(c.coins[0], c.group!, NOW).coin, c.coins[0].name, NOW); };

test("1. the woke row: its tag, an age of at least the time Spore has known it, its market cap, its other name, never quiet", () => {
  const v = merge([card([coin("copy", 4 * M, 6000)], group(["copy"], { copy: { v: 4000, b: 60, t3: 20 } }, { second: oldRow("gigi"), oldN: 1 }))]);
  const s = second(v);
  assert.equal(s.tag, "old");
  assert.equal(G.tagLabel(s.tag!, s.most, s.old), "Older · woke now");
  assert.equal(s.age, "38d+");
  assert.match(s.ageTitle, /^Launch not seen\. Spore has known this coin since [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/);
  assert.equal(s.mcap, "$3.24K");
  assert.equal(s.name, "Gigi the cat");
  assert.equal(s.quiet, false);
  assert.deepEqual(s.detail.find((x) => x.k === "Linked by"), { k: "Linked by", v: "same ticker" });
  assert.ok(s.detail.some((x) => x.k === null && /does not know/.test(x.v)));
  assert.equal(s.detail.find((x) => x.k === "Age")?.v, "38d+");
  assert.equal(s.detail.some((x) => x.k === "Not marked OG"), false);
  // nothing more behind "Show all": the one older coin is the row
  assert.equal(G.groupFoot(v.cards[0].group!, "copy", null), null);
  const out = html(createElement(SlimRow, { v: s, chart: true }));
  assert.match(out, /Older · woke now/);
  assert.match(out, /Older coin, same ticker or name: /);
  assert.match(out, /t-old woke/);
});

test("2. already trading: its own words; a seen launch gives the plain age; a same-name match says nothing more is assumed", () => {
  const t: OldFacts = { state: "trading", match: "nn", of: "copy" };
  const v = merge([card([coin("copy", 4 * M, 6000)], group(["copy"], { copy: { v: 4000, t3: 20 } }, { second: oldRow("o", t, { createdAt: NOW - 3 * D, name: "GiGi" }), oldN: 1 }))]);
  const s = second(v);
  assert.equal(G.tagLabel("old", false, s.old), "Older · trading");
  assert.equal(s.age, "3d");
  assert.equal(s.name, null);
  assert.deepEqual(s.detail.find((x) => x.k === "Linked by"), { k: "Linked by", v: "same name" });
  assert.equal(s.detail.some((x) => x.k === null && /does not know/.test(x.v)), false);
});

test("3. an old row this page cannot read is not drawn", () => {
  const bad = { ...oldRow("o"), old: { state: "asleep", match: "tt", of: "copy" } } as unknown as GroupSecond;
  const v = merge([card([coin("copy", 4 * M, 6000)], group(["copy"], { copy: { v: 4000 } }, { second: bad, oldN: 1 }))]);
  assert.equal(v.cards[0].group!.second, null);
});

test("4. another lead under the reader's minimums: the older row stays, is not counted as this hour, and 'Show all' counts it right", () => {
  // the server's first coin is under $4K: the page leads with the other one; the server's first does not trade
  const g = group(["a", "b"], { a: { v: 800, t3: 20 }, b: { v: 300, t3: 20 } }, { second: oldRow("gigi"), n: 2, hourN: 1, oldN: 2 });
  const v = merge([card([coin("a", 3 * M, 3000), coin("b", 6 * M, 5000)], g)]);
  const c = v.cards[0];
  assert.equal(c.coins[0].mint, "b");
  assert.equal(c.group!.second?.mint, "gigi");
  assert.equal(c.group!.second?.tag, "old");
  assert.equal(c.group!.hourN, 1); // the server's first coin, launched this hour, and only it
  assert.equal(c.group!.olderN, 0);
  assert.deepEqual(c.group!.spare?.map((x) => x.mint), ["a"]);
  // the two of the name and the two older coins, the one on the card among them (as "tickN" counts)
  assert.equal(G.groupFoot(c.group!, "b", null)?.n, 2 + 2);
});

test("5. the server's first coin trades as a coin of the name: it takes the row, the older coin waits under 'Show all'", () => {
  const g = group(["a", "b"], { a: { v: 40_000, t3: 20 }, b: { v: 300, t3: 20 } }, { second: oldRow("gigi"), n: 2, oldN: 1 });
  const v = merge([card([coin("a", 3 * M, 3000), coin("b", 6 * M, 5000)], g)]);
  const c = v.cards[0];
  assert.equal(c.coins[0].mint, "b");
  assert.equal(c.group!.second?.mint, "a");
  assert.equal(c.group!.spare?.length ?? 0, 0);
  assert.equal(G.groupFoot(c.group!, "b", null)?.n, 3);
});

test("6. the real age: an older coin first stored a few minutes ago is not 'this hour'", () => {
  assert.equal(N.bornAt({ createdAt: null, firstSeenAt: NOW - 5 * M, old: WOKE }), NOW - 38 * D);
  assert.equal(N.bornAt({ createdAt: NOW - 2 * D, firstSeenAt: null, old: WOKE }), NOW - 2 * D);
  assert.equal(N.bornAt({ createdAt: null, firstSeenAt: NOW - 5 * M }), NOW - 5 * M);
});

test("7. the opened list: the older coins under their own line, tagged, the one on the card and one drawn by the card left out", () => {
  const v = merge([card([coin("copy", 4 * M, 6000)], group(["copy"], { copy: { v: 4000, t3: 20 } }, { second: oldRow("gigi"), oldN: 3, n: 2 }))]);
  const c = v.cards[0];
  const read: NewGroup = { key: "g", asOf: NOW, rows: [row("x", { createdAt: NOW - 30 * M, name: "GiGi", b: 3, v: 50, t3: 10 })], rest: 0, cut: false, old: [oldRow("gigi"), oldRow("o2", { state: "trading", match: "tn", of: "copy" }), oldRow("o3")] };
  const o = G.mergeOpened(read, null, false);
  const view = G.openedView(o, c.group!, c.coins[0], NOW, new Set(["o3"]));
  assert.deepEqual(view.rows.map((r) => r.mint), ["x"]);
  assert.deepEqual(view.old?.rows.map((r) => [r.mint, r.tag, G.tagLabel(r.tag!, r.most, r.old)]), [["o2", "old", "Older · trading"]]);
  assert.equal(view.old?.head, "Older, same ticker or name · 1");
  assert.equal(view.end, null);
  // held while in use: the same older rows, the read's figures
  const held = G.mergeOpened({ ...read, old: [oldRow("o2", { state: "trading", match: "tn", of: "copy" }, { mcapUsd: 9000 })] }, o, true);
  assert.deepEqual(held.old?.map((r) => [r.mint, r.mcapUsd]), [["gigi", 3241], ["o2", 9000], ["o3", 3241]]);
});

test("8. without OG_WOKE nothing changes: no old rows, no count", () => {
  const g = group(["copy"], { copy: { v: 4000 } }, { n: 3 });
  assert.equal(N.groupMore(g), true);
  const o = G.mergeOpened({ key: "g", asOf: NOW, rows: [], rest: 0, cut: false }, null, false);
  assert.equal("old" in o, false);
});
