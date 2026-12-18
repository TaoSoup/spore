// STORY_INDEX=off|shadow (slice 4 of docs/system-review-2026-12-17; "on" is reserved for slice 5 and runs as shadow; needs
// READ_ALL shadow or on). Stories grown launch by launch, in code only (no model, no network read, nothing shown), kept
// in tables of their own (sx_stories, sx_members, sx_keys, sx_joins, sx_outcomes; lib/db.mjs ensureStoryIndex). The older
// `stories` / `story_members` / `story_joins` tables feed live Trending ids and SUBJECT_JOIN and are never written here.
//
// HARD links join alone (sx_joins.rule, in this priority):
//  1. post: the launch links the same X post as a story's coin (key p:<post id>; an id in X's snowflake range, 18+ digits,
//     or a post we hold as read: a placeholder like "1" or "123" is no key).
//  2. quote: the launch's post quotes a story's post (lib/xposts.mjs linkOf), or a story's post quotes the launch's post
//     (post_links.to_post_id, index post_links_to).
//  3. url: the same article address (key u:<url>, lib/xposts.mjs urlLabelOf), from the post's link (via "post") or the
//     coin's own website field (via "site"). Only an address with a path beyond "/" that is no account, group or index
//     page counts (articleLabel: a home page like pump.fun/, x.com/<handle>, t.me/<group>, linktr.ee/<name>,
//     youtube.com/@x, pump.fun/profile/..., dexscreener.com/solana would glue unrelated launches); X Articles count.
//  4. mint: the post text or description holds a mint that is a story's member (sx_members is that look-up: no m: keys
//     are written beside it).
//  5. ticker: the POST text (not the coin's own description) names "$TICKER" (not its own, starting with a letter) and
//     exactly ONE story active in the last STORY_INDEX_RECENT_H has a coin of that ticker (keys t:<FOLDED TICKER>:<story
//     id>, one bounded query of the live stories), AND every launch of that ticker seen in RECENT_H and every coin of it
//     traded in 24 h (`tickerTraded`, lib/same-ticker.mjs) is a member of that story. Anything else: no join, a candidate
//     "ticker_ambiguous" (why: stories / launches / traded).
// Ticker and mint joins (the weak hard rules) register no p: / u: / t: keys into the story: a wrong one cannot pull a
// whole post's coins in after it. Every join row stores via_join (the row whose key or member it matched) and the
// matched launch; undo follows via_join (a cascade). Keys a member learns later are written as a 'key' row.
// Times are the launch's own (L.at), not when its words were read: the processing time is evidence.decided_at.
// No hard link and a post or a url: the launch starts a story. Neither: only its outcome row.
// A launch that hard-links two stories joins the stronger rule's story and logs a `bridge` row for the other: stories
// are never merged here, except that a ONE-coin story (its starter alone) folds into the story its starter links to
// once a later fact (the post text, its link) shows one.
// WORD links are logged only (kind 'candidate', never joined): signs word (a name or description stem of 5+ letters
// held by 3 or fewer stories seen since boot), deployer (same creator as a member), ticker_ambiguous; `signs` how many
// independent signs agree, `would_join` 2+ of them and the story active within RECENT_H. Burst (the story had a join in
// the last 10 min) is kept in the evidence only: it is recency, not a sign.
// Every join keeps its evidence (JSON: ids, urls, mints, tickers, words, the other story, the keys it registered) and
// can be undone (undoJoins, scripts/story-undo.mjs); recomputeMembers rebuilds membership from the live join rows.
//
// Outcomes, for every launch (the trend gate's dropped SOL launches too): 'watching' at launch, 'never' / 'dropped' when
// the gate's watch ends (its counts), 'tracked' when it joins the tree; tracked launches get market cap and holders at
// +1 h, +6 h and +24 h (the 1 s tick, 200 at most a slice; after a restart the checks still due come back from the table).
//
// The event loop: the word / post / link triggers only queue (bounded pending sets, drops counted); one deferred drain
// works them CHUNK at a time in setImmediate turns, never inside the caller's slice (READ_ALL, HeaderNow, XPosts);
// (STORY_LOGO, lib/story-logo.mjs: logo links logo_url / logo_hash after the five rules above, weak like mint and ticker:
// no keys registered, never a fold; a logo match whose anchor holds no story starts one with the anchor ('logo_start').
// off: nothing built. shadow: 'candidate' rows (would_join 1 when on would join), nothing moves. on: joins and bridges;
// a launch that would start a story while its logo hash is pending waits STORY_LOGO_WAIT_S for it first.)
// writes are buffered and flushed every 1 s (FLUSH_MAX rows a transaction); trimming every 15 s, one table a tick (a
// table is counted on its own tick first); every slice timed (longestSliceMs, slicesOver50). Memory: bounded maps only.
import { performance } from "node:perf_hooks";
import { textStemsOf } from "./narr-recall.mjs";
import { urlLabelOf } from "./xposts.mjs";
import { units } from "./pricing.mjs";
import { SX_TABLES } from "./db.mjs";
import { LogoLinks, LOGO_RULES } from "./story-logo.mjs";
import { borrowedVerdict, hostOf } from "./borrowed-post.mjs";
// BORROWED_POST=on|off (default on; lib/borrowed-post.mjs): in #touch, before the first hard link is taken, a "post" link of a
// coin with no shared word and an own separate site is held (a 'candidate' row, evidence.reason "borrowed_post", once per
// coin and story; health storyIndex.borrowedPost). The coin then falls to its next link (a logo join counts as
// borrowedThenLogo) or starts its own story. Its post being fetched now (xposts state "wait") while it has an own separate
// site: the post link is skipped for now (borrowedUnread) and judged again when the text is stored (the one-coin fold path).
// A post not queued ("idle": the day's X budget spent, reading paused) is unknown and joins as before (borrowedIdle). A
// hold row already in sx_joins (a restart, the launch cache) is not written again. Past joins are not
// touched (scripts/story-borrowed.mjs lists and, with --apply, undoes them). off: no guard at all.
// STORY_CARDS (lib/story-cards.mjs) reads the index through storyOf / membersOfStory / postTextOf: synchronous, memory
// first (buffered writes laid over the table), bounded (MEMBERS_MAX a story, cached until a member of it changes).

export const STORY_INDEX_MODES = Object.freeze(["off", "shadow", "on"]);
export const RULES = Object.freeze(["post", "quote", "url", "mint", "ticker"]);
export const SIGNS = Object.freeze(["word", "deployer", "ticker_ambiguous"]);
/** The rules whose keys a join registers (ticker and mint joins register none). */
export const STRONG = Object.freeze(new Set(["start", "post", "quote", "url"]));
/** Mints worked out in one slice; the rest of one event's mints continue in setImmediate chunks of this many. */
export const CHUNK = 8;
export const KEY_LRU = 50_000, MINT_LRU = 50_000, STORY_LRU = 20_000, LAUNCH_LRU = 50_000, CREATOR_MAX = 20_000, STEM_MAX = 20_000;
export const FLUSH_MS = 1_000, FLUSH_MAX = 500, TRIM_MS = 15_000, TRIM_CHUNK = 500;
/** Buffered writes past this many (the database failing for minutes): the oldest are dropped and counted. */
export const BUFFER_MAX = 50_000;
/** STORY_LOGO's one-time seed waits while more writes than this are buffered (live work never waits). */
export const SEED_BUSY_OPS = 2_000;
export const BURST_MS = 10 * 60_000, CANDIDATES_MAX = 3, STEM_LEN = 5, STEM_STORIES_MAX = 3, STEMS_MAX = 24;
/** The outcome checks: hours after launch, the `checked` bit, and how late a check may still run (else it is marked done, values null). */
export const CHECKS = Object.freeze([{ h: 1, bit: 1, op: "outCheck1", lateMs: 30 * 60_000 }, { h: 6, bit: 2, op: "outCheck6", lateMs: 3_600_000 }, { h: 24, bit: 4, op: "outCheck24", lateMs: 2 * 3_600_000 }]);
export const DUE_PER_TICK = 200, DUE_MAX = 20_000, DUE_PAGE = 200;
/** Pending work caps (the drain is behind): past these, new mints / posts are dropped and counted. */
export const PEND_MINTS = 5_000, PEND_POSTS = 1_000, POSTS_PER_SLICE = 2;
/** Recent launches kept per ticker (and tickers kept), for the ticker rule's "no other launch of it" check. */
export const SYM_PER = 8, SYM_MAX = 50_000, TRADED_MAX = 20, TICKER_LIVE_LIMIT = 4;
/** How far past RECENT_H the live-story query looks (a story's last_at may wait one flush in memory). */
const LIVE_MARGIN_MS = 10 * 60_000;
/** Tickers that name a currency, not a story ($SOL in a post is a price, not a link). */
const TICKER_SKIP = new Set(["SOL", "WSOL", "USD", "USDC", "USDT", "BTC", "ETH"]);
const B58 = "1-9A-HJ-NP-Za-km-z";
const MINT_RE = new RegExp(`(?<![${B58}])[${B58}]{32,44}(?![${B58}])`, "g");
// a ticker starts with a letter ($1M, $100K, $10B are amounts)
const TICKER_RE = /(?<![\p{L}\p{N}_$])\$(\p{L}[\p{L}\p{N}_]{1,15})(?![\p{L}\p{N}_])/gu;
const X_HOST_RE = /^(?:(?:mobile|m)\.)?(?:x|twitter)\.com$|^t\.co$/;
const X_ARTICLE_RE = /^\/(?:i|[A-Za-z0-9_]{1,15})\/articles?\/\d+$/;
const isId = (x) => typeof x === "string" && /^\d{1,20}$/.test(x);
/** An id in X's snowflake range (from 2011 on): 18 to 20 digits. */
const isSnowflake = (x) => typeof x === "string" && /^\d{18,20}$/.test(x);
// account, group and index pages: one operator reuses them across unrelated coins (articleLabel)
const LINK_HOSTS = new Set(["linktr.ee", "beacons.ai", "bio.link", "solo.to", "discord.gg", "lnk.bio", "taplink.cc", "allmylinks.com"]);
const ONE_SEG_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog", "instagram.com", "github.com", "facebook.com", "fb.com", "threads.net", "twitch.tv", "kick.com",
  "tiktok.com", "youtube.com", "reddit.com", "truthsocial.com", "pump.fun", "dexscreener.com", "birdeye.so", "gmgn.ai", "dextools.io", "medium.com", "substack.com",
  "warpcast.com", "bsky.app", "discord.com", "patreon.com", "linkedin.com", "snapchat.com", "pinterest.com", "rumble.com", "kick.co", "soundcloud.com", "spotify.com", "open.spotify.com"]);
const ACCOUNT_PREFIX = { "youtube.com": /^(?:channel|c|user)$/, "reddit.com": /^(?:r|u|user)$/, "pump.fun": /^(?:profile|board)$/, "discord.com": /^(?:invite|channels)$/,
  "linkedin.com": /^(?:in|company)$/, "bsky.app": /^profile$/, "open.spotify.com": /^(?:artist|user|show)$/ };
const AT_TABS = /^(?:videos|shorts|streams|featured|about|posts|community|playlists|live|reels|tagged|likes|media)$/i;
const KEYS_PER_TEXT = 5;
/** membersOfStory: members read a story at most, and stories whose list is kept. */
export const MEMBERS_MAX = 12, MEMBERS_LRU = 5_000;

/** A ticker folded for its t: key (upper case, letters and digits), or null (too short, no letter, a currency). */
export function foldTicker(s) {
  if (typeof s !== "string") return null;
  const t = s.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
  if ([...t].length < 2 || [...t].length > 12 || !/\p{L}/u.test(t) || TICKER_SKIP.has(t)) return null;
  return t;
}
/** The "$TICKER"s a text names (folded, at most 5; a ticker starts with a letter). */
export function tickersIn(text) {
  const out = new Set();
  if (typeof text !== "string") return [];
  for (const m of text.matchAll(TICKER_RE)) { const t = foldTicker(m[1]); if (t) out.add(t); if (out.size >= KEYS_PER_TEXT) break; }
  return [...out];
}
/** The base58 strings of mint length a text holds (at most 5). */
export function mintsIn(text) {
  const out = new Set();
  if (typeof text !== "string") return [];
  for (const m of text.matchAll(MINT_RE)) { out.add(m[0]); if (out.size >= KEYS_PER_TEXT) break; }
  return [...out];
}
/**
 * An address label (lib/xposts.mjs urlLabelOf) that may mean "same article", else null: a path beyond "/" (a query alone
 * does not count) that is no account, group or index page. On X only an Article counts (x.com/i/article/<id>); a link
 * page (linktr.ee/...), "@name" alone or with a tab, one path segment on a social / launchpad / aggregator host
 * (t.me/<group>, instagram.com/<name>, pump.fun/board, dexscreener.com/solana), or an account prefix (youtube.com/channel/x,
 * reddit.com/r/x, pump.fun/profile/x) is an account: one operator reuses it across unrelated coins.
 */
export function articleLabel(l) {
  if (typeof l !== "string" || !l) return null;
  const i = l.indexOf("/");
  if (i <= 0) return null;
  const host = l.slice(0, i), path = l.slice(i).split("?")[0];
  if (path === "/" || path === "") return null;
  if (X_HOST_RE.test(host)) return X_ARTICLE_RE.test(path) ? l : null;
  const segs = path.split("/").filter(Boolean);
  if (!segs.length) return null;
  const base = host.replace(/^(?:m|mobile)\./, "");
  if (LINK_HOSTS.has(base)) return null;
  if (segs[0].startsWith("@") && (segs.length === 1 || (segs.length === 2 && AT_TABS.test(segs[1])))) return null;
  if (ONE_SEG_HOSTS.has(base) && segs.length === 1) return null;
  const pre = ACCOUNT_PREFIX[base];
  if (pre && pre.test(segs[0]) && (segs.length <= 2 || base === "pump.fun")) return null;
  return l;
}

class Lru {
  constructor(max) { this.max = max; this.m = new Map(); }
  get(k) { if (!this.m.has(k)) return undefined; const v = this.m.get(k); this.m.delete(k); this.m.set(k, v); return v; }
  set(k, v) { this.m.delete(k); this.m.set(k, v); while (this.m.size > this.max) this.m.delete(this.m.keys().next().value); }
  delete(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
  get size() { return this.m.size; }
}
/** A bounded map of key → Set (the oldest key out first; at most `per` values a key). */
class Index {
  constructor(max, per) { this.max = max; this.per = per; this.m = new Map(); }
  add(k, v) {
    if (k == null || v == null) return;
    let s = this.m.get(k);
    if (s) this.m.delete(k); else s = new Set();
    if (s.size < this.per || s.has(v)) s.add(v);
    this.m.set(k, s);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value);
  }
  get(k) { return this.m.get(k) ?? null; }
  get size() { return this.m.size; }
}
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Market cap (USD) of a tracked coin from the model, or null. */
export function mcapOf(model, mint) {
  try {
    const c = model?.coins?.get?.(mint);
    if (!c?.tokenTotalSupply) return null;
    const p = model.priceOf(mint)?.priceUsd;
    if (!(p > 0)) return null;
    const v = p * units(c.tokenTotalSupply, model.decimalsOf(mint));
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  } catch { return null; }
}

export class StoryIndex {
  /**
   * `db`: lib/db.mjs Db (ensureStoryIndex, coinFileByPost); `fileOf(mint)`: READ_ALL's coin_file row; `posts`:
   * lib/xposts.mjs XPosts (look, linkOf; stored things only) or null; `model`: market caps; `holders`: lib/holder-book.mjs
   * HolderBook or null (or a function giving it); `tickerTraded(ticker)`: the mints of that folded ticker traded in 24 h
   * (lib/same-ticker.mjs tradedOf), or null when not known; `cfg`: config storyIndex. `defer`: setImmediate (tests swap it).
   */
  constructor({ db, fileOf = () => null, posts = null, model = null, holders = null, tickerTraded = null, thumbOf = null, cfg = {}, now = Date.now, log = console, defer = setImmediate } = {}) {
    db.ensureStoryIndex(); // the tables exist only once this is built (STORY_INDEX=off creates nothing)
    this.db = db; this.fileOf = fileOf; this.posts = posts; this.model = model; this.holders = holders; this.tickerTraded = tickerTraded; this.now = now; this.log = log; this.defer = defer;
    this.mode = "shadow"; // "on" is slice 5's: it runs as shadow
    this.keepDays = cfg.keepDays ?? 7; this.maxRows = cfg.maxRows ?? 500_000;
    this.recentMs = (cfg.recentH ?? 6) * 3_600_000; this.chapterMs = (cfg.chapterH ?? 6) * 3_600_000;
    this.keyLru = new Lru(KEY_LRU); this.mintLru = new Lru(MINT_LRU); this.storyLru = new Lru(STORY_LRU); this.launches = new Lru(LAUNCH_LRU);
    this.creators = new Index(CREATOR_MAX, 5); this.stems = new Index(STEM_MAX, STEM_STORIES_MAX + 1);
    this.syms = new Lru(SYM_MAX); // folded ticker -> { list: [{ mint, at }] newest last (SYM_PER), over: launch time of the last one pushed out }
    // writes not flushed yet: read through these first (the LRUs may let them go)
    this.dirty = new Map(); // story id -> story
    this.pMembers = new Map(); this.pKeys = new Map(); // mint / key -> { row (null: deleted), seq }
    this.ops = []; this.seq = 0;
    this.pendMints = new Set(); this.pendPosts = new Set(); this.draining = false;
    this.due = CHECKS.map(() => []); // per check: { mint, due } sorted by due
    this.nextId = null; this.nextJoin = null; this.rows = Object.fromEntries(Object.keys(SX_TABLES).map((t) => [t, null])); this.trimAt = 0;
    this.timers = []; this.stopped = false;
    this.c = { seen: 0, touched: 0, noFile: 0, starts: 0, joins: Object.fromEntries(RULES.map((r) => [r, 0])), bridges: 0, folds: 0, chapters: 0, keyRows: 0,
      cand: { 1: 0, 2: 0, "3+": 0 }, wouldJoin: 0, inStory: 0, joinedExisting: 0, tickerAmbiguous: { stories: 0, launches: 0, traded: 0 },
      out: { watching: 0, never: 0, dropped: 0, tracked: 0, checks: 0, late: 0 }, trimmed: 0, dropped: 0, pendDropped: 0, errors: 0, chunks: 0 };
    this.longestSliceMs = 0; this.slicesOver50 = 0;
    // BORROWED_POST (default on): the guard in #touch; STORY_CARDS reads: members per story (cached), when a member was decided
    this.borrowed = cfg.borrowedPost !== "off";
    this.c.borrowed = { held: 0, unread: 0, unknown: 0, idle: 0, thenLogo: 0 };
    this.storyMembers = new Lru(MEMBERS_LRU); this.decided = new Lru(LAUNCH_LRU);
    // STORY_LOGO (cfg.logo.mode shadow | on; `thumbOf(url)`: the 64 px logo PNG on disk or null): off builds nothing
    this.logo = cfg.logo?.mode === "shadow" || cfg.logo?.mode === "on"
      ? new LogoLinks({ cfg: cfg.logo, thumbOf, db, write: (name, params) => this.#op(name, params), onHashed: (mints) => this.#logoHashed(mints), busy: () => this.ops.length > SEED_BUSY_OPS, now, defer, log })
      : null;
    this.pendLogo = new Set(); this.logoWait = new Map(); // launches to decide again by logo; on: launches waiting for their hash (deadline)
    if (this.logo) for (const r of LOGO_RULES) this.c.joins[r] = 0;
  }
  start() {
    this.#ids();
    const t1 = setInterval(() => this.tick(), FLUSH_MS); t1.unref?.();
    const t2 = setInterval(() => this.trimTick(), TRIM_MS); t2.unref?.();
    this.timers.push(t1, t2);
    this.#loadDue(this.now() - 27 * 3_600_000, null); // the 24 h check and its late window, and an hour more
    this.logo?.start();
    return this;
  }
  /** The next story and join ids (max(id) read once: primary-key reads). */
  #ids() {
    if (this.nextId != null && this.nextJoin != null) return;
    try { this.nextId ??= this.db.sxStoryMax(); this.nextJoin ??= this.db.sxJoinMax(); } catch (e) { this.c.errors++; this.log.warn?.(`story index: start: ${e.message}`); this.nextId ??= 0; this.nextJoin ??= 0; }
  }
  stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.pendMints.clear(); this.pendPosts.clear();
    if (this.logo) { this.logo.stop(); this.pendLogo.clear(); this.logoWait.clear(); }
    try { for (let i = 0; (this.ops.length || this.dirty.size) && i < 10_000; i++) if (!this.flush()) break; } catch { /* the last second only */ }
  }

  #slice(fn) {
    const t0 = performance.now();
    try { return fn(); } catch (e) { this.c.errors++; this.log.warn?.(`story index: ${String(e?.message ?? e).slice(0, 160)}`); return null; } finally {
      const ms = performance.now() - t0;
      if (ms > this.longestSliceMs) this.longestSliceMs = ms;
      if (ms > 50) this.slicesOver50++;
    }
  }
  /** Queues work (never runs it in the caller's slice): one deferred drain at a time. */
  #queue(mints, posts) {
    if (this.stopped) return;
    for (const m of mints) { if (typeof m !== "string" || this.pendMints.has(m)) continue; if (this.pendMints.size >= PEND_MINTS) { this.c.pendDropped++; continue; } this.pendMints.add(m); }
    for (const p of posts) { if (this.pendPosts.has(p)) continue; if (this.pendPosts.size >= PEND_POSTS) { this.c.pendDropped++; continue; } this.pendPosts.add(p); }
    this.#schedule();
  }
  #schedule() {
    if (this.draining || this.stopped || (!this.pendMints.size && !this.pendPosts.size && !this.pendLogo.size)) return;
    this.draining = true;
    this.defer(() => this.#drain());
  }
  /** One slice: up to POSTS_PER_SLICE posts made into their launches, then CHUNK launches worked out; again later if more. */
  #drain() {
    this.draining = false;
    if (this.stopped) return;
    this.#slice(() => {
      let n = 0;
      for (const id of this.pendPosts) {
        if (n++ >= POSTS_PER_SLICE) break;
        this.pendPosts.delete(id);
        for (const m of this.#mintsOfPost(id)) { if (this.pendMints.has(m)) continue; if (this.pendMints.size >= PEND_MINTS) { this.c.pendDropped++; continue; } this.pendMints.add(m); }
      }
      let k = 0;
      for (const m of this.pendMints) { if (k++ >= CHUNK) break; this.pendMints.delete(m); this.#touch(m); }
      for (const m of this.pendLogo) { if (k++ >= CHUNK) break; this.pendLogo.delete(m); this.#logoDecide(m); }
    });
    if (this.pendMints.size || this.pendPosts.size || this.pendLogo.size) { this.c.chunks++; this.#schedule(); }
  }

  // ---------------------------------------------------------------- triggers
  /** lib/indexer.mjs onCreate: a launch was seen (kind "sol" | "pair"): its outcome row ('watching'), its creator and ticker kept. */
  launched(e, kind) {
    this.#slice(() => {
      const mint = e?.mint;
      if (this.stopped || typeof mint !== "string" || this.launches.get(mint)) return;
      const at = Number.isFinite(Number(e.timestamp)) && Number(e.timestamp) > 0 ? Number(e.timestamp) * 1000 : this.now();
      this.launches.set(mint, { creator: typeof e.creator === "string" ? e.creator : null, at, kind, tracked: false, logged: new Map(), candRows: 0 });
      this.#symSeen(foldTicker(e.symbol ?? null), mint, at);
      this.c.seen++; this.c.out.watching++;
      this.#op("outWatch", { mint, seen_at: at }, "sx_outcomes");
    });
  }
  /** READ_ALL onWords: a launch's words were read (its coin_file row). Queued: nothing runs in READ_ALL's slice. */
  onWords(row) { if (typeof row?.mint === "string") this.#queue([row.mint], []); }
  /** XPosts addStored: post `id` was stored (its text may name tickers and mints): the launches that link it (queued). */
  postStored(id) { if (isId(id)) this.#queue([], [id]); }
  /** XPosts addLinked: starting post `postId`'s link was read (`kind`; `toId` the quoted post; `url` an address label). */
  linked(postId, kind, toId, url) { if (isId(postId) && kind !== "picture") this.#queue([], [postId]); }
  /** lib/meta.mjs ImageCache: a `w` px thumbnail of `url` was made (STORY_LOGO hashes the 64 px one). */
  onThumb(url, w) { this.logo?.onThumb(url, w); }
  /** A launch worked out by hand (tests): queued like the others. */
  touch(mint) { this.#queue([mint], []); }
  #mintsOfPost(id) { try { return (this.db.coinFileByPost?.(id) ?? []).map((r) => r.mint); } catch { return []; } }
  /** A launch of ticker `t` seen (its launch time `at`): kept per ticker, newest last, SYM_PER of them. */
  #symSeen(t, mint, at) {
    if (!t) return;
    let x = this.syms.get(t);
    if (!x) x = { list: [], over: -Infinity };
    if (!x.list.some((e) => e.mint === mint)) {
      x.list.push({ mint, at });
      x.list.sort((a, b) => a.at - b.at);
      while (x.list.length > SYM_PER) { const o = x.list.shift(); if (o.at > x.over) x.over = o.at; }
    }
    this.syms.set(t, x);
  }

  /** lib/trend-gate.mjs onExpire: the gate's watch of a launch ended ('dropped': pushed out; 'never': its window passed). */
  swept(c, why) {
    this.#slice(() => {
      const mint = c?.mint;
      if (this.stopped || typeof mint !== "string") return;
      const L = this.launches.get(mint);
      const bar = why === "dropped" ? "dropped" : "never";
      if (!L?.tracked) this.c.out[bar]++;
      const at = L?.at ?? (Number.isFinite(c.t) ? c.t * 1000 : this.now());
      this.#op("outSwept", { mint, seen_at: at, bar, counted: c.counted ?? null, inflow_sol: Number.isFinite(c.inflow) ? Math.round(c.inflow * 1000) / 1000 : null, trades: c.nTrades ?? null, buys: c.nBuys ?? null, swept_at: this.now() }, "sx_outcomes");
    });
  }
  /**
   * lib/indexer.mjs #insertCreate / #promote: a launch joined the tree: 'tracked', its 1 / 6 / 24 h checks due. A launch
   * the launch cache let go is found by its outcome row (a primary-key read); a coin with no row (older than the index)
   * gets none.
   */
  tracked(mint) {
    this.#slice(() => {
      if (this.stopped || typeof mint !== "string") return;
      let L = this.launches.get(mint);
      if (!L) {
        const r = this.db.sxOutcome(mint);
        if (!r || r.bar === "tracked") return;
        L = { creator: null, at: Number(r.seen_at), kind: null, tracked: false, logged: new Map(), candRows: 0, old: true };
        this.launches.set(mint, L);
      }
      if (L.tracked) return;
      L.tracked = true; this.c.out.tracked++;
      this.#op("outTracked", { mint, seen_at: L.at }, "sx_outcomes");
      CHECKS.forEach((k, i) => this.#dueAdd(i, { mint, due: L.at + k.h * 3_600_000 }));
    });
  }

  // ---------------------------------------------------------------- reads (buffered writes first)
  #story(id) {
    if (id == null) return null;
    let s = this.dirty.get(id) ?? this.storyLru.get(id);
    if (s === undefined) { const r = this.db.sxStory(id); s = r ? { ...r } : null; this.storyLru.set(id, s); }
    return s;
  }
  /** The story `id` stands for now (a folded one-coin story's: the story it folded into). */
  #resolve(id) {
    let s = this.#story(id);
    for (let i = 0; s && s.merged_into != null && i < 8; i++) s = this.#story(s.merged_into);
    return s;
  }
  /** The key's row ({ story_id, join_id, mint }) or null. */
  #keyRow(key) {
    const p = this.pKeys.get(key);
    if (p) return p.row ?? null;
    let v = this.keyLru.get(key);
    if (v === undefined) { const r = this.db.sxKey(key); v = r ? { story_id: r.story_id, join_id: r.join_id ?? null, mint: r.mint ?? null } : null; this.keyLru.set(key, v); }
    return v;
  }
  #keyStory(key) { return this.#keyRow(key)?.story_id ?? null; }
  #memberOf(mint) {
    const p = this.pMembers.get(mint);
    if (p) return p.row;
    let v = this.mintLru.get(mint);
    if (v === undefined) { v = this.db.sxMember(mint) ?? null; this.mintLru.set(mint, v); }
    return v;
  }
  /**
   * STORY_CARDS: the story `mint` stands in now (`{ id, rule, at (its launch, ms), members, decidedAt (ms, null when not
   * decided since start) }`), or null. Synchronous: buffered writes, then the LRU, then one primary-key read.
   */
  storyOf(mint) {
    if (typeof mint !== "string") return null;
    try {
      const m = this.#memberOf(mint);
      if (!m) return null;
      const s = this.#resolve(m.story_id);
      if (!s || !(s.members > 0)) return null;
      return { id: s.id, rule: m.rule, at: Number(m.at), members: s.members, decidedAt: this.decided.get(mint) ?? null };
    } catch (e) { this.c.errors++; this.log.warn?.(`story index: storyOf: ${String(e?.message ?? e).slice(0, 160)}`); return null; }
  }
  /**
   * STORY_CARDS: the first `n` (at most MEMBERS_MAX) members of story `id`, oldest first (`[{ mint, rule, at }]`): one
   * indexed read (sx_members_story) with the members not flushed yet laid over it, kept until a member of the story changes
   * (#setMember), the caches are forgotten (undo) or members are trimmed.
   */
  membersOfStory(id, n = MEMBERS_MAX) {
    n = Math.max(1, Math.min(MEMBERS_MAX, n | 0));
    if (id == null) return [];
    const hit = this.storyMembers.get(id);
    if (hit) return hit.slice(0, n);
    let list = [];
    try {
      const by = new Map();
      for (const r of this.db.sxMembersOfStory?.(id, MEMBERS_MAX + 8) ?? []) by.set(r.mint, { mint: r.mint, rule: r.rule, at: Number(r.at) });
      for (const [mint, p] of this.pMembers) { if (p.row && p.row.story_id === id) by.set(mint, { mint, rule: p.row.rule, at: Number(p.row.at) }); else by.delete(mint); }
      list = [...by.values()].sort((a, b) => a.at - b.at || (a.mint < b.mint ? -1 : 1)).slice(0, MEMBERS_MAX);
    } catch (e) { this.c.errors++; this.log.warn?.(`story index: members: ${String(e?.message ?? e).slice(0, 160)}`); return []; }
    this.storyMembers.set(id, list);
    return list.slice(0, n);
  }
  /** STORY_CARDS: the stored text of the post `mint` links (memory first; never a request), or null. */
  postTextOf(mint) {
    try {
      const row = this.fileOf?.(mint) ?? null, id = isId(row?.post_id) ? row.post_id : null;
      if (!id || !this.posts) return null;
      const p = this.posts.look(id);
      return p?.state === "ok" && typeof p.text === "string" && p.text.trim() ? { postId: id, text: p.text } : null;
    } catch { return null; }
  }
  /**
   * The live stories (members, active since now - RECENT_H) with a coin of ticker `t`, other than `ownId`: one bounded
   * query (TICKER_LIVE_LIMIT ids, a short margin for last_at still in memory), the keys not flushed yet laid over it, each
   * id checked against memory. `full`: the query hit its limit (there may be more: never one).
   */
  #tickerLive(t, now, ownId) {
    const since = now - this.recentMs, prefix = `t:${t}:`;
    const ids = this.db.sxTickerLive(t, since - LIVE_MARGIN_MS, TICKER_LIVE_LIMIT);
    const full = ids.length >= TICKER_LIVE_LIMIT;
    const set = new Set(ids);
    for (const [key, p] of this.pKeys) if (key.startsWith(prefix)) { const id = Number(key.slice(prefix.length)); if (p.row) set.add(id); else set.delete(id); }
    const live = new Map();
    for (const id of set) { const s = this.#resolve(id); if (s && s.id !== ownId && s.members > 0 && s.last_at >= since) live.set(s.id, s); }
    return { live, full };
  }
  /**
   * Whether every other launch of ticker `t` in RECENT_H, and every coin of it traded in 24 h, is a member of story
   * `sid`: null when so, else why not ('launches' | 'traded').
   */
  #tickerOthers(t, sid, mint, now) {
    const x = this.syms.get(t), since = now - this.recentMs;
    if (x) {
      if (x.over >= since) return "launches";
      for (const e of x.list) { if (e.mint === mint || e.at < since) continue; const m = this.#memberOf(e.mint); if (!m || this.#resolve(m.story_id)?.id !== sid) return "launches"; }
    }
    let traded = null;
    try { traded = this.tickerTraded?.(t) ?? null; } catch { traded = null; }
    if (Array.isArray(traded)) {
      if (traded.length > TRADED_MAX) return "traded";
      for (const m of traded) { if (m === mint) continue; const mem = this.#memberOf(m); if (!mem || this.#resolve(mem.story_id)?.id !== sid) return "traded"; }
    }
    return null;
  }

  // ---------------------------------------------------------------- writes (buffered)
  #op(name, params, table = null, pend = null) {
    const seq = ++this.seq;
    if (pend) pend.map.set(pend.key, { row: pend.row, seq });
    this.ops.push([name, params, table, pend ? pend.map : null, pend ? pend.key : null, seq]);
    if (this.ops.length > BUFFER_MAX) { const [, , , map, key, s] = this.ops.shift(); this.c.dropped++; if (map && map.get(key)?.seq === s) map.delete(key); }
  }
  #setMember(mint, row) {
    const had = this.#memberOf(mint);
    // STORY_CARDS: every member write goes through here (joins, starts, logo starts): the lists of both stories go
    if (had) this.storyMembers.delete(had.story_id);
    if (row) { this.storyMembers.delete(row.story_id); this.decided.set(mint, this.now()); }
    this.mintLru.set(mint, row);
    if (row) this.#op("memberPut", row, had ? null : "sx_members", { map: this.pMembers, key: mint, row });
    else this.#op("memberDel", mint, null, { map: this.pMembers, key: mint, row: null });
  }
  /** Registers `keys` for story `sid` (by join row `joinId` of launch `mint`) when no story holds them yet; returns those registered. */
  #register(keys, sid, at, joinId, mint) {
    const out = [];
    for (const key of keys) {
      if (!key || this.#keyRow(key) != null) continue;
      const row = { key, story_id: sid, at, join_id: joinId, mint };
      this.keyLru.set(key, { story_id: sid, join_id: joinId, mint });
      this.#op("keyPut", row, "sx_keys", { map: this.pKeys, key, row });
      out.push(key);
    }
    return out;
  }
  #unregister(key, sid) {
    if (this.#keyStory(key) !== sid) return false;
    this.keyLru.set(key, null);
    this.#op("keyDel", [key, sid], null, { map: this.pKeys, key, row: null });
    return true;
  }
  #save(s) { this.dirty.set(s.id, s); this.storyLru.set(s.id, s); }
  #jid() { this.#ids(); return ++this.nextJoin; }
  #joinRow(row) {
    const id = row.id ?? this.#jid();
    this.#op("joinPut", { chapter: 0, signs: null, would_join: null, via_join: null, ...row, id, evidence: JSON.stringify(row.evidence ?? {}) }, "sx_joins");
    return id;
  }

  // ---------------------------------------------------------------- one launch
  #facts(mint, row) {
    let postId = isId(row.post_id) ? row.post_id : null;
    let text = null, link = null, postRead = false;
    if (postId && this.posts) {
      let p = null;
      try { p = this.posts.look(postId); } catch { p = null; }
      if (p?.state === "ok" && typeof p.text === "string") {
        text = p.text; postRead = true;
        try { link = this.posts.linkOf?.(postId) ?? null; } catch { link = null; }
      }
    }
    // a placeholder id ("1", "123") is no key unless the post was read
    if (postId && !isSnowflake(postId) && !postRead) postId = null;
    const urls = [];
    if (link?.state === "ok" && (link.kind === "article" || link.kind === "website")) { const u = articleLabel(link.url ?? null); if (u) urls.push({ url: u, via: "post" }); }
    const site = typeof row.website === "string" ? articleLabel(urlLabelOf(row.website)) : null;
    if (site && !urls.some((u) => u.url === site)) urls.push({ url: site, via: "site" });
    let quotedId = link?.state === "ok" && link.kind === "post" && isId(link.toId) && link.toId !== postId ? link.toId : null;
    if (quotedId && !isSnowflake(quotedId)) { let q = null; try { q = this.posts?.look(quotedId); } catch { q = null; } if (q?.state !== "ok") quotedId = null; }
    let quotedBy = [];
    if (postId) { try { quotedBy = this.db.sxLinksTo(postId).filter((x) => x !== postId); } catch { quotedBy = []; } }
    const words = [text, row.description].filter((x) => typeof x === "string" && x).join("\n");
    const L = this.launches.get(mint);
    const sym = foldTicker(row.symbol ?? null);
    const stems = [];
    for (const s of textStemsOf([row.name, row.description].filter(Boolean).join(" "))) { if ([...s].length >= STEM_LEN) stems.push(s); if (stems.length >= STEMS_MAX) break; }
    // $TICKER from the post only: a coin's own description names big coins ("next $TRUMP") as often as its story
    return { postId, postText: text, quotedId, quotedBy, urls, mints: mintsIn(words).filter((m) => m !== mint), tickers: tickersIn(text).filter((t) => t !== sym), sym, stems, creator: L?.creator ?? null };
  }
  #keysOf(f, sid) {
    const k = [];
    if (f.postId) k.push(`p:${f.postId}`);
    for (const u of f.urls) k.push(`u:${u.url}`);
    if (f.sym) k.push(`t:${f.sym}:${sid}`);
    return k;
  }
  /** The hosts post `id` links: its read link (raw address and host; lib/xposts.mjs linkOf), the addresses in its text come in borrowedVerdict. */
  #postHosts(id) {
    const out = new Set();
    if (!id || !this.posts) return out;
    let l = null;
    try { l = this.posts.linkOf?.(id) ?? null; } catch { l = null; }
    if (l?.state === "ok") { const h = hostOf(l.url ?? null); if (h) out.add(h); if (typeof l.host === "string" && l.host) out.add(l.host.toLowerCase().replace(/^www\./, "")); }
    return out;
  }
  /**
   * BORROWED_POST (lib/borrowed-post.mjs): the "post" entries of `M` a coin borrowed are taken out. A hold writes one
   * 'candidate' row per coin and story (L.logged), counted once; an unread post with an own separate site is skipped for
   * now (counted once per coin and story); a verdict that cannot be made is counted as unknown (once) and joins as before.
   */
  #borrowGuard(mint, row, f, L, M, now) {
    for (let i = M.length - 1; i >= 0; i--) {
      const m = M[i];
      if (m.rule !== "post") continue;
      const km = m.ev?.matchedMint ?? null;
      let key = null;
      try { key = km ? this.fileOf?.(km) ?? null : null; } catch { key = null; }
      // only a post being fetched now ("wait") is pending; "idle" (not queued: the day's X budget spent, reading paused) may
      // never be read, so it is judged now as unknown and joins as before (borrowedIdle), never left out for good
      let pending = false, st = null;
      if (f.postText == null && this.posts) { try { st = this.posts.state?.(f.postId) ?? null; } catch { st = null; } pending = st === "wait"; }
      const v = borrowedVerdict({ coin: row, key, postText: f.postText, postPending: pending, postHosts: this.#postHosts(f.postId) });
      if (v.verdict === "keep") continue;
      if (v.verdict === "unknown") {
        if (!L.logged.has(`bk${m.s.id}`)) { L.logged.set(`bk${m.s.id}`, 1); this.c.borrowed.unknown++; if (st === "idle") this.c.borrowed.idle++; }
        continue;
      }
      M.splice(i, 1);
      L.borrowed = true;
      if (v.verdict === "unread") { if (!L.logged.has(`bu${m.s.id}`)) { L.logged.set(`bu${m.s.id}`, 1); this.c.borrowed.unread++; } continue; }
      if (L.logged.has(`bh${m.s.id}`)) continue;
      L.logged.set(`bh${m.s.id}`, 1);
      // a hold row written before (the launch cache let the coin go, or a restart): not written or counted again
      let had = false;
      try { had = !!this.db?.sxHeldHas?.(mint, m.s.id); } catch { had = false; }
      if (had) continue;
      this.c.borrowed.held++;
      this.#joinRow({ story_id: m.s.id, mint, rule: "post", evidence: { reason: "borrowed_post", story: m.s.id, matchedMint: km, site: v.site, keySite: v.keySite ?? null, ids: m.ev?.ids ?? [], decided_at: now }, at: L.at, kind: "candidate", would_join: 0, via_join: m.via });
    }
  }
  #touch(mint) {
    const row = this.fileOf?.(mint) ?? null;
    if (!row) { this.c.noFile++; return; }
    this.c.touched++;
    this.#ids();
    const now = this.now();
    const f = this.#facts(mint, row);
    let L = this.launches.get(mint);
    if (!L) { L = { creator: null, at: Number.isFinite(row.seen_at) ? row.seen_at : now, kind: row.kind ?? null, tracked: false, logged: new Map(), candRows: 0, old: true }; this.launches.set(mint, L); }
    this.#symSeen(f.sym, mint, L.at);
    L.touched = true;
    if (this.logo && typeof row.image === "string" && row.image) {
      // a launch first met here (after a restart, or the launch cache let it go) has no wallet: the coins table's, read once
      if (!L.creator && !L.creatorRead) { L.creatorRead = true; try { L.creator = this.db.sxCreatorOf?.(mint) ?? null; } catch { L.creator = null; } }
      this.logo.see(mint, { at: L.at, creator: L.creator, ticker: row.symbol ?? null, url: row.image });
    }
    const own = this.#memberOf(mint);
    const ownStory = own ? this.#resolve(own.story_id) : null;
    const ownId = ownStory?.id ?? null;
    // the hard links, in rule order; `via`: the key (or member) row it matched, its join row and launch
    const M = [], ambiguous = [];
    const add = (rule, sid, ev, via = null) => {
      if (sid == null) return;
      const s = this.#resolve(sid);
      if (!s || s.id === ownId || s.members <= 0) return;
      M.push({ rule, s, ev: { ...ev, ...(via?.join_id != null ? { via_join: via.join_id } : {}), ...(via?.mint ? { matchedMint: via.mint } : {}) }, via: via?.join_id ?? null });
    };
    const keyAdd = (rule, key, ev) => { const k = this.#keyRow(key); if (k) add(rule, k.story_id, ev, k); };
    if (f.postId) keyAdd("post", `p:${f.postId}`, { ids: [f.postId] });
    if (f.quotedId) keyAdd("quote", `p:${f.quotedId}`, { ids: [f.postId, f.quotedId], dir: "quotes" });
    for (const q of f.quotedBy) keyAdd("quote", `p:${q}`, { ids: [q, f.postId], dir: "quoted_by" });
    for (const u of f.urls) {
      let k = this.#keyRow(`u:${u.url}`), ids;
      // a post that led to the same address before the u: key existed (or before the column did): its story
      if (!k) { for (const pid of this.#linksUrl(u.url)) { if (pid === f.postId) continue; const x = this.#keyRow(`p:${pid}`); if (x) { k = x; ids = [pid]; break; } } }
      if (k) add("url", k.story_id, { urls: [u.url], via: u.via, ...(ids ? { ids } : {}) }, k);
    }
    for (const m of f.mints) { const mem = this.#memberOf(m); if (mem) add("mint", mem.story_id, { mints: [m] }, { join_id: mem.join_id ?? null, mint: m }); }
    for (const t of f.tickers) {
      const { live, full } = this.#tickerLive(t, now, ownId);
      if (full || live.size > 1) { this.c.tickerAmbiguous.stories++; ambiguous.push({ t, why: "stories", stories: [...live.values()].slice(0, 5) }); continue; }
      if (live.size !== 1) continue;
      const s = [...live.values()][0];
      const why = this.#tickerOthers(t, s.id, mint, now);
      if (why) { this.c.tickerAmbiguous[why]++; ambiguous.push({ t, why, stories: [s] }); continue; }
      const k = this.#keyRow(`t:${t}:${s.id}`);
      add("ticker", s.id, { tickers: [t], liveStories: 1, launches: this.syms.get(t)?.list.length ?? 0 }, k);
    }
    // BORROWED_POST: before the first link is taken (a held coin may still join by logo below, or start its own story); only
    // where M decides something: a launch in no story, or a one-coin story's starter (the fold path judges it again)
    if (this.borrowed && M.length && (!own || (own.rule === "start" && ownStory && ownStory.members === 1 && ownStory.start_mint === mint))) this.#borrowGuard(mint, row, f, L, M, now);
    let storyId = ownId, hardJoined = false;
    const first = M[0] ?? null;
    // STORY_LOGO: the logo link, after every other hard link (weakest; on: joins, shadow: logged below)
    const lg = this.logo ? this.#logoMatch(mint) : null;
    const logoJoin = !!lg?.anchor && !lg.refused && this.logo.mode === "on" && !own && !first;
    if (!own && first) { this.#join(mint, f, L, first, now, null); storyId = first.s.id; hardJoined = true; }
    else if (logoJoin) { storyId = this.#logoJoin(mint, f, L, lg, now); hardJoined = true; if (L.borrowed && !L.borrowedLogo) { L.borrowedLogo = true; this.c.borrowed.thenLogo++; } }
    else if (!own && (f.postId || f.urls.length)) {
      if (this.logo && !lg && this.logo.pending(mint)) {
        // on: wait for the hash before starting a story of its own (once); shadow: remember it started before its hash
        if (this.logo.mode === "on" && this.logo.waitMs > 0 && !L.logoWaited && this.logoWait.size < PEND_MINTS) { L.logoWaited = true; this.logoWait.set(mint, now + this.logo.waitMs); this.logo.c.waits++; return; }
        if (!L.startedPending) { L.startedPending = true; L.pendingAt = now; }
      }
      storyId = this.#start(mint, f, L, now);
    }
    else if (own && first && STRONG.has(first.rule) && ownStory && ownStory.members === 1 && ownStory.start_mint === mint && own.rule === "start") {
      this.#fold(mint, f, L, ownStory, first, now); storyId = first.s.id; hardJoined = true;
    } else if (own && ownStory) {
      // a member: keys learnt since (a url, the post) go to its story, with a 'key' row as their reason (ticker and
      // mint members register none)
      if (STRONG.has(own.rule) || own.rule === "logo_start") {
        const jid = this.#jid();
        const keys = this.#register(this.#keysOf(f, ownStory.id), ownStory.id, L.at, jid, mint);
        if (keys.length) { this.c.keyRows++; this.#joinRow({ id: jid, story_id: ownStory.id, mint, rule: "key", evidence: { keys, decided_at: now }, at: L.at, kind: "key", via_join: own.join_id ?? null }); }
      }
      hardJoined = own.rule !== "start" || ownStory.members > 1;
    }
    // the other stories it hard-links: logged once (`bridge`), never merged
    if (storyId != null) for (const m of M) {
      if (m.s.id === storyId || L.logged.has(`b${m.s.id}`)) continue;
      L.logged.set(`b${m.s.id}`, 1); this.c.bridges++;
      this.#joinRow({ story_id: m.s.id, mint, rule: m.rule, evidence: { ...m.ev, other: storyId, decided_at: now }, at: L.at, kind: "bridge", via_join: m.via });
    }
    if (lg && !logoJoin) this.#logoNote(mint, L, lg, own, storyId, !!first, now);
    if (!hardJoined) this.#candidates(mint, f, L, storyId, ambiguous, now);
  }
  // ---------------------------------------------------------------- STORY_LOGO
  #logoMatch(mint) {
    return this.logo.match(mint, {
      known: (m) => this.launches.get(m) != null || this.#memberOf(m) != null || this.fileOf?.(m) != null,
      inStory: (m) => this.#memberOf(m) != null,
      linkedOf: (m) => { const r = this.#memberOf(m)?.rule; return r === "logo_url" || r === "logo_hash"; },
    });
  }
  /** The story an anchor launch stands in now (its member row resolved), or null. */
  #anchorStory(mint) { const mem = this.#memberOf(mint); const s = mem ? this.#resolve(mem.story_id) : null; return s && s.members > 0 ? { s, via: mem.join_id ?? null } : null; }
  /** on: `mint` joins its logo anchor's story; an anchor in no story starts one first ('logo_start'). Returns the story id. */
  #logoJoin(mint, f, L, lg, now) {
    const a = lg.anchor;
    let x = this.#anchorStory(a.mint);
    if (!x) x = this.#logoStart(a, lg, mint, now);
    this.#join(mint, f, L, { rule: lg.rule, s: x.s, ev: { ...lg.ev, anchor: a.mint, matchedMint: a.mint, ...(x.via != null ? { via_join: x.via } : {}) }, via: x.via }, now, null);
    this.logo.c[lg.rule === "logo_url" ? "urlJoins" : "hashJoins"]++;
    this.logo.markLinked(mint);
    return x.s.id;
  }
  /** A story started by an anchor launch for the logo link of `forMint` (its member and join rows: rule 'logo_start'). */
  #logoStart(a, lg, forMint, now) {
    const id = ++this.nextId, jid = this.#jid();
    const at = Number.isFinite(a.at) ? a.at : (this.launches.get(a.mint)?.at ?? now);
    const s = { id, first_at: at, last_at: at, members: 1, chapters: 0, merged_into: null, start_mint: a.mint, start_rule: "logo_start" };
    this.#save(s);
    this.c.joins.logo_start++; this.c.inStory++; this.logo.c.starts++;
    this.#bumpRows("sx_stories");
    this.#setMember(a.mint, { mint: a.mint, story_id: id, rule: "logo_start", at, join_id: jid });
    this.#joinRow({ id: jid, story_id: id, mint: a.mint, rule: "logo_start", evidence: { for: forMint, by: lg.rule, decided_at: now }, at, kind: "join" });
    this.#op("outStory", { mint: a.mint, story_id: id });
    return { s, via: jid };
  }
  /**
   * A logo link that did not join here: a refusal counted; on: a bridge row when it links another story; shadow: one
   * 'candidate' row per story (would_join 1 when on would have joined it: no story and no other hard link, or a story it
   * started alone while its hash was pending and the hash landed within STORY_LOGO_WAIT_S of that, the wait on gives a
   * launch before it starts one), the would-joins counted as joins.
   */
  #logoNote(mint, L, lg, own, storyId, hasFirst, now) {
    if (lg.refused) { this.logo.refused(mint, lg.refused); return; }
    const a = lg.anchor, x = this.#anchorStory(a.mint), sid = x?.s.id ?? null;
    if (sid != null && sid === storyId) return;
    const tag = `l${sid ?? a.mint}`;
    if (L.logged.has(tag)) return;
    if (this.logo.mode === "on") {
      if (sid == null || storyId == null) return;
      L.logged.set(tag, 1); this.c.bridges++; this.logo.c.bridges++;
      this.#joinRow({ story_id: sid, mint, rule: lg.rule, evidence: { ...lg.ev, anchor: a.mint, other: storyId, decided_at: now }, at: L.at, kind: "bridge", via_join: x.via });
      return;
    }
    const ownStory = own ? this.#resolve(own.story_id) : null;
    const e = this.logo.get(mint);
    const inWait = !!L.startedPending && this.logo.waitMs > 0 && e?.hashAt != null && L.pendingAt != null && e.hashAt <= L.pendingAt + this.logo.waitMs;
    const would = (!own && !hasFirst) || (own?.rule === "start" && ownStory?.members === 1 && ownStory.start_mint === mint && inWait) ? 1 : 0;
    L.logged.set(tag, 1);
    if (would && !L.logoCounted) { L.logoCounted = true; this.logo.c[lg.rule === "logo_url" ? "urlJoins" : "hashJoins"]++; if (sid == null) this.logo.c.starts++; this.logo.markLinked(mint); }
    this.#joinRow({ story_id: sid, mint, rule: lg.rule, evidence: { ...lg.ev, anchor: a.mint, anchorStory: sid, own: storyId, shadow: true, ...(sid == null ? { wouldStart: true } : {}), decided_at: now }, at: L.at, kind: "candidate", would_join: would, via_join: x?.via ?? null });
  }
  /** Hashes landed (lib/story-logo.mjs): a launch waiting for its own goes back to the drain whole; the others are decided by logo. */
  #logoHashed(mints) {
    for (const m of mints) {
      if (this.logoWait.has(m)) { this.logoWait.delete(m); if (!this.pendMints.has(m) && this.pendMints.size < PEND_MINTS) this.pendMints.add(m); else if (!this.pendMints.has(m)) this.c.pendDropped++; continue; }
      if (this.pendLogo.has(m)) continue;
      if (this.pendLogo.size >= PEND_MINTS) { this.c.pendDropped++; continue; }
      this.pendLogo.add(m);
    }
    this.#schedule();
  }
  /** A launch decided again by logo once a hash landed (only one already worked out by #touch, so no hard link is skipped). */
  #logoDecide(mint) {
    const L = this.launches.get(mint);
    if (!L?.touched || this.pendMints.has(mint)) return;
    const lg = this.#logoMatch(mint);
    if (!lg) return;
    const own = this.#memberOf(mint);
    if (!lg.refused && lg.anchor && this.logo.mode === "on" && !own) {
      const row = this.fileOf?.(mint) ?? null;
      if (!row) return;
      this.#logoJoin(mint, this.#facts(mint, row), L, lg, this.now());
      return;
    }
    const ownStory = own ? this.#resolve(own.story_id) : null;
    this.#logoNote(mint, L, lg, own, ownStory?.id ?? null, false, this.now());
  }
  #linksUrl(url) { try { return this.db.sxLinksUrl(url); } catch { return []; } }
  #learn(f, L, sid) {
    for (const s of f.stems) this.stems.add(s, sid);
    if (L.creator) this.creators.add(L.creator, sid);
  }
  #start(mint, f, L, now) {
    const id = ++this.nextId, jid = this.#jid();
    const s = { id, first_at: L.at, last_at: L.at, members: 1, chapters: 0, merged_into: null, start_mint: mint, start_rule: f.postId ? "post" : "url" };
    this.#save(s);
    this.c.starts++; this.c.inStory++;
    this.#bumpRows("sx_stories");
    const keys = this.#register(this.#keysOf(f, id), id, L.at, jid, mint);
    this.#setMember(mint, { mint, story_id: id, rule: "start", at: L.at, join_id: jid });
    this.#joinRow({ id: jid, story_id: id, mint, rule: "start", evidence: { ids: f.postId ? [f.postId] : [], urls: f.urls.map((u) => u.url), keys, decided_at: now }, at: L.at, kind: "join" });
    this.#op("outStory", { mint, story_id: id });
    this.#learn(f, L, id);
    return id;
  }
  /** Hard join of `mint` into match `m`'s story (`folded`: the one-coin story it leaves). Ticker and mint joins register no keys. */
  #join(mint, f, L, m, now, folded) {
    const s = m.s, jid = this.#jid();
    const chapter = L.at - s.last_at > this.chapterMs ? 1 : 0;
    s.last_at = Math.max(s.last_at ?? 0, L.at); s.members++; if (chapter) { s.chapters++; this.c.chapters++; }
    this.#save(s);
    this.c.joins[m.rule]++;
    if (!folded) { this.c.inStory++; this.c.joinedExisting++; }
    const keys = STRONG.has(m.rule) ? this.#register(this.#keysOf(f, s.id), s.id, L.at, jid, mint) : [];
    this.#setMember(mint, { mint, story_id: s.id, rule: m.rule, at: L.at, join_id: jid });
    this.#joinRow({ id: jid, story_id: s.id, mint, rule: m.rule, evidence: { ...m.ev, keys, ...(folded ? { folded } : {}), decided_at: now }, at: L.at, chapter, kind: "join", via_join: m.via });
    this.#op("outStory", { mint, story_id: s.id });
    this.#learn(f, L, s.id);
  }
  /** A one-coin story's starter hard-links another story by a strong rule: its keys move there, the story is marked folded into it. */
  #fold(mint, f, L, from, m, now) {
    for (const key of this.#keysOf(f, from.id)) this.#unregister(key, from.id);
    from.members = 0; from.merged_into = m.s.id;
    this.#save(from);
    this.c.folds++;
    this.#join(mint, f, L, m, now, from.id);
  }
  #candidates(mint, f, L, storyId, ambiguous, now) {
    const cand = new Map();
    const put = (sid, sign, ev) => {
      const s = this.#resolve(sid);
      if (!s || s.id === storyId || s.members <= 0) return;
      let x = cand.get(s.id);
      if (!x) cand.set(s.id, x = { s, signs: new Set(), words: [], tickers: [], why: [] });
      x.signs.add(sign);
      if (ev?.word && x.words.length < 5) x.words.push(ev.word);
      if (ev?.ticker && !x.tickers.includes(ev.ticker)) x.tickers.push(ev.ticker);
      if (ev?.why && !x.why.includes(ev.why)) x.why.push(ev.why);
    };
    for (const st of f.stems) { const set = this.stems.get(st); if (set && set.size <= STEM_STORIES_MAX) for (const sid of set) put(sid, "word", { word: st }); }
    if (L.creator) { const set = this.creators.get(L.creator); if (set) for (const sid of set) put(sid, "deployer"); }
    for (const a of ambiguous) for (const s of a.stories) put(s.id, "ticker_ambiguous", { ticker: a.t, why: a.why });
    // burst (a join in the last 10 min) is recency, not a sign: evidence only
    const list = [...cand.values()].sort((a, b) => b.signs.size - a.signs.size || b.s.last_at - a.s.last_at);
    for (const x of list) {
      if (L.candRows >= CANDIDATES_MAX) break;
      const n = x.signs.size, prev = L.logged.get(`c${x.s.id}`) ?? 0;
      if (n <= prev) continue;
      L.logged.set(`c${x.s.id}`, n); L.candRows++;
      const would = n >= 2 && x.s.last_at >= now - this.recentMs ? 1 : 0;
      this.c.cand[n >= 3 ? "3+" : n]++; if (would) this.c.wouldJoin++;
      const burst = x.s.last_at >= now - BURST_MS;
      this.#joinRow({ story_id: x.s.id, mint, rule: [...x.signs].sort().join("+"), evidence: { signs: [...x.signs], burst, words: x.words, tickers: x.tickers, ...(x.why.length ? { ambiguous: x.why } : {}), creator: x.signs.has("deployer") ? L.creator : undefined, own: storyId, decided_at: now }, at: L.at, kind: "candidate", signs: n, would_join: would });
    }
  }

  // ---------------------------------------------------------------- outcome checks
  #dueAdd(i, e) {
    const q = this.due[i];
    let lo = 0, hi = q.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (q[mid].due <= e.due) lo = mid + 1; else hi = mid; }
    q.splice(lo, 0, e);
    if (q.length > DUE_MAX) { q.shift(); this.c.dropped++; }
  }
  /** At start: the tracked launches of the last 27 h with a check still to do (DUE_PAGE a turn; partial index sx_outcomes_due), from the table. */
  #loadDue(since, seen) {
    if (this.stopped) return;
    const got = this.#slice(() => {
      const rows = this.db.sxDue(since, DUE_PAGE), now = this.now(), done = seen ?? new Set();
      for (const r of rows) {
        if (done.has(r.mint)) continue;
        done.add(r.mint);
        CHECKS.forEach((k, i) => {
          if (r.checked & k.bit) return;
          const due = Number(r.seen_at) + k.h * 3_600_000;
          if (due + k.lateMs < now) { this.c.out.late++; this.#op(k.op, { mint: r.mint, mcap: null, holders: null }); } // missed while stopped: marked, no value
          else this.#dueAdd(i, { mint: r.mint, due });
        });
      }
      return { rows, done };
    });
    if (got?.rows.length === DUE_PAGE) { const last = Number(got.rows[got.rows.length - 1].seen_at); this.defer(() => this.#loadDue(last, got.done)); }
  }
  #check(mint, k) {
    let book = null;
    try { book = typeof this.holders === "function" ? this.holders() : this.holders; } catch { book = null; }
    let holders = null;
    try { holders = book?.of?.(mint)?.n ?? null; } catch { holders = null; }
    this.c.out.checks++;
    this.#op(k.op, { mint, mcap: mcapOf(this.model, mint), holders });
  }

  // ---------------------------------------------------------------- timers
  /** The 1 s tick: outcome checks due (DUE_PER_TICK at most), then one flush. */
  tick() {
    this.#slice(() => {
      const now = this.now();
      let n = 0;
      for (let i = 0; i < CHECKS.length; i++) {
        const q = this.due[i], k = CHECKS[i];
        let j = 0;
        while (j < q.length && q[j].due <= now && n < DUE_PER_TICK) { const e = q[j++]; n++; if (e.due + k.lateMs < now) { this.c.out.late++; this.#op(k.op, { mint: e.mint, mcap: null, holders: null }); } else this.#check(e.mint, k); }
        if (j) q.splice(0, j);
      }
      // STORY_LOGO on: launches whose wait for their logo hash ran out go back to the drain whole
      if (this.logoWait.size) {
        let w = 0;
        for (const [m, due] of this.logoWait) { if (due > now || w++ >= DUE_PER_TICK) break; this.logoWait.delete(m); this.logo.c.waitExpired++; if (!this.pendMints.has(m) && this.pendMints.size < PEND_MINTS) this.pendMints.add(m); }
        this.#schedule();
      }
    });
    this.flush();
  }
  /** Writes up to FLUSH_MAX buffered rows (changed stories first) in one transaction; returns rows written. */
  flush() {
    if (!this.ops.length && !this.dirty.size) return 0;
    return this.#slice(() => {
      const batch = [], stories = [], taken = [];
      for (const [id, s] of this.dirty) { if (batch.length >= FLUSH_MAX) break; batch.push(["storyPut", { id: s.id, first_at: s.first_at, last_at: s.last_at, members: s.members, chapters: s.chapters, merged_into: s.merged_into ?? null, start_mint: s.start_mint ?? null, start_rule: s.start_rule ?? null }]); stories.push(id); }
      let k = 0;
      while (k < this.ops.length && batch.length < FLUSH_MAX) { const o = this.ops[k++]; batch.push([o[0], o[1], o[2]]); taken.push(o); }
      for (const id of stories) this.dirty.delete(id);
      this.ops.splice(0, k);
      try {
        const added = {};
        const n = this.db.sxPutMany(batch, added); // rows counted only where a statement added one
        for (const [t, v] of Object.entries(added)) this.#bumpRows(t, v);
        return n;
      } catch (e) {
        this.c.errors++; this.log.warn?.(`story index: write failed: ${String(e?.message ?? e).slice(0, 160)}`);
        return 0;
      } finally {
        // flushed (or lost): reads go to the LRUs and the table again
        for (const [, , , map, key, seq] of taken) if (map && map.get(key)?.seq === seq) map.delete(key);
      }
    }) ?? 0;
  }
  /** A table's row count goes up (null: not counted yet; its count, when read, holds these rows). */
  #bumpRows(t, n = 1) { if (this.rows[t] != null) this.rows[t] += n; }
  /**
   * The 15 s tick, ONE table a tick (round robin, one measured slice): a table not counted yet is counted (count(*)) on
   * its tick, nothing else; else one chunk of rows older than STORY_INDEX_KEEP_DAYS, or over STORY_INDEX_MAX_ROWS (a
   * table the estimate puts over the cap is counted again on its tick before any row goes for the cap).
   */
  trimTick() {
    const names = Object.keys(this.rows), t = names[this.trimAt++ % names.length];
    this.#slice(() => {
      if (this.rows[t] == null || (this.rows[t] > this.maxRows && !this.recounted?.[t])) {
        this.rows[t] = this.db.sxCount(t);
        (this.recounted ??= {})[t] = this.rows[t] > this.maxRows;
        return;
      }
      if (this.recounted) this.recounted[t] = false;
      const also = {};
      const n = this.db.sxTrim(t, this.now() - this.keepDays * 86_400_000, TRIM_CHUNK, this.maxRows, this.rows[t], also);
      this.c.trimmed += n; this.rows[t] = Math.max(0, this.rows[t] - n);
      for (const [o, v] of Object.entries(also)) { this.c.trimmed += v; if (this.rows[o] != null) this.rows[o] = Math.max(0, this.rows[o] - v); }
      if (t === "sx_members" && n) { this.mintLru.clear(); this.storyMembers.clear(); } // members gone from the table: read them again
    });
    if (this.logo) this.#slice(() => { this.db.sxLogoTrim(this.now() - this.logo.keepMs, TRIM_CHUNK); this.logo.expire(); });
  }

  // ---------------------------------------------------------------- undo
  /** undoJoins on the live index: flushes first, then forgets what it held in memory (the next reads go to the table). */
  undo(opts) {
    while (this.ops.length || this.dirty.size) if (!this.flush()) break;
    // STORY_LOGO: an undone logo join may anchor again in the running index too (not only in sx_logos)
    const onLogoUnlink = this.logo ? (m) => this.logo.unlink(m) : null;
    const r = undoJoins(this.db, { now: this.now(), ...opts, apply: opts?.apply !== false, onLogoUnlink });
    this.#forget();
    return r;
  }
  /** recomputeMembers on the live index (flushed first). */
  recompute(opts) { while (this.ops.length || this.dirty.size) if (!this.flush()) break; const r = recomputeMembers(this.db, { ...opts, apply: opts?.apply !== false }); this.#forget(); return r; }
  #forget() { this.keyLru.clear(); this.mintLru.clear(); this.storyLru.clear(); this.storyMembers.clear(); }

  /** Health `storyIndex`. */
  snapshot() {
    const seen = this.c.seen;
    let due = 0; for (const q of this.due) due += q.length;
    return {
      mode: this.mode, stories: this.c.starts, members: this.c.inStory, joinsByRule: { start: this.c.starts, ...this.c.joins }, bridges: this.c.bridges, folds: this.c.folds,
      candidatesBySigns: { ...this.c.cand }, wouldJoin: this.c.wouldJoin, chapters: this.c.chapters,
      pending: { mints: this.pendMints.size, posts: this.pendPosts.size, dropped: this.c.pendDropped }, keyRows: this.c.keyRows, tickerAmbiguous: { ...this.c.tickerAmbiguous },
      outcomes: { watching: this.c.out.watching, never: this.c.out.never, dropped: this.c.out.dropped, tracked: this.c.out.tracked, due, checks: this.c.out.checks, late: this.c.out.late },
      launches: seen, touched: this.c.touched, noFile: this.c.noFile,
      joinedShare: seen ? Math.round((this.c.joinedExisting / seen) * 1000) / 1000 : null, inStoryShare: seen ? Math.round((this.c.inStory / seen) * 1000) / 1000 : null,
      longestSliceMs: Math.round(this.longestSliceMs * 10) / 10, slicesOver50: this.slicesOver50, chunks: this.c.chunks,
      rows: this.rows ? { ...this.rows } : null, trimmed: this.c.trimmed, buffered: this.ops.length + this.dirty.size, dropped: this.c.dropped, errors: this.c.errors,
      memory: { keys: this.keyLru.size, mints: this.mintLru.size, stories: this.storyLru.size, launches: this.launches.size, creators: this.creators.size, stems: this.stems.size, storyMembers: this.storyMembers.size },
      borrowedPost: { mode: this.borrowed ? "on" : "off", borrowedHeld: this.c.borrowed.held, borrowedUnread: this.c.borrowed.unread, borrowedUnknown: this.c.borrowed.unknown, borrowedIdle: this.c.borrowed.idle, borrowedThenLogo: this.c.borrowed.thenLogo },
      ...(this.logo ? { logo: this.logo.snapshot({ decide: this.pendLogo.size, waiting: this.logoWait.size }) } : {}),
    };
  }
}

/** At most this many rows one undo follows (the cascade included). */
export const UNDO_MAX = 200_000;
/**
 * Undoes join rows (kind 'join', not undone yet): one by `id` (a 'key' row too), or every row of `rule` at or after
 * `since` (ms). The cascade: a join's own 'key' rows in its story, and every join / key row whose via_join is an undone
 * row (it matched a key or member that row held), again and again until none are left. Each is marked undone_at and the
 * keys it registered are deleted; then each launch of an undone join goes back to its latest live join row (its start,
 * when a fold is undone; that row's keys put back) or leaves the index; the stories touched are counted again. `apply`
 * false: a dry run (counts only, the cascade included). In transactions of 500 rows.
 */
export function undoJoins(db, { rule = null, id = null, since = 0, apply = false, now = Date.now(), onLogoUnlink = null } = {}) {
  const q = db.ensureStoryIndex();
  const rows = [];
  if (id != null) { const r = q.joinGet.get(Number(id)); if (r && (r.kind === "join" || r.kind === "key") && r.undone_at == null) rows.push(r); }
  else if (rule) { for (let after = 0; ;) { const page = q.joinsByRule.all(rule, since, after, 500); rows.push(...page); if (page.length < 500) break; after = page[page.length - 1].id; } }
  else throw new Error("undo needs --rule or --id");
  const picked = rows.length;
  // the cascade (read only)
  const seen = new Set(rows.map((r) => Number(r.id)));
  for (let i = 0; i < rows.length && rows.length < UNDO_MAX; i++) {
    const r = rows[i];
    const more = [...q.joinsVia.all(r.id), ...(r.kind === "join" ? q.keyRowsOf.all(r.mint, r.story_id) : [])];
    for (const x of more) { if (seen.has(Number(x.id))) continue; seen.add(Number(x.id)); rows.push(x); }
  }
  const out = { rows: picked, cascade: rows.length - picked, mints: new Set(rows.filter((r) => r.kind === "join").map((r) => r.mint)).size, stories: new Set(rows.map((r) => r.story_id)).size, applied: false, ids: rows.slice(0, 20).map((r) => r.id) };
  if (!apply || !rows.length) return out;
  const touched = new Set(), mints = new Set();
  for (let i = 0; i < rows.length; i += 500) db.transaction(() => {
    for (const r of rows.slice(i, i + 500)) {
      q.joinUndo.run(now, r.id);
      if (r.kind === "join" && (r.rule === "logo_url" || r.rule === "logo_hash")) { db.ensureStoryLogo?.().logoUnlink.run(r.mint); onLogoUnlink?.(r.mint); } // STORY_LOGO: it may anchor again
      for (const k of parse(r.evidence)?.keys ?? []) q.keyDel.run(k, r.story_id);
      touched.add(r.story_id);
      if (r.kind === "join") mints.add(r.mint);
    }
  });
  const list = [...mints];
  for (let i = 0; i < list.length; i += 500) db.transaction(() => {
    for (const mint of list.slice(i, i + 500)) {
      const cur = q.memberGet.get(mint);
      if (cur) touched.add(cur.story_id);
      const live = q.joinLive.get(mint);
      if (live) {
        q.memberPut.run({ mint, story_id: live.story_id, rule: live.rule, at: live.at, join_id: live.id });
        for (const k of parse(live.evidence)?.keys ?? []) q.keyPut.run({ key: k, story_id: live.story_id, at: live.at, join_id: live.id, mint });
        touched.add(live.story_id);
      } else q.memberDel.run(mint);
    }
  });
  recount(db, [...touched]);
  out.applied = true;
  return out;
}
function recount(db, ids) {
  const q = db.ensureStoryIndex();
  for (let i = 0; i < ids.length; i += 500) db.transaction(() => { for (const id of ids.slice(i, i + 500)) q.storyRecount.run({ id, n: Number(q.membersOf.get(id).n) }); });
}
/**
 * Rebuilds sx_members from the live join rows (per launch its latest join row not undone) and counts every story again,
 * 500 launches / stories a transaction. `apply` false: a dry run (how many members would change).
 */
export function recomputeMembers(db, { apply = false } = {}) {
  const q = db.ensureStoryIndex();
  let mints = 0, changed = 0;
  for (let after = ""; ;) {
    const page = q.joinMints.all(after, 500).map((r) => r.mint).filter((m) => m != null);
    if (!page.length) break;
    const work = () => {
      for (const mint of page) {
        mints++;
        const live = q.joinLive.get(mint), cur = q.memberGet.get(mint);
        const same = live ? cur && cur.story_id === live.story_id && cur.rule === live.rule && cur.join_id === live.id : !cur;
        if (same) continue;
        changed++;
        if (!apply) continue;
        if (live) q.memberPut.run({ mint, story_id: live.story_id, rule: live.rule, at: live.at, join_id: live.id }); else q.memberDel.run(mint);
      }
    };
    if (apply) db.transaction(work); else work();
    after = page[page.length - 1];
    if (page.length < 500) break;
  }
  if (apply) {
    for (let after = 0; ;) {
      const ids = q.storyIds.all(after, 500).map((r) => r.id);
      if (!ids.length) break;
      recount(db, ids);
      after = ids[ids.length - 1];
      if (ids.length < 500) break;
    }
  }
  return { mints, changed, applied: apply };
}
