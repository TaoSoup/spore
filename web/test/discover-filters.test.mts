// The reader's own Discover filters (web/src/lib/discover-filters.ts) and how the New list takes them (lib/discover-new.ts
// `keep`): three-state chips, ranges, keywords, socials, same-name, presets, the Trending entries and the hidden counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { NewCard, StoryRow } from "../src/lib/api.ts";
const F = await import("../src/lib/discover-filters.ts");
const N = await import("../src/lib/discover-new.ts");

const NOW = 1_770_000_000, MS = NOW * 1000;
const ctx = { nowS: NOW };
const row = (mint: string, o: Partial<StoryRow> = {}): StoryRow => ({ mint, name: `Coin ${mint}`, symbol: mint.toUpperCase(), createdAt: NOW - 240, buyers5m: 5, mcapUsd: 6000, holders: { n: 20, top10Pct: 33 }, parent: null, fl: {}, tf: { p0: 1, chg: 0, volUsd: 2000, buys: 3, sells: 1, buyers: 3 }, ...o } as StoryRow);
const withF = (o: (f: ReturnType<typeof F.emptyFilters>) => void) => { const f = F.emptyFilters(); o(f); return f; };
const why = (r: StoryRow, f: ReturnType<typeof F.emptyFilters>) => F.rowWhy(r, f, ctx);

test("EMPTY passes everything; nothing set counts 0", () => {
  for (const r of [row("a"), row("b", { mcapUsd: null, holders: null, parent: undefined, fl: { m: 1 } })]) assert.equal(why(r, F.EMPTY), null);
  assert.equal(F.activeCount(F.EMPTY), 0);
  assert.equal(F.rowsFiltered(F.EMPTY), false);
});

test("three states: hide fails a hit; only overrides show and hide; two onlys = either", () => {
  const may = row("m", { fl: { m: 1 } }), plainR = row("p"), char = row("c", { reward: { kind: "charity", text: "", title: "x" } });
  const hide = withF((f) => { f.type.mayhem = 1; });
  assert.equal(why(may, hide), "Mayhem hidden");
  assert.equal(why(plainR, hide), null);
  const only = withF((f) => { f.type.mayhem = 2; f.type.rewards = 1; });
  assert.equal(why(may, only), null);
  assert.equal(why(plainR, only), "not Mayhem");
  const two = withF((f) => { f.type.mayhem = 2; f.type.charity = 2; });
  assert.deepEqual([why(may, two), why(char, two), why(plainR, two)], [null, null, "not Mayhem or charity"]);
  // a reward not read yet: never fails a hide, fails an only
  const unread = row("u", { reward: null });
  assert.equal(why(unread, withF((f) => { f.type.charity = 1; })), null);
  assert.equal(why(unread, withF((f) => { f.type.charity = 2; })), "not charity");
  // holder rewards from the flag or the read reward
  const hr = withF((f) => { f.type.rewards = 1; });
  assert.equal(why(row("h", { fl: { h: 1 } }), hr), "holder rewards hidden");
  assert.equal(why(row("h2", { reward: { kind: "holders", text: "", title: "x" } }), hr), "holder rewards hidden");
  // launchpads and quotes
  assert.equal(why(row("g", { graduated: true }), withF((f) => { f.pad.grad = 1; })), "graduated hidden");
  assert.equal(why(row("g", { graduated: true }), withF((f) => { f.pad.curve = 2; })), "not on the curve");
  const usdc = row("q", { parent: { mint: F.USDC_MINT, symbol: "USDC", image: null } }), other = row("o", { parent: { mint: "X".repeat(43), symbol: "X", image: null } });
  const q = withF((f) => { f.quote.usdc = 2; f.quote.usd1 = 2; });
  assert.deepEqual([why(usdc, q), why(other, q), why(plainR, q)], [null, "not priced in USDC or priced in USD1", "not priced in USDC or priced in USD1"]);
  assert.equal(why(other, withF((f) => { f.quote.other = 1; })), "priced in another coin hidden");
  assert.equal(why(plainR, withF((f) => { f.quote.sol = 1; })), "priced in SOL hidden");
  // an older server sends no parent: not known
  assert.equal(why(row("z", { parent: undefined }), withF((f) => { f.quote.sol = 1; })), null);
});

test("ranges: min, max, unknown never fails", () => {
  const cases: [keyof ReturnType<typeof F.emptyFilters>["num"], Partial<StoryRow>, Partial<StoryRow>][] = [
    ["mcap", { mcapUsd: 6000 }, { mcapUsd: null }],
    ["holders", { holders: { n: 20, top10Pct: null } }, { holders: null }],
    ["ageMin", { createdAt: NOW - 600 }, { createdAt: null }],
    ["vol", { tf: { p0: 1, chg: 0, volUsd: 2000, buys: 1, sells: 0, buyers: 1 } }, { tf: undefined }],
    ["buyers5m", { buyers5m: 5 }, { buyers5m: undefined as unknown as number }],
  ];
  const val = { mcap: 6000, holders: 20, ageMin: 10, vol: 2000, buyers5m: 5 };
  for (const [k, known, unknown] of cases) {
    const v = val[k];
    assert.equal(why(row("a", known), withF((f) => { f.num[k] = { min: v }; })), null, k);
    assert.match(why(row("a", known), withF((f) => { f.num[k] = { min: v + 1 }; })) ?? "", /under/, k);
    assert.equal(why(row("a", known), withF((f) => { f.num[k] = { max: v }; })), null, k);
    assert.match(why(row("a", known), withF((f) => { f.num[k] = { max: v - 1 }; })) ?? "", /over/, k);
    assert.equal(why(row("a", unknown), withF((f) => { f.num[k] = { min: v + 1, max: v - 1 }; })), null, k);
  }
  assert.equal(why(row("a"), withF((f) => { f.num.mcap = { max: 5000 }; })), "over $5K");
});

test("keywords: include any, exclude, case-insensitive, non-Latin, name and ticker", () => {
  const dog = row("d", { name: "Doge Moon", symbol: "DGM" }), cat = row("c", { name: "Cat", symbol: "CAT" }), jp = row("j", { name: "ネコ コイン", symbol: "ねこ" }), gr = row("g", { name: "ΣΚΥΛΟΣ", symbol: "SKY" });
  const exc = withF((f) => { f.kw.exc = F.parseWords("DOG, ねこ"); });
  assert.deepEqual([why(dog, exc), why(cat, exc), why(jp, exc)], ["matches 'dog'", null, "matches 'ねこ'"]);
  const inc = withF((f) => { f.kw.inc = F.parseWords("cat,σκυλ"); });
  assert.deepEqual([why(dog, inc), why(cat, inc), why(gr, inc)], ["no keyword match", null, null]);
  assert.equal(why(row("t", { name: "x", symbol: "CATZ" }), inc), null);
  assert.deepEqual(F.parseWords(" a ,, A, b "), ["a", "b"]);
});

test("socials: X post, any social", () => {
  const xp = withF((f) => { f.soc.xPost = true; }), any = withF((f) => { f.soc.any = true; });
  assert.deepEqual([why(row("a", { fl: { x: "post" } }), xp), why(row("b", { fl: { x: "acct" } }), xp), why(row("c"), xp)], [null, "no X post", "no X post"]);
  assert.deepEqual([why(row("a", { fl: { w: 1 } }), any), why(row("b", { fl: { t: 1 } }), any), why(row("c", { fl: { m: 1 } }), any)], [null, null, "no social link"]);
});

test("New: keep joins the minimums; hidden rows say why; a group shows its next lead that passes", () => {
  const f = withF((x) => { x.type.mayhem = 1; });
  const keep = (r: StoryRow) => F.rowWhy(r, f, ctx);
  const min = { ...N.DEFAULT_MIN, keep };
  assert.equal(N.passesMin(row("m", { fl: { m: 1 } }), min, NOW), false);
  assert.equal(N.belowText(row("m", { fl: { m: 1 } }), min), "Mayhem hidden");
  assert.equal(N.belowText(row("m", { fl: { m: 1 }, mcapUsd: 100 }), min), "below $4k");
  // a card of two: the Mayhem one goes behind "+1 more launch", saying why
  const c: NewCard = { key: "k", kind: "new", coins: [row("a"), row("m", { fl: { m: 1 } })], line: null, origin: null, launch: null };
  const v = N.mergeNew({ asOf: NOW, launched: 10, cards: [c] }, null, { hold: false, wait: false, min, nowMs: MS });
  assert.deepEqual(v.cards[0].coins.map((r) => r.mint), ["a"]);
  assert.deepEqual(v.cards[0].hidden?.rows.map((r) => [r.mint, r.below]), [["m", "Mayhem hidden"]]);
  assert.equal(N.hiddenByFilters(v, min), 1);
  // grouped: the first lead fails, the second passes and is drawn
  const of = Object.fromEntries(["l1", "l2"].map((m) => [m, { volume24hUsd: 0, live: true, top3Pct: null, pair: null }])) as unknown as NonNullable<NewCard["group"]>["of"];
  const g: NewCard = { key: "g", kind: "new", coins: [row("l1", { fl: { m: 1 } }), row("l2")], line: null, origin: null, launch: null, group: { v: 1, leads: ["l1", "l2"], leadWhy: "real", of, second: null, n: 2, hourN: 1, olderN: 0, feesDiffer: false, pairsDiffer: false, top: null } };
  const vg = N.mergeNew({ asOf: NOW, launched: 10, cards: [g] }, null, { hold: false, wait: false, min, nowMs: MS });
  assert.deepEqual(vg.cards[0].coins.map((r) => r.mint), ["l2"]);
  assert.equal(N.hiddenByFilters(vg, min), 0);
  // both leads fail: the card is not listed, counted once
  const g2: NewCard = { ...g, coins: [row("l1", { fl: { m: 1 } }), row("l2", { fl: { m: 1 } })] };
  const vg2 = N.mergeNew({ asOf: NOW, launched: 10, cards: [g2] }, null, { hold: false, wait: false, min, nowMs: MS });
  assert.equal(vg2.cards.length, 0);
  assert.equal(N.hiddenByFilters(vg2, min), 1);
});

test("EMPTY filters and the default minimums: the New list as today", () => {
  const cards: NewCard[] = [
    { key: "a", kind: "new", coins: [row("a"), row("b", { mcapUsd: 100 })], line: null, origin: null, launch: null },
    { key: "c", kind: "new", coins: [row("c", { createdAt: NOW - 30, holders: null })], line: null, origin: null, launch: null },
  ];
  const plainV = N.mergeNew({ asOf: NOW, launched: 5, cards }, null, { hold: false, wait: false, min: N.DEFAULT_MIN, nowMs: MS });
  const kept = N.mergeNew({ asOf: NOW, launched: 5, cards }, null, { hold: false, wait: false, min: { ...N.DEFAULT_MIN, keep: (r) => F.rowWhy(r, F.EMPTY, ctx) }, nowMs: MS });
  assert.deepEqual(kept.cards, plainV.cards);
  assert.equal(F.applySame(plainV.cards, F.EMPTY).cards, plainV.cards);
  const e = [{ key: "x", rows: [row("x")] }];
  assert.equal(F.filterEntries(e, F.EMPTY, ctx).entries, e);
});

test("same name: firstOnly drops a card with an older coin of the name; hideAlso drops only Also trading rows", () => {
  const older = (mint: string, tag: "og" | "older" | "also") => ({ mint, name: "Coin a", symbol: "A", image: null, createdAt: NOW - 9000, mcapUsd: 1, volume24hUsd: 1, tag });
  const base = { uid: "u", key: "k", kind: "new" as const, line: null, origin: null, launch: null };
  const cards = [
    { ...base, uid: "1", coins: [row("a")], older: [older("o1", "og"), older("o2", "also")] },
    { ...base, uid: "2", coins: [row("b")] },
  ] as unknown as Parameters<typeof F.applySame>[0];
  const fo = F.applySame(cards, withF((f) => { f.same.firstOnly = true; }));
  assert.deepEqual([fo.cards.map((c) => (c as { uid: string }).uid), fo.hiddenN], [["2"], 1]);
  const ha = F.applySame(cards, withF((f) => { f.same.hideAlso = true; }));
  assert.deepEqual([ha.cards[0].older?.map((x) => x.mint), ha.hiddenN, ha.cards[1]], [["o1"], 1, cards[1]]);
});

test("Trending: an entry stays when one row passes; failing rows dimmed with why; count = rows removed", () => {
  const f = withF((x) => { x.num.mcap = { min: 5000 }; });
  const entries = [
    { key: "s", rows: [row("a"), row("b", { mcapUsd: 100 })] },
    { key: "t", rows: [row("c", { mcapUsd: 10 }), row("d", { mcapUsd: 20 })] },
    { key: "u", rows: [row("e", { mcapUsd: 1 })] },
  ];
  const out = F.filterEntries(entries, f, ctx);
  assert.deepEqual(out.entries.map((e) => e.key), ["s"]);
  assert.deepEqual(out.entries[0].rows.map((r) => (r as { below?: string }).below ?? null), [null, "under $5K"]);
  assert.equal((out.entries[0].rows[1] as { filtered?: boolean }).filtered, true);
  const before = entries.reduce((n, e) => n + e.rows.length, 0), after = out.entries.reduce((n, e) => n + e.rows.length, 0);
  assert.equal(out.hiddenN, before - after);
  assert.equal(out.hiddenN, 3);
  assert.deepEqual(F.hiddenLine(3, false), { text: "3 coins hidden by your filters", short: "3 filtered", act: "show", title: "Show them for now, your filters stay set" });
  assert.equal(F.hiddenLine(1, true)!.text, "Showing 1 coin hidden by your filters");
  assert.equal(F.hiddenLine(0, false), null);
});

test("stored filters and presets: round trip, corrupt gives EMPTY, delete", () => {
  const mem = new Map<string, string>();
  const store = () => ({ getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
  const f = withF((x) => { x.type.mayhem = 2; x.num.mcap = { min: 5000, max: 90000 }; x.kw.exc = ["dog"]; x.soc.xPost = true; x.same.hideAlso = true; });
  F.saveFilters(store, "new", f);
  assert.deepEqual(F.loadFilters(store, "new"), f);
  assert.deepEqual(F.loadFilters(store, "trending"), F.EMPTY);
  const p = F.savePreset(store, "trending", "  Big ones ", f);
  assert.deepEqual(Object.keys(p), ["Big ones"]);
  assert.deepEqual(F.loadPresets(store, "trending")["Big ones"], f);
  assert.equal(F.presetOf(F.loadPresets(store, "trending"), f), "Big ones");
  assert.deepEqual(F.deletePreset(store, "trending", "Big ones"), {});
  assert.deepEqual(F.loadPresets(store, "trending"), {});
  for (const bad of ["{", "null", "[]", '{"pad":{"curve":7},"num":{"mcap":{"min":-3}},"kw":{"inc":"x"}}']) {
    mem.set(F.filtersKey("new"), bad);
    assert.deepEqual(F.loadFilters(store, "new"), F.EMPTY, bad);
  }
  mem.set(F.presetsKey("new"), "not json");
  assert.deepEqual(F.loadPresets(store, "new"), {});
  const broken = () => { throw new Error("blocked"); };
  assert.deepEqual(F.loadFilters(broken as never, "new"), F.EMPTY);
});

test("speed: 300 rows filtered under 2 ms", () => {
  const f = withF((x) => { x.type.mayhem = 1; x.quote.other = 1; x.num.mcap = { min: 3000, max: 1e6 }; x.num.ageMin = { max: 60 }; x.kw.exc = ["dog", "cat", "frog"]; x.kw.inc = ["a", "b", "c"]; x.soc.any = true; });
  const entries = Array.from({ length: 100 }, (_, i) => ({ key: `e${i}`, rows: [0, 1, 2].map((j) => row(`m${i}_${j}`, { name: `Name ${i} ${j} long enough`, fl: j ? { w: 1 } : undefined, mcapUsd: 1000 * (i + j) })) }));
  for (let i = 0; i < 20; i++) F.filterEntries(entries, f, ctx);
  const t0 = performance.now(), loops = 50;
  for (let i = 0; i < loops; i++) F.filterEntries(entries, f, ctx);
  const ms = (performance.now() - t0) / loops;
  assert.ok(ms < 2, `${ms.toFixed(3)} ms`);
});

test("wording: no verdict words in the new files", () => {
  for (const p of ["../src/lib/discover-filters.ts", "../src/components/DiscoverFilters.tsx", "../src/components/discover-filters.css"]) {
    const s = readFileSync(new URL(p, import.meta.url), "utf8").toLowerCase();
    for (const w of [/\bsafe\b(?!-area)/, /scam/, /risky/]) assert.equal(w.test(s), false, `${p}: ${w}`);
  }
});

test("review fixes: $ticker keywords, passing rows first, an older server's rows, New presets keep the minimums as they work", () => {
  // "$DOG" as typed from the page's $TICKER matches the ticker DOG
  assert.deepEqual(F.parseWords("$DOG, $$cat ,$"), ["dog", "cat"]);
  const dog = row("x", { name: "Some coin", symbol: "DOG" });
  assert.equal(why(dog, withF((f) => { f.kw.inc = F.parseWords("$DOG"); })), null);
  assert.equal(why(dog, withF((f) => { f.kw.exc = F.parseWords("$dog"); })), "matches 'dog'");
  // a story whose rows 1-4 fail and row 5 passes: its first row is the one that passes, the failing ones keep their order
  const f = withF((x) => { x.num.mcap = { min: 5000 }; });
  const st = [{ key: "s", rows: [row("a", { mcapUsd: 1 }), row("b", { mcapUsd: 2 }), row("c", { mcapUsd: 3 }), row("d", { mcapUsd: 4 }), row("e"), row("g")] }];
  assert.deepEqual(F.filterEntries(st, f, ctx).entries[0].rows.map((r) => r.mint), ["e", "g", "a", "b", "c", "d"]);
  // a row of an older server (no `fl`, no `parent`): not counted against Mayhem only, socials or a quote only
  const old = row("o", { fl: undefined, parent: undefined });
  for (const g of [(x: ReturnType<typeof F.emptyFilters>) => { x.type.mayhem = 2; }, (x: ReturnType<typeof F.emptyFilters>) => { x.type.rewards = 2; }, (x: ReturnType<typeof F.emptyFilters>) => { x.soc.xPost = true; x.soc.any = true; }, (x: ReturnType<typeof F.emptyFilters>) => { x.quote.usdc = 2; }]) assert.equal(why(old, withF(g)), null);
  // ... while a plain coin of the new server (fl {}) is known to be none of them
  assert.equal(why(row("p"), withF((x) => { x.type.mayhem = 2; })), "not Mayhem");
  // New presets: saved with the minimums as they work, loaded back as the list's pick + the filter's own
  const picks = { mcap: [2500, 4000, 10000], holders: [0, 5, 12] };
  const own = withF((x) => { x.num.mcap = { min: 5000, max: 90000 }; });
  const saved = F.withNewMins(own, { mcap: 4000, holders: 5 });
  assert.deepEqual([saved.num.mcap, saved.num.holders], [{ min: 5000, max: 90000 }, { min: 5 }]);
  assert.deepEqual(F.splitNewMins(saved, picks), { f: { ...own, num: { ...own.num, mcap: { min: 5000, max: 90000 }, holders: {} } }, base: { mcap: 4000, holders: 5 } });
  // a preset saved at the $10K pick with no own minimum comes back at $10K, whatever the list's pick is now
  const at10 = F.withNewMins(F.emptyFilters(), { mcap: 10000, holders: 0 });
  assert.deepEqual(at10.num.holders, {});
  assert.deepEqual(F.splitNewMins(at10, picks).base, { mcap: 10000, holders: 0 });
  // typing goes through splitMin only once committed: "10000" is the $10K pick, 5000 is 4000 + own 5000, 2000 snaps to the floor
  assert.deepEqual([F.splitMin(10000, picks.mcap, 2500), F.splitMin(5000, picks.mcap, 2500), F.splitMin(2000, picks.mcap, 2500)], [{ base: 10000 }, { base: 4000, own: 5000 }, { base: 2500 }]);
});
