// AGE_PROBE (on by default with CREATED_AT_PROBE): the launch time of busy coins whose creation the index never saw.
// A coin learned without its CreateEvent (the start-up backfill, a child's ancestor walk: ensureAncestors, a missed-coin
// add) gets its creation time from the oldest signature on its bonding curve; the start-up probe (lib/indexer.mjs
// probeCreatedAt) reads 4 pages (4 000 signatures) and gives up, and coins added later were never probed at all. Such a
// coin showed its age from its first stored trade ("48m+") while it was hours old (Dec 16 2026: Matrioshka Brain, ~10 h
// old and graduated, added by the ancestor walk).
//
// This module is the queue only (no RPC, no sqlite of its own): the indexer offers a TRACKED coin with no createdAt each
// time it trades (curve and pool events) or joins the tree after start-up; it is queued once, and one look-up at a time
// (at most `perMin` a minute) pages the curve's signatures back `maxPages` deep through `probe`, on the indexer's own free
// RPC lane, every page counted in the daily page budget the missed-coin look-up already has (`budget`, shared: the two
// lanes together stay under it; this lane stops AGE_PROBE_RESERVE pages short of it, kept for the missed coins). Coins
// joining the tree (an ancestor, a missed coin) go to the front of the queue, coins seen trading to the back. Outcomes
// (written by `store`, the indexer's):
//  - found: createdAt / createdSlot, the coin marked deep-probed (coins.created_probe = 2: never queued again);
//  - not found in `maxPages`: deep-probed too, with the oldest signature time seen kept as a lower bound
//    (coins.created_before): the rows' "seen Xm+" then reads from it (lib/coinrows.mjs firstSeenOf), at least that old;
//  - cut short by the day's budget: the bound so far is kept, the coin is not marked and waits in the queue for the next day;
//  - an RPC failure, or an empty first page (a lagging node: a tracked coin's curve has signatures): retried after
//    `backoffS` doubling, `tries` tries, then left alone until the next restart (no verdict stored).
// A coin marked deep-probed (persisted) or dated is never queued; one the start-up probe missed (created_probe = 1) is.

export const AGE_DEFAULTS = Object.freeze({ maxPages: 60, perMin: 6, tries: 4, backoffS: 60, queueMax: 5000, examples: 10 });

/** Whether a coin still wants its launch time looked up: tracked, undated, not deep-probed already. */
export const ageWanted = (c) => !!c && c.tracked === true && c.createdAt == null && c.createdProbe !== 2 && !!c.curve;

export class AgeProbe {
  /**
   * `probe(curve, { maxPages, onPage })`: the indexer's probeCreated on its free lane (onPage(oldestSig, n) per page read,
   * false from it stops the probe); `budget()`: `{ day, left }`, the shared page budget's day (UTC day number) and the
   * pages this lane may still read (the reserve left out); `spend()`: one page used;
   * `store(mint, { createdAt?, createdSlot?, createdBefore?, done })`: writes the outcome; `get(mint)`: the model's coin.
   */
  constructor({ cfg = {}, probe, budget, spend, store, get, log = console, now = Date.now } = {}) {
    this.cfg = { ...AGE_DEFAULTS, ...Object.fromEntries(Object.entries(cfg).filter(([, v]) => v != null)) };
    this.probe = probe; this.budget = budget; this.spend = spend; this.store = store; this.get = get; this.log = log; this.now = now;
    this.queue = new Map();     // mint → { mint, tries, due (ms), at (ms) }, oldest first
    this.gaveUp = new Set();    // mints whose tries ran out (this process only; an RPC failure is no verdict)
    this.running = null;        // the mint looked up now
    this.starts = [];           // look-up start times (ms) of the last minute
    this.spentDay = null;       // the budget day the lane last found spent
    this.counts = { queued: 0, probed: 0, found: 0, bound: 0, empty: 0, cut: 0, errors: 0, failed: 0, dropped: 0, budgetSpent: 0, pages: 0 };
    this.examples = [];
  }

  /**
   * A coin seen trading or joining the tree: queued once when it wants a look-up. Cheap (a dated coin returns at once).
   * `front`: a coin joining the tree (the one the page is about) goes ahead of the busy traders; a full queue drops its last.
   */
  offer(c, { front = false } = {}) {
    if (!c || c.createdAt != null || !ageWanted(c)) return false;
    if (this.running === c.mint || this.gaveUp.has(c.mint)) return false;
    const had = this.queue.get(c.mint);
    if (had && !front) return false;
    if (!had && this.queue.size >= this.cfg.queueMax) {
      if (!front) { this.counts.dropped++; return false; }
      const last = [...this.queue.keys()].pop(); this.queue.delete(last); this.counts.dropped++;
    }
    const e = had ?? { mint: c.mint, tries: 0, due: 0, at: this.now() };
    if (front) { this.queue.delete(c.mint); this.queue = new Map([[c.mint, e], ...this.queue]); } else this.queue.set(c.mint, e);
    if (!had) this.counts.queued++;
    return !had;
  }

  /** One look-up when one is due, the minute allows it and the day's budget has pages left; resolves when it ends. */
  async tick() {
    if (this.running || !this.queue.size) return null;
    const now = this.now();
    while (this.starts.length && now - this.starts[0] >= 60_000) this.starts.shift();
    if (this.starts.length >= this.cfg.perMin) return null;
    const B = this.budget();
    if (!(B.left > 0)) { if (this.spentDay !== B.day) { this.spentDay = B.day; this.counts.budgetSpent++; this.log.info?.(`age probe: the day's page budget is spent, ${this.queue.size} coins wait for the next day`); } return null; }
    let e = null;
    for (const [mint, x] of this.queue) {
      if (!ageWanted(this.get(mint))) { this.queue.delete(mint); continue; } // dated, untracked or done meanwhile
      if (x.due <= now) { e = x; break; }
    }
    if (!e) return null;
    this.queue.delete(e.mint);
    this.running = e.mint; this.starts.push(now);
    try { return await this.#run(e, B.left); } finally { this.running = null; }
  }

  async #run(e, left) {
    const c = this.get(e.mint), maxPages = Math.min(this.cfg.maxPages, left);
    let oldest = null, pages = 0, spent = false;
    const onPage = (sig, n = 1000) => {
      pages++; this.counts.pages++; this.spend();
      const t = Number(sig?.blockTime); if (Number.isFinite(t) && t > 0 && (oldest == null || t < oldest)) oldest = t;
      // the missed-coin look-up, running beside this one, may have spent the day meanwhile: no further page (a full one only: a short page ends the probe anyway)
      if (n >= 1000 && pages < maxPages && !(this.budget().left > 0)) { spent = true; return false; }
      return true;
    };
    const retry = (why) => {
      this.counts.errors++; e.tries++;
      if (e.tries >= this.cfg.tries) { this.counts.failed++; this.gaveUp.add(e.mint); this.log.warn?.(`age probe: ${e.mint}: ${why} (gave up after ${e.tries} tries)`); return this.#note(e.mint, "failed"); }
      e.due = this.now() + this.cfg.backoffS * 1000 * 2 ** (e.tries - 1);
      this.queue.set(e.mint, e);
      return this.#note(e.mint, "retry", { why });
    };
    let r;
    try { r = await this.probe(c.curve, { maxPages, onPage }); }
    catch (x) { return retry(x?.message ?? String(x)); }
    // no signature at all on a tracked coin's curve (it trades): a lagging or glitching node, not a verdict
    if (r?.createdAt == null && oldest == null && !spent) { this.counts.empty++; return retry("empty first page"); }
    this.counts.probed++;
    if (r?.createdAt != null && !r.olderThan) {
      this.counts.found++;
      this.store(e.mint, { createdAt: r.createdAt, createdSlot: r.createdSlot ?? null, done: true });
      return this.#note(e.mint, "found", { createdAt: r.createdAt, pages });
    }
    // the budget cut the look-up short of maxPages: what it read is a bound, the coin waits for the next day's pages
    const cut = spent || (maxPages < this.cfg.maxPages && pages >= maxPages);
    if (cut) {
      this.counts.cut++;
      if (oldest != null) this.store(e.mint, { createdBefore: oldest, done: false });
      e.due = 0; this.queue.set(e.mint, e);
      return this.#note(e.mint, "cut", { createdBefore: oldest, pages });
    }
    this.counts.bound++;
    this.store(e.mint, { createdBefore: oldest, done: true });
    return this.#note(e.mint, "bound", { createdBefore: oldest, pages });
  }

  #note(mint, outcome, extra = {}) {
    const n = { mint, outcome, at: new Date(this.now()).toISOString(), ...extra };
    this.examples.push(n); if (this.examples.length > this.cfg.examples) this.examples.shift();
    return n;
  }

  /** Health `ageProbe`. */
  snapshot() {
    const B = this.budget?.() ?? null;
    return { mode: "on", maxPages: this.cfg.maxPages, perMin: this.cfg.perMin, queued: this.queue.size, running: this.running, gaveUp: this.gaveUp.size,
      counts: { ...this.counts }, budget: B ? { day: B.day, left: B.left, daily: B.daily ?? null, reserve: B.reserve ?? null } : null, examples: this.examples.slice().reverse() };
  }
}
