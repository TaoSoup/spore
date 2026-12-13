// Holders counted from the trades Spore stored (docs/NEW-VIEW-SPEC.md 3.2), for coins launched in the last 24 h that a
// Discover list shows: per wallet its buys minus its sells in tokens, so a row can say how many wallets hold a coin and
// how much the ten largest have, with no chain read. The bonding curve and the pool are never a trader, so they are not
// in the count. `of(mint)` is memory only: `{ n, top10Pct }`, `{ n, top10Pct: null, approx: true }` or null while it is
// not known.
//
// A coin is read once from sqlite, TRADE_PAGE rows a step on the shared scheduler (lib/sliced.mjs), and then kept
// current from lib/model.mjs recordTrade / storeFilled, which call record() only for a row sqlite did not have yet. No
// trade counts twice: the load notes the newest rowid before it starts and reads only up to it, and the trades recorded
// from then on are kept aside and added after it.
//
// How sure the count is, checked at every read (so a later gap shows too, and lib/trade-fill.mjs mends one):
// - what all wallets hold together must be what left the curve (its starting 1.073 bn virtual tokens less its virtual
//   reserve now; once migrated, the supply less the pool's tokens). It is not when the first trades were missed or
//   trimmed, or some were lost in a restart.
// - no wallet can have sold more than it bought. One that did got the tokens another way: from a wallet that bought them
//   and sent them on (a transfer is no trade), and that still looks like a holder here.
// The count is exact when the sums agree within SUM_TOLERANCE of the supply, no wallet is below zero by more than
// TOLERANCE of it, and the wallets below zero are few beside the holders (SHORT_OK). Up to APPROX_GAP and APPROX_SHORT it
// is `approx`: the holders less one for each wallet below zero, two digits kept, and no top ten (one wallet that sent its
// tokens away can be most of it). Past those it is null.
// Nearly every coin that really has holders has such wallets (Dec 13 2026, coins of 6 h at $4k or more with 5+ holders:
// an exact count for 1 of 33 at first), so null for them all would leave the New list empty. Taking the wallets below
// zero off was checked on chain the same day, 32 coins, up to 60 of each one's holders read: the wallets with a positive
// balance alone were up to 2.7 times the real count (1.3 in the middle); what is given here was 0.7 to 1.6 times it,
// 1.1 in the middle.
// A coin no list named for KEEP_MS is dropped; at most COINS_MAX are held, and a new one waits while that many are in use.
import { runSliced } from "./sliced.mjs";

export const KEEP_MS = 10 * 60_000, COINS_MAX = 600, MAX_AGE_S = 86_400, TRADE_PAGE = 500;
/** The share of the supply a wallet's balance may be below zero by, and the sums may be off by (a live trade moves both at once). */
export const TOLERANCE = 0.01, SUM_TOLERANCE = 0.002;
/** Wallets below zero beside the holders, at most, for an exact count. */
export const SHORT_OK = 0.05;
/** The same two limits for an approximate count: the sums' gap (share of the supply), wallets below zero beside the holders. */
export const APPROX_GAP = 0.05, APPROX_SHORT = 2 / 3;
/** A coin whose load failed is tried again after this (ms). */
export const RETRY_MS = 60_000;
/** Virtual tokens a pump.fun curve starts with (base units), tokens a pump coin has (base units), one whole token. */
export const CURVE_TOKENS = 1_073_000_000_000_000, SUPPLY = 1_000_000_000_000_000, WHOLE = 1_000_000;

const pos = (x) => { const v = x == null ? NaN : Number(x); return Number.isFinite(v) && v > 0 ? v : null; };

/** The tokens wallets hold together, from the coin's own reserves (base units), or null when they are not known. */
export function tokensOut(c) {
  if (c?.migrated) { const p = pos(c.poolBase); return p == null ? null : (pos(c.tokenTotalSupply) ?? SUPPLY) - p; }
  const v = pos(c?.virtualTokenReserves);
  return v == null ? null : CURVE_TOKENS - v;
}

export class HolderBook {
  constructor({ model, db = model?.db ?? null, now = Date.now, log = console, run = runSliced } = {}) {
    this.model = model; this.db = db; this.now = now; this.log = log; this.run = run;
    // mint → { asked (ms), state: "wait" | "load" | "ready" | "failed", at (ms: its last failure), bal: Map(wallet → tokens),
    //          sum, n (wallets with a whole token or more), below (wallets under -TOLERANCE), short (wallets a whole
    //          token or more under zero), late (trades during the load), top (cached), supply }
    this.coins = new Map();
    this.queue = new Set(); this.loading = null; this.waiters = new Set(); this.stopped = false; this.q = null; this.sweptAt = 0;
    this.stats = { loads: 0, rows: 0, live: 0, errors: 0, full: 0, lastLoadMs: 0, maxSliceMs: 0, lastError: null };
  }
  stop() { this.stopped = true; this.queue.clear(); this.coins.clear(); this.#wake(); }

  /** The coins a list build shows: one launched in the last 24 h is held from now on (its load waits its turn). */
  want(mints) {
    if (this.stopped) return;
    const t = this.now();
    if (t - this.sweptAt >= KEEP_MS / 20) this.#sweep(t);
    for (const mint of mints) {
      let e = this.coins.get(mint);
      if (e) { e.asked = t; if (e.state === "failed" && t - e.at >= RETRY_MS) { e.state = "wait"; this.queue.add(mint); } continue; }
      const c = this.model.coins.get(mint);
      if (!c || !(c.createdAt >= t / 1000 - MAX_AGE_S)) continue;
      if (this.coins.size >= COINS_MAX) { this.#sweep(t); if (this.coins.size >= COINS_MAX) { this.stats.full++; continue; } }
      this.coins.set(mint, e = { asked: t, state: "wait", at: 0, supply: pos(c.tokenTotalSupply) ?? SUPPLY, ...fresh() });
      this.queue.add(mint);
    }
    if (this.queue.size) this.loading ??= this.#drain().finally(() => { this.loading = null; });
  }
  #sweep(t) { this.sweptAt = t; for (const [m, e] of this.coins) if (t - e.asked > KEEP_MS) { this.coins.delete(m); this.queue.delete(m); } }

  /**
   * Resolves (true) once none of `mints` waits for its load or is being loaded, or (false) after `ms`: a list build asks
   * for its coins first and gives them this long, so its first body after a start has the counts. They go to the head of
   * the line: the other list's day-old coins can take seconds (6 s for 400 coins, 0.2 s for an hour's; Dec 13 2026).
   */
  settled(mints, ms) {
    const busy = () => mints.some((m) => { const s = this.coins.get(m)?.state; return s === "wait" || s === "load"; });
    if (!busy()) return Promise.resolve(true);
    this.queue = new Set([...mints.filter((m) => this.queue.has(m)), ...this.queue]);
    return new Promise((resolve) => {
      const done = (ok) => { clearTimeout(timer); this.waiters.delete(w); resolve(ok); }, w = () => { if (!busy()) done(true); };
      const timer = setTimeout(() => done(false), ms);
      this.waiters.add(w);
    });
  }
  #wake() { for (const w of [...this.waiters]) w(); }

  async #drain() {
    while (this.queue.size && !this.stopped) {
      const mint = this.queue.values().next().value, e = this.coins.get(mint);
      this.queue.delete(mint);
      if (!e) continue;
      try {
        const r = await this.run(this.#loadGen(mint, e));
        this.stats.loads++; this.stats.lastLoadMs = Math.round(r.cpuMs * 100) / 100;
        if (r.maxSliceMs > this.stats.maxSliceMs) this.stats.maxSliceMs = Math.round(r.maxSliceMs * 100) / 100;
      } catch (x) {
        Object.assign(e, fresh(), { state: "failed", at: this.now() });
        this.stats.errors++; this.stats.lastError = String(x?.message ?? x).slice(0, 160);
        this.log.warn?.(`holder book: ${mint}: ${this.stats.lastError}`);
      }
      if (this.waiters.size) this.#wake();
    }
  }
  *#loadGen(mint, e) {
    const D = this.db?.db;
    if (!D) throw new Error("no trades table");
    this.q ??= {
      top: D.prepare("SELECT MAX(rowid) AS r FROM trades"),
      page: D.prepare("SELECT rowid AS r, time, user, is_buy, base_amount FROM trades WHERE mint = ? AND (time, rowid) > (?, ?) ORDER BY time, rowid LIMIT ?"),
    };
    Object.assign(e, fresh(), { state: "load" }); // from here on record() keeps this coin's trades aside
    const max = Number(this.q.top.get()?.r ?? 0);
    let t = -1, r = -1;
    for (;;) {
      const rows = this.q.page.all(mint, t, r, TRADE_PAGE);
      for (const x of rows) if (x.r <= max) apply(e, x.user, x.is_buy ? Number(x.base_amount) : -Number(x.base_amount));
      this.stats.rows += rows.length;
      if (rows.length < TRADE_PAGE) break;
      t = rows[rows.length - 1].time; r = rows[rows.length - 1].r;
      yield "holder page";
      if (this.coins.get(mint) !== e) return; // dropped meanwhile
    }
    for (const [u, v] of e.late) apply(e, u, v);
    e.late = []; e.state = "ready";
  }

  /** A trade row sqlite just took (live or filled): O(1), one Map look-up for a coin that is not held. */
  record(t) {
    const e = this.coins.get(t?.mint);
    if (!e || (e.state !== "ready" && e.state !== "load")) return; // one still waiting reads it from sqlite
    const v = Number(t.baseAmount);
    if (typeof t.user !== "string" || !Number.isFinite(v)) return;
    this.stats.live++;
    if (e.state === "load") e.late.push([t.user, t.isBuy ? v : -v]); else apply(e, t.user, t.isBuy ? v : -v);
  }

  /**
   * `{ n, top10Pct }`: wallets holding a whole token or more, and the share of the supply the ten largest hold; `{ n,
   * top10Pct: null, approx: true }` when only about that many are known; null when not even that (the head of this file).
   */
  of(mint) {
    const e = this.coins.get(mint);
    if (!e || e.state !== "ready") return null;
    const out = tokensOut(this.model.coins.get(mint));
    if (out == null) return null;
    const gap = Math.abs(e.sum - out) / e.supply;
    if (!e.below && gap <= SUM_TOLERANCE && e.short <= SHORT_OK * e.n) return (e.top ??= { n: e.n, top10Pct: Math.round((top10(e.bal) / e.supply) * 1000) / 10 });
    if (!e.n || gap > APPROX_GAP || e.short > APPROX_SHORT * e.n) return null;
    return { n: Number((e.n - e.short).toPrecision(2)), top10Pct: null, approx: true };
  }

  /** Health `holderBook`, the loaded coins by their count: `known` exactly, `approx`, `unknown`. */
  snapshot() {
    let known = 0, approx = 0, unknown = 0, wallets = 0;
    for (const [m, e] of this.coins) { if (e.state !== "ready") continue; wallets += e.bal.size; const h = this.of(m); if (!h) unknown++; else if (h.approx) approx++; else known++; }
    return { coins: this.coins.size, known, approx, unknown, queued: this.queue.size, wallets, ...this.stats };
  }
}

const fresh = () => ({ bal: new Map(), sum: 0, n: 0, below: 0, short: 0, late: [], top: null });
/** Adds `v` tokens (negative: sold) to wallet `u`. */
function apply(e, u, v) {
  const was = e.bal.get(u) ?? 0, now = was + v, low = -TOLERANCE * e.supply;
  e.bal.set(u, now); e.sum += v; e.top = null;
  e.n += (now >= WHOLE) - (was >= WHOLE);
  e.below += (now < low) - (was < low);
  e.short += (now <= -WHOLE) - (was <= -WHOLE);
}
/** The sum of the ten largest balances: one pass, no sort of every wallet. */
function top10(bal) {
  const t = [];
  for (const v of bal.values()) {
    if (v <= 0 || (t.length === 10 && v <= t[9])) continue;
    let i = t.length; while (i > 0 && t[i - 1] < v) i--;
    t.splice(i, 0, v); if (t.length > 10) t.pop();
  }
  return t.reduce((a, b) => a + b, 0);
}
