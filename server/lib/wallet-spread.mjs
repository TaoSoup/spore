// Wallet spread of a coin over 24 h (GROUP_ROWS, docs/NEW-VIEW-SPEC.md 9): how much of its volume its three biggest wallets
// made (buys and sells) and how many wallets bought for $1 or more, for the second row and the lead of a New card.
// The figures come from the stored trades, one coin a query, and a busy coin has tens of thousands of them: nothing of it
// may run on the main thread. A worker thread (this file, `workerData.role === "wallet-spread"`, the lib/name-counts.mjs
// pattern) reads them on its own read-only connection, one query at a time, and posts three numbers back. It starts with
// the first question, so with the switch off there is none. No request of any kind.
//
// SpreadBook keeps the answers: one is asked again after TTL_MS (the old one serves until the new one is there, but never past
// MAX_AGE_MS: with a worker that does not answer the figures are unknown, not old) and forgotten FORGET_MS after it was last asked for. Coins under an hour old need no query: lib/group-rows.mjs reads them from the
// held trades (lib/coinrows.mjs spreadGen) and puts them here, so a coin passing its first hour still has its figures.
import { isMainThread, parentPort, workerData, Worker as NodeWorker } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";

/** An answer is asked for again after TTL_MS, a failed one after RETRY_MS, not used past MAX_AGE_MS, and forgotten FORGET_MS after the last ask (ms). */
export const TTL_MS = 5 * 60_000, MAX_AGE_MS = 20 * 60_000, RETRY_MS = 60_000, FORGET_MS = 30 * 60_000;
/** Coins waiting for the worker at most: the ones with the least volume are let go. */
export const QUEUE_MAX = 200;
/** A worker that ended is started again RESTART_MS apart (ms), at most this often without an answer in between. */
export const RESTARTS = 5, RESTART_MS = 60_000;
const DAY_S = 86_400;

/** The query, by the index on (mint, time). */
export const SPREAD_SQL = "SELECT user AS u, SUM(value_usd) AS v, MAX(is_buy AND value_usd >= 1) AS b FROM trades INDEXED BY trades_mint_time WHERE mint = ? AND time > ? GROUP BY user";
/** `{ usd, top3Usd, buyers }` of wallet rows `{ v (USD), b (bought for $1+) }`: one pass, no sort. */
export function reduceSpread(rows) {
  let usd = 0, buyers = 0, a = 0, b = 0, c = 0;
  for (const r of rows) {
    if (r.b) buyers++;
    const v = Number(r.v);
    if (!(v > 0)) continue;
    usd += v;
    if (v > a) { c = b; b = a; a = v; } else if (v > b) { c = b; b = v; } else if (v > c) c = v;
  }
  return { usd, top3Usd: a + b + c, buyers };
}

if (!isMainThread && workerData?.role === "wallet-spread") {
  let q = null;
  parentPort.on("message", (m) => {
    const t0 = performance.now();
    try {
      if (!q) { const db = new DatabaseSync(workerData.file, { readOnly: true }); db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 2000; PRAGMA temp_store = MEMORY"); q = db.prepare(SPREAD_SQL); }
      const r = reduceSpread(q.iterate(m.mint, m.since));
      parentPort.postMessage({ id: m.id, ...r, ms: performance.now() - t0 });
    } catch (e) { parentPort.postMessage({ id: m.id, error: e?.message ?? String(e) }); }
  });
}

/** The worker's side on the main thread: `read(mint, since)` → `{ usd, top3Usd, buyers, ms }`, one at a time (SpreadBook asks so). */
export class SpreadWorker {
  constructor({ file, Worker = NodeWorker, now = Date.now } = {}) {
    Object.assign(this, { file, W: Worker, now }); this.worker = null; this.id = 0; this.open = new Map(); this.stopped = false; this.restarts = 0; this.endedAt = -Infinity;
  }
  #end(w, why) {
    if (w !== this.worker) return;
    this.worker = null; this.endedAt = this.now(); this.restarts++;
    for (const p of this.open.values()) p.reject(new Error(why));
    this.open.clear();
  }
  #start() {
    if (this.stopped) throw new Error("stopped");
    if (this.worker) return this.worker;
    if (this.restarts > RESTARTS) throw new Error("worker given up");
    if (this.now() - this.endedAt < RESTART_MS) throw new Error("worker ended");
    const w = this.worker = new this.W(new URL(import.meta.url), { workerData: { role: "wallet-spread", file: this.file } });
    w.on("message", (m) => { const p = this.open.get(m?.id); if (!p) return; this.open.delete(m.id); if (m.error) p.reject(new Error(m.error)); else { this.restarts = 0; p.resolve(m); } });
    w.on("error", (e) => this.#end(w, e?.message ?? "worker error"));
    w.on("exit", () => this.#end(w, "worker ended"));
    w.unref?.();
    return w;
  }
  read(mint, since) {
    return new Promise((resolve, reject) => { const w = this.#start(), id = ++this.id; this.open.set(id, { resolve, reject }); w.postMessage({ id, mint, since }); });
  }
  stop() { this.stopped = true; const w = this.worker; this.worker = null; for (const p of this.open.values()) p.reject(new Error("stopped")); this.open.clear(); return w ? w.terminate().catch(() => {}) : Promise.resolve(); }
}

export class SpreadBook {
  /** `reader`: SpreadWorker, or anything with its `read` (tests). */
  constructor({ reader, now = Date.now, log = console } = {}) {
    this.reader = reader; this.now = now; this.log = log;
    this.by = new Map();    // mint → { usd, top3Usd, buyers, at (ms, -Infinity: not known), asked (ms), failed (ms) }
    this.queue = new Map(); // mint → its volume when asked (USD)
    this.busy = null; this.waiters = new Set(); this.stopped = false; this.sweptAt = now();
    this.stats = { reads: 0, dropped: 0, lastReadMs: null, maxReadMs: 0, errors: 0, lastError: null };
  }
  /** `{ usd, top3Usd, buyers }` of `mint`, or null while it is not known (any more). */
  get(mint) { const e = this.by.get(mint); return e && this.now() - e.at < MAX_AGE_MS ? e : null; }
  #entry(mint) { let e = this.by.get(mint); if (!e) this.by.set(mint, e = { usd: 0, top3Usd: 0, buyers: 0, at: -Infinity, asked: 0, failed: -Infinity }); e.asked = this.now(); return e; }
  /** Figures worked out elsewhere (the held trades of a coin under an hour old). */
  put(mint, { usd, top3Usd, buyers }) { Object.assign(this.#entry(mint), { usd, top3Usd, buyers, at: this.now() }); }
  /** Asks for `list` (`[{ mint, usd }]`) where that is due; returns the mints that have no figures and were not being asked for before. */
  want(list) {
    const t = this.now(), first = [];
    if (this.stopped) return first;
    if (t - this.sweptAt >= 60_000) { this.sweptAt = t; for (const [m, e] of this.by) if (t - e.asked > FORGET_MS) { this.by.delete(m); this.queue.delete(m); } }
    for (const { mint, usd } of list) {
      const known = this.by.has(mint), e = this.#entry(mint);
      if (t - e.at < TTL_MS || t - e.failed < RETRY_MS || this.busy === mint) continue;
      if (!known) first.push(mint);
      this.queue.set(mint, usd);
    }
    while (this.queue.size > QUEUE_MAX) { let low = null; for (const [m, v] of this.queue) if (low === null || v < this.queue.get(low)) low = m; this.queue.delete(low); this.stats.dropped++; }
    this.#next();
    return first.filter((m) => this.queue.has(m) || this.busy === m);
  }
  #next() {
    if (this.busy !== null || this.stopped || !this.queue.size) return;
    let mint = null;
    for (const [m, v] of this.queue) if (mint === null || v > this.queue.get(mint)) mint = m;
    this.queue.delete(mint); this.busy = mint;
    const t0 = this.now();
    Promise.resolve().then(() => this.reader.read(mint, Math.floor(t0 / 1000) - DAY_S)).then((r) => {
      const e = this.by.get(mint), ms = r.ms ?? this.now() - t0;
      if (e) Object.assign(e, { usd: r.usd, top3Usd: r.top3Usd, buyers: r.buyers, at: this.now(), failed: -Infinity });
      this.stats.reads++; this.stats.lastReadMs = Math.round(ms * 10) / 10; if (ms > this.stats.maxReadMs) this.stats.maxReadMs = this.stats.lastReadMs;
    }, (x) => {
      if (this.stopped) return;
      const e = this.by.get(mint), why = String(x?.message ?? x).slice(0, 160);
      if (e) e.failed = this.now();
      if (why !== this.stats.lastError) this.log.warn?.(`wallet spread: ${why}`);
      this.stats.errors++; this.stats.lastError = why;
    }).finally(() => { this.busy = null; this.#next(); for (const w of [...this.waiters]) w(); });
  }
  /** Resolves (true) once none of `mints` waits for an answer, or (false) after `ms`. */
  settled(mints, ms) {
    const open = () => !this.stopped && mints.some((m) => this.queue.has(m) || this.busy === m);
    if (!open()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok) => { clearTimeout(timer); this.waiters.delete(w); resolve(ok); }, w = () => { if (!open()) done(true); };
      const timer = setTimeout(() => done(false), ms);
      this.waiters.add(w);
    });
  }
  stop() { this.stopped = true; this.queue.clear(); for (const w of [...this.waiters]) w(); return this.reader?.stop?.(); }
  snapshot() { return { known: this.by.size, queue: this.queue.size + (this.busy !== null ? 1 : 0), ...this.stats }; }
}
