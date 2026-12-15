// Same-name coins on one New card (web/src/lib/discover-new.ts groupOf and the merge, web/src/lib/discover-group.ts every word,
// web/src/components/DiscoverGroup.tsx the markup): which coin leads under the reader's minimums, what stays still while the
// list is in use, the two slots against the lead, the footer, the detail panel's lines and the opened list. The figures are
// live ones of Dec 14 2026. A card without a group this page knows is drawn as it always was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import type { CardGroup, CoinReward, GroupFacts, GroupPair, GroupRow, GroupSecond, NewCard, NewGroup, StoryRow } from "../src/lib/api.ts";
// the components bring their style sheets along, which node cannot load: nothing is loaded in their place
registerHooks({ load: (url, ctx, next) => (/\.css($|\?)/.test(url) ? { format: "module", source: "", shortCircuit: true } : next(url, ctx)) });
const N = await import("../src/lib/discover-new.ts");
const G = await import("../src/lib/discover-group.ts");
const React = await import("react"), { createElement } = React;
(globalThis as { React?: unknown }).React = React; // tsx reads no jsx setting here and writes React.createElement
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { GroupFooter, SlimRow } = await import("../src/components/DiscoverGroup.tsx");

const NOW = 1_797_250_000, MS = NOW * 1000, MIN = N.DEFAULT_MIN, M = 60, H = 3600, D = 86_400;
const pair = (mint: string, symbol: string, name: string): GroupPair => ({ mint, symbol, name, image: null });
const WBTC = pair("3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", "WBTC", "Wrapped BTC (Wormhole)"), USDC = pair("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USDC", "USD Coin");
const MCD = pair("MCDx1", "MCDx", "McDonald's xStock"), MSFT = pair("MSFTx1", "MSFTx", "Microsoft xStock");
const fee = (kind: CoinReward["kind"], name: string | null = null): CoinReward => ({ kind, text: kind, name, title: `Title of ${kind}.` });
type F = { live?: boolean; v?: number | null; b?: number | null; t3?: number | null; pair?: GroupPair | null; says?: string };
const facts = (o: F): GroupFacts & { pair: GroupPair | null } => ({ volume24hUsd: o.v ?? 0, buyers24h: o.b ?? null, top3Pct: o.t3 ?? null, live: o.live ?? true, pair: o.pair ?? null, ...(o.says ? { says: o.says } : {}) });
const coin = (mint: string, age: number, mcapUsd: number | null, o: Partial<StoryRow> = {}): StoryRow => ({ mint, name: "Rex", symbol: "REX", createdAt: NOW - age, buyers5m: 5, mcapUsd, holders: { n: 100, top10Pct: 33 }, reward: fee("creator"), image: null, tf: { p0: null, chg: 1, volUsd: 5, buys: 3, sells: 1, buyers: 3, sellers: 1 }, ...o } as StoryRow);
const slim = (mint: string, age: number | null, o: F & Partial<GroupRow> = {}): GroupRow => { const { v, b, t3, says, live, ...x } = o; return { mint, name: "Rex", symbol: "REX", image: null, createdAt: age === null ? null : NOW - age, mcapUsd: 5000, trading: true, fee: null, ...facts({ v, b, t3, says, live }), ...x, pair: x.pair ?? null }; };
const second = (mint: string, age: number | null, tag: GroupSecond["tag"], why: GroupSecond["why"] | undefined, o: F & Partial<GroupSecond> = {}): GroupSecond => ({ ...slim(mint, age, o), tag, ...(why ? { why } : {}), ...(o.rivalUsd !== undefined ? { rivalUsd: o.rivalUsd } : {}) });
const group = (leads: string[], of: Record<string, F>, o: Partial<CardGroup> = {}): CardGroup => ({ v: 1, leads, leadWhy: "real", of: Object.fromEntries(Object.entries(of).map(([k, x]) => [k, facts(x)])), second: null, n: leads.length, hourN: 0, olderN: 0, feesDiffer: false, pairsDiffer: false, top: null, ...o });
const card = (key: string, coins: StoryRow[], g?: CardGroup, o: Partial<NewCard> = {}): NewCard => ({ key, kind: "new", coins, line: null, origin: null, launch: null, ...(g ? { group: g } : {}), ...o });
type View = ReturnType<typeof N.mergeNew>;
const merge = (cards: NewCard[], was: View | null = null, o: { hold?: boolean; wait?: boolean; min?: typeof MIN; at?: number } = {}): View => N.mergeNew({ asOf: NOW, launched: 9, cards }, was, { hold: false, wait: false, min: MIN, nowMs: MS + (o.at ?? 0), ...o });
const leads = (v: View) => v.cards.map((c) => c.coins.map((r) => r.mint).join("+"));
const two = (v: View, i = 0) => v.cards[i].group?.second?.mint ?? null;
const foot = (v: View, i = 0) => { const c = v.cards[i]; return G.groupFoot(c.group!, c.coins[0].mint, c.launch); };
const words = (v: View, i = 0) => { const f = foot(v, i); return f && [`Show all ${f.n}`, ...f.parts.map((p) => p.text)]; };
const lead = (v: View, i = 0) => G.leadView(v.cards[i].coins[0], v.cards[i].group!, NOW);
const row2 = (v: View, i = 0) => { const c = v.cards[i]; return G.slimView(c.group!.second!, lead(v, i).coin, c.coins[0].name, NOW); };
const cell = (d: { k: string | null; v: string; sub?: string[] }[], k: string | null) => d.find((x) => x.k === k);
const html = (e: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(createElement(MemoryRouter, null, e)).replaceAll("&#x27;", "'");

const INSCRIBE = () => card("k", [coin("a6", 6 * M, 3200), coin("a9", 9 * M, 7000), coin("a12", 12 * M, 24_000), coin("a34", 34 * M, 192_000)],
  group(["a12", "a34", "a6", "a9"], { a12: { v: 21_800, b: 728, t3: 17 }, a6: { v: 3000, b: 76, t3: 20 }, a9: { v: 900, b: 9, t3: 99 }, a34: { v: 506_000, b: 2837, t3: 7 } },
    { second: second("a34", 34 * M, "most", "young", { v: 506_000, b: 2837, t3: 7, fee: fee("other") }), n: 23, hourN: 16, olderN: 5, feesDiffer: true, pairsDiffer: true }), { launch: { name: "Inscribe", wallets: 11, coins: 12 } });
const QPROOF = () => card("q", [coin("l", 46 * M, 5300, { name: "q-proof", reward: fee("github", "davidchaum") })], group(["l"], { l: { v: 75_700, b: 553, t3: 11, pair: WBTC } }, { second: second("o", 11 * H, "og", undefined, { name: "Q-Proof", v: 220_000, t3: 4, fee: fee("github", "timechainimmortality") }), n: 29, pairsDiffer: true, feesDiffer: true }));
const STRANGER = () => card("s", [coin("l", 46 * M, 5840, { reward: fee("github", "pruthviraj32") })], group(["l"], { l: { v: 140_900, t3: 4, says: "all fees to his github" } }, { second: second("o", 3 * D, "also", "small", { v: 18_600, b: 161, t3: 11, fee: fee("github", "Pruthviraj32"), says: "fees to his github", holders: 200 }), n: 9, feesDiffer: true }));
const REX = () => card("r", [coin("l", 5 * M, 4060, { reward: fee("holders") })], group(["l"], { l: { v: 14_000, b: 201, t3: 17 } }, { second: second("o", 27 * D, "also", "small", { v: 7900, t3: 30, fee: fee("holders") }), n: 14, pairsDiffer: true, top: { mint: "t", volume24hUsd: 73_500, live: false, buyers24h: 400, top3Pct: 20 } }));
const QUANT = (n = 57) => card("u", [coin("l", 5 * M, 4100)], group(["l"], { l: { v: 9000, t3: 20 } }, { second: second("o", 2 * D, "also", "unknown", { v: 363_000 }), n, top: { mint: "t", volume24hUsd: 698_000, live: true, buyers24h: 3, top3Pct: 100 } }));

test("1. no group, or one of another version: the card, its entry and what holds it are as they were", () => {
  const was = [coin("a", 60, 6000), coin("b", 90, 7000)], plainV = merge([card("k", was)]);
  for (const g of [undefined, { ...group(["a"], { a: {} }), v: 2 } as unknown as CardGroup, group(["zz"], {}), { v: 1 } as unknown as CardGroup]) {
    const v = merge([card("k", was, g)]);
    assert.deepEqual(leads(v), ["a+b"]);
    assert.deepEqual(N.newEntry(v.cards[0], NOW), N.newEntry(plainV.cards[0], NOW));
    assert.equal("group" in N.newEntry(v.cards[0], NOW).nw, false);
    const h = merge([card("k", was, g)], v, { hold: true });
    assert.deepEqual(N.newEntry(h.cards[0], NOW), N.newEntry(merge([card("k", was)], plainV, { hold: true }).cards[0], NOW));
  }
});

test("2. the lead is the first of the server's leads over the reader's minimums, one row; none over them: no card", () => {
  const v = merge([INSCRIBE()]);
  assert.deepEqual(leads(v), ["a12"]);
  assert.deepEqual(leads(N.setMinNew(v, { ...MIN, mcap: 10_000 })), ["a12"]);
  assert.deepEqual(leads(N.setMinNew(v, { mcap: 2500, holders: 12 })), ["a12"], "a coin under $4K never leads while another passes");
  assert.equal(N.newCount(v, v.cards.map((c) => N.drawnRows(c, false))).n, "1", "the status line counts leads");
  const under = merge([card("k", [coin("a", 60, 3900)], group(["a"], { a: {} }))]);
  assert.deepEqual([leads(under), N.emptyNew(under)], [[], "No new coins are over both minimums right now."]);
  // the second row may be under the minimums
  assert.equal(two(merge([card("k", [coin("a", 60, 4100)], group(["a"], { a: {} }, { second: second("b", D, "also", "small", { mcapUsd: 900 }), n: 2 }))])), "b");
  const e = N.newEntry(v.cards[0], NOW);
  assert.deepEqual([e.rows.length, e.head, e.nw.hidden, e.nw.launch, e.nw.older, e.nw.why, e.nw.age], [1, false, null, null, [], null, "12m ago"]);
});

test("2b. a lead that falls under a minimum stays once, dimmed, and then gives way", () => {
  const g = (cap: number) => card("k", [coin("a", 60, cap), coin("b", 300, 9000)], group(["a", "b"], { a: {}, b: {} }, { n: 2 }));
  const v = merge([g(5000)]), once = merge([g(3000)], v), gone = merge([g(3000)], once);
  assert.deepEqual([leads(once), once.cards[0].coins[0].below, leads(gone), gone.cards[0].uid], [["a"], "below $4k", ["b"], "k"]);
  const alone = (cap: number) => card("k", [coin("a", 60, cap)], group(["a"], { a: {} }));
  assert.deepEqual(leads(merge([alone(3000)], merge([alone(3000)], merge([alone(5000)])))), []);
});

test("2c. the reader's minimums leave the server's first coin out: it is the second row when it trades most, and never goes missing", () => {
  // Magic Computer Swarm: the one over $4K has no buyers, the busy one is at $3.73K
  const c = (older: number, at = 3731) => card("k", [coin("busy", 51 * M, at), coin("top", 50 * M, 4060, { buyers5m: 0 })],
    group(["busy", "top"], { busy: { v: 44_700, b: 256, t3: 12 }, top: { v: 5480, b: 10, t3: 99 } }, { leadWhy: "buyers", second: second("old", 11 * H, "also", "lead", { v: older, t3: 12, rivalUsd: 44_700 }), n: 31, hourN: 15, olderN: 14 }));
  const v = merge([c(36_200)]), g = v.cards[0].group!;
  assert.deepEqual([leads(v), g.second!.mint, g.second!.tag, g.second!.why], [["top"], "busy", "most", "young"]);
  assert.deepEqual([g.spare!.map((x) => x.mint), g.hourN, g.olderN, 1 + 1 + g.hourN + g.olderN], [["old"], 14, 15, 31]);
  const o = G.openedView(G.mergeOpened({ key: "k", asOf: NOW, rows: [slim("top", 50 * M), slim("x", 2 * D)], rest: 27, cut: false }, null, false), g, v.cards[0].coins[0], NOW);
  assert.deepEqual([o.rows.map((r) => r.mint), o.end], [["old", "x"], "27 more: no buyers this hour, or under $5K in 24 h"]);
  // an older one with more: the server's second stays, and the busy coin leads the opened list instead
  const w = merge([c(400_000)]), h = w.cards[0].group!;
  assert.deepEqual([h.second!.mint, h.second!.why, h.spare!.map((x) => x.mint), h.hourN, h.olderN], ["old", "close", ["busy"], 15, 14]);
  assert.match(G.whyNotOg(h.second!)!, /another at \$44\.7K/, "its rival is not the new coin on this page");
  // over the minimum nothing is changed
  assert.equal(merge([c(36_200, 5000)]).cards[0].group!.second!.mint, "old");
  // the server's second is the one drawn on top: no second row but the server's first coin, when it trades
  const s = merge([card("k", [coin("a", 60, 3000, { tf: null, buyers5m: 0 }), coin("b", 600, 9000)], group(["a", "b"], { a: { v: 9000, t3: 5, live: false }, b: { v: 99_000, t3: 5 } }, { second: second("b", 600, "most", "young", { v: 99_000, t3: 5 }), n: 3, hourN: 1 }))]);
  assert.deepEqual([leads(s), two(s), s.cards[0].group!.spare!.map((x) => x.mint), s.cards[0].group!.hourN], [["b"], null, ["a"], 2]);
});

test("3. cards stand by the launch of the lead they draw; in use nothing moves and the figures follow", () => {
  const x = card("x", [coin("x1", 8 * M, 9000)], group(["x1"], { x1: {} })), v = merge([x, INSCRIBE(), REX()]);
  assert.deepEqual(leads(v), ["l", "x1", "a12"]);
  const next = INSCRIBE();
  next.group = { ...next.group!, leads: ["a6", "a12", "a34", "a9"], second: second("a9", 9 * M, "most", "young", { v: 900_000 }), n: 30, hourN: 23, feesDiffer: false };
  next.coins = next.coins.map((r) => (r.mint === "a6" || r.mint === "a12" ? { ...r, mcapUsd: 50_000 } : r));
  const h = merge([next, x, REX()], v, { hold: true });
  assert.deepEqual([leads(h), h.cards[2].coins[0].mcapUsd, two(h, 2)], [["l", "x1", "a12"], 50_000, "a34"]);
  assert.deepEqual(words(h, 2), ["Show all 30", "12 launched this hour by 11 wallets", "pairs differ", "fees differ"], "the pieces stay, the number follows");
  const same = INSCRIBE(); same.group!.second = { ...same.group!.second!, tag: "og", volume24hUsd: 600_000 };
  assert.deepEqual([merge([same, x, REX()], v, { hold: true }).cards[2].group!.second!.tag, row2(merge([same], null)).vol], ["og", "$600K"], "the same coin takes its new tag and figures");
  const idle = merge([next, x, REX()], h);
  assert.deepEqual([leads(idle), two(idle, 1)], [["l", "a6", "x1"], "a9"]);
  // a card the read lost stays, marked; a group that comes or goes meanwhile waits for an idle list
  const lost = merge([x], v, { hold: true });
  assert.deepEqual([lost.cards[2].coins[0].left, two(lost, 2)], [true, "a34"]);
  const bare = merge([card("k", INSCRIBE().coins)], merge([INSCRIBE()]), { hold: true });
  assert.deepEqual([leads(bare), two(bare)], [["a12"], "a34"]);
  const old = merge([INSCRIBE()], merge([card("k", INSCRIBE().coins)]), { hold: true });
  assert.deepEqual([leads(old), old.cards[0].group], [["a9+a12+a34"], undefined]);
  // the last coin beyond the two rows goes: the footer does not
  const small = REX(); small.group!.n = 2;
  assert.equal(foot(merge([small], merge([REX()]), { hold: true }))!.n, 14);
  assert.equal(foot(merge([small], merge([REX()]))), null);
});

test("3b. the card keeps its identity when the server's key and lead move", () => {
  const v = merge([INSCRIBE()]), next = INSCRIBE();
  next.key = "k2"; next.coins = next.coins.slice(0, 2).map((r) => ({ ...r, mcapUsd: 8000 })); next.group!.leads = ["a6", "a9"];
  const w = merge([next], v);
  assert.deepEqual([leads(w), w.cards[0].uid, w.cards[0].newAt], [["a6"], "k", undefined]);
});

test("4. the two slots against the lead: different bright, the same faint, what cannot be compared plain", () => {
  const q = merge([QPROOF()]), a = lead(q).line, b = row2(q).line;
  assert.deepEqual([a.fee.text, a.fee.state, a.pair!.text, a.pair!.state], ["@davidchaum", "plain", "Bitcoin", "plain"]);
  assert.deepEqual([b.fee.text, b.fee.state, b.pair!.text, b.pair!.state, b.pair!.mint], ["@timechainimmortality", "dif", "SOL", "dif", null]);
  assert.equal(b.say, "Fee goes to GitHub account @timechainimmortality, different from the new coin. Priced in SOL, different from the new coin. Details");
  assert.equal(row2(q).name, null, "q-proof and Q-Proof are one name");
  const s = row2(merge([STRANGER()]));
  assert.deepEqual([s.line.fee.state, s.line.pair], ["same", null]);
  assert.equal(s.line.say, "Fee goes to GitHub account @Pruthviraj32, same as the new coin. Priced in SOL, same as the new coin. Details");
  assert.equal(row2(merge([REX()])).line.fee.state, "same");
  const st = (x: CoinReward | null, y: CoinReward | null) => G.groupLine({ mint: "m", pair: null, fee: x, volume24hUsd: 1, buyers24h: 1, top3Pct: 1 }, { mint: "n", pair: null, fee: y, volume24hUsd: 1, buyers24h: 1, top3Pct: 1 }).fee;
  assert.deepEqual([st(fee("other"), fee("other")).state, st(fee("split"), fee("split")).state, st(fee("github"), fee("github", "x")).state], ["plain", "plain", "plain"]);
  assert.deepEqual([st(null, fee("creator")).state, st(null, null).text, st(fee("creator"), null).state, st(fee("charity", "Red Cross, Inc."), fee("charity", "Red Cross")).state], ["faint", "not read", "plain", "same"]);
  assert.equal(st(fee("holders"), fee("creator")).state, "dif");
  assert.equal(G.leadView(coin("l", 60, 5000), group(["l"], { l: {} }), NOW).line.fee.state, "faint", "the default, on the lead");
});

test("4b. what a coin is priced in, as people call it", () => {
  const n = (name: string, symbol = "X") => G.pairName(pair("m1", symbol, name));
  assert.deepEqual([G.pairName(null), G.pairName(WBTC), G.pairName(USDC), G.pairName(MCD), n("Wrapped Ether (Wormhole)"), n("", "PUMP")], ["SOL", "Bitcoin", "USDC", "McDonald's", "Ether", "PUMP"]);
  assert.deepEqual([n("Anthropic PreStocks"), n("Anthropic - Backpack Securities"), n("Pepe\u202e\u200b coin")], ["Anthropic", "Anthropic", "Pepe coin"]);
  assert.equal(G.pairName(pair("Fake1", "WBTC", "Not Bitcoin")), "Not Bitcoin", "the name follows the mint, not the ticker");
});

test("5. over half the volume from 3 wallets takes the pair's place, which moves to the picture", () => {
  const at = (t3: number | null) => G.groupLine({ mint: "m", pair: USDC, fee: null, volume24hUsd: 1, buyers24h: 1, top3Pct: t3 }, null);
  assert.deepEqual([at(62).few, at(62).pair, at(62).badge!.text], ["62% from 3 wallets", null, "USDC"]);
  for (const t of [50, null]) assert.deepEqual([at(t).few, at(t).pair!.text, at(t).badge], [null, "USDC", null]);
  assert.match(at(62).say, /Priced in USDC\. 62% from 3 wallets of 24 hour volume\. Details$/);
  // MM Coin: no second row, 98% from 3 wallets; nothing to put on the picture for SOL
  const mm = merge([card("m", [coin("l", 60, 19_200)], group(["l"], { l: { v: 6620, b: 19, t3: 98 } }, { leadWhy: "buyers", n: 17, top: { mint: "t", volume24hUsd: 75_700, live: false, buyers24h: 300, top3Pct: 10 } }), { launch: { name: "MM Coin", wallets: 2, coins: 3 } })]);
  assert.deepEqual([lead(mm).line.few, lead(mm).line.badge, two(mm)], ["98% from 3 wallets", null, null]);
  assert.deepEqual(words(mm), ["Show all 17", "most volume $75.7K, quiet now", "3 launched this hour by 2 wallets"]);
});

test("6. the footer: what the closed card must not keep to itself; no button when every coin is on the card", () => {
  assert.deepEqual(words(merge([REX()])), ["Show all 14", "most volume $73.5K, quiet now", "pairs differ"]);
  assert.deepEqual(words(merge([QUANT()])), ["Show all 57", "most volume $698K: 3 buyers"]);
  assert.equal(words(merge([QUANT(2)])), null);
  assert.deepEqual(words(merge([INSCRIBE()])), ["Show all 23", "12 launched this hour by 11 wallets", "pairs differ", "fees differ"]);
  const few = REX(); few.group!.top = { ...few.group!.top!, live: true, top3Pct: 71 };
  assert.equal(words(merge([few]))![1], "most volume $73.5K, 71% from 3 wallets");
  // more than the second row but less than the lead: nothing on the card is left to be said
  const less = STRANGER(); less.group!.top = { mint: "t", volume24hUsd: 30_000, live: false, buyers24h: 200, top3Pct: 10 };
  assert.deepEqual(words(merge([less])), ["Show all 9", "fees differ"]);
  less.group!.top.volume24hUsd = 140_901; assert.equal(words(merge([less]))![1], "most volume $141K, quiet now");
  // GameBox, one coin: no footer, nothing it was chosen from
  const one = merge([card("g", [coin("l", 4 * M, 10_100)], group(["l"], { l: { v: 24_000, b: 364, t3: 12 } }))]);
  assert.deepEqual([words(one), cell(lead(one).detail, "Shown first")], [null, undefined]);
  // THESA: 18 launches by 2 wallets and no buyers: still listed
  const t = merge([card("t", [coin("l", 34 * M, 4670, { buyers5m: 0 })], group(["l"], { l: { v: 600, b: 2, t3: 100, pair: USDC } }, { leadWhy: "buyers", n: 18, hourN: 17, pairsDiffer: true }), { launch: { name: "THESA", wallets: 2, coins: 18 } })]);
  assert.deepEqual([words(t), lead(t).line.badge!.text], [["Show all 18", "18 launched this hour by 2 wallets", "pairs differ"], "USDC"]);
});

test("7. the detail panel: one fact a line, only what is known", () => {
  const s = row2(merge([STRANGER()])).detail, at = (k: string | null) => cell(s, k);
  assert.deepEqual(at("Fee goes to"), { k: "Fee goes to", v: "GitHub account @Pruthviraj32", sub: ["same as the new coin", "Title of github."] });
  assert.equal(at("Its post says")!.v, "“fees to his github”");
  assert.deepEqual([at("Priced in")!.v, at("Holders")!.v, at("24 h")!.v, at("3 biggest wallets")!.v], ["SOL", "200", "$18.6K from 161 buyers", "11% of volume"]);
  assert.equal(at("Not marked OG")!.v, "under $25K in 24 h without its 3 biggest wallets");
  const why = (w: GroupSecond["why"], rivalUsd?: number) => G.whyNotOg({ tag: "also", why: w, rivalUsd });
  assert.deepEqual([why("young"), why("close", 504_000), why("lead", 140_900), why("unknown"), why(undefined), G.whyNotOg({ tag: "og", why: "small" })],
    ["under an hour old", "close: another at $504K", "close: the new coin is at $141K", "wallet spread not counted yet", null, null]);
  const l = lead(merge([STRANGER()])).detail;
  assert.deepEqual([cell(l, "Holders"), cell(l, "Shown first")!.v], [{ k: "Holders", v: "100", sub: ["the 10 largest hold 33%"] }, G.LEAD_WHY.real]);
  assert.equal(cell(l, "Fee goes to")!.sub!.length, 1, "the lead is compared with nothing");
  // not known: no line, never a zero
  const q = row2(merge([QUANT()])).detail;
  assert.deepEqual([cell(q, "24 h")!.v, cell(q, "3 biggest wallets"), cell(q, "Holders"), cell(q, "Fee goes to")!.v], ["$363K", undefined, undefined, "not read yet"]);
  assert.equal(cell(G.slimView(slim("x", D, { first: true }), lead(merge([REX()])).coin, "Rex", NOW).detail, null)!.v, "First launch of this name that Spore knows");
  for (const d of [...s, ...l, ...q]) assert.doesNotMatch([d.k, d.v, ...(d.sub ?? [])].join(" "), /\b(right|real|safe|official|fake)\b/i);
});

test("7b. MoltBunker: a coin whose launch was not seen is the second row, its age a lower bound", () => {
  const v = merge([card("m", [coin("l", 41 * M, 5160, { name: "MoltBunker", reward: fee("holders") })], group(["l"], { l: { v: 38_700, b: 328, t3: 10, pair: MSFT } }, { second: second("o", null, "most", "young", { name: "MOLTBUNKER", symbol: "MOLTBUNKER", firstSeenAt: NOW - 22 * M, mcapUsd: 17_800, v: 105_000, b: 910, t3: 7 }), n: 14, hourN: 12 }))]);
  const r = row2(v);
  assert.deepEqual([r.age, r.buyers, r.mcap, r.vol, r.tag, r.line.fee.text, r.line.pair!.text, r.line.pair!.state], ["22m+", "910", "$17.8K", "$105K", "most", "not read", "SOL", "dif"]);
  assert.deepEqual([cell(r.detail, "Age")!.v, cell(r.detail, "Not marked OG")!.v], ["22m+", "first seen under an hour ago"]);
  assert.equal(lead(v).line.pair!.text, "Microsoft");
});

test("8. the opened list: the read's rows, the order kept in use, the two lines around it", () => {
  const read = (rows: GroupRow[], o: Partial<NewGroup> = {}): NewGroup => ({ key: "k", asOf: NOW, rows, rest: 1, cut: false, ...o });
  const v = merge([INSCRIBE()]), c = v.cards[0], view = (o: ReturnType<typeof G.mergeOpened>) => G.openedView(o, c.group!, c.coins[0], NOW);
  const a = G.mergeOpened(read([slim("p", 5 * M, { v: 800, trading: false }), slim("q", 2 * D, { v: 6000, trading: false, name: "Other name" }), slim("p", 1)]), null, false), w = view(a);
  assert.deepEqual([w.rows.map((r) => r.mint), w.head, w.end], [["p", "q"], "16 this hour · 5 older", "19 more: no buyers this hour, or under $5K in 24 h"]);
  assert.deepEqual([w.rows[0].quiet, w.rows[1].quiet, w.rows[0].vol, w.rows[1].name, w.rows[0].tag], [false, true, "$800", "Other name", null]);
  assert.equal(view({ ...a, cut: true }).end, "19 more, less traded");
  const h = G.mergeOpened(read([slim("n", 1), slim("q", 2 * D, { v: 7000 })]), a, true);
  assert.deepEqual(h.rows.map((r) => [r.mint, r.volume24hUsd]), [["p", 800], ["q", 7000]]);
  assert.deepEqual(G.mergeOpened(read([slim("n", 1)]), a, false).rows.map((r) => r.mint), ["n"]);
  assert.deepEqual(G.mergeOpened({} as NewGroup, null, false).rows, []);
});

test("8b. the server moved on while the list is in use: its own two coins are in the opened list, in their place, and the two counts are right", () => {
  const was = (o: Partial<CardGroup> = {}) => card("k", [coin("A", 10 * M, 9000)], group(["A"], { A: { v: 9000, t3: 5 } }, { second: second("OLD1", D, "most", "small", { v: 50_000, t3: 5 }), n: 3, olderN: 1, ...o }));
  const now = card("k", [coin("A", 10 * M, 9000), coin("B", M, 20_000)], group(["B", "A"], { A: { v: 9000, t3: 5 }, B: { v: 80_000, t3: 5 } }, { second: second("OLD2", 2 * D, "most", "close", { v: 400_000, t3: 5 }), n: 4, hourN: 1, olderN: 1 }));
  const h = merge([now], merge([was()]), { hold: true }), c = h.cards[0];
  assert.deepEqual([leads(h), two(h), c.group!.second!.tag, c.group!.hourN, c.group!.olderN], [["A"], "OLD1", "also", 1, 1], "the read's second row has the most now, so this one has not");
  const read: NewGroup = { key: "k", asOf: NOW, rows: [slim("A", 10 * M, { v: 9000, t3: 5 }), slim("OLD1", D, { v: 50_000, t3: 5 })], also: [slim("B", M, { v: 80_000, b: 60, t3: 5 }), slim("OLD2", 2 * D, { v: 400_000, t3: 5 })], rest: 0, cut: false };
  const o = G.mergeOpened(read, null, true), w = G.openedView(o, c.group!, c.coins[0], NOW);
  assert.deepEqual([w.rows.map((r) => r.mint), w.head, w.end], [["B", "OLD2"], "1 this hour · 1 older", null]);
  assert.deepEqual(G.mergeOpened(read, null, false).rows.map((r) => r.mint), ["B", "A", "OLD2", "OLD1"], "the newest of the hour, then the most broad volume");
  const idle = merge([now], h).cards[0];
  assert.deepEqual([idle.coins[0].mint, G.openedView(o, idle.group!, idle.coins[0], NOW).rows.map((r) => r.mint)], ["B", ["A", "OLD1"]]);
  // the row drawn is of this hour, the read's is older: each is counted where it is
  const young = merge([now], merge([was({ second: second("Y", 20 * M, "also", "young", { v: 50_000, t3: 5 }) })]), { hold: true }).cards[0].group!;
  assert.deepEqual([young.hourN, young.olderN], [0, 2]);
  // the read gives the row to another that is only "also", or to none: the row drawn loses its tag all the same
  for (const s of [second("OLD2", 2 * D, "also", "lead", { v: 60_000, t3: 5 }), null]) {
    const x = merge([card("k", [coin("A", 10 * M, 9000)], group(["A"], { A: { v: 900_000, t3: 5 } }, { second: s, n: 3, olderN: 1 }))], merge([was()]), { hold: true });
    assert.deepEqual([two(x), x.cards[0].group!.second!.tag], ["OLD1", "also"]);
  }
  // a coin that came while the opened list was in use is not called one without buyers
  const z = G.mergeOpened({ ...read, rows: [...read.rows, slim("Z", M, { v: 80_000, b: 60 })] }, o, true), zv = (n: number) => G.openedView(z, { ...c.group!, n }, c.coins[0], NOW);
  assert.deepEqual([zv(5).rows.length, zv(5).end, zv(7).end], [2, "1 new since you opened this", "1 new since you opened this · 2 more: no buyers this hour, or under $5K in 24 h"]);
  // a lead that is only kept says so
  const kept = merge([was({ leadWhy: "kept" })], merge([was()]), { hold: true });
  assert.equal(cell(lead(kept).detail, "Shown first")!.v, G.LEAD_WHY.kept);
  for (const t of [...Object.values(G.LEAD_WHY), G.OPENED_TEXT, G.OG_TEXT]) assert.doesNotMatch(t, /\b(right|real|safe|official|fake)\b/i);
});

test("9. the markup: a button for the line, one link for the row, loading and failure in words", () => {
  const f = foot(merge([INSCRIBE()]))!, v = row2(merge([QPROOF()]));
  const foots = (o: object) => html(createElement(GroupFooter, { foot: f, open: true, onToggle: () => {}, list: null, error: null, onRetry: () => {}, chart: false, label: "Inscribe", ...o }));
  assert.match(foots({ open: false }), /aria-expanded="false" aria-controls="[^"]+">Show all 23<\/button>.*<ul id="[^"]+"[^>]* hidden=""/);
  assert.match(foots({}), /aria-expanded="true"[^>]*>Hide<\/button>.*aria-busy="true".*role="status">Loading…/);
  assert.match(foots({ error: G.GROUP_FAIL }), /role="alert">Could not load the other coins <button[^>]*>Try again/);
  const r = html(createElement(SlimRow, { v, chart: false }));
  assert.equal(r.match(/<a /g)!.length, 1);
  assert.match(r, /href="\/c\/o"/);
  assert.match(r, /<button[^>]*aria-label="Fee goes to GitHub account @timechainimmortality, different from the new coin\. Priced in SOL[^"]*Details" aria-expanded="false"/);
  assert.match(r, /<button[^>]*aria-label="OG: what it means"/);
  assert.doesNotMatch(r, />Buy\b/);
  const evil = html(createElement(SlimRow, { v: { ...v, symbol: "$<img src=x>", name: "<b>x</b>" }, chart: false }));
  assert.doesNotMatch(evil, /<img src=x|<b>x<\/b>/);
});

// ---- same ticker (a server with SAME_TICKER=on): coins of another name with the lead's ticker that its rule links
const tickSecond = (o: F & Partial<GroupSecond> = {}): GroupSecond => ({ ...second("T", 3 * D, "tick", undefined, { name: "OpenAI Skydive", symbol: "SKY", v: 900_000, b: 500, t3: 0, ...o }), reasons: o.reasons ?? ["picture", "rare", "hour"], ...(o.most ? { most: true as const } : {}) });
const SKY = (o: Partial<CardGroup> = {}, s: GroupSecond | null = tickSecond({ most: true })) => card("sky", [coin("L", 10 * M, 6000, { name: "Skydive", symbol: "SKY" })], group(["L"], { L: { v: 9000, b: 90, t3: 10 } }, { second: s, n: 1, tickN: 3, ...o }));

test("10. same ticker: the second row says it, its first link and how many more, the full name, the title; never OG", () => {
  const v = merge([SKY()]), r = row2(v);
  assert.deepEqual([two(v), r.tag, r.most, G.tagLabel(r.tag!, r.most), r.name, r.tick!.first, r.tick!.more, r.tick!.pair], ["T", "tick", true, "Same ticker · most traded", "OpenAI Skydive", "uses the same picture", 2, null]);
  assert.equal(r.tick!.title, "Different name, same ticker $SKY. Linked because it uses the same picture, has a ticker rarely used before and was launched in the same hour. Spore does not know if the two are about the same thing.");
  assert.deepEqual([cell(r.detail, "Same ticker")!.v, cell(r.detail, "Same ticker")!.sub, cell(r.detail, "Not marked OG")], ["$SKY, another name", ["uses the same picture", "ticker rarely used before", "launched in the same hour"], undefined]);
  // another pair is said on the line; an unknown reason is dropped; none known: no link to show
  const p = G.slimView(tickSecond({ pair: WBTC, reasons: ["name", "zap" as never] }), lead(v).coin, "Skydive", NOW);
  assert.deepEqual([p.tick!.first, p.tick!.more, p.tick!.pair!.text, p.most, G.tagLabel("tick", false)], ["its ticker is this card's name", 0, "Bitcoin", false, "Same ticker"]);
  assert.equal(G.slimView(tickSecond({ reasons: [] }), lead(v).coin, "Skydive", NOW).tick, null);
  // "Show all" counts the linked coins too
  assert.deepEqual(words(v), ["Show all 4"]);
  assert.equal(foot(merge([SKY({ tickN: 1 })])), null, "the one linked coin is on the card: nothing to open");
  const h = html(createElement(SlimRow, { v: r, chart: false }));
  assert.match(h, /class="dsc-g-row t-tick tk"/); assert.match(h, /<em class="dsc-g-tag t-tick l1"[^>]*>Same ticker · most traded<\/em>/);
  assert.match(h, /Other name, same ticker: /); assert.match(h, /class="dsc-coin-nm">OpenAI Skydive</);
  assert.match(h, /title="Different name, same ticker \$SKY\. Linked because it uses the same picture/); assert.match(h, /uses the same picture <span class="tk-more">\+2<\/span>/);
  assert.equal(h.match(/<a /g)!.length, 1);
  for (const t of [...Object.values(G.TICK_WHY), G.TICK_OPENED_TEXT, G.GROUP_TAG.tick.text, r.tick!.title]) assert.doesNotMatch(t, /\b(right|real|safe|official|fake|scam)\b/i);
});

test("10b. same ticker only fills: under the reader's minimums the coin of the name that trades takes the row; in use the row keeps, without \"most\"", () => {
  const c = card("sky", [coin("A", 30 * M, 9000, { name: "Skydive" }), coin("B", 5 * M, 2000, { name: "Skydive", holders: { n: 2, top10Pct: 90 } })],
    group(["B", "A"], { A: { v: 30_000, b: 300, t3: 5 }, B: { v: 9000, b: 20, t3: 10 } }, { second: tickSecond({ most: true }), n: 2, hourN: 1, tickN: 1 }));
  const v = merge([c]), g = v.cards[0].group!;
  assert.deepEqual([leads(v), g.second!.mint, g.second!.tag, g.spare?.map((x) => x.mint), g.tickN, g.tickOff], [["A"], "B", "also", [], 0, true], "the server's first coin is second; the links, made against it, are not drawn");
  // a card of two tickers (grouped by post): the drawn lead is $BAR, the server's linked $SKY row was matched against B; B does not trade
  const two2 = card("sky", [coin("A", 30 * M, 9000, { name: "Bar", symbol: "BAR" }), coin("B", 5 * M, 2000, { name: "Skydive", holders: { n: 2, top10Pct: 90 } })],
    group(["B", "A"], { A: { v: 30_000, b: 300, t3: 5 }, B: { v: 900, b: 2, t3: 10 } }, { second: tickSecond({ reasons: ["post"] }), n: 2, hourN: 1, tickN: 2 }));
  const v2 = merge([two2]), g2 = v2.cards[0].group!;
  assert.deepEqual([leads(v2), g2.second, g2.tickN, g2.tickOff, G.groupFoot(g2, "A", null)?.n], [["A"], null, 0, true, 2], "no same-ticker row nor count for a lead the links are not about");
  const o2 = G.mergeOpened({ key: "sky", asOf: NOW, rows: [], rest: 0, cut: false, tick: [{ ...slim("U", 2 * D, { name: "Sky U", v: 8000 }), reasons: ["post"] } as never], tickCut: false }, null, false);
  assert.equal(G.openedView(o2, g2, v2.cards[0].coins[0], NOW).tick, null, "nor in the opened list");
  // in use the read gives the row to another: the drawn same-ticker row stays, its "most" goes
  const was = merge([SKY()]), x = merge([SKY({}, second("S", 2 * D, "also", "small", { name: "Skydive", v: 20_000, t3: 5 }))], was, { hold: true });
  assert.deepEqual([two(x), x.cards[0].group!.second!.tag, x.cards[0].group!.second!.most, x.cards[0].group!.hourN, x.cards[0].group!.olderN], ["T", "tick", undefined, 0, 1], "the read's row is a coin of the name: one more on neither line");
});

test("10c. the opened list: the name's rows, then the linked coins under their own line, the one the card draws left out", () => {
  const v = merge([SKY({ n: 3, olderN: 2, tickN: 4 })]), c = v.cards[0];
  const t = (mint: string, reasons: string[]) => ({ ...slim(mint, 2 * D, { name: `Sky ${mint}`, v: 8000 }), reasons }) as never;
  const read: NewGroup = { key: "sky", asOf: NOW, rows: [slim("p", 2 * D, { v: 6000 }), slim("q", 3 * D, { v: 5500 })], rest: 0, cut: false, tick: [t("T", ["picture"]), t("u", ["post", "rare"]), t("bad", [])], tickCut: false };
  const o = G.mergeOpened(read, null, false), w = G.openedView(o, c.group!, c.coins[0], NOW);
  assert.deepEqual([o.tick!.map((r) => r.mint), w.rows.map((r) => r.mint), w.tick!.rows.map((r) => [r.mint, r.tag, r.name, r.tick!.first, r.tick!.more]), w.tick!.head, w.tick!.end, w.end],
    [["T", "u"], ["p", "q"], [["u", null, "Sky u", "links the same X post", 1]], "Same ticker, other names · 3", "2 more, less traded", null]);
  // in use the rows stay and take the read's figures; a server without the switch sends none and the list is as before
  const h = G.mergeOpened({ ...read, tick: [{ ...(read.tick![1] as object), volume24hUsd: 9999 } as never, t("new", ["hour"])] }, o, true);
  assert.deepEqual(h.tick!.map((r) => [r.mint, r.volume24hUsd]), [["T", 8000], ["u", 9999]]);
  // the server's same-ticker part failed: the coins the card counts are said
  const lost = G.openedView(G.mergeOpened({ ...read, tick: undefined }, null, false), c.group!, c.coins[0], NOW);
  assert.deepEqual([lost.tick, lost.end], [null, "3 with the same ticker not loaded"]);
  const off = G.mergeOpened({ key: "sky", asOf: NOW, rows: read.rows, rest: 0, cut: false }, null, false);
  assert.deepEqual([off, G.openedView(off, merge([REX()]).cards[0].group!, merge([REX()]).cards[0].coins[0], NOW).tick], [{ rows: read.rows, cut: false }, null]);
  const f = html(createElement(GroupFooter, { foot: G.groupFoot(c.group!, "L", null)!, open: true, onToggle: () => {}, list: w, error: null, onRetry: () => {}, chart: false, label: "Skydive" }));
  assert.match(f, /class="dsc-g-ord tk-div"><button[^>]*>Same ticker, other names · 3<\/button>.*class="dsc-g-row tk"/);
  assert.match(f, /Show all|Hide/);
});
