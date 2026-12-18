// TREND_REJUDGE (off | shadow | on; default off; needs TREND_GATE=on): Trending is for sudden bursts of buying, but the
// trending gate (lib/trend-gate.mjs) judges a plain SOL launch only over its first TREND_GATE_WINDOW_S after the create.
// A launch that sits quiet and bursts an hour later never reached Trending, and one let in early for the New list
// (TREND_EARLY, provisional) that was not confirmed inside that window stayed New-only for good. This re-judges both on
// the same bar, with the same code: a second TrendGate whose window is an *episode* instead of "from the create".
//
// - An episode opens at a buy, lasts windowS, and ends at its window's end or after idleS with no trade; the next buy
//   opens a new one. Inside it the gate's rules apply unchanged (counted buyers: not the creator, net >= minNetSol, at
//   most maxTradesPerWallet trades, no flip, no spray; pass: minCounted buyers + minInflowSol capped inflow, the four
//   demote checks). Two deliberate differences: earlyAfterS 0 and no create slot (the launch-slot bundle rule is about
//   the create slot, long past).
// - path "provisional": a coin let in early and still provisional, after the gate stopped watching it. Its trades are
//   stored already (the gate keeps none for it: `early`).
// - path "dropped": a launch the gate watched and dropped (its window passed, or a shadow / capped pass), remembered here
//   (`remember`, a bounded LRU map of its CreateEvent). Its trades still arrive on the curve stream (subscribed to the
//   whole program); the indexer decodes one only when it is a buy or an episode is open (peekIsBuy), never an RPC call.
//
// What a pass does is the indexer's (lib/indexer.mjs #rejudgePass): counted in shadow; with "on" a provisional coin is
// confirmed, a dropped one goes through the gate's own admission (hourly cap, per-minute rule, hold) and is promoted.
// Pure apart from the clock it is given; no sqlite, no network.
import { TrendGate } from "./trend-gate.mjs";

export const REJUDGE_DEFAULTS = Object.freeze({ mints: 50_000, episodes: 2_000, maxTrades: 500, idleS: 120, maxKept: 10_000 });
/** Examples kept for health, ages kept for the percentiles. */
export const EXAMPLES = 20, AGES = 500;
/** How long a dropped launch whose pass was capped waits before it may pass again (s). */
export const RETRY_S = 3600;
/** First buys kept per wallet in this gate's own spray memory (past sprayCoins the wallet is spray whatever the rest). */
export const SPRAY_KEEP = 64;

export class TrendRejudge {
  /**
   * `cfg`: the trending gate's thresholds (lib/config.mjs trendGate.cfg, GATE_DEFAULTS for the rest); `onPass(cand, why,
   * launch)`: an episode passed (`launch`: `{ create, slot, flow }` remembered for path "dropped", else null; `cand.path`);
   * `liveSpray`: the live gate's spray memory (its `firstBuys`), read and never written: this gate keeps its own (`spray`,
   * one first buy per wallet and coin over every episode), so the live gate's judgement of young launches is untouched;
   * `now()`: ms.
   */
  constructor({ mode = "shadow", cfg = {}, mints = REJUDGE_DEFAULTS.mints, episodes = REJUDGE_DEFAULTS.episodes, maxTrades = REJUDGE_DEFAULTS.maxTrades, idleS = REJUDGE_DEFAULTS.idleS, maxKept = REJUDGE_DEFAULTS.maxKept, onPass = () => {}, liveSpray = null, now = Date.now } = {}) {
    this.mode = mode === "on" ? "on" : "shadow";
    this.cap = Math.max(1, mints); this.idleS = Math.max(1, idleS); this.onPass = onPass; this.now = now;
    // trades kept for a promotion's replay: at most maxTrades an episode, maxKept over every open episode (a decoded trade
    // is ~4 KB); past either an episode still counts every trade, its later trades are not kept (keptCut: the promotion
    // takes its reserves from the last trade seen, the chart's gap fill reads the rest back)
    this.maxTrades = Math.max(1, maxTrades); this.maxKept = Math.max(0, maxKept); this.kept = 0;
    this.gate = new TrendGate({ cfg: { ...cfg, earlyAfterS: 0, maxWatched: Math.max(1, episodes) }, onPass: (c, why) => this.#passed(c, why), now });
    this.liveSpray = liveSpray instanceof Map ? liveSpray : null;
    this.spray = new Map(); // wallet -> [{ t, m }] first buys in episodes, oldest first, one per coin
    this.gate.sprayHook = (u, t, m) => this.#spray(u, t, m);
    this.launches = new Map(); // mint -> { create, slot, flow }, least recently used first
    this.passed = new Map(); // mint -> until (s): no new episode before (Infinity: while remembered here)
    this.c = { would: 0, let: 0, capped: 0, confirmed: 0, top: 0, byPath: { provisional: 0, dropped: 0 }, episodes: 0, overlapped: 0, ended: 0, dropped: 0, decoded: 0, keptFull: 0, tradesFull: 0, longestSliceMs: 0, slicesOver50: 0, slices: 0, callLongestMs: 0 };
    this.held = { held: 0, released: 0, expired: 0 }; // its passes in the gate's hold ("on"), apart from the live gate's
    this.ages = []; this.examples = [];
  }

  /**
   * A launch the gate stopped watching without promoting it: remembered (newest last; the oldest past the cap is
   * forgotten). `flow`: its launcher's `{ bought, sold, complete }` base amounts over the launch's first DEAD_SOLD_S as the
   * gate saw them (complete: the whole span seen), or null.
   */
  remember(create, slot = null, flow = null) {
    const mint = create?.mint;
    if (typeof mint !== "string") return;
    // a copy with flat strings: the decoded event's base58 strings are built a character at a time (cons strings, ~5 KB
    // an event as decoded; measured 255 MB for 50 000 against 42 MB copied)
    let flat;
    try { flat = JSON.parse(JSON.stringify(create)); } catch { return; }
    if (this.launches.has(mint)) this.launches.delete(mint);
    this.launches.set(flat.mint, { create: flat, slot: slot ?? null, flow: flow ? { bought: Number(flow.bought) || 0, sold: Number(flow.sold) || 0, complete: !!flow.complete } : null });
    while (this.launches.size > this.cap) { const k = this.launches.keys().next().value; this.launches.delete(k); this.passed.delete(k); this.c.dropped++; }
  }
  /** Whether `mint` is a remembered launch (path "dropped"). */
  knows(mint) { return this.launches.has(mint); }
  /** Whether a trade of `mint` is wanted (path "dropped"): remembered, and not passed (or its capped wait is over). */
  wants(mint, nowS = Math.floor(this.now() / 1000)) {
    if (!this.launches.has(mint)) return false;
    const until = this.passed.get(mint);
    return until == null || nowS >= until;
  }
  /** Whether `mint` has an episode open (its sells are decoded too). */
  open(mint) { return this.gate.watched.has(mint); }

  /**
   * A curve TradeEvent (decoded) of a remembered launch or of a provisional coin (`o.provisional`, with `creator`,
   * `symbol`, `name`, `createdAt` from the model). Opens an episode on a buy; ends a stale one first. Episodes overlap: one
   * that reaches its window's end without a pass hands the trades of its second half to the next, which opens at the
   * first buy among them (a burst across the boundary is judged whole). Returns whether it was counted in an episode.
   */
  trade(e, sig, slot, idx, o = {}) {
    const mint = e?.mint;
    if (typeof mint !== "string") return false;
    const t = Number(e.timestamp) || Math.floor(this.now() / 1000);
    const until = this.passed.get(mint);
    if (until != null) { if (t < until) return false; this.passed.delete(mint); }
    let c = this.gate.watched.get(mint), carry = null;
    if (c && t - c.lastT > this.idleS) { this.#end(mint, c); c = null; }
    else if (c && t - c.t > this.gate.cfg.windowS) {
      const from = c.t + Math.floor(this.gate.cfg.windowS / 2);
      if (!c.early) { carry = c.trades.filter((x) => (Number(x.e.timestamp) || 0) >= from); if (!carry.length) carry = null; }
      this.#end(mint, c); c = null;
    }
    if (c) { this.#feed(c, e, sig, slot, idx, t); return true; }
    const list = carry ? [...carry, { e, sig, slot, idx }] : null;
    let i = 0;
    if (list) { while (i < list.length && !list[i].e.isBuy) i++; if (i >= list.length) return false; }
    else if (!e.isBuy) return false;
    const provisional = !!o.provisional;
    let L = null;
    if (!provisional) {
      L = this.launches.get(mint);
      if (!L) return false;
      this.launches.delete(mint); this.launches.set(mint, L); // used: newest
    }
    const src = L?.create ?? o, t0 = list ? Number(list[i].e.timestamp) || t : t;
    this.gate.create({ mint, creator: src.creator ?? null, symbol: src.symbol ?? null, name: src.name ?? null, timestamp: t0 }, null);
    c = this.gate.watched.get(mint);
    if (!c) return false;
    c.path = provisional ? "provisional" : "dropped";
    c.launchT = provisional ? (Number.isFinite(o.createdAt) ? o.createdAt : null) : (Number(L.create.timestamp) || null);
    if (provisional) c.early = true; // its trades are stored already: none kept here
    this.c.episodes++;
    if (!list) { this.#feed(c, e, sig, slot, idx, t); return true; }
    this.c.overlapped++;
    for (; i < list.length && !c.done; i++) { const x = list[i]; this.#feed(c, x.e, x.sig, x.slot, x.idx, Number(x.e.timestamp) || t); }
    return true;
  }
  /** One trade into an open episode, with the kept-trades budgets (an episode's maxTrades, maxKept over all). */
  #feed(c, e, sig, slot, idx, t) {
    c.lastT = t;
    if (!c.early && c.trades.length >= this.maxTrades) { c.early = true; c.keptCut = true; this.c.tradesFull++; }
    const before = c.trades.length;
    this.gate.trade(e, sig, slot, idx);
    if (c.done) this.kept = Math.max(0, this.kept - before); // handed over with the pass
    else if (c.trades.length > before) {
      this.kept += c.trades.length - before;
      if (this.kept >= this.maxKept && !c.early) { c.early = true; c.keptCut = true; this.c.keptFull++; }
    }
  }
  #end(mint, c) { this.gate.watched.delete(mint); this.kept = Math.max(0, this.kept - c.trades.length); this.c.ended++; }

  /**
   * The spray rule for an episode's first buy by `user` of `mint` at `t`: first buys of other coins in the sprayS before,
   * the live gate's (read) and this gate's own together. This gate records one first buy per wallet and coin, so a coin
   * judged again in a later episode is not a new coin.
   */
  #spray(user, t, mint) {
    const from = t - this.gate.cfg.sprayS, need = this.gate.cfg.sprayCoins;
    let n = 0;
    const live = this.liveSpray?.get(user);
    if (live) for (let i = live.length - 1; i >= 0 && live[i] >= from; i--) n++;
    let a = this.spray.get(user);
    if (!a) this.spray.set(user, a = []);
    while (a.length && a[0].t < from) a.shift();
    let mine = false;
    for (const x of a) { if (x.m === mint) mine = true; else n++; }
    if (!mine) { a.push({ t, m: mint }); if (a.length > SPRAY_KEEP) a.shift(); }
    return n >= need;
  }

  #passed(c, why) {
    this.passed.set(c.mint, Infinity);
    while (this.passed.size > this.cap) this.passed.delete(this.passed.keys().next().value);
    why.rejudge = true; why.path = c.path;
    const launch = c.path === "dropped" ? this.launches.get(c.mint) ?? null : null;
    this.onPass(c, why, launch);
  }

  /**
   * The indexer's record of a pass (shadow and on): `{ mint, name, symbol, ageS, buyers, inflowSol, mcapUsd, path, top }`
   * (`top`: whether it would also have made Trending's list, approximately; null: not known).
   */
  entered(x) {
    this.c.would++;
    if (x.path in this.c.byPath) this.c.byPath[x.path]++;
    if (x.top === true) this.c.top++;
    if (Number.isFinite(x.ageS)) { this.ages.push(x.ageS); if (this.ages.length > AGES) this.ages.shift(); }
    this.examples.push({ mint: x.mint, name: x.name ?? null, symbol: x.symbol ?? null, ageS: x.ageS ?? null, buyers: x.buyers, inflowSol: x.inflowSol, mcapUsd: x.mcapUsd ?? null, path: x.path, top: x.top ?? null, at: x.at ?? null });
    if (this.examples.length > EXAMPLES) this.examples.shift();
  }
  /** "on": a dropped launch's pass was capped (the hour was full): it may pass again after RETRY_S. */
  cappedLater(mint, nowS = Math.floor(this.now() / 1000)) { this.c.capped++; if (this.passed.has(mint)) this.passed.set(mint, nowS + RETRY_S); }
  /** The rejudge's own work in one live-stream call (ms): the longest, and how many went over 50 ms. */
  slice(ms) { this.c.slices++; if (ms > this.c.longestSliceMs) this.c.longestSliceMs = ms; if (ms > 50) this.c.slicesOver50++; }
  /** One whole live-stream call (ms; the live gate's own work included): the longest, for comparison. */
  call(ms) { if (ms > this.c.callLongestMs) this.c.callLongestMs = ms; }

  /** Ends the episodes idle (or long past their window) and trims this gate's own spray memory. Every minute. */
  sweep(nowS = Math.floor(this.now() / 1000)) {
    const w = this.gate.cfg.windowS;
    let kept = 0;
    // one past its window but not idle stays to the next trade, which hands its second half on (overlap)
    for (const [m, c] of this.gate.watched) { if (nowS - c.lastT > this.idleS || nowS - c.t > w + this.idleS) { this.gate.watched.delete(m); this.c.ended++; } else kept += c.trades.length; }
    this.kept = kept; // exact again (an episode the gate pushed out past its cap was not subtracted)
    const from = nowS - this.gate.cfg.sprayS;
    for (const [u, a] of this.spray) { while (a.length && a[0].t < from) a.shift(); if (!a.length) this.spray.delete(u); }
  }

  snapshot() {
    const a = [...this.ages].sort((x, y) => x - y), q = (p) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null);
    const { slices, callLongestMs, ...c } = this.c;
    return {
      mode: this.mode, ...c, longestSliceMs: Math.round(c.longestSliceMs * 100) / 100, slices, callLongestMs: Math.round(callLongestMs * 100) / 100, sprayWallets: this.spray.size,
      ageAtEntry: { p50: q(0.5), p90: q(0.9), n: a.length }, mapSize: this.launches.size, mapCap: this.cap, episodesOpen: this.gate.watched.size, tradesKept: this.kept, tradesKeptMax: this.maxKept,
      hold: { ...this.held }, episodesPushedOut: this.gate.stats.dropped, episodesFull: this.gate.stats.full,
      topNote: "top: counted buyers in the episode (10 min) >= the fewest buyers (over 5 min) of the default Trending list built in the last 5 minutes, or that list was not full; null when none was; an approximation",
      examples: [...this.examples].reverse(),
    };
  }
}

