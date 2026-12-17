// MISSED_COINS (off | shadow | on): coins the index never learned because their launch fell in a stretch the curve stream
// delivered nothing (an outage, a reconnect). Spore learns a pump.fun coin only from its CreateEvent (lib/indexer.mjs
// onCreate) and the start-up backfill runs once, so a coin launched while the server was down stayed unknown for good and
// every trade the live streams saw for it was dropped (Dec 16 2026: $Matrioshka, launched ~03:20 UTC inside the
// 23:11-04:13 outage, $289K volume, absent from Discover, the grouping and the OG tags).
//
// This module is the bookkeeping only (no RPC, no sqlite of its own): the indexer's trade paths hand it the trades of
// mints (curve stream) and pools (pump-amm stream) the model does not know; it keeps a bounded, deduped queue of them, and
// with mode "on" drains it one at a time on its own timer through `resolve` (the indexer's #resolveMissed, which adds a
// coin through the existing look-up path on the indexer's free RPC lane), under a per-minute and a daily cap, retrying
// failures with backoff and remembering what it decided. "shadow" counts and keeps examples and never calls `resolve`.
//
// Which unknown trades are candidates:
//  - a curve trade quoted in something other than SOL (a spawn, depth >= 1, or a coin quoted in a listed asset): the
//    index tracks every such launch, so an unknown one is missed: queued at its first real trade;
//  - a curve trade of a plain SOL coin: such launches go through the trending gate (lib/trend-gate.mjs) and only the ones
//    real buyers bought get in. They are candidates only when the gate is on (`roots`), and are watched first by the
//    gate's own measure over `windowS` from first sight (`buyers` counted buyers putting in `sol` capped SOL); the
//    look-up then also needs the coin's creation time inside a known stream gap (`gap`), else the gate saw its launch;
//  - a pump-amm trade on a pool the model does not know (or that maps to a coin cached untracked): watched over the same
//    window, but its amounts are in the pool's quote mint, unknown until the look-up (WSOL, USDC, a parent pump coin), so
//    the pre-filter counts distinct net-buying wallets only (`poolBuyers`, no amount test); the look-up reads the pool for
//    its coin and applies the rule of that coin's class.
// Definitive skips (not a pool, not pump, launched while the stream was up, gate off, ...) are kept across restarts
// (`verdicts` store, bounded, with a TTL), so busy old pools are not looked up again after every restart.
// A mint whose CreateEvent this process saw (`launched`) is never a candidate: the launch path or the gate had it.

export const MISSED_DEFAULTS = Object.freeze({
  perMin: 20, daily: 3000, queueMax: 500, tries: 4, backoffS: 60, drainMs: 1000,
  buyers: 12, sol: 3, windowS: 600, minNetSol: 0.05, capSol: 3, maxTradesPerWallet: 10,
  /** Candidates watched at once (oldest dropped), wallets kept per candidate, how long a quiet one is left alone. */
  watchMax: 3000, walletMax: 64, quietS: 3600,
  /** Pool candidates: distinct net-buying wallets within the window (null: `buyers`); amounts are not in SOL there. */
  poolBuyers: null,
  /** Definitive skips kept across restarts: at most `verdictMax`, `verdictTtlDays` old, written at most every `verdictSaveMs`. */
  verdictMax: 5000, verdictTtlDays: 7, verdictSaveMs: 15 * 60_000,
  /** Decided keys remembered (oldest forgotten), launches remembered, gaps kept (days), examples in health. */
  rememberMax: 50_000, launchedMax: 200_000, gapDays: 14, gapsMax: 200, examples: 20, summaryMs: 5 * 60_000,
});

const LAMPORTS = 1e9;
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
/** Skips that stay true (kept across restarts). gate-off holds only while the gate is off; launched-while-up only while
 *  no gap (added later, e.g. MISSED_COINS_GAPS) covers the creation time it was decided on. */
const KEEP = new Set(["skipped:not-a-pool", "skipped:not-pump", "skipped:launched-while-up", "skipped:gate-off", "skipped:class-mismatch", "skipped:gate-decided"]);
/** Outcomes about the coin itself: a pool entry's verdict is remembered for its mint only for these (the others, such as
 *  gate-off or class-mismatch, come from the pool's quote, and a spawn may own a side pool quoted in WSOL). */
const COIN_LEVEL = new Set(["added", "known", "skipped:not-pump", "skipped:seen-launch", "skipped:gate-decided"]);
const positive = (v) => { try { return BigInt(v ?? 0) > 0n; } catch { return Number(v) > 0; } };

export class MissedCoins {
  /**
   * `mode`: "shadow" | "on"; `roots`: plain SOL coins are candidates (the trending gate is on); `resolve(entry)`: the
   * look-up (mode "on" only), resolving to { outcome: "added" | "known" | "skipped", why?, mint? } or throwing to retry;
   * `store`: { get(), set(v) } for the day's count and the gaps across restarts (optional); `now()`: ms.
   */
  constructor({ mode = "shadow", roots = false, cfg = {}, resolve = null, store = null, verdicts = null, extraGaps = null, log = console, now = Date.now } = {}) {
    this.mode = mode === "on" ? "on" : "shadow";
    // other known silent stretches, [fromS, toS]: the trade fill's stored gaps (kv fillGaps, 48 h, both streams; they
    // cover outages from before this switch was on) and MISSED_COINS_GAPS, an owner-given list
    this.extraGaps = typeof extraGaps === "function" ? extraGaps : () => [];
    this.roots = !!roots; this.cfg = { ...MISSED_DEFAULTS, ...cfg };
    this.resolve = resolve; this.store = store; this.verdictStore = verdicts; this.log = log; this.now = now;
    this.queue = new Map();    // key → entry, oldest first
    this.watch = new Map();    // key → candidate being measured, oldest first
    this.quiet = new Map();    // key → ms it left the watch without passing
    this.done = new Map();     // key → outcome ("added", "known", "skipped:<why>", "failed")
    this.kept = new Map();     // key → [tag, atS, tS, exact]: the definitive skips kept across restarts (KEEP)
    this.keptDirty = false; this.keptSavedAt = this.now(); this.keptChecked = false;
    this.launchedSet = new Set();
    this.examples = [];        // the last queued entries (live objects: their trade counts keep moving)
    this.lookups = [];         // ms of the lookups in the last minute
    this.busy = false; this.lastSummary = this.now();
    this.counts = { seen: 0, queued: 0, added: 0, known: 0, skipped: 0, failed: 0, retried: 0, dropped: 0, watched: 0, watchDropped: 0, quiet: 0, launchSkips: 0, restored: 0 };
    this.skippedWhy = {};
    const saved = this.#load();
    this.day = saved?.day === dayOf(this.now()) ? { day: saved.day, n: Number(saved.n) || 0 } : { day: dayOf(this.now()), n: 0 };
    this.gaps = Array.isArray(saved?.gaps) ? saved.gaps.filter((g) => Array.isArray(g) && g.length === 2 && Number.isFinite(g[0]) && Number.isFinite(g[1])) : [];
    this.#trimGaps();
    this.#loadKept();
  }

  // ---------------------------------------------------------------- trade path (no RPC, no sqlite)
  /** A CreateEvent this process saw: the launch path or the gate had that coin, so it is never a missed one. */
  launched(mint) {
    if (!mint || this.launchedSet.has(mint)) return;
    this.launchedSet.add(mint);
    if (this.launchedSet.size > this.cfg.launchedMax) this.launchedSet.delete(this.launchedSet.values().next().value);
    // a candidate already watched or queued for it (its trade came first in the stream) is dropped
    if (this.watch.delete(mint) || this.queue.delete(mint)) this.counts.launchSkips++;
  }
  isLaunched(mint) { return this.launchedSet.has(mint); }

  /** A curve TradeEvent of a mint the model does not know; `decode()` gives the decoded event (only called when needed). */
  curve(mint, decode, stream = "curve") {
    if (!mint || this.done.has(mint)) return;
    if (this.launchedSet.has(mint)) return;
    const q = this.queue.get(mint);
    if (q) { q.trades++; return; }
    const w = this.watch.get(mint);
    if (w) { this.#feed(w, decode()); return; }
    if (this.#isQuiet(mint)) return;
    const e = decode();
    if (!e || !positive(e.tokenAmount) || !positive(e.quoteAmount)) return; // a real swap, nothing less
    this.counts.seen++;
    if (e.quoteMint) { this.#enqueue({ key: mint, kind: "mint", cls: "spawn", stream, firstSeen: this.now(), trades: 1, why: null }); return; }
    if (!this.roots) return;
    this.#startWatch(mint, "mint", "root", e, stream);
  }

  /** A pump-amm Buy/SellEvent on a pool the model does not know; `decode()` gives the decoded event. */
  pool(pool, decode, stream = "pools") {
    if (!pool) return;
    const key = `pool:${pool}`;
    if (this.done.has(key)) return;
    const q = this.queue.get(key);
    if (q) { q.trades++; return; }
    const w = this.watch.get(key);
    if (w) { this.#feed(w, decode()); return; }
    if (this.#isQuiet(key)) return;
    const e = decode();
    if (!e || !positive(e.baseAmount) || !positive(e.quoteAmount)) return;
    this.counts.seen++;
    this.#startWatch(key, "pool", "pool", e, stream);
  }

  #isQuiet(key) {
    const at = this.quiet.get(key);
    if (at == null) return false;
    if (this.now() - at < this.cfg.quietS * 1000) return true;
    this.quiet.delete(key);
    return false;
  }
  #startWatch(key, kind, cls, e, stream) {
    const w = { key, kind, cls, stream, firstSeen: this.now(), trades: 0, wallets: new Map(), counted: 0, inflow: 0 };
    this.watch.set(key, w); this.counts.watched++;
    while (this.watch.size > this.cfg.watchMax) { this.watch.delete(this.watch.keys().next().value); this.counts.watchDropped++; }
    this.#feed(w, e);
  }
  /** One trade of a watched candidate, counted as the trending gate counts a buyer (net SOL in, few trades, capped). */
  #feed(w, e) {
    if (!e) return;
    w.trades++;
    const cfg = this.cfg;
    if (this.now() - w.firstSeen > cfg.windowS * 1000) return; // past the window: the tick moves it to quiet
    if (!e.user || !positive(e.quoteAmount)) return;
    let x = w.wallets.get(e.user);
    if (!x) { if (w.wallets.size >= cfg.walletMax) return; w.wallets.set(e.user, x = { net: 0, n: 0, k: -1 }); }
    x.n++;
    // a pool's amounts are in its quote mint's base units (not known yet): only the sign of a wallet's net is used there
    const pool = w.kind === "pool", q = Number(e.quoteAmount) / (pool ? 1 : LAMPORTS);
    x.net += e.isBuy ? q : -q;
    const k = x.n > cfg.maxTradesPerWallet ? -1 : pool ? (x.net > 0 ? 0 : -1) : x.net >= cfg.minNetSol ? Math.min(x.net, cfg.capSol) : -1;
    if (x.k >= 0) { w.counted--; w.inflow -= x.k; }
    if (k >= 0) { w.counted++; w.inflow += k; }
    x.k = k;
    if (pool ? w.counted >= (cfg.poolBuyers ?? cfg.buyers) : w.counted >= cfg.buyers && w.inflow >= cfg.sol) {
      this.watch.delete(w.key);
      const why = { counted: w.counted, ...(pool ? {} : { inflowSol: Math.round(w.inflow * 100) / 100 }), secs: Math.round((this.now() - w.firstSeen) / 1000), wallets: w.wallets.size };
      this.#enqueue({ key: w.key, kind: w.kind, cls: w.cls, stream: w.stream, firstSeen: w.firstSeen, trades: w.trades, why });
    }
  }
  #enqueue(entry) {
    if (this.queue.has(entry.key) || this.done.has(entry.key)) return;
    // the oldest goes; it rests like a quiet candidate, so a full queue does not churn the same keys back in at once
    while (this.queue.size >= this.cfg.queueMax) { const k = this.queue.keys().next().value; this.queue.delete(k); this.quiet.set(k, this.now()); this.counts.dropped++; }
    entry.tries = 0; entry.nextAt = 0;
    this.queue.set(entry.key, entry); this.counts.queued++;
    this.examples.push(entry);
    if (this.examples.length > this.cfg.examples) this.examples.shift();
  }

  // ---------------------------------------------------------------- gaps (the curve stream's silent stretches)
  /** A stretch (ms) the curve stream delivered nothing (LogsSubscriber onGap): launches in it were never seen. */
  gap(fromMs, toMs) {
    if (!(toMs > fromMs)) return;
    this.gaps.push([Math.floor(fromMs / 1000), Math.ceil(toMs / 1000)]);
    this.#trimGaps(); this.#save();
  }
  /** Whether a coin created at `createdAtS` launched inside a known gap (or within the gate's window before one). */
  inGap(createdAtS) {
    if (!Number.isFinite(createdAtS)) return false;
    const before = this.cfg.windowS + 60, after = 60, hit = ([a, b]) => createdAtS >= a - before && createdAtS <= b + after;
    if (this.gaps.some(hit)) return true;
    try { return (this.extraGaps() ?? []).some((g) => Array.isArray(g) && Number.isFinite(g[0]) && Number.isFinite(g[1]) && hit(g)); } catch { return false; }
  }
  /**
   * The earliest creation time (s) any known gap would count (its start less the gate's window), null with no gap. A coin
   * whose curve's newest signature is older than this was created before every gap: launched while the stream was up.
   */
  earliestGap({ minS = 0 } = {}) {
    let min = Infinity;
    for (const [a, b] of this.gaps) if (a < min && b - a >= minS) min = a;
    try { for (const g of this.extraGaps() ?? []) if (Array.isArray(g) && Number.isFinite(g[0]) && Number.isFinite(g[1]) && g[0] < min && g[1] - g[0] >= minS) min = g[0]; } catch { /* the stored gaps alone */ }
    return Number.isFinite(min) ? min - (this.cfg.windowS + 60) : null;
  }
  #trimGaps() {
    const old = Math.floor(this.now() / 1000) - this.cfg.gapDays * 86400;
    this.gaps = this.gaps.filter(([, b]) => b >= old).slice(-this.cfg.gapsMax);
  }

  // ---------------------------------------------------------------- timer
  /** One timer turn: expire watches, the summary line, and (mode "on") at most one look-up within the caps. */
  tick() {
    const now = this.now(), win = this.cfg.windowS * 1000;
    for (const [k, w] of this.watch) {
      if (now - w.firstSeen <= win) break; // oldest first
      this.watch.delete(k); this.quiet.set(k, now); this.counts.quiet++;
    }
    if (this.quiet.size > this.cfg.watchMax * 4) for (const k of this.quiet.keys()) { this.quiet.delete(k); if (this.quiet.size <= this.cfg.watchMax * 2) break; }
    if (!this.keptChecked) this.#checkKept(); // first turn: the trade fill's gaps are loaded by now
    if (this.keptDirty && now - this.keptSavedAt >= this.cfg.verdictSaveMs) this.flush();
    if (now - this.lastSummary >= this.cfg.summaryMs) { this.lastSummary = now; this.log.info?.(this.summary()); }
    if (this.mode !== "on" || this.busy || !this.resolve || !this.queue.size) return null;
    if (!this.#room(now)) return null;
    let entry = null;
    for (const q of this.queue.values()) if (q.nextAt <= now) { entry = q; break; }
    if (!entry) return null;
    this.lookups.push(now); this.day.n++; this.#save();
    this.busy = true;
    const run = (async () => {
      try {
        const r = (await this.resolve(entry)) ?? { outcome: "known" };
        this.queue.delete(entry.key);
        this.#decide(entry, r);
      } catch (e) {
        entry.tries++;
        if (entry.tries >= this.cfg.tries) {
          this.queue.delete(entry.key); this.counts.failed++; this.#remember(entry.key, "failed");
          this.log.warn?.(`missed coins: ${entry.key} given up after ${entry.tries} tries: ${e?.message ?? e}`);
        } else { entry.nextAt = this.now() + this.cfg.backoffS * 1000 * 2 ** (entry.tries - 1); this.counts.retried++; }
      } finally { this.busy = false; }
    })();
    return run;
  }
  #decide(entry, { outcome, why = null, mint = null, createdAt = null, exact = true }) {
    const tag = outcome === "skipped" ? `skipped:${why ?? "?"}` : outcome;
    if (outcome === "added") this.counts.added++;
    else if (outcome === "skipped") { this.counts.skipped++; this.skippedWhy[why ?? "?"] = (this.skippedWhy[why ?? "?"] ?? 0) + 1; }
    else this.counts.known++;
    // launched-while-up keeps the creation time it was decided on (exact, or an upper bound): a gap added later reopens it
    const t = Number.isFinite(createdAt) ? createdAt : Math.floor(this.now() / 1000);
    this.#remember(entry.key, tag); this.#keep(entry.key, tag, t, exact);
    // a pool entry's verdict holds for its coin only when it is about the coin (COIN_LEVEL), not about that pool's quote
    if (mint && mint !== entry.key && (entry.kind !== "pool" || COIN_LEVEL.has(tag))) {
      this.#remember(mint, tag); this.#keep(mint, tag, t, exact); this.queue.delete(mint); this.watch.delete(mint);
    }
    entry.outcome = tag; entry.mint = mint ?? (entry.kind === "mint" ? entry.key : null);
  }
  #keep(key, tag, t, exact) {
    if (!KEEP.has(tag) || !this.verdictStore) return;
    this.kept.delete(key); this.kept.set(key, [tag, Math.floor(this.now() / 1000), t, exact ? 1 : 0]);
    while (this.kept.size > this.cfg.verdictMax) this.kept.delete(this.kept.keys().next().value);
    this.keptDirty = true;
  }
  /** Whether a kept verdict still holds: within its TTL, gate-off only with the gate off, launched-while-up only outside every gap. */
  #holds([tag, at, t, exact], nowS) {
    if (!(nowS - at < this.cfg.verdictTtlDays * 86400)) return false;
    if (tag === "skipped:gate-off") return !this.roots;
    if (tag === "skipped:launched-while-up") {
      if (exact) return !this.inGap(t);
      const first = this.earliestGap();
      return first == null || first > t; // created at or before t: every gap starts later
    }
    return true;
  }
  #loadKept() {
    let saved = null;
    try { saved = this.verdictStore?.get?.() ?? null; } catch { saved = null; }
    if (!Array.isArray(saved?.v)) return;
    const nowS = Math.floor(this.now() / 1000);
    for (const r of saved.v) {
      if (!Array.isArray(r) || r.length < 5 || typeof r[0] !== "string" || !KEEP.has(r[1]) || !Number.isFinite(r[2]) || !Number.isFinite(r[3])) continue;
      const v = [r[1], r[2], r[3], r[4] ? 1 : 0];
      if (!this.#holds(v, nowS)) continue;
      this.kept.set(r[0], v); this.done.set(r[0], r[1]);
    }
    while (this.kept.size > this.cfg.verdictMax) { const k = this.kept.keys().next().value; this.kept.delete(k); this.done.delete(k); }
    this.counts.restored = this.kept.size;
    if (this.kept.size !== saved.v.length) this.keptDirty = true; // the next write leaves out what no longer holds
  }
  /** Once, at the first turn: kept launched-while-up verdicts a gap known only now (the trade fill's, loaded late) reopens. */
  #checkKept() {
    this.keptChecked = true;
    const nowS = Math.floor(this.now() / 1000);
    for (const [k, v] of this.kept) if (!this.#holds(v, nowS)) { this.kept.delete(k); if (this.done.get(k) === v[0]) this.done.delete(k); this.keptDirty = true; }
  }
  /** Writes the kept verdicts (the timer does it at most every verdictSaveMs; the indexer's stop at the end). */
  flush() {
    if (!this.verdictStore || !this.keptDirty) return;
    this.keptDirty = false; this.keptSavedAt = this.now();
    try { this.verdictStore.set({ v: [...this.kept].map(([k, [tag, at, t, exact]]) => [k, tag, at, t, exact]) }); } catch { this.keptDirty = true; }
  }
  #remember(key, tag) {
    this.done.set(key, tag);
    if (this.done.size > this.cfg.rememberMax) this.done.delete(this.done.keys().next().value);
  }
  /** Room under the per-minute and the daily caps (the day is UTC). */
  #room(now) {
    while (this.lookups.length && now - this.lookups[0] >= 60_000) this.lookups.shift();
    const d = dayOf(now);
    if (this.day.day !== d) this.day = { day: d, n: 0 };
    return this.lookups.length < this.cfg.perMin && this.day.n < this.cfg.daily;
  }
  #load() { try { return this.store?.get?.() ?? null; } catch { return null; } }
  #save() { try { this.store?.set?.({ day: this.day.day, n: this.day.n, gaps: this.gaps }); } catch { /* counts start again at worst */ } }

  // ---------------------------------------------------------------- health
  summary() {
    const c = this.counts, by = (cls) => [...this.queue.values()].filter((q) => q.cls === cls).length;
    return `missed coins (${this.mode}): ${this.queue.size} queued (${by("spawn")} spawn, ${by("root")} SOL, ${by("pool")} pool), ${this.watch.size} watched; since start ${c.queued} queued, ${c.added} added, ${c.known} known, ${c.skipped} skipped, ${c.failed} failed, ${c.dropped} dropped; ${this.day.n}/${this.cfg.daily} look-ups today`;
  }
  snapshot() {
    const now = this.now();
    while (this.lookups.length && now - this.lookups[0] >= 60_000) this.lookups.shift();
    return {
      mode: this.mode, roots: this.roots, queued: this.queue.size, watching: this.watch.size, launchesSeen: this.launchedSet.size, remembered: this.done.size, kept: this.kept.size,
      counts: { ...this.counts }, skippedWhy: { ...this.skippedWhy },
      budget: { perMin: this.cfg.perMin, lastMin: this.lookups.length, daily: this.cfg.daily, today: this.day.day === dayOf(now) ? this.day.n : 0, queueMax: this.cfg.queueMax },
      otherGaps: (() => { try { return (this.extraGaps() ?? []).length; } catch { return 0; } })(),
      gaps: this.gaps.slice(-5).map(([a, b]) => ({ from: new Date(a * 1000).toISOString(), to: new Date(b * 1000).toISOString() })),
      examples: this.examples.slice().reverse().map((q) => ({ key: q.key, kind: q.kind, cls: q.cls, stream: q.stream, firstSeen: new Date(q.firstSeen).toISOString(), trades: q.trades, ...(q.why ? { why: q.why } : {}), ...(q.outcome ? { outcome: q.outcome } : {}), ...(q.mint && q.mint !== q.key ? { mint: q.mint } : {}) })),
    };
  }
}
