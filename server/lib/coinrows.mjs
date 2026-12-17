// Coin rows (GET /api/discover, /api/discover/:mint, /api/trending): the one row shape every Discover list shows a
// coin in, with its live numbers over a chosen timeframe (1m/5m/30m/1h), a 60-minute price line and its safety facts.
// The owner compared Discover with three popular trading terminals and asked for these numbers per row; a backtest
// found that "people still buying right now" is the one fact that marked moves that kept going (most coins that jump
// give it back within hours), so `/api/trending` ranks by buyers over the timeframe, never by price change.
// The rows state what was measured; nothing here says a coin will rise or is safe.
//
// What trending ranks by (a review of Nov 15-20 2026, each rule replayed over the stored trades by a second reader):
// - `holding`: the wallets that bought ($1+) in the window and have not sold that coin since their first buy in it.
//   Ranked by every buyer, a quarter of the 5m top 20 was a launch burst of wallets already out again; ranked by
//   holding about 3.6 of 20 rows swap, and the rows that leave had under 3 buyers ten minutes later in 79-82 % of cases.
//   It is only "bought and not sold in this window": wallets that never sell (a bundle) lose nothing, and one partial
//   sell takes a wallet out. Judged by the trades' own times, not the order they arrived in: rows read back from the
//   chain (model.storeFilled) are older than trades already held, and an older sale must not cancel a later buy.
// - 30m and 1h: every coin with a $1+ buyer in that window, ranked by its buyers in that window (Nov 30 2026: the owner
//   asked that each window list what was bought in it; the earlier rule, 3+ buyers in the last 5 minutes to enter and 1+
//   to stay, made the 30m and 1h lists the 5m list again). Coins nobody is buying any more rank by what they had.
// - 1m: only coins with FLOOR_1M+ buyers in the last 60 s, so the list may be shorter than 50 (the bottom 30 rows
//   were coins with one or two buyers). It does not make the 1m list steadier; a 60 s window reshuffles by nature.
//
// The feed: every live trade (model.recordTrade) and the boot seed's rows of the last hour are kept in memory, in
// arrival order, as one small object each, for HOLD_S (an hour and a minute): O(1) amortized per trade (pushed once,
// let go from the head once). At most HOLD_MAX are held; past that the oldest leaves early (health `capped`), which
// only shortens what the numbers can see (p0 and the line's start then come from sqlite, below).
// Why memory and not sqlite: a pass over an hour of rows through a better-sqlite3 iterator holds the connection for
// the whole pass, so it could not be sliced without blocking every other query in between.
//
// The numbers: ONE pass over the held trades (sliced, lib/sliced.mjs: a yield every 1 024 trades) builds, per coin
// that traded in the held hour, the four timeframes at once (volume, buys, sells, distinct $1+ buyers, the first price
// in it and the last price at or before its start) and the 2-minute closes of the price line. One pass for all four is
// no more work than the 1 h pass alone, and every list on every timeframe reads the same snapshot, held SNAP_TTL_MS and
// shared by the askers that come together. A body (trending here, the wake-up list in lib/wakeups.mjs) is built once
// per snapshot and served as long as that snapshot is the current one: there is one cache level, so a body is never
// older than SNAP_TTL_MS (a body cached 5 s over a snapshot cached 5 s could be 10 s old on a 60 s window). A timeframe is the trailing window (now - tf, now] (unix s, server clock),
// like the wake rule's trailing window. Prices a row needs from before the held hour (its p0 when it did not trade in
// the hour before the timeframe started, the line's carry-in) are one indexed sqlite read each, only for rows listed,
// memoized in the snapshot.
//
// Memory: the held trades (one object each, about 80 bytes, at most HOLD_MAX) and the latest snapshot (per coin traded
// in the hour: 4 small counters and two 30-slot Float64Arrays; the per-timeframe wallet Maps (one number per wallet that
// bought or sold the coin in the window) are dropped when the pass ends), and the first stored trade time of undated
// coins listed (at most FIRST_MAX numbers).
import { performance } from "node:perf_hooks";
import { runSliced, drain } from "./sliced.mjs";
import { MIN_USD, EXISTING_S, r1, r2, byMint } from "./rowshared.mjs";
import { units } from "./pricing.mjs";
import { SOL_MINT } from "./jupiter.mjs";
import { imageProxyUrl } from "./meta.mjs";
import { postOf, postUrl, postTime, xAccountOf } from "./narrative.mjs";
import { serverLine, wordCount, THIN_WORDS, CAPS as LINE_CAPS, ONE_FLAGS } from "./post-lines.mjs";
import { groupStories, groupStoriesGen } from "./stories.mjs";
import { StoryMemory } from "./story-memory.mjs";
import { storyGateGen } from "./story-gate.mjs";
import { launchWords } from "./word-bursts.mjs";
import { loadSubjects, TABLE_URL } from "./subjects.mjs";
import { coinStoryLine, headerLine, lineVisual, linkFact, newStoryLine, burstHeader, twinHeader, NO_STORY, nameOnly, thinLine, loreLine, lorePlaceholder, linkKindOf, honestFact, headerQuote, quoteRefusal } from "./coin-lines.mjs";
import { sideFact, pairDenied, LORE_MODES, LORE_RING, LORE_RUNGS, NO_STORY_TOLD, NO_STORY_TOLD_YET, NO_STORY_OF_ITS_OWN, PAIR_CARDS_MAX } from "./lore.mjs";
import { siteUrlOf, siteLoreText } from "./site-meta.mjs";
import { hasPicture } from "./xposts.mjs";
import { burstStems, nameWords, textStems } from "./burst-links.mjs";
import { diffGroupings } from "./story-links.mjs";
import { headerInput, fallbackTitle, sharesWord } from "./story-headers.mjs";
import { LATEST_SLACK_S } from "./story-updates.mjs";
import { buyerTimes } from "./tag-timing.mjs";
import { subjectKeyOf, standingKey } from "./subject-join.mjs";
import { entityKey } from "./entities.mjs";
import { cardCue, eventIsDeath } from "./story-cues.mjs";
import { waveCards, topicHourRows, WaveMemory, HISTORY_DAYS, STANDING, standingSet } from "./wave-cards.mjs";
import { ThemeLinks } from "./themes.mjs";
import { inTrending } from "./trend-gate.mjs";
// A post's line or quote is checked for a picture's description without the figure shape: its subject doing something
// is the post's event (lib/coin-lines.mjs lineVisual).
const POST_VISUAL = Object.freeze({ figure: false });

/** The timeframes a list can be asked over (s), in the order the snapshot keeps them. */
export const TF_S = Object.freeze({ "1m": 60, "5m": 300, "30m": 1800, "1h": 3600 });
export const TF_KEYS = Object.freeze(Object.keys(TF_S));
export const TF_DEFAULT = "5m";
/** The same-name cards' counted lines (lib/coin-lines.mjs twinHeader) set in a build: a story's server header keeps off them (#storyHeader). */
const TWIN_LINES = new WeakSet();
/** Lines taken as they are from a post's stored line in a build (#cardLineOf, #viaPostLine) → that post's id (KIND_NEWS). */
const POST_LINES = new WeakMap();
/** HEADER_ONE: rows remembered per list for health coinRows.headerOne, the examples kept, the reasons counted. */
const H1_ROWS = 3_000, H1_RING = 30;
const H1_REASONS = Object.freeze(["caps", "wordList", "colon", "cutByLink", "picture", "promise", "other"]);
/** LORE_FALLBACK: a row of a build → `{ old, next, rung, trimmed }` (its line or `has` before and after the lore ladder; #loreNew, #loreRow), for the health counts. */
const LORE_ROWS = new WeakMap();
/**
 * KIND_NEWS (docs/KIND-TAG-SPEC.md Part A): a headline that is a post line is News when the post's line was stored as kind
 * "event" (never "announce", "claim", "pitch", "personal"), under line rules NEWS_RULES_MIN or later (rows from before the
 * "announce" kind are not trusted), and the post is under NEWS_AGE_S old.
 */
export const NEWS_RULES_MIN = 4, NEWS_AGE_S = 86_400;
/** Whether a stored post line `stored` (`{ kind, rulesV }`, PostLines storedOf) of a post made at `at` (unix s) is News at `nowS`. */
export function newsLine(stored, at, nowS) {
  return stored?.kind === "event" && Number.isInteger(stored.rulesV) && stored.rulesV >= NEWS_RULES_MIN && Number.isFinite(at) && nowS - at < NEWS_AGE_S;
}
/** The price line: 30 steps of 2 minutes, the last one the step now is in. */
export const SPARK_STEP = 120, SPARK_N = 30;
/** Trades held (s back from now; the hour plus a minute of block-time slack), and at most this many. */
export const HOLD_S = 3660, HOLD_MAX = 250_000;
/** A snapshot and a trending body are served this long. */
export const SNAP_TTL_MS = 5_000;
/**
 * Early builds (the narrative tagger on the local model, NarrTags.earlyBuyers): when a coin's live trades bring its Nth
 * distinct wallet with a $1+ buy (N from the tagger, PAGE_MIN_BUYERS), the stories view last asked for is rebuilt as soon
 * as the snapshot may be (SNAP_TTL_MS), not at the next visitor's request, so the page's coins reach the tagger through
 * the page's own offer (its filters, cards and limits) about as soon as they count (Dec 2: 5th buyer -> offered median
 * ~10 s, only on a visitor's request). Counted from a coin's first such buy, for HOLD_S; at most EARLY_MAX coins counted
 * at once (the oldest let go); a build at most every SNAP_TTL_MS, at least EARLY_BUILD_MIN_MS after the trigger.
 */
export const EARLY_MAX = 20_000, EARLY_BUILD_MIN_MS = 250;
/**
 * Stale-while-revalidate (Nov 29 2026: /api/stories took 1-15 s whenever its snapshot had aged past SNAP_TTL_MS, all of
 * it waiting for the snapshot and the grouping on a busy scheduler): a trending or stories body built from an older
 * snapshot is served at once while it is younger than this, and the rebuild runs in the background for the next ask.
 * Only for the callers that ask for it (`{ stale: true }`: the HTTP routes); everyone else waits for the current body.
 * The age counts from when the body was installed (its build finished), not from its snapshot: a slow build (several
 * seconds to ~18 s on a busy scheduler) would otherwise land already mostly stale and the next asks would wait again.
 */
export const STALE_MS = 20_000;
/** POST_PUSH=on (CoinRows postStored): a stories body built this recently is being read; an older one waits for its next read. */
export const PUSH_VIEW_MS = 60_000;
/** Whether a stories build (`input`: its storyIn entry; `body`: what it served) shows post `id`: a row links it, or a card's post, quoted post or chain is it. */
export function storyShowsPost(input, body, id) {
  if (input?.ids) for (const v of input.ids.values()) if (v === id) return true;
  for (const c of body?.cards ?? []) if (c?.post?.id === id || c?.quoted?.id === id || c?.chain?.id === id) return true;
  return false;
}
/** The hard cap on a stale body's data: its snapshot is never older than this when served (a build slower than STALE_MS waits). */
export const STALE_SNAP_MAX_MS = 60_000;
export { MIN_USD };
/** Below this market cap (USD) a coin is dust and left out of every list (an unknown cap is not dust). */
export const DUST_USD = 1_000;
/** Trending: rows at most, and candidates looked at most (most buyers first: a coin's first creator check may read sqlite). */
export const TREND_MAX = 50, TREND_SCAN = 400;
/**
 * Stories (GET /api/stories): candidate rows grouped at most, most buyers over the timeframe first (every 5m and 30m
 * candidate, ~300 on a busy hour; every 1h candidate up to ~1 500 on a busy hour; past the cap only the least-bought
 * coins are left out and `hidden.rows` says how many), and candidates looked at most (a dust or creator-fact coin is
 * looked at and dropped). Measured on a synthetic busy hour (1h, 1 500 candidates, tags, posts, links and bursts on):
 * ~70 ms CPU warm, ~170 ms cold, longest step 22-37 ms (the grouping), 1.8 MB body (52 KB brotli).
 */
export const STORY_ROWS = 1_500, STORY_SCAN = 3_000;
/**
 * What a stories build spends on, by rank (the one list of cards and single coins), counted per kind of entry so the
 * paid work stays as it was when a body listed 20 cards and 30 coins: the first SPEND_CARDS cards in rank order may
 * offer their post to the post lines, ask for a story header, go to the tagger's batched reads, queue holder reads and
 * ask their coins' lines again; the first SPEND_LOOSE single coins in rank order may queue holder reads and ask their
 * line again. The first HOT_ROWS candidate rows go to the head of the tagger's line and may queue their post's text.
 * The rest of the list is built from memory and stored rows only.
 */
export const SPEND_CARDS = 20, SPEND_LOOSE = 30, HOT_ROWS = 150;
/**
 * Discover's own post reads at full priority (lib/xposts.mjs: not stopped at half the day as `low` asks are): the posts
 * of the first FIRST_ROWS rows by buyers, and any post two or more of the HOT_ROWS link (a launch wave on one post).
 * They leave POST_RESERVE requests of the day to the coin pages and wake-ups. On Dec 3 the low half ran out at 13:00 UTC
 * and no new coin's post was read after it, while the other half went unused.
 */
export const FIRST_ROWS = 40, POST_RESERVE = 150;
/**
 * Old heads (#staleHead): a card whose post is OLD_POST_S or more old, while FRESH_SHARE or more of its coins' buyers
 * of the last 5 minutes are in coins launched in the last FRESH_COIN_S that do not link that post, is led by those
 * new coins' own lines; the old post's line is carried as `earlier` (the page's "Earlier" line), never as the header.
 * The same age as the event layer's (EVENT_HEADER_MAX_AGE_S, lib/story-events.mjs sourceMaxAgeS).
 */
export const OLD_POST_S = 86_400, FRESH_COIN_S = 7_200, FRESH_SHARE = 0.5;
/** Trending over 1m lists only coins with this many distinct $1+ buyers in the last 60 s. */
export const FLOOR_1M = 5;
/** A row is `thin` when its market cap is at least THIN_MCAP_USD and over THIN_RATIO times its real liquidity. */
export const THIN_MCAP_USD = 1_000_000, THIN_RATIO = 100;
/** First stored trade times remembered for undated coins, at most. */
export const FIRST_MAX = 20_000;
/** A header's deployer: launches counted over this many seconds back; a creator's count is kept LAUNCH_TTL_MS (and while its set of coins keeps its size), at most LAUNCH_MAX creators. */
export const LAUNCH_S = 86_400, LAUNCH_TTL_MS = 60_000, LAUNCH_MAX = 2_000;
/** A wallet's packed times (tfAgg): seconds past the window start, capped under OFF_N (the longest window is 3 600 s plus block-time slack). */
const OFF_N = 8192;
/** Added to a wallet's packed times (each under OFF_N x OFF_N) once it made a $1+ sale in the window. */
const SOLD_BIG = OFF_N * OFF_N;
/** topic_hours (WAVE_CARDS) keeps this many seconds of hours. */
const TOPIC_KEEP_S = 30 * 86_400;
/** The gate timer skips its build when a visitor's 5-minute build made the verdicts this many seconds ago or less. */
const GATE_REUSE_S = 55;
/** sqlite prices memoized per snapshot, at most. */
const MEMO_MAX = 4_096;
const NF = TF_KEYS.length;
/** The 30-minute window's place in a coin's counters (the tagger's careful reads count a coin's recent buyers there). */
const I30 = TF_KEYS.indexOf("30m");

const sig6 = (x) => Number(x.toPrecision(6));
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/**
 * One coin's counters over one timeframe while the pass runs: `bv` the USD of its buys (`v` is buys and sells), `w`
 * wallet -> its earliest $1+ buy and its latest sale in the window, as seconds past the window's start packed into one
 * number (buy x OFF_N + sale, 0: none; SOLD_BIG on top once it sold for $1+), so no object per wallet. `buyers` the
 * wallets with a buy, `sellers` those with a $1+ sale (MIN_USD, as a buyer's buy, so the two compare), `holding` those with
 * no sale at or after it (a later buy does not bring a wallet back; a sale in the same second counts as after). Both
 * are kept as the trades come, in any order. The Map is dropped when the pass ends.
 */
function tfAgg() { return { v: 0, bv: 0, buys: 0, sells: 0, w: null, buyers: 0, sellers: 0, holding: 0, ft: Infinity, fp: null, bt: -Infinity, bp: null }; }

/** Whether a row's coin is dust: a known market cap under DUST_USD. */
export const isDust = (row) => row.mcapUsd != null && row.mcapUsd < DUST_USD;

/** Live stories (NARRATIVE_LIVE): the most narrative ids one build hands the tagger, and how often (ms) at most. */
export const LIVE_IDS = 60, LIVE_EVERY_MS = 60_000;
/** Story updates (NARRATIVE_UPDATES): the most other cards of the same subject a card links (`alsoAbout`). */
export const ALSO_ABOUT_MAX = 2;
/**
 * The title an `alsoAbout` entry gives card `c` (its subject `about` shared with the linking card): its header's title
 * when that names more than the shared subject, else its narrative's title (a header with updates is named by the
 * subject itself, which would not tell the two affairs apart), else null.
 */
export function alsoAboutTitle(c) {
  const fold = (s) => (typeof s === "string" ? s.trim().toLowerCase() : "");
  const about = fold(c?.narrative?.about), st = fold(c?.story?.title) ? c.story.title : null;
  if (st && fold(st) !== about) return st;
  const nt = fold(c?.narrative?.title) ? c.narrative.title : null;
  return nt || st || null;
}
/**
 * Post links (NARRATIVE_UPDATES, display only): a post-keyed card links the listed card that holds the narrative ("n:<id>",
 * as its key or one of its `keys`) holding most of its read (tagged) coins, when at least POST_LINK_MIN_COINS of them and
 * at least POST_LINK_SHARE of its read coins sit in that one narrative (a tie for the most: no link); with `aboutOf`, coins
 * are counted by their narrative's subject (about), so one person's several narratives count as one, and the link goes
 * to that subject's listed narrative card holding most of them, else its biggest listed card; that card links the
 * post card back. A post card that holds the narrative itself (in its own `keys`) links nothing. Nothing is merged.
 * Note: lib/stories.mjs step 4 joins every coin carrying a narrative's label into one card, so a post card next to a card
 * of that narrative keeps only a coin the chaining guard cut from it (one per group, copies folded): on the grouping's own
 * output (the same tags) it does not fire with POST_LINK_MIN_COINS = 2 (test/coinrows-postlinks.test.mjs, the grouping case).
 */
export const POST_LINK_MIN_COINS = 2, POST_LINK_SHARE = 0.6;

/**
 * Event headers (EVENT_HEADERS, Fable plan step 5; lib/story-events.mjs eventHeader): for EVENT_HEADER_HOLD_S after a
 * row was sourced its header leads (over a model's, a group's, a burst's or the server's header) on the cards tied to
 * it by the source post or its coins, and on one card tied by subject (eventLeads: the named-thing card, else the
 * narrative card with the most buyers), except a card (a narrative's, or a subject's with SUBJECT_UPDATES) whose latest
 * story update is newer than the source.
 * Other cards tied by subject, and every tied card after the hold, get it only when their line is not a model's. None
 * after EVENT_HEADER_MAX_AGE_S from the post's own time (or the sourcing): "reports" is no longer news by then.
 */
export const EVENT_HEADER_HOLD_S = 21_600, EVENT_HEADER_MAX_AGE_S = 86_400;
/**
 * How `card` is tied to event header `h` (StoryEvents.headers(); `h.subjectKey` its subject's key, lib/subject-join.mjs
 * subjectKeyOf), or null: "post" (the card shows the source post, or is keyed by it), "coins" (2+ of its coins link the
 * source post: `ids` mint → post id; one coin is never enough), "subject" (a narrative card whose about, or a named-thing
 * card whose name, has the same subject key: 2+ words with a strong word, never a standing figure; `subjectOf(text)` →
 * key or ""). Never a burst stem, an alias alone, a shared handle or one loose word. Pure.
 */
export function eventTie(card, h, ids, subjectOf) {
  if (!card || !h?.postId) return null;
  if (card.key === h.postId || card.post?.id === h.postId) return "post";
  let n = 0;
  for (const r of card.coins ?? []) if (ids?.get?.(r?.mint) === h.postId && ++n >= 2) return "coins";
  const sk = h.subjectKey;
  if (!sk || typeof subjectOf !== "function") return null;
  const key = String(card.key ?? "");
  if (/^n:\d+$/.test(key) && typeof card.narrative?.about === "string" && card.narrative.about.trim() && subjectOf(card.narrative.about) === sk) return "subject";
  if (/^e:\d+$/.test(key) && typeof card.entity?.name === "string" && card.entity.name.trim() && subjectOf(card.entity.name) === sk) return "subject";
  return null;
}
/** Whether event header `h` is still news at `nowS`: EVENT_HEADER_MAX_AGE_S from the post's own time, else the sourcing. */
export function eventFresh(h, nowS) {
  const t0 = Number.isFinite(h?.postedAt) ? Math.min(h.postedAt, h.sourcedAt ?? h.postedAt) : h?.sourcedAt;
  return Number.isFinite(t0) ? nowS - t0 < EVENT_HEADER_MAX_AGE_S : false;
}
/**
 * The one card per event header that a subject tie may lead (`cards` in page order, `active` the headers): a named-thing
 * (e:) card first, else the narrative card with the most buyers (the first on ties). `Map` header key → card key. Pure.
 */
export function eventLeads(cards, active, { ids, subjectOf }) {
  const best = new Map(); // header key → { key, rank }
  for (const card of cards ?? []) {
    for (const h of active ?? []) {
      if (eventTie(card, h, ids, subjectOf) !== "subject") continue;
      const rank = String(card.key).startsWith("e:") ? Infinity : Number.isFinite(card.buyers) ? card.buyers : 0;
      const b = best.get(h.key);
      if (!b || rank > b.rank) best.set(h.key, { key: card.key, rank });
    }
  }
  return new Map([...best].map(([k, v]) => [k, v.key]));
}
/**
 * The event headers tied to `card` (`active`: StoryEvents.headers() with `subjectKey`; past EVENT_HEADER_MAX_AGE_S left
 * out), best first (a curated source before an unlisted one, then the later source), and the one EVENT_HEADERS=on would
 * show: the best, when it may be shown (`show`: curated) and leads here (EVENT_HEADER_HOLD_S for a post or coins tie,
 * or a subject tie on `lead`'s card, eventLeads; `upd` the card's story updates, lib/story-updates.mjs cardUpdates, with
 * `latestAt`), else fills a card without a model's line. `{ ties: [{ h, tie }], would: { h, tie } | null }`. Pure.
 */
export function cardEvent(card, active, { ids, subjectOf, nowS, upd = null, lead = null }) {
  const ties = [];
  for (const h of active ?? []) { if (!eventFresh(h, nowS)) continue; const tie = eventTie(card, h, ids, subjectOf); if (tie) ties.push({ h, tie }); }
  if (!ties.length) return { ties, would: null };
  ties.sort((a, b) => Number(b.h.show === true) - Number(a.h.show === true) || (b.h.sourcedAt ?? 0) - (a.h.sourcedAt ?? 0));
  const best = ties[0];
  if (best.h.show !== true) return { ties, would: null };
  const age = nowS - (best.h.sourcedAt ?? nowS);
  const strong = best.tie !== "subject" || lead?.get?.(best.h.key) === card.key;
  let leads;
  // `upd` is only ever a narrative card's, or a subject card's with SUBJECT_UPDATES: either way a newer update keeps its line
  if (age < EVENT_HEADER_HOLD_S && strong) leads = !(Number.isFinite(upd?.latestAt) && upd.latestAt > best.h.sourcedAt);
  else leads = card.line?.by !== "model";
  return { ties, would: leads ? best : null };
}
/**
 * Puts event header `h` on `card` (EVENT_HEADERS=on): its line (the narrative's about as the subject when it has one) and
 * `event` (the source). `by: "model"` on purpose: the sentence after the source is a model's checked post line (and the
 * web reads any other value but "server" as a model's); `card.event` marks that code put the source there.
 */
export function applyEventHeader(card, h) {
  const about = typeof card.narrative?.about === "string" && card.narrative.about.trim() ? card.narrative.about.trim() : null;
  // a death keeps the quiet style: the page draws a "personal" line's subject in the quieter ink (lib/story-cues.mjs eventIsDeath)
  card.line = { subject: about ?? h.subject, happened: h.text, kind: eventIsDeath(h) ? "personal" : "event", by: "model", quote: false, chips: ["ai", "story"] };
  card.event = { source: h.source, handle: h.handle, postId: h.originId ?? h.postId, at: h.sourcedAt, postedAt: h.postedAt ?? null, newsType: h.newsType };
}

/**
 * The title a post card gives an `alsoAbout` entry: its story header's title when a model wrote it or it is more than the
 * poster's handle (a server fallback can be a bare handle, e.g. "cnnbrk"), else its model line, else whose post it is.
 */
export function postLinkTitle(c) {
  const t = typeof c?.story?.title === "string" ? c.story.title.trim() : "";
  const hk = (x) => String(x ?? "").trim().replace(/^@+/, "").toLowerCase();
  if (t && (c.story.by === "model" || hk(t) !== hk(c?.post?.handle))) return t;
  const L = c?.line;
  if (L?.by === "model" && typeof L.subject === "string" && L.subject.trim() && typeof L.happened === "string" && L.happened.trim()) return `${L.subject.trim()}: ${L.happened.trim()}`;
  const h = typeof c?.post?.handle === "string" ? c.post.handle.trim() : "";
  return h ? `Post by @${h}` : null;
}
/**
 * Adds the post links to `cards` in place (after any n:-to-n: links, which stay first; at most `max` entries a card).
 * `narrOf(mint)`: a coin's own stored narrative id, else null. A post card is `kind: "post"` with its post id as key.
 * Returns how many post cards were linked. Pure apart from the cards' `alsoAbout`.
 */
export function linkPostCards(cards, narrOf, { minCoins = POST_LINK_MIN_COINS, share = POST_LINK_SHARE, max = ALSO_ABOUT_MAX, aboutOf = null } = {}) {
  // every listed card under its key, then under each of its member keys (a merged card's `keys`); a key's first card wins
  const byKey = new Map();
  for (const c of cards) if (typeof c?.key === "string" && !byKey.has(c.key)) byKey.set(c.key, c);
  for (const c of cards) for (const k of Array.isArray(c?.keys) ? c.keys : []) if (typeof k === "string" && !byKey.has(k)) byKey.set(k, c);
  const back = new Map();
  let linked = 0;
  for (const c of cards) {
    if (c?.kind !== "post" || !/^\d+$/.test(c.key ?? "")) continue;
    // read coins counted by subject (`aboutOf(mint)`: its narrative's about, folded), else by narrative: one person's
    // tribute and trumpet narratives are one subject; per subject, its narratives by how many of this card's coins they hold
    const n = new Map();
    let read = 0;
    for (const r of c.coins ?? []) {
      const id = narrOf(r?.mint); if (!Number.isInteger(id)) continue;
      const a = aboutOf ? aboutOf(r?.mint) : null, sk = typeof a === "string" && a.trim() ? `a:${a.trim().toLowerCase()}` : `n:${id}`;
      read++;
      let e = n.get(sk); if (!e) n.set(sk, e = { k: 0, ids: new Map() });
      e.k++; e.ids.set(id, (e.ids.get(id) ?? 0) + 1);
    }
    // the subject (or narrative) with the most read coins; a tie for the most links nothing (whatever `share`)
    let best = null, bn = 0, second = 0;
    for (const [sk, e] of n) { if (e.k > bn) { second = bn; best = sk; bn = e.k; } else if (e.k > second) second = e.k; }
    if (best == null || bn === second || bn < minCoins || bn < share * read) continue;
    // the listed card of that subject's narrative holding most of these coins, else of any of its narratives, else (by
    // subject) the biggest listed narrative card of the same about; none when it is this card (the post already sits there)
    let nc = null;
    for (const [id] of [...n.get(best).ids].sort((x, y) => y[1] - x[1])) { const k = byKey.get(`n:${id}`); if (k && k !== c) { nc = k; break; } }
    if (!nc && best.startsWith("a:")) {
      const ab = best.slice(2);
      for (const k of cards) if (k !== c && /^n:\d+$/.test(k?.key ?? "") && typeof k.narrative?.about === "string" && k.narrative.about.trim().toLowerCase() === ab && (!nc || (k.coins?.length ?? 0) > (nc.coins?.length ?? 0))) nc = k;
    }
    const title = nc ? alsoAboutTitle(nc) : null;
    if (!title) continue;
    const own = Array.isArray(c.alsoAbout) ? c.alsoAbout : [];
    if (own.length < max && !own.some((x) => x.key === nc.key)) { c.alsoAbout = [...own, { key: nc.key, title }]; linked++; }
    // the link back only while this card links that one (never one-way from the narrative's side)
    const pt = c.alsoAbout?.some((x) => x.key === nc.key) ? postLinkTitle(c) : null;
    if (pt) { if (!back.has(nc)) back.set(nc, []); back.get(nc).push({ key: c.key, title: pt, k: bn }); }
  }
  for (const [nc, list] of back) {
    const own = Array.isArray(nc.alsoAbout) ? nc.alsoAbout : [];
    const add = list.sort((a, b) => b.k - a.k).filter((x) => !own.some((y) => y.key === x.key)).map(({ key, title }) => ({ key, title }));
    if (own.length < max && add.length) nc.alsoAbout = [...own, ...add].slice(0, max);
  }
  return linked;
}

/**
 * Live stories (NARRATIVE_LIVE, docs/STORY-CONTINUE-SPEC.md stage 1): the narrative ids of the rows a stories body
 * LISTS, the coins of `cards` (in rank order, each card's coins in its order) first, then the `loose` rows, each id
 * once, at most `max`. `tagOf(mint)`: the row's own stored narrative (`{ id }` or null), never a subject's label it may
 * be shown under. Dust rows, copies and candidate rows that were not listed are never looked at. Pure.
 */
export function liveNarrIds(cards, loose, tagOf, max = LIVE_IDS) {
  const out = [], seen = new Set();
  const add = (r) => {
    if (out.length >= max || typeof r?.mint !== "string") return;
    const id = tagOf(r.mint)?.id;
    if (Number.isInteger(id) && !seen.has(id)) { seen.add(id); out.push(id); }
  };
  for (const c of cards ?? []) { for (const r of c?.coins ?? []) add(r); if (out.length >= max) return out; }
  for (const r of loose ?? []) { add(r); if (out.length >= max) break; }
  return out;
}

/**
 * The coins a stories build shows grouped (NARRATIVE_TIMING shown_at): every row of a card with two or more rows, and
 * the row of a one-row card whose key is its own narrative's ("n:<id>", `tagOf(mint)`: its stored narrative or null).
 * Copies stacked under a row are not counted. Loose rows are never grouped.
 */
export function shownMints(cards, tagOf) {
  const out = [];
  for (const card of cards ?? []) {
    const rows = card?.coins ?? [];
    for (const r of rows) {
      if (typeof r?.mint !== "string") continue;
      if (rows.length >= 2) { out.push(r.mint); continue; }
      const id = tagOf(r.mint)?.id;
      if (id != null && card.key === `n:${id}`) out.push(r.mint);
    }
  }
  return out;
}

/** The `tf` query value as a timeframe key, the default when absent, null when it is no timeframe. */
export function parseTf(v) {
  if (v == null || v === "") return TF_DEFAULT;
  return typeof v === "string" && Object.hasOwn(TF_S, v) ? v : null;
}

export class CoinRows {
  /** `model`: the index (read only; its `wakeups` for creator facts, sniper shares and family states); `holders`: lib/holders.mjs (optional). */
  constructor({ model, holders = null, now = Date.now, later = null, log = console } = {}) {
    // `later(ms, fn)`: the early build's timer (tests pass a fake); a plain unref'd setTimeout by default
    this.later = typeof later === "function" ? later : (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return t; };
    this.model = model; this.holders = holders; this.now = now; this.log = log; this.narr = null; this.lines = null;
    this.facts = null; // attach({ facts })
    this.a = []; this.h = 0; this.seq = 0; // held trades from `h` on, in arrival order: { m, t, b, u, v, p, s (arrival number) }
    this.hit = null; this.job = null;          // the latest snapshot and the build under way
    this.trend = new Map(); this.trendJobs = new Map(); // tf → { at, snap, body, builtAt }, tf → its build
    this.story = new Map(); this.storyJobs = new Map(); // the same for the stories body
    // POST_PUSH=on (postStored): tf → { started, p } the rebuild waiting for a stored post, tf → when the last one began (ms)
    this.pushBuilds = new Map(); this.pushBuiltAt = new Map(); this.pushStats = { asked: 0, shown: 0, builds: 0, errors: 0 };
    this.firstSeen = new Map(); // undated coin mint → its first stored trade's time (null when none), oldest first
    this.launchCount = new Map(); // creator key → { at (ms), size, n }: its launches of the last LAUNCH_S (#launches24h)
    // tf → lib/story-memory.mjs: where the grouping placed each coin, each card's key, story, shown post and header coin
    // (sticky groups; memory only, empty after a restart)
    this.memory = new Map();
    // Story links (STORY_LINKS, docs/STORY-LINKS-SPEC.md; attach({ links })): `{ mode, ids, headers }` or null (off).
    // shadow: a second grouping with links once a minute on the 5m build, its own memory, diffs stored; on: the page's.
    this.links = null;
    // Event headers (EVENT_HEADERS, attach({ events })): `{ mode, source }` or null (off); health coinRows.eventHeaders
    this.events = null; this.eventStats = null;
    this.linkStats = { builds: 0, labels: { entity: 0, child: 0, cut: 0, umbrella: 0 }, members: { byName: 0, released: 0, noWhy: 0, headsDropped: 0 }, shadow: { builds: 0, differing: 0, written: 0, merges: 0, splits: 0, moved: 0, lastAt: null, errors: 0 }, headers: { model: 0, fallback: 0 }, errors: 0 };
    this.shadow = { mem: null, at: 0, hash: null };
    // Burst links (BURST_LINKS, lib/burst-links.mjs; attach({ bursts })): `{ mode, book, vocab }` or null (off). shadow: a
    // second grouping with bursts once a minute on the 5m build, its own memory, diffs stored (detail src "burst"); on: the page's.
    this.bursts = null;
    // old heads (#staleHead): cards led by their new coins instead of an old post; story headers held back (#storyHeader)
    this.oldHeadStats = { cards: 0, headerHeld: 0 };
    this.burstStats = { builds: 0, labels: 0, textJoined: 0, cut: 0, headers: 0, errors: 0, shadow: { builds: 0, differing: 0, written: 0, merges: 0, splits: 0, moved: 0, lastAt: null, errors: 0 } };
    this.burstShadow = { mem: null, at: 0, hash: null };
    this.storyIn = new Map(); // tf → the last stories grouping's inputs (storiesSnapshot)
    this.sameName = "off"; this.sameStats = null; // SAME_NAME (attach({ sameName }))
    // COIN_LINE_FALLBACK (attach({ lineFallback }), docs/HEADER-FALLBACK-SPEC.md): "on" or "off". Health
    // coinRows.lineFallback: the last served 5m build's read coins with no model line, by what the fallback gives them
    // (filled with the switch off too: what "on" would show)
    this.lineFallback = "off"; this.fallbackStats = { mode: "off", description: 0, post: 0, filed: 0, none: 0 };
    // LORE_FALLBACK (setLore, lib/lore.mjs): "off", "shadow" or "on". Health `lore` (loreSnapshot): the last New build's and
    // the last served 5m stories build's headers before and after the lore ladder, and the last changed ones
    this.lore = "off"; this.loreStats = { mode: "off", new: null, stories: null, last: [] };
    // LORE_PAIR and LORE_SITE (setLoreRungs, the lore-headers design 2): "off", "shadow" or "on" each; the site reader
    // (lib/site-meta.mjs) the site rung reads and asks; the pair rung's parents, memoised briefly (pairMemo)
    this.lorePair = "off"; this.loreSite = "off"; this.siteReader = null; this.pairMemo = new Map();
    // HEADER_ONE (setHeaderOne, lib/coin-lines.mjs headerQuote): "off", "shadow" or "on". Health coinRows.headerOne
    // (#h1Snapshot, shadow and on only): the rows of both lists compared, old picker against the one picker
    this.headerOne = "off"; this.h1 = null;
    // HEADER_NOW (setHeaderNow, lib/header-now.mjs): null (off), else the launches' headers worked out as their reads land.
    // shadow: the rows compare their own line with it; on: a row with no full model line takes its quote
    this.hn = null;
    // KIND_NEWS (attach({ kindNews }), docs/KIND-TAG-SPEC.md Part A): "on" or "off". Health coinRows.kindNews: the last
    // served 5m build's listed cards and single coins whose headline is News (`news`), and those whose narrative kind
    // "news_event" says "News" today but whose headline is not (`newsEventHidden`); filled with the switch off too
    this.kindNews = "off"; this.kindNewsStats = { mode: "off", news: 0, newsEventHidden: 0 };
    // WAVE_CARDS (attach({ waveCards }), docs/THEME-CARDS-SPEC.md Stage 2, lib/wave-cards.mjs): "shadow" or "on", else off.
    // Health coinRows.waveCards: the last counted 5m build's hot tags and waves (shadow: what "on" would show). The
    // stability memory (WaveMemory) and the topic_hours history read once an hour are memory only.
    this.waveCards = "off"; this.waveStats = null; this.waveMem = null; this.waveHist = null; this.waveHourAt = null; this.waveStanding = STANDING;
    // WAVE_HEADER (attach({ waveHeader }), Stage 3 Part A, lib/wave-cards.mjs rule 7): "on" or "off"; health
    // coinRows.waveCards.header counts what "on" gives in both modes
    this.waveHeader = "off";
    // WAVE_WORDS (attach({ waveWords }), Stage 4, lib/wave-cards.mjs rule 8): "on" or "off"; health
    // coinRows.waveCards.words { mode, implied } only when on (the waves and the topic_hours rows count implied keys)
    this.waveWords = "off";
    // WAVE_THEMES (attach({ waveThemes }), Stage 5, lib/themes.mjs): the asker (ThemeLinks) in shadow or on (on behaves as
    // shadow: the wave pass does not count themes yet), else null. Each counted wave pass hands it the page (a reference
    // only); it asks the local model on its own timer. Health coinRows.waveCards.themes only while it runs.
    this.themes = null;
    // early offers: mint → { at (unix s, its first counted buy), users: Set of buyers | null once offered }
    this.early = new Map(); this.earlyStats = { triggers: 0, builds: 0, untracked: 0, dropped: 0 };
    this.earlyTimer = null; this.lastStoryTf = "5m"; // the early build's timer; the stories view a visitor last asked for
    // lastTrendMs / trendMaxSliceMs: a trending build's CPU and its longest share of one event-loop turn; lastTrendWaitMs:
    // what the last uncached request waited for, wall clock ({ snap, build, total }). Health had no figure for trending.
    // lastStoriesStep: the last stories build's longest single step, ms, and what it was (`at`: the step's label)
    this.stats = { trades: 0, seedRows: 0, capped: 0, snaps: 0, lastSnapMs: null, maxSliceMs: 0, snapCoins: 0, trendBuilt: 0, lastTrendMs: null, trendMaxSliceMs: 0, lastTrendWaitMs: null, storiesBuilt: 0, lastStoriesMs: null, storiesMaxSliceMs: 0, lastStoriesStep: null, lastStoriesRows: null, served: 0, servedStale: 0, dbReads: 0, firstReads: 0 };
  }
  /** `narr`: the narrative tagger (lib/narrtags.mjs) or null: the stories body then has narrative cards and the snapshot offers it the coins with buyers. */
  /** `lines`: the post lines (lib/post-lines.mjs) or null: the listed cards that show a post then offer it and carry `line` once it is written. */
  /** `links`: story links (lib/config.mjs storyLinks) `{ mode: "off" | "shadow" | "on", ids (lib/story-ids.mjs, on), headers (lib/story-headers.mjs, on) }`, or null. */
  /** `events`: event headers (EVENT_HEADERS shadow / on) `{ mode, source }`, `source` lib/story-events.mjs StoryEvents (headers, noteCards), or null. */
  /** `cues`: story cues (STORY_CUES shadow / on; lib/story-cues.mjs) `{ mode, store }`, `store` with narrCreatedAt(id) (lib/db.mjs Db), or null. */
  /**
   * `heads`: story heads `{ fresh: bool (STORY_HEAD_FRESH=on), unread, dated, affairs: "off" | "shadow" | "on"
   * (STORY_POST_UNREAD, BURST_DATED, STANDING_AFFAIRS) }` (lib/stories.mjs headFresh, unreadPosts, burstDated, affairs), or null.
   */
  attach({ holders, narr, lines, links, bursts, events, cues, heads, sameName, lineFallback, kindNews, waveCards: wc, waveStanding, waveHeader, waveWords, waveThemes, facts } = {}) {
    // NEW_VIEW / REWARDS (docs/NEW-VIEW-SPEC.md 3.3): `{ rewards: lib/rewards.mjs Rewards | null, book: lib/holder-book.mjs HolderBook | null }`,
    // or null (both switches off): the stories rows are then as before
    if (facts !== undefined) this.facts = facts && (facts.rewards || facts.book) ? facts : null;
    // WAVE_THEMES (`{ mode: "shadow" | "on", bases (WAVE_BASES), logFile, start? }`, tests add ThemeLinks options such
    // as `ask`, `idle`, `now`), else off: the asker stopped and dropped. Its requests go to the tagger's local route only
    // (LocalRoute.askLocal), and only while the tagger leaves room (#themesIdle).
    if (waveThemes !== undefined) {
      this.themes?.stop(); this.themes = null;
      const { mode, bases = [], logFile = null, start = true, ...over } = waveThemes ?? {};
      if (mode === "shadow" || mode === "on") {
        const db = this.model?.db;
        this.themes = new ThemeLinks({
          mode, bases, logFile, log: this.log, now: this.now,
          store: typeof db?.tagLinkPut === "function" ? db : null,
          nameOf: (m) => this.model?.nameOf?.(m) ?? null,
          ask: (req, opts) => { const r = this.narr?.localRoute; if (!r) throw Object.assign(new Error("no local route"), { local: true, notLocal: true }); return r.askLocal(req, opts); },
          idle: () => this.#themesIdle(),
          ...over,
        });
        if (start) this.themes.start();
      }
    }
    // WAVE_WORDS: "on", else off
    if (waveWords !== undefined) { this.waveWords = waveWords === "on" ? "on" : "off"; if (this.waveStats) { const { words: _w, ...s } = this.waveStats; this.waveStats = this.waveWords === "on" ? { ...s, words: { mode: "on", implied: 0 } } : s; } }
    // WAVE_STANDING / WAVE_ALLOW (`{ add, allow }`): the standing tags in force (lib/wave-cards.mjs standingSet)
    if (waveStanding !== undefined) this.waveStanding = standingSet(waveStanding ?? {});
    // WAVE_HEADER: "on", else off
    if (waveHeader !== undefined) { this.waveHeader = waveHeader === "on" ? "on" : "off"; if (this.waveStats) this.waveStats = { ...this.waveStats, header: { ...this.waveStats.header, mode: this.waveHeader } }; }
    // WAVE_CARDS: "shadow" or "on", else off (nothing computed, nothing read)
    if (wc !== undefined) {
      this.waveCards = wc === "shadow" || wc === "on" ? wc : "off";
      this.waveStats = this.waveCards !== "off" ? { mode: this.waveCards, hot: [], waves: 0, entriesWouldJoin: 0, coinsWouldJoin: 0, strays: 0, last: [], header: { mode: this.waveHeader, withPost: 0, withLead: 0 }, ...(this.waveWords === "on" ? { words: { mode: "on", implied: 0 } } : null) } : null;
      this.waveMem = this.waveCards !== "off" ? this.waveMem ?? new WaveMemory() : null;
    }
    // COIN_LINE_FALLBACK (lib/coin-lines.mjs coinServerLine `fallback`): "on", else off
    if (lineFallback !== undefined) { this.lineFallback = lineFallback === "on" ? "on" : "off"; this.fallbackStats = { ...this.fallbackStats, mode: this.lineFallback }; }
    // KIND_NEWS (newsLine): "on", else off
    if (kindNews !== undefined) { this.kindNews = kindNews === "on" ? "on" : "off"; this.kindNewsStats = { ...this.kindNewsStats, mode: this.kindNews }; }
    // SAME_NAME (lib/stories.mjs sameName): "shadow" or "on", else off; health coinRows.sameName (the last counted build)
    if (sameName !== undefined) {
      this.sameName = sameName === "shadow" || sameName === "on" ? sameName : "off";
      this.sameStats = this.sameName !== "off" ? { mode: this.sameName, builds: 0, at: null, groups: 0, coinsWouldMove: null, cardsWouldMerge: null, guardCut: 0, nameOnly: 0, last: [], errors: 0 } : null;
    }
    if (heads !== undefined) {
      const m3 = (v) => (v === "shadow" || v === "on" ? v : "off");
      this.heads = heads && (heads.fresh === true || [heads.unread, heads.dated, heads.affairs].some((v) => m3(v) !== "off")) ? { fresh: heads.fresh === true, unread: m3(heads.unread), dated: m3(heads.dated), affairs: m3(heads.affairs) } : null;
      this.headStats = this.heads ? { fresh: this.heads.fresh, unread: this.heads.unread, builds: 0, headSwaps: 0, unreadPosts: 0, unreadCoins: 0, unreadLoose: 0, last: null,
        ...(this.heads.dated !== "off" ? { dated: this.heads.dated, undatedWould: 0, undatedHeld: 0 } : null),
        ...(this.heads.affairs !== "off" ? { affairs: this.heads.affairs, affairBuilds: 0, affairNarratives: 0, affairCoins: 0, lastAffairs: null } : null) } : null;
    }
    if (cues !== undefined) {
      this.cues = cues && (cues.mode === "shadow" || cues.mode === "on") ? cues : null;
      this.cueStats = this.cues ? { mode: this.cues.mode, builds: 0, cards: 0, news: 0, back: 0, update: 0, new: 0, none: 0, sent: 0, newsHeld: 0, raw: { news: 0, back: 0, update: 0, new: 0 }, errors: 0, last: [] } : null;
    }
    if (events !== undefined) {
      this.events = events && (events.mode === "shadow" || events.mode === "on") && typeof events.source?.headers === "function" ? events : null;
      this.eventStats = this.events ? { mode: this.events.mode, builds: 0, active: 0, tied: 0, wouldShow: 0, shown: 0, errors: 0, last: [] } : null;
    }
    if (holders !== undefined) this.holders = holders;
    if (narr !== undefined) this.narr = narr;
    if (lines !== undefined) this.lines = lines;
    if (links !== undefined) this.links = links && (links.mode === "shadow" || links.mode === "on") ? links : null;
    if (bursts !== undefined) this.bursts = bursts && (bursts.mode === "shadow" || bursts.mode === "on") && bursts.book ? bursts : null;
    return this;
  }
  /**
   * The story gate (lib/story-gate.mjs; STORY_GATE in lib/config.mjs): `{ mode: "shadow" | "on", cfg }`. While it runs the
   * stories view is also built once a minute with nobody asking, so the record (table story_gate) has no holes.
   */
  attachStoryGate(gate) {
    this.storyGate = gate && (gate.mode === "shadow" || gate.mode === "on") ? gate : null;
    this.gateStats = { built: 0, passing: 0, recorded: 0, lastMs: 0 };
    clearInterval(this.gateTimer);
    this.gateVals = null; // { at, vals: Map key → gate value } of the last 5-minute build
    if (this.storyGate) { this.gateTimer = setInterval(() => { this.#gateTick().catch(() => {}); }, 60_000); this.gateTimer.unref?.(); }
    return this;
  }
  /** The early build itself (tests replace it): the tags-only stories pass over the current snapshot; one at a time. */
  async #earlyRun(tf) {
    if (this.earlyBusy) return;
    this.earlyBusy = true;
    try {
      const wk = this.model.wakeups;
      const wakes = wk?.storyWakes ? await wk.storyWakes(tf).catch(() => new Map()) : new Map();
      await runSliced(this.#storyGen(await this.snap(), tf, wakes, { background: true, tagsOnly: true }));
    } finally { this.earlyBusy = false; }
  }
  /** Health coinRows.waveCards: the last counted pass's, with `themes` (lib/themes.mjs ThemeLinks health, read now) while WAVE_THEMES runs. */
  #waveHealth() {
    const h = structuredClone(this.waveStats);
    if (this.themes) { try { h.themes = this.themes.health(); } catch (e) { h.themes = { mode: this.themes.mode, error: e?.code ?? e?.name ?? "error" }; } }
    return h;
  }
  /**
   * WAVE_THEMES: whether the tagger leaves the local model to the themes' asker now: the tagger on with a local route
   * that answers (routesLocal), no request to the local model in flight (LocalRoute.inFlight: first, careful and second
   * reads, lines, headers, the tags-only ask), no pump pass running, no tags-only ask out, and no stories-page coin waiting
   * for its first read (`hot`). The asker goes after all of the tagger's own work, as the tags-only ask does.
   */
  #themesIdle() {
    const nt = this.narr, r = nt?.localRoute;
    if (!nt || !r || !nt.on || nt.stopped) return false;
    if (typeof r.routesLocal !== "function" || !r.routesLocal() || r.inFlight > 0) return false;
    if (nt.running || nt.tp?.inFlight) return false;
    return !(nt.hot?.size > 0);
  }
  stopStoryGate() { clearInterval(this.gateTimer); if (this.earlyTimer != null) { clearTimeout(this.earlyTimer); this.earlyTimer = null; } this.early.clear(); }
  /**
   * The gate's own build with nobody asking (once a minute): the 5-minute stories over the current snapshot, run apart
   * from the served cache and in background mode: it reads stored tags and posts only (no tagger offer, no post fetch,
   * no holder read), so it costs no paid call and changes nothing a visitor sees. Its verdicts are recorded and cached.
   */
  async #gateTick() {
    if (this.gateBusy) return;
    // a visitor's 5-minute build in the last minute computed and recorded the verdicts already: no second scan
    const gv = this.gateVals;
    if (gv && Math.floor(this.now() / 1000) - gv.at < GATE_REUSE_S) { this.gateStats.reused = (this.gateStats.reused ?? 0) + 1; return; }
    this.gateBusy = true;
    try {
      const wk = this.model.wakeups;
      const wakes = wk?.storyWakes ? await wk.storyWakes("5m").catch(() => new Map()) : new Map();
      await runSliced(this.#storyGen(await this.snap(), "5m", wakes, { background: true }));
    } finally { this.gateBusy = false; }
  }
  snapshot() { return { held: this.a.length - this.h, ...this.stats, early: { counting: this.early.size, ...this.earlyStats }, holders: this.holders?.snapshot?.() ?? null, storyGate: this.storyGate ? { mode: this.storyGate.mode, ...this.gateStats } : null, ...(this.eventStats ? { eventHeaders: structuredClone(this.eventStats) } : null), ...(this.cueStats ? { storyCues: structuredClone(this.cueStats) } : null), oldHeads: { ...this.oldHeadStats }, ...(this.headStats ? { storyHeads: structuredClone(this.headStats) } : null), ...(this.sameStats ? { sameName: structuredClone(this.sameStats) } : null), lineFallback: { ...this.fallbackStats }, postPush: { ...this.pushStats }, kindNews: { ...this.kindNewsStats }, ...(this.h1 ? { headerOne: this.#h1Snapshot() } : null), ...(this.waveStats ? { waveCards: this.#waveHealth() } : null) }; }
  /**
   * Health of the story links (GET /api/health `storyLinks`): `{ mode, entities, aliases, refs, df, labels, members,
   * shadow, headers, ids }`; `{ mode: "off" }` when off.
   */
  linksSnapshot() {
    const L = this.links;
    if (!L) return { mode: "off" };
    let r = null;
    try { r = this.narr?.snapshot?.()?.refs ?? null; } catch { r = null; }
    const st = this.linkStats;
    return {
      mode: L.mode, entities: r?.entities ?? null, aliases: r?.aliases ?? null,
      refs: r ? { stored: r.stored, rereadWaiting: r.rereadWaiting, kept: r.kept, dropped: r.dropped, parodies: r.parodies } : null,
      // df: entities asked about (memoised 10 min each) and how many of those answers were umbrellas
      df: r ? { days: r.days ?? null, asked: r.specificAsked ?? null, specific: Number.isFinite(r.specificAsked) && Number.isFinite(r.umbrella) ? r.specificAsked - r.umbrella : null, umbrella: r.umbrella ?? null } : null,
      labels: { ...st.labels }, members: { ...st.members }, builds: st.builds, errors: st.errors,
      shadow: L.mode === "shadow" ? { ...st.shadow } : null,
      headers: L.headers ? { ...L.headers.snapshot(), ...st.headers } : { on: false, ...st.headers },
      ids: L.ids ? L.ids.snapshot() : null,
    };
  }
  /**
   * Health of the burst links (GET /api/health `burstLinks`): `{ mode, open, top: [{ stem, word, creators, share }], tested,
   * opened, rejected: { stop, affix, split, short, common, lift, flagged, sub, noBaseline } (the last test's), labels, textJoined, cut, headers,
   * builds, errors, shadow }`; `{ mode: "off" }` when off.
   */
  burstsSnapshot() {
    const B = this.bursts;
    if (!B) return { mode: "off" };
    let b = null;
    try { b = B.book.snapshot(); } catch { b = null; }
    const st = this.burstStats;
    return { mode: B.mode, ...(b ?? { open: null }), labels: st.labels, textJoined: st.textJoined, cut: st.cut, headers: st.headers, builds: st.builds, errors: st.errors, shadow: B.mode === "shadow" ? { ...st.shadow } : null };
  }
  /**
   * The look-ups lib/stories.mjs groupStories takes as `bursts` (lib/burst-links.mjs), memoized per build: the book is
   * re-tested first (at most every 15 s); every row's name stems (with the waves' vocabulary), name words, description
   * stems and deployer. The post a coin links is read by the grouping itself.
   */
  #burstFns(nowS) {
    const B = this.bursts, model = this.model;
    try { B.book.tick(nowS); } catch (e) { this.burstStats.errors++; this.log.warn?.(`coinrows: burst book: ${e?.code ?? e?.name ?? "error"}`); }
    let open = [];
    try { open = B.book.openList(nowS); } catch { open = []; }
    let vocab = null;
    try { vocab = B.vocab?.() ?? null; } catch { vocab = null; }
    const memo = new Map();
    const of = (row) => {
      let m = memo.get(row.mint);
      if (m) return m;
      const c = model.coins.get(row.mint);
      let desc = null, creator = null;
      try { desc = c ? model.metaFor(c)?.description ?? null : null; } catch { desc = null; }
      try { creator = c ? model.creatorKey?.(c) ?? c.creator ?? null : null; } catch { creator = null; }
      m = { stems: burstStems(row.name, row.symbol, vocab), words: nameWords(row.name, row.symbol), text: textStems(desc), creator: typeof creator === "string" && creator ? creator : null };
      memo.set(row.mint, m);
      return m;
    };
    return {
      open, windowS: B.book.cfg?.windowS,
      stemsOf: (row) => of(row).stems, wordsOf: (row) => of(row).words, textStemsOf: (row) => of(row).text, creatorOf: (row) => of(row).creator,
      known: (w) => { try { return !!vocab?.known?.(w); } catch { return false; } },
    };
  }
  /**
   * Shadow mode: the 5m grouping again with bursts, at most once a minute, with its own memory; the diff against the
   * page's grouping is stored when it changed (table story_link_diffs, `detail: { src: "burst", moves }`). The page is
   * not touched.
   */
  #burstShadowRun(args, g, bf, nowS) {
    if (nowS - this.burstShadow.at < 60) return;
    this.burstShadow.at = nowS;
    const sh = this.burstStats.shadow;
    try {
      const mem = (this.burstShadow.mem ??= new StoryMemory());
      const g2 = groupStories({ ...args, keepAll: true, bursts: bf, sticky: mem.view(nowS) });
      mem.record(g2, nowS);
      const d = diffGroupings(g, g2);
      sh.builds++; sh.lastAt = nowS; sh.merges = d.merges; sh.splits = d.splits; sh.moved = d.moved;
      const b = g2.stats?.bursts;
      if (b) { this.burstStats.labels = b.labels; this.burstStats.textJoined = b.textJoined; this.burstStats.cut = b.cut; }
      if (d.merges || d.splits || d.moved) sh.differing++;
      if (d.hash !== this.burstShadow.hash) {
        this.burstShadow.hash = d.hash;
        try { this.model.db?.storyDiffPut?.({ at: nowS, ...d, hash: `b${d.hash}`, detail: { src: "burst", moves: d.detail } }); sh.written++; } catch (e) { sh.errors++; this.log.warn?.(`coinrows: burst diff not stored (${e?.code ?? e?.message ?? "error"})`); }
      }
    } catch (e) { sh.errors++; this.log.warn?.(`coinrows: burst links shadow: ${e?.code ?? e?.name ?? "error"}`); }
  }
  /** The look-ups lib/stories.mjs groupStories takes as `links`, over the tagger's stored named things, memoized per build. */
  #linkFns(nt, nowS) {
    const refs = new Map(), spec = new Map(), started = new Map(), ids = this.links?.ids ?? null;
    const refsOfMint = (m) => { if (!refs.has(m)) { let v = []; try { v = nt?.refsOf?.(m) ?? []; } catch { v = []; } refs.set(m, v); } return refs.get(m); };
    return {
      // the memos (one build's answers, read once each): GET /api/stories/snapshot gives exactly what the build used
      memo: { refs, spec, started },
      refsOfMint,
      refsOf: (row) => refsOfMint(row.mint),
      specific: (id) => { if (!spec.has(id)) { let v = false; try { v = !!nt?.specific?.(id); } catch { v = false; } spec.set(id, v); } return spec.get(id); },
      startedOf: (mint) => { if (!started.has(mint)) { let v = null; try { v = ids?.startedOf?.(mint, nowS) ?? null; } catch { v = null; } started.set(mint, Number.isFinite(v) ? v : null); } return started.get(mint); },
    };
  }
  /** The specific named things a card's coins carry (guests by name aside), as entity ids. */
  static entsOf(card, lf) {
    const out = new Set();
    for (const r of card.coins ?? []) {
      if (r.byName) continue;
      for (const m of [r.mint, ...(r.copies ?? []).map((c) => c.mint)]) for (const x of lf.refsOfMint(m)) if (Number.isInteger(x?.id) && lf.specific(x.id)) out.add(x.id);
    }
    return [...out].sort((a, b) => a - b);
  }
  /**
   * Shadow mode: the 5m grouping again with links, at most once a minute, with its own memory; the diff against the
   * page's grouping (lib/story-links.mjs diffGroupings) is stored when it changed (table story_link_diffs). The page is
   * not touched.
   */
  #shadowRun(args, g, lf, nowS) {
    if (nowS - this.shadow.at < 60) return;
    this.shadow.at = nowS;
    const sh = this.linkStats.shadow;
    try {
      const mem = (this.shadow.mem ??= new StoryMemory());
      const g2 = groupStories({ ...args, keepAll: true, links: lf, sticky: mem.view(nowS) });
      mem.record(g2, nowS);
      const d = diffGroupings(g, g2);
      sh.builds++; sh.lastAt = nowS; sh.merges = d.merges; sh.splits = d.splits; sh.moved = d.moved;
      const l = g2.stats?.links;
      if (l) this.linkStats.labels = { entity: l.entity, child: l.child, cut: l.cut, umbrella: l.umbrella };
      if (d.merges || d.splits || d.moved) sh.differing++;
      if (d.hash !== this.shadow.hash) {
        this.shadow.hash = d.hash;
        try { this.model.db?.storyDiffPut?.({ at: nowS, ...d }); sh.written++; } catch (e) { sh.errors++; this.log.warn?.(`coinrows: story link diff not stored (${e?.code ?? e?.message ?? "error"})`); }
      }
    } catch (e) { sh.errors++; this.log.warn?.(`coinrows: story links shadow: ${e?.code ?? e?.name ?? "error"}`); }
  }
  /**
   * STORY_LINKS=on: a card of 2+ coins with a story id gets the story's checked header (lib/story-headers.mjs) as its
   * line (`chips` "ai", "story") and `story`; without one, a line whose subject is a handle of a post the story links
   * takes fallbackTitle as its subject, and `story` says so (`by` "server").
   */
  #storyHeader(card, ids, lf, { offer, upd = null }) {
    if (!card.sid || (card.coinsN ?? 0) < 2) return;
    const xp = this.model.wakeups?.narrative?.posts ?? null;
    // story updates (`upd`, NARRATIVE_UPDATES: the card shows updates): the coins and posts of the latest update are
    // marked, and the previous update's text goes with them as what was known before
    // the narrative of the latest update (a subject card's latest may be any of its narratives'), else the card's own
    const nid = upd?.latestNid ?? card.narrative?.id, nt = upd ? this.narr : null;
    const isLatest = upd ? (mint) => { if (nt?.tagOf?.(mint)?.id !== nid) return false; const at = nt.tagAt?.(mint); return Number.isFinite(at) && at >= upd.latestAt - LATEST_SLACK_S; } : null;
    // each post with what was read of it (only what is stored; nothing is queued): its stored post line, "Subject:
    // what happened" (never a "mismatch" line or one describing a picture), and for a post of a few words the text of
    // the post it quotes. The header writer reads those first (lib/story-headers.mjs headerInput, postRank).
    const pl = this.lines?.on ? this.lines : null;
    // A "mismatch" line (the post, its quoted post included, is about something other than the coin) sends neither the
    // line nor the quoted text.
    const readOf = (id, mint, text) => {
      const o = {};
      let mismatch = false;
      try {
        const l = pl ? pl.lineOf(id, mint ?? undefined) : null;
        mismatch = l?.kind === "mismatch";
        if (l && !mismatch && !lineVisual(l, POST_VISUAL) && l.subject && l.happened && !this.#quoteGone(pl, xp, id, l)) o.line = `${l.subject}: ${l.happened}`;
      } catch { /* no line */ }
      if (!mismatch && wordCount(text) <= THIN_WORDS && xp?.quoteOf) { try { const q = xp.quoteOf(id, { queue: false }); if (typeof q?.quoted?.text === "string") o.quoted = q.quoted.text; } catch { /* not stored */ } }
      return o;
    };
    const postsOf = (c) => {
      const out = [], seen = new Set();
      const mark = (o, id, mint) => (upd && (id === upd.latestPostId || (mint && isLatest(mint))) ? { ...o, latest: true } : o);
      const nowMs = this.now(), atOf = (id) => { try { return postTime(id, nowMs); } catch { return null; } };
      if (c.post?.id && typeof c.post.text === "string") { const m = c.coins?.find((r) => ids.get(r.mint) === c.post.id)?.mint ?? null; out.push(mark({ handle: c.post.handle, text: c.post.text, at: atOf(c.post.id), ...readOf(c.post.id, m, c.post.text) }, c.post.id, m)); seen.add(c.post.id); }
      for (const r of c.coins ?? []) {
        const id = ids.get(r.mint);
        if (!id || seen.has(id) || !xp?.peek) continue;
        seen.add(id);
        try { const p = xp.peek(id); if (p?.state === "ok" && typeof p.text === "string") out.push(mark({ handle: p.handle ?? null, text: p.text, at: atOf(id), ...readOf(id, r.mint, p.text) }, id, r.mint)); } catch { /* not stored */ }
      }
      return out;
    };
    const input = headerInput(card, { refsOf: lf.refsOfMint, specific: lf.specific, postsOf, nowS: Math.floor(this.now() / 1000), ...(upd ? { update: { id: upd.latestId, earlier: upd.earlierHappened, isLatest } } : null) });
    const H = this.links.headers;
    // A model's post line on the story (the card's own post read by the post lines: not a coin's line, a batched group
    // line or a mismatch, and its subject shares a word with the coins' names, the narrative or the named things) stays
    // the card's line beside a model's header: it was written from the post itself. Not with updates: there the line
    // follows the latest update. Such a card offers no rewrite (nothing of it would be shown); what is stored is read.
    const l0 = card.line;
    const keepPost = !upd && l0?.by === "model" && l0.kind !== "mismatch" && !(l0.chips ?? []).some((c) => c === "coin_line" || c === "ai_group" || c === "story")
      && sharesWord(l0.subject, [...(card.coins ?? []).flatMap((r) => [r.name, r.symbol]), card.narrative?.title, card.narrative?.about, ...(input.data?.things ?? []).map((t) => t?.name ?? t)].join(" "));
    const h = H?.on ? H.headerOf(card, input, { offer: offer && !keepPost }) : null;
    // STORY_HEADERS_THIN=on: a story of only same-named coins gets the server's own header (counted facts, no model):
    // drawn as a server line (light, no "AI" badge: the page's lineOf / subjectLine) in place of the coins' name-only
    // header; a model's line, a burst's or a same-name card's counts (TWIN_LINES) or a post's own words in quote marks stay;
    // `story` says it is the server's
    // `n`: the coins its claim counts (copies in, guests out), so the page says its own count when it counts otherwise
    if (h?.by === "server") {
      const l = card.line;
      if (!l || (l.by === "server" && l.quote !== true && !l.chips?.includes("burst") && !TWIN_LINES.has(l))) card.line = { subject: h.title, happened: h.claim, kind: "thin", by: "server", quote: false, chips: [], ...(Number.isInteger(h.n) && h.n > 0 ? { n: h.n } : null) };
      card.story = { id: card.sid, title: h.title, claim: h.claim, by: "server" };
      this.linkStats.headers.server = (this.linkStats.headers.server ?? 0) + 1;
      return;
    }
    if (h) {
      // with updates the name stays the story's stable one: its about when that is grounded in the header or the coins'
      // names (a word shared), else the header's title; the claim follows the latest update
      const about = typeof card.narrative?.about === "string" ? card.narrative.about.trim() : "";
      const name = upd && about && sharesWord(about, [h.title, h.claim, ...(card.coins ?? []).flatMap((r) => [r.name, r.symbol])].join(" ")) ? about : h.title;
      card.story = { id: card.sid, title: name, claim: h.claim, by: "model" };
      // the post's own line stays (keepPost); the story header is carried in `story`
      if (keepPost) { this.linkStats.headers.keptPost = (this.linkStats.headers.keptPost ?? 0) + 1; return; }
      // an old post's card led by its new coins (#staleHead): a header written before the new wave began says the old
      // story; the new coins' line stays until the header is written again (its evidence grows as they are read)
      if (!upd && Number.isFinite(card.freshSince)) {
        let at = null;
        try { at = this.links.ids?.story?.(card.sid)?.headerAt ?? null; } catch { at = null; }
        if (!(Number.isFinite(at) && at >= card.freshSince)) { this.oldHeadStats.headerHeld++; return; }
      }
      // the claim's key phrases (lib/story-headers.mjs, Dec 4), checked against the claim when read; none on older headers
      card.line = { subject: name, happened: h.claim, kind: "event", by: "model", quote: false, chips: ["ai", "story"], ...(Array.isArray(h.keys) && h.keys.length ? { keys: [...h.keys] } : null) };
      this.linkStats.headers.model++;
      return;
    }
    const hk = (s) => String(s ?? "").trim().replace(/^@+/, "").toLowerCase();
    const handles = new Set(input.handles);
    const title = fallbackTitle(card, { handles: [...handles], things: input.data.things });
    if (card.line && handles.has(hk(card.line.subject)) && title) {
      // still the post's line under another subject (KIND_NEWS reads which post it is)
      const was = card.line, pid = POST_LINES.get(was);
      card.line = { ...was, subject: title };
      if (pid) POST_LINES.set(card.line, pid);
    }
    card.story = { id: card.sid, title: title ?? null, claim: "", by: "server" };
    this.linkStats.headers.fallback++;
  }

  // ---------------------------------------------------------------- the feed
  /** One trade `{ mint, time, isBuy, valueUsd, user, priceUsd }` (live or the boot seed's): O(1) amortized. `seed`: counted apart. */
  record(t, { seed = false } = {}) {
    const time = Math.floor(Number(t?.time));
    if (!Number.isFinite(time) || typeof t.mint !== "string") return;
    const cut = Math.floor(this.now() / 1000) - HOLD_S;
    if (time <= cut) return; // the boot seed's 24 h: only its last hour is held
    this.#expire(cut); // may swap the array: read it after
    const a = this.a;
    if (a.length - this.h >= HOLD_MAX) { a[this.h++] = null; this.stats.capped++; }
    const p = num(t.priceUsd);
    a.push({ m: t.mint, t: time, b: !!t.isBuy, u: typeof t.user === "string" ? t.user : null, v: num(t.valueUsd) ?? 0, p: p > 0 ? p : null, s: ++this.seq });
    if (seed) this.stats.seedRows++; else { this.stats.trades++; this.#early(t, time); }
  }
  /**
   * Early builds: a live $1+ buy counts its wallet for its coin; at the tagger's threshold an early stories build is
   * scheduled (#earlyBuild). Only while the tagger asks for it (earlyBuyers() > 0: its reads go to the local model). The
   * coin itself is never offered here: the build offers the page's coins as a visitor's request does. O(1) per trade.
   */
  #early(t, time) {
    const nt = this.narr;
    if (!nt?.on || typeof nt.earlyBuyers !== "function" || !t.isBuy || typeof t.user !== "string" || !(num(t.valueUsd) >= MIN_USD)) return;
    const need = nt.earlyBuyers();
    if (!(need > 0)) return;
    let e = this.early.get(t.mint);
    if (e && time - e.at >= HOLD_S) { this.early.delete(t.mint); e = null; } // past the hour: counted afresh
    if (!e) {
      if (this.early.size >= EARLY_MAX) { this.early.delete(this.early.keys().next().value); this.earlyStats.dropped++; }
      e = { at: time, users: new Set() };
      this.early.set(t.mint, e);
    }
    if (!e.users) return; // offered already this hour
    e.users.add(t.user);
    if (e.users.size < need) return;
    const n = e.users.size;
    e.users = null;
    if (!inTrending(this.model, this.model.coins?.get(t.mint))) { this.earlyStats.untracked++; return; }
    this.earlyStats.triggers++;
    this.#earlyBuild();
  }
  /**
   * Batched first reads: the listed cards to the tagger, each coin's card (its first read goes with its card's coins),
   * the cards' titles (<page_stories>) and each card's lead coin with its buyers in the last 5 minutes (careful reads).
   */
  #tagCards(nt, cards) {
    try {
      nt.cards(cards.map((card) => ({ key: card.key, mints: (card.coins ?? []).map((r) => r.mint), lead: card.line?.of?.mint ?? card.coins?.[0]?.mint ?? null, burst: card.burst ?? null, buyers: card.buyers ?? null,
        title: card.story?.title ?? card.subject?.title ?? (card.burst || card.twin ? null : card.narrative?.title) ?? null })));
    } catch (e) { this.log.warn?.(`coinrows: tagger cards: ${e?.code ?? e?.name ?? "error"}`); }
  }
  /**
   * One early build of the view last asked for, once the snapshot may be rebuilt (SNAP_TTL_MS); one timer at a time.
   * Tags only (#storyGen `tagsOnly`): a background build, apart from the served cache like the gate's, that offers the
   * head of the list and its cards to the tagger and nothing else: no post fetch or post line, no story header, no
   * holder read, no reline, no update; so with nobody looking it costs no paid call and changes no served body.
   */
  #earlyBuild() {
    if (this.earlyTimer != null) return;
    const age = this.hit ? this.now() - this.hit.at : Infinity;
    const wait = Math.max(EARLY_BUILD_MIN_MS, Number.isFinite(age) ? SNAP_TTL_MS - age : 0);
    this.earlyTimer = this.later(wait, () => {
      this.earlyTimer = null;
      if (!(this.narr?.earlyBuyers?.() > 0)) return; // Claude reads again: visitors' requests only, as before
      this.earlyStats.builds++;
      this.#earlyRun(this.lastStoryTf).catch((e) => { this.earlyStats.errors = (this.earlyStats.errors ?? 0) + 1; this.log.warn?.(`coinrows: early build: ${e?.message ?? e}`); });
    });
  }
  /** Lets go of the held trades at the head that are past the hour; the array's dead head is dropped once it is most of it. */
  #expire(cut) {
    const a = this.a;
    while (this.h < a.length && a[this.h].t <= cut) a[this.h++] = null;
    if (this.h === a.length) { this.a = []; this.h = 0; }
    else if (this.h >= 1024 && this.h * 2 > a.length) { this.a = a.slice(this.h); this.h = 0; }
  }

  // ---------------------------------------------------------------- the snapshot
  /**
   * The latest snapshot (built when older than SNAP_TTL_MS; one build shared by the askers that come together). `maxAgeMs`:
   * a younger one is wanted (lib/new-coins.mjs, when a new launch crosses a minimum).
   */
  async snap({ maxAgeMs = SNAP_TTL_MS } = {}) {
    const hit = this.hit;
    if (hit && this.now() - hit.at < maxAgeMs) return hit;
    if (!this.job) {
      this.job = runSliced(this.#snapGen()).then((run) => {
        this.stats.snaps++; this.stats.lastSnapMs = r2(run.cpuMs);
        if (run.maxSliceMs > this.stats.maxSliceMs) this.stats.maxSliceMs = r2(run.maxSliceMs);
        this.hit = run.value;
        return run.value;
      }).finally(() => { this.job = null; });
    }
    return this.job;
  }
  /** The snapshot a body may still be served from (younger than SNAP_TTL_MS), else null. */
  current() { const hit = this.hit; return hit && this.now() - hit.at < SNAP_TTL_MS ? hit : null; }
  /** The same build at once (tests, scripts). */
  snapNow() { this.hit = drain(this.#snapGen()); return this.hit; }

  /**
   * The pass, in steps: per coin, per timeframe k (window (cuts[k], now]): volume, buy volume, buys, sells, distinct $1+
   * buyers and how many of them have no sale at or after their first buy in it (by trade time, any sale counts), the
   * first priced trade in it (`ft`/`fp`) and the last priced trade at or before cuts[k] (`bt`/`bp`); the 2-minute closes
   * from `from` on (`st`/`sp`: the time and price of the latest priced trade in each step) and the latest priced trade
   * before `from` (`pt`/`pp`). Ties in time go to the trade that came later (a later print of the same second).
   */
  *#snapGen() {
    const at = this.now(), nowS = Math.floor(at / 1000);
    this.#expire(nowS - HOLD_S);
    const cuts = TF_KEYS.map((k) => nowS - TF_S[k]);
    const from = (Math.floor(nowS / SPARK_STEP) - (SPARK_N - 1)) * SPARK_STEP;
    const per = new Map();
    const a = this.a, end = a.length, seq = this.seq; // the trades this pass reads: arrival numbers up to `seq`
    for (let i = this.h, n = 0; i < end; i++) {
      if ((++n & 1023) === 0) yield;
      const e = a[i];
      if (!e) continue;
      let A = per.get(e.m);
      if (!A) per.set(e.m, A = { tf: [tfAgg(), tfAgg(), tfAgg(), tfAgg()], st: null, sp: null, pt: -Infinity, pp: null });
      const t = e.t, p = e.p;
      for (let k = 0; k < NF; k++) {
        const T = A.tf[k];
        if (t <= cuts[k]) { if (p != null && t >= T.bt) { T.bt = t; T.bp = p; } continue; }
        T.v += e.v;
        if (e.b) { T.buys++; T.bv += e.v; } else T.sells++;
        // A sale is kept for a wallet with no buy yet too: its buy may be a filled row still to come, or one under $1 so far.
        if (e.u && (!e.b || e.v >= MIN_USD)) {
          const W = (T.w ??= new Map()), v = W.get(e.u) ?? 0, off = Math.min(t - cuts[k], OFF_N - 1);
          const big = v >= SOLD_BIG || (!e.b && e.v >= MIN_USD), times = v % SOLD_BIG;
          let fb = Math.floor(times / OFF_N), ls = times % OFF_N;
          const held = fb > 0 && ls < fb;
          if (e.b) { if (fb === 0) T.buyers++; if (fb === 0 || off < fb) fb = off; } else if (off > ls) ls = off;
          if (big && v < SOLD_BIG) T.sellers++;
          const nv = (big ? SOLD_BIG : 0) + fb * OFF_N + ls;
          if (nv !== v) { W.set(e.u, nv); T.holding += (fb > 0 && ls < fb) - held; }
        }
        if (p != null && t < T.ft) { T.ft = t; T.fp = p; }
      }
      if (p == null) continue;
      if (t < from) { if (t >= A.pt) { A.pt = t; A.pp = p; } continue; }
      if (!A.st) { A.st = new Float64Array(SPARK_N).fill(-Infinity); A.sp = new Float64Array(SPARK_N); }
      const j = Math.min(SPARK_N - 1, Math.floor((t - from) / SPARK_STEP));
      if (t >= A.st[j]) { A.st[j] = t; A.sp[j] = p; }
    }
    // The narrative tagger hears of every tracked coin with enough distinct buyers in the held hour (a check in memory
    // per coin, O(1) each: lib/narrtags.mjs offer). No stored trade is read for it.
    const nt = this.narr?.on ? this.narr : null, need = nt?.minBuyers ?? Infinity, coins = this.model.coins;
    // The timing log (NARRATIVE_TIMING, lib/tag-timing.mjs): a coin about to be offered whose whole life lies inside the
    // held hour (created after its start) gets its 5th / 10th distinct $1+ buyer times from the hour window's wallets,
    // once (nt.timingWants); an older coin's are left to scripts/tag-timing.mjs (from trades). Off: not even looked at.
    const tw = nt?.timing ? nt : null, hourCut = cuts[NF - 1];
    let n = 0;
    for (const [m, A] of per) {
      if ((++n & 1023) === 0) yield;
      if (tw) {
        const H = A.tf[NF - 1], c = coins.get(m);
        if (H.w && H.buyers >= need && inTrending(this.model, c) && Number(c.createdAt) > hourCut && tw.timingWants(m)) {
          try { const b = buyerTimes(H.w, hourCut, OFF_N); tw.timingBuyers(m, b.b5, b.b10); } catch { /* a measurement only */ }
        }
      }
      for (const T of A.tf) T.w = null;
      if (A.tf[NF - 1].buyers >= need && inTrending(this.model, coins.get(m))) nt.offer(m, A.tf[NF - 1].buyers);
    }
    this.stats.snapCoins = per.size;
    return { at, nowS, cuts, from, per, seq, memo: new Map() };
  }

  /** A price from sqlite (the last priced trade at or before `t`), memoized in the snapshot. */
  #dbPrice(snap, mint, t) {
    const key = `${mint}@${t}`;
    if (snap.memo.has(key)) return snap.memo.get(key);
    this.stats.dbReads++;
    let v = null;
    try { const r = this.model.db.usdPriceAt(mint, t); v = r && r.priceUsd > 0 ? r.priceUsd : null; } catch { v = null; }
    if (snap.memo.size < MEMO_MAX) snap.memo.set(key, v);
    return v;
  }

  // ---------------------------------------------------------------- one row
  /** USD price now: the model's (from reserves), else the newest stored trade's (a coin under a stock/asset or newer coin parent); `px` a build's memo. */
  priceUsdOf(c, px) {
    const pr = this.model.priceOf(c.mint);
    const usd = num(pr?.priceUsd);
    if (usd != null) return usd;
    return this.lastUsd(c.mint, px);
  }
  /** The newest stored trade's USD price, once per build (`px`). */
  lastUsd(mint, px) {
    if (px.has(mint)) return px.get(mint);
    let v = null;
    try { v = num(this.model.db.lastPriceUsd(mint)); } catch { v = null; }
    px.set(mint, v);
    return v;
  }
  /**
   * Liquidity in USD: the real quote side (the curve's real quote reserves, the pool's quote vault once migrated, as
   * the model reads locked value) times the quote's USD price. Not pricing.mjs liqQuoteOf: on the curve that is the
   * virtual reserves, which include the curve's starting virtual quote (about 30 SOL on pump.fun), so a coin with $40
   * of real buys read as thousands of dollars of liquidity and dropped by that much when it migrated. The map's mcap
   * cap keeps its own virtual reading on purpose.
   */
  liqUsdOf(c, px) {
    let q = null;
    try {
      const raw = c.migrated ? c.poolQuote : c.realQuoteReserves, d = this.model.quoteDecimals(c);
      q = raw == null || d == null ? null : units(raw, d);
    } catch { q = null; }
    if (q == null || !Number.isFinite(q)) return null;
    const qm = c.quoteMint ?? SOL_MINT;
    let qu = num(this.model.quoteUsdOf(qm));
    if (qu == null && this.model.coins.has(qm)) qu = this.lastUsd(qm, px);
    return qu == null ? null : r2(q * qu);
  }

  /** The 2-minute line of a coin: USD closes, carried forward, null before its first priced trade. */
  #spark(snap, A, mint) {
    let cur = A?.pp ?? null;
    if (cur == null) cur = this.#dbPrice(snap, mint, snap.from - 1);
    const p = new Array(SPARK_N);
    for (let j = 0; j < SPARK_N; j++) {
      if (A?.st && A.st[j] > -Infinity) cur = A.sp[j];
      p[j] = cur == null ? null : sig6(cur);
    }
    return { from: snap.from, step: SPARK_STEP, p };
  }

  /**
   * The shared COIN ROW (README §API) of coin `c` over timeframe `tf`: `at` the time `existing` is measured from (a
   * wake-up's start, else now), `sinceStart` the family's measure (null outside a wake-up), `px` the build's memo of
   * stored prices. `safety` false leaves `safety` null for the caller to fill once it knows the row is listed: asking
   * lib/holders.mjs queues chain reads (never awaited), and a dust row that is then dropped must not cost any.
   */
  row(c, snap, tf, { at = snap.nowS, sinceStart = null, px = new Map(), safety = true } = {}) {
    const model = this.model, m = c.mint, k = TF_KEYS.indexOf(tf), A = snap.per.get(m);
    const r = model.ref(c);
    const priceUsd = this.priceUsdOf(c, px);
    let mcapUsd = null;
    try { const v = priceUsd == null ? null : r2(priceUsd * units(c.tokenTotalSupply ?? 0, model.decimalsOf(m))); mcapUsd = Number.isFinite(v) ? v : null; } catch { mcapUsd = null; }
    const T = A?.tf[k];
    let p0 = T?.bp ?? null;
    if (p0 == null) p0 = this.#dbPrice(snap, m, snap.cuts[k]);
    if (p0 == null) p0 = T?.fp ?? null;
    const chg = p0 > 0 && priceUsd != null ? r1((priceUsd / p0 - 1) * 100) : null;
    const T5 = A?.tf[1], liqUsd = this.liqUsdOf(c, px);
    return {
      mint: m, name: r.name, symbol: r.symbol, image: r.image, createdAt: c.createdAt ?? null,
      existing: c.createdAt == null || c.createdAt < at - EXISTING_S, mcapUsd, priceUsd, sinceStart,
      buyers5m: T5 ? T5.buyers : 0,
      tf: { p0, chg: Number.isFinite(chg) ? chg : null, volUsd: r2(T?.v ?? 0), buys: T?.buys ?? 0, sells: T?.sells ?? 0, buyers: T?.buyers ?? 0, holding: T?.holding ?? 0 },
      liqUsd,
      spark: this.#spark(snap, A, m),
      safety: safety ? this.safetyOf(c) : null,
      // An undated coin (the creation probe gave up on a busy curve) is not an old coin: a third of the undated rows
      // in the 5m top 20 had their first stored trade under 2 h earlier. So the page gets a lower bound, never "old".
      firstSeenAt: c.createdAt == null ? this.#firstSeenOf(m) : null,
      graduated: !!c.migrated,
      // A large nominal cap on almost no real liquidity (the cap is price x supply; under about 1 % of it is in the
      // pool). Only from $1M: a curve coin sold back to its starting price has near-zero real reserves at a $3K cap,
      // and that is an ordinary child, not this. Unknown cap or liquidity: not flagged.
      thin: mcapUsd != null && liqUsd != null && mcapUsd >= THIN_MCAP_USD && mcapUsd > THIN_RATIO * liqUsd,
    };
  }

  /**
   * What the stories and the new-launches rows carry on top of `row()` while NEW_VIEW or REWARDS is on (in steps, a
   * yield every 32): `tf.sellers` (distinct wallets with a $1+ sale in the window, as `buyers` counts $1+ buys), `holders`
   * (lib/holder-book.mjs `{ n, top10Pct }`, with `approx` when only about right, null while not known) and, with REWARDS=on, `reward` (lib/rewards.mjs label or
   * null). Memory only. The listed coins are named to both, which read what they miss on their own time; `note` false
   * (bot dust) asks for nothing.
   */
  *factsGen(rows, snap, tf, { note = true } = {}) {
    const F = this.facts, k = TF_KEYS.indexOf(tf);
    if (!F) return;
    let n = 0;
    for (const r of rows) {
      if ((++n & 31) === 0) yield "facts";
      r.tf.sellers = snap.per.get(r.mint)?.tf[k].sellers ?? 0;
      r.holders = F.book?.of(r.mint) ?? null;
      if (F.rewards) r.reward = F.rewards.rewardOf(r.mint);
    }
    if (!note) return;
    const mints = rows.map((r) => r.mint);
    F.book?.want(mints); F.rewards?.note(mints);
  }
  /**
   * The wallet that launched coin `c` as the deployer facts name it (model.creatorKey), or null. With `facts` on a
   * holder-reward coin has none: its creator is a program account, one per coin, never a person.
   */
  #launcherOf(c) { return !c || (this.facts && c.holderReward) ? null : this.model.creatorKey?.(c) ?? c.creator ?? null; }

  // ---------------------------------------------------------------- the new-launches list (lib/new-coins.mjs)
  /** A build's memos for listRow and listOrigin: stored prices, linked post ids by mint, deployers by wallet. */
  listCtx() { return { px: new Map(), ids: new Map(), dep: new Map() }; }
  /** Market cap now (USD) or null, as row() computes it. */
  mcapUsdOf(c, px) { return this.capAt(c, this.priceUsdOf(c, px)); }
  /** Market cap (USD) of coin `c` at the price `p` (USD a token), or null. */
  capAt(c, p) { try { const v = p == null ? null : p * units(c.tokenTotalSupply ?? 0, this.model.decimalsOf(c.mint)); return Number.isFinite(v) ? v : null; } catch { return null; } }
  /**
   * One coin as a stories row: parent, family, its stored narrative tag, `storyLine`, `deployer` and the safety facts that
   * cost no chain read. The line: #newLine; null when nothing it has may be shown, and then `has` says what it has
   * (`{ k, text }`, #linkFactOf: "links a TikTok video"). Nothing is asked of the tagger or the post reader.
   */
  listRow(c, snap, tf, ctx) {
    const model = this.model, wk = model.wakeups, nt = this.narr?.on ? this.narr : null, q = c.quoteMint;
    let r = this.row(c, snap, tf, { sinceStart: wk?.sinceStartOf?.(c) ?? null, px: ctx.px, safety: false });
    r.safety = this.safetyOf(c, { holders: false });
    r.parent = q && q !== SOL_MINT ? this.#parentRef(q) : null;
    r.family = q && q !== SOL_MINT ? wk?.familyState?.(q) ?? null : null;
    try { const t = nt?.tagOf(c.mint); if (t) r.narrative = t; } catch { /* no tag */ }
    try { const id = postOf(model.metaFor(c)); if (id) ctx.ids.set(c.mint, id); } catch { /* no post */ }
    const posts = wk?.narrative?.posts ?? null;
    try { r.storyLine = this.#newLine(r, ctx.ids, nt, posts); } catch { r.storyLine = null; }
    if (!r.storyLine) { try { r.has = this.#linkFactOf(c, ctx.ids.get(c.mint), posts); } catch { /* the page says when it launched */ } }
    // HEADER_ONE shadow / on: the row before any ladder, for the comparison (#h1New)
    const pre = this.headerOne !== "off" ? { storyLine: r.storyLine ?? null, has: r.has ?? null } : null;
    // LORE_FALLBACK shadow / on: the lore ladder below the row's model line (#loreNew); on, its line and `has` are the
    // ladder's. HEADER_ONE=on: the same ladder with the one picker (lib/coin-lines.mjs loreLine `one`), sent whatever LORE_FALLBACK is
    let lore = null;
    if (this.lore !== "off" || this.headerOne === "on") { try { lore = this.#loreNew(r, c, ctx.ids.get(c.mint), posts); } catch (e) { this.log.warn?.(`coinrows: lore ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); } }
    if (pre) { try { this.#h1New(r, c, ctx.ids.get(c.mint), posts, pre, lore); } catch (e) { this.log.warn?.(`coinrows: header one ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); } }
    try { r.deployer = this.#deployerOf(c.mint, snap.nowS, ctx.dep); } catch { r.deployer = null; }
    return r;
  }
  /**
   * The X post a card's coins link, as a stories card's `post`: the lead coin's, else the first coin's that links one; null
   * when none does. `{ id, handle, text, at, url }`; one nothing is stored of yet has no handle, no text and `unread: true`
   * (lib/stories.mjs); one X refused, or stored without its words, has null for both. Nothing is queued.
   */
  listPost(rows, { lead, ids, nowS }) {
    const id = ids.get(lead) ?? rows.map((r) => ids.get(r.mint)).find(Boolean) ?? null;
    if (!id) return null;
    // `mints`: the rows that link it themselves (a card can be one by its coins' name alone), so a page that leaves rows
    // out never names this post as the source of a coin that does not link it
    const p = this.#storyPost(id, { queue: false }), to = { at: postTime(id, nowS * 1000), url: postUrl(id), mints: rows.filter((r) => ids.get(r.mint) === id).map((r) => r.mint) };
    if (p) return { id, handle: p.handle, text: p.text, ...to };
    let st = "idle";
    try { st = this.model.wakeups?.narrative?.posts?.state?.(id) ?? "idle"; } catch { /* as not read */ }
    return st === "ok" || st === "none" ? { id, handle: null, text: null, ...to } : { id, handle: null, text: "", ...to, unread: true };
  }
  /**
   * A card's `origin` (#originOf): who posted or launched it, from memory. `post` (listPost) is its source also while its
   * handle is not known: a coin that links a post must never read as one with "No post or link".
   */
  listOrigin(rows, { lead, post = null, ids, nowS }) {
    const link = post && !post.handle ? { source: { kind: "post", handle: null, at: post.at, url: post.url } } : null;
    try { return { ...this.#originOf(rows, { lead, post, ids, nowS }), ...link }; } catch { return { source: null, deployer: null, deployers: 0, lead: null, ...link }; }
  }
  /** Sets `buyers` on each of `cards`: the distinct $1+ buyers over all its coins (#cardBuyersGen). */
  cardBuyersGen(snap, tf, cards) { return this.#cardBuyersGen(snap, tf, cards); }
  /**
   * The wallet spread of `mints` over the held trades (the last hour, so the whole life of a younger coin), one stepped
   * pass: Map<mint, { usd, last, top3Usd, buyers }>, the same $1 rule as `buyers` (lib/group-rows.mjs, GROUP_ROWS).
   */
  *spreadGen(mints) {
    const of = new Map(), a = this.a, end = a.length; // a swap during a yield leaves this array as it was: read on
    for (const m of mints) of.set(m, { usd: 0, last: 0, v: new Map(), b: new Set() });
    if (!of.size) return of;
    for (let i = this.h, n = 0; i < end; i++) {
      if ((++n & 1023) === 0) yield "spread";
      const e = a[i], x = e ? of.get(e.m) : null;
      if (!x) continue;
      x.usd += e.v; if (e.t > x.last) x.last = e.t;
      if (!e.u) continue;
      if (e.v > 0) x.v.set(e.u, (x.v.get(e.u) ?? 0) + e.v);
      if (e.b && e.v >= MIN_USD) x.b.add(e.u);
    }
    for (const [m, x] of of) {
      yield "spread coin";
      let p = 0, q = 0, r = 0, n = 0;
      for (const v of x.v.values()) { if ((++n & 4095) === 0) yield "spread coin"; if (v > p) { r = q; q = p; p = v; } else if (v > q) { r = q; q = v; } else if (v > r) r = v; }
      of.set(m, { usd: x.usd, last: x.last, top3Usd: p + q + r, buyers: x.b.size });
    }
    return of;
  }

  /**
   * An undated coin's first stored trade (unix s; null when it has none), one indexed read per coin, then remembered.
   * Remembered for the process's life on purpose: the per-mint trim deletes a busy coin's oldest rows, so a fresh read
   * would move the time forward and "seen 40m+" would shrink; the first value read stays a true lower bound.
   */
  firstSeenOf(mint) { return this.#firstSeenOf(mint); }
  /** firstSeenOf from what is remembered only (no read): null when the first trade was never read and no bound is known. */
  firstSeenKnown(mint) { return this.#floorOf(mint, this.firstSeen.get(mint) ?? null); }
  #firstSeenOf(mint) {
    const F = this.firstSeen;
    if (F.has(mint)) return this.#floorOf(mint, F.get(mint));
    let v = null;
    this.stats.firstReads++;
    try { v = num(this.model.db.tradeFirstTime(mint)); } catch { v = null; }
    F.set(mint, v);
    if (F.size > FIRST_MAX) F.delete(F.keys().next().value);
    return this.#floorOf(mint, v);
  }
  /**
   * `v` moved back to the coin's `createdBefore` when older: the oldest curve signature the age look-up read (AGE_PROBE,
   * lib/age-probe.mjs). The coin is at least that old, so "seen Xm+" stays a lower bound, only a better one.
   */
  #floorOf(mint, v) { const b = this.model.coins?.get?.(mint)?.createdBefore; return Number.isFinite(b) && b > 0 && !(v != null && v <= b) ? b : v; }

  /** `{ devPct, top10Pct, sniperPct, state }`: holder facts from lib/holders.mjs (state theirs; "unknown" without one), the sniper share from the recorded launch (lib/wakeups.mjs). `holders` false asks for no holder facts (no chain read is queued): the sniper share only. */
  safetyOf(c, { holders = true } = {}) {
    let h = null;
    try { h = holders ? this.holders?.get(c) ?? null : null; } catch (e) { this.log.warn?.(`coinrows: holders ${c.mint}: ${e?.message ?? e}`); }
    let sniperPct = null;
    try { sniperPct = this.model.wakeups?.sniperOf?.(c) ?? null; } catch (e) { this.log.warn?.(`coinrows: sniper ${c.mint}: ${e?.message ?? e}`); }
    return { devPct: h?.devPct ?? null, top10Pct: h?.top10Pct ?? null, sniperPct, state: h?.state ?? "unknown" };
  }

  // ---------------------------------------------------------------- trending
  /**
   * The body of GET /api/trending?tf= (README §API): coins ranked by `holding` (wallets that bought $1+ in the timeframe
   * and have not sold since), then its USD volume, then the mint; without creator-fact coins (lib/wakeups.mjs), coins
   * nobody bought and dust; over 1m only coins with FLOOR_1M+ buyers (the head of the file). Each row names its parent (null for a coin priced in SOL) and whether that family is
   * waking up. Built once per snapshot and served while that snapshot is current.
   */
  async trending(tf, { stale = false } = {}) {
    this.stats.served++;
    const hit = this.trend.get(tf);
    if (hit && hit.snap === this.current()) return hit.body;
    const job = this.#trendJob(tf);
    if (stale && this.#fresh(hit)) { this.stats.servedStale++; return hit.body; }
    return job;
  }
  /** Whether a cached body may be served while its rebuild runs: installed under STALE_MS ago, snapshot under STALE_SNAP_MAX_MS old. */
  #fresh(hit) {
    if (!hit || !Number.isFinite(hit.builtAt) || !Number.isFinite(hit.snap?.at)) return false;
    const now = this.now();
    return now - hit.builtAt < STALE_MS && now - hit.snap.at < STALE_SNAP_MAX_MS;
  }
  /** The trending build of `tf` in flight, started when none is (its failure is logged when nobody waits for it). */
  #trendJob(tf) {
    let job = this.trendJobs.get(tf);
    if (!job) {
      const t0 = performance.now();
      let t1 = t0;
      job = this.snap().then((snap) => { t1 = performance.now(); return runSliced(this.#trendGen(snap, tf)); }).then((run) => {
        const t2 = performance.now();
        this.stats.trendBuilt++; this.stats.lastTrendMs = r2(run.cpuMs);
        if (run.maxSliceMs > this.stats.trendMaxSliceMs) this.stats.trendMaxSliceMs = r2(run.maxSliceMs);
        this.stats.lastTrendWaitMs = { snap: r2(t1 - t0), build: r2(t2 - t1), total: r2(t2 - t0) };
        this.trend.set(tf, { ...run.value, builtAt: this.now() });
        return run.value.body;
      }).finally(() => this.trendJobs.delete(tf));
      job.catch((e) => { this.log.warn?.(`coinrows: trending ${tf}: ${e?.message ?? e}`); });
      this.trendJobs.set(tf, job);
    }
    return job;
  }

  /**
   * In steps: one over the snapshot's coins (a yield every 1 024) to pick the candidates, a sort, then a yield after
   * every candidate looked at: its first creator check, sniper share and stored prices may each read sqlite, and the
   * shared scheduler keeps stepping one job until its 8 ms are spent, so the extra yields cost nothing.
   */
  *#trendGen(snap, tf) {
    const p = yield* this.#pickGen(snap, tf, { max: TREND_MAX, scan: TREND_SCAN, safety: true });
    // `floor`: the buyers a coin needs over this timeframe to be listed (0: none); `floor5m`: 0 (no 5-minute rule any
    // more; kept for older pages); `candidates`: the tracked coins that met the floor, before creator facts, dust and the cap.
    return { at: p.at, snap, body: { asOf: snap.nowS, tf, floor: p.floor, floor5m: p.floor5m, candidates: p.candidates, rows: p.rows } };
  }

  /**
   * The rows of a list over `tf` by the trending rules, at most `max` (candidates looked at, at most `scan`), in rank
   * order: `{ at, floor, floor5m (0), candidates, past, rows }` (`past`: candidates never looked at, past the caps).
   * `safety` false leaves every row's `safety` null for the caller to fill.
   */
  *#pickGen(snap, tf, { max, scan, safety, byBuyers = false }) {
    const model = this.model, wk = model.wakeups, k = TF_KEYS.indexOf(tf), at = this.now();
    const floor = tf === "1m" ? FLOOR_1M : 0;
    const cands = [];
    let n = 0;
    for (const [m, A] of snap.per) {
      if ((++n & 1023) === 0) yield;
      const T = A.tf[k];
      if (T.buyers < 1 || T.buyers < floor) continue;
      if (!inTrending(model, model.coins.get(m))) continue; // never listed: not counted in `candidates` either
      cands.push({ m, b: T.buyers, h: T.holding, v: T.v });
    }
    yield;
    // stories (`byBuyers`): by buyers over the timeframe first, the measure the page ranks by, so a cap leaves out the
    // least-bought coins, never a coin with many buyers who have since sold
    cands.sort(byBuyers ? (x, y) => y.b - x.b || y.h - x.h || y.v - x.v || byMint(x.m, y.m) : (x, y) => y.h - x.h || y.v - x.v || byMint(x.m, y.m));
    const rows = [], px = new Map();
    let seen = 0;
    for (const x of cands) {
      if (rows.length >= max || seen >= scan) break;
      seen++;
      yield;
      const c = model.coins.get(x.m);
      if (!inTrending(model, c) || wk?.deadWhy(c, at)) continue;
      const row = this.row(c, snap, tf, { sinceStart: wk?.sinceStartOf?.(c) ?? null, px, safety: false });
      if (isDust(row)) continue;
      if (safety) row.safety = this.safetyOf(c);
      const q = c.quoteMint;
      row.parent = q && q !== SOL_MINT ? this.#parentRef(q) : null;
      row.family = q && q !== SOL_MINT ? wk?.familyState?.(q) ?? null : null;
      rows.push(row);
    }
    return { at, floor, floor5m: 0, candidates: cands.length, past: cands.length - seen, rows };
  }
  // Not the cards' parent ref (lib/wakeups.mjs: name and isCoin too): a trending row only draws the parent's ticker and logo.
  #parentRef(mint) { return { mint, symbol: this.model.nameOf(mint).symbol, image: imageProxyUrl(this.model.imageOfMint(mint)) }; }

  // ---------------------------------------------------------------- stories
  /**
   * The body of GET /api/stories?tf= (README §API): the trending rows (same rules, most buyers first, up to STORY_ROWS) grouped
   * by lib/stories.mjs into cards (an X post coins link, a family waking up), the loose rows of no card, and the bot
   * dust apart. Every card and every loose row is sent, ranked together on one list (#rankOne: `rank` on each); the page
   * pages them. Built once per snapshot and served while that snapshot is current, like trending. The waking families
   * come from the wake-up list's own build over the same timeframe (lib/wakeups.mjs storyWakes).
   */
  async stories(tf, { stale = false } = {}) {
    this.stats.served++;
    if (stale) this.lastStoryTf = tf; // a visitor's view (the HTTP routes ask with stale): the one early builds rebuild
    const hit = this.story.get(tf);
    if (hit && hit.snap === this.current()) return hit.body;
    const job = this.#storyJob(tf);
    if (stale && this.#fresh(hit)) { this.stats.servedStale++; return hit.body; }
    return job;
  }
  /**
   * POST_PUSH=on (lib/post-push.mjs, the speed review's "Build first" 1): post `id` was just stored. A stories body is
   * built once per snapshot and then served unchanged (stale-while-revalidate up to STALE_MS), so a page that reads
   * again on the `post` event would get the body without the post. Every stories body served in the last PUSH_VIEW_MS
   * that shows the post (a row links it, or a card's post, quoted post or chain is it) is therefore built again, and the
   * promise settles when that build is installed (the event is sent after it, bounded by the caller); null when no body
   * shows it. At most one such rebuild per timeframe per SNAP_TTL_MS, the rate a read view rebuilds at anyway, and one
   * waiting rebuild per timeframe takes every post stored before it starts. It reads the stored posts like any build
   * (asks for posts go through the same line, pace and caps): nothing else is fetched.
   */
  postStored(id) {
    if (typeof id !== "string" || !id) return null;
    this.pushStats.asked++;
    const now = this.now(), waits = [];
    for (const [tf, hit] of this.story) {
      if (!(now - (hit?.builtAt ?? -Infinity) < PUSH_VIEW_MS) || !storyShowsPost(this.storyIn.get(tf), hit.body, id)) continue;
      waits.push(this.#pushBuild(tf));
    }
    if (!waits.length) return null;
    this.pushStats.shown++;
    return Promise.all(waits).then(() => {});
  }
  /** The rebuild of `tf` for stored posts: the waiting one, else a new one (after the one under way, and SNAP_TTL_MS after the last). */
  #pushBuild(tf) {
    const q = this.pushBuilds.get(tf);
    if (q && !q.started) return q.p;
    const e = { started: false, p: null };
    e.p = (q ? q.p : Promise.resolve()).then(() => new Promise((r) => { this.later(Math.max(0, (this.pushBuiltAt.get(tf) ?? -Infinity) + SNAP_TTL_MS - this.now()), r); })).then(async () => {
      // a build under way may have read the posts before this one was stored: the rebuild starts after it
      const busy = this.storyJobs.get(tf);
      if (busy) await busy.catch(() => {});
      e.started = true; this.pushBuiltAt.set(tf, this.now()); this.pushStats.builds++;
      await this.#storyJob(tf);
    }).catch((err) => { this.pushStats.errors++; this.log.warn?.(`coinrows: post rebuild ${tf}: ${err?.message ?? err}`); })
      .finally(() => { if (this.pushBuilds.get(tf) === e) this.pushBuilds.delete(tf); });
    this.pushBuilds.set(tf, e);
    return e.p;
  }
  /** The stories build of `tf` in flight, started when none is (its failure is logged when nobody waits for it). */
  #storyJob(tf) {
    let job = this.storyJobs.get(tf);
    if (!job) {
      const wk = this.model.wakeups;
      const wakes = wk?.storyWakes ? wk.storyWakes(tf).catch((e) => { this.log.warn?.(`coinrows: story wake-ups: ${e?.message ?? e}`); return new Map(); }) : new Map();
      job = Promise.all([this.snap(), wakes]).then(([snap, w]) => runSliced(this.#storyGen(snap, tf, w))).then((run) => {
        this.stats.storiesBuilt++; this.stats.lastStoriesMs = r2(run.cpuMs); this.stats.lastStoriesStep = { ms: r2(run.maxStepMs), at: run.maxStepAt ?? null };
        if (run.maxSliceMs > this.stats.storiesMaxSliceMs) this.stats.storiesMaxSliceMs = r2(run.maxSliceMs);
        this.story.set(tf, { ...run.value, builtAt: this.now() });
        return run.value.body;
      }).finally(() => this.storyJobs.delete(tf));
      job.catch((e) => { this.log.warn?.(`coinrows: stories ${tf}: ${e?.message ?? e}`); });
      this.storyJobs.set(tf, job);
    }
    return job;
  }

  /**
   * GET /api/stories/snapshot (loopback only; docs/STORY-LINKS-SPEC.md P4): the inputs of the last stories grouping of
   * `tf` (lib/stories.mjs groupStories) and the tagger's texts, for scripts/story-snapshot.mjs and story-replay.mjs, so
   * a grouping can be replayed and labelled without reading the database. Builds the view first when it never was.
   * Read from memory and stored rows only: no post fetch, no tagger offer, nothing queued. `{ v, at (ms), nowS, tf,
   * links (the mode), tagging (the tagger was on), rows, ids: mint → post id, posts: post id → { handle, text, quotes? } | null, wakes: parent mint →
   * wake, tags: mint → { id, title, theme }, answered: mint → true, subjects: narrative id → { key, title, quiet } |
   * null, newCoins1h: narrative id → n, texts: mint → NarrTags.describe (no picture), refs: mint → [{ id, name, kind,
   * how }], specific: entity id → bool, parody: mint → { ticker }, started: mint → unix s, wide: [the page's coin and parent
   * mints that are wide parents (lib/wakeups.mjs wideParent), read now], unread: [linked post ids nothing is stored of (never fetched), read now] }`; null when there are no stories.
   */
  async storiesSnapshot(tf) {
    if (!this.storyIn.has(tf)) await this.stories(tf);
    const s = this.storyIn.get(tf);
    if (!s) return null;
    const nt = s.nt?.on ? s.nt : null;
    const rows = s.rows.map(({ storyLine, ...r }) => r);
    const ids = {}, posts = {}, wakes = {}, tags = {}, answered = {}, subjects = {}, newCoins1h = {}, texts = {}, refs = {}, specific = {}, parody = {}, started = {};
    const post = (id) => { if (id != null && !(id in posts)) posts[id] = this.#storyPost(id, { queue: false }); };
    for (const [m, id] of s.ids) { ids[m] = id; post(id); }
    // the linked posts nothing is stored of (never fetched: not gone), for scripts/head-replay.mjs
    const unread = [];
    { const xs = this.model.wakeups?.narrative?.posts; for (const id of new Set(s.ids.values())) { let st = null; try { st = xs?.state?.(id) ?? null; } catch { st = null; } if (st === "wait" || st === "idle") unread.push(id); } }
    for (const [m, w] of s.wakes ?? new Map()) { wakes[m] = w; post(w?.postId ?? null); }
    for (const [m, t] of s.tags) tags[m] = { id: t.id, title: t.title, theme: t.theme };
    const ask = (f, fb) => { try { return f(); } catch { return fb; } };
    // As of the build (#storyGen): the answers, the named things and whether each is specific, the story starts, the
    // subjects and the new-coin counts are that build's memos, so a replay groups exactly what the page grouped. Read
    // now, for reading only: the coins' texts, joke tickers and posts (they do not change the grouping), and, with links off
    // (no memos), the named things (a counterfactual for the links replay, which a sidecar can override).
    const memo = s.lf?.memo ?? null, sid = this.links?.ids ?? null, page = new Set(), mints = new Set();
    for (const r of rows) { page.add(r.mint); for (const c of r.copies ?? []) page.add(c.mint); }
    for (const m of page) mints.add(m);
    for (const r of rows) if (r.parent?.mint) mints.add(r.parent.mint);
    const wk = this.model.wakeups, wide = [];
    for (const m of mints) {
      if (typeof wk?.wideParent === "function" && ask(() => wk.wideParent(m), false)) wide.push(m);
      const st = memo ? memo.started.get(m) ?? null : sid?.startedOf ? ask(() => sid.startedOf(m, s.nowS), null) : null;
      if (Number.isFinite(st)) started[m] = st;
      if (!nt || !page.has(m)) continue;
      if (s.answered?.has(m)) answered[m] = true;
      const d = ask(() => nt.describe?.(m) ?? null, null);
      if (d) texts[m] = d;
      const rf = memo ? memo.refs.get(m) ?? [] : ask(() => nt.refsOf(m), []);
      if (rf.length) { refs[m] = rf; for (const x of rf) if (Number.isInteger(x.id) && !(x.id in specific)) specific[x.id] = memo?.spec.has(x.id) ? memo.spec.get(x.id) : ask(() => nt.specific(x.id), false); }
      // the joke ticker (for reading: the grouping goes by the refs), when the build's refs carry a parody
      const pd = rf.some((x) => x.how === "parody") ? ask(() => nt.parodyOf?.(m) ?? null, null) : null;
      if (pd) parody[m] = pd;
    }
    if (nt) for (const t of s.tags.values()) {
      if (t.id in subjects) continue;
      const sj = s.subj?.has(t.id) ? s.subj.get(t.id) : this.subjects ? ask(() => this.subjects(t) ?? null, null) : null;
      subjects[t.id] = sj && typeof sj.key === "string" ? { key: sj.key, title: sj.title, quiet: !!sj.quiet } : null;
      newCoins1h[t.id] = s.nc1h?.has(t.id) ? s.nc1h.get(t.id) : ask(() => nt.newCoins1h(t.id, s.nowS), 0);
    }
    return { v: 1, at: s.at, nowS: s.nowS, tf, links: s.links, tagging: !!nt, rows, ids, posts, wakes, tags, answered, subjects, newCoins1h, texts, refs, specific, parody, started, wide, unread };
  }

  /**
   * `{ handle, text }` of post `id` when both are stored and may be shown, else null (not fetched yet, gone, refused).
   * Asking queues the text's fetch: at low priority (lib/xposts.mjs: such asks stop at half its line and half
   * its day), so a post nobody opened a coin page for still gets its card a little later; with `first` (the head of the
   * list, FIRST_ROWS) at full priority, leaving POST_RESERVE requests of the day to others.
   */
  #storyPost(id, { queue = true, first = false } = {}) {
    const n = this.model.wakeups?.narrative;
    if (!n?.postState) return null;
    try {
      const s = n.postState(id, first ? { low: false, reserve: POST_RESERVE, mayQueue: () => queue } : { low: true, mayQueue: () => queue });
      if (s.state !== "ok" || !s.handle) return null;
      // A post without words of its own may still lead a grouped card when its link is a post that has words (the
      // card then gets "Quoted post says ..."): read from what is stored, never queued.
      let quotes = false;
      if (wordCount(s.text) === 0) { try { quotes = wordCount(n.posts?.quoteOf?.(id, { queue: false })?.quoted?.text) > 0; } catch { quotes = false; } }
      return { handle: s.handle, text: s.text ?? "", ...(quotes ? { quotes: true } : null) };
    } catch (e) { this.log.warn?.(`coinrows: post ${id}: ${e?.message ?? e}`); return null; }
  }

  /**
   * Sets `card.buyers` on each card: the distinct wallets with a $1+ buy (MIN_USD, as the rows' `tf.buyers`) in the
   * timeframe's window, over every coin of the card, copies included (a dust copy excepted): the very trades the snapshot read (arrival
   * numbers up to `snap.seq`, trade time after cuts[k] with no upper bound, as the rows), so it never exceeds the sum of
   * the rows. A held trade let go since the snapshot (past the hour, or the cap) is missed: a few wallets low at most.
   * Returns the site's tracked buyers over the same trades: distinct wallets with a $1+ buy of any tracked coin (the
   * attention series' site row counts tracked coins too), the bottom of every card's share; null when unknown.
   */
  *#cardBuyersGen(snap, tf, cards) {
    const k = TF_KEYS.indexOf(tf), cut = snap.cuts?.[k], seq = snap.seq;
    const of = new Map(), sets = cards.map(() => new Set()), site = new Set(), tracked = new Map(), coins = this.model.coins;
    // a dust copy (lib/stories.mjs 5b) is shown only: its bot-dust wallets are no buyers of the card
    cards.forEach((c, i) => { for (const r of c.coins ?? []) { of.set(r.mint, i); for (const cp of r.copies ?? []) if (!cp.dust) of.set(cp.mint, i); } });
    if (k < 0 || !Number.isFinite(cut) || !Number.isFinite(seq)) { for (const c of cards) c.buyers = null; return null; }
    const a = this.a, end = a.length; // a swap during a yield leaves this array as it was: read on
    for (let i = this.h, n = 0; i < end; i++) {
      if ((++n & 1023) === 0) yield;
      const e = a[i];
      if (!e) continue;
      if (e.s > seq) break; // arrived after the snapshot: so did every later one
      if (!e.b || !e.u || e.v < MIN_USD || e.t <= cut) continue;
      const ci = of.get(e.m);
      if (ci !== undefined) sets[ci].add(e.u);
      let tk = tracked.get(e.m);
      if (tk === undefined) tracked.set(e.m, tk = inTrending(this.model, coins?.get(e.m)));
      if (tk) site.add(e.u);
    }
    cards.forEach((c, i) => { c.buyers = sets[i].size; });
    return site.size;
  }

  /**
   * The story gate over every card of the grouping (not only the listed ones: a passing story must be able to rise into
   * the list): one pass over the held trades of the last hour (lib/story-gate.mjs). Each pass is recorded once an hour per
   * story (table story_gate). With mode "on" each card carries `gate` and the one list (#rankOne) puts passing stories
   * first by their score; in shadow mode the body is unchanged.
   */
  *#storyGateGen(snap, tf, g) {
    const t0 = performance.now(), model = this.model, att = model.attention, wb = model.wordBursts ?? null, cards = g.all ?? g.cards;
    // one source of verdicts: the 5-minute build (the timer's, or a visitor's) computes and records them; the other
    // timeframes reuse the last one (2 min at most) by story key, so a story passes or fails the same on every tab
    if (tf !== "5m") {
      const c = this.gateVals;
      if (this.storyGate.mode === "on" && c && snap.nowS - c.at <= 120) this.#gateMark(cards, c.vals);
      return;
    }
    // the verdicts of this very snapshot were made already (the timer's build and a visitor's on one snapshot): reused
    // when they cover every card, so the held hour is scanned and recorded once
    const prev = this.gateVals;
    if (prev && prev.at === snap.nowS && cards.every((card) => prev.vals.has(card.key))) {
      if (this.storyGate.mode === "on") this.#gateMark(cards, prev.vals);
      return;
    }
    let vals;
    try {
      vals = yield* storyGateGen({
        cards, trades: this.a, from: this.h, end: this.a.length, nowS: snap.nowS, solUsd: model.solUsd, cfg: this.storyGate.cfg,
        creatorOf: (m) => model.coins.get(m)?.creator ?? null,
        // a card of two or more stories (a family beside its chosen post): its keys summed, as its attention is (cardAttention:
        // a subject card is not summed, its coins are filed under the subject key too)
        liftOf: (k, card) => (!card?.subject && Array.isArray(card?.keys) && card.keys.length > 1 && att?.liftOfKeys ? att.liftOfKeys(card.keys, snap.nowS) : att?.liftOf?.(k, snap.nowS)) ?? null,
        wordsOf: (card) => { const w = new Set(); for (const r of card.coins ?? []) for (const x of launchWords(r.name, r.symbol)) w.add(x); return [...w]; },
        creatorsOf: (w) => wb?.creators(w, snap.nowS) ?? 0,
      });
    } catch (e) { this.log.warn?.(`coinrows: story gate: ${e?.message ?? e}`); return; }
    this.gateVals = { at: snap.nowS, vals };
    const hour = Math.floor(snap.nowS / 3600) * 3600;
    let passing = 0;
    for (const card of cards) {
      const v = vals.get(card.key);
      if (!v?.pass) continue;
      passing++;
      // the title by the card's kind: a post or family card may carry its coins' shared narrative too
      const title = card.kind === "narrative" ? card.subject?.title ?? card.narrative?.title ?? null
        : card.kind === "post" ? (card.post?.handle ? `@${card.post.handle}: ${String(card.post.text ?? "").slice(0, 120)}` : card.narrative?.title ?? (card.post?.unread ? `unread post ${card.post.id}` : null))
        : card.family ? `$${card.family.symbol ?? "?"} family` : card.narrative?.title ?? null;
      try { if (model.db?.storyGatePut?.({ key: card.key, hour, at: snap.nowS, mode: this.storyGate.mode, title, v })) this.gateStats.recorded++; }
      catch (e) { this.log.warn?.(`coinrows: story gate record: ${e?.code ?? e?.message ?? e}`); }
    }
    if (this.storyGate.mode === "on") this.#gateMark(cards, vals);
    this.gateStats.built++; this.gateStats.passing = passing; this.gateStats.lastMs = r2(performance.now() - t0);
  }
  /**
   * One wave pass (#storyGen): lib/wave-cards.mjs over `g`'s cards and loose rows, the stability memory, the history of
   * this hour of the day (#topicHistory). Health coinRows.waveCards takes its counts; the first build of an hour whose
   * page has tagged coins writes the hour to topic_hours (and trims past 30 days). `apply` (WAVE_CARDS=on, a served
   * build): `g.cards` / `g.loose` become the page with the wave cards in, each with its `origin` and `storyKind` as any
   * card, and the one list is ranked again (rankOne: a wave card's buyers are its members' summed).
   */
  #waves(g, nt, nowS, { apply, ids }) {
    const model = this.model, dm = new Map();
    // a coin's launching wallet, as the same-name counts read it (lib/model.mjs creatorKey, else the curve's creator)
    const creatorOf = (r) => { if (!dm.has(r.mint)) { let v = null; try { const c = model.coins.get(r.mint); v = c ? model.creatorKey?.(c) ?? c.creator ?? null : null; } catch { v = null; } dm.set(r.mint, typeof v === "string" && v ? v : null); } return dm.get(r.mint); };
    // the wave header's posts (WAVE_HEADER, rule 7): the post a coin links and that post as stored (read only, never
    // queued), with the post it quotes when that is stored; one read per post a build
    const xp = model.wakeups?.narrative?.posts ?? null, pm = new Map();
    const postOf = (id) => {
      if (pm.has(id)) return pm.get(id);
      let v = null;
      const x = this.#storyPost(id, { queue: false });
      if (x) {
        let q = null;
        try { const o = xp?.quoteOf?.(id, { queue: false })?.quoted; if (o?.id && typeof o.text === "string") q = { id: o.id, text: o.text }; } catch { q = null; }
        v = { id, handle: x.handle, text: x.text, at: postTime(id, nowS * 1000), url: postUrl(id), quoted: q };
      }
      pm.set(id, v);
      return v;
    };
    const header = this.waveHeader;
    const res = waveCards({ cards: g.cards, loose: g.loose, topicsOf: (m) => nt.topicsOf(m), creatorOf, nowS, history: this.#topicHistory(nowS), memory: this.waveMem, apply, standing: this.waveStanding, header, postIdOf: (m) => ids?.get(m) ?? null, postOf, words: this.waveWords === "on" });
    this.waveStats = { mode: this.waveCards, ...res.stats };
    // WAVE_THEMES: the page as counted (pageTopics' result: its coins, rows and tag counts), a reference only; the asker
    // works it out on its own timer, never here (no model call on the build path)
    if (this.themes) { try { this.themes.note(res.topics, { standing: this.waveStanding }); } catch (e) { this.log.warn?.(`coinrows: themes: ${e?.code ?? e?.name ?? "error"}`); } }
    const hour = Math.floor(nowS / 3600) * 3600;
    if (this.waveHourAt !== hour && typeof model.db?.topicHoursPut === "function") {
      const rows = topicHourRows(res.topics);
      if (rows.length) {
        this.waveHourAt = hour;
        try { model.db.topicHoursPut(hour, rows, res.topics.pageCoins); model.db.topicHoursTrim?.(hour - TOPIC_KEEP_S); }
        catch (e) { this.log.warn?.(`coinrows: topic hours not stored (${e?.code ?? e?.message ?? "error"})`); }
      }
    }
    if (!apply) return;
    for (const card of res.waveCards) {
      // no member card shows a post (single coins carry none): the post its most-bought coin links, when that post is
      // stored and readable with words (read only, never queued), so the card still shows a member's own words.
      // WAVE_HEADER=on: the pass chose the wave's own post or none (rule 7); no other post stands for the wave
      if (!card.post && header !== "on") {
        try {
          const by = (r) => (Number(r.tf?.buyers) || 0) * 1e6 + (Number(r.buyers5m) || 0);
          for (const r of [...card.coins].sort((a, b) => by(b) - by(a))) {
            const id = ids.get(r.mint); if (!id) continue;
            const x = this.#storyPost(id, { queue: false });
            if (x && wordCount(x.text) > 0) { card.post = { id, handle: x.handle, text: x.text, at: postTime(id, nowS * 1000), url: postUrl(id) }; break; }
          }
        } catch (e) { this.log.warn?.(`coinrows: wave post ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
      }
      try {
        card.origin = this.#originOf(card.coins, { lead: header === "on" ? card.wave?.lead?.mint ?? null : null, post: card.post?.id ? card.post : null, ids, nowS });
        // WAVE_HEADER=on with no wave post: the lead coin's own post or account is not the wave's source (the page says
        // "Most bought: ..." there)
        if (header === "on" && !card.post) card.origin.source = null;
      } catch (e) { card.origin = { source: null, deployer: null, deployers: 0, lead: null }; this.log.warn?.(`coinrows: origin ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
      try { card.storyKind = CoinRows.storyKindOf(card); } catch { card.storyKind = null; }
    }
    g.cards = res.cards; g.loose = res.loose;
    CoinRows.rankOne(g);
  }
  /**
   * The lift rule's history (lib/wave-cards.mjs liftOf): topic_hours at this hour of the day on each of the HISTORY_DAYS
   * days before, the hours that were written (`[{ pageCoins, tags: Map tag → coins }]`). Read once an hour (at most 7
   * indexed reads), kept in memory; [] without a store.
   */
  #topicHistory(nowS) {
    const hour = Math.floor(nowS / 3600) * 3600;
    if (this.waveHist?.hour === hour) return this.waveHist.slots;
    const db = this.model.db, slots = [];
    if (typeof db?.topicHoursAt === "function") {
      for (let d = 1; d <= HISTORY_DAYS; d++) {
        let rows = [];
        try { rows = db.topicHoursAt(hour - d * 86_400); } catch (e) { this.log.warn?.(`coinrows: topic hours not read (${e?.code ?? e?.message ?? "error"})`); }
        const page = rows.find((x) => x.tag === "");
        if (page && page.pageCoins > 0) slots.push({ pageCoins: page.pageCoins, tags: new Map(rows.filter((x) => x.tag).map((x) => [x.tag, x.coins])) });
      }
    }
    this.waveHist = { hour, slots };
    return slots;
  }
  /** Mode "on": each card the gate scored carries `gate` (the one list, #rankOne, puts passing stories first by their score). */
  #gateMark(cards, vals) {
    for (const card of cards) { const v = vals.get(card.key); if (v) card.gate = { pass: v.pass, buyers30m: v.buyers, lift: v.lift, inflowSol: v.inflowSol, coins5: v.coins5, word: v.word, score: v.score }; }
  }

  /**
   * The one list (GET /api/stories): every card and every loose row ranked together by one measure, the buyers over the
   * timeframe: a card's distinct $1+ wallets over all its coins (`buyers`, #cardBuyersGen; the sum of its rows' when
   * unknown), a loose row's own with its copies'. Passing stories of the story gate in mode "on" first, by their score;
   * ties: more coins (copies counted), then the key (a loose row's mint). Each card and loose row gets `rank` (0 first),
   * and `g.cards` / `g.loose` are put in that order. The cards' and rows' own order is otherwise unchanged.
   */
  static rankOne(g) {
    const rowBuyers = (r) => (Number(r.tf?.buyers) || 0) + (r.copies ?? []).reduce((s, c) => s + (c.dust ? 0 : Number(c.buyers) || 0), 0);
    const e = [];
    for (const c of g.cards) e.push({ c, r: null, key: c.key, b: Number.isFinite(c.buyers) ? c.buyers : (c.coins ?? []).reduce((s, r) => s + rowBuyers(r), 0), n: c.coinsN ?? 0, g: c.gate?.pass && Number.isFinite(c.gate.score) ? c.gate.score : null });
    for (const r of g.loose) e.push({ c: null, r, key: r.mint, b: rowBuyers(r), n: 1 + (r.copies ?? []).filter((c) => !c.dust).length, g: null });
    e.sort((x, y) => (y.g != null) - (x.g != null) || (x.g != null && y.g != null ? y.g - x.g : 0) || y.b - x.b || y.n - x.n || byMint(x.key, y.key));
    e.forEach((x, i) => { (x.c ?? x.r).rank = i; });
    g.cards = e.filter((x) => x.c).map((x) => x.c);
    g.loose = e.filter((x) => x.r).map((x) => x.r);
    return e.length;
  }

  /**
   * The header line of a card from its coins' story lines (lib/coin-lines.mjs headerLine). The coin it came from is
   * chosen once per card key and kept (the card's story memory) while it is still in the card with a line that says more
   * than its name; it gives way only to a model's line when its own is the server's. null when no row has a story line.
   * Only the runner's story may head it (CoinRows.runnerStory): a minor member's own line never does.
   */
  #coinHead(card, tf, { said = false, ids = null } = {}) {
    const mem = this.memory.get(tf) ?? null, keep = mem?.leadOf(card.key) ?? null;
    const { line, mint } = headerLine(card.coins, { keep, from: CoinRows.runnerStory(card, ids), title: card.subject?.title ?? card.narrative?.title ?? null, familySymbol: card.family?.symbol ?? null, grouped: card.kind === "narrative" && !card.subject });
    // `said`: only a coin's line that says more than its name, and not the server's quote of the post the card shows
    // (the server's own line quotes that post under the card's own subject: serverLine)
    if (said && (!mint || (line?.by === "server" && card.post?.id && card.coins?.find((r) => r.mint === mint)?.storyLine?.source === "post"))) return null;
    if (mint && mint !== keep) mem?.setLead(card.key, mint);
    return line;
  }

  /**
   * The card's coins as the server's own line reads them (serverLine): the rows the page draws, the one that links the
   * shown post first (`ordered`), and every coin, copies included, for the shared word (`all`).
   */
  #cardCoins(card, ids, post) {
    const model = this.model;
    const lead = card.coins?.find((r) => ids.get(r.mint) === post?.id) ?? card.coins?.[0] ?? null;
    const ordered = lead ? [lead, ...(card.coins ?? []).filter((r) => r !== lead)] : [];
    const all = [];
    for (const r of ordered) {
      all.push({ name: r.name ?? null, symbol: r.symbol ?? null, parent: r.parent?.symbol ?? null });
      for (const cp of r.copies ?? []) {
        let nm = null, parent = null;
        try { nm = model.nameOf(cp.mint); const q = model.coins.get(cp.mint)?.quoteMint; parent = q && q !== SOL_MINT ? model.nameOf(q).symbol ?? null : null; } catch { /* named like its lead */ }
        all.push({ name: nm?.name ?? r.name ?? null, symbol: nm?.symbol ?? r.symbol ?? null, parent });
      }
    }
    return { lead, ordered, all };
  }

  /**
   * The header of a card that would otherwise have none (its post's line not stored yet, waiting, not offered, or the
   * post lines off): a coin's own line that says more than its name (#coinHead; not a coin's quote of the card's own
   * post), else the server's own line from the post (serverLine: the poster's words in quote marks), else the coins'
   * name-only header. The post's line takes its place once it is stored.
   */
  #fallbackLine(card, ids, tf) {
    const head = this.#coinHead(card, tf, { said: true, ids });
    if (head) return head;
    const post = card.post?.id ? card.post : null;
    if (post) {
      const { ordered, all } = this.#cardCoins(card, ids, post);
      const title = card.subject?.title ?? card.narrative?.title ?? null;
      const l = serverLine({ post, coins: all, rows: ordered.length, title, titleAi: !!title && !card.subject, grouped: card.kind === "narrative" && !card.subject }, { quote: this.#serverQuote() });
      // HEADER_ONE on: a picture-like quote only ranked lower inside the picker; it is never left out here
      if (l && (this.headerOne === "on" || !lineVisual(l, POST_VISUAL))) return l;
    }
    return this.#coinHead(card, tf, { ids });
  }

  /**
   * The origin facts under a story's header (GET /api/stories `card.origin`, a loose row's `head.origin`): `{ source,
   * deployer, deployers }`. `rows`: the story's coin rows; `lead`: the header's coin (else the coin that links the
   * card's post, else the most bought: the timeframe's buyers, then the last 5 minutes'); `post`: the card's post.
   * - `source`: `{ kind: "post", handle, at, url }` for the card's post, else the post the lead coin links when its
   *   handle is stored (never fetched here); else `{ kind: "account", handle, url }` when the lead coin's metadata
   *   `twitter` link is an X account (lib/narrative.mjs xAccountOf: not a post, not a community); else null.
   *   With poster roles on (lib/posters.mjs), a source whose handle is counted or curated also has `role` ("source" |
   *   "self" | "coin_account" | "unknown"), `label` (curated, or null), `coinsFromPosts` and `deployersFromPosts`
   *   (the coins linking the handle's posts and their distinct launching wallets; null when none is counted yet).
   * - `deployer`: the lead coin's launching wallet (lib/model.mjs creatorKey: the CreateEvent's wallet, else the first
   *   fee-share wallet) `{ wallet, short (first 4 … last 4), launches24h }`, null when no wallet is known.
   * - `deployers`: the distinct launching wallets among the story's coins, copies included (coins with none known
   *   are not counted).
   * - `lead`: the mint the source and deployer facts are of, so a page that shows one coin of the story only can tell
   *   whether those facts are that coin's (null when the story has no rows).
   * Memory only (the index, the stored posts and metadata); see #launches24h.
   */
  #originOf(rows, { lead = null, post = null, ids, nowS }) {
    const model = this.model;
    const bought = (r) => (Number(r.tf?.buyers) || 0) * 1e6 + (Number(r.buyers5m) || 0);
    const linking = post ? rows.find((r) => ids?.get(r.mint) === post.id) : null;
    const top = rows.reduce((b, r) => (!b || bought(r) > bought(b) ? r : b), null);
    const L = (lead && rows.find((r) => r.mint === lead)) ?? linking ?? top;
    const c = L ? model.coins.get(L.mint) : null;
    let source = null;
    if (post?.handle) source = { kind: "post", handle: post.handle, at: post.at ?? null, url: post.url ?? postUrl(post.id) };
    if (!source && L) {
      const id = ids?.get(L.mint), xp = model.wakeups?.narrative?.posts;
      if (id && xp?.peek) { try { const p = xp.peek(id); if (p?.state === "ok" && p.handle) source = { kind: "post", handle: p.handle, at: postTime(id, nowS * 1000), url: postUrl(id) }; } catch { /* no source */ } }
    }
    if (!source && c) {
      let meta = null;
      try { meta = model.metaFor(c); } catch { meta = null; }
      const a = xAccountOf(meta?.twitter);
      if (a) source = { kind: "account", handle: a.handle, url: a.url };
    }
    // Who the source is, as counted (lib/posters.mjs, POSTER_STATS=on): the measured role, the curated label, and the
    // coins (and their distinct launching wallets) that link this handle's posts; absent when nothing is counted.
    if (source && model.posters?.of) {
      try {
        const ps = model.posters.of(source.handle);
        if (ps) Object.assign(source, { role: ps.role, label: ps.label ?? null, coinsFromPosts: ps.coins ?? null, deployersFromPosts: ps.deployers ?? null });
      } catch { /* the source as before */ }
    }
    let deployer = null;
    const key = this.#launcherOf(c);
    if (typeof key === "string" && key) deployer = { wallet: key, short: key.length > 10 ? `${key.slice(0, 4)}…${key.slice(-4)}` : key, launches24h: this.#launches24h(key, nowS) };
    const ws = new Set();
    for (const r of rows) for (const m of [r.mint, ...(r.copies ?? []).map((x) => x.mint)]) {
      const k = this.#launcherOf(model.coins.get(m));
      if (k) ws.add(k);
    }
    return { source, deployer, deployers: ws.size, lead: L?.mint ?? null };
  }

  /**
   * A row's `deployer` (GET /api/stories): `{ wallet, short (first 4 … last 4), launches24h }` of the coin's launching
   * wallet (model.creatorKey, as the origin line names it), null when none is known. `memo`: the build's, by wallet.
   * Memory only (#launches24h).
   */
  #deployerOf(mint, nowS, memo) {
    const key = this.#launcherOf(this.model.coins.get(mint));
    if (typeof key !== "string" || !key) return null;
    let d = memo.get(key);
    if (!d) memo.set(key, d = { wallet: key, short: key.length > 10 ? `${key.slice(0, 4)}…${key.slice(-4)}` : key, launches24h: this.#launches24h(key, nowS) });
    return d;
  }

  /**
   * The coins of a card whose own lines may head it (lib/coin-lines.mjs headerLine `from`): its runner (the coin with
   * the largest market cap, then the most buyers over the timeframe, then the mint), the coins that link the runner's
   * post (`ids`: mint → post id), the coins tagged with the runner's narrative, and those tagged with the card's own
   * narrative (a narrative card's). A Set of mints; null for a card without coins.
   */
  static runnerStory(card, ids = null) {
    const rows = card?.coins ?? [];
    if (!rows.length) return null;
    const cap = (r) => (Number.isFinite(r.mcapUsd) && r.mcapUsd > 0 ? r.mcapUsd : 0);
    let runner = null;
    for (const r of rows) if (!runner || cap(r) > cap(runner) || (cap(r) === cap(runner) && ((r.tf?.buyers ?? 0) > (runner.tf?.buyers ?? 0) || ((r.tf?.buyers ?? 0) === (runner.tf?.buyers ?? 0) && r.mint < runner.mint)))) runner = r;
    const pid = ids?.get?.(runner.mint) ?? null;
    const nid = (r) => (r.byName ? null : r.narrative?.id ?? null);
    const rn = nid(runner), cn = card.kind === "narrative" && !card.entity && !card.burst && !card.twin ? card.narrative?.id ?? null : null;
    const out = new Set([runner.mint]);
    for (const r of rows) {
      const n = nid(r);
      if ((pid != null && ids.get(r.mint) === pid) || (n != null && (n === rn || n === cn))) out.add(r.mint);
    }
    return out;
  }

  /**
   * KIND_NEWS: the post a headline `line` is the stored line of, else null. That is the card's post's line as stored
   * (#cardLineOf; also when a model's story header left it the card's line, or the story's title replaced a handle as
   * its subject), or a coin's line that is its linked post's line (#viaPostLine) heading the card or the coin alone
   * through that coin (`of`, among `rows`). A model's story header, an event header, a group line, a coin's own line and
   * every server line are not a post line: a story header is written from several posts, so it is never News here.
   */
  static #postOfLine(line, rows) {
    if (!line || typeof line !== "object") return null;
    const id = POST_LINES.get(line);
    if (id) return id;
    if (line.by !== "model" || !line.chips?.includes("coin_line") || typeof line.of?.mint !== "string") return null;
    const r = (rows ?? []).find((x) => x?.mint === line.of.mint);
    return (r?.storyLine && typeof r.storyLine === "object" ? POST_LINES.get(r.storyLine) : null) ?? null;
  }
  /** KIND_NEWS: whether headline `line` (of `rows`) is News (newsLine): one memory read of its post's stored line. */
  #isNews(line, rows, pl, nowS) {
    const id = CoinRows.#postOfLine(line, rows);
    if (!id || typeof pl?.storedOf !== "function") return false;
    let s = null;
    try { s = pl.storedOf(id); } catch { return false; }
    return newsLine(s, postTime(id, nowS * 1000), nowS);
  }
  /** `{ value, about }` of a row's own narrative kind (lib/narrtags.mjs NARRATIVE_KIND), null when it has none (a guest by name has none). */
  static kindOfRow(r) {
    return r?.byName ? null : CoinRows.#kindOf(r?.narrative);
  }
  /** A narrative's `{ value, about }`; null without a kind or with kind "other" (no fitting kind: a later step may have one). */
  static #kindOf(n) {
    return n && typeof n.kind === "string" && n.kind && n.kind !== "other" ? { value: n.kind, about: typeof n.about === "string" && n.about ? n.about : null } : null;
  }
  /**
   * A card's `storyKind` (GET /api/stories): `{ value, about }`, what the story is about as the tagger read it: the
   * card's narrative's kind, else its runner's (the coin with the largest market cap), else the most-bought coin's that
   * has one (buyers over the timeframe, then the last 5 minutes'); null when none has. Kind "other" counts as none. A model's reading, never a judgement.
   */
  static storyKindOf(card) {
    const k0 = CoinRows.#kindOf(card?.narrative);
    if (k0) return k0;
    const rows = card?.coins ?? [];
    let runner = null;
    for (const r of rows) if (Number.isFinite(r.mcapUsd) && (!runner || r.mcapUsd > runner.mcapUsd)) runner = r;
    const own = runner ? CoinRows.kindOfRow(runner) : null;
    if (own) return own;
    let best = null, bk = null;
    for (const r of rows) {
      const k = CoinRows.kindOfRow(r);
      if (!k) continue;
      if (!best || (r.tf?.buyers ?? 0) > (best.tf?.buyers ?? 0) || ((r.tf?.buyers ?? 0) === (best.tf?.buyers ?? 0) && (r.buyers5m ?? 0) > (best.buyers5m ?? 0))) { best = r; bk = k; }
    }
    return bk;
  }

  /**
   * How many coins wallet `key` launched in the last LAUNCH_S (by their creation time), or null when unknown. From the
   * index's own wallet → coins map (model.creators, the one the "spree" creator fact reads), counting only the coins
   * whose launching wallet (model.creatorKey) is `key`, not those it is only a later fee share or curve creator of: only coins the index holds,
   * and a coin with no known creation time is not counted, so it is a lower bound. Kept LAUNCH_TTL_MS per wallet (and
   * while its set keeps its size); one pass over that wallet's set otherwise. No sqlite read, no network.
   */
  #launches24h(key, nowS) {
    // the name waves' 24 h ring holds every launch with its creator (most coins have no stored creation time: the
    // index skips that read, CREATED_AT_PROBE=0), so it is the count when it is there
    try { const w = this.model.waves?.launches24h?.(key); if (Number.isInteger(w)) return w; } catch { /* the index's own map below */ }
    const set = this.model.creators?.get?.(key);
    if (!set) return null;
    const at = this.now(), hit = this.launchCount.get(key);
    if (hit && hit.size === set.size && at - hit.at < LAUNCH_TTL_MS) return hit.n;
    const from = nowS - LAUNCH_S, coins = this.model.coins;
    let n = 0;
    // the index also lists a coin under its curve creator and, without a known launcher, under every fee-share wallet:
    // only the coins this wallet stands as the launcher of (creatorKey, else the curve creator for a coin whose CreateEvent
    // this process never saw, as the origin line names it) are counted
    for (const m of set) { const c = coins.get(m), t = c?.createdAt; if (t != null && t > from && t <= nowS + 60 && (this.model.creatorKey?.(c) ?? c.creator) === key) n++; }
    this.launchCount.delete(key); this.launchCount.set(key, { at, size: set.size, n });
    while (this.launchCount.size > LAUNCH_MAX) this.launchCount.delete(this.launchCount.keys().next().value);
    return n;
  }

  /**
   * One listed card's `line` (and `quoted` / `chain`): #cardLineOf, and a card it leaves without a line is headed by
   * #fallbackLine, so no listed card is shown without a header (also when #cardLineOf throws).
   */
  #cardLine(pl, xp, card, ids, tf, nowS, spend = true) {
    let err = null;
    try { this.#cardLineOf(pl, xp, card, ids, tf, nowS, spend); } catch (e) { err = e; }
    if (!card.line) { try { const l = this.#fallbackLine(card, ids, tf); if (l) card.line = l; } catch (e) { err ??= e; } }
    if (err) throw err;
  }

  /**
   * A row's story line (lib/coin-lines.mjs coinStoryLine): the tagger's stored line when the model wrote one (`nt`
   * on), else the server's own from the coin's facts: its description, its linked post's stored text (never fetched
   * here), whether it has a picture; with neither a model line nor a description, its post's stored line (post lines
   * on). Memory and at most two indexed reads (the tagger's answer and the post's line, each cached).
   * COIN_LINE_FALLBACK (docs/HEADER-FALLBACK-SPEC.md): `filedTitle` (the title of the narrative the tagger filed the coin
   * under, or null) goes into the facts; with the switch on a coin the model read with no line of its own is quoted, else
   * "Filed under: <title>" (lib/coin-lines.mjs coinServerLine), but a quote of its post never takes the place of the
   * post's own stored line (the order: description quoted, the post's line, the post quoted, parody, filed). `count` (`{ description, post, filed, none }`, or null):
   * a read coin with no model line adds one to what the switch on gives it in the end (a quote of its description or
   * post, its filed line, or NO_STORY; a parody fact or its post's stored line is not counted), in both modes.
   */
  #rowStoryLine(r, ids, nt, posts, { filedTitle = null, count = null, fallback = this.lineFallback === "on" } = {}) {
    const c = this.model.coins.get(r.mint), pl = this.lines?.on ? this.lines : null;
    let meta = null, post = null;
    try { meta = c ? this.model.metaFor(c) : null; } catch { meta = null; }
    const id = ids.get(r.mint);
    if (id && posts?.peek) { try { const p = posts.peek(id); if (p?.state === "ok" && typeof p.text === "string") post = p.text; } catch { post = null; } }
    let m = null;
    try { m = nt ? nt.storyLineOf(r.mint) : null; } catch { m = null; }
    // a coin whose name spells out a known ticker as a joke (story links shadow or on: parody_of, lib/entities.mjs): that fact, not "No story"
    let parody = null;
    try { parody = this.links ? nt?.parodyOf?.(r.mint) ?? null : null; } catch { parody = null; }
    const f = { name: r.name ?? null, symbol: r.symbol ?? null, description: meta?.description ?? null, post, image: !!(r.image || meta?.image), ...(parody ? { parody } : null), ...(typeof filedTitle === "string" && filedTitle ? { filedTitle } : null) };
    const on = fallback; // the new-launches list (listRow) always quotes; the stories rows follow the switch
    // the line shown with the fallback on or off: with it on, a post quote the fallback added (the line without it is no
    // post quote) gives way to the post's stored line, as without the fallback
    const lineWith = (fallback, l = coinStoryLine(m, f, { fallback })) => {
      if (fallback && l?.quote === true && l.source === "post") {
        const was = coinStoryLine(m, f, { fallback: false });
        if (!(was?.quote === true && was.source === "post")) { const v = this.#viaPostLine(was, r, id, post, parody, pl, posts); if (v?.by === "model") return v; }
      }
      return this.#viaPostLine(l, r, id, post, parody, pl, posts);
    };
    const own = coinStoryLine(m, f, { fallback: on });
    const shown = lineWith(on, own);
    if (count && m?.read && own?.by !== "model") {
      try {
        const would = on ? shown : lineWith(true);
        const k = would?.by === "model" ? null : would?.quote === true ? would.source : would?.filed === true ? "filed" : would?.happened === NO_STORY ? "none" : null;
        if (k === "description" || k === "post" || k === "filed" || k === "none") count[k]++;
      } catch { /* counted only: the row's line stands */ }
    }
    return shown;
  }

  /** A New row's line (lib/coin-lines.mjs newStoryLine): its model's, its post's stored one, or a quote of its post or description. Nothing is asked. */
  #newLine(r, ids, nt, posts) {
    const c = this.model.coins.get(r.mint), id = ids.get(r.mint), meta = c ? this.model.metaFor(c) : null, p = id ? posts?.peek?.(id) : null;
    const post = p?.state === "ok" && typeof p.text === "string" ? p.text : null;
    const f = { name: r.name ?? null, symbol: r.symbol ?? null, description: meta?.description ?? null, post };
    let own = nt ? coinStoryLine(nt.storyLineOf(r.mint), { name: f.name, symbol: f.symbol }) : null;
    if (own?.by !== "model") own = this.#viaPostLine(null, r, id, post, null, this.lines?.on ? this.lines : null, posts);
    return newStoryLine(own, f);
  }
  /** What a New coin with no line has (lib/coin-lines.mjs linkFact), from its stored metadata and post. */
  #linkFactOf(c, id, posts, { peek = true } = {}) {
    const meta = this.model.metaFor(c), m = this.model.mints.get(c.mint), bare = !!m?.onchainAt && !m.uri; // its mint names no details at all
    // no details yet: being tried for (lib/meta.mjs hurry), or not any more for now
    const tired = m?.uri && !(meta && meta.ok !== false) ? this.model.metaTired?.(m.uri) ?? null : null;
    let post = null;
    if (id) { const p = peek ? posts?.peek?.(id) : posts?.look ? posts.look(id) : null; post = p ? { state: p.state, handle: p.handle, text: p.text, picture: hasPicture(p.text ?? "") } : { state: posts?.state?.(id) ?? "idle" }; }
    return linkFact({ meta, waiting: !bare && !tired && (!meta || meta.ok === false && (tired === false || !(meta.attempts >= 3))), failed: !!tired || meta?.ok === false, post, account: xAccountOf(meta?.twitter)?.handle ?? null });
  }
  /** A row's own line `own` (#rowStoryLine), or its linked post's stored line in its place (below). */
  #viaPostLine(own, r, id, post, parody, pl, posts) {
    // No model line and no words quoted from the coin's description or post: its linked post's stored line (the post lines read
    // the post, its quoted post included), so a coin whose post is only a link is not "No story stated". Never a
    // "mismatch" line (written for another coin, or saying the post does not name this one), one describing a picture,
    // or a "Quoted post says" line whose quoted post can no longer be shown (#quoteGone). Only while the post itself is
    // stored and readable.
    if (own?.by !== "model" && own?.quote !== true && own?.source !== "description" && !parody && id && post != null && pl) {
      try {
        const l = pl.lineOf(id, r.mint);
        if (l && l.kind !== "mismatch" && l.subject && l.happened && !lineVisual(l, POST_VISUAL) && !this.#quoteGone(pl, posts, id, l)) {
          const v = { subject: l.subject, happened: l.happened, keys: l.keys ?? [], by: "model", source: "post" };
          POST_LINES.set(v, id); // KIND_NEWS: a header made from this line is the post's line
          return v;
        }
      } catch { /* the coin's own */ }
    }
    return own;
  }

  // ---------------------------------------------------------------- LORE_FALLBACK (lib/lore.mjs, lib/coin-lines.mjs loreLine)
  /** LORE_FALLBACK=off|shadow|on (index.mjs; anything else is off). Off: nothing is computed and every body is as before. */
  setLore(mode) { this.lore = LORE_MODES.includes(mode) ? mode : "off"; this.#loreFresh(); }
  /**
   * LORE_PAIR / LORE_SITE: "off" | "shadow" | "on" each (anything else is off), and the site reader (lib/site-meta.mjs
   * SiteMeta; LORE_SITE stays off without one). They are rungs of the lore ladder, so they work only while LORE_FALLBACK is
   * shadow or on. shadow: the rung is computed (the site reader DOES read and store pages: that is what is measured) and
   * counted in health `lore` (rungs.site / rungs.pair of the ladder's headers, `would`, and the examples in `lore.site` /
   * `lore.pair`), every body as without it; on: its lines are part of what LORE_FALLBACK=on sends.
   */
  setLoreRungs({ pair = "off", site = "off", reader = null } = {}) {
    this.lorePair = LORE_MODES.includes(pair) ? pair : "off";
    this.siteReader = reader ?? null;
    this.loreSite = this.siteReader && LORE_MODES.includes(site) ? site : "off";
    this.pairMemo.clear(); this.#loreFresh();
  }
  #loreFresh() {
    this.loreStats = { mode: this.lore, new: null, stories: null, last: [] };
    if (this.lorePair !== "off") this.loreStats.pair = { mode: this.lorePair, examples: [] };
    if (this.loreSite !== "off") this.loreStats.site = { mode: this.loreSite, asked: 0, examples: [] };
  }
  /** Health `lore`: `{ mode, new, stories, last }` (each list's last counted build, the last changed headers); with LORE_PAIR / LORE_SITE, `pair` and `site` (its reader's counts in `site.reader`). */
  loreSnapshot() {
    const out = structuredClone(this.loreStats);
    if (out.site) { try { out.site.reader = this.siteReader?.snapshot?.() ?? null; } catch { out.site.reader = null; } }
    return out;
  }
  #loreCounts(at) { return { at, cards: 0, changed: 0, placeholdersBefore: 0, placeholdersAfter: 0, rows: 0, rowsChanged: 0, trimmed: 0, sideFacts: 0, rungs: Object.fromEntries(LORE_RUNGS.map((k) => [k, 0])), ...(this.lorePair !== "off" || this.loreSite !== "off" ? { would: { site: 0, pair: 0 } } : null) }; }
  /** A row's would-be site or pair header, kept once per coin (the newest first out) in `lore.site.examples` / `lore.pair.examples`. */
  #loreExample(w) {
    const S = this.loreStats[w.rung];
    if (!S) return;
    const L = S.examples, i = L.findIndex((x) => x.mint === w.mint);
    if (i >= 0) L.splice(i, 1);
    L.push({ ...w.ex, at: Math.floor(Date.now() / 1000) });
    while (L.length > LORE_RING) L.shift();
  }
  #loreRing(x) { const L = this.loreStats.last; L.push(x); while (L.length > LORE_RING) L.shift(); }
  /**
   * What the ladder reads of a row (lib/coin-lines.mjs loreLine `f`), stored only, never fetched: its metadata (memory),
   * its X post's stored text and poster (lib/xposts.mjs peek: memory, else one indexed read), the post that one quotes
   * when its link row and its text are stored (linkOf, peek: the same), the kind of link it has.
   */
  #loreFacts(r, c, id, posts, filedTitle, { quoted: wantQuoted = true, peek = this.lore === "on" } = {}) {
    let meta = null, p = null, post = null, handle = null, quoted = null, quotedHandle = null;
    try { meta = c ? this.model.metaFor(c) : null; } catch { meta = null; }
    if (id && (posts?.peek || posts?.look)) {
      // shadow only counts: a read-only look (lib/xposts.mjs look: no touch, no cache move); on reads as the page does
      const read = (x) => (peek ? posts.peek(x) : posts.look ? posts.look(x) : null);
      try { p = read(id); } catch { p = null; }
      if (p?.state === "ok" && typeof p.text === "string") {
        post = p.text; handle = p.handle ?? null;
        if (wantQuoted) try {
          const l = posts.linkOf?.(id);
          const q = l?.state === "ok" && l.kind === "post" && l.toId && l.toId !== id ? read(l.toId) : null;
          if (q?.state === "ok" && typeof q.text === "string") { quoted = q.text; quotedHandle = q.handle ?? null; }
        } catch { quoted = null; }
      }
    }
    let kind = null;
    try { kind = linkKindOf({ meta, post: id ? { handle: p?.handle ?? null } : null, account: xAccountOf(meta?.twitter)?.handle ?? null }); } catch { kind = null; }
    return { name: r.name ?? null, symbol: r.symbol ?? null, post, handle, quoted, quotedHandle, description: meta?.description ?? null, filedTitle: typeof filedTitle === "string" && filedTitle ? filedTitle : null, linkKind: kind?.kind ?? null, kind, meta };
  }
  /**
   * LORE_SITE / LORE_PAIR facts of a row (stored only; nothing is fetched here): `site` (lib/site-meta.mjs siteLoreText of
   * its website's stored page: `{ text, host }` or null), `siteUrl` (a plain site to read, or null), `sitePending` (that
   * page waits or is being read, or asking for it now would put it in the reader's line: SiteMeta willRead; a page the
   * reader will not read today, its day's or its domain's reads spent or its line full, is not pending), `pair` (#pairOf),
   * each null while its switch is off.
   */
  #loreMore(c, f, posts) {
    const out = { site: null, siteUrl: null, siteHost: null, sitePending: false, pair: null };
    if (this.loreSite !== "off" && this.siteReader) {
      try {
        const u = siteUrlOf(f.meta?.website);
        if (u?.kind === "site") {
          out.siteUrl = u.url; out.siteHost = u.host;
          const rec = this.siteReader.look(u.url);
          out.site = siteLoreText(rec, { name: f.name, symbol: f.symbol });
          out.sitePending = typeof this.siteReader.willRead === "function" ? this.siteReader.willRead(u.url, u.host) : this.siteReader.pending(u.url);
        }
      } catch { out.site = null; }
    }
    if (this.lorePair !== "off") { try { out.pair = this.#pairOf(c, posts); } catch { out.pair = null; } }
    return out;
  }
  /** HEADER_NOW (lib/header-now.mjs): #pairOf for a tracked coin, while LORE_PAIR is on (what a row's live ladder reads), else null. */
  pairFor(c, { memo = true } = {}) { return this.lorePair === "on" ? this.#pairOf(c, this.model.wakeups?.narrative?.posts ?? null, { memo }) : null; }
  /** HEADER_NOW: the HeaderNow (shadow or on), or null (off: every row as before). */
  setHeaderNow(hn) { this.hn = hn ?? null; }
  /**
   * LORE_PAIR: what a coin priced in another may borrow of it, `{ mint, symbol, name, text, count }`, or null. The parent
   * must be a launched coin of the index (never SOL, a stablecoin, a wrapped major, $PUMP, HYPE, a stock or pre-IPO token:
   * lib/lore.mjs pairDenied) and say something in its own words (its post, description or, LORE_SITE on, its site:
   * loreLine `ownOnly`; never a quoted post, a filed line, a placeholder or its own pair's lore: one hop). `count`: the coins
   * priced in it. Memoised a minute per parent. `memo` false (HEADER_NOW): the memo is read but not written, and posts are
   * read with look (no touch), so a caller outside the lists changes nothing they show.
   */
  #pairOf(c, posts, { memo = true } = {}) {
    const q = c?.quoteMint;
    if (!q || q === SOL_MINT) return null;
    const now = Date.now(), hit = this.pairMemo.get(q);
    if (hit && now - hit.at < 60_000) return hit.v;
    let v = null;
    const p = this.model.coins.get(q);
    if (p) {
      const { name, symbol } = this.model.nameOf(q);
      if (!pairDenied(symbol, name)) {
        let id = null;
        try { id = postOf(this.model.metaFor(p)); } catch { id = null; }
        const pf = this.#loreFacts({ name, symbol }, p, id, posts, null, memo ? { quoted: false } : { quoted: false, peek: false });
        let site = null;
        if (this.loreSite === "on" && this.siteReader) { try { const u = siteUrlOf(pf.meta?.website); site = u?.kind === "site" ? siteLoreText(this.siteReader.look(u.url), { name, symbol }) : null; } catch { site = null; } }
        const got = loreLine({ ...pf, quoted: null, filedTitle: null, site }, { ownOnly: true, one: this.headerOne === "on" });
        if (got?.line?.quote === true) v = { mint: q, symbol, name, text: got.line.happened, count: this.model.children?.get?.(q)?.size ?? 0 };
      }
    }
    if (!memo) return v;
    if (this.pairMemo.size >= 2_000) this.pairMemo.clear();
    this.pairMemo.set(q, { at: now, v });
    return v;
  }
  /**
   * Asks the site reader for a coin's page (never waits for it): only when the coin's own words gave no header above the
   * site rung. A "model" rung here is always a thin model line (a full one never reaches the ladder), which is below the
   * site rung: asked too.
   */
  #siteAsk(more, rung) {
    if (!more.siteUrl || rung === "post" || rung === "quoted" || rung === "description") return;
    try { this.siteReader.want(more.siteUrl, more.siteHost); if (this.loreStats.site) this.loreStats.site.asked++; } catch { /* asked again next build */ }
  }
  /** The site and pair facts the ladder may use: all of them for the counts, those whose switch is on for what is sent. */
  #loreSplit(f, more) {
    const all = { ...f, site: more.site, pair: more.pair };
    const live = { ...f, site: this.loreSite === "on" ? more.site : null, pair: this.lorePair === "on" ? more.pair : null };
    return { all, live, same: all.site === live.site && all.pair === live.pair };
  }
  /** A row's would-be site or pair header, for health (LORE_ROWS `would`). */
  static #loreWould(r, got, more) {
    if (got?.rung === "site") return { rung: "site", mint: r.mint, ex: { mint: r.mint, symbol: r.symbol ?? null, url: more.siteUrl, host: got.line.host ?? more.siteHost, text: got.line.happened } };
    if (got?.rung === "pair") return { rung: "pair", mint: r.mint, ex: { mint: r.mint, symbol: r.symbol ?? null, parent: got.line.pair?.symbol ?? null, parentMint: got.line.pair?.mint ?? null, count: got.line.count ?? null, text: got.line.happened } };
    return null;
  }
  /**
   * A New row through the lore ladder: its model's line (or its post's stored one) when not thin stays; else the first of its
   * post, the post that quotes, its description (lib/coin-lines.mjs loreLine: sentences that may not be quoted left out,
   * side facts skipped) in quote marks; else a thin model line; else the narrative it is filed under (`has`, k -1); else
   * the honest words (honestFact: "No story told", with the link as a chip). Recorded for the counts (LORE_ROWS); on, the
   * row carries the result.
   */
  #loreNew(r, c, id, posts) {
    const e = this.#loreNewCalc(r, c, id, posts, { one: this.headerOne === "on" });
    const { old, next, rung, trimmed, side, would, live } = e;
    LORE_ROWS.set(r, { old, next, rung, trimmed, side, would });
    if ((this.lore === "on" || this.headerOne === "on") && live !== old) {
      r.storyLine = live.storyLine;
      if (live.has) r.has = live.has; else delete r.has;
    }
    return e;
  }
  /**
   * #loreNew's ladder without touching the row: `{ old, next, live, rung, trimmed, side, would, got, f }` (`got`: the
   * live ladder's answer, `f`: the facts it read). `one`: the one picker (HEADER_ONE); `ask` false: the site reader is not
   * asked (a shadow count); `old`: the row's line and `has` to start from (default: the row's own now).
   */
  #loreNewCalc(r, c, id, posts, { one = false, ask = true, old = { storyLine: r.storyLine ?? null, has: r.has ?? null } } = {}) {
    const sl = old.storyLine;
    let next = old, live = old, rung = sl?.by === "model" ? "model" : sl?.quote === true ? "quote" : "none", trimmed = false, would = null, gotLive = null, facts = null;
    const side = sl?.quote === true && sideFact(String(sl.happened ?? "").replace(/^… /u, ""));
    if (!(sl?.by === "model" && !thinLine(sl))) {
      const peek = this.lore === "on" || this.headerOne === "on";
      const f = facts = this.#loreFacts(r, c, id, posts, r.narrative?.title ?? null, { peek });
      const more = this.#loreMore(c, f, posts), split = this.#loreSplit(f, more);
      let fact;
      const factOf = () => { if (fact === undefined) { fact = old.has; if (!fact) { try { fact = this.#linkFactOf(c, id, posts, { peek }); } catch { fact = null; } } } return fact; };
      const chip = f.kind ? { linkKind: f.kind.kind, link: f.kind.text } : null;
      // `pending`: the site rung is on and the coin's site is not read yet: "No story told yet", as for an unread post
      const pick = (got, pending) => {
        if (got?.line.quote === true) return { next: { storyLine: got.line, has: null }, rung: got.rung, trimmed: got.trimmed };
        if (sl?.by === "model") return { next: old, rung: "model", trimmed: false }; // a thin model line is above the pair rung
        if (pending) {
          // the site (above the pair and the filed line) is still to come: "No story told yet", not a lower rung that the
          // site would then replace on its own
          const h = honestFact(factOf(), f.kind);
          if (h?.text === NO_STORY_TOLD || h?.text === NO_STORY_TOLD_YET) return { next: { storyLine: null, has: { ...h, text: NO_STORY_TOLD_YET } }, rung: "none", trimmed: false };
        }
        if (got?.rung === "pair") {
          const l = got.line;
          return { next: { storyLine: null, has: { k: -2, text: l.happened, from: "pair", pair: { ...l.pair }, ...(Number.isInteger(l.count) ? { count: l.count } : null), ...chip } }, rung: "pair", trimmed: got.trimmed };
        }
        if (got) return { next: { storyLine: null, has: { k: -1, text: got.line.happened, ...chip } }, rung: "narrative", trimmed: false };
        const h = honestFact(factOf(), f.kind);
        return { next: { storyLine: null, has: pending && h?.text === NO_STORY_TOLD ? { ...h, text: NO_STORY_TOLD_YET } : h }, rung: "none", trimmed: false };
      };
      // HEADER_NOW on: the launch's header worked out when its read landed (a quote), in the live ladder's place
      const hnLine = one && this.hn?.mode === "on" ? this.hn.lineFor(r.mint) : null;
      if (hnLine) this.hn.shown(r.mint); // read landing → row built (health headerNow.readToRowMs)
      const gotAll = hnLine && split.same ? hnLine : loreLine(split.all, { one });
      const A = pick(gotAll, this.loreSite === "on" && more.sitePending);
      ({ next, rung, trimmed } = A);
      gotLive = hnLine ?? (split.same ? gotAll : loreLine(split.live, { one }));
      if (one && ask && this.hn?.mode === "shadow") this.hn.compare("new", r.mint, gotLive);
      live = split.same ? A.next : pick(gotLive, this.loreSite === "on" && more.sitePending).next;
      would = CoinRows.#loreWould(r, rung === "site" || rung === "pair" ? gotAll : null, more);
      if (ask) this.#siteAsk(more, rung);
    }
    return { old, next, live, rung, trimmed, side, would, got: gotLive, f: facts };
  }
  /**
   * A stories row whose line only stands in for a story (lib/coin-lines.mjs lorePlaceholder: "No story yet", "Not read yet:
   * its ...", "Filed under: ...", a quote that is only a side fact) through the ladder (loreLine). A model's line, the
   * post's stored line and any other quote are never touched. With nothing better a side-fact quote stays on its row
   * marked `side`, so it never heads a card (lib/coin-lines.mjs headerLine). Recorded (LORE_ROWS); on, the row carries it.
   */
  #loreRow(r, ids, posts, filedTitle) {
    const sl = r.storyLine;
    if (!lorePlaceholder(sl)) return;
    const side = sl.quote === true, id = ids?.get?.(r.mint) ?? null, c = this.model.coins.get(r.mint);
    // no quoted-post rung here: the card names its own post (X post @A) under its header, so @B's quoted words would read as @A's
    const f = { ...this.#loreFacts(r, c, id, posts, filedTitle, { quoted: false }), quoted: null };
    const more = this.#loreMore(c, f, posts), split = this.#loreSplit(f, more);
    const pick = (got) => {
      const same = got?.rung === "narrative" && sl.filed === true && sl.happened === got.line.happened;
      return got && !same ? got.line : side ? { ...sl, side: true } : sl;
    };
    const got = loreLine(split.all), next = pick(got), rung = next === got?.line ? got.rung : "none";
    const live = split.same ? next : pick(loreLine(split.live));
    LORE_ROWS.set(r, { old: sl, next, rung, trimmed: next === got?.line && !!got.trimmed, side, would: CoinRows.#loreWould(r, rung === "site" || rung === "pair" ? got : null, more) });
    this.#siteAsk(more, rung);
    if (this.lore === "on") r.storyLine = live;
  }
  // ---------------------------------------------------------------- HEADER_ONE (lib/coin-lines.mjs headerQuote, loreLine `one`)
  /**
   * HEADER_ONE=off|shadow|on (index.mjs; anything else is off). One quote picker and one ladder for the New list and the
   * Trending rows and cards. off: nothing computed, every body as before. shadow: both computed for the rows being built
   * (New: every build; Trending: the 5m build), the old shown, the comparison counted (health coinRows.headerOne). on:
   * the new sent (all timeframes), the comparison still counted against the line before the ladder.
   */
  setHeaderOne(mode) {
    this.headerOne = LORE_MODES.includes(mode) ? mode : "off";
    this.h1 = this.headerOne === "off" ? null : { lists: { new: new Map(), trending: new Map() }, last: [] };
    this.pairMemo.clear();
  }
  /** What a row shows, for the comparison: `{ text, words }` (`words`: a model's line or a quote, not a side fact). */
  static #h1Shown(storyLine, has) {
    const l = storyLine ?? null;
    const words = !!l && l.side !== true && (l.by === "model" || l.quote === true);
    return { text: l ? `${l.happened ?? ""}` : has?.text ?? null, words };
  }
  /**
   * One row compared (memory only, at most H1_ROWS a list, the oldest out first; examples H1_RING, one per row): `old` and
   * `nu` as #h1Shown, `why` the old picker's reason when the new one gained words (lib/coin-lines.mjs quoteRefusal of the
   * words the new line quotes), else "ranked" for a changed quote.
   */
  #h1Note(list, r, old, nu, got, f) {
    const H = this.h1;
    if (!H) return;
    const M = H.lists[list], seen = M.get(r.mint);
    // the same row with the same two texts as last build: only its place is refreshed (nothing is read again)
    if (seen && seen.o === old.text && seen.n === nu.text && seen.ow === old.words && seen.nw === nu.words) { M.delete(r.mint); M.set(r.mint, seen); return; }
    const differ = old.text !== nu.text, gained = !old.words && nu.words, lost = old.words && !nu.words;
    let why = null;
    if (gained || (differ && nu.words)) {
      const from = got?.line?.from, text = from === "post" ? f?.post : from === "quoted" ? f?.quoted : from === "description" ? f?.description : from === "site" ? f?.site?.text : null;
      why = gained ? (text ? quoteRefusal(text, [{ name: r.name ?? "", symbol: r.symbol ?? "" }]) : "other") : "ranked";
    } else if (lost) why = "lost";
    M.delete(r.mint);
    M.set(r.mint, { differ, gained, lost, why: gained ? why : null, o: old.text, n: nu.text, ow: old.words, nw: nu.words });
    if (M.size > H1_ROWS) M.delete(M.keys().next().value);
    if (!differ) return;
    const L = H.last, i = L.findIndex((x) => x.list === list && x.mint === r.mint);
    if (i >= 0) L.splice(i, 1);
    L.push({ list, mint: r.mint, old: old.text, new: nu.text, reason: why, at: Math.floor(this.now() / 1000) });
    while (L.length > H1_RING) L.shift();
  }
  /** Health coinRows.headerOne: `{ mode, new, trending, rows, differ, gained, lost, reasons, last }` (per list `{ rows, differ, gained, lost }`). */
  #h1Snapshot() {
    const H = this.h1, reasons = Object.fromEntries(H1_REASONS.map((k) => [k, 0])), tot = { rows: 0, differ: 0, gained: 0, lost: 0 }, out = { mode: this.headerOne };
    for (const [k, M] of Object.entries(H.lists)) {
      const c = { rows: M.size, differ: 0, gained: 0, lost: 0 };
      for (const e of M.values()) { if (e.differ) c.differ++; if (e.gained) { c.gained++; reasons[e.why in reasons ? e.why : "other"]++; } if (e.lost) c.lost++; }
      out[k] = c;
      for (const x of Object.keys(tot)) tot[x] += c[x];
    }
    return { ...out, ...tot, reasons, last: H.last.map((x) => ({ ...x })) };
  }
  /** A New row compared: on, the line before the ladder against the one it was given (`lore`, #loreNew's); shadow, what is shown against what on would show. */
  #h1New(r, c, id, posts, pre, lore) {
    if (this.headerOne === "on") {
      this.#h1Note("new", r, CoinRows.#h1Shown(pre.storyLine, pre.has), CoinRows.#h1Shown(r.storyLine, r.has), lore?.got, lore?.f);
      return;
    }
    const e = this.#loreNewCalc(r, c, id, posts, { one: true, ask: false, old: pre });
    this.#h1Note("new", r, CoinRows.#h1Shown(r.storyLine, r.has), CoinRows.#h1Shown(e.live.storyLine, e.live.has), e.got, e.f);
  }
  /**
   * A Trending row through the one ladder (HEADER_ONE): a model's line (the tagger's, or its post's stored one) that is not
   * thin stays; else the best quote of its post, description, site (lib/coin-lines.mjs loreLine `one`; no quoted-post rung
   * here, as #loreRow: the Trending page names the card's own poster under its header), else a thin model line, else its
   * pair's words or filed narrative, else the server's placeholder with no quote (a side-fact quote stays on its row,
   * `side`). Compared for health; on, the row carries it.
   */
  #oneRow(r, ids, posts, filedTitle) {
    const sl = r.storyLine ?? null; // under on, the line before any ladder (put skips #loreRow): the same baseline as #h1New
    let next = sl, got = null, f = null, own = sl, more = null;
    if (!(sl?.by === "model" && !thinLine(sl))) {
      const id = ids?.get?.(r.mint) ?? null, c = this.model.coins.get(r.mint);
      f = { ...this.#loreFacts(r, c, id, posts, filedTitle, { quoted: false, peek: this.headerOne === "on" }), quoted: null };
      // as the New list (#newLine): no model line of its own, its post's stored model line first, whatever the old picker made of its words
      if (own?.by !== "model") { try { const v = this.#viaPostLine(null, r, id, f.post, null, this.lines?.on ? this.lines : null, posts); if (v?.by === "model") own = v; } catch { /* the ladder's */ } }
      if (own?.by === "model" && !thinLine(own)) next = own;
      else {
        more = this.#loreMore(c, f, posts);
        // HEADER_NOW on: the launch's header worked out when its read landed (a quote, never the quoted post's), in the ladder's place
        const hnLine = this.hn?.mode === "on" ? this.hn.lineFor(r.mint, { trending: true }) : null;
        if (hnLine) this.hn.shown(r.mint);
        got = hnLine ?? loreLine(this.#loreSplit(f, more).live, { one: true });
        if (this.hn?.mode === "shadow" && this.headerOne === "on") this.hn.compare("trending", r.mint, got, { trending: true });
        if (got?.line?.quote === true) next = got.line;
        else if (own?.by === "model") next = own;
        else if (got) next = got.line;
        else if (sl?.quote === true) next = sideFact(String(sl.happened ?? "").replace(/^… /u, "")) ? { ...sl, side: true } : { subject: sl.subject, happened: NO_STORY, keys: [], by: "server", source: "name" };
      }
    }
    this.#h1Note("trending", r, CoinRows.#h1Shown(sl, null), CoinRows.#h1Shown(next, null), got, f);
    if (this.headerOne !== "on") return;
    r.storyLine = next;
    // in #loreRow's place (put skips it under on): the site reader is asked from this ladder's rung, the lore counts kept
    if (this.lore !== "off" && more) {
      const rung = next === got?.line ? got.rung : next?.by === "model" ? "model" : "none";
      this.#siteAsk(more, rung);
      LORE_ROWS.set(r, { old: sl, next, rung, trimmed: next === got?.line && !!got.trimmed, side: next?.side === true, would: CoinRows.#loreWould(r, rung === "site" || rung === "pair" ? got : null, more) });
    }
  }
  /** HEADER_ONE on: the one picker's words for a card's post (lib/post-lines.mjs serverLine `quote`), else quoteText's. */
  // (a pairing note, tier ONE_FLAGS.pairNote, never heads a card from its post: the rows' own ladders keep it as their last resort)
  #serverQuote() { return this.headerOne === "on" ? (t, coins) => { const r = headerQuote(t, coins); return r && r.tier < ONE_FLAGS.pairNote ? r.quote : null; } : undefined; }

  /** The rung a header line stands for (LORE_RUNGS). */
  static loreRungOf(l) { return !l ? "none" : l.by === "model" ? "model" : typeof l.from === "string" && LORE_RUNGS.includes(l.from) ? l.from : l.quote === true ? "quote" : String(l.happened ?? "").startsWith("Filed under") ? "narrative" : "none"; }
  static #lorePh(l) { return !l || (l.by !== "model" && l.quote !== true && l.from !== "pair" && !String(l.happened ?? "").startsWith("Filed under")); }
  #loreRowCount(r, LS) {
    const e = LORE_ROWS.get(r);
    LS.rows++;
    if (!e) return;
    const t = (x) => JSON.stringify(x?.storyLine !== undefined || x?.has !== undefined ? [x.storyLine?.happened ?? null, x.has?.text ?? null] : [x?.happened ?? null]);
    if (t(e.next) !== t(e.old)) LS.rowsChanged++;
    if (e.trimmed) LS.trimmed++;
    if (e.side) LS.sideFacts++;
    if (e.would && LS.would) { LS.would[e.would.rung]++; this.#loreExample(e.would); }
  }
  #loreCount(LS, list, key, before, after) {
    const txt = (l) => (l ? `${l.subject ?? ""}: ${l.happened ?? ""}${l.link ? ` · ${l.link}` : ""}` : "");
    LS.cards++;
    if (CoinRows.#lorePh(before)) LS.placeholdersBefore++;
    if (CoinRows.#lorePh(after)) LS.placeholdersAfter++;
    const rung = after?.has ? (after.k === -1 ? "narrative" : after.k === -2 ? "pair" : "none") : CoinRows.loreRungOf(after);
    LS.rungs[rung] = (LS.rungs[rung] ?? 0) + 1;
    const a = txt(before), b = txt(after);
    if (a !== b) { LS.changed++; this.#loreRing({ list, key, old: a, new: b, rung, at: LS.at }); }
  }
  /** A stories card's header before and after the ladder: shadow, its line and what its coins' ladder lines would head it with in its place (headerLine) while it is a placeholder; on, the line it has and the one its coins' old lines give. */
  #loreNoteCard(card, LS) {
    const rows = card.coins ?? [];
    for (const r of rows) this.#loreRowCount(r, LS);
    const opts = { title: card.subject?.title ?? card.narrative?.title ?? null, familySymbol: card.family?.symbol ?? null, grouped: card.kind === "narrative" && !card.subject };
    const rowsWith = (which) => rows.map((r) => { const e = LORE_ROWS.get(r); return e ? { ...r, storyLine: e[which] } : r; });
    const line = card.line ?? null;
    if (this.lore === "on") {
      const e = line?.of?.mint ? LORE_ROWS.get(rows.find((r) => r.mint === line.of.mint)) : null;
      const before = e && e.next !== e.old ? headerLine(rowsWith("old"), opts).line : line;
      this.#loreCount(LS, "stories", card.key, before, line);
    } else {
      const h = CoinRows.#lorePh(line) ? headerLine(rowsWith("next"), opts) : null;
      this.#loreCount(LS, "stories", card.key, line, h?.mint && !CoinRows.#lorePh(h.line) ? h.line : line);
    }
  }
  /** A coin alone (a loose row): its own line before and after. */
  #loreNoteLoose(r, LS) {
    this.#loreRowCount(r, LS);
    const e = LORE_ROWS.get(r), cur = r.storyLine ?? null;
    const line = (l) => (l ? headerLine([{ ...r, storyLine: l }]).line : null);
    this.#loreCount(LS, "stories", r.mint, line(e ? e.old : cur), line(e ? e.next : cur));
  }
  /**
   * LORE_PAIR: one parent's story heads at most PAIR_CARDS_MAX cards of a list (`seen`: parent mint -> cards so far, one
   * Map per build, cards in page order). A card past that says "No story told" instead of the same quote again; its link
   * chip stays. Both the live row and the recorded result (LORE_ROWS, for shadow's counts) are cut. Pure but for the rows.
   */
  #pairCap(rows, seen) {
    const parentOf = (x) => (x?.storyLine?.from === "pair" ? x.storyLine.pair?.mint : x?.has?.from === "pair" ? x.has.pair?.mint : x?.from === "pair" ? x.pair?.mint : null) ?? null;
    const found = new Set();
    for (const r of rows ?? []) { const e = LORE_ROWS.get(r); for (const p of [parentOf(r), parentOf(e?.next)]) if (p) found.add(p); }
    for (const p of found) {
      const n = seen.get(p) ?? 0;
      if (n < PAIR_CARDS_MAX) { seen.set(p, n + 1); continue; }
      const cutHas = (h) => ({ k: 9, text: NO_STORY_TOLD, ...(h.linkKind ? { linkKind: h.linkKind, link: h.link } : null) });
      const cutLine = (l) => ({ subject: l.subject, happened: NO_STORY_TOLD, keys: [], by: "server", source: "name" });
      for (const r of rows) {
        if (r.has?.from === "pair" && r.has.pair?.mint === p) r.has = cutHas(r.has);
        if (r.storyLine?.from === "pair" && r.storyLine.pair?.mint === p) r.storyLine = cutLine(r.storyLine);
        const e = LORE_ROWS.get(r);
        if (!e) continue;
        if (e.next?.has?.from === "pair" && e.next.has.pair?.mint === p) { e.next = { storyLine: null, has: cutHas(e.next.has) }; e.rung = "none"; e.would = null; e.pairCapped = true; }
        else if (e.next?.from === "pair" && e.next.pair?.mint === p) { e.next = cutLine(e.next); e.rung = "none"; e.would = null; e.pairCapped = true; }
      }
    }
  }
  /**
   * LORE_FALLBACK, a New build's cards (lib/new-coins.mjs): each card's header before and after the ladder, as the page
   * reads it (lib/web discover-new.ts newLine): the card's line from its coins (headerLine), else a row's own line, else
   * the `has` that says most. Counted on health `lore.new`, the changed ones kept in `lore.last`.
   */
  loreNoteNew(cards, nowS) {
    if (this.lore === "off") return;
    const LS = this.#loreCounts(nowS);
    const head = (rows, which) => {
      const ls = rows.map((r) => { const e = LORE_ROWS.get(r); return e ? { ...r, storyLine: e[which].storyLine, has: e[which].has } : r; });
      const h = headerLine(ls.filter((x) => !nameOnly(x.storyLine)));
      if (h.mint) return h.line;
      const s = ls.find((x) => x.storyLine && (x.storyLine.by === "model" || x.storyLine.quote === true));
      if (s) return s.storyLine;
      const x = ls.filter((y) => y.has && Number.isFinite(y.has.k)).sort((a, b) => a.has.k - b.has.k)[0];
      return x ? { subject: x.name ?? x.symbol ?? "", happened: x.has.text, has: true, k: x.has.k, ...(x.has.link ? { link: x.has.link } : null), ...(x.has.from ? { from: x.has.from } : null) } : null;
    };
    if (this.lorePair !== "off") { const seen = new Map(); for (const card of cards ?? []) { try { this.#pairCap(card.coins ?? [], seen); } catch { /* the card keeps its rows */ } } }
    try {
      for (const card of cards ?? []) {
        for (const r of card.coins ?? []) this.#loreRowCount(r, LS);
        this.#loreCount(LS, "new", card.key, head(card.coins ?? [], "old"), head(card.coins ?? [], "next"));
      }
    } catch (e) { this.log.warn?.(`coinrows: lore new: ${e?.code ?? e?.name ?? "error"}`); }
    this.loreStats.new = LS;
  }

  /**
   * The new coins that lead a card instead of its old post (OLD_POST_S, FRESH_COIN_S, FRESH_SHARE), as a Set of mints,
   * or null when the card keeps its post: no post or no time on it, a post younger than OLD_POST_S, no buyers in the
   * last 5 minutes, or less than FRESH_SHARE of them in coins launched in the last FRESH_COIN_S that link another post
   * or none. A card of old coins only (a slow narrative), and new copies of the old post itself, keep it.
   */
  #staleHead(card, ids, nowS) {
    const post = card?.post?.id ? card.post : null;
    if (!post || !Number.isFinite(post.at) || nowS - post.at < OLD_POST_S) return null;
    let all = 0, freshB = 0;
    const fresh = new Set();
    for (const r of card.coins ?? []) {
      const b = Number(r.buyers5m) || 0;
      all += b;
      if (typeof r.createdAt === "number" && r.createdAt > nowS - FRESH_COIN_S && ids.get(r.mint) !== post.id) { fresh.add(r.mint); freshB += b; }
    }
    return fresh.size && all > 0 && freshB >= FRESH_SHARE * all ? fresh : null;
  }
  /**
   * Whether post `id`'s line `l` was written from a quoted post ("via_quoted") that can no longer be shown: the read is
   * settled without it (deleted, withheld), or it is another post than the one the line was written with
   * (as #cardLineOf). Only what is stored is read; a read not settled yet ("wait") or not known keeps the line.
   */
  #quoteGone(pl, xp, id, l) {
    if (!l?.chips?.includes("via_quoted") || !xp?.quoteOf) return false;
    let q = null;
    try { q = xp.quoteOf(id, { queue: false }); } catch { return false; }
    if (!q || q.state === "wait") return false;
    return !q.quoted || q.quoted.id !== pl.refsOf(id)?.quotedId;
  }
  /**
   * One listed card's `line` (and `quoted` / `chain`), before the fallback (#cardLine): see #storyGen. `pl`: the post lines, or null (off). `ids`: mint →
   * the post it links. Memory and at most one indexed read; what it queues (a link read, a quoted post's text, a model
   * request) is never awaited.
   */
  #cardLineOf(pl, xp, card, ids, tf, nowS, spend = true) {
    const model = this.model, post = card.post?.id ? card.post : null;
    // An old post over new coins that do not link it: they lead, the post's line is what was known before
    const fresh = this.#staleHead(card, ids, nowS);
    if (fresh) {
      let l = null;
      try { l = pl ? pl.lineOf(post.id, (card.coins ?? []).find((r) => ids.get(r.mint) === post.id)?.mint) : null; } catch { l = null; }
      card.earlier = { at: post.at, handle: post.handle ?? null, postId: post.id, ...(l && l.kind !== "mismatch" && !lineVisual(l, POST_VISUAL) && !this.#quoteGone(pl, xp, post.id, l) ? { subject: l.subject, happened: l.happened } : null) };
      const rows = (card.coins ?? []).filter((r) => fresh.has(r.mint));
      // when the new wave began (its first coin's launch): a story header written before it is not shown (#storyHeader)
      Object.defineProperty(card, "freshSince", { value: Math.min(...rows.map((r) => r.createdAt)), enumerable: false, configurable: true });
      const mem = this.memory.get(tf) ?? null, keep = mem?.leadOf(card.key) ?? null;
      const { line, mint } = headerLine(rows, { keep: fresh.has(keep) ? keep : null, familySymbol: null, grouped: card.kind === "narrative" && !card.subject });
      if (mint && mint !== keep) mem?.setLead(card.key, mint);
      if (line) card.line = line;
      this.oldHeadStats.cards++;
      return;
    }
    // A card whose post has no words of its own, or no post: its coins' story lines head it (the counted sentence is gone).
    if (!post || (!pl && wordCount(post.text) === 0)) { const h = this.#coinHead(card, tf, { ids }); if (h) card.line = h; return; }
    // With the post lines off a card with a worded post gets no line here: #cardLine heads it (#fallbackLine).
    if (!pl) return;
    // The card's coins, the one that links the shown post first; every coin, copies included, for the shared word.
    // `ordered` are the rows the page draws: a coin with copies folded under it is ONE row.
    const { lead, ordered, all } = this.#cardCoins(card, ids, post);
    const title = card.subject?.title ?? card.narrative?.title ?? null;
    // The server's own line: the poster's words in quote marks, else the coins' story lines.
    const own = () => { const s = serverLine({ post, coins: all, rows: ordered.length, title, titleAi: !!title && !card.subject, grouped: card.kind === "narrative" && !card.subject }, { quote: this.#serverQuote() }); return s && (this.headerOne === "on" || !lineVisual(s, POST_VISUAL)) ? s : this.#coinHead(card, tf, { ids }); };
    // `spend` false (a card past the head of the list): only what is stored is read, nothing is queued or offered
    const q = !xp?.quoteOf ? null : spend ? xp.quoteOf(post.id) : xp.quoteOf(post.id, { queue: false });
    if (q?.quoted) card.quoted = { id: q.quoted.id, handle: q.quoted.handle, text: q.quoted.text, at: q.quoted.at ?? null, url: postUrl(q.quoted.id) };
    const offer = () => {
      const sent = ordered.slice(0, LINE_CAPS.coins).map((r) => {
        let text = null;
        try { const c = model.coins.get(r.mint); text = c ? model.metaFor(c)?.description ?? null : null; } catch { text = null; }
        return { name: r.name ?? null, symbol: r.symbol ?? null, parent: r.parent?.symbol ?? null, text };
      });
      return pl.offer(post.id, { mint: lead?.mint ?? null, handle: post.handle, text: post.text, at: post.at, link: q ? { state: q.state, kind: q.kind, retry: q.retry === true } : null, quoted: q?.quoted ?? null, chain: q?.chain ?? null, coins: sent, hint: title });
    };
    // Settled without its quoted post (the link could not be read in time) and that post can be read now: asked once
    // more with it. What the card had (a line, or the server's own) stays until the new answer is stored.
    if (spend && q?.quoted && pl.lacksQuote(post.id, q.quoted)) offer();
    // A line made under older line rules (lib/post-lines.mjs LINE_RULES_VERSION, Dec 4: no "Poster says", ~10 words) is
    // asked once more under the new ones, capped (PostLines restyles: a few at a time, an hour's allowance), in page
    // order; the old line stays on the card until the new one is stored.
    else if (spend && pl.restyles?.(post.id)) offer();
    const line = pl.lineOf(post.id, lead?.mint ?? null);
    // A line written from the quoted post ("Quoted post says ...") is carried only while that post can be shown: once
    // the read is settled without it (deleted, withheld), or it is another post than the one the line was
    // written with, a summary of a post nobody can open is not shown and the server's own line takes its place.
    const gone = !!line && line.chips.includes("via_quoted") && !!q && q.state !== "wait" && (!q.quoted || q.quoted.id !== pl.refsOf(post.id).quotedId);
    // A post's line that describes a picture instead of the story (lib/coin-lines.mjs lineVisual) never heads the card.
    const visual = !!line && lineVisual(line, POST_VISUAL);
    if (line && !gone && !visual) {
      card.line = line;
      POST_LINES.set(line, post.id); // KIND_NEWS: the card's headline is this post's stored line
      // the post two hops away, when the line took a name from it and it is the one the line was written with
      if (line.chips.includes("names_chain") && q?.chain && pl.refsOf(post.id).chainId === q.chain.id) card.chain = { id: q.chain.id, handle: q.chain.handle, at: q.chain.at ?? null, url: postUrl(q.chain.id) };
      return;
    }
    // Settled without a line this card may carry (the model found nothing stated, the line failed the checks, no
    // usable answer, a "mismatch" line written for another coin, or a line whose quoted post is gone): the server's own line.
    let mine = gone || visual || pl.stateOf(post.id) != null;
    // a news account's post, or one several launchers picked up (PostLines earlyOf), is offered past the head too
    if (!mine && (spend || pl.earlyOf?.(post.id, post.handle))) {
      const r = offer();
      // No model call, or a post of a few words still waiting (for its link, or for the model with its quoted post):
      // the server's line now, so "Sending 10%" is never shown as a story meanwhile. A longer post waits for its line,
      // headed meanwhile by #cardLine (#fallbackLine: a coin's own line first).
      mine = r === "server" || (r != null && r !== "known" && wordCount(post.text) <= THIN_WORDS);
    }
    // HEADER_ONE on: nothing waits for a model's line (the model may be paused): the server's own line now, replaced
    // once a line is stored
    if (!mine && this.headerOne === "on") mine = true;
    if (mine) card.line = own();
  }

  /**
   * In steps (each labelled: health `lastStoriesStep` names the longest): the rows (#pickGen), each row's post link (a
   * yield every 32: a metadata read each), the grouping, the one list (#rankOne), then per card and row what the page
   * draws, and the safety facts. Paid or rate-limited work only for the head of the list (SPEND_CARDS, SPEND_LOOSE, HOT_ROWS).
   */
  *#storyGen(snap, tf, wakes, { background = false, tagsOnly = false } = {}) {
    const model = this.model;
    const p = yield* this.#pickGen(snap, tf, { max: STORY_ROWS, scan: STORY_SCAN, safety: false, byBuyers: true });
    this.stats.lastStoriesRows = p.rows.length;
    yield "pick";
    // hotPosts: the posts of the first HOT_ROWS rows, whose texts may be queued; firstPosts: those asked at full priority
    // (the first FIRST_ROWS rows' posts, and a post two or more hot rows link)
    const ids = new Map(), hotPosts = new Set(), firstPosts = new Set(), hotLinks = new Map();
    let n = 0;
    for (const r of p.rows) {
      if ((++n & 31) === 0) yield;
      const c = model.coins.get(r.mint);
      let id = null;
      try { id = c ? postOf(model.metaFor(c)) : null; } catch { id = null; }
      if (id) {
        ids.set(r.mint, id);
        if (n <= HOT_ROWS) { hotPosts.add(id); const k = (hotLinks.get(id) ?? 0) + 1; hotLinks.set(id, k); if (n <= FIRST_ROWS || k >= 2) firstPosts.add(id); }
      }
      // Poster roles (lib/posters.mjs, POSTER_STATS): the page's coins are queued to be counted by their poster (memory only)
      const ps = model.posters;
      if (ps?.note) { ps.note(r.mint); for (const cp of r.copies ?? []) ps.note(cp.mint); }
    }
    yield;
    // Narrative tags (lib/narrtags.mjs), when the server runs them: the page's coins go to the head of the tagger's
    // line, and each row's stored tag is read (memory, else one indexed read the first time: a yield every 32).
    // Whether the tagger has settled each row is read here too, once, beside its tag: the grouping and the snapshot of
    // its inputs (storiesSnapshot) see the same answers, not ones the tagger gave in the seconds after.
    const nt = this.narr?.on ? this.narr : null, tags = new Map(), answered = new Set();
    if (nt) {
      n = 0;
      for (const r of p.rows) {
        if ((++n & 31) === 0) yield;
        try {
          // `recent`: its buyers in the last 30 minutes, which say whether it is still bought for its careful read; only
          // the first HOT_ROWS go to the head of the line (the rest are offered by the snapshot as any coin is)
          // `tagsOnly` (an early build, #earlyBuild): a background build that still offers the head of the list
          if ((!background || tagsOnly) && n <= HOT_ROWS) { const A = snap.per.get(r.mint); nt.offer(r.mint, A?.tf[NF - 1].buyers ?? 0, { hot: true, recent: A?.tf[I30].buyers ?? 0 }); }
          const t = nt.tagOf(r.mint);
          if (t) tags.set(r.mint, t);
          if (nt.answered(r.mint)) answered.add(r.mint);
        } catch (e) { this.log.warn?.(`coinrows: narrative tag ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); }
      }
      yield;
    }
    // Story links (STORY_LINKS, lib/story-links.mjs): only with the tagger's named things on.
    const LK = this.links && nt?.entities ? this.links : null, linkMode = LK?.mode ?? "off";
    const lf = LK ? this.#linkFns(nt, snap.nowS) : null;
    // With links on or in shadow, every row's named things, whether each is specific, and every row's (and its
    // parent's) story start are read now, as of this build (memory reads: the refs LRU, the 10-minute df memo, the
    // story ids), so the shadow run and a snapshot use this build's values.
    if (lf) {
      n = 0;
      for (const r of p.rows) {
        if ((++n & 31) === 0) yield;
        for (const x of lf.refsOfMint(r.mint)) if (Number.isInteger(x?.id)) lf.specific(x.id);
        lf.startedOf(r.mint);
        if (r.parent?.mint) lf.startedOf(r.parent.mint);
      }
    }
    // the narrative look-ups the grouping makes, memoised for this build (the snapshot gives the same)
    const subjOf = nt ? (this.subjects ??= loadSubjects(TABLE_URL, this.log) ?? (() => null)) : null, subj = new Map(), nc1h = new Map();
    const subjectOf = subjOf ? (t) => { if (!t || t.id == null) return subjOf(t); if (!subj.has(t.id)) { let v = null; try { v = subjOf(t) ?? null; } catch { v = null; } subj.set(t.id, v); } return subj.get(t.id); } : null;
    const newCoins1hOf = nt ? (id) => { if (!nc1h.has(id)) { let v = 0; try { v = nt.newCoins1h(id, snap.nowS); } catch { v = 0; } nc1h.set(id, v); } return nc1h.get(id); } : undefined;
    if (nt) for (const t of tags.values()) { subjectOf(t); newCoins1hOf(t.id); }
    let mem = this.memory.get(tf);
    if (!mem) {
      this.memory.set(tf, mem = new StoryMemory());
      // on: the memory starts where the persisted stories left it (a restart keeps cards, heads, shown posts and holds)
      if (linkMode === "on" && LK.ids) { try { mem.load(LK.ids.memoryRows(snap.nowS), snap.nowS); } catch (e) { this.log.warn?.(`coinrows: story memory not loaded (${e?.code ?? e?.message ?? "error"})`); } }
    }
    const args = { rows: p.rows, postIdOf: (r) => ids.get(r.mint) ?? null, postOf: (id) => this.#storyPost(id, { queue: !background && hotPosts.has(id), first: firstPosts.has(id) }), wakes, nowMs: p.at,
      tagOf: nt ? (r) => tags.get(r.mint) ?? null : null, newCoins1hOf,
      // keepAll: every card and loose row, not only the listed ones, when something reads the whole grouping (the gate)
      // or compares it with a shadow grouping (STORY_LINKS, BURST_LINKS shadow: both sides must be whole, else every
      // unlisted coin would count as moved)
      subjectOf, keepAll: !!this.storyGate || linkMode !== "off" || this.bursts?.mode === "shadow",
      answeredOf: nt ? (r) => answered.has(r.mint) : undefined,
      // a wide parent (lib/wakeups.mjs wideParent: WBTC, USDC, a stock token): its family and children glue no story
      ...(typeof this.model.wakeups?.wideParent === "function" ? { wideOf: (m) => this.model.wakeups.wideParent(m) } : null),
      // story updates (NARRATIVE_UPDATES): a narrative card showing updates keeps its latest update's post first
      ...(nt?.updates ? { updatePostOf: (id) => nt.updates.latestPostId(id), subjectUpdates: nt.subjectUpdates === true } : null),
      // story heads (STORY_HEAD_FRESH, STORY_POST_UNREAD): a young post over an old one; coins sharing an unread post (no
      // record of it stored: never fetched, so not gone; xposts state "wait" or "idle")
      ...(this.heads ? { headFresh: this.heads.fresh, unreadPosts: this.heads.unread, unreadPostOf: (id) => { const s = this.model.wakeups?.narrative?.posts?.state?.(id); return s === "wait" || s === "idle"; } } : null),
      // BURST_DATED; STANDING_AFFAIRS (a standing figure's subject: lib/subject-join.mjs standingKey of its title; when each
      // narrative was made: the tagger's store, memoised for this build)
      ...(this.heads && this.heads.dated !== "off" ? { burstDated: this.heads.dated } : null),
      ...(this.heads && this.heads.affairs !== "off" && typeof nt?.db?.narrCreatedAt === "function" ? { affairs: this.heads.affairs, standingOf: (s) => standingKey(entityKey(String(s?.title ?? ""))), narrCreatedOf: (() => { const memo = new Map(); return (id) => { if (!memo.has(id)) { let c = null; try { c = nt.db.narrCreatedAt(id); } catch { c = null; } memo.set(id, c); } return memo.get(id); }; })() } : null) };
    // what this grouping was given, as of this build, kept by reference for GET /api/stories/snapshot (storiesSnapshot;
    // eval tooling): the answers, named things, starts, subjects and new-coin counts are this build's memos
    this.storyIn.set(tf, { at: p.at, nowS: snap.nowS, rows: p.rows, ids, tags, wakes, nt, links: linkMode, answered, lf, subj, nc1h });
    // Burst links (BURST_LINKS, lib/burst-links.mjs): the open bursts and each row's stems, as of this build.
    const BM = this.bursts?.mode ?? "off";
    let bf = null;
    if (BM !== "off") { try { bf = this.#burstFns(snap.nowS); } catch (e) { bf = null; this.burstStats.errors++; this.log.warn?.(`coinrows: bursts: ${e?.code ?? e?.name ?? "error"}`); } }
    yield "inputs";
    // SAME_NAME (lib/stories.mjs sameName): "on" in every build (and in the links / bursts shadow groupings, which compare
    // against this page); "shadow" only in the 5m build (not an early tags-only one), which then groups twice
    const SN = this.sameName === "on" ? "on" : this.sameName === "shadow" && tf === TF_DEFAULT && !tagsOnly ? "shadow" : "off";
    if (SN !== "off") {
      const dm = new Map();
      args.creatorOf = (r) => { if (!dm.has(r.mint)) { let v = null; try { const c = model.coins.get(r.mint); v = c ? model.creatorKey?.(c) ?? c.creator ?? null : null; } catch { v = null; } dm.set(r.mint, typeof v === "string" && v ? v : null); } return dm.get(r.mint); };
      if (SN === "on") args.sameName = "on";
    }
    // in steps itself (lib/stories.mjs groupStoriesGen: a yield every few ms, each labelled "group:<phase>")
    const g = yield* groupStoriesGen({ ...args, sticky: mem.view(snap.nowS), ...(linkMode === "on" ? { links: lf } : null), ...(BM === "on" && bf ? { bursts: bf } : null), ...(SN === "shadow" ? { sameName: "shadow" } : null) });
    yield "group";
    // SAME_NAME: the counters of this build (shadow: what "on" would change; on: the labels made and cut)
    const sn = g.stats?.sameName;
    if (this.sameStats && sn) {
      const s = this.sameStats;
      s.builds++; s.at = snap.nowS; s.groups = sn.groups; s.guardCut = sn.guardCut; s.nameOnly = sn.nameOnly;
      if (sn.mode === "shadow") { s.coinsWouldMove = sn.coinsWouldMove; s.cardsWouldMerge = sn.cardsWouldMerge; s.last = sn.last; if (sn.error) s.errors++; }
    }
    // Sticky groups (lib/stories.mjs head 6): what this build placed where is kept for the next one (the gate's
    // background build of 5m too: it groups the same rows, and keeps the memory going while nobody looks).
    mem.record(g, snap.nowS);
    if (this.headStats && !background) {
      const h = this.headStats, u = g.stats?.unread ?? null;
      h.builds++; h.headSwaps += g.stats?.headFresh ?? 0;
      if (u) { h.unreadPosts += u.posts; h.unreadCoins += u.coins; h.unreadLoose += u.loose; }
      h.last = { at: snap.nowS, tf, headSwaps: g.stats?.headFresh ?? 0, unread: u };
      const bs = g.stats?.bursts, af = g.stats?.affairs;
      if (h.dated && bs) { h.undatedWould += bs.undatedWould ?? 0; h.undatedHeld += bs.undatedHeld ?? 0; }
      if (h.affairs && af) { h.affairBuilds++; h.affairNarratives += af.narratives; h.affairCoins += af.coins; h.lastAffairs = { at: snap.nowS, tf, subjects: af.subjects, narratives: af.narratives, coins: af.coins }; }
    }
    if (LK) {
      const st = this.linkStats;
      st.builds++;
      if (g.stats) st.members = { byName: g.stats.byName, released: g.stats.released, noWhy: g.stats.noWhy, headsDropped: g.stats.headsDropped ?? 0 };
      if (g.stats?.links) st.labels = { entity: g.stats.links.entity, child: g.stats.links.child, cut: g.stats.links.cut, umbrella: g.stats.links.umbrella };
      // on: each card's story id (the 5m build assigns and writes; another timeframe reads); shadow: the diff, once a minute
      if (linkMode === "on" && LK.ids) {
        try {
          if (tf === TF_DEFAULT) {
            LK.ids.assign(g.all ?? g.cards, snap.nowS, {
              entsOf: (card) => CoinRows.entsOf(card, lf), cardMemo: (k) => mem.cards.get(k) ?? null,
              coinMemo: (m) => { const c = mem.coins.get(m); return c ? { how: c.how, ref: c.ref, nid: c.nid, postId: c.postId, parent: c.parent, ...(c.nids ? { nids: c.nids } : null), ...(Number.isInteger(c.eid) ? { eid: c.eid } : null) } : null; },
            });
          } else {
            // read only, over every card of this build at once (g.all: the unlisted ones too), so no two cards share an id
            const list = g.all ?? g.cards, sids = LK.ids.peekAll(list, snap.nowS, { entsOf: (card) => CoinRows.entsOf(card, lf) });
            list.forEach((card, i) => { if (sids[i]) card.sid = sids[i]; });
          }
        } catch (e) { st.errors++; this.log.warn?.(`coinrows: story ids: ${e?.code ?? e?.message ?? "error"}`); }
      }
      if (linkMode === "shadow" && tf === TF_DEFAULT) this.#shadowRun(args, g, lf, snap.nowS);
      yield "links";
    }
    // Narrative records (lib/profiles.mjs, PROFILES): what the 5m build shows is queued (memory only): each card's story
    // id and coins, each tagged coin's narrative, a burst card's start and deployers.
    if (tf === TF_DEFAULT && model.profiles?.observe) {
      try { model.profiles.observe(g.cards, snap.nowS, { loose: g.loose, tagOf: nt ? (m) => tags.get(m) ?? null : null }); }
      catch (e) { this.log.warn?.(`coinrows: profiles: ${e?.code ?? e?.name ?? "error"}`); }
    }
    if (bf) {
      const st = this.burstStats;
      st.builds++;
      const b = g.stats?.bursts;
      if (BM === "on" && b) { st.labels = b.labels; st.textJoined = b.textJoined; st.cut = b.cut; }
      // shadow: against the page as it is (with the story links when they are on)
      if (BM === "shadow" && tf === TF_DEFAULT) this.#burstShadowRun(linkMode === "on" ? { ...args, links: lf } : args, g, bf, snap.nowS);
      yield "bursts";
    }
    // the gate keeps its own pace (its timer, visitors): an early build (tagsOnly) neither records nor marks verdicts
    if (this.storyGate && !tagsOnly) yield* this.#storyGateGen(snap, tf, g);
    // Each card's buyers counted once: the distinct wallets with a $1+ buy in the timeframe (the snapshot's window) over
    // all its coins, copies included. A wallet in three Jensen coins is one buyer of the Jensen block, not three. One
    // pass over the held trades (a yield every 1024); the summed per-coin figures stay on the rows.
    const siteBuyers = yield* this.#cardBuyersGen(snap, tf, g.cards);
    // The one list: cards and single coins ranked together; the first SPEND_CARDS cards and SPEND_LOOSE single coins in
    // rank order are what may spend (g.cards and g.loose come back each in rank order).
    CoinRows.rankOne(g);
    // Live stories (NARRATIVE_LIVE=on, the tagger's `live`): the narratives of the listed rows (cards in rank order first,
    // then the single coins; at most LIVE_IDS) go to the tagger, which marks them live so it offers them first. The 5m
    // build only (the gate's background build too: it lists the same stories), at most once every LIVE_EVERY_MS. Read
    // from this build's tags: no scan beyond it. Off: not even collected.
    if (nt?.live?.on && tf === TF_DEFAULT && typeof nt.seenOnPage === "function") {
      const t = this.now();
      if (!(t - (this.liveAt ?? -Infinity) < LIVE_EVERY_MS)) {
        this.liveAt = t;
        try { nt.seenOnPage(liveNarrIds(g.cards, g.loose, (m) => tags.get(m) ?? null)); } catch (e) { this.log.warn?.(`coinrows: live stories: ${e?.code ?? e?.name ?? "error"}`); }
      }
    }
    // The timing log (NARRATIVE_TIMING): the coins this served 5m build lists grouped (shownMints); each one's first such
    // build is its shown_at (lib/tag-timing.mjs). Not the gate's background build, which nobody is served. Off: nothing.
    if (nt?.timing && !background && tf === TF_DEFAULT && typeof nt.timingShown === "function") {
      try { nt.timingShown(shownMints(g.cards, (m) => tags.get(m) ?? null)); } catch (e) { this.log.warn?.(`coinrows: timing shown: ${e?.code ?? e?.name ?? "error"}`); }
    }
    const spendSet = new Set(background ? [] : [...g.cards.slice(0, SPEND_CARDS), ...g.loose.slice(0, SPEND_LOOSE)]);
    const spends = (x) => spendSet.has(x);
    yield "rank";
    // Story lines (lib/coin-lines.mjs): every row the body lists carries `storyLine`, one "Subject: what happened" line
    // that is never blank (the model's line for the coin when it wrote one, else the server's own from its facts). A
    // listed coin (a card's or a loose one) whose tagger answer predates the lines is put in line to be read once more
    // for its line alone (lib/narrtags.mjs reline; most buyers of the last 5 minutes first). Not in the gate's
    // background build, which nobody is served.
    // Each row also carries `deployer` (#deployerOf: its launching wallet, short, and its launches in 24 h), so a card
    // shows who launched each of its coins. Only the head of the list (SPEND_CARDS, SPEND_LOOSE) is put in line to be read again.
    if (!background) {
      const posts = model.wakeups?.narrative?.posts ?? null, dep = new Map();
      // COIN_LINE_FALLBACK: the listed rows' counts (cards and single coins, not dust), of the 5m build only
      const fb = tf === TF_DEFAULT ? { description: 0, post: 0, filed: 0, none: 0 } : null;
      // `listed`: a card's coin or a single coin (not dust): with TOPIC_TAGS=on one whose stored answer has no topic tags
      // waits to be asked for them alone (lib/narrtags.mjs topicsAsk: local model only; a no-op while off)
      const put = (r, reline, count = fb, listed = true) => {
        // the title of the narrative the tagger filed it under: this build's tag (`tags`, as the row's own narrative)
        try { r.storyLine = this.#rowStoryLine(r, ids, nt, posts, { filedTitle: tags.get(r.mint)?.title ?? null, count }); } catch (e) { r.storyLine = coinStoryLine(null, { name: r.name, symbol: r.symbol }); this.log.warn?.(`coinrows: story line ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); }
        // LORE_FALLBACK: a listed row whose line only stands in for a story gets the lore ladder (#loreRow); on, every
        // timeframe; shadow, the 5m build only (counted, the row unchanged)
        // (HEADER_ONE on: #oneRow takes its place, so the row runs one ladder and the old rung asks no site)
        if (listed && this.headerOne !== "on" && (this.lore === "on" || (this.lore === "shadow" && tf === TF_DEFAULT))) { try { this.#loreRow(r, ids, posts, tags.get(r.mint)?.title ?? null); } catch (e) { this.log.warn?.(`coinrows: lore ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); } }
        // HEADER_ONE: a listed row through the one ladder (#oneRow); on, every timeframe; shadow, the 5m build only (counted, the row unchanged)
        if (listed && (this.headerOne === "on" || (this.headerOne === "shadow" && tf === TF_DEFAULT))) { try { this.#oneRow(r, ids, posts, tags.get(r.mint)?.title ?? null); } catch (e) { this.log.warn?.(`coinrows: header one ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); } }
        try { r.deployer = this.#deployerOf(r.mint, snap.nowS, dep); } catch { r.deployer = null; }
        if (reline && nt) { try { nt.reline(r.mint, r.buyers5m ?? 0); } catch { /* next build */ } }
        if (listed && nt?.tp) { try { nt.topicsAsk(r.mint, r.buyers5m ?? 0); } catch { /* next build */ } }
      };
      n = 0;
      for (const card of g.cards) { const sp = spends(card); for (const r of card.coins ?? []) { if ((++n & 31) === 0) yield; put(r, sp); } }
      for (const r of g.loose) { if ((++n & 31) === 0) yield; put(r, spends(r)); }
      for (const r of g.dust) { if ((++n & 31) === 0) yield; put(r, false, null, false); }
      if (fb) this.fallbackStats = { mode: this.lineFallback, ...fb };
      yield "lines";
    }
    // Card lines (never in the background build): each listed card carries `line` once there is something to say, one
    // card a step. With the post lines (lib/post-lines.mjs) on:
    // - A card that shows a post: the post it quotes is read (lib/xposts.mjs quoteOf: the link's redirect, then the
    //   quoted post through the embed line; low priority, the shared day) and comes with the card as `quoted`. The
    //   post is offered to the model with it, the card's coins (the one that links the post first, at most four) and
    //   the story's title as a hint; once its line is stored and passed the checks the card carries it (memory, else
    //   one indexed read the first time). A line of kind "mismatch" is about the coin it was written for and is
    //   carried only by that coin's card. A line that says "Quoted post" is carried only while that quoted post can
    //   be shown. A post settled before its link could be read is offered once more when the quoted post is there.
    // - A card the model is not asked about (a few words and no readable quoted post), one it found nothing stated in,
    //   or one whose line failed the checks: the server's own line (serverLine: the poster's words in quote marks), else
    //   the coins' story lines (below).
    // Whether the post lines run or not:
    // - A card without a post, or whose post has no words (only a link or a picture; with the post lines on, one whose
    //   quoted post gave no line either): the story line of its most-bought coin that says more than its name
    //   (lib/coin-lines.mjs headerLine: a model's line marked "ai" and "coin_line", else a quote), else its coins'
    //   shared name with "No story stated ..." / "Not read yet ...". The coin it came from is chosen once per card key and
    //   kept while it is in the card with such a line (#coinHead, the story memory). There is no counted sentence.
    // - Any card still without `line` (its post's line not stored yet, waiting or not offered, the post lines off, a
    //   failure): a coin's own line that says more than its name, else the server's own line (the poster's words in
    //   quote marks), else the coins' name-only header (#cardLine, #fallbackLine). The post's line replaces it once
    //   it is stored. No listed card is without a header while any coin of it has a story line.
    const pl = this.lines?.on ? this.lines : null;
    // Story updates (NARRATIVE_UPDATES=on, the tagger's `updates`; never in the background build): a narrative card whose
    // story has two or more updates carries `updates` (lib/story-updates.mjs cardUpdates: the latest update's time,
    // text, post and coins, the earlier ones, how many, since when), and two listed narrative cards about the same
    // subject (the same `about`, any case) carry `alsoAbout` (each other's key and title, at most 2), as do a post card and the narrative card holding
    // most of its read coins (linkPostCards; after the n: links, within the same cap). Off: neither field.
    const UP = !background && nt?.updates ? nt.updates : null, updOf = new Map();
    // Story cues (STORY_CUES shadow / on; lib/story-cues.mjs): never in the background build; the updates then also give
    // the quiet spell before the latest one (Back)
    const CU = !background ? this.cues : null, CS = CU ? this.cueStats : null;
    if (UP) {
      // the card's post shape (lib/stories.mjs bestPost): a stored readable post with words of its own or a worded quote
      const atMs = p.at;
      const postView = (id) => { const x = this.#storyPost(id, { queue: false }); return x && (wordCount(x.text) > 0 || x.quotes === true) ? { id, handle: x.handle, text: x.text, at: postTime(id, atMs), url: postUrl(id) } : null; };
      const coinLine = (mint) => nt.storyLineOf(mint)?.line ?? null;
      for (const card of g.cards) {
        // a subject card (SUBJECT_UPDATES): every narrative of its subject, on one timeline
        const nids = nt.subjectUpdates === true && Array.isArray(card.subject?.nids) && card.subject.nids.length ? card.subject.nids : null;
        try { const cu = UP.cardUpdates(card.key, { postView, coinLine, ...(CU ? { quiet: true } : null), ...(nids ? { nids } : null) }); if (cu) { card.updates = cu.view; updOf.set(card, { ...cu, latestPostId: cu.view.latest.post?.id ?? null }); } }
        catch (e) { this.log.warn?.(`coinrows: story updates ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
      }
      yield "updates";
    }
    // an early build (tagsOnly): the head cards go to the tagger as a visitor's build sends them; nothing else runs
    if (background && tagsOnly && nt?.quick && tf === TF_DEFAULT) this.#tagCards(nt, g.cards.slice(0, SPEND_CARDS));
    if (!background) {
      const xp = pl ? model.wakeups?.narrative?.posts ?? null : null;
      // Event headers (EVENT_HEADERS shadow / on; lib/story-events.mjs): the headers in force, each with its subject's key
      // (subjectKeyOf with the entity aliases when the subject joins run), read once per build; per card below
      const EV = this.events, ES = this.eventStats;
      let evActive = null, evSubj = null, evLead = null;
      const evTies = new Map(); // row key → [{ key, tie }]: the cards each header was tied to in this build
      // story cues: a narrative's creation time, read once per build and only when New's coin test passed
      const created = new Map();
      const narrCreatedAt = (id) => { if (!created.has(id)) { let t = null; try { t = CU?.store?.narrCreatedAt?.(id) ?? null; } catch { t = null; } created.set(id, t); } return created.get(id); };
      if (CS) CS.builds++;
      // KIND_NEWS: this build's counts (the 5m build only), set on health once the single coins are counted too
      const KN = tf === TF_DEFAULT ? { news: 0, newsEventHidden: 0 } : null;
      // LORE_FALLBACK: this build's header counts (the 5m build only), set on health once the single coins are counted too
      const LS = this.lore !== "off" && tf === TF_DEFAULT ? this.#loreCounts(snap.nowS) : null;
      const pairSeen = new Map(); // LORE_PAIR: cards per parent so far in this build (#pairCap)
      if (EV) {
        try {
          const list = EV.source.headers();
          ES.builds++; ES.active = list.length;
          if (list.length) {
            const aliasOf = typeof nt?.sj?.aliasOf === "function" ? nt.sj.aliasOf : null, memo = new Map();
            evSubj = (t) => { if (!memo.has(t)) { let k = ""; try { k = subjectKeyOf(t, { aliasOf }).key; } catch { k = ""; } memo.set(t, k); } return memo.get(t); };
            evActive = list.filter((h) => eventFresh(h, snap.nowS)).map((h) => ({ ...h, subjectKey: evSubj(h.subject) }));
            evLead = evActive.length ? eventLeads(g.cards, evActive, { ids, subjectOf: evSubj }) : null;
          }
        } catch (e) { ES.errors++; this.log.warn?.(`coinrows: event headers: ${e?.code ?? e?.name ?? "error"}`); }
      }
      for (const card of g.cards) {
        yield;
        const sp = spends(card);
        try { this.#cardLine(pl, xp, card, ids, tf, snap.nowS, sp); }
        catch (e) { this.log.warn?.(`coinrows: post line ${card.post?.id ?? card.key}: ${e?.code ?? e?.name ?? "error"}`); }
        // Batched first reads (NARRATIVE_BATCH): the group line a batched read wrote for this card's coins (checked
        // against their own texts, lib/coin-lines.mjs checkGroupLine) heads it while half of those coins are still on it,
        // in place of a header that is not a model's or is one coin's own line; a post's line and a story header stay.
        // Not on a card led by its new coins over an old post (`earlier`): a group line there was written for the old coins.
        if (nt?.quick && !card.earlier && (!card.line || card.line.by !== "model" || card.line.chips?.includes("coin_line"))) {
          try {
            const gl = nt.groupLineOf(card.key, (card.coins ?? []).map((r) => r.mint));
            if (gl) card.line = { subject: gl.subject, happened: gl.happened, kind: "event", by: "model", quote: false, chips: ["ai", "ai_group"], ...(gl.keys?.length ? { keys: gl.keys } : null) };
          } catch (e) { this.log.warn?.(`coinrows: group line ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
        }
        // A card led by a burst (BURST_LINKS=on) whose header is neither a model's nor words quoted from a post or a coin's
        // text (only a shared name, or none): the burst's counts (lib/coin-lines.mjs burstHeader). A model's line or the
        // post's text beats a count; a model's line replaces it once stored.
        if (card.burst && card.line?.by !== "model" && card.line?.quote !== true) { try { const h = burstHeader(card.burst); if (h) { card.line = h; this.burstStats.headers++; } } catch (e) { this.burstStats.errors++; this.log.warn?.(`coinrows: burst header ${card.key}: ${e?.code ?? e?.name ?? "error"}`); } }
        // A card led by the same name and ticker (SAME_NAME=on) the same way: the best line of its coins (a model's, a
        // quote) stays, else its counts (lib/coin-lines.mjs twinHeader), which a story's server header (STORY_LINKS=on,
        // #storyHeader) does not replace either; a model's story header does, as it does a burst's counts
        if (card.twin && card.line?.by !== "model" && card.line?.quote !== true) { try { const h = twinHeader(card.twin); if (h) { card.line = h; TWIN_LINES.add(h); } } catch (e) { this.log.warn?.(`coinrows: same-name header ${card.key}: ${e?.code ?? e?.name ?? "error"}`); } }
        if (linkMode === "on") { try { this.#storyHeader(card, ids, lf, { offer: tf === TF_DEFAULT && sp, upd: updOf.get(card) ?? null }); } catch (e) { this.linkStats.errors++; this.log.warn?.(`coinrows: story header ${card.key}: ${e?.code ?? e?.name ?? "error"}`); } }
        // Event headers: every tied card is noted (shadow and on); on, a curated source's header leads (cardEvent) and the
        // origin line names the same post. Shadow changes no card field.
        let ce = null;
        if (evActive) {
          try {
            ce = cardEvent(card, evActive, { ids, subjectOf: evSubj, nowS: snap.nowS, upd: updOf.get(card) ?? null, lead: evLead });
            if (ce.ties.length) {
              ES.tied++;
              for (const t of ce.ties) { let a = evTies.get(t.h.key); if (!a) evTies.set(t.h.key, a = []); a.push({ key: card.key, tie: t.tie }); }
              if (ce.would) {
                ES.wouldShow++;
                ES.last.push({ card: card.key, row: ce.would.h.key, tie: ce.would.tie, at: snap.nowS });
                if (ES.last.length > 8) ES.last.shift();
                if (EV.mode === "on") { applyEventHeader(card, ce.would.h); ES.shown++; }
              }
            }
          } catch (e) { ES.errors++; this.log.warn?.(`coinrows: event header ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
        }
        if (this.lore !== "off" && this.lorePair !== "off") { try { this.#pairCap(card.coins ?? [], pairSeen); } catch { /* the card keeps its rows */ } }
        // LORE_PAIR on: a row whose pair heads this very card with its own words says only that it has none of its own
        if (this.lore === "on" && this.lorePair === "on" && card.line?.of?.mint) {
          for (const r of card.coins ?? []) { const l = r.storyLine; if (l?.from === "pair" && l.pair?.mint === card.line.of.mint) r.storyLine = { subject: l.subject, happened: NO_STORY_OF_ITS_OWN, keys: [], by: "server", source: "name" }; }
        }
        if (LS) { try { this.#loreNoteCard(card, LS); } catch (e) { this.log.warn?.(`coinrows: lore ${card.key}: ${e?.code ?? e?.name ?? "error"}`); } }
        const evPost = card.event?.postId ? { id: card.event.postId, handle: card.event.handle, at: card.event.postedAt ?? null, url: postUrl(card.event.postId) } : null;
        try { card.origin = this.#originOf(card.coins ?? [], { lead: card.line?.of?.mint ?? null, post: evPost ?? (card.post?.id ? card.post : null), ids, nowS: snap.nowS }); }
        catch (e) { card.origin = { source: null, deployer: null, deployers: 0, lead: null }; this.log.warn?.(`coinrows: origin ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
        try { card.storyKind = CoinRows.storyKindOf(card); } catch { card.storyKind = null; }
        // KIND_NEWS: a headline that is a fresh "event" post line is News (on: `line.news`); counted in both modes
        try {
          const news = this.#isNews(card.line, card.coins, pl, snap.nowS);
          if (news && this.kindNews === "on") card.line = { ...card.line, news: true };
          if (KN) { if (news) KN.news++; else if (card.storyKind?.value === "news_event") KN.newsEventHidden++; }
        } catch (e) { this.log.warn?.(`coinrows: kind news ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
        // Story cues: at most one "why now" pill (news > back > update > new); every rule that applied is counted. Shadow
        // changes no card field; on, `cue` is sent (New never, lib/story-cues.mjs CUE_SEND_NEW). Attention is not read
        // (it is filled later in the build).
        if (CS) {
          try {
            const r = cardCue(card, { nowS: snap.nowS, ev: ce?.would?.h ?? null, evShown: !!card.event, upd: updOf.get(card) ?? null, narrCreatedAt });
            CS.cards++;
            for (const k of Object.keys(CS.raw)) if (r.raw[k]) CS.raw[k]++;
            if (r.newsHeld) CS.newsHeld++;
            if (r.pill) { CS[r.pill]++; CS.last.push({ card: card.key, pill: r.pill, at: snap.nowS }); if (CS.last.length > 8) CS.last.shift(); }
            else CS.none++;
            if (CU.mode === "on" && r.cue) { card.cue = r.cue; CS.sent++; }
          } catch (e) { CS.errors++; this.log.warn?.(`coinrows: story cue ${card.key}: ${e?.code ?? e?.name ?? "error"}`); }
        }
      }
      // the cards each event header was tied to, recorded on its row (first card time, up to 8 card keys)
      if (evTies.size) for (const [k, list] of evTies) { try { EV.source.noteCards?.(k, list, snap.nowS); } catch (e) { ES.errors++; this.log.warn?.(`coinrows: event header note ${k}: ${e?.code ?? e?.name ?? "error"}`); } }
      if (UP) {
        const byAbout = new Map();
        for (const card of g.cards) {
          const a = card.narrative?.about;
          if (!/^n:\d+$/.test(card.key ?? "") || typeof a !== "string" || !a.trim()) continue;
          const k = a.trim().toLowerCase();
          if (!byAbout.has(k)) byAbout.set(k, []);
          byAbout.get(k).push(card);
        }
        for (const list of byAbout.values()) {
          if (list.length < 2) continue;
          for (const card of list) card.alsoAbout = list.filter((c) => c !== card).slice(0, ALSO_ABOUT_MAX).map((c) => ({ key: c.key, title: alsoAboutTitle(c) }));
        }
        // a post card and the narrative card holding most of its read coins link each other (linkPostCards)
        // health (coinRows.postLinks): builds it ran in, post cards linked in all and in the last build, errors
        const ps = (this.stats.postLinks ??= { builds: 0, linked: 0, last: 0, errors: 0 });
        try { ps.last = linkPostCards(g.cards, (m) => tags.get(m)?.id ?? null, { aboutOf: (m) => tags.get(m)?.about ?? null }); ps.linked += ps.last; ps.builds++; } catch (e) { ps.errors++; this.log.warn?.(`coinrows: post links: ${e?.code ?? e?.name ?? "error"}`); }
      }
      // Batched first reads: the listed cards go to the tagger (5m build only, so timeframes do not take turns): each coin's
      // card (its first read goes with its card's coins), the cards' titles (<page_stories>), and each card's lead coin
      // (the coin its header is from, else its first) with the card's buyers in the last 5 minutes, for a careful read.
      if (nt?.quick && tf === TF_DEFAULT) this.#tagCards(nt, g.cards.filter(spends));
      // A coin of no card is its own story: one header per loose row (`head`, the same line rules and origin facts as a
      // card's, of that coin alone; the row stays a row so the body's shape is unchanged).
      n = 0;
      for (const r of g.loose) {
        if ((++n & 15) === 0) yield;
        let line = null, origin = { source: null, deployer: null, deployers: 0, lead: r.mint };
        try { line = headerLine([r]).line; } catch (e) { this.log.warn?.(`coinrows: loose head ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); }
        try { origin = this.#originOf([r], { lead: r.mint, post: null, ids, nowS: snap.nowS }); } catch (e) { this.log.warn?.(`coinrows: origin ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); }
        const storyKind = CoinRows.kindOfRow(r);
        // KIND_NEWS: a coin alone whose header is its linked post's line, as a card's (above)
        try {
          const news = this.#isNews(line, [r], pl, snap.nowS);
          if (news && this.kindNews === "on") line = { ...line, news: true };
          if (KN) { if (news) KN.news++; else if (storyKind?.value === "news_event") KN.newsEventHidden++; }
        } catch (e) { this.log.warn?.(`coinrows: kind news ${r.mint}: ${e?.code ?? e?.name ?? "error"}`); }
        r.head = { line, origin, storyKind };
      }
      if (KN) this.kindNewsStats = { mode: this.kindNews, ...KN };
      if (LS) { try { for (const r of g.loose) this.#loreNoteLoose(r, LS); } catch (e) { this.log.warn?.(`coinrows: lore loose: ${e?.code ?? e?.name ?? "error"}`); } this.loreStats.stories = LS; }
    }
    // Wave cards (WAVE_CARDS shadow / on, lib/wave-cards.mjs): the 5m build's cards and single coins as grouped, ranked and
    // headed above (the story memory recorded the grouping before: it never sees a "v:" key, and the members' paid
    // work, lines and headers ran as for any card), put on wave cards by their coins' topic tags. Every 5m build but an
    // early one counts (the gate's background build too, so the stability memory and topic_hours run while nobody
    // looks); only a served build with "on" changes the page, ranked again. After this nothing rewrites a card's line.
    if (this.waveStats && tf === TF_DEFAULT && !tagsOnly && typeof nt?.topicsOf === "function") {
      try { this.#waves(g, nt, snap.nowS, { apply: this.waveCards === "on" && !background, ids }); }
      catch (e) { this.log.warn?.(`coinrows: wave cards: ${e?.code ?? e?.name ?? "error"}`); }
      yield "waves";
    }
    let tagging = { on: false, tagged: 0, pending: 0, capped: false };
    try { if (nt) tagging = nt.pageStats(); } catch { /* reads as off */ }
    yield;
    // Only rows the body lists may queue holder reads, the cards' first; a dust row asks for none.
    const fill = (r, holders) => { const c = model.coins.get(r.mint); r.safety = c ? this.safetyOf(c, { holders }) : { devPct: null, top10Pct: null, sniperPct: null, state: "unknown" }; };
    for (const card of g.cards) { yield; const sp = spends(card); for (const r of card.coins) fill(r, sp); }
    // Story attention (lib/attention.mjs): read from memory, one card a step (a card's open-bucket buyers are merged).
    const att = model.attention;
    if (att) for (const card of g.cards) { yield; try { card.attention = att.cardAttention(card, snap.nowS); } catch (e) { card.attention = null; this.log.warn?.(`coinrows: attention ${card.key}: ${e?.message ?? e}`); } }
    yield;
    n = 0;
    for (const r of g.loose) { if ((++n & 31) === 0) yield; fill(r, spends(r)); }
    yield;
    for (const r of g.dust) fill(r, false);
    // NEW_VIEW / REWARDS: sellers, holders and the reward label (factsGen); not in the background build, which nobody is served
    if (this.facts && !background) {
      const listed = [...g.cards.flatMap((c) => c.coins ?? []), ...g.loose];
      yield;
      yield* this.factsGen(listed, snap, tf);
      yield* this.factsGen(g.dust, snap, tf, { note: false });
    }
    // `hidden.rows`: candidates past STORY_ROWS / STORY_SCAN, never looked at (some would be dust or creator-fact coins)
    // `kindNews` (KIND_NEWS=on only): the page draws "News" from `line.news` alone; absent while off (the body as before)
    return { at: p.at, snap, body: { asOf: snap.nowS, tf, floor: p.floor, floor5m: p.floor5m, candidates: p.candidates, cards: g.cards, loose: g.loose, dust: g.dust, hidden: { ...g.hidden, rows: p.past }, tagging, themes: g.themes, siteBuyers, ...(this.kindNews === "on" ? { kindNews: true } : null) } };
  }
}
