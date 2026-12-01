#!/usr/bin/env node
// Narrative merge (docs/STORY-UPDATES-SPEC.md 3): the owner merges narratives that were split before stories continued
// (NARRATIVE_CONTINUE), e.g. #2724 "winston reddit pet memorial" and #2766 "winston owner new cat luna" into #1803
// "winston the viral reddit cat". Never run by the server; nothing in the server calls Db.narrMerge.
//
//   node --disable-warning=ExperimentalWarning scripts/narrative-merge.mjs --db <path to spore.sqlite> --from <id>[,<id>] --into <id>
//        [--apply --backed-up]
//
// Dry run (the default): the file is opened read-only and nothing is written. It prints each narrative's title,
// kind / about and coin count, per `from` the rows of every table keyed by it that the merge would move (and those that
// clash with the survivor's and would be combined), and the survivor's story updates as they would be rebuilt from both
// stories' filings (lib/story-updates.mjs planUpdates).
// --apply: refused while a server answers on localhost:8793 (stop it first: the merge re-keys tables it writes). It also
// needs --backed-up, given once a backup was made (the command is printed; this script never runs it). Each `from` is
// merged in ONE transaction (lib/db.mjs Db.narrMerge): coins move, the old row stays as an alias of its title, every
// "n:<id>" keyed table is re-keyed, the survivor's updates are rebuilt.
import { DatabaseSync } from "node:sqlite";
import { resolve, dirname, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { Db } from "../lib/db.mjs";
import { planUpdates, filingOf } from "../lib/story-updates.mjs";

export const SERVER_URLS = Object.freeze(["http://127.0.0.1:8793/api/health", "http://127.0.0.1:8793/health"]);
const here = dirname(fileURLToPath(import.meta.url));

/** `{ db, from: [ids], into, apply, backedUp }` from argv; throws on a missing or bad value. */
export function parseArgs(argv) {
  const o = { db: null, from: [], into: null, apply: false, backedUp: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (a === "--backed-up") o.backedUp = true;
    else if (a === "--db") o.db = argv[++i] ?? null;
    else if (a === "--from") o.from = String(argv[++i] ?? "").split(",").filter(Boolean).map(Number);
    else if (a === "--into") o.into = Number(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.db) throw new Error("--db <path> is needed");
  if (!o.from.length || !o.from.every((x) => Number.isInteger(x) && x > 0)) throw new Error("--from <id>[,<id>] is needed (narrative ids)");
  if (!Number.isInteger(o.into) || o.into <= 0) throw new Error("--into <id> is needed (a narrative id)");
  if (o.from.includes(o.into)) throw new Error("--into must not be one of --from");
  if (new Set(o.from).size !== o.from.length) throw new Error("--from lists an id twice");
  return o;
}

/** Whether a failed fetch says the connection was refused (nothing listens), as Node's fetch reports it in `cause`. */
export function refused(e) {
  const codes = [e?.code, e?.cause?.code, ...(Array.isArray(e?.cause?.errors) ? e.cause.errors.map((x) => x?.code) : [])];
  return codes.includes("ECONNREFUSED") || /ECONNREFUSED/.test(String(e?.message ?? ""));
}

/**
 * Whether a server is on localhost:8793: any HTTP answer counts, and so does any failure other than a refused
 * connection (a busy server that accepts the connection but does not answer within the timeout is up). Only when every
 * URL is refused is there none. `fetchImpl` injectable.
 */
export async function serverUp(fetchImpl = globalThis.fetch, urls = SERVER_URLS) {
  for (const u of urls) {
    try { const r = await fetchImpl(u, { signal: AbortSignal.timeout(1_500) }); if (r && typeof r.status === "number") return true; }
    catch (e) { if (!refused(e)) return true; /* refused: nothing listens there */ }
  }
  return false;
}

/** The narrative row (any column a pre-migration file lacks reads as null) and its coin count; null when missing. */
function narrInfo(raw, id) {
  let r;
  try { r = raw.prepare("SELECT id, title, kind, about, merged_into FROM narratives WHERE id = ?").get(id); }
  catch { r = raw.prepare("SELECT id, title, kind, about, NULL AS merged_into FROM narratives WHERE id = ?").get(id); }
  if (!r) return null;
  const coins = Number(raw.prepare("SELECT COUNT(*) AS n FROM coin_tags WHERE narrative_id = ?").get(id).n);
  return { id: Number(r.id), title: r.title, kind: r.kind ?? null, about: r.about ?? null, mergedInto: r.merged_into == null ? null : Number(r.merged_into), coins };
}

/** The survivor's updates as they would be rebuilt from the filings of all `ids` (read only). */
export function plannedUpdates(raw, ids) {
  // timed as Db.rebuildUpdates times them: a quorum agreement's filed_at, else tagged_at (a file from before filed_at: tagged_at)
  const sql = (at) => `SELECT t.mint AS mint, ${at} AS at, m.symbol AS symbol, m.name AS name, me.twitter AS twitter, me.website AS website
    FROM coin_tags t LEFT JOIN mints m ON m.mint = t.mint LEFT JOIN meta me ON me.uri = m.uri WHERE t.narrative_id = ?`;
  let st;
  try { st = raw.prepare(sql("COALESCE(t.filed_at, t.tagged_at)")); } catch { st = raw.prepare(sql("t.tagged_at")); }
  const rows = [];
  for (const id of ids) rows.push(...st.all(id).map(filingOf));
  return planUpdates(rows);
}

const iso = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString().replace(".000Z", "Z") : "-");

/**
 * The dry run's report over a read-only connection: `{ into, from: [{ narrative, counts }], updates, problems }`.
 * `problems`: why --apply would refuse (a missing or already merged narrative).
 */
export function dryRun(file, { from, into }) {
  const raw = new DatabaseSync(file, { readOnly: true });
  try {
    const counts = (f) => Db.prototype.narrMergeCounts.call({ db: raw }, f, into);
    const I = narrInfo(raw, into), problems = [];
    if (!I) problems.push(`narrative ${into} does not exist`);
    else if (I.mergedInto != null) problems.push(`narrative ${into} was merged into ${I.mergedInto}`);
    const F = from.map((f) => {
      const n = narrInfo(raw, f);
      if (!n) problems.push(`narrative ${f} does not exist`);
      else if (n.mergedInto != null) problems.push(`narrative ${f} was already merged into ${n.mergedInto}`);
      return { narrative: n ?? { id: f }, counts: n ? counts(f) : null };
    });
    return { into: I ?? { id: into }, from: F, updates: plannedUpdates(raw, [into, ...from]), problems };
  } finally { raw.close(); }
}

/** Lines for the console. */
export function reportLines(rep) {
  const nl = (n) => (n?.title != null ? `#${n.id} "${n.title}" (${n.kind ?? "no kind"}${n.about ? `: ${n.about}` : ""}), ${n.coins} coins` : `#${n.id} (missing)`);
  const out = [`into ${nl(rep.into)}`];
  for (const f of rep.from) {
    out.push(`from ${nl(f.narrative)}`);
    if (f.counts) for (const [table, v] of Object.entries(f.counts)) out.push(`  ${table}: ${typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k} ${x}`).join(", ") : `${v} rows`}`);
  }
  out.push(`story updates of #${rep.into.id} as rebuilt (${rep.updates.length}):`);
  for (const u of rep.updates) out.push(`  ${iso(u.at)}  ${u.coins} coins  lead ${u.leadMint ?? "-"}  post ${u.postId ?? "-"}`);
  for (const p of rep.problems) out.push(`problem: ${p}`);
  return out;
}

/** The whole run; returns the exit code. `fetchImpl` and `log` injectable (tests). */
export async function main(argv, { fetchImpl = globalThis.fetch, log = console } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log.error(`narrative-merge: ${e.message}`); return 2; }
  const file = resolve(o.db);
  let rep;
  try { rep = dryRun(file, o); } catch (e) { log.error(`narrative-merge: ${String(e?.message ?? e).slice(0, 300)}`); return 1; }
  for (const l of reportLines(rep)) log.log(l);
  if (!o.apply) { log.log("dry run: nothing was written (add --apply to merge)"); return 0; }
  if (rep.problems.length) { log.error("narrative-merge: not merged (see the problems above)"); return 1; }
  if (await serverUp(fetchImpl)) { log.error("narrative-merge: a server answers on localhost:8793; stop it first (the merge re-keys tables the server writes). Nothing was written."); return 3; }
  if (!o.backedUp) {
    log.error(`narrative-merge: make a backup first, then run again with --apply --backed-up:\n  node --disable-warning=ExperimentalWarning ${join(here, "backup.mjs")} --data ${dirname(file)}\nNothing was written.`);
    return 4;
  }
  const db = new Db(file, { rebuild: false });
  try {
    for (const f of o.from) {
      const r = db.narrMerge(f, o.into);
      log.log(`merged #${f} into #${o.into}: ${JSON.stringify(r)}`);
    }
    log.log(`#${o.into} now has ${db.updateSummary(`n:${o.into}`).n} story updates`);
  } catch (e) { log.error(`narrative-merge: ${String(e?.message ?? e).slice(0, 300)} (a failed merge is rolled back whole)`); return 1; }
  finally { db.close(); }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`narrative-merge: ${String(e?.message ?? e).slice(0, 300)}`); process.exit(1); });
}
