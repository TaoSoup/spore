// Per-coin filing times of the narrative tagger (NARRATIVE_TIMING=on, docs/TAG-SPEED-SPEC.md "Per-coin timing log").
// lib/narrtags.mjs NarrTags notes, per coin, when each step happened (unix ms): its 5th and 10th distinct $1+ buyer
// (lib/coinrows.mjs, from the snapshot's held hour), when the tagger first took it as a candidate and by which path
// (`offer`: "page" for a coin of the stories page, "snap" for one the trades snapshot offered), whether it had its
// metadata when its first read went, the first read's send / answer / request size / model, the second read's (the
// quorum), the outcome, the careful read's, when it was filed under a narrative, and when a Discover build first showed
// it grouped (`shown_at`, lib/coinrows.mjs shownMints). Every note is O(1) in memory; the rows are written in one
// transaction every TIMING_FLUSH_MS (Db.tagTimingPut: INSERT ... ON CONFLICT DO UPDATE SET x = COALESCE(x, excluded.x),
// so each field is written once and the first value wins, in memory as in sqlite), and rows first written more than
// TIMING_KEEP_MS ago are trimmed, at most TIMING_TRIM_LIMIT at a time, once every TIMING_TRIM_MS. Sends that were due but
// refused are counted per reason (`refused`). Off (the setting off): no TagTiming is made, nothing is written.
export const TIMING_FLUSH_MS = 5_000, TIMING_KEEP_MS = 3 * 86_400_000, TIMING_TRIM_MS = 3_600_000, TIMING_TRIM_LIMIT = 5_000;
/** At most this many coins wait in memory for the next flush (past it a new coin's notes are dropped and counted). */
export const TIMING_PENDING_MAX = 20_000;
/** Coins remembered as having their buyer times / their shown time (bounded, least recently added go first). */
export const TIMING_SEEN_MAX = 20_000;
/** The columns of tag_timing besides `mint` and `at`, in table order. */
export const TIMING_FIELDS = Object.freeze(["b5_at", "b10_at", "offered_at", "offer", "had_meta", "first_sent", "first_done", "first_n", "first_model", "second_sent", "second_done", "second_n", "outcome", "careful_sent", "careful_done", "filed_at", "shown_at"]);
/** The outcomes a row can carry (the first one written stands). */
export const TIMING_OUTCOMES = Object.freeze(["agreed", "unsure", "single", "careful", "none", "gave-up"]);
/** The reasons a due send can be refused for (health `narrTags.timing.refused`). */
export const REFUSALS = Object.freeze(["rate", "capped", "share", "paused"]);
const FIELD_SET = new Set(TIMING_FIELDS);
/** The fields a quiet coin (TagTiming.quiet) still takes: the buyers' and the page's own times, not the tagger's. */
const QUIET_KEEPS = new Set(["b5_at", "b10_at", "shown_at"]);

/** A bounded set: adding past `max` lets the oldest go. */
function addBounded(set, key, max) { set.add(key); if (set.size > max) set.delete(set.values().next().value); }

export class TagTiming {
  /** `db`: lib/db.mjs Db (or a store with tagTimingPut / tagTimingTrim); `now` (ms) injectable for tests. */
  constructor({ db, now = Date.now, log = console } = {}) {
    this.db = db; this.now = now; this.log = log;
    this.pending = new Map(); // mint → { mint, at, ...fields } waiting for the next flush
    this.flushedAt = now(); this.trimmedAt = -Infinity;
    this.buyersSeen = new Set(); this.shownSeen = new Set(); this.quietSet = new Set();
    this.refused = Object.fromEntries(REFUSALS.map((k) => [k, 0]));
    this.stats = { notes: 0, flushes: 0, rowsWritten: 0, failed: 0, trimmed: 0, dropped: 0, lastError: null };
  }
  /**
   * Notes `fields` (TIMING_FIELDS keys; null / undefined values are skipped) for `mint`; a field noted before keeps its
   * value. A quiet coin's tagger fields are skipped. O(1) per field. False when the notes were dropped (pending full).
   */
  note(mint, fields) {
    if (typeof mint !== "string" || !fields) return false;
    const quiet = this.quietSet.has(mint);
    let row = this.pending.get(mint);
    for (const k in fields) {
      const v = fields[k];
      if (v == null || !FIELD_SET.has(k) || (quiet && !QUIET_KEEPS.has(k)) || row?.[k] != null) continue;
      if (!row) {
        if (this.pending.size >= TIMING_PENDING_MAX) { this.stats.dropped++; return false; }
        this.pending.set(mint, row = { mint, at: this.now() });
      }
      row[k] = v; this.stats.notes++;
    }
    return true;
  }
  /**
   * `mint` is read again although it has a stored answer (a re-read with its post, description or picture): not a first
   * read, so from now on the tagger's notes for it (reads, outcome, filing) are skipped; its buyer and shown times are
   * kept. Without this, a coin tagged before the log was on (or trimmed from it) would get a row timing its re-read as
   * its first read, hours after its 5th buyer. Bounded (TIMING_SEEN_MAX).
   */
  quiet(mint) { if (typeof mint === "string" && !this.quietSet.has(mint)) addBounded(this.quietSet, mint, TIMING_SEEN_MAX); }
  /** A due send refused for `why` ("rate", "capped", "share", "paused"); other reasons are not counted. */
  refuse(why) { if (Object.hasOwn(this.refused, why)) this.refused[why]++; }
  /** Whether `mint`'s buyer times are still wanted (not noted with both since start). */
  wantsBuyers(mint) { return !this.buyersSeen.has(mint); }
  /** `mint`'s 5th / 10th buyer times (ms or null); once the 10th is known it is not asked again. */
  buyers(mint, b5At, b10At) {
    if (b5At == null && b10At == null) return;
    this.note(mint, { b5_at: b5At, b10_at: b10At });
    if (b10At != null) addBounded(this.buyersSeen, mint, TIMING_SEEN_MAX);
  }
  /** Coins a Discover build shows grouped (`mints`): the first time each is seen, its shown_at is now. */
  shown(mints) {
    const t = this.now();
    for (const m of mints ?? []) {
      if (typeof m !== "string" || this.shownSeen.has(m)) continue;
      // marked seen only once noted (a note dropped while pending is full is tried again by a later build)
      if (this.note(m, { shown_at: t })) addBounded(this.shownSeen, m, TIMING_SEEN_MAX);
    }
  }
  /** The tagger's tick: flushes once TIMING_FLUSH_MS passed since the last flush (or `force`), trims once every TIMING_TRIM_MS. Never throws. */
  tick(force = false) {
    const t = this.now();
    if (this.pending.size && (force || t - this.flushedAt >= TIMING_FLUSH_MS)) this.flush();
    if (t - this.trimmedAt >= TIMING_TRIM_MS) this.trim();
  }
  /** Writes what waits in one transaction. A failed write drops those notes (counted): the log is a measurement, not a ledger. */
  flush() {
    this.flushedAt = this.now();
    if (!this.pending.size) return 0;
    const rows = [...this.pending.values()];
    this.pending.clear();
    try { this.db.tagTimingPut(rows); } catch (e) { this.stats.failed++; this.stats.lastError = String(e?.code ?? e?.name ?? "error"); return 0; }
    this.stats.flushes++; this.stats.rowsWritten += rows.length;
    return rows.length;
  }
  /** Deletes rows first written more than TIMING_KEEP_MS ago (at most TIMING_TRIM_LIMIT). */
  trim() {
    const t = this.now();
    this.trimmedAt = t;
    try { const n = Number(this.db.tagTimingTrim(t - TIMING_KEEP_MS, TIMING_TRIM_LIMIT)) || 0; this.stats.trimmed += n; return n; }
    catch (e) { this.stats.failed++; this.stats.lastError = String(e?.code ?? e?.name ?? "error"); return 0; }
  }
  /** Health `narrTags.timing`. */
  snapshot() {
    const s = this.stats;
    return { on: true, pending: this.pending.size, notes: s.notes, flushes: s.flushes, rowsWritten: s.rowsWritten, trimmed: s.trimmed, dropped: s.dropped, failed: s.failed, lastError: s.lastError, refused: { ...this.refused } };
  }
}

/**
 * The 5th and 10th buyer times (unix ms, or null) from a coins-rows snapshot window's wallet map `w` (lib/coinrows.mjs
 * tfAgg: wallet → first buy offset x OFF_N + last sale offset, offsets in seconds past `cutS`, 0: none, and a mark
 * above both, dropped here): the offsets of
 * the wallets' first buys, sorted. Only meaningful when the window holds the coin's whole life (the caller checks that).
 */
export function buyerTimes(w, cutS, offN) {
  if (!w || !w.size) return { b5: null, b10: null };
  const offs = [];
  for (const v of w.values()) { const fb = Math.floor(v / offN) % offN; if (fb > 0) offs.push(fb); }
  if (offs.length < 5) return { b5: null, b10: null };
  offs.sort((x, y) => x - y);
  return { b5: (cutS + offs[4]) * 1000, b10: offs.length >= 10 ? (cutS + offs[9]) * 1000 : null };
}
