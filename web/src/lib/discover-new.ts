// The New view of Discover (pages/Discover.tsx): which list(s) the page shows (Trending | New | Both), the two minimums of
// the New list, and how a read of GET /api/new is laid over what is on screen. Also the small facts both lists' rows gained
// with it: the reward chip's words, the holders, the bought / sold bar, the logo's size. Pure: no React, no DOM, no
// stylesheet (test/discover-new.test.mts). Every name, line and label here is outside text: the page draws it as text.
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
import type { CoinHolders, CoinReward, CoinRow, NewCard, NewCoins, StoryCard, StoryRow } from "./api";
import {
  COIN_LINE_TITLE, carryLive, liveRows, originParts, rowAge, rowLine, subjectLine, storySplit, tfTotals,
  type LiveTrade, type OneEntry, type OriginPart, type SafetyChip, type StoryCardShown, type StoryShown, type SubjectLine,
} from "./discover";
import { count, plural, short } from "./format";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const whole = (n: unknown): number => (finite(n) && n > 0 ? Math.floor(n) : 0);
/// Outside text made plain: control, zero-width and direction-override characters dropped, blank runs cut to one space.
const plain = (raw: unknown, max: number): string =>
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

export type NewMin = { mcap: number; holders: number };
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
export type NewCardShown = Omit<NewCard, "coins"> & { uid: string; coins: NewRow[]; newAt?: number };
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
  return h !== null && h < min.holders ? `below ${min.holders} holders` : null;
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
  return h === null ? !surelyUnder(r, min.holders, asOfS) : h >= min.holders;
};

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
/// Which card on screen each card of the read is: the same key, else one sharing a coin (a key moves when the oldest coin leaves).
function matchCards(all: readonly NewCard[], cards: readonly NewCardShown[]): Map<NewCard, NewCardShown> {
  const out = new Map<NewCard, NewCardShown>(), free = new Set(cards);
  const by = new Map(cards.map((c) => [c.key, c] as const));
  for (const f of all) { const c = by.get(f.key); if (c && free.delete(c)) out.set(f, c); }
  const coin = new Map<string, NewCardShown>();
  for (const c of free) for (const r of c.coins) coin.set(r.mint, c);
  for (const f of all) {
    if (out.has(f)) continue;
    const c = f.coins.map((r) => coin.get(r.mint)).find((x) => x && free.has(x));
    if (c) { free.delete(c); out.set(f, c); }
  }
  return out;
}
const mark = (r: StoryRow, min: NewMin): NewRow => { const below = belowText(r, min); return below ? { ...r, below } : r; };
const enter = (f: NewCard, min: NewMin, asOfS: number): NewCardShown => ({ ...f, uid: f.key, coins: f.coins.filter((r) => passesMin(r, min, asOfS)) });

/// The view after a read (the header of this file says the rules). `nowMs`: when the read arrived; also what a live price
/// is carried over by (lib/discover.ts carryLive). Never moves anything while `hold`.
export function mergeNew(fresh: (Partial<NewCoins> & { off?: boolean }) | null | undefined, was: NewView | null, o: { hold: boolean; wait: boolean; min: NewMin; nowMs: number }): NewView {
  const { min, hold, nowMs } = o, wait = hold || o.wait;
  let all = cleanCards(fresh?.cards);
  if (was) {
    const shown = was.cards.flatMap((c) => c.coins);
    all = all.map((c) => { const coins = carryLive(c.coins, shown, nowMs); return coins === c.coins ? c : { ...c, coins }; });
  }
  const base = { off: fresh?.off === true, asOf: whole(fresh?.asOf), launched: finite(fresh?.launched) && fresh.launched >= 0 ? fresh.launched : null, min, all }, { asOf } = base;
  if (!was || was.off) return { ...base, cards: all.map((f) => enter(f, min, asOf)).filter((c) => c.coins.length > 0), waiting: [] };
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
      cards.push({ ...c, ...f, uid: c.uid, coins });
    }
  }
  for (const f of all) {
    const c = of.get(f);
    if (c && !hold) {
      // idle: the server's rows in its order. One on screen that fell under a minimum stays once, dimmed; dimmed already, it goes
      const prev = new Map(c.coins.map((r) => [r.mint, r] as const));
      const coins = f.coins.flatMap((r): NewRow[] => {
        const p = prev.get(r.mint), m = mark(r, min);
        return passesMin(r, min, asOf) || (p && !(m.below && p.below)) ? [m] : [];
      });
      if (coins.length) cards.push({ ...f, uid: c.uid, newAt: c.newAt, coins });
    } else if (!c && f.coins.some((r) => passesMin(r, min, asOf))) {
      if (wait) waiting.push(f.key); else cards.push({ ...enter(f, min, asOf), newAt: nowMs });
    }
  }
  return { ...base, cards, waiting };
}
/// "Show 2 new": the waiting cards join, each above the first card on screen that the read lists after it; nothing on
/// screen changes or leaves. They carry the "new" mark from now.
export function takeNew(v: NewView, nowMs: number): NewView {
  if (!v.waiting.length) return v;
  const at = new Map(v.all.map((c, i) => [c, i] as const)), of = matchCards(v.all, v.cards);
  const place = new Map([...of].map(([f, c]) => [c, at.get(f)!] as const));
  const cards = [...v.cards];
  for (const f of v.all) {
    if (!v.waiting.includes(f.key)) continue;
    const c = { ...enter(f, v.min, v.asOf), newAt: nowMs };
    if (!c.coins.length) continue;
    const i = at.get(f)!, j = cards.findIndex((x) => (place.get(x) ?? -1) > i);
    place.set(c, i);
    cards.splice(j < 0 ? cards.length : j, 0, c);
  }
  return { ...v, cards, waiting: [] };
}
/// Another minimum, chosen by the reader: the last read again under it, at once (their own change, so nothing waits and
/// nothing is marked new).
export function setMinNew(v: NewView, min: NewMin): NewView {
  const of = matchCards(v.all, v.cards);
  const cards = v.all.map((f): NewCardShown => { const c = of.get(f), e = enter(f, min, v.asOf); return c ? { ...e, uid: c.uid, newAt: c.newAt } : e; }).filter((c) => c.coins.length > 0);
  return { ...v, min, cards, waiting: [] };
}
/// Live trades over the view: prices on the rows on screen and on the last read (what waits joins with its live price). A
/// row a trade takes under the minimum is dimmed there and then, one it brings back is not. The same object when none applied.
export function liveNew(v: NewView, by: Map<string, LiveTrade[]>): NewView {
  let moved = false;
  const cards = v.cards.map((c) => {
    const coins = liveRows(c.coins, by);
    if (coins === c.coins) return c;
    moved = true;
    return { ...c, coins: coins.map((r, i) => { if (r === c.coins[i]) return r; const { below: _was, ...rest } = r; return mark(rest, v.min); }) };
  });
  const all = v.all.map((c) => { const coins = liveRows(c.coins as StoryShown[], by); if (coins === c.coins) return c; moved = true; return { ...c, coins }; });
  if (!moved) return v;
  return { ...v, cards, all };
}
/// The mints whose trades the New list follows.
export const newMints = (v: NewView | null): Set<string> => new Set(v ? [...v.cards, ...v.all].flatMap((c) => c.coins.map((r) => r.mint)) : []);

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

// ---- a New card's header

/// How long a card that joined the list on screen carries its "new" pill and its lime edge.
export const NEW_PILL_MS = 60_000;
export const NEW_PILL_TITLE = "Joined this list in the last minute";
/// The launches of a name are said from this many distinct wallets ("12 wallets launched 16 of these in the last hour").
export const LAUNCH_MIN_WALLETS = 5;
export const OWN_WORDS_CHIP = { text: "coin's own words", title: "Copied from the coin's description. Not checked." };
export const POST_WORDS_CHIP = { text: "from the linked post", title: "Copied from the X post this coin links. Not checked." };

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
/// - The plain fact takes its time and its wallet from the same coin. Several coins: "2 coins, first launched 30m ago", and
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
  const who = walletOf(r), by = who && c.coins.every((x) => walletOf(x) === who) ? ` by ${short(who)}` : "";
  const at = oldest(c), ago = at === null ? "" : `${rowAge({ createdAt: at }, nowS).text} ago`;
  const happened = one ? (ago ? `launched ${ago}` : "just launched") : `${plural(c.coins.length, "coin")}, ${ago ? `first launched ${ago}` : "just launched"}`;
  return { subject: name, happened: happened + by, auto: false, badge: null, tone: "light", quote: false, chips: [], who: null, when: "", old: null, href: null, words: null, quoted: null, keys: [] };
}
/// Whose words a quote is: the coin's description or the linked post, from the coin row that carries the same words; nothing
/// when no row says (a source is never guessed).
function wordsChip(c: NewCardShown, words: string): { text: string; title: string } | null {
  const l = c.coins.map((r) => r.storyLine).find((x) => x?.quote === true && plain(x.happened, 400) === words);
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
export type NewHead = { line: SubjectLine; age: string; origin: OriginPart[] | null; launch: { wallets: string; coins: string; shown: string } | null; saysDeployer: boolean; fresh: boolean; below: boolean; coinHref: string };
export type NewEntry = OneEntry & { nw: NewHead };
export function newEntry(card0: NewCardShown, nowS: number, nowMs = nowS * 1000, open = false): NewEntry {
  const c = ownPost(card0);
  const one = c.coins.length === 1, r = c.coins[0], ok = c.coins.filter((x) => !x.left && !x.below);
  const lead = c.origin?.lead, away = typeof lead === "string" && !!lead && !shows(c, lead);
  // `row` names a coin the facts are not of, so originParts keeps none of them but the card's post
  let parts = originParts(c.origin, nowS, { group: false, post: c.post ?? null, row: away ? r.mint : null });
  if (away) parts = [...(parts ?? []), ...(originParts({ source: null, deployer: r.deployer ?? null }, nowS) ?? []).filter((p) => p.key === "deployer" || p.key === "launches")];
  parts = parts?.filter((p) => p.key !== "when") ?? null;
  const line = newLine(c, nowS), saysDeployer = !line.auto && !line.quote && / by /.test(line.happened);
  const origin = parts && (!one || saysDeployer || r.reward?.kind === "holders") ? parts.filter((p) => p.key !== "deployer" && p.key !== "launches") : parts;
  const L = c.launch, w = whole(L?.wallets), n = whole(L?.coins);
  const t = tfTotals(c.coins, nowS);
  const left = c.coins.every((x) => x.left === true);
  // the story card the shared entry reads: no attention, updates or cue of its own
  const card = { kind: "post", key: c.key, post: c.post ?? null, family: null, buyers5m: t.buyers, coinsN: t.coinsN, coins: c.coins } as StoryCardShown;
  return {
    key: `new:${c.uid}`, card, rows: c.coins, head: !one, ...t, left, moved: left && c.coins.every((x) => x.moved === true),
    nw: {
      line, saysDeployer, age: newAge(c, nowS), origin,
      launch: w >= LAUNCH_MIN_WALLETS && n >= w ? { wallets: count(w), coins: count(n), shown: `${count(drawnRows(c, open).filter((x) => !x.left && !x.below).length)} shown` } : null,
      fresh: finite(c.newAt) && nowMs - c.newAt < NEW_PILL_MS, below: !left && ok.length === 0, coinHref: r.mint,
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
