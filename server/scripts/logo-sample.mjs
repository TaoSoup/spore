#!/usr/bin/env node
// STORY_LOGO hand check (lib/story-logo.mjs; pass bar in README: 30 logo joins hand-checked after 24 h in shadow, at most
// 1 wrong): a seeded read-only sample of the index's logo rows (shadow: 'candidate' rows with would_join 1; on: 'join'
// rows) of rules logo_url / logo_hash, each beside the coin it matched (its anchor), with both logos' addresses and the
// paths of their 64 px thumbnails in the image cache so the two pictures can be opened side by side. Never run by the
// server; the database is opened read-only.
//
//   node --disable-warning=ExperimentalWarning scripts/logo-sample.mjs --db <spore.sqlite> --img <image cache dir> [--n 30] [--seed 1] [--hours 24] [--out <file.json>]
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { JUNK_TICKERS, JUNK_CREATORS } from "../lib/story-logo.mjs";

export function parseArgs(argv) {
  const o = { db: null, img: null, n: 30, seed: 1, hours: 24, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--db") { o.db = v; i++; } else if (a === "--img") { o.img = v; i++; } else if (a === "--n") { o.n = Number(v); i++; }
    else if (a === "--seed") { o.seed = Number(v); i++; } else if (a === "--hours") { o.hours = Number(v); i++; } else if (a === "--out") { o.out = v; i++; }
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.db || !o.img) throw new Error("--db <spore.sqlite> and --img <image cache dir> are needed");
  if (!(Number.isInteger(o.n) && o.n > 0 && o.n <= 500)) throw new Error("--n must be 1-500");
  if (!(o.hours > 0 && o.hours <= 168)) throw new Error("--hours must be 1-168");
  return o;
}

/** The sample: { counts, rows: [{ id, rule, kind, at, evidence, coin, anchor, verdict }] }. */
export function sample(db, { n = 30, seed = 1, sinceMs = 0, imgDir = "" } = {}) {
  let s = seed >>> 0 || 1;
  const rand = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const rows = db.prepare("SELECT * FROM sx_joins WHERE rule IN ('logo_url', 'logo_hash') AND at >= ? AND undone_at IS NULL AND ((kind = 'candidate' AND would_join = 1) OR kind = 'join')").all(sinceMs);
  const counts = {};
  for (const r of rows) counts[`${r.rule}/${r.kind}`] = (counts[`${r.rule}/${r.kind}`] ?? 0) + 1;
  for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; }
  const file = db.prepare("SELECT mint, name, symbol, description, image, post_id FROM coin_file WHERE mint = ?");
  const logo = (() => { try { return db.prepare("SELECT * FROM sx_logos WHERE mint = ?"); } catch { return null; } })();
  // the junk guard is decided with the counts at link time (evidence tickersSoFar): the picture's counts now, so a link
  // made before it turned junk shows (junkNow)
  const perHash = (() => { try { return db.prepare("SELECT count(DISTINCT ticker) AS tk, count(DISTINCT creator) AS cr FROM sx_logos WHERE hash = ?"); } catch { return null; } })();
  const thumb = (url) => (url ? join(imgDir, `${createHash("sha256").update(url).digest("hex")}.w64.png`) : null);
  const coin = (mint) => {
    const f = file.get(mint) ?? {}, l = logo?.get(mint) ?? {};
    const url = f.image ?? l.url ?? null;
    return { mint, name: f.name ?? null, symbol: f.symbol ?? l.ticker ?? null, description: f.description ? String(f.description).slice(0, 300) : null, post: f.post_id ?? null, creator: l.creator ?? null, url, hash: l.hash ?? null, thumb: thumb(url) };
  };
  const out = rows.slice(0, n).map((r) => {
    let ev = {};
    try { ev = JSON.parse(r.evidence); } catch { ev = {}; }
    const now = ev.hash && perHash ? perHash.get(ev.hash) : null;
    const tickersNow = now ? Number(now.tk) : null, creatorsNow = now ? Number(now.cr) : null;
    const junkNow = tickersNow != null && tickersNow >= JUNK_TICKERS && creatorsNow <= JUNK_CREATORS;
    return { id: Number(r.id), rule: r.rule, kind: r.kind, at: new Date(Number(r.at)).toISOString(), evidence: ev, coin: coin(r.mint), anchor: ev.anchor ? coin(ev.anchor) : null, tickersSoFar: ev.tickersSoFar ?? null, tickersNow, creatorsNow, junkNow, verdict: "" };
  });
  return { counts, rows: out };
}

export function main(argv, { log = console, now = Date.now } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log.error(`logo-sample: ${e.message}`); return 2; }
  const db = new DatabaseSync(resolve(o.db), { readOnly: true });
  try {
    const rep = { at: new Date(now()).toISOString(), hours: o.hours, passBar: "30 logo joins hand-checked after 24 h in shadow, at most 1 wrong; health storyIndex.logo.hashMsMax and longestSliceMs under 50 ms", ...sample(db, { n: o.n, seed: o.seed, sinceMs: now() - o.hours * 3_600_000, imgDir: resolve(o.img) }) };
    if (o.out) writeFileSync(o.out, JSON.stringify(rep, null, 1));
    log.log(`logo-sample: ${rep.rows.length} rows (${Object.entries(rep.counts).map(([k, v]) => `${k} ${v}`).join(", ") || "none"})${o.out ? ` -> ${o.out}` : ""}`);
    if (!o.out) for (const r of rep.rows) log.log(`${r.id} ${r.rule} ${r.coin.name} ($${r.coin.symbol}) ~ ${r.anchor?.name} ($${r.anchor?.symbol})${r.evidence.distance != null ? ` d${r.evidence.distance}` : ""}${r.tickersNow != null ? ` tickers ${r.tickersSoFar ?? "?"}->${r.tickersNow}${r.junkNow ? " JUNK NOW" : ""}` : ""}`);
    return 0;
  } finally { db.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main(process.argv.slice(2));
