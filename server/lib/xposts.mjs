// The handle and text of X posts, for the linked posts (lib/narrative.mjs), from X's public embed API
// (https://publish.x.com/oembed: keyless and documented). One endpoint only, and only a post id's digits ever enter the
// URL. One fetcher for the whole server, in the manner of lib/gecko.mjs: ids wait in one line and go out one at a time,
// `gapMs` apart (XPOST_PER_MIN, no burst), at most XPOST_DAILY a UTC day (kv xpostCalls; every request sent counts,
// whatever the answer). An answer is stored in sqlite (`x_posts`) with a small in-memory copy in front, so a post is
// fetched once and then again only when its recheck is due. Nothing is retried here: a later ask queues the id again.
// A redirect is refused, the body is read with a byte cap (rpc.mjs readText), and what is kept of it is what
// narrative.mjs parseOembed lets through.
// When X pauses us (a 429) or the endpoint stops answering usefully (BREAK_AFTER failed answers in a row, the breaker),
// the line is emptied and nothing is queued until the pause ends: the people who asked are gone by then, and a later
// ask starts over. A 401 or 403 is X's answer about that one post (protected, withheld) and no sign of that.
//
// Link reading (for the post lines, lib/post-lines.mjs): a starting post often says little itself and links the post
// it is about ("Sending 10% https://t.co/…"). For such a post the last t.co link of its stored text is resolved by ONE
// request to https://t.co/<code> (the code is letters and digits only) with redirects not followed: only the status and
// the Location header are read, never a body. A Location that is an https x.com / twitter.com /status/<digits> link is
// the quoted post, and that post is then read through the same embed call as any other (only its digits enter the
// URL). Everything else is stored as a kind ("article", "website", "picture") with its host and is never fetched. A
// link request waits in the same line (behind the pages' own posts), `gapMs` apart, counts toward the same day's
// budget and stops at a quarter of it (LINK_SHARE), as do the quoted posts it leads to (`low: "link"`); what it found
// is kept in sqlite (`post_links`). A link that could not be read is
// tried again after 10 min, 1 h and 6 h, then left. A failing t.co pauses the link reads only, never the post reads.
// Whatever a quoted post says is a stranger's text like any other: stored, shown and sent as data.
// No post is ever withheld, blanked or hidden for crude, rude or offensive words (owner rule, Dec 3 and Dec 16). Rows
// stored by the old word check (x_posts.flagged = 1, text stored empty) read as not stored (fromRow), so the next ask
// for one queues it like any post never read: through the same line, per-minute gap, New cap and day's budget.
// A low:"new" ask for such a row re-reads it instead of answering "cached", so it counts against XPOST_NEW_DAILY.
//
// POST_RETRY=off|shadow|on (default shadow; the speed review, Dec 17 2026, "Build first" 2): a post read that failed for a
// timeout, a network error or a 5xx locked its id for RETRY_MS (10 min), and a header waited that long for one bad
// moment (Dec 16: 18 timeouts, 3 breaker trips). on: such an id may be asked again after RETRY_STEPS_MS (30 s, then
// 2 min, then 10 min; per id, the steps start over on a stored answer), and after a breaker pause that timeouts and
// network errors alone tripped, the ids that failed in that run may each be asked once as soon as the pause ends. Any
// other failure (an answer too large, not JSON, a 4xx that is no 401/403/404/429) keeps the flat RETRY_MS; 401/403/404,
// the 429 pause and the breaker are as before, and every retry goes through the same line, pace, day caps and breaker
// (nothing is queued here: a retry is only a later ask that is let in sooner). shadow: the flat 10 min as before, and
// for each id the time the steps would have let a refused ask in is noted, so health `retry` shows how much sooner a
// later stored answer would have come (`savedS`). off: as before, nothing noted.
// Health (always, memory only): `refusals` (asks refused, once per post id and cause: paused, lineFull, newCap, retry,
// budget), `answerMs` (p50/p95/max over the last ANSWER_RING requests) and `trips` (breaker trips by the run's cause).
// Listeners (addStored): every stored answer is told to each of them in turn (the New list, POST_PUSH's `post` event).
//
// X_LINE=off|shadow|on (lib/x-line.mjs, constructor option `line`; slice 2b): one priority line for every ask that is not a
// page's own. off (`line` null): everything above, unchanged. shadow: every `low`, `reserve`, link ask and every launch's
// words (noteWords, from READ_ALL) are also noted in the line, whose virtual clock takes one per `gapMs`; the reads are as
// above. on: those asks wait in the line instead of the queue (no call site changes): the queue keeps the full-priority asks
// (coin pages, wake-ups) and goes first; the line gives the next read when no full ask waits, at the same pace, through the
// same breaker, pause and 429 handling (a pause empties the queue as before; the line keeps its unexpired asks and goes on
// at one per `gapMs` once it ends). Caps under on: XPOST_DAILY stays hard for every read; P1-P2 read up to XPOST_DAILY -
// NEW_RESERVE; P3-P4 (and their links) stop at XPOST_NEW_DAILY (counted in `newUsed`); LINK_SHARE, the half-day and
// half-line `low` rules and NEW_WAITING do not apply. A post the line read whose text carries a t.co link has its link
// read next, in the same class, and the quoted post after it (lineStored). Health `line` (null when off).
import { performance } from "node:perf_hooks";
import { readText } from "./rpc.mjs";
import { abortableSleep } from "./tx-events.mjs";
import { parseOembed, parsePost, postTime, postUrl } from "./narrative.mjs";

export const XPOST_URL = "https://publish.x.com/oembed";
export const XPOST_TIMEOUT_MS = 8_000, XPOST_MAX_BYTES = 64 * 1024;
/** Ids in line at most; requests that are `low` stop at half of it, as they stop at half the day's budget. */
export const MAX_WAITING = 40;
/**
 * The share of the day's budget the link reads (t.co) and the quoted posts they lead to may use (`low: "link"`): on
 * Dec 3 they took about a third of the low half by 13:00 UTC, and the posts of new coins then went unread.
 */
export const LINK_SHARE = 0.25;
/** Places at the end of the line a full-priority ask with a reserve (Discover's top rows) never takes: kept for coin pages and wake-ups. */
export const RESERVE_SLOTS = 10;
/**
 * The New list's asks (`low: "new"`, lib/new-coins.mjs): the posts of launches minutes old, read before every `low` and link ask and
 * after every full one. At most NEW_WAITING of them in line at once, and none once fewer than NEW_RESERVE of the day's requests are left
 * (coin pages, wake-ups and Discover's stories keep those); their own day cap is XPOST_NEW_DAILY (`newDaily`, 0 = none).
 */
export const NEW_WAITING = 8, NEW_RESERVE = 300;
/** An id whose fetch failed without an answer worth storing (5xx, timeout, network, redirect, oversize, bad JSON) is not queued again for this long. */
export const RETRY_MS = 600_000;
/** A 429 without a usable Retry-After, or the breaker, pauses every fetch this long, doubling each time up to the max; a post or a 404 resets the doubling. */
export const XPOST_PAUSE_MS = 60_000, XPOST_PAUSE_MAX_MS = 900_000;
/**
 * This many failed answers in a row trip the breaker: a 429, a 5xx or other unexpected status, no answer (network,
 * timeout, redirect), one too large, one that is not JSON, and a 200 that is not the post. A post or a 404 ends the
 * run; a 401/403 neither counts nor ends it.
 */
export const BREAK_AFTER = 5;
/** state() says "wait" for an id in flight or this near the head of the line (about 40 s at the default pace). */
export const WAIT_AHEAD = 10;
/** Records kept in memory in front of sqlite. */
export const XPOST_LRU = 5_000;
/** `asked_at` is rewritten at most this often per row (s); rows not asked for XPOST_KEEP_S go, and the least recently asked past XPOST_MAX_ROWS; checked every XPOST_PRUNE_MS. */
export const XPOST_TOUCH_S = 3_600, XPOST_KEEP_S = 30 * 86_400, XPOST_MAX_ROWS = 50_000, XPOST_PRUNE_MS = 3_600_000;
/** A peek's asked-for time is not written at once (a write per post, in a request or the attention close, held the loop
 * 35 ms after a restart, Nov 23 2026): it waits in memory and goes every XPOST_FLUSH_MS, at most XPOST_FLUSH_MAX rows in
 * one transaction (the rest at the next flush; the prune writes one batch and waits for its next hour while more wait; stop() writes them all). */
export const XPOST_FLUSH_MS = 10_000, XPOST_FLUSH_MAX = 100;
/** When a stored answer is asked for again (s after its fetch): a 404; a 401/403 or an answer that did not parse; a post younger than RECHECK_YOUNG_S; an older post. */
export const RECHECK_GONE_S = 7 * 86_400, RECHECK_DENIED_S = 6 * 3_600, RECHECK_NEW_S = 3 * 86_400, RECHECK_OLD_S = 14 * 86_400, RECHECK_YOUNG_S = 30 * 86_400;
const DAY_MS = 86_400_000;
/** The budget is saved this often (calls), when the day becomes spent, and at stop(). */
const SAVE_EVERY = 10;
/** Ids kept in the retry list at most (the oldest goes first). */
export const FAILED_MAX = 2_000;
/** POST_RETRY's modes, and its steps (ms after an id's 1st, 2nd, 3rd and later stepped failure; the last one repeats). */
export const RETRY_MODES = Object.freeze(["off", "shadow", "on"]);
export const RETRY_STEPS_MS = Object.freeze([30_000, 120_000, 600_000]);
/** The failures that get the steps: no answer in time, no answer at all, a 5xx. */
export const STEPPED_CAUSES = Object.freeze(["timeout", "network", "http5xx"]);
/** A stepped id's count starts over after this long without a failure (ms); a few hundred ids at most are ever kept (FAILED_MAX). */
export const STEP_FORGET_MS = 6 * 3_600_000;
/** Request times kept for health `answerMs`, savings kept for `retry.savedS`, post ids kept for the once-per-id refusal counts. */
export const ANSWER_RING = 500, SAVED_RING = 500, REFUSED_IDS = 5_000;
/** The causes of a refused ask (health `refusals`), and of a breaker trip (health `trips`). */
export const REFUSAL_CAUSES = Object.freeze(["paused", "lineFull", "newCap", "retry", "budget"]);
export const TRIP_CAUSES = Object.freeze(["timeout", "network", "http5xx", "httpOther", "rateLimited", "tooLarge", "badJson", "unparsed"]);
/** p50/p90/p95/max of a list of numbers (`scale` divides them: 1000 gives seconds of ms), rounded to 0.01; null for an empty list. */
export function pcts(values, { scale = 1, keys = ["p50", "p95", "max"] } = {}) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const at = (q) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1))];
  const r = (x) => Math.round((x / scale) * 100) / 100;
  const out = { n: v.length };
  for (const k of keys) out[k] = r(k === "max" ? v[v.length - 1] : at(Number(k.slice(1)) / 100));
  return out;
}
/** X_LINE on: asks the line may let go (stored meanwhile) in one take before the pump yields a turn. */
export const LINE_SKIPS = 64;
/** The line's source of a lane ask (lib/x-line.mjs FROM). */
const fromOf = (low) => (low === "new" ? "new" : low === "link" ? "link" : low ? "low" : "reserve");
const ID_RE = /^[1-9]\d{0,18}$/;
const isId = (id) => typeof id === "string" && ID_RE.test(id);

// ---------------------------------------------------------------- link reading (pure)
/** The one host a link request goes to, and what a code may be made of. */
export const TCO_URL = "https://t.co/";
// A code directly followed by the cut mark is not taken: our own text cap (narrative.mjs parseOembed, TEXT_MAX code
// points and "…") can end a stored text inside its last link, and half a code is somebody else's link. X's own
// shortening writes the mark before a link ("text… https://t.co/x"), so a whole link never has one behind it.
const TCO_RE = /https:\/\/t\.co\/([A-Za-z0-9]{1,40})(?![A-Za-z0-9…])/g;
const PIC_RE = /(?<![\p{L}\p{N}.])pic\.(?:twitter|x)\.com\/[A-Za-z0-9]/u;
/** What a link can lead to. "post": another post on X (the only kind that is read); the others are never fetched. */
export const LINK_KINDS = Object.freeze(["post", "article", "website", "picture"]);
/** A link that could not be read is tried again this long after its 1st, 2nd and 3rd failed read (s); after the 4th it is left. */
export const LINK_RETRY_S = Object.freeze([600, 3_600, 21_600]);
/** This many link reads in a row without a redirect pause the link reads (only them), doubling like the posts' pause. */
export const LINK_BREAK_AFTER = 5;
/** Link rows kept in memory in front of sqlite. */
export const LINK_LRU = 5_000;
const X_HOSTS = new Set(["x.com", "twitter.com"].flatMap((h) => [h, `www.${h}`, `mobile.${h}`, `m.${h}`]));

/**
 * The code of the last whole t.co link in a post's text ("https://t.co/Ab12" gives "Ab12"), or null. Letters and digits
 * only. A link the text cap cut ("https://t.co/Ab…") has no code: only a link the post really carries is ever read.
 */
export function linkCodeOf(text) {
  if (typeof text !== "string") return null;
  let code = null;
  for (const m of text.matchAll(TCO_RE)) code = m[1];
  return code;
}
/** Whether a post's text shows attached media ("pic.twitter.com/…" is what the embed writes for a picture or a video). */
export const hasPicture = (text) => typeof text === "string" && PIC_RE.test(text);

/** Longest url label kept (post_links.url, STORY_INDEX's u: keys). */
export const URL_LABEL_MAX = 300;
/**
 * An address as a label (STORY_INDEX: "same article"): host (lower case, no "www.", no trailing dot) + path (one trailing
 * "/" dropped, "/" alone kept) + query without utm_* parameters; no scheme, user, port or fragment; at most URL_LABEL_MAX
 * characters. Never fetched. `u` a URL or a string; null for anything that is no http(s) address.
 */
export function urlLabelOf(u) {
  if (typeof u === "string") { if (!u || u.length > 2048) return null; try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : `https://${u}`); } catch { return null; } }
  if (!(u instanceof URL) || (u.protocol !== "https:" && u.protocol !== "http:")) return null;
  let host = u.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.startsWith("www.")) host = host.slice(4);
  if (!host) return null;
  let path = u.pathname || "/";
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  const kept = [...u.searchParams].filter(([k]) => !/^utm_/i.test(k));
  const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
  return `${host}${path}${query}`.slice(0, URL_LABEL_MAX);
}

/**
 * What a redirect's Location leads to, read from the URL alone (nothing is fetched): `{ kind: "post", id }` for an
 * https x.com / twitter.com link to a post (`<handle>/status/<digits>`, `i/status/<digits>`, `i/web/status/<digits>`)
 * that is not `ownId` itself and not one of its pictures; `{ kind: "picture", host }` for a post's photo or video or the
 * post's own link; `{ kind: "article", host }` for an article on X; `{ kind: "website", host }` for any other http(s)
 * address (an http link to a post included: only https is accepted as a post); null for anything that is no absolute
 * http(s) URL. `host` is the address's host name, lower case, at most 80 characters: a label, never a place we go.
 * Articles and websites also carry `url` (urlLabelOf: host + path + query, the label STORY_INDEX matches on).
 */
export function classifyTarget(location, ownId = null) {
  if (typeof location !== "string" || !location || location.length > 2048) return null;
  let u;
  try { u = new URL(location); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  let host = u.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  host = host.slice(0, 80);
  if (!host) return null;
  if (/^pic\.(?:twitter|x)\.com$/.test(host)) return { kind: "picture", host };
  if (X_HOSTS.has(host) && !u.username && !u.password && !u.port) {
    const seg = u.pathname.split("/").filter(Boolean);
    const post = u.protocol === "https:" ? parsePost(u.href) : null;
    if (post) {
      const i = seg.indexOf(post.id);
      const media = i >= 0 && (seg[i + 1] === "photo" || seg[i + 1] === "video");
      return media || post.id === ownId ? { kind: "picture", host } : { kind: "post", id: post.id };
    }
    if (seg.length >= 3 && seg[seg.length - 2] === "article" && /^\d{1,20}$/.test(seg[seg.length - 1])) return { kind: "article", host, url: urlLabelOf(u) };
  }
  return { kind: "website", host, url: urlLabelOf(u) };
}

/**
 * A stored x_posts row as a record, or null. A row the old word check blanked (flagged 1, its text stored empty) is null:
 * as never read, so the next ask for it reads it again through the normal line and budgets (no burst: one at a time,
 * when something asks for it).
 */
function fromRow(id, r) {
  if (!r || r.flagged) return null;
  return { id, state: r.state === "ok" ? "ok" : "none", handle: r.handle ?? null, text: r.text ?? null, fetchedAt: r.fetchedAt, askedAt: r.askedAt, recheckAt: r.recheckAt };
}

export class XPosts {
  /**
   * `perMin`: requests a minute (XPOST_PER_MIN); `daily`: requests a UTC day (0 = no cap); `db`: where the answers
   * (x_posts) and the day's count (kv xpostCalls) are kept, null = memory only. (A `flag` option is ignored: no
   * text is ever withheld for its words.) `fetch`, `now` (ms), `sleep(ms, signal)` and `timeoutMs` are
   * injectable for tests.
   */
  constructor({ perMin = 20, daily = 3000, newDaily = 1000, db = null, fetch = globalThis.fetch, now = Date.now, sleep = abortableSleep, log = console, timeoutMs = XPOST_TIMEOUT_MS, retry = "off", line = null } = {}) {
    /** POST_RETRY: "off" | "shadow" | "on" (see the head of this file). */
    this.retryMode = RETRY_MODES.includes(retry) ? retry : "off";
    this.perMin = perMin; this.daily = daily; this.newDaily = newDaily; this.db = db; this.fetch = fetch; this.now = now; this.sleep = sleep; this.log = log; this.timeoutMs = timeoutMs;
    this.gapMs = Math.ceil(60_000 / perMin);
    // `queue`: the ids in line, in arrival order; `inFlight`: the one being fetched; `lastAt`: when the last request went out.
    this.queue = []; this.inFlight = null; this.running = false; this.lastAt = -Infinity; this.pausedUntil = 0; this.backoffMs = 0;
    this.lowIds = new Set(); // the ids in line asked as `low` (a full-priority ask goes in before the first of them)
    this.newIds = new Set(); // the ids in line asked as `low: "new"`: after the full asks, before the low ones
    /** `(id)`: a post's answer (its words, or that it cannot be read) was just stored; told before the addStored listeners (kept for older callers and tests). */
    this.onStored = null;
    this.storedListeners = []; // addStored: index.mjs (the New list, POST_PUSH)
    this.linkedListeners = []; // addLinked: index.mjs (HEADER_NOW)
    this.lru = new Map();    // id → record, least recently used first
    this.failed = new Map(); // id → when its fetch last failed without a storable answer (ms)
    // The breaker: `bad` failed answers in a row, and what each "none" row written for one of them (a 200 that was not
    // the post) replaced (null = nothing), oldest first.
    this.bad = 0; this.badRows = [];
    // the run's causes and the ids that failed in it without an answer (#transient), for the trip's cause and its release
    this.runCauses = []; this.runIds = [];
    // POST_RETRY: id → { n: stepped failures in a row, at, first (ms), releaseAt (ms, 0: none), wouldAt (shadow: the first refused ask the steps would have let in) }
    this.steps = new Map();
    this.answerMs = []; this.saved = []; this.refusedIds = new Map(); // health rings; post id → the refusal causes counted for it (bits)
    this.retryStats = { failed: 0, stepped: 0, wouldAsk: 0, okAfter: 0, released: 0, wouldRelease: 0, retried: 0 };
    this.refusals = Object.fromEntries(REFUSAL_CAUSES.map((k) => [k, 0]));
    this.trips = Object.fromEntries(TRIP_CAUSES.map((k) => [k, 0]));
    let saved = null;
    try { saved = db?.kvGet("xpostCalls", null) ?? null; } catch { /* a fresh count */ }
    const day = this.#day();
    this.budget = saved && saved.day === day && Number.isFinite(saved.used) ? { day, used: saved.used, newUsed: Number.isFinite(saved.newUsed) ? saved.newUsed : 0 } : { day, used: 0, newUsed: 0 };
    this.spentLogged = null;
    this.touches = new Map(); this.flushTimer = null; // post id → asked-for time not yet written (flushTouches)
    this.ac = new AbortController(); this.started = false; this.stopped = false; this.idleWaiters = [];
    this.stats = { calls: 0, ok: 0, notFound: 0, denied: 0, unparsed: 0, rateLimited: 0, errors: 0, timeouts: 0, tooLarge: 0, badJson: 0, tripped: 0, pruned: 0, touched: 0, touchErrors: 0, pruneDeferred: 0, lastFlushMs: null, maxFlushMs: 0, lastError: null, lastMs: null };
    // Link reading: `linkQueue` the starting posts whose link waits to be resolved (behind `queue`), `linkInFlight` the
    // one being resolved, `links` post id → its link row (least recently used first), and the link reads' own pause.
    this.linkQueue = []; this.linkInFlight = null; this.links = new Map(); this.linkPausedUntil = 0; this.linkBackoffMs = 0; this.linkBad = 0;
    this.linkStats = { calls: 0, posts: 0, articles: 0, websites: 0, pictures: 0, unread: 0, rateLimited: 0, tripped: 0, lastError: null };
    /** X_LINE (lib/x-line.mjs): null when off; told this fetcher's pace and caps. */
    this.line = line && (line.mode === "shadow" || line.mode === "on") ? line.bind({ gapMs: this.gapMs, daily, newDaily, reserve: NEW_RESERVE, now, day: this.budget.day, used: this.budget.used, newUsed: this.budget.newUsed }) : null;
    this.lineLater = false; // on: a wake-up of the pump is set for the end of the link pause
    this.sentAt = -Infinity; // X_LINE: when the last request went out (health line.closeSends)
  }
  #day() { return Math.floor(this.now() / DAY_MS); }
  #nowS() { return Math.floor(this.now() / 1000); }
  #rollDay() { const day = this.#day(); if (day !== this.budget.day) this.budget = { day, used: 0, newUsed: 0 }; }
  #save() { try { this.db?.kvSet("xpostCalls", this.budget); } catch { /* kept in memory */ } }
  /** The day's requests but the New list's, which have a cap of their own: what the low and link shares are counted from. */
  /** How many New reads (`low: "new"`) today's caps still allow, the ones in line counted; Infinity with no cap. */
  newLeft() {
    this.#rollDay();
    const n = this.newDaily > 0 ? this.newDaily - this.budget.newUsed - this.newIds.size : Infinity;
    const all = this.daily > 0 ? this.daily - NEW_RESERVE - this.budget.used - this.newIds.size : Infinity;
    return Math.max(0, Math.min(n, all));
  }
  #others() { return this.budget.used - this.budget.newUsed; }
  #paused() { return this.pausedUntil > this.now(); }
  /** The day's requests are used up (logged once a day). */
  spent() {
    this.#rollDay();
    const s = this.daily > 0 && this.budget.used >= this.daily;
    if (s && this.spentLogged !== this.budget.day) {
      this.spentLogged = this.budget.day; this.#save();
      this.log.info?.(`posts: the day's ${this.daily} post-text requests are spent; linked posts show what is stored until tomorrow (UTC)`);
    }
    return s;
  }
  snapshot() {
    this.#rollDay();
    let cached = this.lru.size;
    try { cached = this.db?.xpostCount() ?? cached; } catch { /* the in-memory count */ }
    return { callsToday: this.budget.used, newUsed: this.budget.newUsed, newDaily: this.newDaily, daily: this.daily, perMin: this.perMin, waiting: this.queue.length, touchesWaiting: this.touches.size, pausedMs: Math.max(0, this.pausedUntil - this.now()), cached, ...this.stats, links: { waiting: this.linkQueue.length, pausedMs: Math.max(0, this.linkPausedUntil - this.now()), ...this.linkStats },
      refusals: { ...this.refusals }, answerMs: pcts(this.answerMs), trips: { ...this.trips },
      retry: { mode: this.retryMode, steps: RETRY_STEPS_MS.map((ms) => ms / 1000), tracked: this.steps.size, ...this.retryStats, savedS: pcts(this.saved, { scale: 1000, keys: ["p50", "p90", "max"] }), savedMinTotal: Math.round(this.saved.reduce((a, b) => a + b, 0) / 600) / 100 },
      line: this.line ? (this.#lineAdvance(), this.line.snapshot(this.now())) : null };
  }
  /** Adds `fn(id)`, told after every stored answer (after `onStored`), in the order added; returns its remover. A listener that throws is logged and the others are still told. */
  addStored(fn) {
    if (typeof fn !== "function") return () => {};
    this.storedListeners.push(fn);
    return () => { const i = this.storedListeners.indexOf(fn); if (i >= 0) this.storedListeners.splice(i, 1); };
  }
  /** Adds `fn(postId, kind, toId, url)`, told after a post's link was read and stored (kind "post" | "article" | "website" | "picture"; `toId` the quoted post or null; `url` an article's or website's label or null); returns its remover. A listener that throws is logged. */
  addLinked(fn) {
    if (typeof fn !== "function") return () => {};
    this.linkedListeners.push(fn);
    return () => { const i = this.linkedListeners.indexOf(fn); if (i >= 0) this.linkedListeners.splice(i, 1); };
  }
  #told(id) {
    for (const fn of [this.onStored, ...this.storedListeners]) {
      if (!fn || this.stopped) continue;
      try { fn(id); } catch (e) { this.log.warn?.(`posts: onStored: ${String(e?.message ?? e).slice(0, 160)}`); }
    }
  }
  /**
   * When a fetch of `id` stops being refused with "retry" (ms), or null when it is not waiting for one. off and shadow: its
   * last failure + RETRY_MS. on: + the id's step for a stepped failure (RETRY_STEPS_MS), and no later than the end of
   * the pause that released it. Read only (the New list waits for it instead of asking every POST_ASK_MS).
   */
  retryAt(id) {
    const failedAt = this.failed.get(id);
    if (failedAt === undefined) return null;
    const flat = failedAt + RETRY_MS;
    return this.retryMode === "on" ? this.#steppedAt(id) ?? flat : flat;
  }
  /** When the steps would let `id` in (shadow's measure; on's rule), or null. */
  #steppedAt(id) {
    const s = this.steps.get(id);
    if (!s) return null;
    const at = s.at + RETRY_STEPS_MS[Math.min(s.n, RETRY_STEPS_MS.length) - 1];
    return s.releaseAt > 0 ? Math.min(at, s.releaseAt) : at;
  }
  /** An ask for `id` refused for `cause` (REFUSAL_CAUSES): counted once per id and cause; the oldest ids go past REFUSED_IDS. */
  #refused(id, cause) {
    const bit = 1 << REFUSAL_CAUSES.indexOf(cause);
    if (bit < 1) return;
    const had = this.refusedIds.get(id) ?? 0;
    if (had & bit) return;
    this.refusedIds.delete(id); this.refusedIds.set(id, had | bit);
    while (this.refusedIds.size > REFUSED_IDS) this.refusedIds.delete(this.refusedIds.keys().next().value);
    this.refusals[cause]++;
  }
  #ring(list, v, max) { list.push(v); if (list.length > max) list.splice(0, list.length - max); }
  /** Starts the hourly prune (the fetches need no start: a want() runs them). */
  start() {
    if (this.started || this.stopped) return this;
    this.started = true;
    this.prune();
    this.pruneTimer = setInterval(() => this.prune(), XPOST_PRUNE_MS); this.pruneTimer.unref?.();
    this.flushTimer = setInterval(() => this.flushTouches(XPOST_FLUSH_MAX), XPOST_FLUSH_MS); this.flushTimer.unref?.();
    return this;
  }
  /** Saves the day's count and ends every wait; no request goes out after this. */
  stop() {
    if (this.stopped) return;
    this.stopped = true; clearInterval(this.pruneTimer); clearInterval(this.flushTimer); this.flushTouches(Infinity); this.queue.length = 0; this.lowIds.clear(); this.newIds.clear(); this.linkQueue.length = 0;
    this.#save(); this.ac.abort(new Error("stopping")); this.#wake();
  }
  /**
   * Writes up to `max` waiting asked-for times (oldest first) in one transaction; returns how many it handled (a row gone
   * or already newer counts as handled; stats.touched counts the rows that moved). A failed write keeps them for the next
   * flush. The write's time is kept (lastFlushMs, maxFlushMs: it runs on a timer, outside the sliced jobs' gauge).
   */
  flushTouches(max = XPOST_FLUSH_MAX) {
    if (!this.touches.size || !this.db) return 0;
    const rows = [];
    for (const e of this.touches) { if (rows.length >= max) break; rows.push(e); }
    const t0 = performance.now();
    let moved = 0;
    try { moved = this.db.xpostTouchMany(rows); } catch (e) { this.stats.touchErrors++; return 0; }
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    this.stats.lastFlushMs = ms; if (ms > this.stats.maxFlushMs) this.stats.maxFlushMs = ms;
    for (const [id, at] of rows) if (this.touches.get(id) === at) this.touches.delete(id);
    this.stats.touched += moved;
    return rows.length;
  }
  #wake() { if (!this.running && !this.queue.length && !this.linkQueue.length) for (const r of this.idleWaiters.splice(0)) r(); }
  /** Resolves when no fetch runs and none waits (tests). */
  idle() { return !this.running && !this.queue.length && !this.linkQueue.length ? Promise.resolve() : new Promise((r) => this.idleWaiters.push(r)); }
  /** Drops rows not asked for XPOST_KEEP_S, then the least recently asked past XPOST_MAX_ROWS; returns how many went. */
  prune() {
    let n = 0;
    // the asked-for times first (the prune goes by them), one capped batch; while more wait (a backlog after a restart,
    // or a failed write) the prune waits for its next hour rather than delete a row that was just asked for
    this.flushTouches();
    if (this.touches.size && !this.stopped) { this.stats.pruneDeferred++; return 0; }
    try {
      n = this.db?.xpostPrune(this.#nowS() - XPOST_KEEP_S, XPOST_MAX_ROWS) ?? 0;
      // a link row goes with its starting post
      if (n) { this.stats.pruned += n; this.lru.clear(); this.links.clear(); this.db?.linkPrune?.(); }
    } catch (e) { this.log.warn?.(`posts: prune failed: ${String(e?.message ?? e).slice(0, 160)}`); }
    for (const [id, at] of this.failed) if (this.now() - at >= RETRY_MS) this.failed.delete(id);
    for (const [id, s] of this.steps) if (this.now() - s.at >= STEP_FORGET_MS) this.steps.delete(id);
    return n;
  }

  // ---------------------------------------------------------------- the store
  #remember(r) {
    this.lru.delete(r.id); this.lru.set(r.id, r);
    while (this.lru.size > XPOST_LRU) this.lru.delete(this.lru.keys().next().value);
  }
  /** The record of `id` from memory, else sqlite; null when nothing is stored. */
  #rec(id) {
    let r = this.lru.get(id);
    if (r) { this.lru.delete(id); this.lru.set(id, r); return r; }
    try { r = this.db?.xpostGet(id) ?? null; } catch { r = null; }
    if (!r) return null;
    r = fromRow(id, r);
    if (!r) return null;
    this.#remember(r);
    return r;
  }
  #put(r) {
    this.#remember(r);
    try { this.db?.xpostSet(r); } catch (e) { this.log.warn?.(`posts: ${r.id} not stored: ${String(e?.message ?? e).slice(0, 160)}`); }
  }
  #drop(id) {
    this.lru.delete(id);
    try { this.db?.xpostDel(id); } catch { /* gone from memory; the row is rechecked when due */ }
  }
  /** Writes the answer for `id` and returns the record it replaced (or null). It was asked for just now. */
  #store(id, state, recheckS, { handle = null, text = null } = {}) {
    const prev = this.#rec(id), nowS = this.#nowS();
    this.failed.delete(id);
    const s = this.steps.get(id);
    if (s) {
      // a stored answer ends the steps; shadow counts what the steps would have saved for an id a refused ask wanted sooner
      this.steps.delete(id);
      if (state === "ok") { this.retryStats.okAfter++; if (s.wouldAt > 0) this.#ring(this.saved, Math.max(0, this.now() - s.wouldAt), SAVED_RING); }
    }
    this.#put({ id, state, handle, text, fetchedAt: nowS, askedAt: nowS, recheckAt: nowS + recheckS });
    return prev;
  }
  /**
   * The stored record of post `id`, `{ id, state: "ok" | "none", handle, text, fetchedAt, askedAt, recheckAt }`
   * (unix s), or null (also for a row the old word check blanked: it is read again). A record due a recheck is still given. Reading it marks the row
   * as asked for (what the prune goes by), at most once per XPOST_TOUCH_S, written by the next flushTouches.
   */
  peek(id) {
    if (!isId(id)) return null;
    const r = this.#rec(id);
    if (!r) return null;
    const nowS = this.#nowS();
    if (nowS - r.askedAt >= XPOST_TOUCH_S) { r.askedAt = nowS; if (this.db) this.touches.set(id, nowS); }
    return r;
  }
  /**
   * The stored record of post `id` as peek gives it, or null, read only: the row is not marked as asked for (no touch,
   * nothing held back from the prune) and memory is not reordered or filled (LORE_FALLBACK shadow counts with it,
   * lib/coinrows.mjs). Memory first, else one primary-key read.
   */
  look(id) {
    if (!isId(id)) return null;
    const m = this.lru.get(id);
    if (m) return m;
    let r = null;
    try { r = this.db?.xpostGet(id) ?? null; } catch { r = null; }
    return fromRow(id, r);
  }
  /** "ok" | "none" from the record; else "wait" while the fetch is in flight or near the head of the line; else "idle" (not being fetched now). */
  state(id) {
    if (!isId(id)) return "idle";
    const r = this.#rec(id);
    if (r) return r.state;
    if (this.inFlight === id) return "wait";
    if (this.line?.mode === "on" && this.line.has(id)) return this.#paused() ? "idle" : "wait";
    const i = this.queue.indexOf(id);
    return i >= 0 && i < WAIT_AHEAD && !this.#paused() ? "wait" : "idle";
  }

  // ---------------------------------------------------------------- the line
  /**
   * Whether a fetch of `id` would be queued now: "ok", or why not. "cached": stored and not due a recheck; "queued":
   * already in line or in flight; "busy": the line is full or a pause is on; "budget": the day's requests are spent;
   * "retry": its last fetch failed less than RETRY_MS ago; "stopped": stopping, or no post id. A `low` request (and
   * every recheck of a stored record) is also refused from half the line ("busy") and half the day ("budget") on, so
   * the posts a family shows first keep the other half. `low: "link"` (a quoted post a link leads to) stops at
   * LINK_SHARE of the day. `reserve` (a full-priority ask that leaves room for others, e.g. Discover's): refused once
   * fewer than `reserve` requests of the day are left, so coin pages and wake-ups keep those. `low: "new"` has limits
   * of its own (NEW_WAITING), and never asks for a post that is stored, due a recheck or not.
   */
  canQueue(id, { low = false, reserve = 0 } = {}) {
    if (this.line?.mode === "on" && (low || reserve > 0)) return this.#lineVerdict(id, fromOf(low))[0];
    return this.#verdict(id, { low, reserve })[0];
  }
  /** canQueue's answer and, for a refusal, its cause for health (REFUSAL_CAUSES; null otherwise). */
  #verdict(id, { low = false, reserve = 0 } = {}) {
    if (this.stopped || !isId(id)) return ["stopped", null];
    const r = this.#rec(id);
    if (r && (low === "new" || r.recheckAt > this.#nowS())) return ["cached", null];
    if (this.inFlight === id || this.queue.includes(id)) return ["queued", null];
    if (this.#paused()) return ["busy", "paused"];
    if (this.queue.length >= MAX_WAITING) return ["busy", "lineFull"];
    if (this.spent()) return ["budget", "budget"];
    const at = this.retryAt(id);
    if (at !== null && this.now() < at) return ["retry", "retry"];
    if (low === "new") {
      if (this.newIds.size >= NEW_WAITING) return ["busy", "newCap"];
      if (this.queue.length >= MAX_WAITING - RESERVE_SLOTS) return ["busy", "lineFull"];
      return (this.daily > 0 && this.budget.used >= this.daily - NEW_RESERVE) || (this.newDaily > 0 && this.budget.newUsed + this.newIds.size >= this.newDaily) ? ["budget", "budget"] : ["ok", null];
    }
    if (low || r) {
      if (this.queue.length >= MAX_WAITING / 2) return ["busy", "lineFull"];
      if (this.daily > 0 && this.#others() >= this.daily / 2) return ["budget", "budget"];
    }
    if (low === "link" && this.daily > 0 && this.#others() >= this.daily * LINK_SHARE) return ["budget", "budget"];
    if (!low && reserve > 0) {
      // Discover's asks leave room in the line too: the last RESERVE_SLOTS places are for coin pages and wake-ups
      if (this.queue.length >= MAX_WAITING - RESERVE_SLOTS) return ["busy", "lineFull"];
      if (this.daily > 0 && this.budget.used >= this.daily - reserve) return ["budget", "budget"];
    }
    return ["ok", null];
  }
  /**
   * canQueue, and on "ok" the id joins the line: a `low` ask at its end, a full-priority one before the first `low` id
   * waiting (so a page's own post is not held behind the low asks already in line); a `low: "new"` one between the two.
   */
  want(id, { low = false, reserve = 0, parent = null } = {}) {
    const lane = !!low || reserve > 0;
    if (this.line?.mode === "on") {
      // X_LINE on: a lane ask waits in the line; a full ask takes an id the line holds into the queue
      if (lane) return this.#lineAsk(id, fromOf(low), { parent });
      if (this.line.has(id) && this.#verdict(id)[0] === "ok") this.line.remove(id);
    }
    let [r, why] = this.#verdict(id, { low, reserve });
    // in line as a low ask: a new launch's ask moves it ahead
    if (low === "new" && r === "queued" && this.lowIds.has(id)) { const i = this.queue.indexOf(id); this.queue.splice(i, 1); r = this.canQueue(id, { low }); if (r === "ok") this.lowIds.delete(id); else { this.queue.splice(i, 0, id); r = "queued"; } }
    if (why) this.#refused(id, why);
    if (r === "retry" && this.retryMode === "shadow") {
      // the steps would have let this ask in: noted once per failure, what a stored answer later is measured from
      const s = this.steps.get(id), at = this.#steppedAt(id);
      if (s && !(s.wouldAt > 0) && at !== null && this.now() >= at) { s.wouldAt = this.now(); this.retryStats.wouldAsk++; }
    }
    if (r === "ok" && this.retryMode === "on" && this.steps.has(id)) this.retryStats.retried++; // an ask of an id still on the steps
    if (r === "ok") {
      // shadow: a full ask takes an id the line holds, as on does (read now, not again by the virtual line)
      if (!lane && this.line?.mode === "shadow" && this.line.has(id)) this.line.remove(id);
      if (low && low !== "new") { this.queue.push(id); this.lowIds.add(id); }
      else { const i = this.queue.findIndex((x) => this.lowIds.has(x) || (!low && this.newIds.has(x))); if (low) this.newIds.add(id); if (i < 0) this.queue.push(id); else this.queue.splice(i, 0, id); }
      this.#pump();
    }
    if (lane && this.line?.mode === "shadow") this.#lineNote(id, fromOf(low), { parent });
    return r;
  }
  async #pump() {
    if (this.running) return;
    this.running = true;
    try {
      // One line, one request at a time, `gapMs` apart: the posts first, a link only when no post waits.
      while ((this.queue.length || this.linkQueue.length || this.#lineOn()) && !this.stopped) {
        if (this.spent()) { this.queue.length = 0; this.lowIds.clear(); this.newIds.clear(); this.linkQueue.length = 0; break; }
        if (!this.queue.length && !this.#lineOn() && this.linkPausedUntil > this.now()) { this.linkQueue.length = 0; break; }
        const at = Math.max(this.lastAt + this.gapMs, this.pausedUntil);
        if (at > this.now()) { await this.sleep(at - this.now(), this.ac.signal); continue; }
        if (this.queue.length) {
          const id = this.queue.shift();
          // X_LINE shadow: a full-priority read takes this slot from the virtual line too
          if (this.line?.mode === "shadow" && !this.lowIds.has(id) && !this.newIds.has(id)) { this.#lineAdvance(); this.line.fullSent(this.now()); }
          this.lowIds.delete(id);
          if (this.newIds.delete(id)) { this.#rollDay(); this.budget.newUsed++; }
          this.inFlight = id; this.lastAt = this.now();
          try { await this.#fetchOne(id); }
          catch (e) { this.log.warn?.(`posts: ${id}: ${String(e?.message ?? e).slice(0, 160)}`); }
          finally { this.inFlight = null; }
          if (!this.stopped && this.lru.has(id)) this.#told(id);
          if (this.line && !this.stopped) this.#lineStored(id);
        } else if (this.linkQueue.length) {
          const id = this.linkQueue.shift();
          this.linkInFlight = id; this.lastAt = this.now();
          try { await this.#fetchLink(id); }
          catch (e) { this.log.warn?.(`posts: link of ${id}: ${String(e?.code ?? e?.name ?? "error").slice(0, 40)}`); }
          finally { this.linkInFlight = null; }
        } else {
          // X_LINE on: no full ask waits; the line gives the next read (or nothing it may read now)
          const a = this.#lineTake();
          if (!a) { this.#lineLater(); break; }
          if (a.skip) { await new Promise((r) => setImmediate(r)); continue; }
          if (a.cls >= 3 && a.mints?.size) { this.#rollDay(); this.budget.newUsed++; } // a launch's; a page's own low read counts toward the day only
          if (a.type === "link") {
            this.linkInFlight = a.id; this.lastAt = this.now();
            try { await this.#fetchLink(a.id); }
            catch (e) { this.log.warn?.(`posts: link of ${a.id}: ${String(e?.code ?? e?.name ?? "error").slice(0, 40)}`); }
            finally { this.linkInFlight = null; }
          } else {
            this.inFlight = a.id; this.lastAt = this.now();
            try { await this.#fetchOne(a.id); }
            catch (e) { this.log.warn?.(`posts: ${a.id}: ${String(e?.message ?? e).slice(0, 160)}`); }
            finally { this.inFlight = null; }
            if (!this.stopped && this.lru.has(a.id)) this.#told(a.id);
            if (!this.stopped) this.#lineStored(a.id);
          }
        }
      }
    } finally { this.running = false; this.#wake(); }
  }

  // ---------------------------------------------------------------- X_LINE (lib/x-line.mjs)
  /** on, and asks wait in the line. */
  #lineOn() { return this.line?.mode === "on" && this.line.size > 0; }
  /** shadow: the virtual clock caught up to now (through the real pauses). */
  #lineAdvance() { if (this.line?.mode === "shadow") this.line.advance(this.now(), { pausedUntil: this.pausedUntil, linkPausedUntil: this.linkPausedUntil }); }
  /** on: the caps by class from today's real counts (null: the tier may read). */
  #lineAllow() {
    this.#rollDay();
    const hiCap = this.daily > 0 && this.budget.used >= this.daily - NEW_RESERVE;
    return { hi: hiCap ? "daily" : null, lo: hiCap ? "daily" : this.newDaily > 0 && this.budget.newUsed >= this.newDaily ? "newDaily" : null, link: !(this.linkPausedUntil > this.now()) };
  }
  /** Whether `id` may be asked through the line: the queue's refusals that still hold (stored, in flight, spent, retry), the line's own room aside. */
  #lineVerdict(id, from) {
    if (this.stopped || !isId(id)) return ["stopped", null];
    const r = this.#rec(id);
    if (r && (from === "new" || from === "words" || r.recheckAt > this.#nowS())) return ["cached", null];
    if (this.inFlight === id || this.queue.includes(id)) return ["queued", null];
    if (this.line.has(id)) return [this.line.wouldImprove(id, from) ? "ok" : "queued", null];
    if (this.spent()) return ["budget", "budget"];
    // a page's own low read (no launch: /api/postfill, a family's other posts) keeps today's rule: never the first half of the day
    if (from === "low" && this.daily > 0 && this.#others() >= this.daily / 2) return ["budget", "budget"];
    const at = this.retryAt(id);
    if (at !== null && this.now() < at) return ["retry", "retry"];
    return ["ok", null];
  }
  /** on: the ask joins the line (or merges into the ask waiting for it, which may move it up a class). */
  #lineAsk(id, from, { mint = null, pair = false, parent = null, at = this.now() } = {}) {
    const [r, why] = this.#lineVerdict(id, from);
    if (why) this.#refused(id, why);
    if (r === "cached") { this.line.cached(); return r; }
    if (r !== "ok" && !(r === "queued" && this.line.has(id))) return r;
    const out = this.line.add(id, { type: "post", mint, pair, from, parent, at });
    if (out === "ok" || out === "queued") this.#pump();
    return out === "ok" && r === "ok" ? "ok" : out === "busy" ? "busy" : "queued";
  }
  /** shadow: the ask is noted in the line as "on" would take it (an id stored already is not: cachedAtAsk). */
  #lineNote(id, from, { mint = null, pair = false, parent = null, at = this.now() } = {}) {
    if (this.stopped || !isId(id)) return;
    this.#lineAdvance();
    const r = this.#rec(id);
    if (r && (from === "new" || from === "words" || r.recheckAt > this.#nowS())) { this.line.cached(); return; }
    this.line.add(id, { type: "post", mint, pair, from, parent, at });
  }
  /** Whether post `id`'s link may be asked through the line (canQueueLink without the link line's room, LINK_SHARE and the link pause: the line holds it through a pause). */
  #linkVerdict(id) {
    if (this.stopped || !isId(id)) return "stopped";
    const rec = this.#rec(id);
    if (!rec || rec.state !== "ok" || !linkCodeOf(rec.text)) return "nolink";
    const l = this.#linkRec(id);
    if (l && (l.kind || !l.nextTryAt)) return "cached";
    if (this.linkInFlight === id || this.line.has(id, "link")) return "queued";
    if (l && l.nextTryAt > this.#nowS()) return "retry";
    if (this.spent()) return "budget";
    return "ok";
  }
  /** The link of post `id` joins the line, at the front of its post's class (on), or is noted there (shadow). */
  #lineLink(id) {
    if (this.line.mode === "shadow") this.#lineAdvance();
    const r = this.#linkVerdict(id);
    if (r !== "ok") return r;
    const out = this.line.add(id, { type: "link", from: "link", at: this.now() });
    if (out === "ok" && this.line.mode === "on") this.#pump();
    return out;
  }
  /** A post read through the line (on), or one the line knows (shadow), was stored: a t.co link in its text is read next, in its class. */
  #lineStored(id) {
    if (!this.line || this.stopped || !this.line.knows(id)) return;
    try { this.#lineLink(id); } catch (e) { this.log.warn?.(`posts: line link of ${id}: ${String(e?.message ?? e).slice(0, 160)}`); }
  }
  /**
   * on: the next ask the line gives that is still worth a request (one stored, queued or put on a retry since it was asked
   * is let go). After LINE_SKIPS let go in one call, `{ skip: true }`: the pump yields a turn and asks again.
   */
  #lineTake() {
    for (let i = 0; i < LINE_SKIPS; i++) {
      const now = this.now(), a = this.line.take(now, this.#lineAllow());
      if (!a) return null;
      if (a.type === "link") { if (this.#linkVerdict(a.id) === "ok") return a; continue; }
      const r = this.#rec(a.id);
      if (r && r.recheckAt > this.#nowS()) continue;
      if (this.inFlight === a.id || this.queue.includes(a.id)) continue;
      const at = this.retryAt(a.id);
      if (at !== null && now < at) continue;
      return a;
    }
    return { skip: true };
  }
  /** on: only links wait and the link reads are paused: the pump is woken once when that pause ends (nothing is sent before). */
  #lineLater() {
    const ms = this.linkPausedUntil - this.now();
    if (this.lineLater || this.stopped || !(ms > 0) || !this.line?.nLink) return;
    this.lineLater = true;
    this.sleep(ms, this.ac.signal).then(() => { this.lineLater = false; if (!this.stopped) this.#pump(); }, () => { this.lineLater = false; });
  }
  /**
   * READ_ALL's words of one launch (lib/read-all.mjs onWords, through index.mjs): its post, when it links one, is asked
   * through the line (on) or noted there (shadow): P1 when another launch shares it, P2 when the mint is hot, P3 for a
   * pair, else P4. Returns the ask's verdict (on), or null. `at` (ms): when the words came (the boot replay: the row's
   * seen time, so the ask still expires on time); now by default.
   */
  noteWords(row, { at = null } = {}) {
    if (!this.line || !row || !isId(row.post_id)) return null;
    const opts = { mint: typeof row.mint === "string" ? row.mint : null, pair: row.kind === "pair", at: Number.isFinite(at) ? Math.min(at, this.now()) : this.now() };
    if (this.line.mode === "on") return this.#lineAsk(row.post_id, "words", opts);
    this.#lineNote(row.post_id, "words", opts);
    return null;
  }
  /**
   * `mint` is being bought now (lib/indexer.mjs: the trend gate passed it or let it in early): its waiting post moves to
   * P2; with none waiting, its stored words (the line's fileOf) are asked again as P2 (nothing is sent for a stored post).
   */
  lineHot(mint) {
    if (!this.line || this.stopped || typeof mint !== "string") return false;
    if (this.line.mode === "shadow") this.#lineAdvance();
    if (this.line.hot(mint)) { if (this.line.mode === "on") this.#pump(); return true; }
    let row = null;
    try { row = this.line.fileOf?.(mint) ?? null; } catch { row = null; }
    if (row?.state === "ok" && isId(row.post_id)) this.noteWords(row);
    return false;
  }
  /** Every fetch waits `wait` ms, or the next step of the doubling pause; the line is emptied (X_LINE keeps its own asks: they go on after the pause, one per `gapMs`). */
  #pause(wait = null) {
    if (wait == null) { this.backoffMs = this.backoffMs ? Math.min(this.backoffMs * 2, XPOST_PAUSE_MAX_MS) : XPOST_PAUSE_MS; wait = this.backoffMs; }
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + wait);
    this.queue.length = 0; this.lowIds.clear(); this.newIds.clear(); this.linkQueue.length = 0;
    return wait;
  }
  /** A parsed post or a 404: the endpoint is answering, the run of failed answers is over. */
  #good() { this.bad = 0; this.badRows = []; this.backoffMs = 0; this.runCauses = []; this.runIds = []; }
  /**
   * `id` is not queued again for RETRY_MS; a `cause` in STEPPED_CAUSES (POST_RETRY shadow / on) also counts its step,
   * any other cause takes the id off the steps (the flat wait).
   */
  #fail(id, cause = null) {
    this.failed.delete(id); this.failed.set(id, this.now());
    while (this.failed.size > FAILED_MAX) this.failed.delete(this.failed.keys().next().value);
    if (this.retryMode === "off") return;
    if (!STEPPED_CAUSES.includes(cause)) { this.steps.delete(id); return; }
    const s = this.steps.get(id) ?? { n: 0, at: 0, first: this.now(), releaseAt: 0, wouldAt: 0 };
    s.n++; s.at = this.now(); s.releaseAt = 0; s.wouldAt = 0;
    this.steps.delete(id); this.steps.set(id, s);
    while (this.steps.size > FAILED_MAX) this.steps.delete(this.steps.keys().next().value);
    this.retryStats.stepped++;
  }
  /**
   * An answer that suggests the endpoint itself is failing. The BREAK_AFTER-th in a row trips the breaker: the "none"
   * rows written in the run are taken back, newest first, so an id answered twice ends as it was before the run (what
   * a row replaced is put back; a failing endpoint leaves nothing stored), their ids wait RECHECK_DENIED_S (so the same few cannot trip it again and again), and the fetches
   * pause (`paused`: this answer, a 429, set its own pause already). The run then starts again from zero, so after the
   * pause it takes BREAK_AFTER more to pause again; the pause keeps doubling until #good.
   */
  #badAnswer(paused = false, cause = "other") {
    this.runCauses.push(cause);
    if (++this.bad < BREAK_AFTER) return;
    for (const { id, prev } of this.badRows.reverse()) { if (prev) this.#put(prev); else this.#drop(id); this.#fail(id, "unparsed"); this.failed.set(id, this.now() + RECHECK_DENIED_S * 1000 - RETRY_MS); }
    const n = this.bad, causes = this.runCauses, ids = this.runIds;
    this.bad = 0; this.badRows = []; this.runCauses = []; this.runIds = [];
    this.stats.tripped++;
    // the trip's cause: the most frequent in the run (the last answer's on a tie)
    const by = new Map(); for (const c of causes) by.set(c, (by.get(c) ?? 0) + 1);
    let top = cause; for (const [c, k] of by) if (k > (by.get(top) ?? 0)) top = c;
    if (top in this.trips) this.trips[top]++;
    const wait = paused ? this.pausedUntil - this.now() : this.#pause();
    // POST_RETRY: a run of timeouts and network errors (5xx too) says nothing of its posts: once the pause ends, each id
    // that failed in it may be asked once more (on), or is counted as such (shadow)
    if (this.retryMode !== "off" && causes.length && causes.every((c) => STEPPED_CAUSES.includes(c))) {
      for (const id of new Set(ids)) {
        const s = this.steps.get(id);
        if (!s) continue;
        if (this.retryMode === "on") { s.releaseAt = this.pausedUntil; this.retryStats.released++; } else this.retryStats.wouldRelease++;
      }
    }
    this.log.warn?.(`posts: ${n} answers in a row failed (${this.stats.lastError ?? "?"}); no post text is fetched for ${Math.round(wait / 1000)} s`);
  }
  #transient(id, stat, message, cause) {
    this.stats[stat]++; this.stats.lastError = message;
    this.retryStats.failed++;
    this.#fail(id, cause);
    this.runIds.push(id);
    this.#badAnswer(false, cause);
  }

  async #fetchOne(id) {
    this.#rollDay();
    if (this.line) { this.line.sent(this.now() - this.sentAt); this.sentAt = this.now(); }
    this.budget.used++; this.stats.calls++;
    if (this.budget.used % SAVE_EVERY === 0) this.#save();
    const url = `${XPOST_URL}?url=${encodeURIComponent(postUrl(id))}&omit_script=1&dnt=1`;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const t0 = this.now();
    let res, text = null;
    try {
      res = await this.fetch(url, { headers: { accept: "application/json", "user-agent": "spore-posts/1" }, redirect: "error", signal: AbortSignal.any([timeout, this.ac.signal]) });
      if (res.status === 200) text = await readText(res, XPOST_MAX_BYTES);
      else res.body?.cancel?.().catch(() => {});
    } catch (e) {
      this.stats.lastMs = this.now() - t0;
      if (this.stopped) return;
      this.#ring(this.answerMs, this.stats.lastMs, ANSWER_RING);
      if (e?.tooLarge) return this.#transient(id, "tooLarge", `answer over ${XPOST_MAX_BYTES} bytes`, "tooLarge");
      if (timeout.aborted) return this.#transient(id, "timeouts", `no answer within ${this.timeoutMs} ms`, "timeout");
      return this.#transient(id, "errors", `unreachable: ${String(e?.message ?? e).slice(0, 160)}`, "network");
    } finally { this.spent(); }
    this.stats.lastMs = this.now() - t0;
    if (!this.stopped) this.#ring(this.answerMs, this.stats.lastMs, ANSWER_RING);
    if (this.stopped) return;
    const { status } = res;
    if (status === 404) { this.stats.notFound++; this.#store(id, "none", RECHECK_GONE_S); return this.#good(); }
    if (status === 429) {
      this.stats.rateLimited++;
      const ra = Number(res.headers?.get?.("retry-after"));
      const wait = this.#pause(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, XPOST_PAUSE_MAX_MS) : null);
      this.stats.lastError = `429: every request waits ${Math.round(wait / 1000)} s`;
      return this.#badAnswer(true, "rateLimited");
    }
    let post = null;
    if (status === 200) {
      let body;
      try { body = JSON.parse(text); } catch { return this.#transient(id, "badJson", "not JSON", "badJson"); }
      post = parseOembed(body, id);
    } else if (status === 401 || status === 403) {
      // X refuses this one post (protected, withheld): nothing to show, asked again sooner than a 404. It says nothing
      // about the endpoint, so the breaker's run is left as it is and the row stays whatever comes next.
      this.stats.denied++; this.stats.lastError = `HTTP ${status}`;
      this.#store(id, "none", RECHECK_DENIED_S);
      return;
    } else return this.#transient(id, "errors", `HTTP ${status}`, status >= 500 && status <= 599 ? "http5xx" : "httpOther");
    if (!post) {
      // A 200 that is not this post: stored like a refusal, and taken back if the breaker trips in this run.
      this.stats.unparsed++; this.stats.lastError = "an answer that is not the post";
      this.badRows.push({ id, prev: this.#store(id, "none", RECHECK_DENIED_S) });
      return this.#badAnswer(false, "unparsed");
    }
    const at = postTime(id, this.now());
    this.#store(id, "ok", at != null && this.#nowS() - at < RECHECK_YOUNG_S ? RECHECK_NEW_S : RECHECK_OLD_S, { handle: post.handle, text: post.text });
    this.stats.ok++;
    this.#good();
  }

  // ---------------------------------------------------------------- link reading
  /** The link row of starting post `id` from memory, else sqlite: `{ postId, kind, toId, host, tries, nextTryAt, at }`, or null when its link was never read. */
  #linkRec(id) {
    let r = this.links.get(id);
    if (r !== undefined) { this.links.delete(id); this.links.set(id, r); return r; }
    try { r = this.db?.linkGet?.(id) ?? null; } catch { r = null; }
    if (r && r.kind != null && (!LINK_KINDS.includes(r.kind) || (r.kind === "post" && !isId(r.toId)))) r = null; // a row this build cannot read: as never read
    this.#linkRemember(id, r);
    return r;
  }
  #linkRemember(id, r) {
    this.links.delete(id); this.links.set(id, r);
    while (this.links.size > LINK_LRU) this.links.delete(this.links.keys().next().value);
  }
  #linkPut(row) {
    this.#linkRemember(row.postId, row);
    try { this.db?.linkSet?.(row); } catch (e) { this.log.warn?.(`posts: link of ${row.postId} not stored (${e?.code ?? "error"})`); }
  }
  /**
   * What the stored text of post `id` links, from what is stored (never a request): `{ state, kind, toId, host }`, and
   * `url` (the address as a label, lib/xposts.mjs urlLabelOf) for an article or website read since the column came.
   * state "none": no stored post, or its text has no link; "ok" with `kind` "post" (`toId`: the quoted post),
   * "article", "website" or "picture" (`host`: where it points; a text with attached media and no link is a "picture"
   * without any request); "wait": it has a t.co link that was never read; "unread": the link could not be read (it is
   * tried again after 10 min, 1 h and 6 h, then left; `retry`: another try is still scheduled).
   */
  linkOf(id) {
    const none = { state: "none", kind: null, toId: null, host: null };
    if (!isId(id)) return none;
    const rec = this.#rec(id);
    if (!rec || rec.state !== "ok") return none;
    if (!linkCodeOf(rec.text)) return hasPicture(rec.text) ? { state: "ok", kind: "picture", toId: null, host: null } : none;
    const l = this.#linkRec(id);
    if (!l) return { ...none, state: "wait" };
    if (l.kind) return l.url ? { state: "ok", kind: l.kind, toId: l.toId ?? null, host: l.host ?? null, url: l.url } : { state: "ok", kind: l.kind, toId: l.toId ?? null, host: l.host ?? null };
    return { ...none, state: "unread", retry: l.nextTryAt > 0 };
  }
  /**
   * Whether a read of post `id`'s link would be queued now: "ok", or why not. "nolink": no stored post or no t.co link
   * in its text; "cached": read already, or given up; "queued"; "retry": its last read failed and its next try is not
   * due; "busy": the link line is full or a pause is on; "budget": LINK_SHARE of the day's requests are used (link reads never
   * take the rest: it is the posts'); "stopped".
   */
  canQueueLink(id) {
    if (this.line?.mode === "on") return this.#linkVerdict(id);
    if (this.stopped || !isId(id)) return "stopped";
    const rec = this.#rec(id);
    if (!rec || rec.state !== "ok" || !linkCodeOf(rec.text)) return "nolink";
    const l = this.#linkRec(id);
    if (l && (l.kind || !l.nextTryAt)) return "cached";
    if (this.linkInFlight === id || this.linkQueue.includes(id)) return "queued";
    if (l && l.nextTryAt > this.#nowS()) return "retry";
    if (this.linkQueue.length >= MAX_WAITING / 2 || this.#paused() || this.linkPausedUntil > this.now()) return "busy";
    if (this.spent() || (this.daily > 0 && this.#others() >= this.daily * LINK_SHARE)) return "budget";
    return "ok";
  }
  /** canQueueLink, and on "ok" the post's link joins the line (behind the posts). */
  wantLink(id) {
    if (this.line?.mode === "on") return this.#lineLink(id);
    const r = this.canQueueLink(id);
    if (r === "ok") { this.linkQueue.push(id); this.#pump(); }
    if (this.line?.mode === "shadow") this.#lineLink(id);
    return r;
  }
  /** The link reads (only they) wait `wait` ms, or the next step of their own doubling pause; their line is emptied. */
  #linkPause(wait = null) {
    if (wait == null) { this.linkBackoffMs = this.linkBackoffMs ? Math.min(this.linkBackoffMs * 2, XPOST_PAUSE_MAX_MS) : XPOST_PAUSE_MS; wait = this.linkBackoffMs; }
    this.linkPausedUntil = Math.max(this.linkPausedUntil, this.now() + wait);
    this.linkQueue.length = 0;
    return wait;
  }
  /** A link read that gave no usable redirect: the try is counted and the next one scheduled (LINK_RETRY_S), then none. */
  #linkFailed(id, why) {
    const prev = this.#linkRec(id), tries = (prev?.tries ?? 0) + 1, nowS = this.#nowS(), wait = LINK_RETRY_S[tries - 1];
    this.#linkPut({ postId: id, kind: null, toId: null, host: null, tries, nextTryAt: wait ? nowS + wait : 0, at: nowS });
    this.linkStats.unread++; this.linkStats.lastError = why;
    if (++this.linkBad >= LINK_BREAK_AFTER) {
      const n = this.linkBad, ms = this.#linkPause();
      this.linkBad = 0; this.linkStats.tripped++;
      this.log.warn?.(`posts: ${n} link reads in a row failed (${why}); no link is read for ${Math.round(ms / 1000)} s (post texts go on)`);
    }
  }
  /**
   * One request to https://t.co/<code> for the last link of post `id`'s stored text, redirects not followed: the status
   * and the Location header are all that is read (the body is let go unread). What the Location leads to is stored
   * (classifyTarget); a quoted post is then asked for through the embed line like any post. Counts toward the day.
   */
  async #fetchLink(id) {
    const rec = this.#rec(id), code = rec?.state === "ok" ? linkCodeOf(rec.text) : null;
    if (!code) return;
    this.#rollDay();
    if (this.line) { this.line.sent(this.now() - this.sentAt); this.sentAt = this.now(); }
    this.budget.used++; this.stats.calls++; this.linkStats.calls++;
    if (this.budget.used % SAVE_EVERY === 0) this.#save();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let res;
    try {
      res = await this.fetch(`${TCO_URL}${code}`, { headers: { "user-agent": "spore-posts/1" }, redirect: "manual", signal: AbortSignal.any([timeout, this.ac.signal]) });
      res.body?.cancel?.().catch(() => {});
    } catch {
      if (this.stopped) return;
      return this.#linkFailed(id, timeout.aborted ? "timeout" : "unreachable");
    } finally { this.spent(); }
    if (this.stopped) return;
    const status = Number(res?.status);
    if (status === 429) {
      // t.co asks us to slow down: the link reads wait (not a try of this link; it is asked again after the pause)
      this.linkStats.rateLimited++;
      const ra = Number(res.headers?.get?.("retry-after"));
      const ms = this.#linkPause(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, XPOST_PAUSE_MAX_MS) : null);
      this.linkStats.lastError = `429: link reads wait ${Math.round(ms / 1000)} s`;
      return;
    }
    let loc = null;
    try { loc = status >= 300 && status < 400 ? res.headers?.get?.("location") ?? null : null; } catch { loc = null; }
    const to = loc ? classifyTarget(loc, id) : null;
    if (!to) return this.#linkFailed(id, `HTTP ${Number.isInteger(status) ? status : "?"} without a usable redirect`);
    this.linkBad = 0; this.linkBackoffMs = 0;
    const prev = this.#linkRec(id);
    const url = to.url ?? null;
    this.#linkPut({ postId: id, kind: to.kind, toId: to.kind === "post" ? to.id : null, host: to.kind === "post" ? null : to.host, url, tries: (prev?.tries ?? 0) + 1, nextTryAt: 0, at: this.#nowS() });
    for (const fn of this.linkedListeners) { try { fn(id, to.kind, to.kind === "post" ? to.id : null, url); } catch (e) { this.log.warn?.(`posts: onLinked: ${String(e?.message ?? e).slice(0, 160)}`); } }
    this.linkStats[to.kind === "post" ? "posts" : to.kind === "article" ? "articles" : to.kind === "picture" ? "pictures" : "websites"]++;
    if (to.kind === "post") this.want(to.id, { low: "link", parent: id }); // the quoted post's text; nothing is sent when it is stored already (X_LINE: it inherits this post's class)
  }
  /**
   * The post that starting post `id` quotes, for the post lines: `{ state, kind, host, quoted, chain }`.
   * - state "none": the post has no link. "ok": the link was read; `kind` says what it leads to ("post", "article",
   *   "website", "picture"), and for a post that can be shown `quoted` is `{ id, handle, text, at }` (`at` from its id).
   * - "wait": the link, or the quoted post's text, is still to be read. "unread": it could not be read (for now);
   *   `retry` then says whether another try is scheduled (a link with tries left, a quoted post whose fetch failed
   *   a moment ago), so a caller may wait for it. A quoted post that is gone or withheld has none.
   * - `chain`: the post the quoted post itself quotes, `{ id, handle, text, at }`, ONLY when both its link row and its
   *   text are stored already (the quoted post is a starting post we hold too); nothing is ever fetched for it.
   * With `queue` (the default) a link not read yet, one whose retry is due, and a quoted post without stored text are
   * asked for (`low: "link"`: the shared line, LINK_SHARE of the day); without it nothing is queued.
   */
  quoteOf(id, { queue = true } = {}) {
    const out = { state: "none", kind: null, host: null, quoted: null, chain: null, retry: false };
    if (!isId(id)) return out;
    const l = this.linkOf(id);
    out.state = l.state; out.kind = l.kind; out.host = l.host; out.retry = l.state === "unread" && l.retry === true;
    if (l.state === "wait" || l.state === "unread") { if (queue) this.wantLink(id); return out; }
    if (l.kind !== "post" || !isId(l.toId)) return out;
    const shown = (pid) => { const r = this.peek(pid); return r && r.state === "ok" && r.handle && typeof r.text === "string" ? { id: pid, handle: r.handle, text: r.text, at: postTime(pid, this.now()) } : null; };
    if (!this.peek(l.toId)) {
      const w = queue ? this.want(l.toId, { low: "link", parent: id }) : this.canQueue(l.toId, { low: "link" });
      out.state = w === "retry" || w === "stopped" ? "unread" : "wait"; out.retry = w === "retry";
      return out;
    }
    if (queue) this.want(l.toId, { low: "link", parent: id }); // a recheck that is due
    out.quoted = shown(l.toId);
    if (!out.quoted) { out.state = "unread"; return out; }
    const l2 = this.#linkRec(l.toId);
    if (l2?.kind === "post" && isId(l2.toId) && l2.toId !== id && l2.toId !== l.toId) out.chain = shown(l2.toId);
    return out;
  }
}
