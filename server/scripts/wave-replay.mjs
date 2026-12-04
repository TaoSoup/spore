#!/usr/bin/env node
// What WAVE_CARDS would put on one card (lib/wave-cards.mjs, docs/THEME-CARDS-SPEC.md Stage 2) on frozen Discover builds
// (scripts/story-snapshot.mjs), before the switch goes on. Each snapshot is grouped as the page was (scripts/story-
// replay.mjs groupSnapshot, with its story links when it had them), ranked as the page ranks (lib/coinrows.mjs rankOne,
// buyers summed per card), then the wave pass runs over it. Never a model call, never a write.
//
//   node scripts/wave-replay.mjs --snaps <dir> --db <spore.sqlite> [--stable] [--json]
//
// The database is opened read-only for each coin's topic tags (coin_tags.topics: the tags stored NOW, not as of the
// snapshot), its launching wallet when the snapshot row has none (coins.launcher, else coins.creator), and the lift
// history (topic_hours at each snapshot's hour of the day, the 7 days before; none when the table is not there yet).
// By default every snapshot stands alone (every wave hot in it is shown); --stable carries the stability memory from one
// snapshot to the next in time order (shown after two snapshots a minute or more apart, held 10 minutes).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { groupSnapshot, linksOf } from "./story-replay.mjs";
import { CoinRows } from "../lib/coinrows.mjs";
import { waveCards, WaveMemory, HISTORY_DAYS } from "../lib/wave-cards.mjs";

export function parseArgs(argv) {
  const o = { snaps: null, db: null, stable: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--snaps") { o.snaps = v; i++; }
    else if (a === "--db") { o.db = v; i++; }
    else if (a === "--stable") o.stable = true;
    else if (a === "--json") o.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.snaps) throw new Error("--snaps <dir> is required");
  if (!o.db) throw new Error("--db <spore.sqlite> is required (the topic tags are read from it)");
  return o;
}

/**
 * The look-ups over a read-only database: `topicsOf(mint)` (stored tags or null), `launcherOf(mint)`, `historyAt(nowS)`
 * (lib/wave-cards.mjs liftOf's history). `db`: a node:sqlite DatabaseSync.
 */
export function storeOf(db) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const cols = has("coin_tags") ? db.prepare("PRAGMA table_info(coin_tags)").all().map((c) => c.name) : [];
  const qt = cols.includes("topics") ? db.prepare("SELECT topics, topics_v FROM coin_tags WHERE mint = ?") : null;
  const ql = has("coins") ? db.prepare("SELECT launcher, creator FROM coins WHERE mint = ?") : null;
  const qh = has("topic_hours") ? db.prepare("SELECT tag, coins, page_coins FROM topic_hours WHERE hour = ?") : null;
  const memo = new Map();
  return {
    topicsOf: (m) => {
      if (!qt) return null;
      if (memo.has(m)) return memo.get(m);
      let v = null;
      const r = qt.get(m);
      if (r && r.topics_v > 0) { try { const t = JSON.parse(r.topics ?? "null"); v = Array.isArray(t) ? t.filter((x) => typeof x === "string") : null; } catch { v = null; } }
      memo.set(m, v);
      return v;
    },
    launcherOf: (m) => { const r = ql?.get(m); return r?.launcher || r?.creator || null; },
    historyAt: (nowS) => {
      if (!qh) return [];
      const hour = Math.floor(nowS / 3600) * 3600, out = [];
      for (let d = 1; d <= HISTORY_DAYS; d++) {
        const rows = qh.all(hour - d * 86_400), page = rows.find((x) => x.tag === "");
        if (page && page.page_coins > 0) out.push({ pageCoins: page.page_coins, tags: new Map(rows.filter((x) => x.tag).map((x) => [x.tag, x.coins])) });
      }
      return out;
    },
  };
}

/** One snapshot's waves: `{ nowS, cards, loose, stats, waves: [{ tag, subs, coinsN, rows, deployers, entries: [{ key, title, names, held }], strays, line }] }`. */
export function replaySnapshot(s, store, memory = null) {
  const g = groupSnapshot(s, { links: s.links === "on" ? linksOf(s) : null });
  // the page's one list (cards and single coins); a snapshot has no distinct card buyers, so each card's are its rows' summed
  CoinRows.rankOne(g);
  const creatorOf = (r) => r.deployer?.wallet ?? store.launcherOf(r.mint);
  const res = waveCards({ cards: g.cards, loose: g.loose, topicsOf: store.topicsOf, creatorOf, nowS: s.nowS, history: store.historyAt(s.nowS), memory, apply: false });
  const nm = (r) => r?.name ?? r?.symbol ?? r?.mint;
  const waves = res.waves.map((w) => ({
    tag: w.tag, subs: w.subs, coinsN: w.coinsN, rows: w.rows, deployers: w.deployers, held: w.held,
    entries: w.entries.map((e) => ({ key: e.key, title: e.card ? e.card.subject?.title ?? e.card.narrative?.title ?? e.card.post?.handle ?? null : null, names: e.card ? e.card.coins.map(nm) : [nm(e.row)], held: e.held })),
    strays: w.strays.map(nm), line: `${w.line.subject}: ${w.line.happened}`,
  }));
  return { nowS: s.nowS, cards: g.cards.length, loose: g.loose.length, stats: res.stats, waves };
}

function render(reports) {
  const out = [];
  for (const r of reports) {
    out.push(`\n=== snapshot ${new Date(r.nowS * 1000).toISOString()}: ${r.cards} cards, ${r.loose} single coins`);
    out.push(`hot: ${r.stats.hot.map((h) => `${h.tag} ${h.coins}/${h.deployers}d${h.lift != null ? ` x${h.lift}` : ""}`).join(", ") || "none"}`);
    out.push(`${r.waves.length} wave(s), ${r.stats.entriesWouldJoin} entries, ${r.stats.coinsWouldJoin} coins, ${r.stats.strays} strays`);
    for (const w of r.waves) {
      out.push(`  ${w.line}${w.held ? " (held)" : ""}`);
      for (const e of w.entries) out.push(`    ${e.key}${e.title ? ` "${e.title}"` : ""}: ${e.names.join(" | ")}${e.held ? " (held)" : ""}`);
      if (w.strays.length) out.push(`    strays: ${w.strays.join(" | ")}`);
    }
  }
  return out.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  const files = readdirSync(o.snaps).filter((f) => /^snap-\d+\.json$/.test(f)).sort();
  if (!files.length) { console.error("no snap-*.json in --snaps"); process.exit(2); }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(o.db, { readOnly: true });
  const store = storeOf(db), memory = o.stable ? new WaveMemory() : null;
  const snaps = files.map((f) => JSON.parse(readFileSync(join(o.snaps, f), "utf8"))).sort((a, b) => a.nowS - b.nowS);
  const reports = snaps.map((s) => replaySnapshot(s, store, memory));
  db.close();
  console.log(o.json ? JSON.stringify(reports, null, 2) : render(reports));
}
