#!/usr/bin/env node
// What STORY_HEAD_FRESH and STORY_POST_UNREAD would change on frozen Discover builds (scripts/story-snapshot.mjs), before
// either is switched on. Each snapshot is grouped four ways by lib/stories.mjs groupStories (scripts/story-replay.mjs
// groupSnapshot, with the snapshot's story links when it had them): as the page is (both off), HEAD_FRESH on, POST_UNREAD
// on, both on. Never a model call, never a write.
//
//   node scripts/head-replay.mjs --snaps <dir> [--db <spore.sqlite>] [--json]
//
// HEAD_FRESH: each grouped card whose shown post changed, with both posts' handle, age and first words. POST_UNREAD: each
// post nothing is stored of that 2+ coins link (copies folded), its coins, how many were loose and how many sat in other
// cards. The unread posts come from the snapshot (`unread`, servers from Dec 3 on); an older snapshot needs --db: its
// linked posts with no x_posts row (opened read-only) are taken as unread.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { groupSnapshot, linksOf, placements } from "./story-replay.mjs";
import { ageText } from "../lib/story-headers.mjs";

export function parseArgs(argv) {
  const o = { snaps: null, db: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--snaps") { o.snaps = v; i++; }
    else if (a === "--db") { o.db = v; i++; }
    else if (a === "--json") o.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.snaps) throw new Error("--snaps <dir> is required");
  return o;
}

/** The unread post ids of snapshot `s`: its own list, else (`hasRow`: id → whether x_posts holds it) its linked posts with no row. */
export function unreadOf(s, hasRow = null) {
  if (Array.isArray(s.unread)) return new Set(s.unread.map(String));
  if (!hasRow) throw new Error("this snapshot has no unread list: pass --db");
  const out = new Set();
  for (const id of new Set(Object.values(s.ids ?? {}))) if (id != null && !hasRow(String(id))) out.add(String(id));
  return out;
}

const cards = (g) => g?.all ?? g?.cards ?? [];
const brief = (p, nowS) => (p ? { id: p.id, handle: p.handle ?? null, age: ageText(p.at, nowS), text: String(p.text ?? "").replace(/\s+/g, " ").slice(0, 80) } : null);

/** One snapshot's report: `{ nowS, cards, fresh: [{ key, title, coinsN, before, after }], unread: [{ post, coins, loose, moved }], stats }`. */
export function replaySnapshot(s, unread) {
  const links = s.links === "on" ? linksOf(s) : null;
  const unreadPostOf = (id) => unread.has(String(id));
  const base = groupSnapshot(s, { links });
  const fresh = groupSnapshot(s, { links, extra: { headFresh: true } });
  const un = groupSnapshot(s, { links, extra: { unreadPosts: "on", unreadPostOf } });
  const both = groupSnapshot(s, { links, extra: { headFresh: true, unreadPosts: "on", unreadPostOf } });
  const nowS = s.nowS;
  const before = new Map(cards(base).map((c) => [c.key, c]));
  const swaps = [];
  for (const c of cards(fresh)) {
    const b = before.get(c.key);
    if (!b || (b.post?.id ?? null) === (c.post?.id ?? null)) continue;
    swaps.push({ key: c.key, title: c.subject?.title ?? c.narrative?.title ?? null, coinsN: c.coinsN, before: brief(b.post, nowS), after: brief(c.post, nowS) });
  }
  const was = placements(base), groups = [];
  for (const c of cards(un)) {
    if (!c.post?.unread) continue;
    const coins = c.coins.map((r) => r.symbol ?? r.mint);
    let loose = 0, moved = 0;
    for (const r of c.coins) { const p = was.get(r.mint); if (p == null) loose++; else if (p !== c.key) moved++; }
    groups.push({ post: c.post.id, age: ageText(c.post.at, nowS), coinsN: c.coinsN, coins: coins.slice(0, 12), loose, moved });
  }
  return { nowS, cards: cards(base).length, fresh: swaps, unread: groups, stats: { fresh: fresh.stats?.headFresh ?? 0, unread: un.stats?.unread ?? null, both: { cards: cards(both).length, headFresh: both.stats?.headFresh ?? 0 } } };
}

function render(reports) {
  const out = [];
  for (const r of reports) {
    out.push(`\n=== snapshot ${new Date(r.nowS * 1000).toISOString()}: ${r.cards} cards`);
    out.push(`HEAD_FRESH: ${r.fresh.length} card(s) change their post`);
    for (const x of r.fresh) out.push(`  ${x.title ?? x.key} (${x.coinsN} coins)\n    before: @${x.before?.handle ?? "?"} ${x.before?.age ?? "?"}: ${x.before?.text ?? "(none)"}\n    after:  @${x.after?.handle ?? "?"} ${x.after?.age ?? "?"}: ${x.after?.text ?? "(none)"}`);
    out.push(`POST_UNREAD: ${r.unread.length} unread post(s) 2+ coins share; ${r.unread.reduce((a, g) => a + g.loose, 0)} coins leave the loose list, ${r.unread.reduce((a, g) => a + g.moved, 0)} leave another card`);
    for (const g of r.unread) out.push(`  post ${g.post} (${g.age ?? "?"} old): ${g.coinsN} coins [${g.coins.join(", ")}] loose ${g.loose}, moved ${g.moved}`);
  }
  return out.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  const files = readdirSync(o.snaps).filter((f) => /^snap-\d+\.json$/.test(f)).sort();
  if (!files.length) { console.error("no snap-*.json in --snaps"); process.exit(2); }
  let hasRow = null, db = null;
  if (o.db) {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(o.db, { readOnly: true });
    const q = db.prepare("SELECT 1 FROM x_posts WHERE id = ?");
    hasRow = (id) => !!q.get(id);
  }
  const reports = files.map((f) => { const s = JSON.parse(readFileSync(join(o.snaps, f), "utf8")); return replaySnapshot(s, unreadOf(s, hasRow)); });
  db?.close();
  console.log(o.json ? JSON.stringify(reports, null, 2) : render(reports));
}
