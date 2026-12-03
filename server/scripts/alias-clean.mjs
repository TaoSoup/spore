// Lists (and, only with --apply, deletes) the stored entity aliases that are not distinctive join keys (lib/alias-rule.mjs
// aliasDistinctive; Fable plan step 4a): a pronoun, a common word, a first name alone or a word of another thing
// ("warren", "buffet", "him", "currency" for Warren Buffett). Not needed for correctness: with ALIAS_STRICT=on a loose
// row is never used. The owner decides whether to run --apply on the live table.
//
//   node --disable-warning=ExperimentalWarning scripts/alias-clean.mjs --db=<file> [--json]
//   node --disable-warning=ExperimentalWarning scripts/alias-clean.mjs --db=<file> --apply --backup=<file.json>
//
// Dry-run by default: the database is opened read-only and nothing is written. Per entity it prints each loose alias,
// its reason and how many coin_refs of that entity carry a span with that key (coin_refs read through their entity
// index). --apply (needs --backup, a file that does not exist yet): the rows are first written to the backup JSON, then
// deleted from entity_aliases in one transaction. coin_refs are never deleted (they age out after 14 days). The launch-
// name baseline is not read here: only the structural rules and the word lists decide.
import { DatabaseSync } from "node:sqlite";
import { existsSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { aliasDistinctive } from "../lib/alias-rule.mjs";
import { entityKey } from "../lib/entities.mjs";

export function parseArgs(argv) {
  const o = { db: null, apply: false, backup: null, json: false };
  for (const a of argv) {
    const [k, ...rest] = a.replace(/^--/, "").split("="), v = rest.join("=");
    if (k === "db") o.db = v || null;
    else if (k === "apply") o.apply = true;
    else if (k === "backup") o.backup = v || null;
    else if (k === "json") o.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.db) throw new Error("--db=<file> is required");
  if (o.apply && !o.backup) throw new Error("--apply needs --backup=<file.json>");
  return o;
}

/** The loose aliases of `db` (a DatabaseSync): `[{ alias, entity_id, name, key, kind, why, refs }]`, by entity then alias. */
export function planAliasClean(db) {
  const ents = new Map(db.prepare("SELECT id, name, kind, key FROM entities").all().map((e) => [Number(e.id), e]));
  const spans = db.prepare("SELECT span FROM coin_refs WHERE entity_id = ? AND span IS NOT NULL");
  const out = [], spanMemo = new Map();
  for (const r of db.prepare("SELECT alias, entity_id FROM entity_aliases ORDER BY entity_id, alias").all()) {
    const id = Number(r.entity_id), e = ents.get(id);
    const d = e ? aliasDistinctive(r.alias, e) : { ok: false, why: "no_entity" };
    if (d.ok) continue;
    let keys = spanMemo.get(id);
    if (!keys) { keys = new Map(); for (const s of spans.all(id)) { const k = entityKey(s.span); keys.set(k, (keys.get(k) ?? 0) + 1); } spanMemo.set(id, keys); }
    out.push({ alias: r.alias, entity_id: id, name: e?.name ?? null, key: e?.key ?? null, kind: e?.kind ?? null, why: d.why, refs: keys.get(r.alias) ?? 0 });
  }
  return out;
}

/** Deletes `rows` (planAliasClean's) from entity_aliases in one transaction after writing them to `backup`; rows deleted. */
export function applyAliasClean(db, rows, backup) {
  if (existsSync(backup)) throw new Error(`the backup file ${backup} exists already`);
  writeFileSync(backup, JSON.stringify({ at: new Date().toISOString(), rows }, null, 1));
  const del = db.prepare("DELETE FROM entity_aliases WHERE alias = ? AND entity_id = ?");
  let n = 0;
  db.exec("BEGIN IMMEDIATE");
  try { for (const r of rows) n += Number(del.run(r.alias, r.entity_id).changes); db.exec("COMMIT"); }
  catch (e) { db.exec("ROLLBACK"); throw e; }
  return n;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const o = parseArgs(process.argv.slice(2));
  const db = new DatabaseSync(o.db, { readOnly: !o.apply });
  db.exec("PRAGMA busy_timeout=30000");
  const rows = planAliasClean(db), total = Number(db.prepare("SELECT count(*) n FROM entity_aliases").get().n);
  if (o.json) console.log(JSON.stringify(rows));
  else {
    const byEnt = new Map();
    for (const r of rows) { if (!byEnt.has(r.entity_id)) byEnt.set(r.entity_id, []); byEnt.get(r.entity_id).push(r); }
    console.log(`${rows.length} of ${total} aliases are not distinctive, on ${byEnt.size} entities${o.apply ? "" : " (dry run: nothing written)"}`);
    for (const [id, rs] of byEnt) console.log(`  #${id} ${rs[0].name} (${rs[0].kind}): ${rs.map((r) => `${r.alias} [${r.why}${r.refs ? `, ${r.refs} refs` : ""}]`).join(", ")}`);
  }
  if (o.apply) console.log(`deleted ${applyAliasClean(db, rows, o.backup)} rows; backup in ${o.backup}`);
  db.close();
}
