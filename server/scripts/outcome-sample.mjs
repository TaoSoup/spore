#!/usr/bin/env node
// Outcome log hand check (OUTCOME_LOG, lib/outcome-log.mjs; smart-filter S2 + S3 pass bars): a read-only sample of
// recorded rows to set beside the coin's chart. Never run by the server; the database is opened read-only.
//
//   node --disable-warning=ExperimentalWarning scripts/outcome-sample.mjs --db <spore.sqlite> --n 50 --out <file.json> [--seed 1] [--days 90] [--dead 0] [--closed]
//
// Rows are spread evenly over the surfaces (new, trending, story; a surface with fewer rows gives its share to the
// others), each by a seeded reservoir. `--dead N` adds N rows flagged dead (the 20-row dead check). `--closed` samples
// closed rows only. Each row: mint, symbol, surface, entry time (UTC) and cap, the checkpoints (best so far / multiple
// then, null = late or not reached yet), peak and when (minutes after entry), the dips, 2x / 5x / 10x times, dead with
// its inputs, migration, the snapshot keys, the coin page, and empty `verdict` fields to fill in.
// Pass bars: entry cap within 5 %, peak within 10 % and its time within 2 min on 95+ of 100; 18+ of 20 dead rows agree
// with the chart; 0 of 50 snapshots hold data from after the entry.
import { DatabaseSync } from "node:sqlite";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SURFACES, CP_MIN } from "../lib/outcome-log.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** `{ db, out, n, seed, days, dead, closed }` from argv; throws with a plain message for a missing or bad value. */
export function parseArgs(argv, env = process.env) {
  const o = { db: null, out: null, n: 50, seed: 1, days: 90, dead: 0, closed: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--db") { o.db = v; i++; } else if (a === "--out") { o.out = v; i++; } else if (a === "--n") { o.n = Number(v); i++; } else if (a === "--seed") { o.seed = Number(v); i++; }
    else if (a === "--days") { o.days = Number(v); i++; } else if (a === "--dead") { o.dead = Number(v); i++; } else if (a === "--closed") o.closed = true; else throw new Error(`unknown argument ${a}`);
  }
  if (!o.out) throw new Error("--out <file.json> is required");
  if (!Number.isInteger(o.n) || o.n < 1 || o.n > 5_000) throw new Error("--n must be an integer from 1 to 5000");
  if (!Number.isInteger(o.dead) || o.dead < 0 || o.dead > 5_000) throw new Error("--dead must be an integer from 0 to 5000");
  if (!Number.isFinite(o.days) || o.days <= 0 || o.days > 365) throw new Error("--days must be a number above 0 and at most 365");
  if (!Number.isInteger(o.seed)) throw new Error("--seed must be an integer");
  o.db = resolve(o.db ?? join(env.DATA_DIR || join(here, "..", "data"), "spore.sqlite"));
  o.out = resolve(o.out);
  return o;
}

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function reservoir(n, rand) {
  const items = [];
  let seen = 0;
  return { add(x) { seen++; if (items.length < n) items.push(x); else { const j = Math.floor(rand() * seen); if (j < n) items[j] = x; } }, get items() { return items; } };
}
/** `n` split over the surfaces by their row counts: an even share, a short surface's rest to the others. */
export function shares(n, counts) {
  const out = Object.fromEntries(Object.keys(counts).map((k) => [k, 0]));
  let left = n, open = Object.keys(counts).filter((k) => counts[k] > 0);
  while (left > 0 && open.length) {
    const each = Math.max(1, Math.floor(left / open.length));
    for (const k of [...open]) { if (left <= 0) break; const take = Math.min(each, counts[k] - out[k], left); out[k] += take; left -= take; if (out[k] >= counts[k]) open = open.filter((x) => x !== k); }
  }
  return out;
}
const iso = (ms) => (ms == null || ms === 0 ? ms : new Date(ms).toISOString());
const after = (ms, from) => (ms == null || ms === 0 ? ms : Math.round(((ms - from) / 60_000) * 10) / 10);
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** One stored row as the hand-check item. */
export function itemOf(r, symbolOf = () => null, snapOf = () => null) {
  const cps = {};
  for (const m of CP_MIN) if (r[`b${m}`] !== undefined) cps[m >= 60 ? `${m / 60}h` : `${m}m`] = { best: r[`b${m}`], then: r[`l${m}`] };
  const snap = parse(r.snap ?? snapOf(r.mint, r.surface)); // the JSON lives in outcome_snaps
  return {
    mint: r.mint, symbol: symbolOf(r.mint), surface: r.surface, page: `/coin/${r.mint}`,
    entry: { at: iso(r.entry_at), mcap: r.entry_mcap, px: r.entry_px, shownMcap: r.shown_mcap, lagMs: r.lag_ms },
    checkpoints: cps,
    depth: r.depth ?? null, quoteMint: r.quote_mint ?? null,
    ownPeak: r.peak_q != null ? { mult: r.peak_q, at: iso(r.peak_q_at), minAfter: after(r.peak_q_at, r.entry_at) } : null, // judge depth > 0 rows on this
    peak: { mult: r.peak, at: iso(r.peak_at), minAfter: after(r.peak_at, r.entry_at), mcap: r.peak != null && r.entry_mcap != null ? Math.round(r.peak * r.entry_mcap) : null },
    dip: { beforePeak: r.dip_pre, overall: r.dip_all, overallAt: iso(r.dip_all_at) },
    firstX: { x2: after(r.t2, r.entry_at), x5: after(r.t5, r.entry_at), x10: after(r.t10, r.entry_at) },
    dead: r.dead_at != null ? { at: iso(r.dead_at), minAfter: after(r.dead_at, r.entry_at), mcap: r.dead_mcap, heldPct: r.dead_held_pct, holders: r.dead_holders, quietMin: r.dead_quiet_min } : null,
    completeAt: iso(r.complete_at), migratedAt: iso(r.migrated_at), poolFeed: r.pool_feed, gaps: r.gaps, closed: !!r.closed,
    trades: { buys: r.buys, sells: r.sells, buyUsd: r.buy_usd, sellUsd: r.sell_usd },
    snap: snap ? { at: iso(snap.at), keys: Object.keys(snap) } : null, snapAtEntry: snap ? snap.at === r.entry_at : null,
    verdict: { entry: "", peak: "", dead: "", snap: "" },
  };
}

/** The whole sample as an object (tests call this with an opened database). */
export function sample(db, { n = 50, seed = 1, days = 90, dead = 0, closed = false, now = Date.now() } = {}) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outcome_rows'").get()) throw new Error("no outcome_rows table: OUTCOME_LOG never ran on this database");
  const since = now - days * 86_400_000, cl = closed ? " AND closed = 1" : "";
  const counts = Object.fromEntries(SURFACES.map((s) => [s, 0]));
  for (const r of db.prepare(`SELECT surface, count(*) AS n FROM outcome_rows WHERE entry_at >= ?${cl} GROUP BY surface`).all(since)) if (r.surface in counts) counts[r.surface] = Number(r.n);
  const rand = rng(seed), want = shares(n, counts), rows = [];
  const it = db.prepare(`SELECT * FROM outcome_rows WHERE surface = ? AND entry_at >= ?${cl}`);
  for (const s of SURFACES) { if (!want[s]) continue; const res = reservoir(want[s], rand); for (const r of it.iterate(s, since)) res.add(r); rows.push(...res.items); }
  const deadRes = reservoir(dead, rand);
  if (dead > 0) for (const r of db.prepare(`SELECT * FROM outcome_rows WHERE dead_at IS NOT NULL AND entry_at >= ?${cl}`).iterate(since)) deadRes.add(r);
  const symQ = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mints'").get() ? db.prepare("SELECT symbol FROM mints WHERE mint = ?") : null;
  const symbolOf = (m) => symQ?.get(m)?.symbol ?? null;
  const snapQ = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outcome_snaps'").get() ? db.prepare("SELECT snap FROM outcome_snaps WHERE mint = ? AND surface = ?") : null;
  const snapOf = (m, s) => snapQ?.get(m, s)?.snap ?? null;
  const all = db.prepare(`SELECT count(*) AS n, sum(closed) AS c, sum(dead_at IS NOT NULL) AS d, sum(migrated_at IS NOT NULL) AS m FROM outcome_rows WHERE entry_at >= ?`).get(since);
  return {
    db: null, at: now, days, seed, n, counts, wanted: want, totals: { rows: Number(all.n), closed: Number(all.c ?? 0), dead: Number(all.d ?? 0), migrated: Number(all.m ?? 0) },
    passBars: { rows: "entry cap within 5%, peak within 10% and peak time within 2 min on 95+ of 100 (depth > 0 rows: ownPeak, in the coin's own quote units)", dead: "18+ of 20 dead rows agree with the chart", snap: "0 of 50 snapshots with data from after the entry" },
    rows: rows.map((r) => itemOf(r, symbolOf, snapOf)), dead: deadRes.items.map((r) => itemOf(r, symbolOf, snapOf)),
  };
}

export function main(argv, { log = console, now = Date.now } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log.error(`outcome-sample: ${e.message}`); return 2; }
  let db;
  try {
    db = new DatabaseSync(o.db, { readOnly: true });
    const rep = sample(db, { n: o.n, seed: o.seed, days: o.days, dead: o.dead, closed: o.closed, now: now() });
    rep.db = o.db;
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, JSON.stringify(rep, null, 2));
    log.log(`outcome-sample: ${rep.rows.length} rows (${SURFACES.map((s) => `${s} ${rep.wanted[s]}/${rep.counts[s]}`).join(", ")}), dead ${rep.dead.length}/${rep.totals.dead} → ${o.out}`);
    return 0;
  } catch (e) { log.error(`outcome-sample: ${String(e?.message ?? e).slice(0, 300)}`); return 1; }
  finally { try { db?.close(); } catch { /* closed */ } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
