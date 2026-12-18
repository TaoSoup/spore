// The Discover page (pages/Discover.tsx), the map panel's "Moving now" block (map/panel/MovingBlock.tsx) and the wake-up
// alerts (components/WakeAlerts.tsx): families whose existing coins are being bought far above their normal level
// (GET /api/discover, `Discover` in lib/api.ts; SSE `wake`), as words, a sparkline and an order. Pure: no DOM, no
// network, no storage (test/discover.test.mts). Every line says what is measured ("buying 14x its normal", "170 buyers
// in 5 min"), never why, never what a coin will do, and a linked post is only what coincided.
import type { CoinLineSource, CoinRow, CoinSafety, CoinStoryLine, DiscoverOne, DustReason, LineChip, NarrativeKind, NarrativeRef, PostLineKind, PosterFacts, PosterRole, Stories, StoryAlsoAbout, StoryCard, StoryCopy, StoryCue, StoryDeployer, StoryKind, StoryOrigin, StoryPostLine, StoryRow, StoryUpdate, StoryUpdates, StoryWhy, Tf, Trade, TrendRow, WakeCoin, WakeEvent, WakeFamily, WakePost } from "./api";
import { compact, count, plural, short, usd } from "./format";
import { postHandle, postText, safePostUrl } from "./narrative";
import { plainQuote } from "./priced-in";

/// How often the page reads the list while its tab is visible (the server caches it 5 s). A wake-up is measured per
/// 5-minute bucket, so a read every 10 s shows a closed bucket within seconds of the server.
export const DISCOVER_POLL_MS = 10_000;
/// "Started N min ago" is re-read from the clock on this interval, without asking the server.
export const AGO_TICK_MS = 15_000;
/// The map panel's block reads its parent again on this interval while the panel is open (and the tab visible).
export const MOVING_POLL_MS = 30_000;
/// The sparkline's points: one per 5-minute bucket over the last 2 h, oldest first.
export const SPARK_POINTS = 24;
/// On a touch screen the list counts as in use for this long after a tap or the start of a scroll on it (a finger gives
/// no hover, so without it the cards would re-sort between taps).
export const TOUCH_HOLD_MS = 5_000;
/// At most one notification per parent in this long (a new wake-up of a parent starts at most once per 3 h anyway).
export const ALERT_GAP_S = 3 * 3600;
/// The stored alert switch (localStorage) and the parents last notified (with when).
export const ALERT_KEY = "spore:wake-alerts";
export const ALERTED_KEY = "spore:wake-alerted";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const whole = (n: unknown): number => (finite(n) && n > 0 ? Math.floor(n) : 0);

/// "just now", "4 min ago", "1 h 20 min ago", "5 h ago": how long ago `at` (unix s) was at `nowS`. A time ahead of the
/// clock (a server a little ahead) reads as just now.
export function minAgo(at: number | null | undefined, nowS: number): string {
  if (!finite(at)) return "";
  const m = Math.floor(Math.max(0, nowS - at) / 60);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60), r = m % 60;
  return h < 3 && r > 0 ? `${h} h ${r} min ago` : `${h} h ago`;
}
/// The card's pill: "Started 4 min ago", and "Started 4 min ago · cooling" once the latest bucket fell under 3x.
export const startedText = (f: { startedAt: number; state: string }, nowS: number): string =>
  `Started ${minAgo(f.startedAt, nowS)}${f.state === "cooling" ? " · cooling" : ""}`;

/// A ratio as "14x", "5.2x", "3x": whole from 10x up, one decimal under it ("5.0x" reads "5x").
export function ratioX(r: number | null | undefined): string {
  if (!finite(r) || r <= 0) return "—";
  return r >= 10 ? `${count(Math.round(r))}x` : `${r.toFixed(1).replace(/\.0$/, "")}x`;
}
/// The card's measured line. Live: "Buying 14x its normal · 170 buyers in 5 min · 12 coins trading"; cooling: "Buying
/// 2.1x its normal, down from 14x". The server sends ratio 0 when the parent had no trade in the latest complete
/// bucket: "No buying in the last 5 min, down from 14x" (never "Buying — its normal").
/// The ratio counts existing coins only while "N buyers" counts every coin, so a family full of new launches read
/// "0.9x its normal · 536 buyers". When the two differ by EX_GAP or more the line says how many were in existing coins.
export const EX_GAP = 1.5;
export function ratioLine(f: Pick<WakeFamily, "state" | "ratio" | "peakRatio" | "buyers5m" | "coinsTrading" | "buyersEx5m">): string {
  if (!(finite(f.ratio) && f.ratio > 0)) return `No buying in the last 5 min, down from ${ratioX(f.peakRatio)}`;
  // "down from" only when the peak is above what is printed now: the server raises the peak to the rolling ratio, so
  // a cooling card at its own peak read "Buying 6.2x its normal, down from 6.2x"
  if (f.state === "cooling") return `Buying ${ratioX(f.ratio)} its normal${finite(f.peakRatio) && f.peakRatio > f.ratio && ratioX(f.peakRatio) !== ratioX(f.ratio) ? `, down from ${ratioX(f.peakRatio)}` : ""}`;
  const all = whole(f.buyers5m), ex = f.buyersEx5m;
  const split = finite(ex) && ex >= 0 && all > whole(ex) && all >= EX_GAP * ex ? ` (${count(whole(ex))} in existing coins)` : "";
  return `Buying ${ratioX(f.ratio)} its normal · ${plural(all, "buyer")} in 5 min${split} · ${plural(whole(f.coinsTrading), "coin")} trading`;
}
/// Whether the buying is spread over the family or sits on one coin, as counted: "5 coins with 5+ buyers each" from
/// BREADTH_COINS such coins, "Mostly one coin: $X (82% of buyers)" from a BREADTH_TOP share; nothing in between, and
/// nothing on a cooling card (its counts are near zero). The coin is named only when the server says which it is
/// (its `topSymbol`, or `topMint` among the rows): the first row is not always the most-bought coin of the measured
/// window. Neither line reads as better than the other.
export const BREADTH_COINS = 3;
export const BREADTH_TOP = 0.7;
export function breadthLine(f: Pick<WakeFamily, "state" | "coins5" | "topShare" | "topMint" | "topSymbol" | "coins">): string | null {
  if (f.state !== "live") return null;
  if (finite(f.coins5) && f.coins5 >= BREADTH_COINS) return `${count(whole(f.coins5))} coins with 5+ buyers each`;
  if (!finite(f.topShare) || f.topShare < BREADTH_TOP) return null;
  const pct = Math.round(Math.min(1, f.topShare) * 100);
  const top = typeof f.topMint === "string" && Array.isArray(f.coins) ? f.coins.find((c) => c && c.mint === f.topMint) : undefined;
  const name = typeof f.topSymbol === "string" && f.topSymbol.trim() ? `$${f.topSymbol.trim()}` : top ? (top.symbol ? `$${top.symbol}` : short(top.mint)) : "";
  return `Mostly one coin${name ? `: ${name}` : ""} (${pct}% of buyers)`;
}
/// "$4.5K bought / $3.6K sold, 5 min": the family's trailing 5 minutes as two sums, on any card. A fact in neutral
/// ink: the sign flips within minutes for about half of wake-ups, so it is not a warning and not a tag.
export function flowLine(f: Pick<WakeFamily, "bought5mUsd" | "sold5mUsd">): string | null {
  const b = f.bought5mUsd, s = f.sold5mUsd;
  if (!finite(b) || !finite(s) || b < 0 || s < 0 || (b === 0 && s === 0)) return null;
  return `${usd(b)} bought / ${usd(s)} sold, 5 min`;
}
/// Existing coins only (the server's sums leave new launches out), so the title says so.
export const FLOW_TITLE = "USD bought and sold in this family's existing coins (launched more than 30 min ago) over the last 5 minutes";
/// The card's second line: the breadth and the flow, each only when the server sends it.
export const factsLine = (f: Parameters<typeof breadthLine>[0] & Parameters<typeof flowLine>[0]): string | null =>
  [breadthLine(f), flowLine(f)].filter(Boolean).join(" · ") || null;
/// A wake-up of a family that is busy most of the time starts without a notification (the server's `silent`).
export const SILENT_TITLE = "No alert was sent for this start: this family's normal level is already high.";

/// A coin's price now against the start, as the "Since start" column: "+61%" (tone up), "−38%" (down), "0%" (flat).
/// A new coin (launched within 30 min of the start, or since) reads "new" whatever the server sends: measured from its
/// first trade it would count its own launch buy (+1,046%). An existing coin without a start price reads "—".
export type Since = { text: string; tone: "up" | "down" | "flat" | "new" };
export function sinceStart(x: number | null | undefined, existing = true): Since {
  if (!existing) return { text: "new", tone: "new" };
  if (!finite(x) || x <= 0) return { text: "—", tone: "flat" };
  const p = (x - 1) * 100, a = Math.abs(p);
  if (a < 0.5) return { text: "0%", tone: "flat" };
  const s = a >= 10 ? count(Math.round(a)) : a.toFixed(1).replace(/\.0$/, "");
  return p > 0 ? { text: `+${s}%`, tone: "up" } : { text: `−${s}%`, tone: "down" };
}

/// 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st, 101st, 111th.
export function ordinal(n: number): string {
  const k = Math.floor(n), t = k % 100;
  const suf = t >= 11 && t <= 13 ? "th" : k % 10 === 1 ? "st" : k % 10 === 2 ? "nd" : k % 10 === 3 ? "rd" : "th";
  return `${k}${suf}`;
}
/// Under a new coin's name: "6th copy of this post" when 5 earlier children of the parent link the same post; nothing
/// for the first coin linking it, an existing coin, or no post.
export const copyLine = (c: Pick<WakeCoin, "existing" | "copyOf">): string | null =>
  (!c.existing && finite(c.copyOf) && c.copyOf >= 1 ? `${ordinal(Math.floor(c.copyOf) + 1)} copy of this post` : null);
/// The small tag beside a coin's name.
export const coinTag = (c: Pick<WakeCoin, "existing">): "existing" | "new" => (c.existing ? "existing" : "new");
export const TAG_TITLE = { existing: "Launched more than 30 min before this family woke up", new: "Launched less than 30 min before this family woke up, or since" } as const;
/// The same tag on a family that is not waking up (the map panel's quiet answer measures against now).
export const TAG_TITLE_QUIET = { existing: "Launched more than 30 min ago", new: "Launched in the last 30 min" } as const;

/// The card's foot: "8 more trading · 4 dust", each part only when it is not 0; null when all are. `footParts` gives
/// each part with its own tooltip. `hidden` is no longer shown (owner, Dec 18: a creator who sold, launched many coins
/// or relaunched keeps no coin off the list and gets no label; the server sends 0); the argument stays for old bodies.
export const DUST_TITLE = "Left out: coins trading now with a market cap under $1,000.";
/// `map`: the part is a link to the parent on the map, the only place those other coins can be seen.
export function footParts(more: number | null | undefined, _hidden: number | null | undefined, dust?: number | null): { text: string; title?: string; map?: true }[] {
  const parts: { text: string; title?: string; map?: true }[] = [];
  if (whole(more) > 0) parts.push({ text: `${count(whole(more))} more trading`, map: true });
  if (whole(dust) > 0) parts.push({ text: `${count(whole(dust))} dust`, title: DUST_TITLE });
  return parts;
}
export function footLine(more: number | null | undefined, hidden: number | null | undefined, dust?: number | null): string | null {
  const parts = footParts(more, hidden, dust);
  return parts.length ? parts.map((p) => p.text).join(" · ") : null;
}

/// The muted post line: "Linked post · @handle · 6 min ago · the post's text" once the text is known; before that (or
/// without one) "Post linked by 4 coins". It always says on screen that the coins link it (a phone has no hover for
/// POST_NOTE), so the post never reads as the card's explanation. `href` is rebuilt from the id (never the body's url);
/// null for a bad id, and the line is then shown without a link.
export type PostLine = { href: string | null; handle: string | null; ago: string; text: string; fallback: string; body: string };
export const POST_LEAD = "Linked post";
export function postLine(p: WakePost, nowS: number): PostLine {
  const h = postHandle(p), handle = h ? `@${h}` : null, ago = minAgo(p.at, nowS), text = postText(p);
  const fallback = `Post linked by ${plural(whole(p.coins), "coin")}`;
  const body = handle || text ? [POST_LEAD, handle, ago, text].filter(Boolean).join(" · ") : fallback;
  return { href: safePostUrl(p.id), handle, ago, text, fallback, body };
}
export const POST_NOTE = "Linked by coins in this family; posts are picked by coin creators and aren't checked. It coincided with the buying, nothing more is known.";
/// Under the list: what the page is and is not.
export const FOOT_NOTE = "Most coins that jump give it back within hours. This page shows buying as it happens; it is not a forecast.";

/// The sparkline's geometry in a w × h box: the polyline of `spark` (padded to SPARK_POINTS on the old side, anything
/// that is not a count reads as 0) and the faint band from the floor up to the baseline. The scale's top is the
/// higher of the peak and 1.25 × the baseline, so a quiet family's line does not fill the box.
export type SparkGeom = { points: string; bandY: number; last: { x: number; y: number }; values: number[] };
export function sparkGeom(spark: unknown, baseline: number | null | undefined, w: number, h: number, pad = 2): SparkGeom {
  const src = Array.isArray(spark) ? spark.slice(-SPARK_POINTS) : [];
  const values = [...Array.from({ length: SPARK_POINTS - src.length }, () => 0), ...src.map(whole)];
  const base = finite(baseline) && baseline > 0 ? baseline : 0;
  const top = Math.max(1, ...values, base * 1.25);
  const y = (v: number) => Math.round((h - pad - (v / top) * (h - 2 * pad)) * 10) / 10;
  const x = (i: number) => Math.round((pad + (i * (w - 2 * pad)) / (SPARK_POINTS - 1)) * 10) / 10;
  const points = values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  return { points, bandY: y(base), last: { x: x(SPARK_POINTS - 1), y: y(values[SPARK_POINTS - 1]) }, values };
}
/// The series the family chart draws: buyers of existing coins (`sparkEx`) when the server sends it, the same
/// population as the band (`baseline`) and the ratio. Not the same moment: the last point is the last complete
/// 5-min bucket, the printed ratio the 5 minutes to now, so the two agree only just after a bucket closes (the label
/// says "last complete 5 min", never "now"). An older server sends only `spark` (every coin), drawn as before. One
/// line either way.
export function chartSeries(f: { spark?: unknown; sparkEx?: unknown }): { series: unknown; ex: boolean } {
  const ex = Array.isArray(f.sparkEx) && f.sparkEx.length > 0;
  return { series: ex ? f.sparkEx : f.spark, ex };
}
export const chartAxis = (ex: boolean): string => (ex ? "buyers of existing coins per 5 min" : "buyers per 5 min");
/// The sparkline in words: "Buyers per 5 minutes over the last 2 hours: 170 in the last complete 5 min, at most 170,
/// 4 two hours ago; normal is about 12". The last point is a closed bucket, so it is not called "now": the headline
/// beside it counts the 5 minutes to now and can differ.
export function sparkLabel(f: Pick<WakeFamily, "spark" | "baseline" | "sparkEx">): string {
  const c = chartSeries(f);
  const v = sparkGeom(c.series, f.baseline, 100, 20).values;
  const base = finite(f.baseline) && f.baseline > 0 ? f.baseline : 0;
  const norm = base >= 10 ? count(Math.round(base)) : base.toFixed(1).replace(/\.0$/, "");
  return `Buyers${c.ex ? " of existing coins" : ""} per 5 minutes over the last 2 hours: ${count(v[SPARK_POINTS - 1])} in the last complete 5 min, at most ${count(Math.max(...v))}, ${count(v[0])} two hours ago; normal is about ${norm}`;
}

/// A card on screen: a listed family, or (`left`) one kept after the server stopped listing it, while the list is in
/// use (it is dimmed and says so; it goes once the list is idle).
/// `fold`: whether the card folds, kept as it was on screen while the list is in use (see keepShown).
export type FamilyRow = WakeFamily & { left?: boolean; fold?: boolean };
/// A family counts as hot from this ratio (the server's LIVE_RATIO).
export const LIVE_RATIO = 3;
/// A card folds to one line only when it is cooling AND buying under 3x now. Folding by the state alone hid a family
/// still at 21x once it was past the age cap (12% of the replayed snapshots had the highest-ratio family folded so).
export const foldable = (f: { state?: string; ratio?: number | null }): boolean => f.state === "cooling" && !(finite(f.ratio) && f.ratio >= LIVE_RATIO);
export const isFolded = (f: { state?: string; ratio?: number | null; fold?: boolean }, open: boolean): boolean => (f.fold ?? foldable(f)) && !open;
/// On the first load only: the first family when every card would be folded, so a first-time reader does not land on
/// grey lines alone (35% of the replayed snapshots). Never on a refresh: opening a card moves what is under it.
export const firstOpen = (rows: readonly FamilyRow[]): string | null => (rows.length > 0 && rows.every((r) => isFolded(r, false)) ? rows[0].parent.mint : null);
const mintOf = (f: { parent?: { mint?: unknown } } | null | undefined): string | null => (f && f.parent && typeof f.parent.mint === "string" ? f.parent.mint : null);
/// The cards after a read. Idle (`hold` false): the fresh list in the server's order (live, newest first, then
/// cooling). In use (`hold`: a mouse over the list, a tap on it in the last few seconds, or keyboard focus in it):
/// nothing on screen moves. The cards keep their order and take the fresh numbers in place (keepShown), a family new to
/// the list is added at the end, and one the server dropped stays where it is with its last numbers, marked `left`. A
/// broken or repeated entry makes no card.
export function familyRows(fresh: { families?: unknown } | null | undefined, shown: readonly FamilyRow[], hold = false): FamilyRow[] {
  const by = new Map<string, WakeFamily>();
  for (const f of fresh && Array.isArray(fresh.families) ? (fresh.families as WakeFamily[]) : []) {
    const m = mintOf(f);
    if (m && !by.has(m)) by.set(m, f);
  }
  if (!hold) return [...by.values()];
  const kept = new Set<string>(), rows: FamilyRow[] = [];
  for (const r of shown) {
    const m = r.parent.mint;
    if (kept.has(m)) continue;
    kept.add(m);
    const f = by.get(m);
    rows.push(f ? keepShown(f, r) : r.left ? r : { ...r, left: true, fold: r.fold ?? foldable(r) });
  }
  for (const [m, f] of by) if (!kept.has(m)) rows.push(f);
  return rows;
}
/// A held card: the fresh numbers in the shape on screen. The server re-ranks a card's coins at each bucket close and a
/// card turning live -> cooling folds, so a Buy under a resting pointer could become another coin's or another card's.
/// Held, the coins on screen keep their rows (fresh numbers, or their last ones once dropped) and none is added, the
/// shown state and fold stay (the fold also depends on the ratio, which is fresh), and a post or foot line that was
/// not there does not appear. Idle again, the server's card comes back whole.
function keepShown(f: WakeFamily, r: FamilyRow): FamilyRow {
  const fresh = new Map<string, WakeCoin>();
  for (const c of Array.isArray(f.coins) ? f.coins : []) if (c && typeof c.mint === "string" && !fresh.has(c.mint)) fresh.set(c.mint, c);
  const coins = (Array.isArray(r.coins) ? r.coins : []).map((c) => fresh.get(c.mint) ?? c);
  const foot = footLine(r.more, r.hidden, r.dust) !== null;
  return { ...f, coins, state: r.state, fold: r.fold ?? foldable(r), post: r.post ? f.post ?? r.post : null, more: foot ? f.more : r.more, hidden: foot ? f.hidden : r.hidden, dust: foot ? f.dust : r.dust };
}
export const LEFT_PILL = "No longer listed";
/// A story row or card kept in place while the page is in use although the read lists its coins somewhere else now
/// (a coin joined a story card, or a card was regrouped): still listed, so it is not called dropped.
export const MOVED_PILL = "Moved to another story";
export const MOVED_TITLE = "This coin is now listed in another story or as a row of its own; this row goes once the page is idle";
export const REGROUPED_PILL = "Regrouped";
export const REGROUPED_TITLE = "The coins of this story are now listed in other stories or as rows of their own; this story goes once the page is idle";

/// While the list is in use a new family is added at the end and a card that turned live keeps its cooling shape, so
/// a wake-up could start unseen under a resting pointer. `heldNews` is what the pill above the list names: families
/// in the read that are not on screen (or were marked as gone), or live there and not live on screen, plus those
/// already pending that the server still lists.
export type WakeNews = { key: string; label: string };
const famName = (p: { symbol?: string | null; name?: string | null; mint: string }): string => (p.symbol ? `$${p.symbol}` : p.name || short(p.mint));
export function heldNews(fresh: { families?: unknown } | null | undefined, shown: readonly FamilyRow[], pending: readonly WakeNews[] = []): WakeNews[] {
  const on = new Map<string, FamilyRow>();
  for (const r of shown) if (!on.has(r.parent.mint)) on.set(r.parent.mint, r);
  const was = new Set(pending.map((p) => p.key)), seen = new Set<string>(), out: WakeNews[] = [];
  for (const f of fresh && Array.isArray(fresh.families) ? (fresh.families as WakeFamily[]) : []) {
    const m = mintOf(f);
    if (!m || seen.has(m)) continue;
    seen.add(m);
    const r = on.get(m);
    if (was.has(m) || !r || r.left || (f.state === "live" && r.state !== "live")) out.push({ key: m, label: famName(f.parent) });
  }
  return out;
}
/// "1 new wake-up: $SQQQ", "3 new wake-ups: $A, $B +1"; null for none. The page cuts this part when it is too wide
/// for a phone and keeps "· Show" whole beside it (the only sign the pill can be pressed).
export function newsText(news: readonly WakeNews[]): string | null {
  if (!news.length) return null;
  const names = news.slice(0, 2).map((n) => n.label).join(", ");
  return `${news.length} new wake-up${news.length === 1 ? "" : "s"}: ${names}${news.length > 2 ? ` +${news.length - 2}` : ""}`;
}
/// The quiet word beside the tabs: a failed poll over a list already shown, else that the order is held. Static text,
/// no clock: a ticking "updated N s ago" would be one more moving thing.
export const PAUSED_TEXT = "Order paused while you're here";
export const listStatus = (x: { error: string | null; hasRows: boolean; paused: boolean; stale?: boolean }): string =>
  (x.error && x.hasRows && !x.stale ? "Reconnecting" : x.paused && x.hasRows ? PAUSED_TEXT : "");

/// The map panel's block. Caption: "Waking up · started 4 min ago · 14x its normal" for a live family, "Cooling · ..."
/// for a cooling one (the ratio left out when nobody bought in the last 5 min), else "Moving now"; at most three coins,
/// one line each, and only coins someone bought: a coin that was only sold is not moving.
export function movingCaption(d: DiscoverOne, nowS: number): string {
  if (d.state === "quiet" || !finite(d.startedAt)) return "Moving now";
  const tail = finite(d.ratio) && d.ratio > 0 ? ` · ${ratioX(d.ratio)} its normal` : "";
  return `${d.state === "cooling" ? "Cooling" : "Waking up"} · started ${minAgo(d.startedAt, nowS)}${tail}`;
}
/// A row's buyers: a quiet answer ranks by the last 15 min (the latest 5-min bucket alone is often empty), a waking
/// family by the trailing 5 minutes.
export function movingBuyers(d: Pick<DiscoverOne, "state">, c: Pick<WakeCoin, "buyers5m" | "buyers15m">): { n: number; title: string } {
  return d.state === "quiet" && finite(c.buyers15m)
    ? { n: whole(c.buyers15m), title: "Wallets that bought in the last 15 minutes" }
    : { n: whole(c.buyers5m), title: "Wallets that bought in the last 5 minutes" };
}
export const movingCoins = (d: DiscoverOne | null | undefined): WakeCoin[] =>
  (d && Array.isArray(d.coins) ? d.coins.filter((c) => c && typeof c.mint === "string" && (whole(c.buyers5m) > 0 || whole(c.buyers15m) > 0)).slice(0, 3) : []);

// ---- the page's controls: timeframe, tab and buy-amount slot (per-viewer conveniences in localStorage)

/// The timeframes of a coin row's numbers (`tf=` on /api/discover and /api/trending); 5m unless the reader picked another.
export const TFS: readonly Tf[] = ["1m", "5m", "30m", "1h"];
export const DEFAULT_TF: Tf = "5m";
export const TF_KEY = "spore:dsc-tf";
export const TAB_KEY = "spore:dsc-tab";
export type DscTab = "waking" | "trending";
export const parseTf = (raw: unknown): Tf => ((TFS as readonly unknown[]).includes(raw) ? (raw as Tf) : DEFAULT_TF);
export const parseTab = (raw: unknown): DscTab => (raw === "trending" ? "trending" : "waking");
/// `?tab=` and `?tf=` name a view in the address; on load a valid one wins over the stored choice.
export function urlPrefs(search: string | null | undefined): { tab: DscTab | null; tf: Tf | null } {
  const q = new URLSearchParams(search ?? "");
  const tab = q.get("tab"), tf = q.get("tf");
  return { tab: tab === "waking" || tab === "trending" ? tab : null, tf: (TFS as readonly unknown[]).includes(tf) ? (tf as Tf) : null };
}
/// The address with one of them changed ("/discover?tab=trending&tf=1h#x"), the other keys and the hash kept. The page
/// writes it with history.replaceState, not through the router: a router navigation, replace included, makes the
/// shell scroll to the top, and the tab or timeframe under the finger would jump away.
export function prefsUrl(loc: { pathname: string; search?: string | null; hash?: string | null }, k: "tab" | "tf" | "view", v: string): string {
  const q = new URLSearchParams(loc.search ?? "");
  q.set(k, v);
  return `${loc.pathname}?${q.toString()}${loc.hash ?? ""}`;
}
/// Storage is reached through a thunk: reading `localStorage` itself throws where site data is blocked.
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };
export function readPref<T>(store: () => Store | null | undefined, key: string, parse: (raw: string | null) => T): T {
  try { return parse(store()?.getItem(key) ?? null); } catch { return parse(null); }
}
export function writePref(store: () => Store | null | undefined, key: string, value: string): void {
  try { store()?.setItem(key, value); } catch { /* blocked storage: the choice lasts for this visit only */ }
}
/// "the last 5 min", "the last minute", "the last hour".
const TF_WORDS: Record<Tf, string> = { "1m": "minute", "5m": "5 min", "30m": "30 min", "1h": "hour" };
export const tfWords = (tf: Tf): string => `the last ${TF_WORDS[tf] ?? TF_WORDS[DEFAULT_TF]}`;
export const TF_TITLE: Record<Tf, string> = { "1m": "Numbers over the last minute", "5m": "Numbers over the last 5 minutes", "30m": "Numbers over the last 30 minutes", "1h": "Numbers over the last hour" };
/// The 1m list only holds coins with `floor` or more buyers in the last 60 s (one or two buyers there is noise), so it
/// can be short or empty, and the page says how many met it.
/// `candidates` is counted before the $1,000 floor and the cap of 50, so it can be above the rows listed: both numbers
/// are said when they differ, and an empty list says the coins were left out, not that there were none. Every other
/// timeframe lists the coins bought in it.
export const LEFT_OUT_WHY = "under a $1,000 market cap";
export function emptyTrending(tf: Tf, floor?: number | null, candidates?: number | null): string {
  const n = whole(candidates), f = whole(floor);
  if (tf === "1m" && f > 1) return n > 0 ? `${plural(n, "coin")} had ${f} or more buyers in the last minute; none is listed (${LEFT_OUT_WHY}).` : `No coin had ${f} or more buyers in the last minute.`;
  if (n > 0) return `${plural(n, "coin")} met the list's buyer count for ${tfWords(tf)}; none is listed (${LEFT_OUT_WHY}).`;
  return `Nothing is being bought in ${tfWords(tf)}.`;
}
/// `listed`: the rows the server sent.
export function floorLine(b: { floor?: number | null; candidates?: number | null } | null | undefined, tf: Tf, listed?: number | null): string | null {
  if (tf !== "1m" || !b || whole(b.floor) <= 1 || !finite(b.candidates) || b.candidates < 0) return null;
  const n = whole(b.candidates), shown = finite(listed) && listed >= 0 && whole(listed) < n ? ` · ${whole(listed) === 0 ? "none" : count(whole(listed))} listed` : "";
  return `${plural(n, "coin")} with ${whole(b.floor)}+ buyers in the last minute${shown}`;
}
/// What the list is ordered by. `byHolding`: the rows carry `tf.holding` (a newer server ranks by it). `sort`: a
/// header column the reader chose; the line then says that order, not the server's rank.
export const SORT_WORDS: Record<"buyers" | "mcap" | "liq", string> = { buyers: "buyers", mcap: "market cap", liq: "liquidity" };
export const trendingSub = (tf: Tf, byHolding = false, sort: "rank" | "buyers" | "mcap" | "liq" = "rank"): string =>
  (sort !== "rank" ? `Coins bought in ${tfWords(tf)}, sorted by ${sort === "buyers" ? "buyers in that time" : SORT_WORDS[sort]}, largest first` : byHolding ? `Coins by wallets that bought in ${tfWords(tf)} and have not sold since` : `Coins by how many wallets bought them in ${tfWords(tf)}`);
/// The Buy button's words: "Buy 0.5 SOL".
export const buyLabel = (sol: number): string => `Buy ${finite(sol) && sol > 0 ? +sol.toFixed(4) : "—"} SOL`;

// ---- a coin row's numbers

export type Tone = "up" | "down" | "flat";
/// A change in percent: "+12.3%" up, "−4%" down, "0%" flat under 0.05; whole from 100% up ("+1,150%"); "—" unknown.
export function chgText(chg: number | null | undefined): { text: string; tone: Tone } {
  if (!finite(chg)) return { text: "—", tone: "flat" };
  const a = Math.abs(chg);
  if (a < 0.05) return { text: "0%", tone: "flat" };
  const s = a >= 100 ? count(Math.round(a)) : a.toFixed(1).replace(/\.0$/, "");
  return chg > 0 ? { text: `+${s}%`, tone: "up" } : { text: `−${s}%`, tone: "down" };
}
/// Txns: the total, and buys / sells under it. The two parts are compact ("2.35K"): each sits on its own short line
/// of a cell about 58 px wide on a phone, where "2,345 / 1,567" ran into the next column.
export function txns(tf: CoinRow["tf"]): { total: string; buys: string; sells: string } {
  const b = whole(tf?.buys), s = whole(tf?.sells);
  return tf ? { total: count(b + s), buys: compact(b), sells: compact(s) } : { total: "—", buys: "—", sells: "—" };
}
/// The Buyers cell: the count of wallets that bought over the timeframe, one figure.
export function buyersCell(t: CoinRow["tf"], tf: Tf): { n: string; title: string } {
  return { n: t ? count(t.buyers) : "—", title: `Wallets that bought $1 or more over ${tf}` };
}
/// Tickers repeat down a list (5-8 a snapshot), so two rows could look the same. A ticker is compared as the server's
/// normSym does: trimmed, lowercase.
export const normSym = (s: unknown): string => (typeof s === "string" ? s.trim().toLowerCase() : "");
/// The tickers more than one row of a list or card carries: those rows show the start of their mint.
export function repeatedSyms(rows: readonly ({ symbol?: string | null } | null | undefined)[] | null | undefined): Set<string> {
  const seen = new Set<string>(), twice = new Set<string>();
  for (const r of rows ?? []) { const k = normSym(r?.symbol); if (!k) continue; if (seen.has(k)) twice.add(k); else seen.add(k); }
  return twice;
}
export const mintPrefix = (mint: string): string => mint.slice(0, 4);
export const MINT_PREFIX_TITLE = "The first 4 characters of this coin's address: another row has the same ticker";
/// The name beside the ticker, only when it says something the ticker does not (ignoring case and a leading "$"): it
/// would repeat the ticker on a third to half of the rows.
export function nameIfDiffers(c: { name?: string | null; symbol?: string | null }): string | null {
  const n = typeof c.name === "string" ? c.name.trim() : "";
  const bare = (x: string) => normSym(x).replace(/^\$/, "");
  return n && bare(n) !== bare(c.symbol ?? "") ? n : null;
}
/// The age slot. A coin whose launch the index did not see has no age: it shows how long ago its first stored trade
/// was, as a lower bound ("seen 40m+"), never "old" (a third of such coins first traded under 2 hours ago).
const shortSpan = (s: number): string => { const v = Math.max(0, Math.floor(s)); return v < 60 ? `${v}s` : v < 3600 ? `${Math.floor(v / 60)}m` : v < 86400 ? `${Math.floor(v / 3600)}h` : `${Math.floor(v / 86400)}d`; };
export function rowAge(c: Pick<CoinRow, "createdAt" | "firstSeenAt">, nowS: number): { text: string; title: string } {
  if (finite(c.createdAt) && c.createdAt > 0) return { text: shortSpan(nowS - c.createdAt), title: "Age" };
  if (finite(c.firstSeenAt) && c.firstSeenAt > 0) return { text: `seen ${shortSpan(nowS - c.firstSeenAt)}+`, title: "Launch not seen; counted from the first trade we stored" };
  return { text: "—", title: "Age unknown: the launch was not seen" };
}
export const GRAD_TITLE = "Graduated: trades on a pool, off the bonding curve";
export const LIQ_TITLE = "Liquidity: the real quote side of the curve or pool, in USD";
/// A market cap of $1M or more over 100 times the liquidity: a note on the figure, in neutral ink.
export const THIN_TEXT = "thin";
export const THIN_TITLE = "This market cap is over 100 times the liquidity: a small part of the supply is in the pool, so small trades move the figure.";
/// A share as it is shown: whole from 10% up, else 1 dp. The amber rule compares this, not the raw share, so a chip
/// never reads "Top 10 50%" in neutral under "Amber at 50% or more" (the server sends 49.6).
export const shownPct = (n: number): number => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);
/// A share of supply: "4%", "0.4%", "12%", "<0.1%".
export function pctText(n: number | null | undefined): string {
  if (!finite(n) || n < 0) return "—";
  if (n === 0) return "0%";
  if (n < 0.1) return "<0.1%";
  const v = shownPct(n);
  return n >= 10 ? `${count(v)}%` : `${v.toFixed(1).replace(/\.0$/, "")}%`;
}

/// The safety chips: measured shares of supply, neutral, amber at or above a stated threshold (named in the title).
/// "…" while the server is still reading them from the chain; a figure that is not known is not shown. A known figure
/// shows whatever the state. The sniper share the server also sends is not drawn (trimmed from the rows, Nov 30).
export const SAFETY_AMBER = { dev: 10, top10: 50 } as const;
export type SafetyChip = { key: keyof typeof SAFETY_AMBER; text: string; amber: boolean; pending: boolean; title: string };
const SAFETY_WORDS = {
  dev: { label: "Dev", title: (p: string) => `The creator's wallet holds ${p} of the supply now. Amber at ${SAFETY_AMBER.dev}% or more.`, wait: "Reading the creator's holding from the chain" },
  top10: { label: "Top 10", title: (p: string) => `The 10 largest holders hold ${p} of the supply, not counting the bonding curve or pool. Amber at ${SAFETY_AMBER.top10}% or more.`, wait: "Reading the largest holders from the chain" },
} as const;
export function safetyChips(s: CoinSafety | null | undefined): SafetyChip[] {
  if (!s || typeof s !== "object") return [];
  const vals = { dev: s.devPct, top10: s.top10Pct };
  const out: SafetyChip[] = [];
  for (const key of ["dev", "top10"] as const) {
    const v = vals[key], w = SAFETY_WORDS[key];
    if (finite(v) && v >= 0) out.push({ key, text: `${w.label} ${pctText(v)}`, amber: shownPct(v) >= SAFETY_AMBER[key], pending: false, title: w.title(pctText(v)) });
    else if (s.state === "pending") out.push({ key, text: `${w.label} …`, amber: false, pending: true, title: w.wait });
  }
  return out;
}

/// A coin row's sparkline: the USD close of each 2-minute step over the last hour (30 points, oldest first) in a w x h
/// box. Steps before the first trade (null) are skipped, so the line starts where the coin's trading does; the scale is
/// the points' own low to high. Green ("up") when the last close is at or above the first, red ("down") otherwise.
export const COIN_SPARK_POINTS = 30;
export type CoinSparkGeom = { d: string; tone: Tone; first: number | null; last: number | null };
export function coinSparkPath(p: unknown, w: number, h: number, pad = 1.5): CoinSparkGeom {
  const src = Array.isArray(p) ? p.slice(-COIN_SPARK_POINTS) : [];
  const off = COIN_SPARK_POINTS - src.length;
  const pts: { i: number; v: number }[] = [];
  src.forEach((v, i) => { if (finite(v) && v > 0) pts.push({ i: i + off, v }); });
  if (!pts.length) return { d: "", tone: "flat", first: null, last: null };
  let lo = Infinity, hi = -Infinity;
  for (const q of pts) { if (q.v < lo) lo = q.v; if (q.v > hi) hi = q.v; }
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const x = (i: number) => r1(pad + (i * (w - 2 * pad)) / (COIN_SPARK_POINTS - 1));
  const y = (v: number) => r1(hi === lo ? h / 2 : h - pad - ((v - lo) / (hi - lo)) * (h - 2 * pad));
  // one point alone is drawn as a short level stroke, so a coin with a single trade still shows a mark
  const d = pts.length === 1
    ? `M${r1(x(pts[0].i) - 2)},${y(pts[0].v)}L${x(pts[0].i)},${y(pts[0].v)}`
    : pts.map((q, k) => `${k ? "L" : "M"}${x(q.i)},${y(q.v)}`).join("");
  const first = pts[0].v, last = pts[pts.length - 1].v;
  return { d, tone: last >= first ? "up" : "down", first, last };
}
export function coinSparkLabel(g: Pick<CoinSparkGeom, "first" | "last">): string {
  if (!finite(g.first) || !finite(g.last)) return "Price over the last hour: no trades";
  return `Price over the last hour: ${chgText((g.last / g.first - 1) * 100).text} from the first trade shown to the last`;
}

// ---- live numbers between reads (SSE "trade")

/// A row on screen can carry `flash` (the market cap moved on a trade: its cell flashes once; `n` restarts the
/// animation), `liveAt` (the on-chain time of the last trade applied, so an older trade arriving late changes nothing)
/// and `liveRecvAt` (when that trade reached this page, ms on this browser's clock: what a read is compared with, see
/// carryLive).
export type Flash = { dir: "up" | "down"; n: number };
export type Live = { flash?: Flash; liveAt?: number; liveRecvAt?: number };
/// `at`: when the SSE trade arrived here (Date.now()).
export type LiveTrade = Pick<Trade, "mint" | "time" | "priceUsd"> & { at?: number };
const r1dp = (n: number) => Math.round(n * 10) / 10;
/// A row after one trade of its coin: the price, the market cap (scaled by new / old price), the change against the
/// timeframe's start price, and the sparkline's last close (the window slides on when the trade is in a later step;
/// the steps passed over keep the last close, as the server fills them). Anything else waits for the next read.
/// Returns the same object when the trade does not apply. `quiet`: no flash (a live price carried over a read).
export function liveMerge<R extends CoinRow & Live>(row: R, t: LiveTrade, quiet = false): R {
  const p = t.priceUsd;
  if (!row || t.mint !== row.mint || !finite(p) || p <= 0 || !finite(t.time)) return row;
  if (finite(row.liveAt) && t.time < row.liveAt) return row;
  const old = row.priceUsd;
  const mcapUsd = finite(old) && old > 0 && finite(row.mcapUsd) ? row.mcapUsd * (p / old) : row.mcapUsd;
  const tf = row.tf && finite(row.tf.p0) && row.tf.p0 > 0 ? { ...row.tf, chg: r1dp((p / row.tf.p0 - 1) * 100) } : row.tf;
  let spark = row.spark;
  if (spark && Array.isArray(spark.p) && spark.p.length && finite(spark.from) && finite(spark.step) && spark.step > 0) {
    const len = spark.p.length, idx = Math.floor((t.time - spark.from) / spark.step);
    if (idx === len - 1) spark = { ...spark, p: [...spark.p.slice(0, -1), p] };
    else if (idx >= len) {
      const k = Math.min(len, idx - len + 1);
      let close: number | null = null;
      for (let i = len - 1; i >= 0 && close === null; i--) { const v = spark.p[i]; if (finite(v)) close = v; }
      const pts = [...spark.p.slice(k), ...Array.from({ length: k - 1 }, () => close), p];
      spark = { ...spark, from: spark.from + (idx - len + 1) * spark.step, p: pts.slice(-len) };
    }
  }
  const dir = finite(old) ? (p > old ? "up" : p < old ? "down" : null) : null;
  const flash = !quiet && dir ? { dir, n: (row.flash?.n ?? 0) + 1 } : row.flash;
  return { ...row, priceUsd: p, mcapUsd, tf, spark, flash, liveAt: t.time, liveRecvAt: finite(t.at) ? t.at : row.liveRecvAt };
}
/// The trades of a batch by mint, oldest first.
export function tradesByMint(ts: readonly LiveTrade[]): Map<string, LiveTrade[]> {
  const by = new Map<string, LiveTrade[]>();
  for (const t of ts) if (t && typeof t.mint === "string") { const l = by.get(t.mint); if (l) l.push(t); else by.set(t.mint, [t]); }
  for (const l of by.values()) l.sort((a, b) => a.time - b.time);
  return by;
}
/// Rows after a batch of trades; the same array when none applied (so nothing renders again).
export function liveRows<R extends CoinRow & Live>(rows: readonly R[], by: Map<string, LiveTrade[]>): R[] {
  let changed = false;
  const out = rows.map((r) => {
    const ts = r ? by.get(r.mint) : undefined;
    if (!ts) return r;
    let n = r;
    for (const t of ts) n = liveMerge(n, t);
    if (n !== r) changed = true;
    return n;
  });
  return changed ? out : (rows as R[]);
}
export function liveFamilies<F extends { coins: (CoinRow & Live)[] }>(rows: readonly F[], by: Map<string, LiveTrade[]>): F[] {
  let changed = false;
  const out = rows.map((f) => {
    if (!Array.isArray(f.coins)) return f;
    const coins = liveRows(f.coins, by);
    if (coins === f.coins) return f;
    changed = true;
    return { ...f, coins };
  });
  return changed ? out : (rows as F[]);
}
/// How long before a read's answer arrived a live trade may have reached the page and still be missing from it: the
/// server caches the answer 5 s (wakeups.mjs WAKE_TTL_MS) and it takes a moment to arrive. Not the answer's `asOf`: that
/// is the server's clock, a trade's time is the chain's (a few seconds behind on a busy slot or a lagging indexer), so
/// comparing the two dropped a live price on most reads of a busy coin.
export const LIVE_CARRY_MS = 7_000;
/// After a read (its answer arrived at `readAt`, ms on this browser's clock): a coin whose last live trade arrived
/// within LIVE_CARRY_MS before that keeps the live price, so a read does not pull the market cap back and forth. The
/// stream gives trades in the order the server applies them, so a trade that arrived earlier is in the answer. A row
/// not carried keeps `liveAt` as a floor, so a trade older than one already applied (late on the stream) does not
/// move the server's newer price back.
export function carryLive<R extends CoinRow & Live>(fresh: readonly R[], shown: readonly (CoinRow & Live)[], readAt: number, windowMs = LIVE_CARRY_MS): R[] {
  const was = new Map<string, CoinRow & Live>();
  for (const r of shown) if (r && finite(r.liveAt)) was.set(r.mint, r);
  if (!was.size) return fresh as R[];
  return fresh.map((r) => {
    const w = r ? was.get(r.mint) : undefined;
    if (!w) return r;
    const recent = finite(w.liveRecvAt) && w.liveRecvAt > readAt - windowMs && finite(w.priceUsd);
    if (!recent) return finite(r.liveAt) ? r : { ...r, liveAt: w.liveAt };
    const n = liveMerge(r, { mint: r.mint, time: w.liveAt as number, priceUsd: w.priceUsd as number, at: w.liveRecvAt }, true);
    return n === r ? r : { ...n, flash: w.flash };
  });
}
export function carryLiveFamilies<F extends { coins: (CoinRow & Live)[] }>(fresh: readonly F[], shown: readonly F[], readAt: number, windowMs = LIVE_CARRY_MS): F[] {
  const all = shown.flatMap((f) => (Array.isArray(f.coins) ? f.coins : []));
  if (!all.some((c) => c && finite(c.liveAt))) return fresh as F[];
  return fresh.map((f) => (Array.isArray(f.coins) ? { ...f, coins: carryLive(f.coins, all, readAt, windowMs) } : f));
}
/// The mints whose trades the page follows: the coin rows on screen (a folded card shows none).
export function screenMints(fams: readonly { coins?: { mint: string }[]; state?: string; ratio?: number | null; fold?: boolean }[] | null, trend: readonly { mint: string }[] | null, opened?: ReadonlySet<string>): Set<string> {
  const s = new Set<string>();
  for (const f of fams ?? []) {
    const folded = isFolded(f, !!(opened && "parent" in f && opened.has((f as { parent: { mint: string } }).parent.mint)));
    if (!folded) for (const c of Array.isArray(f.coins) ? f.coins : []) if (c && typeof c.mint === "string") s.add(c.mint);
  }
  for (const r of trend ?? []) if (r && typeof r.mint === "string") s.add(r.mint);
  return s;
}

// ---- the family card: chart markers, the post as a block, the folded line

/// Where the wake-up's start and the post's time fall on the family chart (sparkGeom's x, as a percent of its width):
/// null outside the 2 h it shows. A time in the bucket after the last complete one sits on the last point.
export function chartMarks(f: { sparkFrom?: number | null; startedAt: number | null; post?: { at: number | null } | null }, bucketS: number, w = 240, pad = 2): { start: number | null; post: number | null } {
  const at = (t: number | null | undefined): number | null => {
    if (!finite(f.sparkFrom) || !finite(t) || !(bucketS > 0)) return null;
    const i = (t - f.sparkFrom) / bucketS;
    if (i < 0 || i >= SPARK_POINTS + 1) return null;
    const x = pad + (Math.min(i, SPARK_POINTS - 1) * (w - 2 * pad)) / (SPARK_POINTS - 1);
    return Math.round((x / w) * 1000) / 10;
  };
  return { start: at(f.startedAt), post: at(f.post?.at) };
}
export const startMarkTitle = (startedAt: number, nowS: number): string => `Buying jumped here: the wake-up started ${minAgo(startedAt, nowS)}`;
export const postMarkTitle = (at: number, nowS: number): string => `The linked post was posted here, ${minAgo(at, nowS)}`;
/// The family chart in words: the sparkline's sentence, then the two markers when they are shown.
/// A phone has no hover for the marks' titles: one line under the chart names each mark that is drawn.
export function markLegend(m: { start: number | null; post: number | null }): { kind: "start" | "post"; text: string }[] {
  const out: { kind: "start" | "post"; text: string }[] = [];
  if (m.start !== null) out.push({ kind: "start", text: "buying jumped" });
  if (m.post !== null) out.push({ kind: "post", text: "linked post" });
  return out;
}
export function familyChartLabel(f: Pick<WakeFamily, "spark" | "baseline" | "startedAt" | "post" | "sparkEx"> & { sparkFrom?: number }, bucketS: number, nowS: number): string {
  const m = chartMarks(f, bucketS);
  return [sparkLabel(f), m.start !== null ? startMarkTitle(f.startedAt, nowS) : "", m.post !== null && f.post && finite(f.post.at) ? postMarkTitle(f.post.at, nowS) : ""].filter(Boolean).join(". ");
}

/// A span of time: "6 min", "1 h 23 min", "5 h", "3 days".
export function durText(s: number): string {
  const m = Math.round(Math.abs(s) / 60);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 48) return h < 3 && r > 0 ? `${h} h ${r} min` : `${h} h`;
  return `${Math.floor(h / 24)} days`;
}
/// When the post was posted, against the start of the buying: "Posted 6 min before buying jumped", "... after ...",
/// "Posted as buying jumped" within a minute; without a lead "Posted 3 h ago"; "" when its time is unknown. Only the
/// order in time: a post is what coincided, never the cause.
/// A post made more than OLD_POST_S before the start did not coincide with it: "Posted 914 days before buying jumped"
/// read as the reason. It is named as an older post with its date ("Older post, posted May 2024"; the gap up to a
/// day), and how many coins launched around this wake-up link it when the server counts them.
export const OLD_POST_S = 6 * 3600;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/// "Nov 12" within about ten months of now, "May 2024" before that (UTC: a date, not a moment).
export function postDate(at: number, nowS: number): string {
  const d = new Date(at * 1000);
  return nowS - at < 300 * 86400 ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}` : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function postLead(p: Pick<WakePost, "at" | "lead" | "newCoins">, startedAt: number | null | undefined, nowS: number): string {
  const lead = p.lead !== undefined ? p.lead : finite(p.at) && finite(startedAt) ? startedAt - p.at : null;
  if (finite(lead) && lead > OLD_POST_S) {
    const at = finite(p.at) ? p.at : finite(startedAt) ? startedAt - lead : null;
    const posted = lead > 86400 && at !== null ? `posted ${postDate(at, nowS)}` : `posted ${durText(lead)} before buying jumped`;
    return `Older post, ${posted}${whole(p.newCoins) > 0 ? ` · linked by ${plural(whole(p.newCoins), "new coin")}` : ""}`;
  }
  if (finite(lead)) return Math.abs(lead) < 60 ? "Posted as buying jumped" : `Posted ${durText(lead)} ${lead > 0 ? "before" : "after"} buying jumped`;
  return finite(p.at) ? `Posted ${minAgo(p.at, nowS)}` : "";
}
/// The post's words as a block: the known text with its paragraphs (blank runs cut to one empty line), plain text.
export const postBody = (p: Pick<WakePost, "state" | "text">): string =>
  (p.state === "ok" && typeof p.text === "string" ? p.text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "");
export type PostBlock = { href: string | null; handle: string | null; lead: string; text: string; linked: string };
export function postBlock(p: WakePost, startedAt: number | null | undefined, nowS: number): PostBlock {
  const h = postHandle(p);
  return { href: safePostUrl(p.id), handle: h ? `@${h}` : null, lead: postLead(p, startedAt, nowS), text: postBody(p), linked: `Linked by ${plural(whole(p.coins), "coin")}` };
}
/// A cooling card folded to one line, the current numbers first: "$SYM · cooling · 1.8x now · 22 buyers / 5 min ·
/// started 34 min ago · peak 6.3x". The line is cut with an ellipsis on a phone, and the cut then takes the peak, not
/// what the family is doing now.
export function coolingLine(f: Pick<WakeFamily, "parent" | "startedAt" | "peakRatio"> & { ratio?: number | null; buyers5m?: number | null }, nowS: number): string {
  const p = f.parent, name = p.symbol ? `$${p.symbol}` : p.name || short(p.mint);
  const now = finite(f.ratio) && f.ratio > 0 ? `${ratioX(f.ratio)} now` : "";
  const buyers = !finite(f.buyers5m) ? "" : whole(f.buyers5m) > 0 ? `${plural(whole(f.buyers5m), "buyer")} / 5 min` : "no buying in 5 min";
  return [name, "cooling", now, buyers, `started ${minAgo(f.startedAt, nowS)}`, finite(f.peakRatio) && f.peakRatio > 0 ? `peak ${ratioX(f.peakRatio)}` : ""].filter(Boolean).join(" · ");
}

// ---- the Trending tab

/// A trending row on screen (`left`: the server stopped listing it while the list was in use; dimmed, gone once idle).
/// `rank`: its place in the server's order (1-based), whatever column the reader sorted by; `under`: the mint of the
/// row it is folded under (a copy: same ticker, same parent).
export type TrendShown = TrendRow & Live & { left?: boolean; rank?: number; under?: string };
/// The header's sort: "rank" is the server's order; the others sort the rows received, largest first.
export type TrendSort = "rank" | "buyers" | "mcap" | "liq";
const sortVal = (r: TrendShown, k: TrendSort): number | null => {
  const v = k === "buyers" ? r.tf?.buyers : k === "mcap" ? r.mcapUsd : k === "liq" ? r.liqUsd : null;
  return finite(v) ? v : null;
};
/// Rows in the chosen order: a column sorts largest first with unknown values last, ties (and "rank") by the server's
/// rank. A new array; the rows themselves are not changed.
export function sortTrend<R extends TrendShown>(rows: readonly R[], sort: TrendSort): R[] {
  const rk = (r: R) => (finite(r.rank) ? r.rank : Infinity);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => {
    if (sort !== "rank") {
      const x = sortVal(a.r, sort), y = sortVal(b.r, sort);
      if (x !== y) return x === null ? 1 : y === null ? -1 : y - x;
    }
    const d = rk(a.r) - rk(b.r);
    return d || a.i - b.i;
  }).map((x) => x.r);
}
/// Same ticker under the same parent: the first row in the order stays, the copies are marked `under` it and shown
/// behind a "+2 same ticker" chip. Same ticker under another parent is another story and keeps its row, and so does
/// a row without a parent: two roots priced in SOL share no parent, only a ticker (no group key). `keep`: mints
/// never folded away whatever their group (a row whose Buy shows a block reason must stay in sight). A group is
/// left unfolded when a copy's market cap is FOLD_MCAP_X or more above the shown row's (or the shown row's is not
/// known): the large one must not sit hidden behind a small one.
export const FOLD_MCAP_X = 10;
export const groupKey = (r: { symbol?: string | null; parent?: { mint?: unknown } | null }): string | null => { const k = normSym(r.symbol); return k && r.parent && typeof r.parent.mint === "string" && r.parent.mint ? `${k}|${r.parent.mint}` : null; };
export function foldTickers<R extends TrendShown>(rows: readonly R[], keep?: ReadonlySet<string> | null): R[] {
  const groups = new Map<string, R[]>();
  for (const r of rows) { const k = groupKey(r); if (!k) continue; const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]); }
  const under = new Map<string, string>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const lead = g[0], lm = lead.mcapUsd;
    if (g.slice(1).some((c) => finite(c.mcapUsd) && c.mcapUsd > 0 && (!finite(lm) || lm <= 0 || c.mcapUsd >= FOLD_MCAP_X * lm))) continue;
    for (const c of g.slice(1)) if (!keep?.has(c.mint)) under.set(c.mint, lead.mint);
  }
  return rows.map((r) => { const u = under.get(r.mint); if (u === r.under) return r; const n = { ...r }; if (u) n.under = u; else delete n.under; return n; });
}
/// The rows after a read, held like the families (familyRows): idle, the chosen order (`sort`) with the copies folded
/// again; in use, the rows on screen keep their places and their fold with fresh numbers, a new coin goes last (as
/// its own row) and one that left stays, marked. `keep`: see foldTickers.
export function trendRows(fresh: { rows?: unknown } | null | undefined, shown: readonly TrendShown[], hold = false, sort: TrendSort = "rank", keep?: ReadonlySet<string> | null): TrendShown[] {
  const by = new Map<string, TrendShown>();
  for (const r of fresh && Array.isArray(fresh.rows) ? (fresh.rows as TrendRow[]) : []) if (r && typeof r.mint === "string" && !by.has(r.mint)) by.set(r.mint, { ...r, rank: by.size + 1 });
  if (!hold) return foldTickers(sortTrend([...by.values()], sort), keep);
  const kept = new Set<string>(), rows: TrendShown[] = [];
  for (const r of shown) {
    if (kept.has(r.mint)) continue;
    kept.add(r.mint);
    const f = by.get(r.mint);
    rows.push(f ? (r.under ? { ...f, under: r.under } : f) : r.left ? r : { ...r, left: true });
  }
  for (const [m, r] of by) if (!kept.has(m)) rows.push(r);
  return rows;
}
/// The list as drawn: each row, a leader with its group (how many copies are folded under it, the largest copy's
/// market cap when it is above the leader's, whether the reader opened it), and an opened group's copies in place
/// after their leader. `expanded` holds group keys (ticker + parent), so an open group stays open over the reads.
export type TrendGroup = { key: string; n: number; largest: number | null; open: boolean };
export type TrendItem<R> = { row: R; group: TrendGroup | null; copy: boolean };
export function trendItems<R extends TrendShown>(rows: readonly R[], expanded: ReadonlySet<string>): TrendItem<R>[] {
  const mints = new Set(rows.map((r) => r.mint)), kids = new Map<string, R[]>();
  const folded = (r: R): string | null => (r.under && r.under !== r.mint && mints.has(r.under) ? r.under : null);
  for (const r of rows) { const u = folded(r); if (!u) continue; const k = kids.get(u); if (k) k.push(r); else kids.set(u, [r]); }
  const out: TrendItem<R>[] = [];
  for (const r of rows) {
    if (folded(r)) continue;
    const ks = kids.get(r.mint), key = groupKey(r);
    if (!ks || !key) { out.push({ row: r, group: null, copy: false }); continue; }
    const big = Math.max(0, ...ks.map((c) => (finite(c.mcapUsd) ? c.mcapUsd : 0)));
    const open = expanded.has(key);
    out.push({ row: r, group: { key, n: ks.length, largest: big > 0 && finite(r.mcapUsd) && big > r.mcapUsd ? big : null, open }, copy: false });
    if (open) for (const c of ks) out.push({ row: c, group: null, copy: true });
  }
  return out;
}
export const groupChip = (g: TrendGroup): string => (g.open ? `Hide ${count(g.n)} same ticker` : `+${count(g.n)} same ticker${g.largest !== null ? ` · largest ${usd(g.largest)}` : ""}`);
export const GROUP_TITLE = "Other coins with this ticker under the same parent, folded under the first of them in this order";
/// The small tags of a trending row: "under $FIONA" (its parent) and the family's state when it is on Discover.
export const parentTag = (r: Pick<TrendRow, "parent">): string | null => (r.parent && typeof r.parent.mint === "string" ? `under ${r.parent.symbol ? `$${r.parent.symbol}` : short(r.parent.mint)}` : null);
/// What a coin row is priced in (its pair: the parent its pool is quoted in), for the row's small chip: `tick` "$ZEC"
/// (the short mint when the parent has no symbol), `text` "in $ZEC", `title` what that means. Nothing for a row with no
/// parent, or a parent that is SOL or a dollar stablecoin (lib/priced-in.ts plainQuote: its price says nothing).
export type PairView = { mint: string; tick: string; image: string | null; text: string; title: string };
export function pairView(r: { parent?: { mint?: unknown; symbol?: string | null; image?: string | null } | null } | null | undefined): PairView | null {
  const p = r?.parent;
  if (!p || typeof p.mint !== "string" || !p.mint || plainQuote(p.mint)) return null;
  const tick = p.symbol ? `$${p.symbol}` : short(p.mint);
  return { mint: p.mint, tick, image: typeof p.image === "string" && p.image ? p.image : null, text: `in ${tick}`, title: `Priced in ${tick}: its price and market cap move with ${tick}` };
}
/// PAIR_MIX_MAX pairs are named in a card's mix; the coins of the others are counted as "+N more".
const PAIR_MIX_MAX = 3;
/// The pairs of a card's coin rows, for its head: "all priced in $ZEC" when every row has the same pair, else the
/// counts, largest first, the coins priced in SOL last ("2 in $ZEC · 1 in $WBTC · 3 in SOL"; past three pairs the rest
/// as "+N more", N coins). Nothing for fewer than two rows, or when no row has a pair (all in SOL: nothing to tell apart).
export function pairMix(rows: readonly { parent?: { mint?: unknown; symbol?: string | null; image?: string | null } | null }[]): string | null {
  if (rows.length < 2) return null;
  const groups = new Map<string, { tick: string; n: number }>();
  let sol = 0;
  for (const r of rows) {
    const p = pairView(r);
    if (!p) { sol++; continue; }
    const g = groups.get(p.mint);
    if (g) g.n++; else groups.set(p.mint, { tick: p.tick, n: 1 });
  }
  if (!groups.size) return null;
  const gs = [...groups.values()];
  if (gs.length === 1 && !sol) return `all priced in ${gs[0].tick}`;
  // a stable sort: pairs of the same count keep the order of their first row
  gs.sort((a, b) => b.n - a.n);
  const parts = gs.slice(0, PAIR_MIX_MAX).map((g) => `${count(g.n)} in ${g.tick}`);
  const rest = gs.slice(PAIR_MIX_MAX).reduce((s, g) => s + g.n, 0);
  if (rest > 0) parts.push(`+${count(rest)} more`);
  if (sol > 0) parts.push(`${count(sol)} in SOL`);
  return parts.join(" · ");
}
export const familyPill = (r: Pick<TrendRow, "family">): string | null => (r.family === "live" ? "waking up" : r.family === "cooling" ? "cooling" : null);

// ---- stories (GET /api/stories): the page's one view, grouped by the post or the family behind the buying

/// A coin row of the page (`left`: the server stopped listing it here while the page was in use; dimmed, gone once idle.
/// `moved`, on a `left` row or card: the read still lists the coin, or every coin of the card, somewhere else).
export type StoryShown = StoryRow & Live & { left?: boolean; moved?: boolean; reason?: DustReason };
export type StoryCardShown = Omit<StoryCard, "coins"> & { coins: StoryShown[]; left?: boolean; moved?: boolean };
/// What the page holds between reads. `hiddenDust`: every dust coin the server counted (`dust` lists at most 30).
/// `hiddenRows`: coins bought over the timeframe that the server never grouped (past its cap; a newer server).
/// `tagging`: the server tags narratives (`tagging.on`); `paused`: the tagger is paused (TagPause), else null.
/// `kindNews` (a server with KIND_NEWS=on; absent otherwise): "News" comes from a headline's `line.news` alone (entryKind).
export type StoriesView = { cards: StoryCardShown[]; loose: StoryShown[]; dust: StoryShown[]; hiddenDust: number; hiddenRows: number; tagging: boolean; paused: TagPause | null; kindNews?: boolean };
export type TagPause = { reason: string | null; since: number | null };

/// The copies folded under a row (same ticker and image; the row shown has the most liquidity). A broken entry is dropped.
export const copiesOf = (r: { copies?: unknown } | null | undefined): StoryCopy[] =>
  (r && Array.isArray(r.copies) ? (r.copies as StoryCopy[]).filter((c) => c && typeof c.mint === "string") : []);
/// The copies that count in a row's sums: a dust copy (`dust`, the server's fold of a dust coin into a card) is shown
/// only, never counted in buyers, coins or new coins (its bot-dust buyers stay out of every figure, as on the server).
const countedCopies = (r: { copies?: unknown } | null | undefined): StoryCopy[] => copiesOf(r).filter((c) => !c.dust);
/// A card's two numbers from the rows it shows: buyers in 5 min and coins, each counting a row and its copies. A row
/// the server stopped listing (kept dimmed while the page is in use) is not counted.
export function cardTotals(coins: readonly (Pick<StoryShown, "buyers5m" | "left"> & { copies?: unknown })[]): { buyers5m: number; coinsN: number } {
  let buyers5m = 0, coinsN = 0;
  for (const c of coins) {
    if (!c || c.left) continue;
    buyers5m += whole(c.buyers5m); coinsN += 1;
    for (const k of countedCopies(c)) { buyers5m += whole(k.buyers5m); coinsN += 1; }
  }
  return { buyers5m, coinsN };
}
/// The view as the list draws it: a card's two numbers count the rows it still shows (a held card keeps its last
/// numbers), in the order received. `dustN`: "N hidden as bot dust", the server's count of every dust coin.
export type StoriesShown = { cards: StoryCardShown[]; loose: StoryShown[]; dust: StoryShown[]; dustN: number; total: number };
export function shownStories(v: StoriesView): StoriesShown {
  const cards = v.cards.map((c) => (c.left ? c : { ...c, ...cardTotals(c.coins) }));
  return { cards, loose: v.loose, dust: v.dust, dustN: Math.max(whole(v.hiddenDust), v.dust.length), total: cards.length + v.loose.length };
}

// ---- narrative tags (a server with NARRATIVES=on): stories named by a language model from each coin's public text.
// Context only: a title says what the coins are about, never what they will do.

/// Model-written text made plain: control, zero-width and direction-override characters dropped, blank runs cut to one space.
function plainText(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
}
/// A theme as a key: trimmed, lower case; null for anything that is not a short piece of text.
const themeKey = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const t = plainText(raw).toLowerCase();
  return t && t.length <= 40 ? t : null;
};
/// A theme as words: "ai" reads "AI", anything else takes a capital first letter ("Market crash", "Tech & products").
const THEME_WORDS: Record<string, string> = { ai: "AI" };
export function themeLabel(theme: unknown): string {
  const t = themeKey(theme);
  return t ? THEME_WORDS[t] ?? t[0].toUpperCase() + t.slice(1) : "";
}
/// A story's title as shown: made plain, cut to TITLE_MAX characters, and title-cased ("trump tariff panic" reads
/// "Trump Tariff Panic"). A word that already has a capital is left as written ("AI", "iPhone"), and the short joining
/// words stay small after the first. "Untitled story" when nothing is left. The page renders it as a text node.
export const TITLE_MAX = 60;
const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "vs", "with"]);
export function narrativeTitle(raw: unknown): string {
  const t = typeof raw === "string" ? plainText(raw) : "";
  if (!t) return "Untitled story";
  const cut = t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t;
  return cut.split(" ").map((w, i) => (w !== w.toLowerCase() || (i > 0 && SMALL_WORDS.has(w)) ? w : w.replace(/\p{Ll}/u, (ch) => ch.toUpperCase()))).join(" ");
}
/// A usable narrative of a row or card: a number id and a title; null otherwise.
export function narrativeOf(x: { narrative?: unknown } | null | undefined): NarrativeRef | null {
  const n = x && typeof x === "object" ? (x.narrative as Partial<NarrativeRef> | null | undefined) : null;
  if (!n || typeof n !== "object" || !finite(n.id) || typeof n.title !== "string") return null;
  const ref: NarrativeRef = { id: n.id, title: n.title, theme: typeof n.theme === "string" ? n.theme : "" };
  // its kind and about (a newer server) only when known, so a narrative without one reads exactly as before
  if (typeof n.kind === "string" && Object.prototype.hasOwnProperty.call(KIND_WORDS, n.kind)) {
    ref.kind = n.kind;
    const about = typeof n.about === "string" ? plainText(n.about).slice(0, KIND_ABOUT_MAX) : "";
    ref.about = about || null;
  }
  return ref;
}
// ---- the kind of a story (a newer server, NARRATIVE_KIND): what it is about, as a model read the coins' own words.
// The owner asked "news or meme": a news event reads "News", a meme character or an animal "Meme", and the other kinds
// their plain word; "other" and an unknown kind show nothing. One small chip and "about Elon Musk", no colour meaning.
export const KIND_WORDS: Record<NarrativeKind, string> = {
  person: "Person", meme_character: "Meme", news_event: "News", product_company: "Product", crypto_internal: "Crypto", animal: "Meme", other: "",
};
export const KIND_ABOUT_MAX = 40;
export const KIND_NOTE = "What this story is about, as a model read its coins' own words; it can be wrong";
/// A kind as the page draws it: `text` "Meme", `about` "Elon Musk" (null when none), `title` the hover note; null for
/// "other", an unknown or missing kind.
export type KindView = { text: string; about: string | null; title: string };
export function kindView(kind: unknown, about?: unknown): KindView | null {
  const text = typeof kind === "string" && Object.prototype.hasOwnProperty.call(KIND_WORDS, kind) ? KIND_WORDS[kind as NarrativeKind] : "";
  if (!text) return null;
  const a = typeof about === "string" ? plainText(about).slice(0, KIND_ABOUT_MAX) : "";
  return { text, about: a || null, title: a ? `About ${a}. ${KIND_NOTE}` : KIND_NOTE };
}
const kindOfValue = (k: StoryKind | null | undefined): KindView | null => (k && typeof k === "object" ? kindView(k.value, k.about) : null);
/// "News" from the post (a server with KIND_NEWS=on, StoriesView.kindNews): the hover note of that chip.
export const NEWS_KIND_NOTE = "The post this line was written from reports news, as a model read it; it can be wrong";
/// Whether an entry's headline is News (KIND_NEWS=on: the server sets `line.news` on a post line of kind "event" under a
/// day old). A story: its card's line. A coin alone: its card's line when that is the line its header shows (not another
/// coin's own line, soloLine), else its loose row's `head.line`.
export function headlineNews(card: Pick<StoryCard, "line"> | null | undefined, row?: (Pick<StoryRow, "head"> & { mint?: string }) | null): boolean {
  const l = card?.line;
  if (!row) return l?.news === true;
  const of = l?.of && typeof l.of === "object" ? l.of.mint : null;
  if (l && (!of || !row.mint || of === row.mint)) return l.news === true;
  return row.head?.line?.news === true;
}
/// The kind of an entry: a card's `storyKind` (the server picks it: the card's narrative, else its runner's, else its
/// most-bought coin's that has one), else the card's own narrative's; a coin alone: its `head.storyKind`, else its own
/// narrative's (a coin placed by name has none of its own).
/// `kindNews` (the server's KIND_NEWS=on, StoriesView.kindNews): "News" comes from the headline alone (headlineNews),
/// with the subject kind's "about X" when there is one; a narrative kind "news_event" without it draws nothing. Off:
/// as before.
export function entryKind(card: Pick<StoryCard, "storyKind" | "narrative" | "line"> | null | undefined, row?: (Pick<StoryRow, "head" | "narrative" | "byName"> & { mint?: string }) | null, kindNews = false): KindView | null {
  const k = subjectKind(card, row);
  if (!kindNews) return k;
  if (headlineNews(card, row)) return { text: KIND_WORDS.news_event, about: k?.about ?? null, title: k?.about ? `About ${k.about}. ${NEWS_KIND_NOTE}` : NEWS_KIND_NOTE };
  return k && k.text === KIND_WORDS.news_event ? null : k;
}
function subjectKind(card: Pick<StoryCard, "storyKind" | "narrative"> | null | undefined, row?: Pick<StoryRow, "head" | "narrative" | "byName"> | null): KindView | null {
  const n = card ? narrativeOf(card) : null;
  const k = kindOfValue(card?.storyKind) ?? (n ? kindView(n.kind, n.about) : null);
  if (k || !row) return k;
  const own = row.byName ? null : narrativeOf(row);
  return kindOfValue(row.head?.storyKind) ?? (own ? kindView(own.kind, own.about) : null);
}
/// The "about" words beside a header's subject, only when the subject does not already say them ("Elon Musk: ..."
/// needs no "about Elon Musk").
export const aboutBeside = (k: KindView | null, subject: string | null | undefined): string | null => {
  if (!k?.about) return null;
  const a = k.about.toLowerCase(), s = String(subject ?? "").toLowerCase();
  return s && (s.includes(a) || a.includes(s)) ? null : k.about;
};
/// Whether the page shows anything of the narratives: the server tags them and at least one narrative card is listed.
/// Without that the page is the one without tagging: no narrative title on a header, no model note.
export const narrativesOn = (v: Pick<StoriesView, "tagging" | "cards"> | null | undefined): boolean => !!v && v.tagging === true && v.cards.some((c) => c.kind === "narrative");
/// A narrative card's head: the title, its theme as words ("" when unknown), the second number (`newCoins`: coins of
/// the story created in the last 60 min, as the server counted them over every tagged coin) and, when the card has a
/// post, one quiet line "@handle · 6 min ago" with the post's address rebuilt from its id (null for a bad id).
export type NarrativeHead = { title: string; theme: string; newCoins: number; post: { text: string; href: string | null } | null };
export function narrativeHead(c: Pick<StoryCard, "narrative" | "post">, nowS: number): NarrativeHead {
  const n = c.narrative;
  let post: NarrativeHead["post"] = null;
  if (c.post && typeof c.post === "object") {
    const h = postHandle({ state: "ok" as const, handle: c.post.handle });
    post = { text: [h ? `@${h}` : "Linked post", relTime(c.post.at, nowS)].filter(Boolean).join(" · "), href: safePostUrl(c.post.id) };
  }
  return { title: narrativeTitle(n?.title), theme: themeLabel(n?.theme), newCoins: whole(n?.newCoins1h), post };
}
/// Added to the page's note while narratives are shown.
export const MODEL_NOTE = "Stories are grouped by a language model reading each coin's public text. It can be wrong.";
/// How long ago, for a post that can be minutes or years old: "just now", "6 min ago", "5 h ago", "3 d ago", then the
/// date ("Nov 12", "May 2024"). "" when the time is not known (a post id from before X's timed ids).
export function relTime(at: number | null | undefined, nowS: number): string {
  if (!finite(at)) return "";
  const m = Math.floor(Math.max(0, nowS - at) / 60);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d} d ago` : postDate(at, nowS);
}
const famLabel = (f: { symbol?: string | null; mint: string }): string => (f.symbol ? `$${f.symbol}` : short(f.mint));
/// A card's head. Post card: who "@handle", when "6 min ago", `tail` "$SYM family waking" when a waking family chose
/// the same post, `text` the post's words on one line ("" for a media-only post) and `href` the post on x.com (rebuilt
/// from the id). Family card: who "$SYM family", when "waking up · 12 min" (since its start). `line` is the whole first
/// line. Only who posted, when, and what is waking: a post is what the coins link, never the reason.
export type StoryHead = { kind: "post" | "family"; who: string; when: string; tail: string | null; line: string; text: string; href: string | null };
export function storyHead(c: Pick<StoryCard, "kind" | "post" | "family">, nowS: number): StoryHead {
  const f = c.family && typeof c.family.mint === "string" ? c.family : null;
  if (c.post) {
    const p = { state: "ok" as const, handle: c.post.handle, text: c.post.text };
    const h = postHandle(p);
    const who = h ? `@${h}` : "Linked post", when = relTime(c.post.at, nowS), tail = f ? `${famLabel(f)} family waking` : null;
    return { kind: "post", who, when, tail, line: [who, when, tail].filter(Boolean).join(" · "), text: postText(p), href: safePostUrl(c.post.id) };
  }
  const who = f ? `${famLabel(f)} family` : "Family";
  const when = f && finite(f.startedAt) ? `waking up · ${durText(nowS - f.startedAt)}` : "waking up";
  return { kind: "family", who, when, tail: null, line: `${who} · ${when}`, text: "", href: null };
}
/// "×3 copies" on a row with two others folded under it: three coins that look the same, none named as the first.
export const copiesMark = (r: { copies?: unknown } | null | undefined): string | null => { const n = copiesOf(r).length; return n > 0 ? `×${count(n + 1)} copies` : null; };
export const COPIES_TITLE = "Coins with the same ticker and image, folded into one row. The row shown is the one with the most liquidity; nothing here says which came first.";
/// A folded copy as one line under its row: when it launched (or was first seen trading), its liquidity, its buyers.
/// `tf`: the page's timeframe; the copy's buyers over it when the server sends them ("9 buyers in the last hour"),
/// else its 5-minute buyers, said as such.
export function copyFacts(c: StoryCopy, nowS: number, tf?: Tf): string {
  const seen = finite(c.createdAt) && c.createdAt > 0 ? `launched ${relTime(c.createdAt, nowS)}` : finite(c.firstSeenAt) && c.firstSeenAt > 0 ? `first seen ${relTime(c.firstSeenAt, nowS)}` : "";
  const buyers = tf && finite(c.buyers) ? `${plural(whole(c.buyers), "buyer")} in ${tfWords(tf)}` : `${plural(whole(c.buyers5m), "buyer")} in 5 min`;
  const dust = c.dust === "paper" || c.dust === "tiny" ? DUST_CHIP[c.dust].text.toLowerCase() : "";
  return [seen, finite(c.liqUsd) ? `${usd(c.liqUsd)} liquidity` : "", buyers, dust].filter(Boolean).join(" · ");
}
/// The words around the lists.
export const STORIES_SUB = "What is being bought now, grouped by the post or family behind it";
export const dustLine = (n: number): string => `${count(whole(n))} hidden as bot dust`;
export const DUST_NOTE = "Left out of the list above: a market cap over 100 times the liquidity, or under $5 bought per buyer.";
export const DUST_CHIP: Record<DustReason, { text: string; title: string }> = {
  paper: { text: "Paper cap", title: "Market cap over 100 times the liquidity" },
  tiny: { text: "Tiny buys", title: "Under $5 of volume per buyer over the chosen timeframe" },
};
export const dustChip = (reason: unknown): { text: string; title: string } | null => (reason === "paper" || reason === "tiny" ? DUST_CHIP[reason] : null);

/// The rows of a read: a broken or repeated one dropped (a coin shows once).
const cleanRows = (rows: unknown, seen: Set<string>): StoryShown[] => {
  const out: StoryShown[] = [];
  for (const r of Array.isArray(rows) ? (rows as StoryShown[]) : []) if (r && typeof r.mint === "string" && !seen.has(r.mint)) { seen.add(r.mint); out.push(r); }
  return out;
};
/// Held rows: the ones on screen keep their places with the fresh numbers, a new one goes last, and one the server
/// dropped stays, marked `left`.
function holdRows(fresh: StoryShown[], shown: readonly StoryShown[]): StoryShown[] {
  const by = new Map(fresh.map((r) => [r.mint, r] as const)), kept = new Set<string>(), out: StoryShown[] = [];
  for (const r of shown) {
    if (kept.has(r.mint)) continue;
    kept.add(r.mint);
    const f = by.get(r.mint);
    out.push(f ?? (r.left ? r : { ...r, left: true }));
  }
  for (const [m, r] of by) if (!kept.has(m)) out.push(r);
  return out;
}
/// A held `left` row says whether its coin is still listed somewhere in the read (`listed`): `moved` then, and plain
/// `left` again when the coin later drops out altogether. Checked on every read.
const markMoved = (rows: StoryShown[], listed: ReadonlySet<string>): StoryShown[] =>
  rows.map((r) => (r.left && (r.moved === true) !== listed.has(r.mint) ? { ...r, moved: listed.has(r.mint) } : r));
/// A card's identity over reads: its story id when the server keeps one (STORY_LINKS=on), else its kind and key.
export const cardKey = (c: Pick<StoryCard, "kind" | "key"> & { sid?: unknown }): string => (typeof c.sid === "string" && /^s:\d{1,12}$/.test(c.sid) ? c.sid : `${c.kind}:${c.key}`);
/// STORY_CARDS (a newer server): a story index join as a plain fact, by its rule ("same post", "quotes that post", ...).
export const STORY_RULE: Record<string, string> = {
  post: "same post", quote: "quotes that post", url: "same link", mint: "same mint", ticker: "names the same ticker",
  logo_url: "same logo", logo_hash: "same logo", logo_start: "same logo", start: "first coin of this story",
};
/// The fact of a join's rule ("same post"; `cap`: "Same post"); "same story" for a rule this page does not know.
export function storyRuleText(rule: unknown, cap = false): string {
  const t = typeof rule === "string" && Object.prototype.hasOwnProperty.call(STORY_RULE, rule) ? STORY_RULE[rule] : "same story";
  return cap ? t[0].toUpperCase() + t.slice(1) : t;
}
/// One plain sentence saying why a coin is in its story (StoryRow.why), for its row's hover text; "" without one.
export function whyText(why: StoryWhy | null | undefined): string {
  if (!why || typeof why !== "object") return "";
  // STORY_CARDS: a coin moved onto a Trending card keeps its own why; the story join's rule goes beside it
  if (why.how !== "story" && typeof why.story === "string") { const own = whyText({ how: why.how, ref: why.ref }); return [own, storyRuleText(why.story, true)].filter(Boolean).join(" · "); }
  const ref = typeof why.ref === "string" ? plainText(why.ref).slice(0, 60) : "";
  const tick = ref ? `$${ref.replace(/^\$+/, "")}` : "";
  switch (why.how) {
    case "post": return "Links the same post as this story";
    case "family": return tick ? `Launched under ${tick}, a family waking up now` : "Launched under a family waking up now";
    case "narrative": case "subject": return ref ? `Tagged with the same narrative: ${ref}` : "Tagged with the same narrative";
    case "entity": return ref ? `Names ${ref}` : "Names the same thing as this story";
    case "parody": return ref ? `Ticker re-expanded from ${ref}` : "Ticker re-expanded as a joke name";
    case "burst": return ref ? `Named for ${ref}, launched in the same burst` : "Launched in the same burst of one word";
    case "twin": return "Same name and ticker as another coin on this card";
    case "child": return tick ? `Priced in ${tick}, launched during this story` : "Launched during this story";
    case "name": return "Placed by name, not read yet";
    case "held": return ref ? `Placed earlier: ${ref}` : "Placed earlier";
    case "story": return storyRuleText(why.ref, true);
    default: return "";
  }
}
/// A row's hover text: why it is in its story (whyText) and, when the server sends them (WAVE_CARDS=on), its own topic
/// tags ("Tags: hanukkah, jewish"); "" when there is neither.
export function rowTitle(r: { why?: StoryWhy | null; topics?: unknown }): string {
  const why = whyText(r?.why);
  const tags = Array.isArray(r?.topics) ? r.topics.filter((t): t is string => typeof t === "string" && t.trim() !== "").map((t) => plainText(t).slice(0, 24)).slice(0, 3) : [];
  return [why, tags.length ? `Tags: ${tags.join(", ")}` : ""].filter(Boolean).join(" · ");
}
/// A wave card's tags for its facts line (StoryCard.wave, WAVE_CARDS=on): its sub-tags, then (WAVE_HEADER=on) `also`,
/// its coins' other tags, one list with no tag twice: "hanukkah 7 · rabbi 3 · goy 2"; null without any (or on any other
/// card). An older server (no `also`): the sub-tags alone.
export function waveSubsText(w: StoryCard["wave"] | null | undefined): string | null {
  if (!w || typeof w !== "object" || !Array.isArray(w.subs)) return null;
  const ok = (x: { tag?: unknown; coinsN?: unknown } | null | undefined): x is { tag: string; coinsN: number } => !!x && typeof x.tag === "string" && !!plainText(x.tag) && finite(x.coinsN);
  const seen = new Set<string>(), parts: string[] = [];
  const add = (list: unknown) => {
    for (const x of (Array.isArray(list) ? list : []).filter(ok).slice(0, 3)) {
      const t = plainText(x.tag).slice(0, 24), k = t.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k); parts.push(`${t} ${count(whole(x.coinsN))}`);
    }
  };
  add(w.subs); add(w.also);
  return parts.length ? parts.join(" · ") : null;
}
/// The source line of a wave card with no post about the wave (WAVE_HEADER=on: `post` null, `wave.lead`): its most-bought
/// coin (a link to its page), that coin's own story line (in quote marks, titled as the coin's, not the wave's), and when
/// its first and newest coins launched. Parts with no data are left out; null for any other card (an older server, a
/// wave with a post), which draws its origin line as before.
export type WaveLeadView = { mint: string; name: string; tick: string | null; line: string | null; lineTitle: string | null; when: string | null };
export function waveLeadView(card: Pick<StoryCard, "post" | "wave"> | null | undefined, nowS: number): WaveLeadView | null {
  const w = card?.wave, L = w && typeof w === "object" ? w.lead : null;
  if (!card || card.post || !L || typeof L !== "object" || typeof L.mint !== "string" || !L.mint) return null;
  const sym0 = typeof L.symbol === "string" ? plainText(L.symbol).slice(0, 16) : "";
  const name = (typeof L.name === "string" ? plainText(L.name).slice(0, 40) : "") || sym0 || short(L.mint);
  const line = typeof L.line === "string" ? plainText(L.line).slice(0, 200) : "";
  const first = relTime(w!.firstAt, nowS), newest = relTime(w!.lastAt, nowS);
  const when = [first && `first coin ${first}`, newest && `newest ${newest}`].filter(Boolean).join(", ");
  return { mint: L.mint, name, tick: sym0 ? `$${sym0}` : null, line: line || null, lineTitle: line ? `${name}'s own story line, not the wave's` : null, when: when || null };
}
/// The wave lead as plain text: `Most bought: Rabbi ($RABBI) · "a line" · first coin 2 d ago, newest 12 min ago`.
export const waveLeadText = (v: WaveLeadView | null): string =>
  (v ? [`Most bought: ${v.name}${v.tick ? ` (${v.tick})` : ""}`, v.line ? `"${v.line}"` : "", v.when ?? ""].filter(Boolean).join(" · ") : "");
/// The view after a read. Idle (`hold` false): the server's cards and lists as sent (a broken or repeated card or row
/// is dropped; a coin shows once). In use (`hold`: a mouse over the lists, a tap in the last few seconds, keyboard
/// focus): nothing on screen moves. Cards keep their order and their coins' order with fresh numbers, a new card or
/// row goes last, and one the server dropped stays with its last numbers, marked `left`, until the page is idle
/// (`moved` too when its coin is still listed elsewhere: it joined a story card, say).
export function storiesView(fresh: Partial<Stories> | null | undefined, shown: StoriesView | null, hold = false): StoriesView {
  const seen = new Set<string>(), keys = new Set<string>(), cards: StoryCardShown[] = [];
  for (const f of fresh && Array.isArray(fresh.cards) ? fresh.cards : []) {
    if (!f || typeof f.key !== "string" || (f.kind !== "post" && f.kind !== "family" && f.kind !== "narrative")) continue;
    // a story id one card already took is not this card's identity (the server gives each id once): it goes by its kind
    // and key instead, so a repeated id never drops a card and its coins
    let c = f;
    if (keys.has(cardKey(c)) && c.sid !== undefined) { const { sid: _sid, ...rest } = c; c = rest; }
    if (keys.has(cardKey(c))) continue;
    // a narrative card is nothing without its narrative
    if (c.kind === "narrative" && !narrativeOf(c)) continue;
    const coins = cleanRows(c.coins, seen);
    if (!coins.length) continue;
    keys.add(cardKey(c));
    cards.push({ ...c, post: c.post ?? null, family: c.family ?? null, coins });
  }
  const loose = cleanRows(fresh?.loose, seen), dust = cleanRows(fresh?.dust, seen);
  const next: StoriesView = { cards, loose, dust, hiddenDust: whole(fresh?.hidden?.dust), hiddenRows: whole(fresh?.hidden?.rows), tagging: fresh?.tagging?.on === true, paused: tagPause(fresh?.tagging), ...(fresh?.kindNews === true ? { kindNews: true } : null) };
  if (!hold || !shown) return next;
  const by = new Map(cards.map((c) => [cardKey(c), c] as const)), kept = new Set<string>(), held: StoryCardShown[] = [];
  for (const c of shown.cards) {
    const k = cardKey(c);
    if (kept.has(k)) continue;
    kept.add(k);
    const f = by.get(k);
    if (f) { held.push({ ...f, coins: markMoved(holdRows(f.coins, c.coins), seen) }); continue; }
    // a card the read no longer has: regrouped when every coin of it is listed elsewhere now
    const moved = c.coins.length > 0 && c.coins.every((r) => seen.has(r.mint));
    held.push(c.left && (c.moved === true) === moved ? c : { ...c, left: true, moved });
  }
  for (const [k, c] of by) if (!kept.has(k)) held.push(c);
  return { ...next, cards: held, loose: markMoved(holdRows(loose, shown.loose), seen), dust: markMoved(holdRows(dust, shown.dust), seen) };
}
/// Live trades over the whole view; the same object when none applied.
export function liveStories(v: StoriesView, by: Map<string, LiveTrade[]>): StoriesView {
  const cards = liveFamilies(v.cards, by), loose = liveRows(v.loose, by), dust = liveRows(v.dust, by);
  return cards === v.cards && loose === v.loose && dust === v.dust ? v : { ...v, cards, loose, dust };
}
/// A read applied over live prices (see carryLive): a coin keeps its live price wherever the read put it.
export function carryLiveStories(fresh: StoriesView, shown: StoriesView | null, readAt: number, windowMs = LIVE_CARRY_MS): StoriesView {
  if (!shown) return fresh;
  const all = [...shown.cards.flatMap((c) => c.coins), ...shown.loose, ...shown.dust];
  if (!all.some((c) => c && finite(c.liveAt))) return fresh;
  return { ...fresh, cards: fresh.cards.map((c) => ({ ...c, coins: carryLive(c.coins, all, readAt, windowMs) })), loose: carryLive(fresh.loose, all, readAt, windowMs), dust: carryLive(fresh.dust, all, readAt, windowMs) };
}
/// The mints whose trades the page follows: every coin of the cards (their chips show a market cap) and the loose
/// list, and the dust rows only while they are shown.
export function storyMints(v: StoriesView | null, withDust = false): Set<string> {
  const s = new Set<string>();
  if (!v) return s;
  for (const c of v.cards) for (const r of c.coins) s.add(r.mint);
  for (const r of v.loose) s.add(r.mint);
  if (withDust) for (const r of v.dust) s.add(r.mint);
  return s;
}

// ---- one list: stories and single coins ranked together, every coin drawn as the same row

/// An entry of the list: a story of two or more coin rows (`head`: drawn under a header), or one coin (a loose row, or
/// a card of one row, drawn as a plain row with one compact line of its story under its name). `card` is null for a
/// loose row. `rows` are in the order drawn. `buyers`, `coinsN`, `newN`: over the rows shown (copies counted,
/// a row kept dimmed after it left not counted), `buyers` over the page's timeframe (each row's `tf.buyers`).
/// `movedN`, `goneN`: the rows drawn dimmed (left, and listed elsewhere now or not at all), said on the header line.
export type OneEntry = { key: string; card: StoryCardShown | null; rows: StoryShown[]; head: boolean; buyers: number; distinct?: boolean; coinsN: number; newN: number; movedN: number; goneN: number; left: boolean; moved: boolean };
/// What the list looked like, so a read applied while the page is in use moves nothing: the entries' keys in the order
/// drawn and, per entry, its rows' mints in order and whether it was drawn under a header.
export type OneOrder = { keys: string[]; rows: Map<string, string[]>; heads: Map<string, boolean> };
/// Rows a story shows before "+N more coins"; entries a page shows before "Show 20 more".
export const STORY_ROWS_SHOWN = 3;
export const PAGE_ENTRIES = 20;
/// The order of a story's rows, one choice for the page (kept in this browser): market cap (the default) or volume over
/// the timeframe, largest first. The top row is the story's runner.
export type RowSort = "mcap" | "vol";
export const ROW_SORT_KEY = "spore:dsc-rowsort";
export const parseRowSort = (raw: unknown): RowSort => (raw === "vol" ? "vol" : "mcap");
export const ROW_SORTS: readonly { key: RowSort; text: string; title: string }[] = [
  { key: "mcap", text: "Mcap", title: "A story's coins by market cap, largest first" },
  { key: "vol", text: "Volume", title: "A story's coins by volume over the timeframe, largest first" },
];
export const RUNNER_TITLE: Record<RowSort, string> = { mcap: "The largest market cap of this story", vol: "The most volume of this story over the timeframe" };
/// A coin counts as new for this long after its launch (the server's NEW_S): a folded copy's share of "· 1 new".
export const NEW_COIN_S = 3600;

/// A row's buyers over the page's timeframe, its folded copies included (a copy without the figure counts 0; a dust copy not at all).
export const rowBuyers = (r: Pick<StoryShown, "tf"> & { copies?: unknown }): number =>
  whole(r.tf?.buyers) + countedCopies(r).reduce((n, k) => n + whole(k.buyers), 0);
/// The numbers of a run of rows over the page's timeframe: buyers, coins (copies counted) and how many of them are new
/// (a row the server marked `isNew`; on such a row, a copy launched within the last hour). A row that left is not counted
/// there: it is counted apart, as moved (still listed elsewhere) or gone.
export function tfTotals(rows: readonly StoryShown[], nowS: number): { buyers: number; coinsN: number; newN: number; movedN: number; goneN: number } {
  let buyers = 0, coinsN = 0, newN = 0, movedN = 0, goneN = 0;
  for (const r of rows) {
    if (!r) continue;
    if (r.left) { if (r.moved === true) movedN++; else goneN++; continue; }
    buyers += rowBuyers(r); coinsN += 1; if (r.isNew === true) newN++;
    for (const k of countedCopies(r)) { coinsN++; if (r.isNew !== undefined && finite(k.createdAt) && k.createdAt > nowS - NEW_COIN_S) newN++; }
  }
  return { buyers, coinsN, newN, movedN, goneN };
}
/// A story's rows in the order drawn: largest market cap first (`sort` "vol": most volume over the timeframe), an
/// unknown figure last; ties by buyers over the timeframe, then the order received.
export function storyRows(rows: readonly StoryShown[], sort: RowSort = "mcap"): StoryShown[] {
  const val = (r: StoryShown): number => { const v = sort === "vol" ? r.tf?.volUsd : r.mcapUsd; return finite(v) && v >= 0 ? v : -1; };
  return rows.map((r, i) => ({ r, i, v: val(r), b: rowBuyers(r) })).sort((x, y) => y.v - x.v || y.b - x.b || x.i - y.i).map((x) => x.r);
}
/// Held: the items keep the order they were drawn in (`was`: their keys), one new to the list goes last.
function keepOrder<T>(items: readonly T[], key: (t: T) => string, was: readonly string[] | undefined): T[] {
  if (!was) return [...items];
  const at = new Map(was.map((k, i) => [k, i] as const));
  return items.map((t, i) => ({ t, i, p: at.get(key(t)) ?? Infinity })).sort((x, y) => (x.p === y.p ? x.i - y.i : x.p < y.p ? -1 : 1)).map((x) => x.t);
}
/// The list (shownStories): every card and every loose row as one entry, ranked together. A newer server ranks them
/// itself on one list (`rank` on every card and loose row: buyers over the timeframe, passing stories of the story gate
/// first); that order is kept. Without it (an older server): by buyers over the timeframe (a story by the sum over its
/// rows, copies included, or its distinct buyers; a single coin by its own, with its copies), then more coins, then the
/// order received. `sort`: the order of a story's rows (storyRows). `hold` (the page is in use) with `prev`: the
/// entries and their rows keep the order on screen with fresh numbers, a new one goes last.
export function oneList(shown: Pick<StoriesShown, "cards" | "loose">, nowS: number, prev: OneOrder | null = null, hold = false, sort: RowSort = "mcap"): { entries: OneEntry[]; order: OneOrder } {
  const raw: OneEntry[] = [];
  const ranks: (number | null)[] = [];
  const rankOf = (x: { rank?: unknown }) => (finite(x.rank) && x.rank >= 0 ? x.rank : null);
  for (const c of shown.cards) {
    const key = cardKey(c);
    const was = hold ? prev?.rows.get(key) : undefined;
    let rows = was ? keepOrder(c.coins, (r) => r.mint, was) : storyRows(c.coins, sort);
    // held, an entry drawn as a plain row stays one: a coin the read added to its card waits until the page is idle
    // (a header growing above it would move the row, and its Buy button, from under the pointer). It ranks and counts
    // by the row it draws.
    if (was && prev?.heads.get(key) === false) {
      const one = rows.filter((r) => r.mint === was[0]);
      if (one.length) rows = one;
    }
    // a story counts each buyer once (the server's distinct wallets over all its coins) while it is drawn whole; a story
    // held to one row, or showing rows that left, adds up the rows it draws, as before
    const t = tfTotals(rows, nowS), whole1 = c.left !== true && rows.length >= 2 && rows.length === c.coins.length && !t.movedN && !t.goneN;
    const d = whole1 && typeof c.buyers === "number" && Number.isFinite(c.buyers) && c.buyers >= 0 ? Math.round(c.buyers) : null;
    raw.push({ key, card: c, rows, head: rows.length >= 2, ...t, ...(d != null ? { buyers: d, distinct: true } : null), left: c.left === true, moved: c.moved === true });
    ranks.push(rankOf(c));
  }
  for (const r of shown.loose) {
    raw.push({ key: `loose:${r.mint}`, card: null, rows: [r], head: false, ...tfTotals([r], nowS), left: r.left === true, moved: r.moved === true });
    ranks.push(rankOf(r));
  }
  // the server's one list when every entry carries its place; else a server with the story gate on (STORY_GATE=on)
  // marks the stories drawing real buyers far above their normal: those come first, by the gate's score; everything
  // else by buyers
  const byServer = raw.length > 0 && ranks.every((k) => k !== null);
  const gateOf = (e: OneEntry) => (e.card?.gate?.pass && Number.isFinite(e.card.gate.score) ? e.card.gate.score : null);
  const ranked = byServer
    ? raw.map((e, i) => ({ e, i, k: ranks[i] as number })).sort((x, y) => x.k - y.k || x.i - y.i).map((x) => x.e)
    : raw.map((e, i) => ({ e, i, g: gateOf(e) })).sort((x, y) => (y.g != null ? 1 : 0) - (x.g != null ? 1 : 0) || (x.g != null && y.g != null ? y.g - x.g : 0) || y.e.buyers - x.e.buyers || y.e.coinsN - x.e.coinsN || x.i - y.i).map((x) => x.e);
  const entries = hold && prev ? keepOrder(ranked, (e) => e.key, prev.keys) : ranked;
  return {
    entries,
    order: { keys: entries.map((e) => e.key), rows: new Map(entries.map((e) => [e.key, e.rows.map((r) => r.mint)] as const)), heads: new Map(entries.map((e) => [e.key, e.head] as const)) },
  };
}
/// The stories still open after a read: one now down to the rows always shown is closed (grown back later, it shows
/// three rows and "+N more coins" again). A key not in `entries` (another page, a filter, one read) stays open.
/// The same set when nothing changed.
export function closeShrunk(opened: ReadonlySet<string>, entries: readonly Pick<OneEntry, "key" | "rows">[]): ReadonlySet<string> {
  let n: Set<string> | null = null;
  for (const e of entries) if (opened.has(e.key) && e.rows.length <= STORY_ROWS_SHOWN) (n ??= new Set(opened)).delete(e.key);
  return n ?? opened;
}
/// A story's rows split at STORY_ROWS_SHOWN: the ones drawn, and how many are behind "+N more coins" (`open`: all are drawn).
export function storySplit<R>(rows: readonly R[], open: boolean, max = STORY_ROWS_SHOWN): { shown: R[]; more: number } {
  const more = Math.max(0, rows.length - max);
  return { shown: open ? [...rows] : rows.slice(0, max), more };
}
/// The toggle under a story's first rows: "+2 more coins", and "Hide 2 coins" once open.
export const moreCoins = (n: number, open: boolean): string => (open ? `Hide ${plural(whole(n), "coin")}` : `+${plural(whole(n), "more coin")}`);
/// The first `limit` entries (never under one page) and how many wait behind "Show 20 more".
export function pageEntries<E>(entries: readonly E[], limit: number): { shown: E[]; rest: number } {
  const n = Math.max(PAGE_ENTRIES, finite(limit) ? Math.floor(limit) : PAGE_ENTRIES);
  return { shown: entries.slice(0, n), rest: Math.max(0, entries.length - n) };
}
export const showMore = (rest: number): string => `Show ${count(Math.min(PAGE_ENTRIES, whole(rest)))} more`;
/// What waits behind "Show 20 more", counted honestly: "12 more stories · 40 more coins" (a story: an entry of two or
/// more rows; a coin: a single coin), each part only when not 0; "" for nothing.
export function moreCounts(rest: readonly Pick<OneEntry, "head">[]): string {
  let stories = 0, coins = 0;
  for (const e of rest) if (e.head) stories++; else coins++;
  return [stories ? `${count(stories)} more ${stories === 1 ? "story" : "stories"}` : "", coins ? `${plural(coins, "more coin")}` : ""].filter(Boolean).join(" · ");
}
/// Coins the server never grouped (past its cap, `hidden.rows`): said under the list, never left out silently.
export const ungroupedLine = (n: number, tf: Tf): string | null =>
  (whole(n) > 0 ? `${plural(whole(n), "more coin")} bought in ${tfWords(tf)}, with the fewest buyers, ${whole(n) === 1 ? "is" : "are"} past the list's limit and not shown.` : null);

/// The tagger's pause (a newer server's `tagging.paused`), made safe: a short known reason or none; null when not paused.
export function tagPause(t: unknown): TagPause | null {
  const p = t && typeof t === "object" ? (t as { paused?: unknown }).paused : null;
  if (!p || typeof p !== "object") return null;
  const { reason, since } = p as { reason?: unknown; since?: unknown };
  return { reason: typeof reason === "string" && /^[a-z_]{1,32}$/.test(reason) ? reason : null, since: finite(since) && since > 0 ? since : null };
}
/// The calm line while the tagger is paused: "Story reading is paused (billing); new coins show without a story". The
/// reason in a word when it is one a reader can act on (a setting), else none.
const PAUSE_WORDS: Record<string, string> = { billing: "billing", auth: "API key", model_not_found: "model setting", no_client: "not set up" };
export function pausedLine(p: TagPause | null | undefined, nowS: number): { text: string; title: string } | null {
  if (!p) return null;
  const why = p.reason ? PAUSE_WORDS[p.reason] : undefined;
  const since = relTime(p.since, nowS);
  return {
    text: `Story reading is paused${why ? ` (${why})` : ""}; new coins show without a story`,
    title: `The model that reads new coins' text is not being asked${since ? `; the pause began ${since}` : ""}. Stories already read stay as they are.`,
  };
}

/// A row's deployer, compactly: "by 7xQa…3fAb", "4 in 24 h" (coins that wallet launched in the last 24 hours, a lower
/// bound), the full wallet in `title`; null when the server names none (or an older server).
export const DEPLOYER_TITLE = "The wallet that launched this coin";
export function rowDeployer(r: { deployer?: StoryDeployer | null } | null | undefined): { text: string; launches: string | null; title: string } | null {
  const d = r?.deployer;
  if (!d || typeof d !== "object" || typeof d.wallet !== "string" || !WALLET_OK.test(d.wallet)) return null;
  const n = finite(d.launches24h) && d.launches24h >= 0 ? whole(d.launches24h) : null;
  return {
    text: `by ${short(d.wallet)}`,
    launches: n !== null ? `${count(n)} in 24 h` : null,
    title: `${DEPLOYER_TITLE}: ${d.wallet}${n !== null ? `. It launched ${plural(n, "coin")} in the last 24 hours (coins Spore indexes, so at least this many).` : ""}`,
  };
}
/// A story's header line. `title`: the narrative's title (title-cased), "@handle · 27 min ago" for a post story, or the
/// family as its card names it ("$SYM family · waking up · 12 min"). `theme`: its theme as words ("" for none, or when
/// narratives are not shown). `post`: a narrative story's "@handle · 6 min ago" (muted, after the pill), with `href`;
/// `text` and `href`: a post story's words on one line and the post on x.com (rebuilt from the id). `count`: "3 coins · 1 new".
export type StoryLine = { kind: "narrative" | "post" | "family"; title: string; theme: string; post: string | null; text: string; href: string | null; count: string };
/// `movedN`, `goneN`: rows still drawn, dimmed, while the page is in use ("2 coins · 1 moved"); with no other coin left,
/// only those ("2 moved", never "0 coins").
export const countLine = (coinsN: number, newN: number, movedN = 0, goneN = 0): string => {
  const c = whole(coinsN), m = whole(movedN), g = whole(goneN);
  return [
    c > 0 || m + g === 0 ? plural(c, "coin") : "",
    whole(newN) > 0 ? `${count(whole(newN))} new` : "",
    m > 0 ? `${count(m)} moved` : "",
    g > 0 ? `${count(g)} gone` : "",
  ].filter(Boolean).join(" · ");
};
export function storyLine(e: Pick<OneEntry, "card" | "coinsN" | "newN"> & Partial<Pick<OneEntry, "movedN" | "goneN">>, nowS: number, nar = true): StoryLine {
  const c = e.card, n = countLine(e.coinsN, e.newN, e.movedN, e.goneN);
  if (!c) return { kind: "post", title: "", theme: "", post: null, text: "", href: null, count: n };
  if (c.kind === "narrative") {
    const h = narrativeHead(c, nowS);
    return { kind: "narrative", title: h.title, theme: h.theme, post: h.post?.text ?? null, text: "", href: h.post?.href ?? null, count: n };
  }
  const theme = nar ? themeLabel(narrativeOf(c)?.theme) : "";
  const h = storyHead(c, nowS);
  if (h.kind === "family") return { kind: "family", title: h.line, theme, post: null, text: "", href: null, count: n };
  return { kind: "post", title: [h.who, h.when].filter(Boolean).join(" · "), theme, post: null, text: h.text, href: h.href, count: n };
}
/// The lead of a story header (the Hybrid 1 design, Nov 25): who and when first, then what they said.
/// - a story with a linked post: `lead` "@handle" (a link to the post, `href`), `when` "5 h ago", `say` the poster's own
///   words with links cut (shown quoted, `quoted`), and for a narrative its title as a small `tag` marked as written by a
///   language model (`auto`); a subject block's tag is the subject's title (from the server's table, not a model);
/// - a narrative with no post: no lead; `say` is its title (a model's: `tag.auto`, with the theme);
/// - a family with no post: `lead` "$SYM family", `when` "waking up · 12 min", nothing said.
/// Every text is the poster's or the model's, drawn as text, never as markup; the link is rebuilt from the post id.
export type StoryLead = { lead: string | null; href: string | null; when: string; say: string | null; quoted: boolean; tag: { title: string; theme: string; auto: boolean } | null };
export const cleanSay = (s: string | null | undefined): string | null => {
  const t = String(s ?? "").replace(/https?:\/\/\S+/gi, " ").replace(/pic\.twitter\.com\/\S+/gi, " ").replace(/\s+/g, " ").trim();
  return t ? t : null;
};
export function storyLead(c: StoryCard | null, nowS: number, nar = true): StoryLead {
  const none: StoryLead = { lead: null, href: null, when: "", say: null, quoted: false, tag: null };
  if (!c) return none;
  const n = c.kind === "narrative" ? narrativeHead(c, nowS) : null;
  const ownTag = n ? { title: c.subject ? narrativeTitle(c.subject.title) : n.title, theme: n.theme, auto: !c.subject }
    : nar && narrativeOf(c) ? { title: narrativeTitle(narrativeOf(c)?.title), theme: themeLabel(narrativeOf(c)?.theme), auto: true } : null;
  if (c.post) {
    const h = storyHead(c, nowS);
    const say = cleanSay(h.text);
    return { lead: h.who, href: h.href, when: [h.when, h.tail].filter(Boolean).join(" · "), say, quoted: !!say, tag: ownTag };
  }
  if (n) return { ...none, say: n.title || null, tag: { title: "", theme: n.theme, auto: !c.subject } };
  const h = storyHead(c, nowS);
  return { ...none, lead: h.who, when: h.when, tag: ownTag };
}
/// The header sparkline's path in a `w` × `h` box: `line` and the closed `area` under it, scaled to the series' own peak
/// (a shape, not a scale shared between stories); null for no series or one with no buyer at all.
export function sparkGeo(ys: readonly number[] | null | undefined, w: number, h: number): { line: string; area: string; peak: number } | null {
  if (!Array.isArray(ys) || ys.length < 2) return null;
  const v = ys.map((y) => (typeof y === "number" && Number.isFinite(y) && y > 0 ? y : 0)), peak = Math.max(...v);
  if (!(peak > 0)) return null;
  const n = v.length, x = (i: number) => (i / (n - 1)) * w, y = (b: number) => h - 1 - (b / peak) * (h - 3);
  const line = v.map((b, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(b).toFixed(1)}`).join("");
  return { line, area: `${line}L${w} ${h}L0 ${h}Z`, peak };
}
/// A story block's header, as drawn: `title` on the first line with the theme pill; `total` (the story's buyers over
/// the timeframe, the sum `oneList` ranks it by) as the bold figure on the right, then `words` ("buyers · 2 coins · 1
/// new", with countLine's moved / gone). `sub`: the small muted second line: a narrative's "@handle · 6 min ago" (a link
/// to its post when `href`), a post story's "@handle · 27 min ago" followed by the post's words (`text`, cut), a family's
/// "waking up · 12 min". A post story's title is "Linked post" (its who and when are on the second line), a family's
/// "$SYM family".
export type StoryHeader = { kind: StoryLine["kind"]; title: string; theme: string; sub: string; text: string; href: string | null; total: string; words: string; unit: string; count: string };
export function storyHeader(e: Pick<OneEntry, "card" | "coinsN" | "newN" | "buyers"> & Partial<Pick<OneEntry, "movedN" | "goneN">>, nowS: number, nar = true): StoryHeader {
  const line = storyLine(e, nowS, nar);
  const b = whole(e.buyers);
  const base = { kind: line.kind, theme: line.theme, text: "", href: line.href, total: count(b), words: `${b === 1 ? "buyer" : "buyers"} · ${line.count}`, unit: b === 1 ? "buyer" : "buyers", count: line.count };
  if (line.kind === "narrative") return { ...base, title: line.title, sub: line.post ?? "" };
  const h = e.card ? storyHead(e.card, nowS) : null;
  // A post with no usable handle: storyHead's who is "Linked post" itself, which the title already says.
  if (line.kind === "post") return { ...base, title: "Linked post", sub: h ? [h.who.startsWith("@") ? h.who : "", h.when].filter(Boolean).join(" · ") : line.title, text: line.text };
  return { ...base, title: h?.who ?? line.title, sub: h?.when ?? "" };
}
/// The one muted line under a single coin's name: its post ("@handle · 13 min ago · the post's words", a link to the
/// post) or its family ("$SYM family · waking up · 12 min"); null for a loose row and for a narrative story cut to one
/// row by a filter (that row names its story with the title tag).
export function coinStory(card: Pick<StoryCard, "kind" | "post" | "family"> | null, nowS: number): { text: string; href: string | null } | null {
  if (!card || card.kind === "narrative") return null;
  const h = storyHead(card, nowS);
  if (h.kind === "family") return { text: h.line, href: null };
  return { text: [h.who, h.when, h.text].filter(Boolean).join(" · "), href: h.href };
}

// ---- the subject line: "Subject: what happened", one pattern for a single coin's card and a story's header

/// The age past which a post is "old": its line is in the past tense (the server's rule) and it shows an outlined age
/// chip ("18 d old", "5 mo old") instead of "1 h ago".
export const LINE_OLD_S = 7 * 86_400;
/// A quoted post is cut to this many characters (the last one an ellipsis when it was longer).
export const LINE_QUOTE_MAX = 80;
export const LINE_KINDS: readonly PostLineKind[] = ["event", "claim", "pitch", "personal", "mismatch", "thin"];
export const LINE_CHIPS: readonly LineChip[] = ["ai", "via_quoted", "names_quoted", "names_chain", "mismatch", "no_post", "ai_group", "coin_line", "story", "burst"];
export const AI_BADGE = "AI";
export const AI_BADGE_TITLE = "Written by a model from the post. It can be wrong.";
export const AI_GROUP_CHIP = "AI group";
export const AI_GROUP_TITLE = "A model grouped these coins. It can be wrong";
export const BURST_CHIP = "word burst";
export const BURST_TITLE = "Grouped because several deployers launched coins named for this word within minutes. Counted, not read";
export const NO_POST_CHIP = "no post";
export const NO_POST_TITLE = "No coin of this story links a starting post";
export const MISMATCH_CHIP = "post does not name this coin";
export const MISMATCH_TITLE = "The post is about something other than what this coin is named after";
export const VIA_QUOTED_TITLE = "The sentence is written from the post that the starting post quotes";
export const NAMES_QUOTED_CHIP = "names from quoted post";
export const NAMES_QUOTED_TITLE = "A name in the sentence is written in the quoted post, not in the starting post";
export const NAMES_CHAIN_TITLE = "A name in the sentence is written in a post that the quoted post itself quotes";
export const QUOTED_AGE_TITLE = "How old the quoted post is";
export const LINE_NOTE = "Summary written by a model. It can be wrong.";
/// A coin's own story line (StoryRow.storyLine) written by a model: what it read, by the server's source code. The line
/// itself never says where it was read (no "Description says ..."), so this title is where a reader finds it.
export const COIN_AI_TITLE: Record<CoinLineSource, string> = {
  description: "Read from this coin's own description by a model. It can be wrong.",
  post: "Read from the post this coin links by a model. It can be wrong.",
  picture: "Read from this coin's picture by a model. It can be wrong.",
  name: "Read from this coin's name by a model. It can be wrong.",
};
/// The chip of a story header taken from one coin's own line (chip code "coin_line"): whose line it is.
export const COIN_LINE_TITLE = "The line of the coin with the most buyers that says what it refers to, read from that coin's own text, picture and post";
/// The "AI" badge of a story header that is a coin's own line written by a model.
/// The hover text of a story's header (chip "story", STORY_LINKS=on): no chip is drawn, the AI badge carries it.
export const STORY_HEAD_TITLE = "Written by a model from these coins' texts";
export const COIN_HEAD_AI_TITLE = "Read from one coin's own name, description, picture and post by a model. It can be wrong.";
export const NO_POST_TEXT = "Linked post has no text";

// Short words a model's lower-case title means in capitals: sentence case would write "Ai bubble popping".
const UPPER_WORDS = new Set(["ai", "gta", "nft", "ceo", "usa", "uk", "eu", "fbi", "cia", "nasa", "ufo", "tv"]);
/// A title in sentence case: the first letter a capital, the rest as written ("trump tariff panic" reads "Trump tariff
/// panic"; a word that already has a capital stays: "iPhone", "GTA 6"), and a few short words always in capitals ("AI").
/// Made plain and cut like any title; "" when nothing is left.
export function sentenceCase(raw: unknown): string {
  const t = typeof raw === "string" ? plainText(raw) : "";
  if (!t) return "";
  const cut = t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t;
  return cut.split(" ").map((w, i) => (UPPER_WORDS.has(w) ? w.toUpperCase() : i === 0 && w === w.toLowerCase() ? w.replace(/\p{Ll}/u, (ch) => ch.toUpperCase()) : w)).join(" ");
}
/// The age chip of a post older than LINE_OLD_S: "18 d old" (under 60 days), "5 mo old" (under 2 years), "3 y old";
/// null for a newer post or an unknown time.
export function oldChip(at: number | null | undefined, nowS: number): string | null {
  if (!finite(at) || nowS - at <= LINE_OLD_S) return null;
  const d = Math.floor((nowS - at) / 86_400);
  if (d < 60) return `${d} d old`;
  const mo = Math.floor(d / 30.44);
  return mo < 24 ? `${mo} mo old` : `${Math.floor(d / 365.25)} y old`;
}
/// The age chip of a quoted post a line drew on, older than LINE_OLD_S: "quoted post 18 d old" (under 60 days),
/// "quoted post 5 mo old" (up to a year), then its year: "quoted post from 2024". null for a newer one or an unknown time.
export function quotedChip(at: number | null | undefined, nowS: number): string | null {
  if (!finite(at) || nowS - at <= LINE_OLD_S) return null;
  const d = Math.floor((nowS - at) / 86_400);
  if (d < 60) return `quoted post ${d} d old`;
  return d <= 365 ? `quoted post ${Math.floor(d / 30.44)} mo old` : `quoted post from ${new Date(at * 1000).getUTCFullYear()}`;
}
/// The poster's words for a quoted line: links cut (cleanSay), at most LINE_QUOTE_MAX characters; null for no words.
export function quoteCut(text: string | null | undefined, max = LINE_QUOTE_MAX): string | null {
  const t = cleanSay(text);
  if (!t) return null;
  const cs = [...t];
  return cs.length > max ? `${cs.slice(0, max - 1).join("").trimEnd()}…` : t;
}
/// A usable line of a card: both texts and a known kind, with who wrote it (`by`: "server" only when the body says so),
/// whether it is the poster's own words (`quote`: a server line's), the chip codes we know and, on a server's counted
/// sentence, how many coins it counted (`n`, else null); null otherwise (an older server, a damaged body, `line: null`).
/// Its key phrases are read apart (lineKeysOf), checked against the sentence.
export function lineOf(card: { line?: unknown } | null | undefined): (Required<Omit<StoryPostLine, "n" | "keys" | "of" | "news">> & { n: number | null; of: string | null }) | null {
  const l = card && typeof card === "object" ? (card.line as Partial<StoryPostLine> | null | undefined) : null;
  if (!l || typeof l !== "object" || typeof l.subject !== "string" || typeof l.happened !== "string" || !LINE_KINDS.includes(l.kind as PostLineKind)) return null;
  const subject = plainText(l.subject), happened = plainText(l.happened);
  if (!subject || !happened) return null;
  const by = l.by === "server" ? "server" : "model";
  const chips = Array.isArray(l.chips) ? LINE_CHIPS.filter((c) => (l.chips as unknown[]).includes(c)) : [];
  const n = by === "server" && typeof l.n === "number" && Number.isInteger(l.n) && l.n > 0 ? l.n : null;
  // whose own line heads the card (chip "coin_line"): its ticker as plain text, else nothing
  const ofSym = l.of && typeof l.of === "object" && typeof l.of.symbol === "string" ? plainText(l.of.symbol).replace(/^\$+/, "").slice(0, 20) : "";
  return { subject, happened, kind: l.kind as PostLineKind, by, quote: by === "server" && l.quote === true, chips, n, of: ofSym || null };
}
/// The post a card shows, on x.com (rebuilt from its id); null without one. A single coin with no line keeps this link on its row.
export const cardPostHref = (card: Pick<StoryCard, "post"> | null | undefined): string | null => (card?.post ? safePostUrl(card.post.id) : null);
/// Whether the server decided that a card has nothing to say (`line: null`): a single coin then shows as a plain row.
export const lineDecidedNone = (card: { line?: unknown } | null | undefined): boolean => !!card && typeof card === "object" && "line" in card && card.line === null;

const HANDLE_OK = /^[A-Za-z0-9_]{1,15}$/;
/// The small muted chips beside a line: where the sentence came from and what kind of grouping it sits on. The server
/// sends codes; the words are ours. `quoted` / `chain`: the card's quoted post and the post that one quotes.
function lineChips(codes: readonly LineChip[], card: Pick<StoryCard, "quoted" | "chain"> | null | undefined, nowS: number, of: string | null = null): LineChipView[] {
  const out: LineChipView[] = [], has = (c: LineChip) => codes.includes(c);
  if (has("coin_line")) out.push({ text: of ? `from $${of}` : "from one coin", title: COIN_LINE_TITLE });
  const q = card?.quoted && typeof card.quoted === "object" ? card.quoted : null, ch = card?.chain && typeof card.chain === "object" ? card.chain : null;
  const at = (h: unknown) => (typeof h === "string" && HANDLE_OK.test(h) ? `@${h}` : null);
  if (has("via_quoted")) out.push({ text: ["via quoted post", at(q?.handle)].filter(Boolean).join(" "), title: VIA_QUOTED_TITLE });
  if (has("names_quoted")) out.push({ text: NAMES_QUOTED_CHIP, title: NAMES_QUOTED_TITLE });
  if (has("names_chain")) {
    const who = at(ch?.handle), chAt = ch?.at, year = finite(chAt) ? new Date(chAt * 1000).getUTCFullYear() : null;
    out.push({ text: who ? `names from ${who} (2 hops${year ? `, ${year}` : ""})` : "names from an earlier post", title: NAMES_CHAIN_TITLE });
  }
  const age = has("via_quoted") || has("names_quoted") ? quotedChip(q?.at, nowS) : null;
  if (age) out.push({ text: age, title: QUOTED_AGE_TITLE });
  if (has("mismatch")) out.push({ text: MISMATCH_CHIP, title: MISMATCH_TITLE });
  if (has("ai_group")) out.push({ text: AI_GROUP_CHIP, title: AI_GROUP_TITLE });
  if (has("burst")) out.push({ text: BURST_CHIP, title: BURST_TITLE });
  if (has("no_post")) out.push({ text: NO_POST_CHIP, title: NO_POST_TITLE });
  return out;
}
/// The quoted post of a card as the opened line shows it: who, how long ago (or its age chip), its words, its link on
/// x.com (rebuilt from the id); null without one.
function quotedView(card: Pick<StoryCard, "quoted"> | null | undefined, nowS: number): QuotedView | null {
  const q = card?.quoted;
  if (!q || typeof q !== "object" || typeof q.id !== "string") return null;
  const h = storyHead({ kind: "post", post: { id: q.id, handle: q.handle ?? null, text: q.text ?? null, at: finite(q.at) ? q.at : null, url: "" }, family: null }, nowS), old = oldChip(q.at, nowS);
  if (!h.href && !h.text) return null;
  return { who: h.who.startsWith("@") ? h.who : null, when: old ? "" : h.when, old, href: h.href, words: h.text || null };
}

/// The one line a card or a story header leads with: a short `subject` and `happened`, what it says about it; null
/// when there is nothing to say (the entry is then a plain row). In order:
/// 1. the server's model-written line for the card's post (`by` "model"): that line; `auto` (the "AI" badge and the
///    note) and its chips: "via quoted post @handle" when the sentence is the quoted post's, "names from quoted post",
///    the quoted post's age once it is over a week old ("quoted post 5 mo old", past a year "quoted post from 2024"),
///    "post does not name this coin". `tone` "personal" for a post about an illness, a death or family.
///    A model's line with chip "coin_line" (with or without a post) is the most-bought coin's own story line heading a
///    card whose post has no words: the same, its badge naming that, a chip "from $SYM".
/// 2. a line the server wrote itself (`by` "server", with or without a post): light, no "AI" badge; `quote` when it is
///    the poster's own words (drawn in quote marks); chips "AI group" (a model grouped these coins, or named the
///    subject) and "no post". Its subject is put in sentence case. Its other sentences (a counted one, also over a
///    post without words) are a story's header: an entry drawn as ONE row (`o.row`) is a single coin and gets null, a plain row.
///    A counted sentence says how many coins it counted (`n`): when the entry shows another number of them (a size
///    pill cut the card, a row left the read) the page counts what it shows under the same subject ("2 coins"), so
///    the sentence never disagrees with the count beside it; the poster's words are not quoted in its place (the
///    server chose not to quote them).
/// 3. a single coin with no line (the server decided there is nothing to say, or it has no post): null, a plain row.
///    One row is a single coin whether or not copies are folded under it.
/// 4. a post whose line is not decided yet (the model is off or has not answered: the body has no `line` field): the
///    narrative's title or the coin's name as the subject, and the first LINE_QUOTE_MAX characters of the poster's own
///    words, `quote`. No "AI" badge: the sentence is the poster's text. A subject that is a model's title carries the
///    "AI group" chip (none for a subject block: its title is from the server's own table). A story's header over
///    several coins with no title has no one coin to name: its subject is "Linked post".
/// 5. a story of two or more coins with no post and no server line (an older server, or the lines are off): the title
///    in sentence case (chip "AI group" for a model's), else the parent's ticker, with the neutral NO_STORY_TEXT (never a
///    count: owner, Dec 18); chip "no post".
/// `who` "@handle", `when` "1 h ago" ("" for an old post, which has `old` "18 d old" instead), `href` the post on x.com
/// (rebuilt from the id), `words` the poster's own words in full (the hover title and the opened body), `quoted` the
/// same of the post it quotes. Every text is a stranger's or a model's: drawn as text, never as markup, and none of it
/// says anything about a coin's price.
export type LineChipView = { text: string; title: string };
export type QuotedView = { who: string | null; when: string; old: string | null; href: string | null; words: string | null };
export type SubjectLine = {
  subject: string; happened: string; auto: boolean; badge: { text: string; title: string } | null; tone: "normal" | "personal" | "light"; quote: boolean;
  chips: LineChipView[];
  who: string | null; when: string; old: string | null; href: string | null; words: string | null;
  quoted: QuotedView | null;
  /// the key points of `happened`, drawn brighter (keySpans): a model's own `keys` (checked again, lineKeysOf), else
  /// the page's own pick (fallbackKeys); none on the poster's own words in quote marks (it is their text).
  keys: string[];
};
export function subjectLine(card: StoryCard | null | undefined, nowS: number, nar = true, o: { row?: (Pick<StoryRow, "name" | "symbol"> & { narrative?: unknown }) | null; coinsN?: number } = {}): SubjectLine | null {
  const L = lineBase(card, nowS, nar, o);
  if (!L) return null;
  // only a model's line (`auto`) carries its own keys; an empty list from the model means "nothing to mark", not "pick"
  const own = L.auto ? lineKeysOf(card, L.happened) : null;
  return { ...L, keys: L.quote ? [] : own ?? fallbackKeys(L.happened) };
}
/// The narrative a header names: a narrative card's own; else, while narratives are shown, the card's, or (no card)
/// the row's.
function lineNarrative(card: StoryCard | null | undefined, nar: boolean, row: { narrative?: unknown } | null): NarrativeRef | null {
  return card?.kind === "narrative" ? narrativeOf(card) : nar ? narrativeOf(card) ?? (card ? null : narrativeOf(row)) : null;
}
/// A coin's own story line (StoryRow.storyLine, a newer server) as the same "Subject: what happened" line, or null (an
/// older server, a damaged value). A model's line: the "AI" badge, its title naming what the model read (the server's
/// `source`), its key phrases checked again (lineKeysOf); a quote of the coin's own description or post: in quote marks,
/// no keys; "No story stated ..." / "Not read yet: ...": light, no badge, no chips. A filed line ("Filed under: <title>",
/// `filed`): light, no badge, no quote marks, the "AI group" chip (the title is a model's grouping). Every text is drawn as text.
export function rowLine(r: { storyLine?: unknown } | null | undefined): SubjectLine | null {
  const l = r && typeof r === "object" ? (r.storyLine as Partial<CoinStoryLine> | null | undefined) : null;
  if (!l || typeof l !== "object" || typeof l.subject !== "string" || typeof l.happened !== "string") return null;
  const subject = plainText(l.subject), happened = plainText(l.happened);
  if (!subject || !happened) return null;
  const source: CoinLineSource = (["description", "picture", "post", "name"] as const).includes(l.source as CoinLineSource) ? (l.source as CoinLineSource) : "name";
  const base = { subject, happened, auto: false, badge: null, tone: "normal" as const, quote: false, chips: [] as LineChipView[], who: null, when: "", old: null, href: null, words: null, quoted: null, keys: [] as string[] };
  if (l.by === "model") return { ...base, auto: true, badge: { text: AI_BADGE, title: COIN_AI_TITLE[source] }, keys: lineKeysOf({ line: l }, happened) ?? [] };
  if (l.quote === true) return { ...base, quote: true };
  if (l.filed === true) return { ...base, tone: "light", chips: [{ text: AI_GROUP_CHIP, title: AI_GROUP_TITLE }] };
  return { ...base, tone: "light" };
}
/// The one header of a coin drawn alone (a one-coin card, or a loose row: Discover draws no line on a row, only one header
/// per story, and a coin alone is its own story), or null when there is nothing at all to head it with (an older server).
/// In order: the card's own line as a single coin's (subjectLine with `row`: a model's line, a quote, an undecided
/// post's words); the loose row's `head.line` from the server (the same rules as a card's header, of that coin alone:
/// its model line, a quote of its own words, or "No story stated ..."); the coin's own story line (rowLine). The chip
/// naming whose line it is ("from $SYM") is dropped: there is only the one coin. The subject line of a model's line
/// keeps its "AI" badge. A card's line that is ANOTHER coin's own line (`line.of.mint` not the shown row's: a card cut
/// to one coin that is not its lead) is not used: that coin's line would read as this one's; the row's own is.
export function soloLine(card: StoryCard | null | undefined, r: StoryRow | null | undefined, nowS: number, nar = true, coinsN = 1): SubjectLine | null {
  const of = card?.line?.of && typeof card.line.of === "object" ? card.line.of.mint : null;
  const mine = !of || !r?.mint || of === r.mint;
  const L = (card && mine ? subjectLine(card, nowS, nar, { row: r, coinsN }) : null)
    ?? (r?.head && typeof r.head === "object" && r.head.line ? subjectLine({ kind: "post", key: "", post: null, family: null, buyers5m: 0, coinsN: 1, coins: [], line: r.head.line }, nowS, false, { coinsN: 1 }) : null)
    ?? rowLine(r);
  return L ? { ...L, chips: L.chips.filter((c) => c.title !== COIN_LINE_TITLE) } : null;
}

// ---- one card for a coin alone: the same block as a story's (header line, source line, buyers figure), holding one row
// (owner's design, Dec 4: "the difference between story and single would just be size")

/// What a coin alone with nothing to say is headed with: "<Name>: No story yet", in the light style. The server says it
/// this way since Dec 4; an older server's "No story stated in its name, description or post" is said the same way.
export const NO_STORY_TEXT = "No story yet";
const OLD_NO_STORY = /^No story stated\b/i;
/// The subject said of a coin with no name to say (the server says it too).
const PLACEHOLDER_SUBJECT = "This coin";
/// The headline of a coin alone, never null: soloLine (its card's line, its head line, its own story line), else
/// "<Name>: No story yet" (the coin's name, else its ticker), light, no badge, no keys. Text only, as every line.
export function soloCardLine(card: StoryCard | null | undefined, r: StoryRow | null | undefined, nowS: number, nar = true, coinsN = 1): SubjectLine {
  const L0 = soloLine(card, r, nowS, nar, coinsN);
  const own = plainText(String(r?.name ?? "")) || (r?.symbol ? `$${plainText(String(r.symbol))}` : "");
  // the server's placeholder subject ("This coin", said when it would not name the coin) on a coin that has a name: its name
  const L = L0 && own && L0.subject === PLACEHOLDER_SUBJECT ? { ...L0, subject: own } : L0;
  if (L) return !L.auto && !L.quote && OLD_NO_STORY.test(L.happened) ? { ...L, happened: NO_STORY_TEXT, tone: "light", keys: [] } : L;
  const subject = own || PLACEHOLDER_SUBJECT;
  return { subject, happened: NO_STORY_TEXT, auto: false, badge: null, tone: "light", quote: false, chips: [], who: null, when: "", old: null, href: null, words: null, quoted: null, keys: [] };
}
/// Where a coin's own line was read, said on its source line when no post is where it comes from: the server's
/// `storyLine.source` ("From its description", "From its picture", "From its name"; a coin's own linked post read for
/// its line is "the coin's own text": the card would carry the post if it were showable).
export const OWN_TEXT_SOURCE: Record<CoinLineSource, string> = {
  description: "From its description", picture: "From its picture", name: "From its name", post: "From the coin's own text",
};
export const OWN_TEXT_TITLE = "Where this line was read: the coin's own text, set by its creator and unchecked";
/// The line shown is the coin's own story line (StoryRow.storyLine: a model's line or a quote of its own words, not
/// "No story ..." or "Not read yet ..."), with no post behind it: the source it was read from, else null.
export function ownTextSource(r: Pick<StoryRow, "storyLine"> | null | undefined, L: SubjectLine | null | undefined): CoinLineSource | null {
  const l = r?.storyLine;
  if (!L || L.href || L.tone === "light" || !l || typeof l !== "object" || typeof l.happened !== "string") return null;
  if (!(l.by === "model" || l.quote === true) || plainText(l.happened) !== L.happened) return null;
  return (["description", "picture", "post", "name"] as const).includes(l.source) ? l.source : null;
}
export const SITE_NOTE_TITLE = "Copied from the description of the website this coin links. Not checked: the site may not be the coin's own.";
export const PAIR_NOTE_TITLE = "The words of the coin this one is priced in, not this coin's own. Anyone can launch a coin priced in another.";
/// The small print under a line a newer server borrowed (LORE_SITE / LORE_PAIR on), as an origin part, or null for any
/// other line: a site's words "From the site it links, nobodyinc.app"; a pair's "$AgenC's story, not this coin's · Tetsuo
/// szn tells none of its own · one of 221 coins priced in $AgenC" (`name`: the coin's own name, left out when empty; the
/// count only when the server sent one). The header itself already says "Priced in $AgenC: “…”".
export function loreNote(l: { from?: unknown; host?: unknown; pair?: unknown; count?: unknown } | null | undefined, name: string): OriginPart | null {
  if (!l || typeof l !== "object") return null;
  if (l.from === "site") {
    const h = typeof l.host === "string" && /^[a-z0-9.-]{1,80}$/.test(l.host) ? l.host : "";
    return { key: "own", text: h ? `From the site it links, ${h}` : "From the site it links", title: SITE_NOTE_TITLE };
  }
  if (l.from !== "pair") return null;
  const p = l.pair && typeof l.pair === "object" ? (l.pair as { symbol?: unknown }) : null;
  const sym = typeof p?.symbol === "string" ? plainText(p.symbol).replace(/^\$+/, "").slice(0, 20) : "";
  if (!sym) return null;
  const n = typeof l.count === "number" && Number.isInteger(l.count) && l.count >= 1 ? l.count : null;
  const who = plainText(name).slice(0, 60);
  const text = [`$${sym}'s story, not this coin's`, who ? `${who} tells none of its own` : "", n === null ? "" : n === 1 ? `the only coin priced in $${sym}` : `one of ${count(n)} coins priced in $${sym}`].filter(Boolean).join(" · ");
  return { key: "own", text, title: PAIR_NOTE_TITLE };
}
/// The source line of a coin alone (the origin line of its card, or of its loose row's `head`): originParts of that coin
/// (`row`: another coin's facts are left out), and when its line was read from its own text and no post is where it
/// comes from, that said first ("From its description") in place of "No post or link" (an X account named in its
/// metadata stays after it). null for an older server with nothing to say.
export function soloOrigin(card: StoryCard | null | undefined, r: StoryRow | null | undefined, L: SubjectLine | null | undefined, nowS: number): OriginPart[] | null {
  const parts = originParts(card?.origin ?? r?.head?.origin, nowS, { group: false, post: card?.post ?? null, row: r?.mint ?? null });
  // a line borrowed from the site the coin links or from its pair (a newer server, LORE_SITE / LORE_PAIR on): its small print first
  const l = r?.storyLine;
  const note = L && l && typeof l === "object" && typeof l.happened === "string" && plainText(l.happened) === L.happened ? loreNote(l, plainText(String(r?.name ?? "")) || (r?.symbol ? `$${plainText(String(r.symbol))}` : "")) : null;
  if (note) return [note, ...(parts ?? []).filter((p) => !(p.key === "source" && p.text === NO_SOURCE_TEXT))];
  const own = ownTextSource(r, L);
  if (!own || parts?.some((p) => p.key === "source" && p.text !== NO_SOURCE_TEXT && !p.text.startsWith("X account"))) return parts;
  return [{ key: "own", text: OWN_TEXT_SOURCE[own], title: OWN_TEXT_TITLE }, ...(parts ?? []).filter((p) => !(p.key === "source" && p.text === NO_SOURCE_TEXT))];
}
/// The big figure of a coin alone with no attention record (a loose row): its own buyers of the last 5 minutes, the
/// copies folded under it counted (as its row's buyers are); null when the server sent no figure.
export function coinFive(r: (Pick<StoryShown, "buyers5m"> & { copies?: unknown }) | null | undefined): { buyers: string; label: string; title: string } | null {
  if (!r || !finite(r.buyers5m) || r.buyers5m < 0) return null;
  const copies = countedCopies(r);
  const n = whole(r.buyers5m) + copies.reduce((s, k) => s + whole(k.buyers5m), 0);
  return { buyers: count(n), label: "buyers · 5 min", title: `Wallets that bought this coin${copies.length ? " (and the copies folded under it)" : ""} in the last 5 minutes` };
}
/// Whether an origin line names a deployer: the coin row under it then leaves its own "by 7xQa…3fAb" out (said once).
export const originHasDeployer = (parts: readonly OriginPart[] | null | undefined): boolean => !!parts?.some((p) => p.key === "deployer");

// ---- origin: one small line of facts under a header, where the story comes from and who launched its coin

const WALLET_OK = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const STATUS_ID = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status\/(\d{1,19})(?:[/?#]|$)/;
export const ORIGIN_POST_TITLE = "The X post this story's coins link, picked by their creators and unchecked. Opens on x.com.";
export const ORIGIN_ACCOUNT_TITLE = "The X account named in this coin's own metadata, set by its creator and unchecked. Opens on x.com.";
export const ORIGIN_NONE_TITLE = "None of this story's coins links an X post, and the lead coin names no X account";
export const LAUNCHES_TITLE = "Coins this wallet launched in the last 24 hours, counted from the coins Spore indexes (so at least this many)";
export const DEPLOYERS_TITLE = "Distinct wallets that launched the coins of this story; the one shown launched the lead coin";
export const NO_SOURCE_TEXT = "No post or link";
/// One part of the origin line: its words, a link that opens on x.com in a new tab, a hover title. "own" is where a coin
/// alone's line was read from its own text (soloOrigin), kept apart from "source" (an X account may follow it).
export type OriginPart = { key: "own" | "source" | "when" | "label" | "role" | "deployer" | "launches" | "deployers"; text: string; href?: string | null; title?: string };
/// The origin line under a header (StoryCard.origin, a loose row's `head.origin`), as parts joined by " · ":
/// - where it comes from: "From @handle's post" (a link to the post, rebuilt from its id) and how long ago ("2 h ago"),
///   "X account @handle" (a link to the account, rebuilt from the handle), or "No post or link";
/// - who the poster is (a newer server, posterParts): the curated public name and the counts of coins linking the
///   handle's posts ("Elon Musk · 207 coins from their posts"), left out with the source when the facts are another coin's;
/// - who launched the lead coin: "Deployed by 7xQa…3fAb" (the full wallet in its title) and "4 launches in 24 h";
/// - a story of several coins (`group`): "3 deployers", the distinct launching wallets among its coins.
/// `post`: the card's post when it has one (its id rebuilds the link when the source's url does not parse, and it is
/// the source when the server named none). `row`: the mint of the one coin shown under the header (a card cut to one
/// row); when the server's facts are of another coin (`lead`), the deployer parts are left out, and so is a source
/// other than the card's own post (the lead coin's post or account is not this coin's, and "No post or link" may be
/// false for it).
/// Facts only: no word about what a post or a wallet means. null for an older server (no origin) or a damaged value.
export function originParts(o: unknown, nowS: number, opts: { group?: boolean; post?: { id: string; handle?: string | null; at?: number | null } | null; row?: string | null } = {}): OriginPart[] | null {
  if (!o || typeof o !== "object") return null;
  const { source: source0, deployer: deployer0, deployers, lead } = o as Partial<StoryOrigin>;
  // facts of another coin than the one shown: only the card's own post stays
  const other = typeof lead === "string" && !!lead && typeof opts.row === "string" && !!opts.row && lead !== opts.row;
  const source = other ? null : source0, deployer = other ? null : deployer0;
  const parts: OriginPart[] = [];
  // the card's own post when the server named no source (a post without a handle): still where it comes from
  const s = source && typeof source === "object" ? source : opts.post ? { kind: "post" as const, handle: opts.post.handle ?? null, at: opts.post.at ?? null, url: "" } : null;
  const handle = (h: unknown) => (typeof h === "string" && HANDLE_OK.test(h) ? h : null);
  if (s?.kind === "post") {
    const m = typeof s.url === "string" ? STATUS_ID.exec(s.url) : null;
    const href = (m ? safePostUrl(m[1]) : null) ?? (opts.post ? safePostUrl(opts.post.id) : null);
    const h = handle(s.handle);
    parts.push({ key: "source", text: h ? `From @${h}'s post` : "From a linked post", href, title: ORIGIN_POST_TITLE });
    const when = relTime(s.at, nowS);
    if (when) parts.push({ key: "when", text: when });
  } else if (s?.kind === "account" && handle(s.handle)) {
    const h = handle(s.handle)!;
    parts.push({ key: "source", text: `X account @${h}`, href: `https://x.com/${h}`, title: ORIGIN_ACCOUNT_TITLE });
  } else if (!other) {
    parts.push({ key: "source", text: NO_SOURCE_TEXT, title: ORIGIN_NONE_TITLE });
  }
  // who the poster is, from the server's counts (and its curated list): only beside a drawn handle of the source
  const ph = s && (s.kind === "post" || s.kind === "account") ? handle(s.handle) : null;
  if (ph && source && typeof source === "object") parts.push(...posterParts(source, ph));
  const d = deployer && typeof deployer === "object" && typeof deployer.wallet === "string" && WALLET_OK.test(deployer.wallet) ? deployer : null;
  if (d) {
    parts.push({ key: "deployer", text: `Deployed by ${short(d.wallet)}`, title: d.wallet });
    if (finite(d.launches24h) && d.launches24h >= 0) parts.push({ key: "launches", text: `${plural(whole(d.launches24h), "launch", "launches")} in 24 h`, title: LAUNCHES_TITLE });
  }
  if (opts.group && finite(deployers) && deployers >= 1) parts.push({ key: "deployers", text: plural(whole(deployers), "deployer"), title: DEPLOYERS_TITLE });
  return parts;
}
/// The poster parts of the origin line, after the source: the curated public name ("Elon Musk") and what the counts say
/// ("207 coins from their posts", "3 coins from their posts, all from 1 deployer", "the coin's own X account"); none for
/// "unknown" or a count not known. Facts about the coins that link the handle's posts, never about the person.
function posterParts(src: object, h: string): OriginPart[] {
  const { role, label, coinsFromPosts, deployersFromPosts } = src as PosterFacts;
  const out: OriginPart[] = [];
  const name = typeof label === "string" ? plainText(label).slice(0, KIND_ABOUT_MAX) : "";
  if (name) out.push({ key: "label", text: name, title: posterLabelTitle(h) });
  const coins = finite(coinsFromPosts) && coinsFromPosts >= 1 ? whole(coinsFromPosts) : 0;
  const deps = finite(deployersFromPosts) && deployersFromPosts >= 1 ? whole(deployersFromPosts) : 0;
  const r: PosterRole | null = typeof role === "string" ? role : null;
  if (r === "source" && coins) out.push({ key: "role", text: `${plural(coins, "coin")} from their posts`, title: posterRoleTitle(h, coins, deps) });
  else if (r === "self" && coins && (deps === 1 || deps === 2)) out.push({ key: "role", text: `${plural(coins, "coin")} from their posts, all from ${deps === 1 ? "1 deployer" : "2 deployers"}`, title: posterRoleTitle(h, coins, deps) });
  else if (r === "coin_account") out.push({ key: "role", text: "the coin's own X account", title: `Every coin Spore indexes that links @${h}'s posts names @${h} as its own X account in its metadata` });
  return out;
}
export const posterLabelTitle = (h: string) => `A public name for @${h} from Spore's own short list of known accounts`;
const posterRoleTitle = (h: string, coins: number, deps: number) =>
  `Coins Spore indexes that link @${h}'s posts: ${coins}${deps ? `, launched by ${plural(deps, "different wallet")}` : ""} (counted over the last 90 days)`;
/// A header line drawn over an origin line: the "no post" chip goes (the origin says "No post or link"). Unchanged
/// without an origin (an older server).
export const besideOrigin = (L: SubjectLine, parts: readonly OriginPart[] | null): SubjectLine =>
  (parts?.length ? { ...L, chips: L.chips.filter((c) => c.title !== NO_POST_TITLE) } : L);
/// The origin line as plain text ("From @zoo's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h"); "" for none.
export const originText = (parts: readonly OriginPart[] | null): string => (parts ?? []).map((p) => p.text).join(" · ");
function lineBase(card: StoryCard | null | undefined, nowS: number, nar: boolean, o: { row?: (Pick<StoryRow, "name" | "symbol"> & { narrative?: unknown }) | null; coinsN?: number }): Omit<SubjectLine, "keys"> | null {
  const row = o.row ?? card?.coins?.[0] ?? null;
  const n = lineNarrative(card, nar, row);
  const title = n ? sentenceCase(card?.subject?.title ?? n.title) : "";
  const coins = whole(o.coinsN ?? card?.coinsN ?? 1), many = !o.row && coins >= 2;
  const base = { auto: false, badge: null, tone: "normal" as const, quote: false, chips: [] as LineChipView[], who: null, when: "", old: null, href: null, words: null, quoted: null };
  const aiGroup = { text: AI_GROUP_CHIP, title: AI_GROUP_TITLE }, noPost = { text: NO_POST_CHIP, title: NO_POST_TITLE };
  const l = lineOf(card);
  let meta = {};
  if (card?.post) {
    const h = storyHead(card, nowS), old = oldChip(card.post.at, nowS);
    meta = { who: h.who.startsWith("@") ? h.who : null, when: old ? "" : h.when, old, href: h.href, words: cleanSay(h.text) ? h.text : null, quoted: quotedView(card, nowS) };
  }
  // a model's line: the post's summary, or (chip "coin_line", with or without a post) the most-bought coin's own line
  if (l && l.by === "model" && (card?.post || l.chips.includes("coin_line") || l.chips.includes("story"))) {
    const own = l.chips.includes("coin_line"), story = l.chips.includes("story");
    return { ...base, ...meta, subject: l.subject, happened: l.happened, auto: true, badge: { text: AI_BADGE, title: story ? STORY_HEAD_TITLE : own ? COIN_HEAD_AI_TITLE : AI_BADGE_TITLE }, tone: l.kind === "personal" ? "personal" : "normal", chips: lineChips(l.chips, card, nowS, l.of) };
  }
  const f = card?.family && typeof card.family.mint === "string" ? card.family : null;
  // a line the server wrote itself: its own sentence, or the poster's words in quote marks
  if (l && l.by === "server") {
    const own = { ...base, ...meta, subject: sentenceCase(l.subject) || l.subject, chips: lineChips(l.chips, card, nowS, l.of) };
    if (l.quote) return { ...own, happened: l.happened, quote: true };
    // its other sentences are a story's header: an entry drawn as one row is a single coin and keeps its plain row
    if (o.row) return null;
    // an older server's counted sentence over another number of coins than the entry shows: the neutral placeholder
    // under the same subject (no count of the page's own: owner, Dec 18, no counted headers)
    if (l.n != null && l.n !== coins) return { ...own, happened: NO_STORY_TEXT, tone: "light" };
    return { ...own, happened: l.happened, tone: "light" };
  }
  if (card?.post) {
    // decided, and nothing to say: a single coin is a plain row; a story still needs a header (the poster's words)
    if (lineDecidedNone(card) && !many) return null;
    const h = storyHead(card, nowS);
    const say = quoteCut(h.text);
    const subject = title || (row && !many ? plainText(String(row.name ?? "")) || (row.symbol ? `$${plainText(String(row.symbol))}` : "") : "") || "Linked post";
    return { ...base, ...meta, subject, happened: say ?? NO_POST_TEXT, quote: !!say, tone: say ? "normal" : "light", chips: title && !card.subject ? [aiGroup] : [] };
  }
  // no post: a single coin (one row, with or without copies under it) has no line; a story is named, never counted
  // (owner, Dec 18: no counted headers): the neutral placeholder
  if (!card || !many) return null;
  if (title) return { ...base, subject: title, happened: NO_STORY_TEXT, tone: "light", chips: [...(card.subject ? [] : [aiGroup]), noPost] };
  if (f) return { ...base, subject: f.symbol ? plainText(String(f.symbol)) || short(f.mint) : short(f.mint), happened: NO_STORY_TEXT, tone: "light", chips: [noPost] };
  return null;
}

// ---- key points: the few words of a line's sentence a reader should catch first ("Elon Musk changes his profile
// picture to a dog": "Elon Musk", "profile picture"), drawn brighter in the sentence (components/DiscoverLine.tsx). A
// newer server sends a model's own pick (`line.keys`); the page checks it again here and never trusts it. Without one
// (an older line, a line the server wrote, a pending line) the page picks for itself (fallbackKeys): names, figures
// with a sign or a unit, words in quote marks. The poster's own words in quote marks get none: it is their text.

/// At most this many key phrases in one sentence, each of 1 to KEY_MAX_WORDS words and at most KEY_MAX_CHARS characters.
export const KEY_MAX = 3;
export const KEY_MAX_WORDS = 4;
export const KEY_MAX_CHARS = 40;
const WORD_CH = /[\p{L}\p{N}]/u;
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/// Where `key` stands in `text` as whole words, ignoring case: [start, end) of each place, in order. A key never
/// starts or ends inside a word ("Musk" is not found in "Muskrat"); a key that starts or ends with a sign ("$1
/// million", "95%") is bounded by the sign itself.
function keyPlaces(text: string, key: string): [number, number][] {
  if (!key) return [];
  const out: [number, number][] = [], re = new RegExp(escapeRe(key), "giu");
  const edgeA = WORD_CH.test(key[0]), edgeB = WORD_CH.test(key[key.length - 1]);
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const a = m.index, b = a + m[0].length;
    if ((edgeA && a > 0 && WORD_CH.test(text[a - 1])) || (edgeB && b < text.length && WORD_CH.test(text[b]))) { re.lastIndex = a + 1; continue; }
    out.push([a, b]);
  }
  return out;
}
/// Each key at its first place that does not overlap a key placed before it (keys in the order given; one with no
/// free place is left out), sorted by where they stand.
function placeKeys(text: string, keys: readonly string[]): { key: string; at: [number, number] }[] {
  const kept: { key: string; at: [number, number] }[] = [];
  for (const key of keys) {
    const at = keyPlaces(text, key).find(([a, b]) => !kept.some((k) => a < k.at[1] && k.at[0] < b));
    if (at) kept.push({ key, at });
  }
  return kept.sort((x, y) => x.at[0] - y.at[0]);
}
/// One key phrase made plain and checked against its sentence: a string of 1 to KEY_MAX_WORDS words, at most
/// KEY_MAX_CHARS characters, with a letter or a digit, found in `happened` as whole words and not the whole of it;
/// null otherwise.
function cleanKey(raw: unknown, happened: string): string | null {
  if (typeof raw !== "string") return null;
  const k = plainText(raw);
  if (!k || k.length > KEY_MAX_CHARS || k.split(" ").length > KEY_MAX_WORDS || !WORD_CH.test(k)) return null;
  if (k.toLowerCase() === happened.trim().toLowerCase() || !keyPlaces(happened, k).length) return null;
  return k;
}
/// A model's key phrases for a card's line (`line.keys`), checked again: each kept only if cleanKey takes it and it
/// does not overlap one kept before it; at most KEY_MAX, in the order they stand in `happened`. A bad key is dropped,
/// never the line. null when the line carries no `keys` list at all (an older server or line): the page then picks
/// for itself; [] when it does and none is left (a thin line: nothing to mark).
export function lineKeysOf(card: { line?: unknown } | null | undefined, happened: string): string[] | null {
  const l = card && typeof card === "object" ? (card.line as { keys?: unknown } | null | undefined) : null;
  if (!l || typeof l !== "object" || !Array.isArray(l.keys)) return null;
  const ok: string[] = [];
  for (const raw of l.keys) {
    const k = cleanKey(raw, happened);
    if (k && !ok.some((o) => o.toLowerCase() === k.toLowerCase())) ok.push(k);
  }
  return placeKeys(happened, ok).slice(0, KEY_MAX).map((k) => k.key);
}
/// The sentence cut into plain parts and key parts, in order, covering the whole of it: each key at its first place,
/// ignoring case and on word boundaries, that does not overlap a key placed before it. The parts keep the sentence's
/// own letters (a key "profile picture" marks "Profile Picture" as written). No keys: one plain part.
export type KeySpan = { text: string; key: boolean };
export function keySpans(happened: string, keys: readonly string[]): KeySpan[] {
  const out: KeySpan[] = [];
  let at = 0;
  for (const { at: [a, b] } of placeKeys(happened, keys.filter((k) => typeof k === "string" && k.length > 0))) {
    if (a > at) out.push({ text: happened.slice(at, a), key: false });
    out.push({ text: happened.slice(a, b), key: true });
    at = b;
  }
  if (at < happened.length || !out.length) out.push({ text: happened.slice(at), key: false });
  return out;
}

// Short words never marked on their own (a phrase of these only is no key point).
const KEY_FILLER = new Set(["a", "an", "the", "of", "to", "on", "in", "at", "by", "for", "from", "with", "and", "or", "as", "is", "are", "was", "were", "be", "it", "its", "his", "her", "their", "this", "that", "says", "said", "say", "poster", "post", "posts", "i", "he", "she", "we", "they", "you", "new", "now"]);
// A word that makes a number a figure: "$1 million", "5 billion".
// The words dropped from the front of a run of capitals ("The White House": "White House"): articles only, since a
// name may well start with one of the other short words ("New York Times", "Now TV", "In Bloom").
const KEY_LEAD = new Set(["a", "an", "the"]);
const KEY_UNIT = /^(?:million|millions|billion|billions|trillion|thousand|k|m|bn|mn)$/i;
const OPEN_SIGNS = /^[("“‘'[]+/u, CLOSE_SIGNS = /[)"”’'\],.;:!?…]+$/u;
/// The page's own key points for a sentence without a model's (an older line, a line the server wrote): at most
/// KEY_MAX phrases, in the order they stand, never overlapping:
/// - names: runs of 1 to KEY_MAX_WORDS words that start with a capital ("Top Floor Boss", "Cupsey"), the short words
///   an article of KEY_LEAD ("The", "A", "An") dropped from the front. A run at the start of the sentence or of a clause (after ";", ":", ".",
///   "!" or "?") is kept only when it is two or more words ("Elon Musk changes ...") or a possessive ("Trump's son
///   ...": "Trump"); a lone capital there is just the first word of the sentence. A run ends at a comma or any other closing sign, and after a possessive ("Musk's
///   dog": "Musk").
/// - figures: a number with a sign or a unit ("95%", "$1.2M", "$1 million", "300k"); a bare number ("2014") is not.
/// - words in quote marks inside the sentence ("named “Top G”": "Top G"), 1 to KEY_MAX_WORDS words.
/// Never a phrase of filler words only, never the whole sentence.
export function fallbackKeys(happened: string): string[] {
  const text = typeof happened === "string" ? happened : "";
  if (!text) return [];
  // the words: where each one's letters stand (signs around it cut), whether a sign opens it or a sign or a
  // possessive closes it, and whether it starts the sentence or a clause
  type Tok = { a: number; b: number; core: string; open: boolean; close: boolean; poss: boolean; start: boolean };
  const toks: Tok[] = [];
  let clause = true;
  for (const m of text.matchAll(/\S+/gu)) {
    const raw = m[0], lead = raw.match(OPEN_SIGNS)?.[0].length ?? 0;
    const body = raw.slice(lead), cut = body.replace(CLOSE_SIGNS, "");
    const poss = /['’]s$/u.test(cut), core = poss ? cut.slice(0, -2) : cut;
    const a = m.index + lead;
    toks.push({ a, b: a + core.length, core, open: lead > 0, close: poss || cut.length < body.length, poss, start: clause });
    clause = /[;:.!?]["”’)]*$/u.test(raw);
  }
  const cands: [number, number][] = [];
  const isCap = (t: Tok) => /^\p{Lu}/u.test(t.core) && t.core !== "I";
  for (let i = 0; i < toks.length; ) {
    if (!isCap(toks[i])) { i++; continue; }
    let j = i;
    while (!toks[j].close && j + 1 < toks.length && isCap(toks[j + 1]) && !toks[j + 1].open) j++;
    let s = i;
    while (s <= j && KEY_LEAD.has(toks[s].core.toLowerCase())) s++;
    const n = j - s + 1;
    if (n > 0 && !(toks[s].start && n < 2 && !toks[s].poss)) cands.push([toks[s].a, toks[Math.min(j, s + KEY_MAX_WORDS - 1)].b]);
    i = j + 1;
  }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], next = toks[i + 1];
    if (!/\d/.test(t.core)) continue;
    if (/^[$€£]|%$/u.test(t.core) || /^\d[\d.,]*(?:k|m|b|bn|mn)$/i.test(t.core)) cands.push([t.a, t.b]);
    if (next && !t.close && /^[$€£]?\d[\d.,]*$/u.test(t.core) && KEY_UNIT.test(next.core)) cands.push([t.a, next.b]);
  }
  for (const m of text.matchAll(/["“‘]([^"“”‘’]{1,60})["”’]/gu)) {
    const inner = m[1].trim(), a = m.index + 1 + m[1].indexOf(inner);
    if (inner) cands.push([a, a + inner.length]);
  }
  // in the order they stand; of two that start together the longer ("$1 million" over "$1"); never overlapping
  const out: string[] = [], picked: [number, number][] = [];
  for (const [a, b] of cands.sort((x, y) => x[0] - y[0] || y[1] - x[1])) {
    if (out.length >= KEY_MAX) break;
    const k = text.slice(a, b), words = k.split(/\s+/);
    if (!k || k.length > KEY_MAX_CHARS || words.length > KEY_MAX_WORDS || !WORD_CH.test(k) || k.toLowerCase() === text.trim().toLowerCase()) continue;
    if (words.every((w) => KEY_FILLER.has(w.toLowerCase())) || picked.some(([pa, pb]) => a < pb && pa < b)) continue;
    if (out.some((o) => o.toLowerCase() === k.toLowerCase())) continue;
    picked.push([a, b]);
    out.push(k);
  }
  return out;
}

// ---- alerts

/// The alert button. "unsupported": the browser can't show a notification from a page (none at all, or only through a
/// service worker, as Chrome on Android, which this site does not register); "denied": the reader (or the browser) blocked
/// them for this site, and only the browser's own settings can undo that, so the button says so and offers nothing.
export type AlertUi = "unsupported" | "denied" | "on" | "off";
export function alertUi(permission: string | null | undefined, enabled: boolean): AlertUi {
  if (permission !== "granted" && permission !== "denied" && permission !== "default") return "unsupported";
  if (permission === "denied") return "denied";
  return permission === "granted" && enabled ? "on" : "off";
}
export const ALERT_LABEL: Record<AlertUi, string> = {
  off: "Alert me when a family wakes up",
  on: "Alerts on",
  denied: "Notifications are blocked for this site",
  unsupported: "This browser can't show notifications",
};
export const ALERT_TITLE: Record<AlertUi, string> = {
  off: "A browser notification when a family starts buying far above its normal level, while this site is open in a tab",
  on: "Notifications are on while this site is open in a tab. Click to turn them off.",
  denied: "Allow notifications for this site in your browser's settings to use alerts.",
  unsupported: "This browser can't show notifications from this site.",
};

/// When each parent was last notified (unix s). Read from storage, so anything that is not a time is dropped.
export type AlertMemo = Record<string, number>;
export function parseAlertMemo(raw: string | null | undefined): AlertMemo {
  const out: AlertMemo = {};
  if (!raw) return out;
  try {
    const o = JSON.parse(raw) as unknown;
    if (o && typeof o === "object" && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) if (finite(v)) out[k] = v;
  } catch { /* a broken value is an empty memo */ }
  return out;
}
/// Whether a wake-up of `mint` gets a notification now: not when one was shown for that parent less than `gapS` ago.
export const alertDue = (memo: AlertMemo, mint: string, nowS: number, gapS = ALERT_GAP_S): boolean =>
  !(finite(memo[mint]) && nowS - memo[mint] < gapS && nowS >= memo[mint]);
/// The memo after a notification for `mint`: entries older than the gap are dropped, so it stays small.
export function noteAlert(memo: AlertMemo, mint: string, nowS: number, gapS = ALERT_GAP_S): AlertMemo {
  const out: AlertMemo = {};
  for (const [k, v] of Object.entries(memo)) if (nowS - v < gapS && v <= nowS) out[k] = v;
  out[mint] = nowS;
  return out;
}
/// Only an alert sent in the last 30 min is notified (a reconnecting stream, or a clock far off, must not bring up an
/// old one). Measured from `alertedAt` when the server sends it: a family that started without an alert gets its one
/// alert later, and by its start time that alert would be dropped here.
export const wakeFresh = (e: Pick<WakeEvent, "startedAt" | "alertedAt">, nowS: number): boolean => {
  const at = finite(e.alertedAt) ? e.alertedAt : e.startedAt;
  return finite(at) && nowS - at < 1800;
};
/// The notification: "$NVDAx is waking up · buying 14x its normal", with the buyers as its body.
export function alertText(e: WakeEvent): { title: string; body: string } {
  const p = e.parent;
  const name = p.symbol ? `$${p.symbol}` : p.name || short(p.mint);
  return { title: `${name} is waking up · buying ${ratioX(e.ratio)} its normal`, body: `${plural(whole(e.buyers5m), "buyer")} in 5 min across its coins` };
}
// ---- story updates (a server with NARRATIVE_UPDATES=on): what a long story's latest development was, when, how many
// coins it brought, and what came before. Facts recorded by the server (times, counts, who posted); the words are a
// post line's. The update line and its list never say "back", "reviving" or "hot"; the Back pill (cueView, a server
// with STORY_CUES=on) states a counted quiet spell in days, nothing more (owner decision, Fable plan step 6).

/// One update as the page draws it: `when` "2 h ago" (relTime), `text` what happened (else its subject, else ""),
/// `who` "@handle" and `href` its post on x.com (rebuilt from the id; null without a post or a handle), `coins` "3 coins".
export type UpdateItem = { key: string; at: number; when: string; text: string; who: string | null; href: string | null; coins: string };
/// The quiet line under a story's header: "Update 2 h ago · 9 new coins · story since Nov 27"; `items` its updates,
/// oldest first (the earlier ones reversed, then the latest), for the list it opens.
export type UpdatesView = { line: string; title: string; items: UpdateItem[] };
const UPDATE_TEXT_MAX = 200;
function updateItem(u: unknown, nowS: number, i: number): UpdateItem | null {
  if (!u || typeof u !== "object") return null;
  const { at, subject, happened, post, coins } = u as Partial<StoryUpdate>;
  if (!finite(at)) return null;
  const said = (s: unknown) => (typeof s === "string" ? plainText(s).slice(0, UPDATE_TEXT_MAX) : "");
  const p = post && typeof post === "object" && typeof post.id === "string" ? post : null;
  const h = p && typeof p.handle === "string" && HANDLE_OK.test(p.handle) ? p.handle : null;
  const href = p ? safePostUrl(p.id) : null;
  return { key: `${at}:${i}`, at, when: relTime(at, nowS), text: said(happened) || said(subject), who: h ? `@${h}` : null, href, coins: plural(whole(coins), "coin") };
}
/// The card's updates as drawn; null without them (an older server, the setting off, a story of one update) or when
/// the latest is not readable.
/// `compact` (the card's Update or Back pill already says when): "12 updates · story since Nov 21", the age said once.
export function updatesView(u: StoryUpdates | null | undefined, nowS: number, opts: { compact?: boolean } = {}): UpdatesView | null {
  if (!u || typeof u !== "object" || !(whole(u.n) >= 2)) return null;
  const latest = updateItem(u.latest, nowS, 0);
  if (!latest) return null;
  const earlier = (Array.isArray(u.earlier) ? u.earlier.slice(0, 4) : []).map((x, i) => updateItem(x, nowS, i + 1)).filter((x): x is UpdateItem => x !== null);
  const coins = whole(u.latest.coins);
  const parts = [`Update ${relTime(latest.at, nowS)}`];
  if (coins > 0) parts.push(plural(coins, "new coin"));
  if (finite(u.since)) parts.push(`story since ${postDate(u.since, nowS)}`);
  const title = `${plural(whole(u.n), "update")} recorded for this story${finite(u.since) ? `, the first on ${postDate(u.since, nowS)}` : ""}. Each update is a group of coins filed after a quiet spell of 6 h or more.`;
  const line = opts.compact ? [plural(whole(u.n), "update"), ...(finite(u.since) ? [`story since ${postDate(u.since, nowS)}`] : [])].join(" · ") : parts.join(" · ");
  return { line, title, items: [...earlier.reverse(), latest] };
}
// ---- the "why now" pill (a server with STORY_CUES=on; Fable plan step 6): at most one per story card, after its kind.
// A dot and a word, never colour alone; no red, no "Breaking", no motion. A death is never named: it only makes the
// dot muted (its header already reads in the quiet personal tone).
/// The note a News pill carries (its title, and the opened line's foot for touch screens).
export const NEWS_NOTE = "Linked posts say this. Spore does not check it.";
export const CUE_LABEL_MAX = 24;
const CUE_PILLS = ["news", "back", "update", "new"] as const;
/// A cue as drawn: `text` "News · Watcher.Guru 02:33", `short` the phone form ("News · Watcher.Guru"), `title` the hover
/// note, `speak` what a screen reader hears (short, ending in a full stop: "Update 10 h ago.", "Back after 11 days quiet."; News keeps its note),
/// `quiet` a death (muted dot). Null for no cue, an unknown pill, a cue past its `until`, or a missing part.
export type CueView = { pill: StoryCue["pill"]; quiet: boolean; text: string; short: string; title: string; speak: string };
/// A curated source's name for the pill: plain text without the word "Breaking" (owner rule: "BBC Breaking News" reads
/// "BBC News"), cut at a word boundary to CUE_LABEL_MAX characters (whole characters, never half an emoji) with "…".
function cueLabel(raw: string): string {
  const t = plainText(raw).replace(/(?<![\p{L}\p{N}])breaking(?![\p{L}\p{N}])/giu, " ").replace(/\s+/g, " ").replace(/^[\s:·,.|-]+|[\s:·,|-]+$/gu, "");
  const ch = Array.from(t);
  if (ch.length <= CUE_LABEL_MAX) return t;
  const cut = ch.slice(0, CUE_LABEL_MAX - 1).join("");
  const sp = ch[CUE_LABEL_MAX - 1] === " " ? cut.length : cut.lastIndexOf(" "); // a word ending at the cut stays whole
  return `${(sp >= 6 ? cut.slice(0, sp) : cut).replace(/[\s.,;:·-]+$/u, "")}…`;
}
const hhmm = (t: number) => new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
/// "02:33" on the visitor's own day, else "Dec 2 23:40" (local time).
function cueClock(at: number, nowS: number): string {
  const d = new Date(at * 1000), n = new Date(nowS * 1000);
  const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return same ? hhmm(at) : `${MONTHS[d.getMonth()]} ${d.getDate()} ${hhmm(at)}`;
}
/// "10 h", "6 min", "1 min" at the least (never "now"): relTime without "ago" (the pill's window is a day, so never days).
const ageShort = (at: number, nowS: number): string => { const r = relTime(at, nowS); return r === "just now" ? "1 min" : r.replace(/ ago$/, ""); };
export function cueView(cue: unknown, nowS: number): CueView | null {
  if (!cue || typeof cue !== "object") return null;
  const c = cue as Partial<StoryCue>;
  if (typeof c.pill !== "string" || !(CUE_PILLS as readonly string[]).includes(c.pill) || !finite(c.until) || !finite(nowS) || nowS >= c.until) return null;
  if (c.pill === "news") {
    const e = c.event;
    if (!e || typeof e !== "object") return null;
    const s = e.source && typeof e.source === "object" ? e.source : null;
    const label = s && typeof s.label === "string" ? cueLabel(s.label) : "";
    // a handle with "Breaking" in it is left out (cutting the word would name another account): the clock alone
    const name = label || (s && typeof s.handle === "string" && HANDLE_OK.test(s.handle) && !/breaking/i.test(s.handle) ? `@${s.handle}` : "");
    const at = s && finite(s.at) ? s.at : finite(e.setAt) ? e.setAt : null;
    const short = name ? `News · ${name}` : "News";
    const when = at !== null ? cueClock(at, nowS) : "";
    const text = name ? `${short}${when ? ` ${when}` : ""}` : when ? `News · ${when}` : "News";
    return { pill: "news", quiet: e.type === "death", text, short, title: NEWS_NOTE, speak: `${text}. ${NEWS_NOTE}` };
  }
  const f = c.fresh;
  if (!f || typeof f !== "object" || !finite(f.at)) return null;
  const ago = relTime(f.at, nowS) === "just now" ? "1 min ago" : relTime(f.at, nowS);
  if (c.pill === "update") {
    const coins = whole(f.coins);
    const text = `Update · ${ageShort(f.at, nowS)}`;
    return { pill: "update", quiet: false, text, short: text, speak: `Update ${ago}.`, title: `Latest update ${ago}${coins > 0 ? `, ${plural(coins, "new coin")}` : ""}. An update is a group of coins filed after a quiet spell of 6 h or more.` };
  }
  if (c.pill === "back") {
    const d = whole(f.quietDays);
    if (d < 1) return null;
    const text = `Back after ${d} d`;
    return { pill: "back", quiet: false, text, short: text, speak: `Back after ${plural(d, "day")} quiet.`, title: `No coins were filed in this story for ${plural(d, "day")} before its latest update, ${ago}.` };
  }
  return { pill: "new", quiet: false, text: "New", short: "New", speak: "New.", title: `The first coin of this story launched ${ago}.` };
}
/// Whether a subject line opens (it has a post, words or a quoted post): only then can a touch screen read a News pill's
/// note (the opened body's foot), so a News pill is drawn only on a line that opens (cueShown).
export const lineOpens = (L: SubjectLine | null | undefined): boolean => !!L && !!(L.href || L.words || L.quoted);
/// The pill a card draws: none on a story that left the read; a News pill only on a subject line that opens.
export function cueShown(cue: unknown, nowS: number, { left = false, line = null }: { left?: boolean; line?: SubjectLine | null } = {}): CueView | null {
  if (left) return null;
  const v = cueView(cue, nowS);
  return v && v.pill === "news" && !lineOpens(line) ? null : v;
}
/// "Also about Trump: <title>": the other stories on the page about the same subject, with the card key to go to.
/// `about`: the card's own "about" words (its kind's), "" when it has none.
export type AlsoAboutItem = { key: string; text: string };
/// A card's old post as drawn (StoryCard.earlier): "Earlier, 19 d ago: Jensen Huang: Poster proposes ...", or without a
/// stored line "Earlier post, 19 d ago"; `who` the poster's @handle linked to the post on X (`href`, a checked id only).
export type EarlierView = { text: string; who: string | null; href: string | null; title: string };
export const EARLIER_TITLE = "This story's post is older. The coins bought now launched after it and do not link it, so they lead.";
/// The card's "Earlier" line; null without one (an older server) or without a time.
export function earlierView(e: StoryCard["earlier"], nowS: number): EarlierView | null {
  if (!e || typeof e !== "object" || !finite(e.at)) return null;
  const said = (s: unknown) => (typeof s === "string" ? plainText(s).slice(0, UPDATE_TEXT_MAX) : "");
  const s = said(e.subject), h = said(e.happened);
  const when = relTime(e.at, nowS);
  const what = s && h ? `${s}: ${h}` : h || s;
  const who = typeof e.handle === "string" && HANDLE_OK.test(e.handle) ? `@${e.handle}` : null;
  return { text: what ? `Earlier${when ? `, ${when}` : ""}: ${what}` : `Earlier post${when ? `, ${when}` : ""}`, who, href: safePostUrl(e.postId), title: EARLIER_TITLE };
}
export function alsoAboutView(list: StoryAlsoAbout[] | null | undefined, about: string | null | undefined): AlsoAboutItem[] {
  if (!Array.isArray(list)) return [];
  const a = typeof about === "string" ? plainText(about).slice(0, KIND_ABOUT_MAX) : "";
  const out: AlsoAboutItem[] = [];
  for (const x of list.slice(0, 2)) {
    if (!x || typeof x !== "object" || typeof x.key !== "string" || !x.key) continue;
    const t = typeof x.title === "string" ? plainText(x.title).slice(0, 120) : "";
    if (!t) continue;
    out.push({ key: x.key, text: a ? `Also about ${a}: ${t}` : `Also about the same subject: ${t}` });
  }
  return out;
}
