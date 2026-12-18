// STORY_LOGO=off|shadow|on (lib/story-index.mjs's logo links; rules review Dec 18 item 5). One meme launched under many
// names with one picture (Otig / Pig / Chud Pigger / Opig / Pigis; a panda as Xiao / Zhao / AI Panda) is one story: a
// launch's LOGO links it to an earlier coin, pairwise, in two ways.
//  A. logo_url (no pixels): the logo address names another known coin's mint (edge.uxento.io/image/<mint>, a CDN file
//     named <mint>.webp) or wraps another coin's logo address (image.solanatracker.io/proxy?url=<that address>; IPFS
//     addresses compared by CID whatever the gateway).
//  B. logo_hash: the 64-bit pHash of the coin's 64 px thumbnail (lib/logo-hash.mjs, the image cache's <sha256(url)>.w64.png)
//     within STORY_LOGO_MAX_DIST bits (0 = identical; at most 4) of an EARLIER coin's, with guards:
//       1. junk: a picture (exact hash) carried by 10+ tickers from 3 or fewer creators, or near-blank (grey spread < 8),
//          never links (either side);
//       2. never two coins of the same creator on the logo alone (and never when either creator is unknown);
//       3. never a launchpad's default picture: one exact address (urlKey) used on 2+ launchpad classes (mint endings
//          pump / bonk / ...) under 3+ tickers;
//       4. no chaining (both rules): a coin linked BY its logo is never the anchor of another logo link, so a coin
//          joins only a coin that holds its place by other means (its own start, a post, a url, a mint, a ticker, or as
//          the first of a logo story). With A ~ B and B ~ C but A !~ C, C does not join A's story through B.
//     Among the eligible earlier coins the first one that is in a story wins, else the first one (oldest launch).
// This module keeps the in-memory index and the hashing; lib/story-index.mjs decides and writes the joins.
// Hashing never runs in a caller's slice: a queue worked in deferred chunks of at most ~4 ms (hashMsMax measured). A logo
// whose thumbnail is not on disk waits for the image cache to make it (onThumb, from lib/meta.mjs ImageCache.thumb):
// this module asks for nothing over the network. Memory: STORY_LOGO_HOURS of launches (at most ENTRY_MAX), table sx_logos
// (lib/db.mjs ensureStoryLogo) so a restart keeps them; an empty table is seeded once from coin_file (thumbnails on disk).
import { performance } from "node:perf_hooks";
import { decodePng } from "./png.mjs";
import { phashOf, hamming, hashParts, logoRefs, urlKey, padOf } from "./logo-hash.mjs";

export const LOGO_MODES = Object.freeze(["off", "shadow", "on"]);
export const LOGO_RULES = Object.freeze(["logo_url", "logo_hash", "logo_start"]);
/** Junk picture: an exact hash under this many tickers from at most JUNK_CREATORS creators; or a grey spread under BLANK_SD. */
export const JUNK_TICKERS = 10, JUNK_CREATORS = 3, BLANK_SD = 8;
/** Default picture: one exact address on this many launchpad classes under DEFAULT_TICKERS tickers or more. */
export const DEFAULT_PADS = 2, DEFAULT_TICKERS = 3;
export const ENTRY_MAX = 150_000, KEY_PER = 8, WAIT_MAX = 20_000, WAIT_MS = 30 * 60_000, URLHASH_MAX = 50_000;
/** Hashing work per deferred chunk (ms; one more thumbnail may start just under it), eligible anchors looked at per decision. */
export const BUDGET_MS = 2, ELIGIBLE_MAX = 16, LATER_MAX = 8, LOAD_PAGE = 2_000, SEED_PAGE = 500;
/** Thumbnail reads in flight at once when `thumbOf` answers with a promise (the live server: the disk read is off the loop). */
export const READ_MAX = 8;
/** Thumbnails that landed with no launch waiting (a read may have been in flight): kept this many, newest. */
export const LANDED_MAX = 4_096;
/** Entries looked at per expire() for age (the sweep that eviction by insertion order misses: seeded rows land late). */
export const SWEEP_PER = 2_000;
const TK_CAP = JUNK_TICKERS + 2, CR_CAP = JUNK_CREATORS + 1;

const foldTk = (s) => (typeof s === "string" ? s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") || s : "");
const addCapped = (set, v, cap) => { if (v != null && v !== "" && set.size < cap) set.add(v); };

export class LogoLinks {
  /**
   * `cfg`: { mode, maxDist, waitS, hours }; `thumbOf(url)`: the 64 px PNG bytes of a logo on disk or null, or a promise
   * of them (never fetches);
   * `db`: lib/db.mjs Db (ensureStoryLogo, sxLogoPage, sxLogoCount, sxLogoSeedPage) or null; `write(name, params)`: a
   * buffered write (StoryIndex #op); `onHashed(mints)`: launches to decide again once a hash landed; `busy()`: the write
   * buffer is behind (the seed waits for it, live work never does); `defer`: setImmediate.
   */
  constructor({ cfg = {}, thumbOf = null, db = null, write = () => {}, onHashed = () => {}, busy = () => false, now = Date.now, defer = setImmediate, log = console } = {}) {
    this.mode = cfg.mode === "on" ? "on" : "shadow";
    this.maxDist = Math.max(0, Math.min(4, Math.floor(cfg.maxDist ?? 0)));
    this.waitMs = Math.max(0, (cfg.waitS ?? 20) * 1000);
    this.keepMs = Math.max(1, cfg.hours ?? 72) * 3_600_000;
    this.thumbOf = thumbOf; this.db = db; this.write = write; this.onHashed = onHashed; this.busy = busy; this.now = now; this.defer = defer; this.log = log;
    this.retry = null; // a 1 s timer while the seed waits for the write buffer
    if (db) db.ensureStoryLogo();
    this.entries = new Map(); // mint -> entry { mint, at, creator, tk, url, key, pad, hash, sd, linked, quiet }
    this.byHash = new Map(); this.parts = this.maxDist > 0 ? [0, 1, 2, 3, 4].map(() => new Map()) : null;
    this.byKey = new Map(); // urlKey -> entries (the KEY_PER earliest)
    this.hStats = new Map(); this.uStats = new Map(); // hash / urlKey -> { tk, cr, pads }
    this.urlHash = new Map(); // url -> { hash, sd } (bounded): a second coin of the same address needs no decode
    this.wait = new Map(); // url -> { mints: Set, at }: thumbnail not on disk yet
    this.landed = new Map(); // url -> at: a thumbnail made while no launch waited for it (review Dec 18 #3: a read in flight then)
    this.sweep = null; // the age sweep's iterator over entries (expire)
    this.q = []; this.seedQ = []; this.ready = []; this.reading = 0; this.scheduled = false; this.stopped = false;
    this.c = { urlJoins: 0, hashJoins: 0, starts: 0, bridges: 0, refusedJunk: 0, refusedSameCreator: 0, refusedNoCreator: 0, refusedDefault: 0, refusedChain: 0,
      hashed: 0, hashFailed: 0, noThumb: 0, waitDropped: 0, loaded: 0, seeded: 0, evicted: 0, waits: 0, waitExpired: 0, errors: 0,
      lateJunk: 0, landedRequeued: 0, unlinked: 0 };
    this.hashMsMax = 0; this.chunksOver5 = 0;
  }
  start() {
    if (!this.db) return this;
    let count = 0;
    try { count = this.db.sxLogoCount(); } catch { count = 0; }
    const since = this.now() - this.keepMs;
    this.#loadPage(since, "", count === 0 ? since : null);
    return this;
  }
  stop() { this.stopped = true; this.q = []; this.seedQ = []; this.ready = []; if (this.retry) { clearTimeout(this.retry); this.retry = null; } }
  /** Runs `fn` again in 1 s (the seed, while the write buffer is behind). */
  #later(fn) { if (this.retry || this.stopped) return; this.retry = setTimeout(() => { this.retry = null; fn(); }, 1_000); this.retry.unref?.(); }

  // ------------------------------------------------------------------ boot
  /** sx_logos of the last STORY_LOGO_HOURS, LOAD_PAGE rows a deferred turn (no decisions); then the seed when the table was empty. */
  #loadPage(at, mint, seedSince) {
    if (this.stopped) return;
    let rows = [];
    try { rows = this.db.sxLogoPage(at, mint, LOAD_PAGE); } catch (e) { this.c.errors++; this.log.warn?.(`story logo: load: ${e.message}`); rows = []; }
    for (const r of rows) {
      const e = this.#add({ mint: r.mint, at: Number(r.at), creator: r.creator ?? null, tk: r.ticker ?? "", url: r.url ?? null, pad: r.pad ?? padOf(r.mint), linked: !!r.linked, quiet: true });
      if (r.hash) this.#setHash(e, r.hash, Number(r.sd ?? 99), null); else if (e.url) this.seedQ.push(e.mint);
      this.c.loaded++;
    }
    if (rows.length === LOAD_PAGE) { const last = rows[rows.length - 1]; this.defer(() => this.#loadPage(Number(last.at), last.mint, seedSince)); return; }
    if (seedSince != null) this.defer(() => this.#seedPage(seedSince));
    this.#schedule();
  }
  /** coin_file rows of the last STORY_LOGO_HOURS (an empty sx_logos only): known for counts and address links, hashed after live work, never decided. */
  #seedPage(since, after = "") {
    if (this.stopped) return;
    if (this.busy()) { this.#later(() => this.#seedPage(since, after)); return; }
    let rows = [];
    try { rows = this.db.sxLogoSeedPage(since, SEED_PAGE, after); } catch (e) { this.c.errors++; this.log.warn?.(`story logo: seed: ${e.message}`); rows = []; }
    for (const r of rows) {
      if (this.entries.has(r.mint)) continue;
      const e = this.see(r.mint, { at: Number(r.seen_at), creator: r.creator ?? null, ticker: r.symbol, url: r.image, quiet: true });
      if (e) this.c.seeded++;
    }
    // paged on (seen_at, mint): rows sharing a seen_at at the page edge are not skipped
    if (rows.length === SEED_PAGE) { const last = rows[rows.length - 1]; this.defer(() => this.#seedPage(Number(last.seen_at), last.mint)); }
    this.#schedule();
  }

  // ------------------------------------------------------------------ the index
  #add(x) {
    let e = this.entries.get(x.mint);
    if (e) return e;
    e = { mint: x.mint, at: x.at, creator: x.creator ?? null, tk: foldTk(x.tk), url: x.url ?? null, key: urlKey(x.url), pad: x.pad ?? padOf(x.mint), hash: null, sd: null, linked: !!x.linked, quiet: !!x.quiet };
    this.entries.set(e.mint, e);
    if (e.key) {
      let list = this.byKey.get(e.key);
      if (!list) this.byKey.set(e.key, list = []);
      if (list.length < KEY_PER) { list.push(e); list.sort((a, b) => a.at - b.at); }
      let s = this.uStats.get(e.key);
      if (!s) this.uStats.set(e.key, s = { tk: new Set(), cr: new Set(), pads: new Set() });
      addCapped(s.tk, e.tk, TK_CAP); addCapped(s.cr, e.creator, CR_CAP); addCapped(s.pads, e.pad, 3);
    }
    this.#evict();
    return e;
  }
  /** `at`: when the hash landed (null: loaded from sx_logos); shadow's would-join compares it with the wait on would allow. */
  #setHash(e, hash, sd, at = this.now()) {
    if (e.hash) return;
    e.hash = hash; e.sd = sd; e.hashAt = at;
    let list = this.byHash.get(hash);
    if (!list) this.byHash.set(hash, list = []);
    // kept in launch order (a seed or a late hash lands out of order): binary insertion
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (LogoLinks.earlier(list[mid], e)) lo = mid + 1; else hi = mid; }
    list.splice(lo, 0, e);
    if (this.parts) hashParts(hash).forEach((p, i) => { const m = this.parts[i]; let l = m.get(p); if (!l) m.set(p, l = []); l.push(e); });
    let s = this.hStats.get(hash);
    if (!s) this.hStats.set(hash, s = { tk: new Set(), cr: new Set() });
    addCapped(s.tk, e.tk, TK_CAP); addCapped(s.cr, e.creator, CR_CAP);
    // the junk guard is decided at each link with the counts so far (tickersSoFar in the evidence): links made before
    // this picture turned junk are counted here (health lateJunk) and shown by scripts/logo-sample.mjs (tickersNow)
    if (!s.junk && s.tk.size >= JUNK_TICKERS && s.cr.size <= JUNK_CREATORS) {
      s.junk = true;
      for (const x of list) if (x.linked) this.c.lateJunk++;
    }
  }
  /** The junk counts of a picture so far: { tickersSoFar, creatorsSoFar } (link evidence). */
  soFar(hash) { const s = hash ? this.hStats.get(hash) : null; return { tickersSoFar: s?.tk.size ?? 0, creatorsSoFar: s?.cr.size ?? 0 }; }
  #drop(e) {
    this.entries.delete(e.mint);
    const out = (m, k) => { const l = m.get(k); if (!l) return; const i = l.indexOf(e); if (i >= 0) l.splice(i, 1); if (!l.length) m.delete(k); };
    if (e.key) { out(this.byKey, e.key); if (!this.byKey.has(e.key)) this.uStats.delete(e.key); }
    if (e.hash) { out(this.byHash, e.hash); if (!this.byHash.has(e.hash)) this.hStats.delete(e.hash); if (this.parts) hashParts(e.hash).forEach((p, i) => out(this.parts[i], p)); }
    this.c.evicted++;
  }
  /** Oldest out first: past ENTRY_MAX, or launched before STORY_LOGO_HOURS (a bounded few per call). */
  #evict() {
    const cut = this.now() - this.keepMs;
    for (let i = 0; i < 64; i++) {
      const first = this.entries.values().next().value;
      if (!first || (this.entries.size <= ENTRY_MAX && first.at >= cut)) break;
      this.#drop(first);
    }
  }
  /**
   * A launch's logo is known (its coin_file row): kept, its hash taken from a coin with the same address or queued.
   * `quiet`: never decided when its hash lands (boot seed). Returns the entry, or null (no logo).
   */
  see(mint, { at, creator = null, ticker = null, url = null, quiet = false } = {}) {
    if (this.stopped || typeof mint !== "string" || typeof url !== "string" || !url) return null;
    const had = this.entries.get(mint);
    const e = had ?? this.#add({ mint, at, creator, tk: ticker, url, quiet });
    if (had) { if (!had.creator && creator) had.creator = creator; if (!quiet) had.quiet = false; }
    if (!had && !quiet) this.write("logoPut", this.#row(e)); // a seed row is written once hashed
    if (!e.hash) {
      const known = this.urlHash.get(e.url);
      if (known) { this.#setHash(e, known.hash, known.sd); this.write("logoPut", this.#row(e)); }
      else { (quiet ? this.seedQ : this.q).push(mint); this.#schedule(); }
    }
    return e;
  }
  #row(e) { return { mint: e.mint, at: e.at, url: e.url, hash: e.hash, sd: e.sd, creator: e.creator, ticker: e.tk || null, pad: e.pad, linked: e.linked ? 1 : 0 }; }
  get(mint) { return this.entries.get(mint) ?? null; }
  /** Its logo is known and not hashed yet (its thumbnail may still land). */
  pending(mint) { const e = this.entries.get(mint); return !!e && !!e.url && !e.hash; }
  markLinked(mint) { const e = this.entries.get(mint); if (!e || e.linked) return; e.linked = true; this.write("logoLinked", mint); }
  /** An undone logo join (lib/story-index.mjs undo; sx_logos was set by undoJoins): it may anchor again, its refusal forgotten. */
  unlink(mint) { const e = this.entries.get(mint); if (!e) return; if (e.linked) this.c.unlinked++; e.linked = false; e.refusedAs = undefined; }
  /** Linked state of a coin not in memory (older than STORY_LOGO_HOURS, or never seen here): sx_logos; unknown (a read error) counts as linked. */
  #storedLinked(mint) {
    if (!this.db?.sxLogoGet) return false;
    try { return !!this.db.sxLogoGet(mint)?.linked; } catch { return true; }
  }

  // ------------------------------------------------------------------ hashing
  /** The image cache made a thumbnail (lib/meta.mjs): the launches waiting for it go back to the queue. */
  onThumb(url, w) {
    if (this.stopped || w !== 64) return;
    const x = this.wait.get(url);
    if (!x) {
      // nobody waits: a read of it may be in flight and answer null (it started before the file was written)
      this.landed.delete(url); this.landed.set(url, this.now());
      if (this.landed.size > LANDED_MAX) this.landed.delete(this.landed.keys().next().value);
      return;
    }
    this.wait.delete(url);
    for (const m of x.mints) this.q.push(m);
    this.#schedule();
  }
  #schedule() {
    if (this.scheduled || this.stopped) return;
    const live = this.ready.length || (this.reading < READ_MAX && this.q.length);
    if (!live && this.seedQ.length && this.reading < READ_MAX && this.busy()) { this.#later(() => this.#schedule()); return; }
    if (!live && !(this.seedQ.length && this.reading < READ_MAX)) return;
    this.scheduled = true;
    this.defer(() => this.pump());
  }
  /** One chunk: thumbnails decoded and hashed until BUDGET_MS is used (live launches first, then the seed). */
  pump() {
    this.scheduled = false;
    if (this.stopped) return;
    const t0 = performance.now(), decide = [];
    try {
      while (performance.now() - t0 < BUDGET_MS) {
        // thumbnails read (async) first, then new work while fewer than READ_MAX reads are in flight
        let mint, buf = null, read = false;
        if (this.ready.length) { [mint, buf] = this.ready.shift(); read = true; }
        else if (this.q.length && this.reading < READ_MAX) mint = this.q.shift();
        else if (this.seedQ.length && this.reading < READ_MAX && !this.busy()) mint = this.seedQ.shift();
        else break;
        const e = this.entries.get(mint);
        if (!e || e.hash || !e.url) continue;
        let h = this.urlHash.get(e.url) ?? null;
        if (!h) {
          if (!read) {
            try { buf = this.thumbOf?.(e.url) ?? null; } catch { buf = null; }
            if (buf && typeof buf.then === "function") {
              this.reading++;
              buf.then((b) => b, () => null).then((b) => { this.reading--; if (!this.stopped) { this.ready.push([mint, b ?? null]); this.#schedule(); } });
              continue;
            }
          }
          if (!buf) { if (!e.quiet) this.#waitFor(e); continue; }
          try { const img = decodePng(buf); h = phashOf(img.rgba, img.w, img.h); } catch { this.c.hashFailed++; continue; }
          this.urlHash.set(e.url, h);
          if (this.urlHash.size > URLHASH_MAX) this.urlHash.delete(this.urlHash.keys().next().value);
        }
        this.#setHash(e, h.hash, h.sd); this.c.hashed++;
        this.write("logoPut", this.#row(e));
        if (!e.quiet) { decide.push(mint); for (const l of this.later(e)) if (!decide.includes(l.mint)) decide.push(l.mint); }
      }
    } catch (x) { this.c.errors++; this.log.warn?.(`story logo: ${String(x?.message ?? x).slice(0, 160)}`); }
    const ms = performance.now() - t0;
    if (ms > this.hashMsMax) this.hashMsMax = ms;
    if (ms > 5) this.chunksOver5++;
    if (decide.length) try { this.onHashed(decide); } catch { this.c.errors++; }
    this.#schedule();
  }
  #waitFor(e) {
    // its thumbnail landed while the read was in flight: read again now (once a launch, so a file gone again cannot loop)
    if (this.landed.has(e.url) && !e.landRetry) { e.landRetry = true; this.c.landedRequeued++; this.q.push(e.mint); return; }
    let x = this.wait.get(e.url);
    if (!x) {
      if (this.wait.size >= WAIT_MAX) { this.c.waitDropped++; return; }
      this.wait.set(e.url, x = { mints: new Set(), at: this.now() });
    }
    x.mints.add(e.mint);
  }
  /** Thumbnails that never came within WAIT_MS: given up (counted noThumb). A bounded few a call. */
  expire() {
    const cut = this.now() - WAIT_MS;
    let n = 0;
    for (const [url, x] of this.wait) { if (x.at >= cut || n++ >= 500) break; this.wait.delete(url); this.c.noThumb += x.mints.size; }
    for (const [url, at] of this.landed) { if (at >= cut) break; this.landed.delete(url); }
    this.#evict();
    // entries are in insertion order, not launch order (seeded and loaded rows land late): a bounded sweep for age
    const keep = this.now() - this.keepMs;
    this.sweep ??= this.entries.values();
    for (let i = 0; i < SWEEP_PER; i++) {
      const r = this.sweep.next();
      if (r.done) { this.sweep = null; break; }
      if (r.value.at < keep && this.entries.get(r.value.mint) === r.value) this.#drop(r.value);
    }
  }

  // ------------------------------------------------------------------ guards and matches
  isJunk(hash, sd) {
    if (sd != null && sd < BLANK_SD) return true;
    const s = hash ? this.hStats.get(hash) : null;
    return !!s && s.tk.size >= JUNK_TICKERS && s.cr.size <= JUNK_CREATORS;
  }
  isDefault(key) { const s = key ? this.uStats.get(key) : null; return !!s && s.pads.size >= DEFAULT_PADS && s.tk.size >= DEFAULT_TICKERS; }
  /** Earlier means launched before (a tie: the smaller mint). */
  static earlier(a, b) { return a.at < b.at || (a.at === b.at && a.mint < b.mint); }
  /** Entries within maxDist of `hash` (itself included). */
  near(hash) {
    if (!this.parts) return this.byHash.get(hash) ?? [];
    const out = new Set();
    hashParts(hash).forEach((p, i) => { for (const e of this.parts[i].get(p) ?? []) if (!out.has(e) && hamming(hash, e.hash) <= this.maxDist) out.add(e); });
    return [...out];
  }
  /** Later launches near `e` not linked by their logo (to decide again: `e` may be their anchor now), at most LATER_MAX. */
  later(e) {
    if (!e.hash) return [];
    const out = [];
    for (const x of this.near(e.hash)) { if (x === e || x.quiet || x.linked || !LogoLinks.earlier(e, x)) continue; out.push(x); if (out.length >= LATER_MAX) break; }
    return out;
  }
  /**
   * The logo link of launch `mint`, or null. `known(mint)`: a coin we know of (A's named mints); `inStory(mint)`: it is a
   * member of a story (the preferred anchor). Returns { rule, anchor: { mint, at, creator, url, hash }, ev } or
   * { refused: 'junk' | 'default' | 'sameCreator' | 'noCreator' | 'chain', rule } or null (nothing near).
   */
  match(mint, { known = () => false, inStory = () => false, linkedOf = () => false } = {}) {
    const e = this.entries.get(mint);
    if (!e || !e.url) return null;
    // A first; an A refused (its named coin is linked by its own logo) still tries B against the coins that hold their place
    const u = this.#urlMatch(e, known, linkedOf);
    if (u && !u.refused) return u;
    const h = this.#hashMatch(e, inStory);
    if (h && !h.refused) return h;
    return u ?? h;
  }
  /** `linkedOf(mint)`: a coin not in memory is a member by a logo rule (the index's members). */
  #urlMatch(e, known, linkedOf = () => false) {
    const refs = logoRefs(e.url, e.mint);
    let chain = null;
    for (const m of refs.mints) {
      const a = this.entries.get(m);
      if (a ? !LogoLinks.earlier(a, e) : !known(m)) continue;
      // not in memory: its linked state from sx_logos and its membership (a named coin known only through its file)
      const anchor = a ?? { mint: m, at: null, creator: null, url: null, hash: null, linked: this.#storedLinked(m) || !!linkedOf(m) };
      if (anchor.linked) { chain ??= anchor; continue; }
      return { rule: "logo_url", anchor, ev: { url: e.url, names: m } };
    }
    for (const k of refs.inner) {
      for (const a of this.byKey.get(k) ?? []) {
        if (a === e || !LogoLinks.earlier(a, e)) continue;
        if (a.linked) { chain ??= a; continue; }
        return { rule: "logo_url", anchor: a, ev: { url: e.url, wraps: a.url } };
      }
    }
    return chain ? { refused: "chain", rule: "logo_url", anchor: chain } : null;
  }
  #hashMatch(e, inStory) {
    if (!e.hash) return null;
    // launch order: the exact bucket is kept sorted; a union of near buckets (maxDist > 0) is sorted here
    let near = this.near(e.hash);
    if (this.parts) near = near.sort((a, b) => a.at - b.at || (a.mint < b.mint ? -1 : 1));
    if (!near.length || !LogoLinks.earlier(near[0], e)) return null;
    if (this.isJunk(e.hash, e.sd)) return { refused: "junk", rule: "logo_hash" };
    if (this.isDefault(e.key)) return { refused: "default", rule: "logo_hash" };
    const order = ["junk", "default", "chain", "sameCreator", "noCreator"];
    let why = null;
    const note = (w) => { if (why == null || order.indexOf(w) < order.indexOf(why)) why = w; };
    const ok = [];
    for (const a of near) {
      if (a === e) continue;
      if (!LogoLinks.earlier(a, e)) break;
      if (this.isJunk(a.hash, a.sd)) { note("junk"); continue; }
      if (this.isDefault(a.key)) { note("default"); continue; }
      if (a.linked) { note("chain"); continue; }
      if (!e.creator || !a.creator) { note("noCreator"); continue; }
      if (a.creator === e.creator) { note("sameCreator"); continue; }
      ok.push(a);
      if (ok.length >= ELIGIBLE_MAX) break;
    }
    if (!ok.length) return { refused: why ?? "chain", rule: "logo_hash" };
    const a = ok.find((x) => inStory(x.mint)) ?? ok[0];
    return { rule: "logo_hash", anchor: a, ev: { hash: e.hash, anchorHash: a.hash, distance: hamming(e.hash, a.hash), url: e.url, anchorUrl: a.url, ...this.soFar(e.hash) } };
  }
  /** Counts a refusal once per launch. */
  refused(mint, why) {
    const e = this.entries.get(mint);
    if (!e || e.refusedAs === why) return;
    e.refusedAs = why;
    const k = { junk: "refusedJunk", default: "refusedDefault", sameCreator: "refusedSameCreator", noCreator: "refusedNoCreator", chain: "refusedChain" }[why];
    if (k) this.c[k]++;
  }

  snapshot(extra = {}) {
    let waiting = 0;
    for (const x of this.wait.values()) waiting += x.mints.size;
    return {
      mode: this.mode, maxDist: this.maxDist, urlJoins: this.c.urlJoins, hashJoins: this.c.hashJoins, starts: this.c.starts, bridges: this.c.bridges,
      refusedJunk: this.c.refusedJunk, refusedSameCreator: this.c.refusedSameCreator, refusedNoCreator: this.c.refusedNoCreator, refusedDefault: this.c.refusedDefault, refusedChain: this.c.refusedChain,
      pending: { hash: this.q.length + this.ready.length + this.reading, seed: this.seedQ.length, thumb: waiting, ...extra },
      hashMsMax: Math.round(this.hashMsMax * 100) / 100, chunksOver5: this.chunksOver5,
      hashed: this.c.hashed, hashFailed: this.c.hashFailed, noThumb: this.c.noThumb, waitDropped: this.c.waitDropped,
      entries: this.entries.size, hashes: this.byHash.size, loaded: this.c.loaded, seeded: this.c.seeded, evicted: this.c.evicted, waits: this.c.waits, waitExpired: this.c.waitExpired, errors: this.c.errors,
      lateJunk: this.c.lateJunk, landedRequeued: this.c.landedRequeued, unlinked: this.c.unlinked,
    };
  }
}
