// Burst links (lib/burst-links.mjs, BURST_LINKS): the stems a launch's name carries (stocks, pStocks, memestock → stock;
// stockholm is not), the stop words that never link (inu, cat, pump, meme ...), the book's test over every launch (a
// week-common word never opens a burst however many creators; the lift; hold and max life; no baseline, no burst), the
// launches per minute and stems kept by lib/word-bursts.mjs, and the factual header of a burst card. No network, no sqlite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { burstStems, textStems, stemOf, stemOk, shortStemOk, affixCarrier, stemShare, stemForms, shownWord, nameWords, BurstBook, burstLabels, BURST_LINK_DEFAULTS } from "../lib/burst-links.mjs";
import { WordBursts } from "../lib/word-bursts.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { burstHeader } from "../lib/coin-lines.mjs";

const NOW_S = 1_770_000_000;
const stems = (name, symbol, vocab = null) => burstStems(name, symbol, vocab).map((x) => x.stem);
/** A ready baseline of 1M launches: stock rare (200), domain and buy common, stock a known token. */
const base = (over = {}) => Baseline.of({ H: 1, hours: 700, launches: 1_000_000, at: NOW_S * 1000, features: { stock: { C: 200, W: 500, known: true }, stocks: { C: 100, W: 100 }, domain: { C: 5000, W: 5000, known: true }, buy: { C: 20_000, W: 20_000, known: true }, ...over } });

test("stems: plural, camelCase and known-token splits all give one stem; stockholm is not stock", () => {
  assert.equal(stemOf("Stocks"), "stock");
  assert.deepEqual(stems("Pump Stocks", "PSTOCKS"), ["pump", "stock", "pstock"]);
  assert.ok(stems("pStocks", "PSTK").includes("stock"), "p + Stocks");
  assert.ok(!stems("Memestock", "MSTOCK").includes("stock"), "no vocabulary: no split");
  assert.ok(stems("Memestock", "MSTOCK", base().vocab()).includes("stock"), "stock a known token: meme + stock");
  // a word with its own history is a word (lib/name-features.mjs bestCut), and stockholm never carries stock as an affix
  assert.ok(!stems("Stockholm", "HOLM", base({ stockholm: { C: 300, W: 300 } }).vocab()).includes("stock"));
  assert.equal(burstStems("Stocks", "STOCKS").find((x) => x.stem === "stock").how, "name", "a name word beats the symbol");
  assert.equal(burstStems("Other", "STOCKS").find((x) => x.stem === "stock").how, "symbol");
  assert.deepEqual(burstStems("Trending Dog", "TDOG").find((x) => x.stem === "trend"), { stem: "trend", how: "name", word: "trending", via: "w" }, "the word as written rides with its stem, with how it was carried");
  // affixes: the stem and a filler word or a known token; a letter or two more is another word ("planet" is not plane)
  assert.equal(affixCarrier("memestock", "stock"), true);
  for (const [w, st] of [["stockx", "stock"], ["stocky", "stock"], ["planet", "plane"], ["classic", "class"], ["crypto", "crypt"]]) assert.equal(affixCarrier(w, st), false, w);
  assert.equal(affixCarrier("stock69", "stock"), true, "a number beside it is no other word");
  assert.equal(affixCarrier("stockholm", "stock"), false);
  assert.equal(affixCarrier("stockholm", "stock", (w) => w === "holm"), true, "a known token beside it");
  assert.equal(affixCarrier("catcoin", "cat"), false, "a stem under 5 letters never carries as an affix");
  assert.deepEqual(nameWords("Meme Inu", "MI"), ["meme", "inu", "mi"]);
});

test("stop words never link: inu, cat, dog, pump, coin, sol, meme; a short word neither; a topical word may", () => {
  for (const w of ["inu", "cat", "cats", "dog", "pump", "coin", "sol", "meme", "memes", "trump", "solana", "official", "token", "the"]) assert.equal(stemOk(stemOf(w)), false, w);
  for (const w of ["stock", "domain", "jensen", "removed"]) assert.equal(stemOk(w), true, w);
  // a stop word the stemmer changes is stopped as its stem too (christmas → christma, movies → movy, series → sery)
  for (const w of ["christmas", "Christmas", "movies", "series", "xmas", "santa"]) assert.equal(stemOk(stemOf(w)), false, w);
  assert.deepEqual(textStems("STOCKS GOT REMOVED. why don't we send $MI Meme Inu and pair a bunch of OG memes https://x.com/a/status/1 @someone"), ["stock", "removed", "dont", "send", "bunch", "mi"], "a short stem only as a ticker: $MI; OG is a stop word, GOT a common word");
});

test("the share of a stem sums its written forms over the baseline (plurals, -ing, -ed, -ies), with the +0.5 prior", () => {
  assert.equal(stemShare(base(), "stock"), 300.5 / 1e6);
  // the baseline counts words as written, the book by stem: cooked → cook, trending → trend, locked → lock, puppies → puppy
  const b = base({ cooked: { C: 2000, W: 2000 }, trending: { C: 900, W: 900 }, locked: { C: 1500, W: 1500 }, lock: { C: 10, W: 10 }, minted: { C: 8000, W: 8000 }, stopped: { C: 700, W: 700 }, kitties: { C: 1200, W: 1200 } });
  for (const [stem, c] of [["cook", 2000], ["trend", 900], ["lock", 1510], ["mint", 8000], ["stop", 700], ["kitty", 1200]]) {
    assert.equal(stemShare(b, stem), (c + 0.5) / 1e6, stem);
    assert.ok(stemShare(b, stem) > BURST_LINK_DEFAULTS.maxShare / 2, `${stem}: read at its real share`);
  }
  assert.ok(stemForms("trend").includes("trending") && stemForms("stop").includes("stopped") && stemForms("kitty").includes("kitties"));
  assert.ok(stemForms("stock").every((f) => stemOf(f) === "stock"), "only forms that stem to it");
  assert.equal(stemShare(base(), "jensen"), 0.5 / 1e6, "missing forms count as none");
  assert.equal(stemShare(null, "stock"), null);
});

/** A WordBursts with stems on, fed `launches` of [name, symbol, creator, t]. */
const feed = (launches, vocab = base().vocab()) => {
  const wb = new WordBursts({ cfg: { words: false, stems: { windowS: 600, vocab: () => vocab } }, now: () => NOW_S * 1000 });
  for (const [name, symbol, creator, t] of launches) wb.add({ name, symbol, creator, timestamp: t });
  return wb;
};
/** A unique word per launch (letters only), so noise launches share no stem. */
const word = (i) => { let w = "q"; do { w += String.fromCharCode(97 + (i % 26)); i = Math.floor(i / 26); } while (i > 0); return `${w}zz`; };
const noise = (n, t = NOW_S - 120) => Array.from({ length: n }, (_, i) => [word(i), "", `noise${i}`, t]);

test("word-bursts keeps name stems by creator over the window and all launches per minute; the story gate's words untouched when off", () => {
  const wb = feed([["Pump Stocks", "PS", "a", NOW_S - 100], ["Pump Stocks", "PS", "a", NOW_S - 90], ["pStocks", "PSK", "b", NOW_S - 50], ["Old Stock", "OS", "c", NOW_S - 900], ...noise(10)]);
  assert.equal(wb.stemCreators("stock", NOW_S), 2, "one creator counts once; one older than the window not at all");
  assert.equal(wb.launchesIn(600, NOW_S), 13);
  assert.deepEqual(wb.stemCandidates(NOW_S, 600, 2)[0], ["stock", 2, 2], "[stem, creators, creators that wrote it whole]");
  assert.equal(wb.byWord.size, 0, "words off: the story gate's words are not kept");
  wb.sweep(NOW_S + 700);
  assert.equal(wb.stemCreators("stock", NOW_S + 700), 0);
  assert.equal(wb.byStem.size, 0);
  const gate = new WordBursts({ cfg: { minCreators: 2 } });
  gate.add({ name: "Jensen Stocks", symbol: "JS", creator: "x", timestamp: NOW_S });
  assert.equal(gate.byStem.size, 0, "no stems unless asked");
  assert.ok(gate.byWord.size > 0);
});

test("the book: a rare word from 4+ creators opens; a week-common one never does, whatever its burst; stop words and a weak lift are refused; a crude word opens like any other (no word check)", () => {
  const ls = [];
  for (let i = 0; i < 8; i++) ls.push([`Pump Stocks ${i}`, "PS", `s${i}`, NOW_S - 60]);
  for (let i = 0; i < 50; i++) ls.push([`Domain ${i}`, "DOM", `d${i}`, NOW_S - 60]);
  for (let i = 0; i < 12; i++) ls.push([`Inu King ${i}`, "INU", `i${i}`, NOW_S - 60]);
  for (let i = 0; i < 6; i++) ls.push([`Shitter ${i}`, "SHITTER", `f${i}`, NOW_S - 60]);
  const wb = feed([...ls, ...noise(100)]);
  const book = new BurstBook({ words: wb, baseline: () => base(), flag: () => true, now: () => NOW_S * 1000 });
  assert.equal(book.tick(NOW_S), true);
  assert.deepEqual(book.openList(NOW_S).map((b) => b.stem).sort(), ["shitter", "stock"], "a `flag` option is ignored: nothing is refused for its words");
  assert.equal(book.open("domain", NOW_S), false, "50 creators, but 0.5% of all launches: common");
  const s = book.snapshot(NOW_S);
  assert.equal(s.open, 2);
  assert.ok(s.rejected.common >= 1 && s.rejected.stop >= 1 && s.rejected.flagged === 0, JSON.stringify(s.rejected));
  assert.equal(book.tick(NOW_S + 5), false, "at most every tickS");
  // the lift: 4 creators of a word whose share predicts about 4 in this window is no burst
  const busy = feed([...Array.from({ length: 4 }, (_, i) => [`Jensen ${i}`, "J", `j${i}`, NOW_S - 30]), ...noise(4000)]);
  const b2 = new BurstBook({ words: busy, baseline: () => base({ jensen: { C: 900, W: 900 } }), now: () => NOW_S * 1000 });
  b2.tick(NOW_S);
  assert.equal(b2.open("jensen", NOW_S), false);
  assert.equal(b2.snapshot(NOW_S).rejected.lift, 1);
});

test("the book: no ready baseline, no burst; hold after the last pass; max life, then closed while it keeps passing", () => {
  const ls = Array.from({ length: 6 }, (_, i) => [`Stocks ${i}`, "", `s${i}`, NOW_S - 30]);
  const wb = feed(ls);
  const stale = new BurstBook({ words: wb, baseline: () => Baseline.of({ hours: 2, launches: 100, at: NOW_S * 1000 }) });
  stale.tick(NOW_S);
  assert.deepEqual([stale.openList(NOW_S).length, stale.snapshot(NOW_S).noBaseline, stale.snapshot(NOW_S).rejected.noBaseline], [0, 1, 1]);
  const none = new BurstBook({ words: wb, baseline: () => null });
  none.tick(NOW_S);
  assert.equal(none.openList(NOW_S).length, 0);

  let creators = 6;
  const words = { stemCandidates: () => (creators ? [["stock", creators]] : []), launchesIn: () => 200 };
  const book = new BurstBook({ words, baseline: () => Object.assign(base(), { staleMs: Infinity }), cfg: { holdS: 1800, maxLifeS: 7200, tickS: 0 } });
  book.tick(NOW_S);
  assert.equal(book.open("stock", NOW_S), true);
  creators = 0;
  book.tick(NOW_S + 1000);
  assert.equal(book.open("stock", NOW_S + 1000), true, "held 1800 s after its last pass");
  book.tick(NOW_S + 1801);
  assert.equal(book.open("stock", NOW_S + 1801), false, "closed: stale bursts unlink");
  // max life: passing all along, it closes after 7200 s and stays closed while it keeps passing
  creators = 6;
  const t0 = NOW_S + 5000;
  book.tick(t0);
  assert.equal(book.openList(t0)[0].since, t0, "opened afresh");
  for (let t = t0 + 600; t <= t0 + 7200; t += 600) { book.tick(t); assert.equal(book.open("stock", t), true, `${t - t0}`); }
  book.tick(t0 + 7800);
  assert.equal(book.open("stock", t0 + 7800), false, "past its life");
  book.tick(t0 + 8400);
  assert.equal(book.open("stock", t0 + 8400), false, "still passing: not reopened");
  creators = 0;
  book.tick(t0 + 8400 + 1801);
  creators = 6;
  book.tick(t0 + 8400 + 1900);
  assert.equal(book.open("stock", t0 + 8400 + 1900), true, "after a pause of holdS it may open again");
  assert.deepEqual(BURST_LINK_DEFAULTS.minCreators, 4);
});

test("the book: a week-common -ing / -ed word never opens (its written forms are counted), nor a stop word the stemmer changes", () => {
  const b = () => base({ trending: { C: 8000, W: 8000 }, cooked: { C: 2000, W: 2000 }, christmas: { C: 600, W: 600 } });
  const launches = [];
  for (let i = 0; i < 6; i++) launches.push([`Trending ${word(i)}`, `TR${i}`, `t${i}`, NOW_S - 60], [`Cooked ${word(i + 50)}`, `CK${i}`, `k${i}`, NOW_S - 60], [`Christmas ${word(i + 100)}`, `XM${i}`, `x${i}`, NOW_S - 60]);
  const book = new BurstBook({ words: feed([...launches, ...noise(200)], b().vocab()), baseline: b, now: () => NOW_S * 1000 });
  book.tick(NOW_S);
  for (const stem of ["trend", "cook", "christma"]) assert.equal(book.open(stem, NOW_S), false, stem);
  const r = book.snapshot(NOW_S).rejected;
  assert.ok(r.common >= 2, JSON.stringify(r));
  assert.ok(r.stop >= 1, JSON.stringify(r));
});

test("burstLabels: affix carriers count only beside an exact one; the label is shown by the word its carriers wrote", () => {
  const rows = [
    { name: "Planet X", symbol: "PX", creator: "A" }, { name: "Planetary", symbol: "PL", creator: "B" },
    { name: "Livestock", symbol: "LIVE", creator: "C" }, { name: "Woodstock", symbol: "WOOD", creator: "D" },
  ];
  const args = (live, bursts, o = {}) => ({ live, bursts, windowS: 600, stemsOf: (i) => burstStems(live[i].name, live[i].symbol), wordsOf: (i) => nameWords(live[i].name, live[i].symbol), creatorOf: (i) => live[i].creator, known: (w) => w === "wood", ...o });
  // "plane" bursting: Planet X and Planetary are other words, not carriers
  assert.equal(burstLabels(args(rows.slice(0, 2), [{ stem: "plane", since: NOW_S }])).labels.length, 0);
  // two affix carriers of "stock" (live + stock, wood + stock) and no exact one: no label
  assert.equal(burstLabels(args(rows.slice(2), [{ stem: "stock", since: NOW_S }])).labels.length, 0, "affix carriers alone never make a label");
  // with an exact one they count: Pump Stocks (exact) + Livestock (affix) from two deployers
  const two = [{ name: "Pump Stocks", symbol: "PS", creator: "E" }, rows[2]];
  const l = burstLabels(args(two, [{ stem: "stock", since: NOW_S }])).labels;
  assert.deepEqual(l.map((x) => [x.stem, x.word, [...x.idx]]), [["stock", "stocks", [[0, "name"], [1, "name"]]]]);
  // the shown word: the one most carriers wrote (copies one coin), the stem on a tie, never the bare stem when no coin wrote it
  const tr = [{ name: "Trending Dog", symbol: "TD", creator: "A" }, { name: "Trending Cat", symbol: "TC", creator: "B" }, { name: "Trend Frog", symbol: "TF", creator: "C" }];
  assert.equal(burstLabels(args(tr, [{ stem: "trend", since: NOW_S }])).labels[0].word, "trending");
  assert.equal(shownWord("stock", new Map([["a", "stocks"], ["b", "stock"]])), "stock");
  assert.equal(shownWord("christma", new Map([["a", "christmas"]])), "christmas");
  assert.equal(shownWord("stock", new Map()), "stock");
});

test("burstLabels: two name carriers of two deployers make a label, text carriers then join; copies are one coin; old coins are no carriers", () => {
  const live = [
    { mint: "a", name: "Memestock", symbol: "MS", creator: "A", t: NOW_S - 100, text: [] },
    { mint: "b", name: "Pump Stocks", symbol: "PS", creator: "B", t: NOW_S - 90, text: [] },
    { mint: "c", name: "Meme Inu", symbol: "MI", creator: "C", t: NOW_S - 80, text: ["stock", "removed"] },
    { mint: "d", name: "Stock Old", symbol: "SO", creator: "D", t: NOW_S - 9000, text: [] },
  ];
  const args = (rows, o = {}) => ({ live: rows, bursts: [{ stem: "stock", since: NOW_S - 200 }], windowS: 600, stemsOf: (i) => burstStems(rows[i].name, rows[i].symbol), wordsOf: (i) => nameWords(rows[i].name, rows[i].symbol), textStemsOf: (i) => rows[i].text, creatorOf: (i) => rows[i].creator, timeOf: (i) => rows[i].t, ...o });
  const r = burstLabels(args(live));
  assert.deepEqual(r.labels.map((l) => [l.stem, [...l.idx]]), [["stock", [[0, "name"], [1, "name"], [2, "text"]]]]);
  assert.deepEqual(r.stats, { labels: 1, textJoined: 1 });
  assert.equal(burstLabels(args(live, { creatorOf: () => "same" })).labels.length, 0, "one deployer: no label");
  assert.equal(burstLabels(args(live, { copyKeyOf: (i) => (i < 2 ? "k" : i) })).labels.length, 0, "two copies of one coin are one carrier");
  assert.equal(burstLabels(args([live[0], live[2]])).labels.length, 0, "text alone never makes a label");
  assert.equal(burstLabels(args(live, { bursts: [] })).labels.length, 0);
});

test("a burst card's header before any read: counts only, the word as written as subject (else the stem); a crude word is shown like any other", () => {
  assert.equal(burstHeader({ stem: "trend", word: "trending", named: 4, deployers: 4, spanS: 60 }).subject, "trending");
  assert.equal(burstHeader({ stem: "shit", word: "shitty", named: 4, deployers: 4 }, { flag: () => true }).subject, "shitty", "no word check, a `flag` option is ignored");
  assert.deepEqual(burstHeader({ stem: "stock", named: 8, deployers: 8, spanS: 540 }), { subject: "stock", happened: "8 new coins named for this word within 9 min, from 8 deployers", kind: "thin", by: "server", quote: false, chips: ["burst"] });
  assert.equal(burstHeader({ stem: "stock", named: 3, deployers: 1, spanS: null }).happened, "3 new coins named for this word");
  assert.equal(burstHeader({ stem: "stock", named: 1, deployers: 1 }), null);
  assert.equal(burstHeader({ stem: "retard", named: 5, deployers: 5 }).subject, "retard");
});

// ---------------------------------------------------------------- live fixes of Nov 29 (before BURST_LINKS=on)

test("a word ending never opens: 'ized' cut out of Tokenized from 5 creators is refused (affix); a stem only cut out of longer words is refused (split)", () => {
  const b = () => base({ token: { C: 50_000, W: 50_000, known: true }, meme: { C: 40_000, W: 40_000, known: true }, moon: { C: 30_000, W: 30_000, known: true }, frog: { C: 20_000, W: 20_000, known: true }, bonk: { C: 20_000, W: 20_000, known: true }, pump: { C: 20_000, W: 20_000, known: true } });
  for (const w of ["ized", "ing", "tion", "ness", "maxx", "maxxing", "izing"]) assert.equal(stemOk(stemOf(w)), false, w);
  assert.ok(burstStems("Tokenized", "TKZ", b().vocab()).some((x) => x.stem === "ized" && x.via === "s"), "the cut is there: token + ized");
  const tok = Array.from({ length: 5 }, (_, i) => [`Tokenized ${word(i + 300)}`, `TZ${i}`, `t${i}`, NOW_S - 60]);
  const bk = new BurstBook({ words: feed([...tok, ...noise(200)], b().vocab()), baseline: b, now: () => NOW_S * 1000 });
  bk.tick(NOW_S);
  assert.equal(bk.open("ized", NOW_S), false);
  assert.ok(bk.snapshot(NOW_S).rejected.affix >= 1, JSON.stringify(bk.snapshot(NOW_S).rejected));
  // "zorp" is no ending, but every carrier cut it out of a longer word (meme+zorp, moon+zorp ...): no burst
  const cut = ["Memezorp", "Moonzorp", "Frogzorp", "Bonkzorp", "Pumpzorp"].map((n, i) => [n, `Z${i}`, `z${i}`, NOW_S - 60]);
  const wb = feed([...cut, ...noise(200)], b().vocab());
  assert.deepEqual(wb.stemCandidates(NOW_S, 600, 4).find((x) => x[0] === "zorp"), ["zorp", 5, 0], "5 creators, none wrote it whole");
  const bz = new BurstBook({ words: wb, baseline: b, now: () => NOW_S * 1000 });
  bz.tick(NOW_S);
  assert.equal(bz.open("zorp", NOW_S), false);
  assert.ok(bz.snapshot(NOW_S).rejected.split >= 1);
  // the same word written whole by 5 creators opens
  const whole = Array.from({ length: 5 }, (_, i) => [`Zorp ${word(i + 400)}`, `ZW${i}`, `w${i}`, NOW_S - 60]);
  const bw = new BurstBook({ words: feed([...whole, ...noise(200)], b().vocab()), baseline: b, now: () => NOW_S * 1000 });
  bw.tick(NOW_S);
  assert.equal(bw.open("zorp", NOW_S), true);
});

test("GOVMAXXING: govmaxx may open, maxx (a piece of the -maxxing format) never does", () => {
  const b = () => base({ maxxing: { C: 3000, W: 3000, known: true } });
  const gm = Array.from({ length: 5 }, (_, i) => ["GOVMAXXING", "GOVMAXX", `g${i}`, NOW_S - 60]);
  const bk = new BurstBook({ words: feed([...gm, ...noise(200)], b().vocab()), baseline: b, now: () => NOW_S * 1000 });
  bk.tick(NOW_S);
  assert.deepEqual(bk.openList(NOW_S).map((x) => x.stem), ["govmaxx"]);
  assert.equal(bk.snapshot(NOW_S).top[0].word, "govmaxxing", "health shows the word as written");
});

test("a stem inside a longer open stem from the same coins does not open (MegaZorp: megazorp opens, zorp does not); an open piece closes", () => {
  const camel = Array.from({ length: 6 }, (_, i) => ["MegaZorp", "MZORP", `m${i}`, NOW_S - 60]);
  const wb = feed([...camel, ["Zorp", "ZORP", "x1", NOW_S - 50], ...noise(200)]);
  assert.deepEqual(wb.stemCandidates(NOW_S, 600, 4).filter((x) => x[0].includes("zorp")), [["zorp", 7, 7], ["megazorp", 6, 6]], "both written whole (a camelCase part counts)");
  const bk = new BurstBook({ words: wb, baseline: () => base(), now: () => NOW_S * 1000 });
  bk.tick(NOW_S);
  assert.equal(bk.open("megazorp", NOW_S), true);
  assert.equal(bk.open("zorp", NOW_S), false, "6 of the 7 zorp creators are megazorp creators");
  assert.equal(bk.open("mega", NOW_S), false);
  assert.equal(bk.snapshot(NOW_S).rejected.sub, 2, "zorp and mega, both pieces of megazorp from its creators");
  // a zorp burst of its own (8 other creators beside the 6) is no piece of megazorp: both open
  const own = Array.from({ length: 8 }, (_, i) => [`Zorp ${word(i + 500)}`, `ZO${i}`, `o${i}`, NOW_S - 40]);
  const b2 = new BurstBook({ words: feed([...camel, ...own, ...noise(200)]), baseline: () => base(), now: () => NOW_S * 1000 });
  b2.tick(NOW_S);
  assert.deepEqual(b2.openList(NOW_S).map((x) => x.stem).sort(), ["megazorp", "zorp"]);
  // zorp open first, then megazorp from the same creators: zorp closes
  let cands = [["zorp", 6, 6]];
  const sets = { zorp: new Set(["a", "b", "c", "d", "e", "f"]), megazorp: new Set(["a", "b", "c", "d", "e", "f"]) };
  const words = { stemCandidates: () => cands, launchesIn: () => 200, stemCreatorSet: (s) => sets[s] ?? new Set() };
  const b3 = new BurstBook({ words, baseline: () => Object.assign(base(), { staleMs: Infinity }), cfg: { tickS: 0 } });
  b3.tick(NOW_S);
  assert.equal(b3.open("zorp", NOW_S), true);
  cands = [["megazorp", 6, 6], ["zorp", 6, 6]];
  b3.tick(NOW_S + 30);
  assert.deepEqual(b3.openList(NOW_S + 30).map((x) => x.stem), ["megazorp"]);
});

test("burstLabels: a coin carrying an open stem and a longer one containing it is under the longer label only", () => {
  const live = [
    { name: "MegaZorp", symbol: "MZ", creator: "A" }, { name: "MegaZorp", symbol: "MZ2", creator: "B" },
    { name: "Zorp Cat", symbol: "ZC", creator: "C" }, { name: "Zorp Frog", symbol: "ZF", creator: "D" },
    { name: "Nothing", symbol: "NO", creator: "E", text: ["zorp", "megazorp"] },
  ];
  const args = (rows) => ({ live: rows, bursts: [{ stem: "megazorp", since: NOW_S }, { stem: "zorp", since: NOW_S }], windowS: 600, stemsOf: (i) => burstStems(rows[i].name, rows[i].symbol), wordsOf: (i) => nameWords(rows[i].name, rows[i].symbol), textStemsOf: (i) => rows[i].text ?? [], creatorOf: (i) => rows[i].creator });
  const r = burstLabels(args(live));
  assert.deepEqual(r.labels.map((l) => [l.stem, [...l.idx]]), [["megazorp", [[0, "name"], [1, "name"], [4, "text"]]], ["zorp", [[2, "name"], [3, "name"]]]]);
  // without Zorp Cat and Zorp Frog the zorp label has no coin of its own left: none
  assert.deepEqual(burstLabels(args([live[0], live[1], live[4]])).labels.map((l) => l.stem), ["megazorp"]);
});

test("short tickers: a 3-letter stem only from a whole name word or the exact symbol, 6+ creators, rare as that exact token; stop words, 2 letters and pieces never", () => {
  assert.deepEqual(burstStems("Cardano Dad", "ADA").find((x) => x.stem === "ada"), { stem: "ada", how: "symbol", word: "ada", via: "y" });
  assert.deepEqual(burstStems("ADA to the moon", "MOONADA").find((x) => x.stem === "ada"), { stem: "ada", how: "name", word: "ada", via: "w" });
  for (const [n, s] of [["AdaCoin", "ADAC"], ["Adamant", "ADA"], ["Canada", "CAN"], ["Bugs", "BUGS"]]) assert.ok(!burstStems(n, s).some((x) => x.stem === "ada" || x.stem === "bug"), `${n}/${s}: no short stem`);
  for (const w of ["sol", "eth", "btc", "usd", "ai", "the", "cat", "dog", "inu", "ceo", "max", "og"]) assert.equal(shortStemOk(w), false, w);
  for (const w of ["ada", "asi"]) assert.equal(shortStemOk(w), true, w);
  assert.equal(stemOk("ada"), false, "the 4-letter rule is unchanged for other stems");
  // text: whole tickers only ($ADA, $ada, ADA), never a lower-case word or a piece of a longer one
  assert.ok(textStems("buy $ada now").includes("ada") && textStems("ADA is pumping").includes("ada") && textStems("$ASI agents").includes("asi"));
  for (const t of ["ada lovelace", "Canada day", "ADAM and eve", "Ada"]) assert.ok(!textStems(t).includes("ada"), t);
  const b = (C) => () => base({ ada: { C, W: C } });
  const ada = (n) => Array.from({ length: n }, (_, i) => [`Cardano ${word(i + 600)}`, "ADA", `a${i}`, NOW_S - 60]);
  const run = (ls, bb) => { const bk = new BurstBook({ words: feed([...ls, ...noise(300)], bb().vocab()), baseline: bb, now: () => NOW_S * 1000 }); bk.tick(NOW_S); return bk; };
  const ok = run(ada(8), b(40));
  assert.equal(ok.open("ada", NOW_S), true, "8 creators, 40 in a million over 30 days");
  assert.equal(ok.snapshot(NOW_S).top.find((x) => x.stem === "ada").word, "ada");
  const few = run(ada(5), b(40));
  assert.equal(few.open("ada", NOW_S), false, "5 creators: a 4-letter word would open, a short one needs 6");
  assert.equal(few.snapshot(NOW_S).rejected.short, 1);
  assert.equal(run(ada(25), b(2000)).open("ada", NOW_S), false, "2000 in a million: common for a short token");
  const sol = run(Array.from({ length: 30 }, (_, i) => [`Sol ${word(i + 700)}`, "SOL", `s${i}`, NOW_S - 60]), b(40));
  assert.equal(sol.open("sol", NOW_S), false);
  // 2 letters: lib/name-features.mjs counts no 2-letter word, so the baseline cannot say it is rare
  const xq = run(Array.from({ length: 12 }, (_, i) => [`Thing ${word(i + 800)}`, "XQ", `x${i}`, NOW_S - 60]), b(40));
  assert.equal(xq.open("xq", NOW_S), false);
  assert.ok(xq.snapshot(NOW_S).rejected.short >= 1);
});

test("burstLabels with a short stem: exact symbol and whole-word carriers make the label, $ADA in a text joins, Adamant and Canada do not", () => {
  const live = [
    { name: "Cardano Dad", symbol: "ADA", creator: "A" }, { name: "ADA Army", symbol: "ARMY", creator: "B" },
    { name: "Adamant", symbol: "ADA", creator: "C" }, { name: "Canada", symbol: "CAN", creator: "D" },
    { name: "Other", symbol: "OTH", creator: "E", text: textStems("send $ADA higher") }, { name: "Else", symbol: "ELS", creator: "F", text: textStems("ada lovelace day") },
  ];
  const r = burstLabels({ live, bursts: [{ stem: "ada", since: NOW_S }], windowS: 600, stemsOf: (i) => burstStems(live[i].name, live[i].symbol), wordsOf: (i) => nameWords(live[i].name, live[i].symbol), textStemsOf: (i) => live[i].text ?? [], creatorOf: (i) => live[i].creator });
  assert.deepEqual(r.labels.map((l) => [l.stem, l.word, [...l.idx]]), [["ada", "ada", [[0, "name"], [1, "name"], [4, "text"]]]]);
});

test("burstLabels nested stems: a coin leaves the shorter label only for a longer label that is made and holds it by name; never in neither", () => {
  const run = (rows, bursts) => burstLabels({ live: rows, bursts: bursts.map((stem) => ({ stem, since: NOW_S })), windowS: 600, stemsOf: (i) => burstStems(rows[i].name, rows[i].symbol), wordsOf: (i) => nameWords(rows[i].name, rows[i].symbol), textStemsOf: (i) => rows[i].text ?? [], creatorOf: (i) => rows[i].creator, known: (w) => w === "grok" });
  const shape = (r) => r.labels.map((l) => [l.stem, [...l.idx]]);
  // the longer label is never made (one coin): Pengu Penguin stays in the pengu card
  const p1 = [{ name: "Pengu Penguin", symbol: "PP", creator: "A" }, { name: "Pengu", symbol: "PNG", creator: "B" }, { name: "Pengu Army", symbol: "PA", creator: "C" }];
  assert.deepEqual(shape(run(p1, ["pengu", "penguin"])), [["pengu", [[0, "name"], [1, "name"], [2, "name"]]]]);
  // the longer stem reached only by text never takes a coin out of a label it carries by name
  const p2 = [{ name: "Pengu", symbol: "PG1", creator: "A", text: ["penguin"] }, { name: "Pengu", symbol: "PG2", creator: "B" }, { name: "Penguin", symbol: "PEN", creator: "C" }];
  assert.deepEqual(shape(run(p2, ["pengu", "penguin"])), [["pengu", [[0, "name"], [1, "name"]]]]);
  // both labels made: name beats text, the coin is under pengu only (it leaves penguin's text joins); no coin under two labels
  const p3 = [...p2, { name: "Penguin Club", symbol: "PCL", creator: "D" }];
  const r3 = run(p3, ["pengu", "penguin"]);
  assert.deepEqual(shape(r3), [["pengu", [[0, "name"], [1, "name"]]], ["penguin", [[2, "name"], [3, "name"]]]]);
  assert.equal(r3.stats.textJoined, 0);
  // the reviewer's Grok case: the coin named "Grok" whose post says Grokipedia stays in the Grok card
  const g = [
    { name: "Grok Imagine", symbol: "GI", creator: "a" }, { name: "Grok Heavy", symbol: "GH", creator: "b" },
    { name: "Grok", symbol: "GROK", creator: "c", text: ["grokipedia"] }, { name: "Grokipedia", symbol: "GPD", creator: "d" },
  ];
  const rg = run(g, ["grok", "grokipedia"]);
  assert.equal(rg.labels.length, 1);
  assert.equal(rg.labels[0].stem, "grok");
  for (const i of [0, 1, 2]) assert.equal(rg.labels[0].idx.get(i), "name", `coin ${i} in the grok card`);
  // an ADA coin whose post mentions Canada keeps the ADA card while a canada burst is open
  const a = [
    { name: "Cardano Dad", symbol: "ADA", creator: "A", text: ["canada"] }, { name: "ADA Army", symbol: "ARMY", creator: "B" },
    { name: "Canada", symbol: "CAN", creator: "C" }, { name: "Canada Goose", symbol: "GOOSE", creator: "D" },
  ];
  assert.deepEqual(shape(run(a, ["ada", "canada"])), [["ada", [[0, "name"], [1, "name"]]], ["canada", [[2, "name"], [3, "name"]]]]);
});

test("burstLabels BURST_DATED: an undated coin joins a made label but does not count toward its 2 coins and 2 deployers; shadow counts only", () => {
  const live = [
    { name: "Ignore It", symbol: "IGNORE", creator: "A", dated: true }, // new
    { name: "He Tryna Ignore", symbol: "TRYNA", creator: "B", dated: false }, // 16 days old, no launch time
    { name: "Ignore Coin", symbol: "IGN", creator: "C", dated: true },
  ];
  const stem = burstStems("Ignore It", "IGNORE").find((x) => /^ignor/.test(x.stem)).stem;
  const args = (rows, o = {}) => ({ live: rows, bursts: [{ stem, since: NOW_S }], windowS: 600, stemsOf: (i) => burstStems(rows[i].name, rows[i].symbol), wordsOf: (i) => nameWords(rows[i].name, rows[i].symbol), creatorOf: (i) => rows[i].creator, ...o });
  const dated = (rows) => (i) => rows[i].dated;
  const two = live.slice(0, 2);
  assert.equal(burstLabels(args(two)).labels.length, 1, "off: as before, the old coin is the second carrier");
  const on = burstLabels(args(two, { datedOf: dated(two), datedMode: "on" }));
  assert.deepEqual([on.labels.length, on.stats.undatedHeld, on.stats.undatedWould], [0, 1, 0]);
  const sh = burstLabels(args(two, { datedOf: dated(two), datedMode: "shadow" }));
  assert.deepEqual([sh.labels.length, sh.stats.undatedHeld, sh.stats.undatedWould], [1, 0, 1]);
  // two dated carriers make it; the undated one still joins by its name
  const all = burstLabels(args(live, { datedOf: dated(live), datedMode: "on" }));
  assert.deepEqual([all.labels.length, [...all.labels[0].idx.keys()], all.stats.undatedHeld], [1, [0, 1, 2], 0]);
  assert.equal("undatedWould" in burstLabels(args(two)).stats, false, "off: no new counters");
});

test("burstLabels BURST_DATED: an undated exact carrier does not let two dated affix carriers make a label", () => {
  const rows = [{ name: "Ignore", symbol: "IGN", creator: "O", dated: false }, { name: "Ignoreverse", symbol: "IGV", creator: "A", dated: true }, { name: "Ignorecoin", symbol: "IGC", creator: "B", dated: true }];
  const stem = burstStems("Ignore", "IGN").find((x) => /^ignor/.test(x.stem)).stem;
  const a = (o = {}) => ({ live: rows, bursts: [{ stem, since: NOW_S }], windowS: 600, stemsOf: (i) => burstStems(rows[i].name, rows[i].symbol), wordsOf: (i) => nameWords(rows[i].name, rows[i].symbol), creatorOf: (i) => rows[i].creator, known: (w) => ["verse", "coin"].includes(w), ...o });
  assert.equal(burstLabels(a()).labels.length, 1, "off: made, by the old exact carrier");
  const on = burstLabels(a({ datedOf: (i) => rows[i].dated, datedMode: "on" }));
  assert.deepEqual([on.labels.length, on.stats.undatedHeld], [0, 1]);
  const sh = burstLabels(a({ datedOf: (i) => rows[i].dated, datedMode: "shadow" }));
  assert.deepEqual([sh.labels.length, sh.stats.undatedWould, sh.labels[0].undatedWould], [1, 1, true]);
});
