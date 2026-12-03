// Event timing records (lib/event-times.mjs, Fable plan step 7): prints each story event row's timeline, read-only, and
// exports it as JSON for a later study (attention set against how the coins did). Facts and times only: no labels.
//
//   node --disable-warning=ExperimentalWarning scripts/event-times.mjs [--db=<spore.sqlite>] [--since=<hours>]
//        [--key=<subject_key>] [--all] [--json] [--out=<file.json>]
//        [--replay[=<replay.sqlite>]] [--hypothetical-news=cnnbrk] [--hypothetical-line=<file.json>] [--live=<spore.sqlite>|none]
//        [--headers=off]
//
// Default: the server's database (default C:/Dev/sporepad/local/data/spore.sqlite), opened read-only (busy_timeout
// 30 s, query_only): story_events rows updated in the last --since hours (default 72), their event_times and
// event_coins records (primary keys), and at report time, by primary key only, coin_outcomes and coin_days for the
// first coin and the peak's leader, story_starts and story_gate for the tied keys. Each line names its clock and source
// and carries LOWER BOUND (watching since ...), HYPOTHETICAL, partial bucket, upper bound. --all: every row (default:
// rows with a burst, event words or a source). --json prints one JSON document; --out writes it to a file (the durable
// copy: story_buckets keeps 14 days, event_times 90).
//
// --replay: runs the event detector with timing on over a saved replay database (default
// C:/Dev/sporepad/local/event-replay/dec2.sqlite; scripts/event-replay.mjs replay(), all state in memory) with refs
// built from the copy as of the replay clock (coin_tags by tagged_at, poster_coins by at, story_buckets closed by then,
// x_posts), stream gaps from launch silences of 4+ minutes, and the cards step 5 would tie a header to (the source
// post, narratives with 2+ of its coins, narratives of the same 2+ word subject) noted every 5 replay minutes. Prints the
// timelines and the Dec 2 pass marks (exit code 1 on a miss). With --hypothetical-news a second run without it checks
// the real source. --live (default the server's database; none: skipped) adds stored model headers (stories, keyed by
// key) and outcomes (keyed by mint). --headers=off runs the detector as a server with EVENT_HEADERS=off would: no
// "subject" card ties (the Dec 2 marks then check the run and name ties alone). Limits: coin_tags holds the final tags (tie times are "no earlier than"); the copy's
// buckets end Dec 3 00:20, so no 48 h window closes.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { timelineOf, milestonesOf, TIMES_DEFAULTS } from "../lib/event-times.mjs";
import { postTime } from "../lib/story-events.mjs";
import { subjectKeyOf } from "../lib/subject-join.mjs";
import { readReplay, replay, hypLinesOf, readHeaderFacts, DEFAULT_DB as REPLAY_DB, DEFAULT_LIVE } from "./event-replay.mjs";

export function parseArgs(argv) {
  const o = { db: DEFAULT_LIVE, since: 72, key: null, all: false, json: false, out: null, replay: null, hypothetical: [], hypLine: null, live: DEFAULT_LIVE, headers: "shadow" };
  for (const a of argv) {
    const i = a.indexOf("="), k = (i < 0 ? a : a.slice(0, i)).replace(/^--/, ""), v = i < 0 ? null : a.slice(i + 1);
    if (k === "db") o.db = v;
    else if (k === "since") o.since = Number(v);
    else if (k === "key") o.key = v;
    else if (k === "all") o.all = true;
    else if (k === "json") o.json = true;
    else if (k === "out") o.out = v;
    else if (k === "replay") o.replay = v || REPLAY_DB;
    else if (k === "hypothetical-news") o.hypothetical = String(v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
    else if (k === "hypothetical-line") o.hypLine = v;
    else if (k === "live") o.live = v === "none" ? null : v;
    else if (k === "headers") o.headers = v === "off" ? "off" : "shadow";
  }
  return o;
}

const iso = (s) => (s == null ? "-" : new Date(s * 1000).toISOString().slice(5, 19).replace("T", " "));
const dur = (s) => (s >= 3600 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 60)} min`);
const short = (k) => (typeof k === "string" && /^\d{15,}$/.test(k) ? `post…${k.slice(-6)}` : k);
const openRO = (file) => { const db = new DatabaseSync(file, { readOnly: true }); db.exec("PRAGMA busy_timeout = 30000"); db.exec("PRAGMA query_only = ON"); return db; };
const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const lowerBound = (arr, t, key = (x) => x) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (key(arr[m]) < t) lo = m + 1; else hi = m; } return lo; };

// ---------------------------------------------------------------- one timeline line
/** A timeline item as one printed line (pure). */
export function lineOf(x) {
  const i = x.info ?? {};
  let d = "";
  switch (x.what) {
    case "row": d = `${JSON.stringify(i.subject)}${i.line ? " (started by a post line)" : ""}`; break;
    case "earliest_coin": d = `${i.name ? JSON.stringify(i.name) : "(no name kept)"}${i.symbol ? ` / ${i.symbol}` : ""}${i.mint ? ` ${i.mint.slice(0, 8)}…` : ""} via ${short(String(i.via ?? "?").replace(/^key:/, "key "))}${Number.isFinite(i.beforeRowS) && /^key:/.test(String(i.via)) ? `, ${dur(i.beforeRowS)} before the row` : ""}`; break;
    case "first_coin_key": d = `${i.name ? JSON.stringify(i.name) : "(no name kept)"}${i.symbol ? ` / ${i.symbol}` : ""}${i.mint ? ` ${i.mint.slice(0, 8)}…` : ""} [${short(x.ref)}, ${i.tie ?? "?"} tie]`; break;
    case "first_coin": d = `${i.name ? JSON.stringify(i.name) : "(no name kept)"}${i.symbol ? ` / ${i.symbol}` : ""}${i.mint ? ` ${i.mint.slice(0, 8)}…` : ""} [${x.ref}] basis ${i.basis}`; break;
    case "run_end": d = `${x.value} launches (${i.held} held, ${i.units} units, ${i.tracked} tracked${i.before ? `, ${i.before} before the row not held` : ""}${i.dropped ? `, ${i.dropped} over the cap` : ""}${i.gapsBridged ? `, ${i.gapsBridged} stream gap(s) bridged` : ""}${i.gapAfter ? "; a stream gap began right after: the end may be the gap's" : ""})`; break;
    case "posted": d = `post ${short(x.ref)} by @${i.handle ?? "?"} (own time)`; break;
    case "posted_link": d = `linking post ${short(x.ref)}${i.via ? ` by @${i.via}` : ""} (own time)`; break;
    case "burst": d = `${x.value ?? "?"} units at the test (${i.names ?? "?"} names), e ${i.e}, tail ${i.tail}${i.warmFloor ? ", warm-up floor" : ""}${i.via ? `, via ${i.via}` : ""}`; break;
    case "words": d = `${i.kind} (${x.value ?? "?"} units at the test)`; break;
    case "sourced": d = `@${i.handle} ${i.newsType}${i.label ? ` (${i.label})` : ""} by ${i.match}${i.via ? `, quoted by @${i.via}` : ""} post ${short(x.ref)}${i.replacedBy ? ` (replaced by ${short(i.replacedBy)})` : ""}`; break;
    case "first_read": d = `post ${short(x.ref)}${i.handle ? ` @${i.handle}` : ""}`; break;
    case "first_link": d = `post ${short(x.ref)}: ${x.value} coin(s) linking it by Spore's first read (first ${String(i.mint ?? "").slice(0, 8)}…)`; break;
    case "header": d = `${JSON.stringify(i.text)}${x.value ? " (showable)" : " (recorded only)"}`; break;
    case "header_refused": d = `refused: ${i.why}`; break;
    case "unsourced": d = `source cleared (${i.why}; @${i.handle ?? "?"} post from ${i.postedAt ? new Date(i.postedAt * 1000).toISOString().slice(0, 16) : "?"})${i.restored ? `, earlier source ${short(i.restored)} back` : ""}`; break;
    case "unwithdrawn": d = `withdrawal undone (${i.why}; by @${i.handle ?? "?"})`; break;
    case "header_card": d = `card ${short(x.ref)} (${i.tie})`; break;
    case "model_header": d = `${short(x.ref)} by ${i.by ?? "?"}`; break;
    case "tie": d = `${short(x.ref)} (${i.tie}${x.value != null ? `, ${x.value} own coins` : ""}${i.total != null ? ` of ${i.total}` : ""}${i.units != null ? `, ${i.units} units` : ""})`; break;
    case "first_buyers": d = `${x.value} buyers (${short(i.key)})`; break;
    case "peak": d = `${x.value} buyers / 5 min on ${short(i.key)} (${i.coins} coins, leader ${String(i.leaderMint ?? "").slice(0, 6)}… ${i.leaderBuyers}; site ${i.siteBuyers})`; break;
    case "peak_key": d = `${short(x.ref)}: ${x.value}`; break;
    case "peak_sum": d = `${x.value} = ${Object.entries(i.keys ?? {}).map(([k, v]) => `${short(k)} ${v}`).join(" + ")}`; break;
    case "withdrawn": d = `by @${i.handle ?? "?"} ${i.newsType ?? ""}`; break;
    case "reinstated": d = `by @${i.handle ?? "?"}`; break;
    case "window": d = `${x.value ?? "?"} of ${i.expected} site buckets seen; ${i.keys?.length ?? 0} keys, ${i.coins} coins`; break;
    default: d = x.ref ? short(x.ref) : "";
  }
  return `  ${iso(x.t)}  ${x.what.padEnd(14)} ${d}  [${x.clock}: ${x.source}]${x.flags.length ? `  ${x.flags.join("; ").replace(/watching since (\d+)/, (_, s) => `watching since ${iso(Number(s))}`)}` : ""}`;
}

// ---------------------------------------------------------------- the replay copy as refs
/** The copy's tables the timing refs read, in memory (they have no indexes): coins, coin_tags, poster_coins, story_buckets, x_posts, narratives, entities. */
export function readTimesFacts(file) {
  const db = openRO(file);
  try {
    const coins = new Map(db.prepare("SELECT mint, created_at, name, symbol FROM coins").all().map((r) => [r.mint, r]));
    const tags = new Map(), byNarr = new Map(), narrMints = new Map();
    for (const r of db.prepare("SELECT mint, narrative_id, tagged_at FROM coin_tags WHERE narrative_id IS NOT NULL").all()) {
      tags.set(r.mint, { n: Number(r.narrative_id), at: Number(r.tagged_at) });
      let a = byNarr.get(Number(r.narrative_id)); if (!a) byNarr.set(Number(r.narrative_id), a = []); a.push(Number(r.tagged_at));
      let b = narrMints.get(Number(r.narrative_id)); if (!b) narrMints.set(Number(r.narrative_id), b = []); b.push({ mint: r.mint, at: Number(r.tagged_at) });
    }
    for (const a of byNarr.values()) a.sort((x, y) => x - y);
    const pcByMint = new Map(), pcByPost = new Map();
    for (const r of db.prepare("SELECT mint, handle, post_id, creator, at FROM poster_coins").all()) {
      pcByMint.set(r.mint, r);
      let a = pcByPost.get(r.post_id); if (!a) pcByPost.set(r.post_id, a = []); a.push(r);
    }
    for (const a of pcByPost.values()) a.sort((x, y) => x.at - y.at);
    const sb = new Map();
    for (const r of db.prepare("SELECT story_key, t, buyers, buy_usd, coins, leader_mint, leader_buyers, site_buyers, flags FROM story_buckets ORDER BY story_key, t").all()) {
      let a = sb.get(r.story_key); if (!a) sb.set(r.story_key, a = []);
      a.push({ t: r.t, buyers: r.buyers, buyUsd: r.buy_usd, coins: r.coins, leaderMint: r.leader_mint, leaderBuyers: r.leader_buyers, siteBuyers: r.site_buyers, flags: r.flags });
    }
    const posts = new Map(db.prepare("SELECT id, handle, fetched_at FROM x_posts").all().map((r) => [r.id, r]));
    const narratives = hasTable(db, "narratives") ? db.prepare("SELECT id, about, created_at FROM narratives").all() : [];
    const entities = hasTable(db, "entities") ? db.prepare("SELECT id, name, created_at FROM entities").all() : [];
    return { coins, tags, byNarr, narrMints, pcByMint, pcByPost, sb, posts, narratives, entities };
  } finally { db.close(); }
}

/** Refs over the copy as of the replay clock (`clock()` ms): what was stored by then. `liveDb`: model headers (stories). */
export function copyRefs(F, { liveDb = null } = {}) {
  const hq = liveDb && hasTable(liveDb, "stories") ? liveDb.prepare("SELECT MIN(header_at) AS at, header_by AS hb FROM stories WHERE key = ? AND header_at IS NOT NULL AND header_at <= ? AND (header_by IS NULL OR header_by NOT LIKE 'refused%')") : null;
  return (clock) => {
    const nowS = () => Math.floor(clock() / 1000);
    return {
      coin(mint) {
        const c = F.coins.get(mint), n = nowS();
        if (!c || c.created_at > n) return null;
        const tg = F.tags.get(mint), pc = F.pcByMint.get(mint);
        return { narrativeId: tg && tg.at <= n ? tg.n : null, postId: pc && pc.at <= n ? pc.post_id : null };
      },
      keyCoins(key) {
        const n = nowS(), m = /^n:(\d+)$/.exec(key);
        if (m) { const a = F.byNarr.get(Number(m[1])) ?? []; return lowerBound(a, n + 1); }
        const a = F.pcByPost.get(key) ?? []; return lowerBound(a, n + 1, (x) => x.at);
      },
      keyFirst(key, sinceT) {
        const n = nowS(), m = /^n:(\d+)$/.exec(key);
        const list = m ? (F.narrMints.get(Number(m[1])) ?? []).filter((x) => x.at <= n).map((x) => x.mint) : (F.pcByPost.get(key) ?? []).filter((x) => x.at <= n).map((x) => x.mint);
        let best = null;
        for (const mint of list) { const c = F.coins.get(mint); if (c && Number.isFinite(c.created_at) && c.created_at >= sinceT && c.created_at <= n && (!best || c.created_at < best.created_at)) best = c; }
        return best ? { mint: best.mint, t: best.created_at, name: best.name ?? null, symbol: best.symbol ?? null, creator: F.pcByMint.get(best.mint)?.creator ?? null } : null;
      },
      buckets(key, since, limit) {
        const a = F.sb.get(key) ?? [], n = nowS(), out = [];
        for (let i = lowerBound(a, since, (x) => x.t); i < a.length && out.length < limit; i++) { if (a[i].t + 300 > n) break; out.push(a[i]); }
        return out;
      },
      siteSeen(from, to) { const a = F.sb.get("*") ?? [], n = nowS(); let c = 0; for (let i = lowerBound(a, from, (x) => x.t); i < a.length && a[i].t < to; i++) if (a[i].t + 300 <= n && (a[i].flags & 1) === 0) c++; return c; },
      header: hq ? (key) => { const r = hq.get(key, nowS()); return r?.at != null ? { at: r.at, by: r.hb ?? null } : null; } : undefined,
      post(id) { const p = F.posts.get(String(id)); return p ? { readAt: p.fetched_at ?? null, handle: p.handle ?? null } : null; },
      links(id, _handle, limit = 200) { const a = F.pcByPost.get(String(id)) ?? [], n = nowS(); return a.filter((r) => r.at <= n).slice(0, limit).map((r) => ({ mint: r.mint, at: r.at, creator: r.creator })); },
    };
  };
}

/** Stream gaps from launch silences of `minS`+ seconds (a replay has no socket to report them). */
export function gapsOfLaunches(launches, minS = 240) {
  const out = [];
  for (let i = 1; i < launches.length; i++) if (launches[i].t - launches[i - 1].t >= minS) out.push({ from: launches[i - 1].t, to: launches[i].t });
  return out;
}

/**
 * The cards step 5 would tie a header to, as of `nowS` (the replay's stand-in for lib/coinrows.mjs noteCards): the
 * source post, a narrative holding 2+ coins linking it (tagged by then), narratives / named things whose about / name has
 * the header subject's key (made by then). Every 5 replay minutes, headers under 24 h from their post only.
 */
export function cardNoter(F, everyS = 300) {
  const subj = (t) => { try { return subjectKeyOf(t).key; } catch { return ""; } };
  const nAbout = F.narratives.map((n) => ({ key: `n:${n.id}`, sk: typeof n.about === "string" ? subj(n.about) : "", at: Number(n.created_at) })).filter((x) => x.sk);
  const eName = F.entities.map((e) => ({ key: `e:${e.id}`, sk: typeof e.name === "string" ? subj(e.name) : "", at: Number(e.created_at) })).filter((x) => x.sk);
  let last = 0;
  return (nowS, ev) => {
    if (nowS - last < everyS) return;
    last = nowS;
    for (const h of ev.headers()) {
      const t0 = Number.isFinite(h.postedAt) ? Math.min(h.postedAt, h.sourcedAt ?? h.postedAt) : h.sourcedAt;
      if (!(nowS - t0 < 86_400)) continue;
      const ties = [{ key: h.postId, tie: "post" }];
      const byN = new Map();
      for (const r of F.pcByPost.get(h.postId) ?? []) { if (r.at > nowS) break; const tg = F.tags.get(r.mint); if (tg && tg.at <= nowS) byN.set(tg.n, (byN.get(tg.n) ?? 0) + 1); }
      for (const [n, k] of byN) if (k >= 2) ties.push({ key: `n:${n}`, tie: "coins" });
      const sk = subj(h.subject);
      if (sk) for (const x of [...nAbout, ...eName]) if (x.sk === sk && x.at <= nowS && !ties.some((t) => t.key === x.key)) ties.push({ key: x.key, tie: "subject" });
      ev.noteCards(h.key, ties, nowS);
    }
  };
}

/** Runs the replay with timing on; `{ res, rows: [{ row, records, timeline, ties, coins }], gaps, data }`. */
export function replayTimes(file, { hypothetical = [], hypLines = [], liveDb = null, F = null, headers = "shadow" } = {}) {
  const data = readReplay(file, { hypothetical });
  F ??= readTimesFacts(file);
  const texts = hypLines.length ? new Map([...readHeaderFacts(file, hypLines.flatMap((l) => [l.post_id, l.quoted_id])).posts].map(([k, v]) => [k, v.post?.text ?? null])) : null;
  const gaps = gapsOfLaunches(data.launches);
  let lastSb = 0; for (const a of F.sb.values()) if (a.length && a[a.length - 1].t > lastSb) lastSb = a[a.length - 1].t;
  const res = replay(data, { hypothetical, hypLines, texts, gaps, times: { refs: copyRefs(F, { liveDb }), cfg: { rowsPerTick: Infinity, budgetMs: Infinity } }, headers, onTick: cardNoter(F), endAt: Math.max(data.toT, lastSb + 600) });
  const T = res.ev.times;
  const rows = res.rows.map((row) => ({ row, records: T.recordsOf(row), timeline: T.timeline(row), ties: T.tiesOf(row), coins: T.coinsOf(row) }));
  return { res, rows, gaps, data, stats: T.snapshot(), F, headers };
}

// ---------------------------------------------------------------- the Dec 2 pass marks
const D = (s) => Math.floor(Date.parse(`${s}Z`) / 1000);
const A1LON9 = /196067$/;
/** The Dec 2 pass marks over replayTimes rows (`hyp`: the run with the cnnbrk hypothetical; `real`: the run without, or null). `{ lines, misses, other }`. */
export function dec2Marks(hyp, real = null) {
  const lines = [], misses = [];
  const ok = (cond, label, got) => { lines.push(`  ${cond ? "PASS" : "MISS"} ${label}${got != null ? `: ${got}` : ""}`); if (!cond) misses.push(label); };
  const R = (rows, k) => rows.find((x) => x.row.key === k) ?? null;
  const rec = (x, what, ref = null) => x?.records.find((r) => r.what === what && (ref == null || r.ref === ref)) ?? null;
  const b = R(hyp.rows, "bufet");
  if (!b) { ok(false, "Buffett row [bufet] exists", null); return { lines, misses, other: [] }; }
  const fcs = b.records.filter((r) => r.what === "first_coin").sort((x, y) => x.t - y.t), fc = fcs[0] ?? null;
  ok(fc?.t === D("2026-12-02T00:44:25") && fc?.info?.floor === true && fc?.info?.watchFrom === D("2026-12-02T00:43:55") && /buffet/i.test(String(fc?.info?.name)) && fc?.info?.symbol === "RIP",
    "1. first_coin 00:44:25 BUFFETCOIN / RIP, lower bound, watching since 00:43:55", fc ? `${iso(fc.t)} ${fc.info.name} / ${fc.info.symbol} floor ${fc.info.floor} watchFrom ${iso(fc.info.watchFrom)}` : "none");
  ok(lineOf(timelineOf([fc].filter(Boolean))[0] ?? { what: "x", flags: [], info: {} }).includes("LOWER BOUND"), "1. the printed first-coin line says LOWER BOUND", null);
  const w = rec(b, "words"), bu = rec(b, "burst");
  ok(w?.t === D("2026-12-02T00:44:27") && bu?.t === D("2026-12-02T00:47:22"), "2. words 00:44:27, burst 00:47:22", `${iso(w?.t)}, ${iso(bu?.t)}`);
  const CNN = "2127905560725000278", s = rec(b, "sourced", CNN), fr = rec(b, "first_read", CNN), fl = rec(b, "first_link", CNN), hd = rec(b, "header", CNN);
  ok(s?.t === D("2026-12-02T02:33:08") && s?.info?.postedAt === D("2026-12-01T23:19:54") && s?.info?.hypothetical === true, "3. sourced 02:33:08 (HYPOTHETICAL), post's own time Dec 1 23:19:54", s ? `${iso(s.t)} posted ${iso(s.info.postedAt)} hyp ${!!s.info.hypothetical}` : "none");
  ok(fr?.t === D("2026-12-02T02:33:08"), "3. first_read 02:33:08", iso(fr?.t));
  ok(fl?.t === D("2026-12-02T02:31:42"), "3. first_link 02:31:42", fl ? `${iso(fl.t)} (${fl.value} coins at the read)` : "none");
  if (hyp.headers === "off") lines.push("  (skipped) 3. header: EVENT_HEADERS off in this run (no headers, no subject card ties)");
  else ok(hd?.t === D("2026-12-02T02:33:08") && hd?.info?.hypothetical === true, "3. header 02:33:08 (HYPOTHETICAL)", hd ? `${iso(hd.t)} ${JSON.stringify(hd.info.text)}` : "none");
  const t3032 = rec(b, "tie", "n:3032"), pk = rec(b, "peak"), ps = rec(b, "peak_sum");
  ok(t3032 != null, "4. n:3032 tied", t3032 ? `${iso(t3032.t)} (${t3032.info.tie}; no earlier than its tags: the copy holds final tags)` : "no");
  ok(pk?.value === 892 && pk?.t === D("2026-12-02T03:05:00") && pk?.info?.key === "n:3032" && pk?.info?.leaderBuyers === 599 && pk?.info?.coins === 14,
    "4. peak 892 at 03:05 on n:3032 (leader 599, 14 coins)", pk ? `${pk.value} at ${iso(pk.t)} on ${short(pk.info.key)} leader ${pk.info.leaderMint?.slice(0, 6)}… ${pk.info.leaderBuyers}, ${pk.info.coins} coins` : "none");
  ok(ps?.value >= 903, "5. peak_sum at least 903", ps ? `${ps.value} at ${iso(ps.t)} = ${Object.entries(ps.info.keys).map(([k, v]) => `${short(k)} ${v}`).join(" + ")}` : "none");
  const ec = rec(b, "earliest_coin");
  ok(ec?.t === D("2026-12-02T00:44:25") && ec?.info?.floor === true && ec?.info?.via === "run:bufet", "1. earliest_coin 00:44:25 (the run's, lower bound)", ec ? `${iso(ec.t)} via ${ec.info.via} floor ${ec.info.floor}` : "none");
  if (real) {
    const rb = R(real.rows, "bufet"), rs = rb?.records.filter((r) => r.what === "sourced").sort((x, y) => x.t - y.t)[0] ?? null;
    ok(rs?.t === D("2026-12-02T13:11:26") && /watcherguru/i.test(String(rs?.info?.handle)), "6. without the hypothetical: sourced 13:11:26 @WatcherGuru", rs ? `${iso(rs.t)} @${rs.info.handle} ${rs.info.newsType} by ${rs.info.match}` : "none");
    const wl = rb ? rec(rb, "first_link", "2128114563405197643") : null;
    ok(wl?.value === 1, "6. @WatcherGuru first_link: 1 coin linking it by the read (13:10:44)", wl ? `${iso(wl.t)} ${wl.value}` : "none");
    const rn = rb ? rec(rb, "tie", "n:3032") : null;
    ok(rn != null, "6. n:3032 tied without the hypothetical", rn ? `${iso(rn.t)} (${rn.info.tie})` : "no");
  }
  // the earliest coins of the other sourced rows (the check's table): a tied key's earlier filed coin counts
  const early = { hanukah: ["2026-12-02T11:33:29", "Hanukkah FcjP3G (n:3161)"], bluebery: ["2026-12-02T11:56:01", "Amazon Cat 8R2stV (n:3237)"], merge: ["2026-12-02T18:43:47", "The Merge FFzocy (post / n:3252)"] };
  for (const [k, [at, what]] of Object.entries(early)) {
    const x = R(hyp.rows, k), e = x ? rec(x, "earliest_coin") : null;
    ok(e != null && e.t <= D(at), `[${k}] earliest_coin no later than ${at.slice(11)} (${what})`, e ? `${iso(e.t)} ${e.info.name ?? ""} via ${e.info.via}` : "none");
  }
  { const x = R(hyp.rows, "colectpraise"), e = x ? rec(x, "earliest_coin") : null, l = x ? rec(x, "first_link", "2128105507206439122") : null;
    ok(e != null && e.t <= D("2026-12-02T12:34:26"), "[colectpraise] earliest_coin no later than 12:34:26 (Collect & Praise 6vMSoG)", e ? `${iso(e.t)} ${e.info.name ?? ""} via ${e.info.via}` : "none");
    ok(l?.value === 1, "[colectpraise] first_link: 1 coin linking it by the read (12:34:41)", l ? String(l.value) : "none"); }
  { const x = R(hyp.rows, "hanukah"), fb = x ? rec(x, "first_buyers") : null;
    ok(fb?.t <= D("2026-12-02T12:00:00"), "[hanukah] first_buyers no later than 12:00 (n:3161 66)", fb ? `${fb.value} at ${iso(fb.t)} (${short(fb.info.key)})` : "none"); }
  // negatives
  for (const x of hyp.rows) {
    for (const r of x.records.filter((q) => q.what === "tie")) {
      if (/^(?:t|g|e):/.test(r.ref)) ok(false, `no t:/g:/e: tie [${x.row.key}] ${r.ref}`, null);
      if ((r.info?.tie === "name" || r.info?.tie === "name-post") && !(r.info?.units >= 2)) ok(false, `no tie from fewer than 2 units [${x.row.key}] ${r.ref}`, r.info?.units);
      if ((x.row.key === "leader" || x.row.key === "wraped") && A1LON9.test(r.ref)) ok(false, `[${x.row.key}] not tied to the @a1lon9 post`, r.ref);
    }
    const p = rec(x, "peak");
    if (p) { const W0 = Math.floor(Math.min(x.row.started_at, ...x.records.filter((q) => q.what === "first_coin" || q.what === "first_link" || q.what === "earliest_coin").map((q) => q.t)) / 300) * 300; if (p.t < W0 - 86_400 || p.t >= x.row.started_at + TIMES_DEFAULTS.spanS) ok(false, `peak inside its window [${x.row.key}]`, iso(p.t)); }
    if (["nsa", "colectpraise", "merge"].includes(x.row.key)) {
      const lf = x.records.filter((q) => q.what === "first_coin");
      ok(lf.every((q) => q.info?.mint && q.t !== x.row.started_at), `[${x.row.key}] (line-started) no first_coin at the line's time`, lf.length ? lf.map((q) => `${iso(q.t)} ${q.info.basis} ${q.info.name ?? ""}`).join("; ") : "none");
    }
  }
  if (!misses.some((m) => /a1lon9|t:\/g:\/e:|fewer than 2/.test(m))) lines.push("  PASS negatives: no t:/g:/e: tie, no tie from fewer than 2 units, Leader and Wrapped not tied to the @a1lon9 post");
  const mg = R(hyp.rows, "merge"), mfl = mg?.records.find((r) => r.what === "first_link");
  lines.push(`  (report) The Merge first_link ${mfl ? iso(mfl.t) : "none"} (map: 18:43:47)`);
  // other sourced rows against the map's table: reported, not failed
  const MAP = { hanukah: "n:3161 538 at 12:15", colectpraise: "post 119 at 12:35", skydoge: "post 230 at 13:00", bluebery: "none on the post (name tie n:3237 57 at 19:50)", nsa: "post 3 at 18:35", merge: "n:3252 272 at 20:00", wraped: "post 26 at 21:25" };
  const other = [];
  for (const [k, m] of Object.entries(MAP)) {
    const x = R(hyp.rows, k), p = x ? rec(x, "peak") : null, q = x ? rec(x, "peak_sum") : null;
    other.push(`  [${k}] map: ${m} | record: ${p ? `peak ${p.value} at ${iso(p.t)} on ${short(p.info.key)}` : "no peak"}${q ? `, sum ${q.value} at ${iso(q.t)}` : ""} | ties ${x ? x.ties.map((t) => `${short(t.key)}(${t.tie})`).join(" ") || "none" : "no row"}`);
  }
  return { lines, misses, other };
}

// ---------------------------------------------------------------- the live report
/** Reads the server's records (read-only, keyed): `[{ row, records, coins, facts }]`. */
export function readLive(file, { since = 72, key = null, nowS = Math.floor(Date.now() / 1000) } = {}) {
  const db = openRO(file);
  try {
    if (!hasTable(db, "story_events")) return { rows: [], note: "no story_events table" };
    const rows = key ? db.prepare("SELECT * FROM story_events WHERE subject_key = ? ORDER BY started_at").all(key) : db.prepare("SELECT * FROM story_events WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT 500").all(nowS - since * 3600);
    const timed = hasTable(db, "event_times");
    const tq = timed ? db.prepare("SELECT what, ref, t, value, info, at FROM event_times WHERE subject_key = ? AND started_at = ?") : null;
    const cq = timed ? db.prepare("SELECT mint, t, how, narrative_id, post_id FROM event_coins WHERE subject_key = ? AND started_at = ?") : null;
    const oq = hasTable(db, "coin_outcomes") ? db.prepare("SELECT peak1_usd, buyers1, peak6_usd, buyers6, peak24_usd, buyers24, done, partial FROM coin_outcomes WHERE mint = ?") : null;
    const dq = hasTable(db, "coin_days") ? db.prepare("SELECT day, high_usd, low_usd, close_usd, buyers, trades, volume_usd FROM coin_days WHERE mint = ? ORDER BY day LIMIT 7") : null;
    const sq = hasTable(db, "story_starts") ? db.prepare("SELECT start_at, source, first_buyers_at FROM story_starts WHERE story_key = ?") : null;
    const gq = hasTable(db, "story_gate") ? db.prepare("SELECT hour, at, buyers, lift FROM story_gate WHERE story_key = ? ORDER BY hour LIMIT 48") : null;
    const out = [];
    for (const x of rows) {
      const row = { key: x.subject_key, started_at: x.started_at, subject: x.subject, first_seen: x.first_seen, first_burst_at: x.first_burst_at, burst_creators: x.burst_creators, words_at: x.words_at, words_kind: x.words_kind, sourced_at: x.sourced_at, source_handle: x.source_handle, source_post_id: x.source_post_id, source_label: x.source_label, news_type: x.news_type, withdrawn_at: x.withdrawn_at, updated_at: x.updated_at, evidence: (() => { try { return JSON.parse(x.evidence); } catch { return {}; } })() };
      const records = tq ? tq.all(x.subject_key, x.started_at).map((r) => ({ what: r.what, ref: r.ref, t: r.t, value: r.value, info: (() => { try { return r.info == null ? null : JSON.parse(r.info); } catch { return null; } })(), at: r.at })) : [];
      // the row's own fields fill in what the records do not have yet (rows from before the timing records, or a server
      // not running them): the same milestones, and first_seen as a time-only first coin (no mint, no bound known; never
      // for a line's row, whose first_seen is the line's time)
      const have = new Set(records.map((r) => `${r.what}|${r.ref}`));
      for (const m of milestonesOf(row)) if (!have.has(`${m.what}|${m.ref}`)) records.push({ ...m, fromRow: true });
      if (!records.some((r) => r.what === "first_coin") && Number.isFinite(row.first_seen) && row.first_seen < row.started_at) records.push({ what: "first_coin", ref: row.key, t: row.first_seen, value: null, info: { mint: null, basis: "first_seen", floor: false }, fromRow: true });
      const coins = cq ? cq.all(x.subject_key, x.started_at).map((c) => ({ mint: c.mint, t: c.t, how: c.how, narrativeId: c.narrative_id, postId: c.post_id })) : [];
      const facts = { outcomes: {}, days: {}, starts: {}, gate: {} };
      const mints = new Set([...records.filter((r) => r.what === "first_coin" && r.info?.mint).map((r) => r.info.mint), ...records.filter((r) => r.what === "peak" && r.info?.leaderMint).map((r) => r.info.leaderMint)]);
      for (const c of coins.slice(0, 200)) mints.add(c.mint);
      for (const m of mints) { const o = oq?.get(m); if (o) facts.outcomes[m] = { ...o }; }
      for (const r of records.filter((q) => q.what === "first_coin" && q.info?.mint)) { const d = dq?.all(r.info.mint); if (d?.length) facts.days[r.info.mint] = d.map((y) => ({ ...y })); }
      for (const r of records.filter((q) => q.what === "tie")) { const s = sq?.get(r.ref); if (s) facts.starts[r.ref] = { ...s }; const g = gq?.all(r.ref); if (g?.length) facts.gate[r.ref] = g.map((y) => ({ ...y })); }
      out.push({ row, records, coins, facts });
    }
    return { rows: out, note: timed ? null : "no event_times table yet: the server writes it once it runs this code (a restart, the owner's call)" };
  } finally { db.close(); }
}

/** The rows a report lists by default: a burst, event words or a source. */
const listed = (row, all) => all || row.first_burst_at != null || row.words_at != null || row.sourced_at != null;

/** The printed report of rows `[{ row, records, coins?, facts? }]`. */
export function reportRows(rows, { all = false } = {}) {
  const out = [];
  for (const x of rows) {
    if (!listed(x.row, all)) continue;
    const r = x.row, al = Object.keys(r.evidence?.aliases ?? {});
    out.push("", `[${r.key}] "${r.subject}"${al.length ? ` (aliases ${al.join(", ")})` : ""} row started ${iso(r.started_at)}; ${x.records.length} records, ${x.coins?.length ?? 0} tracked coins`);
    for (const it of timelineOf(x.records)) if (it.what !== "peak_key") out.push(lineOf(it));
    const pks = x.records.filter((q) => q.what === "peak_key").sort((a, b) => b.value - a.value);
    if (pks.length) out.push(`  per key: ${pks.map((q) => `${short(q.ref)} ${q.value} at ${iso(q.t)}`).join("; ")}`);
    if (x.facts) {
      for (const [m, o] of Object.entries(x.facts.outcomes ?? {})) out.push(`  outcome ${m.slice(0, 8)}… (stored): peak cap 1 h $${o.peak1_usd ?? "-"} / 6 h $${o.peak6_usd ?? "-"} / 24 h $${o.peak24_usd ?? "-"}; buyers 1 h ${o.buyers1 ?? "-"} / 6 h ${o.buyers6 ?? "-"} / 24 h ${o.buyers24 ?? "-"}${o.partial ? " (partial)" : ""}`);
      for (const [k, g] of Object.entries(x.facts.gate ?? {})) out.push(`  story gate ${short(k)}: ${g.map((y) => `${iso(y.at)} ${y.buyers} counted buyers / 30 min`).slice(0, 3).join("; ")}`);
    }
  }
  return out.join("\n");
}

const jsonOf = (rows, extra = {}) => ({ ...extra, rows: rows.map((x) => ({ key: x.row.key, startedAt: x.row.started_at, subject: x.row.subject, timeline: timelineOf(x.records), coins: x.coins ?? [], ties: x.ties ?? undefined, facts: x.facts ?? undefined })) });

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const o = parseArgs(process.argv.slice(2));
  if (o.replay) {
    const hypLines = o.hypLine ? hypLinesOf(JSON.parse(readFileSync(o.hypLine, "utf8"))) : [];
    const liveDb = o.live && existsSync(o.live) ? openRO(o.live) : null;
    try {
      const F = readTimesFacts(o.replay);
      const t0 = Date.now();
      const hyp = replayTimes(o.replay, { hypothetical: o.hypothetical, hypLines, liveDb, F, headers: o.headers });
      const ms = Date.now() - t0;
      const real = o.hypothetical.length || hypLines.length ? replayTimes(o.replay, { liveDb, F, headers: o.headers }) : null;
      const marks = dec2Marks(hyp, real);
      const S = hyp.stats;
      const head = [
        `event times replay over ${o.replay}: ${iso(hyp.data.fromT)} -> ${iso(hyp.data.toT)} UTC, ${hyp.data.launches.length} launches (${(ms / 1000).toFixed(1)} s)`,
        `event headers ${o.headers}; ${o.hypothetical.length ? `HYPOTHETICAL: ${o.hypothetical.join(", ")} treated as curated news` : "no hypothetical news accounts"}${hypLines.length ? `; HYPOTHETICAL lines from ${o.hypLine}: ${hypLines.length}` : ""}; model headers ${liveDb ? `from ${o.live} (stories, keyed)` : "not read (--live=none)"}`,
        `stream gaps (launch silences of 4+ min): ${hyp.gaps.map((g) => `${iso(g.from)} -> ${iso(g.to)}`).join("; ") || "none"}; the detector started ${iso(hyp.res.ev.startS)}`,
        `timing: ${S.records.written} records (${Object.entries(S.records.byWhat).map(([k, v]) => `${k} ${v}`).join(", ")}), coins kept ${S.coins.kept}, launches after a run ended ${S.coins.afterRun}, ties post ${S.ties.post} coins ${S.ties.coins} subject ${S.ties.subject} name ${S.ties.name} name-post ${S.ties.namePost} (refused by share ${S.ties.refusedShare}, by row share ${S.ties.refusedRow}, capped ${S.ties.capped}), first coins flagged lower bound ${S.floorFlagged}, errors ${S.errors}${S.lastError ? ` (${S.lastError})` : ""}`,
        `pass: ${S.pass.runs} passes, ${S.pass.rows} row passes (replay: every due row each tick), max ${S.pass.maxMs} ms a pass, max ${S.pass.rowMaxMs} ms a row, ${(S.pass.reads / Math.max(S.pass.rows, 1)).toFixed(1)} reads and ${(S.pass.readRows / Math.max(S.pass.rows, 1)).toFixed(1)} rows read per row pass; records per row ${(S.records.written / Math.max(hyp.rows.length, 1)).toFixed(1)} over ${hyp.rows.length} rows`,
      ];
      const shown = hyp.rows.filter((x) => listed(x.row, o.all));
      const doc = { replay: o.replay, hypothetical: o.hypothetical, gaps: hyp.gaps, stats: S, marks: marks.lines, misses: marks.misses, other: marks.other, ...jsonOf(shown) };
      if (o.out) writeFileSync(o.out, JSON.stringify(doc, null, 1));
      if (o.json) console.log(JSON.stringify(doc, null, 1));
      else {
        console.log(head.join("\n"));
        console.log(reportRows(shown, { all: true }));
        console.log("\nties per row (burst, word and sourced rows):");
        for (const x of shown) console.log(`  [${x.row.key}] ${x.ties.map((t) => `${short(t.key)}(${t.tie})`).join(" ") || "none"}`);
        console.log("\nDec 2 pass marks:"); console.log(marks.lines.join("\n"));
        console.log("\nother sourced rows against the map's table (reported, not failed):"); console.log(marks.other.join("\n"));
        if (real) { console.log("\nwithout the hypothetical, Buffett:"); const rb = real.rows.find((x) => x.row.key === "bufet"); if (rb) console.log(reportRows([rb], { all: true })); }
      }
      if (marks.misses.length) process.exitCode = 1;
    } finally { liveDb?.close(); }
  } else {
    const L = readLive(o.db, { since: o.since, key: o.key });
    const doc = { db: o.db, note: L.note, ...jsonOf(L.rows.filter((x) => listed(x.row, o.all))) };
    if (o.out) writeFileSync(o.out, JSON.stringify(doc, null, 1));
    if (o.json) console.log(JSON.stringify(doc, null, 1));
    else { if (L.note) console.log(`note: ${L.note}`); console.log(`${L.rows.length} story_events rows${o.key ? ` for ${o.key}` : ` updated in the last ${o.since} h`}`); console.log(reportRows(L.rows, { all: o.all })); }
  }
}
