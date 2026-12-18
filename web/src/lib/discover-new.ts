// The New view of Discover (pages/Discover.tsx): which list(s) the page shows (Trending | New | Both), the two minimums of
// the New list, and how a read of GET /api/new is laid over what is on screen. Also the small facts both lists' rows gained
// with it: the reward chip's words, the holders, the bought / sold bar, the logo's size. Pure: no React, no DOM, no
// stylesheet (test/discover-new.test.mts). Every name, line and label here is outside text: the page draws it as text.
//
// The order (newestFirst): the coin launched last is on top. A card stands by its newest coin on screen, never by a launch it
// does not show (the server's own order counts those, as it does not know the reader's minimums); so do the rows of a card.
//
// How a New read is applied (mergeNew):
// - nothing is hidden silently. A row on screen that falls under a minimum stays, dimmed, with the reason ("below $4k"),
//   and goes at the next read applied while the page is idle; a coin the server stopped listing goes the same way;
// - `hold` (the list is in use: a mouse over it, a recent tap, keyboard focus): no row and no card moves, nothing joins;
// - `wait` (in use, or scrolled past the list's top): cards that would join wait, counted, behind "Show 2 new";
// - a card keeps its identity when its key changes but one of its coins is still on it.
// A coin whose holders are not known (the server sends no count when its stored trades are too far off, which is mostly
// the busy coins) is listed like any other: unknown is not a small number. The status line says in words how many of the coins
// shown have no count. Only one whose whole life is inside the 5-minute window, with fewer buyers in it than the minimum,
// is left out: nobody else can hold it.
//
// Same-name coins on one card (a server with GROUP_ROWS=on sends `group`; a card without a valid one is as above): `coins`
// holds one row, the lead: the first of the server's `leads` over the minimums. The second row, the footer and the opened
// list are drawn from `group` (lib/discover-group.ts) and are never filtered. `hold` keeps the lead, the second row and the
// pieces of the footer; only their figures follow the read.
import type { CardGroup, CoinHolders, CoinReward, CoinRow, GroupRow, GroupSecond, NewCard, NewCoins, NewCopy, OldFacts, OlderCoin, StoryCard, StoryRow } from "./api";
import {
  COIN_LINE_TITLE, NO_SOURCE_TEXT, carryLive, liveRows, loreNote, originParts, relTime, rowAge, rowLine, subjectLine, storySplit, tfTotals,
  type LiveTrade, type OneEntry, type OriginPart, type SafetyChip, type StoryCardShown, type StoryShown, type SubjectLine,
} from "./discover";
import { count, plural, short, usd } from "./format";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const whole = (n: unknown): number => (finite(n) && n > 0 ? Math.floor(n) : 0);
/// Outside text made plain: control, zero-width and direction-override characters dropped, blank runs cut to one space.
export const plain = (raw: unknown, max: number): string =>
  // eslint-disable-next-line no-control-regex -- control and format characters are what this strips
  (typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

// ---- which lists the page shows

export type DscView = "trending" | "new" | "both";
export const VIEWS: readonly DscView[] = ["trending", "new", "both"];
export const VIEW_KEY = "spore:dsc-view";
/// Both needs two columns: from this window width.
export const BOTH_MIN_PX = 1120;
export const BOTH_MEDIA = `(min-width: ${BOTH_MIN_PX}px)`;
export const parseView = (raw: unknown): DscView => ((VIEWS as readonly unknown[]).includes(raw) ? (raw as DscView) : "trending");
/// `?view=` in the address, when it names a view; it wins over the stored choice on load.
export function urlView(search: string | null | undefined): DscView | null {
  const v = new URLSearchParams(search ?? "").get("view");
  return (VIEWS as readonly unknown[]).includes(v) ? (v as DscView) : null;
}
/// The lists drawn for a choice: on a window too narrow for two columns Both falls back to New. The choice itself is not
/// changed, so a wider window (or the next visit) has both again.
export const viewFor = (choice: DscView, wide: boolean): DscView => (choice === "both" && !wide ? "new" : choice);
const VIEW_TEXT: Record<DscView, { text: string; title: string }> = {
  trending: { text: "Trending", title: "What is being bought now" },
  new: { text: "New", title: "Coins launched in the last hour" },
  both: { text: "Both", title: "Trending and New side by side" },
};
export const viewItems = (wide: boolean): { key: DscView; text: string; title: string }[] => VIEWS.filter((v) => wide || v !== "both").map((key) => ({ key, ...VIEW_TEXT[key] }));
export const VIEW_SUB: Record<DscView, string> = {
  trending: "What is being bought now, grouped by the post or family behind it",
  new: "Coins from the last hour that people are holding, newest first",
  both: "What is being bought now, beside what just launched",
};
/// An older server, or one with the view switched off (404 on /api/new).
export const NEW_OFF_TEXT = "New coins are not switched on yet.";

// ---- the two minimums (kept in this browser)

/// `keep` (the reader's filters, lib/discover-filters.ts): why a coin is left out besides the two minimums, null when it is not.
/// Absent: the two minimums alone, as before.
export type NewMin = { mcap: number; holders: number; keep?: (r: StoryRow) => string | null };
export const DEFAULT_MIN: NewMin = { mcap: 4000, holders: 5 };
export const MIN_MCAP_KEY = "spore:dsc-new-mcap";
export const MIN_HOLDERS_KEY = "spore:dsc-new-holders";
export const MIN_MCAPS = [{ key: "2500", text: "$2.5k" }, { key: "4000", text: "$4k" }, { key: "10000", text: "$10k" }].map((x) => ({ ...x, title: `Coins with a market cap of ${x.text} or more` }));
export const MIN_HOLDERS = [
  { key: "0", text: "Any", title: "Any number of holders" },
  { key: "5", text: "5+", title: "Coins held by 5 or more wallets" },
  { key: "12", text: "12+", title: "Coins held by 12 or more wallets" },
];
const parseOne = (items: readonly { key: string }[], dflt: number) => (raw: unknown): number => {
  const k = String(raw ?? "");
  return items.some((x) => x.key === k) ? Number(k) : dflt;
};
export const parseMinMcap = parseOne(MIN_MCAPS, DEFAULT_MIN.mcap);
export const parseMinHolders = parseOne(MIN_HOLDERS, DEFAULT_MIN.holders);
const mcapWords = (n: number): string => MIN_MCAPS.find((x) => x.key === String(n))?.text ?? `$${n}`;

// ---- the list between reads

/// A row of the New list. `below`: it fell under a minimum while on screen ("below $4k"); drawn dimmed, gone at the next idle read.
export type NewRow = StoryShown & { below?: string };
/// A card on screen. `uid`: its identity on the page (its first key), kept when the server's key moves to another of its
/// coins; `newAt`: when it joined the list on screen (ms, this browser's clock), absent on the cards of the first read.
/// `hidden`: the launches it does not show, as of the last read applied with the list idle (held with the rest of the list).
export type NewCardShown = Omit<NewCard, "coins" | "group"> & { group?: ShownGroup; uid: string; coins: NewRow[]; newAt?: number; hidden?: HiddenLaunches | null };
/// `all`: the last read, whole (the minimums can change without a new read); `cards`: what is on screen, in order;
/// `waiting`: keys of cards of `all` that would join but wait behind "Show 2 new".
export type NewView = { off: boolean; asOf: number; launched: number | null; min: NewMin; all: NewCard[]; cards: NewCardShown[]; waiting: string[] };
/// What the page keeps of a server without the view (404): nothing, said in one line.
export const NEW_OFF: NewCoins & { off: true } = { off: true, asOf: 0, cards: [] };

const holdersOf = (r: Pick<StoryRow, "holders">): number | null => (r.holders && finite(r.holders.n) && r.holders.n >= 0 ? r.holders.n : null);
/// The minimum a coin is known to be under, in words; null when it is not (or not known to be).
export function belowText(r: Pick<CoinRow, "mcapUsd"> & Pick<StoryRow, "holders">, min: NewMin): string | null {
  if (finite(r.mcapUsd) && r.mcapUsd < min.mcap) return `below ${mcapWords(min.mcap)}`;
  const h = holdersOf(r);
  if (h !== null && h < min.holders) return `below ${min.holders} holders`;
  return min.keep ? min.keep(r as StoryRow) : null;
}
/// The window of a New row's numbers (/api/new `tf` "5m"), seconds.
const NEW_TF_S = 300;
/// With no holder count: whether the trades still prove the coin is under `n` holders. A coin launched inside the window
/// has no buyers but the window's, so with fewer than `n` of them ($1 or more, as everywhere here) it has fewer than `n`
/// holders. Never said of an older coin, nor without the read's own time.
const surelyUnder = (r: Pick<StoryRow, "createdAt" | "buyers5m">, n: number, asOfS: number): boolean =>
  asOfS > 0 && finite(r.createdAt) && r.createdAt > 0 && asOfS - r.createdAt < NEW_TF_S && finite(r.buyers5m) && r.buyers5m < n;
/// Whether a coin may enter the list: its market cap at or over the minimum, and its holders too unless they are not known
/// (the busiest coins often have no count, so leaving those out hid the coins most people hold). `asOfS`: when the row's
/// numbers were taken (the read's `asOf`).
export const passesMin = (r: Pick<StoryRow, "mcapUsd" | "holders" | "createdAt" | "buyers5m">, min: NewMin, asOfS: number): boolean => {
  if (!finite(r.mcapUsd) || r.mcapUsd < min.mcap) return false;
  const h = min.holders > 0 ? holdersOf(r) : Infinity;
  if (!(h === null ? !surelyUnder(r, min.holders, asOfS) : h >= min.holders)) return false;
  return !min.keep || min.keep(r as StoryRow) === null;
};
/// How many coins of the last read the reader's filters (`min.keep`) leave out that the two minimums alone would list: a
/// coin alone or among a card's rows, one each; a grouped card (one row drawn) once, when a lead would be drawn without the filters.
export function hiddenByFilters(v: Pick<NewView, "all" | "asOf">, min: NewMin): number {
  if (!min.keep) return 0;
  const base: NewMin = { mcap: min.mcap, holders: min.holders };
  let n = 0;
  for (const c of v.all) {
    const g = groupOf(c);
    if (g) {
      const leads = c.coins.filter((r) => g.leads.includes(r.mint));
      if (leads.some((r) => passesMin(r, base, v.asOf)) && !leads.some((r) => passesMin(r, min, v.asOf))) n++;
      continue;
    }
    for (const r of c.coins) if (passesMin(r, base, v.asOf) && min.keep(r) !== null) n++;
  }
  return n;
}

/// A read's cards: a broken or repeated card or coin dropped (a coin shows once).
function cleanCards(cards: unknown): NewCard[] {
  const keys = new Set<string>(), mints = new Set<string>(), out: NewCard[] = [];
  for (const c of Array.isArray(cards) ? (cards as NewCard[]) : []) {
    if (!c || typeof c.key !== "string" || keys.has(c.key) || !Array.isArray(c.coins)) continue;
    const coins = c.coins.filter((r) => r && typeof r.mint === "string" && !mints.has(r.mint) && !!mints.add(r.mint));
    if (!coins.length) continue;
    keys.add(c.key);
    out.push({ ...c, kind: "new", coins });
  }
  return out;
}
/// A card's group when this page can draw it: version 1, naming one of the card's own coins as a lead; null otherwise, and the
/// card is drawn as it always was.
export function groupOf(c: Pick<NewCard, "coins" | "group"> | null | undefined): CardGroup | null {
  const g = c?.group;
  if (!g || typeof g !== "object" || g.v !== 1 || !Array.isArray(g.leads) || !g.of || typeof g.of !== "object") return null;
  return c!.coins.some((r) => g.leads.includes(r.mint)) ? g : null;
}
/// A card's group as the page draws it. The server puts `leads[0]` first and leaves it and `second` out of "Show all"; when
/// the reader's minimums put another coin first, `second`, `hourN` and `olderN` are set right for that coin, and `spare` holds
/// the rows the server left out that are now on neither of the two lines: they stand first in the opened list. `tickOff`: the
/// server's same-ticker links are not drawn (they were made against its own first coin, not the one on top here).
export type ShownGroup = CardGroup & { spare?: GroupRow[]; tickOff?: true };
const TAGS: readonly unknown[] = ["og", "most", "also", "tick", "old"];
/// An older coin's facts (OG_WOKE) as this page can draw them: a state and a match it knows.
export const isOld = (o: unknown): o is OldFacts => !!o && typeof o === "object" && ((o as OldFacts).state === "woke" || (o as OldFacts).state === "trading") && ["tt", "nn", "nt", "tn"].includes((o as OldFacts).match);
/// When a row's coin came: its launch; else, its launch not seen, the time Spore has known it from (an older coin, OG_WOKE), else
/// its first stored trade. An older coin whose launch was not seen is never "this hour" for its first trade here.
export const bornAt = (x: Pick<GroupRow, "createdAt" | "firstSeenAt"> & { old?: OldFacts }): number => x.createdAt ?? (finite(x.old?.knownSince) ? x.old!.knownSince! : null) ?? x.firstSeenAt ?? 0;
/// Broad volume: without the 3 biggest wallets; null when their share is not known.
export const broad = (x: { volume24hUsd: number; top3Pct: number | null }): number | null => (finite(x.volume24hUsd) && finite(x.top3Pct) ? x.volume24hUsd * (1 - x.top3Pct / 100) : null);
/// One of the card's own coins as a slim row; null when the group has no figures of it.
function asRow(r: StoryRow | undefined, g: CardGroup): GroupRow | null {
  const x = r && Object.prototype.hasOwnProperty.call(g.of, r.mint) ? g.of[r.mint] : null;
  if (!r || !x) return null;
  const h = holdersOf(r);
  return {
    ...x, mint: r.mint, name: r.name, symbol: r.symbol, image: r.image, createdAt: r.createdAt ?? null, ...(r.createdAt ? {} : { firstSeenAt: r.firstSeenAt ?? null }), mcapUsd: r.mcapUsd,
    // the server's rule for a coin that trades: $5K in 24 h, $1K of it without the 3 biggest wallets
    trading: x.live === true && x.volume24hUsd >= 5000 && (broad(x) ?? 0) >= 1000, pair: x.pair ?? null, fee: r.reward ?? null, holders: h, ...(r.holders?.approx === true ? { holdersApprox: true as const } : {}),
  };
}
/// Launched, or first seen, in the hour before a read.
const inHour = (x: Pick<GroupRow, "createdAt" | "firstSeenAt"> & { old?: OldFacts }, asOfS: number): boolean => bornAt(x) > asOfS - 3600;
/// The group with `lead` on top. The second row is the server's, except where its own first coin is left out by the minimums:
/// that one is second when it trades with more broad volume than the server's second (the minimums are for the top coin
/// alone). It launched this hour, so it is never the OG; "most" only when no other coin can have more. A same-ticker second row
/// (tag "tick", a server with SAME_TICKER=on) is dropped with the rest of the same-ticker part (`tickOff`): its ticker, post,
/// picture and wallet were matched against the server's first coin, which a card grouped by post or with two tickers can differ from.
/// An older coin's second row (tag "old", OG_WOKE) stays whichever coin leads: it was matched against every coin of the card, and
/// its own volume says nothing (it is shown because it trades again, whatever the amount). The server's first coin takes the row
/// from it only when that one trades as a coin of the lead's name ($5K), as on the server; it then waits under "Show all".
function pageGroup(f: NewCard, g: CardGroup, lead: string, asOfS: number): ShownGroup {
  const sec = g.second && typeof g.second.mint === "string" && TAGS.includes(g.second.tag) && (g.second.tag !== "old" || isOld(g.second.old)) ? g.second : null;
  if (g.leads[0] === lead) return sec === g.second ? g : { ...g, second: null };
  const first = asRow(f.coins.find((r) => r.mint === g.leads[0]), g), tick = sec?.tag === "tick", old = sec?.tag === "old";
  // its rival is the server's first coin, which is not the new coin on this page
  let two: GroupSecond | null = sec && !tick && sec.mint !== lead ? (sec.why === "lead" ? { ...sec, why: "close" } : sec) : null;
  if (first?.trading && nameKey(first.name) === nameKey(f.coins.find((r) => r.mint === lead)?.name) && (tick || old || broad(first)! > (two ? broad(two) ?? 0 : 0))) {
    const most = Math.max(g.top?.volume24hUsd ?? 0, (tick || old ? null : sec?.volume24hUsd) ?? first.volume24hUsd);
    two = { ...first, tag: broad(first)! > most ? "most" : "also", why: "young" };
  }
  // a same-ticker or older coin left out is not one of the name's: it stays in its own part of "Show all"
  const out = [first, tick || old ? null : sec].filter((x): x is GroupRow => !!x), spare = out.filter((x) => x.mint !== lead && x.mint !== two?.mint);
  const back = spare.filter((x) => x.mint === g.leads[0] || inHour(x, asOfS)).length, gone = sec?.mint === lead ? 0 : 1; // the lead drawn left the others (it launched this hour)
  return {
    ...g, second: two, spare: spare.map((x) => { const { tag: _t, why: _w, rivalUsd: _r, ...row } = x as GroupSecond; return row; }), hourN: Math.max(0, whole(g.hourN) + back - gone), olderN: whole(g.olderN) + spare.length - back,
    ...(g.tickN !== undefined || tick ? { tickN: 0, tickOff: true as const } : {}),
  };
}
/// "Show all N" has something to open: a coin beyond the lead and the second row (`tickN`: the linked coins of another name, the second row among them when it is one).
/// `oldN`: the older coins of the card's ticker or name (OG_WOKE), counted apart from `n` like `tickN`, the second row among them when it is one.
export const groupMore = (g: CardGroup): boolean => whole(g.n) + whole(g.tickN) + whole(g.oldN) + whole(g.storyN) > 1 + (g.second ? 1 : 0);
/// From this many launches of a name in the hour the footer says how many, by how many wallets.
export const GROUP_LAUNCH_MIN = 3;
/// Which card on screen each card of the read is: the same key, else one sharing a coin (a key moves when the oldest coin leaves).
function matchCards(all: readonly NewCard[], cards: readonly NewCardShown[]): Map<NewCard, NewCardShown> {
  const out = new Map<NewCard, NewCardShown>(), free = new Set(cards);
  const by = new Map(cards.map((c) => [c.key, c] as const));
  for (const f of all) { const c = by.get(f.key); if (c && free.delete(c)) out.set(f, c); }
  const coin = new Map<string, NewCardShown>();
  for (const c of free) for (const m of [...(groupOf(c)?.leads ?? []), ...c.coins.map((r) => r.mint)]) coin.set(m, c);
  for (const f of all) {
    if (out.has(f)) continue;
    const c = f.coins.map((r) => coin.get(r.mint)).find((x) => x && free.has(x));
    if (c) { free.delete(c); out.set(f, c); }
  }
  return out;
}
const mark = (r: StoryRow, min: NewMin): NewRow => { const below = belowText(r, min); return below ? { ...r, below } : r; };
/// The rows of a card, newest launch first; one with no launch time last. Launched in the same second: the server's order.
const launched = (r: Pick<StoryRow, "createdAt">): number => (finite(r.createdAt) && r.createdAt > 0 ? r.createdAt : 0);
const rowsNewest = (rows: NewRow[]): NewRow[] => rows.sort((a, b) => launched(b) - launched(a));
/// The cards, the one with the newest coin on screen first. Only for a list that may move (never while it is in use).
const newestFirst = (cards: NewCardShown[]): NewCardShown[] => {
  const at = new Map(cards.map((c) => [c, Math.max(0, ...c.coins.map(launched))] as const));
  return cards.sort((a, b) => at.get(b)! - at.get(a)!);
};
/// The one row of a grouped card: the first lead over the minimums; [] when none is (the card is not listed). `was`: the lead
/// on screen, the list idle: fallen under a minimum it stays once, dimmed, like any row; after that it gives way.
function leadRow(f: NewCard, g: CardGroup, min: NewMin, asOfS: number, was?: NewRow): NewRow[] {
  const by = new Map(f.coins.map((r) => [r.mint, r] as const)), n = was && by.get(was.mint), m = n && mark(n, min);
  if (m?.below && !was!.below && !was!.left) return [m];
  const next = g.leads.map((x) => by.get(x)).find((r) => r && passesMin(r, min, asOfS));
  return next ? [mark(next, min)] : m && !m.below ? [m] : [];
}
const enter = (f: NewCard, min: NewMin, asOfS: number): NewCardShown => {
  const g = groupOf(f);
  if (g) { const coins = leadRow(f, g, min, asOfS); return { ...f, uid: f.key, coins, hidden: null, ...(coins.length ? { group: pageGroup(f, g, coins[0].mint, asOfS) } : {}) }; }
  const coins = rowsNewest(f.coins.filter((r) => passesMin(r, min, asOfS)));
  return { ...f, uid: f.key, coins, hidden: hiddenLaunches({ coins }, f, min, asOfS) };
};

/// The view after a read (the header of this file says the rules). `nowMs`: when the read arrived; also what a live price
/// is carried over by (lib/discover.ts carryLive). Never moves anything while `hold`.
export function mergeNew(fresh: (Partial<NewCoins> & { off?: boolean }) | null | undefined, was: NewView | null, o: { hold: boolean; wait: boolean; min: NewMin; nowMs: number }): NewView {
  const { min, hold, nowMs } = o, wait = hold || o.wait;
  let all = cleanCards(fresh?.cards);
  if (was) {
    const shown = was.cards.flatMap((c) => [...c.coins, ...(c.hidden?.rows ?? [])]);
    all = all.map((c) => { const coins = carryLive(c.coins, shown, nowMs); return coins === c.coins ? c : { ...c, coins }; });
  }
  const base = { off: fresh?.off === true, asOf: whole(fresh?.asOf), launched: finite(fresh?.launched) && fresh.launched >= 0 ? fresh.launched : null, min, all }, { asOf } = base;
  if (!was || was.off) return { ...base, cards: newestFirst(all.map((f) => enter(f, min, asOf)).filter((c) => c.coins.length > 0)), waiting: [] };
  const of = matchCards(all, was.cards);
  const waiting: string[] = [], cards: NewCardShown[] = [];
  if (hold) {
    // in use: the cards and rows on screen, in place, with fresh numbers; what the read no longer has stays, marked left
    const freshOf = new Map([...of].map(([f, c]) => [c, f] as const)), listed = new Map(all.flatMap((c) => c.coins.map((r) => [r.mint, r] as const)));
    for (const c of was.cards) {
      const f = freshOf.get(c), own = new Set(f?.coins.map((r) => r.mint));
      const coins = c.coins.map((r): NewRow => {
        const n = own.has(r.mint) ? listed.get(r.mint) : undefined;
        return n ? mark(n, min) : { ...r, left: true, moved: listed.has(r.mint) };
      });
      // a header that said something never goes back to saying less while the list is in use
      const { group: _read, ...rest } = f ?? ({} as Partial<NewCard>);
      cards.push({ ...c, ...rest, ...holdOlder(c, f), ...holdGroup(c, f, asOf), line: f ? f.line ?? c.line : c.line, uid: c.uid, coins, hidden: holdHidden(c.hidden, f, min, asOf) });
    }
  }
  for (const f of all) {
    const c = of.get(f);
    if (c && !hold) {
      // idle: the server's rows, newest launch first. One on screen that fell under a minimum stays once, dimmed; dimmed already, it goes
      const g = groupOf(f);
      if (g) {
        const coins = leadRow(f, g, min, asOf, groupOf(c) ? c.coins[0] : undefined);
        if (coins.length) cards.push({ ...f, uid: c.uid, newAt: c.newAt, coins, hidden: null, group: pageGroup(f, g, coins[0].mint, asOf) });
        continue;
      }
      const prev = new Map(c.coins.map((r) => [r.mint, r] as const));
      const coins = rowsNewest(f.coins.flatMap((r): NewRow[] => {
        const p = prev.get(r.mint), m = mark(r, min);
        return passesMin(r, min, asOf) || (p && !(m.below && p.below)) ? [m] : [];
      }));
      if (coins.length) cards.push({ ...f, uid: c.uid, newAt: c.newAt, coins, hidden: hiddenLaunches({ coins }, f, min, asOf) });
    } else if (!c) {
      const e = enter(f, min, asOf);
      if (!e.coins.length) continue;
      if (wait) waiting.push(f.key); else cards.push({ ...e, newAt: nowMs });
    }
  }
  return { ...base, cards: hold ? cards : newestFirst(cards), waiting };
}
/// "Show 2 new": the waiting cards join, each at its place by launch time. The cards on screen are in that order already,
/// so none of them moves past another, changes or leaves. The new ones carry the "new" mark from now.
export function takeNew(v: NewView, nowMs: number): NewView {
  if (!v.waiting.length) return v;
  const come = v.all.filter((f) => v.waiting.includes(f.key)).map((f) => ({ ...enter(f, v.min, v.asOf), newAt: nowMs })).filter((c) => c.coins.length > 0);
  return { ...v, cards: newestFirst([...come, ...v.cards]), waiting: [] };
}
/// Another minimum, chosen by the reader: the last read again under it, at once (their own change, so nothing waits and
/// nothing is marked new).
export function setMinNew(v: NewView, min: NewMin): NewView {
  const of = matchCards(v.all, v.cards);
  const cards = v.all.map((f): NewCardShown => { const c = of.get(f), e = enter(f, min, v.asOf); return c ? { ...e, uid: c.uid, newAt: c.newAt } : e; }).filter((c) => c.coins.length > 0);
  return { ...v, min, cards: newestFirst(cards), waiting: [] };
}
/// Live trades over the view: prices on the rows on screen and on the last read (what waits joins with its live price). A
/// row a trade takes under the minimum is dimmed there and then, one it brings back is not. The same object when none applied.
export function liveNew(v: NewView, by: Map<string, LiveTrade[]>): NewView {
  let moved = false;
  const cards = v.cards.map((c) => {
    const coins = liveRows(c.coins, by), under = c.hidden ? liveRows(c.hidden.rows, by) : null;
    if (coins === c.coins && (!under || under === c.hidden!.rows)) return c;
    moved = true;
    const hidden = under ? { ...c.hidden!, rows: under.map((r) => markHidden(r, v.min, v.asOf)) } : c.hidden;
    return { ...c, hidden, coins: coins.map((r, i) => { if (r === c.coins[i]) return r; const { below: _was, ...rest } = r; return mark(rest, v.min); }) };
  });
  const all = v.all.map((c) => { const coins = liveRows(c.coins as StoryShown[], by); if (coins === c.coins) return c; moved = true; return { ...c, coins }; });
  if (!moved) return v;
  return { ...v, cards, all };
}
/// The mints whose trades the New list follows.
export const newMints = (v: NewView | null): Set<string> => new Set(v ? [...v.cards.flatMap((c) => [...c.coins, ...(c.hidden?.rows ?? [])]), ...v.all.flatMap((c) => c.coins)].map((r) => r.mint) : []);

/// The status line: "13" + "coins shown of 1,723 launched in the last hour" (the total left out when the server has none),
/// and beside it how many of those have no holder count (`note`, only under a holders minimum: those coins are listed
/// without passing it, and the reader is told so in words, not only on hover). `drawn`: the entries on the page with the
/// rows each draws (drawnRows), so the number is what the reader can count; a dimmed row is not counted as shown.
export function newCount(v: Pick<NewView, "launched" | "min">, drawn: readonly (readonly NewRow[])[]): { n: string; text: string; note: { text: string; title: string } | null } {
  const rows = drawn.flat().filter((r) => !r.left && !r.below), n = rows.length;
  const u = v.min.holders > 0 ? rows.filter((r) => holdersOf(r) === null).length : 0;
  const of = v.launched === null ? "from the last hour" : `of ${count(v.launched)} launched in the last hour`;
  return { n: count(n), text: `${n === 1 ? "coin" : "coins"} shown ${of}`, note: u > 0 ? { text: `${count(u)} with no holder count`, title: NO_COUNT_TITLE } : null };
}
export const NO_COUNT_TITLE = "The trades Spore stored do not give a sure number of holders for these coins, so the holders minimum is not applied to them";
/// The rows an entry draws: its first rows, or all of them once opened (lib/discover.ts storySplit, as the card draws it).
export const drawnRows = (c: Pick<NewCardShown, "coins">, open: boolean): NewRow[] => storySplit(c.coins, open).shown;
export const trendCount = (n: number, words: string): { n: string; text: string } => ({ n: count(n), text: `${n === 1 ? "story or coin" : "stories and coins"} being bought in ${words}` });
export const showNew = (n: number): string => `Show ${count(n)} new`;
export const emptyNew = (v: NewView): string => (v.all.length ? "No new coins are over both minimums right now." : "No new coins right now.");

// ---- the launches a card does not show

/// What stands behind "+12 more launches not shown": `rows`, the card's own coins under the reader's minimums (whole rows,
/// each saying which one it is under), then `copies`, the launches of its name the server does not list; `n` counts them
/// all, `rest` the ones the server did not name.
export type HiddenLaunches = { n: number; rows: NewRow[]; copies: NewCopy[]; rest: number };
/// A hidden row says the minimum it is under; a coin left out for its holders with no count of them (surelyUnder) says so too.
function markHidden(r: NewRow, min: NewMin, asOfS: number): NewRow {
  const { below: _was, ...rest } = r, m = mark(rest, min);
  return !m.below && min.holders > 0 && holdersOf(r) === null && surelyUnder(r, min.holders, asOfS) ? { ...m, below: `below ${min.holders} holders` } : m;
}
export function hiddenLaunches(c: Pick<NewCardShown, "coins">, read: NewCard, min: NewMin, asOfS: number): HiddenLaunches | null {
  const on = new Set(c.coins.map((r) => r.mint));
  const rows = read.coins.filter((r) => !on.has(r.mint)).map((r) => markHidden(r, min, asOfS));
  const listed = new Set([...on, ...rows.map((r) => r.mint)]);
  const copies = (Array.isArray(read.copies) ? read.copies : []).filter((k) => k && typeof k.mint === "string" && !listed.has(k.mint) && !!listed.add(k.mint));
  const rest = Math.max(0, whole(read.copiesN) - (Array.isArray(read.copies) ? read.copies.length : 0)), n = rows.length + copies.length + rest;
  return n > 0 ? { n, rows, copies, rest } : null;
}
/// The same with the list in use: no line and no row comes, goes or moves (each has a Buy button under the mouse); only the
/// numbers of what is there are renewed, and a row the read no longer has is marked left, as the rows above it are. `read`:
/// undefined when the read no longer has the card.
function holdHidden(h: HiddenLaunches | null | undefined, read: NewCard | undefined, min: NewMin, asOfS: number): HiddenLaunches | null {
  if (!h) return null;
  if (!read) return { ...h, rows: h.rows.map((r) => ({ ...r, left: true })) };
  const rows = new Map(read.coins.map((r) => [r.mint, r] as const)), copies = new Map((Array.isArray(read.copies) ? read.copies : []).filter((k) => !!k).map((k) => [k.mint, k] as const));
  return {
    ...h,
    rows: h.rows.map((r) => { const n = rows.get(r.mint); return n ? markHidden(n, min, asOfS) : { ...r, left: true }; }),
    copies: h.copies.map((k) => { const n = copies.get(k.mint) ?? rows.get(k.mint); return n ? { ...k, mcapUsd: n.mcapUsd, buyers5m: n.buyers5m } : k; }),
  };
}
export const hiddenText = (n: number, open: boolean): string => (open ? `Hide ${plural(n, "launch", "launches")}` : `+${count(n)} more ${n === 1 ? "launch" : "launches"} not shown`);
export const HIDDEN_TITLE = "Other launches of the same name or linked post in the last hour: under your minimums, or too small for Spore to follow";
/// Why the coin shown is the one shown, said only when every row of the card bears it out, dimmed and hidden ones too: no
/// other launch has as many buyers in the last 5 minutes ("known" when some launches' buyers are not known), or every other
/// one is known to be under the minimums. Nothing while a row that left the list is still drawn (its numbers are old).
export const WHY_TITLE = "Buyers of the last 5 minutes, $1 or more each, of the launches Spore follows";
export function whyShown(shown: readonly NewRow[], hidden: HiddenLaunches | null, min: NewMin): string | null {
  const rows = hidden?.rows ?? [], copies = hidden?.copies ?? [], on = shown.filter((r) => !r.below), top = shown[0];
  if (!hidden || !top || top.below || [...shown, ...rows].some((r) => r.left)) return null;
  const b = (r: { buyers5m?: number | null }) => whole(r.buyers5m), most = b(top);
  if (most > 0 && [...shown.slice(1), ...rows, ...copies].every((r) => b(r) < most)) {
    if (on.length > 1) return null; // several shown, newest first: their times say it
    return hidden.rest > 0 || copies.some((k) => !finite(k.buyers5m)) ? "Shown: most known buyers" : "Shown: most buyers";
  }
  const under = hidden.rest === 0 && rows.every((r) => !!r.below) && copies.every((k) => finite(k.mcapUsd) && k.mcapUsd < min.mcap);
  return on.length === 1 && under ? "Shown: over your minimums" : null;
}
/// The facts of a launch that is not listed: "$1.2K market cap · launched 35 min ago".
export const copyWords = (k: NewCopy, nowS: number): string =>
  [finite(k.mcapUsd) && k.mcapUsd > 0 ? `${usd(k.mcapUsd)} market cap` : "market cap not known", finite(k.createdAt) && k.createdAt > 0 ? `launched ${relTime(k.createdAt, nowS)}` : ""].filter(Boolean).join(" · ");

// ---- older coins of a New card's name

/// A name as the server compares it (server/lib/stories.mjs twinPart): letters, marks and digits, lower-cased.
export const nameKey = (s: unknown): string => (typeof s === "string" ? s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "") : "");
/// One row under the new coin: its tag ("OG", "Older", "Also trading") and its figures. `key`: the name it shares (nameKey).
/// `name`: only on a card whose coins have several names, where the ticker alone does not say which of them this one is older than.
export type OlderRow = { mint: string; key: string; tag: OlderCoin["tag"]; label: string; title: string; symbol: string; name: string | null; image: string | null; age: string; mcap: string; vol: string; quiet: boolean };
const OLDER_TAG: Record<OlderCoin["tag"], { label: string; title: string }> = {
  og: { label: "OG", title: "The most traded older coin with this name that Spore knows. Measured by volume, not checked." },
  older: { label: "Older", title: "An older coin with this name. One is called the OG only while it clearly trades the most." },
  also: { label: "Also trading", title: "Another older coin with this name that still trades" },
};
export const OLDER_QUIET_TITLE = "An older coin with this name that has gone quiet: little or no trading now";
export const OLDER_MORE_TITLE = "Other coins with this name, launched more than an hour ago, that Spore knows";
const olderOf = (c: Pick<NewCard, "older"> | undefined): OlderCoin[] => (Array.isArray(c?.older) ? c.older.filter((x) => !!x && typeof x.mint === "string" && Object.prototype.hasOwnProperty.call(OLDER_TAG, x.tag)) : []);
export function olderRows(c: Pick<NewCard, "older" | "coins">, nowS: number): OlderRow[] {
  const on = new Set(c.coins.map((r) => r.mint)), names = new Set(c.coins.map((r) => nameKey(r.name)));
  // a card joined by one post can have several names, and the reader's minimums may leave out the coin this one is older than
  return olderOf(c).filter((x) => !on.has(x.mint) && names.has(nameKey(x.name))).map((x) => {
    const quiet = x.quiet === true, t = OLDER_TAG[x.tag], tick = plain(x.symbol, 20), age = rowAge({ createdAt: x.createdAt, firstSeenAt: x.firstSeenAt }, nowS).text.replace(/^seen /, "");
    return {
      mint: x.mint, key: nameKey(x.name), tag: x.tag, label: t.label, title: quiet ? OLDER_QUIET_TITLE : t.title, symbol: tick ? `$${tick}` : short(x.mint),
      name: names.size > 1 ? plain(x.name, 60) || null : null, image: x.image ?? null, age: age === "—" ? "" : age,
      mcap: finite(x.mcapUsd) && x.mcapUsd > 0 ? usd(x.mcapUsd) : "—", vol: finite(x.volume24hUsd) ? usd(x.volume24hUsd) : "—", quiet,
    };
  });
}
/// The older coins of the name that have no row: "40 older, quiet"; while some of them still trade, only how many there are.
export function olderMore(c: Pick<NewCard, "olderN" | "olderLive">): string | null {
  const n = whole(c.olderN);
  return !n ? null : whole(c.olderLive) > 0 ? `${count(n)} more older` : `${count(n)} older, quiet`;
}
/// With the list in use no such row and no such line comes, goes or moves (a Buy button may be under the mouse): the rows on
/// screen take the read's figures and tags, the rest waits.
function holdOlder(was: NewCardShown, read: NewCard | undefined): Pick<NewCard, "older" | "olderN" | "olderLive"> {
  const by = new Map(olderOf(read).map((x) => [x.mint, x] as const));
  // one the read no longer has gives up the OG tag when another has it now: never two on a card
  const og = [...by.values()].filter((x) => x.tag === "og").map((x) => nameKey(x.name));
  return { older: was.older?.map((x) => by.get(x?.mint) ?? (x?.tag === "og" && og.includes(nameKey(x.name)) ? { ...x, tag: "older" as const } : x)), olderN: was.olderN, olderLive: was.olderLive };
}

/// A grouped card with the list in use: the same lead, the same second row and the same pieces in the footer, so nothing under
/// the mouse moves; the figures and the tag of the same coins follow the read. Nothing for a card drawn the old way (a group
/// that arrives meanwhile waits too). A second row that is another one in the read, or none, keeps its last figures but not its
/// OG or "most": the server no longer says it. `read`: undefined when the read no longer has the card.
function holdGroup(was: NewCardShown, read: NewCard | undefined, asOfS: number): Pick<NewCardShown, "group" | "launch"> {
  const w: ShownGroup | null = groupOf(was), g = read ? groupOf(read) : null;
  if (!w) return {};
  if (!read || !g) return read ? { group: w, launch: was.launch } : {};
  const p = pageGroup(read, g, was.coins[0].mint, asOfS), by = new Map([...(p.spare ?? []), ...(p.second ? [p.second] : [])].map((x) => [x.mint, x] as const));
  const said = (c: Pick<NewCard, "launch">) => whole(c.launch?.coins) >= GROUP_LAUNCH_MIN;
  const same = p.second?.mint === w.second?.mint;
  // the two counts are of the coins on neither line: the read's second row is one of them now, the row drawn is not
  // a same-ticker row is in neither count, nor an older one (OG_WOKE)
  const named = (x: GroupSecond | null): x is GroupSecond => !!x && x.tag !== "tick" && x.tag !== "old";
  const move = (k: (x: GroupRow) => boolean) => (same ? 0 : Number(named(p.second) && k(p.second)) - Number(named(w.second) && k(w.second)));
  const next: ShownGroup = {
    ...w, of: { ...w.of, ...g.of }, leadWhy: g.leads[0] === w.leads[0] ? g.leadWhy : w.leadWhy, n: p.n,
    hourN: Math.max(0, p.hourN + move((x) => inHour(x, asOfS))), olderN: Math.max(0, p.olderN + move((x) => !inHour(x, asOfS))),
    second: same ? p.second : w.second?.tag === "tick" ? (w.second.most ? { ...w.second, most: undefined } : w.second) : w.second?.tag === "old" ? w.second : w.second && w.second.tag !== "also" ? { ...w.second, tag: "also", why: undefined } : w.second,
    ...(w.spare ? { spare: w.spare.map((x) => by.get(x.mint) ?? x) } : {}), top: w.top && g.top?.mint === w.top.mint ? g.top : w.top, ...(p.tickN !== undefined ? { tickN: p.tickN } : {}),
  };
  if (p.oldN !== undefined) next.oldN = p.oldN; else delete next.oldN;
  // the read's same-ticker part follows the read's first coin: drawn or not as the read says
  if (p.tickOff) next.tickOff = true; else delete next.tickOff;
  if (groupMore(next) === groupMore(w)) return { launch: said(was) === said(read) ? read.launch : was.launch, group: next };
  const kept: ShownGroup = { ...next, n: w.n, hourN: w.hourN, olderN: w.olderN, tickN: w.tickN, oldN: w.oldN };
  if (w.tickN === undefined) delete kept.tickN;
  if (w.oldN === undefined) delete kept.oldN;
  return { launch: said(was) === said(read) ? read.launch : was.launch, group: kept };
}

// ---- a New card's header

/// How long a card that joined the list on screen carries its "new" pill and its lime edge.
export const NEW_PILL_MS = 60_000;
export const NEW_PILL_TITLE = "Joined this list in the last minute";
/// The launches of a name are said from this many distinct wallets ("12 wallets launched 16 of these in the last hour").
export const LAUNCH_MIN_WALLETS = 5;
export const OWN_WORDS_CHIP = { text: "coin's own words", title: "Copied from the coin's description. Not checked." };
export const POST_WORDS_CHIP = { text: "from the linked post", title: "Copied from the X post this coin links. Not checked." };
export const QUOTED_WORDS_TITLE = "Copied from the X post that the coin's linked post quotes. Not checked.";
export const LINK_CHIP_TITLE = "What the coin links";

/// Whether a coin is among the rows the card shows: the server writes a card's line and origin from its lead coin, which
/// the reader's minimums may have left out.
const shows = (c: Pick<NewCardShown, "coins">, mint: unknown): boolean => c.coins.some((r) => r.mint === mint);
/// The card without its post when none of the coins it still shows links that post (`post.mints`: coins can share a card by
/// name alone, and the one that links the post may be under the reader's minimums). An older server sends no `mints`: as it is.
function ownPost<C extends NewCardShown>(c: C): C {
  const m = c.post?.mints;
  if (!Array.isArray(m) || m.some((x) => shows(c, x))) return c;
  return { ...c, post: null, origin: c.origin ? { ...c.origin, source: null } : c.origin };
}
/// Who launched a row: its wallet; null when unknown, or on a holder-rewards coin (that address is a program account).
const walletOf = (r: StoryRow | undefined): string | null => (r?.deployer && typeof r.deployer.wallet === "string" && r.deployer.wallet && r.reward?.kind !== "holders" ? r.deployer.wallet : null);

/// The line a New card leads with, never null and never "No story yet": the server's line (a model's, or the coin's or the
/// post's own words in quote marks, with a chip saying whose words they are), else the story line of one of its coins that
/// says something (a card of several names that coin in a chip), else the plain fact "launched 4m ago by 7xKp…3fAb".
/// - The server's line is one coin's own (`line.of`): with that coin left out by the minimums its sentence would read as
///   the shown coins', so theirs are used instead (as lib/discover.ts soloLine does).
/// - With no line at all, what the shown coins have, in the server's words (a row's `has`: "links a TikTok video", "links an
///   X post · reading it"; the one that says most), so the header never only repeats the launch time of the line under it.
/// - An older server sends no `has`: the plain fact, which takes its time and its wallet from the same coin. Several coins: "2 coins, first launched 30m ago", and
///   the wallet only when the same one launched them all.
export function newLine(card0: NewCardShown, nowS: number): SubjectLine {
  const c = ownPost(card0);
  const r = c.coins[0], one = c.coins.length === 1;
  const card: StoryCard = { kind: "post", key: c.key, post: c.post ?? null, family: null, buyers5m: 0, coinsN: c.coins.length, coins: c.coins, line: c.line ?? null };
  const says = (L: SubjectLine | null): SubjectLine | null => (L && (L.auto || L.quote) ? L : null);
  const of = c.line?.of && typeof c.line.of === "object" ? c.line.of.mint : null;
  let L = c.line && (!of || shows(c, of)) ? says(subjectLine(card, nowS, false, { row: one ? r : null, coinsN: c.coins.length })) : null;
  for (const x of c.coins) {
    if (L) break;
    L = says(rowLine(x));
    if (L) L = { ...L, href: null, chips: [...L.chips, { text: plain(x.symbol, 20) ? `from $${plain(x.symbol, 20)}` : "from one coin", title: COIN_LINE_TITLE }] };
  }
  if (L) {
    const quoted = L.quote ? wordsChip(c, L.happened) : null;
    return { ...L, chips: [...L.chips.filter((x) => !one || x.title !== COIN_LINE_TITLE), ...(quoted ? [quoted] : [])] };
  }
  const name = plain(r?.name, 60) || (plain(r?.symbol, 20) ? `$${plain(r.symbol, 20)}` : "") || short(r?.mint);
  const base = { subject: name, auto: false, badge: null, tone: "light" as const, quote: false, chips: [], who: null, when: "", old: null, href: null, words: null, quoted: null, keys: [] };
  // STORY_CARDS=on (a newer server): no coin of the card has a line, the earliest coin of its story that links a post with
  // words lends them, said as that coin's (never a model's line)
  const sh = c.story?.header, shText = sh && typeof sh === "object" ? plain(sh.text, 200) : "";
  if (shText) return { ...base, happened: shText, quote: true, chips: [{ text: STORY_HEADER_CHIP, title: STORY_HEADER_TITLE }] };
  const has = c.coins.map((x) => x.has).filter((x) => !!x && finite(x.k) && !!plain(x.text, 90)).sort((a, b) => a!.k - b!.k)[0];
  // a newer server (LORE_FALLBACK on) says "No story told" and names the link as a chip
  // an X post or account is named under the header already ("X account @a", "From @a's post"): no chip twice
  const link = has && !String(has.linkKind ?? "").startsWith("x_") ? plain(has.link, 40) : "";
  // a pair's words (LORE_PAIR on: "Priced in $X: “…”", the label inside the text) are longer than a link fact
  if (has) return { ...base, happened: plain(has.text, has.from === "pair" ? PAIR_TEXT_MAX : 90), ...(link ? { chips: [{ text: link, title: LINK_CHIP_TITLE }] } : {}) };
  const who = walletOf(r), by = who && c.coins.every((x) => walletOf(x) === who) ? ` by ${short(who)}` : "";
  const at = oldest(c), ago = at === null ? "" : `${rowAge({ createdAt: at }, nowS).text} ago`;
  const happened = one ? (ago ? `launched ${ago}` : "just launched") : `${plural(c.coins.length, "coin")}, ${ago ? `first launched ${ago}` : "just launched"}`;
  return { ...base, happened: happened + by };
}
export const STORY_HEADER_CHIP = "from an earlier coin of this story";
export const STORY_HEADER_TITLE = "None of these coins says anything yet: these are the words of the post an earlier coin of the same story links";
/// STORY_CARDS=on (a newer server): a card's two story lines. "Also: Pig, Chud Pigger": the card's names other than its lead's
/// (`leadName`), at most STORY_LINE_MAX, then "+N"; "Earlier: dog wif hat, Kabomas": the story's earlier coins on no line of the
/// card, oldest first, the same way. null when the card has no story or neither line says anything (the card is drawn as ever).
export const STORY_LINE_MAX = 3;
export const STORY_LINES_TITLE = "Coins linked by the same post, a post quoting it, the same link, mint or logo. A fact about links, not a verdict";
export type StoryLines = { also: string | null; earlier: string | null; title: string };
export function storyLines(c: Pick<NewCard, "story"> | null | undefined, leadName: string | null | undefined): StoryLines | null {
  const s = c?.story;
  if (!s || typeof s !== "object" || !Array.isArray(s.names) || !Array.isArray(s.earlier)) return null;
  const seen = new Set<string>([nameKey(leadName)]), names: string[] = [];
  for (const n of s.names) { const k = nameKey(n), t = plain(n, 40); if (!k || !t || seen.has(k)) continue; seen.add(k); names.push(t); }
  const list = (xs: string[], total: number): string => { const shown = xs.slice(0, STORY_LINE_MAX), more = Math.max(0, total - shown.length); return `${shown.join(", ")}${more > 0 ? ` +${count(more)}` : ""}`; };
  const e = s.earlier.filter((x) => !!x && typeof x.mint === "string").sort((a, b) => (finite(a.at) ? a.at : 0) - (finite(b.at) ? b.at : 0))
    .map((x) => plain(x.name, 40) || (plain(x.ticker, 20) ? `$${plain(x.ticker, 20)}` : short(x.mint)));
  const also = names.length ? `Also: ${list(names, names.length)}` : null, more = whole(s.moreInStory);
  const earlier = e.length ? `Earlier: ${list(e, Math.max(e.length, whole(s.earlierN)))}${more > 0 ? ` · ${count(more)} more in this story` : ""}` : null;
  return also || earlier ? { also, earlier, title: STORY_LINES_TITLE } : null;
}
/// How long a pair's line may be ("Priced in $X: " and the pair's words, which the server cuts to about 100 characters).
export const PAIR_TEXT_MAX = 160;
/// The small print under a New card's header when its words were borrowed (a newer server, LORE_SITE / LORE_PAIR on): the
/// site it links ("From the site it links, nobodyinc.app") or its pair ("$AgenC's story, not this coin's · ..."), read from
/// the coin row that carries the same words; null for any other header (an older server sends neither).
export function newLoreNote(c: Pick<NewCardShown, "coins">, L: SubjectLine): OriginPart | null {
  for (const r of c.coins) {
    const name = plain(r.name, 60) || (plain(r.symbol, 20) ? `$${plain(r.symbol, 20)}` : "");
    const l = r.storyLine;
    if (L.quote && l?.quote === true && l.from === "site" && plain(l.happened, 400) === L.happened) return loreNote(l, name);
    const h = r.has;
    if (!L.quote && h && h.from === "pair" && plain(h.text, PAIR_TEXT_MAX) === L.happened) return loreNote(h, name);
  }
  return null;
}
/// Whose words a quote is: the coin's description or the linked post, from the coin row that carries the same words; nothing
/// when no row says (a source is never guessed).
function wordsChip(c: NewCardShown, words: string): { text: string; title: string } | null {
  const l = c.coins.map((r) => r.storyLine).find((x) => x?.quote === true && plain(x.happened, 400) === words);
  if (l?.from === "quoted") { const h = plain(l.handle, 15); return { text: h ? `from @${h}'s post it quotes` : "from the post it quotes", title: QUOTED_WORDS_TITLE }; }
  return l?.source === "description" ? OWN_WORDS_CHIP : l?.source === "post" ? POST_WORDS_CHIP : null;
}
const times = (c: NewCardShown): number[] => c.coins.map((r) => r.createdAt).filter((t): t is number => finite(t) && t > 0);
const oldest = (c: NewCardShown): number | null => { const t = times(c); return t.length ? Math.min(...t) : finite(c.firstAt) && c.firstAt > 0 ? c.firstAt : null; };
/// "3m ago", or "3m to 8m ago" for coins launched minutes apart; "" when no launch time is known.
export function newAge(c: NewCardShown, nowS: number): string {
  const t = times(c), old = oldest(c);
  if (old === null) return "";
  const a = rowAge({ createdAt: t.length ? Math.max(...t) : old }, nowS).text, b = rowAge({ createdAt: old }, nowS).text;
  return a === b ? `${a} ago` : `${a} to ${b} ago`;
}
export const LAUNCH_AGE_TITLE = "When it launched";
/// A New card as the page's one entry (lib/discover.ts OneEntry, drawn by the same Entry component): `nw` is what only a New
/// card has. `origin`: where it comes from, then who launched it (said of a single coin only, and never of a holder-rewards
/// coin: that address is a program account, not a person). When the coin those facts are of (`origin.lead`) was left out by
/// the minimums, only the card's own post stays as the source, and the launcher is the shown coin's own. `facts`: how many wallets launched this name, when at least
/// LAUNCH_MIN_WALLETS did, and how many of them the card draws now (`open`: the reader opened its other rows). `saysDeployer`: the line itself is "launched 4m ago by 7xKp…3fAb", so the header and the row do
/// not say that wallet again.
export type NewHead = { older: OlderRow[]; olderMore: string | null; hidden: HiddenLaunches | null; why: string | null; line: SubjectLine; age: string; origin: OriginPart[] | null; launch: { wallets: string; coins: string; shown: string } | null; saysDeployer: boolean; fresh: boolean; below: boolean; coinHref: string; group?: { g: ShownGroup; key: string; launch: NewCard["launch"] }; story?: StoryLines };
export type NewEntry = OneEntry & { nw: NewHead };
export function newEntry(card0: NewCardShown, nowS: number, nowMs = nowS * 1000, open = false, min: NewMin = DEFAULT_MIN): NewEntry {
  const c = ownPost(card0);
  const one = c.coins.length === 1, r = c.coins[0], ok = c.coins.filter((x) => !x.left && !x.below);
  const lead = c.origin?.lead, away = typeof lead === "string" && !!lead && !shows(c, lead);
  // `row` names a coin the facts are not of, so originParts keeps none of them but the card's post
  let parts = originParts(c.origin, nowS, { group: false, post: c.post ?? null, row: away ? r.mint : null });
  if (away) parts = [...(parts ?? []), ...(originParts({ source: null, deployer: r.deployer ?? null }, nowS) ?? []).filter((p) => p.key === "deployer" || p.key === "launches")];
  // "No post or link" is left out: the header says what the coins have, and they may link a website or a video
  parts = parts?.filter((p) => p.key !== "when" && p.text !== NO_SOURCE_TEXT) ?? null;
  const line = newLine(c, nowS), saysDeployer = !line.auto && !line.quote && /launched.* by /.test(line.happened) && !c.coins.some((x) => x.has);
  const origin0 = parts && (!one || saysDeployer || r.reward?.kind === "holders") ? parts.filter((p) => p.key !== "deployer" && p.key !== "launches") : parts;
  // borrowed words (the site it links, its pair) carry their small print first on the source line
  const note = newLoreNote(c, line), origin = note ? [note, ...(origin0 ?? [])] : origin0;
  const L = c.launch, w = whole(L?.wallets), n = whole(L?.coins);
  const t = tfTotals(c.coins, nowS);
  const left = c.coins.every((x) => x.left === true);
  // the story card the shared entry reads: no attention, updates or cue of its own
  const card = { kind: "post", key: c.key, post: c.post ?? null, family: null, buyers5m: t.buyers, coinsN: t.coinsN, coins: c.coins } as StoryCardShown;
  // same-name coins: the card is its lead, as a coin alone is; the others, and how many launched, are said from the group
  const g: ShownGroup | null = groupOf(c);
  // STORY_CARDS=on: "Also" / "Earlier" (absent without a story: the entry is as before)
  const sl = storyLines(c, r?.name), story = sl ? { story: sl } : {};
  if (g) return {
    key: `new:${c.uid}`, card, rows: c.coins, head: false, ...t, left, moved: left && r.moved === true,
    nw: {
      older: [], olderMore: null, hidden: null, why: null, launch: null, line, saysDeployer, age: newAge(c, nowS), origin,
      fresh: finite(c.newAt) && nowMs - c.newAt < NEW_PILL_MS, below: !left && ok.length === 0, coinHref: r.mint, group: { g, key: c.key, launch: c.launch ?? null }, ...story,
    },
  };
  return {
    key: `new:${c.uid}`, card, rows: c.coins, head: !one, ...t, left, moved: left && c.coins.every((x) => x.moved === true),
    nw: {
      older: olderRows(c, nowS), olderMore: olderMore(c),
      hidden: card0.hidden ?? null, why: whyShown(card0.coins, card0.hidden ?? null, min), line, saysDeployer, age: newAge(c, nowS), origin,
      launch: w >= LAUNCH_MIN_WALLETS && n >= w ? { wallets: count(w), coins: count(n), shown: `${count(drawnRows(c, open).filter((x) => !x.left && !x.below).length)} shown` } : null,
      fresh: finite(c.newAt) && nowMs - c.newAt < NEW_PILL_MS, below: !left && ok.length === 0, coinHref: r.mint, ...story,
    },
  };
}

// ---- facts of a coin row, in both lists

/// The reward chip: `lead` in the bright ink, `rest` after it quieter ("Charity" + ": NASA Alumni League"), and the popover's
/// words (the name first, in full). null for anything not known: no label is ever guessed.
export type RewardView = { lead: string; rest: string; tip: string };
const REWARD_LEAD: Record<CoinReward["kind"], string> = { holders: "Holder rewards", creator: "Creator rewards", charity: "Charity", donation: "Donation", github: "GitHub", split: "Fee split", other: "Other wallet" };
export function rewardView(r: CoinReward | null | undefined): RewardView | null {
  if (!r || typeof r !== "object" || !Object.prototype.hasOwnProperty.call(REWARD_LEAD, r.kind)) return null;
  const title = plain(r.title, 400), name = plain(r.name, 80), lead = REWARD_LEAD[r.kind];
  if (!title) return null;
  const tip = name ? `${name.replace(/\.$/, "")}. ${title}` : title;
  switch (r.kind) {
    case "charity": return { lead, rest: name ? `: ${name.replace(/,? Inc\.?$/i, "")}` : " via donate.gg", tip };
    case "donation": return { lead, rest: " via donate.gg", tip };
    case "github": return { lead, rest: name ? `: ${name}` : " account", tip };
    case "split": return { lead, rest: finite(r.pct) && r.pct > 0 && r.pct < 100 ? `: ${Math.round(r.pct)}% donated` : "", tip };
    default: return { lead, rest: "", tip };
  }
}
/// "453 holders", "~450 holders" for a count the server calls near (`approx`); null when not known.
export const holdersText = (h: CoinHolders | null | undefined): string | null => (h && finite(h.n) && h.n >= 0 ? `${h.approx === true ? "~" : ""}${plural(Math.floor(h.n), "holder")}` : null);
export const holdersTitle = (h: CoinHolders | null | undefined): string => (h?.approx === true ? `${HOLDERS_TITLE}. About this many: those trades do not add up exactly (tokens sent between wallets, or a missed trade)` : HOLDERS_TITLE);
export const HOLDERS_TITLE = "Wallets holding this coin, counted from the trades Spore stored since its launch";
/// "top 10 hold 33%", from 10 holders up (under that it is always everything); null when not known.
export const top10Text = (h: CoinHolders | null | undefined): string | null =>
  (h && finite(h.n) && h.n >= 10 && finite(h.top10Pct) && h.top10Pct >= 0 ? `top 10 hold ${Math.round(Math.min(100, h.top10Pct))}%` : null);
/// How a row says its ten largest holders, once: the chain's own chip when it is amber (a warning is never swapped for the
/// plain words, which a narrow list leaves out), else the plain words from the counted holders, else the chip.
export function top10Once(chips: readonly SafetyChip[], h: CoinHolders | null | undefined): { chips: SafetyChip[]; text: string | null } {
  const text = chips.some((s) => s.key === "top10" && s.amber) ? null : top10Text(h);
  return { chips: text ? chips.filter((s) => s.key !== "top10") : [...chips], text };
}
export const TOP10_TITLE = "Share of the supply the 10 largest holders have, not counting the bonding curve or pool";
/// The bar under a row's buyers: the share of wallets that bought among those that traded (a wallet that did both counts on
/// each side), with the two counts in words; null on an older server or with nobody on either side.
export function bsBar(tf: CoinRow["tf"], words: string): { pct: number; title: string } | null {
  if (!tf || !finite(tf.sellers) || tf.sellers < 0 || !finite(tf.buyers)) return null;
  const b = whole(tf.buyers), s = whole(tf.sellers);
  return b + s > 0 ? { pct: Math.round((b / (b + s)) * 100), title: `${plural(b, "wallet")} bought, ${count(s)} sold $1 or more in ${words}` } : null;
}
/// "6 min ago" as the facts line's short "6m ago"; anything else ("just now", "Nov 12") as it is.
export const shortAgo = (t: string): string => t.replace(/^(\d+) (?:min|h|d) ago$/, (m, n: string) => `${n}${m.includes(" min ") ? "m" : m.includes(" h ") ? "h" : "d"} ago`);
/// The logo box of a row, and the picture asked for it: twice the box, so it stays sharp on a dense screen. The image proxy
/// makes squares of 64, 128 and 256 px; a source that is not the proxy's, or names its size, is left as it is.
export const ROW_LOGO_PX = 56;
export function logoSrc(src: string | null | undefined, px = ROW_LOGO_PX): string | null {
  if (!src) return null;
  if (!/(^|\/)api\/img\?/.test(src) || /[?&]w=/.test(src)) return src;
  const want = px * 2;
  return `${src}&w=${want <= 64 ? 64 : want <= 128 ? 128 : 256}`;
}
