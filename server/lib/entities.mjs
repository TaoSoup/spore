// Named things (story links, docs/STORY-LINKS-SPEC.md P2): the specific people, organisations, products, events and
// real assets a coin's own text points at ("refs"), and the known ticker a coin's name spells out as a joke
// ("parody_of"), as the narrative tagger (lib/narrtags.mjs) reads them in the same request as the coin's tag. This module
// checks what the model says against the coin's own text, files each name under one entity (an alias table, so
// "WLFI", "World Liberty" and "World Liberty Financial" become one thing), stores per coin which entities it carries,
// and counts per UTC day how many coins carried each entity, so the linker can tell a specific thing (two coins naming
// World Liberty Financial) from an umbrella (Trump, Bitcoin, Christmas) without asking a model.
//
// - checkRef: a ref is kept only when its `span` (the words of the coin's text that name it) appears letter for letter,
//   as whole words (never inside a longer word: "ICE" is not in "Nice"), in the coin's own name, ticker, description,
//   links or post (evidenceOf, lib/coin-lines.mjs). With the coin's picture
//   sent, a ref of a kind other than "person" may stand without a span (words in a picture cannot be checked), like
//   checkCoinLine's latitude; a person is never named from a picture alone.
// - checkParody: decided by code, not the model: the coin's name must spell its own ticker as initials ("Useless Shitty
//   Dollar 1" for USD1) and the model's ticker must be that ticker. The model only says what the ticker is normally
//   known as (world knowledge about a ticker, allowed there and only there).
// - EntityStore.resolve: an id the request offered is taken only when the ref agrees with that entity (its name or
//   span is the entity's key or one of its aliases, shares a meaningful word with the entity's name, or is its
//   initials: "World Liberty" or "WLF" for World Liberty Financial); a listed id the ref does not agree with (a wrong
//   row of a long list) is ignored. Else the alias of the name's key; else a new entity. The span's key becomes an alias of that entity only
//   when the alias is free, has 3+ letters and is not a NEVER word (scripts/subject-replay.mjs): one coin cannot rename
//   "trump" to its own thing, and a model's wrong id never leaves an alias behind.
// - EntityStore.specific: an entity is an umbrella (never links stories) when its key is a NEVER word (or holds a
//   standing name: trump, elon, bitcoin ...), when 3+ coins carried it on 4+ of the last 7 UTC days, or when it is
//   carried by more than 2% of the coins read with refs in the last 7 days. The share is judged only once DF_MIN_TOTAL
//   coins were read in the window: over a handful of reads (the first hours after STORY_LINKS is switched on) any thing
//   two coins carry would be "over 2%". While fewer than 3 days are recorded the share is one day's, which cannot tell a
//   burst (a story's own coins) from an umbrella, so it gets the same mark, never a stricter one: the standing names
//   cover the known umbrellas from the first hour, the days rule the rest once 4 days exist. Fixed rules over counted
//   rows; memoised 10 minutes.
//
// Text from coins is data: names are cleaned (cleanText, no $ticker, @handle or link, not flagText) before anything
// is stored, and nothing here is fetched, run or put in a URL.
import { evidenceOf } from "./coin-lines.mjs";
import { flagText } from "./narrative.mjs";
import { cleanText, REF_KINDS, REFS_MAX, REFS_VERSION, NARR_KINDS, ABOUT_MAX } from "./narrtags.mjs";
import { NEVER } from "../scripts/subject-replay.mjs";
import { aliasDistinctive, wordsAgree } from "./alias-rule.mjs";

export { REF_KINDS, REFS_MAX, REFS_VERSION, NARR_KINDS, ABOUT_MAX };
/** Entities listed in a request's <things> block (the most recently seen). */
export const ENT_ACTIVE = 150;
/** Longest name and span kept (characters); shortest span. */
export const NAME_MAX = 60, SPAN_MAX = 60, SPAN_MIN = 2;
/**
 * The umbrella rules: carried by DF_DAY_COINS+ coins on DF_DAYS+ of the last DF_WINDOW UTC days; or a share above
 * DF_SHARE, judged only over DF_MIN_TOTAL+ coins read in the window (`cold` reported while fewer than DF_WARM_DAYS days
 * are recorded).
 */
export const DF_WINDOW = 7, DF_DAYS = 4, DF_DAY_COINS = 3, DF_SHARE = 0.02, DF_MIN_TOTAL = 500, DF_WARM_DAYS = 3;
/** Real assets every other coin names, umbrellas by name like the standing people (no counting needed on day one). */
export const STANDING_ASSETS = Object.freeze(["bitcoin", "btc", "ethereum", "eth"]);
/** Alias modes (ALIAS_STRICT, lib/alias-rule.mjs); loose-join samples kept for health. */
export const ALIAS_MODES = Object.freeze(["off", "shadow", "on"]), ALIAS_SAMPLES = 50;
/** The alias rule's stage 2 acceptance reasons (lib/alias-rule.mjs widenedVerdict), counted apart in health. */
const WIDENED_WHY = new Set(["ticker", "own_name", "spelling", "blend", "site"]);
/** How long specific() remembers an answer (ms); coins whose refs stay in memory; how long rows are kept (days). */
export const DF_MEMO_MS = 600_000, REFS_LRU = 50_000, KEEP_DAYS = 14;
/** The entity id under which entity_days counts every coin read with refs that day (and the coin_refs marker row of a read). */
export const ALL = 0;

const NEVER_WORDS = new Set(Object.values(NEVER).flat());
const STANDING = new Set([...NEVER.standing, ...STANDING_ASSETS]);
const dayOf = (s) => new Date(s * 1000).toISOString().slice(0, 10);
const LINKISH = /\$[\p{L}\p{N}_]|@[\w.]|https?:\/\/|www\.|\.(?:com|net|org|io|xyz|fun|app|gg|ai|co|me|tv|wtf|lol|sol|dev|info|site|club)\b|t\.co\//iu;

/**
 * The key an entity name is filed under: NFKD-folded (accents off), lower case, punctuation out, a leading "the" and a
 * trailing possessive dropped, spaces collapsed. "" when fewer than 2 letters or digits are left.
 */
export function entityKey(name) {
  if (typeof name !== "string" || name.length > 400) return "";
  let t = name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
  t = t.replace(/['’]s(?![\p{L}\p{N}])/gu, " ").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
  t = t.replace(/^the /, "");
  return (t.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2 ? t : "";
}

/** A name as it may be stored: one clean line, at most NAME_MAX characters, no $ticker, @handle or link, not flagged; "" otherwise. */
export function cleanName(s) {
  const t = cleanText(s, NAME_MAX + 1);
  if (!t || [...t].length > NAME_MAX || LINKISH.test(t) || !entityKey(t)) return "";
  return t;
}

const fold = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const WORDISH = /[\p{L}\p{N}]/u;
// scripts written without spaces between words: a span inside a run of them is a word of its own ("猫" in "你好猫")
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const glued = (a, b) => !!a && !!b && WORDISH.test(a) && WORDISH.test(b) && !UNSPACED.test(a) && !UNSPACED.test(b);
/** Whether `s` (folded) is in `h` (folded) as whole words: never with a letter or digit glued on either side ("ice" is not in "nice"). */
const wholeIn = (h, s) => {
  const first = String.fromCodePoint(s.codePointAt(0)), last = [...s.slice(-2)].at(-1);
  for (let i = h.indexOf(s); i >= 0; i = h.indexOf(s, i + 1)) {
    const before = i > 0 ? [...h.slice(Math.max(0, i - 2), i)].at(-1) : "", after = i + s.length < h.length ? String.fromCodePoint(h.codePointAt(i + s.length)) : "";
    if (glued(before, first) || glued(last, after)) continue;
    return true;
  }
  return false;
};
/** Whether `span` appears letter for letter (case and whitespace aside) in the coin's own texts, as whole words. */
export function spanIn(span, d) {
  const s = fold(span);
  if (!s) return false;
  const ev = evidenceOf(d);
  return [ev.name, ev.desc, ev.post].some((h) => wholeIn(fold(h), s));
}

/**
 * A ref the model gave for coin `d` (a tagger description), checked: `{ ref: { id, name, kind, span }, why: null }` or
 * `{ ref: null, why }` with why "missing" (not an object), "name" (no usable name: empty, too long, a $ticker, @handle
 * or link), "flag" (block list), "kind" (not one of REF_KINDS) or "span" (2-60 characters, found in the coin's text;
 * with its picture sent a non-person ref may go without one, its span then null).
 */
export function checkRef(raw, d, { picture = false } = {}) {
  if (!raw || typeof raw !== "object") return { ref: null, why: "missing" };
  if (typeof raw.name !== "string") return { ref: null, why: "name" };
  const rawName = cleanText(raw.name, 400);
  if (rawName && flagText(rawName)) return { ref: null, why: "flag" };
  const name = cleanName(raw.name);
  if (!name) return { ref: null, why: "name" };
  if (!REF_KINDS.includes(raw.kind)) return { ref: null, why: "kind" };
  const span = cleanText(typeof raw.span === "string" ? raw.span : "", SPAN_MAX + 1);
  const n = [...span].length;
  let kept = null;
  if (n >= SPAN_MIN && n <= SPAN_MAX && !flagText(span) && spanIn(span, d)) kept = span;
  else if (!(picture && raw.kind !== "person")) return { ref: null, why: "span" };
  const id = Number.isInteger(raw.id) && raw.id > 0 ? raw.id : 0;
  return { ref: { id, name, kind: raw.kind, span: kept }, why: null };
}

/**
 * A reply's narrative kind for coin `d` (NARRATIVE_KIND; docs/NARRATIVE-PROFILES-SPEC.md 2), checked: `{ nk, about, why }`.
 * `nk` not one of NARR_KINDS is "other". `about` (cleanName, at most ABOUT_MAX characters, no $ticker, @handle or
 * link, not flagged) is kept when it appears as whole words in the coin's own name, description or post (spanIn, as a
 * ref's span), or when it is (by entityKey) the name of one of `refs` (`[{ name }]`: this coin's named things that passed
 * checkRef; the stored name is used then). A name seen only in the picture is never kept because of `nk`: the model can
 * write a person's name under any kind, and a person is never named from a picture; it stands only as a ref that passed
 * checkRef (which takes no person from a picture). `picture` is accepted and not used. Otherwise `about` is null and
 * `why` says why ("flag", "name", "span"); "" given is null with why null. `nk` stands either way.
 */
export function checkAbout(raw, d, { picture: _picture = false, refs = [] } = {}) {
  const nk = NARR_KINDS.includes(raw?.nk) ? raw.nk : "other";
  const given = typeof raw?.about === "string" ? cleanText(raw.about, 400) : "";
  if (!given) return { nk, about: null, why: null };
  if (flagText(given)) return { nk, about: null, why: "flag" };
  const name = cleanName(given);
  if (!name || [...name].length > ABOUT_MAX) return { nk, about: null, why: "name" };
  if (spanIn(name, d)) return { nk, about: name, why: null };
  const key = entityKey(name), ref = key ? (refs ?? []).find((r) => r && typeof r.name === "string" && entityKey(r.name) === key) : null;
  if (ref) { const stored = cleanName(ref.name); if (stored && [...stored].length <= ABOUT_MAX) return { nk, about: stored, why: null }; }
  return { nk, about: null, why: "span" };
}

/**
 * The initials of a name's words, digit runs kept whole, upper case: "Useless Shitty Dollar 1" -> "USD1", "Xtra
 * Massive Ass Season" -> "XMAS". Letters and digits glued together count as separate words ("Dollar1" -> "D1").
 */
export function acronymOf(name) {
  if (typeof name !== "string") return "";
  const parts = name.normalize("NFKD").replace(/\p{M}+/gu, "").match(/\p{L}+|\p{N}+/gu) ?? [];
  return parts.map((p) => (/^\p{N}+$/u.test(p) ? p : [...p][0])).join("").toUpperCase();
}
const tickerOf = (s) => (typeof s === "string" ? s.trim().replace(/^\$+/, "").toUpperCase() : "");

/**
 * A reply's parody_of for coin `d`, checked: `{ parody: { ticker, names }, why: null }`, or `{ parody: null, why }`: "none"
 * (no ticker given: not a parody), "symbol" (the coin's own ticker is not 2-6 letters or digits), "acronym" (its name
 * does not spell its ticker as initials), "ticker" (the model's ticker is not the coin's), "names" (no usable name, at
 * most 2 kept), "flag".
 */
export function checkParody(raw, d) {
  const given = tickerOf(raw?.ticker);
  if (!raw || typeof raw !== "object" || !given) return { parody: null, why: "none" };
  const sym = tickerOf(d?.symbol);
  if (!/^[\p{L}\p{N}]{2,6}$/u.test(sym)) return { parody: null, why: "symbol" };
  if (acronymOf(d?.name) !== sym) return { parody: null, why: "acronym" };
  if (given !== sym) return { parody: null, why: "ticker" };
  const list = Array.isArray(raw.names) ? raw.names.filter((x) => typeof x === "string").slice(0, 2) : [];
  if (list.some((x) => flagText(cleanText(x, 400)))) return { parody: null, why: "flag" };
  const names = [...new Map(list.map(cleanName).filter(Boolean).map((x) => [entityKey(x), x])).values()];
  if (!names.length) return { parody: null, why: "names" };
  return { parody: { ticker: sym, names }, why: null };
}

/** Whether an alias or entity key is a NEVER word, or made of NEVER words only. */
const neverKey = (key) => { const w = key.split(" ").filter(Boolean); return !w.length || w.every((x) => NEVER_WORDS.has(x)); };
/** Whether an entity's key disqualifies it by itself: a NEVER key, or one that holds a standing name (trump, elon, ...). */
export const umbrellaKey = (key) => neverKey(key) || key.split(" ").some((x) => STANDING.has(x));

/** The rows EntityStore needs, in memory (tests, the replay tool). lib/db.mjs Db has the same methods over sqlite. */
export class MemoryEntityDb {
  constructor() { this.ents = new Map(); this.byKey = new Map(); this.aliases = new Map(); this.refs = new Map(); this.days = new Map(); this.nextId = 1; }
  entByAlias(alias) { return this.aliases.get(alias) ?? null; }
  entGet(id) { const e = this.ents.get(id); return e ? { id: e.id, name: e.name, kind: e.kind, key: e.key } : null; }
  entAdd({ name, kind, key, at }) { const had = this.byKey.get(key); if (had != null) return had; const id = this.nextId++; this.ents.set(id, { id, name, kind, key, created: at, seen: at }); this.byKey.set(key, id); return id; }
  aliasAdd(alias, id) { if (this.aliases.has(alias)) return false; this.aliases.set(alias, id); return true; }
  entTouch(id, at) { const e = this.ents.get(id); if (e && e.seen < at) e.seen = at; }
  entRecent(limit) { return [...this.ents.values()].sort((a, b) => b.seen - a.seen || b.id - a.id).slice(0, limit).map(({ id, name, kind }) => ({ id, name, kind })); }
  entCount() { return this.ents.size; }
  aliasCount() { return this.aliases.size; }
  refsGet(mint) { return (this.refs.get(mint) ?? []).map((r) => ({ ...r })); }
  refsReplace(mint, rows) { if (rows.length) this.refs.set(mint, rows.map((r) => ({ ...r }))); else this.refs.delete(mint); }
  entDayAdd(day, entityId, n) { const k = `${day}|${entityId}`; this.days.set(k, (this.days.get(k) ?? 0) + n); }
  entDaysOf(entityId, sinceDay) { const out = []; for (const [k, coins] of this.days) { const [day, id] = k.split("|"); if (Number(id) === entityId && day >= sinceDay) out.push({ day, coins }); } return out.sort((a, b) => (a.day < b.day ? -1 : 1)); }
  refsTrim(cutS) { let n = 0; for (const [m, rows] of this.refs) { const keep = rows.filter((r) => r.at >= cutS); n += rows.length - keep.length; if (keep.length) this.refs.set(m, keep); else this.refs.delete(m); } return n; }
  entDaysTrim(cutDay) { let n = 0; for (const k of [...this.days.keys()]) if (k.split("|")[0] < cutDay) { this.days.delete(k); n++; } return n; }
}

/**
 * The entity table and the per-coin refs. `db`: lib/db.mjs Db or MemoryEntityDb (the default). `now` (ms) injectable.
 */
export class EntityStore {
  /**
   * `aliasMode` (ALIAS_STRICT): "off" as before; "shadow" as before, counting the loose alias hits, aliases not written
   * and loose offered ids that "on" would refuse (health); "on": only a distinctive alias (lib/alias-rule.mjs
   * aliasDistinctive) is used or written as a join key, and an offered id is taken by its words only when the ref's
   * strong words are all words of the entity's key (wordsAgree). `common(word)`: the launch-name baseline test.
   */
  constructor({ db = null, now = Date.now, aliasMode = "off", common = null } = {}) {
    this.db = db ?? new MemoryEntityDb(); this.now = now;
    this.aliasMode = ALIAS_MODES.includes(aliasMode) ? aliasMode : "off"; this.common = typeof common === "function" ? common : null;
    this.astats = { aliasLoose: 0, aliasNotWritten: 0, offerLoose: 0, last: [], looseBy: {}, widened: {}, lastWidened: [] };
    this.lastWhy = null; // the reason of the last alias verdict (#aliasOk), for #loose
    this.cache = new Map(); // mint -> [{ id, name, kind, how, span }]; least recently used first
    this.names = new Map(); // id -> { id, name, kind, key }
    this.memo = new Map(); // id -> { at, df }
    this.stats = { created: 0, aliased: 0, aliasRefused: 0, offerRefused: 0, specificAsked: 0, umbrella: 0 };
  }
  #ent(id) {
    let e = this.names.get(id);
    if (e !== undefined) return e;
    e = this.db.entGet(id);
    if (!e) return null; // not cached: an id asked about before it exists may be made later
    this.names.set(id, e);
    if (this.names.size > REFS_LRU) this.names.delete(this.names.keys().next().value);
    return e;
  }
  /** Whether entity `id` exists. */
  has(id) { return Number.isInteger(id) && id > 0 && !!this.#ent(id); }
  /**
   * Whether a ref (its name's key, its span's key) agrees with entity `id`: either key is the entity's key or an alias
   * of it, shares a meaningful word (3+ letters, not a NEVER word) with the entity's key, or is the entity's initials
   * (3+ of them).
   */
  #agrees(id, key, sk) {
    const e = this.#ent(id);
    if (!e) return false;
    // the entity's initials, 3+ of them ("WLF" for World Liberty Financial)
    const ini = e.key.includes(" ") ? acronymOf(e.key).toLowerCase() : "";
    const byIni = ini.length >= 3 && [key, sk].some((k) => k === ini);
    const old = () => {
      for (const k of [key, sk]) if (k && (k === e.key || this.db.entByAlias(k) === id)) return true;
      const own = new Set(e.key.split(" ").filter((w) => (w.match(/\p{L}/gu) ?? []).length >= 3 && !NEVER_WORDS.has(w)));
      if ([key, sk].some((k) => k && k.split(" ").some((w) => own.has(w)))) return true;
      return byIni;
    };
    if (this.aliasMode === "off") return old();
    // ALIAS_STRICT: an alias only when distinctive; the words only when every strong word of the ref is the entity's
    const strict = [key, sk].some((k) => k && (k === e.key || (this.db.entByAlias(k) === id && this.#aliasOk(k, e)) || wordsAgree(k, e))) || byIni;
    const was = old();
    if (was && !strict) {
      // the reason recorded is the name's own (its alias verdict when it is a stored alias of this id), not the span's
      this.lastWhy = key && this.db.entByAlias(key) === id ? aliasDistinctive(key, e, { common: this.common }).why : "words";
      this.#loose("offerLoose", key, e);
    }
    return this.aliasMode === "on" ? strict : was;
  }
  /** Whether alias `k` may stand for entity `e` as a join key (lib/alias-rule.mjs aliasDistinctive with the baseline). */
  #aliasOk(k, e) {
    if (!e) { this.lastWhy = "empty"; return false; }
    const v = aliasDistinctive(k, e, { common: this.common });
    this.lastWhy = v.why;
    // stage 2 acceptances (Dec 6 widening) counted by reason, the last ALIAS_SAMPLES kept, so shadow shows what they let through
    if (v.ok && WIDENED_WHY.has(v.why)) {
      this.astats.widened[v.why] = (this.astats.widened[v.why] ?? 0) + 1;
      this.astats.lastWidened.push({ alias: k, entity: e.id ?? null, key: e.key, why: v.why });
      if (this.astats.lastWidened.length > ALIAS_SAMPLES) this.astats.lastWidened.shift();
    }
    return v.ok;
  }
  /** A loose join that ALIAS_STRICT=on refuses (shadow: would refuse): counted, the last ALIAS_SAMPLES kept for health. */
  #loose(what, alias, e) {
    this.astats[what]++;
    // by reason: the last alias verdict's ("words" when an offered id failed on its words alone, no alias verdict)
    const why = this.lastWhy ?? "words";
    this.astats.looseBy[why] = (this.astats.looseBy[why] ?? 0) + 1;
    this.astats.last.push({ what, alias, entity: e?.id ?? null, key: e?.key ?? null, why });
    if (this.astats.last.length > ALIAS_SAMPLES) this.astats.last.shift();
  }
  /**
   * The entity a name is filed under, made when new: `{ id, created }`, or null for a name with no key. `offeredId` (an
   * id the request listed and the model gave) is taken when it exists and the ref agrees with it (#agrees; a wrong row
   * picked from the list is ignored and counted, `offerRefused`); else the alias of the name's key; else a new entity
   * with that key as its alias. Then the span's key becomes an alias of the entity when it is free, has 3+ letters and
   * is not a NEVER word. Touches the entity (its last-seen time puts it in the next requests' <things>).
   */
  resolve(name, kind, { offeredId = 0, span = null, nowS = Math.floor(this.now() / 1000) } = {}) {
    const key = entityKey(name);
    if (!key) return null;
    const sk0 = span ? entityKey(span) : "";
    let id = null, created = false;
    if (offeredId > 0 && this.has(offeredId)) { if (this.#agrees(offeredId, key, sk0)) id = offeredId; else this.stats.offerRefused++; }
    if (id == null) {
      const hit = this.db.entByAlias(key);
      // ALIAS_STRICT: a loose alias ("warren" for Warren Buffett) is no join key: "on" files the name under its own entity
      // (entAdd returns the entity of that key when one exists); the stored alias row is left as it is
      if (hit != null && this.aliasMode !== "off" && !this.#aliasOk(key, this.#ent(hit))) { this.#loose("aliasLoose", key, this.#ent(hit)); id = this.aliasMode === "on" ? null : hit; }
      else id = hit;
    }
    if (id == null) {
      id = this.db.entAdd({ name, kind: REF_KINDS.includes(kind) ? kind : "org", key, at: nowS });
      this.db.aliasAdd(key, id); created = true; this.stats.created++;
    }
    const sk = sk0;
    if (sk && sk !== key) {
      const free = (sk.match(/\p{L}/gu) ?? []).length >= 3 && !neverKey(sk) && this.db.entByAlias(sk) == null;
      // ALIAS_STRICT: the span's key becomes an alias only when distinctive for the entity (shadow: written, counted)
      const strictOk = this.aliasMode === "off" || !free || this.#aliasOk(sk, this.#ent(id));
      if (!strictOk) this.#loose("aliasNotWritten", sk, this.#ent(id));
      if (free && (strictOk || this.aliasMode === "shadow")) { this.db.aliasAdd(sk, id); this.stats.aliased++; }
      else if (this.db.entByAlias(sk) !== id) this.stats.aliasRefused++;
    }
    this.db.entTouch(id, nowS);
    return { id, created };
  }
  /** The `n` most recently seen entities `[{ id, kind, name }]` (the request's <things>). */
  active(n = ENT_ACTIVE) { try { return this.db.entRecent(n); } catch { return []; } }
  /** The stored refs of `mint`: `[{ id, name, kind, how, span }]` ("ref" or "parody"; a parody's span is its ticker). Memory first. */
  refsOf(mint) {
    let r = this.cache.get(mint);
    if (r === undefined) {
      try {
        r = this.db.refsGet(mint).filter((x) => x.entityId !== ALL).map((x) => { const e = this.#ent(x.entityId); return e ? { id: e.id, name: e.name, kind: e.kind, how: x.how, span: x.span ?? null } : null; }).filter(Boolean);
      } catch { return []; }
    } else this.cache.delete(mint);
    this.cache.set(mint, r);
    if (this.cache.size > REFS_LRU) this.cache.delete(this.cache.keys().next().value);
    return r;
  }
  /** The ticker of `mint`'s parody (`{ ticker }`), or null. */
  parodyOf(mint) { const p = this.refsOf(mint).find((x) => x.how === "parody" && x.span); return p ? { ticker: p.span } : null; }
  /**
   * Replaces `mint`'s refs with `rows` (`[{ id, how, span }]`; a read with none is `[]`) and counts the coin once per
   * UTC day: under each entity it carries and under ALL (every coin read with refs). A coin read again the same day
   * adds only entities it did not carry earlier that day. Run it inside the caller's transaction.
   */
  setRefs(mint, rows, nowS = Math.floor(this.now() / 1000)) {
    const day = dayOf(nowS), before = this.db.refsGet(mint), counted = new Set(before.filter((x) => dayOf(x.at) === day).map((x) => x.entityId));
    const uniq = new Map();
    for (const r of rows) if (Number.isInteger(r.id) && r.id > 0 && (r.how === "ref" || r.how === "parody")) { const k = `${r.id}|${r.how}`; if (!uniq.has(k)) uniq.set(k, { entityId: r.id, how: r.how, span: r.span ?? null, at: nowS }); }
    const list = [{ entityId: ALL, how: "read", span: null, at: nowS }, ...uniq.values()];
    this.db.refsReplace(mint, list);
    for (const id of new Set(list.map((x) => x.entityId))) if (!counted.has(id)) this.db.entDayAdd(day, id, 1);
    this.cache.delete(mint);
  }
  /** Drops `mints` from memory (after a failed transaction). */
  forget(mints) { for (const m of mints) this.cache.delete(m); this.names.clear(); }
  /**
   * The document-frequency facts of entity `id`: `{ id, umbrella, why, days, carriedDays, coins, total, share, cold }`
   * (`why` "never", "days", "share" or null). Memoised DF_MEMO_MS.
   */
  df(id, nowS = Math.floor(this.now() / 1000)) {
    const m = this.memo.get(id), t = nowS * 1000;
    if (m && t - m.at < DF_MEMO_MS) return m.df;
    const since = dayOf(nowS - (DF_WINDOW - 1) * 86_400);
    const e = this.#ent(id);
    let df;
    try {
      const all = this.db.entDaysOf(ALL, since), own = e ? this.db.entDaysOf(id, since) : [];
      const total = all.reduce((s, r) => s + r.coins, 0), coins = own.reduce((s, r) => s + r.coins, 0);
      const days = all.length, cold = days < DF_WARM_DAYS, carriedDays = own.filter((r) => r.coins >= DF_DAY_COINS).length;
      const share = total > 0 ? coins / total : 0;
      const why = !e || umbrellaKey(e.key) ? "never" : carriedDays >= DF_DAYS ? "days" : total >= DF_MIN_TOTAL && share > DF_SHARE ? "share" : null;
      df = { id, umbrella: why != null, why, days, carriedDays, coins, total, share, cold };
    } catch { df = { id, umbrella: true, why: "store", days: 0, carriedDays: 0, coins: 0, total: 0, share: 0, cold: true }; }
    this.memo.set(id, { at: t, df });
    if (this.memo.size > 20_000) this.memo.delete(this.memo.keys().next().value);
    this.stats.specificAsked++; if (df.umbrella) this.stats.umbrella++;
    return df;
  }
  /** Whether entity `id` is specific enough to link stories (not an umbrella: see df). */
  specific(id, nowS) { return !this.df(id, nowS).umbrella; }
  /** Drops coin_refs rows and entity_days rows older than KEEP_DAYS. Returns `{ refs, days }` rows deleted. */
  trim(nowS = Math.floor(this.now() / 1000)) {
    const cutS = nowS - KEEP_DAYS * 86_400;
    let refs = 0, days = 0;
    try { refs = this.db.refsTrim(cutS); days = this.db.entDaysTrim(dayOf(cutS)); } catch { /* next time */ }
    if (refs) this.cache.clear();
    return { refs, days };
  }
  /** Health: `{ entities, aliases, days, created, aliased, aliasRefused, offerRefused, specificAsked, umbrella }`. */
  snapshot(nowS = Math.floor(this.now() / 1000)) {
    let entities = null, aliases = null, days = null;
    try { entities = this.db.entCount(); aliases = this.db.aliasCount(); days = this.db.entDaysOf(ALL, dayOf(nowS - (DF_WINDOW - 1) * 86_400)).length; } catch { /* unknown */ }
    const out = { entities, aliases, days, created: this.stats.created, aliased: this.stats.aliased, aliasRefused: this.stats.aliasRefused, offerRefused: this.stats.offerRefused, specificAsked: this.stats.specificAsked, umbrella: this.stats.umbrella };
    // ALIAS_STRICT shadow / on: loose alias hits, aliases not written, loose offered ids (refused under on), the last samples
    if (this.aliasMode !== "off") out.aliasStrict = { mode: this.aliasMode, aliasLoose: this.astats.aliasLoose, aliasNotWritten: this.astats.aliasNotWritten, offerLoose: this.astats.offerLoose, last: this.astats.last.slice(-10), looseBy: { ...this.astats.looseBy }, widened: { ...this.astats.widened }, lastWidened: this.astats.lastWidened.slice(-10) };
    return out;
  }
}
