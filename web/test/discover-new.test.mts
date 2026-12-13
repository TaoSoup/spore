// The New view of Discover (web/src/lib/discover-new.ts): the view choice, the two minimums, how a read is laid over the
// list on screen (nothing joins or leaves while it is in use), a New card's header, and the facts both lists' rows gained.
// The pieces drawn from them (components/DiscoverLine.tsx) are rendered to text here too.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoinReward, NewCard, NewCoins, StoryRow } from "../src/lib/api.ts";
const N = await import("../src/lib/discover-new.ts");
const { prefsUrl } = await import("../src/lib/discover.ts");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { FactsLine, RewardChip, SubjectLineBlock } = await import("../src/components/DiscoverLine.tsx");

const NOW = 1_770_000_000, MS = NOW * 1000;
const WALLET = `7xQa${"B".repeat(36)}3fAb`;
const MIN = N.DEFAULT_MIN;
const row = (mint: string, o: Partial<StoryRow> = {}): StoryRow => ({ mint, name: `Coin ${mint}`, symbol: mint.toUpperCase(), createdAt: NOW - 240, buyers5m: 5, mcapUsd: 6000, holders: { n: 20, top10Pct: 33 }, deployer: { wallet: WALLET, short: "7xQa…3fAb", launches24h: 1 }, ...o } as StoryRow);
const card = (key: string, coins = [row(key)], o: Partial<NewCard> = {}): NewCard => ({ key, kind: "new", coins, line: null, origin: null, launch: null, ...o });
const body = (cards: NewCard[], o: Partial<NewCoins> = {}): NewCoins => ({ asOf: NOW, launched: 1723, cards, ...o });
const merge = (cards: NewCard[], was: ReturnType<typeof N.mergeNew> | null = null, o: { hold?: boolean; wait?: boolean; min?: typeof MIN; nowMs?: number } = {}) =>
  N.mergeNew(body(cards), was, { hold: false, wait: false, min: MIN, nowMs: MS, ...o });
const keys = (v: { cards: { uid: string }[] }) => v.cards.map((c) => c.uid);
/// The status line as the page asks for it: every card drawn, closed.
const counted = (v: ReturnType<typeof N.mergeNew>, open = false) => N.newCount(v, v.cards.map((c) => N.drawnRows(c, open)));
const html = (e: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(e).replaceAll("&#x27;", "'");

test("the view: Trending unless another is named; the address wins; Both needs a wide window and is not forgotten", () => {
  assert.equal(N.parseView(null), "trending");
  assert.equal(N.parseView("BOTH"), "trending");
  assert.equal(N.parseView("both"), "both");
  assert.equal(N.urlView("?view=new&tf=5m"), "new");
  assert.equal(N.urlView("?view=old"), null);
  assert.equal(N.urlView(null), null);
  assert.equal(N.viewFor("both", true), "both");
  assert.equal(N.viewFor("both", false), "new");
  assert.equal(N.viewFor("trending", false), "trending");
  assert.deepEqual(N.viewItems(false).map((x) => x.key), ["trending", "new"]);
  assert.deepEqual(N.viewItems(true).map((x) => x.text), ["Trending", "New", "Both"]);
  assert.equal(prefsUrl({ pathname: "/discover", search: "?tf=5m", hash: "" }, "view", "both"), "/discover?tf=5m&view=both");
});

test("the minimums: only the offered values, $4k and 5 holders otherwise", () => {
  assert.equal(N.parseMinMcap("10000"), 10000);
  for (const bad of [null, "", "1", "4001", {}]) assert.equal(N.parseMinMcap(bad), 4000);
  assert.equal(N.parseMinHolders("0"), 0);
  assert.equal(N.parseMinHolders(null), 5);
  assert.equal(N.passesMin(row("a", { mcapUsd: 4000, holders: { n: 5, top10Pct: 90 } }), MIN, NOW), true);
  assert.equal(N.passesMin(row("a", { mcapUsd: 3999 }), MIN, NOW), false);
  assert.equal(N.passesMin(row("a", { holders: { n: 4, top10Pct: 90 } }), MIN, NOW), false);
  assert.equal(N.belowText(row("a", { mcapUsd: 3999 }), MIN), "below $4k");
  assert.equal(N.belowText(row("a", { holders: { n: 4, top10Pct: 99 } }), MIN), "below 5 holders");
});

test("holders not known: never called a small number, listed, and said in words on the status line", () => {
  // the case that hid the biggest coins: an hour-old coin with many buyers and no sure count
  const busy = row("a", { holders: null, createdAt: NOW - 3000, buyers5m: 400, mcapUsd: 124_000 });
  assert.equal(N.belowText(busy, MIN), null);
  assert.equal(N.passesMin(busy, MIN, NOW), true);
  assert.equal(N.passesMin(busy, { mcap: 10_000, holders: 12 }, NOW), true);
  assert.equal(N.passesMin({ ...busy, mcapUsd: 3000 }, MIN, NOW), false);
  // quiet now, but older than the window: its earlier buyers are not known here, so it is not left out either
  assert.equal(N.passesMin({ ...busy, buyers5m: 0 }, MIN, NOW), true);
  const v = merge([card("a", [busy]), card("b")]);
  assert.deepEqual(keys(v), ["a", "b"]);
  const n = counted(v);
  assert.equal(n.n, "2");
  assert.equal(n.note!.text, "1 with no holder count");
  assert.ok(!/yet/.test(n.note!.text + n.note!.title));
  assert.equal(counted(N.setMinNew(v, { ...MIN, holders: 0 })).note, null, "no holders minimum, nothing to say");
  assert.deepEqual(keys(N.setMinNew(v, { ...MIN, holders: 12 })), ["a", "b"]);
});

test("holders not known, launched inside the window with fewer buyers than the minimum: surely under it", () => {
  const r = row("a", { holders: null, createdAt: NOW - 60, buyers5m: 4 });
  assert.equal(N.passesMin(r, MIN, NOW), false);
  assert.equal(N.passesMin({ ...r, buyers5m: 5 }, MIN, NOW), true);
  assert.equal(N.passesMin(r, { ...MIN, holders: 0 }, NOW), true);
  assert.equal(N.passesMin(r, MIN, 0), true, "a read that does not say when it was taken proves nothing");
  // one on screen whose count arrives under the minimum is dimmed like any other
  const was = merge([card("a", [{ ...r, buyers5m: 9 }])]);
  assert.equal(merge([card("a", [{ ...r, buyers5m: 9, holders: { n: 2, top10Pct: 99 } }])], was).cards[0].coins[0].below, "below 5 holders");
});

test("the status line counts the rows drawn, not those behind '+N more coins' or 'Show 20 more'", () => {
  const v = merge([card("a", ["a", "a2", "a3", "a4", "a5"].map((m) => row(m))), card("b")]);
  assert.equal(counted(v).n, "4");
  assert.equal(counted(v, true).n, "6");
  assert.equal(N.newCount(v, [N.drawnRows(v.cards[0], false)]).n, "3");
});

test("the first read: the server's order, no card marked new, broken and repeated ones dropped", () => {
  const v = merge([card("a"), null as never, card("a"), card("b", [row("a"), row("b")]), card("c", []), card("low", [row("low", { mcapUsd: 2600 })])]);
  assert.deepEqual(keys(v), ["a", "b"]);
  assert.deepEqual(v.cards[1].coins.map((r) => r.mint), ["b"]);
  assert.ok(v.cards.every((c) => c.newAt === undefined));
  assert.deepEqual(counted(v), { n: "2", text: "coins shown of 1,723 launched in the last hour", note: null });
  assert.equal(counted({ ...v, launched: null }).text, "coins shown from the last hour");
});

test("idle: a new card joins in its place, marked new for a minute", () => {
  const v = merge([card("n"), card("a")], merge([card("a")]), { nowMs: MS + 10_000 });
  assert.deepEqual(keys(v), ["n", "a"]);
  assert.equal(N.newEntry(v.cards[0], NOW, MS + 20_000).nw.fresh, true);
  assert.equal(N.newEntry(v.cards[0], NOW, MS + 70_000).nw.fresh, false);
  assert.equal(N.newEntry(v.cards[1], NOW, MS + 20_000).nw.fresh, false);
});

test("in use: order and rows stay, numbers move, new cards wait; 'Show 2 new' puts them where they belong", () => {
  const was = merge([card("a"), card("b")]);
  const v = merge([card("n1"), card("b", [row("b", { mcapUsd: 9000 })]), card("n2"), card("a")], was, { hold: true });
  assert.deepEqual(keys(v), ["a", "b"]);
  assert.equal(v.cards[1].coins[0].mcapUsd, 9000);
  assert.deepEqual(v.waiting, ["n1", "n2"]);
  assert.equal(N.showNew(v.waiting.length), "Show 2 new");
  const t = N.takeNew(v, MS + 5);
  // each above the first card on screen that the read lists after it (newest first), nothing else moved
  assert.deepEqual(keys(t), ["n1", "n2", "a", "b"]);
  assert.deepEqual(t.waiting, []);
  assert.ok(t.cards.filter((c) => c.uid.startsWith("n")).every((c) => c.newAt === MS + 5));
  assert.equal(N.takeNew(t, MS), t);
});

test("scrolled past the top, not in use: the list is brought up to date but a new card still waits", () => {
  const v = merge([card("n"), card("b"), card("a")], merge([card("a"), card("b"), card("gone")]), { wait: true });
  assert.deepEqual(keys(v), ["b", "a"]);
  assert.deepEqual(v.waiting, ["n"]);
  // a waiting card that is under a minimum by the next read no longer waits
  assert.deepEqual(merge([card("n", [row("n", { mcapUsd: 3000 })]), card("b"), card("a")], v, { wait: true }).waiting, []);
});

test("a coin falling under a minimum is dimmed first and goes at the next idle read", () => {
  const low = [card("a", [row("a", { mcapUsd: 3100 })]), card("b")];
  const held = merge(low, merge([card("a"), card("b")]), { hold: true });
  assert.equal(held.cards[0].coins[0].below, "below $4k");
  assert.equal(counted(held).n, "1");
  assert.equal(N.newEntry(held.cards[0], NOW).nw.below, true);
  assert.deepEqual(keys(merge(low, held, { hold: true })), ["a", "b"]);
  assert.deepEqual(keys(merge(low, held)), ["b"]);
  // first seen under it by an idle read: one read dimmed, then gone; back over it, it is as before
  const idle = merge(low, merge([card("a"), card("b")]));
  assert.equal(idle.cards[0].coins[0].below, "below $4k");
  assert.deepEqual(keys(merge(low, idle)), ["b"]);
  assert.equal(merge([card("a"), card("b")], idle).cards[0].coins[0].below, undefined);
});

test("a coin the server stopped listing stays, marked left, while the list is in use", () => {
  const was = merge([card("a"), card("b")]);
  const v = merge([card("b")], was, { hold: true });
  assert.deepEqual(keys(v), ["a", "b"]);
  assert.equal(v.cards[0].coins[0].left, true);
  assert.equal(N.newEntry(v.cards[0], NOW).left, true);
  assert.deepEqual(keys(merge([card("b")], v)), ["b"]);
});

test("a card keeps its identity when its key moves to another of its coins", () => {
  const was = merge([card("a", [row("a"), row("a2")])]);
  const v = merge([card("a2", [row("a2")])], was, { wait: true });
  assert.deepEqual(keys(v), ["a"]);
  assert.deepEqual(v.waiting, []);
  assert.equal(N.newEntry(v.cards[0], NOW).key, "new:a");
});

test("another minimum applies at once to the last read; nothing is marked new by it", () => {
  const v = merge([card("a", [row("a", { mcapUsd: 3000 })]), card("b"), card("c", [row("c", { mcapUsd: 50_000 })])]);
  assert.deepEqual(keys(v), ["b", "c"]);
  const lower = N.setMinNew(v, { mcap: 2500, holders: 5 });
  assert.deepEqual(keys(lower), ["a", "b", "c"]);
  assert.ok(lower.cards.every((c) => c.newAt === undefined));
  assert.deepEqual(keys(N.setMinNew(lower, { mcap: 10000, holders: 12 })), ["c"]);
});

test("a live trade moves the price and dims a row it takes under the minimum", () => {
  const v = merge([card("a", [row("a", { priceUsd: 0.006 })])]);
  const trade = (priceUsd: number, s: number) => new Map([["a", [{ mint: "a", time: NOW + s, priceUsd, at: MS + s * 1000 }]]]);
  const down = N.liveNew(v, trade(0.003, 1));
  assert.equal(down.cards[0].coins[0].below, "below $4k");
  assert.equal(N.liveNew(down, trade(0.0061, 2)).cards[0].coins[0].below, undefined);
  assert.equal(N.liveNew(v, new Map()), v);
  assert.deepEqual([...N.newMints(v)], ["a"]);
  assert.equal(N.newMints(null).size, 0);
});

test("an older server: one line, then the list as soon as it is switched on", () => {
  const off = N.mergeNew(N.NEW_OFF, null, { hold: false, wait: false, min: MIN, nowMs: MS });
  assert.equal(off.off, true);
  assert.equal(N.NEW_OFF_TEXT, "New coins are not switched on yet.");
  const on = merge([card("a")], off, { hold: true, wait: true });
  assert.equal(on.off, false);
  assert.deepEqual(keys(on), ["a"]);
  assert.equal(merge([]).cards.length, 0);
  assert.equal(N.emptyNew(merge([])), "No new coins right now.");
  assert.equal(N.emptyNew(merge([card("a", [row("a", { mcapUsd: 2600 })])])), "No new coins are over both minimums right now.");
});

test("a New card's line: a model's, else the coin's own words with a chip saying so, else when and by whom", () => {
  const at = (o: Partial<StoryRow>, c: Partial<NewCard> = {}) => N.newEntry(merge([card("a", [row("a", o)], c)]).cards[0], NOW);
  const bare = at({});
  assert.equal(bare.nw.line.subject, "Coin a");
  assert.match(bare.nw.line.happened, /^launched 4m ago by 7xQa.+3fAb$/);
  assert.equal(bare.nw.saysDeployer, true);
  assert.equal(bare.nw.age, "4m ago");
  // a holder-rewards coin's creator is a program's account: nobody is named
  assert.equal(at({ reward: { kind: "holders", text: "Holder rewards", name: null, pct: null, title: "t" } }).nw.line.happened, "launched 4m ago");
  assert.equal(at({ deployer: null }).nw.line.happened, "launched 4m ago");
  const own = at({ storyLine: { subject: "Umbrella", happened: "Nobody insures memecoins", keys: [], by: "coin", quote: true, source: "description" } as never });
  assert.equal(own.nw.line.quote, true);
  assert.ok(own.nw.line.chips.some((c) => c.text === "coin's own words"));
  assert.equal(own.nw.saysDeployer, false);
});

const line = (subject: string, happened: string) => ({ subject, happened, keys: [], by: "model", quote: false, source: "post" }) as never;
const POST = { id: "1990000000000000001", handle: "zoo", at: NOW - 900, url: "https://x.com/zoo/status/1990000000000000001" };
const ofLeft = {
  line: { subject: "Left", happened: "A frog that voted in Ohio", kind: "event", by: "model", quote: false, chips: ["ai", "coin_line"], of: { mint: "left", symbol: "LEFT" } } as never,
  origin: { source: { kind: "post", handle: "zoo", at: NOW - 900, url: POST.url }, deployer: { wallet: `9Lef${"C".repeat(36)}LLLL`, short: "9Lef…LLLL", launches24h: 3 }, deployers: 2, lead: "left" } as never,
};
test("the server's lead coin left out by a minimum: its line, its source and its launcher are not said of the coin shown", () => {
  const left = row("left", { holders: { n: 3, top10Pct: 99 } });
  const at = (right: Partial<StoryRow>, o: Partial<NewCard> = {}) => N.newEntry(merge([card("left", [left, row("right", right)], { ...ofLeft, ...o })]).cards[0], NOW);
  const e = at({ storyLine: line("Right", "A dog that swam to Cuba") }, { post: POST as never });
  assert.deepEqual(e.rows.map((r) => r.mint), ["right"]);
  assert.equal(`${e.nw.line.subject}: ${e.nw.line.happened}`, "Right: A dog that swam to Cuba");
  assert.deepEqual(e.nw.origin!.map((p) => p.text), ["From @zoo's post", "Deployed by 7xQa…3fAb", "1 launch in 24 h"]);
  // with no card post, the lead coin's own source may not be the shown coin's: not said
  const no = at({ storyLine: line("Right", "A dog that swam to Cuba") });
  assert.deepEqual(no.nw.origin!.map((p) => p.key), ["deployer", "launches"]);
  // nothing of its own to say: who launched it and when
  assert.match(at({}).nw.line.happened, /^launched 4m ago by 7xQa.+3fAb$/);
  // a program's account is nobody, here too
  assert.deepEqual(at({ reward: { kind: "holders", text: "", name: null, pct: null, title: "t" } }, { post: POST as never }).nw.origin!.map((p) => p.key), ["source"]);
  // two coins left, the lead not among them: its source goes too
  const two = N.newEntry(merge([card("left", [left, row("r1"), row("r2")], ofLeft)]).cards[0], NOW);
  assert.deepEqual(two.nw.origin, []);
  // the lead shown: as the server sent it, the coin named
  const both = N.newEntry(merge([card("left", [row("left"), row("right")], ofLeft)]).cards[0], NOW);
  assert.equal(both.nw.line.happened, "A frog that voted in Ohio");
  assert.ok(both.nw.line.chips.some((c) => c.text === "from $LEFT"));
  assert.equal(both.nw.origin![0].text, "From @zoo's post");
});

test("a post is said only of a card that still shows a coin linking it (`post.mints`)", () => {
  const under = row("left", { holders: { n: 3, top10Pct: 99 } });
  const texts = (coins: StoryRow[], mints?: string[]) => N.newEntry(merge([card("left", coins, { ...ofLeft, post: { ...POST, ...(mints ? { mints } : {}) } as never })]).cards[0], NOW);
  // joined by name alone, and the one that links the post is under a minimum
  const gone = texts([under, row("right")], ["left"]);
  assert.ok(!gone.nw.origin!.some((p) => p.text.includes("@zoo")));
  assert.equal(gone.card.post, null);
  // the shown coin links it too, or an older server does not say
  for (const m of [["left", "right"], undefined]) assert.ok(texts([under, row("right")], m).nw.origin!.some((p) => p.text === "From @zoo's post"));
});

test("several coins with nothing to say: the first launch's time, and a wallet only when one launched them all", () => {
  const OTHER = { wallet: `9Lef${"C".repeat(36)}LLLL`, short: "9Lef…LLLL", launches24h: 1 };
  const say = (a: Partial<StoryRow>, b: Partial<StoryRow>) => N.newEntry(merge([card("b", [row("a", { createdAt: NOW - 130, buyers5m: 40, ...a }), row("b", { createdAt: NOW - 1816, ...b })])]).cards[0], NOW).nw.line.happened;
  assert.equal(say({ deployer: OTHER }, {}), "2 coins, first launched 30m ago");
  assert.match(say({}, {}), /^2 coins, first launched 30m ago by 7xQa.+3fAb$/);
  assert.equal(say({ deployer: null }, {}), "2 coins, first launched 30m ago");
  // one coin's own line on a card of several names that coin
  const L = N.newEntry(merge([card("b", [row("a"), row("b", { storyLine: line("Right", "A dog that swam to Cuba") })])]).cards[0], NOW).nw.line;
  assert.ok(L.chips.some((c) => c.text === "from $B"));
});

test("launches of the name: said from 5 wallets, with how many are shown", () => {
  const e = (wallets: number, coins: number) => N.newEntry(merge([card("a", [row("a"), row("a2", { createdAt: NOW - 600 })], { launch: { name: "A", wallets, coins } })]).cards[0], NOW).nw;
  assert.deepEqual(e(12, 16).launch, { wallets: "12", coins: "16", shown: "2 shown" });
  // "shown" is the rows drawn: three until the card is opened
  const five = merge([card("a", ["a", "a2", "a3", "a4", "a5"].map((m) => row(m)), { launch: { name: "A", wallets: 12, coins: 16 } })]).cards[0];
  assert.deepEqual([false, true].map((open) => N.newEntry(five, NOW, MS, open).nw.launch!.shown), ["3 shown", "5 shown"]);
  assert.equal(e(4, 40).launch, null);
  assert.equal(e(12, 3).launch, null);
  assert.equal(e(1, 1).age, "4m to 10m ago");
});

test("the reward chip: each kind's words, the name first in its explanation, nothing for what is not known", () => {
  const v = (kind: string, o: Partial<CoinReward> = {}) => N.rewardView({ kind, text: "", name: null, pct: null, title: "Why.", ...o } as CoinReward);
  assert.deepEqual(v("charity", { name: "NASA Alumni League, Inc." }), { lead: "Charity", rest: ": NASA Alumni League", tip: "NASA Alumni League, Inc. Why." });
  assert.equal(v("charity")!.rest, " via donate.gg");
  assert.equal(v("github", { name: "kobigurk" })!.rest, ": kobigurk");
  assert.equal(v("github")!.rest, " account");
  assert.equal(v("split", { pct: 50 })!.rest, ": 50% donated");
  assert.equal(v("split")!.rest, "");
  assert.deepEqual(["holders", "creator", "donation", "other"].map((k) => v(k)!.lead), ["Holder rewards", "Creator rewards", "Donation", "Other wallet"]);
  for (const bad of [null, undefined, { kind: "toString", title: "x" }, { kind: "creator", title: "" }]) assert.equal(N.rewardView(bad as never), null);
});

test("holders, the ten largest, the bar of buyers and sellers", () => {
  assert.equal(N.holdersText({ n: 1, top10Pct: 100 }), "1 holder");
  assert.equal(N.holdersText(null), null);
  // a near count says so, and works against the minimums like any other
  assert.equal(N.holdersText({ n: 120, top10Pct: null, approx: true }), "~120 holders");
  assert.match(N.holdersTitle({ n: 120, top10Pct: null, approx: true }), /About this many/);
  assert.equal(N.holdersTitle({ n: 120, top10Pct: 30 }), N.HOLDERS_TITLE);
  assert.equal(N.top10Text({ n: 120, top10Pct: null, approx: true }), null);
  assert.equal(N.passesMin(row("a", { holders: { n: 120, top10Pct: null, approx: true } }), MIN, NOW), true);
  assert.equal(N.top10Text({ n: 453, top10Pct: 33.4 }), "top 10 hold 33%");
  assert.equal(N.top10Text({ n: 9, top10Pct: 100 }), null);
  // said once; the chain's chip gives way to the plain words unless it is amber (a narrow list leaves the words out)
  const chip = (amber: boolean) => [{ key: "dev", text: "Dev 2%", amber: false, pending: false, title: "" }, { key: "top10", text: "Top 10 88%", amber, pending: false, title: "" }] as never;
  const t10 = (amber: boolean, h: unknown) => { const x = N.top10Once(chip(amber), h as never); return [x.chips.map((c) => c.key).join(), x.text]; };
  assert.deepEqual(t10(false, { n: 453, top10Pct: 33 }), ["dev", "top 10 hold 33%"]);
  assert.deepEqual(t10(true, { n: 453, top10Pct: 33 }), ["dev,top10", null]);
  assert.deepEqual(t10(false, null), ["dev,top10", null]);
  assert.deepEqual(N.bsBar({ buyers: 30, sellers: 10 } as never, "the last 5 min"), { pct: 75, title: "30 wallets bought, 10 sold $1 or more in the last 5 min" });
  assert.equal(N.bsBar({ buyers: 30 } as never, "x"), null);
  assert.equal(N.bsBar({ buyers: 0, sellers: 0 } as never, "x"), null);
});

test("the logo asks the image proxy for twice its box; another source is left alone", () => {
  assert.equal(N.logoSrc("/api/img?u=abc"), "/api/img?u=abc&w=128");
  assert.equal(N.logoSrc("/api/img?u=abc", 20), "/api/img?u=abc&w=64");
  assert.equal(N.logoSrc("/api/img?u=abc&w=64"), "/api/img?u=abc&w=64");
  assert.equal(N.logoSrc("https://x.test/a.png"), "https://x.test/a.png");
  assert.equal(N.logoSrc(null), null);
});

test("drawn: the reward chip is a closed button, its outside text only text", () => {
  const h = html(createElement(RewardChip, { r: { kind: "github", text: "", name: "<b>x</b>", pct: null, title: "Why." } }));
  assert.match(h, /^<button type="button"/);
  assert.match(h, /aria-expanded="false"/);
  assert.ok(h.includes("&lt;b&gt;x") && !h.includes("<b>x"));
  assert.equal(html(createElement(RewardChip, { r: null })), "");
});

test("drawn: the facts line gives the age and the source; the poster's other coins are in its title", () => {
  const parts = [{ key: "source", text: "From @zoo's post", href: "https://x.com/zoo/status/1", title: "Open the post" }, { key: "role", text: "207 coins from their posts" }, { key: "deployer", text: "Deployed by 7xQa…3fAb", title: WALLET }, { key: "launches", text: "4 launches in 24 h" }];
  const h = html(createElement(FactsLine, { parts: parts as never, age: { text: "4m ago", title: "t" }, fresh: true, L: { badge: null, chips: [{ text: "from $A", title: "" }] } }));
  assert.ok(h.startsWith('<p class="dsc-ft">'));
  assert.ok(h.includes("dsc-newp") && h.includes("4m ago") && h.includes("from $A"));
  // the link stays with the age at the start of the line, before anything that may not fit (the chip here)
  assert.ok(h.indexOf("From @zoo") < h.indexOf("from $A"));
  assert.match(h, /<span class="dsc-ft-a">.*From @zoo's post<\/a><\/span><\/span>/);
  assert.ok(h.includes('title="Open the post 207 coins from their posts"'));
  assert.ok(h.includes("4 launches in 24 h\""), "in the deployer's title");
  assert.ok(!h.includes(">207 coins") && !h.includes(">4 launches"));
});

test("drawn: the headline alone (`plain`) leaves its chips to the facts line", () => {
  const L = { ...N.newEntry(merge([card("a")]).cards[0], NOW).nw.line, badge: "AI", chips: [{ text: "from $A", title: "" }] } as never;
  assert.ok(html(createElement(SubjectLineBlock, { L })).includes("from $A"));
  const h = html(createElement(SubjectLineBlock, { L, plain: true }));
  assert.ok(!h.includes("from $A") && h.includes("Coin a"));
});
