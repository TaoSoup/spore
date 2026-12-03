// Poster roles (docs/NARRATIVE-PROFILES-SPEC.md 1; POSTER_STATS=on|off): who posted the X posts coins link, counted from
// what is stored here only. A coin links a post through its metadata (lib/narrative.mjs postOf); the post's author is
// the handle of its stored x_posts row (never read from the link). Each such coin is recorded once (table
// poster_coins: its handle, post, launching wallet and whether the coin's own X account is that same handle), and per
// handle the counts are kept in poster_stats with a role measured from them (roleOf):
//   - "source": posts linked by coins of 5+ distinct launching wallets, no one wallet over half of them;
//   - "coin_account": every coin linking this handle's posts names the handle as its own X account, and every one of
//     those coins has a known launching wallet, one or two in all (many unrelated wallets naming a public person's
//     account is that person being linked, not their own coin);
//   - "self": posts linked by 2+ coins, every one with a known launching wallet, one or two in all (a coin whose wallet
//     is not known could be anyone's, so it never counts toward "all from 1 deployer");
//   - "unknown": anything else (too few coins to tell).
// "KOL" or "trader" are no roles: only posts coins link are seen here, so they cannot be told. A small curated list
// (data/known-posters.json: public handles and display names) adds a label shown beside the measured counts, never
// instead of them. Nothing here says a poster, coin or deployer is good, bad, safe or likely to do anything.
//
// Cost: note() only queues a mint (a Set). tick() every TICK_MS records up to TICK_MINTS queued coins and
// CATCHUP_PER_TICK coins of the index's one-time catch-up, then recounts only the handles touched: indexed sqlite
// reads and one transaction, no network, no model. Stored posts are read straight from sqlite (db.xpostGet), so the
// catch-up neither fetches a post nor marks it as asked for.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { postOf, xAccountOf, flagText } from "./narrative.mjs";

/** Role rules (roleOf). */
export const SOURCE_MIN_DEPLOYERS = 5, SOURCE_MAX_TOP_SHARE = 0.5, SELF_MIN_COINS = 2, SELF_MAX_DEPLOYERS = 2;
export const ROLES = Object.freeze(["source", "self", "coin_account", "unknown"]);
/** The pass: every TICK_MS, at most TICK_MINTS queued coins and CATCHUP_PER_TICK catch-up coins; at most NOTE_MAX queued. */
export const TICK_MS = 30_000, TICK_MINTS = 200, CATCHUP_PER_TICK = 500, NOTE_MAX = 5_000;
/** Retention: recorded coins KEEP_S by their time, TRIM_ROWS a pass, a pass every TRIM_EVERY_MS. */
export const KEEP_S = 90 * 86_400, TRIM_ROWS = 5_000, TRIM_EVERY_MS = 3_600_000;
/** A coin whose post is not readable yet is looked at again after RETRY_S (at most TRIED_MAX remembered). */
export const RETRY_S = 600, TRIED_MAX = 20_000;
/** Handles held in memory (an LRU over poster_stats) and recorded mints remembered so note() can skip them. */
export const CACHE_MAX = 5_000, SEEN_MAX = 50_000;
/** The curated list: re-read when its file changed, looked at every KNOWN_CHECK_MS. */
export const KNOWN_CHECK_MS = 300_000, LABEL_MAX = 40;
export const KNOWN_TYPES = Object.freeze(["person", "news", "company", "project", "official"]);
export const KNOWN_FILE = fileURLToPath(new URL("../data/known-posters.json", import.meta.url));
export const CATCHUP_KEY = "posters_catchup";
/** Rules version: rows written under older role rules are recounted, RECHECK_PER_TICK handles a pass (kv RULES_KEY). */
export const RULES_VERSION = 2, RULES_KEY = "posters_rules", RECHECK_PER_TICK = 500;

const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff<>]+/g;

/**
 * The role a handle's counts show: `{ coins, deployers (distinct known launching wallets), top (the most coins one
 * launching wallet made), own (coins naming the handle as their own X account), known (coins whose launching wallet is
 * known; missing: taken as every coin) }`. source is tested first, then coin_account, then self; the last two need
 * every coin's wallet known and one or two wallets in all.
 */
export function roleOf({ coins = 0, deployers = 0, top = 0, own = 0, known = coins } = {}) {
  if (deployers >= SOURCE_MIN_DEPLOYERS && coins > 0 && top / coins <= SOURCE_MAX_TOP_SHARE) return "source";
  const fewKnown = known === coins && deployers >= 1 && deployers <= SELF_MAX_DEPLOYERS;
  if (coins >= 1 && own === coins && fewKnown) return "coin_account";
  if (coins >= SELF_MIN_COINS && fewKnown) return "self";
  return "unknown";
}

/**
 * The curated list from `text` (the JSON of data/known-posters.json): `{ map: Map<lower handle, { handle, label, type }>,
 * error }`. A file that is not the expected shape, or any entry that fails (handle, label of 1-LABEL_MAX plain
 * characters without a blocked word, a known type), makes the whole list empty with `error` set: one bad line must be
 * fixed, not half-loaded.
 */
export function parseKnown(text, { flag = flagText } = {}) {
  const map = new Map();
  let j;
  try { j = JSON.parse(text); } catch { return { map, error: "not JSON" }; }
  if (!j || j.version !== 1 || !Array.isArray(j.posters)) return { map, error: "expected { version: 1, posters: [...] }" };
  for (const [i, p] of j.posters.entries()) {
    const h = p?.handle, raw = p?.label;
    if (typeof h !== "string" || !HANDLE_RE.test(h)) return { map: new Map(), error: `entry ${i}: bad handle` };
    if (typeof raw !== "string") return { map: new Map(), error: `entry ${i}: no label` };
    const label = raw.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
    if (!label || [...label].length > LABEL_MAX) return { map: new Map(), error: `entry ${i}: label must be 1-${LABEL_MAX} characters` };
    let bad = false;
    try { bad = !!flag(label); } catch { bad = true; }
    if (bad) return { map: new Map(), error: `entry ${i}: label refused` };
    if (!KNOWN_TYPES.includes(p.type)) return { map: new Map(), error: `entry ${i}: type must be one of ${KNOWN_TYPES.join(", ")}` };
    if (map.has(h.toLowerCase())) return { map: new Map(), error: `entry ${i}: handle listed twice` };
    map.set(h.toLowerCase(), { handle: h, label, type: p.type });
  }
  return { map, error: null };
}

/**
 * The curated list read on its own, for a module that has no Posters (lib/post-lines.mjs reads news posts first):
 * `{ of(handle) → { handle, label, type } | null, isNews(handle) → boolean }`. The file is looked at again at most every
 * `checkMs` and re-read only when its mtime changed, as Posters does; a missing or refused file is an empty list.
 */
export function knownReader({ file = KNOWN_FILE, now = Date.now, checkMs = KNOWN_CHECK_MS, flag = flagText } = {}) {
  let map = new Map(), mtime, at = -Infinity;
  const load = () => {
    at = now();
    if (!file) return;
    let m = null;
    try { m = statSync(file).mtimeMs; } catch { m = null; }
    if (m === mtime) return;
    mtime = m;
    let text = "";
    try { text = m == null ? "" : readFileSync(file, "utf8"); } catch { text = ""; }
    map = text ? parseKnown(text, { flag }).map : new Map();
  };
  const of = (handle) => {
    if (typeof handle !== "string" || !handle) return null;
    if (now() - at >= checkMs) load();
    return map.get(handle.toLowerCase()) ?? null;
  };
  return { of, isNews: (handle) => of(handle)?.type === "news" };
}

export class Posters {
  /**
   * `db`: lib/db.mjs; `model`: the index (coins, metaFor, creatorKey); `knownFile`: the curated list (null: none);
   * `on`: false makes every call a no-op and of() null.
   */
  constructor({ db, model, on = true, knownFile = KNOWN_FILE, now = Date.now, log = console, flag = flagText } = {}) {
    this.db = db; this.model = model; this.on = !!on; this.knownFile = knownFile; this.now = now; this.log = log; this.flag = flag;
    this.queue = new Set();
    this.tried = new Map(); // mint → unix s before which it is not looked at again (no readable post yet)
    this.seen = new Set();  // mints recorded (oldest first), so note() skips them
    this.cache = new Map(); // lower handle → view | null (LRU)
    this.known = new Map(); this.knownMtime = null; this.knownAt = 0; this.knownError = null;
    this.catchup = null;    // { list, pos, done } once the catch-up started
    this.recheck = null;    // { after, done }: handles recounted under the current RULES_VERSION
    this.trimAt = 0;
    this.timer = null;
    this.stats = { noted: 0, dropped: 0, recorded: 0, noPost: 0, notReadable: 0, flagged: 0, recounts: 0, trimmed: 0, ticks: 0, lastTickMs: null, maxTickMs: 0, errors: 0, lastError: null };
    if (this.on) this.#loadKnown(true);
  }

  start() {
    if (!this.on || this.timer) return this;
    this.timer = setInterval(() => { try { this.tick(); } catch { /* counted in tick */ } }, TICK_MS);
    this.timer.unref?.();
    return this;
  }
  stop() { clearInterval(this.timer); this.timer = null; }

  #nowS() { return Math.floor(this.now() / 1000); }

  /** Queues `mint` to be recorded by the next tick (memory only). */
  note(mint) {
    if (!this.on || typeof mint !== "string" || !mint || this.seen.has(mint) || this.queue.has(mint)) return;
    const t = this.tried.get(mint);
    if (t != null && t > this.#nowS()) return;
    if (this.queue.size >= NOTE_MAX) { this.stats.dropped++; return; }
    this.queue.add(mint);
    this.stats.noted++;
  }

  #seen(mint) {
    this.seen.add(mint);
    if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.values().next().value);
  }
  #try(mint, nowS) {
    this.tried.delete(mint);
    this.tried.set(mint, nowS + RETRY_S);
    if (this.tried.size > TRIED_MAX) this.tried.delete(this.tried.keys().next().value);
  }

  /**
   * The record of `mint` from stored data, `{ mint, handle (lower), shown, postId, creator, at, own }`, or null (no
   * coin, no post link, the post not stored as readable yet, or flagged; `retry`: whether to look again later).
   */
  #resolve(mint, nowS) {
    const model = this.model, c = model.coins?.get(mint);
    if (!c) return { row: null, retry: false };
    let meta = null;
    try { meta = model.metaFor(c); } catch { meta = null; }
    const id = postOf(meta);
    if (!id) { this.stats.noPost++; return { row: null, retry: !meta }; }
    const p = this.db.xpostGet(id);
    if (!p || p.state !== "ok" || typeof p.handle !== "string" || !HANDLE_RE.test(p.handle)) { this.stats.notReadable++; return { row: null, retry: true }; }
    if (p.flagged) { this.stats.flagged++; return { row: null, retry: false }; }
    const handle = p.handle.toLowerCase();
    let creator = null;
    try { creator = model.creatorKey?.(c) ?? c.creator ?? null; } catch { creator = c.creator ?? null; }
    const acct = xAccountOf(meta?.twitter);
    const at = Number.isFinite(c.createdAt) ? c.createdAt : nowS;
    return { row: { mint, handle, shown: p.handle, postId: id, creator: typeof creator === "string" && creator ? creator : null, at, own: !!acct && acct.handle.toLowerCase() === handle }, retry: false };
  }

  /** One mint: recorded when it can be; `touched` gains its handle. */
  #take(mint, nowS, touched, { catchup = false } = {}) {
    if (this.seen.has(mint)) return;
    if (this.db.posterCoinHas(mint)) { this.#seen(mint); return; }
    const { row, retry } = this.#resolve(mint, nowS);
    if (!row) { if (retry && !catchup) this.#try(mint, nowS); return; }
    if (this.db.posterCoinPut(row)) { this.stats.recorded++; touched.set(row.handle, row.shown); }
    this.tried.delete(mint);
    this.#seen(mint);
  }

  /** Rewrites `handle`'s poster_stats row from poster_coins (removed when it has no coin left). */
  #recount(handle, shown, nowS) {
    const n = this.db.posterCount(handle);
    this.stats.recounts++;
    this.cache.delete(handle);
    if (!n.coins) { this.db.posterStatsDel(handle); return; }
    const prev = shown ? null : this.db.posterStatsGet(handle);
    this.db.posterStatsPut({ handle, shown: shown ?? prev?.shown ?? handle, coins: n.coins, posts: n.posts, deployers: n.deployers, top: n.top, own: n.own,
      role: roleOf(n), firstAt: n.first, lastAt: n.last, updatedAt: nowS });
  }

  /**
   * One pass: the curated list's file check, up to TICK_MINTS queued coins and CATCHUP_PER_TICK catch-up coins
   * recorded, the retention trim when due, the touched handles recounted; one transaction. Returns how many coins it
   * recorded.
   */
  tick() {
    if (!this.on) return 0;
    const t0 = performance.now(), nowMs = this.now(), nowS = Math.floor(nowMs / 1000);
    let before = this.stats.recorded;
    try {
      if (nowMs - this.knownAt >= KNOWN_CHECK_MS) this.#loadKnown(false);
      const take = [];
      for (const m of this.queue) { take.push(m); if (take.length >= TICK_MINTS) break; }
      for (const m of take) this.queue.delete(m);
      const cu = this.#catchupSlice();
      const touched = new Map();
      let rc = null;
      this.db.transaction(() => {
        for (const m of take) this.#take(m, nowS, touched);
        if (cu) for (const m of cu.list.slice(cu.from, cu.to)) this.#take(m, nowS, touched, { catchup: true });
        if (nowMs - this.trimAt >= TRIM_EVERY_MS) {
          this.trimAt = nowMs;
          for (const r of this.db.posterCoinsOld(nowS - KEEP_S, TRIM_ROWS)) {
            if (this.db.posterCoinDel(r.mint)) { this.stats.trimmed++; this.seen.delete(r.mint); if (!touched.has(r.handle)) touched.set(r.handle, null); }
          }
        }
        rc = this.#recheckSlice(touched);
        for (const [h, shown] of touched) this.#recount(h, shown, nowS);
        if (cu) this.db.kvSet(CATCHUP_KEY, { pos: cu.to, done: cu.to >= cu.list.length });
        if (rc) this.db.kvSet(RULES_KEY, rc);
      });
      if (rc) this.recheck = rc;
      if (cu) { this.catchup.pos = cu.to; this.catchup.done = cu.to >= cu.list.length; if (this.catchup.done) this.catchup.list = []; }
    } catch (e) {
      this.seen.clear(); // marked in the rolled-back pass: looked at again
      this.stats.errors++; this.stats.lastError = String(e?.code ?? e?.message ?? e).slice(0, 160);
      this.log.warn?.(`posters: pass failed (${this.stats.lastError})`);
      before = this.stats.recorded;
    }
    const ms = performance.now() - t0;
    this.stats.ticks++; this.stats.lastTickMs = Math.round(ms * 100) / 100; if (ms > this.stats.maxTickMs) this.stats.maxTickMs = this.stats.lastTickMs;
    return this.stats.recorded - before;
  }

  /**
   * The next catch-up slice `{ list, from, to }` or null when it is done: every coin of the index once, in the index's
   * order (the order its rows were stored, about oldest first), CATCHUP_PER_TICK a pass; where it got to is kept in kv
   * (a restart goes on from there; a coin met twice is skipped by its key).
   */
  #catchupSlice() {
    if (!this.catchup) {
      let st = null;
      try { st = this.db.kvGet(CATCHUP_KEY, null); } catch { st = null; }
      if (st?.done) { this.catchup = { list: [], pos: 0, done: true }; return null; }
      const list = this.model.coins ? Array.from(this.model.coins.keys()) : [];
      this.catchup = { list, pos: Math.min(Number(st?.pos) || 0, list.length), done: false };
    }
    const c = this.catchup;
    if (c.done) return null;
    return { list: c.list, from: c.pos, to: Math.min(c.pos + CATCHUP_PER_TICK, c.list.length) };
  }

  /**
   * Handles whose poster_stats rows were written under older role rules: the next RECHECK_PER_TICK (by handle) are
   * added to `touched` so this pass recounts them. Returns the progress to keep (`{ version, after, done }`), or null
   * once every row is current.
   */
  #recheckSlice(touched) {
    if (!this.recheck) {
      let st = null;
      try { st = this.db.kvGet(RULES_KEY, null); } catch { st = null; }
      this.recheck = st?.version === RULES_VERSION ? st : { version: RULES_VERSION, after: "", done: false };
    }
    if (this.recheck.done) return null;
    const hs = this.db.posterStatsHandlesAfter(this.recheck.after, RECHECK_PER_TICK);
    for (const h of hs) if (!touched.has(h)) touched.set(h, null);
    return { version: RULES_VERSION, after: hs.length ? hs[hs.length - 1] : this.recheck.after, done: hs.length < RECHECK_PER_TICK };
  }

  #loadKnown(first) {
    this.knownAt = this.now();
    if (!this.knownFile) return;
    let mtime = null;
    try { mtime = statSync(this.knownFile).mtimeMs; } catch { mtime = null; }
    if (!first && mtime === this.knownMtime) return;
    this.knownMtime = mtime;
    if (mtime == null) { this.known = new Map(); this.knownError = "missing"; this.cache.clear(); return; }
    let text = "";
    try { text = readFileSync(this.knownFile, "utf8"); } catch (e) { text = ""; }
    const { map, error } = parseKnown(text, { flag: this.flag });
    this.known = map; this.knownError = error; this.cache.clear();
    if (error) this.log.warn?.(`posters: known-posters.json not used (${error})`);
  }

  /** The curated entry of `handle` (any casing), or null. */
  knownOf(handle) { return typeof handle === "string" ? this.known.get(handle.toLowerCase()) ?? null : null; }

  /**
   * What is counted of `handle` (any casing): `{ handle (as X writes it), role, label (curated, or null), coins,
   * deployers, posts, narratives, peak24Median, peak24N }`, or null when nothing is counted and it is not on the
   * curated list (a listed handle with no coin counted yet has role "unknown" and null counts). One indexed read the
   * first time, then memory (CACHE_MAX handles).
   */
  of(handle) {
    if (!this.on || typeof handle !== "string" || !HANDLE_RE.test(handle)) return null;
    const h = handle.toLowerCase();
    if (this.cache.has(h)) { const v = this.cache.get(h); this.cache.delete(h); this.cache.set(h, v); return v; }
    let r = null;
    try { r = this.db.posterStatsGet(h); } catch { return null; }
    const k = this.known.get(h) ?? null;
    const v = r
      ? { handle: r.shown, role: ROLES.includes(r.role) ? r.role : "unknown", label: k?.label ?? null, coins: r.coins, deployers: r.deployers, posts: r.posts, narratives: r.narratives, peak24Median: r.peak24_median ?? null, peak24N: r.peak24_n ?? 0 }
      : k ? { handle: k.handle, role: "unknown", label: k.label, coins: null, deployers: null, posts: null, narratives: null, peak24Median: null, peak24N: 0 } : null;
    this.cache.set(h, v);
    if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    return v;
  }

  /** Drops `handle`'s cached view (lib/profiles.mjs wrote its history columns). */
  forget(handle) { if (typeof handle === "string") this.cache.delete(handle.toLowerCase()); }

  /** Health (GET /api/health `posters`). */
  snapshot() {
    if (!this.on) return { on: false };
    let counts = null;
    try { counts = this.db.posterCounts(); } catch { counts = null; }
    const c = this.catchup;
    return { on: true, queued: this.queue.size, tried: this.tried.size, cached: this.cache.size, ...this.stats, ...(counts ?? {}),
      catchup: c ? { done: c.done, pos: c.pos, total: c.done ? null : c.list.length } : null,
      rulesRecheck: this.recheck ? { version: this.recheck.version, done: this.recheck.done } : null,
      known: { n: this.known.size, error: this.knownError } };
  }
}
