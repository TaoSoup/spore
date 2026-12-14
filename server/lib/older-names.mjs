// Older coins of a New card's name (GET /api/new `older`, OG_TAG=on; docs/NEW-VIEW-SPEC.md 8). A name is often launched
// again a day or more later, and the coin people trade is then an older one, not always the first of that name. Every figure
// is read from memory (the model's coins and names, lib/activity.mjs' 24 h volume and last trade) but a stored price of the
// few coins looked at: no request, no chain read. Only the name counts (twinPart): the same ticker alone is noise.
//
// Two reads of the names, both in steps:
// - `index`: the coins traded in the last 24 h by name, at most every INDEX_MS (about 18,000 names);
// - `count`: how many older coins have each listed name at all, over every name known (about 860,000), at most every
//   COUNT_GAP_MS and only for names not counted in the last COUNT_AGAIN_MS, beside the list's build (a name's count comes with a later list).
// Spore does not know every coin on Solana: nothing here may be read as "there is no older one".
import { runSliced } from "./sliced.mjs";
import { twinPart } from "./stories.mjs";
import { imageProxyUrl } from "./meta.mjs";

/** Older: launched this long ago or more, so never a coin the list itself may hold (s). */
export const OLDER_S = 3600;
/** Still trading: a trade in the last LIVE_S and this much volume in 24 h. */
export const LIVE_S = 30 * 60, ALSO_VOL = 5_000;
/** The OG: the most traded of the older ones, with this market cap and 24 h volume, launched OG_GAP_S before the card's coins. */
export const OG_MCAP = 20_000, OG_VOL = 25_000, OG_GAP_S = 3600;
/** A tagged coin keeps its tag down to this part of the two figures: one at $20K must not blink. */
export const OG_KEEP = 0.6;
/** Another coin this near the first's volume (part of it): neither is the OG, both are "older". */
export const CLOSE = 0.5;
/** A change of the OG while the tagged one still qualifies must hold this long (ms). */
export const OG_HOLD_MS = 15 * 60_000;
/** Rows a card names at most. */
export const OLDER_MAX = 2;
const RANK = { og: 0, older: 1, also: 2 };
/** With `keepMints` (GROUP_ROWS) a count also keeps this many of the name's coins at most. */
export const MINTS_MAX = 500;
export const INDEX_MS = 30_000, COUNT_GAP_MS = 60_000, COUNT_AGAIN_MS = 30 * 60_000, COUNT_KEEP_MS = 2 * 3_600_000, FORGET_MS = 30 * 60_000;

export class OlderNames {
  /** `model`: the index; `rows`: its CoinRows (market caps). */
  constructor({ model, rows = model?.coinRows, now = Date.now, log = console } = {}) {
    this.model = model; this.rows = rows; this.now = now; this.log = log;
    this.by = new Map(); this.indexedAt = -Infinity;  // name → mints traded in 24 h
    this.counts = new Map();                          // name → { n, at (ms), before (unix s) }: every coin of the name launched before that time
    this.keepMints = false;                           // lib/group-rows.mjs sets it: the counts keep their coins too (`mints`)
    this.want = new Set(); this.countedAt = -Infinity; this.counting = null;
    this.tags = new Map();                            // name → { og, next: { mint, at } | null (a change that must hold first), near: Set of the mints that were near each other, shown: [mint], seen (ms) }
    this.cards = new Map();                           // card key → { shown: [mint], seen (ms) }: the places its rows have
    this.stats = { names: 0, cards: 0, og: 0, counts: 0, countMs: 0, errors: 0 };
  }

  *#indexGen() {
    const by = new Map();
    let n = 0;
    for (const mint of this.model.volumes().keys()) {
      if ((++n & 127) === 0) yield "older index";
      const k = twinPart(this.model.mints.get(mint)?.name);
      if (!k) continue;
      const l = by.get(k);
      if (l) l.push(mint); else by.set(k, [mint]);
    }
    this.by = by; this.indexedAt = this.now(); this.stats.names = by.size;
  }
  /** Counts the names nobody counted yet, beside everything else; one run at a time. Returns the run, or null. */
  count() {
    const now = this.now();
    if (this.counting || !this.want.size || now - this.countedAt < COUNT_GAP_MS) return this.counting;
    this.countedAt = now;
    const want = this.want; this.want = new Set();
    this.counting = runSliced(this.#countGen(want, Math.floor(now / 1000) - OLDER_S)).then((r) => { this.stats.counts++; this.stats.countMs = Math.round(r.cpuMs); },
      (e) => { this.stats.errors++; this.log.warn?.(`older names: ${e?.message ?? e}`); }).finally(() => { this.counting = null; });
    return this.counting;
  }
  *#countGen(want, before) {
    const n = new Map([...want].map((k) => [k, 0])), mints = this.keepMints ? new Map([...want].map((k) => [k, []])) : null;
    let i = 0;
    for (const m of this.model.mints.values()) {
      if ((++i & 255) === 0) yield "older count";
      if (!m.name) continue;
      const k = twinPart(m.name);
      const c = n.has(k) ? this.model.coins.get(m.mint) : null;
      if (c && c.createdAt != null && c.createdAt < before) { n.set(k, n.get(k) + 1); const l = mints?.get(k); if (l && l.length < MINTS_MAX) l.push(m.mint); }
    }
    const at = this.now();
    for (const [k, v] of n) this.counts.set(k, { n: v, at, before, ...(mints ? { mints: mints.get(k) } : null) });
  }
  /** What is known of name `k` (lib/group-rows.mjs): `traded`, its coins with a trade in 24 h (as last indexed), and `count`, `{ n, before, mints? }` or null while not counted. */
  namesOf(k) { return { traded: this.by.get(k) ?? [], count: this.counts.get(k) ?? null }; }

  /**
   * What each group of the list (its rows) says of older coins: `{ older: [row], olderN, olderLive }` or null. `older`: at most
   * OLDER_MAX rows `{ mint, name, symbol, image, createdAt, firstSeenAt?, mcapUsd, volume24hUsd, tag, quiet? }`
   * (`firstSeenAt`: the first trade stored of a coin whose launch was not seen, its `createdAt` null), `tag` "og" (the most traded
   * one), "older" (two near each other: neither is called the OG; or a quiet one) or "also"; a row once shown stays while its card is listed,
   * `quiet: true` when it no longer trades, unless others that do trade need its place. `olderN`: the other older ones known; absent until counted, and only those with a known launch time. `olderLive`: those
   * of them that still trade. Both only for a card of one name: the page may draw only some of a card's names. `keys`: the cards' keys.
   */
  *groupsGen(groups, snap, ctx, keys = groups.map((g) => g[0].mint)) {
    if (this.now() - this.indexedAt >= INDEX_MS) yield* this.#indexGen();
    const now = this.now(), listed = new Set(groups.flatMap((g) => g.map((r) => r.mint))), out = [];
    for (const [k, s] of this.tags) if (now - s.seen > FORGET_MS) this.tags.delete(k);
    for (const [k, c] of this.counts) if (now - c.at > COUNT_KEEP_MS) this.counts.delete(k);
    for (const [k, s] of this.cards) if (now - s.seen > FORGET_MS) this.cards.delete(k);
    let og = 0, cards = 0;
    for (const [i, g] of groups.entries()) {
      const first = new Map(); // name → when the card's first coin of it launched
      for (const r of g) { const k = twinPart(r.name); if (k && !(first.get(k) <= r.createdAt)) first.set(k, r.createdAt); }
      const all = [];
      let live = 0, count = null;
      for (const [k, at] of first) {
        const x = yield* this.#nameGen(k, at, listed, snap.nowS, ctx, now), c = this.counts.get(k);
        all.push(...x.rows); live += x.live;
        if (first.size === 1) count = c ?? null;
        if (!c || now - c.at > COUNT_AGAIN_MS) this.want.add(k);
      }
      // one post's coins may have several names: the tagged first, whichever the name
      const was = this.cards.get(keys[i])?.shown ?? [], place = (m) => { const j = was.indexOf(m); return j < 0 ? OLDER_MAX : j; };
      if (first.size > 1) all.sort((a, b) => (a.quiet === true) - (b.quiet === true) || RANK[a.tag] - RANK[b.tag] || place(a.mint) - place(b.mint) || b.volume24hUsd - a.volume24hUsd || (a.mint < b.mint ? -1 : 1));
      const rows = all.slice(0, OLDER_MAX), olderLive = Math.max(0, live - rows.filter((r) => !r.quiet).length);
      const olderN = Math.max(olderLive, (count?.n ?? 0) - rows.filter((r) => r.createdAt !== null && r.createdAt < count?.before).length);
      if (rows.length) { cards++; this.cards.set(keys[i], { shown: rows.map((r) => r.mint), seen: now }); }
      if (rows[0]?.tag === "og") og++;
      out.push(rows.length || (count && olderN > 0) ? { older: rows, ...(count ? { olderN, olderLive } : null) } : null);
    }
    this.stats.cards = cards; this.stats.og = og;
    this.count();
    return out;
  }

  /** The rows of one name, the tagged one first; `firstAt`: when the card's first coin of that name launched (unix s). */
  *#nameGen(key, firstAt, listed, nowS, ctx, now) {
    const { model } = this, s = this.tags.get(key), on = new Map(), kept = new Set(s?.shown ?? []);
    for (const mint of new Set([...(this.by.get(key) ?? []), ...kept])) {
      const c = model.coins.get(mint), a = model.activity.get(mint);
      if (!c || listed.has(mint)) continue;
      const live = !!a && a.last >= nowS - LIVE_S && a.usd >= ALSO_VOL;
      if (!live && !kept.has(mint)) continue;
      yield "older coin"; // a stored price is a read
      // a launch that was not seen is not an old one: from its first stored trade, or not at all
      const seen = c.createdAt == null ? this.rows.firstSeenOf(mint) : null, born = c.createdAt ?? seen;
      if (born === null || !(born < nowS - OLDER_S)) continue;
      const cap = this.rows.mcapUsdOf(c, ctx.px), usd = a?.usd ?? 0, k = s?.og === mint ? OG_KEEP : 1;
      on.set(mint, { mint, c, seen, usd, cap: Number.isFinite(cap) ? cap : null, live, can: live && cap >= OG_MCAP * k && usd >= OG_VOL * k && born <= firstAt - OG_GAP_S });
    }
    const by = [...on.values()].sort((a, b) => b.usd - a.usd || (a.mint < b.mint ? -1 : 1));
    const can = by.filter((x) => x.can), near = can.length > 1 && can[1].usd >= CLOSE * can[0].usd, best = can.length && !near ? can[0].mint : null;
    const live = by.filter((x) => x.live).length;
    if (!by.length) return { rows: [], live: 0 };
    const t = s ?? { og: best, next: null, near: new Set(), shown: [], seen: now };
    if (t.og === best) t.next = null;
    else if (!t.og || !on.get(t.og)?.can) {
      // none tagged: at once, but for two that were near each other, which one must have left behind for a while
      if (t.og || !t.near.size) { t.og = best; t.next = null; } else this.#after(t, best, now);
    } else this.#after(t, best, now);
    // while one of them leaves the rest behind, the ones that were near keep saying so
    if (t.og) t.near = new Set(); else if (near) t.near = new Set(can.filter((x) => x.usd >= CLOSE * can[0].usd).map((x) => x.mint)); else if (t.next === null) t.near = new Set();
    t.seen = now; this.tags.set(key, t);
    const tag = (x) => (x.mint === t.og ? "og" : (t.near.has(x.mint) && x.can) || !x.live ? "older" : "also");
    const place = (m) => { const i = t.shown.indexOf(m); return i < 0 ? OLDER_MAX : i; };
    // the tagged first, the still trading before the quiet; two alike keep the places they have
    const rows = by.map((x) => ({ x, tag: tag(x) })).sort((a, b) => b.x.live - a.x.live || RANK[a.tag] - RANK[b.tag] || place(a.x.mint) - place(b.x.mint)).slice(0, OLDER_MAX);
    t.shown = rows.map((r) => r.x.mint);
    return { live, rows: rows.map(({ x, tag }) => {
      const n = model.nameOf(x.mint);
      return { mint: x.mint, name: n.name, symbol: n.symbol, image: imageProxyUrl(model.imageOfMint(x.mint)), createdAt: x.c.createdAt ?? null, ...(x.c.createdAt == null ? { firstSeenAt: x.seen } : null), mcapUsd: x.cap, volume24hUsd: Math.round(x.usd * 100) / 100, tag, ...(x.live ? null : { quiet: true }) };
    }) };
  }
  /** `t`'s tag becomes `mint` (null: none) once that was so for OG_HOLD_MS without a break. */
  #after(t, mint, now) {
    if (t.next === null || t.next.mint !== mint) t.next = { mint, at: now };
    else if (now - t.next.at >= OG_HOLD_MS) { t.og = mint; t.next = null; }
  }

  snapshot() { return { ...this.stats, counted: this.counts.size }; }
}
