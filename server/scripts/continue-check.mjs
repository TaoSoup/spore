#!/usr/bin/env node
// Continue check: a replay the owner runs by hand before NARRATIVE_CONTINUE goes live (docs/STORY-CONTINUE-SPEC.md,
// "Replay before anything goes live"). It re-reads chosen coins through the production tagging path with story
// continuations on and says, per case, whether the coin ended up where the owner expects it.
//
//   node scripts/continue-check.mjs --db <path to spore.sqlite> --fixture <cases.json> --out <dir> --key-file <path>
//        [--until <unix seconds>] [--live] [--max-usd 0.50] [--per-min 20]
//        [--quick-model claude-haiku-5-5] [--careful-model claude-sonnet-5-5]
//        [--careful-in-usd-per-m N --careful-out-usd-per-m N (a model lib/narrtags.mjs PRICES does not list)] [--dry-run]
//
// The fixture (the owner's data, kept under local/backtest/continue/; this script only takes its path):
//   { "until": <unix s>, "live": [<narrative id>, ...], "cases": [{ "mint": "...", "expect": { "narrative": <id> }
//     | { "notNarrative": <id> } | { "sameAboutAs": <id> }, "card": "<optional card key>", "note": "..." }] }
//  - `until` (or --until): the moment the replay stands at. Only narratives made by then exist (narrativesAsOf of
//    scripts/quorum-probe.mjs: their last filing, kind and about as of then), so a replay of the Nov 30 Winston coins never
//    sees #2724, made by those very coins; nothing the tagger stored for the cases' coins is read.
//  - `live` (used with --live): narratives taken as listed on Discover at `until` (the live_at the page would have
//    written; the database has none from before stage 1). NARRATIVE_LIVE itself is always on, as NARRATIVE_CONTINUE
//    needs it (lib/config.mjs); without --live no story is taken as listed beyond what the database says.
//  - `card`: coins with the same card go together as the page would batch them (a first-read request by card, the second
//    read never two of one card together); no card: batched by arrival.
//  - expect: `narrative` passes when the coin is filed under that id; `notNarrative` when it is not (a different subject
//    with the same name must not join); `sameAboutAs` when it is filed under ANOTHER narrative whose about is that one's
//    (the same subject, another event: a separate story). A coin left unsure (no tag) passes only `notNarrative`.
//
// The path is production's own: lib/narrtags.mjs NarrTags with NARRATIVES, NARRATIVE_BATCH, NARRATIVE_QUORUM,
// NARRATIVE_KIND, NARRATIVE_LIVE and NARRATIVE_CONTINUE on, over a store in memory seeded as of
// `until`, and the coins' text from the database as NarrTags.describe reads it (name, symbol, description, site, x, the
// linked post when stored). The quick read (A, --quick-model, batched by card), the quorum's second read (B, the plain
// instructions) and the careful read (C, --careful-model) of every disagreement, filed by NarrTags itself (#agree with
// its re-check). A clock of its own starts at `until` and steps a minute at a time, so the queue's waits pass at once.
// Not production: no pictures (no image cache is read), no named things, the careful read may use the whole --max-usd
// (production keeps it to NARRATIVE_CAREFUL_SHARE), no card lead or busy-coin careful reads.
//
// Reported (<out>/continue.json and continue.md): per case pass or fail, where it was filed, its quorum state, and per
// read whether the expected story was offered to it (listed, or recalled for it); per request the recalled lines and the
// input they add (the recalled lines and the rule's text against the request's estimated input); the spend by read. The
// spec's four pass marks, each with its verdict (met / NOT met) and all of them together (`marks.allMet`): every
// expected-story coin offered its story in every read it had (100 %), at least 7 of 9 of them filed under it (the same
// share for another count of cases, rounded up), zero notNarrative violations, added input under 15 % in every request.
//
// --max-usd is a hard stop over the whole run, all three reads together: the engines' daily cap is kept on one ledger
// for the run (runLedger: the replay's clock may cross a UTC midnight, which would otherwise start a fresh day's cap),
// checked worst case before each request and corrected after, and the run stops once the spend reaches it.
// --dry-run sends nothing: a stand-in answers every coin "none", so the offering and the input figures are real and the
// verdicts are not. The key is read by the client from --key-file and never printed; a failure is named by its class.
// The sqlite file is opened read-only and never written. The grouping is a language model's reading of public coin
// text; it says nothing about any coin's price.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync, readFileSync, accessSync, constants as FS } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { NarrTags, MemoryTagStore, anthropicClientFactory, estimateInputTokens, userText, priceOf, titleKey, cleanText, CONTINUE_SECTION } from "../lib/narrtags.mjs";
import { SOL_MINT } from "../lib/jupiter.mjs";
import { Q } from "../lib/quorum.mjs";
import { narrativesAsOf } from "./quorum-probe.mjs";

const DEFAULTS = { maxUsd: 0.5, quickModel: "claude-haiku-5-5", carefulModel: "claude-sonnet-5-5", carefulInUsdPerM: null, carefulOutUsdPerM: null, perMin: 20, live: false, dryRun: false, until: null };
const FLAGS = { "--db": "db", "--fixture": "fixture", "--out": "out", "--key-file": "keyFile", "--until": "until", "--max-usd": "maxUsd", "--per-min": "perMin", "--quick-model": "quickModel", "--careful-model": "carefulModel", "--careful-in-usd-per-m": "carefulInUsdPerM", "--careful-out-usd-per-m": "carefulOutUsdPerM" };
const NUMERIC = new Set(["until", "maxUsd", "perMin", "carefulInUsdPerM", "carefulOutUsdPerM"]);
/** The spec's pass mark on the input recalled stories add to a request (lines and rule text over the rest). */
export const ADDED_INPUT_MAX = 0.15;
/** Minutes the replay's clock steps at most (the queue's longest waits are 10 minutes; a run of 20 coins needs a few dozen). */
export const MAX_STEPS = 600;
/** The spec's filing mark: at least FILED_MARK.at of every FILED_MARK.of expected-story coins filed under it (7 of 9). */
export const FILED_MARK = Object.freeze({ at: 7, of: 9 });

/**
 * One spend ledger for the whole run on `store` (a MemoryTagStore): the day key the engines spend under is dropped, so
 * the cap (each engine's dailyUsd, here --max-usd) holds over the run even when the replay's clock crosses a UTC
 * midnight. The careful share's rows (lib/narrtags.mjs shareDayKey: "<day>:careful") keep a ledger of their own.
 */
export function runLedger(store) {
  const key = (day) => (String(day).endsWith(":careful") ? "run:careful" : "run");
  const get = store.spendGet.bind(store), add = store.spendAdd.bind(store);
  store.spendGet = (day) => get(key(day));
  store.spendAdd = (day, d) => add(key(day), d);
  return store;
}

/**
 * The spec's pass marks with their verdicts, from the report's rows (`narr`: expected-story cases, `not`: notNarrative
 * cases) and the per-request added-input shares. A mark with no cases to judge is null (neither met nor not met).
 */
export function passMarks({ narr, not, about, shares, lineShares }) {
  const max = (l) => (l.length ? Math.max(...l) : null), mean = (l) => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : null);
  const n = narr.length;
  // offered: in every read the coin had (A always; B and C when they were made for it)
  const everyRead = narr.filter((r) => r.reads.A && ["A", "B", "C"].every((k) => r.reads[k] == null || r.reads[k].offered)).length;
  const passed = narr.filter((r) => r.pass).length, need = Math.ceil((n * FILED_MARK.at) / FILED_MARK.of);
  const violations = not.filter((r) => !r.pass).length;
  const marks = {
    offered: { cases: n, offeredInA: narr.filter((r) => r.reads.A?.offered).length, offeredInEveryRead: everyRead, pass: n ? everyRead === n : null },
    filed: { cases: n, passed, need, pass: n ? passed >= need : null },
    notNarrative: { cases: not.length, violations, pass: not.length ? violations === 0 : null },
    sameAbout: { cases: about.length, passed: about.filter((r) => r.pass).length },
    addedInput: { requests: shares.length, mean: mean(shares), max: max(shares), linesOnlyMean: mean(lineShares), linesOnlyMax: max(lineShares), under: ADDED_INPUT_MAX, pass: shares.length ? max(shares) < ADDED_INPUT_MAX : null },
  };
  marks.allMet = [marks.offered, marks.filed, marks.notNarrative, marks.addedInput].every((m) => m.pass === true);
  return marks;
}

/** The options of a command line; throws with a readable message for a bad one (never echoing a value). */
export function parseArgs(argv) {
  const o = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i], v = null;
    if (a === "--dry-run") { o.dryRun = true; continue; }
    if (a === "--live") { o.live = true; continue; }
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
  if (!o.fixture) throw new Error("--fixture <path to the cases file> is required");
  if (!o.out) throw new Error("--out <dir> is required");
  if (!o.dryRun && !o.keyFile) throw new Error("--key-file <path> is required (or --dry-run)");
  if (o.until != null && !(Number.isInteger(o.until) && o.until > 0 && o.until < 1e11)) throw new Error("--until must be a time in unix seconds");
  o.perMin = Math.max(1, o.perMin);
  return o;
}

/**
 * A fixture's cases, checked: `{ until, live, cases: [{ mint, expect: { narrative | notNarrative | sameAboutAs }, card,
 * note }] }`. Throws a readable message for anything else (a mint is a base58 string of 32-44 characters; an id a
 * positive integer; exactly one expectation a case; no mint twice).
 */
export function readFixture(text) {
  let f;
  try { f = JSON.parse(text); } catch { throw new Error("the fixture is not JSON"); }
  if (!f || typeof f !== "object" || !Array.isArray(f.cases) || !f.cases.length) throw new Error("the fixture needs a non-empty `cases` list");
  const id = (x) => Number.isInteger(x) && x > 0;
  if (f.until != null && !(Number.isInteger(f.until) && f.until > 0 && f.until < 1e11)) throw new Error("the fixture's `until` must be a time in unix seconds");
  if (f.live != null && !(Array.isArray(f.live) && f.live.every(id))) throw new Error("the fixture's `live` must be a list of narrative ids");
  const seen = new Set();
  const cases = f.cases.map((c, i) => {
    if (!c || typeof c.mint !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c.mint)) throw new Error(`case ${i + 1}: \`mint\` is not a coin address`);
    if (seen.has(c.mint)) throw new Error(`case ${i + 1}: the same mint twice`);
    seen.add(c.mint);
    const e = c.expect && typeof c.expect === "object" ? c.expect : {}, keys = Object.keys(e).filter((k) => ["narrative", "notNarrative", "sameAboutAs"].includes(k));
    if (keys.length !== 1 || Object.keys(e).length !== 1 || !id(e[keys[0]])) throw new Error(`case ${i + 1}: \`expect\` must be exactly one of { narrative }, { notNarrative }, { sameAboutAs } with a narrative id`);
    return { mint: c.mint, expect: { [keys[0]]: e[keys[0]] }, card: typeof c.card === "string" && c.card ? cleanText(c.card, 80) : null, note: typeof c.note === "string" ? cleanText(c.note, 200) : null };
  });
  return { until: f.until ?? null, live: f.live ?? [], cases };
}

/**
 * A tag store in memory holding `rows` (narrativesAsOf) as the server's store held them then: their titles, keys, kinds,
 * when made, last filed and last listed (`live`: ids taken as listed at `liveAt`). New narratives get ids above them.
 */
export function seedStore(rows, { live = [], liveAt = null } = {}) {
  const s = new MemoryTagStore(), on = new Set(live);
  for (const n of rows) {
    const liveTs = on.has(n.id) && liveAt != null ? Math.max(n.liveAt ?? 0, liveAt) : n.liveAt ?? null;
    s.narr.set(n.id, { id: n.id, title: n.title, theme: n.theme, key: n.key ?? titleKey(n.title), created: n.created, seen: n.seen, ...(liveTs != null ? { liveAt: liveTs } : null), ...(n.kind ? { kind: n.kind, about: n.about ?? null, kindAt: n.created } : null) });
    s.keys.set(n.key ?? titleKey(n.title), n.id);
  }
  s.nextId = Math.max(0, ...rows.map((n) => n.id)) + 1;
  return s;
}

/** What a stored about is compared as: its titleKey ("Winston" and "winston's" are one subject); "" for none. */
export const aboutKey = (s) => (typeof s === "string" && s ? titleKey(cleanText(s, 80)).replace(/ s$/, "") : "");
/**
 * Whether a case passed: `final` is the narrative id the coin was filed under (null: none or unsure); `aboutOf(id)` the
 * about of a narrative. `{ pass, why }`.
 */
export function judge(expect, final, aboutOf) {
  if (expect.narrative != null) return final === expect.narrative ? { pass: true, why: null } : { pass: false, why: final == null ? "not filed" : `filed under #${final}` };
  if (expect.notNarrative != null) return final !== expect.notNarrative ? { pass: true, why: null } : { pass: false, why: `filed under #${final}` };
  const want = aboutKey(aboutOf(expect.sameAboutAs));
  if (final == null) return { pass: false, why: "not filed" };
  if (final === expect.sameAboutAs) return { pass: false, why: "joined the story itself" };
  if (!want) return { pass: false, why: `#${expect.sameAboutAs} has no about` };
  const got = aboutKey(aboutOf(final));
  return got === want ? { pass: true, why: null } : { pass: false, why: `#${final} is about ${got || "nothing"}` };
}

/** The share of a request's input that recalled lines and the rule text add: added / (estimated input - added). */
export function addedShare(estIn, addedBytes) {
  const added = addedBytes / 2.5, base = estIn - added;
  return base > 0 ? added / base : null;
}
/** The rule text's bytes in the instructions (what CONTINUE_SECTION adds over the "TITLES" heading it is inserted before). */
export const RULE_BYTES = Buffer.byteLength(CONTINUE_SECTION, "utf8") - Buffer.byteLength("\n\nTITLES\n", "utf8");

/** A client that asks nobody (dry run): every coin "none" (and an empty group line for a batched read). */
export const dryClientFactory = () => async () => ({ messages: { create: async (req) => {
  const n = (userText(req.messages[0]).match(/^\{"n":/gm) ?? []).length, line = { subject: "", happened: "", keys: [] };
  const body = { coins: Array.from({ length: n }, (_, i) => ({ n: i + 1, kind: "none", id: 0, title: "", theme: "other", retitle: "", line })) };
  if (req.output_config?.format?.schema?.properties?.group) body.group = { same_story: [], line };
  return { stop_reason: "end_turn", usage: { input_tokens: estimateInputTokens(req), output_tokens: 70 * n + 20 }, content: [{ type: "text", text: JSON.stringify(body) }] };
} } });

/** The coins of `mints` as the server's index holds them (NarrTags.describe reads only these), from the read-only database. */
function indexOf(db, mints) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const coinQ = db.prepare("SELECT mint, created_at, quote_mint FROM coins WHERE mint = ?"), mintQ = db.prepare("SELECT name, symbol, uri FROM mints WHERE mint = ?");
  const metaQ = db.prepare("SELECT image, description, twitter, website FROM meta WHERE uri = ?");
  const postQ = has("x_posts") ? db.prepare("SELECT state, handle, text, flagged FROM x_posts WHERE id = ?") : null;
  const m = { coins: new Map(), mints: new Map(), meta: new Map() };
  const add = (mint) => {
    if (m.coins.has(mint)) return true;
    const c = coinQ.get(mint), n = mintQ.get(mint);
    if (!c || !n) return false;
    m.coins.set(mint, { mint, quoteMint: c.quote_mint ?? null, createdAt: Number(c.created_at ?? 0) || null, tracked: true });
    m.mints.set(mint, { name: n.name ?? null, symbol: n.symbol ?? null, uri: n.uri ?? null });
    const meta = n.uri ? metaQ.get(n.uri) : null;
    if (meta) m.meta.set(mint, { image: meta.image ?? null, description: meta.description ?? null, twitter: meta.twitter ?? null, website: meta.website ?? null });
    return true;
  };
  const missing = mints.filter((x) => !add(x));
  // the coin a case's coin is priced in (its name in paired_with; its story is not in this replay's store)
  for (const x of mints) { const q = m.coins.get(x)?.quoteMint; if (q && q !== SOL_MINT) add(q); }
  const model = { coins: m.coins, mints: m.mints, nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null, imageOfMint: () => null };
  const posts = postQ ? { peek: (id) => { const p = postQ.get(id); return p ? { state: p.state, handle: p.handle, text: p.text, flagged: !!p.flagged } : null; } } : null;
  return { model, posts, missing };
}

const quiet = { info() {}, warn() {} };
/**
 * Runs the check and returns its report (also written to <out>/continue.json and continue.md). `clientFactory` (tests)
 * and `print` are injectable; without a clientFactory the real client is used, or the stand-in with dryRun.
 */
export async function runCheck(opts, { clientFactory = null, print = console.log } = {}) {
  const o = { ...DEFAULTS, ...opts };
  const qPrice = priceOf(o.quickModel), cPrice = priceOf(o.carefulModel, { inUsdPerM: o.carefulInUsdPerM, outUsdPerM: o.carefulOutUsdPerM });
  if (!qPrice) throw new Error(`no price is known for the quick model ${String(o.quickModel).slice(0, 60)}`);
  if (!cPrice) throw new Error("no price is known for the careful model: give --careful-in-usd-per-m and --careful-out-usd-per-m");
  if (!clientFactory && !o.dryRun && process.env.ANTHROPIC_CUSTOM_HEADERS) throw new Error("ANTHROPIC_CUSTOM_HEADERS is set in the environment: unset it first (its headers would go out with every request)");
  if (!clientFactory && !o.dryRun) { try { accessSync(o.keyFile, FS.R_OK); } catch (e) { throw new Error(`--key-file is not a readable file (${e.code ?? "error"})`); } }
  const fx = readFixture(readFileSync(resolve(o.fixture), "utf8"));
  const until = o.until ?? fx.until;
  if (!until) throw new Error("no time to stand at: give --until or the fixture's `until`");
  const db = new DatabaseSync(resolve(o.db), { readOnly: true });
  let report;
  try {
    db.exec("PRAGMA query_only = ON");
    const rows = narrativesAsOf(db, until);
    const store = runLedger(seedStore(rows, o.live ? { live: fx.live, liveAt: until } : {}));
    const { model, posts, missing } = indexOf(db, fx.cases.map((c) => c.mint));
    const clock = { t: until * 1000 }, now = () => clock.t;
    // every request as it went out, with its estimated input (the client's view)
    const sent = [];
    const base = o.dryRun ? dryClientFactory() : clientFactory ?? anthropicClientFactory(o.keyFile);
    const factory = async () => { const c = await base(); return { messages: { create: async (req, opt) => { sent.push({ model: req.model, estIn: estimateInputTokens(req) }); return c.messages.create(req, opt); } } }; };
    const cfg = { on: true, keyFile: o.keyFile ?? null, model: o.carefulModel, inUsdPerM: o.carefulInUsdPerM, outUsdPerM: o.carefulOutUsdPerM, dailyUsd: o.dryRun ? 1e9 : o.maxUsd, minBuyers: 1, images: false, imagePx: 256, refs: false,
      batch: { on: true, model: o.quickModel, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 1e9, carefulAfterS: 86_400, carefulShare: 1 }, quorum: { on: true }, kind: true, live: true, continue: true };
    const nt = new NarrTags({ model, db: store, cfg, posts, images: null, clientFactory: factory, now, perMin: o.dryRun ? 1e6 : o.perMin, hotFillMs: 0, batchFillMs: 0, imgWaitMs: 0, log: quiet });
    if (!nt.on || !nt.quick || !nt.qb || !nt.recall) throw new Error("the tagger did not start with batch, quorum and continuations on");
    // per read, per coin: what its request offered (listed, recalled for it); per request: recalled lines and added input
    const offers = { A: new Map(), B: new Map(), C: new Map() }, reqs = [];
    for (const [role, eng] of [["A", nt.quick], ["B", nt.qb], ["C", nt.engine]]) {
      const tag = eng.tag.bind(eng);
      eng.tag = async (coins, ctx) => {
        const before = eng.stats.requests, r = await tag(coins, ctx);
        if (eng.stats.requests > before && eng.lastOffer) {
          const lo = eng.lastOffer, q = sent[sent.length - 1];
          for (const c of coins) offers[role].set(c.mint, { shown: lo.shown, recalled: [...(lo.recalledFor.get(c.mint) ?? [])] });
          reqs.push({ role, model: eng.model, coins: coins.length, recalledLines: lo.recalled.length, estIn: q?.estIn ?? null, addedLinesShare: q ? addedShare(q.estIn, lo.recalledBytes) : null, addedShare: q ? addedShare(q.estIn, lo.recalledBytes + RULE_BYTES) : null });
        }
        return r;
      };
    }
    const cases = fx.cases.filter((c) => !missing.includes(c.mint));
    const cards = new Map();
    for (const c of cases) if (c.card) { let a = cards.get(c.card); if (!a) cards.set(c.card, a = []); a.push(c.mint); }
    nt.cards([...cards].map(([key, mints]) => ({ key, mints, lead: null, burst: null, title: null, buyers: 0 })));
    for (const c of cases) nt.offer(c.mint, 1_000, { hot: true, group: c.card, recent: 0 });
    print(`continue check${o.dryRun ? " (DRY RUN: nothing is sent to a model)" : ""}: ${cases.length} cases standing at ${new Date(until * 1000).toISOString()}, ${rows.length} narratives existed then${o.live ? `, ${fx.live.length} taken as live` : ""}${missing.length ? `; ${missing.length} case coins not in the database` : ""}; at most $${o.maxUsd}`);
    let steps = 0, stopped = null;
    const spent = () => nt.quick.stats.usd + nt.qb.stats.usd + nt.engine.stats.usd;
    for (; steps < MAX_STEPS; steps++) {
      await nt.pump();
      if (!nt.pending()) break;
      // the run's spend reached --max-usd, or an engine was refused for it (runLedger: one cap for the whole run)
      if ((!o.dryRun && spent() >= o.maxUsd) || nt.quick.capped() || nt.engine.capped() || nt.qb.capped()) { stopped = "max_usd"; break; }
      const p = [nt.quick, nt.qb, nt.engine].map((e) => e.stats.lastError).find((x) => ["auth", "billing", "model_not_found", "bad_request", "no_client"].includes(x));
      if (p) { stopped = p; break; }
      clock.t += 60_000;
    }
    if (!stopped && nt.pending()) stopped = "steps";
    nt.stop();
    const aboutOf = (id) => store.narr.get(id)?.about ?? null, titleOf = (id) => store.narr.get(id)?.title ?? null;
    const target = (e) => e.narrative ?? e.notNarrative ?? e.sameAboutAs;
    const out = fx.cases.map((c) => {
      const t = store.tagGet(c.mint), name = model.mints.get(c.mint) ?? {};
      if (missing.includes(c.mint)) return { mint: c.mint, name: null, symbol: null, expect: c.expect, note: c.note, pass: false, why: "not in the database", final: null };
      const settled = t && !(t.qs === Q.PENDING || t.qs === Q.UNSURE), final = settled ? t.narrativeId ?? null : null;
      const j = t ? judge(c.expect, final, aboutOf) : { pass: false, why: "not read" };
      const off = (role) => { const x = offers[role].get(c.mint); return x ? { offered: x.shown.has(target(c.expect)) || x.recalled.includes(target(c.expect)), recalled: x.recalled } : null; };
      return { mint: c.mint, name: name.name ?? null, symbol: name.symbol ?? null, card: c.card, expect: c.expect, note: c.note, pass: j.pass, why: j.why,
        final: final == null ? null : { id: final, title: titleOf(final), about: aboutOf(final) }, state: !t ? "unread" : t.qs === Q.PENDING ? "pending" : t.qs === Q.UNSURE ? "unsure" : t.qs === Q.CAREFUL ? "careful" : t.qs === Q.AGREED ? "agreed" : "filed",
        reads: { A: off("A"), B: off("B"), C: off("C") } };
    });
    const narrCases = out.filter((r) => r.expect.narrative != null), notCases = out.filter((r) => r.expect.notNarrative != null), aboutCases = out.filter((r) => r.expect.sameAboutAs != null);
    const shares = reqs.map((r) => r.addedShare).filter((x) => x != null), lineShares = reqs.map((r) => r.addedLinesShare).filter((x) => x != null);
    const usdOf = (e) => e.stats.usd;
    const marks = passMarks({ narr: narrCases, not: notCases, about: aboutCases, shares, lineShares });
    const c = nt.snapshot().continue;
    report = {
      at: new Date().toISOString(), dryRun: !!o.dryRun, until, live: !!o.live, liveIds: o.live ? fx.live : [], narrativesThen: rows.length, steps, stopped, maxUsd: o.maxUsd,
      models: { A: o.quickModel, B: o.quickModel, C: o.carefulModel },
      spend: { A: usdOf(nt.quick), B: usdOf(nt.qb), C: usdOf(nt.engine), total: usdOf(nt.quick) + usdOf(nt.qb) + usdOf(nt.engine) },
      requests: { A: nt.quick.stats.requests, B: nt.qb.stats.requests, C: nt.engine.stats.requests },
      passed: out.filter((r) => r.pass).length, cases: out.length, marks,
      continue: { recalledLines: c.recalledLines, coinsWithRecall: c.coinsWithRecall, recalledJoins: c.recalledJoins, contRefused: c.contRefused, oldJoins: c.oldJoins, agreeRefused: c.agreeRefused, index: c.index },
      perRequest: reqs, rows: out,
    };
  } finally { db.close(); }
  mkdirSync(resolve(o.out), { recursive: true });
  const jf = join(resolve(o.out), "continue.json"), mf = join(resolve(o.out), "continue.md");
  writeFileSync(jf, JSON.stringify(report, null, 1));
  writeFileSync(mf, markdown(report));
  for (const l of markdown(report).split("\n").filter((l) => l.startsWith("- "))) print(l.slice(2));
  print(`written: ${jf} and ${mf}`);
  return report;
}

const pct = (x) => (x == null ? "-" : `${(x * 100).toFixed(1)} %`);
const usd = (x) => (x == null ? "-" : `$${Number(x).toFixed(4)}`);
const exp = (e) => (e.narrative != null ? `#${e.narrative}` : e.notNarrative != null ? `not #${e.notNarrative}` : `same about as #${e.sameAboutAs}`);
const met = (p) => (p == null ? " (no cases)" : p ? " (met)" : " (NOT met)");
/** The short markdown of a report. */
export function markdown(r) {
  const m = r.marks;
  return [
    `# Continue check${r.dryRun ? " (dry run: no model was asked, the verdicts are meaningless)" : ""}`,
    "",
    `- ${r.passed} of ${r.cases} cases pass, standing at ${new Date(r.until * 1000).toISOString()} (${r.narrativesThen} narratives existed then${r.live ? `; live: ${r.liveIds.map((x) => `#${x}`).join(", ") || "none"}` : ""})${r.stopped ? `; stopped early: ${r.stopped}` : ""}`,
    `- pass marks: ${m.allMet ? "all met" : "NOT all met"}`,
    `- expected story offered (listed or recalled) in every read the coin had: ${m.offered.offeredInEveryRead} of ${m.offered.cases}, mark: all${met(m.offered.pass)}; in the first read: ${m.offered.offeredInA} of ${m.offered.cases}`,
    `- filed under the expected story: ${m.filed.passed} of ${m.filed.cases}, mark: at least ${m.filed.need}${met(m.filed.pass)}`,
    `- notNarrative violations: ${m.notNarrative.violations} of ${m.notNarrative.cases}, mark: none${met(m.notNarrative.pass)}; same about, another story: ${m.sameAbout.passed} of ${m.sameAbout.cases}`,
    `- added input a request (recalled lines and the rule text): mean ${pct(m.addedInput.mean)}, max ${pct(m.addedInput.max)} over ${m.addedInput.requests} requests (lines only: mean ${pct(m.addedInput.linesOnlyMean)}, max ${pct(m.addedInput.linesOnlyMax)}); mark: under ${pct(m.addedInput.under)}${m.addedInput.pass == null ? "" : met(m.addedInput.pass)}`,
    `- recalled lines ${r.continue.recalledLines} for ${r.continue.coinsWithRecall} coins; joins to a recalled story ${r.continue.recalledJoins}, to an old story ${r.continue.oldJoins}; refused by the guard ${r.continue.contRefused} (at the agreement ${r.continue.agreeRefused})`,
    `- requests A ${r.requests.A}, B ${r.requests.B}, C ${r.requests.C}; spent A ${usd(r.spend.A)}, B ${usd(r.spend.B)}, C ${usd(r.spend.C)}, total ${usd(r.spend.total)} of ${usd(r.maxUsd)}`,
    "",
    "| case | coin | expect | filed under | state | pass | offered A/B/C | recalled in A |",
    "|---|---|---|---|---|---|---|---|",
    ...r.rows.map((x, i) => `| ${i + 1} | ${cleanText(x.symbol ?? x.mint.slice(0, 6), 20)} | ${exp(x.expect)} | ${x.final ? `#${x.final.id} ${cleanText(x.final.title, 40)}` : "-"} | ${x.state ?? "-"} | ${x.pass ? "yes" : `no (${x.why})`} | ${["A", "B", "C"].map((k) => (x.reads?.[k] == null ? "-" : x.reads[k].offered ? "y" : "n")).join("/")} | ${x.reads?.A?.recalled?.map((n) => `#${n}`).join(" ") || "-"} |`),
    "",
    "## Requests",
    ...r.perRequest.map((q, i) => `- ${i + 1}. ${q.role} (${q.model}): ${q.coins} coins, ${q.recalledLines} recalled lines, about ${q.estIn ?? "-"} input tokens, added ${pct(q.addedShare)} (lines ${pct(q.addedLinesShare)})`),
    "",
    "The grouping is a language model's reading of public coin text; it says nothing about any coin's price.",
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`continue-check: ${e.message}`); process.exit(2); }
  runCheck(opts).then(() => process.exit(0), (e) => { console.error(`continue-check: ${String(e?.message ?? e).slice(0, 300)}`); process.exit(1); });
}
