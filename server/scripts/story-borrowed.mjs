#!/usr/bin/env node
// BORROWED_POST and STORY_CARDS replay (lib/borrowed-post.mjs, lib/story-cards.mjs). Never run by the server.
//
//   node --disable-warning=ExperimentalWarning scripts/story-borrowed.mjs --db <spore.sqlite> [--hours 24] [--list 30] [--api http://127.0.0.1:8793] [--no-api] [--apply]
//
// (a) The "post" joins of the story index in the last --hours (sx_joins kind 'join', rule 'post', not undone) judged by the
//     guard as it runs now: how many it would hold, keep, call unknown or leave for an unread post, with the first --list holds
//     (coin, its own site, the coin it matched, the post's first words) for a hand check, and their share of the post joins.
// (b) With the server's own lists (GET <api>/api/new and /api/stories?tf=5m, read only), the cards STORY_CARDS=on would change
//     now: New cards merged by a story (too wide, conflicts), cards with an Earlier line and their coins, lent headers; Trending
//     merges; and how many of those changes go through a join the guard would hold (the bar before on is 0).
// Dry run (the default): the database file is opened read-only and nothing is written anywhere.
// --apply: undoes the held joins of (a) in the index (lib/story-index.mjs undoJoins, one id at a time with its cascade), so the
// past borrowed joins never reach a card. Refused while a server answers on localhost:8793 (it holds the index in memory and
// would write over it). Only sx_ tables are written. The owner decides when (before STORY_CARDS goes on).
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Db } from "../lib/db.mjs";
import { undoJoins } from "../lib/story-index.mjs";
import { borrowedVerdict, hostOf } from "../lib/borrowed-post.mjs";
import { StoryCards } from "../lib/story-cards.mjs";
import { serverUp } from "./narrative-merge.mjs";

/** `{ db, hours, list, api, apply }` from argv; throws on a missing or bad value. */
export function parseArgs(argv) {
  const o = { db: null, hours: 24, list: 30, api: "http://127.0.0.1:8793", apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (a === "--no-api") o.api = null;
    else if (a === "--db") o.db = argv[++i] ?? null;
    else if (a === "--hours") o.hours = Number(argv[++i]);
    else if (a === "--list") o.list = Number(argv[++i]);
    else if (a === "--api") o.api = argv[++i] ?? null;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.db) throw new Error("--db <path> is needed");
  if (!Number.isFinite(o.hours) || o.hours <= 0 || o.hours > 168) throw new Error("--hours must be 1 to 168");
  if (!Number.isInteger(o.list) || o.list < 0) throw new Error("--list must be a whole number");
  return o;
}
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Read-only look-ups over the file (primary keys and the sx_ indexes only). */
export function reader(raw) {
  const cols = new Set(raw.prepare("PRAGMA table_info(post_links)").all().map((c) => c.name));
  const p = (sql) => raw.prepare(sql);
  const q = {
    joins: p("SELECT id, story_id, mint, rule, evidence, at FROM sx_joins WHERE kind = 'join' AND at >= ? AND rule = 'post' AND undone_at IS NULL ORDER BY at"),
    file: p("SELECT mint, name, symbol, description, website, post_id FROM coin_file WHERE mint = ?"),
    post: p("SELECT id, state, text FROM x_posts WHERE id = ?"),
    link: p(`SELECT post_id, host${cols.has("url") ? ", url" : ""} FROM post_links WHERE post_id = ?`),
    member: p("SELECT mint, story_id, rule, at FROM sx_members WHERE mint = ?"),
    story: p("SELECT * FROM sx_stories WHERE id = ?"),
    members: p("SELECT mint, rule, at FROM sx_members WHERE story_id = ? ORDER BY at LIMIT ?"),
    joinOf: p("SELECT id, rule, evidence FROM sx_joins WHERE mint = ? AND kind = 'join' AND undone_at IS NULL ORDER BY id DESC LIMIT 1"),
  };
  const fileMemo = new Map();
  const file = (m) => { if (!fileMemo.has(m)) fileMemo.set(m, m ? q.file.get(m) ?? null : null); return fileMemo.get(m); };
  const resolveStory = (id) => { let s = q.story.get(id); for (let i = 0; s && s.merged_into != null && i < 8; i++) s = q.story.get(s.merged_into); return s ?? null; };
  /** The guard's verdict on a post join row (as #touch would judge it now, with what is stored now). */
  const judge = (j) => {
    const ev = parse(j.evidence) ?? {}, coin = file(j.mint), key = file(ev.matchedMint ?? null), pid = ev.ids?.[0] ?? coin?.post_id ?? null;
    const post = pid ? q.post.get(String(pid)) ?? null : null, link = pid ? q.link.get(String(pid)) ?? null : null;
    const hosts = new Set();
    if (link) { const h = hostOf(link.url ?? null); if (h) hosts.add(h); if (link.host) hosts.add(String(link.host).toLowerCase().replace(/^www\./, "")); }
    const text = post?.state === "ok" && typeof post.text === "string" ? post.text : null;
    return { ...borrowedVerdict({ coin, key, postText: text, postPending: !post, postHosts: hosts }), coin, key, ev, text };
  };
  const index = {
    storyOf: (mint) => { const m = q.member.get(mint); if (!m) return null; const s = resolveStory(m.story_id); return s && s.members > 0 ? { id: s.id, rule: m.rule, at: Number(m.at), members: s.members, decidedAt: null } : null; },
    membersOfStory: (id, n = 12) => q.members.all(id, n).map((r) => ({ mint: r.mint, rule: r.rule, at: Number(r.at) })),
    postTextOf: (mint) => { const f = file(mint), pid = f?.post_id; if (!pid) return null; const p2 = q.post.get(String(pid)); return p2?.state === "ok" && typeof p2.text === "string" && p2.text.trim() ? { postId: String(pid), text: p2.text } : null; },
  };
  return { q, file, judge, index, nameOf: (m) => { const f = file(m); return f ? { name: f.name ?? null, symbol: f.symbol ?? null } : null; } };
}

/** (a): the post joins since `sinceMs`, judged. */
export function replayJoins(R, sinceMs, listMax = 30) {
  const by = { hold: 0, keep: 0, unknown: 0, unread: 0 }, why = {}, holds = [];
  const rows = R.q.joins.all(sinceMs);
  for (const j of rows) {
    const v = R.judge(j);
    by[v.verdict]++; why[v.why] = (why[v.why] ?? 0) + 1;
    if (v.verdict === "hold") holds.push({ id: Number(j.id), mint: j.mint, name: v.coin?.name ?? null, site: v.site, matched: v.ev.matchedMint ?? null, matchedName: v.key?.name ?? null, keySite: v.keySite ?? null, post: (v.text ?? "").replace(/\s+/g, " ").slice(0, 120) });
  }
  return { joins: rows.length, ...by, holdShare: rows.length ? Math.round((by.hold / rows.length) * 10_000) / 100 : null, why, holds, list: holds.slice(0, listMax) };
}

/** Whether `mint`'s live join is one the guard would hold now. */
const borrowed = (R, mint) => { const j = R.q.joinOf.get(mint); return !!j && j.rule === "post" && R.judge({ ...j, mint }).verdict === "hold"; };

/** (b) New: the served cards grouped again with the story index (each served card stays one group: its key is its post key here). */
export function estimateNew(R, body) {
  const cards = Array.isArray(body?.cards) ? body.cards : [], list = [], cardOf = new Map();
  cards.forEach((c, i) => { for (const r of c.coins ?? []) { list.push(r); cardOf.set(r.mint, i); } });
  const sc = new StoryCards({ mode: "on", index: R.index, nameOf: R.nameOf, log: { warn() {} } });
  // the live server's own settings: a card's group (GROUP_ROWS) when its cards carry one
  const nameRows = cards.some((c) => c && typeof c.group === "object" && c.group);
  const groups = sc.groupNew(list, (r) => `card:${cardOf.get(r.mint)}`, { nameRows });
  const changed = [];
  let earlierCards = 0, earlierCoins = 0, viaBorrowed = 0, conflicts = 0;
  for (const g of groups) {
    const ids = new Set(g.map((r) => R.index.storyOf(r.mint)?.id).filter((x) => x != null));
    if (ids.size >= 2) conflicts++;
    const from = [...new Set(g.map((r) => cardOf.get(r.mint)))];
    const s = sc.cardStory(g, { copies: from.flatMap((i) => [...(cards[i].copies ?? []), ...(cards[i].older ?? [])]), hasLine: true, nameRows });
    const merged = from.length >= 2, earlier = s?.earlier ?? [];
    if (earlier.length) { earlierCards++; earlierCoins += s.earlierN; }
    if (!merged && !earlier.length) continue;
    // a change goes through a borrowed join when any coin of the card or of its Earlier line is in the story by one
    const through = [...g.map((r) => r.mint), ...earlier.map((e) => e.mint)].filter((m) => borrowed(R, m));
    if (through.length) viaBorrowed++;
    changed.push({ cards: from.map((i) => cards[i].key), names: s?.names ?? [], merged, earlier: earlier.map((e) => `${e.name ?? e.ticker ?? e.mint} (${e.rule})`), earlierN: s?.earlierN ?? 0, borrowed: through });
  }
  sc.endBuild();
  return { cards: cards.length, cardsWouldMerge: sc.c.cardsWouldMerge, coinsMoved: sc.c.coinsMoved, tooWide: sc.c.tooWide, conflicts, cardsWithEarlier: earlierCards, earlierCoins, changed: changed.length, viaBorrowed, list: changed.slice(0, 50) };
}
/** (b) Trending: the served 5m cards and loose coins, the story pass counted (shadow: nothing changed). */
export function estimateTrending(R, body) {
  const sc = new StoryCards({ mode: "shadow", index: R.index, log: { warn() {} } });
  sc.trendingPass({ cards: Array.isArray(body?.cards) ? body.cards : [], loose: Array.isArray(body?.loose) ? body.loose : [] });
  return { cards: body?.cards?.length ?? 0, loose: body?.loose?.length ?? 0, ...sc.t };
}

/** The whole run; returns the exit code. `fetchImpl` and `log` injectable (tests). */
export async function main(argv, { fetchImpl = globalThis.fetch, log = console, now = Date.now } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { log.error(`story-borrowed: ${e.message}`); return 2; }
  const file = resolve(o.db), since = now() - o.hours * 3_600_000;
  let raw, out;
  try {
    raw = new DatabaseSync(file, { readOnly: true });
    const R = reader(raw);
    out = replayJoins(R, since, o.list);
    log.log(`(a) post joins in the last ${o.hours} h: ${out.joins}; would hold ${out.hold} (${out.holdShare ?? 0}%), keep ${out.keep}, unknown ${out.unknown}, unread ${out.unread}`);
    log.log(`    by reason: ${JSON.stringify(out.why)}`);
    for (const h of out.list) log.log(`    hold #${h.id} ${h.name ?? h.mint} [${h.site}] matched ${h.matchedName ?? h.matched ?? "?"} [${h.keySite ?? "-"}]: "${h.post}"`);
    if (o.api && fetchImpl) {
      for (const [path, fn, label] of [["/api/new", estimateNew, "(b) New"], ["/api/stories?tf=5m", estimateTrending, "(b) Trending"]]) {
        try {
          const r = await fetchImpl(`${o.api}${path}`, { signal: AbortSignal.timeout(15_000) });
          if (!r.ok) { log.log(`${label}: ${path} answered ${r.status}`); continue; }
          const e = fn(R, await r.json()), { list, ...counts } = e;
          log.log(`${label}: ${JSON.stringify(counts)}`);
          for (const x of list ?? []) log.log(`    ${x.merged ? "merge" : "earlier"} ${x.cards.join("+")} names ${JSON.stringify(x.names)}${x.earlier.length ? ` earlier ${JSON.stringify(x.earlier)} (${x.earlierN})` : ""}${x.borrowed.length ? ` BORROWED ${x.borrowed.join(",")}` : ""}`);
        } catch (e) { log.log(`${label}: not read (${String(e?.message ?? e).slice(0, 120)})`); }
      }
    }
  } catch (e) { log.error(`story-borrowed: ${String(e?.message ?? e).slice(0, 300)}`); return 1; }
  finally { try { raw?.close(); } catch { /* closed */ } }
  if (!o.apply) { log.log("dry run: nothing was written (--apply undoes the held joins of (a))"); return 0; }
  if (await serverUp(fetchImpl)) { log.error("story-borrowed: a server answers on localhost:8793; stop it first (it holds the story index in memory). Nothing was written."); return 3; }
  const db = new Db(file, { rebuild: false });
  try {
    let rows = 0, cascade = 0;
    for (const h of out.holds) { const r = undoJoins(db, { id: h.id, apply: true, now: now() }); rows += r.rows; cascade += r.cascade; }
    log.log(`undone: ${rows} held joins (${cascade} more through their cascade)`);
  } catch (e) { log.error(`story-borrowed: ${String(e?.message ?? e).slice(0, 300)}`); return 1; }
  finally { db.close(); }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`story-borrowed: ${String(e?.message ?? e).slice(0, 300)}`); process.exit(1); });
}
