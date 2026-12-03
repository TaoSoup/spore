// Story identity (docs/STORY-LINKS-SPEC.md P3, STORY_LINKS=on): a Discover story keeps one id ("s:<id>", the card's
// `sid`) across builds and restarts, kept in sqlite (tables stories, story_members, story_ents; lib/db.mjs).
//
// assign(cards) matches the build's cards to stories as a whole (#plan), never card by card in isolation:
// 0. own key: a card whose key starts with one of KEY_PINNED ("n:<narrative id>") owns ONE story per key: it takes the
//    live story it was built under last (the most recent live row with that key, any age the 7-day keep holds), whatever
//    its coins did since; other live rows with that key (duplicates from before) are folded into it (merged_into, their
//    members moved, their header carried when the kept row has none, the earliest first_at kept so the story's start
//    does not move later). The coins decide only for a key with no row.
// 1. moved whole: a live story with MORE than half of its live members (story_members, seen in the last MEMBER_S) in
//    one card resolves to that card. When two or more resolve to one card, the oldest (first_at, then id) survives and
//    the others get `merged_into` it (a merge); a card placed by its key in step 0 keeps its own story and takes these
//    in as merges, carried like step 0's folds (header, earliest first_at, members). One stray coin of a story never
//    merges it: it is not half of it.
// 2. else by plurality: the remaining (card, story) pairs by the number of the card's coins that are members of the
//    story, most first (ties: the larger card, the older story), each card and each story taken once. A story whose
//    coins went to two cards stays with the card holding most of them (the larger part keeps the id); the other card is
//    a split part (counted once: from then on those coins are members of its own story).
// 2b. else (any card) the most recent live story built under the card's own key in the last KEY_WINDOW_S that no card
//    took: a post / burst / group card that comes back with new coins keeps its row, even when another card now holds
//    some of its old coins (step 3's guard would give it a new row each time, the duplicates this step stops). After
//    plurality, so a card whose coins were refiled elsewhere does not pull them back (coins are never sticky; they
//    follow the grouping). Only new same-key duplicates of these keys are prevented: older duplicate rows
//    of a post key are not folded (they age out after STORY_KEEP_S).
// 3. else a story that carries one of the card's specific named things (story_ents), was seen in the last ENT_WINDOW_S
//    (co-active within 36 h), and is no candidate of any card in this build (a continuing story on the page keeps its
//    id even when a larger card shares its thing: the guard may have kept the two apart).
// 4. else a new story.
// A split therefore only happens because the grouping made two cards, which it does only when the linking evidence
// went (lib/stories.mjs head 6). Guests placed by name are never members. `peekAll` runs the same plan read only (the
// 1h and 24h builds): no two cards get one id, and a card with no story of its own gets none.
//
// Rows are changed in memory and written in one transaction at most every FLUSH_MS, and only by the caller that asks
// for it (the default 5-minute build). On start the rows of the last week are read back; `memoryRows` gives
// lib/story-memory.mjs what it needs to start where it was (cards, heads, shown posts, first-placed times, holds).
// Retention: members not seen for MEMBER_S, stories (and their named things) not seen for STORY_KEEP_S, shadow diffs
// after DIFF_KEEP_S, trimmed at most once an hour.

/** A member coin counts for its story this long after it was last in its card (s). */
export const MEMBER_S = 48 * 3600;
/** A story carrying a named thing takes a new card with that thing when it was seen this recently (s). */
export const ENT_WINDOW_S = 36 * 3600;
/** Card keys with these prefixes own one story per key (step 0: kept whatever the coins do; duplicates folded in). */
export const KEY_PINNED = ["n:"];
/** Any other card takes back an unclaimed story built under its own key when it was seen this recently (s; step 2b). */
export const KEY_WINDOW_S = 36 * 3600;
/** Stories, and diffs, are kept this long after they were last seen (s). */
export const STORY_KEEP_S = 7 * 86_400, DIFF_KEEP_S = 14 * 86_400;
/** Writes at most this often (ms); trims at most this often (ms). */
export const FLUSH_MS = 60_000, TRIM_MS = 3_600_000;

const parse = (s) => { if (s == null) return null; if (typeof s !== "string") return s; try { return JSON.parse(s); } catch { return null; } };
const json = (v) => (v == null ? null : JSON.stringify(v));

export class StoryIds {
  /** `db`: lib/db.mjs Db (null: memory only, tests). `now` (ms) injectable. */
  constructor({ db = null, now = Date.now, log = console } = {}) {
    this.db = db; this.now = now; this.log = log;
    this.stories = new Map(); // id → { id, key, firstAt, lastAt, labelAt, head, postId, lead, mergedInto, title, claim, headerHash, headerAt, headerBy, headerBasis }
    this.members = new Map(); // mint → { storyId, how, ref, since, seen, hold }
    this.ents = new Map(); // entity id → Map<story id, seen>
    this.dirty = { stories: new Set(), members: new Set(), ents: new Set() };
    this.nextId = 1; this.flushedAt = 0; this.trimmedAt = 0;
    this.stats = { assigned: 0, created: 0, merges: 0, folds: 0, keyed: 0, splits: 0, flushed: 0, lastFlushMs: null, errors: 0, loaded: 0 };
    this.#load();
  }

  #load() {
    if (!this.db?.storiesSince) return;
    const nowS = Math.floor(this.now() / 1000);
    try {
      this.nextId = (this.db.storiesMaxId() ?? 0) + 1;
      for (const r of this.db.storiesSince(nowS - STORY_KEEP_S)) this.stories.set(r.id, { ...r, head: parse(r.head), headerBasis: parse(r.headerBasis) });
      for (const m of this.db.storyMembersSince(nowS - MEMBER_S)) this.members.set(m.mint, { storyId: m.storyId, how: m.how, ref: m.ref, since: m.since, seen: m.seen, hold: parse(m.hold) });
      for (const e of this.db.storyEntsSince(nowS - STORY_KEEP_S)) { let s = this.ents.get(e.entityId); if (!s) this.ents.set(e.entityId, s = new Map()); s.set(e.storyId, e.seen); }
      this.stats.loaded = this.stories.size;
    } catch (e) { this.stats.errors++; this.log.warn?.(`story-ids: not loaded (${e?.code ?? e?.message ?? "error"}); stories start afresh`); }
  }

  /** The live story of id `id` (a merged one's survivor), or null. */
  #live(id) {
    let s = this.stories.get(id), n = 0;
    while (s && s.mergedInto != null && n++ < 32) s = this.stories.get(s.mergedInto);
    return s && s.mergedInto == null ? s : null;
  }
  /** The live story a member coin counts for at `nowS`, or null. */
  #storyOfMint(mint, nowS) {
    const m = this.members.get(mint);
    return m && nowS - m.seen <= MEMBER_S ? this.#live(m.storyId) : null;
  }
  static #mintsOf(card) {
    const out = [];
    for (const r of card?.coins ?? []) { out.push([r.mint, r]); for (const cp of r.copies ?? []) out.push([cp.mint, r]); }
    return out;
  }
  /** Member counts per live story of a card's coins (guests by name not counted). */
  #candidates(card, nowS) {
    const c = new Map();
    for (const [mint, r] of StoryIds.#mintsOf(card)) {
      if (r.why?.how === "name" || r.byName) continue;
      const s = this.#storyOfMint(mint, nowS);
      if (s) c.set(s.id, (c.get(s.id) ?? 0) + 1);
    }
    return c;
  }
  /** Live members per live story at `nowS` (story id -> count), for the stories in `ids` only. */
  #sizes(ids, nowS) {
    const n = new Map();
    if (!ids.size) return n;
    for (const m of this.members.values()) {
      if (nowS - m.seen > MEMBER_S) continue;
      const s = this.#live(m.storyId);
      if (s && ids.has(s.id)) n.set(s.id, (n.get(s.id) ?? 0) + 1);
    }
    return n;
  }

  /** Whether a card key owns one story per key (KEY_PINNED). */
  static pinned(key) { return typeof key === "string" && KEY_PINNED.some((p) => key.startsWith(p)); }
  /** Live stories per key, most recently built first (lastAt, then the higher id): one pass over the rows. */
  #byKey() {
    const m = new Map();
    for (const s of this.stories.values()) {
      if (s.mergedInto != null || s.key == null) continue;
      let a = m.get(s.key); if (!a) m.set(s.key, a = []); a.push(s);
    }
    for (const a of m.values()) if (a.length > 1) a.sort((x, y) => y.lastAt - x.lastAt || y.id - x.id);
    return m;
  }

  /**
   * The matching of the head of the file, read only: `{ sidOf: story id or null (a new story) per card, merges: [[story
   * id, into id]] (folds included), folds: [[story id, into id]] (same-key duplicates, step 0), carry: [[story id, into
   * id]] (the folds plus step 1's merges into a row placed by its key: header and first_at carried), keyed: cards placed by
   * their key (0 and 2b), splits: [ids of stories taken by one card while another card holds coins of them] }`.
   */
  #plan(list, nowS, entsOf) {
    const cand = list.map((c) => this.#candidates(c, nowS));
    const all = new Set();
    for (const c of cand) for (const id of c.keys()) all.add(id);
    const size = this.#sizes(all, nowS);
    const older = (x, y) => this.stories.get(x).firstAt - this.stories.get(y).firstAt || x - y;
    const claimed = new Map(), sidOf = new Array(list.length).fill(null), merged = new Map(), folds = [], carry = [];
    const byKey = this.#byKey(), seenKey = new Set();
    let keyed = 0;
    // 0. own key: a pinned key takes the story it was built under last; its other live rows fold into that one
    list.forEach((card, ci) => {
      if (!StoryIds.pinned(card?.key) || seenKey.has(card.key)) return;
      seenKey.add(card.key);
      const rows = byKey.get(card.key);
      if (!rows?.length) return;
      sidOf[ci] = rows[0].id; claimed.set(rows[0].id, ci); keyed++;
      for (const s of rows.slice(1)) { merged.set(s.id, rows[0].id); claimed.set(s.id, ci); folds.push([s.id, rows[0].id]); }
    });
    // 1. moved whole: more than half of the story's live members are in this card (so at most one card per story); a
    // card placed by its key keeps its story and takes the whole-moved ones in as merges
    list.forEach((_, ci) => {
      const whole = [...cand[ci]].filter(([id, n]) => !claimed.has(id) && n * 2 > (size.get(id) ?? n)).map(([id]) => id).sort(older);
      if (!whole.length) return;
      const pin = sidOf[ci] != null, into = sidOf[ci] ?? whole[0];
      if (!pin) { sidOf[ci] = into; claimed.set(into, ci); }
      for (const id of whole) if (id !== into) { merged.set(id, into); claimed.set(id, ci); if (pin) carry.push([id, into]); }
    });
    // 2. by plurality, over what is left
    const pairs = [];
    list.forEach((_, ci) => { if (sidOf[ci] == null) for (const [id, n] of cand[ci]) if (!claimed.has(id)) pairs.push([ci, id, n]); });
    pairs.sort((a, b) => b[2] - a[2] || (list[b[0]].coinsN ?? 0) - (list[a[0]].coinsN ?? 0) || older(a[1], b[1]) || a[0] - b[0]);
    for (const [ci, id] of pairs) if (sidOf[ci] == null && !claimed.has(id)) { sidOf[ci] = id; claimed.set(id, ci); }
    // 2b. the card's own key: the most recent unclaimed live row built under it within KEY_WINDOW_S
    list.forEach((card, ci) => {
      if (sidOf[ci] != null || card?.key == null) return;
      const s = (byKey.get(card.key) ?? []).find((r) => !claimed.has(r.id) && nowS - r.lastAt <= KEY_WINDOW_S);
      if (s) { sidOf[ci] = s.id; claimed.set(s.id, ci); keyed++; }
    });
    // 3. a specific named thing, from stories no card of this build holds coins of (larger cards first)
    const order = list.map((_, i) => i).sort((a, b) => (list[b].coinsN ?? 0) - (list[a].coinsN ?? 0) || a - b);
    for (const ci of order) {
      if (sidOf[ci] != null) continue;
      let ents = [];
      try { ents = entsOf(list[ci]) ?? []; } catch { ents = []; }
      const near = [];
      for (const e of ents) for (const [id] of this.ents.get(e) ?? []) { const t = this.#live(id); if (t && !claimed.has(t.id) && !all.has(t.id) && nowS - t.lastAt <= ENT_WINDOW_S) near.push(t.id); }
      if (near.length) { const id = near.sort(older)[0]; sidOf[ci] = id; claimed.set(id, ci); }
    }
    // splits: a card that starts a new story while coins of it are members of a story another card took (a coin that
    // moved into a card with a story of its own is no split)
    const splits = new Set();
    list.forEach((_, ci) => { if (sidOf[ci] == null) for (const id of cand[ci].keys()) if (!merged.has(id) && claimed.has(id) && claimed.get(id) !== ci) splits.add(id); });
    return { sidOf, merges: [...merged], folds, carry: [...folds, ...carry], keyed, splits: [...splits] };
  }

  /** The id a card would get, read only: `peekAll([card])[0]`. */
  peek(card, nowS = Math.floor(this.now() / 1000)) { return this.peekAll([card], nowS)[0]; }
  /**
   * The ids the cards of another timeframe's build would get, read only (no new story, nothing recorded): "s:<id>" per
   * card, or null for a card with no live story of its own. No two cards get one id.
   */
  peekAll(cards, nowS = Math.floor(this.now() / 1000), { entsOf = () => [] } = {}) {
    const { sidOf } = this.#plan(cards ?? [], nowS, entsOf);
    return sidOf.map((id) => (id == null ? null : `s:${id}`));
  }

  /**
   * Gives each card its story (`card.sid = "s:<id>"`) and records it: see the head of the file. `entsOf(card)`: the
   * specific named things its coins carry (entity ids); `cardMemo(key)`: the story memory's card entry (`{ head, labelAt,
   * postId, lead }`) or null; `coinMemo(mint)`: the memory's coin entry (the hold: `{ how, ref, nid, postId, parent,
   * nids?, eid? }`) or null; `flush`: write the dirty rows when FLUSH_MS has passed (the default build only).
   */
  assign(cards, nowS = Math.floor(this.now() / 1000), { entsOf = () => [], cardMemo = () => null, coinMemo = () => null, flush = true } = {}) {
    const list = cards ?? [];
    const { sidOf, merges, folds, carry, keyed, splits } = this.#plan(list, nowS, entsOf);
    list.forEach((card, ci) => {
      if (sidOf[ci] != null) return;
      const s = { id: this.nextId++, key: card.key, firstAt: nowS, lastAt: nowS, labelAt: nowS, head: null, postId: null, lead: null, mergedInto: null, title: null, claim: null, headerHash: null, headerAt: null, headerBy: null, headerBasis: null };
      this.stories.set(s.id, s); this.stats.created++; sidOf[ci] = s.id;
    });
    for (const [id, into] of merges) { const o = this.stories.get(id); if (o && o.mergedInto == null) { o.mergedInto = into; this.dirty.stories.add(o.id); this.stats.merges++; } }
    if (carry.length) this.#fold(carry);
    this.stats.folds += folds.length;
    this.stats.splits += splits.length; this.stats.keyed += keyed;
    list.forEach((card, ci) => {
      const s = this.stories.get(sidOf[ci]);
      let memo = null;
      try { memo = cardMemo(card.key) ?? null; } catch { memo = null; }
      s.key = card.key; s.lastAt = nowS;
      if (memo) { s.head = memo.head ?? s.head; s.labelAt = memo.labelAt ?? s.labelAt; s.postId = memo.postId ?? null; s.lead = memo.lead ?? s.lead; }
      this.dirty.stories.add(s.id);
      for (const [mint, r] of StoryIds.#mintsOf(card)) {
        if (r.why?.how === "name" || r.byName) continue;
        const had = this.members.get(mint);
        let hold = null;
        try { hold = coinMemo(mint) ?? null; } catch { hold = null; }
        this.members.set(mint, { storyId: s.id, how: r.why?.how ?? "held", ref: r.why?.ref ?? null, since: had && this.#live(had.storyId)?.id === s.id ? had.since : nowS, seen: nowS, hold });
        this.dirty.members.add(mint);
      }
      let ents = [];
      try { ents = entsOf(card) ?? []; } catch { ents = []; }
      for (const e of ents) { let m = this.ents.get(e); if (!m) this.ents.set(e, m = new Map()); m.set(s.id, nowS); this.dirty.ents.add(`${e}|${s.id}`); }
      card.sid = `s:${s.id}`;
      this.stats.assigned++;
    });
    if (flush) this.flush(nowS);
    return list.map((c) => c.sid);
  }

  /**
   * Step 0's folds and step 1's merges into a row placed by its key, once merged_into is set: the absorbed rows' members
   * move to the kept row (members of a merged row count for its survivor anyway; this keeps the stored rows plain), the
   * kept row starts at the earliest first_at of them all (the kept row is the newest built, so its own start can be
   * later: startedOf would move and drop child labels, lib/story-links.mjs), and when the kept row has no header (no
   * title) it takes the most recent one of the rows absorbed into it.
   */
  #fold(folds) {
    const into = new Map(folds), best = new Map();
    for (const [id, keep] of folds) {
      const s = this.stories.get(id), k = this.stories.get(keep);
      if (!s || !k) continue;
      if (s.firstAt != null && (k.firstAt == null || s.firstAt < k.firstAt)) { k.firstAt = s.firstAt; this.dirty.stories.add(k.id); }
      if (s.title && (!best.has(keep) || (best.get(keep).headerAt ?? 0) < (s.headerAt ?? 0))) best.set(keep, s);
    }
    for (const [keep, s] of best) {
      const k = this.stories.get(keep);
      if (!k || k.title) continue;
      k.title = s.title; k.claim = s.claim; k.headerHash = s.headerHash; k.headerAt = s.headerAt; k.headerBy = s.headerBy; k.headerBasis = s.headerBasis;
      this.dirty.stories.add(k.id);
    }
    for (const [mint, m] of this.members) { const k = into.get(m.storyId); if (k != null) { m.storyId = k; this.dirty.members.add(mint); } }
  }

  /** When the story holding `mint` began (unix s), or null (a child label's start: lib/story-links.mjs). */
  startedOf(mint, nowS = Math.floor(this.now() / 1000)) { return this.#storyOfMint(mint, nowS)?.firstAt ?? null; }
  /** The live story of "s:<id>" (or a number), or null. */
  story(sid) { const id = typeof sid === "string" ? Number(sid.replace(/^s:/, "")) : sid; return Number.isInteger(id) ? this.#live(id) : null; }
  /** Stores a story's header (lib/story-headers.mjs): `{ title, claim, hash, by, basis }` at `at` (unix s). */
  setHeader(sid, { title = null, claim = null, hash = null, by = null, basis = null, at = Math.floor(this.now() / 1000) } = {}) {
    const s = this.story(sid);
    if (!s) return false;
    s.title = title; s.claim = claim; s.headerHash = hash; s.headerBy = by; s.headerBasis = basis; s.headerAt = at;
    this.dirty.stories.add(s.id);
    return true;
  }

  /**
   * What lib/story-memory.mjs StoryMemory.load takes: the live stories seen in the last `withinS` (one per key, the most
   * recent) with a head, and their members seen in the same window with a hold.
   */
  memoryRows(nowS = Math.floor(this.now() / 1000), withinS = 3_600) {
    const byKey = new Map();
    for (const s of this.stories.values()) {
      if (s.mergedInto != null || !s.head || nowS - s.lastAt > withinS) continue;
      const had = byKey.get(s.key);
      if (!had || had.lastAt < s.lastAt) byKey.set(s.key, s);
    }
    const ids = new Map([...byKey.values()].map((s) => [s.id, s]));
    const cards = [...byKey.values()].map((s) => ({ key: s.key, firstAt: s.firstAt, labelAt: s.labelAt, seenAt: s.lastAt, head: s.head, postId: s.postId, lead: s.lead }));
    const coins = [];
    for (const [mint, m] of this.members) {
      const s = ids.get(m.storyId);
      if (!s || !m.hold || nowS - m.seen > withinS) continue;
      coins.push({ mint, key: s.key, ...m.hold, at: m.since, seenAt: m.seen });
    }
    return { cards, coins };
  }

  /** Writes the dirty rows in one transaction when FLUSH_MS has passed (`force`: now); trims once an hour. */
  flush(nowS = Math.floor(this.now() / 1000), { force = false } = {}) {
    const t = this.now();
    if (!this.db?.storiesFlush) { this.dirty.stories.clear(); this.dirty.members.clear(); this.dirty.ents.clear(); return 0; }
    if (!force && t - this.flushedAt < FLUSH_MS) return 0;
    this.flushedAt = t;
    const stories = [...this.dirty.stories].map((id) => this.stories.get(id)).filter(Boolean).map((s) => ({ ...s, head: json(s.head), headerBasis: json(s.headerBasis) }));
    const members = [...this.dirty.members].map((mint) => { const m = this.members.get(mint); return m ? { mint, ...m, hold: json(m.hold) } : null; }).filter(Boolean);
    const ents = [...this.dirty.ents].map((k) => { const [e, s] = k.split("|").map(Number); const seen = this.ents.get(e)?.get(s); return seen == null ? null : { entityId: e, storyId: s, seen }; }).filter(Boolean);
    let n = 0;
    const t0 = performance.now();
    try {
      n = this.db.storiesFlush({ stories, members, ents });
      this.dirty.stories.clear(); this.dirty.members.clear(); this.dirty.ents.clear();
      this.stats.flushed += n; this.stats.lastFlushMs = Math.round((performance.now() - t0) * 100) / 100;
    } catch (e) { this.stats.errors++; this.log.warn?.(`story-ids: not written (${e?.code ?? e?.message ?? "error"}); tried again in ${FLUSH_MS / 1000} s`); }
    if (t - this.trimmedAt >= TRIM_MS) { this.trimmedAt = t; this.trim(nowS); }
    return n;
  }

  /** Forgets (and deletes) what ran out at `nowS`: the head of the file. */
  trim(nowS = Math.floor(this.now() / 1000)) {
    for (const [mint, m] of this.members) if (nowS - m.seen > MEMBER_S) { this.members.delete(mint); this.dirty.members.delete(mint); }
    for (const [id, s] of this.stories) if (nowS - s.lastAt > STORY_KEEP_S) { this.stories.delete(id); this.dirty.stories.delete(id); }
    for (const [e, m] of this.ents) { for (const [id, seen] of m) if (nowS - seen > STORY_KEEP_S) m.delete(id); if (!m.size) this.ents.delete(e); }
    try { return this.db?.storiesTrim?.({ membersS: nowS - MEMBER_S, storiesS: nowS - STORY_KEEP_S, diffsS: nowS - DIFF_KEEP_S }) ?? null; }
    catch (e) { this.stats.errors++; this.log.warn?.(`story-ids: trim failed (${e?.code ?? e?.message ?? "error"})`); return null; }
  }

  /** Health: `{ stories, live, members, merges, splits, flushed, lastFlushMs, ... }`. */
  snapshot() {
    let live = 0;
    for (const s of this.stories.values()) if (s.mergedInto == null) live++;
    return { stories: this.stories.size, live, members: this.members.size, waiting: this.dirty.stories.size + this.dirty.members.size + this.dirty.ents.size, ...this.stats };
  }
}
