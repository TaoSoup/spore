#!/usr/bin/env node
// Freezes the Discover grouping's inputs (docs/STORY-LINKS-SPEC.md P4): GET /api/stories/snapshot on a running server
// (loopback only) gives the rows the last stories build grouped, the posts, wakes, tags, the tagger's texts and stored
// named things; this script writes each answer as <out>/snap-<unix s>.json for scripts/story-replay.mjs and for labelling
// pairs by hand. It reads only the API: no database, no secrets, no paid call.
//
//   node scripts/story-snapshot.mjs [--url http://localhost:8793] [--tf 5m] [--every 300 --count 12] --out <dir>
//
// With --count above 1 it takes one snapshot, waits --every seconds, and so on (12 x 300 s = an hour of 5-minute builds,
// what the replay's churn count reads).
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_URL = "http://localhost:8793";

export function parseArgs(argv) {
  const o = { url: DEFAULT_URL, tf: "5m", every: 300, count: 1, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--url") { o.url = v; i++; }
    else if (a === "--tf") { o.tf = v; i++; }
    else if (a === "--every") { o.every = Number(v); i++; }
    else if (a === "--count") { o.count = Number(v); i++; }
    else if (a === "--out") { o.out = v; i++; }
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.out) throw new Error("--out <dir> is required");
  if (!/^(1m|5m|30m|1h)$/.test(o.tf)) throw new Error("--tf must be 1m, 5m, 30m or 1h");
  if (!Number.isInteger(o.count) || o.count < 1) throw new Error("--count must be a whole number of 1 or more");
  if (!Number.isFinite(o.every) || o.every < 1) throw new Error("--every must be seconds, 1 or more");
  const u = new URL(o.url);
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)) throw new Error("--url must be this machine (the route answers loopback only)");
  return o;
}

/** One snapshot: fetched and written as <dir>/snap-<nowS>.json. Returns `{ file, rows, at }`. */
export async function takeSnapshot({ url = DEFAULT_URL, tf = "5m", out, fetchFn = fetch } = {}) {
  const r = await fetchFn(`${url.replace(/\/$/, "")}/api/stories/snapshot?tf=${encodeURIComponent(tf)}`);
  if (!r.ok) throw new Error(`snapshot: HTTP ${r.status}${r.status === 404 ? " (the server has no snapshot route yet, or the request did not come from this machine)" : ""}`);
  const body = await r.json();
  if (!body || !Array.isArray(body.rows) || !Number.isFinite(body.nowS)) throw new Error("snapshot: unexpected body");
  mkdirSync(out, { recursive: true });
  const file = join(out, `snap-${body.nowS}.json`);
  writeFileSync(file, JSON.stringify(body));
  return { file, rows: body.rows.length, at: body.nowS };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const out = resolve(o.out);
    for (let n = 0; n < o.count; n++) {
      if (n) await new Promise((r) => setTimeout(r, o.every * 1000));
      const s = await takeSnapshot({ ...o, out });
      console.log(`${new Date(s.at * 1000).toISOString()}  ${s.rows} rows  ${s.file}`);
    }
  } catch (e) { console.error(`story-snapshot: ${e.message}`); process.exit(1); }
}
