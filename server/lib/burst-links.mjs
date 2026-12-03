// Burst links (docs/BURST-BATCH-SPEC.md P1, BURST_LINKS=off|shadow|on): coins that several different deployers named
// with one distinctive word within a few minutes join one Discover card, before any model has read them. Two parts:
//
// - BurstBook (memory only, a restart starts it empty): which word stems are bursting now. It reads lib/word-bursts.mjs
//   (every launch's name stems, the dropped plain SOL launches included, and the launches per minute) and the name
//   baseline (lib/name-counts.mjs Baseline, WAVES=shadow: 30 days of launches minus the last 24 h). With n distinct
//   creators of a stem in the last `windowS`, N all launches in that window, share the baseline share of the stem's
//   written forms (stemForms: stem, plurals, -ing/-ed forms; +0.5 prior, as the waves) and e = share x N, a stem is a burst when
//     share <= maxShare (a word common over the baseline never links, whatever its burst),
//     n >= minCreators, n >= 3 max(e, 1) and P(X >= n | e) <= 1e-4 (lib/waves.mjs poissonTail),
//     the stem is not a stop word (stemOk) nor only a word ending (AFFIX_STEMS: ized, ing, tion, ness, maxx ...), at least
//     half of its creators (and two) wrote it as a whole name word or a camelCase part (a stem cut only out of longer
//     words, "tokenized" -> token + ized, never opens: counter `split`), and it passes flagText;
//     a stem inside a longer stem that passes too or is open ("maxx" in "govmaxx"), whose creators are mostly that
//     longer stem's, does not open (counter `sub`; an open one closes): only the longer one does.
//   Short stems (3 letters: ADA, ASI; lib/name-features.mjs counts no 2-letter word, so a 2-letter stem has no baseline
//   and never opens) come only from a whole name word or the exact symbol ("ADA"), never from a cut or a camelCase part,
//   pass a stop list of common short words and tickers (SHORT_STOPS: sol, eth, btc, usd, ai, the, cat, dog ...), and
//   need stricter evidence: shortMinCreators+ creators, the exact token's own baseline share (no forms) at most
//   shortMaxShare, n >= shortRatio max(e, 1) and P(X >= n | e) <= shortTailMax (counter `short`).
//   A burst stays open `holdS` after it last passed, and at most `maxLifeS` from when it opened; a stem that ran out its
//   life opens again only after it stopped passing for `holdS`. No ready baseline: no burst (counter `noBaseline`).
// - burstLabels (pure): the page's burst labels for lib/stories.mjs groupStories. A coin carries an open stem by "name"
//   (a name or symbol word, a camelCase part, a known-token split: lib/name-features.mjs; or a name word made of the stem
//   and a stop word or a known token: affixCarrier) or by "text" (its description, or the post it links when that post
//   may be shown; a short stem only as a whole word written in capitals or as a $ticker: "ADA", "$ada"). A label is made when 2+ name carriers (copies folded) from 2+ different deployers are on the page, at
//   least one of them exact (its name or symbol stems to the word); text carriers then join it. Text alone, or affix
//   carriers alone, never make a label. The label is shown by the word its carriers wrote (shownWord), not the stem. A carrier launched before the burst's
//   window began (its creation time, else when it was first seen; unknown: kept) is not one. A coin in the labels of two
//   open stems one of which contains the other ("govmaxx" and "maxx") stays only in the longer one's; the shorter label
//   is then made only if it still holds by its other coins.
// Distinct deployers are not distinct people (launch farms use many wallets): a burst is a count of launches, never a
// judgement of the coins.
import { nameFeatures, rawWords, NAME_FILLER, FUNCTION_WORDS, SUFFIXES } from "./name-features.mjs";
import { stemWord, TAG_FILLER, TAG_KIND, TAG_COMMON, singular } from "./narrtags.mjs";
import { STOP } from "../scripts/story-groups.mjs";
import { NEVER } from "../scripts/subject-replay.mjs";
import { poissonTail } from "./waves.mjs";

/** The burst test's settings (lib/config.mjs BURST_*), and how often the book re-tests (s). */
export const BURST_LINK_DEFAULTS = Object.freeze({ windowS: 600, minCreators: 4, maxShare: 0.001, holdS: 1800, maxLifeS: 21_600, ratio: 3, tailMax: 1e-4, tickS: 15, topN: 5,
  // the share of a stem's creators that must have written it whole (a name word or a camelCase part, not a cut)
  wholeShare: 0.5,
  // a stem inside a longer passing or open stem is that one's piece when this share of its creators are the longer one's too
  subOverlap: 0.5,
  // short (3-letter) stems: whole words and exact symbols only, and stricter evidence
  shortMinCreators: 6, shortMaxShare: 0.0005, shortRatio: 5, shortTailMax: 1e-6 });

// The stop list, composed from the lists the grouping and the tagger already keep (none copied): the story groups' STOP
// and NEVER lists (standing names, animals, seasons, platforms; not NEVER.generic, which also holds topical words such
// as "stock", "crash" and "market" that the baseline share judges instead), the tagger's filler, kind and common words,
// the name features' filler and function words. So inu, cat, dog, pump, coin, sol and meme never link.
const STOPS = new Set([...STOP, ...NEVER.standing, ...NEVER.animal, ...NEVER.season, ...NEVER.platform, ...TAG_FILLER, ...TAG_KIND, ...TAG_COMMON, ...NAME_FILLER, ...FUNCTION_WORDS]);
const LETTER = /\p{L}/u;
/** A short stem: 2 or 3 ASCII letters (ADA, ASI). Only a whole name word or the exact symbol carries one. */
const SHORT = /^[a-z]{2,3}$/;
export const isShort = (stem) => typeof stem === "string" && SHORT.test(stem);

/** A word's stem: lower case, the tagger's plural rule (singular), then its ending rule (stemWord). "Stocks" → stock. */
export function stemOf(w) {
  const s = String(w ?? "").normalize("NFKC").toLowerCase();
  return s ? stemWord(singular(s)) : "";
}

// The stop words as stems too: the lists hold words as written, and a stop word the stemmer changes ("christmas" →
// christma, "movies" → movy, "series" → sery) must not get through as its stem.
const STOP_STEMS = new Set([...STOPS].map(stemOf).filter(Boolean));

/**
 * Word endings that are no word of their own (a stem that is one never opens): the name features' grammar suffixes, the
 * -ize/-ise family, -tion, and the "-maxxing" format's pieces. "Tokenized" cut into token + ized, "GOVMAXXING" into
 * gov + maxxing: the ending is a format shared by unrelated coins, not a story. As written and as stems.
 */
const AFFIXES = [...SUFFIXES, "ize", "izes", "ized", "izing", "ise", "ises", "ised", "ising", "ify", "ified", "ifies", "ifying", "ization", "isation", "ification", "tion", "tions", "sion", "sions", "ation", "ations", "ology", "ness", "maxx", "maxxing", "maxxed", "maxxer", "maxxers", "maxing", "xxing", "axxing"];
export const AFFIX_STEMS = new Set([...AFFIXES, ...AFFIXES.map(stemOf)].filter(Boolean));

/**
 * Short words and tickers that never link as a short stem (on top of the stop list): the base coins and stablecoins,
 * common short English words and slang, and the story groups' generic and platform short words (ai, ceo, bot, man ...).
 */
const SHORT_STOP_LIST = ["sol", "eth", "btc", "usd", "bnb", "xrp", "ltc", "trx", "ton", "sui", "apt", "arb", "op", "dot", "eur", "gbp", "jpy", "nft", "dao", "dex", "cex", "lp", "tvl", "ath", "atl", "ai", "agi", "gpt", "the", "and", "for", "you", "not", "but", "all", "are", "was", "now", "new", "big", "top", "one", "two", "six", "ten", "man", "men", "guy", "boy", "god", "war", "buy", "run", "win", "fun", "lol", "wtf", "omg", "lfg", "gm", "gn", "ok", "yes", "no", "go", "up", "on", "in", "is", "it", "to", "we", "me", "my", "of", "or", "so", "do", "be", "at", "by", "an", "as", "if", "us", "hi", "oh", "get", "got", "let", "too", "own", "off", "out", "see", "say", "why", "how", "who", "can", "may", "way", "day", "end", "eat", "bro", "sis", "mom", "dad", "kid", "fam", "cat", "dog", "inu", "ape", "rat", "pig", "cow", "fox", "owl", "bee", "ant", "bug", "pep", "wif", "ceo", "cto", "dev", "bot", "app", "art", "pfp", "red", "hot", "sex", "cum", "ass", "og", "inc", "llc", "ltd", "etf", "ipo", "pre", "pro", "max", "mid", "low", "via", "per", "any", "few", "lot", "far", "yet", "use", "set", "put", "add", "fix", "try", "ask", "tip", "hit", "cut", "ban", "law", "act", "job", "pay", "tax", "fee", "cap", "mc", "fdv", "vol", "pnl", "rug", "dip"];
const SHORT_STOPS = new Set([...SHORT_STOP_LIST, ...NEVER.generic, ...NEVER.platform].filter((w) => SHORT.test(w)));

/** Whether a stem may link coins: 4+ letters, not a stop word (as it is, as its singular, or as a stop word's stem), not only a word ending (AFFIX_STEMS). */
export function stemOk(stem) {
  if (typeof stem !== "string" || [...stem].length < 4 || !LETTER.test(stem)) return false;
  return !STOPS.has(stem) && !STOPS.has(singular(stem)) && !STOP_STEMS.has(stem) && !AFFIX_STEMS.has(stem);
}

/** Whether a short stem (2-3 ASCII letters) may link coins: not a common short word or ticker (SHORT_STOPS), not a stop word, not a word ending. */
export function shortStemOk(stem) {
  return isShort(stem) && !SHORT_STOPS.has(stem) && !STOPS.has(stem) && !STOP_STEMS.has(stem) && !AFFIX_STEMS.has(stem);
}

/**
 * The stems a launch's name and symbol carry: `[{ stem, how: "name" | "symbol", word, via }]` (de-duplicated, "name"
 * kept over "symbol", then a whole carriage over a cut; `word`: the lower-case feature as the coin wrote it, for display,
 * since a stem is only a key and often no word: "trending" → trend; `via`: lib/name-features.mjs's carriage, "w" a
 * whole name word, "p" a camelCase part, "s" a cut of a longer word, "y" a symbol word). From nameFeatures (whole
 * words, camelCase parts, known-token splits with `vocab`, symbol-only words), each stemmed. "Stocks", "pStocks" and
 * (with "stock" a known token) "memestock" all give stock. A short stem (2-3 ASCII letters) comes only from a whole name
 * word as written ("ADA Coin") or the exact symbol ("ADA"), never from a part, a cut or a stemmed longer word ("Bugs"
 * gives no "bug"). Stop words are kept here (the book counts them as refused); burstLabels only sees open stems.
 */
const VIA_RANK = { w: 0, p: 1, s: 2, y: 3 };
export function burstStems(name, symbol, vocab = null) {
  const out = new Map();
  let feats = [];
  try { feats = nameFeatures(name, symbol, vocab); } catch { feats = []; }
  for (const x of feats) {
    const stem = stemOf(x.f), how = x.how === "y" ? "symbol" : "name", via = Object.hasOwn(VIA_RANK, x.how) ? x.how : "w";
    if (!stem || [...stem].length < 3 || isShort(stem)) continue;
    const had = out.get(stem);
    if (!had || (how === "name" && had.how === "symbol") || (how === had.how && VIA_RANK[via] < VIA_RANK[had.via])) out.set(stem, { how, word: x.f, via });
  }
  // short stems: whole name words as written, then the exact symbol (one word)
  const nws = rawWords(name).map((w) => w.toLowerCase());
  for (const w of nws) if (isShort(w) && !out.has(w)) out.set(w, { how: "name", word: w, via: "w" });
  // the exact symbol, unless it only shortens a longer word of the name (DOM on "Domain": that word's story, not DOM's)
  const sym = rawWords(symbol);
  if (sym.length === 1) { const w = sym[0].toLowerCase(); if (isShort(w) && !out.has(w) && !nws.some((x) => x.length > w.length && x.startsWith(w))) out.set(w, { how: "symbol", word: w, via: "y" }); }
  return [...out].map(([stem, x]) => ({ stem, how: x.how, word: x.word, via: x.via }));
}

/** The lower-case whole words of a name and symbol (for affixCarrier). */
export function nameWords(name, symbol) {
  return [...new Set([...rawWords(name), ...rawWords(symbol)].map((w) => w.toLowerCase()))];
}

/**
 * The stems of a plain text (a description, a post): its words without links and handles, stemmed, stop words out. A
 * short stem (2-3 letters) only as a whole ticker: a word written in capitals ("ADA") or after a $ ("$ada"), never a
 * piece of a longer word nor a short word in lower case ("ada lovelace" carries no ada).
 */
export function textStems(text) {
  if (typeof text !== "string" || !text) return [];
  const t = text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ").replace(/\bwww\.\S+/gi, " ").replace(/@[\w.]+/g, " ");
  const out = new Set();
  for (const w of rawWords(t)) { const s = stemOf(w); if (stemOk(s)) out.add(s); }
  for (const m of t.normalize("NFKC").matchAll(/(?<![\p{L}\p{N}$])(\$?)([A-Za-z]{2,3})(?![\p{L}\p{N}])/gu)) {
    const [, dollar, w] = m;
    if (!dollar && w !== w.toUpperCase()) continue;
    const s = w.toLowerCase();
    if (shortStemOk(s)) out.add(s);
  }
  return [...out];
}

/**
 * Whether name word `word` carries the open stem `stem` as an affix: the stem (5+ letters) starts or ends it and what is
 * left is a stop word or a known token (`known(word)`, the waves' vocabulary), or two characters or fewer without a
 * letter ("stock69"). "memestock" carries stock; "stockholm" does not; nor do "planet" (plane), "classic" (class),
 * "crypto" (crypt) or "stocky" (stock): a letter or two more makes another word, not the stem with a filler. An affix
 * carrier never makes a burst label on its own: burstLabels needs an exact carrier of the stem as well.
 */
export function affixCarrier(word, stem, known = () => false) {
  if (typeof word !== "string" || typeof stem !== "string" || [...stem].length < 5 || word === stem || word.length <= stem.length) return false;
  let rest = null;
  if (word.startsWith(stem)) rest = word.slice(stem.length);
  else if (word.endsWith(stem)) rest = word.slice(0, word.length - stem.length);
  else for (const form of [`${stem}s`, `${stem}es`]) { if (word.endsWith(form)) { rest = word.slice(0, word.length - form.length); break; } if (word.startsWith(form)) { rest = word.slice(form.length); break; } }
  if (rest == null || !rest) return false;
  if ([...rest].length <= 2) return !LETTER.test(rest);
  if (STOPS.has(rest) || STOPS.has(singular(rest))) return true;
  try { return !!known(rest); } catch { return false; }
}

/**
 * The written forms that stem to `stem` (stemOf(form) === stem): the stem, its plurals (-s, -es; -ies for a -y stem)
 * and the -ing / -ed forms the stemmer folds into it (also with a doubled last letter, and -ings). The baseline counts
 * words as written ("trending", "cooked"), the book by stem (trend, cook), so the share must read every form.
 */
export function stemForms(stem) {
  if (typeof stem !== "string" || !stem) return [];
  const z = stem.slice(-1);
  const cands = [stem, `${stem}s`, `${stem}es`, `${stem}e`, `${stem}ing`, `${stem}ings`, `${stem}ed`, `${stem}${z}ing`, `${stem}${z}ings`, `${stem}${z}ed`];
  if (stem.endsWith("y")) cands.push(`${stem.slice(0, -1)}ies`);
  return [...new Set(cands)].filter((f) => f === stem || stemOf(f) === stem);
}

/** The baseline share of a stem's written forms (stemForms): (sum of C + 0.5) / N_base; null without launches. */
export function stemShare(base, stem) {
  if (!base || !(base.launches > 0)) return null;
  let c = 0;
  for (const f of stemForms(stem)) { const v = base.get(f); if (!v.missing) c += v.C; }
  return (c + 0.5) / base.launches;
}

/**
 * The open bursts. `words`: lib/word-bursts.mjs WordBursts with stems on (`stemCandidates`, `launchesIn`);
 * `baseline()`: the current lib/name-counts.mjs Baseline or null; `flag(text)`: flagText.
 */
export class BurstBook {
  constructor({ words = null, baseline = () => null, flag = () => false, cfg = {}, now = Date.now } = {}) {
    this.words = words; this.baseline = baseline; this.flag = flag; this.now = now;
    this.cfg = { ...BURST_LINK_DEFAULTS, ...cfg };
    this.bursts = new Map(); // stem → { since, lastPassAt, creators, launches, share }
    this.spent = new Map(); // stem → last pass (s): ran out its life, still passing
    this.lastTick = -Infinity;
    // `rejected`: the last tick's stems with minCreators+ creators, by the first test they failed; the rest cumulative
    this.stats = { ticks: 0, tested: 0, opened: 0, noBaseline: 0, rejected: { stop: 0, affix: 0, split: 0, short: 0, common: 0, lift: 0, flagged: 0, sub: 0, noBaseline: 0 }, lastAt: null };
  }
  /**
   * The test of one candidate (`n` creators, `whole` of them wrote it whole; `N` launches in the window): null when it
   * passes, else the counter it failed on.
   */
  #fails(stem, n, whole, N, base) {
    const c = this.cfg;
    if (AFFIX_STEMS.has(stem)) return "affix";
    const short = isShort(stem);
    if (short ? !shortStemOk(stem) : !stemOk(stem)) return "stop";
    if (whole < Math.max(2, Math.ceil(c.wholeShare * n))) return "split";
    let share;
    if (short) {
      // the exact token's own share (no forms); a token the baseline does not count (2 letters) cannot be judged
      if (n < c.shortMinCreators) return "short";
      const v = base.get?.(stem);
      if (!v || (v.missing && stem.length < 3)) return "short";
      share = ((v.missing ? 0 : v.C) + 0.5) / base.launches;
      if (!(share <= c.shortMaxShare)) return "common";
      const e = share * Math.max(N, n);
      if (n < c.shortRatio * Math.max(e, 1) || poissonTail(n, e) > c.shortTailMax) return "lift";
    } else {
      share = stemShare(base, stem);
      if (share == null || share > c.maxShare) return "common";
      const e = share * Math.max(N, n);
      if (n < c.ratio * Math.max(e, 1) || poissonTail(n, e) > c.tailMax) return "lift";
    }
    let bad = false;
    try { const shown = this.words?.stemShown?.(stem); bad = !!this.flag(stem) || (typeof shown === "string" && shown !== stem && !!this.flag(shown)); } catch { bad = true; }
    return bad ? "flagged" : null;
  }
  /** Re-tests every stem with minCreators+ creators in the window (at most once per `tickS`, unless `force`). */
  tick(nowS = Math.floor(this.now() / 1000), { force = false } = {}) {
    if (!force && nowS - this.lastTick < this.cfg.tickS) return false;
    this.lastTick = nowS;
    const c = this.cfg, st = this.stats, rej = { stop: 0, affix: 0, split: 0, short: 0, common: 0, lift: 0, flagged: 0, sub: 0, noBaseline: 0 };
    st.ticks++; st.lastAt = nowS;
    let cands = [];
    try { cands = this.words?.stemCandidates?.(nowS, c.windowS, c.minCreators) ?? []; } catch { cands = []; }
    let base = null;
    try { base = this.baseline?.() ?? null; } catch { base = null; }
    const ready = !!base && (typeof base.ready !== "function" || base.ready(nowS * 1000));
    if (!ready) { if (cands.length) { st.noBaseline++; rej.noBaseline = cands.length; } }
    else {
      let N = 0;
      try { N = Number(this.words.launchesIn(c.windowS, nowS)) || 0; } catch { N = 0; }
      const passed = [];
      for (const [stem, n, w] of cands) {
        st.tested++;
        // `w`: the creators that wrote it whole (lib/word-bursts.mjs); a feed that does not say counts them all
        const why = this.#fails(stem, n, Number.isFinite(w) ? w : n, N, base);
        if (why) { rej[why]++; continue; }
        passed.push({ stem, n, share: isShort(stem) ? ((base.get(stem).missing ? 0 : base.get(stem).C) + 0.5) / base.launches : stemShare(base, stem) });
      }
      // a piece of a longer stem that passes too or is open ("maxx" in "govmaxx") whose creators are mostly that one's:
      // only the longer one opens, and the piece closes if it was open
      const longer = new Set([...passed.map((p) => p.stem), ...[...this.bursts.keys()].filter((s) => this.open(s, nowS))]);
      for (const p of passed) {
        const host = [...longer].find((L) => L !== p.stem && L.length > p.stem.length && L.includes(p.stem) && this.#overlap(p.stem, L, nowS) >= c.subOverlap);
        if (host) { rej.sub++; this.bursts.delete(p.stem); continue; }
        this.#pass(p.stem, nowS, { creators: p.n, launches: N, share: p.share });
      }
    }
    st.rejected = rej;
    this.#expire(nowS);
    return true;
  }
  /** The share of `a`'s creators in the window that launched `b` too (0 when the feed cannot say). */
  #overlap(a, b, nowS) {
    let A = null, B = null;
    try { A = this.words?.stemCreatorSet?.(a, nowS, this.cfg.windowS) ?? null; B = this.words?.stemCreatorSet?.(b, nowS, this.cfg.windowS) ?? null; } catch { return 0; }
    if (!A?.size || !B) return 0;
    let k = 0;
    for (const x of A) if (B.has(x)) k++;
    return k / A.size;
  }
  #pass(stem, nowS, x) {
    const b = this.bursts.get(stem);
    if (b) {
      if (nowS - b.since > this.cfg.maxLifeS) { this.bursts.delete(stem); this.spent.set(stem, nowS); return; }
      Object.assign(b, x, { lastPassAt: nowS });
      return;
    }
    const sp = this.spent.get(stem);
    if (sp != null) {
      if (nowS - sp <= this.cfg.holdS) { this.spent.set(stem, nowS); return; }
      this.spent.delete(stem);
    }
    this.bursts.set(stem, { since: nowS, lastPassAt: nowS, ...x });
    this.stats.opened++;
  }
  #expire(nowS) {
    for (const [stem, b] of this.bursts) {
      if (nowS - b.since > this.cfg.maxLifeS) { this.bursts.delete(stem); if (nowS - b.lastPassAt <= this.cfg.holdS) this.spent.set(stem, b.lastPassAt); }
      else if (nowS - b.lastPassAt > this.cfg.holdS) this.bursts.delete(stem);
    }
    for (const [stem, t] of this.spent) if (nowS - t > this.cfg.holdS) this.spent.delete(stem);
  }
  /** Whether `stem` is an open burst at `nowS`. */
  open(stem, nowS = Math.floor(this.now() / 1000)) {
    const b = this.bursts.get(stem);
    return !!b && nowS - b.lastPassAt <= this.cfg.holdS && nowS - b.since <= this.cfg.maxLifeS;
  }
  /** The open bursts at `nowS`: `[{ stem, since, creators, share }]`, most creators first, then the stem. */
  openList(nowS = Math.floor(this.now() / 1000)) {
    const out = [];
    for (const [stem, b] of this.bursts) if (this.open(stem, nowS)) out.push({ stem, since: b.since, creators: b.creators, share: b.share });
    return out.sort((a, b) => b.creators - a.creators || (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0));
  }
  snapshot(nowS = Math.floor(this.now() / 1000)) {
    const list = this.openList(nowS);
    const r6 = (x) => (x == null ? null : Number(x.toPrecision(3)));
    // `word`: the word most of its creators wrote (lib/word-bursts.mjs stemShown), the stem when the feed cannot say
    const shown = (stem) => { try { const w = this.words?.stemShown?.(stem); return typeof w === "string" && w ? w : stem; } catch { return stem; } };
    return { open: list.length, top: list.slice(0, this.cfg.topN).map((b) => ({ stem: b.stem, word: shown(b.stem), creators: b.creators, share: r6(b.share) })), tested: this.stats.tested, opened: this.stats.opened, ticks: this.stats.ticks, rejected: { ...this.stats.rejected }, noBaseline: this.stats.noBaseline, lastAt: this.stats.lastAt };
  }
}

const fin = (x) => typeof x === "number" && Number.isFinite(x);

/**
 * The word a burst is shown by: of the written words its exact carriers used (`byCoin`: copy key → word, copies one
 * coin), the most used; on a tie the stem itself, then the shorter, then the first by letter. The stem when none is known.
 */
export function shownWord(stem, byCoin) {
  const n = new Map();
  for (const w of byCoin?.values?.() ?? []) if (typeof w === "string" && w) n.set(w, (n.get(w) ?? 0) + 1);
  if (!n.size) return stem;
  return [...n].sort((x, y) => y[1] - x[1] || (x[0] === stem ? 0 : 1) - (y[0] === stem ? 0 : 1) || x[0].length - y[0].length || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))[0][0];
}

/**
 * The page's burst labels. `live`: the rows after the dust floor; `bursts`: `[{ stem, since }]` open now; `windowS`: the
 * burst window; `stemsOf(i)` → [{ stem, how }] (name and symbol stems); `wordsOf(i)` → the lower-case name words;
 * `textStemsOf(i)` → stems of its description and shown post; `creatorOf(i)` → the deployer or null; `timeOf(i)` → its
 * launch time (unix s) or null; `known(word)`; `copyKeyOf(i)`: copies are one coin.
 * Returns `{ labels: [{ stem, word, since, idx: Map<index, "name" | "text"> }], stats: { labels, textJoined } }` by
 * stem (`word`: shownWord, the written word for headers and titles; stemsOf's `word`).
 */
export function burstLabels({ live = [], bursts = [], windowS = BURST_LINK_DEFAULTS.windowS, stemsOf = () => [], wordsOf = () => [], textStemsOf = () => [], creatorOf = () => null, timeOf = () => null, known = () => false, copyKeyOf = (i) => i, datedOf = null, datedMode = "off" } = {}) {
  // BURST_DATED (`datedOf(i)`: whether coin i's launch time is known; `datedMode` shadow | on): only dated coins count
  // toward the 2 coins and 2 deployers; an undated one still joins a made label. shadow: `undatedWould` counts the labels
  // made that would not be
  const stats = { labels: 0, textJoined: 0, ...(datedOf ? { undatedWould: 0, undatedHeld: 0 } : null) };
  if (!bursts.length || !live.length) return { labels: [], stats };
  const open = new Map(bursts.map((b) => [b.stem, b]));
  const call = (f, i, d) => { try { return f(i) ?? d; } catch { return d; } };
  const inTime = (i, b) => { const t = call(timeOf, i, null); return !fin(t) || !fin(b.since) || t >= b.since - windowS; };
  const named = new Map(); // stem → Set of indices (exact and affix carriers)
  const exact = new Map(); // stem → Set of indices whose name or symbol stems to it
  const wordOf = new Map(); // `${stem} ${index}` → the written word (exact carriers that report one)
  live.forEach((_, i) => {
    const mine = new Set(), own = new Map();
    for (const x of call(stemsOf, i, [])) if (x && open.has(x.stem)) { mine.add(x.stem); own.set(x.stem, typeof x.word === "string" && x.word ? x.word : null); }
    const ws = call(wordsOf, i, []);
    for (const b of open.values()) if (!mine.has(b.stem) && ws.some((w) => affixCarrier(w, b.stem, known))) mine.add(b.stem);
    for (const s of mine) {
      if (!inTime(i, open.get(s))) continue;
      let set = named.get(s);
      if (!set) named.set(s, set = new Set());
      set.add(i);
      if (!own.has(s)) continue;
      let ex = exact.get(s);
      if (!ex) exact.set(s, ex = new Set());
      ex.add(i);
      const w = own.get(s);
      if (w) wordOf.set(`${s} ${i}`, w);
    }
  });
  // Nested stems ("maxx" inside "govmaxx", "pengu" inside "penguin"): labels are made longest stem first. A coin goes
  // under the longer label only when that label is made and holds it by name; a coin the longer label never makes, or
  // reaches only by text, keeps the shorter label it carries by name (name beats text: text joins are made last, below,
  // and never take a coin some label holds by name). The shorter label must hold by the coins it keeps. So no coin is under two labels of one word, and no
  // coin falls out of both.
  const stemsOpen = [...open.keys()], hostOf = new Map();
  for (const a of stemsOpen) { const h = stemsOpen.filter((L) => L !== a && L.length > a.length && L.includes(a)); if (h.length) hostOf.set(a, h); }
  const byText = (i, s) => call(textStemsOf, i, []).includes(s) && inTime(i, open.get(s));
  const made = new Map(); // stem → its label
  const inHost = (i, s, kind) => (hostOf.get(s) ?? []).some((L) => { const k = made.get(L)?.idx.get(i); return k != null && (kind == null || k === kind); });
  const order = [...named.keys()].sort((x, y) => y.length - x.length || (x < y ? -1 : x > y ? 1 : 0));
  for (const stem of order) {
    const set = new Set([...named.get(stem)].filter((i) => !inHost(i, stem, "name"))), b = open.get(stem);
    if (!set.size) continue;
    const ex = [...(exact.get(stem) ?? [])].filter((i) => set.has(i));
    // an affix carrier ("memestock") counts with an exact one, never alone: two words that only share letters make no label
    if (!ex.length) continue;
    if (new Set([...set].map((i) => copyKeyOf(i))).size < 2) continue;
    const creators = new Set();
    for (const i of set) { const c = call(creatorOf, i, null); if (c) creators.add(c); }
    if (creators.size < 2) continue;
    let would = false;
    if (datedOf) {
      const ds = [...set].filter((i) => call(datedOf, i, true) !== false), dc = new Set();
      for (const i of ds) { const c = call(creatorOf, i, null); if (c) dc.add(c); }
      // and one of them an exact carrier (an affix carrier never counts alone, so neither beside an undated exact one)
      if (!ex.some((i) => call(datedOf, i, true) !== false) || new Set(ds.map((i) => copyKeyOf(i))).size < 2 || dc.size < 2) {
        if (datedMode === "on") { stats.undatedHeld++; continue; }
        stats.undatedWould++; would = true;
      }
    }
    const idx = new Map([...set].sort((x, y) => x - y).map((i) => [i, "name"]));
    // name beats text: a coin of this label by name leaves a longer label it only joined by text
    const written = new Map(); // copy key → the written word (copies one coin)
    for (const i of ex.sort((x, y) => x - y)) { const w = wordOf.get(`${stem} ${i}`), k = copyKeyOf(i); if (w && !written.has(k)) written.set(k, w); }
    made.set(stem, { stem, word: shownWord(stem, written), since: b.since ?? null, idx, ...(would ? { undatedWould: true } : null) });
    stats.labels++;
  }
  // Text joins come after every label is made: name beats text, for any word. A coin under a made label by name (its own
  // name or symbol) never joins another burst by its description or post ("Everything", whose post says "Vamp as ticker
  // ... is weak", stays the everything burst's and does not bridge it to vamp's); a coin carried by no made label joins
  // each made label whose word its text has (a longer label of the same word first: inHost).
  const byName = new Set();
  for (const L of made.values()) for (const [i, k] of L.idx) if (k === "name") byName.add(i);
  for (const stem of order) {
    const L = made.get(stem);
    if (!L) continue;
    live.forEach((_, i) => { if (!L.idx.has(i) && !byName.has(i) && byText(i, stem) && !inHost(i, stem)) { L.idx.set(i, "text"); stats.textJoined++; } });
  }
  const labels = [...made.keys()].sort().map((k) => made.get(k));
  return { labels, stats };
}
