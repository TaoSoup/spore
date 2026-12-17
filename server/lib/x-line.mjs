// X_LINE=off|shadow|on (slice 2b of docs/system-review-2026-12-17): one priority line for the post reads that are not a
// page's own (lib/xposts.mjs keeps its full-priority queue for coin pages and wake-ups, and those go first). Pure: no
// fetch, no database, no timer; `now` is injectable. lib/xposts.mjs decides what may be asked and sends; this class only
// orders the asks, ages them out and counts.
//
// An ask is `{ id, type: "post" | "link", mints (at most MAX_MINTS), at, cls }`, in one of four classes:
//   P1  a post 2+ launches share, or one 2+ starting posts link to (a quoted post). A quoted post cannot be known as a
//       known story's before it is read, so it inherits its starter's class and goes to the FRONT of that class.
//   P2  bought now: a mint the trend gate passed or let in early (hot), and every ask of the New list (`new`) or of
//       Discover's reserve asks (`reserve`). A hot mint whose words are not read yet is remembered (HOT_MAX), so its post,
//       when its words come, is filed P2.
//   P3  a paired launch (coin_file kind "pair").
//   P4  everything else, newest first. P1-P3 are taken oldest first.
// A link (the t.co read of a starting post) goes to the front of its post's class, ahead of that class's quoted posts.
// The floor: while more than `backlog` asks wait, a P4 ask is taken only if capOf(one of its mints) >= `floor` (an ask
// with no mint, a page's own low read, is no launch: past `backlog` it waits behind the launches, and is read only when
// no launch at the floor waits). A launch the indexer saw cross the floor (cap) also goes to a P4 floor lane, taken first
// while the line is backed up (newest first), so at-floor launches are never starved behind sub-floor ones. Asks expire after TTL_LOW_MS (P4, links of P4) or
// TTL_HIGH_MS (P1-P3); past `max` waiting the oldest P4 is dropped (none: the new ask is refused). Both are counted.
//
// Each class is an array of entries `{ a, s }` with a head index (lazy deletion: an entry is live while its ask is not
// done and still carries seq `s`), so adding, moving an ask to another class (a new entry, the old one goes stale) and
// taking are O(1) amortised; past the floor lane the P4 floor looks at FLOOR_SCAN entries from the newest end at most.
//
// shadow: lib/xposts.mjs notes every ask here as well and reads as before. A virtual clock takes one ask per `gapMs`
// (advance), sharing the slots with the real full-priority sends (fullSent) and holding through the real pauses, with
// day counters of its own to apply the caps (seeded at boot from the fetcher's stored day, so a restart keeps the day's
// count: health seededFrom), so `waitS`, `capRefused` and `wouldReadToday` say what "on" would do.
import { performance } from "node:perf_hooks";

export const LINE_MODES = Object.freeze(["off", "shadow", "on"]);
export const CLASSES = Object.freeze([1, 2, 3, 4]);
export const FROM = Object.freeze(["words", "new", "low", "link", "reserve"]);
/** Asks expire after this long: P4 (and a P4 link), and P1-P3. */
export const TTL_LOW_MS = 10 * 60_000, TTL_HIGH_MS = 30 * 60_000;
/** Mints kept per ask; hot mints remembered; taken posts remembered (their class, for their link and quoted post); post ids remembered for newIdsPerMin. */
export const MAX_MINTS = 50, HOT_MAX = 5_000, RECENT_MAX = 2_000, SEEN_MAX = 20_000;
/** Waits kept per class for `waitS`; minutes kept for `newIdsPerMin`; P4 entries the floor looks at per take. */
export const WAIT_RING = 500, MINUTES = 1_440, FLOOR_SCAN = 32;
/** Virtual takes per advance() call at most (a long quiet stretch is caught up over several calls; each take is O(1)). */
export const ADVANCE_MAX = 2_000;
const DAY_MS = 86_400_000;

const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]; };
const r1 = (x) => Math.round(x * 10) / 10;
const keyOf = (type, id) => `${type === "link" ? "l" : "p"}:${id}`;
const lane = () => ({ list: [], head: 0 });

export class XLine {
  /**
   * `mode` off|shadow|on; `max` asks waiting at most; `backlog`: the floor applies past this many waiting; `floor` (USD,
   * NEW_POST_MCAP); `capOf(mint)` → USD or null; `fileOf(mint)` → the coin_file row or null (lib/xposts.mjs lineHot);
   * `gapMs`, `daily`, `newDaily`, `reserve`: the pace and the caps (lib/xposts.mjs bind() sets them from its own).
   */
  constructor({ mode = "off", max = 5_000, backlog = 20, floor = 0, capOf = null, fileOf = null, gapMs = 3_000, daily = 0, newDaily = 0, reserve = 300, now = Date.now } = {}) {
    this.mode = LINE_MODES.includes(mode) ? mode : "off";
    this.max = max; this.backlog = backlog; this.floor = floor; this.capOf = capOf; this.fileOf = fileOf;
    this.gapMs = gapMs; this.daily = daily; this.newDaily = newDaily; this.reserve = reserve; this.now = now;
    this.asks = new Map(); // key → ask
    this.main = { 1: lane(), 2: lane(), 3: lane(), 4: lane() };
    this.front = { 1: lane(), 2: lane(), 3: lane(), 4: lane() };  // quoted posts, oldest first
    this.links = { 1: lane(), 2: lane(), 3: lane(), 4: lane() };  // t.co reads, oldest first
    this.n = { 1: 0, 2: 0, 3: 0, 4: 0 }; this.nLink = 0; this.seq = 0;
    this.byMint = new Map(); // mint → post key of the ask that has it
    this.hotSet = new Map(); // mint → when it was hot (insertion order: oldest first)
    this.capped = new Map(); // mint → when the indexer saw it at or past the floor (cap; insertion order: oldest first)
    this.floorLane = { list: [] }; // P4 asks with a mint at or past the floor: a stack, newest on top (lazy deletion)
    this.recent = new Map(); // post id → { cls, mints } of a taken post ask
    this.seen = new Set();
    this.minuteAt = -1; this.minuteN = 0; this.minutes = [];
    this.waits = { 1: [], 2: [], 3: [], 4: [] };
    this.capState = { hi: null, lo: null };
    this.v = { day: -1, all: 0, lo: 0, next: 0 }; // shadow: the virtual day's reads (all, P3+P4 launches) and the next free slot (ms)
    this.seededFrom = null; // shadow: the stored day's counts the virtual day started from (bind), or null
    this.c = { asked: { p1: 0, p2: 0, p3: 0, p4: 0, link: 0 }, taken: { p1: 0, p2: 0, p3: 0, p4: 0, link: 0 }, from: Object.fromEntries(FROM.map((k) => [k, 0])),
      shared: 0, promoted: 0, floorHeld: 0, floorLane: 0, floorTaken: 0, expired: 0, dropped: 0, capRefused: { newDaily: 0, daily: 0 }, cachedAtAsk: 0, refusedFull: 0, closeSends: 0 };
    this.longestSliceMs = 0; this.slicesOver50 = 0;
  }
  /**
   * The pace and caps of the fetcher it serves (lib/xposts.mjs constructor). `day`, `used`, `newUsed`: the fetcher's day
   * count as loaded (kv xpostCalls); shadow's virtual day starts from it when it is today's (a restart mid-day keeps it).
   */
  bind({ gapMs, daily, newDaily, reserve, now, day, used, newUsed } = {}) {
    if (Number.isFinite(gapMs)) this.gapMs = gapMs;
    if (Number.isFinite(daily)) this.daily = daily;
    if (Number.isFinite(newDaily)) this.newDaily = newDaily;
    if (Number.isFinite(reserve)) this.reserve = reserve;
    if (typeof now === "function") this.now = now;
    if (this.v.day === -1 && Number.isFinite(day) && day === Math.floor(this.now() / DAY_MS) && (used > 0 || newUsed > 0)) {
      const all = Number.isFinite(used) ? used : 0, lo = Number.isFinite(newUsed) ? newUsed : 0;
      this.v.day = day; this.v.all = all; this.v.lo = lo; this.seededFrom = { day, all, lo };
    }
    return this;
  }
  #slice(fn) {
    const t0 = performance.now();
    try { return fn(); } finally {
      const ms = performance.now() - t0;
      if (ms > this.longestSliceMs) this.longestSliceMs = ms;
      if (ms > 50) this.slicesOver50++;
    }
  }
  get size() { return this.asks.size; }
  waiting() { return this.asks.size; }
  has(id, type = "post") { return this.asks.has(keyOf(type, id)); }
  /** The class an id's post has now (waiting) or had when taken, or null. */
  classOf(id) { return this.asks.get(keyOf("post", id))?.cls ?? this.recent.get(id)?.cls ?? null; }
  /** Whether an ask of `id` from `from` would move it to a better class than the one it waits in (a lane ask of a P3/P4 post). */
  wouldImprove(id, from) { const a = this.asks.get(keyOf("post", id)); return !!a && (from === "new" || from === "reserve") && a.cls > 2; }
  /** A real request went out `sinceMs` after the one before it (lib/xposts.mjs, every post and link request): one closer than `gapMs` is counted. */
  sent(sinceMs) { if (sinceMs < this.gapMs) this.c.closeSends++; }
  /** An ask that found its id stored already (lib/xposts.mjs): counted, nothing waits. */
  cached() { this.c.cachedAtAsk++; }

  #cls(a) {
    let c = 4;
    if (a.pair) c = 3;
    if (a.hot || a.lane) c = 2;
    if (a.mints.size >= 2 || a.starters.size >= 2) c = 1;
    if (a.inherit && a.inherit < c) c = a.inherit;
    return c;
  }
  #push(a, where) {
    a.seq = ++this.seq;
    const l = where[a.cls]; l.list.push({ a, s: a.seq });
  }
  #place(a) { this.#push(a, a.type === "link" ? this.links : a.front ? this.front : this.main); }
  #count(a, d) { if (a.type === "link") this.nLink += d; else this.n[a.cls] += d; }
  /** The ask is gone (taken, expired, dropped): out of the map and the mint index. */
  #gone(a) {
    a.done = true; this.asks.delete(a.key); this.#count(a, -1);
    if (a.type === "post") for (const m of a.mints) if (this.byMint.get(m) === a.key) this.byMint.delete(m);
  }
  #ttl(a) { return a.cls === 4 ? TTL_LOW_MS : TTL_HIGH_MS; }
  #expired(a, t) { return t - a.at >= this.#ttl(a); }
  #expire(a) {
    this.#gone(a); this.c.expired++;
    const why = a.cls <= 2 ? this.capState.hi : this.capState.lo;
    if (why) this.c.capRefused[why]++;
  }
  #newId(id, t) {
    if (this.seen.has(id)) return;
    this.seen.add(id); if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.values().next().value);
    const m = Math.floor(t / 60_000);
    if (m !== this.minuteAt) {
      if (this.minuteAt >= 0) { this.minutes.push(this.minuteN); for (let k = this.minuteAt + 1; k < m && k < this.minuteAt + MINUTES; k++) this.minutes.push(0); }
      if (this.minutes.length > MINUTES) this.minutes.splice(0, this.minutes.length - MINUTES);
      this.minuteAt = m; this.minuteN = 0;
    }
    this.minuteN++;
  }

  /**
   * An ask joins the line, or merges into the one waiting for the same id: "ok" (new), "queued" (it was waiting; it may
   * have moved up a class), "busy" (the line is at `max` and holds no P4 to drop). `mint`: the launch asking (words),
   * `pair`: a paired launch, `parent`: the starting post of a quoted post (it inherits that post's class and mints, and
   * goes to the front of the class). A link inherits its own post's class.
   */
  add(id, { type = "post", mint = null, pair = false, from = "low", parent = null, at = this.now() } = {}) {
    return this.#slice(() => {
      if (this.mode === "off" || typeof id !== "string") return "stopped";
      const key = keyOf(type, id);
      if (from in this.c.from) this.c.from[from]++;
      if (type === "post") this.#newId(id, at);
      let a = this.asks.get(key);
      if (a) { this.#merge(a, { mint, pair, from, parent }); return "queued"; }
      a = { key, id, type, at, mints: new Set(), starters: new Set(), hot: false, lane: from === "new" || from === "reserve", pair: !!pair, inherit: 0, front: false, cls: 4, seq: 0, done: false, floorHeld: false };
      if (mint) { a.mints.add(mint); if (this.hotSet.has(mint)) a.hot = true; }
      if (type === "link") {
        const c = this.classOf(id); a.inherit = c ?? 4;
        const src = this.recent.get(id) ?? this.asks.get(keyOf("post", id)); if (src) for (const m of src.mints) if (a.mints.size < MAX_MINTS) a.mints.add(m);
      } else if (parent) {
        a.front = true; a.starters.add(parent);
        const c = this.classOf(parent); if (c) a.inherit = c;
        const src = this.recent.get(parent) ?? this.asks.get(keyOf("post", parent)); if (src) for (const m of src.mints) if (a.mints.size < MAX_MINTS) a.mints.add(m);
      }
      a.cls = this.#cls(a);
      if (a.mints.size >= 2 || a.starters.size >= 2) this.c.shared++;
      if (this.asks.size >= this.max && !this.#dropOldestLow()) { this.c.dropped++; return "busy"; }
      // shadow: the virtual clock of an empty line starts again at this ask (lib/xposts.mjs caught it up first)
      if (this.mode === "shadow" && !this.asks.size && this.v.next < at) this.v.next = at;
      this.asks.set(key, a); this.#count(a, 1); this.#place(a);
      if (type === "post") for (const m of a.mints) this.byMint.set(m, key);
      if (this.#cappedAsk(a)) this.#toFloor(a);
      this.c.asked[type === "link" ? "link" : `p${a.cls}`]++;
      return "ok";
    });
  }
  #merge(a, { mint, pair, from, parent }) {
    const was = a.cls, shared = a.mints.size >= 2 || a.starters.size >= 2;
    if (mint && !a.mints.has(mint) && a.mints.size < MAX_MINTS) { a.mints.add(mint); if (a.type === "post") this.byMint.set(mint, a.key); if (this.hotSet.has(mint)) a.hot = true; }
    if (pair) a.pair = true;
    if (from === "new" || from === "reserve") a.lane = true;
    if (parent && a.type === "post" && !a.starters.has(parent) && a.starters.size < MAX_MINTS) {
      a.starters.add(parent); const c = this.classOf(parent); if (c && (!a.inherit || c < a.inherit)) a.inherit = c;
    }
    if (!shared && (a.mints.size >= 2 || a.starters.size >= 2)) this.c.shared++;
    this.#reclass(a, was);
    if (mint && this.capped.has(mint)) this.#toFloor(a);
  }
  #cappedAsk(a) { if (a.type !== "post" || a.cls !== 4 || !this.capped.size) return false; for (const m of a.mints) if (this.capped.has(m)) return true; return false; }
  /** A P4 post ask joins the floor lane (once per placement); the stack is rebuilt from its live entries past 2 x max. */
  #toFloor(a) {
    if (a.type !== "post" || a.cls !== 4 || a.done || a.floorSeq === a.seq) return false;
    a.floorSeq = a.seq; const f = this.floorLane; f.list.push({ a, s: a.seq }); this.c.floorLane++;
    if (f.list.length > 2 * Math.max(this.max, 64)) f.list = f.list.filter((x) => !x.a.done && x.a.seq === x.s && x.a.cls === 4);
    return true;
  }
  #reclass(a, was) {
    const c = this.#cls(a);
    if (c >= was) return;
    this.#count(a, -1); a.cls = c; this.#count(a, 1); this.#place(a); this.c.promoted++;
  }
  /** The oldest waiting P4 post is dropped (counted); false when none waits. */
  #dropOldestLow() {
    const l = this.main[4];
    while (l.head < l.list.length) {
      const { a, s } = l.list[l.head++];
      if (a.done || a.seq !== s) continue;
      this.#gone(a); this.c.dropped++; if (this.capState.lo) this.c.capRefused[this.capState.lo]++;
      this.#compact(l);
      return true;
    }
    return false;
  }
  #compact(l) { if (l.head > 1024 && l.head * 2 > l.list.length) { l.list = l.list.slice(l.head); l.head = 0; } }
  /** Takes `id`'s ask out of the line (a full-priority ask took it over); true when one waited. */
  remove(id, type = "post") {
    const a = this.asks.get(keyOf(type, id));
    if (!a) return false;
    this.#gone(a); this.c.refusedFull++;
    return true;
  }
  /** `mint` is being bought now (the trend gate passed it, or let it in early): its waiting post moves to P2, and its words, when they come, are filed P2. */
  hot(mint) {
    return this.#slice(() => {
      if (this.mode === "off" || typeof mint !== "string") return false;
      this.hotSet.delete(mint); this.hotSet.set(mint, this.now());
      if (this.hotSet.size > HOT_MAX) this.hotSet.delete(this.hotSet.keys().next().value);
      const a = this.asks.get(this.byMint.get(mint));
      if (!a || a.done) return false;
      const was = a.cls; a.hot = true; this.#reclass(a, was);
      return true;
    });
  }
  isHot(mint) { return this.hotSet.has(mint); }
  /**
   * The indexer saw `mint` at a market cap of `usd` (USD; lib/indexer.mjs, once a watched launch crosses the floor): at or
   * past the floor, its waiting P4 post (and the one its words bring later) joins the floor lane. True when one moved.
   */
  cap(mint, usd) {
    return this.#slice(() => {
      if (this.mode === "off" || typeof mint !== "string" || !(this.floor > 0) || !(usd >= this.floor)) return false;
      if (!this.capped.has(mint)) { this.capped.set(mint, this.now()); if (this.capped.size > HOT_MAX) this.capped.delete(this.capped.keys().next().value); }
      const a = this.asks.get(this.byMint.get(mint));
      return !!a && this.#toFloor(a);
    });
  }

  /** The first live, unexpired entry of a FIFO lane (expired ones are counted and dropped on the way), or null. */
  #first(l, t) {
    while (l.head < l.list.length) {
      const { a, s } = l.list[l.head];
      if (a.done || a.seq !== s) { l.head++; continue; }
      if (this.#expired(a, t)) { l.head++; this.#expire(a); continue; }
      this.#compact(l);
      return a;
    }
    if (l.head) { l.list = []; l.head = 0; }
    return null;
  }
  /** P4: the newest live entry at or past the floor (dead and expired ones at the newest end are popped). */
  #newestLow(t) {
    const l = this.main[4];
    // the oldest end ages out first (expiry is by the time of the first ask)
    while (l.head < l.list.length) {
      const { a, s } = l.list[l.head];
      if (a.done || a.seq !== s) { l.head++; continue; }
      if (this.#expired(a, t)) { l.head++; this.#expire(a); continue; }
      break;
    }
    while (l.list.length > l.head) {
      const { a, s } = l.list[l.list.length - 1];
      if (a.done || a.seq !== s) { l.list.pop(); continue; }
      if (this.#expired(a, t)) { l.list.pop(); this.#expire(a); continue; }
      break;
    }
    this.#compact(l);
    const backed = this.asks.size > this.backlog;
    if (backed) {
      // the launches seen at or past the floor first, newest on top
      const f = this.floorLane.list;
      while (f.length) {
        const { a, s } = f[f.length - 1];
        if (a.done || a.seq !== s || a.cls !== 4) { f.pop(); continue; }
        if (this.#expired(a, t)) { f.pop(); this.#expire(a); continue; }
        this.c.floorTaken++;
        return a;
      }
    }
    let looked = 0;
    for (let i = l.list.length - 1; i >= l.head && looked < FLOOR_SCAN; i--) {
      const { a, s } = l.list[i];
      if (a.done || a.seq !== s) continue;
      looked++;
      if (backed && !this.#atFloor(a)) { if (!a.floorHeld) { a.floorHeld = true; this.c.floorHeld++; } continue; }
      return a;
    }
    return null;
  }
  #atFloor(a) {
    if (!a.mints.size) return false; // a page's own low read (no launch) waits behind the launches while backed up
    if (!(this.floor > 0) || typeof this.capOf !== "function") return true;
    for (const m of a.mints) if (this.capped.has(m)) return true;
    for (const m of a.mints) { let cap = null; try { cap = this.capOf(m); } catch { cap = null; } if (cap >= this.floor) return true; }
    return false;
  }
  /**
   * The next ask to read at time `t`, taken out of the line, or null. `allow`: `{ hi, lo }` null when the class tier may
   * read, else the cap that stops it ("daily" | "newDaily"); `link` false while the link reads are paused.
   */
  take(t = this.now(), allow = {}) {
    return this.#slice(() => {
      if (this.mode === "off") return null;
      this.capState = { hi: allow.hi ?? null, lo: allow.lo ?? null };
      for (const c of CLASSES) {
        const blocked = c <= 2 ? allow.hi : allow.lo;
        // a capped class reads nothing; its oldest asks still age out (counted in capRefused)
        if (blocked) { this.#first(this.links[c], t); this.#first(this.front[c], t); this.#first(this.main[c], t); continue; }
        let a = allow.link === false ? null : this.#first(this.links[c], t);
        if (!a) a = this.#first(this.front[c], t);
        if (!a) a = c < 4 ? this.#first(this.main[c], t) : this.#newestLow(t);
        if (a) return this.#took(a, t);
      }
      return null;
    });
  }
  #took(a, t) {
    this.#gone(a);
    if (a.type === "link") this.c.taken.link++;
    else {
      this.c.taken[`p${a.cls}`]++;
      const w = this.waits[a.cls]; w.push(Math.max(0, t - a.at)); if (w.length > WAIT_RING) w.splice(0, w.length - WAIT_RING);
      this.recent.delete(a.id); this.recent.set(a.id, { cls: a.cls, mints: [...a.mints].slice(0, MAX_MINTS) });
      if (this.recent.size > RECENT_MAX) this.recent.delete(this.recent.keys().next().value);
    }
    return a;
  }
  /** Whether a post of this id went through the line (waiting, or taken lately). */
  knows(id) { return this.asks.has(keyOf("post", id)) || this.recent.has(id); }

  // ---------------------------------------------------------------- shadow: the virtual clock
  #vDay(t) { const d = Math.floor(t / DAY_MS); if (d !== this.v.day) { this.v.day = d; this.v.all = 0; this.v.lo = 0; } }
  /** The caps as "on" would apply them to the virtual day's reads. */
  #vAllow(t, linkPausedUntil) {
    this.#vDay(t);
    const hiCap = this.daily > 0 && this.v.all >= this.daily - this.reserve;
    const hi = hiCap ? "daily" : null;
    const lo = hiCap ? "daily" : this.newDaily > 0 && this.v.lo >= this.newDaily ? "newDaily" : null;
    return { hi, lo, link: !(linkPausedUntil > t) };
  }
  /**
   * shadow: one virtual read per `gapMs` up to `now`, none while the real line is paused (`pausedUntil`); the slots the
   * real full-priority sends took (fullSent) are not the line's. Returns the virtual takes made.
   */
  advance(now = this.now(), { pausedUntil = 0, linkPausedUntil = 0 } = {}) {
    if (this.mode !== "shadow") return 0;
    return this.#slice(() => {
      let t = Math.max(this.v.next, 0), n = 0;
      while (this.asks.size && n < ADVANCE_MAX) {
        if (t < pausedUntil) t = pausedUntil;
        if (t > now) break;
        const a = this.take(t, this.#vAllow(t, linkPausedUntil));
        if (!a) { if (t < now) { t = now; continue; } break; } // nothing it may read at that slot: looked at again now (asks age out), then idle
        this.#vDay(t); this.v.all++; if (a.cls >= 3 && a.mints.size) this.v.lo++;
        n++; t += this.gapMs;
      }
      this.v.next = Math.max(t, this.v.next);
      return n;
    });
  }
  /** shadow: a real full-priority read was sent at `t`: that slot is not the line's, and it counts toward the virtual day. */
  fullSent(t = this.now()) {
    if (this.mode !== "shadow") return;
    this.#vDay(t); this.v.all++;
    this.v.next = Math.max(this.v.next, t) + this.gapMs;
  }
  snapshot(now = this.now()) {
    const waitS = {};
    for (const c of CLASSES) { const w = this.waits[c]; waitS[`p${c}`] = w.length ? { n: w.length, p50: r1(pct(w, 0.5) / 1000), p90: r1(pct(w, 0.9) / 1000), max: r1(Math.max(...w) / 1000) } : null; }
    const mins = this.minutes;
    this.#vDay(now);
    return {
      mode: this.mode, waiting: { p1: this.n[1], p2: this.n[2], p3: this.n[3], p4: this.n[4], link: this.nLink },
      asked: { ...this.c.asked }, taken: { ...this.c.taken }, waitS,
      newIdsPerMin: { last: mins.length ? mins[mins.length - 1] : null, now: this.minuteN, p50: mins.length ? pct(mins, 0.5) : null, max: mins.length ? Math.max(...mins) : null, minutes: mins.length },
      shared: this.c.shared, promoted: this.c.promoted, floorHeld: this.c.floorHeld, expired: this.c.expired, dropped: this.c.dropped, capRefused: { ...this.c.capRefused },
      wouldReadToday: this.mode === "shadow" ? this.v.all : null, seededFrom: this.seededFrom ? { ...this.seededFrom } : null, floorLane: this.c.floorLane, floorTaken: this.c.floorTaken, capped: this.capped.size, cachedAtAsk: this.c.cachedAtAsk, from: { ...this.c.from }, tookOver: this.c.refusedFull, closeSends: this.c.closeSends,
      hot: this.hotSet.size, max: this.max, backlog: this.backlog, floor: this.floor,
      longestSliceMs: r1(this.longestSliceMs), slicesOver50: this.slicesOver50,
    };
  }
}
