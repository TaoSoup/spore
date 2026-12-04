// Story events, shadow step (STORY_EVENTS=shadow; step 3 of the event design, workflow wf_fa9ba6bc: Fable's event model
// with the adversarial checks' fixes). Code, never a model, decides that something happened to a subject. Nothing here
// reaches a card, the page, an API (health only) or a model: it records, in its own table (story_events), what an event
// chapter would have said and when, so a replay can judge it. Zero model calls, zero network. The one exception is the
// event header (EVENT_HEADERS, step 5, below: eventHeader, headers()), which lib/coinrows.mjs may show with
// EVENT_HEADERS=on.
//
// Three signals, all from what Spore already sees, none needing the tagger:
//  1. BURST: many independent launchers naming one subject within WINDOW_S, far above the subject's own share of the
//     name baseline (lib/name-counts.mjs, the waves' 30-day counts): n >= minUnits (8) launch units under minNames (4) or
//     more different names, n >= ratio (5) x max(e, 1), Poisson tail <= tailMax (1e-8). The Dec 2 replay set these: at
//     5 units, 3 names and 1e-4 it flagged 82-113 subjects a day, ordinary words among them (change, project, happy). A launch unit is a launching wallet, with launch farms folded: the same name and ticker
//     (nameKey) from other wallets within sprayS is the first wallet's unit (">10 wallets launched the same BUFFETTCOIN
//     ad within seconds" counts once), and inside one subject two wallets in the same second are one unit. A subject is
//     a name word (lib/name-features.mjs features: whole words, camelCase parts, known-token splits, ticker words)
//     folded (accents off, lower case, doubled letters collapsed: buffet = buffett) that is not a standing figure, a
//     generic or filler word (scripts/story-groups.mjs anchorOk, NEVER lists, NOT_SUBJECT), not an event word, and not
//     common (its baseline share at most commonShare, 2e-4). Nothing is blocked for its words (owner, Dec 3: no subject is
//     ever held back for crude or offensive text). Name variety counts names with digits removed and doubled
//     letters folded (ScamFarm...520 / ...519 are one name). A second tier takes commoner words (share up to
//     commonShare2, 2e-3) only with minUnits2 (25) units, minNames2 (8) names, ratio2 (8) x e and tailMax2 (1e-12). For
//     the first windowS after start the window's launch count is at least the baseline's launches per window (an empty
//     window after a restart would make every subject look rare). The only fact a burst may ever say is "many new coins about X".
//  2. EVENT WORDS: RIP / R.I.P / "rest in peace" / "in (loving) memory (of)" as whole tokens directly before a name (or
//     right after it), a ticker that is exactly RIP beside a name, a glued "RIP" + 5+ letters when the token is all
//     capitals (RIPCAINE) or the rest is already a subject with 3+ units in the window, or a year span (first year
//     1900-2015, 15+ years) in the same field as a name. Only inside one coin's own name, ticker or description, and a
//     description only while its launch is recent (pastS). "rip" alone and "dead" are never event words (rip runs at
//     16-67 launches a day without a death; Dead Internet, dead cat bounce). It counts from wordsMinUnits units, never
//     for a common word (share above commonShare2). Evidence only: never shown alone.
//  3. SOURCED: a settled post line (lib/post-lines.mjs) of kind "event" only: the model judged from the post itself that
//     it is world news (Dec 3: what happened to or was done by people, animals or organisations other than the poster's
//     own project). The poster's own announcement ("announce": its own coin, launch, product, community event,
//     giveaway), a claim, a pitch and the poster's own life ("personal") never source, whoever posts them. Lines stored
//     before Dec 3 carry "event" for both news and announcements (never asked again). "personal" sourced through the
//     line's own subject field until Dec 3 (deaths were "personal" before 655f623); it is the poster's own life only
//     now, so a personal line about the poster's dog never names a burst row; cfg.legacyPersonal (replays of lines
//     stored before 655f623 only) keeps that old allowance. Who said it is the post's author, or, for a line
//     the model wrote from the quoted post (source "quoted"), the quoted post's author. Curated: a news account on
//     data/known-posters.json (news_type "curated"); the list is only a hint, never needed: it lets one line count
//     without the independence checks and the second handle, and its announcements count no more than anyone's. A line
//     the model wrote from a quoted post that is the quoted account's own launch is "announce" too (both prompts say
//     so), never news. Independent: no linking coin names the author as its own X account, its measured role is not
//     self or coin_account, its handle does not hold the subject's words (@GremlinDotFun for gremlin, @GennyKitApp for
//     GennyKit), and the post is linked by coins of 2+ different launching wallets or the
//     author's role is "source". An author linked by one wallet only is "weak": it needs a second such handle
//     (independentHandles, 2). An author with no poster rows yet is re-checked on the 5-s tick for retryS before it is
//     settled as unknown. A line names a row through its subject field: one word that is the row's key, or two or more
//     words each the key or one of its aliases, with the key among them ("Warren Buffett" yes; "Jimmy Buffett",
//     "Elizabeth Warren", "BUF token" no), or all its words joined ("SKYDOGEcoin" -> skydoge); an event line also
//     through its sentence holding the row's full name (match "sentence"). A curated line replaces an earlier source
//     only through its subject field. A subject no coin evidence named needs a curated account or independentHandles
//     different handles whose lines share the whole joined subject (4+ letters) within pendingS. ONLY a post can make a
//     subject news; coins alone never can ("RIP Nancy Pelosi", "RIP Bill Gates" sprays were about living people). A
//     rumour line (hoax, rumour, "is alive", a denial beside a death word) withdraws a sourced row only from a curated
//     account or from two independent handles (one sets evidence only); a later curated line through its subject field
//     reinstates it. A line whose post (its snowflake time; the quoted post for a line written from it) is sourceMaxAgeS
//     (24 h, the cards' EVENT_HEADER_MAX_AGE_S) or older when the line settles is evidence only: it never sources, starts,
//     upgrades or reinstates a row, makes no quorum and casts no counted rumour vote (Dec 3: a Nov 13 Cointelegraph post
//     on Peter Schiff and a Nov 23 Watcher.Guru post on Jensen Huang, linked by new coins, were "sourced" that day).
//     A restored row whose stored lines or rumour votes include an old post is rebuilt at start (#repairOld): its lines
//     and votes are applied again under the rule; evidence.oldSource keeps what it had.
// Spore never states an event in its own voice: a row records who said it (source handle, post, label).
//
// Rows are keyed by the subject fold and the row's start (a subject quiet for HOLD_S starts a new row); a subject that
// bursts with 3+ of its units (and 30%+) also carrying an already recorded subject joins that row as an alias ("warren"
// into "buffett"). Card keys are not known at launch time and are not recorded in this step.
//
// Event timing records (lib/event-times.mjs, Fable plan step 7; on with STORY_EVENTS=shadow unless EVENT_TIMES=off): each
// row's timeline (first coin of its run with a "watching since" bound, source post times, ties to story keys, buyer
// peaks from story_buckets) in event_times / event_coins. add() only hands it the launch (memory); its reads run on tick.
//
// Never stalls the loop: add() is memory only and O(features of one launch) (a ring of the window's launches; each
// subject keeps its units as a count Map, so expiry is O(1) per launch); the burst test runs only when a subject gains a
// new unit; rows are written in one small transaction every flushMs (at most flushMax rows), restored at start (rows
// updated in the last HOLD_S, newest first), trimmed after keepDays in one chunk an hour. An add() over slowMs keeps
// its size facts in health (add.slow) so a spike's cause can be read.
import { performance } from "node:perf_hooks";
import { nameFeatures, rawWords, camelParts, nameKey, NAME_FILLER, FUNCTION_WORDS } from "./name-features.mjs";
import { poissonTail } from "./waves.mjs";
import { anchorOk } from "../scripts/story-groups.mjs";
import { NEVER } from "../scripts/subject-replay.mjs";
import { STANDING_ASSETS } from "./entities.mjs";
import { roleOf } from "./posters.mjs";
import { EventTimes } from "./event-times.mjs";

export const MODES = Object.freeze(["off", "shadow"]);

/** Every threshold of the shadow step: starting values for the replay, not settings. */
export const EVENTS_DEFAULTS = Object.freeze({
  windowS: 1800, minUnits: 8, ratio: 5, tailMax: 1e-8, sprayS: 120, commonShare: 2e-4,
  commonShare2: 2e-3, minUnits2: 25, minNames2: 8, ratio2: 8, tailMax2: 1e-12, nameShare: 0.4,
  minNames: 4, wordsMinUnits: 2, aliasMin: 3, aliasShare: 0.3, holdS: 72 * 3600, pendingMax: 5000, independentHandles: 2,
  pendingS: 6 * 3600, retryS: 600, retryMax: 500, gluedKnownUnits: 3,
  flushMs: 5000, flushMax: 200, keepDays: 14, trimEveryMs: 3600_000, trimChunk: 2000,
  ringMax: 50_000, subjectsMax: 50_000, rowsMax: 5000, sprayMax: 20_000, mintsMax: 20_000, linesMax: 12, pastS: 3600, slowMs: 2,
  legacyPersonal: false, sourceMaxAgeS: 86_400,
});

/** Post line kinds that can source an event: world news only (never "announce", the poster's own; cfg.legacyPersonal adds "personal" for old replays). */
export const EVENT_KINDS = Object.freeze(["event"]);
/** A later line naming the subject with one of these words calls its news a rumour (rumour, hoax ...). */
export const RUMOUR_RE = /(?<![\p{L}\p{N}])(?:rumou?rs?|rumou?red|hoax(?:es)?|debunk(?:ed|s)?|(?:is|still) alive|not dead|fake death|fake news|unconfirmed|unverified|not true|(?:did not|didn't|has not|hasn't|never) (?:die|died|pass(?:ed)? away)|(?:are|is|was|were) (?:false|fake))(?![\p{L}\p{N}])/iu;
/** A denial only within 4 words of a death word ("denied reports he died"; never "SEC denied the ETF"). */
const DENY_DEATH = /(?<![\p{L}])(?:deni(?:es|ed)|deny(?:ing)?)(?:[^\p{L}\p{N}]+[\p{L}\p{N}']+){0,4}?[^\p{L}\p{N}]+(?:died|dead|death|passed|passing)(?![\p{L}])|(?<![\p{L}])(?:died|dead|death|passed|passing)(?:[^\p{L}\p{N}]+[\p{L}\p{N}']+){0,4}?[^\p{L}\p{N}]+(?:deni(?:es|ed)|deny(?:ing)?)(?![\p{L}])/iu;
/** Whether a line's sentence calls something a rumour or hoax. */
export const isRumour = (s) => RUMOUR_RE.test(String(s ?? "")) || DENY_DEATH.test(String(s ?? ""));
/** An X post id's own time (unix s), from its snowflake; null when it is not one. */
/** JSON with object keys sorted (a rebuilt evidence object compares by content, not key order). */
const canonJson = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
/** Before this a time read from an id is no X post's (snowflake ids began Nov 2010; "1" reads as 2010): the age rule skips it. */
const SNOWFLAKE_MIN_S = 1_300_000_000;
export const postTime = (id) => { try { const t = Math.floor(Number((BigInt(id) >> 22n) + 1288834974657n) / 1000); return t > 1_200_000_000 ? t : null; } catch { return null; } };

/** Standing figures beyond NEVER.standing, honorifics and the event words themselves: never subjects. */
const EXTRA_STANDING = ["donald", "elonmusk", "melania", "barron", "solana"];
const HONORIFIC = ["sir", "mr", "mrs", "ms", "dr", "saint", "st", "lady", "dame", "uncle", "aunt", "grandpa", "grandma"];
const EVENT_TOKENS = ["rip", "inmemory", "rest", "peace", "memory", "memorial", "legacy", "tribute", "honor", "honour", "legend", "legends", "hero", "heroes", "icon", "forever", "fade", "never", "gone", "angel", "heaven"];
const STANDING = new Set([...NEVER.standing, ...STANDING_ASSETS, ...EXTRA_STANDING]);
const NOT_SUBJECT = new Set([...STANDING, ...NAME_FILLER, ...FUNCTION_WORDS, ...EVENT_TOKENS, ...HONORIFIC]);
const SKIP = new Set([...HONORIFIC, ...NAME_FILLER, "the", "of", "a", "an"]);
/** Trench words that stand beside RIP without anyone having died ("RIP TRENCHES", "FOMO R.I.P"): never an event word's subject. */
const EVENT_NOT_SUBJECT = new Set(["trenches", "trench", "fomo", "portfolio", "bags", "bag", "jeets", "jeet", "wallet", "wallets", "shorts", "bears", "bulls", "paperhands", "rugs", "ruggers"]);
const JOIN_SKIP = new Set([...HONORIFIC, ...NAME_FILLER, ...FUNCTION_WORDS]);
const eventSubject = (w) => subjectWord(w) && !EVENT_NOT_SUBJECT.has(w);
const caps = (raw) => /\p{Lu}/u.test(raw) && raw === raw.toUpperCase();

/**
 * All the subject words of a text joined, filler, honorifics and function words left out, a trailing coin / token cut,
 * folded: "GennyKit" -> genykit, "meme.kit" -> memekit, "SKYDOGEcoin" -> skydoge, "Sir Warren Buffett" -> warenbufet.
 */
export function joinedFold(text) {
  const ws = rawWords(text).map((w) => w.toLowerCase()).filter((w) => !JOIN_SKIP.has(w) && !/^\p{N}+$/u.test(w));
  let j = ws.join("");
  const cut = j.replace(/(?:coin|token)$/, "");
  if (cut.length >= 4) j = cut;
  return foldWord(j);
}

/** The fold subjects are counted under: accents off, lower case, doubled letters collapsed ("Buffett" = "buffet" = "bufet"). */
export function foldWord(w) {
  return String(w ?? "").normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/(\p{L})\1+/gu, "$1");
}

/** Whether a lower-case word may name a subject: anchorOk (3+ ASCII letters, not NEVER / STOP), not standing, filler, an honorific or an event word. */
export function subjectWord(w) {
  if (typeof w !== "string" || !w) return false;
  const f = foldWord(w);
  return anchorOk(w) && f.length >= 3 && !NOT_SUBJECT.has(w) && !NOT_SUBJECT.has(f);
}

/** The tokens of one field as written, camelCase parts split ("RipCaine" -> Rip, Caine). */
function rawTokens(text) {
  const out = [];
  for (const raw of rawWords(text)) {
    const parts = camelParts(raw);
    if (parts.length >= 2) for (const p of parts) out.push(p);
    else out.push(raw);
  }
  return out;
}
/** The lower-case tokens of one field, camelCase parts split ("RipCaine" -> rip, caine). */
export function fieldTokens(text) { return rawTokens(text).map((t) => t.toLowerCase()); }

const YEARS = /(?<![\p{N}])(1[89]\d\d|20\d\d)\s*[-‐-―~/|]\s*(20\d\d)(?![\p{N}])/gu;
const YEAR_FIRST_MIN = 1900, YEAR_FIRST_MAX = 2015, YEAR_SPAN_MIN = 15;
const RIP_DOTS = /(?<![\p{L}\p{N}])r\s*\.\s*i\s*\.\s*p(?:\s*\.)?(?![\p{L}\p{N}])/giu;
const REST_IN_PEACE = /(?<![\p{L}])rest\s+in\s+peace(?![\p{L}])/giu;
const IN_MEMORY = /(?<![\p{L}])in\s+(?:loving\s+)?memory(?:\s+of)?(?![\p{L}])/giu;
const GLUED_MIN = 5;
/**
 * A glued "rip" + a subject word of 5+ letters: the subject word, else null. Only when the token is written in capitals
 * (`caps`: "RIPCAINE") or `known(rest)` says the rest is already a subject in the window ("ripbuffett" while Buffett
 * launches run); never "ripstick", "Rippling", "ripperoni".
 */
export function glued(w, { caps: allCaps = false, known = null } = {}) {
  if (typeof w !== "string" || !w.startsWith("rip") || w.length < 3 + GLUED_MIN) return null;
  const rest = w.slice(3);
  if (!eventSubject(rest)) return null;
  if (allCaps) return rest;
  try { return typeof known === "function" && known(rest) ? rest : null; } catch { return null; }
}

/**
 * The event words of ONE field (a coin's name, ticker or description) and the subject words they stand beside:
 * `[{ kind: "rip" | "memory" | "years", subjects: [lower-case words] }]`. RIP / R.I.P / "rest in peace" and
 * "in (loving) memory (of)" take the next one or two subject words (honorifics and filler skipped), else the one or two
 * just before; a glued "rip" + 5 or more letters takes the rest of the word (capitals, or `known`: see glued); a year
 * span (first year 1900-2015, 15+ years) takes every subject word of the field. A word with no subject beside it gives
 * nothing ("rip" alone, "RIP LEGEND", "RIP TRENCHES").
 */
export function eventWords(text, { year = new Date().getUTCFullYear(), known = null } = {}) {
  let s = String(text ?? "").normalize("NFKC");
  if (!s.trim()) return [];
  const out = [];
  let years = false;
  for (const m of s.matchAll(YEARS)) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a >= YEAR_FIRST_MIN && a <= YEAR_FIRST_MAX && b - a >= YEAR_SPAN_MIN && b - a <= 120 && b <= year + 1) years = true;
  }
  s = s.replace(YEARS, " ").replace(RIP_DOTS, " RIP ").replace(REST_IN_PEACE, " RIP ").replace(IN_MEMORY, " INMEMORY ");
  const raws = rawTokens(s), toks = raws.map((t) => t.toLowerCase());
  if (years) { const subj = [...new Set(toks.filter(eventSubject))]; if (subj.length) out.push({ kind: "years", subjects: subj }); }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t === "rip" || t === "inmemory") {
      const kind = t === "rip" ? "rip" : "memory", subj = [];
      for (let j = i + 1; j < toks.length && subj.length < 2; j++) { if (eventSubject(toks[j])) subj.push(toks[j]); else if (!SKIP.has(toks[j]) || subj.length) break; }
      if (!subj.length) for (let j = i - 1; j >= 0 && subj.length < 2; j--) { if (eventSubject(toks[j])) subj.push(toks[j]); else if (!SKIP.has(toks[j]) || subj.length) break; }
      if (subj.length) out.push({ kind, subjects: subj });
    } else { const rest = glued(t, { caps: caps(raws[i]), known }); if (rest) out.push({ kind: "rip", subjects: [rest] }); }
  }
  return out;
}

/**
 * Whether a post's author is independent of the coins that link it: `rows` the coins linking this post (poster_coins:
 * `[{ own, creator }]`), `role` the author's measured role (lib/posters.mjs roleOf) or null; `own` false when the rows'
 * own marks are about another handle (a quoted post's author: the rows link the quoting post). Not independent: no
 * rows (unknown), a coin naming the handle as its own X account, role self or coin_account. Independent: the post is
 * linked by coins of 2+ different launching wallets, or the role is "source". Otherwise weak (one linking wallet: often
 * a coin's own promo account the coin did not declare), which counts only toward a quorum of independentHandles.
 */
export function independentOf({ rows = [], role = null, own = true } = {}) {
  if (!rows.length) return { independent: false, weak: false, why: "unknown" };
  if (own && rows.some((r) => Number(r.own) === 1)) return { independent: false, weak: false, why: "own" };
  if (role === "self" || role === "coin_account") return { independent: false, weak: false, why: role };
  const creators = new Set(rows.map((r) => r.creator).filter(Boolean)).size;
  if (role === "source") return { independent: true, weak: false, why: "role source" };
  if (creators >= 2) return { independent: true, weak: false, why: `${creators} wallets` };
  return { independent: false, weak: true, why: `${creators} wallet${creators === 1 ? "" : "s"}` };
}

/**
 * The poster reader the server uses: handle of a stored post (x_posts), the coins linking it (poster_coins on its
 * (handle, at) index, the last `windowS`) and a handle's role (poster_stats). One small indexed read each, made only
 * for a settled post line of an event kind (a few an hour).
 */
export function dbPosterReader(db, { windowS = 7 * 86_400, now = Date.now } = {}) {
  let st = null;
  const prep = () => {
    st ??= {
      handle: db.db.prepare("SELECT handle FROM x_posts WHERE id = ?"),
      text: db.db.prepare("SELECT text FROM x_posts WHERE id = ?"),
      rows: db.db.prepare("SELECT own, creator FROM poster_coins WHERE handle = ? AND at >= ? AND post_id = ? LIMIT 200"),
      role: db.db.prepare("SELECT role FROM poster_stats WHERE handle = ?"),
    };
    return st;
  };
  const roleOfHandle = (handle) => { try { return typeof handle === "string" && handle ? prep().role.get(handle.toLowerCase())?.role ?? null : null; } catch { return null; } };
  return {
    handleOf(postId) { try { return postId == null ? null : prep().handle.get(String(postId))?.handle ?? null; } catch { return null; } },
    /** A stored post's text (event headers' grounding, EVENT_HEADERS), or null. */
    textOf(postId) { try { return postId == null ? null : prep().text.get(String(postId))?.text ?? null; } catch { return null; } },
    posterOf(postId, handle) {
      if (typeof handle !== "string" || !handle) return { rows: [], role: null };
      try {
        const q = prep(), h = handle.toLowerCase();
        return { rows: q.rows.all(h, Math.floor(now() / 1000) - windowS, postId), role: roleOfHandle(h) };
      } catch { return { rows: [], role: null }; }
    },
    roleOf: roleOfHandle,
  };
}

/** A role from poster_coins rows of one handle (replays without poster_stats): lib/posters.mjs roleOf. */
export function roleFromRows(rows) {
  const by = new Map();
  let own = 0, known = 0;
  for (const r of rows) { if (Number(r.own) === 1) own++; if (r.creator) { known++; by.set(r.creator, (by.get(r.creator) ?? 0) + 1); } }
  return roleOf({ coins: rows.length, deployers: by.size, top: Math.max(0, ...by.values()), own, known });
}

/**
 * The story-events line of a lib/post-lines.mjs onResult result (index.mjs), or null: only a settled line ("ok"), with
 * who wrote it from where (source post / quoted / both, the quoted post's id).
 */
export function lineOfResult(r) {
  if (r?.state !== "ok" || !r.line) return null;
  return { postId: r.id, subject: r.line.subject, happened: r.line.happened, kind: r.line.kind, source: r.source ?? null, quotedId: r.quotedId ?? null };
}

/** Whether a handle's letters hold subject fold `f` (4+ letters): "@GremlinDotFun" for gremlin, "@Jellypumpfun" for jelypump. */
export function selfNamed(handle, f) {
  if (typeof handle !== "string" || !handle || typeof f !== "string" || f.length < 4) return false;
  return foldWord(handle.replace(/[^\p{L}\p{N}]+/gu, "")).includes(f);
}
/** Whether a handle holds any of the folds `keys` (4+ letters each): a row's key and aliases, a line's joined subject and its words. */
export const selfNamedAny = (handle, keys) => keys.some((k) => selfNamed(handle, k));

/**
 * Whether folded sentence `hf` (" w1 w2 ... ") holds row `r`'s full name: its display name of two words or more, or
 * its key beside one of its aliases in either order ("warren buffett" for key bufet with alias waren). One word alone
 * never matches a sentence.
 */
function namesIn(r, hf) {
  const parts = fieldTokens(r.subject).map(foldWord);
  if (parts.length >= 2 && hf.includes(` ${parts.join(" ")} `)) return true;
  for (const a of Object.keys(r.evidence?.aliases ?? {})) if (hf.includes(` ${a} ${r.key} `) || hf.includes(` ${r.key} ${a} `)) return true;
  return false;
}

const inc = (m, k, d = 1) => m.set(k, (m.get(k) ?? 0) + d);
const dec = (m, k) => { const v = (m.get(k) ?? 0) - 1; if (v > 0) m.set(k, v); else m.delete(k); };
const title = (w) => String(w).charAt(0).toUpperCase() + String(w).slice(1);
const top = (m) => { let best = null, n = -1; for (const [k, v] of m) if (v > n || (v === n && k < best)) { best = k; n = v; } return best; };
/** A name's variety key: digits off, doubled letters folded ("scamfarmcallrapedrill520" = "...519"). */
const varietyKey = (nk) => foldWord(String(nk).replace(/\p{N}+/gu, "")).replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- event headers (EVENT_HEADERS, Fable plan step 5)
// The header a sourced row would give the cards tied to it, built by code from the source post's stored line (which
// already passed lib/post-lines.mjs checkLine): only the line's opening "Poster says" / "Quoted post says" is replaced
// by who said it; the rest of the sentence is kept byte for byte, so no fact the line did not hold can appear, and since
// every header opens with a source and a reporting verb a death or an arrest is never stated in Spore's own voice.
// A line of rules 4 (Dec 4) has no opener: the whole sentence is the rest, the voice is the line's own source (`via`:
// written from the quoted post) and the verb "says" ("said" for a line in the past tense is not told apart: a header
// built from an event line is about a fresh post, sourceMaxAgeS), so the header still opens with who said it.
// No model, no queue, no spend: the text exists the moment the row is sourced.

/** EVENT_HEADERS modes. */
export const HEADER_MODES = Object.freeze(["off", "shadow", "on"]);
/** A built header longer than this is refused, never cut (a cut can change the meaning). */
export const EVENT_HEADER_MAX_CHARS = 100, EVENT_HEADER_MAX_WORDS = 20;
/**
 * Grave news: a death, arrest, charge, lawsuit, conviction, shooting or hospital stay. Only a curated news account's
 * line about such a thing heads tied cards (an attribution rule, not a text filter: the post's own card keeps its own
 * line as before, and nothing is hidden).
 */
export const GRAVE_RE = /(?<![\p{L}\p{N}])(?:died|dies|dead|death|passe[sd] away|has passed|rip|mourn(?:s|ed|ing)?|funeral|killed|murdered|assassinated|stabbed|shot|overdosed?|critical condition|life support|missing|kidnapped|arrested|detained|custody|charged|indicted|convicted|pleads? guilty|pleaded guilty|sentenced|jailed|prison|raided|sued|lawsuit|hospitali[sz]ed)(?![\p{L}\p{N}])/iu;
/** The attribution a stored line opens with (lib/post-lines.mjs ATTRIBUTION, at the very start): who and the verb. */
const LEAD_RE = /^(poster|quoted post) (says|said|argues|argued|asks|asked|proposes|proposed|announces|announced|names|named) (?=\S)/iu;
/** A rules-4 line's first word that is no name and goes lower case behind "<source> says" ("A runaway horse ..." → "says a runaway horse ..."). */
const PLAIN_OPENERS = new Set(["a", "an", "the", "its", "his", "her", "their", "this", "that", "these", "those", "one", "two", "three", "some", "many", "new", "over", "more", "fans", "players", "people", "officials", "police", "reports"]);
/**
 * The only first words of a rules-4 line read as a verb (the subject left out): plain verb forms that are no common
 * name. A closed list on purpose: an "-s" / "-ed" / "-ing" ending also fits names ("Texas", "Ted", "Ming") and nouns
 * ("Starlink outage hits ...": "Starlink" is the actor), and a name taken for a verb would be lower-cased and put behind
 * the subject ("Moo Deng zoo names ..."). Left out as possible names: will is kept (only with a lower-case second word,
 * "Will Smith" stays), but may, mark, bill, sue, drew, rob, grant, hit, set, left, lost are not.
 */
const OPEN_VERBS = new Set([
  "will", "would", "can", "could", "should", "must", "might", "has", "have", "had", "is", "was", "are", "were", "did", "does",
  "says", "said", "denies", "denied", "confirms", "confirmed", "plans", "planned", "unveils", "unveiled", "launches", "launched",
  "announces", "announced", "reveals", "revealed", "releases", "released", "rejects", "rejected", "calls", "called",
  "wins", "loses", "signs", "signed", "buys", "bought", "sells", "files", "filed", "raises", "raised", "becomes", "became",
  "returns", "returned", "joins", "joined", "leaves", "steps", "stepped", "reaches", "reached", "agrees", "agreed",
  "completes", "completed", "acquires", "acquired", "adds", "added", "posts", "posted", "shares", "shared", "tweets", "tweeted",
  "warns", "warned", "claims", "claimed", "accuses", "accused", "approves", "approved", "blocks", "blocked", "bans", "banned",
  "delays", "delayed", "cancels", "cancelled", "canceled", "expands", "expanded", "deploys", "deployed", "introduces", "introduced",
  "partners", "partnered", "invests", "invested", "hires", "hired", "fires", "fired", "resigns", "resigned", "tests", "tested",
]);
/**
 * The rest of a header built from a rules-4 line (no opener): the sentence as what was said. It opens with a plain
 * word ("A runaway horse ...": lower case behind "says"), with a verb, since rules 4 never repeat the subject ("NVIDIA:
 * Will deploy ..."): then the line's subject goes in front and the verb goes lower case ("NVIDIA will deploy ..."), when
 * the sentence names no word of the subject itself; or with anything else, kept as written ("Hao Shuai says ...",
 * "Denmark rejects ...", "Zoo names her new sibling": a name or a noun is never lower-cased and no subject is put in
 * front of it, so the header stays the line's own words). A verb opening is an OPEN_VERBS word, capitalised, followed
 * by a lower-case word.
 */
function plainRest(h, w, subject) {
  const low = (t) => t.charAt(0).toLowerCase() + t.slice(1);
  if (PLAIN_OPENERS.has(w.toLowerCase())) return low(h);
  const ws = h.split(/\s+/), second = ws[1] ?? "";
  const verbOpen = /^\p{Lu}\p{Ll}*$/u.test(w) && OPEN_VERBS.has(w.toLowerCase()) && /^\p{Ll}/u.test(second);
  const subj = typeof subject === "string" ? subject.trim() : "";
  const sw = subj.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [], hl = h.toLowerCase();
  if (verbOpen && subj && !sw.some((x) => hl.includes(x))) return `${subj} ${low(h)}`;
  return h;
}
/** The only opening verbs a header keeps: a report of what happened (never asks, argues, proposes, announces, names). */
const REPORT_VERBS = Object.freeze(["says", "said"]);
/** A second voice in the rest of the sentence ("...; poster names ...", "FT reports ...", "reports claim ..."). */
const VOICE_RE = /(?<![\p{L}\p{N}])(?:poster|quoted post|reports?|reported|reporting|according to)(?![\p{L}\p{N}])/iu;
/** The words of a header's rest that must be in the source post's own text (or its quoted post's): numbers and capitalised words. */
const NAME_TOKEN_RE = /[\p{L}\p{N}](?:[\p{L}\p{N}'.\-]|,(?=\d{3}))*/gu;
/**
 * Whether every number and capitalised word of `rest` is written in `text` (the source post and its quoted post;
 * never a coin's name: "Wrapped Inu" from a coin over a post saying "WRAP INU" fails). Case is ignored; a plural "s" may
 * drop; "1,000" and "1000" are one number. Pure.
 */
export function groundedInPost(rest, text) {
  if (typeof text !== "string" || !text.trim()) return false;
  const hay = ` ${text.toLowerCase().replace(/(\d),(?=\d{3})/g, "$1")} `, glued = hay.replace(/[^\p{L}\p{N}]+/gu, "");
  const has = (w) => {
    const l = w.toLowerCase().replace(/(\d),(?=\d{3})/g, "$1").replace(/[.'\-]+$/u, "");
    if (!l) return true;
    if (/^\d/.test(l)) return new RegExp(`(?<![\\d.])${l.replace(/[.]/g, "\\.")}(?![\\d])`).test(hay);
    if (hay.includes(l) || (l.length >= 5 && glued.includes(l))) return true; // "LickCat" for a post's "Lick Cat"
    const stem = l.replace(/(?:'s|es|s)$/u, "");
    return stem.length >= 3 && stem !== l && hay.includes(stem);
  };
  for (const m of String(rest).matchAll(NAME_TOKEN_RE)) {
    const w = m[0];
    if (/\p{N}/u.test(w) || /^\p{Lu}/u.test(w)) { if (!has(w)) return false; }
  }
  return true;
}
/** Refusals after which an earlier built header never stays (lib/story-events.mjs #header). */
const KEEP_NEVER = new Set(["unsourced", "withdrawn", "rumour_unlisted", "grave_unlisted"]);
/** A curated news account "reports" what a line says it "says". */
const CURATED_VERB = Object.freeze({ says: "reports", said: "reported" });

/** The stored line of a row's source post (evidence.lines, postId = source_post_id; an event-kind line first), or null. */
export function sourceLineOf(row) {
  const id = row?.source_post_id;
  if (id == null) return null;
  // kept on its own when the row was sourced (evidence.lines holds at most linesMax lines and may be full)
  const own = row.evidence?.sourceLine;
  if (own?.postId === id) return own;
  const ls = (row.evidence?.lines ?? []).filter((x) => x?.postId === id);
  return ls.find((x) => EVENT_KINDS.includes(x.kind)) ?? ls[0] ?? null;
}

/**
 * The event header of story_events row `row` (pure): `{ ok: true, text, verb, source, handle, postId, originId, newsType,
 * show, rest }` or `{ ok: false, why }`. Refused, in this order: "unsourced", "withdrawn", "no_line" (no stored line of
 * the source post), "kind" (the source line is not world news: announce, claim, pitch, personal never head a card),
 * "shape" (the line does not open with "Poster / Quoted post <verb>"), "verb" (the verb is not says / said: a line that
 * asks, argues, proposes, announces or names never heads), "two_voices" (the rest names the poster or the quoted post
 * again, or a second reporter: "FT reports", "reports claim", "according to"), "quoted_voice" (the line's voice is not the row's source: "Quoted post says" on a line the
 * poster said, or the reverse), "grave_unlisted" (GRAVE_RE from an account not on the news list), "rumour_unlisted"
 * (rumour evidence on the row and the source not curated), "no_text" / "ungrounded" (only with `textOf`: the source post's
 * stored text, and its quoted post's, is missing, or a number or capitalised word of the rest is not written in it;
 * groundedInPost: coin names never count), "long" (over EVENT_HEADER_MAX_CHARS or _WORDS).
 * Wording: a curated source `<label> reports|reported <rest>` ("Watcher.Guru reports NSA calls for ..."); any other
 * `Post by <handle> says|said <rest>`. `show`: only a curated source's header may be shown (EVENT_HEADERS=on).
 */
export function eventHeader(row, { textOf = null } = {}) {
  if (!row || row.sourced_at == null) return { ok: false, why: "unsourced" };
  if (row.withdrawn_at != null) return { ok: false, why: "withdrawn" };
  const line = sourceLineOf(row);
  if (!line || typeof line.happened !== "string") return { ok: false, why: "no_line" };
  if (!EVENT_KINDS.includes(line.kind)) return { ok: false, why: "kind" };
  // rules 1-3 lines open with "Poster says"; a rules-4 line has no opener (lib/post-lines.mjs LINE_RULES_VERSION 4): the
  // whole sentence is what was said, by the line's own source (shape: no opener, but one later in the sentence is refused)
  const m0 = LEAD_RE.exec(line.happened);
  if (!m0 && /(?<![\p{L}\p{N}])(?:poster|quoted post)(?![\p{L}\p{N}])/iu.test(line.happened)) return { ok: false, why: "shape" };
  const h0 = line.happened.trim(), w0 = h0.split(/\s+/)[0] ?? "";
  const m = m0 ?? [null, line.via ? "quoted post" : "poster", "says"];
  const rest = m0 ? line.happened.slice(m0[0].length) : plainRest(h0, w0, line.subject || row.subject); // (lines stored before evidence kept a subject: the row's)
  if (!rest) return { ok: false, why: "shape" };
  if (!REPORT_VERBS.includes(m[2].toLowerCase())) return { ok: false, why: "verb" };
  if (VOICE_RE.test(rest)) return { ok: false, why: "two_voices" };
  const quotedVoice = m[1].toLowerCase() === "quoted post", fromQuoted = !!line.via;
  if (quotedVoice !== fromQuoted) return { ok: false, why: "quoted_voice" };
  const curated = row.news_type === "curated";
  if (!curated && GRAVE_RE.test(rest)) return { ok: false, why: "grave_unlisted" };
  if (!curated && (row.evidence?.rumourAt != null || (row.evidence?.rumourVotes ?? []).length)) return { ok: false, why: "rumour_unlisted" };
  if (typeof textOf === "function") {
    const read = (id) => { try { return id == null ? "" : String(textOf(id) ?? ""); } catch { return ""; } };
    const text = `${read(row.source_post_id)} ${read(line.quotedId)}`;
    if (!text.trim()) return { ok: false, why: "no_text" };
    if (!groundedInPost(rest, text)) return { ok: false, why: "ungrounded" };
  }
  const handle = String(row.source_handle ?? line.handle ?? "").replace(/^@+/, "").trim();
  if (!handle) return { ok: false, why: "no_line" };
  const verb0 = m[2].toLowerCase();
  const label = typeof row.source_label === "string" && row.source_label.trim() ? row.source_label.trim() : null;
  const source = curated ? label ?? handle : `Post by ${handle}`;
  const verb = curated ? CURATED_VERB[verb0] ?? verb0 : verb0;
  const text = `${source} ${verb} ${rest}`;
  if ([...text].length > EVENT_HEADER_MAX_CHARS || text.split(/\s+/).filter(Boolean).length > EVENT_HEADER_MAX_WORDS) return { ok: false, why: "long" };
  return { ok: true, text, verb, source, handle, postId: row.source_post_id, originId: line.quotedId ?? row.source_post_id, newsType: row.news_type, show: curated, rest, ...(line.hypothetical ? { hypothetical: true } : null) };
}

export class StoryEvents {
  /**
   * `mode` off | shadow ("on" is read as shadow: nothing may be shown in this step); `db` (lib/db.mjs: storyEventsPut,
   * storyEventsRecent, storyEventsTrim; null keeps rows in memory: replays); `base()` the name baseline (lib/name-counts.mjs
   * Baseline: get(f).C, launches, ready(ms), vocab()) or null; `known` the curated list (lib/posters.mjs knownReader:
   * of, isNews); `posters` ({ handleOf(postId), posterOf(postId, handle) → { rows: [{ own, creator }], role },
   * roleOf(handle) }); `now()` ms. `headers` (EVENT_HEADERS: off | shadow | on): with shadow or on each sourced row
   * keeps the header it would give its cards (evidence.header, eventHeader) and headers() lists them; off: nothing.
   */
  constructor({ mode = "off", db = null, base = () => null, known = null, posters = null, now = Date.now, log = console, cfg = {}, headers = "off", times = null } = {}) {
    this.mode = mode === "shadow" || mode === "on" ? "shadow" : "off";
    this.headerMode = this.mode !== "off" && HEADER_MODES.includes(headers) ? headers : "off";
    Object.assign(this, { db, base: typeof base === "function" ? base : () => null, known, posters, now, log });
    this.pendingLines = new Map();                    // joined subject fold → { at, handles: Set, lines: [] }: independent lines about a subject with no coin evidence yet
    this.retry = [];                                  // { l, until }: lines whose author had no poster rows yet, re-checked on the tick
    this.startS = null;                               // the first launch seen (the window's warm-up)
    this.lastLaunchT = null;                          // the latest launch time seen (timing records: a silent stream never ends a run)
    this.compacted = false;
    this.cfg = { ...EVENTS_DEFAULTS, ...cfg };
    this.ring = []; this.head = 0; this.nw = 0;      // the window's entries, arrival order; launches among them
    this.subjects = new Map();                        // fold → subject state (only while it has entries in the window)
    this.rows = new Map();                            // row key (fold) → row (memory: updated within holdS)
    this.aliasOf = new Map();                         // alias fold → row key
    this.spray = new Map();                           // nameKey|ticker → { t, unit, creator }, oldest first
    this.mints = new Map();                           // mint → { unit } (descriptions arrive later), oldest first
    this.dirty = new Set();
    this.timers = []; this.started = false; this.stopped = false;
    this.stats = {
      launches: 0, descriptions: 0, staleDescriptions: 0, ignored: 0, stale: 0, errors: 0, lastError: null, sprayFolded: 0, secondFolded: 0,
      subjects: 0, common: 0, noBase: 0, tests: 0, fewNames: 0, warmFloor: 0,
      bursts: 0, bursts2: 0, aliases: 0, words: 0, wordsCommon: 0, wordHits: 0,
      lines: { seen: 0, eventKind: 0, announce: 0, matched: 0, curated: 0, independent: 0, weak: 0, weakQuorum: 0, notIndependent: 0, selfNamed: 0, unknownPoster: 0, retried: 0, retryLater: 0, quoted: 0, quotedUnknown: 0,
        newRows: 0, pending: 0, standing: 0, notInSentence: 0, oldPost: 0, curatedMention: 0, withdrawn: 0, rumourVotes: 0, rumourBeforeSource: 0, reinstated: 0 },
      rowsWritten: 0, writeErrors: 0, flushMs: 0, flushMaxMs: 0, trimmed: 0, restored: 0, unsourcedOld: 0, restoredFirst: 0, unwithdrawnOld: 0, unreinstatedOld: 0,
      add: { maxMs: 0, over1ms: 0, slow: [] }, caps: { ring: 0, subjects: 0, rows: 0, retry: 0 },
    };
    // event headers (headerMode shadow / on): built, of them showable (curated), refused by reason, withdrawn, rebuilt
    if (this.headerMode !== "off") this.stats.headers = { built: 0, shown: 0, refused: {}, withdrawn: 0, rebuilt: 0, cardsNoted: 0 };
    // event timing records (`times`: { mode: "on" | "off", refs, cfg }; lib/event-times.mjs): null when off
    this.times = this.mode !== "off" && times && times.mode !== "off" ? new EventTimes({ db, refs: times.refs ?? {}, cfg: { windowS: this.cfg.windowS, ...times.cfg }, now, startS: () => this.startS, seenTo: () => this.lastLaunchT }) : null;
  }

  get on() { return this.mode !== "off"; }

  // ---------------------------------------------------------------- lifecycle
  start() {
    if (!this.on || this.started || this.stopped) return this;
    this.started = true;
    try { this.#restore(); } catch (e) { this.#err(`restore: ${e.message}`); }
    const every = (ms, fn) => { const t = setInterval(() => { try { fn(); } catch (e) { this.#err(e.message); } }, ms); t.unref?.(); this.timers.push(t); };
    every(this.cfg.flushMs, () => this.tick());
    every(this.cfg.trimEveryMs, () => this.trim());
    return this;
  }
  stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    let guard = 100;
    while (this.on && this.dirty.size && guard-- > 0) { if (!this.flush()) break; }
    guard = 100;
    while (this.times && (this.times.pending.length || this.times.pendingCoins.length) && guard-- > 0) { if (!this.times.flush()) break; }
    return this;
  }
  /** Writes what is dirty and lets go of rows quiet for holdS. */
  tick() {
    if (!this.on) return;
    this.#advance(this.#nowS());
    this.flush();
    const nowS = this.#nowS(), cut = nowS - this.cfg.holdS;
    // timing records: the due rows' keyed reads (at most rowsPerTick rows), then their records in one transaction
    if (this.times) { this.times.pass(nowS); this.times.flush(); }
    for (const [k, r] of this.rows) if (r.updated_at < cut && !this.dirty.has(k)) this.#dropRow(k, r);
    const pcut = nowS - this.cfg.pendingS;
    for (const [k, p] of this.pendingLines) { if (p.at >= pcut) break; this.pendingLines.delete(k); }
    // lines whose author had no poster rows yet: asked again (the Posters pass writes them within a minute or so)
    if (this.retry.length) {
      const q = this.retry; this.retry = [];
      for (const x of q) {
        this.stats.lines.retried++;
        if (this.#line(x.l, { retry: true, final: nowS >= x.until }) === "retry") this.retry.push(x);
      }
    }
  }

  // ---------------------------------------------------------------- the hot path
  /**
   * One launch (a decoded CreateEvent: mint, creator, name, symbol, timestamp; `feats` optional, the stored features of
   * a replay; `description` optional). Memory only; never throws.
   */
  add(e) {
    if (!this.on) return;
    const t0 = performance.now();
    try {
      if (!e?.mint || !e?.creator) { this.stats.ignored++; return; }
      const nowS = this.#nowS();
      let t = Number(e.timestamp);
      if (!Number.isFinite(t) || t <= 0 || t > nowS + 60) t = nowS;
      if (t < nowS - this.cfg.pastS) { this.stats.stale++; return; }
      this.startS ??= nowS;
      if (this.lastLaunchT == null || t > this.lastLaunchT) this.lastLaunchT = t;
      this.#advance(nowS);
      this.stats.launches++;
      const unit = this.#unitOf(e, nowS);
      if (this.mints.has(e.mint)) this.mints.delete(e.mint);
      this.mints.set(e.mint, { unit, t });
      if (this.mints.size > this.cfg.mintsMax) this.mints.delete(this.mints.keys().next().value);
      // the subject words: name features (with the baseline's vocabulary, as the waves split them) and ticker words
      const base = this.#base();
      const feats = Array.isArray(e.feats) ? e.feats : nameFeatures(e.name, e.symbol, base?.vocab?.() ?? null);
      const words = new Map(); // fold → { raw, prev }
      const nameToks = fieldTokens(e.name);
      // event words, per field (name, ticker, description), and a ticker that is exactly RIP beside a name (or the reverse);
      // a glued "rip" + name the event words took (RIPCAINE) counts under the name, not as a word of its own
      const known = this.#knownSubject;
      const ews = [e.name, e.symbol, e.description].flatMap((field) => eventWords(field, { known }));
      const gluedTaken = new Set(ews.flatMap((w) => w.subjects.map((s) => `rip${s}`)));
      for (const x of feats) if (!gluedTaken.has(x.f)) this.#word(words, x.f, nameToks);
      const evBy = new Map(); // fold → kind
      for (const w of ews) for (const s of w.subjects) this.#attach(words, evBy, s, w.kind, nameToks);
      const symToks = fieldTokens(e.symbol);
      if ((symToks.length === 1 && symToks[0] === "rip") || (nameToks.length === 1 && nameToks[0] === "rip")) for (const f of words.keys()) if (!evBy.has(f)) evBy.set(f, "rip");
      const nk = nameKey(e.name) || String(e.symbol ?? "").toLowerCase();
      this.#push({ t, nowS, unit, launch: true, words, evBy, nk, nameRaw: String(e.name ?? "").trim().slice(0, 60), meta: { mint: e.mint, creator: e.creator, name: String(e.name ?? "").slice(0, 60), symbol: String(e.symbol ?? "").slice(0, 20) } });
    } catch (x) { this.#err(x?.message ?? String(x)); }
    finally { this.#timed(t0, e); }
  }
  /** Whether lower-case word `w` is already a subject with gluedKnownUnits+ units in the window (glued "rip" + it). */
  #knownSubject = (w) => (this.subjects.get(foldWord(w))?.units.size ?? 0) >= this.cfg.gluedKnownUnits;
  #timed(t0, e) {
    const ms = performance.now() - t0, A = this.stats.add;
    if (ms > A.maxMs) A.maxMs = Math.round(ms * 1000) / 1000;
    if (ms > 1) A.over1ms++;
    if (ms > this.cfg.slowMs) {
      A.slow.push({ ms: Math.round(ms * 100) / 100, at: this.#nowS(), name: String(e?.name ?? "").slice(0, 32), window: this.ring.length - this.head, ring: this.ring.length, subjects: this.subjects.size, rows: this.rows.size, compacted: this.compacted });
      if (A.slow.length > 8) A.slow.shift();
    }
    this.compacted = false;
  }

  /**
   * A tracked coin's description, when its metadata arrives: its event words only (the name already counted the coin's
   * subjects at launch). Only for a launch this detector saw within pastS: a description that comes late (a gateway
   * that recovers, a retried fetch) is not an event happening now.
   */
  description(mint, text, creator = null) { // eslint-disable-line no-unused-vars
    if (!this.on || typeof text !== "string" || !text.trim()) return;
    const t0 = performance.now();
    try {
      const nowS = this.#nowS();
      const m = this.mints.get(mint);
      if (!m || m.t < nowS - this.cfg.pastS) { this.stats.staleDescriptions++; return; }
      const ev = eventWords(text, { known: this.#knownSubject });
      if (!ev.length) return;
      this.#advance(nowS);
      const words = new Map(), evBy = new Map();
      for (const w of ev) for (const s of w.subjects) this.#attach(words, evBy, s, w.kind, []);
      this.stats.descriptions++;
      this.#push({ t: nowS, nowS, unit: m.unit, launch: false, words, evBy });
    } catch (x) { this.#err(x?.message ?? String(x)); }
    finally { this.#timed(t0, null); }
  }

  /** An event word's subject `s`: its own subject word, and a subject of the launch it holds ("buffetcoin" holds buffet). */
  #attach(words, evBy, s, kind, nameToks) {
    this.#word(words, s, nameToks);
    const f = foldWord(s);
    if (words.has(f) && !evBy.has(f)) evBy.set(f, kind);
    for (const g of words.keys()) if (g !== f && g.length >= 4 && f.includes(g) && !evBy.has(g)) evBy.set(g, kind);
  }

  #word(words, raw, nameToks) {
    if (!subjectWord(raw)) return;
    const f = foldWord(raw);
    if (words.has(f)) return;
    const i = nameToks.indexOf(raw);
    const prev = i > 0 && subjectWord(nameToks[i - 1]) && foldWord(nameToks[i - 1]) !== f ? nameToks[i - 1] : null;
    words.set(f, { raw, prev });
  }

  /** The launch unit: the wallet, or the first wallet of a same-name spray within sprayS of the spray's first launch. */
  #unitOf(e, nowS) {
    const k = `${nameKey(e.name)}|${String(e.symbol ?? "").trim().toLowerCase()}`;
    const s = this.spray.get(k);
    if (s && nowS - s.t <= this.cfg.sprayS) {
      if (s.creator !== e.creator) this.stats.sprayFolded++;
      return s.unit;
    }
    const unit = `c:${e.creator}`;
    this.spray.delete(k); this.spray.set(k, { t: nowS, unit, creator: e.creator });
    while (this.spray.size > this.cfg.sprayMax) this.spray.delete(this.spray.keys().next().value);
    return unit;
  }

  #push({ t, nowS, unit, launch, words, evBy, nk = null, nameRaw = null, meta = null }) {
    while (this.ring.length - this.head >= this.cfg.ringMax) { this.stats.caps.ring++; this.#expireOne(); }
    const E = { at: nowS, launch, nk, vk: nk ? varietyKey(nk) : null, parts: [], ...(launch && meta ? { mint: meta.mint, t } : null) }, tests = [];
    this.ring.push(E);
    if (launch) this.nw++;
    for (const [f, w] of words) {
      let S = this.subjects.get(f);
      if (!S) {
        if (this.subjects.size >= this.cfg.subjectsMax) { this.stats.caps.subjects++; continue; }
        S = this.#subject(f, t);
        this.subjects.set(f, S); this.stats.subjects++;
      }
      // inside one subject, two wallets in the same second are one unit (a farm with varied names)
      let u = unit;
      if (launch && S.lastAt === nowS && S.lastUnit !== unit && S.units.has(S.lastUnit)) { u = S.lastUnit; this.stats.secondFolded++; }
      if (launch) { S.lastAt = nowS; S.lastUnit = u; }
      const fresh = !S.units.has(u);
      inc(S.units, u); inc(S.raws, w.raw); if (w.prev) inc(S.prev, w.prev);
      if (nk) { inc(S.names, nk); inc(S.vnames, E.vk); if (nameRaw && !S.nameRaw.has(nk)) S.nameRaw.set(nk, nameRaw); }
      const kind = evBy.get(f) ?? null;
      let freshWord = false;
      if (kind) { freshWord = !S.wunits.has(u); inc(S.wunits, u); inc(S.kinds, kind); this.stats.wordHits++; }
      S.list.push(E);
      E.parts.push({ S, u, w: w.raw, prev: w.prev, kind });
      if (launch && meta) {
        // the chain's launch count and first launch (event timing records: the first coin of a row's run)
        S.n++;
        const first = { t, at: nowS, mint: meta.mint, name: meta.name, symbol: meta.symbol, creator: meta.creator, unit: u };
        S.first ??= first;
        if (this.times) { const row = this.#rowOf(f); if (row) this.times.launch(row, f, E, u, first); }
      }
      if (S.units.size > S.peak) S.peak = S.units.size;
      if (fresh || freshWord) tests.push([S, fresh, freshWord]);
    }
    // the tests run once every subject of this launch is in place (an alias test reads the launch's other subjects)
    for (const [S, fresh, freshWord] of tests) {
      const row = this.#rowOf(S.fold);
      if (row) this.#touch(row, S, nowS);
      if (fresh) this.#testBurst(S, nowS);
      if (freshWord) this.#testWords(S, nowS);
    }
  }

  #subject(f, t) {
    return { fold: f, units: new Map(), wunits: new Map(), raws: new Map(), prev: new Map(), kinds: new Map(), names: new Map(), vnames: new Map(), nameRaw: new Map(), list: [], lastAt: -1, lastUnit: null, firstT: t, peak: 0, n: 0, first: null };
  }
  #advance(nowS) {
    const cut = nowS - this.cfg.windowS;
    while (this.head < this.ring.length && this.ring[this.head].at <= cut) this.#expireOne();
    if (this.head > 4096 && this.head * 2 > this.ring.length) { this.ring = this.ring.slice(this.head); this.head = 0; this.compacted = true; }
  }
  #expireOne() {
    const E = this.ring[this.head];
    this.ring[this.head++] = undefined; // let go of it at once (the slice above runs only now and then)
    if (!E) return;
    if (E.launch) this.nw--;
    for (const p of E.parts) {
      const S = p.S;
      dec(S.units, p.u); dec(S.raws, p.w); if (p.prev) dec(S.prev, p.prev);
      if (E.nk) { dec(S.names, E.nk); dec(S.vnames, E.vk); if (!S.names.has(E.nk)) S.nameRaw.delete(E.nk); }
      if (p.kind) { dec(S.wunits, p.u); dec(S.kinds, p.kind); }
      if (S.list[0] === E) S.list.shift(); else { const i = S.list.indexOf(E); if (i >= 0) S.list.splice(i, 1); }
      if (!S.units.size && this.subjects.get(S.fold) === S) this.subjects.delete(S.fold);
    }
  }

  // ---------------------------------------------------------------- signals
  #base() { try { return this.base() ?? null; } catch { return null; } }
  /** The subject's baseline: `{ C, share }` (C summed over the raw forms in the window) or null without a ready baseline. */
  #baseOf(S) {
    const b = this.#base();
    if (!b || !(b.launches > 0) || (typeof b.ready === "function" && !b.ready(this.now()))) return null;
    let C = 0;
    for (const raw of S.raws.keys()) { const g = b.get(raw); if (g && !g.missing) C += Number(g.C) || 0; }
    return { C, share: (C + 0.5) / b.launches };
  }

  #testBurst(S, nowS) {
    const c = this.cfg, n = S.units.size;
    if (n < c.minUnits) return;
    // a subject is named in more than one way: one name sprayed by many wallets (or its digit variants) is a clone burst
    if (S.vnames.size < c.minNames) { if (S.names.size >= c.minNames) this.stats.fewNames++; return; }
    const row0 = this.#rowOf(S.fold);
    if (row0?.first_burst_at != null && (row0.key === S.fold || row0.evidence.aliases?.[S.fold]?.burstAt != null)) return;
    this.stats.tests++;
    const b = this.#baseOf(S);
    if (!b) { this.stats.noBase++; return; }
    // tier 1 for rare words; tier 2 (more units, names and lift) for commoner ones; above commonShare2: common
    const tier = b.share <= c.commonShare ? 1 : b.share <= c.commonShare2 ? 2 : 0;
    if (!tier) { this.stats.common++; return; }
    if (tier === 2 && (n < c.minUnits2 || S.vnames.size < c.minNames2)) { this.stats.common++; return; }
    const NW = this.#windowLaunches(nowS), e = b.share * NW;
    if (n < (tier === 1 ? c.ratio : c.ratio2) * Math.max(e, 1)) return;
    const tail = poissonTail(n, e);
    if (tail > (tier === 1 ? c.tailMax : c.tailMax2)) return;
    const why = { units: n, names: S.vnames.size, e: Number(e.toPrecision(4)), tail: Number(tail.toPrecision(3)), C: b.C, share: Number(b.share.toPrecision(3)), windowLaunches: NW, ...(NW > this.nw ? { warmFloor: true } : null), ...(tier === 2 ? { tier: 2 } : null) };
    this.stats.bursts++; if (tier === 2) this.stats.bursts2++;
    let row = row0;
    if (!row) {
      const target = this.#aliasTarget(S);
      if (target) { row = target; this.stats.aliases++; }
      else { row = this.#newRow(S, nowS); if (!row) return; }
    }
    if (row.key !== S.fold) {
      this.#addAlias(row, S, nowS, why);
      // a burst under an alias's name is the row's burst when its own key has not burst (a words-only or line row)
      if (row.first_burst_at == null) { row.first_burst_at = nowS; row.burst_creators = n; row.evidence.burst = { ...why, via: S.fold }; }
      this.#touch(row, null, nowS);
      return;
    }
    row.first_burst_at = nowS; row.burst_creators = n; row.evidence.burst = why;
    this.#touch(row, S, nowS);
  }
  /** The window's launches; during the first windowS after start at least the baseline's launches per window. */
  #windowLaunches(nowS) {
    const nw = Math.max(this.nw, 1);
    if (this.startS == null || nowS - this.startS >= this.cfg.windowS) return nw;
    const b = this.#base();
    if (!b || !(b.hours > 0) || !(b.launches > 0)) return nw;
    const floor = Math.round(b.launches * this.cfg.windowS / (b.hours * 3600));
    if (floor > nw) { this.stats.warmFloor++; return floor; }
    return nw;
  }

  #testWords(S, nowS) {
    if (S.wunits.size < this.cfg.wordsMinUnits) return;
    let row = this.#rowOf(S.fold);
    if (row?.words_at != null) return;
    // a common word beside RIP is not a personal name (no new row for it; a row that already exists keeps the evidence).
    // The bar is commonShare2, not commonShare: a name already in the news the day before ("caine", 8.7e-4 on Dec 2) stays.
    if (!row) { const b = this.#baseOf(S); if (b && b.share > this.cfg.commonShare2) { this.stats.wordsCommon++; return; } }
    if (!row) row = this.#aliasTarget(S) ?? this.#newRow(S, nowS);
    if (!row) return;
    if (row.key !== S.fold && !this.aliasOf.has(S.fold)) this.#addAlias(row, S, nowS, null);
    if (row.words_at != null) { this.#touch(row, S, nowS); return; } // the row it joined already has its words
    row.words_at = nowS; row.words_kind = top(S.kinds); row.evidence.wordUnits = S.wunits.size;
    this.stats.words++;
    this.#touch(row, S, nowS);
  }

  /** The recorded row whose subject S's units mostly also carry (3+ units and aliasShare of S's units), or null. */
  #aliasTarget(S) {
    const co = new Map(); // row key → Set(unit)
    for (const E of S.list) {
      const mine = E.parts.find((p) => p.S === S);
      if (!mine) continue;
      for (const p of E.parts) {
        if (p.S === S) continue;
        const r = this.#rowOf(p.S.fold);
        if (!r) continue;
        let set = co.get(r.key); if (!set) co.set(r.key, set = new Set());
        set.add(mine.u);
      }
    }
    let best = null, bn = 0;
    for (const [k, set] of co) if (set.size > bn) { best = k; bn = set.size; }
    if (!best || bn < this.cfg.aliasMin || bn < this.cfg.aliasShare * S.units.size) return null;
    return this.rows.get(best) ?? null;
  }
  #addAlias(row, S, nowS, why) {
    row.evidence.aliases ??= {};
    const fresh = row.evidence.aliases[S.fold] == null;
    const a = row.evidence.aliases[S.fold] ??= { at: nowS, raw: top(S.raws) };
    if (fresh) this.times?.alias(row, S);
    if (why && a.burstAt == null) { a.burstAt = nowS; a.burst = why; }
    this.aliasOf.set(S.fold, row.key);
  }
  #rowOf(f) { return this.rows.get(this.aliasOf.get(f) ?? f) ?? null; }

  #newRow(S, nowS, { line = false } = {}) {
    if (this.rows.size >= this.cfg.rowsMax) { this.stats.caps.rows++; return null; }
    const row = {
      key: S.fold, started_at: nowS, subject: this.#display(S), first_seen: S.firstT, first_burst_at: null, burst_creators: null,
      words_at: null, words_kind: null, sourced_at: null, source_handle: null, source_post_id: null, source_label: null, news_type: null,
      withdrawn_at: null, updated_at: nowS, evidence: { lines: [], ...(Number.isFinite(this.cfg.sourceMaxAgeS) ? { oldPostRule: 1 } : null) },
    };
    this.rows.set(row.key, row);
    // timing records: the run's first coin (a line's row: the real subject's run in the window, if any; never the line's time)
    if (this.times) { const real = line ? this.subjects.get(row.key) ?? null : S; this.times.newRow(row, real?.first ? real : null, { line }); }
    // lines that named this subject before it had any coin evidence (one independent poster is enough now)
    const pend = this.pendingLines.get(row.key);
    if (pend) { this.pendingLines.delete(row.key); for (const l of pend.lines) this.#applyLine(row, l, "subject", nowS); }
    return row;
  }
  /**
   * The subject's name as launches write it: for a fragment key (4 letters or fewer) one name as written when it covers
   * nameShare (40%) of the subject's launches and is a short plain name holding it ("Sola-tan", "Bel-0", "MooKha"); else its commonest form,
   * after the word that most often stands before it when that is common (30%+) or one of the row's aliases ("Warren Buffett").
   */
  #display(S, row = null) {
    const nk = top(S.names), raw0 = nk ? S.nameRaw.get(nk) : null;
    if (raw0 && S.fold.length <= 4 && S.list.length >= 3 && S.names.get(nk) >= this.cfg.nameShare * S.list.length) {
      const toks = rawWords(raw0);
      const all = foldWord(toks.join(""));
      if (toks.length && toks.length <= 3 && !eventWords(raw0).length && all.includes(S.fold) && all.length <= S.fold.length + 4) return raw0;
    }
    const raw = top(S.raws) ?? S.fold, prev = top(S.prev);
    const n = S.units.size, pn = prev ? S.prev.get(prev) : 0;
    const alias = prev && row?.evidence?.aliases?.[foldWord(prev)] != null;
    return prev && pn >= 2 && (pn >= 0.3 * n || alias) ? `${title(prev)} ${title(raw)}` : title(raw);
  }
  #touch(row, S, nowS) {
    if (S && S.fold === row.key) {
      // the name sticks once it has two words ("Warren Buffett" stays when the window later shows "Buffett" alone)
      const d = this.#display(S, row);
      if (!(d.indexOf(" ") < 0 && typeof row.subject === "string" && row.subject.toLowerCase().endsWith(` ${d.toLowerCase()}`))) row.subject = d;
      if (row.first_burst_at != null && S.units.size > (row.burst_creators ?? 0)) row.burst_creators = S.units.size;
      row.evidence.peakUnits = Math.max(row.evidence.peakUnits ?? 0, S.units.size);
      if (S.wunits.size) row.evidence.wordUnits = Math.max(row.evidence.wordUnits ?? 0, S.wunits.size);
      row.evidence.forms = Object.fromEntries([...S.raws].sort((a, b) => b[1] - a[1]).slice(0, 6));
    }
    row.updated_at = nowS;
    this.dirty.add(row.key);
  }
  #dropRow(k, r) {
    this.rows.delete(k);
    this.times?.drop(r);
    for (const a of Object.keys(r.evidence?.aliases ?? {})) if (this.aliasOf.get(a) === k) this.aliasOf.delete(a);
  }

  // ---------------------------------------------------------------- post lines
  /**
   * A settled post line (lib/post-lines.mjs onResult, or a replay): `{ postId, handle?, subject, happened, kind, at?
   * (unix s, default now), source? ("post" | "quoted" | "both"), quotedId?, hypothetical? }`. Only lines naming a subject
   * matter: a line of an event kind from a curated news account or an independent author sources the subject (and
   * starts its row when it has none); a rumour line may withdraw it (see the file's head). A line whose author has no
   * poster rows yet is re-checked on the tick for retryS.
   */
  line(l) {
    if (!this.on || !l) return;
    if (this.#line(l, { retry: false, final: false }) !== "retry") return;
    if (this.retry.length >= this.cfg.retryMax) { this.stats.caps.retry++; this.#line(l, { retry: true, final: true }); return; }
    this.stats.lines.retryLater++;
    this.retry.push({ l, until: this.#nowS() + this.cfg.retryS });
  }
  /** One line; "retry" when its author is not known yet and `final` is false (nothing applied then). */
  #line(l, { retry, final }) {
    try {
      const S = this.stats.lines;
      const at = Number.isFinite(l.at) ? Math.floor(l.at) : this.#nowS();
      const kind = typeof l.kind === "string" ? l.kind : null;
      const subjText = String(l.subject ?? ""), happened = String(l.happened ?? "");
      const rumour = isRumour(happened);
      const legacy = kind === "personal" && this.cfg.legacyPersonal === true;
      const evKind = EVENT_KINDS.includes(kind) || legacy;
      if (kind === "announce" && !retry) S.announce++;
      if (!evKind && !rumour) return null;
      if (!retry) { S.seen++; if (evKind) S.eventKind++; }
      // which recorded subjects the line names (match "subject" or "sentence")
      const subjFolds = [...new Set(fieldTokens(subjText).filter(subjectWord).map(foldWord))];
      const joined = joinedFold(subjText);
      const rows = new Map();
      const r0 = this.#subjectRow(subjFolds, joined);
      if (r0) rows.set(r0, "subject");
      if (kind === "event" || rumour) {
        const hf = ` ${fieldTokens(happened).map(foldWord).join(" ")} `;
        for (const r of this.rows.values()) if (!rows.has(r) && namesIn(r, hf)) rows.set(r, "sentence");
      }
      // who said it: the post's author, or the quoted post's author for a line written from the quoted post
      const poster = (typeof l.handle === "string" && l.handle ? l.handle : null) ?? this.#handleOf(l.postId);
      const quoted = l.source === "quoted" && l.quotedId != null;
      const speaker = quoted ? this.#handleOf(l.quotedId) : poster;
      const who = this.#who(l.postId, poster, speaker, quoted);
      if (who.why === "unknown" && !final) return "retry";
      if (quoted) { S.quoted++; if (!speaker) S.quotedUnknown++; }
      if (who.newsType === "weak") S.weak++;
      else if (!who.newsType) { if (who.why === "unknown") S.unknownPoster++; else S.notIndependent++; }
      const selfKeys = [joined, ...subjFolds].filter((k) => k && k.length >= 4);
      const ev = {
        at, postId: l.postId ?? null, handle: speaker, ...(quoted ? { via: poster, quotedId: l.quotedId } : l.source === "both" && l.quotedId != null ? { quotedId: l.quotedId } : null),
        kind, newsType: who.newsType, label: who.label ?? null, why: who.why, subject: subjText.slice(0, 60), happened: happened.slice(0, 160),
        postedAt: postTime(quoted ? l.quotedId : l.postId), selfKeys, ...(l.hypothetical ? { hypothetical: true } : null),
      };
      // an old post (sourceMaxAgeS or older when its line settles) is evidence only: no source, no quorum, no counted vote
      if (Number.isFinite(ev.postedAt) && ev.postedAt >= SNOWFLAKE_MIN_S && at - ev.postedAt >= this.cfg.sourceMaxAgeS) {
        S.oldPost++;
        ev.oldPost = true;
        if (ev.newsType) { ev.newsType = null; ev.label = null; ev.why = "old post"; }
      }
      if (rumour) {
        for (const [r, match] of rows) this.#rumour(r, ev, match, at);
        if (!evKind) return null;
      }
      // legacy "personal" (the kind deaths had before 655f623; cfg.legacyPersonal) only through the line's own subject field
      if (legacy) for (const [r, m] of [...rows]) if (m !== "subject") rows.delete(r);
      if (rows.size) { S.matched++; if (!rumour) for (const [r, m] of rows) this.#applyLine(r, ev, m, at); return null; }
      if (!ev.newsType || rumour) return null;
      // a line about a subject no coin evidence named yet: a curated news account starts its row; independent (or weak)
      // authors need independentHandles different handles whose lines share the whole joined subject first (one alone is
      // often the project's own account)
      // the joined subject: 4+ letters (3 from a curated account: NSA), no standing figure among its words (events about
      // them are not rows here). A line waits (pending) for a second handle or for a burst row under its key.
      if (!joined || joined.length < (who.newsType === "curated" ? 3 : 4)) return null;
      if (fieldTokens(subjText).some((w) => STANDING.has(w) || STANDING.has(foldWord(w)))) { S.standing++; return null; }
      if (who.newsType !== "curated" && selfNamedAny(speaker, selfKeys)) { S.selfNamed++; return null; }
      let pend = null;
      if (who.newsType !== "curated") {
        pend = this.pendingLines.get(joined) ?? { at, handles: new Set(), lines: [] };
        pend.at = at; // the latest line: the map stays oldest first for tick's pruning
        pend.handles.add(String(speaker ?? "").toLowerCase());
        if (pend.lines.length < this.cfg.linesMax) pend.lines.push(ev);
        this.pendingLines.delete(joined);
        if (pend.handles.size < this.cfg.independentHandles) {
          this.pendingLines.set(joined, pend); S.pending++;
          while (this.pendingLines.size > this.cfg.pendingMax) this.pendingLines.delete(this.pendingLines.keys().next().value);
          return null;
        }
      }
      // a row from lines alone: the sentence itself must name the subject (a subject field the model got wrong, as
      // "Chinkbeam" over a line about a Chinese space weapon, starts nothing)
      const ht = fieldTokens(happened).map(foldWord), hj = ht.join("");
      if (!ht.includes(joined) && !(joined.length >= 5 && hj.includes(joined)) && !subjFolds.some((f) => f.length >= 4 && ht.includes(f))) {
        S.notInSentence++;
        if (pend) this.pendingLines.set(joined, pend); // its lines still wait for a burst row under this key
        return null;
      }
      const name = subjText.trim().slice(0, 60);
      const fake = this.#subject(joined, at);
      fake.raws.set(name || joined, 1);
      const r = this.#newRow(fake, at, { line: true });
      if (!r) return null;
      r.subject = name || r.subject;
      S.newRows++; S.matched++;
      for (const x of pend ? pend.lines : [ev]) this.#applyLine(r, x, "subject", at);
    } catch (x) { this.#err(x?.message ?? String(x)); }
    return null;
  }
  #handleOf(postId) { try { return postId == null ? null : this.posters?.handleOf?.(postId) ?? null; } catch { return null; } }
  /** `{ newsType: "curated" | "independent" | "weak" | null, why, label }` of a line's author. */
  #who(postId, poster, speaker, quoted) {
    if (!speaker) return { newsType: null, why: quoted ? "quoted author unknown" : "no handle" };
    const known = this.#known(speaker);
    if (known?.type === "news") return { newsType: "curated", why: "curated", label: known.label ?? null };
    let p = { rows: [], role: null };
    try { p = this.posters?.posterOf?.(postId, poster) ?? p; } catch { /* unknown */ }
    let role = p.role ?? null;
    if (quoted) { try { role = this.posters?.roleOf?.(speaker) ?? null; } catch { role = null; } }
    // a quoted author: the coins linking the quoting post say how many wallets carry the claim; their own marks are the quoter's
    const ind = independentOf({ rows: p.rows ?? [], role, own: !quoted });
    return { newsType: ind.independent ? "independent" : ind.weak ? "weak" : null, why: ind.why };
  }
  /**
   * The row a line's subject field names: one word that is a row's key (never an alias alone); two or more words each
   * the key, one of its aliases or a word of its shown name ("Warren Buffett"), the key among them; else all its words joined as a row's key, or the start of one
   * (5+ letters: "skydoge" for "SKYDOGEcoin").
   */
  #subjectRow(folds, joined) {
    if (folds.length === 1) { const r = this.rows.get(folds[0]); if (r) return r; }
    else if (folds.length >= 2) {
      for (const f of folds) {
        const r = this.rows.get(f);
        if (!r) continue;
        const shown = fieldTokens(r.subject).map(foldWord);
        if (folds.every((g) => g === r.key || r.evidence.aliases?.[g] != null || shown.includes(g))) return r;
      }
    }
    if (joined && joined.length >= 4) {
      const r = this.rows.get(joined);
      if (r) return r;
      if (joined.length >= 5) for (const x of this.rows.values()) if (x.key.length >= 5 && x.key.startsWith(joined)) return x;
    }
    return null;
  }
  /** A rumour line about row `r`: withdraws it from a curated account or a second independent handle; otherwise evidence. */
  #rumour(r, ev, match, at) {
    const S = this.stats.lines;
    if (r.sourced_at == null) { r.evidence.rumourAt ??= at; S.rumourBeforeSource++; this.#touch(r, null, at); return; }
    if (r.withdrawn_at != null) return;
    const selfKeys = [r.key, joinedFold(r.subject), ...Object.keys(r.evidence.aliases ?? {}), ...ev.selfKeys];
    const counts = ev.newsType === "curated" || ((ev.newsType === "independent" || ev.newsType === "weak") && !selfNamedAny(ev.handle, selfKeys));
    const votes = r.evidence.rumourVotes ??= [];
    if (votes.length < this.cfg.linesMax && !votes.some((v) => v.postId === ev.postId)) votes.push({ at, postId: ev.postId, handle: ev.handle, newsType: counts ? ev.newsType : null, match });
    S.rumourVotes++;
    const handles = new Set(votes.filter((v) => v.newsType).map((v) => String(v.handle).toLowerCase()));
    if ((counts && ev.newsType === "curated") || handles.size >= this.cfg.independentHandles) {
      r.withdrawn_at = at; r.evidence.withdrawnBy = { postId: ev.postId, handle: ev.handle, kind: ev.kind, newsType: ev.newsType, handles: [...handles] };
      S.withdrawn++;
      // its header stops at once (headers() skips it); kept on the row with the time it was withdrawn
      const h = r.evidence.header;
      if (h && !h.refused && h.withdrawnAt == null) { h.withdrawnAt = at; if (this.stats.headers) this.stats.headers.withdrawn++; }
    }
    // rumour evidence on a row sourced by an unlisted account: its header is refused from now on (eventHeader rumour_unlisted)
    else if (this.headerMode !== "off" && r.evidence.header && !r.evidence.header.refused && r.news_type !== "curated") this.#header(r, at);
    this.#touch(r, null, at);
  }
  /** One line's evidence on row `r` (matched by "subject" or "sentence"), and its source when it may be one (applied at `at`). */
  #applyLine(r, ev, match, at) {
    const S = this.stats.lines;
    const dup = ev.postId != null && r.evidence.lines.some((x) => x.postId === ev.postId && x.kind === ev.kind);
    let nt = ev.newsType;
    // an author whose handle holds the subject's own words (@GremlinDotFun for gremlin, @GennyKitApp for GennyKit) is
    // taken as the subject's own account
    const selfKeys = [r.key, joinedFold(r.subject), ...Object.keys(r.evidence.aliases ?? {}), ...(ev.selfKeys ?? [])];
    if (nt && nt !== "curated" && selfNamedAny(ev.handle, selfKeys)) { nt = null; S.selfNamed++; }
    const { selfKeys: _s, ...kept } = ev; // eslint-disable-line no-unused-vars
    if (!dup && r.evidence.lines.length < this.cfg.linesMax) r.evidence.lines.push({ ...kept, match, ...(nt === ev.newsType ? null : { newsType: null, why: "self-named" }) });
    const h = String(ev.handle ?? "").toLowerCase();
    if (nt === "weak" || nt === "independent") {
      // the handles that may make a quorum; one linking wallet (weak) counts only with a second such or independent handle
      const w = r.evidence.handles ??= [];
      if (!w.includes(h) && w.length < this.cfg.linesMax) w.push(h);
      if (nt === "weak") {
        if (r.sourced_at == null && w.length >= this.cfg.independentHandles) { nt = "independent"; S.weakQuorum++; }
        else nt = null;
      }
    }
    let changed = false;
    if (nt) {
      // a curated line replaces an independent source only through its own subject field; a curated source stays,
      // unless it was matched only through its sentence (Watcher.Guru's "Apple ... tribute to Warren Buffett") and this
      // curated line names the subject in its own subject field and states grave news the source's line does not (a
      // news account's "Warren Buffett: died at 96"; never an old quote such as "Buffett warned ... a casino")
      const graveUp = r.news_type === "curated" && r.evidence.sourceMatch === "sentence" && GRAVE_RE.test(String(ev.happened ?? ""))
        && !GRAVE_RE.test(String((r.evidence.sourceLine ?? sourceLineOf(r))?.happened ?? ""));
      const upgrade = r.sourced_at != null && nt === "curated" && match === "subject" && ev.postId !== r.source_post_id
        && (r.news_type !== "curated" || graveUp);
      changed = r.sourced_at == null || upgrade;
      if (r.sourced_at == null || upgrade) {
        if (upgrade) r.evidence.firstSource ??= { at: r.sourced_at, handle: r.source_handle, postId: r.source_post_id, newsType: r.news_type, match: r.evidence.sourceMatch ?? null };
        r.sourced_at = at; r.source_handle = ev.handle; r.source_post_id = ev.postId; r.source_label = ev.label ?? null; r.news_type = nt;
        r.evidence.sourceMatch = match;
        r.evidence.sourcePostedAt = ev.postedAt ?? null;
        // the source's own line, kept apart from evidence.lines (which stops at linesMax): the event header is built from it
        if (this.headerMode !== "off") r.evidence.sourceLine = { ...kept, match }; else delete r.evidence.sourceLine;
        if (ev.via) r.evidence.sourceVia = ev.via; else delete r.evidence.sourceVia;
        if (ev.newsType === "weak") r.evidence.sourceQuorum = [...r.evidence.handles]; else delete r.evidence.sourceQuorum;
        if (ev.hypothetical) r.evidence.sourceHypothetical = true; else delete r.evidence.sourceHypothetical;
        S[nt]++;
        this.times?.sourced(r, ev);
      } else if (nt === "curated") { r.evidence.curatedMentionAt ??= at; S.curatedMention++; }
      // a curated line naming the row in its subject field, after a withdrawal: the news stands again (both kept)
      if (nt === "curated" && match === "subject" && r.withdrawn_at != null && at >= r.withdrawn_at && ev.postId !== r.evidence.withdrawnBy?.postId) {
        r.evidence.reinstated = { at, handle: ev.handle, postId: ev.postId, withdrawnAt: r.withdrawn_at, withdrawnBy: r.evidence.withdrawnBy ?? null };
        r.withdrawn_at = null; r.evidence.rumourVotes = [];
        S.reinstated++;
        changed = true;
      }
    }
    if (changed && this.headerMode !== "off") this.#header(r, at);
    this.#touch(r, null, at);
  }
  /**
   * The row's event header (eventHeader) kept on evidence.header: `{ at, text, source, handle, postId, originId,
   * newsType, show }` or `{ at, refused, postId }`. The same text for the same source post keeps its first time (a
   * reinstatement brings it back as it was); a new source or text starts a new one (`rebuilt` counted).
   */
  #header(r, at) {
    const H = this.stats.headers, h = eventHeader(r, { textOf: this.#textOf }), prev = r.evidence.header ?? null;
    if (!h.ok) {
      H.refused[h.why] = (H.refused[h.why] ?? 0) + 1;
      // a new source whose line cannot head (too long, not says ...) leaves the header of the source before it, which
      // names its own source and is still true; a withdrawal or rumour evidence never does
      if (prev && !prev.refused && prev.withdrawnAt == null && prev.postId !== r.source_post_id && !KEEP_NEVER.has(h.why)) { prev.lastRefused = { at, why: h.why, postId: r.source_post_id ?? null }; return; }
      r.evidence.header = { at, refused: h.why, postId: r.source_post_id ?? null };
      return;
    }
    if (prev && !prev.refused && prev.postId === h.postId && prev.text === h.text) { delete prev.withdrawnAt; return; }
    if (prev && !prev.refused) H.rebuilt++;
    H.built++; if (h.show) H.shown++;
    r.evidence.header = { at, text: h.text, source: h.source, handle: h.handle, postId: h.postId, originId: h.originId, newsType: h.newsType, show: h.show, ...(h.hypothetical ? { hypothetical: true } : null) };
  }
  /**
   * The event headers in force (headerMode shadow / on): rows in memory, sourced, not withdrawn, with a built header:
   * `[{ key, subject, text, source, handle, postId, originId, label, newsType, show, sourcedAt, headerAt, postedAt, wordsKind }]`
   * (`wordsKind`: the row's event words, "rip" / "memory" / "years", or null; lib/story-cues.mjs eventIsDeath).
   * Memory only (at most rowsMax rows looked at).
   */
  headers() {
    if (this.headerMode === "off") return [];
    const out = [];
    for (const r of this.rows.values()) {
      const h = r.evidence?.header;
      if (r.sourced_at == null || r.withdrawn_at != null || !h || h.refused || h.withdrawnAt != null || typeof h.text !== "string") continue;
      out.push({ key: r.key, subject: r.subject, text: h.text, source: h.source, handle: h.handle, postId: h.postId, originId: h.originId ?? h.postId, label: r.source_label ?? null,
        newsType: h.newsType, show: h.show === true, sourcedAt: r.sourced_at, headerAt: h.at, postedAt: r.evidence.sourcePostedAt ?? postTime(h.originId ?? h.postId), wordsKind: r.words_kind ?? null });
    }
    return out;
  }
  /**
   * The cards a header was tied to in a stories build (lib/coinrows.mjs): `cards` `[{ key, tie }]`. Keeps the first
   * card time and up to 8 card keys with their tie on evidence.header; the row is written only when that changed.
   */
  noteCards(key, cards, nowS = this.#nowS()) {
    if (this.headerMode === "off" || !Array.isArray(cards) || !cards.length) return;
    const r = this.rows.get(key), h = r?.evidence?.header;
    if (!h || h.refused) return;
    this.times?.cards(r, cards, nowS);
    let changed = false;
    if (h.firstCardAt == null) { h.firstCardAt = nowS; changed = true; }
    const list = h.cards ??= [];
    for (const c of cards) {
      if (list.length >= 8) break;
      if (typeof c?.key !== "string" || list.some((x) => x.key === c.key)) continue;
      list.push({ key: c.key, tie: c.tie ?? null, at: nowS }); changed = true;
    }
    if (changed) { this.stats.headers.cardsNoted++; this.dirty.add(r.key); }
  }
  /** posters.textOf when the reader has it (lib/story-events.mjs dbPosterReader; a replay's), else null: no text check. */
  get #textOf() { return typeof this.posters?.textOf === "function" ? (id) => this.posters.textOf(id) : null; }
  #known(handle) { try { return this.known?.of?.(handle) ?? null; } catch { return null; } }

  // ---------------------------------------------------------------- storage
  /** Writes up to flushMax dirty rows in one transaction; false on a write error (rows stay dirty). */
  flush() {
    if (!this.dirty.size) return true;
    if (!this.db?.storyEventsPut) { if (this.times) for (const k of this.dirty) { const r = this.rows.get(k); if (r) this.times.rowChanged(r); } this.dirty.clear(); return true; }
    const t0 = performance.now(), keys = [];
    for (const k of this.dirty) { keys.push(k); if (keys.length >= this.cfg.flushMax) break; }
    const rows = keys.map((k) => this.rows.get(k)).filter(Boolean).map((r) => ({ ...r, mode: this.mode }));
    if (this.times) for (const k of keys) { const r = this.rows.get(k); if (r) this.times.rowChanged(r); }
    try { this.db.storyEventsPut(rows); for (const k of keys) this.dirty.delete(k); this.stats.rowsWritten += rows.length; }
    catch (e) { this.stats.writeErrors++; this.#err(`write: ${e.message}`); return false; }
    finally { const ms = performance.now() - t0; this.stats.flushMs = Math.round(ms * 100) / 100; if (ms > this.stats.flushMaxMs) this.stats.flushMaxMs = Math.round(ms * 100) / 100; }
    return true;
  }
  /** Deletes rows not updated for keepDays (one chunk). */
  trim() {
    if (!this.on || !this.db?.storyEventsTrim) return 0;
    try { const n = this.db.storyEventsTrim(this.#nowS() - this.cfg.keepDays * 86_400, this.cfg.trimChunk); this.stats.trimmed += n; this.times?.trim(this.#nowS()); return n; }
    catch (e) { this.#err(`trim: ${e.message}`); return 0; }
  }
  /** A stretch (ms) in which the launch stream delivered nothing (lib/indexer.mjs curveGaps): a first coin right after it is a lower bound. */
  gap(fromMs, toMs) { if (this.on) this.times?.gap(fromMs, toMs); }
  /** Whether stored line `l` came from a post sourceMaxAgeS or older when it settled (its own `at`, not when it was applied). */
  #oldLine(l) {
    return !!l && Number.isFinite(l.postedAt) && l.postedAt >= SNOWFLAKE_MIN_S && Number.isFinite(l.at) && l.at - l.postedAt >= this.cfg.sourceMaxAgeS;
  }
  /**
   * Once per row (evidence.oldPostRule; rows made under the rule carry it, a checked row is written with it): a restored
   * row whose stored lines, source line, first source or rumour votes include an old post (sourceMaxAgeS or older when its line settled:
   * stored before the rule) is rebuilt as if the rule had held: its line-made state (source, header, handles, quorum,
   * rumour votes, withdrawal, reinstatement, curated mention) is cleared and its stored lines and votes are applied again
   * in time order through #applyLine / #rumour, an old post's as evidence only. A source that stays the same post keeps
   * its time (a pending line was applied later than it settled). What the row had moves to evidence.oldSource (kept,
   * with any earlier one; event_times gets an "unsourced" record) when its source changed or a withdrawal went. Timing
   * records and the line counters are not touched by the replay. A rebuilt row is written (dirty). Returns whether it changed.
   */
  #repairOld(r) {
    const ev = r.evidence;
    const lines = (ev.lines ?? []).filter((l) => l && typeof l === "object");
    const votes = (ev.rumourVotes ?? []).filter((v) => v && Number.isFinite(v.at));
    const oldVote = (v) => { const p = postTime(v.postId); return Number.isFinite(p) && p >= SNOWFLAKE_MIN_S && v.at - p >= this.cfg.sourceMaxAgeS; };
    if (ev.oldPostRule || !Number.isFinite(this.cfg.sourceMaxAgeS)) return false;
    // checked once: the stamp is written with the row (rows made under the rule carry it from the start)
    ev.oldPostRule = 1;
    const inLines = new Set(lines.map((l) => l.postId).filter((p) => p != null));
    // the source line and an upgraded-away first source kept apart from evidence.lines (past linesMax)
    const extra = [];
    const sl = ev.sourceLine?.postId != null && ev.sourceLine.postId === r.source_post_id ? ev.sourceLine : null;
    if (r.sourced_at != null && r.source_post_id != null && !inLines.has(r.source_post_id)) {
      const postedAt = Number.isFinite(ev.sourcePostedAt) ? ev.sourcePostedAt : postTime(r.source_post_id);
      extra.push(sl ? { ...sl, at: Number.isFinite(sl.at) ? sl.at : r.sourced_at, postedAt: Number.isFinite(sl.postedAt) ? sl.postedAt : postedAt, match: sl.match ?? ev.sourceMatch ?? "subject" }
        : { postId: r.source_post_id, handle: r.source_handle, kind: "event", newsType: r.news_type, label: r.source_label, why: "source", subject: r.subject, happened: "", at: r.sourced_at, postedAt, match: ev.sourceMatch ?? "subject" });
      inLines.add(r.source_post_id);
    }
    const fs0 = ev.firstSource;
    if (fs0?.postId != null && !inLines.has(fs0.postId) && Number.isFinite(fs0.at)) {
      extra.push({ postId: fs0.postId, handle: fs0.handle ?? null, kind: "event", newsType: fs0.newsType ?? null, why: "first source", subject: r.subject, happened: "", at: fs0.at, postedAt: postTime(fs0.postId), match: fs0.match ?? "subject" });
    }
    // the vote(s) behind a withdrawal a reinstatement cleared from rumourVotes
    const wb = ev.reinstated?.withdrawnBy, wAt = ev.reinstated?.withdrawnAt;
    const reVotes = [];
    if (wb && Number.isFinite(wAt)) {
      reVotes.push({ at: wAt, postId: wb.postId ?? null, handle: wb.handle ?? null, newsType: wb.newsType ?? null, match: "subject" });
      for (const h of wb.handles ?? []) if (String(h).toLowerCase() !== String(wb.handle ?? "").toLowerCase()) reVotes.push({ at: wAt, postId: null, handle: h, newsType: "independent", match: "subject" });
    }
    if (!lines.some((l) => this.#oldLine(l)) && !extra.some((l) => this.#oldLine(l)) && !votes.some(oldVote) && !reVotes.some(oldVote)) { this.dirty.add(r.key); return false; }
    const before = canonJson([r.sourced_at, r.source_handle, r.source_post_id, r.source_label, r.news_type, r.withdrawn_at, ev]);
    const prev = { sourcedAt: r.sourced_at, handle: r.source_handle, postId: r.source_post_id, label: r.source_label, newsType: r.news_type,
      match: ev.sourceMatch ?? null, postedAt: Number.isFinite(ev.sourcePostedAt) ? ev.sourcePostedAt : postTime(r.source_post_id),
      header: ev.header ?? null, firstSource: ev.firstSource ?? null, handles: ev.handles ?? null, sourceQuorum: ev.sourceQuorum ?? null,
      withdrawnAt: r.withdrawn_at ?? null, withdrawnBy: ev.withdrawnBy ?? null, rumourVotes: ev.rumourVotes ?? null, reinstated: ev.reinstated ?? null };
    const updatedAt = r.updated_at, wasDirty = this.dirty.has(r.key);
    r.sourced_at = null; r.source_handle = null; r.source_post_id = null; r.source_label = null; r.news_type = null; r.withdrawn_at = null;
    for (const k of ["sourceMatch", "sourcePostedAt", "sourceLine", "sourceVia", "sourceQuorum", "sourceHypothetical", "header", "firstSource",
      "handles", "rumourVotes", "withdrawnBy", "reinstated", "curatedMentionAt"]) delete ev[k];
    ev.lines = [];
    // the replay: stored lines (applied) and rumour votes (votes only), oldest first; nothing reaches the timing records or the counters
    const items = [...[...lines, ...extra].map((l) => ({ at: Number.isFinite(l.at) ? l.at : 0, line: l })), ...[...reVotes, ...votes].map((v) => ({ at: v.at, vote: v }))].sort((x, y) => x.at - y.at);
    const times = this.times, stats = structuredClone(this.stats.lines), hstats = this.stats.headers ? structuredClone(this.stats.headers) : null;
    this.times = null;
    try {
      for (const it of items) {
        if (it.line) {
          const { match, ...l } = it.line;
          const subj = String(l.subject ?? "");
          const selfKeys = [joinedFold(subj), ...fieldTokens(subj).filter(subjectWord).map(foldWord)].filter((k) => k && k.length >= 4);
          const x = { ...l, selfKeys };
          if (this.#oldLine(l)) { x.oldPost = true; if (x.newsType) { x.newsType = null; x.label = null; x.why = "old post"; } }
          this.#applyLine(r, x, match ?? "subject", it.at);
        } else {
          const v = it.vote;
          const x = { at: v.at, postId: v.postId ?? null, handle: v.handle ?? null, kind: "event", newsType: oldVote(v) ? null : v.newsType ?? null, selfKeys: [] };
          this.#rumour(r, x, v.match ?? "subject", v.at);
        }
      }
    } finally {
      this.times = times; this.stats.lines = stats; if (hstats) this.stats.headers = hstats;
    }
    // the same source post keeps the time it was applied at
    if (r.sourced_at != null && r.source_post_id === prev.postId && Number.isFinite(prev.sourcedAt)) r.sourced_at = prev.sourcedAt;
    r.updated_at = updatedAt;
    const nh = ev.header, ph = prev.header;
    if (nh && ph && nh.postId === ph.postId && (nh.refused ?? null) === (ph.refused ?? null) && nh.text === ph.text) {
      const keep = { ...ph };
      if (nh.withdrawnAt != null) keep.withdrawnAt = nh.withdrawnAt; else delete keep.withdrawnAt;
      ev.header = keep;
    }
    if (prev.handles?.length) { const now = new Set(ev.handles ?? []); const gone = prev.handles.filter((h) => !now.has(h)); ev.handles ??= []; if (gone.length) ev.oldHandles = [...new Set([...(ev.oldHandles ?? []), ...gone])]; }
    const sourceChanged = prev.postId != null && r.source_post_id !== prev.postId;
    const withdrawalGone = prev.withdrawnAt != null && r.withdrawn_at == null;
    const reinstatementGone = prev.reinstated != null && ev.reinstated == null;
    if (sourceChanged || withdrawalGone || reinstatementGone) {
      const old = { at: this.#nowS(), ...prev, cleared: sourceChanged, unwithdrawn: withdrawalGone, ...(reinstatementGone ? { reinstatementUndone: true } : null) };
      if (r.source_post_id != null && sourceChanged) old.restored = r.source_post_id;
      if (ev.oldSource) old.earlier = ev.oldSource;
      ev.oldSource = old;
      if (sourceChanged) { this.stats.unsourcedOld++; if (r.source_post_id != null) this.stats.restoredFirst++; }
      if (withdrawalGone) this.stats.unwithdrawnOld++;
      if (reinstatementGone) this.stats.unreinstatedOld++;
    }
    const changed = canonJson([r.sourced_at, r.source_handle, r.source_post_id, r.source_label, r.news_type, r.withdrawn_at, ev]) !== before;
    // written once with its stamp (the replay's #touch marked it dirty already)
    void wasDirty; this.dirty.add(r.key);
    return changed;
  }
  #restore() {
    if (!this.db?.storyEventsRecent) return;
    for (const r of this.db.storyEventsRecent(this.#nowS() - this.cfg.holdS)) {
      const cur = this.rows.get(r.key);
      if (cur && cur.started_at >= r.started_at) continue;
      r.evidence ??= {}; r.evidence.lines ??= [];
      this.rows.set(r.key, r);
      for (const a of Object.keys(r.evidence.aliases ?? {})) this.aliasOf.set(a, r.key);
      this.stats.restored++;
      this.#repairOld(r);
    }
    if (this.times) { try { this.times.restore([...this.rows.values()]); } catch (e) { this.#err(`times restore: ${e.message}`); } }
  }

  // ---------------------------------------------------------------- reading
  #nowS() { return Math.floor(this.now() / 1000); }
  #err(m) { this.stats.errors++; this.stats.lastError = m; }
  /** Every row in memory (replays, tests): copies. */
  list() { return [...this.rows.values()].map((r) => structuredClone(r)); }
  /** Health: counters, the window's size and the latest rows (keys and times only). */
  snapshot() {
    if (!this.on) return { mode: "off" };
    const latest = [...this.rows.values()].sort((a, b) => b.updated_at - a.updated_at).slice(0, 5)
      .map((r) => ({ key: r.key, subject: r.subject, burstAt: r.first_burst_at, wordsAt: r.words_at, sourcedAt: r.sourced_at, newsType: r.news_type, withdrawnAt: r.withdrawn_at }));
    return { mode: this.mode, window: { entries: this.ring.length - this.head, launches: this.nw, subjects: this.subjects.size }, rows: this.rows.size, dirty: this.dirty.size, retry: this.retry.length, pending: this.pendingLines.size, baseReady: !!this.#baseOf({ raws: new Map() }), ...structuredClone(this.stats), ...(this.headerMode !== "off" ? { headers: { mode: this.headerMode, active: this.headers().length, ...structuredClone(this.stats.headers) } } : null), times: this.times ? this.times.snapshot() : { mode: "off" }, latest };
  }
}
