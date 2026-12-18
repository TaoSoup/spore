// The launch ring: every launch of the last 24 h, in arrival order, and the name counts it feeds. It is what is left of
// the name waves (lib/waves.mjs, WAVES=shadow, Nov 26 - Dec 18): the owner retired the wave recording on Dec 18 (wave
// forming, the evidence pass, the hourly wave rows and the companions are gone; the tables waves, wave_coins, wave_cands,
// wave_hours and wave_tests are left in place, no longer written or trimmed). What stays, always on:
//  - the ring, read by the New view (lib/new-coins.mjs launchesSince: the hour's launches and names), Discover's deployer
//    line (lib/coinrows.mjs launches24h) and the profiles (lib/profiles.mjs launchedAt). Not a rule input anywhere;
//  - every launch's name features handed to the name counts (lib/name-counts.mjs: the hourly counts and the baseline in a
//    worker), which BURST_LINKS, STORY_EVENTS, ALIAS_STRICT and the stem vocabulary read. Until the first baseline has
//    answered (or `holdMs` passed) launches wait (seconds), so every launch is split with the same vocabulary;
//  - the ring's own rows (wave_launches, the table it always used), written every 5 s in one small transaction and
//    trimmed after 26 h, so a restart reloads the last 24 h.
// Never stalls the loop: add() touches memory only (no database call); held launches are released in slices.
import { performance } from "node:perf_hooks";
import { nameFeatures, nonAscii as hasNonAscii, featsText } from "./name-features.mjs";
import { runSliced } from "./sliced.mjs";

export const RING_DEFAULTS = Object.freeze({
  w24: 24 * 3600, ringMax: 100_000, holdMs: 60_000, holdMax: 2000, futureS: 60, pastS: 3600, tickMs: 5000,
  flushLaunches: 500, launchBufMax: 20_000, launchKeepS: 26 * 3600, trimEveryMs: 3600_000, trimChunk: 2000, trimPauseMs: 250, restoreMax: 200_000,
});

const inc = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
const dec = (m, k) => { const v = (m.get(k) ?? 0) - 1; if (v > 0) m.set(k, v); else m.delete(k); };

export class LaunchRing {
  /** `db` (lib/db.mjs), `model` (unused; kept for callers), `counts` (lib/name-counts.mjs NameCounts or null), `now()` ms. */
  constructor({ db, model = null, counts = null, now = Date.now, log = console, cfg = {} } = {}) {
    Object.assign(this, { db, model, counts, now, log });
    this.cfg = { ...RING_DEFAULTS, ...cfg };
    this.a = []; this.c24 = 0;            // the ring (arrival order) and the 24 h cursor
    this.byMint = new Map();              // mint → launch in the ring
    this.byCreator = new Map();           // creator wallet → launches in the ring (24 h)
    this.bufL = [];
    this.hold = []; this.held = new Set(); this.holding = true; this.releasing = false;
    this.timers = []; this.trimTimers = new Set(); this.trimming = null; this.started = false; this.stopped = false;
    this.stats = { launches: 0, dup: 0, ignored: 0, errors: 0, lastError: null, nonAscii: 0, loadMs: null, restored: 0,
      caps: { ring: 0, buffer: 0, hold: 0 }, rowsWritten: 0, dropped: 0, writeErrors: 0, flushMs: 0, flushMaxMs: 0, add: { maxMs: 0, over1ms: 0 } };
  }

  /** How many coins `creator` launched in the last 24 h, or null while the ring is not started. */
  launches24h(creator) {
    if (!this.started || typeof creator !== "string" || !creator) return null;
    this.#advance(Math.floor(this.now() / 1000));
    return this.byCreator.get(creator) ?? 0;
  }
  /** The launches after `from` (unix s), newest first, or null while the ring is not started. Arrival order is launch order within seconds, so the walk back stops a little past `from`. */
  launchesSince(from) {
    if (!this.started) return null;
    const out = [];
    for (let i = this.a.length - 1; i >= this.c24; i--) { const L = this.a[i]; if (L.t > from) out.push(L); else if (L.t < from - 120) break; }
    return out;
  }
  /** When `mint` launched (unix s) if its launch is in the ring, else null. */
  launchedAt(mint) {
    if (!this.started || typeof mint !== "string") return null;
    const t = this.byMint.get(mint)?.t;
    return Number.isFinite(t) ? t : null;
  }

  // ---------------------------------------------------------------- lifecycle
  start() {
    if (this.started || this.stopped) return this;
    this.started = true; this.startedAt = this.now();
    this.counts?.start?.();
    try { this.#restore(); } catch (e) { this.stats.errors++; this.stats.lastError = `restore: ${e.message}`; this.log.warn?.(`launch ring: restore failed (${e.message})`); }
    const every = (ms, fn) => { const t = setInterval(() => { try { fn(); } catch (e) { this.stats.errors++; this.stats.lastError = e.message; } }, ms); t.unref?.(); this.timers.push(t); };
    every(this.cfg.tickMs, () => this.tick());
    every(this.cfg.trimEveryMs, () => { this.trim(); });
    return this;
  }
  /** Clears timers, writes what is buffered, stops the counts (their closed hours, their worker). */
  stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    for (const t of this.trimTimers) clearTimeout(t);
    this.trimTimers.clear();
    let guard = 1000;
    while (this.bufL.length && guard-- > 0) this.flush();
    return this.counts?.stop?.() ?? Promise.resolve();
  }

  // ---------------------------------------------------------------- the hot path
  /** One launch (a decoded CreateEvent) and its slot. Memory only; never throws. */
  add(e, slot = null) { // eslint-disable-line no-unused-vars
    const t0 = performance.now();
    try {
      if (!e?.mint || !e?.creator) { this.stats.ignored++; return; }
      if (this.byMint.has(e.mint) || this.held.has(e.mint)) { this.stats.dup++; return; }
      const nowMs = this.now(), nowS = Math.floor(nowMs / 1000);
      let t = Number(e.timestamp);
      if (!Number.isFinite(t) || t <= 0 || t > nowS + this.cfg.futureS || t < nowS - this.cfg.pastS) t = nowS;
      if (this.holding && !this.#release(nowMs)) {
        // until the first baseline has answered, splits would use no vocabulary: launches wait (seconds), then are split alike
        if (this.hold.length >= this.cfg.holdMax) { this.stats.caps.hold++; this.#releaseNow(); }
        else { this.hold.push({ e, t, seen: nowMs }); this.held.add(e.mint); return; }
      }
      this.#ingest(e, t, nowMs);
    } catch (x) { this.stats.errors++; this.stats.lastError = x?.message ?? String(x); }
    finally { const ms = performance.now() - t0; if (ms > this.stats.add.maxMs) this.stats.add.maxMs = Math.round(ms * 1000) / 1000; if (ms > 1) this.stats.add.over1ms++; }
  }
  /** A stretch (ms) the curve stream delivered nothing: the hours it covers are partial in the counts. */
  gap(fromMs, toMs) { try { this.counts?.gap?.(fromMs, toMs); } catch (e) { this.stats.errors++; this.stats.lastError = e.message; } }

  #release(nowMs) {
    if (!this.holding) return true;
    const ok = this.counts == null || this.counts.firstDone !== false || nowMs - (this.startedAt ?? nowMs) >= this.cfg.holdMs;
    if (!ok) return false;
    if (!this.hold.length) { this.holding = false; return true; }
    if (!this.releasing) {
      this.releasing = true;
      runSliced(this.#releaseGen()).catch((e) => { this.stats.errors++; this.stats.lastError = e.message; }).finally(() => { this.releasing = false; });
    }
    return false; // new launches queue behind the held ones, so arrival order is kept
  }
  *#releaseGen() {
    let n = 0;
    while (this.hold.length) {
      const x = this.hold.shift(); this.held.delete(x.e.mint);
      try { this.#ingest(x.e, x.t, x.seen); } catch (e) { this.stats.errors++; this.stats.lastError = e.message; }
      if ((++n & 31) === 0) yield;
    }
    this.holding = false;
  }
  #releaseNow() { while (this.hold.length) { const x = this.hold.shift(); this.held.delete(x.e.mint); this.#ingest(x.e, x.t, x.seen); } this.holding = false; }

  #ingest(e, t, seenMs) {
    this.#advance(Math.floor(this.now() / 1000));
    const base = this.counts?.base ?? null;
    const fs = nameFeatures(e.name, e.symbol, base ? base.vocab() : null);
    // who launched it: a holder-reward coin's creator is an account of its own, so its signer (read by lib/new-coins.mjs only)
    const L = { mint: e.mint, t, seen: seenMs, creator: e.creator, name: e.name ?? "", symbol: e.symbol ?? "", bh: base?.H ?? null, by: e.isHolderReward ? e.user ?? null : e.creator };
    const na = hasNonAscii(e.name, e.symbol);
    this.stats.launches++; if (na) this.stats.nonAscii++;
    this.#push(L);
    this.counts?.add?.({ t, creator: e.creator, feats: fs, nonAscii: na });
    this.bufL.push([L.t, L.mint, L.seen, L.creator, L.name, L.symbol, featsText(fs), L.bh]);
    while (this.bufL.length > this.cfg.launchBufMax) {
      this.stats.caps.buffer++;
      const r = this.bufL.shift(); this.stats.dropped++; this.counts?.markDropped?.(Math.floor(r[0] / 3600));
    }
  }

  #push(L) {
    while (this.a.length - this.c24 >= this.cfg.ringMax) { this.stats.caps.ring++; this.#evict(); }
    this.a.push(L); this.byMint.set(L.mint, L);
    if (L.creator) inc(this.byCreator, L.creator);
  }
  #evict() {
    const L = this.a[this.c24++];
    if (L.creator) dec(this.byCreator, L.creator);
    if (this.byMint.get(L.mint) === L) this.byMint.delete(L.mint);
    if (this.c24 > 4096 && this.c24 * 2 > this.a.length) { this.a = this.a.slice(this.c24); this.c24 = 0; }
  }
  #advance(nowS) {
    const cut = nowS - this.cfg.w24;
    while (this.c24 < this.a.length && this.a[this.c24].t <= cut) this.#evict();
  }

  // ---------------------------------------------------------------- timers and writes
  /** Every 5 s: the window moves, held launches go once they may, rows are written. */
  tick() {
    const nowMs = this.now();
    if (this.holding) this.#release(nowMs);
    this.#advance(Math.floor(nowMs / 1000));
    this.flush();
  }
  /** One small transaction of at most flushLaunches rows. */
  flush() {
    if (!this.bufL.length) return 0;
    const t0 = performance.now();
    const L = this.bufL.splice(0, this.cfg.flushLaunches);
    let n = 0;
    try {
      this.db.transaction(() => { for (const r of L) { this.db.waveLaunchPut(r); n++; } });
      this.stats.rowsWritten += n;
    } catch (e) { this.stats.writeErrors++; this.stats.lastError = `write: ${e.message}`; this.log.warn?.(`launch ring: write failed (${e.message})`); }
    const ms = performance.now() - t0;
    this.stats.flushMs = Math.round(ms * 100) / 100; if (ms > this.stats.flushMaxMs) this.stats.flushMaxMs = Math.round(ms * 100) / 100;
    return n;
  }
  /** Retention: the ring's rows older than 26 h, 2,000 rows a step, 250 ms apart. The retired wave tables are not touched. */
  trim() {
    if (this.trimming) return this.trimming;
    const c = this.cfg, cut = Math.floor(this.now() / 1000) - c.launchKeepS;
    this.trimming = new Promise((resolve) => {
      const next = () => {
        if (this.stopped) return resolve();
        let n = 0;
        try { n = this.db.waveLaunchesTrim(cut, c.trimChunk); } catch (e) { this.stats.writeErrors++; this.stats.lastError = `trim: ${e.message}`; }
        if (n < c.trimChunk) return resolve();
        const t = setTimeout(() => { this.trimTimers.delete(t); next(); }, c.trimPauseMs); t.unref?.(); this.trimTimers.add(t);
      };
      next();
    }).finally(() => { this.trimming = null; });
    return this.trimming;
  }

  #restore() {
    const t0 = performance.now(), nowS = Math.floor(this.now() / 1000);
    const rows = this.db.waveLaunchesSince(nowS - this.cfg.w24, this.cfg.restoreMax);
    rows.sort((x, y) => (x.seen - y.seen) || (x.t - y.t));
    for (const r of rows) {
      if (this.byMint.has(r.mint)) continue;
      this.#push({ mint: r.mint, t: r.t, seen: r.seen, creator: r.creator, name: r.name ?? "", symbol: r.symbol ?? "", bh: r.bh });
    }
    this.#advance(nowS);
    this.stats.restored = rows.length;
    this.stats.loadMs = Math.round(performance.now() - t0);
  }

  // ---------------------------------------------------------------- health
  snapshot() {
    const s = this.stats;
    return {
      launches: s.launches, dup: s.dup, ignored: s.ignored, errors: s.errors, lastError: s.lastError, nonAscii: s.nonAscii,
      ring: this.a.length - this.c24, loadMs: s.loadMs, restored: s.restored, holding: this.holding ? this.hold.length : 0, caps: { ...s.caps },
      write: { rowsWritten: s.rowsWritten, buffered: this.bufL.length, dropped: s.dropped, errors: s.writeErrors, flushMs: s.flushMs, flushMaxMs: s.flushMaxMs },
      counts: this.counts?.snapshot?.() ?? null, add: { ...s.add },
    };
  }
}
