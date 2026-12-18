#!/usr/bin/env node
// Story index hand check (STORY_INDEX, lib/story-index.mjs; slice 4 pass bars): a read-only sample of the shadow index's
// joins for the owner to mark right or wrong. Never run by the server; the database is opened read-only.
//
//   node --disable-warning=ExperimentalWarning scripts/story-sample.mjs --db <spore.sqlite> --n 100 --out <file.json> [--seed 1] [--days 3] [--cand 50] [--bridges 20]
//
// Joins (kind 'join', not undone, not starts) are sampled evenly across the rules (post, quote, url, mint, ticker; a rule
// with fewer rows gives its share to the others), each by a seeded reservoir over an iterated statement. For each join
// the launch, the coin whose key or membership it MATCHED (`matched`: evidence.matchedMint, the member that registered
// the key) and the story's start coin are written side by side: name, ticker, description, post text, the text of the
// post it quotes, the text of every post id in the evidence (`posts`), the join's evidence, and an empty `verdict`
// ("right" / "wrong", to fill in). Candidates (word links, never joined) are sampled apart, `--cand` each for 1 sign and
// for 2+ signs; bridges (a launch hard-linking a second story: where glue would show) `--bridges` of them. Counts by rule and kind come first. Only the
// last `--days` (at most 3: the coin file keeps 3 days). Pass bars: hard joins 95+ of 100 right overall and no rule under
// 90% of its sample; candidates reported (85%+ on 2+ signs is the entry bar for joining them later).
import { DatabaseSync } from "node:sqlite";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RULES } from "../lib/story-index.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const TEXT_MAX = 600;

/** `{ db, out, n, seed, days, cand }` from argv; throws with a plain message for a missing or bad value. */
export function parseArgs(argv, env = process.env) {
  const o = { db: null, out: null, n: 100, seed: 1, days: 3, cand: 50, bridges: 20 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--db") { o.db = v; i++; } else if (a === "--out") { o.out = v; i++; } else if (a === "--n") { o.n = Number(v); i++; } else if (a === "--seed") { o.seed = Number(v); i++; }
    else if (a === "--days") { o.days = Number(v); i++; } else if (a === "--cand") { o.cand = Number(v); i++; } else if (a === "--bridges") { o.bridges = Number(v); i++; } else throw new Error(`unknown argument ${a}`);
  }
  if (!o.out) throw new Error("--out <file.json> is required");
  if (!Number.isInteger(o.n) || o.n < 1 || o.n > 5_000) throw new Error("--n must be an integer from 1 to 5000");
  if (!Number.isInteger(o.cand) || o.cand < 0 || o.cand > 5_000) throw new Error("--cand must be an integer from 0 to 5000");
  if (!Number.isInteger(o.bridges) || o.bridges < 0 || o.bridges > 5_000) throw new Error("--bridges must be an integer from 0 to 5000");
  if (!Number.isFinite(o.days) || o.days <= 0 || o.days > 3) throw new Error("--days must be a number above 0 and at most 3 (the coin file keeps 3 days)");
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
const cut = (s) => (typeof s === "string" ? ([...s].length > TEXT_MAX ? `${[...s].slice(0, TEXT_MAX).join("")}…` : s) : null);
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Splits `n` over the rules by how many rows each has: an even share, a short rule's rest to the others. */
export function shares(n, counts) {
  const out = Object.fromEntries(Object.keys(counts).map((k) => [k, 0]));
  let left = n, open = Object.keys(counts).filter((k) => counts[k] > 0);
  while (left > 0 && open.length) {
    const each = Math.max(1, Math.floor(left / open.length));
    for (const k of [...open]) { if (left <= 0) break; const take = Math.min(each, counts[k] - out[k], left); out[k] += take; left -= take; if (out[k] >= counts[k]) open = open.filter((x) => x !== k); }
  }
  return out;
}

/** The whole sample as an object (tests call this with an opened database). */
export function sample(db, { n = 100, seed = 1, days = 3, cand = 50, bridges = 20, now = Date.now() } = {}) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!has("sx_joins")) throw new Error("no sx_joins table: STORY_INDEX never ran on this database");
  const since = now - days * 86_400_000;
  const counts = { joins: {}, candidates: {}, bridges: 0, undone: 0 };
  for (const r of db.prepare("SELECT kind, rule, signs, count(*) AS n, sum(undone_at IS NOT NULL) AS u FROM sx_joins WHERE at >= ? GROUP BY kind, rule, signs").all(since)) {
    counts.undone += Number(r.u ?? 0);
    if (r.kind === "join") counts.joins[r.rule] = (counts.joins[r.rule] ?? 0) + Number(r.n) - Number(r.u ?? 0);
    else if (r.kind === "bridge") counts.bridges += Number(r.n);
    else if (r.kind === "candidate") { const k = Number(r.signs) >= 2 ? "2+" : "1"; counts.candidates[k] = (counts.candidates[k] ?? 0) + Number(r.n); }
  }
  const rand = rng(seed);
  const want = shares(n, Object.fromEntries(RULES.map((r) => [r, counts.joins[r] ?? 0])));
  const joins = [];
  const it = db.prepare("SELECT * FROM sx_joins WHERE kind = 'join' AND rule = ? AND at >= ? AND undone_at IS NULL");
  for (const rule of RULES) {
    if (!want[rule]) continue;
    const res = reservoir(want[rule], rand);
    for (const r of it.iterate(rule, since)) res.add(r);
    joins.push(...res.items);
  }
  const buckets = { 1: reservoir(cand, rand), "2+": reservoir(cand, rand) };
  if (cand > 0) for (const r of db.prepare("SELECT * FROM sx_joins WHERE kind = 'candidate' AND at >= ?").iterate(since)) buckets[Number(r.signs) >= 2 ? "2+" : 1].add(r);
  const bridgeRes = reservoir(bridges, rand);
  if (bridges > 0) for (const r of db.prepare("SELECT * FROM sx_joins WHERE kind = 'bridge' AND at >= ?").iterate(since)) bridgeRes.add(r);

  const hasFile = has("coin_file"), hasPosts = has("x_posts"), hasLinks = has("post_links");
  const fileQ = hasFile ? db.prepare("SELECT mint, name, symbol, description, website, post_id FROM coin_file WHERE mint = ?") : null;
  const postQ = hasPosts ? db.prepare("SELECT handle, text, state FROM x_posts WHERE id = ?") : null;
  const linkQ = hasLinks ? db.prepare("SELECT * FROM post_links WHERE post_id = ?") : null;
  const storyQ = db.prepare("SELECT * FROM sx_stories WHERE id = ?");
  const coin = (mint) => {
    const f = mint ? fileQ?.get(mint) : null;
    if (!f) return { mint: mint ?? null, file: false };
    const p = f.post_id ? postQ?.get(f.post_id) : null;
    const l = f.post_id ? linkQ?.get(f.post_id) : null;
    const q = l?.to_kind === "post" && l.to_post_id ? postQ?.get(l.to_post_id) : null;
    return { mint, name: f.name, ticker: f.symbol, description: cut(f.description), website: f.website, postId: f.post_id,
      post: p?.state === "ok" ? { handle: p.handle, text: cut(p.text) } : null, quoted: q?.state === "ok" ? { id: l.to_post_id, handle: q.handle, text: cut(q.text) } : null,
      link: l?.to_kind && l.to_kind !== "post" ? { kind: l.to_kind, host: l.host, url: l.url ?? null } : null };
  };
  const text = (id) => { const p = typeof id === "string" ? postQ?.get(id) : null; return { id, handle: p?.handle ?? null, text: p?.state === "ok" ? cut(p.text) : null }; };
  const item = (r) => {
    const s = storyQ.get(r.story_id), ev = parse(r.evidence);
    return { id: Number(r.id), kind: r.kind, rule: r.rule, at: Number(r.at), storyId: r.story_id, chapter: !!r.chapter, signs: r.signs ?? null, wouldJoin: r.would_join ?? null,
      viaJoin: r.via_join ?? null, evidence: ev, story: s ? { members: s.members, chapters: s.chapters, firstAt: s.first_at, lastAt: s.last_at, startRule: s.start_rule } : null,
      launch: coin(r.mint), matched: ev?.matchedMint ? coin(ev.matchedMint) : null, start: coin(s?.start_mint ?? null), posts: (Array.isArray(ev?.ids) ? ev.ids : []).map(text), verdict: "" };
  };
  return {
    db: null, at: now, days, seed, n, rules: RULES, counts, wanted: want,
    passBars: { joins: "95+ of 100 right overall, no rule under 90% of its sample", candidates: "reported apart; 85%+ on 2+ signs is the entry bar for joining them later" },
    joins: joins.map(item), candidates: { 1: buckets[1].items.map(item), "2+": buckets["2+"].items.map(item) }, bridges: bridgeRes.items.map(item),
  };
}

export function main(argv, { log = console, now = Date.now } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log.error(`story-sample: ${e.message}`); return 2; }
  let db;
  try {
    db = new DatabaseSync(o.db, { readOnly: true });
    const rep = sample(db, { n: o.n, seed: o.seed, days: o.days, cand: o.cand, bridges: o.bridges, now: now() });
    rep.db = o.db;
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, JSON.stringify(rep, null, 2));
    log.log(`story-sample: ${rep.joins.length} joins (${RULES.map((r) => `${r} ${rep.wanted[r]}/${rep.counts.joins[r] ?? 0}`).join(", ")}), candidates 1 sign ${rep.candidates[1].length}/${rep.counts.candidates["1"] ?? 0}, 2+ signs ${rep.candidates["2+"].length}/${rep.counts.candidates["2+"] ?? 0}, bridges ${rep.bridges.length}/${rep.counts.bridges}, starts ${rep.counts.joins.start ?? 0} → ${o.out}`);
    return 0;
  } catch (e) { log.error(`story-sample: ${String(e?.message ?? e).slice(0, 300)}`); return 1; }
  finally { try { db?.close(); } catch { /* closed */ } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
