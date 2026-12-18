#!/usr/bin/env node
// Story index undo (STORY_INDEX, lib/story-index.mjs): undoes join rows of the shadow story index by rule or by id, and
// rebuilds membership from the live join rows. Never run by the server.
//
//   node --disable-warning=ExperimentalWarning scripts/story-undo.mjs --db <spore.sqlite> (--rule <rule> [--since <ms>] | --id <n>) [--recompute] [--apply]
//   node --disable-warning=ExperimentalWarning scripts/story-undo.mjs --db <spore.sqlite> --recompute [--apply]
//
// Dry run (the default): the file is opened read-only; it prints how many join rows, launches and stories the undo would
// touch (and with --recompute how many memberships would change). --apply: refused while a server answers on
// localhost:8793 (stop it first: the server holds the index in memory and would write over it). Each undone row gets
// undone_at, the keys it registered are deleted, its launch goes back to its latest live join row (or leaves the index),
// and the stories touched are counted again (lib/story-index.mjs undoJoins); --recompute then rebuilds sx_members from
// the live join rows (recomputeMembers). Only sx_ tables are written.
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Db } from "../lib/db.mjs";
import { undoJoins, recomputeMembers, RULES } from "../lib/story-index.mjs";
import { LOGO_RULES } from "../lib/story-logo.mjs";
import { serverUp } from "./narrative-merge.mjs";

/** `{ db, rule, id, since, recompute, apply }` from argv; throws on a missing or bad value. */
export function parseArgs(argv) {
  const o = { db: null, rule: null, id: null, since: 0, recompute: false, apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (a === "--recompute") o.recompute = true;
    else if (a === "--db") o.db = argv[++i] ?? null;
    else if (a === "--rule") o.rule = argv[++i] ?? null;
    else if (a === "--id") o.id = Number(argv[++i]);
    else if (a === "--since") o.since = Number(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.db) throw new Error("--db <path> is needed");
  if (o.rule != null && ![...RULES, "start", ...LOGO_RULES].includes(o.rule)) throw new Error(`--rule must be one of ${[...RULES, "start", ...LOGO_RULES].join(", ")}`);
  if (o.id != null && (!Number.isInteger(o.id) || o.id <= 0)) throw new Error("--id must be a join row id");
  if (!Number.isFinite(o.since) || o.since < 0) throw new Error("--since must be a time in ms");
  if (o.rule == null && o.id == null && !o.recompute) throw new Error("--rule, --id or --recompute is needed");
  if (o.rule != null && o.id != null) throw new Error("--rule or --id, not both");
  return o;
}

/** The read-only statements undoJoins / recomputeMembers use in a dry run (they write nothing then). */
function readOnlyDb(file) {
  const raw = new DatabaseSync(file, { readOnly: true });
  const p = (sql) => raw.prepare(sql);
  const q = {
    joinGet: p("SELECT * FROM sx_joins WHERE id = ?"),
    joinsByRule: p("SELECT * FROM sx_joins WHERE rule = ? AND kind = 'join' AND at >= ? AND undone_at IS NULL AND id > ? ORDER BY id LIMIT ?"),
    joinMints: p("SELECT DISTINCT mint FROM sx_joins WHERE mint > ? ORDER BY mint LIMIT ?"),
    joinLive: p("SELECT * FROM sx_joins WHERE mint = ? AND kind = 'join' AND undone_at IS NULL ORDER BY id DESC LIMIT 1"),
    memberGet: p("SELECT * FROM sx_members WHERE mint = ?"),
    joinsVia: p("SELECT * FROM sx_joins WHERE via_join = ? AND kind IN ('join', 'key') AND undone_at IS NULL LIMIT 5000"),
    keyRowsOf: p("SELECT * FROM sx_joins WHERE mint = ? AND story_id = ? AND kind = 'key' AND undone_at IS NULL"),
  };
  return { raw, ensureStoryIndex: () => q, transaction: (fn) => fn(), close: () => raw.close() };
}

/** The whole run; returns the exit code. `fetchImpl` and `log` injectable (tests). */
export async function main(argv, { fetchImpl = globalThis.fetch, log = console, now = Date.now } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log.error(`story-undo: ${e.message}`); return 2; }
  const file = resolve(o.db);
  if (!o.apply) {
    let db;
    try {
      db = readOnlyDb(file);
      if (o.rule != null || o.id != null) log.log(`would undo: ${JSON.stringify(undoJoins(db, { rule: o.rule, id: o.id, since: o.since, apply: false }))}`);
      if (o.recompute) log.log(`recompute would change: ${JSON.stringify(recomputeMembers(db, { apply: false }))}`);
    } catch (e) { log.error(`story-undo: ${String(e?.message ?? e).slice(0, 300)}`); return 1; }
    finally { try { db?.close(); } catch { /* closed */ } }
    log.log("dry run: nothing was written (add --apply)");
    return 0;
  }
  if (await serverUp(fetchImpl)) { log.error("story-undo: a server answers on localhost:8793; stop it first (it holds the story index in memory). Nothing was written."); return 3; }
  const db = new Db(file, { rebuild: false });
  try {
    if (o.rule != null || o.id != null) log.log(`undone: ${JSON.stringify(undoJoins(db, { rule: o.rule, id: o.id, since: o.since, apply: true, now: now() }))}`);
    if (o.recompute) log.log(`recomputed: ${JSON.stringify(recomputeMembers(db, { apply: true }))}`);
  } catch (e) { log.error(`story-undo: ${String(e?.message ?? e).slice(0, 300)}`); return 1; }
  finally { db.close(); }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`story-undo: ${String(e?.message ?? e).slice(0, 300)}`); process.exit(1); });
}
