// Older coins beside a new launch (OG_WOKE=off|shadow|on, needs GROUP_ROWS; local/og-gigi-review-2026-12-18.md): an older
// coin whose ticker or name is the new coin's ticker or name, on the same pair, known for at least a day before the launch,
// is put on the new coin's New card as soon as it has a counted trade ($1+) after the launch, or in the 30 min before it,
// whatever its volume. The $5K bar of the other paths (lib/group-rows.mjs TRADING_VOL, lib/older-names.mjs ALSO_VOL) does
// not apply: a dormant coin that wakes with its copy starts at $0 of volume (GiGi, Dec 18 2026: the older "The SpaceX Bear",
// ticker GiGi, woke 6 s after the copy at $3.2K and could join the card only at $8.3K).
// Two states, facts only: "woke" (under ASLEEP_USD of volume in the 24 h before the launch; its first trade within
// WOKE_LATE_S of it) and "trading" (it was trading already). The page says "Older · woke now" / "Older · trading".
//
// Matching is cross-field: the folded (same-ticker.mjs fold) ticker and name of each coin, linked when any of the copy's
// equals any of the older coin's: tt (ticker = ticker), nn (name = name), nt (the copy's name = the older coin's ticker),
// tn (the copy's ticker = the older coin's name). A ticker match needs TICK_MIN characters; a match through a name needs
// NAME_MIN and a key that at most `common` coins carry (a fixed-size count sketch over every coin held, built once in
// steps at start: it may count high, never low). "Similar, not identical" (digits for letters, a plural s, one extra
// letter in the older coin) is never linked: counted and kept as examples in health (refusedWhy.near, near.examples).
// A ticker match on a ticker of more than OG_WOKE_TICK_WORD coins (300) also needs the names to share a word
// (sharesNameWord): refused otherwise (refusedWhy.word, word.examples). This only decides whether two coins are linked.
//
// Memory only, O(1) a call: `launched` (every launch, lib/indexer.mjs onCreate) registers the copy under its keys for
// COPY_TTL_S; `trade` (every stored live trade, lib/new-coins.mjs record, before its own early returns) keeps the coins
// traded in the last RECENT_S by key and makes candidates. No request, no DB read on those paths. The card is built by
// lib/group-rows.mjs (forCard / placed): the most bought since the launch with SECOND_USD of buys or SECOND_WALLETS buyers
// takes the second row when no same-name coin with $5K holds it, up to PER_CARD in all ("Show all"). on: a candidate of a
// listed copy builds the list at once without the holder and spread waits (NewCoins.wake fast, the 2 s path, while the page
// is read). shadow: computed, counted and logged, the build asked for with its waits; /api/new unchanged. The copies and the
// coins trading now are taken back from the model after a restart (the start pass, #seed).
// Each link is written to og_woke_links (created only when the switch is not off; 30 days kept), in batches.
import { performance } from "node:perf_hooks";
import { fold, pairOf } from "./same-ticker.mjs";
import { runSliced } from "./sliced.mjs";

export const DAY_S = 86_400;
/** A launch is a copy for this long (s); copies kept at most; copies held per key (the newest). */
export const COPY_TTL_S = 60 * 60, COPIES_MAX = 6_000, PER_KEY_MAX = 64;
/** A coin traded (counted) in the last RECENT_S is "trading now" for a launch; coins kept at most. */
export const RECENT_S = 30 * 60, RECENT_MAX = 20_000;
/** Folded keys of coins kept (LRU-ish: oldest first out). */
export const KEYS_MAX = 20_000;
/** A counted trade is this many USD or more; under ASLEEP_USD in the 24 h before the launch is asleep. */
export const COUNTED_USD = 1, ASLEEP_USD = 500;
/** The older coin must be known this long before the launch (s); a woke coin's first trade within WOKE_LATE_S of it, any within AFTER_S. */
export const OLDER_S = DAY_S, WOKE_LATE_S = 15 * 60, AFTER_S = 60 * 60, BEFORE_S = 30 * 60;
/** Rows per card (one second row, the rest under "Show all"); candidates a copy keeps; coins a copy remembers having refused. */
export const PER_CARD = 3, CANDS_MAX = 8, SEEN_MAX = 256;
/** Refused coins remembered over all copies at most (memory bound; over it a refusal is counted, not remembered: seenFull). */
export const SEEN_TOTAL_MAX = 200_000;
/**
 * The second row needs this much evidence since the launch: SECOND_USD of buys or SECOND_WALLETS buying wallets (a single
 * $1 sniper or volume-bot buy is not enough; below it the coin is listed under "Show all" only).
 */
export const SECOND_USD = 25, SECOND_WALLETS = 2;
/** A ticker carried by more than this many coins is linked only as "woke" (a dormant coin waking with the copy), never "trading". */
export const TICK_BUSY_K = 300;
/** Key lengths: a ticker match, a match through a name. */
export const TICK_MIN = 3, NAME_MIN = 4;
/**
 * A match through a name is refused when more coins than this carry the key (OG_WOKE_COMMON). The replay of Dec 10-18 2026
 * (scripts/og-woke-replay.mjs): at 100, 87% of the dormant older coins that woke with a copy and doubled are linked within
 * 5 s (78% at 30), and the name-name links with 31-100 coins of the name read right by hand (40 of 40).
 * A ticker match has no such guard unless OG_WOKE_TICK_COMMON is set (0: none): the wrong links of the hand sample were
 * tickers of 300+ coins (BTC, MAX, WIN), but so were a third of the doubled ones.
 */
export const COMMON_K = 100, TICK_COMMON_K = 0;
/**
 * A ticker match (tt) whose ticker more than this many coins carry also needs a shared name word (OG_WOKE_TICK_WORD; 0: off):
 * the hand sample of Dec 18 2026 had 4 wrong links of 100, two of them initials of a common ticker ("Bitcoin Talk Coin" vs
 * "Big Titty Coin", BTC; "Penguin Quantum Coin" vs "Penisqueefcoin", PQC). See sharesNameWord. WORD_KEEP: examples kept.
 */
export const TICK_WORD_K = 300, WORD_KEEP = 10;
/** Words that say nothing of what a coin is (dropped before the shared-word check). */
export const NAME_STOP = new Set(["coin", "token", "the", "inu", "official", "of", "a", "and"]);
/** CJK scripts write a word without spaces and pack more into a character: there a word of 2 characters is kept, and a trailing 币/幣/コイン/코인 is stripped like "coin". */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const COIN_END = /(?:coin|币|幣|コイン|코인)$/u;
const minLen = (w) => (CJK.test(w) ? 2 : 3);
const unCoin = (w) => { const m = COIN_END.exec(w); if (!m) return w; const s = w.slice(0, -m[0].length); return s.length >= minLen(s) ? s : w; };
const foldName = (s) => (typeof s === "string" ? s.normalize("NFKC").toLowerCase() : "");
/**
 * A name folded for the shared-word check, `{ w: words, j: joined }`: folded (NFKC, lowercase), split on non-letters/digits,
 * stop words and words under 3 letters (2 in CJK) dropped, a trailing "coin" stripped; `j` is the name joined (letters and
 * digits only), a trailing "coin" stripped. Fold once per coin and pass the result to sharesNameWord (hot path).
 */
export function nameFold(name) {
  const f = foldName(name), w = [];
  for (const x of f.split(/[^\p{L}\p{N}]+/u)) {
    if (x.length < 2 || NAME_STOP.has(x)) continue;
    const s = unCoin(x);
    if (s.length >= minLen(s) && !NAME_STOP.has(s) && !w.includes(s)) w.push(s);
  }
  return { w, j: unCoin(f.replace(/[^\p{L}\p{N}]+/gu, "")) };
}
/** A name's words for the shared-word check (nameFold's `w`). */
export const nameWords = (name) => nameFold(name).w;
/** A name folded and joined (letters and digits only), a trailing "coin" stripped (nameFold's `j`). */
export const joinedName = (name) => nameFold(name).j;
/**
 * Whether two coin names (strings or nameFold results) share a word: a word of one inside the other's joined name, either
 * way (GPU Coin ~ GPUCoin, Quantum Cat ~ Post-Quantum Cat), or the same joined name (币安 ~ 币安, AI ~ A.I.).
 */
export function sharesNameWord(a, b) {
  const fa = typeof a === "object" && a !== null ? a : nameFold(a), fb = typeof b === "object" && b !== null ? b : nameFold(b);
  const ja = fa.j, jb = fb.j;
  if (!ja || !jb) return false;
  if (ja === jb) return true;
  for (const w of fa.w) if (jb.includes(w)) return true;
  for (const w of fb.w) if (ja.includes(w)) return true;
  return false;
}
export const MATCHES = ["tt", "nn", "nt", "tn"];
/** Lags kept for the percentiles; near-match examples kept; the log written at most every FLUSH_MS or FLUSH_N rows; rows kept (days). */
export const LAGS_KEEP = 512, NEAR_KEEP = 20, FLUSH_MS = 10_000, FLUSH_N = 50, LOG_KEEP_DAYS = 30;
const SKETCH_BITS = 19, SKETCH_N = 1 << SKETCH_BITS, SKETCH_MASK = SKETCH_N - 1;
const DIGITS = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b" };

export const LINKS_DDL = `CREATE TABLE IF NOT EXISTS og_woke_links (
  copy TEXT NOT NULL, older TEXT NOT NULL, at_ms INTEGER NOT NULL, trade_ms INTEGER NOT NULL, lag_ms INTEGER NOT NULL,
  mcap_usd REAL, trade_mcap_usd REAL, state TEXT NOT NULL, match TEXT NOT NULL, shown TEXT NOT NULL, shown_ms INTEGER, mode TEXT NOT NULL,
  PRIMARY KEY (copy, older)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS og_woke_links_at ON og_woke_links(at_ms);`;

const r2 = (x) => Math.round(x * 100) / 100;
const uniq2 = (a, b) => (a && b && a !== b ? [a, b] : a ? [a] : b ? [b] : []);
/** FNV-1a, 32 bit, with a seed. */
function hash(s, seed) {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** The folded keys of a coin `{ t: ticker, n: name }` ("" for none). */
export const keysOfNames = (symbol, name) => ({ t: fold(symbol), n: fold(name) });
/**
 * The pairings that hold between copy keys `c` and older keys `o`, in MATCHES' order, each `[kind, key]`.
 */
export function pairings(c, o) {
  const out = [];
  if (c.t && c.t === o.t) out.push(["tt", c.t]);
  if (c.n && c.n === o.n) out.push(["nn", c.n]);
  if (c.n && c.n === o.t) out.push(["nt", c.n]);
  if (c.t && c.t === o.n) out.push(["tn", c.t]);
  return out;
}
/**
 * The first pairing allowed (`allowed`: Set of MATCHES) that passes the guards, `{ match, key }`, or `{ why }`:
 * "match" (only pairings switched off), "short" (key too short), "common" (more than `k` coins carry the key),
 * "countPending" (the count is not ready), null when nothing holds. `count(key)`: coins carrying it, or null (not ready);
 * `tk` > 0: a ticker match is held to that count too. `tw` > 0: a ticker match whose key more than `tw` coins carry also
 * needs the two names to share a word (sharesNameWord over `names()`: `[copy name, older name]`, strings or nameFold
 * results), else "word".
 */
const WHY_RANK = { match: 0, countPending: 1, word: 2, common: 3, short: 4 };
export function pickMatch(pairs, { allowed, count, k, tk = 0, tw = 0, names = null }) {
  let why = null;
  const worse = (w) => { if (why === null || WHY_RANK[w] > WHY_RANK[why]) why = w; };
  for (const [kind, key] of pairs) {
    if (!allowed.has(kind)) { worse("match"); continue; }
    if (kind === "tt") {
      if (key.length < TICK_MIN) { worse("short"); continue; }
      if (tk > 0) { const n = count(key); if (n === null) { worse("countPending"); continue; } if (n > tk) { worse("common"); continue; } }
      if (tw > 0) {
        const n = count(key);
        if (n === null) { worse("countPending"); continue; }
        if (n > tw) { const [a, b] = names?.() ?? ["", ""]; if (!sharesNameWord(a, b)) { worse("word"); continue; } }
      }
      return { match: kind, key };
    }
    if (key.length < NAME_MIN) { worse("short"); continue; }
    const n = count(key);
    if (n === null) { worse("countPending"); continue; }
    if (n > k) { worse("common"); continue; }
    return { match: kind, key };
  }
  return { why };
}
/** The skeleton of a folded key for near matches: digits read as letters, a final "s" dropped. */
export function skel(k) {
  let s = /[0134578]/.test(k) ? k.replace(/[0134578]/g, (d) => DIGITS[d]) : k;
  if (s.length > 3 && s.endsWith("s")) s = s.slice(0, -1);
  return s;
}
/** Whether `a` is `b` with one letter more. */
export function oneMore(a, b) {
  if (a.length !== b.length + 1) return false;
  let i = 0;
  while (i < b.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i);
}
/** The near kind between two folded keys (they differ): "skel" (digits / plural), "extra" (one more letter in `older`), or null. */
export function nearKind(copyKey, olderKey, a = null, b = null) {
  if (!copyKey || !olderKey || copyKey === olderKey || copyKey.length < TICK_MIN || olderKey.length < TICK_MIN) return null;
  a ??= skel(copyKey); b ??= skel(olderKey);
  if (a === b) return "skel";
  if (copyKey.length >= NAME_MIN && oneMore(olderKey, copyKey)) return "extra";
  return null;
}
/** The skeleton keys a coin's keys may meet a copy's under (near matches): each key's skeleton and the skeleton less one letter. */
const skels = (k) => ({ t: k.t ? skel(k.t) : "", n: k.n ? skel(k.n) : "" });
export function nearProbes(keys) {
  const out = new Set(), sk = (keys.sk ??= skels(keys));
  for (const k of uniq2(keys.t, keys.n)) {
    if (k.length < TICK_MIN || k.length > 24) continue;
    const s = k === keys.t ? sk.t : sk.n;
    out.add(s);
    for (let i = 0; i < s.length; i++) out.add(s.slice(0, i) + s.slice(i + 1));
  }
  return [...out];
}
const p50 = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[(s.length - 1) >> 1]; };

export class OgWoke {
  /**
   * `model`: the index (coins, mints, activity); `rows`: its CoinRows (firstSeenKnown, capAt, mcapUsdOf); `newCoins`: lib/new-coins.mjs
   * NewCoins (listed, wake); `db`: lib/db.mjs Db (the links log) or null; `mode`: "shadow" | "on"; `match`: the pairings allowed.
   */
  constructor({ model, rows = model?.coinRows, newCoins = null, db = null, mode = "shadow", match = MATCHES, common = COMMON_K, tickCommon = TICK_COMMON_K, tickWord = TICK_WORD_K, now = Date.now, log = console, timers = { setInterval, clearInterval } } = {}) {
    this.model = model; this.rows = rows; this.newCoins = newCoins; this.db = db; this.now = now; this.log = log; this.timers = timers;
    this.mode = mode === "on" ? "on" : "shadow";
    this.allowed = new Set(match.filter((m) => MATCHES.includes(m))); this.k = common; this.tk = tickCommon; this.tw = tickWord;
    this.copies = new Map();  // copy mint → { mint, T (s), atS, pair, keys, cands: Map | null, seen: Set | null, before: Map | null, cardAt }
    this.byKey = new Map();   // folded key → [copy], newest last
    this.bySkel = new Map();  // skeleton of a copy key → [copy] (near matches, counted only)
    this.recent = new Map();  // mint → { t (s), keys }: counted trades of the last RECENT_S, oldest touched first
    this.recentBy = new Map(); // folded key → Set of mints in `recent`
    this.keys = new Map();    // mint → { t, n }
    this.sketch = null; this.sketchReady = false;
    this.lags = []; this.pending = []; this.flushAt = 0; this.timer = null; this.stopped = false; this.ins = null; this.tickSeen = new Set();
    // lagsFast: the lag less the placing build's holder and spread waits (what on mode, which skips them, would give: shadow's
    // estimate); lagsServed: from the trade (or the card) to the first page read of the list that held the row
    this.lagsFast = []; this.lagsServed = []; this.byBody = new WeakMap(); this.placedNow = []; this.seenTotal = 0;
    this.stats = {
      candidates: 0, linked: 0, shown: 0, wakes: 0, wakesAgain: 0, byMatch: { tt: 0, nn: 0, nt: 0, tn: 0 }, byState: { woke: 0, trading: 0 },
      refusedWhy: { pair: 0, age: 0, ageUnknown: 0, ageBound: 0, notDormant: 0, late: 0, cap: 0, common: 0, short: 0, match: 0, countPending: 0, near: 0, seenFull: 0, busyTrading: 0, word: 0 },
      perCardMax: 0, ttOver300: 0, admitted: 0, budgetUsed: 0, tickLinksChanged: 0, hookMaxMs: 0, hookOver1: 0, hooks: 0, logged: 0, logErrors: 0, errors: 0, lastError: null, sketchMs: null,
      ageChecks: 0, seeded: { copies: 0, recent: 0 }, weakSecond: 0, tickKept: 0,
    };
    this.nearEx = []; this.wordEx = [];
  }

  /** Starts the key count (in steps) and the log's table and timer. */
  start() {
    if (this.db?.db) {
      try {
        this.db.db.exec(LINKS_DDL);
        const D = this.db.db;
        this.ins = D.prepare(`INSERT INTO og_woke_links (copy, older, at_ms, trade_ms, lag_ms, mcap_usd, trade_mcap_usd, state, match, shown, shown_ms, mode)
          VALUES (@copy, @older, @at_ms, @trade_ms, @lag_ms, @mcap_usd, @trade_mcap_usd, @state, @match, @shown, @shown_ms, @mode)
          ON CONFLICT(copy, older) DO UPDATE SET shown = excluded.shown, shown_ms = COALESCE(og_woke_links.shown_ms, excluded.shown_ms) WHERE excluded.shown = 'second'`);
        this.trimQ = D.prepare("DELETE FROM og_woke_links WHERE at_ms < ?");
        this.#trim();
        this.timer = this.timers.setInterval(() => { this.flush(); if (this.now() - this.trimAt > 6 * 3_600_000) this.#trim(); }, FLUSH_MS);
        this.timer?.unref?.();
      } catch (e) { this.#fail(e); }
    }
    const t0 = performance.now();
    return runSliced(this.sketchGen()).then((r) => { this.stats.sketchMs = r2(r.cpuMs ?? performance.now() - t0); }).catch((e) => this.#fail(e));
  }
  stop() { this.stopped = true; if (this.timer) this.timers.clearInterval(this.timer); this.timer = null; this.flush(); }
  #trim() { this.trimAt = this.now(); try { this.trimQ?.run(this.now() - LOG_KEEP_DAYS * DAY_S * 1000); } catch (e) { this.#fail(e); } }
  /**
   * After a restart: the launches of the last COPY_TTL_S are copies again (T = their launch time) and the coins traded in the
   * last RECENT_S are "trading now", from what the model holds (no read, no request), so a card does not fall back to the $5K
   * path for the hour after each restart. Called per coin from the sliced sketch pass.
   */
  #seed(m, nowS) {
    const c = this.model.coins?.get?.(m.mint);
    if (!c) return;
    const T = c.createdAt;
    if (Number.isFinite(T) && T > nowS - COPY_TTL_S && T <= nowS + 120 && !this.copies.has(m.mint)) {
      if (this.#register({ mint: m.mint, name: m.name, symbol: m.symbol, quoteMint: c.quoteMint ?? null }, T, T)) this.stats.seeded.copies++;
    }
    const last = this.model.activity?.get?.(m.mint)?.last;
    if (last > nowS - RECENT_S && !this.recent.has(m.mint)) {
      const keys = this.keysOf(m.mint);
      if (keys) { this.#touch(m.mint, keys, Math.min(nowS, Math.floor(last))); this.stats.seeded.recent++; }
    }
  }
  #fail(e) { this.stats.errors++; this.stats.lastError = String(e?.message ?? e).slice(0, 160); }
  fail(e) { this.#fail(e); }

  // ---------------------------------------------------------------- keys and counts
  /** A coin's folded keys from the model's mints, remembered; null when it has neither. */
  keysOf(mint) {
    let k = this.keys.get(mint);
    if (k) return k;
    const m = this.model.mints.get(mint);
    if (!m) return null;
    k = keysOfNames(m.symbol, m.name);
    if (!k.t && !k.n) return null;
    this.keys.set(mint, k);
    if (this.keys.size > KEYS_MAX) this.keys.delete(this.keys.keys().next().value);
    return k;
  }
  /** Counts every coin held by its keys, in steps (two rows of a count sketch, 2 MB). */
  *sketchGen() {
    const S = [new Uint16Array(SKETCH_N), new Uint16Array(SKETCH_N)];
    let n = 0;
    const nowS = Math.floor(this.now() / 1000);
    for (const m of this.model.mints.values()) {
      if ((++n & 1023) === 0) yield "og sketch";
      const k = keysOfNames(m.symbol, m.name);
      for (const key of uniq2(k.t, k.n)) this.#add(S, key);
      if ((k.t || k.n) && !this.stopped) this.#seed(m, nowS);
    }
    this.sketch = S; this.sketchReady = true;
    return n;
  }
  #add(S, key) {
    const a = hash(key, 0) & SKETCH_MASK, b = hash(key, 0x9e3779b9) & SKETCH_MASK;
    if (S[0][a] < 65535) S[0][a]++;
    if (S[1][b] < 65535) S[1][b]++;
  }
  /** Coins carrying `key` (an upper bound), or null while not counted. */
  count(key) {
    if (!this.sketchReady) return null;
    return Math.min(this.sketch[0][hash(key, 0) & SKETCH_MASK], this.sketch[1][hash(key, 0x9e3779b9) & SKETCH_MASK]);
  }
  /**
   * Since when the coin is known to exist (unix s): its launch time, else the earliest of what bounds it (the mint read,
   * AGE_PROBE's createdBefore, its first stored trade, when remembered); null when nothing does.
   */
  knownBy(mint, c = this.model.coins.get(mint)) {
    if (Number.isFinite(c?.createdAt)) return c.createdAt;
    let v = null;
    // the earliest read of the mint this process made (model.setMint firstOnchainAt; onchainAt is the LAST read: a page view
    // or a search re-reads it and moves it to now, which would make a months-old coin look a minute old)
    const mi = this.model.mints.get(mint), on = mi?.firstOnchainAt ?? mi?.onchainAt;
    if (on > 0) v = on;
    let f = null;
    try { f = this.rows?.firstSeenKnown?.(mint) ?? null; } catch { f = null; }
    if (f > 0 && (v === null || f < v)) v = f;
    const b = c?.createdBefore;
    if (b > 0 && (v === null || b < v)) v = b;
    return v;
  }

  // ---------------------------------------------------------------- the two hooks
  #time(t0) {
    const ms = performance.now() - t0;
    this.stats.hooks++;
    if (ms > this.stats.hookMaxMs) this.stats.hookMaxMs = r2(ms);
    if (ms >= 1) this.stats.hookOver1++;
  }
  /** Every launch (CreateEvent `{ mint, name, symbol, quoteMint, timestamp }`): a copy for COPY_TTL_S; the coins trading now are looked at. */
  launched(e) {
    if (this.stopped || !e?.mint) return;
    const t0 = performance.now();
    try {
      const nowS = Math.floor(this.now() / 1000);
      let T = Number(e.timestamp);
      if (!Number.isFinite(T) || T <= 0 || T > nowS + 120 || T < nowS - 3_600) T = nowS;
      this.#expire(nowS);
      if (this.copies.has(e.mint)) return;
      const copy = this.#register(e, T, nowS);
      if (!copy) return;
      if (this.sketchReady) for (const k of uniq2(copy.keys.t, copy.keys.n)) this.#add(this.sketch, k);
      // already trading: a counted trade in the last RECENT_S
      for (const k of uniq2(copy.keys.t, copy.keys.n)) {
        const s = this.recentBy.get(k);
        if (!s) continue;
        let i = 0;
        for (const mint of s) { if (++i > PER_KEY_MAX) break; if (nowS - (this.recent.get(mint)?.t ?? 0) <= RECENT_S) this.#consider(copy, mint, null, nowS); }
      }
    } catch (x) { this.#fail(x); } finally { this.#time(t0); }
  }
  /** Registers launch `e` as a copy launched at `T`, its hour counted from `atS`; the copy, or null when it has no keys. */
  #register(e, T, atS) {
    const keys = keysOfNames(e.symbol, e.name);
    if (!keys.t && !keys.n) return null;
    const copy = { mint: e.mint, T, atS, pair: pairOf({ quoteMint: e.quoteMint ?? null }), keys, name: typeof e.name === "string" ? e.name : "", cands: null, seen: null, before: null, cardAt: null };
    this.copies.set(e.mint, copy);
    for (const k of uniq2(keys.t, keys.n)) this.#push(this.byKey, k, copy);
    keys.sk = skels(keys);
    for (const k of new Set([keys.t, keys.n].filter((x) => x.length >= TICK_MIN).map((x) => (x === keys.t ? keys.sk.t : keys.sk.n)))) this.#push(this.bySkel, k, copy);
    this.keys.set(e.mint, keys);
    if (this.keys.size > KEYS_MAX) this.keys.delete(this.keys.keys().next().value);
    return copy;
  }
  /** Every stored live trade (`{ mint, time, isBuy, valueUsd, priceUsd }`), before anything else of the New list. */
  trade(t) {
    if (this.stopped || !(t?.valueUsd >= COUNTED_USD) || typeof t.mint !== "string") return;
    const t0 = performance.now();
    try {
      const nowS = Math.floor(this.now() / 1000), keys = this.keysOf(t.mint);
      if (!keys) return;
      this.#touch(t.mint, keys, nowS);
      for (const k of uniq2(keys.t, keys.n)) {
        const L = this.byKey.get(k);
        if (L) for (const copy of L) if (nowS - copy.atS <= COPY_TTL_S) this.#consider(copy, t.mint, t, nowS);
      }
      if (this.bySkel.size) this.#near(t, keys, nowS);
    } catch (x) { this.#fail(x); } finally { this.#time(t0); }
  }
  #push(map, k, copy) {
    let L = map.get(k);
    if (!L) map.set(k, L = []);
    L.push(copy);
    if (L.length > PER_KEY_MAX) L.shift();
  }
  #unpush(map, k, copy) {
    const L = map.get(k);
    if (!L) return;
    const i = L.indexOf(copy);
    if (i >= 0) L.splice(i, 1);
    if (!L.length) map.delete(k);
  }
  #expire(nowS) {
    for (const copy of this.copies.values()) {
      if (nowS - copy.atS <= COPY_TTL_S && this.copies.size <= COPIES_MAX) break;
      this.copies.delete(copy.mint);
      if (copy.seen) this.seenTotal = Math.max(0, this.seenTotal - copy.seen.size);
      for (const k of uniq2(copy.keys.t, copy.keys.n)) this.#unpush(this.byKey, k, copy);
      for (const k of new Set([copy.keys.t, copy.keys.n].filter((x) => x.length >= TICK_MIN).map((x) => (x === copy.keys.t ? copy.keys.sk.t : copy.keys.sk.n)))) this.#unpush(this.bySkel, k, copy);
    }
    for (const [mint, r] of this.recent) {
      if (nowS - r.t <= RECENT_S && this.recent.size <= RECENT_MAX) break;
      this.#forget(mint, r);
    }
  }
  #forget(mint, r) {
    this.recent.delete(mint);
    for (const k of uniq2(r.keys.t, r.keys.n)) { const s = this.recentBy.get(k); if (s) { s.delete(mint); if (!s.size) this.recentBy.delete(k); } }
  }
  #touch(mint, keys, nowS) {
    const r = this.recent.get(mint);
    if (r) { this.recent.delete(mint); r.t = nowS; this.recent.set(mint, r); }
    else {
      this.recent.set(mint, { t: nowS, keys });
      for (const k of uniq2(keys.t, keys.n)) { let s = this.recentBy.get(k); if (!s) this.recentBy.set(k, s = new Set()); s.add(mint); }
    }
    const first = this.recent.entries().next().value;
    if (first && (nowS - first[1].t > RECENT_S || this.recent.size > RECENT_MAX)) this.#forget(first[0], first[1]);
  }
  #refuse(copy, mint, why) {
    this.stats.refusedWhy[why]++;
    if (!copy.seen) copy.seen = new Set();
    if (copy.seen.size < SEEN_MAX && this.seenTotal < SEEN_TOTAL_MAX) { copy.seen.add(mint); this.seenTotal++; }
  }
  /** Asks the New list for a build at once (on: skipping its holder and spread waits; shadow: at the nudge cadence, for the lag counts). */
  #wake(copy, again = false) {
    if (!this.newCoins?.listed?.has(copy.mint) || !this.newCoins.wake?.({ fast: this.mode === "on" })) return;
    this.stats.wakes++; if (again) this.stats.wakesAgain++;
  }
  /** Older coin `mint` for `copy`: at the launch (`t` null, it traded in the last RECENT_S) or at its trade `t`. */
  #consider(copy, mint, t, nowS) {
    if (mint === copy.mint) return;
    const had = copy.cands?.get(mint);
    if (had) {
      if (t?.isBuy) { had.buys += t.valueUsd; if (t.user && had.wallets.length < SECOND_WALLETS && !had.wallets.includes(t.user)) had.wallets.push(t.user); }
      // the first ask may have found the page unread or its build failed: a later trade asks again (#nudge: one build every 2 s)
      if (t && had.linkedAt === null) this.#wake(copy, true);
      return;
    }
    if (copy.seen?.has(mint)) return;
    if (copy.seen && (copy.seen.size >= SEEN_MAX || this.seenTotal >= SEEN_TOTAL_MAX)) { this.stats.refusedWhy.seenFull++; return; }
    const ok = this.keysOf(mint);
    if (!ok) return;
    const m = pickMatch(pairings(copy.keys, ok), { allowed: this.allowed, count: (k) => this.count(k), k: this.k, tk: this.tk, tw: this.tw, names: () => [copy.fold ??= nameFold(copy.name), ok.fold ??= nameFold(this.model.mints.get(mint)?.name)] });
    // the count is still being built (after a start): counted, not remembered, so the next trade tries again
    if (m.why === "countPending") { this.stats.refusedWhy.countPending++; return; }
    if (!m.match) {
      if (m.why === "word") { this.wordEx.push({ copy: copy.mint, older: mint, key: ok.t, copyName: copy.name, olderName: this.model.mints.get(mint)?.name ?? "" }); if (this.wordEx.length > WORD_KEEP) this.wordEx.shift(); }
      if (m.why) this.#refuse(copy, mint, m.why);
      return;
    }
    const c = this.model.coins.get(mint);
    if (!c) return;
    if (pairOf(c) !== copy.pair) return this.#refuse(copy, mint, "pair");
    const kb = this.knownBy(mint, c);
    if (kb === null) return this.#refuse(copy, mint, "ageUnknown");
    // a launch seen inside the day: young. Only a bound inside it (launch not seen): its first stored trade is read in the
    // card's build (forCard, one indexed read per coin, remembered), not here; refused there if it is young too
    let ageCheck = false;
    if (kb > copy.T - OLDER_S) { if (Number.isFinite(c.createdAt)) return this.#refuse(copy, mint, "age"); ageCheck = true; }
    const usd = this.model.activity.get(mint)?.usd ?? 0;
    let state, before, tradeS;
    if (t === null) {
      before = usd;
      if (before < ASLEEP_USD) { if (!copy.before) copy.before = new Map(); if (copy.before.size < CANDS_MAX * 4) copy.before.set(mint, before); return; } // waits for its first trade after the launch
      state = "trading"; tradeS = nowS;
    } else {
      tradeS = Math.floor(Number(t.time)) || nowS;
      before = copy.before?.has(mint) ? copy.before.get(mint) : Math.max(0, usd - (tradeS >= copy.T ? t.valueUsd : 0));
      state = before < ASLEEP_USD ? "woke" : "trading";
      if (tradeS < copy.T - BEFORE_S || tradeS > copy.T + AFTER_S || (state === "woke" && tradeS > copy.T + WOKE_LATE_S)) return this.#refuse(copy, mint, "late");
    }
    // a ticker carried by TICK_BUSY_K+ coins (BTC, MAX, WIN): a coin trading anyway is most likely another thing of the ticker
    if (m.match === "tt" && state === "trading") {
      const n = this.count(m.key);
      if (n === null) { this.stats.refusedWhy.countPending++; return; }
      if (n > TICK_BUSY_K) return this.#refuse(copy, mint, "busyTrading");
    }
    if (!copy.cands) copy.cands = new Map();
    if (copy.cands.size >= CANDS_MAX) return this.#refuse(copy, mint, "cap");
    let mcap = null;
    try { mcap = t?.priceUsd > 0 ? this.rows?.capAt?.(c, t.priceUsd) ?? null : null; } catch { mcap = null; }
    const x = { copy: copy.mint, mint, state, match: m.match, key: m.key, before: r2(before), tradeMs: this.now(), tradeS, tradeMcap: mcap === null ? null : r2(mcap), buys: t?.isBuy ? t.valueUsd : 0, wallets: t?.isBuy && t.user ? [t.user] : [], knownBy: kb, created: Number.isFinite(c.createdAt), ageCheck, linkedAt: null, shownAt: null, servedAt: null, capped: false };
    copy.cands.set(mint, x);
    if (!ageCheck) this.#counted(x);
    this.#wake(copy);
  }
  #counted(x) {
    this.stats.candidates++; this.stats.byMatch[x.match]++; this.stats.byState[x.state]++;
    if (x.match === "tt" && (this.count(x.key) ?? 0) > TICK_BUSY_K) this.stats.ttOver300++; // how many a ticker guard at 300 would refuse
  }
  /** Whether candidate `x` has the evidence to take a card's second row (SECOND_USD of buys or SECOND_WALLETS buyers since the launch). */
  strong(x) { return x.buys >= SECOND_USD || x.wallets.length >= SECOND_WALLETS; }
  /** Near matches (never linked): an older coin trading with a key a copy's is close to, on the same pair and old enough. */
  #near(t, keys, nowS) {
    const looked = new Set();
    // the probes of a coin's keys (its skeletons and each with one letter less) are worked out once and kept with its keys
    for (const p of (keys.probes ??= nearProbes(keys))) {
      const L = this.bySkel.get(p);
      if (!L) continue;
      for (const copy of L) {
        if (looked.has(copy) || copy.mint === t.mint || nowS - copy.atS > COPY_TTL_S || copy.cands?.has(t.mint) || copy.seen?.has(t.mint)) continue;
        looked.add(copy);
        if (pairings(copy.keys, keys).length) continue; // an exact match: the rule's
        const cs = (copy.keys.sk ??= skels(copy.keys)), os = (keys.sk ??= skels(keys));
        const kind = nearKind(copy.keys.t, keys.t, cs.t, os.t) ?? nearKind(copy.keys.t, keys.n, cs.t, os.n) ?? nearKind(copy.keys.n, keys.t, cs.n, os.t) ?? nearKind(copy.keys.n, keys.n, cs.n, os.n);
        if (!kind) continue;
        const c = this.model.coins.get(t.mint), kb = c ? this.knownBy(t.mint, c) : null;
        if (!c || pairOf(c) !== copy.pair || kb === null || kb > copy.T - OLDER_S) continue;
        this.#refuse(copy, t.mint, "near");
        this.nearEx.push({ copy: copy.mint, older: t.mint, kind, copyKeys: { t: copy.keys.t, n: copy.keys.n }, olderKeys: { t: keys.t, n: keys.n }, at: nowS });
        if (this.nearEx.length > NEAR_KEEP) this.nearEx.shift();
      }
    }
  }

  // ---------------------------------------------------------------- the card (lib/group-rows.mjs)
  /** The candidates of a card's coins (`mints`, the listed ones), the most bought since the launch first, PER_CARD at most. */
  forCard(mints, now = this.now()) {
    const own = new Set(mints), out = new Map();
    for (const mint of mints) {
      const copy = this.copies.get(mint);
      if (!copy) continue;
      copy.cardAt ??= now;
      if (!copy.cands) continue;
      for (const x of [...copy.cands.values()]) {
        if (own.has(x.mint)) continue;
        if (x.ageCheck && !this.#ageOk(copy, x)) continue;
        const y = out.get(x.mint); if (!y || x.buys > y.buys) out.set(x.mint, x);
      }
    }
    if (!out.size) return [];
    const list = [...out.values()].sort((a, b) => b.buys - a.buys || a.tradeMs - b.tradeMs || (a.mint < b.mint ? -1 : 1));
    if (list.length > this.stats.perCardMax) this.stats.perCardMax = list.length;
    for (const x of list.slice(PER_CARD)) if (!x.capped) { x.capped = true; this.stats.refusedWhy.cap++; }
    return list.slice(0, PER_CARD);
  }
  /**
   * A candidate whose age rests on a bound inside the day (launch not seen): its first stored trade (CoinRows.firstSeenOf, one
   * indexed read per coin, remembered; AGE_PROBE's bound applied) says whether it was there a day before the launch. Refused
   * and forgotten when not.
   */
  #ageOk(copy, x) {
    let f = null;
    this.stats.ageChecks++;
    try { f = this.rows?.firstSeenOf?.(x.mint) ?? null; } catch { f = null; }
    if (f > 0 && f <= copy.T - OLDER_S) { x.ageCheck = false; x.knownBy = Math.min(x.knownBy, f); this.#counted(x); return true; }
    copy.cands.delete(x.mint);
    this.#refuse(copy, x.mint, "ageBound");
    return false;
  }
  /**
   * A candidate placed on its card by a build at `now` (`second`: as the second row; `mcapUsd`: its market cap then;
   * `waitedMs`: the holder and spread waits of that build): counted and logged once.
   */
  placed(x, { second = false, mcapUsd = null, now = this.now(), waitedMs = 0 } = {}) {
    const copy = this.copies.get(x.copy);
    if (x.linkedAt === null) {
      x.linkedAt = now; this.stats.linked++;
      const lag = Math.max(0, now - Math.max(x.tradeMs, copy?.cardAt ?? x.tradeMs));
      this.lags.push(lag); if (this.lags.length > LAGS_KEEP) this.lags.shift();
      this.lagsFast.push(Math.max(0, lag - (waitedMs > 0 ? waitedMs : 0))); if (this.lagsFast.length > LAGS_KEEP) this.lagsFast.shift();
      if (this.placedNow.length < 4 * PER_CARD * 64) this.placedNow.push(x);
      this.#log({ copy: x.copy, older: x.mint, at_ms: now, trade_ms: x.tradeMs, lag_ms: lag, mcap_usd: mcapUsd === null ? null : r2(mcapUsd), trade_mcap_usd: x.tradeMcap, state: x.state, match: x.match, shown: second ? "second" : "all", shown_ms: second ? now : null, mode: this.mode });
    }
    if (second && x.shownAt === null) {
      x.shownAt = now; this.stats.shown++;
      if (x.linkedAt !== now) this.#log({ copy: x.copy, older: x.mint, at_ms: x.linkedAt, trade_ms: x.tradeMs, lag_ms: 0, mcap_usd: null, trade_mcap_usd: null, state: x.state, match: x.match, shown: "second", shown_ms: now, mode: this.mode });
    }
  }
  /** The list build `body` holds the candidates placed since the last call (lib/group-rows.mjs add): its first page read is timed. */
  bind(body) {
    if (!this.placedNow.length || !body || typeof body !== "object") { this.placedNow = []; return; }
    this.byBody.set(body, this.placedNow); this.placedNow = [];
  }
  /** A page read the list `body` (lib/new-coins.mjs serve, the HTTP route): the lag to it, once per candidate. */
  served(body, now = this.now()) {
    const L = body && typeof body === "object" ? this.byBody.get(body) : null;
    if (!L) return;
    this.byBody.delete(body);
    for (const x of L) {
      if (x.servedAt !== null) continue;
      x.servedAt = now;
      const copy = this.copies.get(x.copy);
      this.lagsServed.push(Math.max(0, now - Math.max(x.tradeMs, copy?.cardAt ?? x.tradeMs))); if (this.lagsServed.length > LAGS_KEEP) this.lagsServed.shift();
    }
  }
  /** What the row says of the older coin: `{ state, match, of, knownSince? }` (knownSince: unix s, when its launch was not seen). */
  oldOf(x) { return { state: x.state, match: x.match, of: x.copy, ...(x.created ? null : { knownSince: x.knownBy }) }; }
  /**
   * Rule D (lib/group-rows.mjs, SAME_TICKER) over candidate `m` (`{ mint, c, d }`, its launch not seen) of card `cardKey`
   * whose first coin came at `first`: D read its age from its first stored trade, so a coin of five weeks woke "this hour".
   * When it is known since a day before `first`, `links(d)` (whether D links with fields `d`) is asked with its real age;
   * a change is counted once per card and coin (tickLinksChanged). on: D reads the real age from here on.
   */
  tickAge(m, first, cardKey, links) {
    const kb = this.knownBy(m.mint, m.c);
    if (kb === null || kb > first - OLDER_S) return;
    const real = { ...m.d, ageH: (first - kb) / 3600 };
    if (links(m.d) !== links(real)) {
      const id = `${cardKey}|${m.mint}`;
      if (!this.tickSeen.has(id)) { this.tickSeen.add(id); this.stats.tickLinksChanged++; if (this.tickSeen.size > 5_000) this.tickSeen.delete(this.tickSeen.values().next().value); }
    }
    if (this.mode === "on") m.d = real;
  }

  // ---------------------------------------------------------------- the log
  #log(row) {
    if (!this.ins) return;
    this.pending.push(row);
    if (this.pending.length >= FLUSH_N) this.flush();
  }
  flush() {
    if (!this.ins || !this.pending.length) return;
    const rows = this.pending; this.pending = [];
    const put = () => { for (const r of rows) this.ins.run(r); };
    try {
      // the shared helper (lib/db.mjs transaction: backfill state, a ROLLBACK after SQLite rolled back itself); inside a
      // transaction already open on the shared connection, the rows join it
      if (this.db.db.isTransaction || typeof this.db.transaction !== "function") put(); else this.db.transaction(put);
      this.stats.logged += rows.length;
    } catch (e) { this.stats.logErrors++; this.#fail(e); }
  }

  /** Health `newView.groups.woke`. */
  snapshot() {
    let cands = 0;
    for (const c of this.copies.values()) cands += c.cands?.size ?? 0;
    const lagMax = this.lags.length ? Math.max(...this.lags) : null;
    return {
      mode: this.mode, match: [...this.allowed], commonK: this.k, tickCommonK: this.tk, tickWordK: this.tw, ...this.stats, byMatch: { ...this.stats.byMatch }, byState: { ...this.stats.byState }, refusedWhy: { ...this.stats.refusedWhy },
      lagMsP50: p50(this.lags), lagMsMax: lagMax, lagN: this.lags.length,
      lagFastMsP50: p50(this.lagsFast), lagFastMsMax: this.lagsFast.length ? Math.max(...this.lagsFast) : null,
      lagServedMsP50: p50(this.lagsServed), lagServedMsMax: this.lagsServed.length ? Math.max(...this.lagsServed) : null, lagServedN: this.lagsServed.length,
      seeded: { ...this.stats.seeded },
      near: { examples: this.nearEx.slice(-NEAR_KEEP) },
      word: { examples: this.wordEx.slice(-WORD_KEEP) },
      sizes: { copies: this.copies.size, byKey: this.byKey.size, bySkel: this.bySkel.size, recent: this.recent.size, recentKeys: this.recentBy.size, keys: this.keys.size, cands, seenTotal: this.seenTotal, pendingLog: this.pending.length, sketchReady: this.sketchReady, sketchBytes: this.sketch ? 2 * SKETCH_N * 2 : 0 },
    };
  }
}
