// Story updates (docs/STORY-UPDATES-SPEC.md, NARRATIVE_UPDATES=on): a long-running narrative's dated developments,
// recorded by code from its filings (never by the model), so a Discover card can say what happened most recently,
// when, how many coins it brought and what was known before.
//
// - The rule (planUpdates, and StoryUpdates.noteFiling live, the same rule): a narrative's first filing opens its origin
//   update (coins 1). A filing whose narrative's previous filing is older than UPDATE_GAP_S starts a WAVE; the wave
//   writes its update row once it holds 2 distinct coins (foldOf: the same ticker, else name, twice counts once); until
//   then its coins count on the update before it (so a wave that never reaches 2 is folded into it, as the rebuild
//   folds it). Any other filing raises the latest update's `coins`. An update's post is the earliest linked post (X
//   post ids are time-ordered) among its own wave's coins; its lead coin the wave's first.
// - Rows: lib/db.mjs story_updates (keyed by the card key "n:<id>"); waves not yet written live in memory (a restart
//   continues the latest update: a filing inside the gap raises it, after the wave a restart dropped is taken up again
//   from the stored filings since that update began, trailingWave). Filings are timed as filed: a quorum agreement's
//   time (coin_tags.filed_at), else the read's (tagged_at).
// - Text: the stored post line (post_lines) of the update's post when there is one; else filled when a card is built
//   (the lead coin's post line, else the lead coin's own story line; no model call); a header rewritten for the update
//   writes its checked claim onto it (by "header", lib/story-headers.mjs).
// Facts only: times, counts, who posted. Never throws out of a filing.
import { postOf } from "./narrative.mjs";

/** A filing this long after the narrative's previous one starts a wave (s; the same as CONTINUE_OLD_S). */
export const UPDATE_GAP_S = 6 * 3_600;
/** Distinct coins a wave needs before it is written as an update. */
export const WAVE_MIN = 2;
/** Earlier updates a card carries at most; the card shows updates only from UPDATES_MIN on. */
export const EARLIER_MAX = 4, UPDATES_MIN = 2;
/** Start-up backfill: narratives filed or listed within BACKFILL_S, BACKFILL_BATCH a step, a step every BACKFILL_EVERY_MS. */
export const BACKFILL_S = 7 * 86_400, BACKFILL_BATCH = 10, BACKFILL_EVERY_MS = 250, BACKFILL_MAX = 5_000;
/** A card's updates are read again after MEMO_MS (or at once after a write); a text fill is tried again after TEXT_RETRY_MS. */
export const MEMO_MS = 30_000, TEXT_RETRY_MS = 300_000, MEMO_MAX = 2_000;
/** Narratives remembered as looked at for an unwritten wave after a restart (#resume; an evicted one is looked at again). */
export const RESUMED_MAX = 10_000;
/** A coin counts as part of the latest update when it was tagged at most this long before the update began (a quorum
 * agreement files a coin minutes after its first read, which is the coin's tagged_at). */
export const LATEST_SLACK_S = 3_600;

export const updateKey = (id) => `n:${id}`;

/** What folds a coin with its copies for a wave's distinct count: its ticker, else its name (trimmed, any case), else its mint. */
export function foldOf({ mint, symbol, name } = {}) {
  const s = typeof symbol === "string" ? symbol.trim().toLowerCase() : "";
  if (s) return `s:${s}`;
  const n = typeof name === "string" ? name.trim().toLowerCase() : "";
  return n ? `n:${n}` : `m:${mint ?? ""}`;
}

const isPid = (p) => typeof p === "string" && /^\d{1,19}$/.test(p);
/** The earlier of two X post ids (snowflakes: a smaller id is an earlier post); either may be null. */
export function earlierPost(a, b) {
  if (!isPid(a)) return isPid(b) ? b : null;
  if (!isPid(b)) return a;
  return BigInt(a) <= BigInt(b) ? a : b;
}

/** A coin's fold and linked post from a stored row `{ mint, symbol, name, twitter, website }` (Db.updateFilings). */
export function filingOf(r) {
  let pid = null;
  try { pid = postOf({ twitter: r.twitter ?? null, website: r.website ?? null }); } catch { pid = null; }
  return { mint: r.mint, at: Number(r.at), fold: foldOf(r), postId: isPid(pid) ? pid : null };
}

/**
 * The update rows of one narrative's filings `[{ mint, at, fold, postId }]` (any order; sorted by time, then mint):
 * `[{ at, coins, leadMint, postId }]`, oldest first. The live rule (StoryUpdates.noteFiling) applied in one pass.
 */
export function planUpdates(filings) {
  const fs = [...(filings ?? [])].filter((f) => Number.isFinite(f?.at)).sort((a, b) => a.at - b.at || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
  const rows = [];
  let cur = null, wave = null, prevAt = null;
  for (const f of fs) {
    const fold = f.fold ?? foldOf(f), post = isPid(f.postId) ? f.postId : null;
    if (!cur) { cur = { at: f.at, coins: 1, leadMint: f.mint, postId: post }; rows.push(cur); }
    else if (f.at - prevAt > UPDATE_GAP_S) { wave = { at: f.at, folds: new Set([fold]), n: 1, lead: f.mint, post }; cur.coins++; }
    else if (wave) {
      wave.folds.add(fold); wave.n++; wave.post = earlierPost(wave.post, post);
      if (wave.folds.size >= WAVE_MIN) { cur.coins -= wave.n - 1; cur = { at: wave.at, coins: wave.n, leadMint: wave.lead, postId: wave.post }; rows.push(cur); wave = null; }
      else cur.coins++;
    } else { cur.coins++; cur.postId = earlierPost(cur.postId, post); }
    prevAt = f.at;
  }
  return rows;
}

/**
 * The wave still open (not yet written: fewer than WAVE_MIN distinct coins) at the end of a narrative's filings since its
 * latest update began (`[{ mint, at, fold, postId }]`, any order), as planUpdates would hold it: `{ at, folds, n, lead,
 * post }`, or null (no gap after the latest update, or the wave would already have been written). A restart rebuilds the
 * live helper's in-memory wave from it.
 */
export function trailingWave(filings) {
  const fs = [...(filings ?? [])].filter((f) => Number.isFinite(f?.at)).sort((a, b) => a.at - b.at || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));
  let wave = null, prevAt = null;
  for (const f of fs) {
    const fold = f.fold ?? foldOf(f), post = isPid(f.postId) ? f.postId : null;
    if (prevAt != null && f.at - prevAt > UPDATE_GAP_S) wave = { at: f.at, folds: new Set([fold]), n: 1, lead: f.mint, post };
    else if (wave) { wave.folds.add(fold); wave.n++; wave.post = earlierPost(wave.post, post); if (wave.folds.size >= WAVE_MIN) wave = null; }
    prevAt = f.at;
  }
  return wave;
}

/** A stored line `{ subject, happened }` usable as an update's text, else null. */
const textOf = (l) => (l && typeof l.happened === "string" && /[\p{L}\p{N}]/u.test(l.happened) ? { subject: typeof l.subject === "string" ? l.subject : null, happened: l.happened } : null);

export class StoryUpdates {
  /**
   * `db`: Db or MemoryTagStore (updateOpen / updateAdd / updateText / updatesOf / updateLatest / updateSummary /
   * rebuildUpdates / updatesBackfillIds, lineGet); `coinInfo(mint)` → `{ fold, postId }` of a coin (the index: its
   * ticker and linked post), never throws past here; `now` (ms) injectable.
   */
  constructor({ db, coinInfo = null, now = Date.now, log = console } = {}) {
    this.db = db; this.coinInfo = coinInfo; this.now = now; this.log = log;
    this.on = true;
    this.waves = new Map(); // narrative id → an unwritten wave { at, folds, n, lead, post, prevId }
    this.memo = new Map(); // card key → { t (ms), n, since, rows (newest first) }
    this.rowKey = new Map(); this.quietMemo = new Map(); // update row id → its narrative key (subject timelines, #merged); a subject's quiet spells (#quietOf)
    this.tried = new Map(); // update id → when a text fill last failed (ms)
    this.resumed = new Set(); // narrative ids whose unwritten wave was looked for in the stored filings since start (#resume)
    this.stats = { opened: 0, waves: 0, raised: 0, backfilled: 0, folded: 0, resumed: 0, textFilled: 0, headerTexts: 0, errors: 0, lastError: null };
    this.timer = null; this.stopped = false; this.backfillLeft = 0;
  }

  #info(mint) {
    let i = null;
    try { i = this.coinInfo?.(mint) ?? null; } catch { i = null; }
    return { fold: i?.fold ?? foldOf({ mint }), postId: isPid(i?.postId) ? i.postId : null };
  }
  #line(postId) {
    if (!isPid(postId) || typeof this.db.lineGet !== "function") return null;
    try { const l = this.db.lineGet(postId); return l && l.state === "ok" ? textOf(l) : null; } catch { return null; }
  }
  #forget(key) { this.memo.delete(key); }
  /** The unwritten wave of `narrId` after `latest` from its stored filings (other than `mint`, being filed now), kept in memory; null when none. Checked once per narrative. */
  #resume(narrId, latest, mint) {
    this.resumed.add(narrId);
    if (this.resumed.size > RESUMED_MAX) this.resumed.delete(this.resumed.values().next().value);
    if (typeof this.db.updateFilingsSince !== "function") return null;
    const fs = this.db.updateFilingsSince(narrId, latest.at).filter((f) => f.mint !== mint);
    const w = trailingWave(fs);
    if (!w || w.at <= latest.at) return null;
    const wave = { ...w, prevId: latest.id };
    this.waves.set(narrId, wave); this.stats.resumed++;
    return wave;
  }
  #open(narrId, { at, coins, lead, post }) {
    const key = updateKey(narrId), t = this.#line(post);
    const id = this.db.updateOpen({ story_key: key, at, subject: t?.subject ?? null, happened: t?.happened ?? null, post_id: post ?? null, lead_mint: lead ?? null, coins, by: t ? "post" : "code", basis: null });
    this.#forget(key);
    return id;
  }

  /**
   * Narrative `narrId` was given coin `mint` at `nowS`; `prevSeenS`: its last filing before this one (read before the
   * filing's narrTouch), null when the narrative is made by this filing. Writes at most a few small rows; never throws.
   */
  noteFiling(narrId, mint, prevSeenS, nowS) {
    if (!this.on || !Number.isInteger(narrId) || narrId <= 0) return;
    try {
      const key = updateKey(narrId), info = this.#info(mint);
      let latest = this.db.updateLatest(key);
      if (!latest && prevSeenS != null) {
        // a narrative from before the updates: its rows from its stored filings first, then this filing on top
        this.db.rebuildUpdates(narrId);
        this.stats.backfilled++;
        latest = this.db.updateLatest(key);
      }
      if (!latest) { this.#open(narrId, { at: nowS, coins: 1, lead: mint, post: info.postId }); this.waves.delete(narrId); this.stats.opened++; return; }
      const gap = prevSeenS == null || nowS - prevSeenS > UPDATE_GAP_S;
      let w = this.waves.get(narrId);
      // the first filing inside the gap since start (a restart, or a wave dropped by a rebuild): a wave opened before
      // and not yet written lives on in the stored filings since the latest update began; it is taken up again
      if (!gap && !w && !this.resumed.has(narrId)) w = this.#resume(narrId, latest, mint);
      if (gap) {
        // a new wave: counted on the latest update until it holds WAVE_MIN distinct coins (an unwritten one before it stays folded there)
        if (w) this.stats.folded++;
        this.waves.set(narrId, { at: nowS, folds: new Set([info.fold]), n: 1, lead: mint, post: info.postId, prevId: latest.id });
        this.db.updateAdd(latest.id, { coins: 1 }); this.#forget(key);
        return;
      }
      if (w && w.prevId === latest.id) {
        w.folds.add(info.fold); w.n++; w.post = earlierPost(w.post, info.postId);
        if (w.folds.size >= WAVE_MIN) {
          this.db.updateAdd(latest.id, { coins: -(w.n - 1) });
          this.#open(narrId, { at: w.at, coins: w.n, lead: w.lead, post: w.post });
          this.waves.delete(narrId); this.stats.waves++;
        } else { this.db.updateAdd(latest.id, { coins: 1 }); this.#forget(key); }
        return;
      }
      if (w) this.waves.delete(narrId); // its update moved on (a rebuild): the wave is gone
      const post = earlierPost(latest.post_id ?? null, info.postId);
      const t = post && post !== latest.post_id && !latest.happened ? this.#line(post) : null;
      this.db.updateAdd(latest.id, { coins: 1, ...(post && post !== latest.post_id ? { post_id: post } : null) });
      if (t) this.db.updateText(latest.id, { subject: t.subject, happened: t.happened, by: "post" });
      this.stats.raised++; this.#forget(key);
    } catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; }
  }

  /** The update rows of `narrId` rebuilt from its stored filings (`force`: even when it has some); rows written. */
  rebuild(narrId, { force = false } = {}) {
    try {
      const n = this.db.rebuildUpdates(narrId, { force });
      // only rows rewritten drop the wave in memory (it is then looked for again in the stored filings); a narrative whose
      // rows were left alone (it had some: a live filing got there first) keeps its open wave
      if (n > 0 || force) { this.waves.delete(narrId); this.resumed.delete(narrId); this.#forget(updateKey(narrId)); }
      return n;
    }
    catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; return 0; }
  }

  /**
   * Start-up backfill: narratives filed or listed on Discover within BACKFILL_S that have no update rows get them from
   * their stored filings, BACKFILL_BATCH a step every BACKFILL_EVERY_MS (a timer, never one long block). Never throws.
   */
  startBackfill() {
    if (this.timer || this.stopped) return this;
    let ids = [];
    try { ids = this.db.updatesBackfillIds?.(Math.floor(this.now() / 1000) - BACKFILL_S, BACKFILL_MAX) ?? []; } catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; ids = []; }
    this.backfillLeft = ids.length;
    const step = () => {
      this.timer = null;
      if (this.stopped) return;
      for (const id of ids.splice(0, BACKFILL_BATCH)) { if (this.rebuild(id) > 0) this.stats.backfilled++; }
      this.backfillLeft = ids.length;
      if (ids.length) { this.timer = setTimeout(step, BACKFILL_EVERY_MS); this.timer.unref?.(); }
    };
    if (ids.length) { this.timer = setTimeout(step, BACKFILL_EVERY_MS); this.timer.unref?.(); }
    return this;
  }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  #read(key) {
    const t = this.now(), m = this.memo.get(key);
    if (m && t - m.t < MEMO_MS) return m;
    let v = { t, n: 0, since: null, rows: [] };
    try {
      const s = this.db.updateSummary(key), n = Number(s?.n) || 0;
      v = { t, n, since: s?.since ?? null, rows: n ? this.db.updatesOf(key, EARLIER_MAX + 1) : [] };
    } catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; }
    this.memo.delete(key); this.memo.set(key, v);
    if (this.memo.size > MEMO_MAX) this.memo.delete(this.memo.keys().next().value);
    return v;
  }

  /**
   * The post id of the latest update when the card shows updates (UPDATES_MIN or more), else null: of narrative `narrId`,
   * or with an array (a subject card, SUBJECT_UPDATES) of the subject's narratives' updates together (#merged).
   */
  latestPostId(narrId) {
    const m = Array.isArray(narrId) ? this.#merged(narrId) : this.#read(updateKey(narrId));
    return m.n >= UPDATES_MIN ? m.rows[0]?.post_id ?? null : null;
  }
  /**
   * A subject's updates (a subject card: its narratives `nids`): every narrative's updates on one timeline, as #read
   * gives one narrative's: `{ n, since, rows }`, rows newest first (then the larger id), at most EARLIER_MAX + 1, each
   * row remembering its narrative (`key` through `rowKey`). A narrative's first filing is an update of the subject too,
   * so a subject whose stories each opened once still has a timeline (the Jensen Huang CEO return, then the hearing).
   */
  #merged(nids) {
    const ids = [...new Set((nids ?? []).map(Number).filter((x) => Number.isInteger(x) && x > 0))];
    let n = 0, since = null;
    const rows = [], keyOf = new Map();
    for (const id of ids) {
      const key = updateKey(id), m = this.#read(key);
      if (!m.n) continue;
      n += m.n;
      if (Number.isFinite(m.since) && (since == null || m.since < since)) since = m.since;
      for (const r of m.rows) { keyOf.set(r.id, key); rows.push(r); }
    }
    rows.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0) || (Number(b.id) || 0) - (Number(a.id) || 0));
    const shown = rows.slice(0, EARLIER_MAX + 1);
    // headerWritten's lookup (a header comes back later): the rows shown now move to the back, the oldest leave first
    for (const r of shown) { this.rowKey.delete(r.id); this.rowKey.set(r.id, keyOf.get(r.id)); }
    while (this.rowKey.size > MEMO_MAX * 4) this.rowKey.delete(this.rowKey.keys().next().value);
    return { n, since, rows: shown, ids, keyOf };
  }

  /**
   * A narrative card's updates: `{ view, latestId, latestAt, earlierHappened }` or null (not a narrative key, fewer
   * than UPDATES_MIN updates). `view` is what the card carries: `{ n, since, latest: { at, subject, happened, post,
   * coins }, earlier: [up to EARLIER_MAX, newest first] }`. `postView(id)`: the card's post shape for a post id, or
   * null; `coinLine(mint)`: a coin's own stored story line `{ subject, happened }` or null. A latest update without text
   * takes its lead coin's post line, else that coin's own line (stored once; no model call). `quiet` (STORY_CUES,
   * lib/story-cues.mjs): the result also has `quietS`, the latest update's time minus the narrative's newest filing
   * before it (null: no earlier filing), one indexed read per card, kept in the 30 s memo.
   */
  cardUpdates(key, { postView = () => null, coinLine = () => null, quiet = false, nids = null } = {}) {
    // a subject card (SUBJECT_UPDATES): its narratives' updates on one timeline; `latestNid` names the narrative of the latest
    const subject = Array.isArray(nids) && nids.length > 0 && !(typeof key === "string" && /^n:\d+$/.test(key));
    if (!subject && (typeof key !== "string" || !/^n:\d+$/.test(key))) return null;
    const m = subject ? this.#merged(nids) : this.#read(key);
    if (m.n < UPDATES_MIN || !m.rows.length) return null;
    const latest = m.rows[0];
    if (!latest.happened && !(this.now() - (this.tried.get(latest.id) ?? -Infinity) < TEXT_RETRY_MS)) {
      let t = this.#line(latest.post_id), by = "post";
      if (!t && latest.lead_mint) { t = this.#line(this.#info(latest.lead_mint).postId); if (!t) { try { t = textOf(coinLine(latest.lead_mint)); by = "coin"; } catch { t = null; } } }
      if (t) {
        try { this.db.updateText(latest.id, { subject: t.subject, happened: t.happened, by }); latest.subject = t.subject; latest.happened = t.happened; latest.by = by; this.tried.delete(latest.id); this.stats.textFilled++; }
        catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; }
      } else {
        this.tried.set(latest.id, this.now());
        if (this.tried.size > MEMO_MAX) this.tried.delete(this.tried.keys().next().value);
      }
    }
    const view = (u) => {
      let post = null;
      try { post = u.post_id ? postView(u.post_id) ?? null : null; } catch { post = null; }
      return { at: u.at, subject: u.subject ?? null, happened: u.happened ?? null, post, coins: u.coins };
    };
    const lkey = subject ? m.keyOf.get(latest.id) ?? null : key;
    const out = { view: { n: m.n, since: m.since, latest: view(latest), earlier: m.rows.slice(1, 1 + EARLIER_MAX).map(view) }, latestId: latest.id, latestAt: latest.at, earlierHappened: m.rows[1]?.happened ?? null, latestNid: lkey ? Number(lkey.slice(2)) : null };
    if (quiet) out.quietS = subject ? this.#quietOf(m.ids, latest.at) : this.#quiet(m, key, latest.at);
    return out;
  }
  /** The quiet spell before update time `at` of a subject (its narratives `ids`): `at` minus the newest filing before it of any of them, or null. */
  #quietOf(ids, at) {
    const k = `${ids.join(",")}@${at}`;
    if (this.quietMemo.has(k)) return this.quietMemo.get(k);
    let prev = null;
    try {
      if (typeof this.db.updFilingBefore === "function") for (const id of ids) { const p = this.db.updFilingBefore(id, at); if (Number.isFinite(p) && p < at && (prev == null || p > prev)) prev = p; }
    } catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; prev = null; }
    const s = prev == null ? null : at - prev;
    this.quietMemo.set(k, s);
    if (this.quietMemo.size > MEMO_MAX) this.quietMemo.delete(this.quietMemo.keys().next().value);
    return s;
  }
  /** The quiet spell before update time `at` of story `key` (memo `m`): `at` minus the newest filing before it, or null. */
  #quiet(m, key, at) {
    if (m.quiet && m.quiet.at === at) return m.quiet.s;
    let s = null;
    try {
      const prev = typeof this.db.updFilingBefore === "function" ? this.db.updFilingBefore(Number(key.slice(2)), at) : null;
      s = Number.isFinite(prev) && prev < at ? at - prev : null;
    } catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; s = null; }
    m.quiet = { at, s };
    return s;
  }

  /** A header rewritten for update `id` (lib/story-headers.mjs): its checked name and claim become the update's text. */
  headerWritten(id, key, name, claim) {
    // a subject card's header writes onto the narrative row it read (rowKey), whose memo is the one to drop
    try { this.db.updateText(id, { subject: name, happened: claim, by: "header" }); this.stats.headerTexts++; const k = this.rowKey.get(id) ?? key; if (k) this.#forget(k); }
    catch (e) { this.stats.errors++; this.stats.lastError = e?.code ?? e?.name ?? "error"; }
  }

  /** Health: `{ on, opened, waves, raised, backfilled, ... }` since start. */
  snapshot() { return { on: true, opened: this.stats.opened, waves: this.stats.waves, raised: this.stats.raised, backfilled: this.stats.backfilled, backfillWaiting: this.backfillLeft, folded: this.stats.folded, resumed: this.stats.resumed, open: this.waves.size, textFilled: this.stats.textFilled, headerTexts: this.stats.headerTexts, errors: this.stats.errors, lastError: this.stats.lastError }; }
}
