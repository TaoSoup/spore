#!/usr/bin/env node
// Quorum probe: a measurement tool the owner runs by hand. Question: in the narrative tagger (lib/narrtags.mjs, with
// NARRATIVE_BATCH=on), does AGREEMENT between two INDEPENDENT cheap reads predict that the careful read agrees? If it
// does, a "quorum" design (two cheap reads, a careful read only where they disagree) is worth building.
//
//   node scripts/quorum-probe.mjs --db <path to spore.sqlite> --key-file <path> --out <dir>
//        [--sample 150] [--since-hours 24] [--max-usd 1.00] [--seed 1] [--min-buyers 5] [--tagged-share 0.5]
//        [--img-dir <the image cache directory>] [--image-px 256] [--b-angle both|isolated|no-post]
//        [--quick-model claude-haiku-5-5] [--careful-model claude-sonnet-5-5]
//        [--careful-in-usd-per-m N --careful-out-usd-per-m N (a model lib/narrtags.mjs PRICES does not list)] [--companions 5] [--per-min 20]
//        [--until <unix seconds>] [--live] [--continue] [--topics] [--refs] [--quorum-fast [--fast-size 8]] [--dry-run]
//
// It reads the server's sqlite file READ-ONLY (never written), picks recent coins the tagger read (coin_tags), active
// (--min-buyers distinct $1+ buyers), half tagged to a narrative and half "none" (--tagged-share), reproducibly
// (--seed), and reads each coin three (or four) times through the server's own tagging path (lib/narrtags.mjs
// TagEngine: buildRequest, readReply, the empty-coin guard, checkCoinLine, the title merge by titleKey), every read
// offered the same narratives, frozen for the run: the NARR_ACTIVE that existed at the window's START, most recently
// tagged before it first (Db.narrRecent's order as of then). Not the list at the end: a narrative a sampled coin
// founded inside the window carries a title written from that very coin, and would hand every read the answer.
//   A  the production quick read: --quick-model, the batch prompt (SYSTEM_TEXT_BATCH), coins batched by card (a shared
//      linked post, else a name word 2+ page coins of 2+ deployers launched close together share; the burst's <group>
//      counts from ALL launches of the word, as burst-links counts), up to 16 a request, with up to --companions
//      page card-mates that are read but not scored.
//   B  a second cheap read: the same model, the plain first-read prompt (SYSTEM_TEXT: no <group>, no <page_stories>,
//      no "arrived together"), and a different batch make-up: no two coins of one card in one request, the round's
//      other coins dealt round-robin. A prompt-and-batch perturbation, not an independent judge: errors that come from
//      the evidence or the model itself are shared (the report counts them as "A and B agree, C does not").
//      --b-angle both (default) reads B twice: B with the coin's whole own text and B2 without the linked post (other
//      evidence; less fair on post coins), each in its own batch make-up, so the trade-off is measured, not chosen.
//      isolated or no-post read only that one as B.
//   C  the careful read: --careful-model, the careful prompt with pictures (SYSTEM_TEXT_PICTURES, as NARRATIVE_IMAGES=on),
//      each coin's thumbnail from --img-dir when it is there (a refused picture: the coins again without it, as
//      production), up to 5 coins of a card and 8 a request. A reference, not the truth.
// The sample is half stored-tagged, half stored-none; the headline rates and the escalation economics are also given
// reweighted to the active pool's own tagged share ("pool-weighted"), as production would see them.
// Named things (STORY_LINKS) are left out of all three reads: they do not decide a coin's narrative and cost tokens.
// --live (NARRATIVE_LIVE, docs/STORY-CONTINUE-SPEC.md stage 1): the offered list is ordered by the later of last filed and
// last listed on Discover (live_at, only when it was before the window start). --continue (NARRATIVE_CONTINUE, stage 2):
// every read runs with story recall on (lib/narr-recall.mjs), over an index of the narratives that existed at the window
// start only (made by then; about and kind only when set by then), so a story the sampled coins made inside the window
// is never recalled; A and C also read the narrative kind (production asks the quick and careful reads for it, not B).
// Each read keeps its own index (its own store: ids made in one read mean nothing in another). Without both, every
// request and the report are byte for byte those of the probe before them.
// --quorum-fast (NARRATIVE_QUORUM_FAST, docs/TAG-SPEED-SPEC.md; programmatic `quorumFast: true`): B (and B2) are dealt as
// production deals them in fast mode, where a second-read request takes the coins waiting at that moment, which are the
// coins of the first-read request just answered: per A request, its scored coins dealt (dealB) into requests of at most
// --fast-size coins and fewer than the A request's coins, still no two of one card. The default, 8, is production's:
// the lane picks the moment a first read is answered (lib/quorum.mjs pickB with NARRATIVE_BATCH_SIZE 16 takes at most
// half a request, ceil(16 / 2), of one first-read request, and never all of its coins), so a full A request of 16 goes
// as two B requests of 8. The report says so beside the agreement rates (A~B and the
// final match with C), to compare with the filled requests of the default. Without it, every request and the report are
// those of the probe before it.
//
// Outcomes are compared by the code's own sameness: the same listed narrative id, or new titles with the same
// titleKey (a new title that equals a listed one is merged into it by the engine, as on the server), or none = none.
//
// --max-usd is a hard stop for the whole run (all three reads together): a request goes out only when its worst case
// (all input written to the cache, all of max_tokens) still fits; afterwards it is corrected to the usage reported.
// Coins are read in rounds (A, B and C of the same coins), so a stop leaves complete triples. --dry-run sends
// nothing: it builds every request and reports their estimated cost. The key is read by the client from --key-file
// and never printed; a failed request is named by its class only. Output: <out>/quorum.json and <out>/quorum.md.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, readFileSync, accessSync, constants as FS } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { TagEngine, MemoryTagStore, anthropicClientFactory, estimateInputTokens, costOf, priceOf, titleKey, userText, NARR_ACTIVE, PAGE_STORIES_MAX, CAREFUL_BATCH, CAREFUL_FILL, PAGE_MIN_BUYERS, GAVE_UP, descText } from "../lib/narrtags.mjs";
import { postOf } from "../lib/narrative.mjs";
import { SOL_MINT } from "../lib/jupiter.mjs";
import { readThumb } from "../lib/thumbs.mjs";
import { burstStems, stemOk } from "../lib/burst-links.mjs";
import { NarrRecall } from "../lib/narr-recall.mjs";
import { EntityStore, MemoryEntityDb } from "../lib/entities.mjs";
// What "the same answer" is, the B make-up and the seeded shuffle live in lib/quorum.mjs: the tagger's quorum
// (NARRATIVE_QUORUM) uses the same functions, so the probe measures exactly what production compares.
import { rng, shuffle, sameOutcome, dealB, QUICK_SIZE } from "../lib/quorum.mjs";
export { rng, shuffle, sameOutcome, dealB, QUICK_SIZE };

/** Coins whose launches lie this close together may share a burst card (lib/burst-links.mjs windowS is 600 s; a card lives longer). */
export const BURST_SPAN_S = 1_800;
/** --fast-size's default: production's fast lane takes at most half a full request of one first-read request (pickB). */
export const FAST_SIZE = Math.ceil(QUICK_SIZE / 2);
const DEFAULTS = { sample: 150, sinceHours: 24, maxUsd: 1, seed: 1, minBuyers: PAGE_MIN_BUYERS, taggedShare: 0.5, imagePx: 256, bAngle: "both", quickModel: "claude-haiku-5-5", carefulModel: "claude-sonnet-5-5", carefulInUsdPerM: null, carefulOutUsdPerM: null, companions: 5, perMin: 20, round: 48, live: false, cont: false, topics: false, refs: false, quorumFast: false, fastSize: FAST_SIZE, dryRun: false };
const FLAGS = { "--db": "db", "--key-file": "keyFile", "--out": "out", "--sample": "sample", "--since-hours": "sinceHours", "--max-usd": "maxUsd", "--seed": "seed", "--min-buyers": "minBuyers", "--tagged-share": "taggedShare", "--img-dir": "imgDir", "--image-px": "imagePx", "--b-angle": "bAngle", "--quick-model": "quickModel", "--careful-model": "carefulModel", "--careful-in-usd-per-m": "carefulInUsdPerM", "--careful-out-usd-per-m": "carefulOutUsdPerM", "--companions": "companions", "--per-min": "perMin", "--round": "round", "--until": "until", "--fast-size": "fastSize" };
const NUMERIC = new Set(["sample", "sinceHours", "maxUsd", "seed", "minBuyers", "taggedShare", "imagePx", "carefulInUsdPerM", "carefulOutUsdPerM", "companions", "perMin", "round", "until", "fastSize"]);

/** The options of a command line; throws with a readable message for a bad one (never echoing a value). */
export function parseArgs(argv) {
  const o = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i], v = null;
    if (a === "--dry-run") { o.dryRun = true; continue; }
    if (a === "--live") { o.live = true; continue; }
    if (a === "--continue") { o.cont = true; continue; }
    if (a === "--topics") { o.topics = true; continue; }
    if (a === "--refs") { o.refs = true; continue; }
    if (a === "--quorum-fast") { o.quorumFast = true; continue; }
    const eq = a.indexOf("=");
    if (eq > 0) { v = a.slice(eq + 1); a = a.slice(0, eq); }
    if (!Object.hasOwn(FLAGS, a)) throw new Error(`unknown option ${String(a).slice(0, 40)}`);
    if (v == null) v = argv[++i];
    if (v == null || v === "") throw new Error(`${a} needs a value`);
    const k = FLAGS[a];
    if (NUMERIC.has(k)) { const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`${a} must be a number >= 0`); o[k] = n; }
    else o[k] = v;
  }
  if (!o.db) throw new Error("--db <path to the server's sqlite file> is required");
  if (!o.out) throw new Error("--out <dir> is required");
  if (!o.dryRun && !o.keyFile) throw new Error("--key-file <path> is required (or --dry-run)");
  if (!(o.sinceHours > 0)) throw new Error("--since-hours must be above 0");
  if (!(o.sample >= 1)) throw new Error("--sample must be 1 or more");
  if (!(o.taggedShare >= 0 && o.taggedShare <= 1)) throw new Error("--tagged-share must be between 0 and 1");
  if (!["both", "isolated", "no-post"].includes(o.bAngle)) throw new Error("--b-angle must be both, isolated or no-post");
  if (![128, 256].includes(o.imagePx)) throw new Error("--image-px must be 128 or 256");
  if (o.until != null && !(Number.isInteger(o.until) && o.until > 0 && o.until < 1e11)) throw new Error("--until must be a time in unix seconds");
  o.sample = Math.floor(o.sample); o.seed = Math.floor(o.seed); o.minBuyers = Math.max(1, Math.floor(o.minBuyers)); o.companions = Math.floor(o.companions); o.round = Math.max(QUICK_SIZE, Math.floor(o.round)); o.perMin = Math.max(1, o.perMin);
  if (!(o.fastSize >= 1)) throw new Error("--fast-size must be 1 or more");
  o.fastSize = Math.min(QUICK_SIZE, Math.floor(o.fastSize));
  return o;
}

// ---------------------------------------------------------------- pure parts (tested on their own)

/**
 * The sample: from `pool` (`[{ mint, tagged }]`, any order) `n` coins, round(n * share) tagged ones and the rest
 * "none", each stratum shuffled with `seed` after sorting by mint (so the order of the rows does not matter); a short
 * stratum is filled from the other.
 */
export function pickSample(pool, n, { share = 0.5, seed = 1 } = {}) {
  const rand = rng(seed), by = (t) => shuffle(pool.filter((c) => !!c.tagged === t).sort((x, y) => (x.mint < y.mint ? -1 : x.mint > y.mint ? 1 : 0)), rand);
  const tagged = by(true), none = by(false);
  let wantT = Math.min(tagged.length, Math.round(n * share)), wantN = Math.min(none.length, n - wantT);
  wantT = Math.min(tagged.length, n - wantN);
  return [...tagged.slice(0, wantT), ...none.slice(0, wantN)];
}

/**
 * A read's outcome for one coin, from its engine's store: `{ kind: "existing", id }` for a listed narrative (`seedIds`),
 * `{ kind: "new", key }` for a title made in this read (its titleKey: the engine already merged a title equal to a
 * listed one into it), `{ kind: "none" }`, or null when the read gave no usable answer for the coin.
 */
export function outcomeOf(store, mint, seedIds) {
  const t = store.tagGet(mint);
  if (!t) return null;
  if (t.narrativeId == null) return { kind: "none" };
  // a narrative that existed before the read (offered, or recalled with --continue) is "existing"
  if (seedIds.has(t.narrativeId) || store.baseIds?.has(t.narrativeId)) return { kind: "existing", id: t.narrativeId };
  const n = store.narr.get(t.narrativeId);
  return { kind: "new", key: n?.key ?? titleKey(n?.title ?? ""), title: n?.title ?? "" };
}

const rate = (k, n) => (n ? k / n : null);
/** A 95 % Wilson interval for k of n: [lo, hi], or null without coins. */
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}
/**
 * The agreement numbers of `rows` (`[{ A, B, C }]` outcomes; only rows with all three answered count): A~C, A~B,
 * P(A~C | A~B) and P(A~C | A!~B) with intervals, how often A and B agree on an answer C does not give, and the
 * escalation economics (only A!~B coins go to C: the share escalated, the share of A!~C coins that catches, and how
 * often the final answer would then match C).
 */
export function agreement(rows, weightOf = null) {
  const r = rows.filter((x) => x.A && x.B && x.C), n = r.length;
  // weighted (weightOf: a row's weight): the counts are sums of weights, the rates their ratios; no intervals then
  const W = weightOf ? (l) => l.reduce((s, x) => s + (Number(weightOf(x)) || 0), 0) : (l) => l.length;
  const ab = r.filter((x) => sameOutcome(x.A, x.B)), notAb = r.filter((x) => !sameOutcome(x.A, x.B));
  const acIn = (l) => W(l.filter((x) => sameOutcome(x.A, x.C)));
  const tot = W(r), abN = W(ab), notAbN = W(notAb);
  const ac = acIn(r), acGivenAb = acIn(ab), acGivenNotAb = acIn(notAb), bc = W(r.filter((x) => sameOutcome(x.B, x.C)));
  const missAc = tot - ac, caught = W(notAb.filter((x) => !sameOutcome(x.A, x.C))), bothWrong = abN - acGivenAb;
  const ci = (k, m) => (weightOf ? null : wilson(k, m));
  return {
    coins: n, weighted: !!weightOf,
    aC: { agree: ac, rate: rate(ac, tot) }, bC: { agree: bc, rate: rate(bc, tot) }, aB: { agree: abN, rate: rate(abN, tot) },
    pAcGivenAb: { k: acGivenAb, n: abN, rate: rate(acGivenAb, abN), ci95: ci(acGivenAb, abN) },
    pAcGivenNotAb: { k: acGivenNotAb, n: notAbN, rate: rate(acGivenNotAb, notAbN), ci95: ci(acGivenNotAb, notAbN) },
    lift: abN && notAbN ? rate(acGivenAb, abN) - rate(acGivenNotAb, notAbN) : null,
    // A and B give the same answer and C another: the quorum would keep a wrong (by C) answer without asking C
    bothWrongSame: { coins: bothWrong, shareOfCoins: rate(bothWrong, tot), shareOfAgreements: rate(bothWrong, abN) },
    escalation: { escalated: notAbN, share: rate(notAbN, tot), aCDisagreements: missAc, caught, catchRate: rate(caught, missAc), finalMatchesC: rate(tot - bothWrong, tot) },
  };
}

/**
 * Row weights that turn the sample's stratum mix into the pool's (`poolShare`: `{ tagged, none }`, shares of the active
 * pool): a row of stratum s weighs poolShare[s] / (its share of the rows with all three reads). Null when a stratum the
 * pool has is missing from those rows (the weighting cannot stand in for it).
 */
export function poolWeights(rows, poolShare) {
  if (!poolShare) return null;
  const full = rows.filter((x) => x.A && x.B && x.C), cnt = {};
  for (const x of full) cnt[x.stratum] = (cnt[x.stratum] ?? 0) + 1;
  for (const [s, p] of Object.entries(poolShare)) if (p > 0 && !cnt[s]) return null;
  return (x) => (cnt[x.stratum] ? (poolShare[x.stratum] ?? 0) / (cnt[x.stratum] / full.length) : 0);
}

/**
 * The report body of a run's rows (`[{ stratum, storedIn, hadPost, hadPic, A, B, C, stored }]`): agreement overall
 * (the sample's mix, and reweighted to `poolShare` when given), by stratum (the stored production answer: tagged or
 * none), by whether the stored narrative was among those offered (`storedIn`: offered, notOffered, none), by had-post,
 * by whether C read a picture; the kind confusion of A against C; and how often A gave the stored production answer
 * (the probe's fidelity), counted only where A could give it (stored none, or a stored narrative that was offered).
 */
export function summarize(rows, { poolShare = null } = {}) {
  const split = (f) => { const m = {}; for (const x of rows) { const k = f(x); (m[k] ??= []).push(x); } return Object.fromEntries(Object.entries(m).map(([k, l]) => [k, agreement(l)])); };
  const full = rows.filter((x) => x.A && x.B && x.C);
  const kind = (o) => (o.kind === "none" ? "none" : "tag");
  const confusion = { tagTag: 0, tagNone: 0, noneTag: 0, noneNone: 0 };
  for (const x of full) confusion[`${kind(x.A)}${kind(x.C) === "tag" ? "Tag" : "None"}`]++;
  const withStored = rows.filter((x) => x.A && x.stored), fair = withStored.filter((x) => x.storedIn !== "notOffered");
  const fid = fair.filter((x) => sameOutcome(x.A, x.stored)).length;
  const w = poolWeights(rows, poolShare);
  return {
    overall: agreement(rows), overallPool: w ? agreement(rows, w) : null, poolShare,
    byStratum: split((x) => x.stratum), byStoredIn: split((x) => x.storedIn ?? "unknown"), byHadPost: split((x) => (x.hadPost ? "post" : "noPost")), byCPicture: split((x) => (x.hadPic ? "picture" : "noPicture")),
    aVsCKinds: confusion,
    answered: { A: rows.filter((x) => x.A).length, B: rows.filter((x) => x.B).length, C: rows.filter((x) => x.C).length, all: full.length, of: rows.length },
    fidelity: { aMatchesStored: fid, of: fair.length, rate: rate(fid, fair.length), leftOutNotOffered: withStored.length - fair.length },
  };
}

/**
 * Cards of the sampled coins, as the page makes them from its coins (`pool`: the active coins): a linked post 2+ page
 * coins share, else a name stem 2+ page coins of 2+ deployers launched within BURST_SPAN_S share (the most such coins;
 * the card's mates are those page coins). A stem card's <group> counts (coins, deployers, minutes) come from every
 * launch of the stem within BURST_SPAN_S (`launches`: `[{ mint, createdAt, creator, stems }]`, low-buyer coins too),
 * as lib/burst-links.mjs counts launches, not page coins.
 */
export function cardsOf(sample, pool, launches = pool) {
  const byPost = new Map(), byStem = new Map(), allByStem = new Map();
  const add = (m, k, c) => { let a = m.get(k); if (!a) m.set(k, a = []); a.push(c); };
  for (const c of pool) { if (c.postId) add(byPost, c.postId, c); for (const s of c.stems) add(byStem, s, c); }
  const seen = new Set();
  for (const c of [...launches, ...pool]) { if (seen.has(c.mint)) continue; seen.add(c.mint); for (const s of c.stems ?? []) add(allByStem, s, c); }
  const near = (l, c) => (l ?? []).filter((x) => Math.abs(x.createdAt - c.createdAt) <= BURST_SPAN_S);
  const out = new Map();
  for (const c of sample) {
    if (c.postId && (byPost.get(c.postId)?.length ?? 0) >= 2) { out.set(c.mint, { key: `p:${c.postId}`, burst: null, mates: byPost.get(c.postId) }); continue; }
    let best = null;
    for (const s of c.stems) {
      const mates = near(byStem.get(s), c);
      if (mates.length < 2 || new Set(mates.map((x) => x.creator)).size < 2) continue;
      if (!best || mates.length > best.mates.length || (mates.length === best.mates.length && s < best.stem)) best = { stem: s, mates };
    }
    if (best) {
      const all = near(allByStem.get(best.stem), c), times = all.map((x) => x.createdAt);
      out.set(c.mint, { key: `b:${best.stem}`, burst: { word: best.stem, coins: all.length, deployers: new Set(all.map((x) => x.creator)).size, minutes: Math.max(1, Math.ceil((Math.max(...times) - Math.min(...times)) / 60)) }, mates: best.mates });
    }
  }
  return out;
}

/** Pairs of coins that share a request in `x` (`[{ coins }]`, only coins `ok` counts) and also share one in `y`: `{ shared, of }`. */
export function sharedPairs(x, y, ok = () => true) {
  const at = new Map();
  y.forEach((r, i) => { for (const c of r.coins) at.set(c.mint, i); });
  let shared = 0, of = 0;
  for (const r of x) {
    const cs = r.coins.filter(ok);
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) { of++; if (at.has(cs[i].mint) && at.get(cs[i].mint) === at.get(cs[j].mint)) shared++; }
  }
  return { shared, of };
}

/**
 * The rounds of a run: units (a card's sampled coins together; a coin of no card alone), bursts first, then larger
 * cards, then by first launch, cut into rounds of about `round` sampled coins. Per round:
 *  - A: requests of up to QUICK_SIZE coins, whole cards first (with up to `companions` card-mates that are not sampled),
 *    then coins of no card; `ctx.hint` the burst counts of the request's first coin's card, as production sends.
 *  - B: dealB of the round's scored coins in A's order (no two of a card together); B2 the same from a shuffled order.
 *    `fast` (a size, --quorum-fast): per A request, its scored coins dealt into requests of at most `fast` coins and
 *    fewer than the A request's coins (pickB's rule) instead (the coins waiting when production's fast lane sends), B2
 *    from a shuffled order of them.
 *  - C: a card's coins CAREFUL_BATCH at a time, packed into requests of up to CAREFUL_FILL.
 *  - pairs: how many pairs of A request-mates (scored) and of card-mates also share a B (B2) request.
 */
export function planRounds(sample, cards, { round = 48, companions = 5, seed = 1, fast = null } = {}) {
  const rand = rng(seed + 7919), rand2 = rng(seed + 104_729), inSample = new Set(sample.map((c) => c.mint));
  const units = new Map();
  for (const c of sample) { const k = cards.get(c.mint)?.key ?? `c:${c.mint}`; let u = units.get(k); if (!u) units.set(k, u = { key: k, card: cards.get(c.mint) ?? null, coins: [] }); u.coins.push(c); }
  const order = [...units.values()].sort((x, y) => (y.key.startsWith("b:") ? 1 : 0) - (x.key.startsWith("b:") ? 1 : 0) || y.coins.length - x.coins.length || Math.min(...x.coins.map((c) => c.createdAt)) - Math.min(...y.coins.map((c) => c.createdAt)) || (x.key < y.key ? -1 : 1));
  const rounds = [];
  let cur = [];
  for (const u of order) { if (cur.length && cur.reduce((s, v) => s + v.coins.length, 0) + u.coins.length > round) { rounds.push(cur); cur = []; } cur.push(u); }
  if (cur.length) rounds.push(cur);
  return rounds.map((us) => {
    // A: whole cards (sampled coins, then unscored card-mates) into requests, a card that does not fit whole starting
    // a new one (a card larger than a request takes several); then the coins of no card fill the gaps in order
    const A = [];
    for (const u of us) {
      if (!u.card) continue;
      const mates = companions > 0 ? u.card.mates.filter((m) => !inSample.has(m.mint)).slice(0, companions).map((m) => ({ ...m, companion: true })) : [];
      const all = [...u.coins, ...mates];
      for (let i = 0; i < all.length; i += QUICK_SIZE) {
        const part = all.slice(i, i + QUICK_SIZE), last = A[A.length - 1];
        if (last && last.coins.length + part.length <= QUICK_SIZE) last.coins.push(...part); else A.push({ coins: part, card: u.card });
      }
    }
    for (const u of us) if (!u.card) for (const c of u.coins) { const gap = A.find((r) => r.coins.length < QUICK_SIZE); if (gap) gap.coins.push(c); else A.push({ coins: [c], card: null }); }
    // the request's <group> counts: those of its first coin's card, when that card is a burst (production: info.burst)
    for (const r of A) r.ctx = { hint: r.card?.burst ?? null };
    const scored = A.flatMap((r) => r.coins.filter((c) => !c.companion));
    const keyOf = (c) => cards.get(c.mint)?.key ?? null;
    // fast: pickB's cap per first-read request, max(1, min(half a request, its coins - 1)); its card-mates read with it
    // (companions) count in its size, as production's first-read request pends them too
    const fastOf = (r) => Math.max(1, Math.min(fast, r.coins.length - 1));
    const B = fast ? A.flatMap((r) => dealB(r.coins.filter((c) => !c.companion), keyOf, rand, { size: fastOf(r) })) : dealB(scored, keyOf, rand);
    const B2 = fast ? A.flatMap((r) => dealB(r.coins.filter((c) => !c.companion), keyOf, rand2, { size: fastOf(r), mix: true })) : dealB(scored, keyOf, rand2, { mix: true });
    const cardGroups = us.filter((u) => u.card).map((u) => ({ coins: u.coins })), notComp = (c) => !c.companion;
    const pairs = {
      B: { aMates: sharedPairs(A, B, notComp), cardMates: sharedPairs(cardGroups, B) },
      B2: { aMates: sharedPairs(A, B2, notComp), cardMates: sharedPairs(cardGroups, B2) },
    };
    const pieces = [];
    for (const u of us) for (let i = 0; i < u.coins.length; i += CAREFUL_BATCH) pieces.push({ key: u.key, coins: u.coins.slice(i, i + CAREFUL_BATCH) });
    // first fit, largest pieces first; never two pieces of one card in a request (at most CAREFUL_BATCH of a card, as #carePick)
    const C = [];
    for (const p of pieces.sort((x, y) => y.coins.length - x.coins.length)) { const fit = C.find((r) => r.coins.length + p.coins.length <= CAREFUL_FILL && !r.keys.has(p.key)); if (fit) { fit.coins.push(...p.coins); fit.keys.add(p.key); } else C.push({ coins: [...p.coins], keys: new Set([p.key]) }); }
    for (const r of C) delete r.keys;
    return { A: A.filter((r) => r.coins.length), B, B2, C, pairs };
  });
}

/**
 * Every narrative as it stood at `at` (unix s), read only: made by then; `seen` the newest tag of it up to then (else its
 * creation, as the offered list rebuilds it); `kind` / `about` only when set by then (kind_at), `liveAt` only when
 * listed by then (live_at, NARRATIVE_LIVE; null in a database without the column). `[{ id, title, theme, key, kind,
 * about, created, seen, liveAt }]`, oldest id first: the rows of a recall index (lib/narr-recall.mjs) built for a replay.
 */
export function narrativesAsOf(db, at) {
  const cols = new Set(db.prepare("PRAGMA table_info(narratives)").all().map((c) => c.name));
  const kind = cols.has("kind") && cols.has("kind_at"), live = cols.has("live_at");
  const sql = `SELECT n.id AS id, n.title AS title, n.theme AS theme, n.key AS key, n.created_at AS created, ${kind ? "n.kind AS kind, n.about AS about, n.kind_at AS kind_at" : "NULL AS kind, NULL AS about, NULL AS kind_at"}, ${live ? "n.live_at" : "NULL"} AS live_at, COALESCE((SELECT MAX(t.tagged_at) FROM coin_tags t WHERE t.narrative_id = n.id AND t.tagged_at <= ?), n.created_at) AS seen FROM narratives n WHERE n.created_at <= ? ORDER BY n.id`;
  return db.prepare(sql).all(at, at).map((r) => {
    const k = r.kind && r.kind_at != null && Number(r.kind_at) <= at;
    return { id: Number(r.id), title: r.title, theme: r.theme, key: r.key, kind: k ? r.kind : null, about: k ? r.about ?? null : null, created: Number(r.created), seen: Number(r.seen), liveAt: r.live_at != null && Number(r.live_at) <= at ? Number(r.live_at) : null };
  });
}
/**
 * The offered list from `rows` (narrativesAsOf): the `limit` most recently filed, or with `live` the most recently filed
 * or listed (Db.narrRecent's two orders), the higher id first on a tie. `[{ id, title, theme, key }]`, plus `kind` and
 * `about` when `kind` and the row has one.
 */
export function offeredFrom(rows, { live = false, kind = false, limit = NARR_ACTIVE } = {}) {
  const at = live ? (n) => Math.max(n.seen, n.liveAt ?? 0) : (n) => n.seen;
  return [...rows].sort((a, b) => at(b) - at(a) || b.id - a.id).slice(0, limit).map((n) => (kind && n.kind ? { id: n.id, title: n.title, theme: n.theme, key: n.key, kind: n.kind, about: n.about ?? null } : { id: n.id, title: n.title, theme: n.theme, key: n.key }));
}

/**
 * The time (unix s) a replayed request is taken to be read at, for the continuation guard's "old" (--continue): the
 * newest launch among its coins (`createdAt`), never before the window start `from`.
 */
export function readAt(from, coins) {
  let t = from;
  for (const c of coins ?? []) { const x = Number(c?.createdAt); if (Number.isFinite(x) && x > t) t = x; }
  return t;
}

// ---------------------------------------------------------------- the run
/** A tag store whose offered narratives are frozen (every read is offered the same list) and whose spend is one ledger shared by the three reads. */
/** An in-memory entity list holding the database's entities known at `end` (unix s), the most recently seen `limit`. */
export function seededEntities(db, end, limit = 500) {
  const mem = new MemoryEntityDb();
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'entities'").get();
  const rows = has ? db.prepare("SELECT name, kind, key, MIN(last_seen_at, ?) AS at FROM entities WHERE created_at <= ? ORDER BY at DESC, id DESC LIMIT ?").all(end, end, limit) : [];
  for (const r of rows.reverse()) mem.entAdd({ name: r.name, kind: r.kind, key: r.key, at: Number(r.at) });
  return new EntityStore({ db: mem, now: () => end * 1000 });
}

class ProbeStore extends MemoryTagStore {
  constructor(seed, ledger, all = null) {
    // a seed row with a kind (--continue) is offered and read with it; without, exactly as before. `all` (--continue):
    // every narrative as of the window start, held (a recalled story is read from the store) but not offered
    super(); this.ledger = ledger; this.offered = seed.map(({ id, title, theme, kind, about }) => (kind ? { id, title, theme, kind, about: about ?? null } : { id, title, theme }));
    const held = all ?? seed;
    for (const n of held) { this.narr.set(n.id, { id: n.id, title: n.title, theme: n.theme, key: n.key, created: 0, seen: 0, ...(n.kind ? { kind: n.kind, about: n.about ?? null } : null) }); this.keys.set(n.key, n.id); }
    this.baseIds = new Set(held.map((n) => n.id));
    this.nextId = Math.max(0, ...held.map((n) => n.id)) + 1;
  }
  narrRecent() { return this.offered; }
  spendGet() { return { inTokens: 0, outTokens: 0, requests: 0, ...this.ledger }; }
  spendAdd(_day, { inTokens = 0, outTokens = 0, usd = 0, requests = 0 } = {}) { const l = this.ledger; l.inTokens += inTokens; l.outTokens += outTokens; l.usd = Math.max(0, l.usd + usd); l.requests += requests; }
}

/** A client that asks nobody (dry run): every coin "none", the request's estimated input as its usage and about 70 output tokens a coin. */
const dryClientFactory = (seen) => async () => ({ messages: { create: async (req) => {
  const n = (userText(req.messages[0]).match(/^\{"n":/gm) ?? []).length;
  seen.push({ model: req.model, coins: n, estIn: estimateInputTokens(req), maxOut: req.max_tokens });
  const line = { subject: "", happened: "", keys: [] };
  const body = { coins: Array.from({ length: n }, (_, i) => ({ n: i + 1, kind: "none", id: 0, title: "", theme: "other", retitle: "", line })) };
  if (req.output_config?.format?.schema?.properties?.group) body.group = { same_story: [], line };
  return { stop_reason: "end_turn", usage: { input_tokens: estimateInputTokens(req), output_tokens: 70 * n + 20 }, content: [{ type: "text", text: JSON.stringify(body) }] };
} } });
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const BAD_RUN_STOP = 8;

/**
 * Runs the probe and returns its report (also written to <out>/quorum.json and quorum.md). `clientFactory` (tests),
 * `print`, `sleep` and `now` are injectable; without a clientFactory the real client is used, or the stand-in with dryRun.
 */
export async function runProbe(opts, { clientFactory = null, print = console.log, sleep = sleepMs, now = Date.now } = {}) {
  const o = { ...DEFAULTS, ...opts };
  const qPrice = priceOf(o.quickModel), cPrice = priceOf(o.carefulModel, { inUsdPerM: o.carefulInUsdPerM, outUsdPerM: o.carefulOutUsdPerM });
  if (!qPrice) throw new Error(`no price is known for the quick model ${String(o.quickModel).slice(0, 60)}`);
  if (!cPrice) throw new Error("no price is known for the careful model: give --careful-in-usd-per-m and --careful-out-usd-per-m");
  if (!clientFactory && !o.dryRun && process.env.ANTHROPIC_CUSTOM_HEADERS) throw new Error("ANTHROPIC_CUSTOM_HEADERS is set in the environment: unset it first (its headers would go out with every request)");
  if (!clientFactory && !o.dryRun) { try { accessSync(o.keyFile, FS.R_OK); } catch (e) { throw new Error(`--key-file is not a readable file (${e.code ?? "error"})`); } }
  const db = new DatabaseSync(resolve(o.db), { readOnly: true });
  let report, rows;
  try {
    db.exec("PRAGMA query_only = ON");
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    if (!has("coin_tags") || !has("narratives")) throw new Error("the database has no narrative tags (coin_tags, narratives)");
    const end = o.until ?? Number(db.prepare("SELECT MAX(tagged_at) AS t FROM coin_tags").get()?.t ?? 0);
    if (!end) throw new Error("the database has no tagged coins");
    const from = end - Math.round(o.sinceHours * 3600);
    // the coins the tagger read in the window (not given up), with the facts the sample and the cards need
    const buyersQ = db.prepare("SELECT COUNT(*) AS n FROM (SELECT DISTINCT user FROM trades WHERE mint = ? AND is_buy = 1 AND value_usd >= 1 LIMIT ?)");
    const mintQ = db.prepare("SELECT name, symbol, uri FROM mints WHERE mint = ?"), metaQ = db.prepare("SELECT image, description, twitter, website FROM meta WHERE uri = ?");
    const isCoinQ = db.prepare("SELECT 1 AS x FROM coins WHERE mint = ?"), tagQ = db.prepare("SELECT narrative_id FROM coin_tags WHERE mint = ?"), narrQ = db.prepare("SELECT title FROM narratives WHERE id = ?");
    const postQ = has("x_posts") ? db.prepare("SELECT state, handle, text, flagged FROM x_posts WHERE id = ?") : null;
    const pool = [];
    let read = 0;
    // `mints` (programmatic only, e.g. scripts/local-model-probe.mjs): read exactly these coins, the sample of an earlier
    // run, whenever they were last tagged and whatever trades retention has trimmed since; the sample is then all of them.
    const fixed = Array.isArray(o.mints) ? new Set(o.mints) : null;
    const poolSql = fixed
      ? "SELECT t.mint AS mint, t.narrative_id AS nid, t.model AS model, c.created_at AS created_at, c.creator AS creator, c.quote_mint AS quote_mint FROM coin_tags t JOIN coins c ON c.mint = t.mint ORDER BY t.mint"
      : "SELECT t.mint AS mint, t.narrative_id AS nid, t.model AS model, c.created_at AS created_at, c.creator AS creator, c.quote_mint AS quote_mint FROM coin_tags t JOIN coins c ON c.mint = t.mint WHERE t.tagged_at > ? AND t.tagged_at <= ? AND (t.model IS NULL OR t.model != ?) ORDER BY t.mint";
    for (const r of db.prepare(poolSql).iterate(...(fixed ? [] : [from, end, GAVE_UP]))) {
      if (fixed && !fixed.has(r.mint)) continue;
      read++;
      if (!fixed && Number(buyersQ.get(r.mint, o.minBuyers).n) < o.minBuyers) continue;
      const m = mintQ.get(r.mint) ?? {}, meta = m.uri ? metaQ.get(m.uri) ?? null : null;
      pool.push({ mint: r.mint, tagged: r.nid != null, storedId: r.nid == null ? null : Number(r.nid), storedModel: r.model ?? null, createdAt: Number(r.created_at ?? 0), creator: r.creator ?? "", quote: r.quote_mint, name: m.name ?? null, symbol: m.symbol ?? null, meta, postId: postOf(meta), stems: burstStems(m.name, m.symbol).map((s) => s.stem).filter(stemOk) });
    }
    const sample = fixed ? pool : pickSample(pool, o.sample, { share: o.taggedShare, seed: o.seed });
    // every launch near the window (low-buyer ones too): the burst counts of the <group> block, as burst-links counts launches
    const launches = db.prepare("SELECT c.mint AS mint, c.created_at AS created_at, c.creator AS creator, m.name AS name, m.symbol AS symbol FROM coins c JOIN mints m ON m.mint = c.mint WHERE c.created_at >= ? AND c.created_at <= ?").all(from - BURST_SPAN_S, end + BURST_SPAN_S)
      .map((r) => ({ mint: r.mint, createdAt: Number(r.created_at ?? 0), creator: r.creator ?? "", stems: burstStems(r.name, r.symbol).map((s) => s.stem).filter(stemOk) }));
    // what the model reads of a coin, as NarrTags.describe builds it from the index and the stored posts
    const describe = (c) => {
      const meta = c.meta;
      let post = null;
      if (c.postId && postQ) { const p = postQ.get(c.postId); if (p && p.state === "ok" && !p.flagged && p.text) post = { handle: p.handle, text: p.text }; }
      let parent = null;
      if (c.quote && c.quote !== SOL_MINT && isCoinQ.get(c.quote)) { const pm = mintQ.get(c.quote) ?? {}, pt = tagQ.get(c.quote); parent = { name: pm.name ?? null, symbol: pm.symbol ?? null, narrative: pt?.narrative_id != null ? narrQ.get(pt.narrative_id)?.title ?? null : null }; }
      return { mint: c.mint, name: c.name, symbol: c.symbol, description: descText(meta?.description) || null, website: meta?.website ?? null, twitter: meta?.twitter ?? null, post, parent, asks: 0 };
    };
    // the offered narratives: those that existed at the window's START, the NARR_ACTIVE most recently seen as of then (Db.narrRecent's
    // order, last_seen_at, rebuilt as the newest tag before the start: coin_tags keeps each coin's latest tag only, so a narrative whose
    // coins were all retagged since falls back to its creation). Not the list at the end: a narrative a sampled coin founded inside the
    // window has a title written from that coin, and offering it would hand all three reads the answer.
    // --live / --continue: the same list from narrativesAsOf (ordered with live_at; with the kind as of then), and the
    // rows of the recall index; without them, the one query as before
    const asOf = o.live || o.cont ? narrativesAsOf(db, from) : null;
    const seed = asOf ? offeredFrom(asOf, { live: o.live, kind: o.cont })
      : db.prepare("SELECT n.id AS id, n.title AS title, n.theme AS theme, n.key AS key, COALESCE((SELECT MAX(t.tagged_at) FROM coin_tags t WHERE t.narrative_id = n.id AND t.tagged_at <= ?), n.created_at) AS seen FROM narratives n WHERE n.created_at <= ? ORDER BY seen DESC, n.id DESC LIMIT ?")
        .all(from, from, NARR_ACTIVE).map((n) => ({ id: Number(n.id), title: n.title, theme: n.theme, key: n.key }));
    const seedIds = new Set(seed.map((n) => n.id));
    const narrAtQ = db.prepare("SELECT created_at FROM narratives WHERE id = ?");
    // where each sampled coin's stored answer stands against the offered list: none, offered, or not offered (made inside the window, or older and not among the offered)
    const storedIn = (c) => (c.storedId == null ? "none" : seedIds.has(c.storedId) ? "offered" : "notOffered");
    const storedMadeInWindow = sample.filter((c) => c.storedId != null && Number(narrAtQ.get(c.storedId)?.created_at ?? 0) > from).length;
    const page = seed.slice(0, PAGE_STORIES_MAX).map((n) => n.title); // stand-in for the page's story titles
    // pictures for C: the thumbnail the image cache keeps for the coin's image url (lib/meta.mjs ImageCache.thumbPath: <dir>/<sha256(url)>.w<px>.png), read only
    const images = o.imgDir ? { thumbBytes: (url, w) => readFileSync(join(resolve(o.imgDir), `${createHash("sha256").update(url).digest("hex")}.w${w}.png`)) } : null;
    const cards = cardsOf(sample, pool, launches);
    const rounds = planRounds(sample, cards, { round: o.round, companions: o.companions, seed: o.seed, ...(o.quorumFast ? { fast: o.fastSize } : null) });

    const ledger = { inTokens: 0, outTokens: 0, usd: 0, requests: 0 }, dry = [];
    const factory = o.dryRun ? dryClientFactory(dry) : clientFactory ?? anthropicClientFactory(o.keyFile);
    const quietLog = { info() {}, warn: (m) => print(String(m)) };
    const cap = o.dryRun ? Infinity : o.maxUsd, perMin = o.dryRun ? 1e6 : o.perMin;
    // the reads: B is the whole-text angle unless --b-angle no-post; B2 (no post) only with --b-angle both
    const two = o.bAngle === "both", keys = two ? ["A", "B", "B2", "C"] : ["A", "B", "C"];
    const stores = Object.fromEntries(keys.map((k) => [k, new ProbeStore(seed, ledger, o.cont ? asOf : null)]));
    // --live / --continue: the settings every read gets as production gives them (live and recall to all three; the kind
    // to A and C only); each read its own recall index of the narratives as of the window start. Whether a story is OLD
    // is judged at each request's own time, as production judges it when it reads (`send` sets the index's `at` to the
    // newest launch of the request's coins): a story last filed shortly before the window start is old for a coin read
    // many hours into it. Filings inside the window by coins outside the sample are not in the index (it is frozen at the
    // start, like the offered list), so a story only they kept going counts as older than it was; the reads' own filings
    // are (the engines touch the index), and they stand at the real clock, so a story a read filed is never old again.
    // --topics / --refs: the topic tags and the named things (TOPIC_TAGS, NARRATIVE_REFS) in every read, as production
    // asks them; each read its own in-memory entity list, seeded from the entities known at the window START (most recently
    // seen first; frozen at the start like the offered narratives, so things first named by sampled coins inside the
    // window are not handed to the reads), and no read's new things reach another
    const shape = (k) => ({ ...(o.topics ? { topics: true } : null), ...(o.refs ? { entities: seededEntities(db, from) } : null) });
    const opt = (k) => ({ ...shape(k), ...(o.live || o.cont ? { live: o.live, ...(o.cont ? { recall: new NarrRecall({ at: from }).load(asOf), kind: k === "A" || k === "C" } : null) } : null) });
    const quickEngine = (k, quick) => new TagEngine({ store: stores[k], model: o.quickModel, clientFactory: factory, dailyUsd: cap, perMin, quick, badRunPause: BAD_RUN_STOP, now, log: quietLog, ...opt(k) });
    const engines = {
      A: quickEngine("A", true), B: quickEngine("B", false), ...(two ? { B2: quickEngine("B2", false) } : {}),
      C: new TagEngine({ store: stores.C, model: o.carefulModel, clientFactory: factory, dailyUsd: cap, perMin, price: { inUsdPerM: o.carefulInUsdPerM, outUsdPerM: o.carefulOutUsdPerM }, pictures: true, badRunPause: BAD_RUN_STOP, now, log: quietLog, ...opt("C") }),
    };
    const reqCoins = Object.fromEntries(keys.map((k) => [k, 0])), reqScored = { ...reqCoins }, pauses = { ...reqCoins };
    const facts = new Map(); // mint → { hadPost, hadPic }
    const noPic = new Set(); // mints whose picture the provider refused: C sends them without it from then on (production's #noPic)
    let picRefused = 0;
    const cdesc = (c) => { const d = describe(c); if (!facts.has(c.mint)) facts.set(c.mint, { hadPost: !!d.post, hadPic: false }); return d; };
    const noPost = (c) => ({ ...cdesc(c), post: null });
    const forRead = {
      A: (c) => cdesc(c),
      B: o.bAngle === "no-post" ? noPost : (c) => cdesc(c),
      B2: noPost,
      C: (c) => {
        const d = { ...cdesc(c), careful: true, prevId: null };
        const url = c.meta?.image;
        const png = images && !noPic.has(c.mint) && typeof url === "string" && url ? readThumb(images, url, o.imagePx) : null;
        if (png) d.picture = png;
        return d;
      },
    };
    print(`quorum probe${o.dryRun ? " (DRY RUN: nothing is sent to a model)" : ""}: ${read} coins read by the tagger in the ${o.sinceHours} h before ${new Date(end * 1000).toISOString()}, ${pool.length} with ${o.minBuyers}+ buyers (${pool.filter((c) => c.tagged).length} tagged), sampling ${sample.length} (seed ${o.seed}) in ${rounds.length} rounds; ${seed.length} narratives offered (as of the window start); reads ${keys.join(", ")}; at most $${o.maxUsd}`);
    let stopped = null;
    /** One planned request through `engine`; a failed batch is halved (as the replay does), a single failure leaves the coin unanswered. */
    const send = async (key, coins, ctx) => {
      const work = [coins];
      while (work.length && !stopped) {
        const part = work.shift(), batch = part.map(forRead[key]);
        // --continue: "old" as of this request's time (the newest launch among its coins, never before the window start)
        if (engines[key].recall) engines[key].recall.at = readAt(from, part);
        const r = await engines[key].tag(batch, ctx);
        if (r.ok) {
          pauses[key] = 0; reqCoins[key] += batch.length; reqScored[key] += part.filter((c) => !c.companion).length;
          for (const d of batch) if (d.picture) facts.get(d.mint).hadPic = true; // C read this coin with its picture
          continue;
        }
        if (r.why === "rate" || r.why === "paused") { work.unshift(part); await sleep(r.waitMs ?? 1000); continue; }
        if (r.why === "capped") { stopped = "max_usd"; break; }
        if (r.why === "malformed" && r.systemic) { stopped = `${key}:${r.cls}`; break; }
        // a refused picture: those coins again without it, the same batch (production: #noPic, the coins requeued without their pictures)
        if (r.why === "picture_refused") { for (const d of batch) if (d.picture) { noPic.add(d.mint); picRefused++; } work.unshift(part); continue; }
        if (r.why === "malformed" || r.why === "too_large") { if (part.length > 1) { const h = Math.ceil(part.length / 2); work.unshift(part.slice(0, h), part.slice(h)); } continue; }
        if (["auth", "billing", "model_not_found", "bad_request", "no_client", "no_price", "store"].includes(r.why)) { stopped = `${key}:${r.why}`; break; }
        // a passing failure (overloaded, 5xx, a timeout): again, unless this read has had BAD_RUN_STOP of them in a row
        if (++pauses[key] > BAD_RUN_STOP) { stopped = `${key}:${r.why}`; break; }
        work.unshift(part);
      }
    };
    let roundsDone = 0;
    for (const rd of rounds) {
      for (const q of rd.A) { if (stopped) break; await send("A", q.coins, { hint: q.ctx.hint, page }); }
      for (const q of rd.B) { if (stopped) break; await send("B", q.coins); }
      if (two) for (const q of rd.B2) { if (stopped) break; await send("B2", q.coins); }
      for (const q of rd.C) { if (stopped) break; await send("C", q.coins); }
      if (stopped) break;
      roundsDone++;
    }
    const storedOutcome = (c) => (c.storedId == null ? { kind: "none" } : { kind: "existing", id: c.storedId });
    rows = sample.map((c) => ({ mint: c.mint, name: c.name, symbol: c.symbol, stratum: c.tagged ? "tagged" : "none", storedIn: storedIn(c), hadPost: !!facts.get(c.mint)?.hadPost, hadPic: !!facts.get(c.mint)?.hadPic, card: cards.get(c.mint)?.key ?? null, stored: storedOutcome(c), ...Object.fromEntries(keys.map((k) => [k, outcomeOf(stores[k], c.mint, seedIds)])) }));
    const per = (k) => { const s = engines[k].stats; return { model: engines[k].model, requests: s.requests, coinsSent: reqCoins[k], scoredSent: reqScored[k], failed: s.failed, malformed: s.malformed, refusals: s.refusals, cutOff: s.cutOff, missed: s.coinsMissed, forcedNone: s.forcedNone, imagesSent: s.imagesSent, inTokens: s.inTokens, outTokens: s.outTokens, cacheReadTokens: s.cacheReadTokens, usd: s.usd, usdPerCoinRead: reqCoins[k] ? s.usd / reqCoins[k] : null, coinsPerRequest: s.requests ? reqCoins[k] / s.requests : null }; };
    const reads = Object.fromEntries(keys.map((k) => [k, per(k)]));
    const pa = pool.length, pt = pool.filter((c) => c.tagged).length;
    const poolShare = pa ? { tagged: pt / pa, none: (pa - pt) / pa } : null;
    const body = summarize(rows, { poolShare });
    // B2 in B's place: the same report body for the no-post angle (only with --b-angle both)
    const bodyB2 = two ? summarize(rows.map((r) => ({ ...r, B: r.B2 })), { poolShare }) : null;
    // cost a coin read (every coin in a successful request, companions included; failed requests' spend included): the
    // per-coin cost of a quick read whatever the run's early stop. C at this run's fill: an escalation-only stream
    // would fill its requests less (CAREFUL_FILL_MS waits), so its cost a coin would be higher than this
    const unit = (k) => reads[k].usdPerCoinRead ?? 0;
    const econ = (b, bKey) => {
      const g = b.overallPool ?? b.overall, esc = g.escalation.share;
      return { escalatedShare: esc, quorum: esc == null ? null : unit("A") + unit(bKey) + esc * unit("C"), weighting: b.overallPool ? "pool" : "sample" };
    };
    const economics = {
      usdPerCoin: Object.fromEntries(keys.map((k) => [k, unit(k)])), carefulForAll: unit("C"), quickPlusCarefulForAll: unit("A") + unit("C"), cCoinsPerRequest: reads.C.coinsPerRequest,
      ...econ(body, "B"), ...(two ? { withB2: econ(bodyB2, "B2") } : {}),
      note: "per coin read; C at this run's request fill (an escalation-only stream fills less, so costs more a coin)",
    };
    const bPairs = (k) => rounds.reduce((s, rd) => ({ aMates: { shared: s.aMates.shared + rd.pairs[k].aMates.shared, of: s.aMates.of + rd.pairs[k].aMates.of }, cardMates: { shared: s.cardMates.shared + rd.pairs[k].cardMates.shared, of: s.cardMates.of + rd.pairs[k].cardMates.of } }), { aMates: { shared: 0, of: 0 }, cardMates: { shared: 0, of: 0 } });
    let dryEst = null;
    if (o.dryRun) {
      const sum = (model, f) => dry.filter((d) => d.model === model).reduce((s, d) => s + f(d), 0);
      const pr = (m) => (m === o.carefulModel ? cPrice : qPrice);
      const models = [...new Set(dry.map((d) => d.model))];
      dryEst = Object.fromEntries(models.map((m) => [m, { requests: dry.filter((d) => d.model === m).length, coins: sum(m, (d) => d.coins), estInputTokens: sum(m, (d) => d.estIn), worstUsd: sum(m, (d) => costOf({ cache_creation_input_tokens: d.estIn, output_tokens: d.maxOut }, pr(m))), likelyUsd: sum(m, (d) => costOf({ input_tokens: d.estIn, output_tokens: 70 * d.coins + 20 }, pr(m))) }]));
    }
    report = {
      at: new Date(now()).toISOString(), dryRun: !!o.dryRun, windowEnd: end, sinceHours: o.sinceHours, seed: o.seed, minBuyers: o.minBuyers, maxUsd: o.maxUsd, stopped, roundsDone, rounds: rounds.length,
      coinsReadInWindow: read, poolActive: pool.length, poolTagged: pool.filter((c) => c.tagged).length, launchesNearWindow: launches.length, sampled: rows.length, sampledTagged: rows.filter((r) => r.stratum === "tagged").length,
      narrativesOffered: seed.length, offeredAsOf: from, offeredIds: seed.map((n) => n.id),
      // sampled coins whose stored narrative was made inside the window (so not offered: production offered it to the coins tagged after it was made),
      // and all stored-tagged sampled coins whose stored narrative is not among the offered
      sampledStoredMadeInWindow: storedMadeInWindow, sampledStoredNotOffered: rows.filter((r) => r.storedIn === "notOffered").length,
      picturesRefused: picRefused,
      bRequestSharing: Object.fromEntries(keys.filter((k) => k.startsWith("B")).map((k) => [k, bPairs(k)])),
      design: {
        offered: `up to ${NARR_ACTIVE} narratives (${seed.length} here) that existed at the window's start, most recently tagged before it first (the same list for every read)`,
        A: `${o.quickModel}, batch prompt (SYSTEM_TEXT_BATCH) with <group> burst counts and <page_stories> (the ${page.length} most recently seen offered titles, a stand-in for the page), cards of a shared post or a name stem (2+ page coins of 2+ deployers within ${BURST_SPAN_S / 60} min; counts from all launches of the stem), up to ${QUICK_SIZE} a request, up to ${o.companions} unscored page card-mates`,
        B: `${o.quickModel}, plain first-read prompt (SYSTEM_TEXT, no group blocks), no two coins of a card in one request (other coins round-robin, then shuffled); evidence: ${o.bAngle === "no-post" ? "name, ticker, description, site, x and pairing (no linked post)" : "the coin's whole own text, as A"}. A perturbation of A (prompt and batch), not an independent judge: errors of the evidence or of the model are shared`,
        ...(two ? { B2: `as B without the linked post, in another batch make-up (dealt from a shuffled order): other evidence, less fair on post coins` } : {}),
        C: `${o.carefulModel}, careful prompt with pictures (SYSTEM_TEXT_PICTURES), ${o.imgDir ? `${o.imagePx} px thumbnails from --img-dir when present, a refused picture sent again without it` : "no thumbnails (no --img-dir)"}, up to ${CAREFUL_BATCH} coins of a card and ${CAREFUL_FILL} a request`,
        namedThings: "off in all reads", bAngle: o.bAngle,
        ...(o.quorumFast ? { bFast: `fast second reads (NARRATIVE_QUORUM_FAST): per A request, its scored coins in B requests of at most ${o.fastSize} and fewer than the A request's coins, no two of a card` } : null),
        weighting: poolShare ? `the sample is ${rows.length ? pct(rows.filter((r) => r.stratum === "tagged").length / rows.length) : "-"} stored-tagged; "pool-weighted" figures reweight it to the active pool's ${pct(poolShare.tagged)}` : "no pool",
      },
      ...(o.live || o.cont ? { settings: { live: !!o.live, cont: !!o.cont, ...(o.cont ? { recall: Object.fromEntries(keys.map((k) => [k, { ...engines[k].cstats, index: engines[k].recall.stats() }])) } : null) } } : null),
      reads, spentUsd: ledger.usd, ...body, withB2: bodyB2, economics, dryEstimate: dryEst,
      rows: rows.map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, lab(r[k], stores[k])])), stored: lab(r.stored, stores.A) })),
    };
  } finally { db.close(); }
  mkdirSync(resolve(o.out), { recursive: true });
  const jf = join(resolve(o.out), "quorum.json"), mf = join(resolve(o.out), "quorum.md");
  writeFileSync(jf, JSON.stringify(report, null, 1));
  writeFileSync(mf, markdown(report));
  for (const l of markdown(report).split("\n").filter((l) => l.startsWith("- "))) print(l.slice(2));
  print(`written: ${jf} and ${mf}`);
  return report;
}
/** An outcome with its title, for the report rows. */
function lab(x, store) {
  if (!x) return null;
  if (x.kind === "existing") return { kind: "existing", id: x.id, title: store.narrGet(x.id)?.title ?? null };
  return x.kind === "new" ? { kind: "new", key: x.key, title: x.title } : { kind: "none" };
}
const pct = (x) => (x == null ? "-" : `${(x * 100).toFixed(1)} %`);
const ci = (c) => (c ? ` (95 %: ${pct(c[0])} to ${pct(c[1])})` : "");
const usd = (x) => (x == null ? "-" : `$${Number(x).toFixed(4)}`);
/** The short markdown of a report. */
export function markdown(r) {
  const a = r.overall, h = r.overallPool ?? a, tag = r.overallPool ? "pool-weighted" : "sample mix";
  const kn = (x) => (Number.isInteger(x.n) ? ` (${x.k}/${x.n})` : "");
  const line = (name, g) => `| ${name} | ${g.coins} | ${pct(g.aC.rate)} | ${pct(g.aB.rate)} | ${pct(g.pAcGivenAb.rate)}${kn(g.pAcGivenAb)} | ${pct(g.pAcGivenNotAb.rate)}${kn(g.pAcGivenNotAb)} | ${pct(g.bothWrongSame.shareOfCoins)} | ${pct(g.escalation.share)} | ${pct(g.escalation.catchRate)} |`;
  const splitsOf = (b) => [["all (sample mix)", b.overall], ...(b.overallPool ? [["all (pool-weighted)", b.overallPool]] : []), ...Object.entries(b.byStratum).map(([k, g]) => [`stored ${k}`, g]), ...Object.entries(b.byStoredIn).map(([k, g]) => [`stored answer ${k === "offered" ? "offered" : k === "notOffered" ? "not offered" : "none"}`, g]), ...Object.entries(b.byHadPost).map(([k, g]) => [k === "post" ? "had post" : "no post", g]), ...Object.entries(b.byCPicture).map(([k, g]) => [k === "picture" ? "C saw picture" : "C no picture", g])];
  const table = (b) => ["| split | coins | A~C | A~B | P(A~C given A~B) | P(A~C given A!~B) | A=B, C differs | escalated | A!~C caught |", "|---|---|---|---|---|---|---|---|---|", ...splitsOf(b).map(([k, g]) => line(k, g))];
  const head = (b, name) => {
    const g = b.overallPool ?? b.overall, e = g.escalation;
    return [
      `- ${name}: A~C ${pct(g.aC.rate)}, ${name}~C ${pct(g.bC.rate)}, A~${name} ${pct(g.aB.rate)} (${tag})`,
      `- ${name}: P(A~C | A~${name}) ${pct(g.pAcGivenAb.rate)} vs P(A~C | A!~${name}) ${pct(g.pAcGivenNotAb.rate)} (${tag}); sample mix ${pct(b.overall.pAcGivenAb.rate)}${ci(b.overall.pAcGivenAb.ci95)} vs ${pct(b.overall.pAcGivenNotAb.rate)}${ci(b.overall.pAcGivenNotAb.ci95)}`,
      `- ${name}: A and ${name} agree on an answer C does not give for ${pct(g.bothWrongSame.shareOfCoins)} of coins (${pct(g.bothWrongSame.shareOfAgreements)} of A~${name}) (${tag})`,
      `- ${name}: escalating only A!~${name}: ${pct(e.share)} of coins go to C, catching ${pct(e.catchRate)} of A!~C; the final answer then matches C for ${pct(e.finalMatchesC)} (${tag})`,
    ];
  };
  const ec = r.economics, uk = Object.keys(r.reads);
  return [
    `# Quorum probe${r.dryRun ? " (dry run: no model was asked, agreement numbers are meaningless)" : ""}`,
    "",
    `- coins: ${r.sampled} sampled (${r.sampledTagged} stored tagged; the active pool is ${r.poolTagged} of ${r.poolActive} tagged), ${a.coins} with A, B and C; ${r.narrativesOffered} narratives offered as of the window start${r.stopped ? `; stopped early: ${r.stopped} after ${r.roundsDone} of ${r.rounds} rounds` : ""}`,
    `- stored narrative not offered: ${r.sampledStoredNotOffered} sampled coins (${r.sampledStoredMadeInWindow} of them made inside the window); see the "stored answer not offered" row`,
    ...(r.design.bFast ? [`- B dealt as ${r.design.bFast}: A~B ${pct((r.overallPool ?? r.overall).aB.rate)}, final answer matches C ${pct((r.overallPool ?? r.overall).escalation.finalMatchesC)} (compare with a run without --quorum-fast on the same sample)`] : []),
    ...head(r, "B"),
    ...(r.withB2 ? head(r.withB2, "B2") : []),
    `- cost a coin read: ${uk.map((k) => `${k} ${usd(ec.usdPerCoin[k])}`).join(", ")}; quorum (A + B + escalated C, ${ec.weighting}) ${usd(ec.quorum)}${ec.withB2 ? `, with B2 ${usd(ec.withB2.quorum)}` : ""} vs C for all ${usd(ec.carefulForAll)}; C at ${ec.cCoinsPerRequest == null ? "-" : ec.cCoinsPerRequest.toFixed(1)} coins a request (an escalation-only stream fills less: costs more a coin); spent ${usd(r.spentUsd)} of ${usd(r.maxUsd)}`,
    `- unusable replies (refused, cut off): ${uk.map((k) => `${k} ${r.reads[k].malformed} (${r.reads[k].refusals}, ${r.reads[k].cutOff})`).join(", ")}; failed requests ${uk.map((k) => r.reads[k].failed).join("/")}; coins without an answer ${uk.map((k) => r.reads[k].missed).join("/")}; pictures refused ${r.picturesRefused}`,
    `- B batch make-up: ${Object.entries(r.bRequestSharing).map(([k, s]) => `${k} shares a request for ${s.aMates.shared} of ${s.aMates.of} pairs of A request-mates and ${s.cardMates.shared} of ${s.cardMates.of} pairs of card-mates`).join("; ")}`,
    `- fidelity: A gave the stored production answer for ${pct(r.fidelity.rate)} (${r.fidelity.aMatchesStored}/${r.fidelity.of}; ${r.fidelity.leftOutNotOffered} coins whose stored narrative was not offered left out)`,
    "",
    `## B (${r.design.bAngle === "no-post" ? "no linked post" : "whole text"})`,
    ...table(r),
    ...(r.withB2 ? ["", "## B2 (no linked post) in B's place", ...table(r.withB2)] : []),
    "",
    `A against C by kind: tag/tag ${r.aVsCKinds.tagTag}, tag/none ${r.aVsCKinds.tagNone}, none/tag ${r.aVsCKinds.noneTag}, none/none ${r.aVsCKinds.noneNone}.`,
    "",
    "## Reads",
    `- Offered: ${r.design.offered}`,
    `- A: ${r.design.A}`,
    `- B: ${r.design.B}`,
    ...(r.design.B2 ? [`- B2: ${r.design.B2}`] : []),
    `- C: ${r.design.C}`,
    `- Named things: ${r.design.namedThings}.`,
    `- Weighting: ${r.design.weighting}.`,
    r.dryEstimate ? `\n## Dry-run estimate\n${Object.entries(r.dryEstimate).map(([m, d]) => `- ${m}: ${d.requests} requests, ${d.coins} coins, about ${d.estInputTokens} input tokens; likely ${usd(d.likelyUsd)}, worst ${usd(d.worstUsd)}`).join("\n")}` : "",
    "",
    "C is a reference, not the truth. The grouping is a language model's reading of public coin text; it says nothing about any coin's price.",
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`quorum-probe: ${e.message}`); process.exit(2); }
  runProbe(opts).then(() => process.exit(0), (e) => { console.error(`quorum-probe: ${String(e?.message ?? e).slice(0, 300)}`); process.exit(1); });
}
