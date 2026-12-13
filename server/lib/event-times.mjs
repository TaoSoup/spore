// Event timing records (Fable plan step 7; rides on STORY_EVENTS=shadow, EVENT_TIMES=off turns it off). For every story
// event row (lib/story-events.mjs) a compact, append-safe timeline of when things happened, so a later study can set the
// attention an event drew against how its coins did. Records only: nothing reaches a card, the page or an API (health
// only). Zero model calls, zero network, no trades read.
//
// One record per milestone in event_times (subject_key, started_at, what, ref): its own time `t` (each milestone names
// its clock: launch = the CreateEvent's block time, server = Spore's clock, post = the post id's snowflake time, bucket =
// a 5-minute story_buckets bucket), a number `value` and a small JSON `info`. Writes can only add information: "once"
// (insert or ignore: a new source or header is a new row under a new `ref`, never an overwrite), "max" (peaks: only a
// higher value replaces), "min" (first buyers, earliest coins: only an earlier time, or the same time with more buyers,
// replaces). event_coins keeps the row's tracked coins (its own run of launches, "name", with the fold that named it and
// its launch unit, and the coins linking its source post, "link"). Both kept 90 days from the row's started_at (a row's
// records go together); a "row" record keeps the subject's display text (story_events keeps 14 days).
//
//  - earliest_coin: the earliest of the row's first coins: its run's (first_coin per fold) and its tied keys'
//    (first_coin_key per key: the earliest launch filed under a tied narrative or linking a tied post, from 24 h before
//    the row on). This is the "first coin about the subject" a study should use; `via` says where it came from.
//  - first_coin (per fold: the row key or an alias): the first launch of the row's RUN (launches naming the fold, each
//    under windowS after the one before; the detector's subject chain), with mint, name, ticker, creator and launch unit
//    (spray folded). `watchFrom` is the later of the detector's first launch since start and the end of the last stream
//    gap before the coin; `floor: true` when the coin came under windowS after it: the time is then only a lower bound
//    ("watching since X"). A row started by a post line never takes the line's time: its first coin is the first launch
//    naming it after the row began (basis "after_row"), or the run already in the window when the line came ("run").
//  - first_coin_key (per tied key): re-read every keyFirstS while the window is open (a filing comes later), mode min.
//    A narrative's coins are those filed under it (coin_tags), a post's those linking it (poster_coins); time = the
//    coin's launch (coins.created_at). Not a lower bound by itself: the indexer saw the coin; `floor` only after a gap.
//  - run_end: the run's last launch, once no launch carried the key or an alias for windowS of stream we could see (a
//    stream gap inside the silence bridges it: silenceEnds). Later launches are not the row's coins (a loose word never
//    collects coins for 48 hours).
//  - burst, words, sourced (+ the post's own time and the linking post's), first_read (x_posts.fetched_at), first_link
//    (the first coin linking the source post, poster_coins.at; value: how many linked it by Spore's first read of the
//    post), curated_mention, rumour, header, header_refused,
//    header_card, withdrawn, reinstated: from the row's fields and keyed reads made on the 5-s tick, never in add().
//  - tie (per story key): how the row reaches story keys: "post" (the source post, and its quoted origin), "coins" (a
//    narrative holding 2+ coins linking the source post), "subject" (step 5's full-subject card tie, StoryEvents.noteCards),
//    "name" (a narrative holding 2+ launch units of the run whose coins are at least tieShare of all its coins and at least
//    rowShare of the run's tagged coins), "name-post" (a post linked by 2+ launch units of the run, at least tieShare of
//    all coins linking it). Never one loose word; never t:, g:, e: keys; at most keysMax keys. "subject" ties come only
//    while EVENT_HEADERS is shadow or on (noteCards returns early when it is off); without them a key the row's own run
//    fills is still tied by "name" (Dec 2 replay, Buffett without the hypothetical: n:3032 by name at 02:54:47). A
//    refused candidate's total is kept and read again only once the run's coins under it grow or after candS.
//  - model_header (per key): the earliest stories.header_at still stored for the key when the tie is first seen
//    (overwritten by later headers, so a lower bound on nothing: "stored when first tied").
//  - first_buyers, peak (the best single tied key's 5-minute bucket: a true distinct-wallet count, a lower bound for the
//    subject), peak_key (per key), peak_sum (the tied keys summed per bucket: a wallet under two keys counts twice, an
//    upper bound): story_buckets read by index for the tied keys, from the bucket of the first coin (or the row's start)
//    to started_at + spanS (48 h), every everyS per row. Only coins in a story key are counted: a subject's coins that
//    no card held (the first hour of a big event, often) are not in story_buckets, so the peak is the highest STORED value. A key tied late reads back its earlier buckets; a restart reads
//    back what closed while the server was down.
//  - window: once, after the window: the buckets the site saw whole, the keys, the coins and a compact series (sum and
//    best per bucket), since story_buckets keeps 14 days only.
//
// Never stalls the loop: launch() is a map lookup and an array push; every read happens in pass() on the detector's tick,
// at most rowsPerTick rows a tick, each row every everyS, at most keysMax keys (backKeys of them reading back) per row,
// all on primary keys or existing indexes.
import { performance } from "node:perf_hooks";
import { postOf } from "./narrative.mjs";
import { inTrending } from "./trend-gate.mjs";

/** EVENT_TIMES modes (read only when STORY_EVENTS=shadow). */
export const TIMES_MODES = Object.freeze(["on", "off"]);
/** Starting values, not settings. */
export const TIMES_DEFAULTS = Object.freeze({
  windowS: 1800, spanS: 48 * 3600, graceS: 900, everyS: 300, rowsPerTick: 2, backKeys: 2, keysMax: 12, ownMax: 1500,
  resolveMax: 500, tieUnits: 2, tieShare: 0.5, rowShare: 0.2, candMax: 6, linksMax: 200, linkReadS: 86_400,
  recordsMax: 128, flushMax: 500, keepDays: 90, trimChunk: 2000, gapsMax: 16, rowsMax: 5000, bucketS: 300, budgetMs: 3,
  candS: 1800, candKeep: 64, keyFirstS: 1800, keyFirstMax: 2, lookbackS: 86_400,
});
const BUCKET_S = 300;
/** Keys a row never ties to: subject tables, automatic groups, named things (no series), the site row. */
const NO_TIE = /^(?:t|g|e):|^\*$/;
export const tieable = (key) => typeof key === "string" && key.length > 0 && !NO_TIE.test(key);
/** An X post id's own time (unix s), from its snowflake; null when it is not one (lib/story-events.mjs postTime). */
const postTime = (id) => { try { const t = Math.floor(Number((BigInt(id) >> 22n) + 1288834974657n) / 1000); return t > 1_200_000_000 ? t : null; } catch { return null; } };
const num = (x) => (Number.isFinite(x) ? x : null);
const bucketOf = (t) => Math.floor(t / BUCKET_S) * BUCKET_S;

/** What each milestone's `t` is measured on, and where it comes from (the script prints both). */
export const CLOCKS = Object.freeze({
  row: ["server", "story_events.started_at (the subject's display text)"],
  earliest_coin: ["launch", "the earliest of first_coin and first_coin_key"],
  first_coin: ["launch", "the CreateEvent's block time (wave_launches.t)"],
  first_coin_key: ["launch", "coins.created_at of the earliest coin filed under / linking a tied key"],
  run_end: ["launch", "the run's last launch"],
  posted: ["post", "the post id's snowflake time"], posted_link: ["post", "the linking post's snowflake time"],
  burst: ["server", "story_events.first_burst_at"], words: ["server", "story_events.words_at"],
  sourced: ["server", "story_events.sourced_at"], first_read: ["server", "x_posts.fetched_at (Spore's first read)"],
  first_link: ["launch", "poster_coins.at (first coin linking the post)"], curated_mention: ["server", "evidence.curatedMentionAt"],
  rumour: ["server", "evidence.rumourAt"], header: ["server", "evidence.header.at"], header_refused: ["server", "evidence.header.at"],
  header_card: ["server", "a stories build tied the header to the card"], model_header: ["server", "MIN(stories.header_at) when first tied"],
  tie: ["server", "the timing pass tied the key"], first_buyers: ["bucket", "story_buckets"], peak: ["bucket", "story_buckets (one key)"],
  peak_key: ["bucket", "story_buckets (that key)"], peak_sum: ["bucket", "story_buckets (tied keys summed)"],
  unsourced: ["server", "evidence.oldSource.at (a source post 24 h+ old when its line settled, cleared at start)"],
  unwithdrawn: ["server", "evidence.oldSource.at (a withdrawal by an old post's rumour vote, undone at start)"],
  withdrawn: ["server", "story_events.withdrawn_at"], reinstated: ["server", "evidence.reinstated.at"], window: ["bucket", "window end"],
});
const ORDER = Object.keys(CLOCKS);

/**
 * The records a story_events row's own fields give (pure): burst, words, sourced (and the earlier source after an
 * upgrade), unsourced / unwithdrawn (an old post's source or withdrawal undone at start), curated_mention, rumour, header / header_refused, header_card, withdrawn, reinstated.
 * `[{ what, ref, mode: "once", t, value, info }]`.
 */
export function milestonesOf(row) {
  const out = [], ev = row?.evidence ?? {};
  if (!row) return out;
  const add = (what, ref, t, value = null, info = null) => { if (Number.isFinite(t)) out.push({ what, ref: ref == null ? "" : String(ref), mode: "once", t, value: num(value), info }); };
  if (row.first_burst_at != null) {
    const b = ev.burst ?? {};
    add("burst", "", row.first_burst_at, b.units ?? row.burst_creators, { tail: b.tail ?? null, e: b.e ?? null, share: b.share ?? null, names: b.names ?? null, ...(b.warmFloor ? { warmFloor: true } : null), ...(b.via ? { via: b.via } : null) });
  }
  if (row.words_at != null) add("words", "", row.words_at, ev.wordUnits ?? null, { kind: row.words_kind ?? null });
  if (row.sourced_at != null && row.source_post_id != null) {
    const sl = ev.sourceLine?.postId === row.source_post_id ? ev.sourceLine : (ev.lines ?? []).find((l) => l?.postId === row.source_post_id) ?? null;
    add("sourced", row.source_post_id, row.sourced_at, null, {
      handle: row.source_handle ?? null, newsType: row.news_type ?? null, label: row.source_label ?? null, match: ev.sourceMatch ?? null,
      via: ev.sourceVia ?? null, quotedId: sl?.quotedId ?? null, postedAt: ev.sourcePostedAt ?? postTime(row.source_post_id), linkPostedAt: postTime(row.source_post_id),
      ...(ev.sourceHypothetical ? { hypothetical: true } : null),
    });
  }
  const fs = ev.firstSource;
  if (fs?.postId != null) add("sourced", fs.postId, fs.at, null, { handle: fs.handle ?? null, newsType: fs.newsType ?? null, match: fs.match ?? null, postedAt: postTime(fs.postId), linkPostedAt: postTime(fs.postId), replacedBy: row.source_post_id ?? null });
  for (let os = ev.oldSource, n = 0; os && n < 8; os = os.earlier, n++) {
    if (os.postId != null && os.cleared !== false) add("unsourced", os.postId, os.at, null, { why: "old_post", sourcedAt: os.sourcedAt ?? null, postedAt: os.postedAt ?? null, handle: os.handle ?? null, newsType: os.newsType ?? null, label: os.label ?? null, ...(os.restored != null ? { restored: os.restored } : null) });
    if (os.unwithdrawn === true && os.withdrawnAt != null) add("unwithdrawn", os.withdrawnBy?.postId ?? "", os.at, null, { why: "old_post", withdrawnAt: os.withdrawnAt, handle: os.withdrawnBy?.handle ?? null });
  }
  if (ev.curatedMentionAt != null) add("curated_mention", "", ev.curatedMentionAt);
  if (ev.rumourAt != null) add("rumour", "", ev.rumourAt);
  const h = ev.header;
  if (h && Number.isFinite(h.at)) {
    if (h.refused) add("header_refused", h.postId ?? "", h.at, null, { why: h.refused });
    else {
      add("header", h.postId ?? "", h.at, h.show ? 1 : 0, { text: h.text ?? null, newsType: h.newsType ?? null, ...(h.hypothetical ? { hypothetical: true } : null) });
      for (const c of h.cards ?? []) if (typeof c?.key === "string") add("header_card", c.key, c.at, null, { tie: c.tie ?? null });
    }
  }
  if (row.withdrawn_at != null) { const w = ev.withdrawnBy ?? {}; add("withdrawn", w.postId ?? "", row.withdrawn_at, null, { handle: w.handle ?? null, newsType: w.newsType ?? null }); }
  if (ev.reinstated?.at != null) add("reinstated", ev.reinstated.postId ?? "", ev.reinstated.at, null, { handle: ev.reinstated.handle ?? null });
  return out;
}

/**
 * Whether a first coin at `firstT` is only a lower bound: `{ watchFrom, floor }`. `watchFrom` = the later of `startS`
 * (the detector's first launch since start) and the end of the last stream gap (`gaps`: [{ from, to }] unix s) that
 * ended at or before `firstT`; `floor` when `firstT - watchFrom < windowS`. Pure.
 */
export function coverageOf(firstT, startS, gaps = [], windowS = 1800) {
  if (!Number.isFinite(firstT)) return { watchFrom: null, floor: false };
  let w = Number.isFinite(startS) ? startS : null;
  for (const g of gaps ?? []) if (Number.isFinite(g?.to) && g.to <= firstT && (w == null || g.to > w)) w = g.to;
  return { watchFrom: w, floor: w != null && firstT - w < windowS };
}

/**
 * Whether a silence from `lastT` to `toT` (unix s) ends a run (pure): only the stream we could see counts, so a silence
 * ends it when one stretch outside the stream gaps (`gaps`: [{ from, to }]) is windowS or longer. `{ ends, bridged }`:
 * `bridged` when a gap overlapped a silence of windowS+ that did not end it (a restart never ends a run by itself).
 */
export function silenceEnds(lastT, toT, gaps = [], windowS = 1800) {
  if (!Number.isFinite(lastT) || !Number.isFinite(toT) || toT - lastT < windowS) return { ends: false, bridged: false };
  const over = (gaps ?? []).filter((g) => Number.isFinite(g?.from) && Number.isFinite(g?.to) && g.to > lastT && g.from < toT).sort((a, b) => a.from - b.from);
  let cur = lastT;
  for (const g of over) { if (g.from - cur >= windowS) return { ends: true, bridged: false }; if (g.to > cur) cur = g.to; }
  if (toT - cur >= windowS) return { ends: true, bridged: false };
  return { ends: false, bridged: over.length > 0 };
}

/**
 * The keys a row's own run of launches ties to (pure). `coins`: the run's tracked coins `[{ mint, unit, narrativeId,
 * postId }]`; `totals`: Map key → all coins of that key (narrative: coins filed under it; post: coins linking it), a key
 * missing from it is listed in `need`; `have`: keys already tied (skipped). A narrative needs tieUnits+ launch units of
 * the run, its run coins at least tieShare of all its coins and at least rowShare of the run's tagged coins ("name");
 * a post tieUnits+ units and tieShare of all coins linking it ("name-post").
 * `{ ties: [{ key, tie, own, units, total, share, rowShare }], refused: [{ key, why, own, units, total }], need: [key],
 * owns: Map need key → the run's coins under it }`.
 */
export function tiesOf({ coins = [], totals = new Map(), have = new Set(), cfg = {} } = {}) {
  const c = { ...TIMES_DEFAULTS, ...cfg };
  const byKey = new Map(); // key → { tie, own, units: Set }
  let tagged = 0;
  for (const x of coins) {
    if (!x) continue;
    const keys = [];
    if (Number.isInteger(x.narrativeId)) { tagged++; keys.push([`n:${x.narrativeId}`, "name"]); }
    if (typeof x.postId === "string" && x.postId) keys.push([x.postId, "name-post"]);
    for (const [k, tie] of keys) {
      let a = byKey.get(k); if (!a) byKey.set(k, a = { tie, own: 0, units: new Set() });
      a.own++; a.units.add(x.unit ?? x.mint);
    }
  }
  const ties = [], refused = [], need = [], owns = new Map();
  for (const [key, a] of [...byKey].sort((p, q) => q[1].own - p[1].own || (p[0] < q[0] ? -1 : 1))) {
    if (have.has(key) || !tieable(key)) continue;
    const units = a.units.size;
    if (units < c.tieUnits) continue;
    if (!totals.has(key)) { need.push(key); owns.set(key, a.own); continue; }
    const total = Math.max(Number(totals.get(key)) || 0, a.own);
    const share = total > 0 ? a.own / total : 0, rowShare = a.tie === "name" ? (tagged > 0 ? a.own / tagged : 0) : null;
    if (share < c.tieShare) { refused.push({ key, why: "share", own: a.own, units, total }); continue; }
    if (a.tie === "name" && rowShare < c.rowShare) { refused.push({ key, why: "rowShare", own: a.own, units, total }); continue; }
    ties.push({ key, tie: a.tie, own: a.own, units, total, share: Math.round(share * 1000) / 1000, ...(rowShare != null ? { rowShare: Math.round(rowShare * 1000) / 1000 } : null) });
  }
  return { ties, refused, need, owns };
}

/**
 * Buyer peaks over the tied keys' buckets (pure). `seriesByKey`: Map key → iterable of story_buckets rows `{ t, buyers,
 * leaderMint, leaderBuyers, coins, siteBuyers, flags }`; only `from <= t < to` with buyers count. `peak`: the best single
 * key's bucket (earliest on a tie); `peakKeys`: Map key → its best; `peakSum`: the bucket with the highest sum over the
 * keys (`keys`: key → buyers); `firstBuyers`: the earliest bucket with buyers (`value` its sum, `key` its biggest key);
 * `series`: `{ from, step, sum: [], best: [] }` from `from`'s bucket to the last bucket with buyers.
 */
export function peaksOf(seriesByKey, from, to) {
  let peak = null, peakSum = null, first = null, last = null;
  const peakKeys = new Map(), sums = new Map();
  const rec = (b, key) => ({ t: b.t, value: b.buyers, key, leaderMint: b.leaderMint ?? null, leaderBuyers: b.leaderBuyers ?? null, coins: b.coins ?? null, siteBuyers: b.siteBuyers ?? null, partial: (Number(b.flags) & 1) === 1 });
  const better = (a, b) => !b || a.value > b.value || (a.value === b.value && (a.t < b.t || (a.t === b.t && a.key < b.key)));
  for (const [key, rows] of seriesByKey ?? []) {
    for (const b of rows?.values ? rows.values() : rows ?? []) {
      if (!b || !(b.buyers > 0) || b.t < from || b.t >= to) continue;
      const r = rec(b, key);
      if (better(r, peakKeys.get(key))) peakKeys.set(key, r);
      if (better(r, peak)) peak = r;
      let s = sums.get(b.t); if (!s) sums.set(b.t, s = { t: b.t, value: 0, keys: {}, best: 0, bestKey: null, partial: false });
      s.value += b.buyers; s.keys[key] = b.buyers; if (r.partial) s.partial = true;
      if (b.buyers > s.best || (b.buyers === s.best && key < s.bestKey)) { s.best = b.buyers; s.bestKey = key; }
      if (first == null || b.t < first) first = b.t;
      if (last == null || b.t > last) last = b.t;
    }
  }
  for (const s of sums.values()) if (!peakSum || s.value > peakSum.value || (s.value === peakSum.value && s.t < peakSum.t)) peakSum = s;
  const f0 = bucketOf(from), series = { from: f0, step: BUCKET_S, sum: [], best: [] };
  if (last != null) for (let t = f0; t <= last; t += BUCKET_S) { const s = sums.get(t); series.sum.push(s?.value ?? 0); series.best.push(s?.best ?? 0); }
  const fs = first != null ? sums.get(first) : null;
  return { peak, peakKeys, peakSum: peakSum ? { t: peakSum.t, value: peakSum.value, keys: peakSum.keys, partial: peakSum.partial } : null, firstBuyers: fs ? { t: fs.t, value: fs.value, key: fs.bestKey, partial: fs.partial } : null, series };
}

/**
 * The ordered timeline of a row's records (pure): the records by time (records without one last), each with its clock
 * and source, and the post's own times taken out of `sourced` as their own `posted` / `posted_link` lines.
 * `[{ t, what, ref, value, info, clock, source, flags }]`.
 */
export function timelineOf(records) {
  const out = [];
  for (const r of records ?? []) {
    const flags = [];
    const i = r.info ?? {};
    if (/^(?:first_coin|earliest_coin)/.test(r.what) && i.floor) flags.push(`LOWER BOUND (watching since ${i.watchFrom})`);
    if (/^(?:first_coin|earliest_coin)/.test(r.what) && i.basis === "first_seen") flags.push("time only (the row's first_seen: no mint, coverage before it not known)");
    if (i.hypothetical) flags.push("HYPOTHETICAL");
    if (/^peak|^first_buyers/.test(r.what) && i.partial) flags.push("partial bucket (the server started in it)");
    if (r.what === "peak") flags.push("one key: a lower bound for the subject");
    if (r.what === "peak_sum") flags.push("upper bound: a wallet under two keys counts twice");
    if (r.what === "model_header") flags.push("earliest still stored, not necessarily the first");
    const [clock, source] = CLOCKS[r.what] ?? ["?", "?"];
    out.push({ t: r.t ?? null, what: r.what, ref: r.ref ?? "", value: r.value ?? null, info: r.info ?? null, clock, source, flags });
    if (r.what === "sourced") {
      if (Number.isFinite(i.postedAt)) out.push({ t: i.postedAt, what: "posted", ref: i.quotedId ?? r.ref, value: null, info: { of: r.ref, handle: i.handle ?? null }, clock: "post", source: CLOCKS.posted[1], flags: i.hypothetical ? ["HYPOTHETICAL source"] : [] });
      if (Number.isFinite(i.linkPostedAt) && i.linkPostedAt !== i.postedAt) out.push({ t: i.linkPostedAt, what: "posted_link", ref: r.ref, value: null, info: { via: i.via ?? null }, clock: "post", source: CLOCKS.posted_link[1], flags: [] });
    }
  }
  return out.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity) || ORDER.indexOf(a.what) - ORDER.indexOf(b.what) || String(a.ref).localeCompare(String(b.ref)));
}

/**
 * The server's refs (index.mjs): every read keyed or on an existing index, prepared once. `coin(mint)`: `{ narrativeId,
 * postId }` of a tracked coin (memory: model.coins, the tagger's tagOf, the coin's metadata), null when untracked;
 * `keyCoins(key)`: all coins of a narrative (coin_tags) or a post (poster_coins on its handle index); `buckets`:
 * db.storyRows; `siteSeen`: db.siteSeenIn; `header(key)`: the earliest stories.header_at still stored (stories_key; a
 * refusal, header_by "refused:...", is not a header);
 * `post(id)`: `{ readAt, handle }` (x_posts primary key); `links(id, handle)`: the coins linking a post, oldest first;
 * `keyFirst(key, sinceT)`: the earliest launch (coins.created_at) from sinceT on filed under a narrative (coin_tags_narrative
 * then coins by primary key) or linking a post (poster_coins_handle), `{ mint, t, name, symbol, creator }` or null.
 */
export function dbTimesRefs({ db, model }) {
  let st = null;
  const q = () => (st ??= {
    narrFirst: db.db.prepare("SELECT c.mint AS mint, c.created_at AS t, c.creator AS creator FROM coin_tags g JOIN coins c ON c.mint = g.mint WHERE g.narrative_id = ? AND c.created_at >= ? ORDER BY c.created_at LIMIT 1"),
    postFirst: db.db.prepare("SELECT c.mint AS mint, c.created_at AS t, c.creator AS creator FROM poster_coins p JOIN coins c ON c.mint = p.mint WHERE p.handle = ? AND p.at >= ? AND p.post_id = ? AND c.created_at >= ? ORDER BY c.created_at LIMIT 1"),
    post: db.db.prepare("SELECT fetched_at, handle FROM x_posts WHERE id = ?"),
    links: db.db.prepare("SELECT mint, at, creator FROM poster_coins WHERE handle = ? AND at >= ? AND post_id = ? ORDER BY at LIMIT ?"),
    postCoins: db.db.prepare("SELECT COUNT(*) AS n FROM poster_coins WHERE handle = ? AND at >= ? AND post_id = ?"),
    header: db.db.prepare("SELECT MIN(header_at) AS at, header_by AS hb FROM stories WHERE key = ? AND header_at IS NOT NULL AND (header_by IS NULL OR header_by NOT LIKE 'refused%')"),
  });
  // coins link a post after it was posted: the handle index is read from a day before the post's own time (snowflake),
  // not over all the handle's rows (elonmusk: 2457 rows, 5-6 ms cold)
  const linkFrom = (id) => { const t = postTime(String(id)); return t != null ? t - 86_400 : 0; };
  const handleOf = (id) => { try { return q().post.get(String(id))?.handle ?? null; } catch { return null; } };
  return {
    coin(mint) {
      const c = model.coins.get(mint);
      if (!c || (c.tracked && !inTrending(model, c))) return null;
      const nt = model.coinRows?.narr?.on ? model.coinRows.narr : null;
      let narrativeId = null, postId = null;
      try { const tg = nt ? nt.tagOf(mint) : null; narrativeId = tg && Number.isInteger(tg.id) ? tg.id : null; } catch { narrativeId = null; }
      try { postId = postOf(model.metaFor(c)) ?? null; } catch { postId = null; }
      return { narrativeId, postId };
    },
    keyCoins(key) {
      const m = /^n:(\d+)$/.exec(key);
      if (m) return db.narrTagged(Number(m[1]));
      const h = handleOf(key);
      return h ? Number(q().postCoins.get(String(h).toLowerCase(), linkFrom(key), key)?.n ?? 0) : 0;
    },
    keyFirst(key, sinceT) {
      const m = /^n:(\d+)$/.exec(key);
      let r = null;
      if (m) r = q().narrFirst.get(Number(m[1]), sinceT);
      else { const h = handleOf(key); r = h ? q().postFirst.get(String(h).toLowerCase(), linkFrom(key), key, sinceT) : null; }
      if (!r?.mint || !Number.isFinite(r.t)) return null;
      let nm = null; try { nm = model.nameOf?.(r.mint) ?? null; } catch { nm = null; }
      return { mint: r.mint, t: r.t, name: nm?.name ?? null, symbol: nm?.symbol ?? null, creator: r.creator ?? null };
    },
    buckets: (key, sinceT, limit) => db.storyRows(key, sinceT, limit),
    siteSeen: (from, to) => db.siteSeenIn(from, to),
    header(key) { const r = q().header.get(key); return r?.at != null ? { at: r.at, by: r.hb ?? null } : null; },
    post(id) { const r = q().post.get(String(id)); return r ? { readAt: r.fetched_at ?? null, handle: r.handle ?? null } : null; },
    links(id, handle, limit = 200) { if (typeof handle !== "string" || !handle) return []; return q().links.all(handle.toLowerCase(), linkFrom(id), String(id), limit).map((r) => ({ mint: r.mint, at: r.at, creator: r.creator ?? null })); },
  };
}

export class EventTimes {
  /**
   * `db` (lib/db.mjs eventTimesPut / eventTimesOf / eventCoinsOf / eventTimesTrim; null: memory only, replays); `refs`
   * (dbTimesRefs or a replay's); `now()` ms; `startS()` the detector's first launch since start (unix s) or null;
   * `seenTo()` the latest launch time it saw (a run ends only once the stream ran windowS past its last launch).
   */
  constructor({ db = null, refs = {}, cfg = {}, now = Date.now, startS = () => null, seenTo = () => null } = {}) {
    Object.assign(this, { db, refs: refs ?? {}, now, startS, seenTo });
    this.cfg = { ...TIMES_DEFAULTS, ...cfg };
    this.rows = new Map();     // row id (key|started_at) → state
    this.gaps = [];            // [{ from, to }] unix s, the last gapsMax stream gaps
    this.pending = []; this.pendingCoins = [];
    this.stats = {
      mode: "on", records: { written: 0, byWhat: {}, capped: 0 }, coins: { kept: 0, dropped: 0, afterRun: 0 },
      ties: { post: 0, coins: 0, subject: 0, name: 0, namePost: 0, refusedShare: 0, refusedRow: 0, capped: 0 },
      floorFlagged: 0, gaps: 0, pass: { runs: 0, rows: 0, lastMs: 0, maxMs: 0, rowMaxMs: 0, rowsOver2ms: 0, slow: [], reads: 0, readRows: 0 },
      windowsClosed: 0, restored: 0, trimmed: 0, errors: 0, lastError: null,
    };
  }

  // ---------------------------------------------------------------- hooks (memory only)
  #id(row) { return `${row.key}|${row.started_at}`; }
  #state(row, create = true) {
    const id = this.#id(row);
    let R = this.rows.get(id);
    if (R || !create) { if (R) R.row = row; return R ?? null; }
    if (this.rows.size >= this.cfg.rowsMax) return null;
    R = { id, row, key: row.key, startedAt: row.started_at, recs: new Map(), lineStarted: false,
      run: { mints: new Map(), units: new Set(), lastT: null, ended: false, before: 0, dropped: 0 },
      coins: new Map(), open: new Set(), named: new Map(), srcs: [], ties: new Map(), keys: new Map(), bk: new Map(), cand: new Map(), nextAt: 0, closed: false };
    this.rows.set(id, R);
    return R;
  }
  #err(m) { this.stats.errors++; this.stats.lastError = m; }
  #nowS() { return Math.floor(this.now() / 1000); }
  /** A record (`{ what, ref, mode, t, value, info }`) kept in memory and queued for writing when it adds information. */
  #put(R, rec) {
    const k = `${rec.what}|${rec.ref ?? ""}`, old = R.recs.get(k);
    if (old) {
      // max: only a higher value; min: only an earlier time (or the same time with more: a key tied later adds to it)
      if (rec.mode === "max" ? !(rec.value > old.value) : rec.mode === "min" ? !(rec.t < old.t || (rec.t === old.t && rec.value > old.value)) : true) return false;
    } else if (R.recs.size >= this.cfg.recordsMax) { this.stats.records.capped++; return false; }
    const r = { what: rec.what, ref: rec.ref ?? "", mode: rec.mode ?? "once", t: num(rec.t), value: num(rec.value), info: rec.info ?? null, at: this.#nowS() };
    R.recs.set(k, r);
    this.pending.push({ key: R.key, startedAt: R.startedAt, ...r });
    return true;
  }
  /** A coin of the row (memory): "name" (its run) or "link" (links its source post); not final until tracked and tagged. */
  #coin(R, mint, how, t, extra = null) {
    if (R.coins.has(mint)) return R.coins.get(mint);
    const x = { how, t, unit: null, fold: null, tracked: false, kept: false, narrativeId: null, postId: null, asked: 0, final: false, ...extra };
    R.coins.set(mint, x);
    if (!x.final) R.open.add(mint);
    if (x.tracked && how === "name") R.named.set(mint, x);
    return x;
  }
  #addRun(R, fold, m) {
    const run = R.run;
    if (m.mint && !run.mints.has(m.mint)) {
      if (run.mints.size >= this.cfg.ownMax) run.dropped++;
      else { run.mints.set(m.mint, { unit: m.unit ?? null, t: m.t, fold }); this.#coin(R, m.mint, "name", m.t, { unit: m.unit ?? null, fold: fold ?? null }); }
    }
    if (m.unit != null && run.units.size < this.cfg.ownMax) run.units.add(m.unit);
    if (Number.isFinite(m.t) && (run.lastT == null || m.t > run.lastT)) run.lastT = m.t;
  }
  #firstCoin(R, fold, f, basis) {
    if (!f || R.recs.has(`first_coin|${fold}`)) return;
    const cov = coverageOf(f.t, this.startS?.() ?? null, this.gaps, this.cfg.windowS);
    if (cov.floor) this.stats.floorFlagged++;
    const info = { mint: f.mint ?? null, name: f.name ?? null, symbol: f.symbol ?? null, creator: f.creator ?? null, unit: f.unit ?? null, basis, watchFrom: cov.watchFrom, floor: cov.floor, seenAt: f.at ?? null };
    this.#put(R, { what: "first_coin", ref: fold, mode: "once", t: f.t, value: null, info });
    this.#earliest(R, f.t, { ...info, via: `run:${fold}` });
  }
  /** The row's earliest coin (mode min): a run's first coin or a tied key's, whichever came first. */
  #earliest(R, t, info) {
    if (!Number.isFinite(t)) return;
    // beforeRowS: how long before the row began (a key's coin from an earlier wave of the same name can be hours older)
    this.#put(R, { what: "earliest_coin", ref: "", mode: "min", t, value: null, info: { ...info, beforeRowS: R.startedAt - t } });
  }
  /** Seeds the run from a detector subject `S` (its first launch and the launches still in its window). */
  #seed(R, fold, S, basis) {
    if (!S?.first) return;
    this.#firstCoin(R, fold, S.first, basis);
    let held = 0;
    for (const E of S.list ?? []) {
      if (!E?.launch || !E.mint) continue;
      const p = E.parts?.find((x) => x.S === S);
      this.#addRun(R, fold, { mint: E.mint, unit: p?.u ?? null, t: E.t });
      held++;
    }
    if (!S.list?.some((E) => E?.mint === S.first.mint)) { this.#addRun(R, fold, { mint: S.first.mint, unit: S.first.unit, t: S.first.t }); held++; }
    R.run.before += Math.max(0, (S.n ?? held) - held);
  }
  /** A new detector row from subject `S` (a burst or event words), or from a post line (`line`: `S` the real subject in the window, or null). */
  newRow(row, S, { line = false } = {}) {
    try {
      const R = this.#state(row);
      if (!R) return;
      R.lineStarted = line;
      if (S) this.#seed(R, row.key, S, "run");
    } catch (e) { this.#err(`newRow: ${e.message}`); }
  }
  /** An alias joined row `row`: its own first coin and its run's launches. */
  alias(row, S) { try { const R = this.#state(row); if (R) this.#seed(R, S.fold, S, "run"); } catch (e) { this.#err(`alias: ${e.message}`); } }
  /** A launch naming fold `fold` of row `row` (E: the detector's entry with mint and t; `u` its launch unit; `first`: its name facts). */
  launch(row, fold, E, u, first = null) {
    try {
      const R = this.#state(row);
      if (!R) return;
      const run = R.run;
      if (!run.ended && run.lastT != null && E.t - run.lastT >= this.cfg.windowS) {
        // a stream gap inside the silence: the silence we could see decides (a restart never ends a run by itself)
        const s = silenceEnds(run.lastT, E.t, this.gaps, this.cfg.windowS);
        if (s.ends) this.#endRun(R); else if (s.bridged) run.gapped = (run.gapped ?? 0) + 1;
      }
      if (run.ended) { this.stats.coins.afterRun++; return; }
      if (!R.recs.has(`first_coin|${fold}`) && first) this.#firstCoin(R, fold, first, R.lineStarted ? "after_row" : "run");
      this.#addRun(R, fold, { mint: E.mint, unit: u, t: E.t });
    } catch (e) { this.#err(`launch: ${e.message}`); }
  }
  #endRun(R) {
    const run = R.run;
    if (run.ended) return;
    run.ended = true;
    if (run.lastT == null) return;
    let tracked = 0;
    for (const m of run.mints.keys()) if (R.coins.get(m)?.tracked) tracked++;
    const gapAfter = this.gaps.some((g) => g.from >= run.lastT && g.from < run.lastT + this.cfg.windowS);
    this.#put(R, { what: "run_end", ref: "", mode: "once", t: run.lastT, value: run.mints.size + run.dropped + run.before, info: { held: run.mints.size, units: run.units.size, tracked, dropped: run.dropped, before: run.before, ...(run.gapped ? { gapsBridged: run.gapped } : null), ...(gapAfter ? { gapAfter: true } : null) } });
  }
  /** A source was set on `row` from line `ev` (lib/story-events.mjs #applyLine): its reads wait for the pass. */
  sourced(row, ev) {
    try {
      const R = this.#state(row);
      if (!R || row.source_post_id == null) return;
      const quoted = ev?.via != null && ev?.quotedId != null;
      R.srcs.push({ id: String(row.source_post_id), handle: String((quoted ? ev.via : ev?.handle ?? row.source_handle) ?? "").replace(/^@+/, "") || null, quotedId: ev?.quotedId != null ? String(ev.quotedId) : null, at: row.sourced_at, done: false });
      R.nextAt = 0;
    } catch (e) { this.#err(`sourced: ${e.message}`); }
  }
  /** The cards a header was tied to in a stories build (`[{ key, tie }]`): post / coins / subject ties. */
  cards(row, cards, nowS = this.#nowS()) {
    try {
      const R = this.#state(row, false);
      if (!R) return;
      for (const c of cards ?? []) if (typeof c?.key === "string") this.#tie(R, c.key, c.tie ?? "subject", nowS);
    } catch (e) { this.#err(`cards: ${e.message}`); }
  }
  #tie(R, key, tie, nowS, extra = null) {
    if (R.ties.has(key) || !tieable(key)) return false;
    if (R.ties.size >= this.cfg.keysMax) { this.stats.ties.capped++; return false; }
    R.ties.set(key, { tie, at: nowS });
    R.keys.set(key, { lastT: null, header: false });
    this.#put(R, { what: "tie", ref: key, mode: "once", t: nowS, value: extra?.own ?? null, info: { tie, ...(extra ? { units: extra.units, total: extra.total, share: extra.share, ...(extra.rowShare != null ? { rowShare: extra.rowShare } : null) } : null) } });
    const sk = tie === "name-post" ? "namePost" : tie;
    if (sk in this.stats.ties) this.stats.ties[sk]++;
    R.nextAt = 0;
    return true;
  }
  /** A stretch (ms) in which the launch stream delivered nothing (lib/indexer.mjs curveGaps). */
  gap(fromMs, toMs) {
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return;
    this.gaps.push({ from: Math.floor(fromMs / 1000), to: Math.floor(toMs / 1000) });
    if (this.gaps.length > this.cfg.gapsMax) this.gaps.shift();
    this.stats.gaps++;
  }
  /** The row's fields changed (the detector writes it): the records they give that are not written yet. */
  rowChanged(row) {
    try {
      const R = this.#state(row);
      if (!R) return;
      // once: the subject's display text and how the row began (kept as long as the records; story_events keeps 14 days)
      if (!R.recs.has("row|")) this.#put(R, { what: "row", ref: "", mode: "once", t: row.started_at, value: null, info: { subject: row.subject ?? null, line: R.lineStarted, firstSeen: row.first_seen ?? null, aliases: Object.keys(row.evidence?.aliases ?? {}) } });
      for (const m of milestonesOf(row)) this.#put(R, m);
    } catch (e) { this.#err(`rowChanged: ${e.message}`); }
  }
  /** The detector let go of `row` (quiet for holdS). */
  drop(row) { this.rows.delete(this.#id(row)); }

  // ---------------------------------------------------------------- the timing pass (reads)
  #windowOf(R) {
    let from = R.startedAt;
    for (const r of R.recs.values()) if ((r.what === "first_coin" || r.what === "first_link" || r.what === "earliest_coin") && Number.isFinite(r.t) && r.t < from) from = r.t;
    if (Number.isFinite(R.row?.first_seen) && R.row.first_seen < from && !R.lineStarted) from = R.row.first_seen;
    from = Math.max(from, R.startedAt - 86_400); // an old post's old linking coins never stretch the window back
    return { from: bucketOf(from), to: R.startedAt + this.cfg.spanS };
  }
  /** Runs the due rows (at most `rows`, default rowsPerTick, none after budgetMs), each every everyS while its window is open. */
  pass(nowS = this.#nowS(), { rows = this.cfg.rowsPerTick, budgetMs = this.cfg.budgetMs } = {}) {
    const t0 = performance.now();
    let n = 0;
    try {
      const due = [];
      for (const R of this.rows.values()) if (!R.closed && nowS >= R.nextAt) due.push(R);
      due.sort((a, b) => a.nextAt - b.nextAt || a.startedAt - b.startedAt);
      for (const R of due) {
        // at most `rows` rows, and no new row once budgetMs is spent (the rest wait for the next tick)
        if (n >= rows || (n > 0 && performance.now() - t0 >= budgetMs)) break;
        n++;
        const r0 = performance.now();
        try { this.#passRow(R, nowS); } catch (e) { this.#err(`pass ${R.key}: ${e.message}`); R.nextAt = nowS + this.cfg.everyS; }
        const rm = performance.now() - r0;
        const P = this.stats.pass;
        if (rm > P.rowMaxMs) P.rowMaxMs = Math.round(rm * 100) / 100;
        if (rm > 2) { P.rowsOver2ms++; P.slow.push({ key: R.key, ms: Math.round(rm * 100) / 100, at: nowS, coins: R.coins.size, keys: R.keys.size }); if (P.slow.length > 8) P.slow.shift(); }
      }
    } finally {
      if (n) {
        const ms = performance.now() - t0, P = this.stats.pass;
        P.runs++; P.rows += n; P.lastMs = Math.round(ms * 100) / 100;
        if (ms > P.maxMs) P.maxMs = Math.round(ms * 100) / 100;
      }
    }
    return n;
  }
  #read(fn, fallback) { this.stats.pass.reads++; try { return fn(); } catch (e) { this.#err(`read: ${e.message}`); return fallback; } }
  #passRow(R, nowS) {
    const c = this.cfg, refs = this.refs, P = this.stats.pass;
    let more = false;
    // 1. the run ends after windowS without a launch naming the row
    // of stream we could see: a gap reported after a reconnect bridges the silence, as in launch()
    const seen = Number(this.seenTo?.()) || null;
    if (!R.run.ended && R.run.lastT != null && nowS - R.run.lastT >= c.windowS && seen != null && silenceEnds(R.run.lastT, seen, this.gaps, c.windowS).ends) this.#endRun(R);
    // 2. sources: first read, first coin linking, the post keys (once each)
    for (const s of R.srcs) {
      if (s.done) continue;
      s.done = true;
      this.#tie(R, s.id, "post", nowS);
      if (s.quotedId) this.#tie(R, s.quotedId, "post", nowS);
      for (const id of [s.id, s.quotedId].filter(Boolean)) {
        const p = typeof refs.post === "function" ? this.#read(() => refs.post(id), null) : null;
        if (id === s.id && p?.readAt != null) s.readAt = p.readAt;
        if (p?.readAt != null) this.#put(R,{ what: "first_read", ref: id, mode: "once", t: p.readAt, info: { postedAt: postTime(id), handle: p.handle ?? null } });
      }
    }
    // 3. coins linking the source posts: re-read for linkReadS after the source (posters write them within minutes)
    const linkN = new Map();
    for (const s of R.srcs) {
      if (!s.handle || typeof refs.links !== "function") continue;
      const fresh = !Number.isFinite(s.at) || nowS - s.at < c.linkReadS;
      if (fresh) {
        const ls = this.#read(() => refs.links(s.id, s.handle, c.linksMax), []) ?? [];
        P.readRows += ls.length;
        // value: the coins linking it by Spore's first read of the post (later links are not counted in it)
        if (ls.length) this.#put(R, { what: "first_link", ref: s.id, mode: "once", t: ls[0].at, value: Number.isFinite(s.readAt) ? ls.filter((l) => l.at <= s.readAt).length : ls.length, info: { mint: ls[0].mint, readAt: s.readAt ?? null } });
        for (const l of ls) this.#coin(R, l.mint, "link", l.at, { postId: s.id });
      }
    }
    // 4. resolve the run's and the links' coins (memory lookups; untracked or untagged ones are asked again)
    if (typeof refs.coin === "function") {
      // not final: untracked (asked again for an hour: a trend-gate promotion comes soon after launch) or untagged (a tag
      // comes later); resolveMax a pass, round robin (an asked coin moves to the back of the open set)
      const batch = [];
      for (const m of R.open) { if (batch.length >= c.resolveMax) break; batch.push(m); }
      for (const m of batch) {
        const x = R.coins.get(m);
        R.open.delete(m);
        if (!x) continue;
        x.asked++;
        let v = null;
        try { v = refs.coin(m); } catch { v = null; }
        if (!v) { if (!x.tracked && x.asked >= 12) x.final = true; else R.open.add(m); continue; }
        x.tracked = true;
        if (Number.isInteger(v.narrativeId)) x.narrativeId = v.narrativeId;
        if (x.how === "name") { x.postId = typeof v.postId === "string" && v.postId ? v.postId : null; R.named.set(m, x); }
        if (x.narrativeId != null) x.final = true; else R.open.add(m);
        if (!x.kept) {
          x.kept = true; this.stats.coins.kept++;
          this.pendingCoins.push({ key: R.key, startedAt: R.startedAt, mint: m, t: x.t, how: x.how, narrativeId: x.narrativeId, postId: x.postId ?? null, unit: x.unit ?? null, fold: x.fold ?? null, at: nowS });
        }
      }
      // "coins": a narrative holding 2+ coins linking the source post
      for (const x of R.coins.values()) if (x.how === "link" && x.narrativeId != null) linkN.set(x.narrativeId, (linkN.get(x.narrativeId) ?? 0) + 1); // at most linksMax per source
      for (const [id, k] of linkN) if (k >= 2) this.#tie(R, `n:${id}`, "coins", nowS, { own: k });
      // "name" / "name-post": the run's own launches (2+ units, share-checked)
      const runCoins = [];
      for (const [m, x] of R.named) runCoins.push({ mint: m, unit: x.unit, narrativeId: x.narrativeId, postId: x.postId });
      if (runCoins.length >= c.tieUnits && typeof refs.keyCoins === "function") {
        const have = new Set(R.ties.keys());
        const pre = tiesOf({ coins: runCoins, totals: new Map(), have, cfg: c });
        // a candidate's total is kept (R.cand) and read again only once the run's coins under it grow or after candS:
        // a refused key costs no read on later passes (a post's count reads its handle's rows from a day before the post)
        R.cand ??= new Map();
        const totals = new Map();
        let reads = 0;
        for (const k of pre.need) {
          const own = pre.owns.get(k), kept = R.cand.get(k);
          if (kept && kept.own === own && nowS - kept.at < c.candS) { totals.set(k, kept.total); continue; }
          if (reads >= c.candMax) continue;
          reads++;
          const total = Number(this.#read(() => refs.keyCoins(k), 0)) || 0;
          totals.set(k, total);
          if (R.cand.has(k) || R.cand.size < c.candKeep) R.cand.set(k, { own, total, at: nowS });
        }
        const res = tiesOf({ coins: runCoins, totals, have, cfg: c });
        for (const t of res.ties) { this.#tie(R, t.key, t.tie, nowS, t); R.cand.delete(t.key); }
        R.refused ??= new Set();
        for (const x of res.refused) { if (R.refused.has(x.key)) continue; R.refused.add(x.key); if (x.why === "share") this.stats.ties.refusedShare++; else this.stats.ties.refusedRow++; }
      }
    }
    // 4b. the tied keys' earliest coins (from lookbackS before the row on): read when tied, then every keyFirstS while the
    // window is open (a coin is filed under a narrative after its launch), at most keyFirstMax keys a pass
    if (typeof refs.keyFirst === "function") {
      let kf = 0;
      const since = R.startedAt - c.lookbackS;
      for (const [key, st] of R.keys) {
        if (st.firstAt != null && nowS - st.firstAt < c.keyFirstS) continue;
        if (nowS >= R.startedAt + c.spanS) continue;
        if (kf >= c.keyFirstMax) { more = true; break; }
        kf++;
        st.firstAt = nowS;
        const f = this.#read(() => refs.keyFirst(key, since), null);
        if (!f || !Number.isFinite(f.t)) continue;
        const cov = coverageOf(f.t, null, this.gaps, c.windowS);
        const info = { mint: f.mint ?? null, name: f.name ?? null, symbol: f.symbol ?? null, creator: f.creator ?? null, basis: "key", tie: R.ties.get(key)?.tie ?? null, watchFrom: cov.watchFrom, floor: cov.floor };
        this.#put(R, { what: "first_coin_key", ref: key, mode: "min", t: f.t, value: null, info });
        this.#earliest(R, f.t, { ...info, via: `key:${key}` });
      }
    }
    // 5. buckets of the tied keys (the last read minus two buckets: late closes); a newly tied key reads back once
    const W = this.#windowOf(R);
    if (W.from < (R.from ?? Infinity) && R.from != null) for (const st of R.keys.values()) st.lastT = null; // the window grew back: read again
    R.from = W.from;
    let back = 0;
    if (typeof refs.buckets === "function") {
      for (const [key, st] of R.keys) {
        if (st.lastT == null) { if (back >= c.backKeys) { more = true; continue; } back++; }
        const since = st.lastT == null ? W.from : Math.max(W.from, st.lastT - 2 * BUCKET_S);
        if (since >= W.to) continue;
        const rows = this.#read(() => refs.buckets(key, since, 600), []) ?? [];
        P.readRows += rows.length;
        let m = R.bk.get(key); if (!m) R.bk.set(key, m = new Map());
        let lastT = st.lastT ?? since - BUCKET_S;
        for (const b of rows) { if (b.t >= W.to) break; if (b.buyers > 0) m.set(b.t, b); else m.delete(b.t); if (b.t > lastT) lastT = b.t; }
        st.lastT = lastT;
        if (rows.length >= 600) more = true;
      }
    }
    // 6. the earliest model header still stored for each tied key (one read each until found)
    if (typeof refs.header === "function") {
      for (const [key, st] of R.keys) {
        if (st.header || R.recs.has(`model_header|${key}`)) continue;
        const h = this.#read(() => refs.header(key), null);
        if (h?.at != null) { st.header = true; this.#put(R, { what: "model_header", ref: key, mode: "once", t: h.at, info: { by: h.by ?? null, basis: "stored when first tied" } }); }
      }
    }
    // 7. peaks
    const pk = peaksOf(R.bk, W.from, W.to);
    if (pk.peak) { const p = pk.peak; this.#put(R, { what: "peak", ref: "", mode: "max", t: p.t, value: p.value, info: { key: p.key, leaderMint: p.leaderMint, leaderBuyers: p.leaderBuyers, coins: p.coins, siteBuyers: p.siteBuyers, partial: p.partial } }); }
    for (const [k, p] of pk.peakKeys) this.#put(R, { what: "peak_key", ref: k, mode: "max", t: p.t, value: p.value, info: { leaderMint: p.leaderMint, leaderBuyers: p.leaderBuyers, coins: p.coins, siteBuyers: p.siteBuyers, partial: p.partial } });
    if (pk.peakSum) this.#put(R, { what: "peak_sum", ref: "", mode: "max", t: pk.peakSum.t, value: pk.peakSum.value, info: { keys: pk.peakSum.keys, upper: true, partial: pk.peakSum.partial } });
    if (pk.firstBuyers) this.#put(R, { what: "first_buyers", ref: "", mode: "min", t: pk.firstBuyers.t, value: pk.firstBuyers.value, info: { key: pk.firstBuyers.key, partial: pk.firstBuyers.partial } });
    // 8. the window closes once: what the site saw, the keys, the coins and the series
    if (nowS >= W.to + c.graceS && !more) {
      if (!R.run.ended) this.#endRun(R);
      const expected = Math.round((W.to - W.from) / BUCKET_S);
      const seen = typeof refs.siteSeen === "function" ? Number(this.#read(() => refs.siteSeen(W.from, W.to), null)) : null;
      let tracked = 0; for (const x of R.coins.values()) if (x.tracked) tracked++;
      this.#put(R, { what: "window", ref: "", mode: "once", t: W.to, value: Number.isFinite(seen) ? seen : null, info: { from: W.from, to: W.to, expected, keys: [...R.ties].map(([k, v]) => ({ key: k, tie: v.tie })), coins: tracked, series: pk.series } });
      R.closed = true; R.bk = new Map(); this.stats.windowsClosed++;
      return;
    }
    R.nextAt = more ? nowS : nowS + c.everyS;
  }

  // ---------------------------------------------------------------- storage
  /** Writes up to flushMax queued records and coins in one transaction; false on a write error (they stay queued). */
  flush() {
    if (!this.pending.length && !this.pendingCoins.length) return true;
    if (!this.db?.eventTimesPut) { this.#count(this.pending); this.pending = []; this.pendingCoins = []; return true; }
    const recs = this.pending.slice(0, this.cfg.flushMax), coins = this.pendingCoins.slice(0, this.cfg.flushMax);
    try {
      this.db.eventTimesPut(recs, coins);
      this.pending = this.pending.slice(recs.length); this.pendingCoins = this.pendingCoins.slice(coins.length);
      this.#count(recs);
      return true;
    } catch (e) { this.#err(`write: ${e.message}`); return false; }
  }
  #count(recs) { const W = this.stats.records; W.written += recs.length; for (const r of recs) W.byWhat[r.what] = (W.byWhat[r.what] ?? 0) + 1; }
  /** Deletes the records and coins of rows that started before keepDays (one chunk each; a row's records go together). */
  trim(nowS = this.#nowS()) {
    if (!this.db?.eventTimesTrim) return 0;
    try { const n = this.db.eventTimesTrim(nowS - this.cfg.keepDays * 86_400, this.cfg.trimChunk); this.stats.trimmed += n; return n; }
    catch (e) { this.#err(`trim: ${e.message}`); return 0; }
  }
  /** The detector restored `rows` (restart): their records and coins come back; the pass reads their buckets again. */
  restore(rows) {
    if (!this.db?.eventTimesOf) return;
    for (const row of rows ?? []) {
      try {
        const R = this.#state(row);
        if (!R) continue;
        const recs = this.db.eventTimesOf(row.key, row.started_at);
        for (const r of recs) {
          R.recs.set(`${r.what}|${r.ref}`, r);
          if (r.what === "tie") { R.ties.set(r.ref, { tie: r.info?.tie ?? null, at: r.t }); R.keys.set(r.ref, { lastT: null, header: false }); }
          if (r.what === "run_end") R.run.ended = true;
          if (r.what === "window") R.closed = true;
        }
        // a tie's header flag after the loop (a model_header record may come before its tie in key order)
        for (const r of recs) if (r.what === "model_header" && R.keys.has(r.ref)) R.keys.get(r.ref).header = true;
        // how the row began: its "row" record; a row from before this step: a line's row has first_seen = its start
        const rr = R.recs.get("row|");
        R.lineStarted = typeof rr?.info?.line === "boolean" ? rr.info.line : Number.isFinite(row.first_seen) && row.first_seen >= row.started_at;
        for (const x of this.db.eventCoinsOf?.(row.key, row.started_at) ?? []) {
          // the launch unit comes back (spray-folded ties after a restart); a coin from before the column: its mint
          this.#coin(R, x.mint, x.how, x.t, { tracked: true, kept: true, narrativeId: x.narrativeId ?? null, postId: x.postId ?? null, unit: x.unit ?? null, fold: x.fold ?? null, final: x.narrativeId != null });
          if (x.how === "name") {
            R.run.mints.set(x.mint, { unit: x.unit ?? null, t: x.t, fold: x.fold ?? null });
            if (x.unit != null && R.run.units.size < this.cfg.ownMax) R.run.units.add(x.unit);
            if (R.run.lastT == null || x.t > R.run.lastT) R.run.lastT = x.t;
          }
        }
        for (const r of recs) if (r.what === "first_coin" && Number.isFinite(r.t) && (R.run.lastT == null || r.t > R.run.lastT)) R.run.lastT = r.t;
        // the sources: post ties and reads are kept; coins linking them are read again while fresh
        // (a row sourced before this step, with no post tie recorded yet, gets its reads on the first pass)
        if (row.source_post_id != null) R.srcs.push({ id: String(row.source_post_id), handle: String(row.evidence?.sourceVia ?? row.source_handle ?? "").replace(/^@+/, "") || null, quotedId: row.evidence?.sourceLine?.quotedId ?? null, at: row.sourced_at, done: R.recs.has(`tie|${row.source_post_id}`) });
        // a row from before this step: its first coin is the detector's first_seen (time only, no mint); never for a
        // line's row (its first_seen is the line's time, not a coin's)
        const coinEvidence = row.first_burst_at != null || row.words_at != null || (Number.isFinite(row.first_seen) && row.first_seen < row.started_at);
        if (![...R.recs.keys()].some((k) => k.startsWith("first_coin|")) && coinEvidence && Number.isFinite(row.first_seen) && !R.lineStarted) {
          const cov = coverageOf(row.first_seen, null, this.gaps, this.cfg.windowS);
          const info = { mint: null, basis: "first_seen", watchFrom: cov.watchFrom, floor: false };
          this.#put(R, { what: "first_coin", ref: row.key, mode: "once", t: row.first_seen, info });
          this.#earliest(R, row.first_seen, { ...info, via: `run:${row.key}` });
        }
        // the row's own milestones (a row from before this step has none written; once/min/max writes keep the rest)
        for (const m of milestonesOf(row)) this.#put(R, m);
        R.nextAt = 0;
        this.stats.restored++;
      } catch (e) { this.#err(`restore: ${e.message}`); }
    }
  }

  // ---------------------------------------------------------------- reading
  /** A row's records (copies), memory only. */
  recordsOf(row) { const R = this.#state(row, false); return R ? [...R.recs.values()].map((r) => structuredClone(r)) : []; }
  /** A row's timeline (timelineOf). */
  timeline(row) { return timelineOf(this.recordsOf(row)); }
  /** A row's ties `[{ key, tie, at }]` and tracked coins (memory). */
  tiesOf(row) { const R = this.#state(row, false); return R ? [...R.ties].map(([key, v]) => ({ key, ...v })) : []; }
  coinsOf(row) { const R = this.#state(row, false); return R ? [...R.coins].filter(([, x]) => x.tracked).map(([mint, x]) => ({ mint, how: x.how, t: x.t, narrativeId: x.narrativeId, postId: x.postId ?? null })) : []; }
  /** Health. */
  snapshot() {
    let active = 0;
    for (const R of this.rows.values()) if (!R.closed) active++;
    const latest = [...this.rows.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 5).map((R) => {
      const fc = [...R.recs.values()].filter((r) => r.what === "first_coin").sort((a, b) => a.t - b.t)[0] ?? null, p = R.recs.get("peak|") ?? null;
      const ec = R.recs.get("earliest_coin|") ?? null;
      return { key: R.key, firstCoinAt: fc?.t ?? null, floor: fc?.info?.floor === true, earliestAt: ec?.t ?? null, earliestVia: ec?.info?.via ?? null, keys: R.ties.size, peak: p ? { t: p.t, value: p.value, key: p.info?.key ?? null } : null };
    });
    return { ...structuredClone(this.stats), rows: this.rows.size, active, queued: this.pending.length + this.pendingCoins.length, latest };
  }
}
