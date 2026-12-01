#!/usr/bin/env node
// Per-coin filing times of the narrative tagger (NARRATIVE_TIMING=on, docs/TAG-SPEED-SPEC.md, lib/tag-timing.mjs): how
// long a busy new coin waits from its 5th buyer to its first read, to being filed under a story, and to being shown
// grouped on Discover. Reads the server's sqlite file READ-ONLY (table `tag_timing`, and `trades` for buyer times the
// server did not note); writes nothing anywhere. A measurement for the owner, for the pass marks of the spec.
//
//   node scripts/tag-timing.mjs --db <DATA_DIR>/spore.sqlite [--since <iso>] [--until <iso>] [--json]
//
// Rows are those first written in [since, until) (default: the last 24 h up to now). A row whose b5_at / b10_at is null
// (a coin older than the held hour when it was offered, or offered off the snapshot) gets them from its stored trades:
// the 5th / 10th distinct wallet with a $1+ buy, by trade time (the trades kept: a busy coin's oldest rows may be trimmed,
// then they stay null). Per span (b5 -> first_done, b5 -> filed, first_done -> second_done, second_done -> filed,
// b5 -> shown): n and p25 / p50 / p75 / p90 in seconds (nearest rank), overall, by outcome and by offer path.
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The spans reported: [name, from field, to field]. */
export const SPANS = Object.freeze([
  ["b5->first_done", "b5_at", "first_done"],
  ["b5->filed", "b5_at", "filed_at"],
  ["first_done->second_done", "first_done", "second_done"],
  ["second_done->filed", "second_done", "filed_at"],
  ["b5->shown", "b5_at", "shown_at"],
]);
export const PCTS = Object.freeze([0.25, 0.5, 0.75, 0.9]);

/** Nearest-rank percentile `p` of sorted numbers `a`, or null when empty. */
export function pctOf(a, p) { return a.length ? a[Math.min(a.length - 1, Math.max(0, Math.ceil(p * a.length) - 1))] : null; }

/** `{ n, p25, p50, p75, p90 }` (seconds, one decimal) of the spans `ms` (ms). */
export function stats(ms) {
  const a = ms.map((x) => x / 1000).sort((x, y) => x - y), r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
  return { n: a.length, p25: r1(pctOf(a, 0.25)), p50: r1(pctOf(a, 0.5)), p75: r1(pctOf(a, 0.75)), p90: r1(pctOf(a, 0.9)) };
}

/** Per span, the stats over `rows` (rows lacking either end are left out of that span). */
export function spanTable(rows) {
  return Object.fromEntries(SPANS.map(([name, a, b]) => [name, stats(rows.filter((r) => r[a] != null && r[b] != null).map((r) => Number(r[b]) - Number(r[a])))]));
}

/**
 * The report of `rows` (tag_timing rows, snake_case): counts (rows, with each field, by outcome and offer path), the span
 * table overall, by outcome (null: "open", not decided yet) and by offer path (null: "none", e.g. shown only).
 */
export function timingReport(rows) {
  const by = (f) => { const m = new Map(); for (const r of rows) { const k = f(r); let l = m.get(k); if (!l) m.set(k, l = []); l.push(r); } return m; };
  const outcomes = by((r) => r.outcome ?? "open"), offers = by((r) => r.offer ?? "none");
  const count = (m) => Object.fromEntries([...m].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, l]) => [k, l.length]));
  const fields = ["b5_at", "b10_at", "offered_at", "first_sent", "first_done", "second_sent", "second_done", "careful_sent", "careful_done", "filed_at", "shown_at"];
  return {
    rows: rows.length,
    withField: Object.fromEntries(fields.map((f) => [f, rows.filter((r) => r[f] != null).length])),
    byOutcome: count(outcomes), byOffer: count(offers),
    spans: { all: spanTable(rows), ...Object.fromEntries([...outcomes].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, l]) => [`outcome:${k}`, spanTable(l)])), ...Object.fromEntries([...offers].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, l]) => [`offer:${k}`, spanTable(l)])) },
  };
}

/** Fills each row's null b5_at / b10_at from `trades` (the 5th / 10th distinct $1+ buyer by time; unix s there, ms here). How many rows were filled. */
export function fillBuyers(db, rows) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trades'").get()) return 0;
  const q = db.prepare("SELECT user, MIN(time) AS t FROM trades WHERE mint = ? AND is_buy = 1 AND value_usd >= 1 GROUP BY user ORDER BY t LIMIT 10");
  let n = 0;
  for (const r of rows) {
    if (r.b5_at != null && r.b10_at != null) continue;
    const ts = q.all(r.mint).map((x) => Number(x.t));
    let did = false;
    if (r.b5_at == null && ts.length >= 5) { r.b5_at = ts[4] * 1000; did = true; }
    if (r.b10_at == null && ts.length >= 10) { r.b10_at = ts[9] * 1000; did = true; }
    if (did) n++;
  }
  return n;
}

export function parseArgs(argv, nowMs = Date.now()) {
  const o = { json: false, since: null, until: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") { o.json = true; continue; }
    const v = argv[++i];
    if (v == null || v === "") throw new Error(`${String(a).slice(0, 40)} needs a value`);
    if (a === "--db") o.db = v;
    else if (a === "--since" || a === "--until") { const t = Date.parse(v); if (!Number.isFinite(t)) throw new Error(`${a} must be an ISO time`); o[a.slice(2)] = t; }
    else throw new Error(`unknown option ${String(a).slice(0, 40)}`);
  }
  if (!o.db) throw new Error("--db <path to the server's sqlite file> is required");
  o.until ??= nowMs;
  o.since ??= o.until - 86_400_000;
  if (!(o.since < o.until)) throw new Error("--since must be before --until");
  return o;
}

/** Reads the rows first written in [since, until) from a read-only database, fills buyer times from trades, returns the report. */
export function readTiming(dbPath, { since, until }) {
  const db = new DatabaseSync(resolve(dbPath), { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON");
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tag_timing'").get()) throw new Error("this database has no tag_timing table (the server has not run with NARRATIVE_TIMING=on yet)");
    const rows = db.prepare("SELECT * FROM tag_timing WHERE at >= ? AND at < ? ORDER BY at").all(since, until).map((r) => ({ ...r }));
    const filled = fillBuyers(db, rows);
    return { since: new Date(since).toISOString(), until: new Date(until).toISOString(), buyersFromTrades: filled, ...timingReport(rows) };
  } finally { db.close(); }
}

/** The short text table of a report. */
export function textOf(r) {
  const out = [`tag timing: ${r.rows} coins first noted ${r.since} .. ${r.until}; buyer times filled from trades for ${r.buyersFromTrades}`,
    `outcomes: ${Object.entries(r.byOutcome).map(([k, n]) => `${k} ${n}`).join(", ") || "-"}; offered by: ${Object.entries(r.byOffer).map(([k, n]) => `${k} ${n}`).join(", ") || "-"}`,
    "", ["group", "span", "n", "p25 s", "p50 s", "p75 s", "p90 s"].join("\t")];
  const f = (x) => (x == null ? "-" : String(x));
  for (const [g, t] of Object.entries(r.spans)) for (const [name, s] of Object.entries(t)) if (s.n) out.push([g, name, s.n, f(s.p25), f(s.p50), f(s.p75), f(s.p90)].join("\t"));
  return out.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const o = parseArgs(process.argv.slice(2)), r = readTiming(o.db, o);
    console.log(o.json ? JSON.stringify(r, null, 2) : textOf(r));
  } catch (e) { console.error(`tag-timing: ${e.message}`); process.exit(1); }
}
