// Same-word launch bursts (once the retired story gate's "launches" trigger; now BURST_LINKS): every pump.fun launch the live
// stream delivers (the indexer's onCreate sees them all, the plain SOL ones it drops included) is split into the
// distinctive words of its name and symbol, and each word keeps the distinct creators that launched with it in the last
// hour. A word launched by 5+ different creators within the hour is bursting: copycat waves that follow a story.
// The words are the story groups' own (scripts/story-groups.mjs anchorOk over scripts/subject-replay.mjs words(): ASCII
// words of 3+ letters, not a standing word like "trump" or "pepe", not a generic one like "coin", not a number), so a
// burst names the same words the automatic groups use. Distinct creators are not distinct people (launch farms use
// many wallets): a burst is a count of launches, never a judgement. Memory only; a restart starts it empty.
// With `cfg.stems` (BURST_LINKS, lib/burst-links.mjs) it also keeps each launch's name stems (burstStems: whole words,
// camelCase parts and known-token splits, stemmed; `cfg.stems.vocab()` the waves' vocabulary) with their distinct
// creators over `cfg.stems.windowS`, and all launches per minute (60 minutes), for the burst links' test. `cfg.words`
// false (the server's only use since the story gate was retired, Dec 18) keeps the stems only. For each stem it also
// keeps which creators wrote it whole (a name word or camelCase part, or a short stem's exact symbol; not a cut of a
// longer word: the book refuses a stem cut only out of longer words) and the word each creator wrote (health shows it).
import { words } from "../scripts/subject-replay.mjs";
import { anchorOk } from "../scripts/story-groups.mjs";
import { burstStems, isShort } from "./burst-links.mjs";

export const BURST_DEFAULTS = Object.freeze({ windowS: 3600, minCreators: 5, maxWords: 50_000, words: true, stems: null });

/** The distinctive words of a launch's name and symbol (de-duplicated). */
export function launchWords(name, symbol) {
  const out = new Set();
  for (const w of words(`${name ?? ""} ${symbol ?? ""}`)) if (anchorOk(w)) out.add(w);
  return [...out];
}

export class WordBursts {
  constructor({ cfg = {}, now = Date.now } = {}) {
    this.cfg = { ...BURST_DEFAULTS, ...cfg };
    this.now = now;
    this.byWord = new Map(); // word → Map(creator → last launch time, s)
    this.stats = { launches: 0, words: 0 };
    // burst links: stem → Map(creator → last launch time, s), oldest first; minute (unix s / 60) → launches
    const st = this.cfg.stems;
    this.stems = st ? { windowS: st.windowS ?? 600, vocab: typeof st.vocab === "function" ? st.vocab : () => null } : null;
    this.byStem = new Map();
    this.stemWhole = new Map(); // stem → Map(creator → last time) of the creators that wrote it whole
    this.stemWords = new Map(); // stem → Map(creator → the lower-case word it wrote)
    this.perMin = new Map();
    if (this.stems) this.stats.stems = 0;
  }
  /** One launch (a decoded CreateEvent: name, symbol, creator, timestamp). */
  add(e) {
    if (!e?.creator) return;
    const t = Number(e.timestamp) || Math.floor(this.now() / 1000);
    this.stats.launches++;
    if (this.stems) this.#addStems(e, t);
    if (this.cfg.words === false) return;
    for (const w of launchWords(e.name, e.symbol)) {
      let m = this.byWord.get(w);
      if (!m) {
        if (this.byWord.size >= this.cfg.maxWords) continue;
        this.byWord.set(w, m = new Map());
      }
      m.delete(e.creator); m.set(e.creator, t); // oldest first
      this.stats.words++;
    }
  }
  #addStems(e, t) {
    const m0 = Math.floor(t / 60);
    this.perMin.set(m0, (this.perMin.get(m0) ?? 0) + 1);
    let vocab = null;
    try { vocab = this.stems.vocab(); } catch { vocab = null; }
    // a symbol-only word is not counted (as the name waves: a ticker on a coin named otherwise is another story)
    // a short stem (lib/burst-links.mjs burstStems) is a whole name word or the exact symbol: both count
    for (const { stem, how, via, word } of burstStems(e.name, e.symbol, vocab)) {
      const short = isShort(stem);
      if (how !== "name" && !(short && via === "y")) continue;
      let m = this.byStem.get(stem);
      if (!m) {
        if (this.byStem.size >= this.cfg.maxWords) continue;
        this.byStem.set(stem, m = new Map());
      }
      m.delete(e.creator); m.set(e.creator, t);
      if (via === "w" || via === "p" || (short && via === "y")) { let h = this.stemWhole.get(stem); if (!h) this.stemWhole.set(stem, h = new Map()); h.delete(e.creator); h.set(e.creator, t); }
      if (typeof word === "string" && word) { let ws = this.stemWords.get(stem); if (!ws) this.stemWords.set(stem, ws = new Map()); ws.delete(e.creator); ws.set(e.creator, word); }
      this.stats.stems++;
    }
  }
  /** Distinct creators of name stem `stem` in the `windowS` ending at `nowS` (burst links). */
  stemCreators(stem, nowS = Math.floor(this.now() / 1000), windowS = this.stems?.windowS ?? 600) {
    const m = this.byStem.get(stem);
    if (!m) return 0;
    let n = 0;
    for (const t of m.values()) if (t > nowS - windowS && t <= nowS + 60) n++;
    return n;
  }
  /** The distinct creators of name stem `stem` in the window, as a Set (burst links: a stem inside a longer one). */
  stemCreatorSet(stem, nowS = Math.floor(this.now() / 1000), windowS = this.stems?.windowS ?? 600) {
    const out = new Set(), m = this.byStem.get(stem);
    if (m) for (const [c, t] of m) if (t > nowS - windowS && t <= nowS + 60) out.add(c);
    return out;
  }
  /** Of those, the creators that wrote it whole (a name word or a camelCase part, a short stem's exact symbol). */
  stemWholeCreators(stem, nowS = Math.floor(this.now() / 1000), windowS = this.stems?.windowS ?? 600) {
    const m = this.stemWhole.get(stem);
    if (!m) return 0;
    let n = 0;
    for (const t of m.values()) if (t > nowS - windowS && t <= nowS + 60) n++;
    return n;
  }
  /** The word most creators of `stem` wrote ("everything" for everyth; the shortest, then the first by letter, on a tie), or the stem. */
  stemShown(stem) {
    const ws = this.stemWords.get(stem);
    if (!ws?.size) return stem;
    const n = new Map();
    for (const w of ws.values()) n.set(w, (n.get(w) ?? 0) + 1);
    return [...n].sort((x, y) => y[1] - x[1] || x[0].length - y[0].length || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))[0][0];
  }
  /**
   * The stems with `min`+ distinct creators in the window: `[[stem, creators, whole]]` (`whole`: stemWholeCreators),
   * most first, then the stem.
   */
  stemCandidates(nowS = Math.floor(this.now() / 1000), windowS = this.stems?.windowS ?? 600, min = 2) {
    const out = [];
    for (const s of this.byStem.keys()) { const n = this.stemCreators(s, nowS, windowS); if (n >= min) out.push([s, n, this.stemWholeCreators(s, nowS, windowS)]); }
    return out.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  }
  /** All launches whose minute overlaps the `windowS` ending at `nowS` (at most the last 60 minutes are kept). */
  launchesIn(windowS = this.stems?.windowS ?? 600, nowS = Math.floor(this.now() / 1000)) {
    const from = Math.floor((nowS - windowS) / 60), to = Math.floor(nowS / 60);
    let n = 0;
    for (const [m, k] of this.perMin) if (m >= from && m <= to) n += k;
    return n;
  }
  /** Distinct creators of `word` in the window ending now. */
  creators(word, nowS = Math.floor(this.now() / 1000)) {
    const m = this.byWord.get(word);
    if (!m) return 0;
    let n = 0;
    for (const t of m.values()) if (t > nowS - this.cfg.windowS) n++;
    return n;
  }
  /** The bursting words now, most creators first: `[{ word, creators }]`. */
  bursts(nowS = Math.floor(this.now() / 1000)) {
    const out = [];
    for (const w of this.byWord.keys()) { const n = this.creators(w, nowS); if (n >= this.cfg.minCreators) out.push({ word: w, creators: n }); }
    return out.sort((a, b) => b.creators - a.creators || (a.word < b.word ? -1 : 1));
  }
  /** Lets go of launches past the window, and words left empty; call every minute or so. */
  sweep(nowS = Math.floor(this.now() / 1000)) {
    const cut = nowS - this.cfg.windowS;
    for (const [w, m] of this.byWord) {
      for (const [c, t] of m) { if (t > cut) break; m.delete(c); }
      if (!m.size) this.byWord.delete(w);
    }
    if (this.stems) {
      const cs = nowS - this.stems.windowS;
      for (const [w, m] of this.byStem) {
        for (const [c, t] of m) { if (t > cs) break; m.delete(c); this.stemWords.get(w)?.delete(c); }
        if (!m.size) { this.byStem.delete(w); this.stemWords.delete(w); }
      }
      for (const [w, m] of this.stemWhole) {
        for (const [c, t] of m) { if (t > cs) break; m.delete(c); }
        if (!m.size) this.stemWhole.delete(w);
      }
      const cm = Math.floor(nowS / 60) - 60;
      for (const m of this.perMin.keys()) if (m < cm) this.perMin.delete(m);
    }
  }
  snapshot(nowS) { const b = this.bursts(nowS); return { ...this.stats, tracked: this.byWord.size, bursting: b.length, top: b.slice(0, 5), ...(this.stems ? { stemsTracked: this.byStem.size } : null) }; }
}
