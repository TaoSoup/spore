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
/**
 * Words a 2+ word alias or a ref's name may add to the entity's own name and still name it: function words, memorial
 * words, wrapper words and plain descriptors that never make another thing ("rip warren buffett", "the buffett coin",
 * "official shiba inu token", "fortnite game", "grok ai", "simpsons episode"). Any other added word, weak or not, names
 * something else: "fortnite inu" is a dog meme, not Fortnite 2; "post quantum inu" is not the post-quantum crypto
 * narrative; "tesla cat" is not Tesla. Numbers are judged apart (addedWords).
 */
export const NEUTRAL = new Set([...FUNCTION_WORDS, ...MEMORIAL_WORDS, "a", "an", "of", "on", "in", "to", "is", "at", "by", "my", "it", "as", "the", "coin", "token", "official",
  "sol", "solana", "real", "og", "classic", "game", "games", "ai", "bot", "meme", "memes", "stock", "episode", "app", "year"]);
/** Web address endings: as an alias's last word they are the thing's own site ("axiom trade" for axiom.trade, "j7tracker io"). */
const SITE_ENDINGS = new Set(["io", "com", "net", "org", "xyz", "fun", "app", "trade", "gg", "tv", "co", "so", "me", "ai"]);
/**
 * Endings an alias's last word may have to be read as the thing's own web address in stage 2 (siteOf). Wider than
 * SITE_ENDINGS on purpose: those also let a 2+ word alias drop its last word in stage 1, where "market" or "club" would
 * hide a real added word ("bitcoin market").
 */
const SITE_ADDRESS_ENDINGS = new Set([...SITE_ENDINGS, "business", "market", "gov", "site", "wtf", "lol", "dev", "info", "club"]);
/**
 * Of those, the endings that are also plain words in launch names ("bitcoin market", "pepe club"): read as an address
 * only when the label carries a digit, is a ticker or is a 2+ word key glued ("4chan business", "pqc market").
 */
const WORD_ENDINGS = new Set(["business", "market", "site", "wtf", "lol", "dev", "info", "club"]);
/** Market tickers the letters of the entity key cannot give (alias -> entity key); the owner extends it. */
export const MARKET_TICKERS = Object.freeze({ zec: "zcash", xbt: "bitcoin", eth: "ethereum" });
/** Tickers in the WEAK lists that may still stand for their own entity as a ticker ("btc" for Bitcoin). */
export const TICKER_WEAK_OK = Object.freeze(new Set(["btc", "eth", "usdc"]));
/**
 * Entities (full keys, never the word alone) whose first word is the name people use: "satoshi" stands for Satoshi
 * Nakamoto, not for Satoshi Kon; "poppy" for Poppy the opossum. A listed name needs no baseline check. Only listed keys:
 * "jonathan" for Jonathan the oldest tortoise or "niger" for Niger the cat would take a person's name or a country
 * (review, Dec 7). The owner extends it (the measured "X the Y" entities with 8+ coins, Dec 7).
 */
export const MONONYM_KEYS = Object.freeze(new Set(["satoshi nakamoto", "jensen huang", "pepe the frog", "poppy the opossum", "fiona the hippo",
  "duval the white bull", "krusty the clown", "bitnut the squirrel", "puppe the orangutan", "bobo the bear", "ollie the oracle octopus",
  "xiaobai the raccoon", "peanut the squirrel", "luca the sea lion", "winnie the pooh"]));
/** Endings glued to a name in launch names that add no other thing ("dogemas", "hanukkoin", "grokbot", "satoshicoin"). */
export const GLUE_TAILS = Object.freeze(["mas", "coin", "koin", "coins", "token", "bot"]);
const STANDING_NAMES = new Set(NEVER.standing);
const letters = (w) => (String(w).match(/\p{L}/gu) ?? []).length;
/** The strong words of a key (an entityKey: lower case, words split by single spaces): 3+ letters, not WEAK. */
export const strongWords = (key) => String(key ?? "").split(" ").filter((w) => w && letters(w) >= 3 && !WEAK.has(w));
const ROMAN = { i: "1", ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };
/** A number word as its digits: Roman numerals mapped, a version's "v" dropped ("ii" and "v2" are "2"). */
const numeral = (w) => ROMAN[w] ?? String(w).replace(/^v(?=\d)/, "");
/**
 * A version or number word: digits, a version ("v3") or a size ("4b", "512m", "8gb"), or a Roman numeral of 2+ letters
 * ("ii", "vi"; "x" and "v" alone are names). Words like "7up", "5g" or "100x" are not numbers.
 */
const numberWord = (w) => /^v?\d+(?:b|m|k|gb)?$/.test(w) || (w.length >= 2 && w in ROMAN);
/** Whether number word `w` adds a number to a key whose numbers are `keyNums`: a key with none takes any; else only its own. */
const numberAdded = (w, keyNums) => keyNums.length > 0 && !keyNums.includes(numeral(w));
/**
 * The words of `words` that the entity's key words `ks` do not hold: not a key word or a near spelling of one, not
 * NEUTRAL, not 3+ letters inside a key word of 5+ ("doge" of dogecoin, "wif" of dogwifhat), and not a number when the
 * key has none ("grok 5", "rsa 2048": a version of the same thing). A number is the key's own only when it is the key's
 * number written either way ("fortnite ii" for fortnite 2); another number is added ("fortnite 3" is not Fortnite 2).
 */
function addedWords(words, ks) {
  const keyNums = ks.filter(numberWord).map(numeral);
  return words.filter((w, i) => {
    if (NEUTRAL.has(w)) return false;
    if (i === words.length - 1 && i > 0 && SITE_ENDINGS.has(w)) return false;
    if (numberWord(w)) return numberAdded(w, keyNums);
    if (ks.some((k) => nearWord(w, k))) return false;
    return !(letters(w) >= 3 && ks.some((k) => letters(k) >= 5 && k !== w && k.includes(w)));
  });
}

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
 *   (nearWord), one of them not the person's given name, and no added word but NEUTRAL ones ("words"; an added word, weak
 *   or not: "added_words", "fortnite inu" for Fortnite 2); the key's words glued otherwise ("glued"); its initials and
 *   tail ("acronym"); else "other_words" (no strong word: "weak_words");
 * - 1 word: ok when it is a standing name that is a non-given word of the key ("trump" for Donald Trump: "standing_name");
 *   not ok when under 4 letters or WEAK ("weak"); ok when it is the key's words glued ("warrenbuffett") or a
 *   person's given name glued to 4+ letters of the surname ("warrenbuffet") ("glued"), or when it holds a key word of 5+
 *   letters that is not the person's given name ("buffett", "buffettcoin": "key_word"); not ok when it holds none
 *   ("given_name" for the given name alone, else "no_key_word": "buffet", "oracle", "melania" for Donald Trump), when it
 *   is exactly such a key word and `common(word)` says launch names use it commonly ("common"), or when it is exactly
 *   one word of a multi-word key of something that is not a person ("energy" or "bloom" for Bloom Energy: "part_of_name").
 * A refusal other than "empty" or "common" then goes through stage 2 (widenedVerdict), which can only accept: the
 * entity's ticker ("btc", "usdc", "nvdax": "ticker"), its own one-word name ("satoshi", "fiona": "own_name"), a
 * spelling ("hannukah", "zatoshi": "spelling"), a seasonal or coin ending glued to its name ("dogemas": "blend") or its
 * own web address ("zcash com": "site").
 */
export function aliasDistinctive(alias, e, { common = null } = {}) {
  const v = strictVerdict(alias, e, common);
  // a listed own name needs no baseline check ("fiona" for Fiona the Hippo is common in launch names because of her)
  if (v.why === "common" && MONONYM_KEYS.has(e.key) && alias === e.key.split(" ")[0]) return { ok: true, why: "own_name" };
  if (v.ok || v.why === "empty" || v.why === "common") return v;
  return widenedVerdict(alias, e, common) ?? v;
}

/**
 * Whether `x` has a ticker's shape: at most one vowel, and that only as its first or last letter ("btc", "spcx", "usdc",
 * "nvda", "gta", "wlfi"); a vowel inside makes a word ("hank" for hanukkah, "tea", "gol") (re-check, Dec 7: the launch-
 * name baseline cannot tell them apart, a popular ticker is common because it is that thing's).
 */
const tickerShape = (x) => { const v = [...x].map((c, i) => ("aeiou".includes(c) ? i : -1)).filter((i) => i >= 0); return v.length === 0 || (v.length === 1 && (v[0] === 0 || v[0] === x.length - 1)); };
/** Whether the letters of `a` appear in `g` in order. */
const subseq = (a, g) => { let i = 0; for (const c of g) if (c === a[i]) i++; return i === a.length; };
/**
 * Whether `x` is a market-ticker abbreviation of the key words `ks` (never a person's): 3-5 letters, not WEAK (unless
 * TICKER_WEAK_OK), starting with the key's first letter, shorter than the glued key, its letters in the glued key in
 * order, not itself a key word, and with a 2+ word key not drawn from the first word alone ("usdc" of usd coin, "gta",
 * "pqc"; never "bloom" of bloom energy, "pve" of pve runner).
 */
function abbreviates(x, ks, kind) {
  if (kind === "person" || !/^\p{L}{3,5}$/u.test(x) || (WEAK.has(x) && !TICKER_WEAK_OK.has(x))) return false;
  const g = ks.join("");
  // not a run of letters inside one key word ("space" of spacex, "fort", "stark", "honey" of honeytokens: plain words) and at
  // most one vowel ("tea" for tesla): tickers are consonant strings ("btc", "nvda", "spcx", "tsla", "pqc")
  return x[0] === g[0] && x.length < g.length && subseq(x, g) && !ks.includes(x) && (ks.length === 1 || !subseq(x, ks[0]))
    && !ks.some((k) => k.includes(x)) && tickerShape(x);
}
/**
 * Whether one-word alias `a` is entity `e`'s ticker: a MARKET_TICKERS row, an abbreviation, or a tokenised stock's "x"
 * form ("nvdax"). No baseline check: a popular ticker ("spcx", "gta", "pqc") is common in launch names because it is
 * that thing's (re-check, Dec 7).
 */
const tickerOf = (a, e, ks) => MARKET_TICKERS[a] === e.key || abbreviates(a, ks, e.kind) || (a.length >= 5 && a.endsWith("x") && abbreviates(a.slice(0, -1), ks, e.kind));
/**
 * Whether `x` is a spelling of name word `k`: 5+ letters both, the same first letter or length, and at most 1 edit, or 2
 * when both have 7+ letters and the two use the same letters (a doubled or moved letter: "hannukah" for hanukkah). Two
 * edits that bring in other letters glue another word on ("starkcat" for starknet, "anthropad", "clownflare", "fortnify";
 * "gooby" for gubby, "nascat" for nasdaq); nor is the key cut or lengthened ("space" for spacex) (review, Dec 7).
 */
const letterSet = (w) => [...new Set(w)].sort().join("");
const spells = (x, k) => {
  const n = Math.min(letters(x), letters(k));
  // a cut or a lengthened key is not a spelling: "space" for spacex is a word of its own, "satoshis" the sats unit
  if (n < 5 || !(x[0] === k[0] || x.length === k.length) || x.startsWith(k) || k.startsWith(x)) return false;
  // one edit; in a word under 7 letters only a letter added or dropped ("nvdia"): one letter swapped makes another
  // word there ("bitman", "batmen" for batman) (re-check, Dec 7)
  if (x === k || (dist(x, k, 1) <= 1 && (n >= 7 || x.length !== k.length))) return true;
  return n >= 7 && letterSet(x) === letterSet(k) && dist(x, k, 2) <= 2;
};
/** The entity's own one-word name, or null: the first word of a MONONYM_KEYS key ("satoshi", "fiona", "poppy"). */
const ownNameOf = (e, ks) => (ks.length >= 2 && MONONYM_KEYS.has(e.key) ? ks[0] : null);
/**
 * Stage 2 for a 2+ word alias: the entity's own web address ("site"). The last word is an address ending; the label
 * (the host's last word, a leading "www" dropped) is the glued key, the glued key without its number words (4+
 * letters: "portals fortnite com" for fortnite 2), a 2+ word person's glued key of 8+ letters it starts with
 * ("trevorbrightonart com"), or, for a one-word host, the entity's ticker ("pqc market").
 */
function siteOf(words, e, ks) {
  if (!SITE_ADDRESS_ENDINGS.has(words.at(-1))) return false;
  const host = words.slice(0, -1);
  if (host[0] === "www") host.shift();
  if (!host.length) return false;
  const label = host.at(-1), g = ks.join(""), g0 = ks.filter((k) => !numberWord(k)).join("");
  // a word ending ("market", "club") reads as an address only for a label that is no plain name ("bitcoin market" is not
  // bitcoin.market's: it adds a word)
  if (WORD_ENDINGS.has(words.at(-1)) && !/\d/.test(label) && ks.length < 2 && !(host.length === 1 && tickerOf(label, e, ks))) return false;
  return label === g || (letters(g0) >= 4 && label === g0) || (e.kind === "person" && ks.length >= 2 && letters(g) >= 8 && label.startsWith(g))
    || (host.length === 1 && tickerOf(label, e, ks));
}

/**
 * Stage 2 (Dec 6 widening, docs: the alias fix plan): turns a stage-1 refusal into an acceptance when the alias plainly
 * names the entity; null keeps the refusal. Never applied to "empty" or "common". 2+ words: only the entity's own web
 * address ("site"). One word, in order: its ticker ("ticker"); WEAK words stop here; the entity's own name
 * ("own_name": MONONYM_KEYS) or a spelling of it ("spelling"); a
 * spelling of a one-word key, not when stage 1 found the whole key word with letters added ("spelling": "hannukah",
 * "nvdia"; "bitcoin2x" stays refused); a name glued to a GLUE_TAILS ending ("blend": "dogemas", "jensenmas",
 * "hanukkoin"; a person's given name that is no mononym never: "warrenmas", "elonmas").
 */
function widenedVerdict(alias, e, common) {
  const words = alias.split(" ").filter(Boolean), ks = e.key.split(" ").filter(Boolean), g = ks.join("");
  if (words.length >= 2) return siteOf(words, e, ks) ? { ok: true, why: "site" } : null;
  const a = alias, v1 = strictVerdict(alias, e, common).why;
  if (tickerOf(a, e, ks)) return { ok: true, why: "ticker" };
  if (WEAK.has(a)) return null;
  const own = ownNameOf(e, ks);
  if (own && a === own) return { ok: true, why: "own_name" };
  if (own && spells(a, own)) return { ok: true, why: "spelling" };
  if (ks.length === 1 && v1 !== "added_letters" && spells(a, g)) return { ok: true, why: "spelling" };
  const given = e.kind === "person" && ks.length >= 2 ? ks[0] : null;
  for (const t of GLUE_TAILS) {
    if (!a.endsWith(t) || a.length < t.length + 4) continue;
    const stem = a.slice(0, -t.length);
    if (stem === own) return { ok: true, why: "blend" };
    // a key word, not the given name, of 5+ letters or the whole key ("huangmas", "cheemsmas", "grokcoin"; not
    // "doomcoin" for Doctor Doom, as stage 1 refuses "doom" alone); or most of a one-word key whose rest is no web word
    // ("dogemas", "hanukkoin", "ansemas"; not "pumpbot" for pumpfun). No baseline check: "doge" and "grok" are common
    // because they are those things (review and re-check, Dec 7)
    if (ks.includes(stem) && stem !== given && !WEAK.has(stem) && (letters(stem) >= 5 || ks.length === 1)) return { ok: true, why: "blend" };
    const rest = g.slice(stem.length);
    if (ks.length === 1 && stem.length >= Math.max(4, Math.ceil(g.length / 2)) && g.startsWith(stem) && !SITE_ADDRESS_ENDINGS.has(rest)) return { ok: true, why: "blend" };
  }
  return null;
}

/** Stage 1: the Dec 4 structural rule (see aliasDistinctive). */
function strictVerdict(alias, e, common) {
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
    // ... and it adds no word of its own but NEUTRAL ones: "fortnite inu" for Fortnite 2 ("inu" is weak, so its strong
    // words alone would pass) names a dog meme, not the game ("added_words")
    const spelt = hits.every(Boolean) && hits.some((k) => k !== given);
    if (spelt && !addedWords(words, ks).length) return { ok: true, why: "words" };
    if (words.join("") === ks.join("")) return { ok: true, why: "glued" };
    if (acronymForm(words, ks)) return { ok: true, why: "acronym" };
    return { ok: false, why: spelt ? "added_words" : "other_words" };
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
  // what the glued word holds besides the key word must add nothing ("fortniteinu", "schrodingerscat", "qbitcoin",
  // "huangmas" name other things; "buffettcoin", "bitcoins", "postquantum", "thebuffett" do not): "added_letters"
  const at = alias.indexOf(hit);
  if (!gluedRestOk(alias.slice(0, at), ks) || !gluedRestOk(alias.slice(at + hit.length), ks)) return { ok: false, why: "added_letters" };
  return { ok: true, why: "key_word" };
}

/**
 * Whether `rest`, the letters a one-word alias holds before or after its key word, adds nothing: empty, a plural "s",
 * NEUTRAL words of 3+ letters ("ai" too) or the key's own words glued (in any run: "thebuffett", "buffettcoin", "rsa2048", "postquantum"), or a
 * number when the key has none (as addedWords).
 */
function gluedRestOk(rest, ks) {
  if (!rest) return true;
  const keyNums = ks.filter(numberWord).map(numeral);
  const parts = new Set([...[...NEUTRAL].filter((w) => w.length >= 3), ...ks, "s", "ai"]); // no other 1-2 letter fillers: "bitcoinsat" is not bitcoin + s + at
  // split `rest` into known parts left to right (short strings: a plain search)
  const ok = (s) => {
    if (!s) return true;
    for (let n = s.length; n >= 1; n--) {
      const p = s.slice(0, n);
      if ((parts.has(p) || (numberWord(p) && !numberAdded(p, keyNums))) && ok(s.slice(n))) return true;
    }
    return false;
  };
  return ok(rest);
}

/**
 * Whether a ref (its name's key `key`, its span's key `sk`) offered as entity `e` names that entity by its words: every
 * strong word of the name's key is a word of the entity's key, one of them is not the person's given name, and the name
 * adds no word but NEUTRAL ones ("Fortnite Inu" does not name Fortnite 2). "Buffett"
 * and "Warren Buffett" agree with Warren Buffett; "Elizabeth Warren", "Jimmy Buffett" and "Warren" alone do not.
 */
export function wordsAgree(key, e) {
  if (!key || !e?.key) return false;
  const ks = e.key.split(" ").filter(Boolean), own = new Set(ks), given = e.kind === "person" && ks.length >= 2 ? ks[0] : null;
  const sw = strongWords(key);
  if (!(sw.length > 0 && sw.every((w) => own.has(w)) && sw.some((w) => w !== given))) return false;
  // a name that adds a word of its own ("Fortnite Inu" offered as Fortnite 2) names something else (NEUTRAL)
  return addedWords(String(key).split(" ").filter(Boolean), ks).length === 0;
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
