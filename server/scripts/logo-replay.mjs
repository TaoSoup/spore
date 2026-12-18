#!/usr/bin/env node
// STORY_LOGO replay (lib/story-logo.mjs): runs the logo rules over the stored launches of the last --days (default 3),
// oldest first, as the live index would meet them, and reports how many links each part makes, what each guard refused,
// and the coins named in --groups (the owner's examples: the pig coins, the panda, Archie) with their logo distances.
// Read only: the database is opened read-only, thumbnails are read from the image cache folder (<sha256(url)>.w64.png);
// nothing is fetched. Never run by the server.
//
//   node --disable-warning=ExperimentalWarning scripts/logo-replay.mjs --db <spore.sqlite> --img <img dir> [--days 3] [--max-dist 0] [--out <file.json>]
//
// Launches: coin_file rows (READ_ALL's file, seen time) and the coins table's coins created in the window that coin_file
// lacks (their metadata image), at their launch time. Creators: the coins table, else wave_launches (the waves' launch
// log), else unknown (logo_hash never links an unknown creator). What it cannot replay: the other hard links (a coin
// already in a story by its post would bridge, not join, live), and when a thumbnail landed (here every thumbnail on
// disk now is there at launch), so the counts are LOGO LINKS, an upper bound on live joins.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { LogoLinks } from "../lib/story-logo.mjs";
import { hamming } from "../lib/logo-hash.mjs";

export const GROUPS = Object.freeze({
  pig: /otig|^o?pig|pigis|pigger|^otis$|chud/i,
  panda: /xiao|zhao|panda/i,
  archie: /archie/i,
});

export function parseArgs(argv) {
  const o = { db: null, img: null, days: 3, maxDist: 0, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--db") o.db = argv[++i] ?? null;
    else if (a === "--img") o.img = argv[++i] ?? null;
    else if (a === "--days") o.days = Number(argv[++i]);
    else if (a === "--max-dist") o.maxDist = Number(argv[++i]);
    else if (a === "--out") o.out = argv[++i] ?? null;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.db || !o.img) throw new Error("--db <spore.sqlite> and --img <image cache dir> are needed");
  if (!(o.days > 0 && o.days <= 7)) throw new Error("--days must be 1-7");
  if (!Number.isInteger(o.maxDist) || o.maxDist < 0 || o.maxDist > 4) throw new Error("--max-dist must be 0-4");
  return o;
}

/** The launches of the window, oldest first: { mint, at, name, symbol, url, creator, post }. */
export function launchesOf(db, days) {
  const now = Number(db.prepare("SELECT max(seen_at) AS m FROM coin_file").get().m ?? Date.now());
  const since = now - days * 86_400_000;
  const out = new Map();
  for (const r of db.prepare("SELECT mint, name, symbol, image, created_at, seen_at, post_id FROM coin_file WHERE seen_at >= ?").iterate(since)) {
    if (!r.image) continue;
    out.set(r.mint, { mint: r.mint, at: r.created_at ? Number(r.created_at) * 1000 : Number(r.seen_at), name: r.name, symbol: r.symbol, url: r.image, creator: null, post: r.post_id ?? null });
  }
  for (const r of db.prepare("SELECT c.mint, m.name, m.symbol, me.image, c.created_at, COALESCE(c.launcher, c.creator) AS creator FROM coins c JOIN mints m USING (mint) LEFT JOIN meta me ON me.uri = m.uri WHERE c.created_at >= ?").iterate(Math.floor(since / 1000))) {
    const x = out.get(r.mint);
    if (x) { x.creator ??= r.creator; continue; }
    if (r.image) out.set(r.mint, { mint: r.mint, at: Number(r.created_at) * 1000, name: r.name, symbol: r.symbol, url: r.image, creator: r.creator, post: null });
  }
  try { for (const r of db.prepare("SELECT mint, creator FROM wave_launches WHERE t >= ?").iterate(Math.floor(since / 1000))) { const x = out.get(r.mint); if (x && !x.creator) x.creator = r.creator; } } catch { /* no waves table */ }
  return { now, since, list: [...out.values()].sort((a, b) => a.at - b.at || (a.mint < b.mint ? -1 : 1)) };
}

export function replay({ list, imgDir, maxDist = 0 }) {
  let t = 0;
  const q = [];
  const thumbOf = (url) => { try { return readFileSync(join(imgDir, `${createHash("sha256").update(url).digest("hex")}.w64.png`)); } catch { return null; } };
  const L = new LogoLinks({ cfg: { mode: "on", maxDist, hours: 72 }, thumbOf, now: () => t, defer: (fn) => q.push(fn), log: { warn() {} } });
  const by = new Map(list.map((x) => [x.mint, x]));
  const res = new Map(); // mint -> { rule, anchor, ev } | { refused }
  const fold = (x) => String(x ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const anchors = new Set();
  const c = { launches: list.length, creators: 0, links: { logo_url: 0, logo_hash: 0 }, otherTicker: { logo_url: 0, logo_hash: 0 }, anchors: 0, urlKinds: { names: 0, wraps: 0 }, refused: {}, noHash: 0, anchorsNoStoryByPost: 0, matchMsMax: 0 };
  for (const x of list) {
    t = x.at;
    if (x.creator) c.creators++;
    L.see(x.mint, { at: x.at, creator: x.creator, ticker: x.symbol, url: x.url });
    while (q.length) q.shift()();
    const e = L.get(x.mint);
    if (!e?.hash) c.noHash++;
    const t0 = performance.now();
    const r = L.match(x.mint, { known: (m) => by.has(m) && by.get(m).at <= x.at, inStory: (m) => !!by.get(m)?.post });
    const ms = performance.now() - t0;
    if (ms > c.matchMsMax) c.matchMsMax = ms;
    if (!r) continue;
    res.set(x.mint, r);
    if (r.refused) { c.refused[r.refused] = (c.refused[r.refused] ?? 0) + 1; continue; }
    c.links[r.rule]++;
    anchors.add(r.anchor.mint);
    if (fold(by.get(r.anchor.mint)?.symbol) !== fold(x.symbol)) c.otherTicker[r.rule]++;
    if (r.rule === "logo_url") c.urlKinds[r.ev.names ? "names" : "wraps"]++;
    if (!by.get(r.anchor.mint)?.post) c.anchorsNoStoryByPost++;
    L.markLinked(x.mint);
  }
  const snap = L.snapshot();
  c.hashed = snap.hashed; c.hashMsMax = snap.hashMsMax; c.chunksOver5 = snap.chunksOver5; c.hashes = snap.hashes;
  c.matchMsMax = Math.round(c.matchMsMax * 100) / 100;
  c.anchors = anchors.size;
  return { c, L, res, by };
}

/** The coins of each group with their hash, link and distance to every earlier coin of the group. */
export function groups({ list, L, res, by, patterns = GROUPS }) {
  const out = {};
  for (const [g, re] of Object.entries(patterns)) {
    const coins = list.filter((x) => re.test(String(x.name ?? "").trim()) || re.test(String(x.symbol ?? "").trim()));
    out[g] = coins.slice(0, 400).map((x, i) => {
      const e = L.get(x.mint), r = res.get(x.mint);
      const near = coins.slice(0, i).map((y) => ({ y, d: hamming(e?.hash, L.get(y.mint)?.hash) })).filter((z) => z.d < 64).sort((a, b) => a.d - b.d)[0];
      const a = r?.anchor ? by.get(r.anchor.mint) : null;
      return {
        mint: x.mint, name: x.name, symbol: x.symbol, at: new Date(x.at).toISOString(), creator: x.creator ? x.creator.slice(0, 6) : null, url: String(x.url).slice(0, 90),
        hash: e?.hash ?? null, sd: e?.sd ?? null,
        nearestEarlierInGroup: near ? { name: near.y.name, symbol: near.y.symbol, distance: near.d } : null,
        joins: r && !r.refused ? { rule: r.rule, anchor: a ? `${a.name} ($${a.symbol})` : r.anchor.mint, distance: r.ev.distance ?? null, how: r.ev.names ? "names its mint" : r.ev.wraps ? "wraps its logo" : "same picture" } : null,
        refused: r?.refused ?? null,
      };
    });
  }
  return out;
}

export async function main(argv, { log = console } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log.error(`logo-replay: ${e.message}`); return 2; }
  const db = new DatabaseSync(resolve(o.db), { readOnly: true });
  try {
    const t0 = performance.now();
    const { now, since, list } = launchesOf(db, o.days);
    const { c, L, res, by } = replay({ list, imgDir: resolve(o.img), maxDist: o.maxDist });
    const g = groups({ list, L, res, by });
    // a seeded random sample of the links (the first look before the hand check), not the oldest ones
    const linked = [...res].filter(([, r]) => !r.refused);
    let sd = 7;
    const rand = () => ((sd = (sd * 1103515245 + 12345) >>> 0) / 4294967296);
    for (let i = linked.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [linked[i], linked[j]] = [linked[j], linked[i]]; }
    const examples = linked.slice(0, 40).map(([m, r]) => { const x = by.get(m), a = by.get(r.anchor.mint); return { rule: r.rule, coin: `${x.name} ($${x.symbol})`, mint: m.slice(0, 6), anchor: a ? `${a.name} ($${a.symbol})` : r.anchor.mint, anchorMint: r.anchor.mint.slice(0, 6), distance: r.ev.distance ?? null, tickersSoFar: r.ev.tickersSoFar ?? null, how: r.ev.names ? "names" : r.ev.wraps ? "wraps" : "hash" }; });
    const rep = { at: new Date(now).toISOString(), since: new Date(since).toISOString(), days: o.days, maxDist: o.maxDist, counts: c, groups: g, examples, ms: Math.round(performance.now() - t0) };
    if (o.out) writeFileSync(o.out, JSON.stringify(rep, null, 1));
    log.log(JSON.stringify({ window: [rep.since, rep.at], maxDist: o.maxDist, ...c }, null, 1));
    for (const [k, v] of Object.entries(g)) {
      log.log(`\n${k}: ${v.length} coins`);
      for (const x of v) log.log(`  ${x.at.slice(5, 16)} ${x.mint.slice(0, 6)} ${String(x.name).slice(0, 28).padEnd(28)} $${String(x.symbol).slice(0, 10).padEnd(10)} ${x.creator ?? "?     "} ${x.hash ?? "no-thumb        "} sd ${String(x.sd ?? "-").padStart(2)} near ${x.nearestEarlierInGroup ? `${x.nearestEarlierInGroup.distance} (${x.nearestEarlierInGroup.symbol})` : "-"} -> ${x.joins ? `${x.joins.rule} ${x.joins.anchor} ${x.joins.how}${x.joins.distance != null ? ` d${x.joins.distance}` : ""}` : x.refused ? `refused ${x.refused}` : "no link"}`);
    }
    return 0;
  } finally { db.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = await main(process.argv.slice(2));
