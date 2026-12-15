// Same-ticker rows on a New card (SAME_TICKER=on, needs GROUP_ROWS; docs/NEW-VIEW-SPEC.md 9.1). A coin with another name but
// the lead's ticker is shown only when rule D links it to the card, and only to fill: a card with a same-name coin that trades
// keeps its second row as before (lib/group-rows.mjs), the same-ticker coins then stand in "Show all" alone. Rule D was picked
// after an 8-day blind-judged backtest (Dec 7-15 2026, 19,675 cards): fill-only it named 91 cards a day, 1.2% of them wrong.
// The ticker alone is noise ("$FUD" had 120 older coins of 27 names): D asks for a shared post, picture or launch wallet, or
// a rare ticker, the same hour and the same pair. A link is a fact about the coins' metadata, never "the same thing".
//
// Everything is read from memory (the model's mints, coins, metadata and lib/activity.mjs' 24 h volume): no request of any kind,
// no DB query. Two reads, both in steps (runSliced, a yield every 128-256 items):
// - `index`: the coins traded in the last 24 h by folded ticker, at most every INDEX_MS;
// - `count`: over every coin held (about 860,000), for the tickers, posts and pictures the list's leads ask for: the oldest
//   coins of each ticker (old24, old24names) and how many coins link each post (postFan) or use each picture (imgFan), at most
//   every COUNT_GAP_MS, a ticker again after TICK_AGAIN_MS, a post or picture after FAN_AGAIN_MS (a post's copies come fast).
// The backtest counted postFan and imgFan over 8 days of coins and old24 over the whole DB; memory holds every coin the DB
// has (model.load) but untracked ones evicted while idle, so its fans are counted over more days: never fewer links than it.
import { runSliced } from "./sliced.mjs";
import { SOL_MINT } from "./jupiter.mjs";

const DAY_S = 86_400;
/** Folded text, the backtest's: NFKC, lower case, letters, marks and digits only (lib/stories.mjs twinPart is the same). */
export const fold = (s) => (typeof s === "string" ? s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "") : "");
const CID = /(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z2-7]{50,})/, POST = /(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i;
/** A picture as the same file wherever it is served: its IPFS CID, else the URL without query or fragment; null for none. */
export const cidOf = (u) => { if (typeof u !== "string" || !u) return null; const m = u.match(CID); return m ? m[1] : u.replace(/[?#].*$/, "") || null; };
/** The X status id a coin's metadata links (its twitter link, else its website), or null. */
export function postIdOf(meta) {
  for (const u of [meta?.twitter, meta?.website]) { const m = typeof u === "string" && u.includes("/status/") ? u.match(POST) : null; if (m) return m[1]; }
  return null;
}
/** What a coin is priced in: its quote mint, "SOL" for SOL or none. */
export const pairOf = (c) => (c?.quoteMint && c.quoteMint !== SOL_MINT ? c.quoteMint : "SOL");

/** The reasons rule D can give, in the order a row lists them. */
export const REASONS = ["post", "picture", "launcher", "rare", "hour", "name"];
/**
 * Rule D over candidate `m` of card `c`, as tested (scratchpad m3 design.json "fable2-D"): the reasons that hold, in REASONS'
 * order; empty when D does not link them. `m`: { tick, pair, post, postFan, img, imgFan, creator, creatorLaunches, ageH,
 * tickIsLeadName, usd }; `c`: { tickLen, old24, old24names }. Each reason is one of D's clauses, so some reason holds exactly
 * when D does: post / picture / launcher are the shared post, picture or wallet with few others sharing it, or with a recent
 * coin and the same pair (or a ticker used 30 times or less before); rare: a ticker used 10 times or less before; hour: launched
 * within an hour of the card on the same pair with few older coins of the ticker; name: the ticker is the card's name, $50K+.
 */
export function matchD(m, c) {
  if (!m?.tick) return [];
  const near = c.tickLen >= 3 && m.ageH <= 72, loose = near && (m.pair || c.old24 <= 30), out = [];
  if (m.post && (m.postFan <= 20 || loose)) out.push("post");
  if (m.img && (m.imgFan <= 5 || loose)) out.push("picture");
  if (m.creator && (m.creatorLaunches <= 10 || loose)) out.push("launcher");
  if (near && m.pair && c.old24 <= 10) out.push("rare");
  if (near && m.pair && m.ageH <= 1 && (c.old24 <= 30 || c.old24names <= 5 || (c.old24 <= 100 && c.old24names <= 10))) out.push("hour");
  if (near && m.tickIsLeadName && m.usd >= 50_000 && m.ageH <= 24 && m.pair && c.old24names <= 5) out.push("name");
  return out;
}

/** D compares old24 with 100 at most and old24names with 10 at most: a ticker keeps its OLD_KEEP oldest launch times and its NAMES_KEEP oldest names (one more says "over"). */
export const OLD_KEEP = 101, NAMES_KEEP = 11;
/** A wallet's launches are counted up to this (D asks for 10 or less). */
export const LAUNCH_CAP = 11;
/** The traded-ticker index at most every INDEX_MS; a count pass at most every COUNT_GAP_MS; a ticker counted again after TICK_AGAIN_MS, a post or picture after FAN_AGAIN_MS; a wallet's launches after LAUNCH_AGAIN_MS (ms). */
export const INDEX_MS = 60_000, COUNT_GAP_MS = 60_000, TICK_AGAIN_MS = 30 * 60_000, FAN_AGAIN_MS = 2 * 60_000, LAUNCH_AGAIN_MS = 10 * 60_000;
/** What no card asked for this long is forgotten (ms); counts kept at most. */
export const KEEP_MS = 60 * 60_000, TICKS_MAX = 3_000, FANS_MAX = 6_000, LAUNCHES_MAX = 3_000;
/** Candidates of one card at most (the most volume first) and rows of "Show all". */
export const POOL_MAX = 200, OPEN_TICK_MAX = 10;
/** The same fault, or another one within this time, is not logged again (ms); every one is counted. */
export const FAIL_LOG_MS = 60_000;

/** Keeps the `k` smallest of `a` (sorted ascending) once it has grown to four times that: a pass holds little per ticker. */
const trim = (a, k) => { a.sort((x, y) => x - y); a.length = Math.min(a.length, k); };
/** Drops the oldest-used entries of `map` (`{ used }`) beyond `max`. */
const cap = (map, max) => { const drop = map.size - max; if (drop <= 0) return; const by = [...map].sort((a, b) => a[1].used - b[1].used); for (let i = 0; i < drop; i++) map.delete(by[i][0]); };

export class SameTicker {
  /** `model`: the index (mints, coins, meta, volumes, creators). */
  constructor({ model, now = Date.now, log = console } = {}) {
    this.model = model; this.now = now; this.log = log;
    this.by = new Map(); this.indexedAt = -Infinity;  // folded ticker → mints traded in 24 h
    this.ticks = new Map();    // folded ticker → { at, used (ms), cas: oldest launch times (unknown: 0), names: oldest first launch of each folded name, n }
    this.fans = new Map();     // "p:<status id>" | "i:<picture>" → { at, used, n }
    this.launches = new Map(); // "<wallet>|<unix s>" → { at, used, n (capped at LAUNCH_CAP) }
    this.want = new Set(); this.countedAt = -Infinity; this.counting = null; this.failed = null; this.failedAt = -Infinity;
    this.stats = { index: 0, ticks: 0, fans: 0, counts: 0, tickCountMs: 0, cards: 0, ready: 0, tickCards: 0, tickRows: 0, opens: 0, errors: 0, lastError: null };
  }
  /** A fault drops the same-ticker part only: counted each time, logged when it is a new one. */
  fail(e, what = "list") {
    const why = String(e?.message ?? e).slice(0, 160), now = this.now();
    this.stats.errors++; this.stats.lastError = why;
    if (why === this.failed || now - this.failedAt < FAIL_LOG_MS) return;
    this.failed = why; this.failedAt = now; this.log.warn?.(`same ticker: ${what}: ${why}`);
  }

  /** The traded coins by folded ticker, when the last index is INDEX_MS old; forgets what nobody asked for. */
  *indexGen() {
    const now = this.now();
    for (const m of [this.ticks, this.fans, this.launches]) for (const [k, v] of m) if (now - v.used > KEEP_MS) m.delete(k);
    if (now - this.indexedAt < INDEX_MS) return;
    const by = new Map();
    let n = 0;
    for (const mint of this.model.volumes().keys()) {
      if ((++n & 127) === 0) yield "tick index";
      const s = fold(this.model.mints.get(mint)?.symbol);
      if (!s) continue;
      const l = by.get(s);
      if (l) l.push(mint); else by.set(s, [mint]);
    }
    this.by = by; this.indexedAt = this.now(); this.stats.index = by.size;
  }
  /** The mints traded in 24 h with folded ticker `s` (as last indexed). */
  tradedOf(s) { return this.by.get(s) ?? []; }

  /**
   * What is counted for a lead with folded ticker `tick`, post id `post` and picture `img` (either null): `{ tick, postFan, imgFan }`,
   * each null while not counted (a stale one serves until it is counted again); what is due is counted with a later list.
   */
  need(tick, post, img) {
    const now = this.now(), t = this.ticks.get(tick), p = post ? this.fans.get(`p:${post}`) : null, i = img ? this.fans.get(`i:${img}`) : null;
    if (!t || now - t.at > TICK_AGAIN_MS) this.want.add(`t:${tick}`);
    if (post && (!p || now - p.at > FAN_AGAIN_MS)) this.want.add(`p:${post}`);
    if (img && (!i || now - i.at > FAN_AGAIN_MS)) this.want.add(`i:${img}`);
    for (const x of [t, p, i]) if (x) x.used = now;
    return { tick: t ?? null, postFan: post ? p?.n ?? null : 0, imgFan: img ? i?.n ?? null : 0 };
  }
  /** `{ old24, old24names }` of a counted ticker: its coins launched before `cut` (unix s; an unknown launch counts as old), and their names; OLD_KEEP / NAMES_KEEP mean "over". */
  oldOf(t, cut) {
    let old24 = 0, old24names = 0;
    for (const x of t.cas) { if (!(x < cut)) break; old24++; }
    for (const x of t.names) { if (!(x < cut)) break; old24names++; }
    return { old24, old24names };
  }
  /** Counts what is wanted, beside everything else; one run at a time. Returns the run, or null. */
  count() {
    const now = this.now();
    if (this.counting || !this.want.size || now - this.countedAt < COUNT_GAP_MS) return this.counting;
    this.countedAt = now;
    const want = this.want; this.want = new Set();
    this.counting = runSliced(this.#countGen(want)).then((r) => { this.stats.counts++; this.stats.tickCountMs = Math.round(r.cpuMs); },
      (e) => this.fail(e, "count")).finally(() => { this.counting = null; });
    return this.counting;
  }
  *#countGen(want) {
    const ticks = new Map(), posts = new Map(), imgs = new Map();
    for (const w of want) { const k = w.slice(2); if (w[0] === "t") ticks.set(k, { cas: [], names: new Map(), n: 0 }); else (w[0] === "p" ? posts : imgs).set(k, 0); }
    const { mints, coins, meta } = this.model;
    let i = 0;
    for (const m of mints.values()) {
      if ((++i & 255) === 0) yield "tick count";
      const t = ticks.size ? ticks.get(fold(m.symbol)) : undefined, c = t ? coins.get(m.mint) : null;
      if (c) {
        // as the backtest did: an unknown launch time is 0, older than any card
        const at = c.createdAt ?? 0, k = fold(m.name), was = t.names.get(k);
        t.n++; t.cas.push(at); if (t.cas.length >= 4 * OLD_KEEP) trim(t.cas, OLD_KEEP);
        if (was === undefined || at < was) t.names.set(k, at);
        // a name dropped here had a first launch at or after the kept ones: it can never be one of the NAMES_KEEP oldest
        if (t.names.size >= 8 * NAMES_KEEP) t.names = new Map([...t.names].sort((a, b) => a[1] - b[1]).slice(0, NAMES_KEEP));
      }
      if (!posts.size && !imgs.size) continue;
      const x = m.uri ? meta.get(m.uri) : null;
      if (!x) continue;
      if (posts.size) { const p = postIdOf(x); if (p !== null && posts.has(p)) posts.set(p, posts.get(p) + 1); }
      if (imgs.size && x.image) { const p = cidOf(x.image); if (p !== null && imgs.has(p)) imgs.set(p, imgs.get(p) + 1); }
    }
    const at = this.now();
    // what lists asked for again while this ran is counted now: not again with the next pass
    for (const w of want) this.want.delete(w);
    for (const [k, t] of ticks) { trim(t.cas, OLD_KEEP); this.ticks.set(k, { at, used: this.ticks.get(k)?.used ?? at, cas: t.cas, names: [...t.names.values()].sort((a, b) => a - b).slice(0, NAMES_KEEP), n: t.n }); }
    for (const [k, n] of posts) this.fans.set(`p:${k}`, { at, used: this.fans.get(`p:${k}`)?.used ?? at, n });
    for (const [k, n] of imgs) this.fans.set(`i:${k}`, { at, used: this.fans.get(`i:${k}`)?.used ?? at, n });
    cap(this.ticks, TICKS_MAX); cap(this.fans, FANS_MAX);
    this.stats.ticks = this.ticks.size; this.stats.fans = this.fans.size;
  }

  /** The coins `wallet` launched (launcher, else curve creator) in the day up to `first` (unix s), up to LAUNCH_CAP: model.creators, in steps. */
  *launchesGen(wallet, first) {
    const k = `${wallet}|${first}`, now = this.now(), was = this.launches.get(k);
    if (was && now - was.at < LAUNCH_AGAIN_MS) { was.used = now; return was.n; }
    let n = 0, i = 0;
    for (const mint of this.model.creators?.get(wallet) ?? []) {
      if ((++i & 127) === 0) yield "tick launches";
      const c = this.model.coins.get(mint);
      if (c && (c.launcher ?? c.creator) === wallet && c.createdAt != null && c.createdAt > first - DAY_S && c.createdAt <= first && ++n >= LAUNCH_CAP) break;
    }
    this.launches.set(k, { at: now, used: now, n }); cap(this.launches, LAUNCHES_MAX);
    return n;
  }

  snapshot() { return { ...this.stats, launches: this.launches.size }; }
}
