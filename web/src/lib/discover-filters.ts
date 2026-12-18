// The reader's own filters over the two Discover lists (New and Trending), kept in this browser only: they change what this
// reader's list shows and nothing else (no word list anywhere, no server round trip). Pure: no React, no DOM
// (test/discover-filters.test.mts). The panel is components/DiscoverFilters.tsx; the page wires it (pages/Discover.tsx).
//
// - Chips have three states: show (0), hide (1), only (2). In one row of chips any "only" wins over the rest: a coin passes
//   when it is one of the "only" chips. Without an "only", a coin fails when it is one of the "hide" chips.
// - A value not known (no market cap, holders not counted, reward not read yet) never fails a range or a "hide"; it does
//   fail an "only" (the coin is not known to be one). A row of an older server, without the field a chip reads (`fl`,
//   `parent`), is not counted against that chip at all, "only" included: nothing would pass it.
// - A failing coin always has its reason in plain words ("Mayhem hidden", "over $100K", "matches 'dog'"), so the page can say
//   why a dimmed row is dimmed; nothing is hidden without the reader seeing "N hidden by your filters".
import type { NewCardShown } from "./discover-new";
import type { StoryRow } from "./api";
import { plain } from "./discover-new";
import { count, usd } from "./format";

export type Tri = 0 | 1 | 2;
export const TRI_WORD: Record<Tri, string> = { 0: "shown", 1: "hidden", 2: "only these" };
export const nextTri = (t: Tri): Tri => ((t + 1) % 3) as Tri;
export type Range = { min?: number; max?: number };
export type ListName = "new" | "trending";
export type Filters = {
  v: 1;
  pad: { curve: Tri; grad: Tri };
  type: { mayhem: Tri; rewards: Tri; charity: Tri };
  quote: { sol: Tri; usdc: Tri; usd1: Tri; other: Tri };
  num: { mcap: Range; holders: Range; ageMin: Range; vol: Range; buyers5m: Range };
  soc: { xPost?: boolean; any?: boolean };
  kw: { inc: string[]; exc: string[] };
  same: { firstOnly?: boolean; hideAlso?: boolean };
};
export const EMPTY: Filters = Object.freeze({
  v: 1, pad: { curve: 0, grad: 0 }, type: { mayhem: 0, rewards: 0, charity: 0 }, quote: { sol: 0, usdc: 0, usd1: 0, other: 0 },
  num: { mcap: {}, holders: {}, ageMin: {}, vol: {}, buyers5m: {} }, soc: {}, kw: { inc: [], exc: [] }, same: {},
}) as Filters;
/// A fresh copy of EMPTY (EMPTY itself is shared: never changed in place).
export const emptyFilters = (): Filters => parseFilters(null);

// ---- quote tokens
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/// World Liberty Financial USD on Solana (checked Dec 18 against Phantom, Solflare and CoinStats listings).
export const USD1_MINT = "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB";

// ---- the chips of each row: label on the chip, and how a failing coin is said
type ChipDef<K extends string> = { key: K; text: string; title: string; word: string };
export const PAD_CHIPS: ChipDef<keyof Filters["pad"]>[] = [
  { key: "curve", text: "pump.fun curve", title: "Still on its pump.fun bonding curve", word: "on the curve" },
  { key: "grad", text: "Graduated", title: "Moved off the curve to a pool", word: "graduated" },
];
export const TYPE_CHIPS: ChipDef<keyof Filters["type"]>[] = [
  { key: "mayhem", text: "Mayhem", title: "Launched in pump.fun Mayhem mode", word: "Mayhem" },
  { key: "rewards", text: "Holder rewards", title: "Its fees are paid out to holders", word: "holder rewards" },
  { key: "charity", text: "Charity", title: "Its fees go to a charity. Known once Spore has read the coin's fee setup, a few seconds after launch", word: "charity" },
];
export const QUOTE_CHIPS: ChipDef<keyof Filters["quote"]>[] = [
  { key: "sol", text: "SOL", title: "Priced in SOL", word: "priced in SOL" },
  { key: "usdc", text: "USDC", title: "Priced in USDC", word: "priced in USDC" },
  { key: "usd1", text: "USD1", title: "Priced in USD1", word: "priced in USD1" },
  { key: "other", text: "Other coin", title: "Priced in another coin (a spawn of that coin)", word: "priced in another coin" },
];
export const CHARITY_HINT = "Charity is known once Spore has read the coin's fee setup and named the recipient as a charity, usually a few seconds after launch: until then such a coin is not counted as charity.";

function triWhy<K extends string>(states: Record<K, Tri>, chips: readonly ChipDef<K>[], hit: (k: K) => boolean | null): string | null {
  const only = chips.filter((c) => states[c.key] === 2);
  if (only.length) {
    const hits = only.map((c) => hit(c.key));
    // none of them can be read on this row (an older server): not counted against it
    if (hits.some((h) => h === true) || hits.every((h) => h === null)) return null;
    return `not ${only.map((c) => c.word).join(" or ")}`;
  }
  const h = chips.find((c) => states[c.key] === 1 && hit(c.key) === true);
  return h ? `${h.word} hidden` : null;
}

// ---- the numbers
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export type NumKey = keyof Filters["num"];
type NumDef = { key: NumKey; text: string; under: (n: number) => string; over: (n: number) => string; picks: { text: string; min?: number; max?: number }[] };
const nDefs = (list: ListName, tfWords: string): NumDef[] => [
  { key: "mcap", text: "Market cap", under: (n) => `under ${usd(n)}`, over: (n) => `over ${usd(n)}`,
    picks: list === "new" ? [] : [{ text: "$5K+", min: 5000 }, { text: "$20K+", min: 20000 }, { text: "$100K+", min: 100000 }] },
  { key: "holders", text: "Holders", under: (n) => `under ${count(n)} holders`, over: (n) => `over ${count(n)} holders`,
    picks: list === "new" ? [] : [{ text: "10+", min: 10 }, { text: "50+", min: 50 }, { text: "200+", min: 200 }] },
  { key: "ageMin", text: "Age, minutes", under: (n) => `under ${count(n)} min old`, over: (n) => `over ${count(n)} min old`,
    picks: list === "new" ? [{ text: "Under 5m", max: 5 }, { text: "Under 15m", max: 15 }, { text: "Over 30m", min: 30 }] : [{ text: "Under 1h", max: 60 }, { text: "Under 6h", max: 360 }, { text: "Over 1d", min: 1440 }] },
  { key: "vol", text: `Volume, last ${tfWords}`, under: (n) => `volume under ${usd(n)}`, over: (n) => `volume over ${usd(n)}`,
    picks: [{ text: "$1K+", min: 1000 }, { text: "$5K+", min: 5000 }, { text: "$20K+", min: 20000 }] },
  { key: "buyers5m", text: "Buyers, last 5 min", under: (n) => `under ${count(n)} buyers in 5 min`, over: (n) => `over ${count(n)} buyers in 5 min`,
    picks: [{ text: "3+", min: 3 }, { text: "10+", min: 10 }, { text: "25+", min: 25 }] },
];
/// The Numbers section's rows for a list: label, quick picks. `tfWords`: the window the list's volume is over ("5 min", "1h").
export const numDefs = (list: ListName, tfWords: string) => nDefs(list, tfWords).map(({ key, text, picks }) => ({ key, text, picks }));
const NUM_WORDS = nDefs("trending", "");

type Row = Pick<StoryRow, "mint" | "name" | "symbol" | "mcapUsd" | "holders" | "createdAt" | "buyers5m" | "tf" | "graduated" | "fl" | "parent" | "reward">;
function numOf(r: Row, k: NumKey, nowS: number): number | null {
  switch (k) {
    case "mcap": return finite(r.mcapUsd) ? r.mcapUsd : null;
    case "holders": return r.holders && finite(r.holders.n) && r.holders.n >= 0 ? r.holders.n : null;
    case "ageMin": return finite(r.createdAt) && r.createdAt > 0 && nowS > 0 ? Math.max(0, (nowS - r.createdAt) / 60) : null;
    case "vol": return finite(r.tf?.volUsd) ? r.tf!.volUsd : null;
    case "buyers5m": return finite(r.buyers5m) ? r.buyers5m : null;
  }
}

// ---- keywords: lower-cased, plain, on name and ticker
export const KW_MAX = 30;
export const normWord = (s: unknown): string => plain(s, 40).normalize("NFKC").toLowerCase();
/// Typed text ("dog, cat ai") as words: split on commas, each trimmed, a ticker's leading "$" dropped ("$pepe" is pepe: the
/// row's ticker has no "$"), empty and repeated ones dropped.
export const parseWords = (text: string): string[] => [...new Set(String(text ?? "").split(",").map((w) => normWord(w).replace(/^\$+/, "").trim()).filter(Boolean))].slice(0, KW_MAX);
const hay = (r: Row): string => `${normWord(r.name)}\n${normWord(r.symbol)}`;

export type Ctx = { nowS: number };
/// The first reason a row fails the filters, in plain words; null when it passes.
export function rowWhy(r: Row, f: Filters, ctx: Ctx): string | null {
  const why =
    triWhy(f.pad, PAD_CHIPS, (k) => (k === "grad" ? r.graduated === true : r.graduated !== true)) ??
    // `fl` absent (an older server): Mayhem not known; holder rewards known only from a read reward
    triWhy(f.type, TYPE_CHIPS, (k) => (k === "mayhem" ? (r.fl ? r.fl.m === 1 : null)
      : k === "rewards" ? (r.fl?.h === 1 || r.reward?.kind === "holders" ? true : r.fl ? false : null) : r.reward?.kind === "charity")) ??
    // `parent` absent (an older server): not known; null: priced in SOL
    triWhy(f.quote, QUOTE_CHIPS, (k) => {
      if (r.parent === undefined) return null;
      const m = r.parent?.mint ?? null;
      return k === "sol" ? m === null : k === "usdc" ? m === USDC_MINT : k === "usd1" ? m === USD1_MINT : m !== null && m !== USDC_MINT && m !== USD1_MINT;
    });
  if (why) return why;
  for (const d of NUM_WORDS) {
    const g = f.num[d.key], v = numOf(r, d.key, ctx.nowS);
    if (v === null || !g) continue;
    if (finite(g.min) && v < g.min) return d.under(g.min);
    if (finite(g.max) && v > g.max) return d.over(g.max);
  }
  // `fl` absent (an older server): the links are not known, so not counted against the row
  if (r.fl && f.soc.xPost && r.fl.x !== "post") return "no X post";
  if (r.fl && f.soc.any && !r.fl.x && !r.fl.w && !r.fl.t) return "no social link";
  if (f.kw.exc.length || f.kw.inc.length) {
    const h = hay(r);
    const bad = f.kw.exc.find((w) => h.includes(w));
    if (bad) return `matches '${bad}'`;
    if (f.kw.inc.length && !f.kw.inc.some((w) => h.includes(w))) return "no keyword match";
  }
  return null;
}

/// How many filters are set (the button's badge).
export function activeCount(f: Filters): number {
  let n = 0;
  for (const g of [f.pad, f.type, f.quote] as Record<string, Tri>[]) for (const v of Object.values(g)) if (v) n++;
  for (const g of Object.values(f.num)) if (finite(g.min) || finite(g.max)) n++;
  n += Number(!!f.soc.xPost) + Number(!!f.soc.any) + Number(f.kw.inc.length > 0) + Number(f.kw.exc.length > 0) + Number(!!f.same.firstOnly) + Number(!!f.same.hideAlso);
  return n;
}
/// Whether any filter that hides rows is set (same-name ones aside: they work on cards).
export const rowsFiltered = (f: Filters): boolean => activeCount(f) - Number(!!f.same.firstOnly) - Number(!!f.same.hideAlso) > 0;

// ---- reading what was stored (anything broken gives EMPTY's part)
const tri = (v: unknown): Tri => (v === 1 || v === 2 ? v : 0);
const triGroup = <K extends string>(raw: unknown, keys: readonly K[]): Record<K, Tri> => {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(keys.map((k) => [k, tri(o[k])])) as Record<K, Tri>;
};
const num = (v: unknown): number | undefined => (finite(v) && v >= 0 ? v : undefined);
const range = (raw: unknown): Range => {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}, min = num(o.min), max = num(o.max);
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
};
const words = (v: unknown): string[] => (Array.isArray(v) ? parseWords(v.filter((x) => typeof x === "string").join(",")) : []);
export function parseFilters(raw: unknown): Filters {
  let o: Record<string, unknown> = {};
  try { const x = typeof raw === "string" ? JSON.parse(raw) : raw; if (x && typeof x === "object" && !Array.isArray(x)) o = x as Record<string, unknown>; } catch { /* EMPTY */ }
  const sub = (k: string) => (o[k] && typeof o[k] === "object" ? (o[k] as Record<string, unknown>) : {});
  const n = sub("num"), s = sub("soc"), k = sub("kw"), m = sub("same");
  return {
    v: 1,
    pad: triGroup(o.pad, ["curve", "grad"] as const),
    type: triGroup(o.type, ["mayhem", "rewards", "charity"] as const),
    quote: triGroup(o.quote, ["sol", "usdc", "usd1", "other"] as const),
    num: { mcap: range(n.mcap), holders: range(n.holders), ageMin: range(n.ageMin), vol: range(n.vol), buyers5m: range(n.buyers5m) },
    soc: { ...(s.xPost === true ? { xPost: true } : {}), ...(s.any === true ? { any: true } : {}) },
    kw: { inc: words(k.inc), exc: words(k.exc) },
    same: { ...(m.firstOnly === true ? { firstOnly: true } : {}), ...(m.hideAlso === true ? { hideAlso: true } : {}) },
  };
}

// ---- kept in this browser: the list's filters and its named presets
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void };
type StoreThunk = () => Store | null | undefined;
export const filtersKey = (list: ListName) => `spore:dsc-filters:${list}`;
export const presetsKey = (list: ListName) => `spore:dsc-presets:${list}`;
export const PRESET_MAX = 20;
const get = (store: StoreThunk, k: string): string | null => { try { return store()?.getItem(k) ?? null; } catch { return null; } };
const set = (store: StoreThunk, k: string, v: string): void => { try { store()?.setItem(k, v); } catch { /* site data blocked: kept for this visit only */ } };
export const loadFilters = (store: StoreThunk, list: ListName): Filters => parseFilters(get(store, filtersKey(list)));
export const saveFilters = (store: StoreThunk, list: ListName, f: Filters): void => set(store, filtersKey(list), JSON.stringify(f));
export type Presets = Record<string, Filters>;
export function loadPresets(store: StoreThunk, list: ListName): Presets {
  let o: unknown = null;
  try { o = JSON.parse(get(store, presetsKey(list)) ?? "null"); } catch { /* none */ }
  const out: Presets = {};
  if (o && typeof o === "object" && !Array.isArray(o)) for (const [k, v] of Object.entries(o).slice(0, PRESET_MAX)) { const name = plain(k, 40); if (name) out[name] = parseFilters(v); }
  return out;
}
export function savePreset(store: StoreThunk, list: ListName, name: string, f: Filters): Presets {
  const n = plain(name, 40), all = loadPresets(store, list);
  if (!n) return all;
  if (!(n in all) && Object.keys(all).length >= PRESET_MAX) return all;
  const next = { ...all, [n]: parseFilters(f) };
  set(store, presetsKey(list), JSON.stringify(next));
  return next;
}
export function deletePreset(store: StoreThunk, list: ListName, name: string): Presets {
  const all = loadPresets(store, list);
  if (!(name in all)) return all;
  const { [name]: _gone, ...next } = all;
  set(store, presetsKey(list), JSON.stringify(next));
  return next;
}
/// The preset the filters are, by name; null when none is the same.
export const presetOf = (presets: Presets, f: Filters): string | null => Object.keys(presets).find((k) => JSON.stringify(presets[k]) === JSON.stringify(parseFilters(f))) ?? null;

// ---- applying them
/// Trending: an entry stays when any of its rows passes; a story's failing rows stay, dimmed, with their reason (`below`,
/// drawn by the row as on New; `filtered` says it is the reader's filters), after its passing rows (each group in its own
/// order), so a closed story's first rows are the ones that pass. `hiddenN`: the rows of the entries left out.
export function filterEntries<E extends { rows: R[] }, R extends Row>(entries: readonly E[], f: Filters, ctx: Ctx): { entries: E[]; hiddenN: number } {
  if (!rowsFiltered(f)) return { entries: entries as E[], hiddenN: 0 };
  const out: E[] = [];
  let hiddenN = 0;
  for (const e of entries) {
    const why = e.rows.map((r) => rowWhy(r, f, ctx));
    if (why.every((w) => w !== null)) { hiddenN += e.rows.length; continue; }
    out.push(why.some((w) => w !== null)
      ? { ...e, rows: [...e.rows.filter((_, i) => !why[i]), ...e.rows.flatMap((r, i) => (why[i] ? [{ ...r, below: why[i], filtered: true }] : []))] }
      : e);
  }
  return { entries: out, hiddenN };
}
/// New: what the same-name filters do to the cards. `firstOnly`: a card whose name has an older coin (an older row, or a
/// grouped card's second row of the name) is left out; `hideAlso`: only the "Also trading" rows go. `hiddenN`: the coins the
/// left-out cards showed, and the rows taken away.
export function applySame<C extends Pick<NewCardShown, "coins" | "older" | "group">>(cards: readonly C[], f: Filters): { cards: C[]; hiddenN: number } {
  if (!f.same.firstOnly && !f.same.hideAlso) return { cards: cards as C[], hiddenN: 0 };
  const out: C[] = [];
  let hiddenN = 0;
  for (const c of cards) {
    const older = Array.isArray(c.older) ? c.older.filter((x) => !!x && typeof x.mint === "string") : [];
    const sec = c.group?.second && c.group.second.tag !== "tick" ? c.group.second : null;
    if (f.same.firstOnly && (older.length > 0 || sec)) { hiddenN += c.coins.filter((r) => !r.left && !r.below).length; continue; }
    if (f.same.hideAlso) {
      const keep = older.filter((x) => x.tag !== "also"), dropSec = sec?.tag === "also";
      const gone = older.length - keep.length + Number(dropSec);
      if (gone) { hiddenN += gone; out.push({ ...c, ...(Array.isArray(c.older) ? { older: keep } : {}), ...(dropSec ? { group: { ...c.group!, second: null } } : {}) }); continue; }
    }
    out.push(c);
  }
  return { cards: out, hiddenN };
}
/// The quiet line under a list's header: "14 coins hidden by your filters" (`short`: "14 filtered", for a narrow column) +
/// the toggle's word; null with nothing hidden.
export const hiddenLine = (n: number, reveal: boolean): { text: string; short: string; act: string; title: string } | null => {
  if (n <= 0) return null;
  const what = `${count(n)} ${n === 1 ? "coin" : "coins"}`;
  return {
    text: reveal ? `Showing ${what} hidden by your filters` : `${what} hidden by your filters`,
    short: reveal ? `Showing ${count(n)} filtered` : `${count(n)} filtered`,
    act: reveal ? "hide" : "show", title: reveal ? "Apply your filters again" : "Show them for now, your filters stay set",
  };
};

// ---- New's two list minimums inside the filters (market cap, holders): the list keeps its own two keys (one of its quick
// picks each); a typed minimum that is not a pick is the filter's own minimum over the largest pick under it.
/// A typed minimum as the list's pick (`base`) and the filter's own minimum over it (`own`), when it is over the pick.
export function splitMin(v: number | undefined, picks: readonly number[], floor: number): { base: number; own?: number } {
  if (v === undefined) return { base: floor };
  const base = [...picks].reverse().find((p) => p <= v) ?? floor;
  return picks.includes(v) || v <= base ? { base } : { base, own: v };
}
/// The filters with New's minimums as they work (the larger of the filter's own and the list's): what a preset keeps.
export function withNewMins(f: Filters, base: { mcap: number; holders: number }): Filters {
  const eff = (own: number | undefined, b: number) => { const v = Math.max(own ?? 0, b); return v > 0 ? v : undefined; };
  const put = (r: Range, v: number | undefined): Range => ({ ...(v !== undefined ? { min: v } : {}), ...(r.max !== undefined ? { max: r.max } : {}) });
  return { ...f, num: { ...f.num, mcap: put(f.num.mcap, eff(f.num.mcap.min, base.mcap)), holders: put(f.num.holders, eff(f.num.holders.min, base.holders)) } };
}
/// A preset (or any filters with New's minimums as they work) back as the list's two picks and the filters' own minimums.
/// A minimum not set is the list's lowest (market cap: its first pick; holders: any).
export function splitNewMins(p: Filters, picks: { mcap: readonly number[]; holders: readonly number[] }): { f: Filters; base: { mcap: number; holders: number } } {
  const m = splitMin(p.num.mcap.min, picks.mcap, picks.mcap[0]), h = splitMin(p.num.holders.min, picks.holders, 0);
  const put = (r: Range, own: number | undefined): Range => ({ ...(own !== undefined ? { min: own } : {}), ...(r.max !== undefined ? { max: r.max } : {}) });
  return { f: { ...p, num: { ...p.num, mcap: put(p.num.mcap, m.own), holders: put(p.num.holders, h.own) } }, base: { mcap: m.base, holders: h.base } };
}
