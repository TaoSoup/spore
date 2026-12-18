// New launches for Discover (GET /api/new, NEW_VIEW=on; docs/NEW-VIEW-SPEC.md 3.4): the tracked coins created in the last
// hour with a market cap of FLOOR_MCAP or more, as the same coin rows the story cards carry (lib/coinrows.mjs listRow),
// one card per name or linked X post. Built from the coin rows' own snapshot, so at most once every 5 s for everybody,
// in slices (lib/sliced.mjs); while a build runs the last body is served (as /api/stories). Nothing here reads the chain
// but the reward read of the coins it lists (lib/rewards.mjs note, its own public RPC). Nothing is left out for its wording.
// Headers at once (docs/NEW-VIEW-SPEC.md 7): the linked post of a launch at POST_MCAP or more is asked for when it gets there
// (lib/xposts.mjs `low: "new"`, inside X's keyless embed API's day), with the page open or not; a listed coin at that cap with
// enough buyers is offered to the tagger as a page coin; and while the list is read, a post, a model's line or a coin's
// details arriving for a listed coin builds and announces it as a crossing does.
// The holder counts are asked for before the rows are made and given HOLDERS_WAIT_MS: after a start, or when nobody read
// the list for a while, the first body would have none, and the page's 5-holder minimum would show an empty list.
// While the page is read (an ask in the last WATCH_MS), a new launch whose live trade takes it over one of the page's market
// cap minimums (STEPS) is built at once, not at the next ask, and announced on the event stream (`newcoins`): the page then
// reads the list again. At most one such build every NUDGE_GAP_MS, however many coins cross.
// A card also names the launches of its names that are not listed (`copies`), so the page can show them on request.
// POST_PUSH (`push`, lib/post-push.mjs; default shadow): a header also waits for things the last build did not know it
// waited for: the post of a coin asked for between two builds (at a crossing, before it was listed), details that a
// hurried read brought for such a coin, and a listed coin's site text (LORE_SITE). on: each of them builds and announces
// the list as a post does (the same #nudge, at most one build every NUDGE_GAP_MS, only while the list is read); shadow:
// counted in health `newView.push` only; off: neither. POST_RETRY on (lib/xposts.mjs retryAt): a post refused with
// "retry" is asked again when its retry is due, not every POST_ASK_MS. Health `newView.headerLag` (lib/header-lag.mjs,
// always): how long each stage of a listed coin's header took after its launch.
import { performance } from "node:perf_hooks";
import { runSliced } from "./sliced.mjs";
import { twinPart } from "./stories.mjs";
import { headerLine, linkFact, newStoryLine, nameOnly } from "./coin-lines.mjs";
import { postOf } from "./narrative.mjs";
import { STALE_MS, STALE_SNAP_MAX_MS, TF_KEYS } from "./coinrows.mjs";
import { PublicKey } from "./sdk.mjs";
import { siteUrlOf } from "./site-meta.mjs";
import { HeaderLag } from "./header-lag.mjs";
/** Whether `o[key]` is a string with something in it (a stored post's text, details' description): words for a header. */
const hasText = (o, key = "text") => typeof o?.[key] === "string" && o[key].trim() !== "";
import { NO_STORY_TOLD, NO_STORY_TOLD_YET } from "./lore.mjs";

export const NEW_TF = "5m", WINDOW_S = 3600, FLOOR_MCAP = 2_500;
/** `missed` (health): launches the trend gate still watches with this market cap and this many holding wallets. */
export const MISSED_MCAP = 4_000, MISSED_HOLDERS = 5;
/** A card that left the list keeps its key and its place for this long (ms). */
export const CARD_KEEP_MS = 10 * 60_000;
/** How long a build waits for the holder counts of its coins (ms); what is not counted by then comes with the next one. */
export const HOLDERS_WAIT_MS = 3_000;
/** The page's market cap minimums (web/src/lib/discover-new.ts MIN_MCAPS): crossing one upwards announces the coin. */
export const STEPS = [2_500, 4_000, 10_000];
/** The list counts as read for this long after an ask (ms); one announced build at most every NUDGE_GAP_MS, NUDGE_SETTLE_MS after the trade; one coin at the same minimum at most every NUDGE_COIN_MS. */
export const WATCH_MS = 45_000, NUDGE_GAP_MS = 2_000, NUDGE_SETTLE_MS = 150, NUDGE_COIN_MS = 6_000;
/** A launch's linked post is read from this market cap on, asked for again at most every POST_ASK_MS while it is refused; it and its line are the page's default minimum's business. */
export const POST_MCAP = 4_000, POST_ASK_MS = 6_000, POST_NONE_MS = 10 * 60_000;
/** NEW_POST_MCAP below POST_MCAP: a launch under POST_MCAP is asked for only while more than this many of the day's New reads are left, kept for the launches over it. */
export const LOW_POST_KEEP = 500;
/** A card names at most this many unlisted launches (`copies`); `copiesN` counts them all. */
export const COPIES_MAX = 20;
/** POST_PUSH's extra waits (posts asked between builds, hurried details) kept at most, the oldest first out. */
export const PUSH_WAIT_MAX = 2_000;
const newCap = (cap) => ({ cap, at: STEPS.map(() => -Infinity) });
/** Whether a card shows a header of words (as the page reads it, lib/web discover-new.ts newLine): its line, or a coin's model line or quote; not the honest words. */
export function realHeader(card) {
  const ok = (l) => !!l && typeof l === "object" && l.happened !== NO_STORY_TOLD && l.happened !== NO_STORY_TOLD_YET;
  if (ok(card?.line)) return true;
  return (card?.coins ?? []).some((r) => r?.storyLine && r.storyLine.source !== "name" && (r.storyLine.by === "model" || r.storyLine.quote === true) && ok(r.storyLine));
}
/** Adds `v` to the set at `k` of a map kept to `max` keys (the oldest go). */
const addCapped = (map, k, v, max) => { let s = map.get(k); if (!s) { s = new Set(); map.set(k, s); while (map.size > max) map.delete(map.keys().next().value); } s.add(v); };
const WHOLE = 1e6; // one token, base units
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * The groups of `rows`: the same normalised name (twinPart) or the same linked post (`postOf(row)`) is one; a name with no
 * letter or digit joins nothing. STORY_CARDS=on (lib/story-cards.mjs): `storyOf(row)`, the row's story index id or null, is
 * a third key (x:); without it the groups are exactly as before.
 */
export function groupNew(rows, postOf = () => null, storyOf = null) {
  const up = rows.map((_, i) => i), first = new Map();
  const root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  rows.forEach((r, i) => {
    const n = twinPart(r.name), p = postOf(r), x = storyOf ? storyOf(r) : null;
    for (const k of [n && `n:${n}`, p && `p:${p}`, x != null && `x:${x}`]) { if (!k) continue; const j = first.get(k); if (j === undefined) first.set(k, i); else up[root(i)] = root(j); }
  });
  const by = new Map();
  rows.forEach((r, i) => { const k = root(i); if (!by.has(k)) by.set(k, []); by.get(k).push(r); });
  return [...by.values()];
}

/**
 * Keys and places of the cards, kept while they live: a group takes over the card that has its key coin, else one it
 * shares a coin with (its key coin fell below the floor), the oldest first; a new card's key is its oldest coin's mint
 * and its place the time of its newest coin now, which a coin joining later does not change.
 */
export class CardMemory {
  constructor() { this.cards = new Map(); } // key → { key, order, born, seen (ms), mints }
  assign(groups, nowMs) {
    for (const [k, e] of this.cards) if (nowMs - e.seen > CARD_KEEP_MS) this.cards.delete(k);
    const old = [...this.cards.values()].sort((a, b) => a.born - b.born), taken = new Set(), out = new Array(groups.length).fill(null);
    const sets = groups.map((g) => new Set(g.map((r) => r.mint)));
    const claim = (test) => sets.forEach((s, i) => { if (out[i]) return; const e = old.find((x) => !taken.has(x.key) && test(x, s)); if (e) { taken.add(e.key); out[i] = e; } });
    claim((e, s) => s.has(e.key));
    claim((e, s) => [...e.mints].some((m) => s.has(m)));
    groups.forEach((g, i) => {
      const o = g.reduce((a, b) => (b.createdAt < a.createdAt || (b.createdAt === a.createdAt && b.mint < a.mint) ? b : a));
      const e = out[i] ??= { key: o.mint, order: Math.max(...g.map((r) => r.createdAt)), born: nowMs };
      e.seen = nowMs; e.mints = sets[i]; this.cards.set(e.key, e);
    });
    return out.map((e) => ({ key: e.key, order: e.order }));
  }
}

/**
 * Runs the line code a few times on made-up texts, once, before the server answers anything: its regular expressions are
 * compiled on first use (once for Latin text, once for any other, again when they get hot), and met cold inside a build
 * one coin's line took up to 27 ms (measured Dec 13 2026).
 */
export function warmLines() {
  const texts = ["The first dog to walk across Nevada on its own, as told by a ranger in Reno last week", "A cat – the “mayor” of a small town – naps on the city hall desk 🐈 every day https://example.com/a @mayor $CAT", "東京の駅で毎朝電車を待つ犬の話 told by the station staff every single morning"];
  for (let i = 0; i < 4; i++) for (const t of texts) for (const f of [{ description: t }, { post: t }]) newStoryLine(null, { name: i % 2 ? "Mayor Cat" : "駅の犬 Dog", symbol: "CAT", ...f });
  for (let i = 0; i < 4; i++) linkFact({ meta: { website: "https://example.com/a" } });
}

export class NewCoins {
  /** `model`: the index; `rows`: its CoinRows (with the rewards and the holder book attached as `facts`); `gate`: () → lib/trend-gate.mjs TrendGate or null; `details`: lib/meta.mjs MetaFetcher; `older`: lib/older-names.mjs OlderNames or null. */
  constructor({ model, rows = model?.coinRows, gate = () => null, hub = null, posts = null, narr = null, details = null, older = null, gapMs = NUDGE_GAP_MS, settleMs = NUDGE_SETTLE_MS, announcePromoted = false, postMcap = POST_MCAP, push = "off", lagSince = null, now = Date.now, log = console, later = (ms, fn) => { const t = setTimeout(fn, ms); t.unref?.(); return t; } } = {}) {
    this.model = model; this.rows = rows; this.gate = gate; this.hub = hub; this.posts = posts; this.narr = narr; this.details = details; this.older = older; this.gapMs = gapMs; this.settleMs = settleMs; this.announcePromoted = announcePromoted; this.postMcap = postMcap; this.now = now; this.log = log; this.later = later;
    // live crossings: mint → { cap: its cap in the last list built (0: not in it), at: per step, when it was last announced (ms) }, the last ask, the pending and the last announced build
    this.caps = new Map(); this.askedAt = -Infinity; this.timer = null; this.nudgedAt = -Infinity; this.stopped = false;
    // headers: mint → when its post may be asked for again (ms; Infinity: answered), and what the last list waits for: post id → its mints, metadata uri → its mint; `listed`: its mints; `reread`: the ones the tagger was told of
    this.postAt = new Map(); this.waitPosts = new Map(); this.waitMeta = new Map(); this.listed = new Set(); this.reread = new Set();
    this.groups = null; // lib/group-rows.mjs GroupRows (GROUP_ROWS=on, index.mjs): puts `group` on each card
    this.woke = null;   // lib/og-woke.mjs OgWoke (OG_WOKE=shadow|on, index.mjs): sees every stored live trade first
    this.storyCards = null; // lib/story-cards.mjs StoryCards (STORY_CARDS=shadow|on, index.mjs): the x: key and `story` of each card
    this.hit = null; this.job = null; this.memory = new CardMemory(); this.names = new WeakMap(); this.q = null;
    this.stats = { builds: 0, lastMs: 0, maxSliceMs: 0, cards: 0, coins: 0, launched: null, missed: null, errors: 0, holdersLate: 0, nudges: 0, headers: null, postAsked: 0, postRefused: { budget: 0, busy: 0, retry: 0 }, postLowPaused: false, nudgesText: 0, promoted: 0, postRetryWaits: 0 };
    // POST_PUSH: "off" | "shadow" | "on"; what else a header waits for: post id → mints asked between builds, details uri → mint
    // read in a hurry, site url → mints (the last build's, LORE_SITE: `sites` is lib/site-meta.mjs SiteMeta, set by index.mjs)
    this.push = ["off", "shadow", "on"].includes(push) ? push : "off";
    this.asked = new Map(); this.hurried = new Map(); this.waitSites = new Map(); this.sites = null;
    this.pushStats = { would: { postBetween: 0, details: 0, site: 0 }, nudged: 0 };
    this.lag = new HeaderLag({ since: lagSince ?? this.now() }); // health headerLag: coins launched since the server started (tests pass 0)
  }

  /** The body, built when the snapshot moved on; with `stale` the last one is served while its rebuild runs (CoinRows.stories). */
  async serve({ stale = false } = {}) {
    if (stale) this.askedAt = this.now(); // a page's ask (the HTTP route)
    const body = await this.#serve(stale);
    if (stale && this.woke) this.woke.served(body); // OG_WOKE: the lag to the page's read (it catches nothing: O(rows placed))
    return body;
  }
  #serve(stale) {
    const hit = this.hit;
    if (hit && hit.snap === this.rows.current()) return hit.body;
    const job = this.#run(), now = this.now();
    if (stale && hit && now - hit.builtAt < STALE_MS && now - hit.snap.at < STALE_SNAP_MAX_MS) return hit.body;
    return job;
  }
  stop() { this.stopped = true; clearTimeout(this.timer); this.timer = null; this.woke?.stop(); this.groups?.stop(); }

  /** A live trade (model.recordTrade): O(1). A launch of the last hour that is over one of STEPS while the last list built has it under is announced. */
  record(t) {
    if (this.woke) this.woke.trade(t); // OG_WOKE: every trade, before the early returns below (it catches its own faults)
    const now = this.now(), watched = !!this.hub && now - this.askedAt <= WATCH_MS;
    if (this.stopped || !(t?.priceUsd > 0) || (!watched && !this.posts)) return;
    const c = this.model.coins.get(t.mint);
    if (!c?.tracked || !(c.createdAt > now / 1000 - WINDOW_S)) return;
    const ask = !!this.posts && now >= (this.postAt.get(t.mint) ?? -Infinity);
    if (!watched && !ask) return;
    const cap = this.rows.capAt(c, t.priceUsd);
    if (cap === null) return;
    if (ask && this.#readsPost(cap)) this.#askPost(c, now);
    if (watched) this.#crossed(t.mint, cap, now);
  }
  /**
   * The trend gate promoted `mint` (lib/indexer.mjs #promote): the trades it kept were stored without record(), so the
   * coin would be said only at its next live trade. With `announcePromoted` it is said now, as a crossing is.
   */
  promoted(mint) {
    const now = this.now();
    if (!this.announcePromoted || this.stopped || !this.hub || now - this.askedAt > WATCH_MS) return;
    const c = this.model.coins.get(mint);
    if (!c?.tracked || !(c.createdAt > now / 1000 - WINDOW_S)) return;
    const cap = this.rows.capAt(c, this.model.priceOf(mint)?.priceUsd ?? null);
    if (cap === null) return;
    if (this.#readsPost(cap)) this.#askPost(c, now);
    if (this.#crossed(mint, cap, now)) this.stats.promoted++;
  }
  /** `mint` is at `cap` now: announced when that is over one of STEPS and the last list built has it under; whether it was. */
  #crossed(mint, cap, now) {
    let e = this.caps.get(mint);
    if (!e) this.caps.set(mint, e = newCap(0));
    // Against the list, not the trade before: a coin that dips as the list is built and comes back is still said. The wait is
    // the step's own: a coin hovering at $4k is said once in a while, one that goes on to $10k at once.
    let say = false;
    STEPS.forEach((s, i) => { if (e.cap < s && cap >= s && now - e.at[i] >= NUDGE_COIN_MS) { e.at[i] = now; say = true; } });
    if (say) this.#nudge();
    return say;
  }
  /**
   * Whether the post of a launch at market cap `cap` is read: from postMcap (NEW_POST_MCAP) on; under POST_MCAP only while
   * more than LOW_POST_KEEP of the day's New reads are left (lib/xposts.mjs newLeft), so the bigger launches keep theirs.
   */
  #readsPost(cap) {
    if (!(cap >= this.postMcap)) return false;
    if (cap >= POST_MCAP) return true;
    this.stats.postLowPaused = this.posts?.newLeft?.() <= LOW_POST_KEEP;
    return !this.stats.postLowPaused;
  }
  /** Asks for the post `c` links, unless it was answered or asked for a moment ago; its details may not be read yet, so it is looked at again. */
  #askPost(c, now = this.now()) {
    // a coin let in early (TREND_EARLY) too: the list shows it, and most of them never pass; only the tagger's time waits for that
    if (!this.posts || now < (this.postAt.get(c.mint) ?? -Infinity)) return;
    let at = now + POST_ASK_MS;
    try {
      const meta = this.model.metaFor(c), id = postOf(meta);
      if (id) {
        const r = this.posts.want(id, { low: "new" });
        this.lag.mark(c.mint, c.createdAt, "asked", now);
        if (r === "ok" || r === "queued") addCapped(this.asked, id, c.mint, PUSH_WAIT_MAX);
        if (r === "ok") this.stats.postAsked++;
        else if (r === "cached") at = this.posts.state(id) === "ok" ? Infinity : now + POST_NONE_MS; // "cannot be read" may be taken back (lib/xposts.mjs breaker)
        else if (r in this.stats.postRefused) this.stats.postRefused[r]++;
        // POST_RETRY on: not asked again before its retry is due (nothing would be sent before then anyway)
        if (r === "retry" && this.posts.retryMode === "on") { const due = this.posts.retryAt?.(id); if (due > at) { at = due; this.stats.postRetryWaits++; } }
      } else if (meta && meta.ok !== false) at = Infinity; // it links none
      else this.#hurry(c);
    } catch { /* asked again later */ }
    this.postAt.set(c.mint, at);
    if (this.postAt.size > 4_000) { const from = now / 1000 - WINDOW_S; for (const m of this.postAt.keys()) if (!(this.model.coins.get(m)?.createdAt > from)) this.postAt.delete(m); }
  }
  /** The details of `c` (logo, words, links) are not there: read first, and again in seconds when that fails, while it is new. */
  #hurry(c) {
    const uri = this.model.mints.get(c.mint)?.uri;
    if (!uri) return;
    this.details?.hurry(uri, (c.createdAt + WINDOW_S) * 1000);
    if (this.push !== "off") { this.hurried.delete(uri); this.hurried.set(uri, c.mint); while (this.hurried.size > PUSH_WAIT_MAX) this.hurried.delete(this.hurried.keys().next().value); }
  }
  /**
   * POST_PUSH: something a header waits for came that the last build did not wait for (`kind`: postBetween, details,
   * site). Counted while the list is read; on, the list is built and announced as for a post (#text: the nudge gap).
   */
  #extra(kind) {
    if (this.push === "off" || !this.hub || this.stopped || this.now() - this.askedAt > WATCH_MS) return;
    this.pushStats.would[kind]++;
    if (this.push === "on") { this.pushStats.nudged++; this.#text(); }
  }
  /** The listed coins (the last build's, and those asked for since) that link post `id`, for POST_PUSH's `post` event; null when none. */
  mintsOfPost(id) {
    const a = this.waitPosts.get(id), b = this.asked.get(id);
    if (!a && !b) return null;
    return [...new Set([...(a ?? []), ...(b ?? [])])];
  }
  /** A site was read (lib/site-meta.mjs addStored): a listed coin that waited for its text may have a header now. */
  siteCame(url, state) {
    const mints = this.waitSites.get(url);
    if (!mints) return;
    this.waitSites.delete(url);
    if (state === "ok") this.#extra("site");
  }
  /** What a header waits for arrived: the list is built and announced at once while somebody reads it. */
  #text() { if (this.hub && !this.stopped && this.now() - this.askedAt <= WATCH_MS) { this.stats.nudgesText++; this.#nudge(); } }
  /** The tagger is told once a coin that its post is there. */
  #tellPost(mint) { if (this.reread.has(mint) || this.model.provisional?.has(mint)) return; this.reread.add(mint); try { this.narr?.postCame?.(mint); } catch { /* its line comes as ever */ } }
  /** The post `id` was stored (lib/xposts.mjs onStored): the coins of the list that link it. */
  postCame(id) {
    const mints = this.waitPosts.get(id), between = this.asked.get(id), now = this.now();
    this.asked.delete(id);
    const said = hasText(this.posts?.look?.(id));
    for (const m of new Set([...(mints ?? []), ...(between ?? [])])) { const c = this.model.coins.get(m); if (c) { this.lag.mark(m, c.createdAt, "stored", now); if (said) this.lag.mark(m, c.createdAt, "ready", now); } }
    if (!mints) { if (between) this.#extra("postBetween"); return; }
    this.waitPosts.delete(id);
    for (const m of mints) this.#tellPost(m);
    this.#text();
  }
  /**
   * HEADER_NOW (lib/header-now.mjs): `mint`'s header was worked out the moment its read landed. While the list is read,
   * a listed coin, or a tracked launch of the last hour (listed at the next build), builds and announces the list as a
   * post does (#text: the nudge gap). Whether it did (`dry`: whether it would; nothing is built).
   */
  headerCame(mint, { dry = false } = {}) {
    if (this.stopped || !this.hub || this.now() - this.askedAt > WATCH_MS) return false;
    if (!this.listed.has(mint)) { const c = this.model.coins.get(mint); if (!c?.tracked || !(c.createdAt > this.now() / 1000 - WINDOW_S)) return false; }
    if (!dry) this.#text();
    return true;
  }
  /**
   * OG_WOKE (lib/og-woke.mjs): an older coin traded for a listed launch: the list is built and announced at once while it
   * is read (the crossings' path, at most one build every NUDGE_GAP_MS). `fast` (on): a build under way stops waiting for
   * holder counts and spreads, and the build asked for does not wait for them (they are still asked for: the next build has
   * them); shadow asks without `fast`, the list as it would be. Whether a build was asked for.
   */
  wake({ fast = false } = {}) {
    if (this.stopped || !this.hub || this.now() - this.askedAt > WATCH_MS) return false;
    if (fast) { this.fastNext = true; this.#hurryNow(); }
    this.#nudge();
    return true;
  }
  /** A promise a build's waits race (resolves "hurry" at the next fast wake); the same one for every wait until then. */
  #hurryP() {
    if (!this.hurryW) { let res; const p = new Promise((r) => { res = r; }); this.hurryW = { p, res }; }
    return this.hurryW.p;
  }
  #hurryNow() { const w = this.hurryW; this.hurryW = null; if (w) { this.stats.hurried = (this.stats.hurried ?? 0) + 1; w.res("hurry"); } }
  /** The tagger stored a line of `mint` (lib/narrtags.mjs onLine). */
  lineCame(mint) { if (this.listed.has(mint)) this.#text(); }
  /** The metadata at `uri` was read for the first time (model.setMeta). */
  metaCame(uri) {
    const mint = this.waitMeta.get(uri), hurried = this.hurried.get(uri);
    this.hurried.delete(uri);
    if (mint || hurried) { const c = this.model.coins.get(mint ?? hurried); if (c) { this.lag.mark(c.mint, c.createdAt, "details", this.now()); if (hasText(this.model.metaFor(c), "description")) this.lag.mark(c.mint, c.createdAt, "ready", this.now()); } }
    if (!mint) {
      // a coin read in a hurry between builds (a crossing): its post is asked for now (on), and the list built while read
      const c = hurried && this.push !== "off" ? this.model.coins.get(hurried) : null;
      if (!c || !(c.createdAt > this.now() / 1000 - WINDOW_S)) return;
      if (this.push === "on") { this.postAt.delete(hurried); const cap = this.rows.capAt?.(c, this.model.priceOf?.(hurried)?.priceUsd ?? null) ?? null; if (cap !== null && this.#readsPost(cap)) this.#askPost(c); }
      this.#extra("details");
      return;
    }
    this.waitMeta.delete(uri);
    const c = this.model.coins.get(mint);
    if (c) { this.postAt.delete(mint); if (this.#readsPost(this.caps.get(mint)?.cap)) this.#askPost(c); }
    this.#text();
  }
  /**
   * After a build, for each listed coin: what its header still waits for is remembered, its post asked for and, from PAGE
   * buyers on (lib/narrtags.mjs offer), the coin offered to the local tagger as a page coin. Counts the headers for health.
   */
  *#noteHeaders(list, snap, ctx) {
    const n = { model: 0, post: 0, desc: 0, link: 0, none: 0 }, early = this.narr?.earlyBuyers?.() > 0, h1 = TF_KEYS.indexOf("1h");
    // filled beside the old ones, which answer until these take their place: what arrives during the build is not lost
    const posts = new Map(), metas = new Map(), sites = new Map(), nowMs = this.now();
    let late = false;
    this.listed = new Set(list.map((r) => r.mint));
    for (const m of this.reread) if (!this.listed.has(m)) this.reread.delete(m);
    for (const r of list) {
      yield "header";
      const l = r.storyLine, c = this.model.coins.get(r.mint), id = ctx.ids.get(r.mint);
      n[l?.by === "model" ? "model" : l ? (l.source === "post" || l.source === "quoted" ? "post" : "desc") : r.has && r.has.k < 5 ? "link" : "none"]++;
      if (!c) continue;
      const meta = this.model.metaFor(c), uri = this.model.mints.get(r.mint)?.uri;
      if (meta && meta.ok !== false && Number.isFinite(meta.fetchedAt) && !this.lag.has(r.mint, "details")) { const at = Math.min(nowMs, meta.fetchedAt * 1000); this.lag.mark(r.mint, c.createdAt, "details", at); if (hasText(meta, "description")) this.lag.mark(r.mint, c.createdAt, "ready", at); }
      // LORE_SITE: a coin without words whose site is being read waits for it (POST_PUSH)
      if (this.sites && this.push !== "off" && meta?.website && (!l || nameOnly(l))) { try { const u = siteUrlOf(meta.website); if (u?.kind === "site" && this.sites.pending(u.url)) addCapped(sites, u.url, r.mint, PUSH_WAIT_MAX); } catch { /* no site wait */ } }
      if (uri && (!meta || meta.ok === false)) { metas.set(uri, r.mint); this.#hurry(c); }
      else if (meta && meta.ok !== false && r.has?.k === 5) late = true; // its details came after its row was made
      const st = id && this.posts ? this.posts.state(id) : null;
      if ((st === "ok" || st === "none") && !this.lag.has(r.mint, "stored")) { const p = this.posts.look?.(id), f = p?.fetchedAt, at = Number.isFinite(f) ? Math.min(nowMs, f * 1000) : nowMs; this.lag.mark(r.mint, c.createdAt, "stored", at); if (st === "ok" && hasText(p)) this.lag.mark(r.mint, c.createdAt, "ready", at); }
      if (st && st !== "ok" && st !== "none") { if (!posts.has(id)) posts.set(id, []); posts.get(id).push(r.mint); }
      else if (st === "ok" && (r.has?.k === 1 || r.has?.k === 2)) { late = true; this.#tellPost(r.mint); } // as its post
      if (st !== "ok" && st !== "none" && this.#readsPost(r.mcapUsd)) this.#askPost(c);
      if (!(r.mcapUsd >= POST_MCAP)) continue;
      if (early && !this.model.provisional?.has(r.mint)) this.narr.offer(r.mint, snap.per.get(r.mint)?.tf[h1]?.buyers ?? 0, { hot: true });
    }
    this.stats.headers = n; this.waitPosts = posts; this.waitMeta = metas; this.waitSites = sites;
    for (const id of [...posts.keys()]) { const st = this.posts.state(id); if (st === "ok" || st === "none") this.postCame(id); }
    for (const [uri, mint] of [...metas]) { const m = this.model.meta.get(uri); if (m && m.ok !== false && this.model.coins.has(mint)) this.metaCame(uri); }
    // a site read stored during the sliced build reached siteCame while the old waits answered: not lost either
    for (const url of [...sites.keys()]) { if (!this.sites.pending(url)) { const r = this.sites.look?.(url); if (r) this.siteCame(url, r.state); } }
    if (late) this.#text();
  }
  #nudge() {
    if (this.timer !== null) return;
    this.timer = this.later(Math.max(this.settleMs, this.gapMs - (this.now() - this.nudgedAt)), () => {
      this.#announce().catch(() => { /* counted and logged by the build */ });
    });
  }
  async #announce() {
    // a build under way may have read the trades before the crossing: this one starts after it
    if (this.job) await this.job.catch(() => {});
    this.timer = null; this.nudgedAt = this.now();
    if (this.stopped) return;
    const fast = this.fastNext === true; this.fastNext = false;
    let body;
    try { body = await this.#run(this.settleMs, { fast }); } catch (e) {
      if (this.now() - this.askedAt <= WATCH_MS) this.#nudge(); // the crossing is not lost with the build: again after the gap, while somebody reads
      throw e;
    }
    this.stats.nudges++;
    this.hub.emit("newcoins", { asOf: body.asOf });
    this.lag.nudged(this.now());
  }
  /** After a build: each coin's cap as the list has it; old coins go. */
  #noteCaps(list, from) {
    for (const e of this.caps.values()) e.cap = 0;
    for (const r of list) { const e = this.caps.get(r.mint); if (e) e.cap = r.mcapUsd; else this.caps.set(r.mint, newCap(r.mcapUsd)); }
    for (const m of this.caps.keys()) if (!(this.model.coins.get(m)?.createdAt > from)) this.caps.delete(m);
  }

  /** `fast`: no holder or spread wait (OG_WOKE on, wake); a build without it ends its waits at a fast wake (#hurryNow). */
  #run(maxAgeMs = undefined, { fast = false } = {}) {
    if (this.job) { if (fast) this.#hurryNow(); return this.job; }
    const t0 = performance.now();
    let waitedMs = 0;
    const hurry = this.woke?.mode === "on"; // only on mode's wakes end a build's waits early
    this.job = this.rows.snap({ maxAgeMs }).then(async (snap) => {
      const t1 = performance.now();
      const ctx = this.rows.listCtx(), found = (await runSliced(this.#candidatesGen(snap, ctx))).value, book = this.rows.facts?.book;
      if (book && found.length) {
        const mints = found.map((c) => c.mint), w0 = this.now();
        book.want(mints);
        const w = book.settled(mints, HOLDERS_WAIT_MS); // also puts these coins first in the book's queue
        // a fast wake came before this build's waits began (fastNext: its own build is not started yet): no wait either
        if (fast || (hurry && this.fastNext === true)) this.stats.holdersSkipped = (this.stats.holdersSkipped ?? 0) + 1;
        else if ((await (hurry ? Promise.race([w, this.#hurryP()]) : w)) !== true) this.stats.holdersLate++;
        waitedMs = this.now() - w0;
      }
      const t2 = performance.now(), run = await runSliced(this.buildGen(snap, ctx, found));
      this.stats.wallMs = { snap: r2(t1 - t0), holders: r2(t2 - t1), build: r2(performance.now() - t2) }; // where the last build's time went, by the clock
      this.stats.builds++; this.stats.lastMs = r2(run.cpuMs); this.stats.lastStep = { ms: r2(run.maxStepMs), at: run.maxStepAt ?? null };
      if (run.maxSliceMs > this.stats.maxSliceMs) this.stats.maxSliceMs = r2(run.maxSliceMs);
      if (this.groups) { // an extra of the cards, after everything else: it catches its own faults
        const t3 = performance.now();
        await this.groups.add(run.value, snap, ctx, this.model.waves?.launchesSince?.(snap.nowS - WINDOW_S) ?? null, this.names, this.woke ? { fast: fast || (hurry && this.fastNext === true), hurry: hurry ? () => this.#hurryP() : null, waitedMs } : undefined);
        this.stats.wallMs.groups = r2(performance.now() - t3);
      }
      this.hit = { snap, body: run.value, builtAt: this.now() };
      return run.value;
    }).finally(() => { this.job = null; const w = this.hurryW; this.hurryW = null; w?.res("done"); }); // a hurry promise lives one build: its waiters go with it
    this.job.catch((e) => { this.stats.errors++; this.log.warn?.(`new coins: ${e?.message ?? e}`); }); // logged when nobody waits for it
    return this.job;
  }

  /** The mints of the tracked coins created after `from` (unix s): the index on coins.created_at. */
  #createdSince(from) {
    this.q ??= this.model.db.db.prepare("SELECT mint FROM coins WHERE created_at > ? AND tracked = 1");
    return this.q.all(from).map((r) => r.mint);
  }

  /** The tracked coins of the hour before the snapshot with the market cap for it, in steps (a stored price is a read). */
  *#candidatesGen(snap, ctx) {
    const from = snap.nowS - WINDOW_S, mints = this.#createdSince(from), out = [];
    yield "candidates";
    let n = 0;
    for (const mint of mints) {
      if ((++n & 15) === 0) yield "caps";
      const c = this.model.coins.get(mint);
      if (c?.tracked && c.createdAt > from && this.rows.mcapUsdOf(c, ctx.px) >= FLOOR_MCAP) out.push(c);
    }
    return out;
  }
  /** One build over a coin-row snapshot and its candidates (`ctx`: their listCtx), in steps; returns the body. */
  *buildGen(snap, ctx, found) {
    const { model, rows } = this, nowS = snap.nowS, from = nowS - WINDOW_S, list = [];
    for (const c of found) {
      const r = rows.listRow(c, snap, NEW_TF, ctx); // a few stored prices and lines: each its own step
      yield "row";
      if (r.mcapUsd >= FLOOR_MCAP && !r.thin) list.push(r);
    }
    // 5-minute buyers first, as everywhere on Discover; then the cap, then the mint
    list.sort((a, b) => b.buyers5m - a.buyers5m || b.mcapUsd - a.mcapUsd || (a.mint < b.mint ? -1 : 1));
    // STORY_CARDS (lib/story-cards.mjs): on, the story index's x: key too; shadow and off, the groups as without it
    const SC = this.storyCards, postKey = (r) => ctx.ids.get(r.mint) ?? null;
    const groups = SC ? SC.groupNew(list, postKey, { nameRows: !!this.groups }) : groupNew(list, postKey), places = this.memory.assign(groups, this.now());
    yield "group";
    const launches = model.waves?.launchesSince?.(from) ?? null;
    const counts = launches ? yield* this.#namesGen(groups, launches) : null;
    const others = launches ? yield* this.#copiesGen(groups, launches, ctx, snap) : null;
    let older = null;
    // an extra of the cards: a fault in it must not take the list with it
    if (this.older) try { older = yield* this.older.groupsGen(groups, snap, ctx, places.map((p) => p.key)); } catch (e) { this.older.stats.errors++; this.log.warn?.(`older names: ${e?.message ?? e}`); }
    const cards = [];
    for (const [i, coins] of groups.entries()) {
      yield "card";
      const h = headerLine(coins.filter((r) => !nameOnly(r.storyLine)));
      // STORY_CARDS on: the card's story (its names, its earlier coins, a borrowed header); null in shadow and off
      // the card's copies and older coins of the name are drawn on it; GROUP_ROWS lists every coin of its names in Show all
      const story = SC ? SC.cardStory(coins, { copies: [...(others?.[i]?.copies ?? []), ...(older?.[i]?.older ?? [])], hasLine: !!h.mint, nameRows: !!this.groups }) : null;
      const at = coins.map((r) => r.createdAt), post = rows.listPost(coins, { lead: h.mint, ids: ctx.ids, nowS });
      cards.push({
        key: places[i].key, kind: "new", coins,
        line: h.mint ? h.line : null, // null: the page says what the coins have (a row's `has`), never "No story yet"
        post, // as a stories card's: the page opens its words, or links to it while it is not read
        origin: rows.listOrigin(coins, { lead: h.mint, post, ids: ctx.ids, nowS }),
        firstAt: Math.min(...at), lastAt: Math.max(...at),
        ...(others?.[i] ?? null),
        ...(older?.[i] ?? null),
        launch: counts?.[i] ?? null, buyers5m: coins[0].buyers5m, order: places[i].order,
        ...(story ? { story } : null),
      });
    }
    SC?.endBuild();
    // a wallet in three coins of a card is one buyer of the card
    const many = cards.filter((c) => c.coins.length > 1);
    if (many.length) { yield* rows.cardBuyersGen(snap, NEW_TF, many); for (const c of many) { c.buyers5m = c.buyers ?? c.buyers5m; delete c.buyers; } }
    cards.sort((a, b) => b.order - a.order || (a.key < b.key ? -1 : 1));
    for (const c of cards) delete c.order;
    // health headerLag: the first build that gives a coin's card words
    const atMs = this.now();
    for (const c of cards) if (realHeader(c)) for (const r of c.coins) this.lag.mark(r.mint, r.createdAt, "header", atMs);
    // LORE_FALLBACK shadow / on (lib/coinrows.mjs listRow): each card's header before and after the lore ladder, counted for health
    if (rows.lore !== "off") rows.loreNoteNew?.(cards, nowS);
    yield "facts";
    yield* rows.factsGen(list, snap, NEW_TF);
    const missed = yield* this.#missedGen();
    this.#noteCaps(list, from);
    yield* this.#noteHeaders(list, snap, ctx);
    Object.assign(this.stats, { cards: cards.length, coins: list.length, launched: launches?.length ?? null, missed });
    return { asOf: nowS, tf: NEW_TF, windowS: WINDOW_S, floorMcap: FLOOR_MCAP, launched: launches?.length ?? null, coins: list.length, cards };
  }

  /**
   * Each group's `launch`: how many coins of its name were launched in the hour and from how many wallets, every launch
   * counted (the plain SOL ones the index drops too). A group of several names (one post) gives its most launched one.
   */
  *#namesGen(groups, launches) {
    const by = new Map(); // normalised name → { name (as its first listed coin writes it), mints, wallets }
    const of = (key) => by.get(key);
    const add = (x, mint, wallet) => { if (x.mints.has(mint)) return; x.mints.add(mint); if (wallet) x.wallets.add(wallet); };
    for (const g of groups) for (const r of g) { const k = twinPart(r.name); if (k && !by.has(k)) by.set(k, { name: r.name, mints: new Set(), wallets: new Set() }); }
    let n = 0;
    for (const L of launches) {
      if ((++n & 255) === 0) yield "names";
      let k = this.names.get(L);
      if (k === undefined) this.names.set(L, k = twinPart(L.name));
      const x = k && of(k);
      if (x) add(x, L.mint, this.#launcher(L));
    }
    // a listed coin the ring missed (a gap in the stream) is still one launch
    for (const g of groups) for (const r of g) { const x = of(twinPart(r.name)), c = this.model.coins.get(r.mint); if (x) add(x, r.mint, c?.holderReward ? null : c?.launcher ?? null); }
    return groups.map((g) => {
      let best = null;
      for (const r of g) { const x = of(twinPart(r.name)); if (x && (!best || x.mints.size > best.mints.size)) best = x; }
      return best ? { name: best.name, wallets: Math.max(1, best.wallets.size), coins: best.mints.size } : null;
    });
  }
  /**
   * Each group's launches of the hour that are not listed: `{ copies: [{ mint, symbol, createdAt, mcapUsd, buyers5m }], copiesN }`, or
   * null when there are none. The same name as one of its coins; the largest market cap first (null: not known, a plain
   * SOL launch the index does not follow; its `buyers5m` is null too), then the newest. Memory only, but for a tracked coin's stored price.
   */
  *#copiesGen(groups, launches, ctx, snap) {
    const listed = new Set(), at = new Map(); // normalised name → the groups' index
    groups.forEach((g, i) => { for (const r of g) { listed.add(r.mint); const k = twinPart(r.name); if (k) at.set(k, i); } });
    const out = groups.map(() => new Map()), w = this.gate()?.watched, sol = this.model.solUsd;
    const k5 = TF_KEYS.indexOf(NEW_TF);
    let n = 0;
    for (const L of launches) {
      if ((++n & 255) === 0) yield "copies";
      const i = at.get(this.names.get(L) ?? twinPart(L.name));
      if (i === undefined || listed.has(L.mint) || out[i].has(L.mint)) continue;
      const c = this.model.coins.get(L.mint), e = w?.get(L.mint)?.last, vt = Number(e?.virtualTokenReserves);
      let cap = null;
      if (c?.tracked) { cap = this.rows.mcapUsdOf(c, ctx.px); yield "copy"; }
      else if (vt > 0 && sol > 0) { const v = (Number(e.virtualQuoteReserves) / vt) * 1e6 * sol; cap = Number.isFinite(v) ? v : null; }
      out[i].set(L.mint, { mint: L.mint, symbol: L.symbol ?? null, createdAt: L.t, mcapUsd: cap, buyers5m: c?.tracked ? snap.per.get(L.mint)?.tf[k5].buyers ?? 0 : null });
    }
    return out.map((m) => {
      if (!m.size) return null;
      const all = [...m.values()].sort((a, b) => (b.mcapUsd ?? -1) - (a.mcapUsd ?? -1) || b.createdAt - a.createdAt || (a.mint < b.mint ? -1 : 1));
      return { copies: all.slice(0, COPIES_MAX), copiesN: all.length };
    });
  }
  /**
   * The wallet that launched `L` (lib/launch-ring.mjs), or null. A holder-reward coin's creator is an account of its own,
   * one per coin, so counting it would make one person's five coins five wallets: the ring keeps the signer for those
   * (`by`); one restored from sqlite has only the creator, and an address no wallet can have is left out of the count.
   */
  #launcher(L) {
    if (L.by !== undefined) return L.by;
    if (this.model.coins.get(L.mint)?.holderReward) return (L.by = null);
    try { L.by = PublicKey.isOnCurve(new PublicKey(L.creator).toBytes()) ? L.creator : null; } catch { L.by = null; }
    return L.by;
  }

  /** Launches the trend gate still watches that would be listed if they were tracked: counted for health only, never listed. */
  *#missedGen() {
    const w = this.gate()?.watched, sol = this.model.solUsd;
    if (!w || !(sol > 0)) return null;
    let missed = 0, n = 0;
    for (const c of w.values()) {
      if ((++n & 255) === 0) yield "missed";
      const e = c.last, vt = Number(e?.virtualTokenReserves);
      if (!(vt > 0) || this.model.coins.get(c.mint)?.tracked) continue;
      if (!((Number(e.virtualQuoteReserves) / vt) * 1e6 * sol >= MISSED_MCAP)) continue; // lamports per base unit x 1 bn tokens
      const bal = new Map();
      for (const t of c.trades) bal.set(t.e.user, (bal.get(t.e.user) ?? 0) + (t.e.isBuy ? 1 : -1) * Number(t.e.tokenAmount));
      let h = 0; for (const v of bal.values()) if (v >= WHOLE) h++;
      if (h >= MISSED_HOLDERS) missed++;
      yield "missed coin";
    }
    return missed;
  }

  snapshot() { return { mode: "on", ...this.stats, push: { mode: this.push, ...this.pushStats, would: { ...this.pushStats.would }, waiting: { asked: this.asked.size, hurried: this.hurried.size, sites: this.waitSites.size } }, headerLag: this.lag.snapshot(), ...(this.older ? { older: this.older.snapshot() } : null), ...(this.groups ? { groups: this.groups.snapshot() } : null) }; }
}
