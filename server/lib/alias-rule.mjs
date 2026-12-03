// Distinctive aliases (ALIAS_STRICT, Fable plan step 4a): which entity aliases may stand as JOIN KEYS. An alias that is
// a common word, a pronoun or a person's first name alone ("warren", "buffet", "him", "currency" for Warren Buffett)
// joins coins about other things to the entity (Elizabeth Warren, Jimmy Buffett, any coin with "currency" in it), so it
// must not be used to file a coin under an entity or to join stories. There is no dictionary on the machine, so "not a
// dictionary word" is told apart by structure, the shared word lists (the NEVER lists, the story groups' STOP list, the
// name features' filler and function words, a few memorial words) and, optionally, the waves' launch-name baseline
// (`common(word)`: true when the word is common in launch names).
//
// Pure: no import from lib/entities.mjs (which imports the tagger, which imports this module's users); nothing is
// fetched or stored. No letter folding: story-events' doubled-letter fold makes buffet = buffett, which must never be
// used for an entity alias.
import { NEVER } from "../scripts/subject-replay.mjs";
import { STOP } from "../scripts/story-groups.mjs";
import { NAME_FILLER, FUNCTION_WORDS } from "./name-features.mjs";

/** Words of a death or memorial coin that never tell one subject from another ("RIP Michael Caine" vs "RIP Nancy Pelosi"). */
export const MEMORIAL_WORDS = Object.freeze(["rip", "rest", "peace", "memorial", "memory", "farewell", "goodbye"]);
/** Words that never make a name or alias distinctive. */
export const WEAK = new Set([...Object.values(NEVER).flat(), ...STOP, ...NAME_FILLER, ...FUNCTION_WORDS, ...MEMORIAL_WORDS]);
const STANDING_NAMES = new Set(NEVER.standing);
const letters = (w) => (String(w).match(/\p{L}/gu) ?? []).length;
/** The strong words of a key (an entityKey: lower case, words split by single spaces): 3+ letters, not WEAK. */
export const strongWords = (key) => String(key ?? "").split(" ").filter((w) => w && letters(w) >= 3 && !WEAK.has(w));

/** Levenshtein distance of two short strings, stopping past `max` (returns max + 1). */
function dist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); low = Math.min(low, cur[j]); }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
/** Whether alias word `w` spells key word `k`: the same, or (5+ letters both) at most 2 edits, (4 letters) at most 1. */
export function nearWord(w, k) {
  if (w === k) return true;
  const n = Math.min(letters(w), letters(k));
  if (n < 4) return false;
  return dist(w, k, n >= 5 ? 2 : 1) <= (n >= 5 ? 2 : 1);
}
const ROMAN = { i: "1", ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };
const numeral = (w) => ROMAN[w] ?? w;
/**
 * Whether alias words `ws` are key words `ks` with a leading run of 2+ key words written as its initials ("gta 6",
 * "gta vi" for grand theft auto vi): the first alias word is those initials, the rest are the key's remaining words
 * (a number written either way).
 */
function acronymForm(ws, ks) {
  for (let j = 2; j < ks.length; j++) {
    if (ws[0] !== ks.slice(0, j).map((k) => k[0]).join("")) continue;
    const rest = ks.slice(j);
    if (rest.length === ws.length - 1 && rest.every((k, i) => numeral(k) === numeral(ws[i + 1]))) return true;
  }
  return false;
}

/**
 * Whether `alias` (an entityKey) may stand for entity `e` (`{ key, kind }`) as a join key: `{ ok, why }`.
 * - the entity's own key: ok ("key");
 * - 2+ words: ok only as a spelling of the entity's own name: every strong word a key word or a near spelling of one
 *   (nearWord), one of them not the person's given name ("words"); the key's words glued otherwise ("glued"); its
 *   initials and tail ("acronym"); else "other_words" (no strong word: "weak_words");
 * - 1 word: ok when it is a standing name that is a non-given word of the key ("trump" for Donald Trump: "standing_name");
 *   not ok when under 4 letters or WEAK ("weak"); ok when it is the key's words glued ("warrenbuffett") or a
 *   person's given name glued to 4+ letters of the surname ("warrenbuffet") ("glued"), or when it holds a key word of 5+
 *   letters that is not the person's given name ("buffett", "buffettcoin": "key_word"); not ok when it holds none
 *   ("given_name" for the given name alone, else "no_key_word": "buffet", "oracle", "melania" for Donald Trump), when it
 *   is exactly such a key word and `common(word)` says launch names use it commonly ("common"), or when it is exactly
 *   one word of a multi-word key of something that is not a person ("energy" or "bloom" for Bloom Energy: "part_of_name").
 */
export function aliasDistinctive(alias, e, { common = null } = {}) {
  if (!alias || typeof alias !== "string" || !e?.key) return { ok: false, why: "empty" };
  if (alias === e.key) return { ok: true, why: "key" };
  const words = alias.split(" ").filter(Boolean);
  const ks = e.key.split(" ").filter(Boolean), given = e.kind === "person" && ks.length >= 2 ? ks[0] : null;
  if (words.length >= 2) {
    // 2+ words: only a spelling of the entity's own name. Every strong word is a word of the key or a near spelling of
    // one, and one of them is not the person's given name ("warren buffet", "werrun beffutt"); or the key's words glued
    // differently; or its initials and tail ("gta 6" / "gta vi" for grand theft auto vi). An alias that names something
    // else ("hal finney" for peanut the squirrel, "black friday" for cyber monday, "elizabeth warren" or "jimmy buffett"
    // for Warren Buffett, "oracle of omaha": a nickname shares no word and cannot be told from a wrong link) is no join key.
    const sw = strongWords(alias);
    if (!sw.length) return { ok: false, why: "weak_words" };
    const near = (w) => ks.find((k) => nearWord(w, k)) ?? null;
    const hits = sw.map(near);
    if (hits.every(Boolean) && hits.some((k) => k !== given)) return { ok: true, why: "words" };
    if (words.join("") === ks.join("")) return { ok: true, why: "glued" };
    if (acronymForm(words, ks)) return { ok: true, why: "acronym" };
    return { ok: false, why: "other_words" };
  }
  // a standing name that is a word of the entity's own key ("trump" for Donald Trump, "musk" for Elon Musk) names it
  if (STANDING_NAMES.has(alias) && ks.includes(alias) && alias !== given) return { ok: true, why: "standing_name" };
  if (letters(alias) < 4 || WEAK.has(alias)) return { ok: false, why: "weak" };
  if (ks.length >= 2 && alias === ks.join("")) return { ok: true, why: "glued" };
  if (given && alias.startsWith(given) && alias.length >= given.length + 4 && ks[1].startsWith(alias.slice(given.length, given.length + 4))) return { ok: true, why: "glued" };
  const hit = ks.find((k) => k !== given && letters(k) >= 5 && !WEAK.has(k) && alias.includes(k));
  if (!hit) return { ok: false, why: alias === given ? "given_name" : "no_key_word" };
  if (alias === hit && typeof common === "function") { let c = false; try { c = !!common(alias); } catch { c = false; } if (c) return { ok: false, why: "common" }; }
  if (alias === hit && e.kind !== "person" && ks.length >= 2) return { ok: false, why: "part_of_name" };
  return { ok: true, why: "key_word" };
}

/**
 * Whether a ref (its name's key `key`, its span's key `sk`) offered as entity `e` names that entity by its words: every
 * strong word of the name's key is a word of the entity's key, and one of them is not the person's given name. "Buffett"
 * and "Warren Buffett" agree with Warren Buffett; "Elizabeth Warren", "Jimmy Buffett" and "Warren" alone do not.
 */
export function wordsAgree(key, e) {
  if (!key || !e?.key) return false;
  const ks = e.key.split(" ").filter(Boolean), own = new Set(ks), given = e.kind === "person" && ks.length >= 2 ? ks[0] : null;
  const sw = strongWords(key);
  return sw.length > 0 && sw.every((w) => own.has(w)) && sw.some((w) => w !== given);
}

/**
 * The launch-name baseline as a `common(word)` test: true when the waves' 30-day name counts (lib/name-counts.mjs
 * Baseline, `base()` the current one or null) give the word a share of launches at or above `share` (story-events'
 * commonShare, 2e-4). No baseline yet: false (the structural rules still apply).
 */
export function commonFromBaseline(base, share = 2e-4) {
  return (word) => {
    let b = null;
    try { b = typeof base === "function" ? base() : base; } catch { b = null; }
    if (!b || !(b.launches > 0) || typeof b.get !== "function") return false;
    const g = b.get(word);
    return !!g && !g.missing && ((Number(g.C) || 0) + 0.5) / b.launches >= share;
  };
}
