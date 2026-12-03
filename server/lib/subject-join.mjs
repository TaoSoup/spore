// Subject joins (SUBJECT_JOIN, Fable plan step 4, fixes 1 and 4): pure helpers shared by the narrative tagger
// (lib/narrtags.mjs) and the offline replay (scripts/subject-join-replay.mjs), so both apply the same rules.
//
// - Fix 4, one story per subject: a reading whose checked `about` is an existing non-standing subject goes into that
//   subject's one story (the first narrative that carried it: lib/narr-recall.mjs `primary`), a new event there becomes
//   a new update of it (lib/story-updates.mjs), not a new story. Only a DISTINCTIVE subject joins by code
//   (subjectKeyOf): written as 2+ words with a strong word, not a standing figure (lib/entities.mjs umbrellaKey's words,
//   plus STANDING_SUBJECTS), so one shared word is never a shared subject ("Buffett" alone, "Oracle", "RIP"). Standing
//   figures keep one story per affair: the model's affair rule decides them as before. Never into an umbrella story, and
//   into an OLD story (no filing for 6 h) only when the coin's own text carries one of its anchors (SubjectJoin.fits:
//   the continuation guard), so a recurring subject's next affair weeks later is not forced into its first story.
// - Fix 1, same full name AND ticker: a coin every read filed under nothing joins the story of an identical coin (same
//   name and ticker, NameBook) a model filed under 6 h ago, only when the name has 2+ strong words (nameJoinable: never a
//   name holding a standing word) or its one strong word is a distinctive alias of the story's subject (nameNamesSubject:
//   "BuffettCoin" into Warren Buffett's story; "Plato", "Strawberry" or "Wrapped INU" never), the earlier copies agree on
//   one story, and copies launched seconds apart count as one launch unit. A coin joined by code is never evidence.
//
// Coin text is data: it is only folded and compared here; nothing is fetched, stored or sent. No flagText filter (owner
// rule: nothing is ever blocked for crude or offensive text).
import { entityKey, umbrellaKey } from "./entities.mjs";
import { aliasDistinctive, strongWords } from "./alias-rule.mjs";
import { continueGuard } from "./narr-recall.mjs";

/** Subject joins: off | shadow (record what would join, file as before) | on. */
export const SUBJECT_JOIN_MODES = Object.freeze(["off", "shadow", "on"]);
/**
 * Multi-word subjects that keep one story per affair although umbrellaKey's word list misses them (joins only; the
 * NEVER lists, which also drive recall stops, links and the event detector, are not touched). A starter list.
 */
export const STANDING_SUBJECTS = new Set(["white house", "jensen huang", "sam altman", "crypto twitter", "united states", "federal reserve", "artificial intelligence"]);
/**
 * How long a model filing stands as evidence for a same-name join (s); copies launched this close chain into one unit (s):
 * 30, not 1 (review of step 4: "Ancient Freaking Infinite" came in bursts of 5 coins 3-6 s apart, each from another
 * wallet: one actor, 5 "creators").
 */
export const NAME_JOIN_WINDOW_S = 6 * 3_600, NAME_SPRAY_S = 30;
/**
 * Independent launch units of earlier filed copies a name join needs (a copy in the same unit as a filed one is enough).
 * 2, not the design's 1: on the Dec 2 replay's hand check (50 joins) 1 unit copied two wrong first filings to their
 * copies ("Bart Strategy" into the Krusty the Clown story, "Coil Raiden" into GTA 6: 2/50 = 4%, over the 2% mark); 2
 * units made 0 wrong of 50 and keep 151/167 = 90.4% of the read Buffett coins in one story.
 */
export const NAME_JOIN_MIN_UNITS = 2;
/** Coins the NameBook holds at most (oldest out first). */
export const NAME_BOOK_MAX = 200_000;

const words = (k) => String(k ?? "").split(" ").filter(Boolean);
/** Whether `key` is a standing subject (umbrellaKey: a NEVER key or one holding trump, elon, bitcoin ...; or STANDING_SUBJECTS). */
export const standingKey = (key) => !!key && (umbrellaKey(key) || STANDING_SUBJECTS.has(key));

/**
 * The subject key of an `about` (as checked by lib/entities.mjs checkAbout): `{ key, why }`, `key` "" when it never joins
 * by code, `why` then "empty" | "one_word" (written as one word) | "standing" | "weak" (no strong word). `aliasOf(key)`
 * (optional): the entity `{ key, kind }` a distinctive alias names; when the about's key is such an alias of a multi-word
 * entity key, that key is the subject ("Warren Buffet" -> "warren buffett").
 */
export function subjectKeyOf(about, { aliasOf = null } = {}) {
  const k0 = typeof about === "string" ? entityKey(about) : "";
  if (!k0) return { key: "", why: "empty" };
  if (words(k0).length < 2) return { key: "", why: "one_word" };
  let key = k0;
  if (typeof aliasOf === "function") {
    let e = null;
    try { e = aliasOf(k0); } catch { e = null; }
    if (e?.key && e.key !== k0 && words(e.key).length >= 2 && aliasDistinctive(k0, e).ok) key = e.key;
  }
  if (standingKey(k0) || standingKey(key)) return { key: "", why: "standing" };
  if (!strongWords(key).length) return { key: "", why: "weak" };
  return { key, why: null };
}

/** Whether a read names another person besides the subject (`refs`: `[{ name, kind }]`): its strong words share none with the subject's. */
export function twoPeople(refs, subjectKey) {
  const own = new Set(strongWords(subjectKey));
  for (const r of refs ?? []) {
    if (r?.kind !== "person" || typeof r.name !== "string") continue;
    const sw = strongWords(entityKey(r.name));
    if (sw.length && !sw.some((w) => own.has(w))) return true;
  }
  return false;
}

/** A coin's exact name and ticker key: NFKC, lower case, spaces collapsed, "|", the ticker upper case without "$"; "" without a name. */
export function nameKeyOf(name, symbol) {
  const n = String(name ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  if (!n) return "";
  return `${n}|${String(symbol ?? "").normalize("NFKC").trim().replace(/^\$+/, "").toUpperCase()}`;
}
/** Whether a name may join by code (fix 1): 2+ strong words, no standing word. */
export function nameJoinable(name) {
  const k = typeof name === "string" ? entityKey(name) : "";
  return !!k && !umbrellaKey(k) && strongWords(k).length >= 2;
}
/**
 * Whether a name of one strong word may still join by code (fix 1) into a story of subject `subjectKey` (kind `nk`, the
 * narrative's kind): the word is the subject's words glued, alone or before a suffix ("socialtrading", "bloomenergy"),
 * or, for a person, starts with the surname or another non-given word of 5+ letters of the key ("Buffett Coin",
 * "BuffettCoin" for warren buffett) that launch names do not use commonly (`common(word)`, when given). Never the given
 * name ("Warren Coin"), never a word only inside another ("Antisocial" for social trading), never one word of a thing's
 * name ("Wrapped INU" for spotify wrapped), never a standing word.
 */
export function nameNamesSubject(name, subjectKey, nk = null, { common = null } = {}) {
  const k = typeof name === "string" ? entityKey(name) : "";
  if (!k || !subjectKey || umbrellaKey(k)) return false;
  const sw = strongWords(k);
  if (sw.length !== 1) return false;
  const w = sw[0], ks = words(subjectKey), glued = ks.join("");
  if (ks.length >= 2 && w.startsWith(glued)) return true;
  if (nk !== "person" || ks.length < 2) return false;
  const isCommon = (x) => { try { return typeof common === "function" && !!common(x); } catch { return false; } };
  return ks.slice(1).some((x) => strongWords(x).length && x.length >= 5 && w.startsWith(x) && !isCommon(x));
}

/**
 * The coins read lately, by exact name and ticker (memory only, fix 1). `note(coin)` for every read coin
 * (`{ mint, name, symbol, creator, createdAt, at, storyId, byCode }`: `at` the read or filing time, unix s; `storyId` the
 * narrative it stands under or null; `byCode` it was filed there by a name join). `lookup(coin, nowS)`: the story an
 * identical coin was filed under by a model, `{ to, units, sameUnit, from }`, or `{ to: null, why }` ("weak_name",
 * "no_precedent", "conflict", "lone").
 */
export class NameBook {
  constructor({ windowS = NAME_JOIN_WINDOW_S, minUnits = NAME_JOIN_MIN_UNITS, sprayS = NAME_SPRAY_S, max = NAME_BOOK_MAX } = {}) {
    this.windowS = windowS; this.minUnits = minUnits; this.sprayS = sprayS; this.max = max;
    this.byKey = new Map(); // nameKey -> Map<mint, entry>
    this.keyOf = new Map(); // mint -> nameKey (insertion order = age)
  }
  get size() { return this.keyOf.size; }
  note({ mint, name, symbol, creator = null, createdAt = null, at, storyId = null, byCode = false }) {
    const key = nameKeyOf(name, symbol);
    if (!key || typeof mint !== "string") return;
    const had = this.keyOf.get(mint);
    if (had && had !== key) this.byKey.get(had)?.delete(mint);
    this.keyOf.delete(mint); this.keyOf.set(mint, key);
    let m = this.byKey.get(key);
    if (!m) this.byKey.set(key, m = new Map());
    m.set(mint, { mint, creator: creator ?? null, createdAt: Number.isFinite(Number(createdAt)) && createdAt != null ? Number(createdAt) : null, at: Number(at) || 0, storyId: storyId ?? null, byCode: !!byCode });
    while (this.keyOf.size > this.max) this.#drop(this.keyOf.keys().next().value);
  }
  #drop(mint) {
    const key = this.keyOf.get(mint);
    this.keyOf.delete(mint);
    const m = this.byKey.get(key);
    if (m) { m.delete(mint); if (!m.size) this.byKey.delete(key); }
  }
  /** Drops coins read more than twice the window ago. */
  prune(nowS) { for (const [mint, key] of [...this.keyOf]) { const e = this.byKey.get(key)?.get(mint); if (!e || e.at < nowS - 2 * this.windowS) this.#drop(mint); } }
  /** Model filings of the same name under the window, newest first (any name: the offer to the model). */
  evidence(coin, nowS) {
    const key = nameKeyOf(coin?.name, coin?.symbol), m = key ? this.byKey.get(key) : null;
    if (!m) return [];
    return [...m.values()].filter((e) => e.mint !== coin.mint && e.storyId != null && !e.byCode && nowS - e.at < this.windowS && e.at <= nowS).sort((a, b) => b.at - a.at);
  }
  /** The story of the latest model filing of the same name and ticker under the window, or null (any name). */
  latest(coin, nowS) { return this.evidence(coin, nowS)[0]?.storyId ?? null; }
  /** `anyName`: also a name nameJoinable refuses (the caller checks it against the story's subject: nameNamesSubject). */
  lookup(coin, nowS, { anyName = false } = {}) {
    if (!coin?.name || (!anyName && !nameJoinable(coin.name))) return { to: null, why: "weak_name" };
    const ev = this.evidence(coin, nowS);
    if (!ev.length) return { to: null, why: "no_precedent" };
    const stories = new Set(ev.map((e) => e.storyId));
    if (stories.size > 1) return { to: null, why: "conflict" };
    // launch units: one per creator; copies launched within sprayS of each other chain into one unit whatever the wallet
    const all = [...this.byKey.get(nameKeyOf(coin.name, coin.symbol)).values()].filter((e) => e.mint !== coin.mint);
    all.push({ mint: coin.mint, creator: coin.creator ?? null, createdAt: coin.createdAt ?? null });
    const parent = new Map(), find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    for (const e of all) parent.set(e.mint, e.mint);
    const byCreator = new Map();
    for (const e of all) if (e.creator) { const o = byCreator.get(e.creator); if (o) unite(o, e.mint); else byCreator.set(e.creator, e.mint); }
    const timed = all.filter((e) => e.createdAt != null).sort((a, b) => a.createdAt - b.createdAt);
    for (let i = 1; i < timed.length; i++) if (timed[i].createdAt - timed[i - 1].createdAt <= this.sprayS) unite(timed[i - 1].mint, timed[i].mint);
    const units = new Set(ev.map((e) => find(e.mint))), sameUnit = units.has(find(coin.mint));
    if (units.size < this.minUnits && !sameUnit) return { to: null, why: "lone", units: units.size };
    return { to: [...stories][0], units: units.size, sameUnit, from: ev[0].mint, why: null };
  }
}

/**
 * The tagger's subject joins (one per NarrTags, shared by its engines). `mode`: SUBJECT_JOIN; `recall`: the
 * lib/narr-recall.mjs index (its subject index); `store`: the Db (storyJoinPut, optional); `entities`: the EntityStore
 * (aliasOf), or null; `coinInfo(mint)`: `{ creator, createdAt }` of a coin, or null. In shadow every would-join is
 * recorded (`story_joins`, applied 0) and counted and nothing changes; on, it applies (applied 1).
 */
export class SubjectJoin {
  constructor({ mode = "off", recall = null, store = null, entities = null, coinInfo = null, book = null, common = null, log = console } = {}) {
    this.mode = SUBJECT_JOIN_MODES.includes(mode) ? mode : "off"; this.recall = recall; this.store = store; this.entities = entities; this.log = log;
    // `common(word)`: the launch-name baseline test (lib/alias-rule.mjs commonFromBaseline), for one-word name joins
    this.common = typeof common === "function" ? common : null;
    this.coinInfo = typeof coinInfo === "function" ? coinInfo : () => null;
    this.book = book ?? new NameBook();
    this.stats = { subject: { new: 0, existing: 0 }, name: { joined: 0 }, refused: { one_word: 0, standing: 0, weak: 0, two_people: 0, conflict: 0, weak_name: 0, umbrella: 0, lone: 0, old: 0, gone: 0 }, storeFailed: 0, last: [] };
    this.aliasOf = (key) => {
      const ents = this.entities;
      if (!ents?.db) return null;
      try { const id = ents.db.entByAlias(key); return id == null ? null : ents.db.entGet(id); } catch { return null; }
    };
  }
  get on() { return this.mode === "on"; }
  /** The subject key of an about (subjectKeyOf with the entity aliases). */
  subjectOf(about) { return subjectKeyOf(about, { aliasOf: this.aliasOf }); }
  #refuse(why) { if (why && why in this.stats.refused) this.stats.refused[why]++; }
  /**
   * Whether a subject join into story `to` may stand: null, or why not: "gone" (not in the index), "umbrella" (its title
   * is an umbrella: never a subject's one story), "old" (with `coin` and `nowS`: the continuation guard, lib/narr-recall.mjs
   * continueGuard without the recalled-for part, refuses it: an OLD story only when the coin's own text carries one of its
   * anchors, so a recurring subject's next affair weeks later does not land in its first story by its about alone).
   */
  fits(to, coin = null, nowS = null) {
    if (!this.recall?.has(to)) return "gone";
    if (this.recall.umbrella(to)) return "umbrella";
    if (coin && Number.isFinite(nowS)) { let g = null; try { g = continueGuard({ id: to, coin, recall: this.recall, nowS }); } catch { g = null; } if (!g?.ok) return "old"; }
    return null;
  }
  /**
   * Fix 4, a new answer: the subject's one story `{ to, key }`, or `{ to: null, why }`. `refs`: the read's refs
   * `[{ name, kind }]`; `coin`, `nowS`: for fits() (omitted: no age check).
   */
  forNew(about, refs = null, coin = null, nowS = null) {
    if (!this.recall || !about) return { to: null, why: null };
    const s = this.subjectOf(about);
    if (!s.key) { this.#refuse(s.why); return { to: null, why: s.why }; }
    const to = this.recall.subjectStory(s.key);
    if (to == null) return { to: null, why: null, key: s.key };
    if (twoPeople(refs, s.key)) { this.#refuse("two_people"); return { to: null, why: "two_people" }; }
    const no = this.fits(to, coin, nowS);
    if (no) { this.#refuse(no); return { to: null, why: no }; }
    return { to, key: s.key, why: null };
  }
  /** Fix 4, an existing answer (or a title merge) for narrative `id`: its subject's one story `{ to }` when another, else `{ to: null }`. */
  forExisting(id, refs = null, coin = null, nowS = null) {
    if (!this.recall || id == null) return { to: null, why: null };
    const to = this.recall.primaryOf(id);
    if (to == null || to === id) return { to: null, why: null };
    if (twoPeople(refs, this.recall.subjectOfId(id))) { this.#refuse("two_people"); return { to: null, why: "two_people" }; }
    const no = this.fits(to, coin, nowS);
    if (no) { this.#refuse(no); return { to: null, why: no }; }
    return { to, why: null };
  }
  /** Fix 1: the story a coin every read filed under nothing joins by its name and ticker, `{ to, units }` or `{ to: null, why }`. */
  forName(c, nowS) {
    if (!c?.name) return { to: null, why: "weak_name" };
    const info = this.coinInfo(c.mint) ?? {};
    // a name of one strong word ("BuffettCoin") only into a story whose subject it names (nameNamesSubject)
    const strong = nameJoinable(c.name), k = entityKey(c.name), anyName = !strong && !!k && !umbrellaKey(k) && strongWords(k).length === 1;
    const r = this.book.lookup({ mint: c.mint, name: c.name, symbol: c.symbol, creator: info.creator ?? null, createdAt: info.createdAt ?? null }, nowS, { anyName });
    if (r.to == null) { if (r.why !== "no_precedent") this.#refuse(r.why); return r; }
    if (this.recall?.umbrella(r.to) || (this.recall && !this.recall.has(r.to))) { this.#refuse("umbrella"); return { to: null, why: "umbrella" }; }
    if (!strong) {
      const n = this.recall?.narr?.get(r.to);
      if (!nameNamesSubject(c.name, this.recall?.subjectOfId(r.to), n?.kind ?? null, { common: this.common })) { this.#refuse("weak_name"); return { to: null, why: "weak_name" }; }
    }
    return r;
  }
  /** The story of the latest model filing of the same name and ticker (any name; the offer to the model), or null. */
  offerFor(c, nowS) { return c?.name ? this.book.latest({ mint: c.mint, name: c.name, symbol: c.symbol }, nowS) : null; }
  /** Every read coin, with the story it stands under now (`byCode`: put there by a name join). */
  note(c, storyId, nowS, byCode = false) {
    if (!c?.mint || !c.name) return;
    const info = this.coinInfo(c.mint) ?? {};
    this.book.note({ mint: c.mint, name: c.name, symbol: c.symbol, creator: info.creator ?? null, createdAt: info.createdAt ?? null, at: nowS, storyId, byCode });
  }
  /**
   * A join made (on) or that would be made (shadow; `precedent`: a name join's precedent coin): written to story_joins now (inside the caller's transaction), counted
   * and kept in `last` by `defer(f)` (the caller runs f once its transaction stands; omitted: now).
   */
  record({ mint, rule, to, from = null, title = null, about = null, units = null, precedent = null, at }, defer = null) {
    const row = { mint, rule, at, to_id: to, from_id: from, title: title ?? null, about: about ?? null, units: units ?? null, applied: this.on ? 1 : 0, precedent: precedent ?? null };
    if (typeof this.store?.storyJoinPut === "function") { try { this.store.storyJoinPut(row); } catch { this.stats.storeFailed++; } }
    const mem = () => {
      if (rule === "name") this.stats.name.joined++; else if (rule === "subject_new") this.stats.subject.new++; else this.stats.subject.existing++;
      this.stats.last.push(row); if (this.stats.last.length > 20) this.stats.last.shift();
    };
    if (typeof defer === "function") defer(mem); else mem();
  }
  /** Fills the NameBook from stored rows (`rows`: `[{ mint, name, symbol, creator, createdAt, at, storyId, byCode }]`). */
  fill(rows) { let n = 0; for (const r of rows ?? []) { this.book.note(r); n++; } return n; }
  snapshot() {
    const s = this.stats;
    return { mode: this.mode, subject: { ...s.subject }, name: { ...s.name }, refused: { ...s.refused }, book: this.book.size, storeFailed: s.storeFailed, last: s.last.slice(-5) };
  }
}
