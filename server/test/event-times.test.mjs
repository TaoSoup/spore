// Event timing records (lib/event-times.mjs, Fable plan step 7): the records a row's fields give, the "watching since"
// bound, the first coin of a row's run (aliases, line-started rows, restored rows), the run's end, the ties (2 units,
// shares, never t:/g:/e:, a cap), the buyer peaks (one key vs the sum), the write modes, restart, the off switch and
// the pass's bounds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventTimes, milestonesOf, coverageOf, tiesOf, peaksOf, timelineOf, tieable, silenceEnds, TIMES_DEFAULTS } from "../lib/event-times.mjs";
import { StoryEvents, foldWord } from "../lib/story-events.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { Db } from "../lib/db.mjs";

const T0 = 1_796_172_000; // Dec 2 2026, 00:40 UTC
const W = TIMES_DEFAULTS.windowS;

/** Refs that count their calls; `coins` mint → { narrativeId, postId }, `totals` key → n, `rows` key → buckets. */
function stubRefs({ coins = {}, totals = {}, rows = {}, posts = {}, links = {}, headers = {} } = {}) {
  const calls = { coin: 0, keyCoins: 0, buckets: 0, header: 0, post: 0, links: 0, siteSeen: 0, keyFirst: 0 };
  return {
    calls,
    coin: (m) => { calls.coin++; return coins[m] ?? null; },
    keyCoins: (k) => { calls.keyCoins++; return totals[k] ?? 0; },
    buckets: (k, since, limit) => { calls.buckets++; return (rows[k] ?? []).filter((b) => b.t >= since).slice(0, limit); },
    siteSeen: () => { calls.siteSeen++; return 0; },
    header: (k) => { calls.header++; return headers[k] ?? null; },
    post: (id) => { calls.post++; return posts[id] ?? null; },
    links: (id) => { calls.links++; return links[id] ?? []; },
  };
}
/** A detector with timing on a fake clock and a ready baseline (as test/story-events.test.mjs). */
function make({ features = { buffett: 1, warren: 3 }, known = {}, posters = {}, refs = stubRefs(), db = null, times = "on", cfg = {}, tcfg = {} } = {}) {
  const clock = { ms: T0 * 1000 };
  const f = {};
  for (const [w, C] of Object.entries(features)) f[w] = { C, W: C, known: false };
  const base = Baseline.of({ launches: 50_000, hours: 48, at: clock.ms, features: f, needHours: 0, needLaunches: 0, staleMs: Infinity });
  const ev = new StoryEvents({
    mode: "shadow", db, base: () => base, now: () => clock.ms, cfg, headers: "shadow",
    known: { of: (h) => known[String(h).toLowerCase()] ?? null },
    posters: { handleOf: () => null, posterOf: (id, h) => posters[String(h).toLowerCase()] ?? { rows: [], role: null }, roleOf: () => null, textOf: () => "Warren Buffett died at age 96. Fiona the hippo turned 9" },
    times: { mode: times, refs, cfg: tcfg },
  });
  return { ev, clock, refs };
}
let seq = 0;
const launch = (ev, clock, { name, symbol = "", creator = `w${seq}`, dt = 30, mint = `m${seq}` }) => {
  clock.ms += dt * 1000; seq++;
  ev.add({ mint, creator, name, symbol, timestamp: Math.floor(clock.ms / 1000) });
  return mint;
};
const rowOf = (ev, key) => ev.list().find((r) => r.key === key) ?? null;
const recs = (ev, key, what = null) => { const r = rowOf(ev, key); return r ? ev.times.recordsOf(r).filter((x) => what == null || x.what === what) : []; };
const BUFFETT = ["Warren Buffett", "Buffett Inu", "BuffettBank", "RIP Warren Buffett", "Buffett Forever", "Oracle Buffett", "Buffett Legacy", "Warren Buffett Coin"];
const buffett = (m, { prefix = "c", dt = 30 } = {}) => BUFFETT.map((name, i) => launch(m.ev, m.clock, { name, symbol: i === 0 ? "WB" : "", creator: `${prefix}${i}`, dt }));

test("milestonesOf: every field maps to its record; an upgraded source gives two sourced rows; withdrawal and reinstatement both", () => {
  const row = { key: "bufet", started_at: 100, first_burst_at: 110, burst_creators: 30, words_at: 105, words_kind: "rip", sourced_at: 200, source_post_id: "P2", source_handle: "cnn", source_label: "CNN", news_type: "curated", withdrawn_at: 300,
    evidence: { burst: { units: 8, names: 5, e: 0.1, tail: 1e-9, warmFloor: true }, wordUnits: 2, sourceMatch: "subject", sourcePostedAt: 150, firstSource: { at: 180, handle: "x", postId: "P1", newsType: "independent", match: "sentence" },
      header: { at: 200, text: "CNN reports X", postId: "P2", show: true, newsType: "curated", cards: [{ key: "n:1", tie: "subject", at: 210 }] }, withdrawnBy: { postId: "P3", handle: "cnn", newsType: "curated" },
      reinstated: { at: 400, postId: "P4", handle: "cnn" }, curatedMentionAt: 250, rumourAt: 260 } };
  const m = milestonesOf(row), by = (w) => m.filter((x) => x.what === w);
  assert.deepEqual([by("burst")[0].t, by("burst")[0].value, by("burst")[0].info.warmFloor], [110, 8, true]);
  assert.deepEqual([by("words")[0].t, by("words")[0].info.kind], [105, "rip"]);
  assert.deepEqual(by("sourced").map((x) => [x.ref, x.t]).sort(), [["P1", 180], ["P2", 200]]);
  assert.equal(by("sourced").find((x) => x.ref === "P2").info.postedAt, 150);
  assert.deepEqual([by("header")[0].ref, by("header")[0].value, by("header_card")[0].ref], ["P2", 1, "n:1"]);
  assert.deepEqual([by("withdrawn")[0].t, by("withdrawn")[0].ref, by("reinstated")[0].t], [300, "P3", 400]);
  assert.deepEqual([by("curated_mention")[0].t, by("rumour")[0].t], [250, 260]);
  assert.ok(m.every((x) => x.mode === "once"));
  // a refused header is its own record; nothing for an unset field
  assert.deepEqual(milestonesOf({ key: "x", started_at: 1, evidence: { header: { at: 5, refused: "kind", postId: "Q" } } }).map((x) => [x.what, x.info.why]), [["header_refused", "kind"]]);
  assert.deepEqual(milestonesOf({ key: "x", started_at: 1, evidence: {} }), []);
});

test("coverageOf: a lower bound right after start or a stream gap, not 31 minutes after; an old gap changes nothing", () => {
  assert.deepEqual(coverageOf(1030, 1000, [], W), { watchFrom: 1000, floor: true });
  assert.deepEqual(coverageOf(1000 + 31 * 60, 1000, [], W), { watchFrom: 1000, floor: false });
  assert.deepEqual(coverageOf(20_000, 1000, [{ from: 15_000, to: 19_990 }], W), { watchFrom: 19_990, floor: true });
  assert.deepEqual(coverageOf(20_000, 1000, [{ from: 2000, to: 3000 }], W), { watchFrom: 3000, floor: false });
  assert.deepEqual(coverageOf(20_000, 1000, [{ from: 20_100, to: 21_000 }], W), { watchFrom: 1000, floor: false }); // a gap after the coin
  assert.deepEqual(coverageOf(null, 1000), { watchFrom: null, floor: false });
});

test("first coin: the run's first launch with mint and ticker, a lower bound right after start; an alias adds its own; printed as LOWER BOUND", () => {
  const m = make({ features: { buffett: 1, warren: 1 } });
  const mints = buffett(m);
  const fc = recs(m.ev, "bufet", "first_coin");
  assert.equal(fc.length, 1);
  assert.deepEqual([fc[0].ref, fc[0].t, fc[0].info.mint, fc[0].info.name, fc[0].info.symbol, fc[0].info.basis, fc[0].info.floor, fc[0].info.watchFrom], ["bufet", T0 + 30, mints[0], "Warren Buffett", "WB", "run", true, T0 + 30]);
  assert.match(timelineOf(fc).map((x) => x.flags.join(" ")).join(""), /LOWER BOUND \(watching since/);
  // warren bursts and joins as an alias: its own first coin (the run's first launch naming warren)
  for (let i = 0; i < 8; i++) launch(m.ev, m.clock, { name: ["Warren B", "Warren Buffett Fund", "Warren Oracle Buffett", "Warren Buffett Coin X", "Saint Warren Buffett"][i % 5], creator: `wa${i}` });
  assert.ok(rowOf(m.ev, "bufet").evidence.aliases?.waren);
  const fw = recs(m.ev, "bufet", "first_coin").find((x) => x.ref === "waren");
  assert.equal(fw.t, T0 + 30); // "Warren Buffett" was the first launch naming warren too
  // 31 minutes of other launches first: the first coin is no longer a lower bound
  const n = make();
  for (let i = 0; i < 5; i++) launch(n.ev, n.clock, { name: `Quiet${i}`, creator: `q${i}`, dt: 500 });
  buffett(n);
  assert.equal(recs(n.ev, "bufet", "first_coin")[0].info.floor, false);
  // a stream gap that ended just before: a lower bound again ("watching since" the gap's end)
  const g = make();
  for (let i = 0; i < 4; i++) launch(g.ev, g.clock, { name: `Quiet${i}`, creator: `q${i}`, dt: 500 });
  const Tg = Math.floor(g.clock.ms / 1000);
  g.ev.gap(g.clock.ms - 3_600_000, g.clock.ms);
  buffett(g);
  const gf = recs(g.ev, "bufet", "first_coin")[0];
  assert.deepEqual([gf.info.floor, gf.info.watchFrom, gf.t], [true, Tg, Tg + 30]);
  assert.equal(m.ev.snapshot().times.floorFlagged >= 1, true);
});

test("first coin: a row started by a post line never takes the line's time; the first launch naming it after the row does", () => {
  const known = { cnn: { handle: "CNN", label: "CNN", type: "news" } };
  const m = make({ known, features: { fiona: 1 } });
  m.ev.line({ postId: "1", handle: "CNN", subject: "Fiona", happened: "Poster says Fiona the hippo turned 9", kind: "event", at: T0 });
  m.ev.tick();
  const r = rowOf(m.ev, "fiona");
  assert.ok(r); assert.equal(r.first_seen, T0);
  assert.equal(recs(m.ev, "fiona", "first_coin").length, 0, "no coin time from the line");
  const mint = launch(m.ev, m.clock, { name: "Fiona Hippo", symbol: "FIONA", creator: "f1", dt: 120 });
  const fc = recs(m.ev, "fiona", "first_coin");
  assert.deepEqual([fc.length, fc[0].t, fc[0].info.mint, fc[0].info.basis], [1, T0 + 120, mint, "after_row"]);
});

test("run end: launches after windowS without one naming the row are not its coins; a stream gap inside the silence bridges it", () => {
  const m = make();
  buffett(m);
  m.clock.ms += (W + 60) * 1000;
  for (let i = 0; i < 3; i++) launch(m.ev, m.clock, { name: `Other${i}`, creator: `o${i}`, dt: 5 }); // the stream ran on
  m.ev.tick();
  const re = recs(m.ev, "bufet", "run_end");
  assert.equal(re.length, 1); assert.equal(re[0].t, T0 + 8 * 30); assert.equal(re[0].value, 8);
  const late = launch(m.ev, m.clock, { name: "Buffett Again", creator: "late", dt: 10 });
  assert.equal(m.ev.times.coinsOf(rowOf(m.ev, "bufet")).some((c) => c.mint === late), false);
  assert.equal(m.ev.snapshot().times.coins.afterRun, 1);
  // a silent stream never ends a run: no launch at all for an hour, then a gap is reported and the run goes on
  const g = make({ refs: stubRefs({ coins: {} }) });
  buffett(g);
  g.clock.ms += 3600 * 1000; g.ev.tick();
  assert.equal(recs(g.ev, "bufet", "run_end").length, 0);
  g.ev.gap(g.clock.ms - 3590 * 1000, g.clock.ms);
  launch(g.ev, g.clock, { name: "Buffett After", creator: "after", dt: 5 });
  assert.equal(g.ev.snapshot().times.coins.afterRun, 0);
});

test("tiesOf: 2 units needed; a narrative needs half of its coins and a fifth of the run's tagged coins; a post half of its links", () => {
  const coin = (i, n, p = null, u = `u${i}`) => ({ mint: `x${i}`, unit: u, narrativeId: n, postId: p });
  // one unit (a spray) never ties
  assert.deepEqual(tiesOf({ coins: [coin(1, 7, null, "s"), coin(2, 7, null, "s")], totals: new Map([["n:7", 2]]) }).ties, []);
  // Buffett n:3032 shape: 47 of 67, 45% of the run's tagged coins → tied
  const run = [...Array.from({ length: 47 }, (_, i) => coin(i, 3032)), ...Array.from({ length: 5 }, (_, i) => coin(100 + i, 3067)), ...Array.from({ length: 52 }, (_, i) => coin(200 + i, 9000 + i))];
  const r = tiesOf({ coins: run, totals: new Map([["n:3032", 67], ["n:3067", 6]]) });
  assert.deepEqual(r.ties.map((t) => t.key), ["n:3032"]);
  assert.deepEqual(r.refused.map((x) => [x.key, x.why]), [["n:3067", "rowShare"]]); // 5 of 6, but 5% of the run's tagged coins
  // Leader / Wrapped shape: 2 of 6 coins linking the @a1lon9 post → refused
  const lp = tiesOf({ coins: [coin(1, null, "196067"), coin(2, null, "196067")], totals: new Map([["196067", 6]]) });
  assert.deepEqual([lp.ties.length, lp.refused[0].why], [0, "share"]);
  // a key missing from totals is asked for (need), never guessed; t:/g:/e: keys never
  assert.deepEqual(tiesOf({ coins: [coin(1, 5), coin(2, 5)] }).need, ["n:5"]);
  for (const k of ["t:buffett", "g:12", "e:302", "*"]) assert.equal(tieable(k), false);
  assert.equal(tieable("n:1"), true); assert.equal(tieable("2127905560725000278"), true);
});

test("peaksOf: one key's peak (892) vs the summed peak (903); earliest wins a tie; the window's edges; partial carried", () => {
  const b = (t, buyers, extra = {}) => ({ t, buyers, coins: 14, leaderMint: "EtzMao", leaderBuyers: 599, siteBuyers: 2116, flags: 0, ...extra });
  const s = new Map([
    ["n:3032", [b(3 * 3600 + 300, 892), b(3 * 3600 + 600, 877), b(3 * 3600 + 3000, 522)]],
    ["n:3060", [b(3 * 3600 + 300, 2), b(3 * 3600 + 3000, 381)]],
    ["post", [b(2 * 3600, 64, { flags: 1 }), b(100 * 3600, 5000)]],
  ]);
  const p = peaksOf(s, 2 * 3600, 48 * 3600);
  assert.deepEqual([p.peak.value, p.peak.key, p.peak.t, p.peak.leaderBuyers, p.peak.coins], [892, "n:3032", 3 * 3600 + 300, 599, 14]);
  assert.deepEqual([p.peakSum.value, p.peakSum.t, p.peakSum.keys], [903, 3 * 3600 + 3000, { "n:3032": 522, "n:3060": 381 }]);
  assert.deepEqual([p.firstBuyers.t, p.firstBuyers.value, p.firstBuyers.partial], [2 * 3600, 64, true]);
  assert.equal(p.peakKeys.get("post").value, 64, "a bucket past the window never counts");
  assert.equal(p.series.from, 2 * 3600); assert.equal(p.series.sum[(3 * 3600 + 3000 - 2 * 3600) / 300], 903);
  // ties: the earliest bucket wins
  assert.equal(peaksOf(new Map([["a", [b(600, 10), b(300, 10)]]]), 0, 9999).peak.t, 300);
  assert.equal(peaksOf(new Map(), 0, 1).peak, null);
});

test("write modes: once never overwrites, max only rises, min only moves earlier; the same batch twice changes nothing", () => {
  const db = new Db(":memory:");
  const r = (what, mode, t, value, ref = "") => ({ key: "k", startedAt: 1, what, ref, mode, t, value, info: { v: value }, at: 9 });
  db.eventTimesPut([r("burst", "once", 10, 8), r("peak", "max", 100, 50), r("first_buyers", "min", 300, 5)], [{ key: "k", startedAt: 1, mint: "M", t: 10, how: "name", narrativeId: 3, postId: null, at: 9 }]);
  db.eventTimesPut([r("burst", "once", 11, 9), r("peak", "max", 200, 40), r("first_buyers", "min", 400, 1)], [{ key: "k", startedAt: 1, mint: "M", t: 99, how: "link", narrativeId: null, postId: "P", at: 9 }]);
  let got = Object.fromEntries(db.eventTimesOf("k", 1).map((x) => [x.what, [x.t, x.value]]));
  assert.deepEqual(got, { burst: [10, 8], peak: [100, 50], first_buyers: [300, 5] });
  db.eventTimesPut([r("peak", "max", 200, 60), r("first_buyers", "min", 200, 2)]);
  got = Object.fromEntries(db.eventTimesOf("k", 1).map((x) => [x.what, [x.t, x.value]]));
  assert.deepEqual(got, { burst: [10, 8], peak: [200, 60], first_buyers: [200, 2] });
  assert.equal(db.eventTimesPut([r("peak", "max", 200, 60), r("first_buyers", "min", 200, 2), r("burst", "once", 10, 8)]), 0);
  assert.deepEqual(db.eventCoinsOf("k", 1).map((c) => [c.mint, c.how, c.narrativeId]), [["M", "name", 3]]);
  // trim: by the row's started_at, whole rows (a record rewritten later, a newer `at`, goes with its row)
  db.eventTimesPut([{ ...r("peak", "max", 300, 90), at: 10_000 }, { ...r("burst", "once", 5, 1), key: "k2", startedAt: 100, at: 9 }], [{ key: "k2", startedAt: 100, mint: "M2", t: 5, how: "name", narrativeId: null, postId: null, unit: "c:a", fold: "kk", at: 9 }]);
  assert.equal(db.eventTimesTrim(50, 100), 4); assert.equal(db.eventTimesOf("k", 1).length, 0);
  assert.deepEqual(db.eventTimesOf("k2", 100).map((x) => x.what), ["burst"]);
  assert.deepEqual(db.eventCoinsOf("k2", 100).map((c) => [c.unit, c.fold]), [["c:a", "kk"]]);
  db.close();
});

test("pass: ties from the run (name), the source (post, coins) and cards (subject); peaks and first reads; restart restores and reads back the same", () => {
  const db = new Db(":memory:");
  const posters = { cnnbrk: { rows: [{ own: 0, creator: "a" }, { own: 0, creator: "b" }], role: null } };
  const known = { cnnbrk: { handle: "cnnbrk", label: "CNN Breaking News", type: "news" } };
  const coins = {}, b0 = Math.floor((T0 + 300) / 300) * 300;
  const refs = stubRefs({ coins, totals: { "n:3032": 10 }, posts: { P1: { readAt: T0 + 400, handle: "cnnbrk" } },
    links: { P1: [{ mint: "L1", at: T0 + 350 }, { mint: "L2", at: T0 + 360 }] },
    rows: { "n:3032": [{ t: b0, buyers: 100, coins: 5, leaderMint: "X", leaderBuyers: 60, siteBuyers: 900, flags: 0 }, { t: b0 + 300, buyers: 892, coins: 14, leaderMint: "EtzMao", leaderBuyers: 599, siteBuyers: 2116, flags: 0 }],
      P1: [{ t: b0, buyers: 64, coins: 3, leaderMint: "Y", leaderBuyers: 30, siteBuyers: 900, flags: 0 }], "n:3060": [{ t: b0 + 600, buyers: 381, coins: 4, leaderMint: "Z", leaderBuyers: 200, siteBuyers: 900, flags: 0 }] } });
  const m = make({ db, refs, known, posters });
  const mints = buffett(m);
  for (const x of mints.slice(0, 6)) coins[x] = { narrativeId: 3032, postId: null };
  coins.L1 = { narrativeId: 3999, postId: "P1" }; coins.L2 = { narrativeId: 3999, postId: "P1" };
  assert.equal(refs.calls.coin + refs.calls.buckets + refs.calls.post, 0, "nothing read in add()");
  m.ev.line({ postId: "P1", handle: "cnnbrk", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at age 96", kind: "event", at: T0 + 400 });
  assert.equal(refs.calls.post + refs.calls.links, 0, "the source's reads wait for the tick");
  m.clock.ms = (T0 + 1200) * 1000; m.ev.tick();
  m.ev.noteCards("bufet", [{ key: "n:3060", tie: "subject" }, { key: "e:302", tie: "subject" }], T0 + 1200);
  m.clock.ms += 1000; m.ev.tick(); m.ev.tick(); m.ev.tick(); // backKeys keys read back a tick
  const R = (w, ref = null) => recs(m.ev, "bufet", w).filter((x) => ref == null || x.ref === ref);
  assert.deepEqual(R("tie").map((x) => [x.ref, x.info.tie]).sort(), [["P1", "post"], ["n:3032", "name"], ["n:3060", "subject"], ["n:3999", "coins"]].sort());
  assert.deepEqual([R("first_read", "P1")[0].t, R("first_link", "P1")[0].t, R("first_link", "P1")[0].value], [T0 + 400, T0 + 350, 2]);
  assert.deepEqual([R("peak")[0].value, R("peak")[0].info.key, R("peak")[0].info.leaderBuyers], [892, "n:3032", 599]);
  assert.deepEqual([R("peak_sum")[0].value, R("peak_sum")[0].info.upper], [892, true]); // n:3060's 381 is in a later bucket alone
  assert.deepEqual([R("first_buyers")[0].t, R("first_buyers")[0].value], [b0, 164]);
  m.ev.stop();
  const stored = db.eventTimesOf("bufet", rowOf(m.ev, "bufet").started_at).map((x) => `${x.what}|${x.ref}|${x.t}|${x.value}`).sort();
  assert.ok(stored.length >= 10);
  assert.ok(db.eventCoinsOf("bufet", rowOf(m.ev, "bufet").started_at).length >= 6);
  // a new process restores the rows and their records; a pass reads the buckets back and writes nothing new
  const refs2 = { ...refs, calls: refs.calls };
  const b = new StoryEvents({ mode: "shadow", db, now: () => m.clock.ms, headers: "shadow", times: { mode: "on", refs: refs2 } });
  b.start();
  assert.equal(b.snapshot().times.restored >= 1, true);
  b.tick(); b.tick(); b.tick(); b.stop();
  const again = db.eventTimesOf("bufet", rowOf(m.ev, "bufet").started_at).map((x) => `${x.what}|${x.ref}|${x.t}|${x.value}`).sort();
  assert.deepEqual(again, stored);
  db.close();
});

test("off: EVENT_TIMES off writes no record and calls no ref; the detector works as before", () => {
  const db = new Db(":memory:");
  const refs = stubRefs();
  const m = make({ db, refs, times: "off" });
  buffett(m);
  m.clock.ms += 600_000; m.ev.tick(); m.ev.stop();
  assert.equal(m.ev.times, null);
  assert.ok(rowOf(m.ev, "bufet")?.first_burst_at);
  assert.deepEqual(Object.values(refs.calls).reduce((a, b) => a + b, 0), 0);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM event_times").get().n, 0);
  assert.deepEqual(m.ev.snapshot().times, { mode: "off" });
  db.close();
});

test("cost: 70 rows x 12 keys, at most rowsPerTick rows a tick, each row every everyS, keysMax keys, backKeys back-reads a row a tick", () => {
  const rows = {};
  const refs = stubRefs({ rows });
  const T = new EventTimes({ refs, now: () => T0 * 1000, startS: () => T0, seenTo: () => T0 });
  const list = [];
  for (let i = 0; i < 70; i++) {
    const row = { key: `s${i}`, started_at: T0, first_seen: T0, evidence: {} };
    list.push(row);
    T.rowChanged(row);
    for (let k = 0; k < 14; k++) { const key = `${i}${k}000000000000000`; rows[key] = Array.from({ length: 50 }, (_, j) => ({ t: T0 + j * 300, buyers: j + k, coins: 2, flags: 0 })); T.cards(row, [{ key, tie: "post" }], T0); }
  }
  assert.equal(T.tiesOf(list[0]).length, TIMES_DEFAULTS.keysMax);
  assert.equal(T.snapshot().ties.capped, 70 * 2);
  let maxRows = 0, ticks = 0;
  for (let s = 0; s < 300; s += 5) { const n = T.pass(T0 + s); if (n > maxRows) maxRows = n; ticks++; }
  assert.ok(maxRows <= TIMES_DEFAULTS.rowsPerTick);
  // every key's buckets were read back in pieces of backKeys keys a row a tick
  const S = T.snapshot();
  assert.ok(S.pass.maxMs < 5, `a pass took ${S.pass.maxMs} ms`);
  assert.ok(refs.calls.buckets <= ticks * TIMES_DEFAULTS.rowsPerTick * TIMES_DEFAULTS.keysMax);
  // once a row's keys are all read it waits everyS: a second pass at the same second runs nothing
  for (let i = 0; i < 400; i++) T.pass(T0 + 300, { rows: Infinity });
  assert.equal(T.pass(T0 + 300, { rows: Infinity }), 0);
  assert.equal(T.pass(T0 + 300 + TIMES_DEFAULTS.everyS, { rows: Infinity, budgetMs: Infinity }), 70);
  // the time budget: after budgetMs no new row starts (the first always runs)
  assert.equal(T.pass(T0 + 300 + 2 * TIMES_DEFAULTS.everyS, { rows: Infinity, budgetMs: 0 }), 1);
});

test("restore: a row written before the timing records gets a time-only first coin (first_seen) and its source's reads", () => {
  const db = new Db(":memory:");
  db.storyEventsPut([{ key: "bufet", started_at: T0 + 100, subject: "Warren Buffett", first_seen: T0 + 30, first_burst_at: T0 + 100, burst_creators: 9, sourced_at: T0 + 200, source_handle: "cnnbrk", source_post_id: "P1", news_type: "curated", updated_at: T0 + 200, evidence: { burst: { units: 8 }, sourcePostedAt: T0 - 600 } }]);
  const refs = stubRefs({ posts: { P1: { readAt: T0 + 190, handle: "cnnbrk" } } });
  const clock = { ms: (T0 + 300) * 1000 };
  const ev = new StoryEvents({ mode: "shadow", db, now: () => clock.ms, times: { mode: "on", refs } });
  ev.start(); ev.tick(); ev.stop();
  const got = Object.fromEntries(db.eventTimesOf("bufet", T0 + 100).map((x) => [`${x.what}|${x.ref}`, x]));
  assert.deepEqual([got["first_coin|bufet"].t, got["first_coin|bufet"].info.basis, got["first_coin|bufet"].info.mint], [T0 + 30, "first_seen", null]);
  assert.match(timelineOf([got["first_coin|bufet"]])[0].flags.join(" "), /time only/);
  assert.deepEqual([got["burst|"].t, got["sourced|P1"].t, got["first_read|P1"].t, got["tie|P1"].info.tie], [T0 + 100, T0 + 200, T0 + 190, "post"]);
  db.close();
});

test("silenceEnds: only the stream we could see ends a run; a gap reported after a reconnect bridges it, also on the pass", () => {
  assert.deepEqual(silenceEnds(1000, 2000, [], W), { ends: false, bridged: false });
  assert.deepEqual(silenceEnds(1000, 1000 + W, [], W), { ends: true, bridged: false });
  assert.deepEqual(silenceEnds(1000, 3005, [{ from: 1300, to: 3000 }], W), { ends: false, bridged: true });
  assert.deepEqual(silenceEnds(1000, 3000 + W, [{ from: 1300, to: 3000 }], W), { ends: true, bridged: false });
  assert.deepEqual(silenceEnds(1000, 5000, [{ from: 1000 + W, to: 4000 }], W), { ends: true, bridged: false }); // windowS seen before the gap
  assert.deepEqual(silenceEnds(1000, 6000, [{ from: 1500, to: 2500 }, { from: 3000, to: 5900 }], W), { ends: false, bridged: true });
  // the review's case: a launch at 1000, a gap 1300..3000 told on reconnect, another subject's launch at 3005, the 5-s
  // tick at 3010: the run goes on, and the next launch naming the row is its coin
  let seen = 1000;
  const T = new EventTimes({ refs: stubRefs(), now: () => 3010_000, startS: () => 0, seenTo: () => seen });
  const row = { key: "k", started_at: 1000, first_seen: 1000, evidence: {} };
  T.newRow(row, null);
  T.launch(row, "k", { mint: "a", t: 1000 }, "u1", { t: 1000, mint: "a" });
  T.gap(1300_000, 3000_000); seen = 3005;
  T.pass(3010);
  assert.equal(T.recordsOf(row).some((r) => r.what === "run_end"), false);
  T.launch(row, "k", { mint: "b", t: 3012 }, "u2", { t: 3012, mint: "b" });
  assert.equal(T.snapshot().coins.afterRun, 0);
  // windowS of stream seen after the gap with no launch naming it: the run ends at its last launch
  seen = 3012 + W + 5;
  T.pass(3012 + W + 10, { rows: Infinity, budgetMs: Infinity });
  const re = T.recordsOf(row).find((r) => r.what === "run_end");
  assert.deepEqual([re?.t, re?.value], [3012, 2]);
});

test("ties: a refused candidate's total is read once, again only when the run's coins under it grow or after candS", () => {
  const coins = { a: { narrativeId: 7, postId: null }, b: { narrativeId: 7, postId: null }, c: { narrativeId: 7, postId: null } };
  const refs = stubRefs({ coins, totals: { "n:7": 100 } });
  const T = new EventTimes({ refs, now: () => T0 * 1000, startS: () => 0, seenTo: () => T0 });
  const row = { key: "k", started_at: T0, first_seen: T0, evidence: {} };
  T.newRow(row, null);
  T.launch(row, "k", { mint: "a", t: T0 }, "u1", { t: T0, mint: "a" });
  T.launch(row, "k", { mint: "b", t: T0 + 1 }, "u2", null);
  const at = (s) => T.pass(T0 + s, { rows: Infinity, budgetMs: Infinity });
  at(0); at(300); at(600);
  assert.equal(refs.calls.keyCoins, 1);
  assert.equal(T.snapshot().ties.refusedShare, 1);
  T.launch(row, "k", { mint: "c", t: T0 + 2 }, "u3", null);
  at(900); at(1200);
  assert.equal(refs.calls.keyCoins, 2, "the run's coins under it grew");
  at(900 + TIMES_DEFAULTS.candS);
  assert.equal(refs.calls.keyCoins, 3, "candS passed");
  assert.equal(T.tiesOf(row).length, 0);
});

test("restore: the launch unit comes back (a spray stays one unit); a line's row keeps its line flag and takes no first_seen coin", () => {
  const db = new Db(":memory:");
  const row = { key: "k", started_at: T0, subject: "K", first_seen: T0 - 60, first_burst_at: T0, burst_creators: 8, updated_at: T0, evidence: {} };
  db.eventTimesPut([{ key: "k", startedAt: T0, what: "first_coin", ref: "k", mode: "once", t: T0 - 60, value: null, info: { mint: "a" }, at: T0 }],
    ["a", "b"].map((m, i) => ({ key: "k", startedAt: T0, mint: m, t: T0 - 60 + i, how: "name", narrativeId: 5, postId: null, unit: "s", fold: "k", at: T0 })));
  const refs = stubRefs({ coins: { a: { narrativeId: 5 }, b: { narrativeId: 5 } }, totals: { "n:5": 2 } });
  const T = new EventTimes({ db, refs, now: () => (T0 + 10) * 1000, startS: () => null, seenTo: () => T0 });
  T.restore([row]);
  T.pass(T0 + 10, { rows: Infinity, budgetMs: Infinity });
  assert.equal(T.tiesOf(row).length, 0, "two coins of one sprayer never tie");
  // a line's row from before this step (first_seen = its start) with a burst later: no coin at the line's time
  const line = { key: "l", started_at: T0, subject: "L", first_seen: T0, first_burst_at: T0 + 600, burst_creators: 8, updated_at: T0 + 600, evidence: {} };
  T.restore([line]);
  assert.equal(T.recordsOf(line).some((r) => r.what === "first_coin" || r.what === "earliest_coin"), false);
  // its row record (written by this step) keeps the flag across a restart: a later first coin is "after_row"
  T.rowChanged(line); T.flush();
  assert.equal(db.eventTimesOf("l", T0).find((r) => r.what === "row").info.line, true);
  const T2 = new EventTimes({ db, refs: stubRefs(), now: () => (T0 + 900) * 1000, startS: () => null, seenTo: () => T0 + 900 });
  T2.restore([line]);
  T2.launch(line, "l", { mint: "z", t: T0 + 900 }, "u9", { t: T0 + 900, mint: "z" });
  assert.equal(T2.recordsOf(line).find((r) => r.what === "first_coin").info.basis, "after_row");
  db.close();
});

test("earliest coin: a tied key's earlier filed coin wins over the run's (mode min); the window reads its buckets; first_link counts coins by the read", () => {
  const b0 = Math.floor((T0 - 2400) / 300) * 300;
  const refs = stubRefs({ posts: { P: { readAt: T0 + 100, handle: "h" } }, links: { P: [{ mint: "L1", at: T0 + 50 }, { mint: "L2", at: T0 + 200 }] },
    rows: { "n:9": [{ t: b0, buyers: 66, coins: 1, flags: 0 }, { t: b0 + 1500, buyers: 538, coins: 5, flags: 0 }] } });
  refs.keyFirst = (key, since) => { refs.calls.keyFirst++; return key === "n:9" && since <= T0 - 2400 ? { mint: "E", t: T0 - 2400, name: "Hanukkah", symbol: "H", creator: "c" } : null; };
  const T = new EventTimes({ refs, now: () => (T0 + 300) * 1000, startS: () => T0 - 7200, seenTo: () => T0 + 300 });
  const row = { key: "k", started_at: T0, first_seen: T0 - 10, source_post_id: "P", source_handle: "h", sourced_at: T0 + 120, evidence: {} };
  T.newRow(row, null);
  T.launch(row, "k", { mint: "a", t: T0 - 10 }, "u1", { t: T0 - 10, mint: "a", name: "HANUKKAH COIN" });
  T.sourced(row, { handle: "h" });
  T.cards(row, [{ key: "n:9", tie: "subject" }], T0 + 300);
  for (let i = 0; i < 3; i++) T.pass(T0 + 300 + i, { rows: Infinity, budgetMs: Infinity });
  const by = (w, ref = "") => T.recordsOf(row).find((r) => r.what === w && r.ref === ref);
  assert.deepEqual([by("first_coin", "k").t, by("first_coin_key", "n:9").t, by("earliest_coin").t, by("earliest_coin").info.via, by("earliest_coin").info.beforeRowS], [T0 - 10, T0 - 2400, T0 - 2400, "key:n:9", 2400]);
  assert.deepEqual([by("first_buyers").t, by("first_buyers").value, by("peak").value], [b0, 66, 538]);
  assert.deepEqual([by("first_link", "P").t, by("first_link", "P").value], [T0 + 50, 1]);
  // read again only after keyFirstS (each tied key)
  const n = refs.calls.keyFirst;
  T.pass(T0 + 300 + TIMES_DEFAULTS.everyS, { rows: Infinity, budgetMs: Infinity });
  assert.equal(refs.calls.keyFirst, n);
  T.pass(T0 + 300 + TIMES_DEFAULTS.keyFirstS, { rows: Infinity, budgetMs: Infinity });
  assert.equal(refs.calls.keyFirst, n + 2); // n:9 and the post P
});

test("milestonesOf: a source cleared at start as an old post gives an unsourced record (the old sourced record stays in the table)", () => {
  const row = { key: "peterschiff", started_at: 1_796_290_000, sourced_at: null, source_post_id: null, evidence: { lines: [],
    oldSource: { at: 1_796_320_000, sourcedAt: 1_796_294_000, handle: "Cointelegraph", postId: "2121372710215233810", label: "Cointelegraph", newsType: "curated", postedAt: 1_794_609_641 } } };
  const m = milestonesOf(row);
  assert.equal(m.filter((x) => x.what === "sourced").length, 0);
  const u = m.filter((x) => x.what === "unsourced");
  assert.equal(u.length, 1);
  assert.equal(u[0].ref, "2121372710215233810"); assert.equal(u[0].t, 1_796_320_000);
  assert.deepEqual(u[0].info, { why: "old_post", sourcedAt: 1_796_294_000, postedAt: 1_794_609_641, handle: "Cointelegraph", newsType: "curated", label: "Cointelegraph" });
});
