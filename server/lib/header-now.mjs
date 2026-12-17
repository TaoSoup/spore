// HEADER_NOW=off|shadow|on (system review Dec 17 2026, slice 2c; needs READ_ALL shadow or on): a launch's header is
// worked out the moment its last needed read lands, for every launch, with no viewer and no list build. The facts are
// stored things only: its coin_file row (lib/read-all.mjs fileOf: name, ticker, description, website, X post id), the
// stored post (lib/xposts.mjs look), the post that one quotes (linkOf, then look), its site's stored page (LORE_SITE on:
// lib/site-meta.mjs siteLoreText), its pair's words (LORE_PAIR on: lib/coinrows.mjs pairFor) and the narrative it is
// filed under. The line is HEADER_ONE's own ladder (lib/coin-lines.mjs loreLine `one`): no second picker.
//
// Triggers: the launch's words were read (READ_ALL onWords), a post was stored (XPosts addStored: the launches that link
// it, and the launches whose post quotes it), a post's link was read (XPosts addLinked), a site was stored (SiteMeta
// addStored). Each computes at once; past CHUNK mints for one event the rest go in setImmediate chunks. Every slice is
// timed (longestSliceMs, slicesOver50).
//
// shadow: computed and measured, nothing changes (the lists compare their own line with this one: agree / differ).
// on: the New and Trending rows take this line when it is a quote and the row has no full model line (Trending never
// takes a "quoted" rung, as today); a changed header tells the New list (headerCame: a build while somebody reads it)
// and marks the coin "ready" in health newView.headerLag; a launch with no words but a plain website asks the site
// reader (inside its own caps). Memory only: an LRU of `max` launches; nothing is fetched or written here.
import { performance } from "node:perf_hooks";
import { loreLine, linkKindOf, ONE_NOTES } from "./coin-lines.mjs";
import { siteUrlOf, siteLoreText } from "./site-meta.mjs";
import { xAccountOf, postOf } from "./narrative.mjs";
import { pcts, linkCodeOf } from "./xposts.mjs";

export const HEADER_NOW_MODES = Object.freeze(["off", "shadow", "on"]);
/** Mints worked out in one slice; the rest of one event's mints continue in setImmediate chunks of this many. */
export const CHUNK = 8;
/** Timings kept per measure (the newest replace the oldest). */
export const RING = 2_000;
/** Examples of rows whose own line differed from this one (shadow and on). */
export const DIFFER_KEEP = 16;
/** The rungs counted (loreLine's, and "none"). */
export const RUNGS = Object.freeze(["post", "quoted", "description", "site", "pair", "narrative", "none"]);
const QUOTE_RUNGS = new Set(["post", "quoted", "description", "site"]);
/** Launch → details / post / header are measured only for launches at most this old when first seen here (ms). */
export const WINDOW_MS = 3_600_000;

/**
 * Runs the one ladder over a few texts once (at boot, before any launch): the first calls compile its patterns and warm
 * the JIT (measured ~50 ms cold, under 1 ms warm), which must not land in a launch's slice.
 */
export function warmHeaderNow() {
  const texts = ["The first dog to walk across Nevada on its own, as told by a ranger in Reno last week", "A cat – the “mayor” of a small town – naps on the city hall desk every day https://example.com/a @mayor $CAT", "東京の駅で毎朝電車を待つ犬の話 told by the station staff every single morning"];
  for (let i = 0; i < 4; i++) for (const t of texts) {
    const name = i % 2 ? "Mayor Cat" : "駅の犬 Dog";
    loreLine({ name, symbol: "CAT", post: `${t} ${i}`, description: `${t} ${i}`, site: { host: "mayorcat.xyz", text: `${t} ${i}` }, pair: { mint: "x", symbol: "DOG", name: "Dog", text: `${t} ${i}`, count: 1 }, filedTitle: "town mayors" }, { one: true });
  }
}

class Ring {
  constructor(n = RING) { this.n = n; this.v = []; this.at = 0; }
  push(x) { if (!Number.isFinite(x)) return; if (this.v.length < this.n) this.v.push(x); else { this.v[this.at] = x; this.at = (this.at + 1) % this.n; } }
}
/** A bounded map of key → Set of mints (the oldest key out first; at most `per` mints a key). */
class Index {
  constructor(max, per = 50) { this.max = max; this.per = per; this.m = new Map(); }
  add(k, mint) {
    if (k == null || typeof mint !== "string") return;
    let s = this.m.get(k);
    if (s) this.m.delete(k); else s = new Set();
    if (s.size < this.per || s.has(mint)) s.add(mint);
    this.m.set(k, s);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value);
  }
  get(k) { return this.m.get(k) ?? null; }
}

export class HeaderNow {
  /**
   * `fileOf(mint)`: READ_ALL's coin_file row; `posts`: lib/xposts.mjs XPosts; `sites`: lib/site-meta.mjs SiteMeta or
   * null, `siteLive`: its rung is shown (LORE_SITE on); `rows`: lib/coinrows.mjs CoinRows (pairFor); `model`: the index
   * (a tracked coin's quote mint and launch time); `filedOf(mint)`: the narrative title it is filed under, or null;
   * `newCoins()`: lib/new-coins.mjs NewCoins or null; `db`: coinFileByPost. `defer`: setImmediate (tests may swap it).
   */
  constructor({ mode = "shadow", max = 20_000, fileOf, posts = null, sites = null, siteLive = false, rows = null, model = null, filedOf = null, newCoins = () => null, db = null, now = Date.now, log = console, defer = setImmediate } = {}) {
    this.mode = mode === "on" ? "on" : "shadow";
    this.max = Math.max(1, max); this.fileOf = fileOf; this.posts = posts; this.sites = sites; this.siteLive = !!siteLive && !!sites;
    this.rows = rows; this.model = model; this.filedOf = filedOf; this.newCoins = newCoins; this.db = db; this.now = now; this.log = log; this.defer = defer;
    this.map = new Map(); // mint -> { line, rung, trimmed, at, seenAt, detailsAt, postAt, lastReadAt, launchAt, headerAt, site }
    this.byPost = new Index(this.max); this.quotedBy = new Index(this.max); this.bySite = new Index(this.max);
    this.c = { computed: 0, changed: 0, noFile: 0, agree: 0, differ: 0, mapNone: 0, nudges: 0, nudgeWould: 0, siteAsked: 0, siteWould: 0, errors: 0, chunks: 0,
      byCause: { words: 0, post: 0, quoted: 0, link: 0, site: 0 } };
    this.byRung = Object.fromEntries(RUNGS.map((k) => [k, 0]));
    this.t = { details: new Ring(), post: new Ring(), header: new Ring(), lastRead: new Ring(), row: new Ring() };
    this.startedAt = now(); // launches seen before this boot are not timed (launch → header)
    this.differs = []; this.longestSliceMs = 0; this.slicesOver50 = 0; this.stopped = false;
  }
  stop() { this.stopped = true; }

  #slice(fn) {
    const t0 = performance.now();
    try { return fn(); } catch (e) { this.c.errors++; this.log.warn?.(`header now: ${String(e?.message ?? e).slice(0, 160)}`); return null; } finally {
      const ms = performance.now() - t0;
      if (ms > this.longestSliceMs) this.longestSliceMs = ms;
      if (ms > 50) this.slicesOver50++;
    }
  }
  /** Works out `mints` (an iterable) for one event: CHUNK now, the rest in later turns of CHUNK each. `at`: when the read landed (ms). */
  #run(mints, cause, at = this.now()) {
    const list = [...new Set(mints)].filter((m) => typeof m === "string");
    if (!list.length || this.stopped) return;
    const step = (i) => {
      if (this.stopped) return;
      this.#slice(() => { for (const m of list.slice(i, i + CHUNK)) this.#touch(m, cause, at); });
      if (i + CHUNK < list.length) { this.c.chunks++; this.defer(() => step(i + CHUNK)); }
    };
    step(0);
  }

  // ---------------------------------------------------------------- triggers
  /** READ_ALL onWords: a launch's words were read. */
  onWords(row) { if (row?.mint) this.#run([row.mint], "words"); }
  /** XPosts addStored: post `id` was stored. Its launches (memory, else one indexed coin_file read), and the launches whose post quotes it. */
  postStored(id) {
    if (typeof id !== "string") return;
    const at = this.now();
    // the look-ups (a coin_file read on a memory miss) are timed as a slice too
    const got = this.#slice(() => {
      const out = [...this.#mintsOfPost(id)];
      const starters = this.quotedBy.get(id);
      if (starters) for (const s of starters) for (const m of this.#mintsOfPost(s)) out.push(m);
      return { out, starters };
    });
    if (got?.out.length) this.#run(got.out, got.starters ? "quoted" : "post", at);
  }
  /** XPosts addLinked: starting post `postId`'s link was read (`kind`, `toId` the quoted post). */
  linked(postId, kind, toId) {
    if (kind !== "post" || typeof toId !== "string") return;
    const at = this.now();
    // the quoted post's words may be stored already: the launches of the starting post take them now (timed as a slice)
    const mints = this.#slice(() => {
      this.quotedBy.add(toId, postId);
      let q = null;
      try { q = this.posts?.look?.(toId) ?? null; } catch { q = null; }
      return q?.state === "ok" ? this.#mintsOfPost(postId) : null;
    });
    if (mints) this.#run(mints, "link", at);
  }
  /** SiteMeta addStored: the page of `url` was stored. */
  siteStored(url, state) {
    const s = this.bySite.get(url);
    if (s && state === "ok") this.#run(s, "site");
  }
  /** A launch worked out by hand (tests, a caller that knows something changed). */
  touch(mint, cause = "words") { this.#run([mint], cause); }
  #mintsOfPost(id) {
    const s = this.byPost.get(id);
    if (s) return s;
    let rows = [];
    try { rows = this.db?.coinFileByPost?.(id) ?? []; } catch { rows = []; }
    for (const r of rows) this.byPost.add(id, r.mint);
    return rows.map((r) => r.mint);
  }

  // ---------------------------------------------------------------- the line
  /** The facts of `mint` (stored things only) for loreLine, or null without a coin_file row. */
  facts(mint) {
    const row = this.fileOf?.(mint) ?? null;
    if (!row) return null;
    const c = this.model?.coins?.get?.(mint) ?? null;
    let name = row.name ?? null, symbol = row.symbol ?? null;
    if ((name == null || symbol == null) && c) { try { const n = this.model.nameOf(mint); name ??= n?.name ?? null; symbol ??= n?.symbol ?? null; } catch { /* the row's */ } }
    // a row whose own read failed (or not read yet) takes a tracked coin's words when the tracked read has them (memory)
    let words = row;
    if (row.state !== "ok" && c) { try { const m = this.model.metaFor(c); if (m && m.ok !== false) words = { ...row, description: m.description ?? null, twitter: m.twitter ?? null, website: m.website ?? null, telegram: m.telegram ?? null }; } catch { /* the row's */ } }
    return this.#factsOf(mint, row, words, c, name, symbol);
  }
  #factsOf(mint, row, words, c, name, symbol) {
    // the post id as the rows work it out (lib/narrative.mjs postOf over the twitter and website links), not the row's column
    let id = null;
    try { id = postOf({ twitter: words.twitter ?? null, website: words.website ?? null }); } catch { id = null; }
    let p = null, post = null, handle = null, quoted = null, quotedHandle = null, postPending = false;
    if (id && this.posts) {
      try { p = this.posts.look(id); } catch { p = null; }
      // not stored yet (or not answered): the post may still give the header
      if (!p || (p.state !== "ok" && p.state !== "none")) postPending = true;
      if (p?.state === "ok" && typeof p.text === "string") {
        post = p.text; handle = p.handle ?? null;
        try {
          const l = this.posts.linkOf?.(id);
          const q = l?.state === "ok" && l.kind === "post" && l.toId && l.toId !== id ? this.posts.look(l.toId) : null;
          if (l?.kind === "post" && l.toId) this.quotedBy.add(l.toId, id);
          if (q?.state === "ok" && typeof q.text === "string") { quoted = q.text; quotedHandle = q.handle ?? null; }
          // its link not read yet, or the post it quotes not stored yet: still pending
          else if ((!l && linkCodeOf(post)) || (l?.kind === "post" && l.toId && l.toId !== id && !(q && q.state === "none"))) postPending = true;
        } catch { quoted = null; }
      }
    }
    let site = null, siteUrl = null, siteHost = null;
    const u = siteUrlOf(words.website);
    if (u?.kind === "site") {
      siteUrl = u.url; siteHost = u.host;
      if (this.siteLive) { try { site = siteLoreText(this.sites.look(u.url), { name, symbol }); } catch { site = null; } }
    }
    let pair = null;
    // read only: no write to the rows' pair memo, no post touch (shadow stays display-neutral)
    if (c?.quoteMint && this.rows?.pairFor) { try { pair = this.rows.pairFor(c, { memo: false }); } catch { pair = null; } }
    let filedTitle = null;
    try { const t = this.filedOf?.(mint); filedTitle = typeof t === "string" && t ? t : null; } catch { filedTitle = null; }
    let kind = null;
    try { kind = linkKindOf({ meta: words, post: id ? { handle: p?.handle ?? null } : null, account: xAccountOf(words.twitter)?.handle ?? null }); } catch { kind = null; }
    const launchAt = Number.isFinite(row.created_at) && row.created_at > 0 ? row.created_at * 1000 : Number.isFinite(c?.createdAt) ? c.createdAt * 1000 : Number.isFinite(row.seen_at) ? row.seen_at : null;
    return {
      f: { name, symbol, post, handle, quoted, quotedHandle, description: words.description ?? null, site, pair, filedTitle, linkKind: kind?.kind ?? null },
      id, postPending, siteUrl, siteHost, launchAt, seenAt: row.seen_at ?? null, detailsAt: row.state === "ok" && Number.isFinite(row.details_at) ? row.details_at : null,
      postAt: p?.state === "ok" && Number.isFinite(p.fetchedAt) ? p.fetchedAt * 1000 : null, createdAtS: Number.isFinite(c?.createdAt) ? c.createdAt : Number.isFinite(row.created_at) ? row.created_at : null,
    };
  }
  #touch(mint, cause, at) {
    const x = this.facts(mint);
    if (!x) { this.c.noFile++; return; }
    if (cause in this.c.byCause) this.c.byCause[cause]++;
    if (x.id) this.byPost.add(x.id, mint);
    if (x.siteUrl) this.bySite.add(x.siteUrl, mint);
    const got = loreLine(x.f, { one: true });
    const rung = got?.rung ?? "none", line = got?.line ?? null, nowMs = this.now();
    this.c.computed++;
    const prev = this.map.get(mint) ?? null;
    if (prev) this.map.delete(mint); else this.byRung[rung]++;
    if (prev && prev.rung !== rung) { this.byRung[prev.rung]--; this.byRung[rung]++; }
    // launch → timings only for a launch first seen here young (its words, or launched since this boot) within WINDOW_MS:
    // not for an old launch an old shared post or a recheck brings in, nor one that comes back after the LRU dropped it
    const measure = !prev && x.launchAt != null && nowMs - x.launchAt <= WINDOW_MS && (cause === "words" || x.launchAt >= this.startedAt);
    const e = prev ?? { headerAt: null, site: false, detailsSeen: !measure, postSeen: !measure, measure };
    const changed = (prev?.line?.happened ?? null) !== (line?.happened ?? null) || (prev?.rung ?? "none") !== rung;
    Object.assign(e, { line, rung, trimmed: !!got?.trimmed, at: nowMs, seenAt: x.seenAt, detailsAt: x.detailsAt, postAt: x.postAt, lastReadAt: at, launchAt: x.launchAt });
    this.map.set(mint, e);
    while (this.map.size > this.max) { const [k, old] = this.map.entries().next().value; this.map.delete(k); this.byRung[old.rung]--; }
    // launch to details / post / header: once per launch (the first time each is known)
    if (x.launchAt != null) {
      if (!e.detailsSeen && x.detailsAt != null) { e.detailsSeen = true; this.t.details.push(Math.max(0, x.detailsAt - x.launchAt)); }
      if (!e.postSeen && x.postAt != null) { e.postSeen = true; this.t.post.push(Math.max(0, x.postAt - x.launchAt)); }
    }
    const words = line?.quote === true && QUOTE_RUNGS.has(rung);
    if (changed) {
      this.c.changed++; e.lineReadAt = at;
      if (line) this.t.lastRead.push(Math.max(0, nowMs - at));
      if (words && e.headerAt == null) { e.headerAt = nowMs; if (e.measure && x.launchAt != null) this.t.header.push(Math.max(0, nowMs - x.launchAt)); }
      if (words) this.#told(mint, x.createdAtS, nowMs);
    }
    // no words of its own: its plain website is asked for (on), counted (shadow); once per launch, and not while its post
    // (or that post's link or quoted post) can still answer: the post-stored recompute asks then if the post gave nothing
    if ((rung === "none" || rung === "narrative") && x.siteUrl && this.sites && !e.site && !x.postPending) {
      e.site = true;
      if (this.mode === "on") { try { this.sites.want(x.siteUrl, x.siteHost); this.c.siteAsked++; } catch { /* asked by the lists */ } }
      else this.c.siteWould++;
    }
  }
  /** A header with words came: the New list (while read) builds and announces it; health newView.headerLag "ready". on only (shadow: counted). */
  #told(mint, createdAtS, nowMs) {
    const nc = this.newCoins?.() ?? null;
    if (!nc) return;
    if (this.mode !== "on") { try { if (nc.headerCame?.(mint, { dry: true })) this.c.nudgeWould++; } catch { /* counted only */ } return; }
    try { if (nc.headerCame?.(mint)) this.c.nudges++; } catch { /* the next build has it */ }
    try { if (createdAtS > 0) nc.lag?.mark?.(mint, createdAtS, "ready", nowMs); } catch { /* health only */ }
  }

  // ---------------------------------------------------------------- the lists (lib/coinrows.mjs)
  /** The stored entry of `mint`, or null (read only). */
  look(mint) { return this.map.get(mint) ?? null; }
  /**
   * What a list row may take (on): `{ line, rung, trimmed }` when the launch's line is a quote (Trending: not the quoted
   * post's), else null. The line is the same object every time until it changes (rows copy nothing into it).
   */
  lineFor(mint, { trending = false } = {}) {
    if (this.mode !== "on") return null;
    return this.#usable(mint, trending);
  }
  #usable(mint, trending) {
    const e = this.map.get(mint);
    // a pairing note (ONE_NOTES) heads only when no lower rung has anything; those rungs (the pair's words, the filed title)
    // may have come since it was worked out, with no trigger: the row's own ladder decides
    if (!e?.line || e.line.quote !== true || ONE_NOTES.has(e.line) || !QUOTE_RUNGS.has(e.rung) || (trending && e.rung === "quoted")) return null;
    return { line: e.line, rung: e.rung, trimmed: e.trimmed };
  }
  /** on: a list row was built showing this launch's line: read landing → row built, once per line (health readToRowMs). */
  shown(mint) {
    const e = this.map.get(mint);
    if (!e?.line || e.shownLine === e.line) return;
    e.shownLine = e.line;
    if (Number.isFinite(e.lineReadAt)) this.t.row.push(Math.max(0, this.now() - e.lineReadAt));
  }
  /** A list built row `mint` with its own ladder's answer `got` (loreLine's shape or null): agree / differ with this line, when it has one the row could take. */
  compare(list, mint, got, { trending = false } = {}) {
    const m = this.#usable(mint, trending);
    if (!m) { this.c.mapNone++; return; }
    const own = got?.line?.quote === true ? got.line.happened : null;
    if (own === m.line.happened) { this.c.agree++; return; }
    this.c.differ++;
    const L = this.differs, i = L.findIndex((x) => x.list === list && x.mint === mint);
    if (i >= 0) L.splice(i, 1);
    L.push({ list, mint, row: own, rowRung: got?.rung ?? "none", now: m.line.happened, nowRung: m.rung, at: Math.floor(this.now() / 1000) });
    while (L.length > DIFFER_KEEP) L.shift();
  }

  /** Health `headerNow`. */
  snapshot() {
    const s = { scale: 1000, keys: ["p50", "p90", "max"] }, ms = { keys: ["p50", "p90", "max"] };
    return {
      mode: this.mode, size: this.map.size, max: this.max, computed: this.c.computed, changed: this.c.changed, noFile: this.c.noFile, byRung: { ...this.byRung }, byCause: { ...this.c.byCause },
      launchToDetailsS: pcts(this.t.details.v, s), launchToPostS: pcts(this.t.post.v, s), launchToHeaderS: pcts(this.t.header.v, s), lastReadToHeaderMs: pcts(this.t.lastRead.v, ms), readToRowMs: pcts(this.t.row.v, ms),
      agree: this.c.agree, differ: this.c.differ, mapNone: this.c.mapNone, differs: this.differs.map((x) => ({ ...x })), nudges: this.c.nudges, nudgeWould: this.c.nudgeWould,
      siteAsked: this.c.siteAsked, siteWould: this.c.siteWould, chunks: this.c.chunks, errors: this.c.errors,
      longestSliceMs: Math.round(this.longestSliceMs * 10) / 10, slicesOver50: this.slicesOver50,
    };
  }
}
