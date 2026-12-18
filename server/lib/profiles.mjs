// Narrative records (docs/NARRATIVE-PROFILES-SPEC.md 3; PROFILES=on|off): what was seen of each narrative ("n:<id>",
// by the coins' own tags) and each persisted Discover story ("s:<id>", lib/story-ids.mjs, by its card), and what its
// coins did after launch. Measured facts only: counts, medians and times. Nothing here says a narrative, coin, poster
// or deployer is good, bad, safe or likely to do anything.
//
// - observe(cards, nowS, { loose, tagOf }): called by the 5m stories build (lib/coinrows.mjs) after the story ids are
//   given. It queues, in memory only, each card's story and its coins (copies included, guests placed by name not), each
//   tagged coin's narrative, and a burst card's `{ since, deployers }`. Nothing is written on the page path.
// - tick() every TICK_MS, one transaction, bounded:
//   1. the queue is written (profiles, profile_coins; a coin seen for the first time gets a coin_outcomes row: its launch
//      time is the index's createdAt, else the waves ring's, else its first stored trade; its supply from the index; a
//      launch time taken from the first stored trade is not the launch, so that coin is `partial` from the start);
//      a burst counts once per distinct start (`since`), the most deployers seen kept;
//   2. at most OUTCOMES_PER_TICK coins whose next mark (launch + 1 h / 6 h / 24 h) passed are measured from the stored
//      trades over [launch, mark]: peak cap = the highest price of a $1+ trade x supply, buyers = distinct $1+ buyers,
//      live = a trade in the hour before the mark. Trades keep a coin's last 24 h plus its newest 2,000 rows, so a check
//      more than LATE_PARTIAL_S late, or one that finds no stored trade near the launch (or none at all), marks the
//      coin `partial`; a mark missed by more than MISSED_S stays NULL. Nothing is back-filled with guesses;
//   3. at most SUMMARIES_PER_TICK changed profiles get their summary (per mark: coins measured, median peak cap, median
//      buyers, still trading; over non-partial coins only; the top posters);
//   4. at most POSTERS_PER_TICK handles (a coin of theirs got its 24 h mark, or a narrative's first coin changed) get
//      their history in poster_stats: the median 24 h peak cap of their coins seen here, and the narratives whose
//      earliest coin links their post;
//   5. retention once an hour: profiles and their coins 30 days after last seen, outcomes 90 days after launch.
// - profile(id): GET /api/narrative/:id/profile, cached PROFILE_TTL_MS. Attention is not copied: the story series
//   (lib/attention.mjs seriesOf) is read for it.
import { units } from "./pricing.mjs";

/** The pass: every TICK_MS; per pass at most OUTCOMES_PER_TICK outcome checks, SUMMARIES_PER_TICK summaries, POSTERS_PER_TICK handles. */
export const TICK_MS = 60_000, OUTCOMES_PER_TICK = 50, SUMMARIES_PER_TICK = 20, POSTERS_PER_TICK = 20;
/** The marks after launch (s) and their names in the body. */
export const MARKS = Object.freeze([3_600, 21_600, 86_400]), MARK_NAMES = Object.freeze(["h1", "h6", "h24"]);
/** A check this late (s) is partial; a mark missed by more than MISSED_S stays NULL; the first stored trade must be within NEAR_LAUNCH_S of the launch. */
export const LATE_PARTIAL_S = 600, MISSED_S = 7_200, NEAR_LAUNCH_S = 600, LIVE_S = 3_600;
/** Retention (s) and its pass. */
export const KEEP_PROFILE_S = 30 * 86_400, KEEP_OUTCOME_S = 90 * 86_400, TRIM_ROWS = 5_000, TRIM_EVERY_MS = 3_600_000;
/** Memory bounds: keys queued, coins per queued key, coins remembered as having an outcome row, dirty sets. */
export const QUEUE_KEYS_MAX = 2_000, QUEUE_MINTS_MAX = 500, KNOWN_MAX = 50_000, DIRTY_MAX = 20_000;
/** The endpoint: coins listed, posters listed, cache. */
export const COINS_LIST_MAX = 100, POSTERS_TOP = 5, PROFILE_TTL_MS = 30_000, PROFILE_CACHE_MAX = 500;

const ID_RE = /^([ns])([1-9]\d{0,11})$/;
const fin = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;
export function median(xs) {
  const a = xs.filter(fin).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
const PEAK = ["peak1_usd", "peak6_usd", "peak24_usd"], BUYERS = ["buyers1", "buyers6", "buyers24"], LIVE = ["live1", "live6", "live24"];

/**
 * The outcomes of a profile's coins per mark (rows of Db.profileOutcomes): `{ h1, h6, h24 }`, each `{ n (coins measured
 * at that mark, non-partial), peakMedianUsd, buyersMedian, live (of those, still trading in the hour before it) }`.
 */
export function outcomesOf(rows) {
  const out = {};
  MARKS.forEach((_, i) => {
    const got = rows.filter((r) => !r.partial && r[BUYERS[i]] != null);
    out[MARK_NAMES[i]] = { n: got.length, peakMedianUsd: median(got.map((r) => r[PEAK[i]])), buyersMedian: median(got.map((r) => r[BUYERS[i]])), live: got.filter((r) => r[LIVE[i]] === 1).length };
  });
  return out;
}

export class Profiles {
  /**
   * `db`: lib/db.mjs; `model`: the index (coins, mints, creatorKey, decimalsOf; `attention` read when a profile is
   * served); `posters`: lib/posters.mjs (labels, roles, cache) or null; `ids`: lib/story-ids.mjs or null (story titles);
   * `waves`: the launch ring (lib/launch-ring.mjs) or null (launch times); `on`: false makes every call a no-op.
   */
  constructor({ db, model, posters = null, ids = null, waves = null, on = true, now = Date.now, log = console } = {}) {
    this.db = db; this.model = model; this.posters = posters; this.ids = ids; this.waves = waves; this.on = !!on; this.now = now; this.log = log;
    this.queue = new Map();   // pkey → { at, title, cardKey, mints: Map<mint, at>, burst: { since, deployers } | null }
    this.known = new Set();   // mints known to have an outcome row
    this.dirty = new Set();   // pkeys whose summary is to be rebuilt
    this.dirtyHandles = new Set();
    this.cache = new Map();   // pkey → { at, body }
    this.trimAt = 0;
    this.timer = null;
    this.stats = { observed: 0, dropped: 0, written: 0, outcomesAdded: 0, noLaunch: 0, checks: 0, marks: 0, missed: 0, partial: 0, launchFromTrades: 0, summaries: 0, handles: 0, bursts: 0, trimmed: 0,
      ticks: 0, lastTickMs: null, maxTickMs: 0, errors: 0, lastError: null };
  }

  start() {
    if (!this.on || this.timer) return this;
    this.timer = setInterval(() => { try { this.tick(); } catch { /* counted in tick */ } }, TICK_MS);
    this.timer.unref?.();
    return this;
  }
  stop() { clearInterval(this.timer); this.timer = null; }

  #nowS() { return Math.floor(this.now() / 1000); }

  #entry(pkey, at, { title = null, cardKey = null } = {}) {
    let q = this.queue.get(pkey);
    if (!q) {
      if (this.queue.size >= QUEUE_KEYS_MAX) { this.stats.dropped++; return null; }
      this.queue.set(pkey, q = { at, title: null, cardKey: null, mints: new Map(), burst: null });
    }
    q.at = Math.max(q.at, at);
    if (title) q.title = String(title).slice(0, 120);
    if (cardKey) q.cardKey = String(cardKey).slice(0, 120);
    return q;
  }
  static #add(q, mint, at) { if (q && typeof mint === "string" && mint && (q.mints.has(mint) || q.mints.size < QUEUE_MINTS_MAX)) q.mints.set(mint, at); }

  /**
   * Queues what one 5m stories build showed (memory only): `cards` (lib/stories.mjs; `sid` from lib/story-ids.mjs),
   * `loose` rows, `tagOf(mint)` → the coin's narrative `{ id, title }` or null.
   */
  observe(cards, nowS = this.#nowS(), { loose = [], tagOf = null } = {}) {
    if (!this.on) return;
    const tagged = (r) => { if (!tagOf) return; let t = null; try { t = tagOf(r.mint); } catch { t = null; } if (Number.isInteger(t?.id) && t.id > 0) Profiles.#add(this.#entry(`n:${t.id}`, nowS, { title: t.title }), r.mint, nowS); };
    for (const card of cards ?? []) {
      const sid = typeof card?.sid === "string" && /^s:\d+$/.test(card.sid) ? card.sid : null;
      const sq = sid ? this.#entry(sid, nowS, { title: card.story?.title ?? card.subject?.title ?? card.narrative?.title ?? null, cardKey: card.key }) : null;
      for (const r of card?.coins ?? []) {
        if (sq && !(r.why?.how === "name" || r.byName)) { Profiles.#add(sq, r.mint, nowS); for (const cp of r.copies ?? []) Profiles.#add(sq, cp.mint, nowS); }
        tagged(r);
      }
      const b = card?.burst;
      if (b && Number.isFinite(b.since)) {
        const nid = Number.isInteger(card.narrative?.id) && card.narrative.id > 0 ? `n:${card.narrative.id}` : null;
        for (const k of [sid, nid]) {
          if (!k) continue;
          const q = this.#entry(k, nowS, k === nid ? { title: null } : {});
          if (q && (!q.burst || b.since > q.burst.since || (b.since === q.burst.since && (b.deployers ?? 0) > q.burst.deployers))) q.burst = { since: b.since, deployers: b.deployers ?? 0 };
        }
      }
    }
    for (const r of loose ?? []) tagged(r);
    this.stats.observed++;
  }

  /**
   * When `mint` launched (unix s) and whether that is the real launch: `{ at, exact }` from the index's createdAt or
   * the waves ring (exact), else its first stored trade (not exact: trades are trimmed, so it can be days after the
   * launch); or null.
   */
  #launchOf(mint, c) {
    if (fin(c?.createdAt)) return { at: c.createdAt, exact: true };
    try { const t = this.waves?.launchedAt?.(mint); if (fin(t)) return { at: t, exact: true }; } catch { /* next source */ }
    try { const t = this.db.tradeFirstTime(mint); if (fin(t)) return { at: t, exact: false }; } catch { /* unknown */ }
    return null;
  }
  #supplyOf(mint, c) {
    try { const v = units(c?.tokenTotalSupply ?? 0, this.model.decimalsOf?.(mint)); return fin(v) && v > 0 ? v : null; } catch { return null; }
  }
  #creatorOf(c) {
    if (!c) return null;
    let k = null;
    try { k = this.model.creatorKey?.(c) ?? c.creator ?? null; } catch { k = c.creator ?? null; }
    return typeof k === "string" && k ? k : null;
  }
  #known(mint) {
    this.known.add(mint);
    if (this.known.size > KNOWN_MAX) this.known.delete(this.known.values().next().value);
  }
  /**
   * A coin's outcome row, once: the marks already missed by more than MISSED_S are passed over (NULL); a launch time
   * that is only the first stored trade makes the row partial (kept out of every median).
   */
  #addOutcome(mint, c, nowS) {
    if (this.known.has(mint)) return;
    if (this.db.outcomeGet(mint)) { this.#known(mint); return; }
    const launch = this.#launchOf(mint, c);
    if (launch == null) { this.stats.noLaunch++; return; }
    const launchAt = launch.at, partial = launch.exact ? 0 : 1;
    if (partial) this.stats.launchFromTrades++;
    let done = 0;
    while (done < 3 && launchAt + MARKS[done] + MISSED_S < nowS) done++;
    this.stats.missed += done;
    if (this.db.outcomeAdd({ mint, launchAt, supply: this.#supplyOf(mint, c), nextAt: launchAt + MARKS[Math.min(done, 2)], done, partial })) this.stats.outcomesAdded++;
    this.#known(mint);
  }

  /** Measures the marks of `row` (a coin_outcomes row) that passed at `nowS`; returns the indexes of the marks filled. */
  #measure(row, nowS) {
    const filled = [], mint = row.mint, L = row.launch_at;
    let first;
    while (row.done < 3 && L + MARKS[row.done] <= nowS) {
      const i = row.done, mark = L + MARKS[i], late = nowS - mark;
      row.done++;
      if (late > MISSED_S) { this.stats.missed++; continue; }
      if (first === undefined) { try { first = this.db.tradeFirstTime(mint); } catch { first = null; } }
      const w = this.db.outcomeWindow(mint, L, mark);
      row[PEAK[i]] = w.peak != null && fin(row.supply) && row.supply > 0 ? r2(w.peak * row.supply) : null;
      row[BUYERS[i]] = w.buyers;
      row[LIVE[i]] = this.db.outcomeLive(mint, mark - LIVE_S, mark) ? 1 : 0;
      if (late > LATE_PARTIAL_S || first == null || first > L + NEAR_LAUNCH_S) { if (!row.partial) this.stats.partial++; row.partial = 1; }
      this.stats.marks++;
      filled.push(i);
    }
    row.next_at = L + MARKS[Math.min(row.done, 2)];
    this.db.outcomeSet(row);
    return filled;
  }

  /** Rebuilds `pkey`'s counts and summary; marks the handles whose "narratives started" may have changed. */
  #summarize(pkey, nowS) {
    const p = this.db.profileGet(pkey);
    if (!p) return;
    const n = this.db.profileCounts(pkey);
    const firstHandle = this.db.profileFirstHandle(pkey);
    const summary = { ...outcomesOf(this.db.profileOutcomes(pkey)), posters: this.db.profilePosters(pkey, POSTERS_TOP).map((r) => ({ handle: r.handle, coins: r.coins })) };
    this.db.profileSummarySet(pkey, { coins: n.coins, deployers: n.deployers, firstHandle, summary: JSON.stringify(summary), builtAt: nowS });
    if (pkey.startsWith("n:") && (p.first_handle ?? null) !== (firstHandle ?? null)) { for (const h of [p.first_handle, firstHandle]) if (h) this.#dirtyHandle(h); }
    this.cache.delete(pkey);
    this.stats.summaries++;
  }
  #dirtyHandle(h) { if (this.dirtyHandles.size < DIRTY_MAX) this.dirtyHandles.add(h); }
  #dirtyKey(k) { if (this.dirty.size < DIRTY_MAX) this.dirty.add(k); }

  /** One pass (head of the file). Returns `{ written, marks, summaries, handles }`. */
  tick() {
    const out = { written: 0, marks: 0, summaries: 0, handles: 0 };
    if (!this.on) return out;
    const t0 = performance.now(), nowMs = this.now(), nowS = Math.floor(nowMs / 1000);
    const queue = this.queue;
    this.queue = new Map();
    const keys = [...this.dirty].slice(0, SUMMARIES_PER_TICK), handles = [...this.dirtyHandles].slice(0, POSTERS_PER_TICK);
    try {
      this.db.transaction(() => {
        // 1. the queue
        const coins = this.model.coins;
        for (const [pkey, q] of queue) {
          this.db.profilePut({ pkey, title: q.title, cardKey: q.cardKey, at: q.at });
          for (const [mint, at] of q.mints) {
            const c = coins?.get(mint) ?? null;
            this.db.profileCoinPut({ pkey, mint, at, creator: this.#creatorOf(c) });
            this.#addOutcome(mint, c, nowS);
            out.written++;
          }
          if (q.burst) { this.db.profileBurst(pkey, q.burst.since, q.burst.deployers); this.stats.bursts++; }
          this.#dirtyKey(pkey);
        }
        // 2. the outcome marks due
        for (const row of this.db.outcomesDue(nowS, OUTCOMES_PER_TICK)) {
          this.stats.checks++;
          const filled = this.#measure(row, nowS);
          if (!filled.length) continue;
          out.marks += filled.length;
          for (const k of this.db.profileKeysOf(row.mint)) this.#dirtyKey(k);
          if (filled.includes(2)) { const h = this.db.posterHandleOf(row.mint); if (h) this.#dirtyHandle(h); }
        }
        // 3. summaries (the keys taken at the start; those dirtied in this pass wait for the next)
        for (const k of keys) { this.dirty.delete(k); this.#summarize(k, nowS); out.summaries++; }
        // 4. poster history
        for (const h of handles) {
          this.dirtyHandles.delete(h);
          const peaks = this.db.posterPeaks24(h);
          if (this.db.posterHistorySet(h, { narratives: this.db.posterNarratives(h), peak24Median: median(peaks), peak24N: peaks.length })) this.posters?.forget?.(h);
          out.handles++;
        }
        // 5. retention
        if (nowMs - this.trimAt >= TRIM_EVERY_MS) {
          this.trimAt = nowMs;
          this.stats.trimmed += this.db.profileCoinsTrim(nowS - KEEP_PROFILE_S, TRIM_ROWS) + this.db.profilesTrim(nowS - KEEP_PROFILE_S, TRIM_ROWS) + this.db.outcomesTrim(nowS - KEEP_OUTCOME_S, TRIM_ROWS);
          this.known.clear();
        }
      });
      this.stats.written += out.written; this.stats.handles += out.handles;
    } catch (e) {
      // rolled back: the queue is lost (the next builds show the coins again), the summaries and handles are kept to redo
      for (const k of keys) this.#dirtyKey(k);
      for (const h of handles) this.#dirtyHandle(h);
      this.known.clear();
      this.stats.errors++; this.stats.lastError = String(e?.code ?? e?.message ?? e).slice(0, 160);
      this.log.warn?.(`profiles: pass failed (${this.stats.lastError})`);
      out.written = out.marks = out.summaries = out.handles = 0;
    }
    const ms = performance.now() - t0;
    this.stats.ticks++; this.stats.lastTickMs = Math.round(ms * 100) / 100; if (ms > this.stats.maxTickMs) this.stats.maxTickMs = this.stats.lastTickMs;
    return out;
  }

  /** The key of a profile id as the URL gives it ("n812" / "s5"), or null. */
  static keyOf(id) { const m = ID_RE.exec(String(id ?? "")); return m ? `${m[1]}:${m[2]}` : null; }

  /**
   * GET /api/narrative/:id/profile: the record of "n<id>" (a narrative) or "s<id>" (a persisted story), or null when
   * none is recorded. Cached PROFILE_TTL_MS. See the README §API for the shape.
   */
  profile(id) {
    if (!this.on) return null;
    const pkey = Profiles.keyOf(id);
    if (!pkey) return null;
    const nowMs = this.now(), hit = this.cache.get(pkey);
    if (hit && nowMs - hit.at < PROFILE_TTL_MS) return hit.body;
    const p = this.db.profileGet(pkey);
    if (!p) return null;
    const nowS = Math.floor(nowMs / 1000), num = Number(pkey.slice(2));
    let title = p.title ?? null, kind = null, about = null;
    if (pkey.startsWith("n:")) {
      let n = null;
      try { n = this.db.narrGet(num); } catch { n = null; }
      if (n) { title = n.title ?? title; kind = n.kind ?? null; about = n.about ?? null; }
    } else {
      let s = null;
      try { s = this.ids?.story?.(num) ?? null; } catch { s = null; }
      if (s?.title) title = s.title;
    }
    let summary = null;
    try { summary = p.summary ? JSON.parse(p.summary) : null; } catch { summary = null; }
    if (!summary) summary = { ...outcomesOf(this.db.profileOutcomes(pkey)), posters: this.db.profilePosters(pkey, POSTERS_TOP).map((r) => ({ handle: r.handle, coins: r.coins })) };
    const counts = p.built_at ? { coins: p.coins, deployers: p.deployers } : this.db.profileCounts(pkey);
    const posters = (summary.posters ?? []).map(({ handle, coins }) => {
      let v = null;
      try { v = this.posters?.of?.(handle) ?? null; } catch { v = null; }
      return { handle: v?.handle ?? handle, label: v?.label ?? null, role: v?.role ?? null, coins, coinsFromPosts: v?.coins ?? null };
    });
    const mints = this.model.mints;
    const coins = this.db.profileCoinsList(pkey, COINS_LIST_MAX).map((r) => ({
      mint: r.mint, symbol: mints?.get?.(r.mint)?.symbol ?? null, launchAt: r.launch_at ?? null,
      peak24Usd: r.peak24_usd ?? null, buyers24: r.buyers24 ?? null, live24: r.live24 == null ? null : r.live24 === 1, partial: !!r.partial,
    }));
    const attKey = pkey.startsWith("n:") ? pkey : p.card_key;
    let attention = [];
    try {
      const att = this.model.attention;
      if (att && attKey) attention = (att.seriesOf(attKey, nowS - 86_400)?.buckets ?? []).map((b) => ({ t: b.t, buyers: b.buyers }));
    } catch { attention = []; }
    const body = {
      key: pkey, title, kind, about, firstAt: p.first_at, lastAt: p.last_at, coinsN: counts.coins, deployers: counts.deployers,
      bursts: { seen: p.bursts, maxDeployers: p.burst_max_deployers },
      posters, outcomes: { h1: summary.h1 ?? null, h6: summary.h6 ?? null, h24: summary.h24 ?? null }, coins, attention,
    };
    this.cache.delete(pkey); this.cache.set(pkey, { at: nowMs, body });
    while (this.cache.size > PROFILE_CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    return body;
  }

  /** Health (GET /api/health `profiles`). */
  snapshot() {
    if (!this.on) return { on: false };
    let counts = null;
    try { counts = this.db.profileCountsAll(); } catch { counts = null; }
    let queued = 0;
    for (const q of this.queue.values()) queued += q.mints.size;
    return { on: true, queuedKeys: this.queue.size, queuedCoins: queued, dirty: this.dirty.size, dirtyHandles: this.dirtyHandles.size, ...this.stats, ...(counts ?? {}) };
  }
}
