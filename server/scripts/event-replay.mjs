// Replays the story event detector (lib/story-events.mjs, STORY_EVENTS=shadow) over a saved database, read-only, with
// all state in memory: every launch of wave_launches (the dropped SOL ones included) and every stored post line, in time
// order, against a name baseline made from name_counts hours before the replay starts. Prints per subject the timeline
// (first coin, burst, event words, sourced, withdrawn) and the pass marks of the Dec 2 replay.
//
//   node --disable-warning=ExperimentalWarning scripts/event-replay.mjs [--db=<file>] [--hypothetical-news=cnnbrk[,h2]]
//        [--from=<unix s>] [--to=<unix s>] [--base-hours=48] [--json] [--all] [--legacy-personal] [--kinds=<file.json>]
//        [--hypothetical-line=<file.json>] [--live=<spore.sqlite>|none]
//
// --db: default C:/Dev/sporepad/local/event-replay/dec2.sqlite (tables wave_launches, name_counts, post_lines, x_posts,
// poster_coins). --hypothetical-news: HYPOTHETICAL, labelled as such in the output: those handles count as curated news
// accounts, and each of their stored posts gets an injected line of kind "event" (its own text as the sentence) at the
// time the post was read (x_posts.fetched_at). --all: list every row, not only bursts and sourced ones.
// --legacy-personal: lines of kind "personal" source through their own subject field, as before Dec 3 (deaths were
// "personal" before commit 655f623; the Dec 2 file's Buffett deaths are). --kinds: a JSON object { post_id: kind } that
// replaces the stored kind of those lines (a re-read under the Dec 3 kinds, which split "announce" off "event"; stored
// lines from before Dec 3 carry "event" for both); the output says how many were replaced.
// --hypothetical-line: HYPOTHETICAL, labelled: a JSON file { line: { post_id, handle, subject, happened, kind, at, source,
// quoted_id } } (or such a line itself, or an array of them), a line the stored data does not hold (e.g. the @cnnbrk
// Buffett obituary read once through the post-line local prompt), replayed at its `at`; a post it covers gets no injected
// raw-text line from --hypothetical-news.
//
// EVENT HEADERS (EVENT_HEADERS, Fable plan step 5; lib/story-events.mjs eventHeader, lib/coinrows.mjs cardEvent): the
// detector runs with headers in shadow, and the output lists per sourced row the header it would give its cards (or why
// none), its time against the source post's own time and against Spore's first read of it (x_posts.fetched_at), the
// 15-minute pass for each, grounding (the header's tail is the stored line's own tail and that line still passes
// checkLine against the post text in the file), the cards it would tie to in the file (the source post's card, the
// narratives holding 2+ of its coins, the narratives / named things of the same 2+ word subject) and, from --live
// (default C:/Dev/sporepad/local/data/spore.sqlite, read-only, one keyed read per card key; none: skipped), those cards'
// stored headers. Negatives: a header on an unsourced or withdrawn row, from a non-event source line, or for the
// coin-only subjects (Caine, Selena, Chi, Bery, Pelosi, Gates, ELON, Margaritaville) sets exit code 1.
//
// The baseline: per feature the distinct creators summed over the --base-hours name_counts hours before the first replayed hour
// (when the file has name_hours, the launches of those hours; otherwise the launches are estimated as the median launches
// per replayed hour x the baseline hours, said in the output). Descriptions are not in a saved replay file: event words
// come from names and tickers only.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { StoryEvents, roleFromRows, postTime, eventHeader, sourceLineOf, groundedInPost } from "../lib/story-events.mjs";
import { checkLine } from "../lib/post-lines.mjs";
import { subjectKeyOf } from "../lib/subject-join.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { parseFeats } from "../lib/name-features.mjs";
import { knownReader } from "../lib/posters.mjs";

export const DEFAULT_DB = "C:/Dev/sporepad/local/event-replay/dec2.sqlite";
export const DEFAULT_LIVE = "C:/Dev/sporepad/local/data/spore.sqlite";
/** The 15-minute mark of step 5: a header within this many seconds of the source post. */
export const HEADER_PASS_S = 900;
/** Labels of hypothetical news handles (otherwise the handle). */
const HYP_LABELS = { cnnbrk: "CNN Breaking News" };
/** Coin-only subjects that must never get an event header (row keys or aliases, folded). */
export const NEVER_HEADED = ["caine", "selena", "chi", "bery", "pelosi", "gates", "elon", "margaritavile"];

export function parseArgs(argv) {
  const o = { db: DEFAULT_DB, hypothetical: [], from: null, to: null, baseHours: 48, json: false, all: false, legacyPersonal: false, kinds: null, hypLine: null, live: DEFAULT_LIVE };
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
    else if (k === "hypothetical-line") o.hypLine = v;
    else if (k === "live") o.live = v === "none" ? null : v;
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
    const lines = db.prepare(`SELECT pl.post_id, pl.subject, pl.happened, pl.kind, pl.at, pl.source, pl.quoted_id, x.handle, q.handle AS quoted_handle, x.text, q.text AS quoted_text FROM post_lines pl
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
 * Event timing records (scripts/event-times.mjs --replay; lib/event-times.mjs): `times` `{ refs(clockMs) → refs, cfg }`
 * turns them on (refs see only what was stored by the replay clock), `gaps` `[{ from, to }]` (unix s) are the stream
 * gaps told to the detector when the clock passes their end, `onTick(nowS, ev)` runs before each tick and `endAt`
 * (unix s) keeps ticking each minute after the last item until then. The result then carries `ev` (the detector).
 * `headers`: the detector's EVENT_HEADERS mode (default shadow; off: no headers, no card ties).
 */
export function replay(data, { hypothetical = [], cfg = {}, kinds = null, legacyPersonal = false, hypLines = [], texts = null, times = null, gaps = [], onTick = null, endAt = null, headers = "shadow" } = {}) {
  if (legacyPersonal) cfg = { ...cfg, legacyPersonal: true };
  let clock = data.fromT * 1000;
  const features = {};
  for (const x of data.feats) features[x.f] = { C: Number(x.c), W: Number(x.w), known: false };
  const base = Baseline.of({ H: Math.floor(data.fromT / 3600), hours: data.hours, launches: data.baseLaunches, at: clock, features, needHours: 0, needLaunches: 0, staleMs: Infinity });
  const hyp = new Set(hypothetical.map((h) => h.toLowerCase()));
  const real = knownReader({ now: () => Date.now() });
  const known = { of: (h) => (hyp.has(String(h).toLowerCase()) ? { handle: h, label: HYP_LABELS[String(h).toLowerCase()] ?? h, type: "news", hypothetical: true } : real.of(h)) };
  const byPost = new Map(), byHandle = new Map();
  for (const r of data.posterCoins) {
    let a = byPost.get(r.post_id); if (!a) byPost.set(r.post_id, a = []); a.push(r);
    const h = String(r.handle).toLowerCase(); let b = byHandle.get(h); if (!b) byHandle.set(h, b = []); b.push(r);
  }
  const handleOf = new Map([...hypLines.map((x) => [x.post_id, x.handle]), ...data.lines.map((x) => [x.post_id, x.handle]), ...data.lines.filter((x) => x.quoted_id && x.quoted_handle).map((x) => [x.quoted_id, x.quoted_handle]), ...data.posts.map((p) => [p.id, p.handle])]);
  const textOf = new Map();
  for (const x of data.lines) { if (x.text) textOf.set(x.post_id, x.text); if (x.quoted_id && x.quoted_text) textOf.set(x.quoted_id, x.quoted_text); }
  for (const x of data.posts) if (x.text) textOf.set(x.id, x.text);
  for (const x of hypLines) if (typeof x.text === "string" && x.text) textOf.set(x.post_id, x.text);
  if (texts) for (const [k, v] of texts) if (typeof v === "string" && v && !textOf.has(k)) textOf.set(k, v);
  const roleAt = (handle) => { const nowS = Math.floor(clock / 1000); const hr = handle ? (byHandle.get(String(handle).toLowerCase()) ?? []).filter((r) => r.at <= nowS) : []; return hr.length ? roleFromRows(hr) : null; };
  const posters = {
    handleOf: (id) => handleOf.get(id) ?? null,
    posterOf: (id, handle) => {
      const nowS = Math.floor(clock / 1000);
      const rows = (byPost.get(id) ?? []).filter((r) => r.at <= nowS);
      return { rows, role: roleAt(handle) };
    },
    roleOf: roleAt,
    // the stored post texts (event headers' grounding, as dbPosterReader.textOf live): the lines' posts and quoted posts,
    // the hypothetical accounts' posts, a hypothetical line's own `text`, and `texts` (post id → text)
    textOf: (id) => textOf.get(id) ?? null,
  };
  const ev = new StoryEvents({ mode: "shadow", db: null, base: () => base, known, posters, now: () => clock, log: { warn() {}, info() {} }, cfg, headers,
    times: times ? { mode: "on", refs: times.refs(() => clock), cfg: times.cfg ?? {} } : null });
  const gapq = [...(gaps ?? [])].sort((a, b) => a.to - b.to);
  let gi = 0;
  const tick = () => {
    while (gi < gapq.length && gapq[gi].to * 1000 <= clock) { ev.gap(gapq[gi].from * 1000, gapq[gi].to * 1000); gi++; }
    if (onTick) onTick(Math.floor(clock / 1000), ev);
    ev.tick();
  };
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
  const hypIds = new Set(hypLines.map((x) => x.post_id));
  for (const x of hypLines) {
    const l = { postId: x.post_id, handle: x.handle, subject: x.subject, happened: x.happened, kind: x.kind, at: x.at, source: x.source ?? null, quotedId: x.quoted_id ?? null, hypothetical: true };
    injected.push(l); items.push({ t: x.at, o: 1, x: l });
  }
  if (hyp.size) for (const p of data.posts) if (hyp.has(String(p.handle ?? "").toLowerCase()) && !hypIds.has(p.id)) {
    const x = { postId: p.id, handle: p.handle, subject: "", happened: String(p.text ?? "").slice(0, 400), kind: "event", at: p.fetched_at, hypothetical: true };
    injected.push(x); items.push({ t: p.fetched_at, o: 2, x });
  }
  items.sort((a, b) => a.t - b.t || a.o - b.o);
  let lastTick = data.fromT;
  for (const it of items) {
    clock = Math.max(clock, it.t * 1000);
    if (it.t - lastTick >= 60) { tick(); lastTick = it.t; }
    if (it.o === 0) ev.add({ mint: it.l.mint, creator: it.l.creator, name: it.l.name, symbol: it.l.symbol, timestamp: it.l.t, feats: parseFeats(it.l.feats) });
    else ev.line(it.x);
  }
  clock += (ev.cfg.retryS + 1) * 1000; tick(); // settles the lines still waiting for their author's poster rows
  if (Number.isFinite(endAt)) while (clock < endAt * 1000) { clock += 60_000; tick(); }
  // rows dropped from memory after holdS (72 h) would not be in list(): replays are shorter than that
  return { rows: ev.list(), stats: ev.snapshot(), injected, rekinded, ...(times ? { ev } : null) };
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

// ---------------------------------------------------------------- event headers (step 5)
/** A --hypothetical-line file's lines: `{ line }`, a line, or an array of either. */
export function hypLinesOf(j) {
  const list = Array.isArray(j) ? j : [j];
  return list.map((x) => x?.line ?? x).filter((x) => x && typeof x.post_id === "string" && typeof x.happened === "string" && Number.isFinite(x.at));
}

/**
 * What the headers section reads from the replay file, read-only and light (keyed or small-table reads): per post id the
 * post (handle, text, fetched_at), the coins linking it (poster_coins) and their names (wave_launches) and narratives
 * (coin_tags), the narratives' abouts and the named things' names (for subject ties).
 */
export function readHeaderFacts(file, postIds) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 30000"); db.exec("PRAGMA query_only = ON");
    const xp = db.prepare("SELECT id, handle, text, fetched_at FROM x_posts WHERE id = ?"), pc = db.prepare("SELECT mint, creator FROM poster_coins WHERE post_id = ?");
    const nm = db.prepare("SELECT name, symbol FROM wave_launches WHERE mint = ? LIMIT 1");
    const tg = hasTable(db, "coin_tags") ? db.prepare("SELECT narrative_id FROM coin_tags WHERE mint = ?") : null;
    const posts = new Map();
    for (const id of new Set(postIds.filter(Boolean))) {
      const x = xp.get(id) ?? null;
      const coins = pc.all(id).map((r) => ({ mint: r.mint, creator: r.creator, ...(nm.get(r.mint) ?? {}), nid: tg?.get(r.mint)?.narrative_id ?? null }));
      posts.set(id, { post: x, coins });
    }
    const narratives = hasTable(db, "narratives") ? db.prepare("SELECT id, title, about FROM narratives").all() : [];
    const entities = hasTable(db, "entities") ? db.prepare("SELECT id, name FROM entities").all() : [];
    return { posts, narratives, entities };
  } finally { db.close(); }
}

/** The live stories rows of card keys (one keyed read each on stories_key): key → [{ id, header_at, header_by, title, claim }]. */
export function readBaseline(file, keys) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 30000"); db.exec("PRAGMA query_only = ON");
    const q = db.prepare("SELECT id, key, first_at, header_at, header_by, title, claim FROM stories WHERE key = ?");
    return new Map([...new Set(keys)].map((k) => [k, q.all(k)]));
  } finally { db.close(); }
}

/**
 * The headers section: per sourced row its header (or refusal), times, pass marks, grounding and card ties; the
 * negatives. Returns `{ text, rows: [...], negatives: [...], cardKeys }`. `facts` from readHeaderFacts; `baseline`
 * from readBaseline or null; `hypLines` the --hypothetical-line lines.
 */
export function headersReport(res, data, facts, { baseline = null, hypLines = [] } = {}) {
  const out = [], say = (x = "") => out.push(x), rows = [], negatives = [];
  const linesBy = new Map([...data.lines.map((l) => [l.post_id, l]), ...hypLines.map((l) => [l.post_id, { ...l, hypothetical: true }])]);
  const subj = (t) => { try { return subjectKeyOf(t).key; } catch { return ""; } };
  const nAbout = facts.narratives.map((n) => ({ key: `n:${n.id}`, sk: typeof n.about === "string" ? subj(n.about) : "" })).filter((x) => x.sk);
  const eName = facts.entities.map((e) => ({ key: `e:${e.id}`, sk: typeof e.name === "string" ? subj(e.name) : "" })).filter((x) => x.sk);
  const cardKeys = [];
  say(""); say(`EVENT HEADERS (EVENT_HEADERS shadow; pass = a header within ${HEADER_PASS_S} s of the source post, grounding 100%):`);
  for (const r of res.rows.filter((x) => x.sourced_at != null).sort((a, b) => a.sourced_at - b.sourced_at)) {
    // the header the detector kept (evidence.header: it may be an earlier source's, kept when a later source's line could
    // not head); its refusal otherwise
    const eh = r.evidence.header ?? null, built = !!(eh && !eh.refused && typeof eh.text === "string");
    const kept = built && eh.postId !== r.source_post_id;
    const hPost = built ? eh.postId : r.source_post_id;
    const sl = kept ? r.evidence.lines.find((l) => l.postId === hPost && l.kind === "event") ?? null : sourceLineOf(r);
    const h = built ? { ok: true, text: eh.text, show: eh.show === true, rest: sl ? sl.happened.replace(/^(?:poster|quoted post) \S+ /i, "") : "" } : { ok: false, why: eh?.refused ?? eventHeader(r).why };
    const pf = facts.posts.get(hPost) ?? { post: null, coins: [] };
    const postedAt = r.evidence.sourcePostedAt ?? postTime(r.source_post_id), readAt = pf.post?.fetched_at ?? null, at = eh?.at ?? r.sourced_at;
    const o = { key: r.key, subject: r.subject, source: r.source_handle, newsType: r.news_type, label: r.source_label, postId: r.source_post_id, hypothetical: !!(r.evidence.sourceHypothetical || sl?.hypothetical),
      line: sl?.happened ?? null, keptFrom: kept ? hPost : null, lineKind: sl?.kind ?? null, header: h.ok ? h.text : null, refused: h.ok ? null : h.why, show: h.ok ? h.show : false,
      chars: h.ok ? [...h.text].length : null, words: h.ok ? h.text.split(/\s+/).length : null, at, postedAt, readAt,
      afterPost: postedAt != null ? at - postedAt : null, afterRead: readAt != null ? at - readAt : null };
    o.passPost = o.header != null && o.afterPost != null && o.afterPost <= HEADER_PASS_S;
    o.passRead = o.header != null && o.afterRead != null && o.afterRead <= HEADER_PASS_S;
    // grounding: the header's tail is the stored line's tail, and that line still passes checkLine against the post text
    if (h.ok) {
      const stored = linesBy.get(sl?.quotedId && !linesBy.has(hPost) ? sl.quotedId : hPost) ?? null;
      const tailOk = !!stored && stored.happened === sl.happened && stored.happened.endsWith(` ${h.rest}`) && h.text.endsWith(` ${h.rest}`);
      let quoted = null;
      if (stored?.quoted_id) { const q = facts.posts.get(stored.quoted_id)?.post; if (q?.text) quoted = { text: q.text, handle: q.handle }; }
      const why = stored ? checkLine({ subject: stored.subject, happened: stored.happened, kind: stored.kind }, pf.post?.text ?? "", { handle: pf.post?.handle ?? stored.handle ?? "", quoted, coins: pf.coins.filter((c) => c.name).slice(0, 8).map((c) => ({ name: c.name, symbol: c.symbol })) }) : "no stored line";
      // strict: every number and capitalised word of the tail is in the post or its quoted post (never a coin name)
      const own = `${pf.post?.text ?? ""} ${quoted?.text ?? ""} ${sl?.quotedId ? facts.posts.get(sl.quotedId)?.post?.text ?? "" : ""}`;
      const strict = groundedInPost(h.rest, own);
      o.grounding = { tail: tailOk, check: why ?? "pass", strict, pass: tailOk && why == null && strict };
    }
    // ties: the source post's card; narratives with 2+ of its coins; narratives / named things of the same subject key
    const ties = [{ key: r.source_post_id, tie: "post" }];
    const byN = new Map(); for (const c of pf.coins) if (c.nid != null) byN.set(c.nid, (byN.get(c.nid) ?? 0) + 1);
    for (const [nid, n] of byN) if (n >= 2) ties.push({ key: `n:${nid}`, tie: "coins", coins: n });
    const sk = subj(r.subject);
    if (sk) for (const x of [...nAbout, ...eName]) if (x.sk === sk && !ties.some((t) => t.key === x.key)) ties.push({ key: x.key, tie: "subject" });
    o.subjectKey = sk; o.ties = ties;
    for (const t of ties) cardKeys.push(t.key);
    if (baseline) for (const t of ties) {
      const b = (baseline.get(t.key) ?? []).filter((x) => x.header_at != null).sort((a, b) => a.header_at - b.header_at)[0] ?? null;
      t.baseline = b ? { story: `s:${b.id}`, headerAt: b.header_at, by: b.header_by, title: b.title, claim: b.claim, afterPost: postedAt != null ? b.header_at - postedAt : null } : null;
    }
    rows.push(o);
    const t = (x) => (x == null ? "-" : `${x} s`);
    say(`  [${r.key}] "${r.subject}" @${r.source_handle} ${r.news_type}${o.hypothetical ? " HYPOTHETICAL" : ""} post ${r.source_post_id}`);
    say(`      line (${o.lineKind}): ${o.line}`);
    say(o.header ? `      HEADER${o.show ? "" : " (recorded, not shown: unlisted source)"}: "${o.header}" (${o.chars} chars, ${o.words} words)` : `      no header: ${o.refused}`);
    say(`      at ${iso(at)}; post's own time ${iso(postedAt)} (+${t(o.afterPost)}${o.header ? `, ${o.passPost ? "PASS" : "MISS"}` : ""}); Spore's first read ${iso(readAt)} (+${t(o.afterRead)}${o.header ? `, ${o.passRead ? "PASS" : "MISS"}` : ""})`);
    if (o.grounding) say(`      grounding: tail ${o.grounding.tail ? "same" : "DIFFERENT"}, stored line checkLine ${o.grounding.check}, post text ${o.grounding.strict ? "holds every name and number" : "LACKS a name or number"} -> ${o.grounding.pass ? "PASS" : "FAIL"}`);
    if (o.keptFrom) say(`      (kept from the earlier source post ${o.keptFrom}: the current source's line could not head)`);
    say(`      cards: ${ties.map((x) => `${x.key} (${x.tie}${x.coins ? ` ${x.coins} coins` : ""})${x.baseline !== undefined ? ` baseline ${x.baseline ? `${x.baseline.story} ${iso(x.baseline.headerAt)} by ${x.baseline.by} (+${t(x.baseline.afterPost)}): ${x.baseline.title ?? ""} :: ${x.baseline.claim ?? ""}` : "no stored header"}` : ""}`).join("; ")}`);
  }
  // negatives
  const folds = (r) => [r.key, ...Object.keys(r.evidence.aliases ?? {})];
  for (const r of res.rows) {
    const eh = r.evidence.header, built = eh && !eh.refused;
    if (!built) continue;
    if (r.sourced_at == null) negatives.push(`header on an unsourced row [${r.key}]`);
    if (r.withdrawn_at != null && eh.withdrawnAt == null) negatives.push(`live header on a withdrawn row [${r.key}]`);
    const hl = eh.postId === r.source_post_id ? sourceLineOf(r) : r.evidence.lines.find((l) => l.postId === eh.postId) ?? null;
    if (hl?.kind !== "event") negatives.push(`header from a ${hl?.kind} line [${r.key}]`);
    if (!/^\S+(?: \S+)*? (?:reports|reported|says|said) /.test(eh.text) || !(eh.text.startsWith("Post by ") || eh.show === true)) negatives.push(`header without a source and a reporting verb [${r.key}]`);
    if (folds(r).some((k) => NEVER_HEADED.includes(k))) negatives.push(`header for a coin-only subject [${r.key}]`);
  }
  const hs = rows.filter((x) => x.header), grounded = hs.filter((x) => x.grounding?.pass);
  say(""); say(`headers: ${hs.length} of ${rows.length} sourced rows (shown with on: ${hs.filter((x) => x.show).length}); refused: ${rows.filter((x) => !x.header).map((x) => `${x.key} ${x.refused}`).join(", ") || "none"}`);
  say(`  within ${HEADER_PASS_S} s of the post's own time: ${hs.filter((x) => x.passPost).length}/${hs.length}; of Spore's first read: ${hs.filter((x) => x.passRead).length}/${hs.length}; grounding: ${grounded.length}/${hs.length}`);
  say(`  negatives (unsourced, withdrawn, non-event line, ${NEVER_HEADED.join("/")}): ${negatives.length ? negatives.join("; ") : "none"}`);
  return { text: out.join("\n"), rows, negatives, cardKeys };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const o = parseArgs(process.argv.slice(2));
  const data = readReplay(o.db, o);
  const kinds = o.kinds ? JSON.parse(readFileSync(o.kinds, "utf8")) : null;
  const hypLines = o.hypLine ? hypLinesOf(JSON.parse(readFileSync(o.hypLine, "utf8"))) : [];
  const hypTexts = hypLines.length ? new Map([...readHeaderFacts(o.db, hypLines.flatMap((l) => [l.post_id, l.quoted_id])).posts].map(([k, v]) => [k, v.post?.text ?? null])) : null;
  const res = replay(data, { hypothetical: o.hypothetical, kinds, legacyPersonal: o.legacyPersonal, hypLines, texts: hypTexts });
  const sourced = res.rows.filter((r) => r.sourced_at != null);
  const facts = readHeaderFacts(o.db, sourced.flatMap((r) => [r.source_post_id, ...(r.evidence.lines ?? []).map((l) => l.quotedId)]).concat(hypLines.map((l) => l.post_id)));
  let hr = headersReport(res, data, facts, { hypLines });
  if (o.live) { try { hr = headersReport(res, data, facts, { hypLines, baseline: readBaseline(o.live, hr.cardKeys) }); } catch (e) { console.error(`live baseline skipped: ${e.message}`); } }
  if (o.json) console.log(JSON.stringify({ stats: res.stats, rows: res.rows, injected: res.injected, rekinded: res.rekinded, headers: hr.rows, negatives: hr.negatives }, null, 1));
  else { console.log(report(res, data, { ...o, kinds })); if (hypLines.length) console.log(`HYPOTHETICAL lines from ${o.hypLine}: ${hypLines.length}`); console.log(hr.text); }
  if (hr.negatives.length) process.exitCode = 1;
}
