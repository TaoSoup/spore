// Topic tags (TOPIC_TAGS=on, docs/THEME-CARDS-SPEC.md Stage 1): what a coin is ABOUT, as 1 to 3 short tags the tagger's
// model gives with every read ("hanukkah", "jewish"), so later code can find coins that share a topic. This module is
// pure: it cleans what the model gave (cleanTopics) and folds a tag to the key two tags are compared by (topicKey). No
// block list and no flagText: the owner's rule is that nothing is blocked for crude or offensive text (Dec 3).

/**
 * What coin_tags.topics_v says of a coin's tags: 0 never asked; TOPICS_VERSION (1) given with a read of the tagger (the
 * ride-along answer: an [] there is asked once more on its own); TOPICS_ASKED (2) given by a tags-only ask (final,
 * [] too). Both 1 and 2 count as "has topics" for readers.
 */
export const TOPICS_VERSION = 1, TOPICS_ASKED = 2;
/** At most this many tags a coin, words a tag and characters a tag. */
export const TOPICS_MAX = 3, TOPIC_WORDS = 2, TOPIC_CHARS = 24;

/**
 * One tag as it may be stored: NFKC, lower case, letters (with their marks), digits, spaces and hyphens only (an
 * apostrophe is taken out, any other character becomes a space), hyphens trimmed off each word's ends, at most
 * TOPIC_WORDS words; when those are longer than TOPIC_CHARS the last word goes, and a single word longer than that is
 * no tag. "" when nothing usable is left (no letter or digit).
 */
export function cleanTopic(s) {
  if (typeof s !== "string" || s.length > 200) return "";
  const t = s.normalize("NFKC").toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N} -]+/gu, " ");
  const words = t.split(/\s+/).map((w) => w.replace(/^-+|-+$/g, "")).filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, TOPIC_WORDS);
  while (words.length > 1 && [...words.join(" ")].length > TOPIC_CHARS) words.pop();
  const out = words.join(" ");
  return out && [...out].length <= TOPIC_CHARS ? out : "";
}

/**
 * The key two tags are compared by: the cleaned tag with hyphens and spaces alike ("post-quantum" = "post quantum") and
 * a trailing plural "s" dropped when what is left ends in a letter and has 3+ characters ("memes" -> "meme", "cats" ->
 * "cat"; "gas" stays). "" for a tag that cleans to nothing.
 */
export function topicKey(s) {
  const t = cleanTopic(s).replace(/-/g, " ").replace(/\s+/g, " ").trim();
  const m = /^(.*\p{L})s$/u.exec(t);
  if (m) {
    const last = m[1].split(" ").pop();
    if ([...last].length >= 3) return m[1];
  }
  return t;
}

/**
 * A reply's `topics` as stored: each cleaned (cleanTopic), in the model's order, one per key (topicKey: the first
 * spelling stays), at most TOPICS_MAX. [] for an empty or unusable list; null when `v` is not a list at all (the entry
 * did not carry the field, so nothing is stored and the coin may be asked again).
 */
export function cleanTopics(v) {
  if (!Array.isArray(v)) return null;
  const out = [], keys = new Set();
  for (const x of v.slice(0, 20)) {
    const t = cleanTopic(x), k = t ? topicKey(t) : "";
    if (!t || !k || keys.has(k)) continue;
    keys.add(k); out.push(t);
    if (out.length >= TOPICS_MAX) break;
  }
  return out;
}
