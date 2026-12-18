// OUTCOME_LOG=off|shadow (smart-filter plan Dec 18 2026, slices S2 + S3; owner decisions of Dec 18 override the plan):
// what became of the coins Spore SHOWS, recorded live, nothing shown on the site. Tables `outcome_rows` (numbers only,
// one per (mint, surface)) and `outcome_snaps` (the S3 JSON, insert-only plus the one snap5 update), trimmed together.
//
// Entry. A coin is "shown" the first time a built list carries it, per surface: `new` (a New card's coins, only once
// the row passes the page's default minimums NEW_MIN_MCAP / NEW_MIN_HOLDERS: below them a default reader does not see
// it yet, and the next body brings it back when it passes), `trending` (a stories body's card coins and loose rows;
// never dust or copies), `story` (a stories card of 2+ coins). The built bodies are public fields (lib/new-coins.mjs
// `hit`, lib/coinrows.mjs `story`), polled every 2 s by object identity: nothing in those files calls in here. Entry
// price = model.priceOf(mint).priceUsd at detection: always there and the same source as every later trade price
// (lib/indexer.mjs #recordTrade prices a trade from the post-trade reserves), so all multiples are on one scale. The
// row's own shown price / cap and the build's age (`lag_ms`) are kept beside it. "The first trade 5 s after shown" was
// rejected: a quiet coin has no trade for minutes and would need a pending state. A (mint, surface) is entered once ever
// (the open map, then one primary-key read); at most ENTRY_MAX entries and ENTRY_TRY_MAX attempts (ENTRY_BUDGET_MS) a
// tick; a key skipped for no price or a full map is not tried again for SKIP_MS.
// The lists are built only while a page reads them (or with OUTCOME_LOG_SELF_VIEW=on): no page, nothing shown, no row.
//
// Own-unit multiple. priceUsd of a child coin (depth > 0, quoted in a parent pump coin) moves with its parent; so beside
// the USD multiples each row keeps `entry_pxq` (priceOf().priceQuote, the coin's own quote units), `peak_q` /
// `peak_q_at`, `depth` and `quote_mint`. For depth > 0 rows judge the peak on `peak_q`, not `peak`. The trade's
// priceQuote is the post-trade reserve price (lib/indexer.mjs tradeOfEvent; an execution price only on a drained curve).
//
// Following. The hub's `trade` event (fresh rows only, curve and pool) feeds `trade(d)`: one Map look-up, O(1) per open
// row, no db, no allocation: running max / min, the lowest point before the peak, first 2x / 5x / 10x, buy / sell counts.
// After graduation priceOf reads the pool, and pool trades (LIVE_POOLS) arrive on the same event, so the peak runs on.
// Checkpoints (10, 20, 30 min, 1 h, 6 h, 24 h; 72 h with CLOSE_H 72) read the current price (it covers a stream gap) and
// keep `b<N>` = best multiple so far and `l<N>` = multiple then; with no current USD price `l<N>` carries the last known
// price (bit in `cp_carried`); one more than 10 % of its interval overdue is null (late). `cp_done` holds the settled
// checkpoints, so a restart never counts one twice; misses found at reload go to checkpointsLateReload, not checkpointsLate.
// NO stop floor (owner): a 5K -> 3K -> 18K coin has peak 3.6 and dip_pre 0.6. Rows close at CLOSE_H with the summary only.
//
// Dead (owner, provisional thresholds, to be set from data): wallets hold <= DEAD_HELD_PCT % of the supply (reserves:
// lib/holder-book.mjs tokensOut; on the curve about the starting cap), no buy for DEAD_QUIET_MIN (from the last buy, the
// entry or the reload, so downtime never counts as quiet) and, only when lib/holder-book.mjs already knows the coin, at
// most DEAD_HOLDERS holders. First time only; the row stays open, so "did well, then dead" and a revival both show.
//
// Snapshot (S3): taken in the entry tick from what Spore had then (the built row is older than the entry; stored facts
// were written before it), JSON in `snap`; `snap5` at entry + 5 min from that moment's state, written only within
// SNAP5_MS * (1 + LATE_SHARE) + SCAN_MS of the entry (after a restart or a late scan it stays null). Nothing later is read in.
//
// Cost: writes batched every 1 s (<= FLUSH_MAX rows a transaction). The whole 1 s tick is measured (ticksOver50,
// longestTickMs) and has a TICK_BUDGET_MS budget: past it the scan, trim and flush wait for the next tick. Every step is
// measured too (slicesOver50, longestSliceMs). Memory: at most MAX_OPEN open rows (new entries are dropped past it; open
// rows are never evicted). Rows kept KEEP_DAYS and at most MAX_ROWS (closed rows trimmed oldest first, TRIM_MAX a
// minute). Restart: open rows are paged back in; their `gaps` + 1 is written with the page (no full-row rewrite).
import { performance } from "node:perf_hooks";
import { tokensOut, SUPPLY } from "./holder-book.mjs";

export const SURFACES = Object.freeze(["new", "trending", "story"]);
/** The New page's default minimums: mirror web/src/lib/discover-new.ts DEFAULT_MIN ({ mcap: 4000, holders: 5 }). */
export const NEW_MIN_MCAP = 4_000, NEW_MIN_HOLDERS = 5;
/** Checkpoints (minutes after entry); 4320 only with CLOSE_H 72. */
export const CP_MIN = Object.freeze([10, 20, 30, 60, 360, 1440, 4320]);
export const POLL_MS = 2_000, TICK_MS = 1_000, SCAN_MS = 5_000, MINUTE_MS = 60_000, SELF_VIEW_MS = 30_000;
export const ENTRY_MAX = 50, CP_MAX = 200, FLUSH_MAX = 500, SCAN_MAX = 2_000, TRIM_MAX = 500, RELOAD_PAGE = 500;
/** Entry attempts a tick at most, and the entry drain's time budget (ms); the whole tick's budget (ms). */
export const ENTRY_TRY_MAX = 300, ENTRY_BUDGET_MS = 10, TICK_BUDGET_MS = 30;
/** A key skipped for no price or a full map waits this long (ms); at most SKIP_MAX such keys remembered. */
export const SKIP_MS = 60_000, SKIP_MAX = 20_000;
/** A moved max / min is written at most this often (ms); a checkpoint, 2x/5x/10x, dead, migration and close at once. */
export const WRITE_EVERY_MS = 60_000;
/** snap5 this long after entry (ms); a checkpoint more than LATE_SHARE of its interval overdue is null. */
export const SNAP5_MS = 5 * 60_000, LATE_SHARE = 0.1;
/** Candidates waiting for entry, keys known to be stored (skips the PK read), closed peaks for p50/p90: at most. */
export const PENDING_MAX = 5_000, KNOWN_MAX = 100_000, PEAK_RING = 2_000;

const SLOW_MS = 50;
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Number(x.toPrecision(4)));
const pos = (x) => { const v = x == null ? NaN : Number(x); return Number.isFinite(v) && v > 0 ? v : null; };

// outcome_rows holds numbers only (about 60 short columns, well under the ~1 000 bytes a WITHOUT ROWID row keeps on its
// own 4 KB page, so no overflow pages); the JSON lives in outcome_snaps (a rowid table: up to ~4 000 bytes in-page).
const DDL = `
CREATE TABLE IF NOT EXISTS outcome_rows (mint TEXT NOT NULL, surface TEXT NOT NULL, entry_at INTEGER NOT NULL, entry_px REAL, entry_pxq REAL, depth INTEGER, quote_mint TEXT,
  entry_mcap REAL, shown_px REAL, shown_mcap REAL, lag_ms INTEGER,
  b10 REAL, b20 REAL, b30 REAL, b60 REAL, b360 REAL, b1440 REAL, b4320 REAL,
  l10 REAL, l20 REAL, l30 REAL, l60 REAL, l360 REAL, l1440 REAL, l4320 REAL, cp_done INTEGER NOT NULL DEFAULT 0, cp_carried INTEGER NOT NULL DEFAULT 0,
  peak REAL, peak_at INTEGER, peak_q REAL, peak_q_at INTEGER, dip_pre REAL, dip_all REAL, dip_all_at INTEGER, t2 INTEGER, t5 INTEGER, t10 INTEGER,
  buys INTEGER, sells INTEGER, buy_usd REAL, sell_usd REAL, last_px REAL, last_at INTEGER, complete_at INTEGER, migrated_at INTEGER, pool_feed INTEGER,
  dead_at INTEGER, dead_mcap REAL, dead_held_pct REAL, dead_holders INTEGER, dead_quiet_min REAL, gaps INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0, closed_at INTEGER, PRIMARY KEY (mint, surface)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS outcome_rows_entry ON outcome_rows(entry_at);
CREATE INDEX IF NOT EXISTS outcome_rows_open ON outcome_rows(entry_at) WHERE closed = 0;
CREATE TABLE IF NOT EXISTS outcome_snaps (mint TEXT NOT NULL, surface TEXT NOT NULL, snap TEXT, snap5 TEXT, PRIMARY KEY (mint, surface));
`;
const MUT = ["b10", "b20", "b30", "b60", "b360", "b1440", "b4320", "l10", "l20", "l30", "l60", "l360", "l1440", "l4320", "cp_done", "cp_carried",
  "peak", "peak_at", "peak_q", "peak_q_at", "dip_pre", "dip_all", "dip_all_at", "t2", "t5", "t10",
  "buys", "sells", "buy_usd", "sell_usd", "last_px", "last_at", "complete_at", "migrated_at", "dead_at", "dead_mcap", "dead_held_pct", "dead_holders", "dead_quiet_min", "gaps", "closed", "closed_at"];
const FIXED = ["mint", "surface", "entry_at", "entry_px", "entry_pxq", "depth", "quote_mint", "entry_mcap", "shown_px", "shown_mcap", "lag_ms", "pool_feed"];

/** The recorder, or null when OUTCOME_LOG is off (then no table, timer or subscriber exists). */
export function makeOutcomeLog({ cfg, ...rest }) {
  if (!cfg || cfg.mode === "off") return null;
  return new OutcomeLog({ cfg, ...rest });
}

export class OutcomeLog {
  /**
   * `cfg`: config.mjs `outcomeLog`; `db`: lib/db.mjs Db; `model`: lib/model.mjs (coins, priceOf, coinRows, newCoins,
   * holderBook, wakeups, storyIndex); `livePools`: cfg.livePools (pool trades on the stream).
   */
  constructor({ cfg, db, model, livePools = true, now = Date.now, log = console, timers = { setInterval, clearInterval } }) {
    this.cfg = cfg; this.db = db; this.model = model; this.livePools = !!livePools; this.now = now; this.log = log; this.timers = timers;
    this.closeMs = cfg.closeH * 3_600_000;
    this.cps = CP_MIN.map((m, i) => ({ i, min: m, ms: m * 60_000 })).filter((c) => c.min <= cfg.closeH * 60);
    this.open = new Map(); // mint → coin { mint, rows: [row], firstAt, lastBuyAt, reloadAt, completeAt, migratedAt, deadNext }
    this.openRows = 0;
    this.cpq = this.cps.map(() => ({ a: [], h: 0 })); // per checkpoint: rows in due order, `h` the head
    this.dirty = new Set();
    this.pending = []; this.pendingKeys = new Set(); this.known = new Set();
    this.skip = new Map(); // key → retry time, for keys skipped for no price or a full map
    this.scanned = new WeakSet(); // bodies already read (object identity)
    this.scanIt = null; this.scanStart = 0; this.minuteAt = 0; this.pollAt = 0; this.selfAt = 0;
    this.peaks = []; this.peakAt = 0;
    this.rows = 0; this.rowsCounted = false; this.meanBytes = 0; this.bytesN = 0;
    this.reloading = false; this.timer = null; this.stopped = false;
    this.stats = { entered: { new: 0, trending: 0, story: 0 }, closed: 0, checkpointsFilled: 0, checkpointsCarried: 0, checkpointsLate: 0, checkpointsLateReload: 0,
      snap5Late: 0, dead: 0, migrated: 0, completed: 0, reloaded: 0, reloadClosed: 0, trimmed: 0, written: 0,
      dropped: 0, droppedTries: 0, noPrice: 0, noPriceTries: 0, pendingDropped: 0, errors: 0, lastError: null,
      longestSliceMs: 0, slicesOver50: 0, longestTickMs: 0, ticksOver50: 0, tickDeferred: 0, trades: 0 };
    this.db.db.exec(DDL);
    const D = this.db.db;
    this.q = {
      has: D.prepare("SELECT closed FROM outcome_rows WHERE mint = ? AND surface = ?"),
      ins: D.prepare(`INSERT OR IGNORE INTO outcome_rows (${[...FIXED, ...MUT].join(", ")}) VALUES (${[...FIXED, ...MUT].map((k) => "@" + k).join(", ")})`),
      insSnap: D.prepare("INSERT OR IGNORE INTO outcome_snaps (mint, surface, snap, snap5) VALUES (?, ?, ?, ?)"),
      upd: D.prepare(`UPDATE outcome_rows SET ${MUT.map((k) => `${k} = @${k}`).join(", ")} WHERE mint = @mint AND surface = @surface`),
      snap5: D.prepare("UPDATE outcome_snaps SET snap5 = ? WHERE mint = ? AND surface = ?"),
      page: D.prepare(`SELECT r.*, s.snap5 IS NOT NULL AS has_snap5 FROM outcome_rows r LEFT JOIN outcome_snaps s ON s.mint = r.mint AND s.surface = r.surface
        WHERE r.closed = 0 AND (r.entry_at, r.mint, r.surface) > (?, ?, ?) ORDER BY r.entry_at, r.mint, r.surface LIMIT ?`),
      reopen: D.prepare("UPDATE outcome_rows SET gaps = gaps + 1, cp_done = ? WHERE mint = ? AND surface = ?"),
      closeOld: D.prepare("UPDATE outcome_rows SET closed = 1, closed_at = ?, gaps = gaps + 1 WHERE mint = ? AND surface = ?"),
      countDay: D.prepare("SELECT COUNT(*) AS n FROM outcome_rows WHERE entry_at >= ? AND entry_at < ?"),
      oldest: D.prepare("SELECT MIN(entry_at) AS t FROM outcome_rows"),
      trimOld: D.prepare("SELECT mint, surface FROM outcome_rows WHERE closed = 1 AND entry_at < ? ORDER BY entry_at LIMIT ?"),
      trimAny: D.prepare("SELECT mint, surface FROM outcome_rows WHERE closed = 1 ORDER BY entry_at LIMIT ?"),
      del: D.prepare("DELETE FROM outcome_rows WHERE mint = ? AND surface = ?"),
      delSnap: D.prepare("DELETE FROM outcome_snaps WHERE mint = ? AND surface = ?"),
    };
  }

  // ------------------------------------------------------------------ life cycle
  /** Pages the open rows back in (RELOAD_PAGE a slice), counts the stored rows (a day a slice), then starts the timers. */
  async start({ timers = true } = {}) {
    if (this.cfg.wide === "on") this.log.warn?.("outcome log: OUTCOME_LOG_WIDE=on is not built (every launch, for when Helius is back): recording shown coins only");
    this.reloading = true;
    try {
      let k = [-1, "", ""];
      for (;;) {
        const page = this.#measure(() => this.#reloadPage(k));
        if (!page) break;
        k = page;
        await new Promise((r) => setImmediate(r));
        if (this.stopped) return;
      }
      const t0 = this.#measure(() => this.q.oldest.get()?.t ?? null);
      let n = 0;
      if (t0 != null) {
        const end = this.now() + 86_400_000;
        for (let t = t0; t < end; t += 86_400_000) {
          n += this.#measure(() => Number(this.q.countDay.get(t, t + 86_400_000)?.n ?? 0));
          await new Promise((r) => setImmediate(r));
          if (this.stopped) return;
        }
      }
      this.rows += n; this.rowsCounted = true;
    } catch (e) { this.#err(e); } finally { this.reloading = false; }
    if (timers && !this.stopped && !this.timer) {
      this.timer = this.timers.setInterval(() => this.tick(), TICK_MS);
      this.timer?.unref?.();
    }
  }
  stop() {
    this.stopped = true;
    if (this.timer) { this.timers.clearInterval(this.timer); this.timer = null; }
    try { while (this.dirty.size) { const before = this.dirty.size; this.flush(); if (this.dirty.size >= before) break; } } catch (e) { this.#err(e); }
  }

  /** One page of open rows; returns the last key, or null when none was left. The restart (gaps + 1, missed checkpoints) is written with it. */
  #reloadPage([t, m, s]) {
    const rows = this.q.page.all(t, m, s, RELOAD_PAGE);
    if (!rows.length) return null;
    const now = this.now(), closeAll = [], back = [];
    for (const x of rows) {
      if (now - x.entry_at >= this.closeMs) { closeAll.push(x); continue; }
      back.push(this.#rowOf(x, now));
    }
    this.db.transaction(() => {
      for (const x of closeAll) { this.q.closeOld.run(now, x.mint, x.surface); this.stats.reloadClosed++; }
      for (const r of back) this.q.reopen.run(r.cpDone, r.mint, r.surface);
    });
    for (const r of back) { this.#attach(r, now); this.stats.reloaded++; }
    const last = rows[rows.length - 1];
    return rows.length < RELOAD_PAGE ? null : [last.entry_at, last.mint, last.surface];
  }
  /** A stored open row back in memory: `gaps` + 1, its checkpoints still to come queued, the missed ones late (reload). */
  #rowOf(x, now) {
    const r = newRow(x.mint, x.surface, x.entry_at, x.entry_px);
    Object.assign(r, { entryPxq: x.entry_pxq, depth: x.depth, quoteMint: x.quote_mint, entryMcap: x.entry_mcap, shownPx: x.shown_px, shownMcap: x.shown_mcap, lagMs: x.lag_ms,
      max: x.peak ?? 1, maxAt: x.peak_at ?? x.entry_at, maxQ: x.peak_q ?? 1, maxQAt: x.peak_q_at ?? x.entry_at,
      runMin: x.dip_all ?? 1, minAt: x.dip_all_at ?? x.entry_at, preMin: x.dip_pre ?? 1, t2: x.t2, t5: x.t5, t10: x.t10, buys: x.buys ?? 0, sells: x.sells ?? 0,
      buyUsd: x.buy_usd ?? 0, sellUsd: x.sell_usd ?? 0, lastPx: x.last_px, lastAt: x.last_at, gaps: (x.gaps ?? 0) + 1, stored: true,
      snap5Done: !!x.has_snap5 || now - x.entry_at > SNAP5_MS * (1 + LATE_SHARE), cpDone: x.cp_done ?? 0, cpCarried: x.cp_carried ?? 0,
      completeAt: x.complete_at, migratedAt: x.migrated_at, poolFeed: x.pool_feed });
    if (x.dead_at != null) r.dead = { at: x.dead_at, mcap: x.dead_mcap, held: x.dead_held_pct, holders: x.dead_holders, quiet: x.dead_quiet_min };
    for (const cp of this.cps) {
      const bit = 1 << cp.i;
      r.b[cp.i] = x[`b${cp.min}`]; r.l[cp.i] = x[`l${cp.min}`];
      if (r.cpDone & bit) continue; // settled before the restart (filled or counted late then)
      if (now - (r.entryAt + cp.ms) > LATE_SHARE * cp.ms) { r.cpDone |= bit; this.stats.checkpointsLateReload++; }
    }
    r.reloaded = true;
    return r;
  }

  // ------------------------------------------------------------------ the live stream (hot path)
  /** A hub `trade` event: O(1) per open row of the coin, no db, no allocation. */
  trade(d) {
    const coin = this.open.get(d?.mint);
    if (coin === undefined) return;
    const px = d.priceUsd, pq = d.priceQuote;
    if (!(px > 0) && !(pq > 0)) return;
    const now = this.now(), buy = !!d.isBuy, usd = d.valueUsd > 0 ? d.valueUsd : 0;
    this.stats.trades++;
    if (buy) coin.lastBuyAt = now;
    const rows = coin.rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.closed) continue;
      this.#observe(r, px, pq, now);
      if (buy) { r.buys++; r.buyUsd += usd; } else { r.sells++; r.sellUsd += usd; }
    }
  }
  /** One price seen at `now` (a trade or a checkpoint read): running max / min, dip before the peak, 2x / 5x / 10x; the own-unit peak. */
  #observe(r, px, pq, now) {
    if (px > 0) {
      const m = px / r.entryPx;
      r.lastPx = px; r.lastAt = now;
      if (m < r.runMin) { r.runMin = m; r.minAt = now; r.moved = true; }
      if (m > r.max) {
        r.max = m; r.maxAt = now; r.preMin = r.runMin; r.moved = true;
        if (m >= 2 && r.t2 == null) { r.t2 = now; this.#mark(r); }
        if (m >= 5 && r.t5 == null) { r.t5 = now; this.#mark(r); }
        if (m >= 10 && r.t10 == null) { r.t10 = now; this.#mark(r); }
      }
    }
    if (pq > 0 && r.entryPxq > 0) { const q = pq / r.entryPxq; if (q > r.maxQ) { r.maxQ = q; r.maxQAt = now; r.moved = true; } }
  }
  #mark(r) { if (!r.dirty) { r.dirty = true; this.dirty.add(r); } }

  // ------------------------------------------------------------------ timers
  /**
   * The 1 s timer: entries (every 2 s), checkpoints, the open-coin scan (a pass every 5 s), the minute work, the flush.
   * The whole tick is measured; past TICK_BUDGET_MS the scan, trim and flush wait for the next tick.
   */
  tick() {
    if (this.stopped) return;
    const now = this.now(), t0 = performance.now(), over = () => performance.now() - t0 > TICK_BUDGET_MS;
    try {
      if (now - this.pollAt >= POLL_MS) { this.pollAt = now; this.#measure(() => this.pollTick()); }
      this.#measure(() => this.checkpoints());
      if (over()) { this.stats.tickDeferred++; return; }
      if (this.scanIt || now - this.scanStart >= SCAN_MS) this.#measure(() => this.scan());
      if (over()) { this.stats.tickDeferred++; return; }
      if (!this.reloading && now - this.minuteAt >= MINUTE_MS) { this.minuteAt = now; this.#measure(() => this.trim()); }
      if (over()) { this.stats.tickDeferred++; return; }
      this.#measure(() => this.flush());
      if (this.cfg.selfView === "on" && now - this.selfAt >= SELF_VIEW_MS && !over()) { this.selfAt = now; this.#selfView(); }
    } catch (e) { this.#err(e); } finally {
      const ms = performance.now() - t0;
      if (ms > this.stats.longestTickMs) this.stats.longestTickMs = Math.round(ms * 100) / 100;
      if (ms > SLOW_MS) this.stats.ticksOver50++;
    }
  }
  #measure(fn) {
    const t = performance.now();
    try { return fn(); } finally {
      const ms = performance.now() - t;
      if (ms > this.stats.longestSliceMs) this.stats.longestSliceMs = Math.round(ms * 100) / 100;
      if (ms > SLOW_MS) this.stats.slicesOver50++;
    }
  }
  /**
   * OUTCOME_LOG_SELF_VIEW=on: the New list and the 5m stories (only that tf) are asked for as a page would. Note: asking
   * New sets its askedAt, so lib/new-coins.mjs keeps its per-trade record() work and its X post reads on around the clock.
   */
  #selfView() {
    const nc = this.model.newCoins, cr = this.model.coinRows;
    try { nc?.serve?.({ stale: true })?.catch?.(() => {}); } catch { /* the list's own fault */ }
    try { cr?.stories?.("5m", { stale: true })?.catch?.(() => {}); } catch { /* the list's own fault */ }
  }

  /** Reads bodies not read yet into the pending line, then enters at most ENTRY_MAX of it (ENTRY_TRY_MAX tries, ENTRY_BUDGET_MS). */
  pollTick() {
    const nc = this.model.newCoins?.hit, story = this.model.coinRows?.story, now = this.now();
    if (nc?.body && !this.scanned.has(nc.body)) {
      this.scanned.add(nc.body);
      for (const [i, card] of (nc.body.cards ?? []).entries()) for (const row of card?.coins ?? []) {
        if (!passesNewMin(row)) continue; // a default reader does not see it yet: the next body brings it back
        this.#want(row, "new", card, i, "new", nc.builtAt, now);
      }
    }
    if (story instanceof Map) {
      for (const [tf, hit] of story) {
        const body = hit?.body;
        if (!body || this.scanned.has(body)) continue;
        this.scanned.add(body);
        for (const [i, card] of (body.cards ?? []).entries()) {
          const coins = card?.coins ?? [];
          for (const row of coins) {
            this.#want(row, "trending", card, i, tf, hit.builtAt, now);
            if (coins.length >= 2) this.#want(row, "story", card, i, tf, hit.builtAt, now);
          }
        }
        for (const [i, row] of (body.loose ?? []).entries()) this.#want(row, "trending", null, i, tf, hit.builtAt, now);
      }
    }
    const t0 = performance.now();
    let n = 0, tries = 0;
    while (this.pending.length && n < ENTRY_MAX && tries < ENTRY_TRY_MAX && performance.now() - t0 < ENTRY_BUDGET_MS) {
      tries++;
      const p = this.pending.shift();
      this.pendingKeys.delete(p.key);
      if (this.#enter(p)) n++;
    }
  }
  #want(row, surface, card, pos, tf, builtAt, now) {
    const mint = row?.mint;
    if (typeof mint !== "string" || !mint) return;
    const key = mint + "|" + surface;
    if (this.pendingKeys.has(key) || this.known.has(key)) return;
    const until = this.skip.get(key);
    if (until !== undefined && until > now) return;
    if (this.open.get(mint)?.rows.some((r) => r.surface === surface)) return;
    if (this.pending.length >= PENDING_MAX) { this.stats.pendingDropped++; return; }
    this.pendingKeys.add(key);
    this.pending.push({ key, mint, surface, row, card, pos, tf, builtAt });
  }
  /** One candidate: entered (true), or skipped (known, no price, the map full). */
  #enter(p) {
    const { mint, surface } = p, now = this.now();
    if (this.open.get(mint)?.rows.some((r) => r.surface === surface)) return false;
    if (this.q.has.get(mint, surface)) { this.#know(p.key); return false; }
    const c = this.model.coins?.get(mint);
    const pr = c ? this.model.priceOf?.(mint) : null, px = pos(pr?.priceUsd);
    if (px == null) { this.#skipKey(p.key, "noPrice", now); return false; }
    if (this.openRows >= this.cfg.maxOpen) { this.#skipKey(p.key, "dropped", now); return false; }
    this.skip.delete(p.key);
    const r = newRow(mint, surface, now, px);
    r.entryPxq = pos(pr?.priceQuote); r.depth = Number.isInteger(c.depth) ? c.depth : null; r.quoteMint = c.quoteMint ?? null;
    r.entryMcap = this.model.coinRows?.capAt?.(c, px) ?? null;
    r.shownPx = pos(p.row.priceUsd); r.shownMcap = pos(p.row.mcapUsd);
    r.lagMs = Number.isFinite(p.builtAt) ? Math.max(0, now - p.builtAt) : null;
    r.poolFeed = this.livePools ? 1 : 0;
    if (c.migrated) r.migratedAt = 0; // graduated before Spore showed it: the time is not known (snap.gr says so too)
    if (c.complete) r.completeAt = 0;
    try { r.snap = JSON.stringify(this.snapshotOf(c, p, now, r)); } catch (e) { this.#err(e); r.snap = null; }
    this.#attach(r, now);
    this.#mark(r);
    this.stats.entered[surface]++;
    return true;
  }
  /** A key skipped (no price / map full): not tried again for SKIP_MS; `noPrice` / `dropped` count distinct keys, `*Tries` attempts. */
  #skipKey(key, kind, now) {
    const had = this.skip.has(key);
    if (!had && this.skip.size >= SKIP_MAX) this.skip.clear();
    this.skip.set(key, now + SKIP_MS);
    if (!had) this.stats[kind]++;
    this.stats[kind + "Tries"]++;
  }
  #know(key) { if (this.known.size >= KNOWN_MAX) this.known.clear(); this.known.add(key); }
  #attach(r, now) {
    let coin = this.open.get(r.mint);
    if (!coin) this.open.set(r.mint, coin = { mint: r.mint, rows: [], firstAt: r.entryAt, lastBuyAt: null, reloadAt: r.reloaded ? now : null, deadNext: 0 });
    if (r.reloaded) coin.reloadAt = now;
    coin.rows.push(r); r.coin = coin;
    if (r.entryAt < coin.firstAt) coin.firstAt = r.entryAt;
    this.openRows++;
    for (const cp of this.cps) if (!(r.cpDone & (1 << cp.i))) qPush(this.cpq[cp.i], r, r.entryAt + cp.ms);
  }

  /**
   * S3: what Spore knew at entry, from the built row (older than the entry), the coin in memory and stored rows written
   * before now. Short keys; null for what is not known. Nothing dated after `now` is read.
   */
  snapshotOf(c, p, now, r) {
    const row = p.row ?? {}, card = p.card, m = this.model, nowS = now / 1000;
    const s = { v: 1, at: now, tf: p.tf, age: c.createdAt != null ? Math.round(nowS - c.createdAt) : null, mcap: r4(r.entryMcap), smcap: r4(r.shownMcap) };
    s.b5 = row.buyers5m ?? null;
    s.t = row.tf ? { b: row.tf.buys ?? null, s: row.tf.sells ?? null, u: row.tf.buyers ?? null, se: row.tf.sellers ?? null } : null;
    s.h = row.holders ? { n: row.holders.n ?? null, t10: row.holders.top10Pct ?? null, ap: row.holders.approx ? 1 : 0 } : null;
    s.sn = row.safety?.sniperPct ?? null;
    s.dl = row.deployer?.launches24h ?? null;
    s.fl = row.fl ?? null;
    s.rw = row.reward ?? null;
    s.gr = c.migrated ? 1 : 0;
    s.cp = c.complete ? 1 : 0;
    s.par = row.parent?.mint ?? null;
    s.d = r.depth;
    s.my = c.mayhem ? 1 : 0;
    s.hr = c.holderReward ? 1 : 0;
    s.q = c.quoteMint ?? null;
    // creator flow: the open launch window (running sums, not final), else the stored closed window
    const L = m.wakeups?.launch?.get?.(c.mint);
    if (L) s.cf = { b: L.bought ?? null, s: L.sold ?? null, sn: L.snipe ?? null, final: 0 };
    else { let f = null; try { f = this.db.launchFlowGet?.(c.mint) ?? null; } catch { f = null; } s.cf = f ? { b: f.bought, s: f.sold, sn: f.sniped ?? null, final: 1 } : null; }
    if (card) {
      s.card = { k: card.kind ?? null, key: card.key ?? null, n: card.coins?.length ?? null, pos: p.pos, ln: card.launch ?? null, post: card.post ? 1 : 0 };
      if (Array.isArray(card.older)) s.card.og = { tag: card.older[0]?.tag ?? null, n: card.older.length, olderN: card.olderN ?? null, olderLive: card.olderLive ?? null };
      if (card.copiesN != null) s.card.copies = card.copiesN;
    } else s.card = { k: "loose", pos: p.pos, post: row.storyLine ? 1 : 0 };
    if (m.storyIndex) {
      try {
        const mb = this.db.sxMember?.(c.mint), o = this.db.sxOutcome?.(c.mint);
        s.sx = { id: mb?.story_id ?? null, rule: mb?.rule ?? null, bar: o?.bar ?? null, counted: o?.counted ?? null, inflow: o?.inflow_sol ?? null, trades: o?.trades ?? null, buys: o?.buys ?? null };
      } catch { s.sx = null; }
    } else { try { s.gate = this.db.trendGateOutcome?.(c.mint) ?? null; } catch { s.gate = null; } }
    return s;
  }

  /**
   * Checkpoints due now, at most CP_MAX: best so far and the multiple now (the last known price when there is no USD price
   * now: a `cp_carried` bit); one overdue by more than LATE_SHARE is null.
   */
  checkpoints() {
    const now = this.now();
    let n = 0;
    for (const cp of this.cps) {
      const Q = this.cpq[cp.i], bit = 1 << cp.i;
      while (Q.h < Q.a.length && n < CP_MAX) {
        const e = Q.a[Q.h];
        if (e.due > now) break;
        Q.h++; n++;
        const r = e.r;
        if (r.closed || r.gone || (r.cpDone & bit)) continue;
        r.cpDone |= bit;
        if (now - e.due > LATE_SHARE * cp.ms) { r.b[cp.i] = null; r.l[cp.i] = null; this.stats.checkpointsLate++; this.#mark(r); continue; }
        const pr = this.model.priceOf?.(r.mint), live = pos(pr?.priceUsd), pq = pos(pr?.priceQuote);
        if (live != null || pq != null) this.#observe(r, live, pq, now);
        const px = live ?? pos(r.lastPx);
        if (live == null && px != null) { r.cpCarried |= bit; this.stats.checkpointsCarried++; }
        r.b[cp.i] = r4(r.max); r.l[cp.i] = px != null ? r4(px / r.entryPx) : null;
        this.stats.checkpointsFilled++;
        this.#mark(r);
      }
      if (Q.h > 1024 && Q.h * 2 > Q.a.length) { Q.a = Q.a.slice(Q.h); Q.h = 0; }
    }
  }

  /** The open coins, SCAN_MAX a slice (a pass every SCAN_MS): graduation, snap5, the dead rule, moved rows, closing. */
  scan() {
    const now = this.now();
    if (!this.scanIt) { this.scanIt = this.open.values(); this.scanStart = now; }
    let n = 0;
    for (;;) {
      if (n >= SCAN_MAX) return;
      const x = this.scanIt.next();
      if (x.done) { this.scanIt = null; return; }
      n++;
      this.#scanCoin(x.value, now);
    }
  }
  #scanCoin(coin, now) {
    const c = this.model.coins?.get(coin.mint);
    if (c?.complete) for (const r of coin.rows) if (r.completeAt == null) { r.completeAt = now; this.stats.completed++; this.#mark(r); }
    if (c?.migrated) for (const r of coin.rows) if (r.migratedAt == null) { r.migratedAt = now; this.stats.migrated++; this.#mark(r); }
    for (const r of coin.rows) {
      if (r.closed) continue;
      if (!r.snap5Done && now - r.entryAt >= SNAP5_MS) {
        r.snap5Done = true;
        if (now - r.entryAt <= SNAP5_MS * (1 + LATE_SHARE) + SCAN_MS) { try { r.snap5 = JSON.stringify(this.#snap5(c, r, now)); } catch (e) { this.#err(e); } this.#mark(r); }
        else this.stats.snap5Late++; // later data must not sit under the 5-minute label
      }
      if (r.moved && now - r.lastWrite >= WRITE_EVERY_MS) this.#mark(r);
    }
    if (c && now >= coin.deadNext && coin.rows.some((r) => !r.dead && !r.closed)) { coin.deadNext = now + MINUTE_MS; this.#dead(coin, c, now); }
    for (const r of coin.rows) {
      if (r.closed || now - r.entryAt < this.closeMs) continue;
      const allDone = this.cps.every((cp) => r.cpDone & (1 << cp.i));
      if (!allDone && now - r.entryAt < this.closeMs * (1 + LATE_SHARE)) continue;
      r.closed = 1; r.closedAt = now; this.stats.closed++;
      this.peaks[this.peakAt] = r.max; this.peakAt = (this.peakAt + 1) % PEAK_RING;
      this.#mark(r);
    }
  }
  /** The facts of the 5-minute line, from that moment's state only. */
  #snap5(c, r, now) {
    const px = c ? pos(this.model.priceOf?.(r.mint)?.priceUsd) : null, held = c ? heldPct(c) : null, h = this.model.holderBook?.of?.(r.mint) ?? null;
    const L = this.model.wakeups?.launch?.get?.(r.mint);
    return { v: 1, at: now, mult: px != null ? r4(px / r.entryPx) : null, mcap: px != null && c ? r4(this.model.coinRows?.capAt?.(c, px) ?? null) : null, held: r4(held),
      h: h ? { n: h.n ?? null, ap: h.approx ? 1 : 0 } : null, cf: L ? { b: L.bought ?? null, s: L.sold ?? null, final: 0 } : null,
      buys: r.buys, sells: r.sells, bu: Math.round(r.buyUsd), su: Math.round(r.sellUsd), max: r4(r.max), min: r4(r.runMin) };
  }
  /** The dead rule (the head of the file): all inputs at once; recorded on each open row that has none yet. */
  #dead(coin, c, now) {
    const held = heldPct(c);
    if (held == null || held > this.cfg.deadHeldPct) return;
    const from = Math.max(coin.lastBuyAt ?? -Infinity, coin.firstAt, coin.reloadAt ?? -Infinity), quietMin = (now - from) / 60_000;
    if (quietMin < this.cfg.deadQuietMin) return;
    const h = this.model.holderBook?.of?.(coin.mint) ?? null; // never asked for: only a coin a list named lately is known
    if (h && h.n > this.cfg.deadHolders) return;
    const px = pos(this.model.priceOf?.(coin.mint)?.priceUsd), mcap = px != null ? this.model.coinRows?.capAt?.(c, px) ?? null : null;
    let any = false;
    for (const r of coin.rows) {
      if (r.dead || r.closed) continue;
      r.dead = { at: now, mcap: r4(mcap), held: r4(held), holders: h ? h.n : null, quiet: Math.round(quietMin * 10) / 10 };
      any = true; this.#mark(r);
    }
    if (any) this.stats.dead++;
  }

  /** Dirty rows written, FLUSH_MAX in one transaction; closed rows leave memory once written. */
  flush() {
    if (!this.dirty.size) return;
    const batch = [];
    for (const r of this.dirty) { batch.push(r); if (batch.length >= FLUSH_MAX) break; }
    const now = this.now();
    try {
      this.db.transaction(() => {
        for (const r of batch) {
          const v = valuesOf(r);
          if (!r.stored) {
            const res = this.q.ins.run(v);
            if (Number(res.changes)) { this.q.insSnap.run(r.mint, r.surface, r.snap, r.snap5); this.rows++; this.#bytes(r); }
            r.stored = true; r.snap = null; r.snap5 = null;
          } else {
            const u = { mint: r.mint, surface: r.surface };
            for (const k of MUT) u[k] = v[k];
            this.q.upd.run(u);
            if (r.snap5 != null) { this.q.snap5.run(r.snap5, r.mint, r.surface); this.#bytes(null, r.snap5.length); r.snap5 = null; }
          }
        }
      });
    } catch (e) { this.#err(e); return; }
    this.stats.written += batch.length;
    for (const r of batch) {
      r.dirty = false; r.moved = false; r.lastWrite = now; this.dirty.delete(r);
      if (r.closed && !r.gone) this.#drop(r);
    }
  }
  #drop(r) {
    r.gone = true;
    const coin = r.coin, i = coin.rows.indexOf(r);
    if (i >= 0) coin.rows.splice(i, 1);
    this.openRows--;
    this.#know(r.mint + "|" + r.surface);
    if (!coin.rows.length) this.open.delete(coin.mint);
  }
  #bytes(r, extra = 0) {
    // column and key bytes of a row: ~60 short columns, the key in outcome_rows, outcome_snaps and its key index, the
    // entry-time indexes, the quote mint and the JSON. Page slack, free pages and b-tree interior pages are NOT counted.
    const key = r ? r.mint.length + r.surface.length + 4 : 0;
    const b = r ? 60 * 6 + 3 * key + 2 * (key + 9) + (r.quoteMint?.length ?? 0) + (r.snap?.length ?? 0) + (r.snap5?.length ?? 0) : extra;
    if (r) { this.bytesN++; this.meanBytes += (b - this.meanBytes) / this.bytesN; } else if (this.bytesN) this.meanBytes += b / this.bytesN;
  }

  /** Every minute: TRIM_MAX closed rows older than KEEP_DAYS, else over MAX_ROWS, oldest first (both tables). */
  trim() {
    const now = this.now();
    let keys = this.q.trimOld.all(now - this.cfg.keepDays * 86_400_000, TRIM_MAX);
    if (!keys.length && this.rows > this.cfg.maxRows) keys = this.q.trimAny.all(Math.min(TRIM_MAX, this.rows - this.cfg.maxRows));
    if (!keys.length) return;
    let n = 0;
    this.db.transaction(() => { for (const k of keys) { n += Number(this.q.del.run(k.mint, k.surface).changes); this.q.delSnap.run(k.mint, k.surface); } });
    this.rows = Math.max(0, this.rows - n); this.stats.trimmed += n;
  }

  #err(e) { this.stats.errors++; this.stats.lastError = String(e?.message ?? e).slice(0, 160); this.log.warn?.(`outcome log: ${this.stats.lastError}`); }

  /** Health `outcomeLog`. */
  snapshot() {
    const bySurface = {};
    for (const s of SURFACES) bySurface[s] = { open: 0, entered: this.stats.entered[s] };
    for (const coin of this.open.values()) for (const r of coin.rows) bySurface[r.surface].open++;
    const p = this.peaks.filter((x) => x != null).sort((a, b) => a - b), q = (f) => (p.length ? r4(p[Math.min(p.length - 1, Math.floor(f * p.length))]) : null);
    const { entered, ...st } = this.stats;
    return {
      mode: this.cfg.mode, closeH: this.cfg.closeH, open: this.openRows, coins: this.open.size, bySurface, reloading: this.reloading,
      peakMultiple: { p50: q(0.5), p90: q(0.9), n: p.length },
      rows: this.rowsCounted ? this.rows : null, bytesEstimate: this.rowsCounted ? Math.round(this.rows * this.meanBytes) : null, meanRowBytes: Math.round(this.meanBytes),
      bytesNote: "column + key bytes only; page slack, free and interior pages not counted: check the file size at 48 h",
      pending: this.pending.length, skipped: this.skip.size, dirty: this.dirty.size, poolFeed: this.livePools, wide: this.cfg.wide,
      selfView: this.cfg.selfView, selfViewNote: this.cfg.selfView === "on" ? "builds New + 5m stories only; keeps new-coins record() and X post reads on" : null,
      newMin: { mcap: NEW_MIN_MCAP, holders: NEW_MIN_HOLDERS },
      deadRule: { heldPct: this.cfg.deadHeldPct, quietMin: this.cfg.deadQuietMin, holders: this.cfg.deadHolders },
      ...st,
    };
  }
}

/** A New row a default reader sees: at or above the page's default cap and holder minimums. */
export function passesNewMin(row) {
  return Number(row?.mcapUsd) >= NEW_MIN_MCAP && (Number(row?.holders?.n) || 0) >= NEW_MIN_HOLDERS;
}
function newRow(mint, surface, entryAt, entryPx) {
  return { mint, surface, entryAt, entryPx, entryPxq: null, depth: null, quoteMint: null, entryMcap: null, shownPx: null, shownMcap: null, lagMs: null, poolFeed: null,
    max: 1, maxAt: entryAt, maxQ: 1, maxQAt: entryAt, runMin: 1, minAt: entryAt, preMin: 1, t2: null, t5: null, t10: null, buys: 0, sells: 0, buyUsd: 0, sellUsd: 0,
    lastPx: entryPx, lastAt: entryAt, b: new Array(CP_MIN.length).fill(null), l: new Array(CP_MIN.length).fill(null), cpDone: 0, cpCarried: 0,
    completeAt: null, migratedAt: null, dead: null, gaps: 0, closed: 0, closedAt: null,
    stored: false, snap: null, snap5: null, snap5Done: false, moved: false, dirty: false, lastWrite: 0, gone: false, reloaded: false, coin: null };
}
/** Sorted insert from the back (entries come about in due order). */
function qPush(Q, r, due) {
  const a = Q.a;
  let i = a.length;
  while (i > Q.h && a[i - 1].due > due) i--;
  if (i === a.length) a.push({ r, due }); else a.splice(i, 0, { r, due });
}
/** The share of the supply wallets hold (%), from the reserves, or null. */
export function heldPct(c) {
  const out = tokensOut(c);
  if (out == null) return null;
  const supply = pos(c.tokenTotalSupply) ?? SUPPLY;
  return Math.max(0, (out / supply) * 100);
}
function valuesOf(r) {
  const own = r.entryPxq > 0;
  const v = { mint: r.mint, surface: r.surface, entry_at: r.entryAt, entry_px: r.entryPx, entry_pxq: r.entryPxq, depth: r.depth, quote_mint: r.quoteMint,
    entry_mcap: r4(r.entryMcap), shown_px: r.shownPx, shown_mcap: r4(r.shownMcap), lag_ms: r.lagMs, pool_feed: r.poolFeed, cp_done: r.cpDone, cp_carried: r.cpCarried,
    peak: r4(r.max), peak_at: r.maxAt, peak_q: own ? r4(r.maxQ) : null, peak_q_at: own ? r.maxQAt : null, dip_pre: r4(r.preMin), dip_all: r4(r.runMin), dip_all_at: r.minAt,
    t2: r.t2, t5: r.t5, t10: r.t10,
    buys: r.buys, sells: r.sells, buy_usd: Math.round(r.buyUsd * 100) / 100, sell_usd: Math.round(r.sellUsd * 100) / 100, last_px: r.lastPx, last_at: r.lastAt,
    complete_at: r.completeAt, migrated_at: r.migratedAt, dead_at: r.dead?.at ?? null, dead_mcap: r.dead?.mcap ?? null, dead_held_pct: r.dead?.held ?? null,
    dead_holders: r.dead?.holders ?? null, dead_quiet_min: r.dead?.quiet ?? null, gaps: r.gaps, closed: r.closed ? 1 : 0, closed_at: r.closedAt };
  for (let i = 0; i < CP_MIN.length; i++) { v[`b${CP_MIN[i]}`] = r.b[i]; v[`l${CP_MIN[i]}`] = r.l[i]; }
  return v;
}
