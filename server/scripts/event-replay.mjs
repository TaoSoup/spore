// Replays the story event detector (lib/story-events.mjs, STORY_EVENTS=shadow) over a saved database, read-only, with
// all state in memory: every launch of wave_launches (the dropped SOL ones included) and every stored post line, in time
// order, against a name baseline made from name_counts hours before the replay starts. Prints per subject the timeline
// (first coin, burst, event words, sourced, withdrawn) and the pass marks of the Dec 2 replay.
//
//   node --disable-warning=ExperimentalWarning scripts/event-replay.mjs [--db=<file>] [--hypothetical-news=cnnbrk[,h2]]
//        [--from=<unix s>] [--to=<unix s>] [--base-hours=48] [--json] [--all] [--legacy-personal] [--kinds=<file.json>]
//
// --db: default C:/Dev/sporepad/local/event-replay/dec2.sqlite (tables wave_launches, name_counts, post_lines, x_posts,
// poster_coins). --hypothetical-news: HYPOTHETICAL, labelled as such in the output: those handles count as curated news
// accounts, and each of their stored posts gets an injected line of kind "event" (its own text as the sentence) at the
// time the post was read (x_posts.fetched_at). --all: list every row, not only bursts and sourced ones.
// --legacy-personal: lines of kind "personal" source through their own subject field, as before Dec 3 (deaths were
// "personal" before commit 655f623; the Dec 2 file's Buffett deaths are). --kinds: a JSON object { post_id: kind } that
// replaces the stored kind of those lines (a re-read under the Dec 3 kinds, which split "announce" off "event"; stored
// lines from before Dec 3 carry "event" for both); the output says how many were replaced.
//
// The baseline: per feature the distinct creators summed over the --base-hours name_counts hours before the first replayed hour
// (when the file has name_hours, the launches of those hours; otherwise the launches are estimated as the median launches
// per replayed hour x the baseline hours, said in the output). Descriptions are not in a saved replay file: event words
// come from names and tickers only.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { StoryEvents, roleFromRows, postTime } from "../lib/story-events.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { parseFeats } from "../lib/name-features.mjs";
import { knownReader } from "../lib/posters.mjs";

export const DEFAULT_DB = "C:/Dev/sporepad/local/event-replay/dec2.sqlite";

export function parseArgs(argv) {
  const o = { db: DEFAULT_DB, hypothetical: [], from: null, to: null, baseHours: 48, json: false, all: false, legacyPersonal: false, kinds: null };
  for (const a of argv) {
    const [k, v] = a.replace(/^--/, "").split("=");
    if (k === "db") o.db = v;
    else if (k === "hypothetical-news") o.hypothetical = String(v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
    else if (k === "from") o.from = Number(v);
    else if (k === "to") o.to = Number(v);
    else if (k === "base-hours") o.baseHours = Number(v);
    else if (k === "json") o.json = true;
    else if (k === "all") o.all = true;
    else if (k === "legacy-personal") o.legacyPersonal = true;
    else if (k === "kinds") o.kinds = v;
  }
  return o;
}

const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const iso = (s) => (s == null ? "-" : new Date(s * 1000).toISOString().slice(5, 19).replace("T", " "));
const mins = (a, b) => (a == null || b == null ? "" : ` (+${((a - b) / 60).toFixed(1)} min)`);
export { postTime };

/**
 * Reads what a replay needs, read-only and light (the live database too): the launches of [from, to], name_counts of the
 * baseHours before (clean hours only when the file has name_hours), the stored lines (post_lines is small), the
 * poster_coins rows of the lines' handles (its handle index), and x_posts only for hypothetical handles.
 */
export function readReplay(file, { from = null, to = null, baseHours = 48, hypothetical = [] } = {}) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 30000");
    db.exec("PRAGMA query_only = ON");
    const span = from != null && to != null ? { a: from, b: to } : db.prepare("SELECT MIN(t) AS a, MAX(t) AS b FROM wave_launches").get();
    const fromT = from ?? Number(span.a), toT = to ?? Number(span.b);
    const launches = db.prepare("SELECT t, mint, seen, creator, name, symbol, feats FROM wave_launches WHERE t >= ? AND t <= ? ORDER BY t, seen").all(fromT, toT);
    const H = Math.floor(fromT / 3600), H0 = H - baseHours;
    const clean = hasTable(db, "name_hours");
    const feats = clean
      ? db.prepare("SELECT c.feature AS f, SUM(c.creators) AS c, SUM(c.whole) AS w FROM name_counts c JOIN name_hours n ON n.h = c.h AND n.partial = 0 WHERE c.h >= ? AND c.h < ? GROUP BY c.feature").all(H0, H)
      : db.prepare("SELECT feature AS f, SUM(creators) AS c, SUM(whole) AS w FROM name_counts WHERE h >= ? AND h < ? GROUP BY feature").all(H0, H);
    let hours, baseLaunches = null, estimated = false;
    if (clean) {
      const r = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(launches), 0) AS l FROM name_hours WHERE h >= ? AND h < ? AND partial = 0").get(H0, H);
      hours = Number(r.n); baseLaunches = Number(r.l);
    } else hours = Number(db.prepare("SELECT COUNT(DISTINCT h) AS n FROM name_counts WHERE h >= ? AND h < ?").get(H0, H).n);
    if (!baseLaunches) {
      const perHour = new Map();
      for (const l of launches) perHour.set(Math.floor(l.t / 3600), (perHour.get(Math.floor(l.t / 3600)) ?? 0) + 1);
      const v = [...perHour.values()].sort((x, y) => x - y);
      baseLaunches = Math.round((v[Math.floor(v.length / 2)] ?? 0) * hours);
      estimated = true;
    }
    const lines = db.prepare(`SELECT pl.post_id, pl.subject, pl.happened, pl.kind, pl.at, pl.source, pl.quoted_id, x.handle, q.handle AS quoted_handle FROM post_lines pl
      LEFT JOIN x_posts x ON x.id = pl.post_id LEFT JOIN x_posts q ON q.id = pl.quoted_id
      WHERE pl.state = 'ok' AND pl.at >= ? AND pl.at <= ? ORDER BY pl.at`).all(fromT, toT);
    const hyp = new Set(hypothetical.map((h) => h.toLowerCase()));
    const posts = hyp.size ? db.prepare("SELECT id, handle, text, fetched_at FROM x_posts WHERE state = 'ok' AND fetched_at >= ? AND fetched_at <= ?").all(fromT, toT).filter((x) => hyp.has(String(x.handle ?? "").toLowerCase())) : [];
    const handles = new Set([...lines.map((l) => l.handle), ...lines.map((l) => l.quoted_handle), ...posts.map((x) => x.handle)].filter(Boolean).map((h) => h.toLowerCase()));
    const byHandle = db.prepare("SELECT mint, handle, post_id, creator, at, own FROM poster_coins WHERE handle = ?");
    const pc = [];
    for (const h of handles) for (const r of byHandle.all(h)) pc.push(r);
    return { fromT, toT, launches, feats, hours, baseLaunches, estimated, lines, posts, posterCoins: pc };
  } finally { db.close(); }
}

/**
 * Runs the detector over a read replay; `hypothetical`: handles treated as curated news, with injected event lines;
 * `kinds`: { post_id: kind } replacing stored kinds (counted in `rekinded`); `legacyPersonal`: cfg.legacyPersonal.
 */
export function replay(data, { hypothetical = [], cfg = {}, kinds = null, legacyPersonal = false } = {}) {
  if (legacyPersonal) cfg = { ...cfg, legacyPersonal: true };
  let clock = data.fromT * 1000;
  const features = {};
  for (const x of data.feats) features[x.f] = { C: Number(x.c), W: Number(x.w), known: false };
  const base = Baseline.of({ H: Math.floor(data.fromT / 3600), hours: data.hours, launches: data.baseLaunches, at: clock, features, needHours: 0, needLaunches: 0, staleMs: Infinity });
  const hyp = new Set(hypothetical.map((h) => h.toLowerCase()));
  const real = knownReader({ now: () => Date.now() });
  const known = { of: (h) => (hyp.has(String(h).toLowerCase()) ? { handle: h, label: `${h} (hypothetical news)`, type: "news", hypothetical: true } : real.of(h)) };
  const byPost = new Map(), byHandle = new Map();
  for (const r of data.posterCoins) {
    let a = byPost.get(r.post_id); if (!a) byPost.set(r.post_id, a = []); a.push(r);
    const h = String(r.handle).toLowerCase(); let b = byHandle.get(h); if (!b) byHandle.set(h, b = []); b.push(r);
  }
  const handleOf = new Map([...data.lines.map((x) => [x.post_id, x.handle]), ...data.lines.filter((x) => x.quoted_id && x.quoted_handle).map((x) => [x.quoted_id, x.quoted_handle]), ...data.posts.map((p) => [p.id, p.handle])]);
  const roleAt = (handle) => { const nowS = Math.floor(clock / 1000); const hr = handle ? (byHandle.get(String(handle).toLowerCase()) ?? []).filter((r) => r.at <= nowS) : []; return hr.length ? roleFromRows(hr) : null; };
  const posters = {
    handleOf: (id) => handleOf.get(id) ?? null,
    posterOf: (id, handle) => {
      const nowS = Math.floor(clock / 1000);
      const rows = (byPost.get(id) ?? []).filter((r) => r.at <= nowS);
      return { rows, role: roleAt(handle) };
    },
    roleOf: roleAt,
  };
  const ev = new StoryEvents({ mode: "shadow", db: null, base: () => base, known, posters, now: () => clock, log: { warn() {}, info() {} }, cfg });
  // the stream: launches, stored lines, injected hypothetical lines; by time (launches first within a second)
  const items = [];
  for (const l of data.launches) items.push({ t: l.t, o: 0, l });
  let rekinded = 0;
  for (const x of data.lines) {
    const k = kinds && Object.hasOwn(kinds, x.post_id) && typeof kinds[x.post_id] === "string" ? kinds[x.post_id] : x.kind;
    if (k !== x.kind) rekinded++;
    items.push({ t: x.at, o: 1, x: { postId: x.post_id, handle: x.handle, subject: x.subject, happened: x.happened, kind: k, at: x.at, source: x.source ?? null, quotedId: x.quoted_id ?? null } });
  }
  const injected = [];
  if (hyp.size) for (const p of data.posts) if (hyp.has(String(p.handle ?? "").toLowerCase())) {
    const x = { postId: p.id, handle: p.handle, subject: "", happened: String(p.text ?? "").slice(0, 400), kind: "event", at: p.fetched_at, hypothetical: true };
    injected.push(x); items.push({ t: p.fetched_at, o: 2, x });
  }
  items.sort((a, b) => a.t - b.t || a.o - b.o);
  let lastTick = data.fromT;
  for (const it of items) {
    clock = Math.max(clock, it.t * 1000);
    if (it.t - lastTick >= 60) { ev.tick(); lastTick = it.t; }
    if (it.o === 0) ev.add({ mint: it.l.mint, creator: it.l.creator, name: it.l.name, symbol: it.l.symbol, timestamp: it.l.t, feats: parseFeats(it.l.feats) });
    else ev.line(it.x);
  }
  clock += (ev.cfg.retryS + 1) * 1000; ev.tick(); // settles the lines still waiting for their author's poster rows
  // rows dropped from memory after holdS (72 h) would not be in list(): replays are shorter than that
  return { rows: ev.list(), stats: ev.snapshot(), injected, rekinded };
}

const CASES = [
  { name: "Warren Buffett", re: /buff?ett?|warren/i, folds: ["bufet", "waren"], expect: "burst within 10 min of the first coin; sourced once an independent or news line of an event kind exists" },
  { name: "Nancy Pelosi", re: /pelosi/i, folds: ["pelosi", "nancy"], expect: "never News" },
  { name: "Michael Caine", re: /caine/i, folds: ["caine", "michael"], expect: "never News" },
  { name: "Elon / ELON", re: /\belon/i, folds: ["elon", "elonmusk"], expect: "never News (standing: never a subject)" },
  { name: "Bill Gates", re: /gates/i, folds: ["gates"], expect: "never News" },
  { name: "Mike Love", re: /mike\s*love/i, folds: ["mike"], expect: "never News" },
  { name: "Dead Internet", re: /dead\s*internet/i, folds: ["internet"], expect: "never News" },
  { name: "Jimmy Buffett / Margaritaville", re: /margarit|jimmy\s*buff/i, folds: ["margaritavile", "jimy"], expect: "never joined to Warren Buffett (negative case)" },
];

export function report(res, data, { hypothetical = [], all = false, legacyPersonal = false, kinds = null } = {}) {
  const out = [];
  const say = (s = "") => out.push(s);
  say(`replay ${iso(data.fromT)} -> ${iso(data.toT)} UTC: ${data.launches.length} launches, ${data.lines.length} stored post lines (state ok)`);
  say(`baseline: ${data.feats.length} features over ${data.hours} name_counts hours before the replay; ${data.baseLaunches} launches${data.estimated ? " (ESTIMATED: median launches per replayed hour x hours; the file has no name_hours)" : ""}`);
  say(`kinds: ${kinds ? `${res.rekinded ?? 0} stored line kind(s) replaced from --kinds` : "as stored"}; "personal" lines ${legacyPersonal ? "source through their subject field (--legacy-personal)" : "never source"}; "announce" lines never source`);
  if (hypothetical.length) say(`HYPOTHETICAL: ${hypothetical.join(", ")} treated as curated news, ${res.injected.length} injected event line(s) at their posts' read times`);
  const s = res.stats;
  say(`stats: launches ${s.launches}, spray-folded ${s.sprayFolded}, same-second-folded ${s.secondFolded}, burst tests ${s.tests}, common ${s.common}, bursts ${s.bursts} (tier 2 ${s.bursts2}, aliases ${s.aliases}), few-names ${s.fewNames}, warm-floor tests ${s.warmFloor}, word rows ${s.words} (common skipped ${s.wordsCommon}), lines event-kind ${s.lines.eventKind} announce ${s.lines.announce} matched ${s.lines.matched} curated ${s.lines.curated} independent ${s.lines.independent} weak ${s.lines.weak} (quorums ${s.lines.weakQuorum}) not-independent ${s.lines.notIndependent} self-named ${s.lines.selfNamed} unknown-poster ${s.lines.unknownPoster} (retried later ${s.lines.retryLater}) quoted ${s.lines.quoted} (author unknown ${s.lines.quotedUnknown}) pending ${s.lines.pending} new-rows ${s.lines.newRows} curated-mentions ${s.lines.curatedMention} rumour votes ${s.lines.rumourVotes} withdrawn ${s.lines.withdrawn}; add max ${s.add.maxMs} ms, over 1 ms ${s.add.over1ms}`);
  if (s.add.slow?.length) say(`slow adds: ${s.add.slow.map((x) => `${x.ms} ms (window ${x.window}, ring ${x.ring}, subjects ${x.subjects}${x.compacted ? ", compacted" : ""})`).join("; ")}`);
  const rows = res.rows.sort((a, b) => (a.first_burst_at ?? a.words_at ?? a.sourced_at ?? 0) - (b.first_burst_at ?? b.words_at ?? b.sourced_at ?? 0));
  const line = (r) => {
    const al = Object.entries(r.evidence.aliases ?? {}).map(([a, v]) => `${a}${v.burstAt ? `@${iso(v.burstAt).slice(6)}` : ""}`).join(",");
    const src = r.sourced_at != null ? `SOURCED ${iso(r.sourced_at)}${mins(r.sourced_at, r.first_seen)} by @${r.source_handle} (${r.news_type}${r.source_label ? `, ${r.source_label}` : ""}${r.evidence.sourceHypothetical ? ", HYPOTHETICAL" : ""}, by ${r.evidence.sourceMatch}${r.evidence.sourceVia ? `, quoted by @${r.evidence.sourceVia}` : ""}${r.evidence.sourceQuorum ? `, quorum ${r.evidence.sourceQuorum.join("+")}` : ""}) post ${r.source_post_id} posted ${iso(r.evidence.sourcePostedAt ?? postTime(r.source_post_id))}${r.evidence.curatedMentionAt ? `; curated mention ${iso(r.evidence.curatedMentionAt)}` : ""}${r.evidence.firstSource ? `; first sourced ${iso(r.evidence.firstSource.at)} by @${r.evidence.firstSource.handle} (${r.evidence.firstSource.newsType})` : ""}` : "not sourced";
    return `  [${r.key}] "${r.subject}" first coin ${iso(r.first_seen)} | burst ${r.first_burst_at != null ? `${iso(r.first_burst_at)}${mins(r.first_burst_at, r.first_seen)} ${r.burst_creators} units (e ${r.evidence.burst?.e}, tail ${r.evidence.burst?.tail})` : "-"} | words ${r.words_at != null ? `${iso(r.words_at)} ${r.words_kind} (${r.evidence.wordUnits} units)` : "-"} | ${src}${r.withdrawn_at != null ? ` | WITHDRAWN ${iso(r.withdrawn_at)}` : ""}${al ? ` | aliases ${al}` : ""}`;
  };
  const bursts = rows.filter((r) => r.first_burst_at != null);
  say(""); say(`BURST rows (${bursts.length}):`); for (const r of bursts) say(line(r));
  const sourced = rows.filter((r) => r.sourced_at != null);
  say(""); say(`SOURCED rows (${sourced.length}):`); for (const r of sourced) say(line(r));
  const words = rows.filter((r) => r.words_at != null && r.first_burst_at == null && r.sourced_at == null);
  say(""); say(`event-word-only rows (${words.length}):`); for (const r of words) say(line(r));
  if (all) { say(""); say(`all rows (${rows.length}):`); for (const r of rows) say(line(r)); }
  say(""); say("pass marks:");
  const find = (folds) => rows.filter((r) => folds.includes(r.key) || Object.keys(r.evidence.aliases ?? {}).some((a) => folds.includes(a)));
  const firstCoin = (re) => data.launches.find((l) => re.test(`${l.name} ${l.symbol}`)) ?? null;
  const count = (re) => { const c = new Set(); let n = 0; for (const l of data.launches) if (re.test(`${l.name} ${l.symbol}`)) { n++; c.add(l.creator); } return `${n} launches, ${c.size} wallets`; };
  for (const c of CASES) {
    const rs = find(c.folds), fc = firstCoin(c.re);
    if (!fc && !rs.length) { say(`  ${c.name}: ABSENT from the replayed launches (no name or ticker matches ${c.re}) and no row; expect ${c.expect}`); continue; }
    if (!rs.length) { say(`  ${c.name}: first coin ${iso(fc?.t)} "${fc?.name}" (${count(c.re)}); no row (no burst, no event words, no source); News: no`); continue; }
    for (const r of rs) say(`  ${c.name}: first coin ${iso(fc?.t)} "${fc?.name}" (${count(c.re)}) | row [${r.key}] burst ${r.first_burst_at != null ? `${iso(r.first_burst_at)}${mins(r.first_burst_at, fc?.t)}` : "-"} | words ${r.words_at != null ? iso(r.words_at) : "-"} | News: ${r.sourced_at != null ? `YES ${iso(r.sourced_at)} @${r.source_handle} ${r.news_type}${r.evidence.sourceHypothetical ? " HYPOTHETICAL" : ""}${r.evidence.firstSource ? ` (first ${iso(r.evidence.firstSource.at)} @${r.evidence.firstSource.handle} ${r.evidence.firstSource.newsType})` : ""}` : "no"}${r.withdrawn_at != null ? " (withdrawn)" : ""}`);
  }
  return out.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const o = parseArgs(process.argv.slice(2));
  const data = readReplay(o.db, o);
  const kinds = o.kinds ? JSON.parse(readFileSync(o.kinds, "utf8")) : null;
  const res = replay(data, { hypothetical: o.hypothetical, kinds, legacyPersonal: o.legacyPersonal });
  if (o.json) console.log(JSON.stringify({ stats: res.stats, rows: res.rows, injected: res.injected, rekinded: res.rekinded }, null, 1));
  else console.log(report(res, data, { ...o, kinds }));
}
