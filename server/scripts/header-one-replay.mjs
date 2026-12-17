#!/usr/bin/env node
// HEADER_ONE, replayed: a LOG-ONLY tool the owner (or the coordinator) runs by hand before HEADER_ONE goes on. It reads
// the stored X posts (x_posts, state 'ok', fetched in the last --days days) and the descriptions of the coins launched in
// those days from the server's sqlite file, opened READ-ONLY and query-only (nothing here holds a write statement), and
// runs each text through the OLD picker and the NEW one, exactly as the server does:
// - old: the New list's live ladder for that text alone (lib/coin-lines.mjs loreLine `ownOnly`, LORE_FALLBACK=on: the
//   lore quote, sentences that may not be quoted left out) and, as a second column, Trending's quote (lib/post-lines.mjs
//   quoteText, a picture description refused);
// - new: the same ladder with the one picker (loreLine `one`, lib/coin-lines.mjs headerQuote).
// A post is read with the names of a coin launched in those days that links it (else with no coin names); a description
// with its own coin's. Rows are read one at a time (statement iterate), never the whole file into memory; the examples
// are random samples of 40 (reservoir, --seed). No network, no model, nothing written but the --out file.
//
//   node scripts/header-one-replay.mjs --out <file.json> [--db <DATA_DIR>/spore.sqlite] [--days 7] [--seed 1]
//
// --db defaults to DATA_DIR/spore.sqlite (DATA_DIR from the environment, else server/data, as the server finds it).
// The JSON: { at, db, days, since, totals: { posts, descriptions } (each { texts, oldQuote, newQuote, gained, lost,
// changed, same, trendingOld, trendingGained }), reasons: { posts, descriptions } (why the old picker gave the gained
// ones nothing: caps, wordList, colon, cutByLink, picture, promise, other), tiers (the new quotes by tier: 0 clean, 1
// ranked lower for a colon, a link cut or two words, 2 for a list word, a picture or a promise), examples: { gained,
// changed, lost } (40 random each: { kind, id | mint, name, symbol, text, old, new, reason }) }.
import { DatabaseSync } from "node:sqlite";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loreLine, quoteRefusal, lineVisual } from "../lib/coin-lines.mjs";
import { quoteText } from "../lib/post-lines.mjs";
import { postOf } from "../lib/narrative.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SAMPLE = 40, TEXT_MAX = 600;

/** The command line: `{ db, out, days, seed }`; throws with a plain message for a missing or bad value. */
export function parseArgs(argv, env = process.env) {
  const o = { db: null, out: null, days: 7, seed: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--db") { o.db = v; i++; } else if (a === "--out") { o.out = v; i++; } else if (a === "--days") { o.days = Number(v); i++; } else if (a === "--seed") { o.seed = Number(v); i++; } else throw new Error(`unknown argument ${a}`);
  }
  if (!o.out) throw new Error("--out <report.json> is required");
  if (!Number.isFinite(o.days) || o.days <= 0 || o.days > 60) throw new Error("--days must be a number from 1 to 60");
  if (!Number.isInteger(o.seed)) throw new Error("--seed must be an integer");
  o.db = resolve(o.db ?? join(env.DATA_DIR || join(here, "..", "data"), "spore.sqlite"));
  o.out = resolve(o.out);
  return o;
}

/** A small seeded random source (mulberry32), so a run's samples can be drawn again. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** A reservoir of at most `n` items. */
function reservoir(n, rand) {
  const items = [];
  let seen = 0;
  return { add(x) { seen++; if (items.length < n) items.push(x); else { const j = Math.floor(rand() * seen); if (j < n) items[j] = x; } }, get items() { return items; }, get seen() { return seen; } };
}
const REASONS = ["caps", "wordList", "colon", "cutByLink", "picture", "promise", "other"];
const counts = () => ({ texts: 0, oldQuote: 0, newQuote: 0, gained: 0, lost: 0, changed: 0, same: 0, trendingOld: 0, trendingGained: 0 });

/**
 * One text through both pickers: `{ old, new, trending }` (the quoted words, or null). `field`: "post" or "description"
 * (a description may be two words, as on the server).
 */
export function compare(text, coin, field) {
  const f = { name: coin?.name ?? null, symbol: coin?.symbol ?? null, [field]: text };
  const old = loreLine(f, { ownOnly: true })?.line ?? null;
  const got = loreLine(f, { ownOnly: true, one: true }), nu = got?.line ?? null;
  const coins = [{ name: coin?.name ?? "", symbol: coin?.symbol ?? "" }];
  let trending = null;
  try { const q = quoteText(text, coins); trending = q && !lineVisual(q) ? q : null; } catch { trending = null; }
  return { old: old?.quote === true ? old.happened : null, new: nu?.quote === true ? nu.happened : null, tier: Number.isInteger(got?.tier) ? got.tier : null, trending };
}

/** The replay over an open read-only database `db`; returns the report (without `at` / `db`). */
export function replay(db, { days = 7, seed = 1, nowS = Math.floor(Date.now() / 1000) } = {}) {
  const since = nowS - Math.round(days * 86_400), rand = rng(seed);
  const totals = { posts: counts(), descriptions: counts() };
  const reasons = { posts: Object.fromEntries(REASONS.map((k) => [k, 0])), descriptions: Object.fromEntries(REASONS.map((k) => [k, 0])) };
  const tiers = { 0: 0, 1: 0, 2: 0, 3: 0 };
  const ex = { gained: reservoir(SAMPLE, rand), changed: reservoir(SAMPLE, rand), lost: reservoir(SAMPLE, rand) };
  const note = (kind, key, coin, text, r) => {
    const T = totals[kind === "post" ? "posts" : "descriptions"], R = reasons[kind === "post" ? "posts" : "descriptions"];
    T.texts++;
    if (r.old) T.oldQuote++;
    if (r.new) T.newQuote++;
    if (r.trending) T.trendingOld++;
    if (!r.trending && r.new) T.trendingGained++;
    const base = { kind, ...key, name: coin?.name ?? null, symbol: coin?.symbol ?? null, text: String(text).slice(0, TEXT_MAX), old: r.old, new: r.new };
    if (!r.old && r.new) { T.gained++; const why = quoteRefusal(text, [{ name: coin?.name ?? "", symbol: coin?.symbol ?? "" }]); R[why]++; ex.gained.add({ ...base, reason: why }); }
    else if (r.old && !r.new) { T.lost++; ex.lost.add({ ...base, reason: null }); }
    else if (r.old && r.new && r.old !== r.new) { T.changed++; ex.changed.add({ ...base, reason: "ranked" }); }
    else T.same++;
  };
  // the coins launched in those days, one row at a time: each description, and which post a coin links
  const coinOfPost = new Map();
  const coinsQ = db.prepare(`SELECT c.mint AS mint, m.name AS name, m.symbol AS symbol, me.description AS description, me.twitter AS twitter, me.website AS website
    FROM coins c JOIN mints m ON m.mint = c.mint LEFT JOIN meta me ON me.uri = m.uri WHERE c.created_at >= ?`);
  for (const row of coinsQ.iterate(since)) {
    const coin = { name: row.name ?? null, symbol: row.symbol ?? null };
    let id = null;
    try { id = postOf({ twitter: row.twitter, website: row.website }); } catch { id = null; }
    if (id && !coinOfPost.has(id)) coinOfPost.set(id, coin);
    if (typeof row.description === "string" && /[\p{L}\p{N}]/u.test(row.description)) {
      const r = compare(row.description, coin, "description");
      note("description", { mint: row.mint }, coin, row.description, r);
      if (r.new && r.tier != null) tiers[r.tier]++;
    }
  }
  const postsQ = db.prepare("SELECT id, handle, text FROM x_posts WHERE state = 'ok' AND fetched_at >= ? AND text IS NOT NULL");
  for (const row of postsQ.iterate(since)) {
    const coin = coinOfPost.get(String(row.id)) ?? null;
    const r = compare(row.text, coin, "post");
    note("post", { id: String(row.id), handle: row.handle ?? null }, coin, row.text, r);
    if (r.new && r.tier != null) tiers[r.tier]++;
  }
  return { days, since, totals, reasons, tiers, examples: { gained: ex.gained.items, changed: ex.changed.items, lost: ex.lost.items } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`header-one-replay: ${e.message}`); process.exit(2); }
  if (!existsSync(o.db)) { console.error(`header-one-replay: no database at ${o.db} (set DATA_DIR or --db)`); process.exit(2); }
  const db = new DatabaseSync(o.db, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON");
    const report = { at: new Date().toISOString(), db: o.db, ...replay(db, { days: o.days, seed: o.seed }) };
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, `${JSON.stringify(report, null, 2)}\n`);
    const t = report.totals;
    for (const k of ["posts", "descriptions"]) console.log(`${k}: ${t[k].texts} texts, old quote ${t[k].oldQuote}, new quote ${t[k].newQuote}, gained ${t[k].gained}, lost ${t[k].lost}, changed ${t[k].changed} (Trending's old quote ${t[k].trendingOld}, gained over it ${t[k].trendingGained}); gained by reason ${JSON.stringify(report.reasons[k])}`);
    console.log(`new quotes by tier ${JSON.stringify(report.tiers)}; report written to ${o.out}`);
  } catch (e) { console.error(`header-one-replay: ${e.message}`); process.exitCode = 1; }
  finally { db.close(); }
}
