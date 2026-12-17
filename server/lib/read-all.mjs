// READ_ALL=off|shadow|on (slice 2a of docs/system-review-2026-12-17): every launch's metadata JSON (its words and links)
// is read once, as soon as the launch is seen, tracked or not, and kept in table coin_file. The picture is never fetched
// here: `image` is the URL text only. Reads go through the MetaFetcher's own HostPacer (lib/meta.mjs), so the 200 ms
// per-host spacing, the gateway rotation and the 429 pauses are shared with the tracked reads; this lane never calls
// meta.request (tracked reads keep their priority), starts no read while the tracked fetcher has work waiting, holds
// while any rotation gateway is paused, and pauses its own intake when a gateway refuses it (a 429 to its own read, or
// 20 refusals in a row).
//
// shadow: rows read and kept, nothing shown from them; a coin joining the tree is read as before, and what the stored row
// would have saved is counted (wouldSave). on: a coin joining the tree takes its stored words at once (adopt), so its card
// has them at promotion with no second read. off: this module is not constructed.
//
// The event loop: note() is O(1); a read's result, the 1 s flush and the 15 s trim chunk are each one short slice, timed
// (longestSliceMs, slicesOver50). The row count is read once at start (count(*) scans an index) and kept in memory.
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { isFetchableMetaUri, isAllowedMetaUrl, readBounded, pickMeta, localMetaFile, IPFS_GATEWAYS } from "./meta.mjs";
import { postOf } from "./narrative.mjs";

export const READ_MAX_BYTES = 64 * 1024;
export const READ_TIMEOUT_MS = 5_000, READ_BUDGET_MS = 12_000;
/** Waits before the retries of a read that timed out or was blocked (after the first failure, after the second). */
export const RETRY_MS = [20_000, 120_000];
/** Rows written per flush slice at most (the rest at the next 1 s tick). */
export const FLUSH_MAX = 500;
export const FLUSH_MS = 1_000, TRIM_MS = 15_000, TRIM_CHUNK = 500;
/** A wouldSave start (promotion time) is forgotten after this long without a tracked result. */
export const PROMO_MAX_MS = 10 * 60_000;
/** A rotation gateway with this many 403/429 answers in a row (no ok between) pauses the lane's intake. */
export const BLOCK_RUN = 20;
export const PAUSE_MIN_MS = 30_000, PAUSE_MAX_MS = 10 * 60_000;
/** A queued read a tracked read took over waits this long for its result (metaCame), then is read here after all. */
export const WATCH_MS = 120_000;
export const LRU_MAX = 5_000, LAG_RING = 2_000;
const KINDS = ["timeout", "http", "parse", "blocked"];
const GATEWAY_HOSTS = IPFS_GATEWAYS.map((g) => new URL(g).hostname);
const GATEWAY_SET = new Set(GATEWAY_HOSTS);
const WORD_FIELDS = ["description", "twitter", "website"];
const NOT_JSON = /^\s*(image|video|audio)\//i;

const p = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

export class ReadAll {
  /** `pacer`: the MetaFetcher's own HostPacer (meta.pacer); never a second one. `cfg`: config readAll. */
  constructor({ db, model, meta, pacer, cfg = {}, log = console, now = Date.now, fetchImpl = null } = {}) {
    db?.ensureCoinFile?.(); // the table exists only once this lane is built (READ_ALL=off creates nothing)
    this.db = db; this.model = model; this.meta = meta; this.pacer = pacer ?? meta?.pacer; this.log = log; this.now = now;
    this.fetchImpl = fetchImpl; // unused when a pacer is given: the pacer's own fetch is the one used
    this.mode = cfg.mode === "on" ? "on" : "shadow";
    this.keepDays = cfg.keepDays ?? 3; this.maxRows = cfg.maxRows ?? 200_000; this.queueMax = cfg.queue ?? 2_000; this.workers = cfg.workers ?? 3;
    this.onWords = null; // (row) => void, once per row that turns ok with a description, twitter or website (slices 2b, 2c)
    this.pending = new Map();   // mint -> row, not final yet (queued, reading, waiting for a retry or for a tracked read)
    this.jobs = new Map();      // uri -> job { uri, mints, state: queued | reading | wait | watch, tries, dueAt, adopted, done }
    this.queue = []; this.head = 0; this.live = 0; this.seq = 0; // jobs, oldest at head, newest at the end; live: queued ones not cancelled
    this.buffer = new Map();    // mint -> row to write at the next flush
    this.lru = new Map();       // mint -> row (fileOf)
    this.lags = []; this.lagAt = 0; this.saves = []; this.saveAt = 0; this.promoAt = new Map();
    this.active = 0; this.pumpQueued = false; this.stopped = false; this.timers = [];
    this.pauseUntil = 0; this.pauseMs = 0; this.blocked = new Set(); this.runBase = new Map(); this.holding = false; this.yielding = false;
    this.minute = new Array(60).fill(0); this.minuteSec = new Array(60).fill(-1);
    this.c = { seen: 0, byKind: { sol: 0, pair: 0, pool: 0 }, fetched: 0, copied: 0, nouri: 0, errors: { timeout: 0, http: 0, parse: 0, blocked: 0 },
      firstTryErrors: { timeout: 0, http: 0, parse: 0, blocked: 0 }, retried: 0, dropped: 0, backoffs: 0, trimmed: 0, wouldSave: 0, handed: 0,
      holds: 0, late: 0, internal: 0, restart: 0 };
    this.rows = null; this.countMs = null; this.longestSliceMs = 0; this.slicesOver50 = 0;
  }
  start() {
    try {
      this.c.restart = this.db.coinFileRestart?.() ?? 0; // rows a stopped server left 'queued': error 'restart'
      // the one count(*) (an index scan, at boot, before the first launch is noted); kept in memory after this
      const t0 = performance.now(); this.rows = this.db.coinFileCount?.() ?? null; this.countMs = Math.round(performance.now() - t0);
    } catch (e) { this.log.warn?.(`read all: start: ${e.message}`); }
    const t1 = setInterval(() => this.tick(), FLUSH_MS); t1.unref?.();
    const t2 = setInterval(() => this.trimTick(), TRIM_MS); t2.unref?.();
    this.timers.push(t1, t2);
    try { this.trimTick(); } catch (e) { this.log.warn?.(`read all: trim failed: ${e.message}`); }
    return this;
  }
  stop() {
    this.stopped = true; this.promoAt.clear(); for (const t of this.timers) clearInterval(t); this.timers = [];
    try { for (let i = 0; this.buffer.size && i < 10_000; i++) this.flush(); /* all of it, at shutdown */ } catch { /* rows of the last second only */ }
  }

  #slice(fn) {
    const t0 = performance.now();
    try { return fn(); } finally {
      const ms = performance.now() - t0;
      if (ms > this.longestSliceMs) this.longestSliceMs = ms;
      if (ms > 50) this.slicesOver50++;
    }
  }

  /**
   * A launch was seen (`e`: { mint, uri, name, symbol, timestamp? }; kind "sol" | "pair" | "pool"). Synchronous and O(1):
   * the row is buffered and its read queued (newest first), copied from a known ok metadata row, or attached to the read
   * of the same uri under way. A mint already noted is left alone.
   */
  note(e, kind, slot) {
    return this.#slice(() => {
      const mint = e?.mint;
      if (this.stopped || typeof mint !== "string" || this.pending.has(mint) || this.lru.has(mint)) return;
      // a missed-coin look-up ("pool") may name a launch read hours ago: its stored row stands (one primary-key read)
      if (kind === "pool") { const d = this.db?.coinFileGet?.(mint); if (d) { this.#remember(d); return; } }
      this.c.seen++; this.c.byKind[kind] = (this.c.byKind[kind] ?? 0) + 1;
      const uri = typeof e.uri === "string" && e.uri ? e.uri : null;
      const row = { mint, kind, seen_at: this.now(), created_at: Number.isFinite(e.timestamp) ? e.timestamp : null, uri, name: e.name || null, symbol: e.symbol || null,
        description: null, twitter: null, website: null, telegram: null, image: null, post_id: null, details_at: null, state: "queued", error: null, tries: 0 };
      if (!uri || !isFetchableMetaUri(uri)) { row.state = "nouri"; this.c.nouri++; this.#final(row); return; }
      const m = this.model?.meta?.get(uri);
      if (m?.ok) { this.#ok(row, m); this.c.copied++; this.#final(row); return; }
      this.pending.set(mint, row); this.buffer.set(mint, row);
      const job = this.jobs.get(uri);
      if (job && !job.done) { job.mints.push(mint); return; }
      const j = { uri, mints: [mint], state: "queued", tries: 0, dueAt: 0, adopted: false, done: false, watchUntil: 0 };
      this.jobs.set(uri, j); this.#enqueue(j);
      this.#schedule();
    });
  }
  // The queue holds entries { j, seq }: an entry counts only while its job is queued under that seq (a job taken out and
  // queued again, a retry, has a new entry; the old one is skipped when met).
  #enqueue(j) {
    j.state = "queued"; j.seq = ++this.seq; this.queue.push({ j, seq: j.seq }); this.live++;
    while (this.live > this.queueMax && this.head < this.queue.length) {
      const { j: old, seq } = this.queue[this.head++];
      if (old.seq !== seq || old.state !== "queued" || old.done) continue;
      this.live--; old.done = true; old.state = "dropped"; this.jobs.delete(old.uri);
      for (const mint of old.mints) { const r = this.pending.get(mint); if (!r) continue; r.state = "dropped"; this.c.dropped++; this.#final(r); }
    }
    if (this.head > 1024 && this.head * 2 > this.queue.length) { this.queue = this.queue.slice(this.head); this.head = 0; }
  }
  /** Takes a queued job out (its entry stays in the array, skipped when met). */
  #unqueue(j) { if (j.state === "queued") { this.live--; j.state = "gone"; } }
  #schedule() { if (this.pumpQueued || this.stopped) return; this.pumpQueued = true; queueMicrotask(() => { this.pumpQueued = false; this.pump(); }); }

  /**
   * The lane's intake is paused: its own pause (a gateway refused it), or held while any rotation gateway is paused in
   * the pacer (no read is added to a gateway that is already refusing).
   */
  paused() {
    const now = this.now();
    if (now < this.pauseUntil) return true;
    const pu = this.pacer?.pausedUntil, wall = Date.now();
    // held only while half or more of the rotation gateways are paused: one or two gateways rate-limiting this IP
    // (ipfs.io, dweb.link) must not stop the lane, the pacer sends its reads to the gateways still answering
    let pausedN = 0; if (pu) for (const h of GATEWAY_HOSTS) if ((pu.get(h) ?? 0) > wall) pausedN++;
    const held = GATEWAY_HOSTS.length > 0 && pausedN * 2 >= GATEWAY_HOSTS.length;
    if (held) { if (!this.holding) { this.holding = true; this.c.holds++; } return true; }
    this.holding = false;
    // a gateway answering only 403/429 (pacer stats.byHost run, counted from the last pause of it); other hosts (a
    // launchpad's own metadata host) do not pause the lane: the pacer pauses them on their own
    const byHost = this.pacer?.stats?.byHost ?? {};
    for (const host of GATEWAY_HOSTS) {
      const h = byHost[host]; if (!h) continue;
      const base = this.runBase.get(host) ?? 0;
      if (h.run < base) this.runBase.set(host, 0); // an ok came between: counted from zero again
      if (h.run - (this.runBase.get(host) ?? 0) >= BLOCK_RUN) {
        for (const g of GATEWAY_HOSTS) if (byHost[g]) this.runBase.set(g, byHost[g].run); // every gateway's run counted afresh after this pause
        this.blocked.add(host); this.#pause(host, `${BLOCK_RUN} answers of 403/429 in a row`); return true;
      }
    }
    // nothing blocks: the next pause starts at its shortest again once a pause has ended clean
    if (this.pauseMs && now >= this.pauseUntil + this.pauseMs) this.pauseMs = 0;
    return false;
  }
  #pause(host, why) {
    if (this.now() < this.pauseUntil) return; // one pause at a time (several reads may meet the same 429)
    this.pauseMs = this.pauseMs ? Math.min(PAUSE_MAX_MS, this.pauseMs * 2) : PAUSE_MIN_MS;
    this.pauseUntil = this.now() + this.pauseMs; this.c.backoffs++;
    this.log.warn?.(`read all: intake paused ${Math.round(this.pauseMs / 1000)} s (${host}: ${why})`);
  }
  /** The tracked fetcher (lib/meta.mjs MetaFetcher) has reads waiting (its queue, or quick tries of new launches). */
  trackedWaiting() {
    const m = this.meta;
    return !!m && ((m.quick?.size ?? 0) > 0 || (Array.isArray(m.queue) ? m.queue.length - (m.head ?? 0) : 0) > 0);
  }
  pump() {
    // tracked reads first: while the tracked fetcher has reads waiting, no lane read starts (the 1 s tick tries again)
    this.yielding = this.live > 0 && this.trackedWaiting();
    if (this.yielding) return;
    while (!this.stopped && this.active < this.workers && this.live > 0 && !this.paused()) {
      if (this.queue.length <= this.head) { this.live = 0; break; }
      const { j, seq } = this.queue.pop(); // newest first
      if (j.seq !== seq || j.state !== "queued" || j.done) continue;
      this.live--;
      this.#start(j);
    }
    if (this.queue.length <= this.head) { this.queue = []; this.head = 0; }
  }
  #start(j) {
    j.state = "reading"; j.tries++; this.active++;
    const sec = Math.floor(this.now() / 1000), i = sec % 60;
    if (this.minuteSec[i] !== sec) { this.minuteSec[i] = sec; this.minute[i] = 0; }
    this.minute[i]++;
    this.#read(j.uri).then((r) => this.#slice(() => this.#settle(j, r)), (e) => this.#slice(() => this.#settle(j, { kind: "timeout", error: String(e?.message ?? e) })))
      .catch((e) => this.log.warn?.(`read all: ${e?.message ?? e}`))
      .finally(() => { this.active--; this.#schedule(); });
  }
  /** #result, and if it throws the job ends: its rows final as error 'internal' (never stuck in 'reading'). */
  #settle(j, r) {
    if (this.stopped) return; // shutting down: no model or db writes after stop(); rows left 'queued' become 'restart' at the next start
    if (r.limitedBy) { this.blocked.add(r.limitedBy); this.#pause(r.limitedBy, "a 429 to a read of this lane"); }
    try { this.#result(j, r); } catch (e) {
      this.log.warn?.(`read all: ${e?.message ?? e}`);
      j.done = true; if (this.jobs.get(j.uri) === j) this.jobs.delete(j.uri);
      for (const mint of j.mints) { const row = this.pending.get(mint); if (!row || row.state === "ok") continue; row.state = "error"; row.error = "internal"; this.c.internal++; this.#final(row); }
    }
  }
  /** One read: `{ meta }` or `{ kind, error }`. Never throws. */
  async #read(uri) {
    const local = localMetaFile(uri);
    if (local) { try { return { meta: pickMeta(JSON.parse(await readFile(local.file, "utf8"))) }; } catch { /* the network then */ } }
    let limitedBy = null;
    const r = await this.#readNet(uri, (host) => { if (GATEWAY_SET.has(host)) limitedBy ??= host; });
    return limitedBy ? { ...r, limitedBy } : r;
  }
  async #readNet(uri, on429) {
    const out = {};
    let hit;
    try { hit = await this.pacer.fetchAny(uri, { headers: { accept: "application/json" } }, { allow: isAllowedMetaUrl, timeoutMs: READ_TIMEOUT_MS, budgetMs: READ_BUDGET_MS, out, on429 }); }
    catch (e) {
      const msg = String(e?.summary || e?.message || e);
      return { kind: /timeout|timed out|aborted|budget/i.test(String(e?.message ?? e)) || e?.name === "TimeoutError" ? "timeout" : "blocked", error: msg.slice(0, 200) };
    }
    if (hit === null || hit === undefined || (!hit.res?.ok && hit.limited)) return { kind: "blocked", error: String(hit?.summary ?? out.summary ?? "rate limited").slice(0, 200) };
    if (!hit.res.ok) return { kind: "http", error: String(hit.summary ?? `HTTP ${hit.res.status}`).slice(0, 200) };
    // a uri that is a picture (or sound, or video) itself: not read (no image bytes for an untracked launch)
    const type = String(hit.res.headers?.get?.("content-type") ?? "");
    if (NOT_JSON.test(type)) { try { hit.res.body?.cancel?.(); } catch { /* nothing to drain */ } return { kind: "parse", error: `not json: ${type.slice(0, 60)}` }; }
    let body;
    try { body = await readBounded(hit.res, READ_MAX_BYTES); } catch (e) { return /over \d+ bytes/.test(e?.message ?? "") ? { kind: "parse", error: e.message } : { kind: "timeout", error: String(e?.message ?? e).slice(0, 200) }; }
    try { return { meta: pickMeta(JSON.parse(body.toString("utf8"))) }; } catch (e) { return { kind: "parse", error: String(e?.message ?? e).slice(0, 200) }; }
  }
  #result(j, r) {
    if (j.done) return; // a tracked read came first (metaCame)
    if (r.meta) {
      j.done = true; this.jobs.delete(j.uri);
      let first = true;
      for (const mint of j.mints) {
        const row = this.pending.get(mint); if (!row) continue;
        row.tries = j.tries; this.#ok(row, r.meta);
        if (first) { this.c.fetched++; first = false; this.#lag(row.details_at - row.seen_at); } else this.c.copied++;
        this.#final(row);
      }
      if (j.adopted && this.mode === "on") this.#setMeta(j.uri, r.meta, this.now());
      return;
    }
    const n = j.mints.length;
    if (j.tries === 1) this.c.firstTryErrors[r.kind] += n;
    const retry = (r.kind === "timeout" || r.kind === "blocked") && j.tries <= RETRY_MS.length && !j.adopted;
    for (const mint of j.mints) { const row = this.pending.get(mint); if (row) { row.tries = j.tries; row.error = r.kind; if (retry) this.buffer.set(mint, row); } }
    if (retry) { j.state = "wait"; j.dueAt = this.now() + RETRY_MS[j.tries - 1]; this.c.retried += n; return; }
    j.done = true; this.jobs.delete(j.uri);
    for (const mint of j.mints) { const row = this.pending.get(mint); if (!row) continue; row.state = "error"; this.c.errors[r.kind]++; this.#final(row); }
    // READ_ALL=on: a coin that joined the tree while this read was under way: the tracked retry ladder owns it now
    if (j.adopted) { this.c.handed++; try { this.meta?.request?.(j.uri, { front: true }); } catch (e) { this.log.warn?.(`read all: ${e.message}`); } }
  }
  #ok(row, m) {
    row.state = "ok"; row.error = null; row.details_at = this.now();
    row.description = m.description ?? null; row.twitter = m.twitter ?? null; row.website = m.website ?? null; row.telegram = m.telegram ?? null; row.image = m.image ?? null;
    row.post_id = postOf(m); // the rows' own parser (lib/narrative.mjs parsePost), so HEADER_NOW, X_LINE and the lists agree
    if (this.onWords && WORD_FIELDS.some((k) => row[k])) { try { this.onWords(row); } catch (e) { this.log.warn?.(`read all: words hook: ${e.message}`); } }
  }
  /** lagMs: sight to words, for rows this lane read itself (copies are not counted). */
  #lag(ms) { if (this.lags.length < LAG_RING) this.lags.push(ms); else { this.lags[this.lagAt] = ms; this.lagAt = (this.lagAt + 1) % LAG_RING; } }
  /** A row is final (ok, error, dropped, nouri): written at the next flush, kept in the LRU, out of pending. */
  #final(row) { this.pending.delete(row.mint); this.buffer.set(row.mint, row); this.#remember(row); }
  #remember(row) {
    this.lru.delete(row.mint); this.lru.set(row.mint, row);
    if (this.lru.size > LRU_MAX) this.lru.delete(this.lru.keys().next().value);
  }
  #setMeta(uri, m, atMs) {
    if (this.model?.meta?.get(uri)?.ok) return;
    this.model.setMeta(uri, { image: m.image ?? null, description: m.description ?? null, twitter: m.twitter ?? null, telegram: m.telegram ?? null, website: m.website ?? null, fetchedAt: Math.floor(atMs / 1000), ok: true, error: null, attempts: 0, deadStreak: 0 });
  }

  /**
   * A coin joins the tree (lib/indexer.mjs #insertCreate). Returns true when this lane serves its words, so the caller
   * asks no tracked read: under "on", a stored ok row (its words set at once) or the read under way here (set when it
   * lands; a failure hands it to meta.request). A queued read is handed to the tracked read (which has priority) and
   * watched for its result. Under "shadow" always false; what the stored row would have saved is counted.
   */
  adopt(uri, mint) {
    return this.#slice(() => {
      if (!uri) return false;
      const known = this.model?.meta?.get(uri)?.ok;
      const row = this.fileOf(mint);
      const j = this.jobs.get(uri);
      if (j && !j.done && (j.state === "queued" || j.state === "wait")) { this.#unqueue(j); j.state = "watch"; j.watchUntil = this.now() + WATCH_MS; }
      if (this.mode !== "on") {
        if (!known && row?.state === "ok" && row.uri === uri) { this.c.wouldSave++; if (this.promoAt.size < 10_000 && !this.promoAt.has(uri)) this.promoAt.set(uri, this.now()); }
        return false;
      }
      if (known) return false; // as before: the tracked path decides (nothing to read)
      if (row?.state === "ok" && row.uri === uri) { this.#setMeta(uri, row, row.details_at ?? this.now()); return true; }
      if (j && !j.done && j.state === "reading") { j.adopted = true; return true; }
      return false;
    });
  }
  /** A tracked read finished first (lib/model.mjs setMeta): its words go to coin_file; a read queued here is dropped. */
  metaCame(uri, m) {
    return this.#slice(() => {
      const at = this.promoAt.get(uri);
      if (at !== undefined) { this.promoAt.delete(uri); const ms = this.now() - at; if (this.saves.length < LAG_RING) this.saves.push(ms); else { this.saves[this.saveAt] = ms; this.saveAt = (this.saveAt + 1) % LAG_RING; } }
      const j = this.jobs.get(uri);
      if (j && !j.done) {
        this.#unqueue(j); j.done = true; this.jobs.delete(uri);
        for (const mint of j.mints) { const row = this.pending.get(mint); if (!row) continue; this.#ok(row, m); this.c.copied++; this.#final(row); }
        return;
      }
      // no live read: stored rows of this uri that ended without words (error, dropped, a restart) take them now
      // (one uri-index read, at most 50 rows; rows of the last second not flushed yet are not seen)
      for (const d of this.db?.coinFileByUri?.(uri) ?? []) {
        if (d.state === "ok" || this.pending.has(d.mint)) continue;
        const row = this.lru.get(d.mint) ?? d;
        if (row.state === "ok") continue;
        this.#ok(row, m); this.c.late++; this.#final(row);
      }
    });
  }
  /** One mint's coin_file row (pending, recent, else from the table through a 5000-row LRU), or null. */
  fileOf(mint) {
    const r = this.pending.get(mint) ?? this.lru.get(mint);
    if (r) { this.#remember(r); return r; }
    const d = this.db?.coinFileGet?.(mint) ?? null;
    if (d) this.#remember(d);
    return d;
  }

  /** The 1 s tick: due retries back in the queue, watched reads whose tracked read never came read here, the buffer written. */
  tick() {
    this.#slice(() => {
      const now = this.now();
      for (const j of this.jobs.values()) {
        if (j.done) continue;
        if ((j.state === "wait" && now >= j.dueAt) || (j.state === "watch" && now >= j.watchUntil)) this.#enqueue(j);
      }
      // promotions whose tracked read never came (it failed): forgotten after 10 min (oldest first, insertion order)
      for (const [uri, at] of this.promoAt) { if (now - at <= PROMO_MAX_MS) break; this.promoAt.delete(uri); }
    });
    this.flush();
    this.#schedule();
  }
  /** Writes up to FLUSH_MAX buffered rows in one transaction (one slice); returns rows written. */
  flush() {
    if (!this.buffer.size) return 0;
    return this.#slice(() => {
      const rows = [];
      for (const [mint, row] of this.buffer) { rows.push(row); this.buffer.delete(mint); if (rows.length >= FLUSH_MAX) break; }
      const out = {};
      try { const n = this.db.coinFilePutMany(rows, out); if (this.rows !== null && Number.isFinite(out.inserted)) this.rows += out.inserted; return n; } catch (e) { this.log.warn?.(`read all: write failed: ${e.message}`); return 0; }
    });
  }
  /**
   * The 15 s tick: one chunk of rows older than READ_ALL_KEEP_DAYS, or, when none are, one over READ_ALL_MAX_ROWS. The
   * row count is the one kept in memory (read once at start), never a count(*) here.
   */
  trimTick() {
    if (this.rows === null) { try { this.rows = this.db.coinFileCount(); } catch (e) { this.log.warn?.(`read all: count failed: ${e.message}`); return; } } // start() not called
    this.#slice(() => {
      try {
        const n = this.db.coinFileTrim(this.now() - this.keepDays * 86_400_000, TRIM_CHUNK, this.maxRows, this.rows);
        this.c.trimmed += n; this.rows = Math.max(0, this.rows - n);
      } catch (e) { this.log.warn?.(`read all: trim failed: ${e.message}`); }
    });
  }

  snapshot() {
    const sec = Math.floor(this.now() / 1000);
    let rate = 0; for (let i = 0; i < 60; i++) if (sec - this.minuteSec[i] < 60) rate += this.minute[i];
    let queued = 0, waiting = 0, inFlight = 0;
    for (const j of this.jobs.values()) { if (j.state === "queued") queued++; else if (j.state === "reading") inFlight++; else waiting++; }
    const byHost = {};
    for (const [h, v] of Object.entries(this.pacer?.stats?.byHost ?? {})) byHost[h] = { ok: v.ok, s429: v.s429, s403: v.s403, other: v.other, timeout: v.timeout, net: v.net };
    return {
      mode: this.mode, seen: this.c.seen, byKind: { ...this.c.byKind }, queued, waiting, inFlight, fetched: this.c.fetched, copied: this.c.copied, nouri: this.c.nouri,
      errors: { ...this.c.errors }, firstTryErrors: { ...this.c.firstTryErrors }, retried: this.c.retried, dropped: this.c.dropped, handed: this.c.handed,
      late: this.c.late, internal: this.c.internal, restart: this.c.restart, holds: this.c.holds, holding: this.holding, yielding: this.yielding,
      backoffs: this.c.backoffs, blockedHosts: this.blocked.size, paused: this.now() < this.pauseUntil, ratePerMin: rate,
      lagMs: { p50: p(this.lags, 0.5), p90: p(this.lags, 0.9), max: this.lags.length ? Math.max(...this.lags) : null, n: this.lags.length },
      byHost, longestSliceMs: Math.round(this.longestSliceMs * 10) / 10, slicesOver50: this.slicesOver50, rows: this.rows, countMs: this.countMs, trimmed: this.c.trimmed,
      wouldSave: { n: this.c.wouldSave, msP50: p(this.saves, 0.5) },
    };
  }
}
export { KINDS };
