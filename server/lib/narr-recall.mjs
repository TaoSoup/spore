// Story recall (NARRATIVE_CONTINUE=on, docs/STORY-CONTINUE-SPEC.md stage 2): the narrative tagger (lib/narrtags.mjs)
// offers the NARR_ACTIVE most recently filed (or, NARRATIVE_LIVE=on, listed) narratives. A coin about a later
// development of an OLDER story (Winston the cat went viral on Nov 27, his memorial coins came on Nov 30) was never
// shown that story, so the model made a second one for it. This module finds, per coin, up to RECALL_PER_COIN older
// narratives whose own words the coin's text carries, so they can be offered beside the recent list, and holds the guard
// that keeps a join to an old story honest.
//
// - An index over every narrative in memory: id, title, about, kind, when it was made, last filed (`seen`) and last
//   listed on Discover (`liveAt`). Built once at start from the store (Db.narrAll / MemoryTagStore.narrAll) and kept up
//   to date by the tagger where it writes (narrAdd, narrKindSet, narrRetitle, narrTouch, narrLive): put / setKind /
//   retitle / touch / live here. A replay builds it from the narratives that existed at its start only (rowsBefore), so
//   a replay of the Nov 30 Winston coins never sees the story those very coins made.
// - A narrative's ANCHOR stems: the words of its `about` (when set) and of its title (titleKey words, each through
//   stemWord), minus the words that never name one story: the standing names and real assets of lib/entities.mjs
//   (umbrellaKey's STANDING), the shared common words the tagger, the grouping and the burst links already keep (the
//   tagger's FILLER, KIND and COMMON words, the story groups' STOP list, every NEVER list (standing names, animals,
//   seasons, platforms and the generic words: viral, meme, coin, crash ...; the burst links leave the generic ones to
//   their counts, a recall drops them), the name features' filler and function words and grammar endings; not
//   lib/stories.mjs COMMON_WORDS, which that module does not export and this work does not change), words under 3 letters, and
//   any stem more than `dfMax` (RECALL_DF_MAX) narratives carry (counted over the whole index, so it moves as stories are
//   made; `stats()` reports the distribution for health, measured, not guessed).
// - recall(coin): the coin's own words (coinStems: name, symbol, description, site, x and the linked post's text, as
//   lib/narrtags.mjs coinBlock sends them; never the coin it is priced in), matched against the anchors; up to `max` ids,
//   most matched anchors first, then the most recently filed or listed, then the higher id. Deterministic: the quick, the
//   second and the careful read of one coin get the same ids while the index stays as it is.
// - continueGuard: an "existing" answer for an OLD story (last filed and last listed more than CONTINUE_OLD_S ago) stands
//   only when the coin's own text carries one of the story's anchors and the story is not an umbrella (umbrellaKey on its
//   about and on its title's words); a recalled id stands only for a coin it was recalled for. One helper for every place
//   an answer becomes an outcome or is filed (TagEngine #outcomeOf, the store path, the careful path, NarrTags #agree).
//
// Pure apart from the index's own maps: nothing is fetched, stored or sent here. Coin text is data: it is only split into
// words and looked up.
import { stemWord, singular, titleKey, cleanText, coinBlock, TAG_FILLER, TAG_KIND, TAG_COMMON } from "./narrtags.mjs";
import { umbrellaKey, STANDING_ASSETS } from "./entities.mjs";
import { NEVER } from "../scripts/subject-replay.mjs";
import { STOP } from "../scripts/story-groups.mjs";
import { NAME_FILLER, FUNCTION_WORDS, SUFFIXES } from "./name-features.mjs";
import { subjectKeyOf } from "./subject-join.mjs";

/** A stem carried by more narratives than this is no anchor (starting value; health reports the measured distribution). */
export const RECALL_DF_MAX = 12;
/** Narratives recalled for one coin at most, and recalled lines one request carries at most (the union over its coins). */
export const RECALL_PER_COIN = 3, RECALL_MAX = 16;
/** A story last filed and last listed longer ago than this (s) is OLD: a join to it is checked by continueGuard. */
export const CONTINUE_OLD_S = 6 * 3_600;
/**
 * NARRATIVE_ANSWER_CHECKS (`aged` in continueGuard): a story made this long ago (s) or longer takes a coin only when the
 * coin's own words (name, ticker, description, site, x, its post) carry one of its anchors, however recently it was
 * filed under (a story that keeps taking bare coins never goes OLD). TITLE_COPY_MIN: a title of this many usable words
 * or more can be copied (copiesTitle).
 */
export const JOIN_AGE_S = 86_400, TITLE_COPY_MIN = 3;
/** Shortest anchor or coin stem (letters). */
export const STEM_MIN = 3;

// The stop words, built on first use: this module and lib/narrtags.mjs import each other (the tagger makes the index),
// so nothing of narrtags may be read while the modules load.
let stops = null;
function stopSet() {
  if (stops) return stops;
  const words = [...STOP, ...NEVER.standing, ...NEVER.animal, ...NEVER.season, ...NEVER.platform, ...NEVER.generic, ...STANDING_ASSETS, ...TAG_FILLER, ...TAG_KIND, ...TAG_COMMON, ...NAME_FILLER, ...FUNCTION_WORDS, ...SUFFIXES];
  stops = new Set([...words, ...words.map(stemOf)].filter(Boolean));
  return stops;
}
/** A word's stem: lower case, the tagger's plural rule, then its ending rule (as lib/burst-links.mjs stemOf). */
export function stemOf(w) {
  const s = String(w ?? "").normalize("NFKC").toLowerCase();
  return s ? stemWord(singular(s)) : "";
}
/** Whether a stem may anchor or match: STEM_MIN+ characters, a letter in it, not a digit run, not a stop word. */
export function stemUsable(stem) {
  return typeof stem === "string" && [...stem].length >= STEM_MIN && /\p{L}/u.test(stem) && !stopSet().has(stem);
}
/** The usable stems of a free text: words split on anything not a letter or digit, camelCase parts too ("RIPWinston"). */
export function textStemsOf(text) {
  if (typeof text !== "string" || !text) return [];
  const t = text.normalize("NFKC").replace(/['’]/g, "").replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
  const out = new Set();
  for (const w of t.split(/[^\p{L}\p{N}]+/u)) { if (!w) continue; const s = stemOf(w); if (stemUsable(s)) out.add(s); }
  // the whole words too (a camelCase cut must not lose "McDonald")
  for (const w of text.normalize("NFKC").replace(/['’]/g, "").split(/[^\p{L}\p{N}]+/u)) { if (!w) continue; const s = stemOf(w); if (stemUsable(s)) out.add(s); }
  return [...out];
}
/**
 * The stems of a coin's own text as the tagger sends it (lib/narrtags.mjs coinBlock: name, symbol, description, site, x,
 * the linked post's text); never `paired_with` or `pair_narrative`, which are another coin's. A Set.
 */
export function coinStems(d) {
  let o;
  try { o = coinBlock(d, 1); } catch { return new Set(); }
  const out = new Set();
  for (const s of [o.name, o.symbol, o.description, o.site, o.x, o.post?.text]) for (const x of textStemsOf(s)) out.add(x);
  return out;
}
/** The stems of a coin's own text BEYOND its name and ticker (description, site, x, the linked post's text; a Set). */
export function coinTextStems(d) {
  let o;
  try { o = coinBlock(d ?? {}, 1); } catch { return new Set(); }
  const out = new Set();
  for (const s of [o.description, o.site, o.x, o.post?.text]) for (const x of textStemsOf(s)) out.add(x);
  return out;
}
/** The stems of a coin's own name and ticker only (a Set; empty when `d` has neither). */
export function coinNameStems(d) {
  const out = new Set();
  for (const s of [d?.name, d?.symbol]) for (const x of textStemsOf(typeof s === "string" ? s : "")) out.add(x);
  return out;
}
/** A narrative's candidate anchor stems (before the df cut): the stems of its about and of its title's words. */
export function anchorStemsOf({ title, about } = {}) {
  const out = new Set();
  for (const src of [about, title]) {
    if (typeof src !== "string" || !src) continue;
    for (const w of titleKey(cleanText(src, 200)).split(" ")) { if (!w) continue; const s = stemWord(w); if (stemUsable(s)) out.add(s); }
  }
  return [...out];
}
/**
 * The title a coin's story line copies (NARRATIVE_ANSWER_CHECKS), or null: of `titles` (the narratives the request
 * offered), one of TITLE_COPY_MIN+ usable words (its anchors before the df cut) every one of which the line ("subject:
 * happened") carries, while the coin's own words (`coinStemSet`, coinStems) carry fewer than half of them. The line then
 * says the story's title, not what the coin's own text says (Dec 3: "Nvidia reinstates Jensen Huang as CEO" on a coin
 * whose text said nothing of it).
 */
export function copiesTitle(line, titles, coinStemSet) {
  if (!line || typeof line !== "object") return null;
  const ls = new Set(textStemsOf(`${line.subject ?? ""} ${line.happened ?? ""}`));
  if (!ls.size) return null;
  const own = coinStemSet instanceof Set ? coinStemSet : new Set();
  for (const t of titles ?? []) {
    if (typeof t !== "string" || !t) continue;
    const ts = textStemsOf(t);
    if (ts.length < TITLE_COPY_MIN || !ts.every((s) => ls.has(s))) continue;
    if (ts.filter((s) => own.has(s)).length * 2 < ts.length) return t;
  }
  return null;
}
/** Whether a narrative is an umbrella (lib/entities.mjs umbrellaKey on titleKey(about), and on its title's words). */
export function isUmbrella({ title, about } = {}) {
  const k = (s) => titleKey(cleanText(String(s ?? ""), 200));
  const a = typeof about === "string" && about ? k(about) : "", t = k(title);
  // umbrellaKey: made of NEVER words only ("viral cat"), or holding a standing name or asset ("elon musk tariffs")
  return (!!a && umbrellaKey(a)) || (!!t && umbrellaKey(t));
}

/** The narratives `rows` (narrAll's shape) as they stood at `atS`: made by then, `liveAt` only when it was by then. */
export function rowsBefore(rows, atS) {
  return (rows ?? []).filter((r) => Number(r.created) <= atS).map((r) => ({ ...r, seen: Math.min(Number(r.seen) || 0, atS), liveAt: r.liveAt != null && r.liveAt <= atS ? r.liveAt : null }));
}

export class NarrRecall {
  /**
   * `dfMax`: RECALL_DF_MAX; `at` (unix s, replays): the time "old" is judged at, instead of the caller's now.
   */
  constructor({ dfMax = RECALL_DF_MAX, at = null, subjectOf = null } = {}) {
    this.dfMax = dfMax; this.at = Number.isFinite(at) ? at : null;
    // The subject index (SUBJECT_JOIN, lib/subject-join.mjs, fix 4): each narrative's subject key (`subjectOf(about)` ->
    // key or "": lib/subject-join.mjs subjectKeyOf, with the entity aliases when the tagger gives them), and per subject
    // its PRIMARY narrative: the first that carried it (first come, first kept; load() sorts by when the about was set,
    // so a restart gives the same primary). Read only by the subject joins.
    this.subjectOf = typeof subjectOf === "function" ? subjectOf : (about) => subjectKeyOf(about).key;
    this.primary = new Map(); // subject key -> narrative id
    this.narr = new Map(); // id → { id, title, about, kind, created, seen, liveAt, stems: [candidate anchors], umbrella }
    this.df = new Map(); // stem → narratives carrying it
    this.byStem = new Map(); // stem → Set<id>
  }
  /** The index from `rows` (`[{ id, title, about, kind, created, seen, liveAt }]`); replaces what it held. */
  load(rows) {
    this.narr.clear(); this.df.clear(); this.byStem.clear(); this.primary.clear();
    const t = (r) => Number(r?.kindAt ?? r?.created) || 0;
    for (const r of [...(rows ?? [])].sort((a, b) => t(a) - t(b) || Number(a?.id) - Number(b?.id))) this.put(r);
    return this;
  }
  get size() { return this.narr.size; }
  #unindex(n) { for (const s of n.stems) { const k = (this.df.get(s) ?? 1) - 1; if (k > 0) this.df.set(s, k); else this.df.delete(s); const b = this.byStem.get(s); if (b) { b.delete(n.id); if (!b.size) this.byStem.delete(s); } } }
  #index(n) { for (const s of n.stems) { this.df.set(s, (this.df.get(s) ?? 0) + 1); let b = this.byStem.get(s); if (!b) this.byStem.set(s, b = new Set()); b.add(n.id); } }
  /** Adds or replaces one narrative (narrAdd, or any row read again). */
  put(r) {
    const id = Number(r?.id);
    if (!Number.isInteger(id) || id <= 0) return;
    const had = this.narr.get(id);
    if (had) this.#unindex(had);
    const n = { id, title: String(r.title ?? ""), about: typeof r.about === "string" && r.about ? r.about : null, kind: r.kind ?? null, created: Number(r.created) || 0, seen: Number(r.seen) || 0, liveAt: Number.isFinite(Number(r.liveAt)) && r.liveAt != null ? Number(r.liveAt) : null, kindAt: r.kindAt != null && Number.isFinite(Number(r.kindAt)) ? Number(r.kindAt) : null };
    n.stems = anchorStemsOf(n); n.umbrella = isUmbrella(n);
    n.subject = had && had.about === n.about ? had.subject ?? "" : this.#subjectOf(n.about);
    this.narr.set(id, n); this.#index(n);
    // an umbrella title (it holds a standing word) is never a subject's one story
    if (n.subject && !n.umbrella && !this.primary.has(n.subject)) this.primary.set(n.subject, id);
  }
  /** Its kind and about, set once (narrKindSet). */
  setKind(id, kind, about = null, at = null) { const n = this.narr.get(id); if (!n || n.kind || !kind) return; this.put({ ...n, kind, about: about ?? null, kindAt: at ?? n.kindAt }); }
  #subjectOf(about) { if (!about) return ""; try { return this.subjectOf(about) || ""; } catch { return ""; } }
  /** The subject's one story (its primary narrative), or null. */
  subjectStory(key) { return key ? this.primary.get(key) ?? null : null; }
  /** The subject key of narrative `id` ("" when none joins by code). */
  subjectOfId(id) { return this.narr.get(id)?.subject ?? ""; }
  /** The primary narrative of narrative `id`'s subject (its one story), or `id` itself when it has no subject. */
  primaryOf(id) { const s = this.subjectOfId(id); return s ? this.primary.get(s) ?? id : id; }
  /** A new title (narrRetitle). */
  retitle(id, title) { const n = this.narr.get(id); if (n && title) this.put({ ...n, title }); }
  /** Filed at `at` (narrTouch: never back). */
  touch(id, at) { const n = this.narr.get(id); if (n && n.seen < at) n.seen = at; }
  /** Listed on Discover at `at` (narrLive: never back). */
  live(ids, at) { for (const id of ids ?? []) { const n = this.narr.get(id); if (n && (n.liveAt == null || n.liveAt < at)) n.liveAt = at; } }
  /** max(last filed, last listed) of narrative `id`, or null. */
  lastAt(id) { const n = this.narr.get(id); return n ? Math.max(n.seen, n.liveAt ?? 0) : null; }
  /** Whether narrative `id` is OLD at `nowS` (the index's own `at` in a replay): neither filed nor listed in CONTINUE_OLD_S. */
  isOld(id, nowS) { const t = this.lastAt(id); return t != null && t < (this.at ?? nowS) - CONTINUE_OLD_S; }
  /** Whether narrative `id` was made JOIN_AGE_S or more before `nowS` (the index's own `at` in a replay). */
  isAged(id, nowS) { const c = this.narr.get(id)?.created; return Number.isFinite(c) && c > 0 && c <= (this.at ?? nowS) - JOIN_AGE_S; }
  /** The anchors of narrative `id` that pass the df cut. */
  anchors(id) { const n = this.narr.get(id); return n ? n.stems.filter((s) => (this.df.get(s) ?? 0) <= this.dfMax) : []; }
  /** Whether a coin's stems (`stems`: a Set, coinStems) carry an anchor of narrative `id`. */
  carries(id, stems) { return this.anchors(id).some((s) => stems.has(s)); }
  umbrella(id) { return !!this.narr.get(id)?.umbrella; }
  has(id) { return this.narr.has(id); }
  /**
   * Up to `max` narrative ids for coin `d` (a description as lib/narrtags.mjs coinBlock takes it, or `stems` given),
   * not in `exclude`. Ranked by (1) anchors the coin's own NAME or TICKER carries (`nameStems`, from `d` when not given:
   * a coin named Winston is about Winston, whatever else its post says), then (2) the matched anchors weighted by rarity
   * (1 / the number of narratives carrying each: one rare shared word outranks several words many stories use, so
   * "sharing his story" in a post does not pull fee-sharing launchpads ahead of the Winston story), then (3) the most
   * recently filed or listed, then the higher id. A narrative only the post or description matches is still recalled
   * when nothing better is there. Measured on the Nov 30 Winston replay (local/backtest/continue): with a plain count
   * of matched words 6 of 9 Winston coins were recalled other stories.
   */
  recall(d, { exclude = null, max = RECALL_PER_COIN, stems = null, nameStems = null } = {}) {
    const own = stems ?? coinStems(d), named = nameStems ?? coinNameStems(d), hits = new Map();
    for (const s of own) {
      const df = this.df.get(s) ?? 0;
      if (!df || df > this.dfMax) continue;
      const inName = named.has(s) ? 1 : 0;
      for (const id of this.byStem.get(s) ?? []) {
        if (exclude?.has(id)) continue;
        const h = hits.get(id) ?? { name: 0, w: 0 };
        h.name += inName; h.w += 1 / df; hits.set(id, h);
      }
    }
    return [...hits].sort((x, y) => y[1].name - x[1].name || y[1].w - x[1].w || this.lastAt(y[0]) - this.lastAt(x[0]) || y[0] - x[0]).slice(0, Math.max(0, max)).map(([id]) => id);
  }
  /** For health: narratives, stems, stems over the df cut, the largest df and the 50th / 90th / 99th percentile df. */
  stats() {
    const d = [...this.df.values()].sort((a, b) => a - b), q = (p) => (d.length ? d[Math.min(d.length - 1, Math.floor(p * d.length))] : 0);
    return { narratives: this.narr.size, stems: d.length, dfMax: this.dfMax, overDf: d.filter((x) => x > this.dfMax).length, largestDf: d.length ? d[d.length - 1] : 0, p50: q(0.5), p90: q(0.9), p99: q(0.99) };
  }
}

/**
 * The guard (one helper for every place an answer becomes an outcome or is filed): whether coin `coin` may be filed
 * under narrative `id` it was answered "existing" for. `recall`: the index; `nowS`: now (unix s); `recalledFor`: the ids
 * recalled for this coin in its request, and `recalled`: every id recalled in that request (a recalled id stands only
 * for a coin it was recalled for; omitted, as at #agree, that part is not checked); `stems`: the coin's stems when known.
 * `{ ok, why, old, recalled }`: `why` "not_recalled" | "no_anchor" | "name_only" | "umbrella" when refused; `old` whether the story was
 * OLD; `recalled` whether `id` was recalled for the coin. Without an index every answer stands.
 */
export function continueGuard({ id, coin, recall, nowS, recalledFor = null, recalled = null, stems = null, aged = "off" }) {
  if (!recall) return { ok: true, why: null, old: false, recalled: false };
  const rec = !!recalledFor?.has(id);
  if (recalled?.has(id) && !rec) return { ok: false, why: "not_recalled", old: recall.isOld(id, nowS), recalled: false };
  const old = recall.isOld(id, nowS);
  if (!old) {
    // NARRATIVE_ANSWER_CHECKS (`aged`): a story a day old or older, still live, takes a coin only on the coin's own words.
    // shadow: the answer stands, `agedWould` says it would not have
    if ((aged === "on" || aged === "shadow") && recall.isAged(id, nowS) && !recall.carries(id, stems ?? coinStems(coin))) {
      if (aged === "on") return { ok: false, why: "aged_no_words", old: false, recalled: rec };
      return { ok: true, why: null, old: false, recalled: rec, agedWould: true };
    }
    return { ok: true, why: null, old: false, recalled: rec };
  }
  if (recall.umbrella(id)) return { ok: false, why: "umbrella", old: true, recalled: rec };
  if (!recall.carries(id, stems ?? coinStems(coin))) return { ok: false, why: "no_anchor", old: true, recalled: rec };
  // A coin with little more than a name joins an OLD story only when its own text beyond the name and ticker (its
  // description, site, x link or linked post) carries one of the story's anchors. Judged on the Nov 30 replay
  // (local/backtest/continue): most wrong joins to older stories were bare names (Tribe, Bottle Flip, clank) that only
  // shared a word; the right ones nearly always had a post or text tying them to the story.
  if (!recall.carries(id, coinTextStems(coin))) return { ok: false, why: "name_only", old: true, recalled: rec };
  return { ok: true, why: null, old: true, recalled: rec };
}
