// The server's `post` event (POST_PUSH=on, server lib/post-push.mjs): a linked X post's answer was just stored. It carries
// the post id's digits and, when Discover's New list waited for it, the mints of the coins that link it; never the post's
// words (those come with the next read, as ever). A page that shows the post (or one of the coins) reads once more instead
// of waiting for its next poll; a server that never sends it (POST_PUSH off or shadow) leaves every page as it was.
// Pure: no DOM, no network (test/post-push.test.mts).
import type { Narrative } from "./api";

export type PostEvent = { id: string; mints?: string[] };
/// One read at most per this long per list, however many posts land.
export const POST_READ_GAP_MS = 500;

const POST_ID = /^[1-9]\d{0,18}$/;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/// The event's body, checked: null for anything that is not a post id (and mints that are no mint are dropped).
export function parsePostEvent(x: unknown): PostEvent | null {
  if (!x || typeof x !== "object") return null;
  const o = x as { id?: unknown; mints?: unknown };
  if (typeof o.id !== "string" || !POST_ID.test(o.id)) return null;
  const mints = Array.isArray(o.mints) ? o.mints.filter((m): m is string => typeof m === "string" && MINT.test(m)).slice(0, 20) : [];
  return mints.length ? { id: o.id, mints } : { id: o.id };
}

/// Whether the coin page's launch timeline of `mint` (`n`: what is on screen) shows post `ev.id`, or `ev` names the coin.
export function narrativeWants(n: Narrative | null | undefined, mint: string | null, ev: PostEvent): boolean {
  if (mint && ev.mints?.includes(mint)) return true;
  if (!n) return false;
  const rows = [...(n.events ?? []), ...(n.own ? [n.own] : []), ...(n.under?.event ? [n.under.event] : [])];
  return rows.some((r) => r && r.id === ev.id);
}

type Has = { k?: number; text?: string } | null | undefined;
type TrendRowLike = { mint: string; has?: Has };
type TrendCardLike = { post?: { id?: string } | null; quoted?: { id?: string } | null; chain?: { id?: string } | null; coins: TrendRowLike[] };
/// A row that says its post is being read or not read yet (lib/coin-lines linkFact's k 1 and 2; "cannot be read" is no wait).
const waitsPost = (h: Has): boolean => !!h && (h.k === 1 || (h.k === 2 && typeof h.text === "string" && !/cannot be read$/u.test(h.text)));
/// Whether Discover's Trending list (`v`: what is on screen) shows post `ev.id` (a card's post, the post it quotes) or a
/// coin `ev` names; while one of its rows waits for an unread post whose id the page does not know, any post counts.
export function trendingWants(v: { cards: TrendCardLike[]; loose: TrendRowLike[] } | null | undefined, ev: PostEvent): boolean {
  if (!v) return false;
  const mints = new Set(ev.mints ?? []);
  for (const c of v.cards) {
    if (c.post?.id === ev.id || c.quoted?.id === ev.id || c.chain?.id === ev.id) return true;
    for (const r of c.coins) if (mints.has(r.mint) || waitsPost(r.has)) return true;
  }
  return v.loose.some((r) => mints.has(r.mint) || waitsPost(r.has));
}

/// `fn` at most once per `gapMs`: a call within the gap is put off to its end (one call however many came), never
/// dropped. `cancel` forgets a call put off (a page that left).
export function throttled(fn: () => void, gapMs = POST_READ_GAP_MS, clock: { now?: () => number; later?: (f: () => void, ms: number) => unknown; clear?: (t: unknown) => void } = {}): (() => void) & { cancel: () => void } {
  const now = clock.now ?? Date.now, later = clock.later ?? ((f, ms) => setTimeout(f, ms)), clear = clock.clear ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let last = -Infinity, timer: unknown = null;
  const run = () => { timer = null; last = now(); fn(); };
  const call = () => {
    if (timer !== null) return;
    const wait = last + gapMs - now();
    if (wait <= 0) run(); else timer = later(run, wait);
  };
  return Object.assign(call, { cancel: () => { if (timer !== null) { clear(timer); timer = null; } } });
}
