// Coin story lines (GET /api/stories `row.storyLine`, and the header of a card without a worded post): one "Subject:
// what happened" line for EVERY coin the page lists, so a coin is never shown without whatever context there is.
//
// Where a line comes from:
// - by "model": the narrative tagger (lib/narrtags.mjs) asks for it in the same request as the coin's tag, from what
//   the request shows of that coin only (its name, ticker, description, site, X handle or search, its linked post's
//   text and, with NARRATIVE_IMAGES=on, its picture). It is checked here (checkCoinLine) with the post lines' own
//   checks (lib/post-lines.mjs checkLine: length caps, no price, hype, link, day, block-list words, no number or name
//   the coin's texts do not have) and its key phrases with keepKeys. The line states the coin's NARRATIVE like a short
//   headline (what it refers to and why it exists: "People article on viral pygmy hippo Moo Deng"), never where it was
//   read: a line that opens with its source ("Description says", "Picture shows", "Site points to", "Linked post says",
//   "This coin is") is refused (lineOpener), and so is a line that describes the coin's picture instead (lineVisual:
//   colours, drawing style, clothing, poses: "A cat wearing sunglasses drawn in neon pink"). A line that fails is
//   dropped: the tag is stored as ever, never held back by its line.
// - by "server": everything else, written here from facts only (coinServerLine): a description, else the linked post,
//   in quote marks when the server's quote rules let it through (lib/post-lines.mjs quoteText: no prediction, promise
//   of gain or call to buy, no block-list, hype or price words, not noise, no picture description) and the model has not
//   read the coin (or its line was dropped); otherwise NO_STORY ("No story yet": it
//   has nothing, or the model read it and found no story), or "Not read yet: its ..." while what it has waits for the
//   model. A coin whose name spells out a known ticker as a joke ("Useless Shitty Dollar 1" for USD1, found by the
//   tagger with STORY_LINKS on, lib/entities.mjs) gets that fact instead of NO_STORY: "Ticker USD1 re-expanded as a
//   joke name" (parodyLine, source "name"). With COIN_LINE_FALLBACK=on a coin the model read but wrote no line for is
//   quoted the same way, else named by the narrative it is filed under ("Filed under: <title>", filedLine). Never blank.
//
// `source` (where the line's substance is from; the server's reading, never the model's word):
// - a model line: the first of "post", "description" that holds a content word of the line that the coin's name and
//   ticker do not; else "picture" when its picture was sent (words a picture shows cannot be checked against text);
//   else the first text the coin has ("description", "post"); "name" when the line adds nothing to the name at all.
// - a server line: "description" or "post" for a quote, "name" for every "No story stated" / "Not read yet" / "Filed under" line.
// A line of source "name" is "name only": it never heads a card while another coin of the card has more.
//
// COIN_LINE_VERSION names the rules and instructions a stored line was made under (coin_tags.line_v). A coin whose
// stored answer is older (0: made before lines existed) is read once more for its line when it is listed on Discover
// (lib/narrtags.mjs NarrTags reline): its tag is kept, only its line is written.
import { checkLine, cleanField, isNoise, keepKeys, quoteText, quoteRefused, tellingQuote, loreQuote, pickQuote, oldQuoteReasons, ONE_FLAGS, THIN_WORDS, sharedWord, postText as cleanPost, coinText, SUBJECT_MAX, HAPPENED_MAX } from "./post-lines.mjs";
import { sideFact, salesCopy, pairHeader, NO_STORY_TOLD, NO_STORY_TOLD_YET, SITE_MIN_WORDS, PAIR_TEXT_MAX } from "./lore.mjs";
import { cleanText } from "./narrtags.mjs";
import { createHash } from "node:crypto";

// 2 (Nov 28): headline lines without a source opener ("Description says ..." read mechanical); v1 lines are read again.
// 3 (Nov 28): the line is the NARRATIVE (what the coin refers to and why it exists), never a description of its
// picture (lineVisual: "A cat wearing sunglasses drawn in neon pink and purple"); v2 lines are read again.
// 4 (Dec 4, the one-card Discover): "who or what + why now", about 10 words, at most 14 (lib/post-lines.mjs caps), the
// subject never again at the start, no "A coin about ..." filler. v3 lines are read again (reline), and KEEP SHOWING
// until they are: COIN_LINE_SHOWN is the oldest version whose stored line is still shown.
export const COIN_LINE_VERSION = 4;
/** The oldest line version still shown while it waits for its re-read (lib/narrtags.mjs storyLineOf): v3 lines differ in style only. */
export const COIN_LINE_SHOWN = 3;
/** The line of a coin whose name, description and post state no story (it has nothing, or it was read and nothing is
 * stated). Dec 4: short and plain under the coin's name ("Bonk Cat: No story yet"), from "No story stated in its name,
 * description or post". */
export const NO_STORY = "No story yet";
/** The header of a card whose coins state no story, after their count: "3 coins, no story yet" (noStoryMany). */
export const NO_STORY_MANY = "coins, no story yet";
/** The header of a card of `n` coins that state no story: "3 coins, no story yet". */
export const noStoryMany = (n) => `${Number.isInteger(n) && n >= 2 ? n : "Several"} ${NO_STORY_MANY}`;
/** How a coin's line starts while what it has was not read by the model yet ("Not read yet: its description"). */
export const NOT_READ = "Not read yet";
/** The header of a card whose coins have something, none of it read by the model yet. */
export const NO_STORY_UNREAD = "Not read yet: what these coins say";
// The names these lines had before ("Name only: ..."), kept for callers: they are the lines above now.
export const NAME_ONLY = NO_STORY, NAME_ONLY_MANY = NO_STORY_MANY, NAME_ONLY_UNREAD = NO_STORY_UNREAD, NAME_ONLY_SOME = NO_STORY_MANY;
export const SOURCES = Object.freeze(["description", "picture", "post", "name"]);

const hasWords = (s) => typeof s === "string" && /[\p{L}\p{N}]/u.test(s);
const wordsOf = (s) => String(s ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
// Words that carry no substance of their own in a coin line.
const STOP = new Set(["the", "per", "and", "for", "with", "from", "into", "onto", "about", "after", "this", "that", "its", "it's", "his", "her", "their", "was", "are", "has", "had", "have", "says", "said", "named", "name", "names", "coin", "coins", "token", "tokens", "meme", "post", "posts", "linked", "description", "picture", "shows", "show", "showing", "called", "refers", "refer", "who", "what", "which", "not", "one"]);
// What a coin line never says, beyond the post lines' checks (a coin's description is mostly the dev's promotion, and
// the model is asked to attribute its claims, so the claim itself would be on the page): a prediction (a modal or
// "going to" before a rise word: "will go up", "is going to pump", "could double"), a call to act ("before it's gone",
// "holders should", "don't miss", "get in"), and the server's own quote refusals (lib/post-lines.mjs QUOTE_REFUSE:
// pump, rich, guaranteed, buy, profit, early, potential, ...), in any part of the line.
const RISE = String.raw`(?:rise|rises|go(?:es)?\s+up|grow|increase|climb|soar|skyrocket|surge|double|triple|multiply|rally|gain|moon|pump|explode|fly|take\s+off|make\s+(?:holders?|every\s+holder))`;
const PROMISE_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?:will|shall|gonna|could|might|may|should|(?:is|are|it['’]s)?\s*(?:going|set|about|bound)\s+to)\s+(?:[\p{L}']+\s+){0,2}?${RISE}(?![\p{L}\p{N}])|before\s+(?:it['’]?s|it\s+is|they['’]?re|its)\s+(?:gone|too\s+late|sold\s+out)|holders?\s+(?:should|must|need\s+to)|(?:don['’]?t|do\s+not)\s+miss|get\s+in(?![\p{L}\p{N}])|grab\s+(?:it|yours|some|a\s+bag)|to\s+the\s+moon)`, "iu");
/** Whether a coin line (`subject` and `happened`) holds a prediction, a promise of gain or a call to act. */
export const linePromises = (l) => { const t = `${l?.subject ?? ""} : ${l?.happened ?? ""}`; return quoteRefused(t) || PROMISE_RE.test(t); };
// A line that opens with where it was read instead of what the coin is about: "Description says", "Picture shows",
// "Site points to", "Linked post says", "Its post: ...", "This coin is", "The token refers to", "According to its post",
// "Per its description", "X post says", "Ticker refers to", "Name refers to", "Dev says". The source is on the page already (the row's `source`, the AI badge's title); a light
// attribution later in the line ("..., per its post") is not an opener.
// A filler opening that says only that the coin is a coin (Dec 4): "A coin about ...", "A token for ...", "A memecoin
// named ...", "Meme coin inspired by ..."; refused as an opener too. "Meme of Iron Man's AI ..." names the story and passes.
const FILLER_RE = /^[\s"'“‘(]*(?:(?:a|an|the|this|its)\s+)?(?:(?:solana|sol|new|official|community|fun|meme|memecoin|crypto)\s+)*(?:coin|token|memecoin|meme\s*coin|project)\s+(?:about|for|named|called|inspired\s+by|based\s+on|dedicated\s+to|celebrating|honou?ring|themed\s+(?:on|around|after)|built\s+(?:on|around)|that|which)(?![\p{L}\p{N}])/iu;
// "of" alone is too wide ("Token of love from a frog" is a story), so only "the official coin of" counts as filler with it.
const OFFICIAL_RE = /^[\s"'“‘(]*(?:the\s+)?official\s+(?:coin|token|memecoin|meme\s*coin)\s+of(?![\p{L}\p{N}])/iu;
const OPENER_RE = /^[\s"'“‘(]*(?:(?:per|according\s+to|from|in)\s+(?:its|the|this|that)\s+(?:coin['’]s\s+)?(?:description|desc|picture|pic|image|logo|site|website|page|post|tweet|bio|text)(?![\p{L}\p{N}])|(?:(?:the|its|this|that|a|an|their|his|her|linked|quoted|pinned|x|twitter|(?:coin|token|dev|creator)['’]s)\s+)*(?:description|desc|picture|pic|image|logo|site|website|page|post|tweet|thread|bio|caption|text|coin|token|name|ticker|symbol|dev|developer|creator)\s*(?::|(?:says|said|say|shows|showed|show|depicts|depicted|points|pointed|reads|states|stated|claims|claimed|describes|described|mentions|calls|links|refers|references|means|features|names|is|was)(?![\p{L}\p{N}])))/iu;
/** Whether a coin line's `happened` opens with its source ("Description says ...") instead of what the coin is about. */
export const lineOpener = (happened) => OPENER_RE.test(String(happened ?? "")) || FILLER_RE.test(String(happened ?? "")) || OFFICIAL_RE.test(String(happened ?? ""));
// A line built around what the coin's PICTURE looks like instead of its story (the owner, Nov 28: "A low-poly guy with a
// lightbulb over his head" tells the reader nothing about the coin). Most single picture words are common in real news
// headlines too ("Trump wearing a garbage vest", "Gold and silver hit record highs", "Standing ovation for Jensen",
// "Neon Genesis Evangelion", "Cartoon Network show"), so one alone is not enough. Refused ("visual") when the line has
// - a drawing word that only a picture's description uses: drawn in / as / with, depicts / depicted / depicting,
//   illustration / illustrated, clipart, low-poly, 3D render(ed), pixelated, pixel art, "in the style of", art style,
//   gradient background; or
// - two or more of these signals (each counted once):
//   * a pose or look: wearing / wears / dressed in, holding, standing, sitting, smiling, grinning, posing, staring,
//     peeking, looking at;
//   * an outfit or feature: sunglasses, outfit, hoodie, or "with / in" + a feature (big eyes, long hair, a tiny hat, a
//     red cap, glasses, a beard, cat ears, a spacesuit, ...);
//   * a picture word: shows / showing / shown as, cartoon, neon, background, silhouette, pixel(s), an "X-style", "image / picture
//     / photo of";
//   * colours: two colour words, or a colour word with "colour(s) / hued / tones / tinted";
//   * a figure shape: the description starts with a creature or person ("A frog ...", "Smug dog ...", "Anime girl ...",
//     "Cat face ...": up to three words, then guy, man, girl, cat, frog, character, face, ...).
// So "A cat wearing sunglasses drawn in neon pink and purple", "Pixel pepe-style green face with white hair on a gold
// coin", "An astronaut cartoon character taking one small step" and "A frog with big eyes and a tiny hat" are refused,
// and every single-word headline above passes. `own` (the coin's name and ticker): the subject's words that are the
// coin's own name are not read (a coin named "Pink Panther Black" or "Neon" is not a picture), the rest of the line is.
// A word check is a backstop only; the tagger's instructions are what keep the picture out of the line.
const STRONG_RE = /(?<![\p{L}\p{N}])(?:drawn\s+(?:in|as|with)|depict(?:s|ed|ing)|illustrat(?:ion|ions|ed)|clip-?art|low[-\s]?poly|3d\s+render(?:ed|ing)?|pixelated|pixel[-\s]art|in\s+the\s+style\s+of|art\s+style|gradient\s+background)(?![\p{L}\p{N}])/iu;
const POSE_RE = /(?<![\p{L}\p{N}])(?:wear(?:s|ing)?|dressed\s+(?:in|as|up)|holding|standing|sitting|smiling|grinning|posing|staring|peek(?:s|ing)|looking\s+at)(?![\p{L}\p{N}])/iu;
const FEATURES = String.raw`(?:eyes|hair|hat|cap|beanie|beard|mustache|moustache|glasses|sunglasses|ears|tongue|smile|grin|spacesuit|costume|helmet|scarf|bow\s*tie|horns|wings|fangs|teeth)`;
const FEATURE_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:sunglasses|outfit|hoodie|(?:with|in|wearing)\s+(?:(?:a|an|the|his|her|its|their)\s+)?(?:[\p{L}-]+\s+){0,2}?${FEATURES})(?![\p{L}\p{N}])`, "iu");
const PICWORD_RE = /(?<![\p{L}\p{N}])(?:shows|showing|shown\s+as|cartoon(?:s|ish|y)?|neon|background|silhouettes?|(?<!google\s)pixels?|[\p{L}]+-style|(?:image|picture|photo|pic)s?\s+of)(?![\p{L}\p{N}])/iu;
const FIGURES = String.raw`(?:guy|man|men|woman|women|girl|boy|kid|baby|person|character|figure|face|head|creature|mascot|astronaut|alien|robot|wizard|cat|kitten|dog|puppy|shiba|frog|toad|hamster|monkey|ape|bear|pig|duck|bird|penguin|fish|shark|rabbit|bunny|mouse|rat|fox|wolf|lion|tiger|horse|cow|goat|owl|chicken|capybara|hippo|seal|otter|panda|koala|sloth|lizard|snake|dragon)`;
const FIGURE_RE = new RegExp(String.raw`^[\s"'“‘(]*(?:(?:a|an|the)\s+)?(?:[\p{L}-]+\s+){0,3}?${FIGURES}(?![\p{L}\p{N}])`, "iu");
const COLOURS = String.raw`(?:red|orange|yellow|green|blue|purple|violet|pink|magenta|cyan|teal|turquoise|brown|black|white|gr[ae]y|gold(?:en)?|silver|beige|crimson|lime|navy|maroon)`;
const COLOUR_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])${COLOURS}(?![\p{L}\p{N}])`, "giu");
const COLOUR_WORD_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:colou?r(?:s|ed|ful)?|hued?|tones?|tinted)(?![\p{L}\p{N}])`, "iu");
/**
 * Whether a coin line (`subject` and `happened`, or a string) describes the coin's picture instead of its story (see
 * above). `own`: the coin's name and ticker (a string), whose words are not read in the subject. `figure` false: the
 * figure shape is not a signal, for a POST's line or quote (lib/coinrows.mjs), whose subject doing something is the
 * post's event ("A cat in a wizard hat walks across a stage"), written from the post's text, not from a coin's picture.
 */
export function lineVisual(l, { own = "", figure: shape = true } = {}) {
  const str = typeof l === "string";
  const ownSet = new Set(wordsOf(own));
  const subj = str ? "" : String(l?.subject ?? "").replace(/[\p{L}\p{N}]+/gu, (w) => (ownSet.has(w.toLowerCase()) ? " " : w));
  const happened = str ? l : String(l?.happened ?? "");
  const t = `${subj} : ${happened}`;
  if (STRONG_RE.test(t)) return true;
  const cs = new Set((t.match(COLOUR_RE) ?? []).map((w) => w.toLowerCase().replace(/^grey$/, "gray").replace(/^golden$/, "gold")));
  // the figure shape is read where a description starts: the line's `happened` (or the string), else a subject that is
  // not the coin's own name
  const figure = shape && (FIGURE_RE.test(happened) || (hasWords(subj) && FIGURE_RE.test(subj.trim())));
  const n = [POSE_RE.test(t), FEATURE_RE.test(t), PICWORD_RE.test(t), cs.size >= 2 || (cs.size >= 1 && COLOUR_WORD_RE.test(t)), figure].filter(Boolean).length;
  return n >= 2;
}
const inHay = (w, hay) => hay.includes(w) || (w.length > 4 && w.endsWith("s") && hay.includes(w.slice(0, -1)));

/**
 * A reply's `line` read for storage: `{ subject, happened, keys }` with every field cleaned (cleanField; `happened`
 * without a final stop), `keys` only through keepKeys; `happened` "" (and no keys) when the model found nothing; null
 * when it is not an object with string subject and happened. Whether it may be shown is checkCoinLine's business.
 */
export function readCoinLine(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.subject !== "string" || typeof raw.happened !== "string") return null;
  const happened = cleanField(raw.happened, { stop: true });
  return { subject: cleanField(raw.subject), happened, keys: hasWords(happened) ? keepKeys(raw.keys, happened) : [] };
}

/**
 * What a coin's line may draw on, from a tagger description `d` (`{ name, symbol, description, website, twitter,
 * post: { handle, text } | null }`): the coin's own texts as one lower-case haystack per source.
 */
export function evidenceOf(d) {
  const post = cleanPost(d?.post?.text ?? "");
  const desc = [cleanText(d?.description, 400), cleanText(d?.website, 120), cleanText(d?.twitter, 120)].filter(Boolean).join(" ");
  return { name: `${d?.name ?? ""} ${d?.symbol ?? ""}`, post, desc, handle: cleanText(d?.post?.handle, 20) };
}

/** Where a checked model line's substance is from (see the head of the file). */
export function lineSource(line, d, { picture = false } = {}) {
  const ev = evidenceOf(d), own = new Set(wordsOf(ev.name));
  const words = wordsOf(`${line.subject} ${line.happened}`).filter((w) => [...w].length >= 3 && !STOP.has(w) && !own.has(w));
  if (!words.length) return "name";
  const post = ev.post.toLowerCase(), desc = ev.desc.toLowerCase();
  if (post && words.some((w) => inHay(w, post))) return "post";
  if (desc && words.some((w) => inHay(w, desc))) return "description";
  if (picture) return "picture";
  return desc ? "description" : post ? "post" : "name";
}

/**
 * A model's line for coin `d` checked: `{ line, why }`. `line` `{ subject, happened, keys, source }` when it may be
 * shown, else null with `why`: "empty" (the model found nothing: happened ""), "missing" (no usable line in the reply),
 * "opener" (it opens with its source, "Description says ...", not with what the coin is about: lineOpener), "promise" (a prediction, a promise of gain or a call to act: linePromises, which the attribution check of a post's
 * claim does not cover, so "buy before it pumps, per its description" is refused too), or a lib/post-lines.mjs checkLine
 * reason ("long", "hype", "price", "ungrounded", ...). The evidence is the coin's own
 * texts (its description and links count here: they are the coin's own words) and its name and ticker; with its picture
 * sent (`picture`), a name or number the texts do not have may come from the picture, so "ungrounded" and "number" are
 * let through then and only then. Pure.
 */
export function checkCoinLine(raw, d, { picture = false } = {}) {
  const l = raw && typeof raw === "object" && "happened" in raw && "subject" in raw && typeof raw.happened === "string" ? raw : null;
  if (!l) return { line: null, why: "missing" };
  if (!hasWords(l.happened)) return { line: null, why: "empty" };
  if (lineOpener(l.happened)) return { line: null, why: "opener" };
  if (linePromises(l)) return { line: null, why: "promise" };
  if (lineVisual(l, { own: `${d?.name ?? ""} ${d?.symbol ?? ""}` })) return { line: null, why: "visual" };
  const ev = evidenceOf(d);
  const src = { handle: ev.handle, coins: [{ name: d?.name ?? "", symbol: d?.symbol ?? "" }] }, line = { subject: l.subject, happened: l.happened, kind: "event" };
  let why = checkLine(line, `${ev.post} ${ev.desc}`, src);
  // With its picture, a name or number may be the picture's: the checks run once more with the line's own words as
  // evidence, so only those two pass and every later check (hype, price, link, day) still runs.
  if (picture && (why === "ungrounded" || why === "number")) why = checkLine(line, `${ev.post} ${ev.desc} ${l.subject} ${l.happened}`, src);
  if (why) return { line: null, why };
  const keys = keepKeys(l.keys, l.happened);
  return { line: { subject: l.subject, happened: l.happened, keys, source: lineSource(l, d, { picture }) }, why: null };
}

/**
 * A stored line (JSON from coin_tags.line) read back, its key phrases checked again; null for anything unusable, and for
 * a picture's description (lineVisual with `own`, the coin's name and ticker) unless `visual` is false (lib/narrtags.mjs
 * storyLineOf, which does not know the coin's name: coinStoryLine checks it again with the name).
 */
export function storedLine(v, { own = "", visual = true } = {}) {
  let o = v;
  if (typeof v === "string") { try { o = JSON.parse(v); } catch { return null; } }
  if (!o || typeof o !== "object" || typeof o.subject !== "string" || !hasWords(o.happened) || !hasWords(o.subject)) return null;
  if (visual && lineVisual(o, { own })) return null; // checked again on the way out: a picture's description is never shown
  return { subject: o.subject, happened: o.happened, keys: keepKeys(o.keys, o.happened), source: SOURCES.includes(o.source) ? o.source : "name" };
}

const listOf = (parts) => (parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);
/** A subject the server may write from a coin's name: its name, else its ticker, cleaned (no word is ever refused for being crude or offensive); "This coin" when neither has words. */
export function nameSubject(name, symbol) {
  for (const s of [name, symbol]) {
    const t = cleanField(cleanText(s, SUBJECT_MAX * 2));
    if (!hasWords(t)) continue;
    return [...t].length > SUBJECT_MAX ? `${[...t].slice(0, SUBJECT_MAX - 1).join("").trimEnd()}…` : t;
  }
  return "This coin";
}

/**
 * The fact line of a coin whose name spells out a known ticker as a joke: "Ticker USD1 re-expanded as a joke name".
 * `ticker` is cleaned here (2-6 letters or digits, upper case, without $); null for anything else.
 */
export function parodyLine(ticker) {
  const t = typeof ticker === "string" ? ticker.trim().replace(/^\$+/, "").toUpperCase() : "";
  return /^[\p{Lu}\p{N}]{2,6}$/u.test(t) ? `Ticker ${t} re-expanded as a joke name` : null;
}

/** How a coin's line names the narrative the tagger filed it under (COIN_LINE_FALLBACK=on): "Filed under: <title>". */
export const FILED_UNDER = "Filed under";
/**
 * The line of a coin filed under the narrative `title` (the tagger's own lower-case phrase): "Filed under: warren
 * buffett tribute". Only the title is used, never the narrative's `about` or `kind` (they can name someone else). null
 * when the title is empty or says nothing beyond the coin's own name: every word of it that carries substance
 * (STOP words aside) is a word of the coin's name or ticker ("fiona the hippo" for a coin named "Fiona the Hippo").
 */
export function filedLine(title, { name = "", symbol = "" } = {}) {
  // at most what keeps "Filed under: " and the title within the line caps (read here: post-lines.mjs imports this file)
  const t = cleanField(cleanText(typeof title === "string" ? title : "", HAPPENED_MAX - FILED_UNDER.length - 2));
  if (!hasWords(t)) return null;
  const own = new Set(wordsOf(`${name ?? ""} ${symbol ?? ""}`)), words = wordsOf(t).filter((w) => !STOP.has(w));
  if (!words.length || words.every((w) => own.has(w))) return null;
  return `${FILED_UNDER}: ${t}`;
}

/**
 * The line the server writes for a coin with no model line to show: `{ subject, happened, keys: [], by: "server",
 * source, quote?, filed? }`. `f`: `{ name, symbol, description (raw), post (the linked post's raw text, or null), image
 * (the coin has a picture), read (the model read it under COIN_LINE_VERSION), hadImg (its picture was sent), dropped
 * (the model's line failed the checks), parody (`{ ticker }`: the tagger found its name spells out that known ticker as
 * a joke, lib/entities.mjs), filedTitle (the title of the narrative the tagger filed it under, or null) }`.
 * - Not read by the model, or its line was dropped: its description, else its post, in quote marks when quoteText lets
 *   it through and it does not describe a picture (lineVisual) (`quote: true`, source "description" / "post").
 * - Else, a parody: parodyLine ("Ticker USD1 re-expanded as a joke name"), source "name".
 * - Nothing at all, or read by the model: NO_STORY. Not read yet: "Not read yet: its <what it has>".
 * `fallback` (COIN_LINE_FALLBACK=on, docs/HEADER-FALLBACK-SPEC.md): a coin the model READ with no line to show tries, in
 * order, its description quoted, its post quoted (the same quote rules, not loosened), the parody fact, then the
 * narrative it is filed under (filedLine: "Filed under: <title>", source "name", `filed: true`), and only then NO_STORY.
 * Its linked post's stored model line still comes before its post quoted (lib/coinrows.mjs #rowStoryLine keeps it).
 * Off (the default): exactly the lines above.
 */
export function coinServerLine(f, { fallback = false } = {}) {
  const subject = nameSubject(f?.name, f?.symbol);
  const desc = coinText(f?.description ?? ""), post = cleanPost(f?.post ?? ""), image = !!f?.image;
  const mk = (happened, source, quote = false) => ({ subject, happened, keys: [], by: "server", source, ...(quote ? { quote: true } : null) });
  const coins = [{ name: f?.name ?? "", symbol: f?.symbol ?? "" }];
  if (!f?.read || f?.dropped || fallback) {
    const d = desc ? quoteText(desc, coins) : null;
    if (d && !lineVisual(d)) return mk(d, "description", true);
    const p = post ? quoteText(f.post, coins) : null;
    if (p && !lineVisual(p)) return mk(p, "post", true);
  }
  // A coin whose name spells out a known ticker as a joke (lib/entities.mjs checkParody, read by the tagger): that
  // fact, in place of "No story stated". Source "name", so it never heads a card while another coin has more.
  const joke = parodyLine(f?.parody?.ticker);
  if (joke) return mk(joke, "name");
  // COIN_LINE_FALLBACK=on: a read coin with nothing quoted is named by the narrative it is filed under. Source "name",
  // so it never heads a card of several coins (the card shows its narrative already); it heads a coin alone.
  if (fallback && f?.read) { const fl = filedLine(f?.filedTitle, coins[0]); if (fl) return { ...mk(fl, "name"), filed: true }; }
  if (f?.read || (!desc && !post && !image)) return mk(NO_STORY, "name");
  return mk(`${NOT_READ}: its ${listOf([desc && "description", image && "picture", post && "post"].filter(Boolean))}`, "name");
}

/**
 * A coin's story line as a row carries it: the model's stored line (`m`: lib/narrtags.mjs NarrTags storyLineOf, `{ line,
 * read, hadImg, dropped }` or null) when there is one, `by: "model"`; else coinServerLine over the facts `f` (`fallback`:
 * COIN_LINE_FALLBACK=on, passed through).
 */
export function coinStoryLine(m, f, { fallback = false } = {}) {
  const own = `${f?.name ?? ""} ${f?.symbol ?? ""}`;
  const l = m?.read ? storedLine(m.line, { own }) : null;
  if (l) return { subject: l.subject, happened: l.happened, keys: l.keys, by: "model", source: l.source };
  // a stored line refused on the way out (a picture's description) counts as dropped: the coin's own words may be quoted
  let refused = false;
  if (m?.read && m.line != null && !m.dropped) { try { const o = typeof m.line === "string" ? JSON.parse(m.line) : m.line; refused = !!o && !o.dropped && hasWords(o.happened); } catch { refused = false; } }
  return coinServerLine({ ...f, read: !!m?.read, hadImg: !!m?.hadImg, dropped: !!m?.dropped || refused }, { fallback });
}

/** Whether a story line is "name only" (it says nothing beyond the coin's name). */
export const nameOnly = (l) => !l || l.source === "name";

/** A model's line too thin to take the place of the coin's or its post's own words on the New list: under three words, nothing beyond the name, or noise. */
export const thinLine = (l) => nameOnly(l) || wordsOf(l.happened).length < 3 || noiseLine(l);
/** A short line that is only noise; a longer one states something ("US Army deployed robot dogs to patrol the border"). */
const noiseLine = (l) => wordsOf(l.happened).length <= THIN_WORDS && isNoise(l.happened);
/**
 * The line of a coin on the New list (docs/NEW-VIEW-SPEC.md 7), or null when nothing it has may be shown: `own` (its model's line,
 * or its post's stored one: coinStoryLine / lib/coinrows.mjs) unless it is thin; else its post's words, the part that
 * says most (lib/post-lines.mjs tellingQuote); else its description the same way, when it says something its name does
 * not; else the thin line, unless it is noise ("Deployed using j7tracker"). `f` as coinServerLine's.
 */
export function newStoryLine(own, f, { one = false } = {}) {
  const model = own?.by === "model" ? own : null;
  if (model && !thinLine(model)) return model;
  // HEADER_ONE on: the one ladder over the same words (post, then description), else the thin line unless it is noise
  if (one) return oneLadder({ name: f?.name ?? null, symbol: f?.symbol ?? null, post: f?.post ?? null, description: f?.description ?? null }, { ownOnly: true })?.line ?? (nameOnly(model) || noiseLine(model) ? null : model);
  const coins = [{ name: f?.name ?? "", symbol: f?.symbol ?? "" }], names = new Set(wordsOf(`${f?.name ?? ""} ${f?.symbol ?? ""}`));
  const quote = (text, source) => {
    const q = text ? tellingQuote(text, coins) : null;
    return q && !lineVisual(q) && !linePromises({ happened: q }) && wordsOf(q).some((w) => !STOP.has(w) && !names.has(w)) ? { subject: nameSubject(f?.name, f?.symbol), happened: q, keys: [], by: "server", source, quote: true } : null;
  };
  return quote(f?.post, "post") ?? quote(f?.description, "description") ?? (nameOnly(model) || noiseLine(model) ? null : model);
}

// host, then [a path that shows what it is, its words]..., then the words for any other path of it
const HOSTS = [
  [/(?:^|\.)tiktok\.com$/, [[/\/video\/\d/, "a TikTok video"]], "a TikTok page"],
  [/(?:^|\.)youtube\.com$/, [[/^\/(?:watch|shorts\/.|live\/.)/, "a YouTube video"]], "a YouTube page"], [/^youtu\.be$/, [[/^\/./, "a YouTube video"]], "a YouTube page"],
  [/(?:^|\.)reddit\.com$/, [[/\/comments\/./, "a Reddit post"]], "a Reddit page"],
  [/(?:^|\.)instagram\.com$/, [[/\/p\/./, "an Instagram post"], [/\/reels?\/./, "an Instagram video"]], "an Instagram page"],
  [/^(?:t|telegram)\.me$/, [], "a Telegram page"], [/(?:^|\.)github\.com$/, [], "a GitHub page"], [/(?:^|\.)wikipedia\.org$/, [], "a Wikipedia page"],
];
const X_HOST = /(?:^|\.)(?:x|twitter)\.com$/;
/** What a link is, read from its address alone ("a TikTok video", "the site example.com"): "a website" when it cannot be named, null when it is no web link at all. The address is a stranger's: lower case, letters, digits, dots and hyphens only, 40 characters at most. */
function linkWords(url) {
  if (typeof url !== "string" || !url.trim() || url.length > 2048) return null;
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!host.includes(".") && !host.startsWith("[")) return null; // "none", "soon"
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || host.length > 40) return "a website";
  const known = HOSTS.find(([re]) => re.test(host));
  if (known) return known[1].find(([re]) => re.test(u.pathname))?.[1] ?? known[2];
  if (X_HOST.test(host)) return /^\/i\/communities\//.test(u.pathname) ? "an X community" : "a page on X";
  return `the site ${host}`;
}
/**
 * What a coin of the New list has, in the server's words, while it has no line to show: `{ k, text }` (`k`: the smaller
 * the more it says, so a card of several coins shows the best). Facts of its links only, never a guess at what they say. `f`:
 * `{ meta (its metadata row, or null), waiting (its metadata is still being read), failed (it was tried and could not be), post: { state, handle, text,
 * picture } | null (the X post it links; `state` lib/xposts.mjs: "ok", "none", "wait", "idle"), account (an X handle) }`.
 */
export function linkFact(f) {
  const p = f?.post ?? null, m = f?.meta ?? null;
  if (p) {
    const by = /^[A-Za-z0-9_]{1,15}$/.test(p.handle ?? "") ? ` by @${p.handle}` : "";
    if (p.state === "ok") return { k: 0, text: hasWords(cleanPost(p.text ?? "")) ? `links an X post${by}` : p.picture ? `links an X post${by} with only a picture` : `links an X post${by} with no words` };
    return { k: p.state === "wait" ? 1 : 2, text: p.state === "wait" ? "links an X post · reading it" : p.state === "none" ? "links an X post that cannot be read" : "links an X post · not read yet" };
  }
  if (/^[A-Za-z0-9_]{1,15}$/.test(f?.account ?? "")) return { k: 3, text: `links the X account @${f.account}` };
  for (const url of [m?.website, m?.twitter, m?.telegram]) { const w = linkWords(url); if (w) return { k: 4, text: `links ${w}` }; }
  if (f?.waiting) return { k: 5, text: "reading its details" };
  if (f?.failed) return { k: 7, text: "its details could not be read" };
  return hasWords(coinText(m?.description ?? "")) ? { k: 6, text: "no post or link, only a description" } : { k: 7, text: "no description, post or link" };
}

/**
 * A card's header (`card.line`) from its coins' story lines, for a card whose post has no words (or none): `rows` the
 * card's coin rows in page order, each with `storyLine`, `tf.buyers` and `buyers5m`; `keep` the mint the last build
 * chose (kept while it still has a line of the same kind as the best, so the header does not flip between coins as
 * buyers move). The chosen coin: the most bought (the timeframe's buyers, then the last 5 minutes') whose line is not
 * name only, a model's line before a quote. Its line becomes the header: a model's `{ kind: "event", by: "model",
 * chips: ["ai", "coin_line"], keys, of }`, a quote `{ kind: "thin", by: "server", quote: true, chips: ["coin_line"],
 * of }` (`of`: `{ mint, symbol }` of that coin, so the page can say whose line it is). No such coin: one row keeps its
 * own "No story stated" / "Not read yet" line; several get their shared name (sharedWord, else the title, the family's
 * ticker, the first coin's name) with NO_STORY_UNREAD when what they have was not read yet, else "N coins, no story
 * yet" (noStoryMany, N the rows given). A filed line ("Filed under: ...", COIN_LINE_FALLBACK=on) is name only: one row
 * keeps it with the "ai_group" chip, several read it as NO_STORY. A line
 * that describes a picture (lineVisual) is never chosen. "ai_group" is added for a grouping
 * a model made (`grouped`). `from` (a Set of mints, or null for every row): only those rows' lines may head the card
 * (lib/coinrows.mjs passes the runner's story: a minor member's line never does); with none of them saying more than
 * its name the card gets the shared-name header. Returns `{ line, mint }` (`mint` null for a name-only header).
 */
export function headerLine(rows, { keep = null, title = null, familySymbol = null, grouped = false, from = null } = {}) {
  const list = (rows ?? []).filter((r) => r?.storyLine);
  const g = grouped ? ["ai_group"] : [];
  const bought = (r) => [Number(r.tf?.buyers) || 0, Number(r.buyers5m) || 0];
  const ownOf = (r) => `${r.name ?? ""} ${r.symbol ?? ""}`;
  // `side` (LORE_FALLBACK on, lib/coinrows.mjs): a quote that is only a side fact ("spelt wrong mb") stays on its row, never heads a card
  // a line of the one picker (HEADER_ONE on, ONE_LINES) is never left out for reading like a picture: that only ranked it
  const rank = [...list].filter((r) => (!from || from.has(r.mint)) && !nameOnly(r.storyLine) && r.storyLine.side !== true && (ONE_LINES.has(r.storyLine) || !lineVisual(r.storyLine, { own: ownOf(r) }))).sort((a, b) => {
    const ma = a.storyLine.by === "model" ? 1 : 0, mb = b.storyLine.by === "model" ? 1 : 0;
    const [ba, fa] = bought(a), [bb, fb] = bought(b);
    // a pairing note of the one picker (ONE_NOTES) heads a card only when no other row has a line that may
    return mb - ma || Number(ONE_NOTES.has(a.storyLine)) - Number(ONE_NOTES.has(b.storyLine)) || bb - ba || fb - fa;
  });
  if (rank.length) {
    const kept = keep ? rank.find((r) => r.mint === keep && r.storyLine.by === rank[0].storyLine.by && ONE_NOTES.has(r.storyLine) === ONE_NOTES.has(rank[0].storyLine)) : null;
    const r = kept ?? rank[0], l = r.storyLine, of = { mint: r.mint, symbol: r.symbol ?? null };
    if (l.by === "model") return { mint: r.mint, line: { subject: l.subject, happened: l.happened, kind: "event", by: "model", quote: false, chips: ["ai", "coin_line", ...g], ...(l.keys?.length ? { keys: [...l.keys] } : null), of } };
    return { mint: r.mint, line: { subject: l.subject, happened: l.happened, kind: "thin", by: "server", quote: true, chips: ["coin_line", ...g], of, ...loreExtra(l) } };
  }
  if (!list.length) return { mint: null, line: null };
  // one row: its own line; a filed line ("Filed under: ...", COIN_LINE_FALLBACK=on) is a model's grouping, so "ai_group"
  if (list.length === 1) {
    const l0 = list[0].storyLine, l = l0.side === true ? { ...l0, happened: NO_STORY_TOLD, filed: false } : !ONE_LINES.has(l0) && lineVisual(l0, { own: ownOf(list[0]) }) ? { ...l0, happened: NO_STORY, filed: false } : l0;
    // a pair line (LORE_PAIR on) keeps what the page needs for its small print
    return { mint: null, line: { subject: l.subject, happened: l.happened, kind: "thin", by: "server", quote: false, chips: l.filed === true && !g.length ? ["ai_group"] : g, ...(l.from === "pair" ? loreExtra(l) : null) } };
  }
  const w = sharedWord(list.map((r) => ({ name: r.name, symbol: r.symbol })));
  const t = title ? nameSubject(title, null) : "";
  const fam = familySymbol ? nameSubject(null, familySymbol) : "";
  const subject = w?.word ?? (title && t !== "This coin" ? t.replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : fam && fam !== "This coin" ? `$${fam.replace(/^\$+/, "")}` : nameSubject(list[0].name, list[0].symbol));
  // a filed line counts as NO_STORY here: the card of several coins shows its narrative already (header as without it)
  const h = list.map((r) => (r.storyLine.filed === true ? NO_STORY : r.storyLine.happened));
  // every coin not read yet (or with nothing at all), at least one not read: "Not read yet"; else "No story stated"
  const happened = h.some((x) => x.startsWith(NOT_READ)) && h.every((x) => x === NO_STORY || x.startsWith(NOT_READ)) ? NO_STORY_UNREAD : noStoryMany(list.length);
  return { mint: null, line: { subject, happened, kind: "thin", by: "server", quote: false, chips: g } };
}

// ---------------------------------------------------------------- LORE_FALLBACK (lib/lore.mjs, server/README.md)
// Words that say nothing of a story on their own: a lore quote needs one word beyond these and the coin's own names.
const LORE_EMPTY = new Set([...STOP, "solana", "sol", "memecoin", "memecoins", "crypto", "official", "community", "launch", "launched", "new", "just", "now", "real", "first", "our", "your", "you", "we", "all", "a", "an", "of", "on", "in", "to", "at", "by", "is", "be", "or", "my", "i"]);
/**
 * The optional fields a lore line carries for the page (`from`, `handle`, `linkKind`; a site line's `host`, a pair line's
 * `pair` `{ mint, symbol }` and `count`): copied onto a header made from it; none on any other line.
 */
const loreExtra = (l) => (l && typeof l.from === "string" ? {
  from: l.from, ...(typeof l.handle === "string" ? { handle: l.handle } : null), ...(typeof l.linkKind === "string" ? { linkKind: l.linkKind } : null),
  ...(typeof l.host === "string" ? { host: l.host } : null), ...(l.pair && typeof l.pair === "object" ? { pair: { mint: l.pair.mint, symbol: l.pair.symbol } } : null), ...(Number.isInteger(l.count) ? { count: l.count } : null),
} : null);
/**
 * The lore ladder (LORE_FALLBACK) below a coin's model line: the first rung that yields a line that is no side fact
 * (lib/lore.mjs sideFact) wins. `f`: `{ name, symbol, post (its X post's stored text, or null), handle (that post's
 * poster), quoted (the stored text of the post it quotes, or null), quotedHandle, description (raw), filedTitle (the title
 * of the narrative the tagger filed it under, or null), linkKind (lib/coin-lines.mjs linkKindOf, or null) }`.
 * 1. its post: loreQuote (tellingQuote, with sentences that may not be quoted left out), source "post", `from: "post"`;
 * 2. the post it quotes, the same way, source "quoted" (not "post": a page that knows no `from` would credit these words to
 *    the coin's own linked post and its poster), `from: "quoted"`, `handle` the quoted poster's; the New list only
 *    (lib/coinrows.mjs: a Trending card names its own post under its header, so it never gets this rung);
 * 3. its description, the same way (two words may do: "Solana wojak"), source "description", `from: "description"`;
 * 4. LORE_SITE: the meta description of the site it links (`f.site`: `{ text, host }`, given only for a site that passed the
 *    name test, lib/site-meta.mjs siteLoreText), the same way with SITE_MIN_WORDS words at least and no sales copy
 *    (lib/lore.mjs salesCopy), source "site", `from: "site"`, `host`;
 * 5. LORE_PAIR: its pair's own words (`f.pair`: `{ mint, symbol, name, text, count }`, the parent's own quote made by this
 *    ladder with `ownOnly`), quoted again with the parent's names and cut to PAIR_TEXT_MAX characters: "Priced in $X: “…”"
 *    (the label inside the string), source "name" (it never heads a card of several coins), quote false, `from: "pair"`,
 *    `pair` `{ mint, symbol }`, `count` (coins priced in it). lib/coinrows.mjs puts a thin model line above it;
 * 6. the narrative it is filed under (filedLine: "Filed under: <title>", source "name", `filed: true`, `from: "narrative"`).
 * A quote passes the coin lines' own checks too: no picture description (lineVisual), no promise (linePromises), and a
 * word beyond the coin's names and empty words. Returns `{ line, rung, trimmed }` (`rung`: "post" | "quoted" |
 * "description" | "site" | "pair" | "narrative") or null when no rung qualifies. The line: `{ subject, happened, keys: [],
 * by: "server", source, quote: true, from, handle?, linkKind?, host? }` (a pair line as said above). `ownOnly`: the coin's
 * own words only (its post, description and site: what a pair line may quote of a parent). Pure.
 */
export function loreLine(f, { ownOnly = false, one = false } = {}) {
  if (one) return oneLadder(f, { ownOnly });
  const coins = [{ name: f?.name ?? "", symbol: f?.symbol ?? "" }], names = new Set(wordsOf(`${f?.name ?? ""} ${f?.symbol ?? ""}`));
  const subject = nameSubject(f?.name, f?.symbol);
  const kind = typeof f?.linkKind === "string" && f.linkKind ? { linkKind: f.linkKind } : null;
  const okHandle = (h) => (typeof h === "string" && /^[A-Za-z0-9_]{1,15}$/.test(h) ? { handle: h } : null);
  const rung = (text, source, from, handle, min) => {
    const r = typeof text === "string" && text ? loreQuote(text, coins, { ...(min ? { min } : null) }) : null;
    const q = r?.quote;
    if (!q || lineVisual(q) || linePromises({ happened: q }) || sideFact(q.replace(/^… /u, ""))) return null;
    if (!wordsOf(q).some((w) => !LORE_EMPTY.has(w) && !names.has(w) && /\p{L}/u.test(w))) return null;
    return { line: { subject, happened: q, keys: [], by: "server", source, quote: true, from, ...okHandle(handle), ...kind }, rung: from, trimmed: !!r.trimmed };
  };
  const site = () => {
    const s = f?.site, host = typeof s?.host === "string" && /^[a-z0-9.-]{1,80}$/.test(s.host) ? s.host : null;
    const o = host && typeof s.text === "string" ? rung(s.text, "site", "site", null, SITE_MIN_WORDS) : null;
    return o && !salesCopy(o.line.happened) ? { ...o, line: { ...o.line, host } } : null;
  };
  const out = rung(f?.post, "post", "post", f?.handle) ?? (ownOnly ? null : rung(f?.quoted, "quoted", "quoted", f?.quotedHandle)) ?? rung(f?.description, "description", "description", null, 2) ?? site();
  if (out || ownOnly) return out ?? null;
  const pl = pairLine(f?.pair, subject, kind);
  if (pl) return pl;
  const fl = filedLine(f?.filedTitle, coins[0]);
  return fl ? { line: { subject, happened: fl, keys: [], by: "server", source: "name", filed: true, from: "narrative", ...kind }, rung: "narrative", trimmed: false } : null;
}

// ---------------------------------------------------------------- HEADER_ONE (lib/post-lines.mjs pickQuote)
/** Lines made by the one picker (HEADER_ONE on): headerLine does not leave them out for reading like a picture (that only ranked them). */
export const ONE_LINES = new WeakSet();
/** The ONE_LINES that quote only a pairing note (tier ONE_FLAGS.pairNote): headerLine ranks them below every other row's line. */
export const ONE_NOTES = new WeakSet();
const ONE_MEMO_MAX = 5_000;
const oneMemo = new Map();
/**
 * HEADER_ONE's quote of `text` for `coins` (`[{ name, symbol }]`): lib/post-lines.mjs pickQuote with the coin lines'
 * own checks as RANKING only (a picture description: lineVisual; a promise or call to act: linePromises; `sales`: site
 * sales copy, lib/lore.mjs salesCopy) and the lore ladder's word test (a word beyond the coins' names and LORE_EMPTY).
 * `{ quote, tier, flags, at, trimmed }` or null. Memoised (the same words give the same answer; ONE_MEMO_MAX entries,
 * the least recently read out first; keyed by a hash of the text, so a long post is not held twice), so a list built
 * every few seconds reads each text once. Pure.
 */
export function headerQuote(text, coins = [], { min, sales = false } = {}) {
  if (typeof text !== "string" || !text) return null;
  const key = `${min ?? ""}|${sales ? 1 : 0}|${(coins ?? []).map((c) => `${c?.name ?? ""}\u0001${c?.symbol ?? ""}`).join("\u0002")}|${text.length}|${createHash("sha1").update(text).digest("base64")}`;
  if (oneMemo.has(key)) {
    const hit = oneMemo.get(key);
    oneMemo.delete(key); oneMemo.set(key, hit);
    return hit;
  }
  const names = new Set((coins ?? []).flatMap((c) => wordsOf(`${c?.name ?? ""} ${c?.symbol ?? ""}`)));
  const flag = (p) => [lineVisual(p) && "picture", linePromises({ happened: p }) && "promise", sales && salesCopy(p) && "sales"].filter(Boolean);
  const beyond = (p) => wordsOf(p).some((w) => !LORE_EMPTY.has(w) && !names.has(w) && /\p{L}/u.test(w));
  const r = pickQuote(text, coins, { ...(min ? { min } : null), flag, beyond });
  if (oneMemo.size >= ONE_MEMO_MAX) oneMemo.delete(oneMemo.keys().next().value);
  oneMemo.set(key, r);
  return r;
}
/**
 * Why the old pickers gave `text` no quote, one reason for the counts (health coinRows.headerOne, the replay): "caps",
 * "wordList", "colon", "cutByLink", "picture", "promise" (the coin lines' own checks over any sentence), else "other".
 */
export function quoteRefusal(text, coins = []) {
  const r = oldQuoteReasons(text, coins);
  for (const k of ["caps", "wordList", "colon", "cutByLink"]) if (r.includes(k)) return k;
  try {
    const t = cleanPost(text ?? "");
    if (lineVisual(t)) return "picture";
    if (PROMISE_RE.test(t)) return "promise";
  } catch { /* other */ }
  return "other";
}
/**
 * loreLine under HEADER_ONE=on: the same rungs in the same order (post, quoted post, description, site; then the pair's
 * words, then the filed narrative), every quote through headerQuote, and the best quote across the rungs wins: the
 * lowest tier first, then the rung order. So a post that is only "buy now, 100x" loses to a clean description, and is
 * quoted when it is all there is. A pairing note (tier ONE_FLAGS.pairNote) is the last resort of every rung: it heads
 * only when no rung has anything else (the pair's words and the filed narrative included; in ONE_NOTES). Same result
 * shape as loreLine; the line is in ONE_LINES.
 */
function oneLadder(f, { ownOnly = false } = {}) {
  const coins = [{ name: f?.name ?? "", symbol: f?.symbol ?? "" }];
  const subject = nameSubject(f?.name, f?.symbol);
  const kind = typeof f?.linkKind === "string" && f.linkKind ? { linkKind: f.linkKind } : null;
  const okHandle = (h) => (typeof h === "string" && /^[A-Za-z0-9_]{1,15}$/.test(h) ? { handle: h } : null);
  const cands = [];
  const add = (text, source, handle, extra = null, sales = false, min = undefined) => {
    const r = typeof text === "string" && text ? headerQuote(text, coins, { sales, min }) : null;
    if (r) cands.push({ r, source, handle, extra });
  };
  add(f?.post, "post", f?.handle);
  if (!ownOnly) add(f?.quoted, "quoted", f?.quotedHandle);
  add(f?.description, "description", null, null, false, 2);
  const s = f?.site, host = typeof s?.host === "string" && /^[a-z0-9.-]{1,80}$/.test(s.host) ? s.host : null;
  if (host && typeof s.text === "string") add(s.text, "site", null, { host }, true, SITE_MIN_WORDS);
  const b = cands.length ? cands.reduce((a, c) => (c.r.tier < a.r.tier ? c : a)) : null;
  const quoted = () => {
    const line = { subject, happened: b.r.quote, keys: [], by: "server", source: b.source, quote: true, from: b.source, ...okHandle(b.handle), ...kind, ...b.extra };
    ONE_LINES.add(line);
    if (b.r.tier >= ONE_FLAGS.pairNote) ONE_NOTES.add(line);
    return { line, rung: b.source, trimmed: !!b.r.trimmed, tier: b.r.tier, flags: b.r.flags };
  };
  // a pairing note (tier ONE_FLAGS.pairNote) is the last resort of the whole ladder: the pair's words and the filed
  // narrative come first; a pair line that quotes only the parent's pairing note comes after the coin's own note
  if (b && b.r.tier < ONE_FLAGS.pairNote) return quoted();
  if (ownOnly) return b ? quoted() : null;
  const pl = pairLine(f?.pair, subject, kind, { one: true });
  if (pl && !pl.note) return pl;
  const fl = filedLine(f?.filedTitle, coins[0]);
  if (fl) return { line: { subject, happened: fl, keys: [], by: "server", source: "name", filed: true, from: "narrative", ...kind }, rung: "narrative", trimmed: false };
  if (b) return quoted();
  if (pl) { delete pl.note; ONE_NOTES.add(pl.line); return pl; }
  return null;
}

/**
 * The pair rung (LORE_PAIR, loreLine 5): `p` `{ mint, symbol, name, text, count }`, the parent's own quote. Quoted again
 * with the parent's names (the same checks), cut to PAIR_TEXT_MAX characters at a word, under the parent's plain ticker.
 * null when anything is missing or the words do not pass. `one` (HEADER_ONE on): quoted by headerQuote instead.
 */
function pairLine(p, subject, kind, { one = false } = {}) {
  if (!p || typeof p !== "object" || typeof p.text !== "string" || typeof p.mint !== "string") return null;
  const sym = String(p.symbol ?? "").replace(/^\$+/, "");
  if (!/^[\p{L}\p{N}_.-]{1,20}$/u.test(sym)) return null;
  const r = one ? headerQuote(p.text.replace(/^… /u, ""), [{ name: p.name ?? "", symbol: sym }]) : loreQuote(p.text.replace(/^… /u, ""), [{ name: p.name ?? "", symbol: sym }], { min: 2 });
  let q = r?.quote;
  if (!q || sideFact(q.replace(/^… /u, "")) || (!one && (lineVisual(q) || linePromises({ happened: q })))) return null;
  const cs = [...q];
  if (cs.length > PAIR_TEXT_MAX) {
    const cut = cs.slice(0, PAIR_TEXT_MAX - 1).join(""), at = cut.lastIndexOf(" ");
    q = `${(at > PAIR_TEXT_MAX / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.!?…-]+$/u, "")}…`;
  }
  const count = Number.isInteger(p.count) && p.count > 0 ? p.count : null;
  return { line: { subject, happened: pairHeader(sym, q), keys: [], by: "server", source: "name", quote: false, from: "pair", pair: { mint: p.mint, symbol: sym }, ...(count ? { count } : null), ...kind }, rung: "pair", trimmed: !!r.trimmed || cs.length > PAIR_TEXT_MAX, ...(one && r.tier >= ONE_FLAGS.pairNote ? { note: true } : null) };
}

/**
 * What a coin's server line says when it only stands in for a story (LORE_FALLBACK: the ladder may take its place): "No
 * story yet", "Not read yet: its ...", "Filed under: ..." (a rung below the coin's own words), or a quote that is only a
 * side fact ("spelt wrong mb"). A model's line, any other quote, a joke-ticker fact are not.
 */
export function lorePlaceholder(l) {
  if (!l || l.by === "model" || typeof l.happened !== "string") return false;
  if (l.quote === true) return sideFact(l.happened.replace(/^… /u, ""));
  return l.happened === NO_STORY || l.happened.startsWith(NOT_READ) || l.filed === true;
}

/** The kind of the link a coin has, for the chip beside its header: `{ kind, text }` (text "X post @h", "Instagram", "site example.com") or null. Read from addresses only, as linkFact. */
export function linkKindOf(f) {
  const p = f?.post ?? null, m = f?.meta ?? null;
  const h = (x) => (/^[A-Za-z0-9_]{1,15}$/.test(x ?? "") ? x : null);
  if (p) { const by = h(p.handle); return { kind: "x_post", text: by ? `X post @${by}` : "X post" }; }
  if (h(f?.account)) return { kind: "x_account", text: `X @${f.account}` };
  for (const url of [m?.website, m?.twitter, m?.telegram]) {
    const w = linkWords(url);
    if (!w) continue;
    const k = /TikTok/.test(w) ? ["tiktok", "TikTok"] : /YouTube/.test(w) ? ["youtube", "YouTube"] : /Reddit/.test(w) ? ["reddit", "Reddit"] : /Instagram/.test(w) ? ["instagram", "Instagram"]
      : /Telegram/.test(w) ? ["telegram", "Telegram"] : /GitHub/.test(w) ? ["github", "GitHub"] : /Wikipedia/.test(w) ? ["wikipedia", "Wikipedia"] : /X community/.test(w) ? ["x_community", "X community"]
      : /page on X/.test(w) ? ["x_page", "X"] : ["site", w.replace(/^the site /, "site ").replace(/^a website$/, "website")];
    return { kind: k[0], text: k[1] };
  }
  return null;
}

/**
 * What a New coin with no lore says (LORE_FALLBACK), in place of its link fact (`fact`: linkFact's `{ k, text }`): "No
 * story told" (NO_STORY_TOLD), or "No story told yet" while its X post is not read yet (k 2, but not one that cannot be
 * read: X refused it or it was deleted); the waiting states ("· reading
 * it", "reading its details") stay as they are while they last. `{ k, text, linkKind?, link? }` (`link`: the chip's
 * words, linkKindOf). `k` is linkFact's, so a card of several coins still shows the one that says most.
 */
export function honestFact(fact, kind = null) {
  if (!fact || typeof fact.text !== "string") return fact ?? null;
  const k = fact.k;
  // k 2 is also a post that can never be read (refused, deleted: linkFact's "cannot be read"): no "yet" for that one
  const text = k === 1 || k === 5 ? fact.text : k === 2 && !/cannot be read$/u.test(fact.text) ? NO_STORY_TOLD_YET : NO_STORY_TOLD;
  return { k, text, ...(kind ? { linkKind: kind.kind, link: kind.text } : null) };
}

/**
 * The header of a card led by a burst of one word (lib/stories.mjs `card.burst`, BURST_LINKS) while nothing has read its
 * coins: counts only, `{ subject: the word (`burst.word`, else the stem), happened: "6 new coins named for this word within 9 min, from 5 deployers", kind:
 * "thin", by: "server", quote: false, chips: ["burst"] }` ("within N min": from the first to the last of their launch times,
 * left out when fewer than two are known). null when there is no stem or fewer than two coins carry it by name.
 * A model's line (a post's, a group line, a story header) takes its place once stored.
 */
export function burstHeader(burst) {
  // the word as the coins wrote it (lib/burst-links.mjs shownWord); the stem is only a key and often no word (christma, trend)
  const shown = typeof burst?.word === "string" && burst.word ? burst.word : burst?.stem;
  const stem = typeof shown === "string" ? cleanField(cleanText(shown, SUBJECT_MAX)) : "";
  const named = Number(burst?.named) || 0, deps = Number(burst?.deployers) || 0;
  if (!stem || named < 2) return null;
  const span = Number.isFinite(burst?.spanS) && burst.spanS >= 0 ? ` within ${Math.max(1, Math.ceil(burst.spanS / 60))} min` : "";
  const from = deps >= 2 ? `, from ${deps} deployers` : "";
  return { subject: stem, happened: `${named} new coins named for this word${span}${from}`, kind: "thin", by: "server", quote: false, chips: ["burst"] };
}

/**
 * The header of a card led by the same name and ticker (lib/stories.mjs `card.twin`, SAME_NAME=on) while no coin of it
 * has a line that says more than its name: `{ subject: the name as written, happened: "3 coins with this name and
 * ticker, from 2 deployers", kind: "thin", by: "server", quote: false, chips: [] }` ("from 1 deployer" for one, left out
 * when none is known). null without a name or with fewer than two coins. A model's line or a quote keeps its place.
 */
export function twinHeader(twin) {
  const name = typeof twin?.name === "string" ? cleanField(cleanText(twin.name, SUBJECT_MAX)) : "";
  const n = Number(twin?.coinsN) || 0, deps = Number(twin?.deployers) || 0;
  if (!name || n < 2) return null;
  const from = deps >= 2 ? `, from ${deps} deployers` : deps === 1 ? ", from 1 deployer" : "";
  return { subject: name, happened: `${n} coins with this name and ticker${from}`, kind: "thin", by: "server", quote: false, chips: [] };
}

/**
 * The group line of a batched first read (lib/narrtags.mjs, NARRATIVE_BATCH): `group` as the reply gave it (`{ same_story:
 * [n], line: { subject, happened, keys } }`) for `coins` (the request's descriptions, coin n = coins[n - 1]), checked
 * like a coin's line but against the joined texts of the coins it names only: `same_story` must name 2+ coins of this
 * request; the line must state something, open with no source, promise nothing, describe no picture, pass
 * lib/post-lines.mjs checkLine over those coins' own texts and names (an @handle or a name they do not have fails), and
 * its subject is no poster's handle. Returns `{ line: { subject, happened, keys } | null, mints, why }`; a group line that
 * fails is dropped, never a coin.
 */
export function checkGroupLine(group, coins = []) {
  const no = (why) => ({ line: null, mints: [], why });
  if (!group || typeof group !== "object" || !Array.isArray(coins)) return no("missing");
  const ns = Array.isArray(group.same_story) ? [...new Set(group.same_story.filter((n) => Number.isInteger(n) && n >= 1 && n <= coins.length))] : [];
  if (ns.length < 2) return no("same_story");
  const picked = ns.map((n) => coins[n - 1]).filter((c) => c && typeof c === "object");
  if (picked.length < 2) return no("same_story");
  const l = readCoinLine(group.line);
  if (!l) return no("missing");
  if (!hasWords(l.happened)) return no("empty");
  if (lineOpener(l.happened)) return no("opener");
  if (linePromises(l)) return no("promise");
  const own = picked.map((c) => `${c.name ?? ""} ${c.symbol ?? ""}`).join(" ");
  if (lineVisual(l, { own })) return no("visual");
  const evs = picked.map(evidenceOf);
  const hk = (s) => String(s ?? "").trim().replace(/^@+/, "").toLowerCase();
  const handles = new Set(evs.map((e) => hk(e.handle)).filter(Boolean));
  if (/^\s*@/.test(l.subject) || handles.has(hk(l.subject))) return no("handle");
  const text = evs.map((e) => `${e.post} ${e.desc}`).join(" ");
  const why = checkLine({ subject: l.subject, happened: l.happened, kind: "event" }, text, { coins: picked.map((c) => ({ name: c.name ?? "", symbol: c.symbol ?? "" })) });
  if (why) return no(why);
  return { line: { subject: l.subject, happened: l.happened, keys: keepKeys(l.keys, l.happened) }, mints: picked.map((c) => c.mint).filter((m) => typeof m === "string"), why: null };
}
