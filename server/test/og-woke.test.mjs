// OG_WOKE (lib/og-woke.mjs): older coins of a launch's ticker or name beside it on its New card from their first counted
// trade. The rule's clauses on and off over a small fake model, the four pairings and their guards, near matches (counted,
// never linked), the per-card cap, the links log, and the GiGi case of Dec 18 2026 through the real New list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OgWoke, LINKS_DDL, pairings, pickMatch, skel, nearKind, oneMore, keysOfNames, MATCHES, nameWords, joinedName, nameFold, sharesNameWord, TICK_WORD_K, WORD_KEEP, ASLEEP_USD, WOKE_LATE_S, PER_CARD, CANDS_MAX, COPY_TTL_S, RECENT_S, DAY_S, TICK_BUSY_K, SECOND_USD } from "../lib/og-woke.mjs";
import { drain } from "../lib/sliced.mjs";
import { Db } from "../lib/db.mjs";
import { loadConfig } from "../lib/config.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quiet } from "./helpers/tree.mjs";
import { D, M, NOW, WBTC, world, mintN } from "./helpers/group-world.mjs";

const SOL = "So11111111111111111111111111111111111111112", SPCX = "SPCXquote111111111111111111111111111111111";

/** A fake model: coins `{ createdAt, quoteMint, createdBefore }`, mints `{ name, symbol, onchainAt }`, 24 h volumes; a clock. */
function fake({ mode = "shadow", match = MATCHES, common = 30, listed = [], hub = true } = {}) {
  const f = { t: NOW * 1000, coins: new Map(), mints: new Map(), usd: new Map(), first: new Map(), last: new Map(), wakes: 0, fast: [] };
  f.now = () => f.t;
  f.nowS = () => Math.floor(f.t / 1000);
  const model = { coins: f.coins, mints: f.mints, activity: { get: (m) => (f.usd.has(m) || f.last.has(m) ? { usd: f.usd.get(m) ?? 0, last: f.last.get(m) ?? 0 } : null) } };
  const rows = { firstSeenKnown: (m) => f.first.get(m) ?? null, firstSeenOf: (m) => f.first.get(m) ?? null, capAt: (c, p) => p * 1e9 };
  f.nc = { listed: new Set(listed), wake: (o) => { f.wakes++; f.fast.push(!!o?.fast); return hub; } };
  f.w = new OgWoke({ model, rows, newCoins: f.nc, mode, match, common, now: f.now, log: quiet });
  drain(f.w.sketchGen());
  f.coin = (mint, { name, symbol, created = null, onchainAt = 0, quote = null, createdBefore = null }) => { f.coins.set(mint, { mint, createdAt: created, quoteMint: quote, createdBefore }); f.mints.set(mint, { mint, name, symbol, onchainAt }); return mint; };
  f.launch = (mint, { name, symbol, quote = null, ago = 0 }) => { f.coin(mint, { name, symbol, created: f.nowS() - ago, onchainAt: f.nowS() - ago, quote }); f.w.launched({ mint, name, symbol, quoteMint: quote, timestamp: f.nowS() - ago }); return mint; };
  /** A counted trade of `mint` now: its 24 h volume grows by it first, as model.recordTrade does. */
  f.trade = (mint, usd, { isBuy = true, price = 3e-6, user = undefined } = {}) => { f.usd.set(mint, (f.usd.get(mint) ?? 0) + usd); f.w.trade({ mint, time: f.nowS(), isBuy, valueUsd: usd, priceUsd: price, user }); };
  f.step = (s) => { f.t += s * 1000; };
  f.cands = (copy) => [...(f.w.copies.get(copy)?.cands?.values() ?? [])];
  return f;
}
const OLD = NOW - 38 * D; // five weeks and more

test("pairings: ticker = ticker, name = name and both crossings, folded (case, spaces, $, punctuation)", () => {
  const c = keysOfNames("$GiGi", "GiGi"), o = keysOfNames("GIGI", "The SpaceX Bear");
  assert.deepEqual(c, { t: "gigi", n: "gigi" });
  assert.deepEqual(pairings(c, o), [["tt", "gigi"], ["nt", "gigi"]]);
  assert.deepEqual(pairings(keysOfNames("BEAR", "The SpaceX Bear"), keysOfNames("GIGI", "the spacex bear!")), [["nn", "thespacexbear"]]);
  assert.deepEqual(pairings(keysOfNames("SPACEBEAR", "GiGi"), keysOfNames("X", "Space Bear")), [["tn", "spacebear"]]);
  assert.deepEqual(pairings(keysOfNames("A", "B"), keysOfNames("C", "D")), []);
});

test("pickMatch: a ticker needs 3 characters; a name 4 and a key no more than K coins carry; a pairing switched off is refused", () => {
  const all = new Set(MATCHES), count = (k) => ({ dog: 500, gigi: 3, spacebear: 40 })[k] ?? 1;
  assert.deepEqual(pickMatch([["tt", "gigi"]], { allowed: all, count, k: 30 }), { match: "tt", key: "gigi" });
  assert.deepEqual(pickMatch([["tt", "go"]], { allowed: all, count, k: 30 }), { why: "short" });
  assert.deepEqual(pickMatch([["tt", "dog"]], { allowed: all, count, k: 30 }), { match: "tt", key: "dog" }, "a ticker match has no count guard by default");
  assert.deepEqual(pickMatch([["tt", "dog"]], { allowed: all, count, k: 30, tk: 300 }), { why: "common" }, "OG_WOKE_TICK_COMMON=300");
  assert.deepEqual(pickMatch([["tt", "gigi"]], { allowed: all, count, k: 30, tk: 300 }), { match: "tt", key: "gigi" });
  assert.deepEqual(pickMatch([["nn", "dog"]], { allowed: all, count, k: 30 }), { why: "short" });
  assert.deepEqual(pickMatch([["nt", "spacebear"]], { allowed: all, count, k: 30 }), { why: "common" });
  assert.deepEqual(pickMatch([["nt", "spacebear"]], { allowed: all, count, k: 40 }), { match: "nt", key: "spacebear" });
  assert.deepEqual(pickMatch([["tn", "gigi"]], { allowed: new Set(["tt"]), count, k: 30 }), { why: "match" });
  assert.deepEqual(pickMatch([["tn", "gigi"]], { allowed: all, count: () => null, k: 30 }), { why: "countPending" });
  assert.deepEqual(pickMatch([["nt", "spacebear"], ["tn", "gigi"]], { allowed: all, count, k: 30 }), { match: "tn", key: "gigi" }, "the next pairing that passes");
  assert.deepEqual(pickMatch([], { allowed: all, count, k: 30 }), { why: null });
});

test("shared name word (OG_WOKE_TICK_WORD): the owner's examples, both ways", () => {
  assert.deepEqual(nameWords("Bitcoin Talk Coin"), ["bit", "talk"]);
  assert.deepEqual(nameWords("The Official Inu of A and Coin Token"), []);
  assert.deepEqual(nameWords("ＧＰＵ Coin"), ["gpu"], "NFKC: full-width letters fold");
  assert.equal(joinedName("Post-Quantum Cat"), "postquantumcat");
  assert.equal(joinedName("ADACOIN"), "ada");
  const pass = [["GPU Coin", "GPUCoin"], ["Pump Cat", "pumpcat"], ["Pumpchan", "Pump-Chan"], ["ADACOIN", "Ada"], ["Quantum Cat", "Post-Quantum Cat"]];
  const refuse = [["Bitcoin Talk Coin", "Big Titty Coin"], ["Penguin Quantum Coin", "Penisqueefcoin"]];
  for (const [a, b] of pass) { assert.ok(sharesNameWord(a, b), `${a} ~ ${b}`); assert.ok(sharesNameWord(b, a), `${b} ~ ${a}`); }
  for (const [a, b] of refuse) { assert.ok(!sharesNameWord(a, b), `${a} !~ ${b}`); assert.ok(!sharesNameWord(b, a), `${b} !~ ${a}`); }
  assert.ok(!sharesNameWord("", "GPU Coin") && !sharesNameWord(null, undefined));
  assert.deepEqual([TICK_WORD_K, WORD_KEEP], [300, 10]);
});

test("shared name word: CJK names (no spaces, 2-character words), identical names, cached folds", () => {
  // CJK writes no spaces and packs a word into 2 characters: kept at 2, a trailing 币/幣/コイン/코인 stripped like "coin"
  for (const [a, b] of [["狗狗币", "狗狗"], ["川普", "川普币"], ["币安", "币安人生"], ["도지", "도지코인"], ["ドージコイン", "ドージ"], ["比特币", "比特幣"]]) {
    assert.ok(sharesNameWord(a, b), `${a} ~ ${b}`); assert.ok(sharesNameWord(b, a), `${b} ~ ${a}`);
  }
  assert.ok(!sharesNameWord("狗狗币", "川普币"), "different CJK names stay apart");
  assert.deepEqual(nameWords("币"), [], "a lone 币 is not a word");
  // the same joined name passes even when it has no word of 3 letters (AI ~ A.I.); emoji-only names have no word: refused
  assert.ok(sharesNameWord("AI", "A.I.") && sharesNameWord("币安", "币安"));
  assert.ok(!sharesNameWord("🐸", "🐸"));
  // "Xcoin": too short to strip, kept whole (it does not reduce to "x" and match everything)
  assert.deepEqual(nameFold("Xcoin"), { w: ["xcoin"], j: "xcoin" });
  assert.ok(!sharesNameWord("Xcoin", "Xavier"));
  // folds passed instead of strings give the same answers
  const F = (x) => nameFold(x);
  assert.ok(sharesNameWord(F("GPU Coin"), F("GPUCoin")) && !sharesNameWord(F("Penguin Quantum Coin"), "Penisqueefcoin"));
});

test("pickMatch: a ticker of more than `tw` coins also needs a shared name word; at or under it, or tw 0, none", () => {
  const all = new Set(MATCHES), count = (k) => ({ btc: 900, pqc: 301, gpu: 300 })[k] ?? 1;
  const nm = (a, b) => () => [a, b];
  assert.deepEqual(pickMatch([["tt", "btc"]], { allowed: all, count, k: 30, tw: 300, names: nm("Bitcoin Talk Coin", "Big Titty Coin") }), { why: "word" });
  assert.deepEqual(pickMatch([["tt", "pqc"]], { allowed: all, count, k: 30, tw: 300, names: nm("Penguin Quantum Coin", "Penisqueefcoin") }), { why: "word" });
  assert.deepEqual(pickMatch([["tt", "btc"]], { allowed: all, count, k: 30, tw: 300, names: nm("Bitcoin Talk Coin", "BitcoinTalk") }), { match: "tt", key: "btc" });
  assert.deepEqual(pickMatch([["tt", "gpu"]], { allowed: all, count, k: 30, tw: 300, names: nm("GPU Coin", "Graphics") }), { match: "tt", key: "gpu" }, "300 coins: not over the bar");
  assert.deepEqual(pickMatch([["tt", "btc"]], { allowed: all, count, k: 30, tw: 0, names: nm("Bitcoin Talk Coin", "Big Titty Coin") }), { match: "tt", key: "btc" }, "0: off");
  assert.deepEqual(pickMatch([["tt", "btc"]], { allowed: all, count, k: 30, tw: 300 }), { why: "word" }, "no names: refused");
  assert.deepEqual(pickMatch([["tt", "btc"]], { allowed: all, count: () => null, k: 30, tw: 300, names: nm("a", "b") }), { why: "countPending" });
  assert.deepEqual(pickMatch([["tt", "btc"], ["nn", "bitcointalk"]], { allowed: all, count, k: 30, tw: 300, names: nm("Bitcoin Talk", "Big Titty") }), { match: "nn", key: "bitcointalk" }, "a name pairing still links");
  assert.deepEqual(pickMatch([["tt", "go"], ["tt", "btc"]], { allowed: all, count, k: 30, tw: 300, names: nm("Bitcoin Talk Coin", "Big Titty Coin") }), { why: "short" }, "the worst reason is kept");
});

test("live: a busy ticker with no shared name word is refused (refusedWhy.word, examples in health); with one it links", () => {
  const g = fake();
  for (let i = 0; i <= TICK_BUSY_K; i++) g.coin(`P${i}`, { name: i === 0 ? "Penisqueefcoin" : i === 1 ? "Penguin Quantum Coin" : `pqc ${i}`, symbol: "PQC", onchainAt: OLD });
  drain(g.w.sketchGen());
  g.launch("COPY", { name: "Penguin Quantum Coin", symbol: "PQC" }); g.step(3); g.trade("P0", 10); g.trade("P1", 10);
  assert.deepEqual(g.cands("COPY").map((x) => x.mint), ["P1"]);
  const s = g.w.snapshot();
  assert.deepEqual([s.refusedWhy.word, s.tickWordK, s.word.examples.map((e) => [e.older, e.key, e.copyName, e.olderName])], [1, 300, [["P0", "pqc", "Penguin Quantum Coin", "Penisqueefcoin"]]]);
  const h = fake();
  h.w.tw = 0;
  for (let i = 0; i <= TICK_BUSY_K; i++) h.coin(`P${i}`, { name: i === 0 ? "Penisqueefcoin" : `pqc ${i}`, symbol: "PQC", onchainAt: OLD });
  drain(h.w.sketchGen());
  h.launch("COPY", { name: "Penguin Quantum Coin", symbol: "PQC" }); h.step(3); h.trade("P0", 10);
  assert.deepEqual([h.cands("COPY").map((x) => x.mint), h.w.stats.refusedWhy.word], [["P0"], 0], "OG_WOKE_TICK_WORD=0: off");
});

test("near matches: digits for letters, a plural s, one more letter in the older coin; not one less, not other words", () => {
  assert.equal(skel("gig1"), "gigi"); assert.equal(skel("pepes"), "pepe"); assert.equal(skel("gas"), "gas");
  assert.deepEqual([nearKind("gigi", "gig1"), nearKind("pepe", "pepes"), nearKind("gigi", "gigii"), nearKind("gigii", "gigi"), nearKind("gigi", "gigi"), nearKind("gigi", "bear")], ["skel", "skel", "extra", null, null, null]);
  assert.ok(oneMore("gxigi", "gigi") && !oneMore("gigi", "gigi") && !oneMore("abcde", "abc"));
});

test("woke: a dormant older coin of the ticker, same pair, known 5 weeks (launch not seen), trading 6 s after the copy", () => {
  const f = fake({ listed: ["COPY"] });
  const old = f.coin("OLD", { name: "The SpaceX Bear", symbol: "GiGi", onchainAt: OLD, quote: SPCX });
  f.launch("COPY", { name: "GiGi", symbol: "GiGi", quote: SPCX });
  f.step(6); f.trade(old, 120, { price: 3.241e-6 });
  const [x] = f.cands("COPY");
  assert.deepEqual([x.mint, x.state, x.match, x.before, x.tradeMcap, x.knownBy, x.created, x.buys], [old, "woke", "tt", 0, 3241, OLD, false, 120]);
  assert.deepEqual([f.w.stats.candidates, f.w.stats.byMatch.tt, f.w.stats.byState.woke, f.wakes, f.fast], [1, 1, 1, 1, [false]], "shadow: a build at the nudge cadence (lag counts), never fast");
  assert.deepEqual(f.w.oldOf(x), { state: "woke", match: "tt", of: "COPY", knownSince: OLD });
  f.step(1); f.trade(old, 30); f.trade(old, 500, { isBuy: false });
  assert.equal(f.cands("COPY")[0].buys, 150, "buys since the launch add up, sells do not");
});

test("on: a candidate of a listed copy builds the list at once; of a copy not listed yet it waits for the build", () => {
  const f = fake({ mode: "on", listed: ["COPY"] });
  f.coin("OLD", { name: "x", symbol: "GiGi", onchainAt: OLD }); f.coin("OLD2", { name: "y", symbol: "Moon", onchainAt: OLD });
  f.launch("COPY", { name: "GiGi", symbol: "GiGi" }); f.launch("COPY2", { name: "Moon", symbol: "Moon" });
  f.step(2); f.trade("OLD", 10); f.trade("OLD2", 10);
  assert.deepEqual([f.wakes, f.w.stats.wakes, f.w.stats.candidates, f.fast], [1, 1, 2, [true]], "on: fast (no holder or spread wait)");
  f.step(1); f.trade("OLD", 5); f.trade("OLD2", 5);
  assert.deepEqual([f.wakes, f.w.stats.wakesAgain], [2, 1], "not placed yet: its next trade asks again (the page may not have been read)");
  f.w.placed(f.cands("COPY")[0]); f.trade("OLD", 5);
  assert.equal(f.wakes, 2, "placed: no more asks");
});

test("each clause: pair, age (seen launch, bound only, unknown), late, a trade under $1, the copy itself", () => {
  const f = fake();
  f.coin("PAIR", { name: "a", symbol: "GiGi", onchainAt: OLD, quote: WBTC });
  f.coin("YOUNG", { name: "b", symbol: "GiGi", created: NOW - 2 * 3600 });
  f.coin("BOUND", { name: "c", symbol: "GiGi", onchainAt: NOW - 3600 });
  f.coin("NONE", { name: "d", symbol: "GiGi" });
  f.coin("LATE", { name: "e", symbol: "GiGi", onchainAt: OLD });
  f.coin("PROBED", { name: "g", symbol: "GiGi", onchainAt: NOW - 600, createdBefore: NOW - 3 * D });
  f.coin("FIRST", { name: "h", symbol: "GiGi" }); f.first.set("FIRST", NOW - 2 * D);
  f.launch("COPY", { name: "GiGi", symbol: "GiGi" });
  f.step(5);
  for (const m of ["PAIR", "YOUNG", "BOUND", "NONE", "PROBED", "FIRST"]) f.trade(m, 5);
  f.trade("COPY", 50);
  f.w.trade({ mint: "LATE", time: f.nowS(), isBuy: true, valueUsd: 0.5, priceUsd: 1e-6 });
  f.step(WOKE_LATE_S); f.trade("LATE", 5);
  assert.deepEqual(f.cands("COPY").filter((x) => !x.ageCheck).map((x) => x.mint).sort(), ["FIRST", "PROBED"], "known since a day before by AGE_PROBE's bound or the first stored trade");
  assert.deepEqual(f.cands("COPY").filter((x) => x.ageCheck).map((x) => x.mint), ["BOUND"], "a bound inside the day: its first stored trade is read in the build");
  assert.deepEqual(f.w.forCard(["COPY"]).map((x) => x.mint).sort(), ["FIRST", "PROBED"]);
  const r = f.w.stats.refusedWhy;
  assert.deepEqual([r.pair, r.age, r.ageBound, r.ageUnknown, r.late, f.w.stats.candidates, f.w.stats.ageChecks], [1, 1, 1, 1, 1, 2, 1]);
  assert.equal(f.w.recent.has("LATE"), true, "the $1+ trade is remembered, the $0.50 one was not counted");
});

test("trading: an older coin with $500+ in the 24 h before is linked from the launch when it traded in the 30 min before, and later at any trade within the hour", () => {
  const f = fake();
  f.coin("BUSY", { name: "a", symbol: "GiGi", onchainAt: OLD }); f.coin("QUIET", { name: "b", symbol: "GiGi", onchainAt: OLD });
  f.coin("DAY", { name: "c", symbol: "GiGi", onchainAt: OLD });
  f.usd.set("DAY", 2_000); // traded earlier in the day, not in the last 30 min
  f.trade("BUSY", 900); f.step(60); f.trade("QUIET", 20);
  f.step(60); f.launch("COPY", { name: "GiGi", symbol: "GiGi" });
  assert.deepEqual(f.cands("COPY").map((x) => [x.mint, x.state, x.buys]), [["BUSY", "trading", 0]], "at the launch: the one over $500; the quiet one waits for a trade after it");
  f.step(WOKE_LATE_S + 60); f.trade("QUIET", 20); f.trade("DAY", 20);
  assert.deepEqual(f.cands("COPY").map((x) => [x.mint, x.state]), [["BUSY", "trading"], ["DAY", "trading"]], "the asleep one woke too late; the day one is trading, no 15-min limit");
  assert.equal(f.w.stats.refusedWhy.late, 1);
  const g = fake();
  g.coin("Q", { name: "q", symbol: "GiGi", onchainAt: OLD }); g.trade("Q", 20); g.step(60); g.launch("C", { name: "GiGi", symbol: "GiGi" }); g.step(30); g.trade("Q", 20);
  assert.deepEqual(g.cands("C").map((x) => [x.mint, x.state, x.before]), [["Q", "woke", 20]], "asleep by volume: woke at its first trade after the launch, from what it had at the launch");
});

test("the four pairings, each switchable; name matches guarded by length and how many coins carry the key", () => {
  const f = fake({ match: ["tt", "nn", "nt", "tn"] });
  f.coin("TT", { name: "zzz other", symbol: "BEARX", onchainAt: OLD }); f.coin("NN", { name: "Space Bear", symbol: "SB", onchainAt: OLD });
  f.coin("NT", { name: "qqq", symbol: "SPACEBEAR", onchainAt: OLD }); f.coin("TN", { name: "bearx", symbol: "QQ", onchainAt: OLD });
  f.launch("COPY", { name: "Space Bear", symbol: "BEARX" });
  f.step(3); for (const m of ["TT", "NN", "NT", "TN"]) f.trade(m, 10);
  assert.deepEqual(f.cands("COPY").map((x) => [x.mint, x.match]), [["TT", "tt"], ["NN", "nn"], ["NT", "nt"], ["TN", "tn"]]);
  assert.deepEqual(f.w.stats.byMatch, { tt: 1, nn: 1, nt: 1, tn: 1 });
  const g = fake({ match: ["tt"] });
  g.coin("NN", { name: "Space Bear", symbol: "SB", onchainAt: OLD }); g.launch("COPY", { name: "Space Bear", symbol: "BEARX" }); g.step(3); g.trade("NN", 10);
  assert.deepEqual([g.cands("COPY").length, g.w.stats.refusedWhy.match], [0, 1], "OG_WOKE_MATCH=tt: a name match is not linked");
  const h = fake({ common: 2 });
  for (let i = 0; i < 4; i++) h.coin(`DOG${i}`, { name: "Doge", symbol: `D${i}x`, onchainAt: OLD });
  drain(h.w.sketchGen());
  h.launch("COPY", { name: "Doge", symbol: "NEWD" }); h.step(3); h.trade("DOG0", 10);
  assert.deepEqual([h.cands("COPY").length, h.w.stats.refusedWhy.common, h.w.count("doge") >= 5], [0, 1, true], "5 coins named Doge: over K=2");
});

test("near matches are counted with examples, never linked", () => {
  const f = fake();
  f.coin("G1", { name: "Gig one", symbol: "GIG1", onchainAt: OLD }); f.coin("GS", { name: "zz", symbol: "GIGIS", onchainAt: OLD }); f.coin("FAR", { name: "x", symbol: "BEAR", onchainAt: OLD });
  f.launch("COPY", { name: "GiGi", symbol: "GiGi" });
  f.step(3); f.trade("G1", 10); f.trade("GS", 10); f.trade("FAR", 10); f.trade("G1", 10);
  assert.deepEqual([f.cands("COPY").length, f.w.stats.refusedWhy.near], [0, 2]);
  assert.deepEqual(f.w.snapshot().near.examples.map((e) => [e.older, e.kind]), [["G1", "skel"], ["GS", "skel"]]);
});

test("caps: at most CANDS_MAX candidates a copy; a card shows PER_CARD, the most bought since the launch first", () => {
  const f = fake();
  for (let i = 0; i < CANDS_MAX + 2; i++) f.coin(`O${i}`, { name: `n${i}`, symbol: "GiGi", onchainAt: OLD });
  f.launch("COPY", { name: "GiGi", symbol: "GiGi" }); f.launch("COPY2", { name: "Gigi", symbol: "XGIGI" });
  f.step(3);
  for (let i = 0; i < CANDS_MAX + 2; i++) f.trade(`O${i}`, 10 + i);
  assert.deepEqual([f.cands("COPY").length, f.cands("COPY2").length, f.w.stats.refusedWhy.cap], [CANDS_MAX, CANDS_MAX, 4], "COPY2's name is the ticker (nt)");
  const got = f.w.forCard(["COPY", "COPY2"]);
  assert.deepEqual(got.map((x) => x.mint), ["O7", "O6", "O5"]);
  assert.deepEqual([got.length, PER_CARD, f.w.stats.perCardMax, f.w.stats.refusedWhy.cap], [3, 3, CANDS_MAX, 4 + 5]);
  f.w.forCard(["COPY"]); assert.equal(f.w.stats.refusedWhy.cap, 9, "a capped coin is counted once");
  assert.deepEqual(f.w.forCard(["COPY", "O7"]).map((x) => x.mint), ["O6", "O5", "O4"], "a coin of the card itself is never its older row");
});

test("memory: copies leave after an hour, recent coins after 30 min; the hooks are timed", () => {
  const f = fake();
  f.coin("O", { name: "o", symbol: "GiGi", onchainAt: OLD });
  f.trade("O", 600);
  f.launch("COPY", { name: "GiGi", symbol: "GiGi" });
  f.step(RECENT_S + 1); f.launch("X", { name: "x", symbol: "XX" });
  assert.deepEqual([f.w.recent.has("O"), f.w.recentBy.has("gigi")], [false, false]);
  f.step(COPY_TTL_S); f.launch("Y", { name: "y", symbol: "YY" });
  assert.deepEqual([f.w.copies.has("COPY"), f.w.byKey.has("gigi"), f.w.copies.size], [false, false, 2]);
  const s = f.w.snapshot();
  assert.ok(s.hooks >= 4 && s.hookMaxMs >= 0 && s.sizes.sketchBytes === 2 * 2 * (1 << 19));
});

test("links log: one row per copy and older coin, the second-row placement added later; 30 days kept", () => {
  const db = new Db(":memory:"), f = { t: NOW * 1000 };
  const coins = new Map([["O", { createdAt: null }]]), mints = new Map([["O", { name: "o", symbol: "GiGi", onchainAt: OLD }]]);
  const w = new OgWoke({ model: { coins, mints, activity: { get: () => null } }, rows: { firstSeenKnown: () => null, capAt: () => 3000 }, db, now: () => f.t, log: quiet, timers: { setInterval: () => null, clearInterval() {} } });
  db.db.exec(LINKS_DDL);
  db.db.prepare("INSERT INTO og_woke_links (copy, older, at_ms, trade_ms, lag_ms, state, match, shown, mode) VALUES ('A', 'B', 1, 1, 0, 'woke', 'tt', 'all', 'shadow')").run();
  w.start();
  w.launched({ mint: "C", name: "GiGi", symbol: "GiGi", timestamp: NOW });
  drain(w.sketchGen());
  w.trade({ mint: "O", time: NOW + 4, isBuy: true, valueUsd: 50, priceUsd: 3e-6 });
  f.t += 2_000;
  const [x] = w.forCard(["C"]);
  w.placed(x, { second: false, mcapUsd: 3100 });
  f.t += 5_000; w.placed(x, { second: true, mcapUsd: 3500 }); w.placed(x, { second: true });
  w.stop();
  const rows = db.db.prepare("SELECT copy, older, lag_ms, mcap_usd, trade_mcap_usd, state, match, shown, shown_ms - at_ms AS d FROM og_woke_links").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ copy: "C", older: "O", lag_ms: 0, mcap_usd: 3100, trade_mcap_usd: 3000, state: "woke", match: "tt", shown: "second", d: 5000 }], "the 30-day-old row was trimmed; lag 0: the copy's card came with it");
  assert.deepEqual([w.stats.linked, w.stats.shown, w.stats.logged], [1, 1, 2]);
  db.close();
});

test("config: OG_WOKE is off by default; the pairings and the common guard", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-ogw-cfg-"));
  try {
    const c = (env) => loadConfig({ DATA_DIR: join(dir, "d"), ...env }, { here: dir }).newView.ogWoke;
    assert.deepEqual(c({}), { mode: "off", match: ["tt", "nn", "nt", "tn"], common: 100, tickCommon: 0, tickWord: 300 });
    assert.deepEqual(c({ OG_WOKE: "shadow", OG_WOKE_MATCH: "TT, nt", OG_WOKE_COMMON: "12", OG_WOKE_TICK_COMMON: "300" }), { mode: "shadow", match: ["tt", "nt"], common: 12, tickCommon: 300, tickWord: 300 });
    assert.equal(c({ OG_WOKE_TICK_WORD: "0" }).tickWord, 0, "OG_WOKE_TICK_WORD=0: off");
    assert.equal(c({ OG_WOKE_TICK_WORD: "50" }).tickWord, 50);
    assert.throws(() => c({ OG_WOKE: "yes" }), /OG_WOKE="yes" must be one of off, shadow, on/);
    assert.throws(() => c({ OG_WOKE_MATCH: "tt,xx" }), /OG_WOKE_MATCH entry "xx"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a re-read moves onchainAt to now: the age reads the first read (model.setMint firstOnchainAt), or the first stored trade in the build", async () => {
  const { Model } = await import("../lib/model.mjs");
  const db = new Db(":memory:"), model = new Model(db);
  model.setMint({ mint: "M", decimals: 6, name: "x", symbol: "GiGi", onchainAt: OLD });
  model.setMint({ mint: "M", name: "x", symbol: "GiGi", onchainAt: NOW - 60 });
  assert.deepEqual([model.mints.get("M").onchainAt, model.mints.get("M").firstOnchainAt], [NOW - 60, OLD]);
  model.setMint({ mint: "M", onchainAt: 0 }); model.setMint({ mint: "M", onchainAt: NOW });
  assert.equal(model.mints.get("M").firstOnchainAt, OLD, "a read without metadata (0) and later reads never move it");
  model.setMint({ mint: "M", onchainAt: OLD - D });
  assert.equal("firstOnchainAt" in model.mints.get("M"), false, "an earlier read is the bound itself");
  db.close();
  const f = fake();
  f.coin("RE", { name: "re", symbol: "GiGi", onchainAt: NOW - 60 }); f.first.set("RE", OLD);
  f.launch("COPY", { name: "GiGi", symbol: "GiGi" }); f.step(3); f.trade("RE", 10);
  assert.deepEqual(f.w.forCard(["COPY"]).map((x) => [x.mint, x.knownBy]), [["RE", OLD]], "re-read a minute ago, first stored trade 5 weeks ago");
});

test("while the count is built (after a start) a name match is not refused for good; a busy ticker links only a coin that woke", () => {
  const f = fake();
  f.coin("NN", { name: "Space Bear", symbol: "SB", onchainAt: OLD });
  f.w.sketchReady = false;
  f.launch("COPY", { name: "Space Bear", symbol: "BEARX" }); f.step(3); f.trade("NN", 10);
  assert.deepEqual([f.cands("COPY").length, f.w.stats.refusedWhy.countPending, f.w.copies.get("COPY").seen?.has("NN") ?? false], [0, 1, false]);
  f.w.sketchReady = true; f.step(1); f.trade("NN", 10);
  assert.deepEqual(f.cands("COPY").map((x) => x.mint), ["NN"], "the next trade, once counted");
  const g = fake();
  for (let i = 0; i <= TICK_BUSY_K; i++) g.coin(`B${i}`, { name: `Bitcoin ${i}`, symbol: "BTC", onchainAt: OLD });
  drain(g.w.sketchGen());
  g.usd.set("B0", 2_000); g.usd.set("B1", 0);
  g.launch("COPY", { name: "Bitcoin", symbol: "BTC" }); g.step(3); g.trade("B0", 10); g.trade("B1", 10);
  assert.deepEqual([g.cands("COPY").map((x) => [x.mint, x.state]), g.w.stats.refusedWhy.busyTrading], [[["B1", "woke"]], 1], "301 coins of BTC: the trading one is refused, the dormant one that woke is linked");
});

test("a restart: the launches of the last hour are copies again, the coins traded in the last 30 min trading now (the sketch pass)", () => {
  const f = fake({ listed: ["COPY"] });
  f.coin("COPY", { name: "GiGi", symbol: "GiGi", created: f.nowS() - 600 });
  f.coin("GONE", { name: "Gone", symbol: "GONE", created: f.nowS() - 2 * 3600 });
  f.coin("BUSY", { name: "busy", symbol: "GiGi", onchainAt: OLD }); f.usd.set("BUSY", 900); f.last.set("BUSY", f.nowS() - 60);
  f.coin("OLD", { name: "old", symbol: "GiGi", onchainAt: OLD });
  const w = new OgWoke({ model: f.w.model, rows: f.w.rows, newCoins: f.nc, now: f.now, log: quiet });
  drain(w.sketchGen());
  assert.deepEqual([w.copies.has("COPY"), w.copies.has("GONE"), w.copies.get("COPY").T, w.recent.has("BUSY"), w.snapshot().seeded], [true, false, f.nowS() - 600, true, { copies: 1, recent: 1 }]);
  f.w = w; f.trade("OLD", 30);
  assert.deepEqual(f.cands("COPY").map((x) => [x.mint, x.state]), [["OLD", "woke"]], "an older coin waking after the restart is matched");
});

test("memory: refused coins are remembered up to a total over all copies", () => {
  const f = fake();
  f.coin("P", { name: "p", symbol: "GiGi", onchainAt: OLD, quote: WBTC });
  f.launch("C1", { name: "GiGi", symbol: "GiGi" }); f.launch("C2", { name: "GiGi", symbol: "GiGi" });
  f.w.seenTotal = 200_000 - 1;
  f.step(3); f.trade("P", 5);
  assert.deepEqual([f.w.seenTotal, f.w.stats.refusedWhy.pair], [200_000, 2], "the second refusal is counted, not remembered");
  assert.equal(f.w.snapshot().sizes.seenTotal, 200_000);
});

// ---------------------------------------------------------------- the GiGi case through the New list (lib/new-coins.mjs, lib/group-rows.mjs)
/** The copy "GiGi" launched 8 s ago with buyers; the older "The SpaceX Bear" ($GiGi), its launch not seen, known since Nov 10, no volume. */
function gigi(mode) {
  const w = world();
  w.model.newCoins = w.nc;
  w.copy = w.put(1, "GiGi", { age: 8, cap: 7000, v: 3000, t3: 10, b: 30, symbol: "GiGi" });
  w.old = w.coin(2, "The SpaceX Bear", { dated: false, symbol: "GiGi", cap: 3241 });
  w.model.mints.set(w.old, { ...w.model.mints.get(w.old), onchainAt: OLD }); // its first read: Nov 10
  if (mode) {
    w.woke = new OgWoke({ model: w.model, newCoins: w.nc, mode, now: w.clock.now, log: quiet });
    drain(w.woke.sketchGen());
    w.g.woke = w.nc.woke = w.woke;
    w.woke.launched({ mint: w.copy, name: "GiGi", symbol: "GiGi", quoteMint: null, timestamp: w.nowS() - 8 });
  }
  return w;
}

test("GiGi on: the older coin is the copy's second row from the build after its first trade, at its $3.2K, \"woke\"", async () => {
  const w = gigi("on");
  const first = await w.card("GiGi", 1);
  assert.equal(first.group.second, null);
  w.nc.hub = { emit: () => {} }; w.nc.askedAt = w.clock.now(); // the page reads the list
  w.trade(w.old, 120, { ago: 0, cap: 3241 });
  assert.deepEqual([w.woke.stats.wakes, w.nc.fastNext], [1, true], "a build is asked for at once, without the holder and spread waits");
  const { group: g } = await w.card("GiGi", 5); // the next snapshot (the forced build asks for a fresh one: NUDGE_SETTLE_MS)
  assert.deepEqual([g.second.mint, g.second.tag, g.second.old, g.second.mcapUsd, g.second.createdAt, g.second.trading, g.oldN], [w.old, "old", { state: "woke", match: "tt", of: w.copy, knownSince: OLD }, 3241, null, false, 1]);
  await w.nc.serve({ stale: true }); // the page reads the list the build placed it in
  const s = w.g.snapshot().woke;
  assert.deepEqual([s.candidates, s.linked, s.shown, s.lagMsP50, s.lagMsMax, s.lagServedN], [1, 1, 1, 5000, 5000, 1]);
  assert.ok(s.lagFastMsP50 <= s.lagMsP50);
  const b = await w.g.open(first.key);
  assert.deepEqual([b.old.map((r) => [r.mint, r.tag, r.old.state]), b.rows.some((r) => r.mint === w.old)], [[[w.old, "old", "woke"]], false]);
  await w.close();
});

test("GiGi shadow: counted and placed, /api/new unchanged; off: nothing of it", async () => {
  const strip = (b) => JSON.stringify(b);
  const a = gigi(null), s = gigi("shadow");
  for (const w of [a, s]) { await w.card("GiGi", 1); w.trade(w.old, 120, { ago: 0, cap: 3241 }); }
  const [ba, bs] = [await a.body(5), await s.body(5)];
  assert.equal(strip(bs), strip(ba), "shadow: the body is the one without the switch");
  assert.equal(ba.cards[0].group.second, null);
  const k = s.g.snapshot().woke;
  assert.deepEqual([k.candidates, k.linked, k.shown, k.wakes, "woke" in a.g.snapshot()], [1, 1, 1, 0, false]);
  const [oa, os] = [await a.g.open(ba.cards[0].key), await s.g.open(bs.cards[0].key)];
  assert.equal(strip(os), strip(oa), "shadow: \"Show all\" unchanged");
  await a.close(); await s.close();
});

test("GiGi on: one buy under $25 by one wallet (a sniper, a volume bot) lists the older coin under \"Show all\" only", async () => {
  const w = gigi("on");
  await w.card("GiGi", 1);
  w.trade(w.old, 2, { ago: 0, cap: 3241 });
  const { group: g } = await w.card("GiGi", 5);
  assert.deepEqual([g.second, g.oldN, w.woke.stats.shown, w.woke.stats.linked], [null, 1, 0, 1]);
  w.trade(w.old, 3, { ago: 0, cap: 3300 }); // a second wallet
  const { group: g2 } = await w.card("GiGi", 5);
  assert.deepEqual([g2.second?.mint, g2.second?.tag], [w.old, "old"]);
  await w.close();
});

test("GiGi on: a coin of the name trading with $5K keeps the second row; the older coin goes under \"Show all\"", async () => {
  const w = gigi("on");
  const named = w.put(3, "GiGi", { age: 3 * D, cap: 30_000, v: 20_000, t3: 10, b: 80, symbol: "GG" });
  const first = await w.card("GiGi", 1);
  w.trade(w.old, 120, { ago: 0, cap: 3241 });
  const { group: g } = await w.card("GiGi", 31);
  assert.deepEqual([g.second.mint, g.second.tag !== "old", g.oldN], [named, true, 1]);
  const b = await w.g.open(first.key);
  assert.deepEqual(b.old.map((r) => r.mint), [w.old]);
  assert.equal(w.woke.stats.shown, 0);
  await w.close();
});

test("rule D's age (on): a same-ticker candidate known a day before the card leaves the tick pool; shadow counts it", async () => {
  for (const mode of ["shadow", "on"]) {
    const w = world({ ticks: true });
    const lead = w.put(1, "Skydive", { age: 10 * M, cap: 6000, v: 9000, t3: 10, b: 90, symbol: "SKY" });
    for (let i = 0; i < 5; i++) w.coin(100 + i, `Sky old ${i}`, { age: 5 * D, symbol: "SKY" });
    const o = w.put(2, "Undated Sky", { dated: false, cap: 9000, v: 9000, t3: 10, b: 60, symbol: "SKY", extra: { launcher: "L2", creator: "L2" } });
    w.model.setMint({ ...w.model.mints.get(o), onchainAt: NOW - 10 * D });
    w.model.coinRows.firstSeenOf(o); // its first stored trade, read once (as the page's rows do): D dates it by that
    w.woke = w.g.woke = new OgWoke({ model: w.model, newCoins: w.nc, mode, now: w.clock.now, log: quiet });
    await w.card("Skydive", 1);
    const { group: g } = await w.card("Skydive", 31);
    assert.equal(w.woke.stats.tickLinksChanged, 1, mode);
    if (mode === "shadow") assert.deepEqual([g.second?.mint, g.second?.reasons], [o, ["rare", "hour"]], "shadow: rule D still links it (age read from its first trade)");
    else assert.equal(g.second, null, "on: its real age refuses it");
    void lead; await w.close();
  }
});

test("constants the page and the replay rely on", () => {
  assert.deepEqual([ASLEEP_USD, WOKE_LATE_S, PER_CARD, DAY_S, SECOND_USD, TICK_BUSY_K, mintN(1) !== mintN(2)], [500, 900, 3, 86_400, 25, 300, true]);
});
