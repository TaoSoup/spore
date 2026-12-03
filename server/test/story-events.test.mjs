// Story events, shadow step (lib/story-events.mjs): spray folding, event-word rules, subjects (never standing figures or
// generic words), bursts against the name baseline, sourcing only from posts (curated vs independent vs weak, quoted
// authors, retries), line matching, line-only subjects, withdrawal, off = no work, batched writes, restore and trim,
// and the STORY_EVENTS setting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoryEvents, eventWords, subjectWord, foldWord, independentOf, selfNamed, selfNamedAny, glued, joinedFold, isRumour, lineOfResult, EVENTS_DEFAULTS } from "../lib/story-events.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { Db } from "../lib/db.mjs";
import { milestonesOf } from "../lib/event-times.mjs";
import { loadConfig } from "../lib/config.mjs";

const T0 = 1_796_172_000; // Dec 2 2026, 00:40 UTC
/** Poster rows: a post linked by coins of `n` different wallets, none naming the handle as its own. */
const linked = (n, role = null) => ({ rows: Array.from({ length: n }, (_, i) => ({ own: 0, creator: `lw${i}` })), role });
/** A detector on a fake clock with a ready baseline of 50,000 launches (`features`: { word: C }). */
function make({ features = {}, known = {}, posters = {}, handles = {}, db = null, mode = "shadow", cfg = {}, headers } = {}) {
  const clock = { ms: T0 * 1000 };
  const f = {};
  for (const [w, C] of Object.entries(features)) f[w] = { C, W: C, known: false };
  const base = Baseline.of({ launches: 50_000, hours: 48, at: clock.ms, features: f, needHours: 0, needLaunches: 0, staleMs: Infinity });
  const ev = new StoryEvents({
    mode, db, base: () => base, now: () => clock.ms,
    known: { of: (h) => known[String(h).toLowerCase()] ?? null },
    posters: {
      handleOf: (id) => handles[id] ?? null,
      posterOf: (id, h) => (typeof posters === "function" ? posters(id, h) : posters[String(h).toLowerCase()]) ?? { rows: [], role: null },
      roleOf: (h) => (typeof posters === "function" ? null : posters[String(h).toLowerCase()]?.role ?? null),
    },
    cfg, ...(headers ? { headers } : null),
  });
  return { ev, clock };
}
let seq = 0;
const launch = (ev, clock, { name, symbol = "", creator = `w${seq}`, dt = 30 }) => {
  clock.ms += dt * 1000;
  ev.add({ mint: `m${seq++}`, creator, name, symbol, timestamp: Math.floor(clock.ms / 1000) });
};
const row = (ev, key) => ev.list().find((r) => r.key === key) ?? null;
/** 8 different wallets, 4+ different names, all naming Buffett, 30 s apart. */
const BUFFETT = ["Warren Buffett", "Buffett Inu", "BuffettBank", "RIP Warren Buffett", "Buffett Forever", "Oracle Buffett", "Buffett Legacy", "Warren Buffett Coin"];
const buffettRow = (opts = {}) => {
  const m = make({ features: { buffett: 1, warren: 3 }, ...opts });
  for (const [i, name] of BUFFETT.entries()) launch(m.ev, m.clock, { name, creator: `c${i}` });
  return { ...m, key: foldWord("buffett") };
};

test("event words: RIP / R.I.P / rest in peace / in memory / a year span before or around a name; never rip or dead alone", () => {
  assert.deepEqual(eventWords("RIP Warren Buffett"), [{ kind: "rip", subjects: ["warren", "buffett"] }]);
  assert.deepEqual(eventWords("Michael Caine R.I.P."), [{ kind: "rip", subjects: ["caine", "michael"] }]);
  assert.deepEqual(eventWords("rest in peace sir michael caine"), [{ kind: "rip", subjects: ["michael", "caine"] }]);
  assert.deepEqual(eventWords("In loving memory of Bambi"), [{ kind: "memory", subjects: ["bambi"] }]);
  assert.deepEqual(eventWords("Warren Buffett 1930-2026"), [{ kind: "years", subjects: ["warren", "buffett"] }]);
  assert.deepEqual(eventWords("RIPCAINE"), [{ kind: "rip", subjects: ["caine"] }]);
  assert.deepEqual(eventWords("RipCaine"), [{ kind: "rip", subjects: ["caine"] }]);
  // never alone, never "dead", never a word that only starts with rip
  for (const t of ["rip", "RIP", "RIP LEGEND", "RIP COIN", "Dead Internet", "dead cat bounce", "ripple", "Riptide", "trip", "drip", "1930 coin", "2026-1930 Warren"]) assert.deepEqual(eventWords(t), [], t);
  // a standing figure is never the subject of an event word
  assert.deepEqual(eventWords("RIP ELON"), []);
  // year spans: the first year 1900-2015 and 15+ years ("season 2024-2025 Lakers", "Est. 2024-2025 Pepe" are not lives)
  for (const t of ["season 2024-2025 Lakers", "Est. 2024-2025 Pepe", "Dahuang 2014-2026", "Founders 1850-1900"]) assert.deepEqual(eventWords(t), [], t);
  // glued rip: capitals or a subject already counted; never ordinary words
  for (const t of ["ripstick", "Rippling", "ripperoni", "ripcaine"]) assert.deepEqual(eventWords(t), [], t);
  assert.deepEqual(eventWords("ripcaine", { known: (w) => w === "caine" }), [{ kind: "rip", subjects: ["caine"] }]);
  // trench words beside RIP are not names
  for (const t of ["RIP TRENCHES", "FOMO R.I.P", "rip my portfolio", "RIP BAGS"]) assert.deepEqual(eventWords(t), [], t);
  assert.equal(glued("ripbuffett", { known: () => true }), "buffett"); assert.equal(glued("ripbuffett"), null); assert.equal(glued("ripbuffett", { caps: true }), "buffett");
  assert.equal(glued("ripple", { caps: true }), null); assert.equal(glued("riptrump", { caps: true }), null);
});

test("subjects: standing figures, generic, filler and event words are never subjects; names fold together", () => {
  for (const w of ["trump", "elon", "musk", "pepe", "doge", "pump", "cat", "dog", "ai", "sol", "solana", "coin", "token", "moon", "rip", "dead", "legacy", "sir", "the", "mmmm"]) assert.equal(subjectWord(w), false, w);
  for (const w of ["buffett", "pelosi", "caine", "hakimi", "cybercab"]) assert.equal(subjectWord(w), true, w);
  assert.equal(foldWord("Buffett"), foldWord("buffet"));
  assert.equal(foldWord("Warren"), "waren");
  assert.equal(joinedFold("GennyKit"), "genykit"); assert.equal(joinedFold("meme.kit"), "memekit");
  assert.equal(joinedFold("SKYDOGEcoin"), "skydoge"); assert.equal(joinedFold("Sir Warren Buffett"), "warenbufet");
});

test("spray folding: the same name and ticker from many wallets within seconds is one launcher, so it never bursts", () => {
  const { ev, clock } = make();
  for (let i = 0; i < 12; i++) launch(ev, clock, { name: "how 150K on elysium with devfee? BUFFETTCOIN", symbol: "BFC", creator: `farm${i}`, dt: 2 });
  const s = ev.snapshot();
  assert.equal(s.sprayFolded, 11);
  assert.equal(s.bursts, 0);
  assert.equal(ev.list().length, 0);
  // two wallets in the same second inside one subject count once, even with different names
  const b = make();
  launch(b.ev, b.clock, { name: "Hakimi One", creator: "a", dt: 1 });
  launch(b.ev, b.clock, { name: "Hakimi Two", creator: "b", dt: 0 });
  assert.equal(b.ev.snapshot().secondFolded, 1);
  // the spray window runs from the spray's first launch: a name relaunched every 100 s is a new launcher after 120 s
  const c = make();
  for (let i = 0; i < 4; i++) launch(c.ev, c.clock, { name: "Slow Drip Zorblax", symbol: "ZB", creator: `s${i}`, dt: 100 });
  assert.equal(c.ev.snapshot().sprayFolded, 2); // s1 folds into s0 (100 s), s2 starts anew (200 s), s3 folds into s2
});

test("burst: 8 launchers under 4+ names, far above the baseline, records 'many coins about X' with its own evidence; coins alone are never news", () => {
  const { ev, key } = buffettRow();
  const r = row(ev, key);
  assert.ok(r, "a row for buffett");
  assert.equal(r.first_burst_at, T0 + 8 * 30);
  assert.equal(r.first_seen, T0 + 30);
  assert.ok(r.burst_creators >= 8);
  assert.ok(r.evidence.burst.tail <= EVENTS_DEFAULTS.tailMax);
  assert.equal(r.subject, "Warren Buffett");
  // event words from one coin are not enough: 2 launchers needed; here 1 RIP coin
  assert.equal(r.words_at, null);
  // coins alone: no source, no news
  assert.equal(r.sourced_at, null); assert.equal(r.news_type, null);
});

test("burst: a common word (its baseline share above commonShare) and a single sprayed name never burst", () => {
  const { ev, clock } = make({ features: { leader: 500 } });
  for (let i = 0; i < 10; i++) launch(ev, clock, { name: ["The Leader", "Great Leader", "Leader Of Men", "Leader X"][i % 4], creator: `l${i}`, dt: 130 });
  assert.equal(ev.list().length, 0);
  assert.ok(ev.snapshot().common > 0);
  const b = make();
  for (let i = 0; i < 10; i++) launch(b.ev, b.clock, { name: "Zerocoin", creator: `z${i}`, dt: 130 }); // 10 wallets, one name: a clone burst
  assert.equal(b.ev.list().length, 0);
});

test("burst: names that differ only by digits are one name; crude or offensive names never hold a subject back (nothing is blocked)", () => {
  const a = make();
  for (let i = 0; i < 12; i++) launch(a.ev, a.clock, { name: ["ScamFarmDrill520", "ScamFarmDrill519", "ScamFarmDrill77", "ScamFarmDrill1"][i % 4], symbol: "PUMP", creator: `f${i}`, dt: 130 });
  assert.equal(a.ev.list().length, 0);
  assert.ok(a.ev.snapshot().fewNames > 0);
  // crude words in every name: the subject still gets its row
  const b = make();
  for (let i = 0; i < 10; i++) launch(b.ev, b.clock, { name: ["Zorblax badword", "Zorblax badword two", "Zorblax Inu", "Zorblax Moon", "Zorblax badword x"][i % 5], creator: `b${i}`, dt: 100 });
  assert.ok(row(b.ev, "zorblax")?.first_burst_at);
});

test("burst: a commoner word bursts only on the second tier (25+ units, 8+ names, 8x)", () => {
  const { ev, clock } = make({ features: { wrapped: 40 } }); // share 8.1e-4: above commonShare, under commonShare2
  const tag = (i) => `Wrapped Zq${String.fromCharCode(97 + i)}`; // 25 different names
  for (let i = 0; i < 24; i++) launch(ev, clock, { name: tag(i), creator: `wr${i}`, dt: 10 });
  assert.equal(row(ev, foldWord("wrapped")), null);
  launch(ev, clock, { name: tag(24), creator: "wr24", dt: 10 });
  const r = row(ev, foldWord("wrapped"));
  assert.ok(r?.first_burst_at); assert.equal(r.evidence.burst.tier, 2);
});

test("burst: an alias joins the row it mostly shares launches with; an alias burst is the row's burst when its key never burst", () => {
  const { ev, clock, key } = buffettRow({ features: { buffett: 1, warren: 1 } });
  for (let i = 0; i < 8; i++) launch(ev, clock, { name: ["Warren B", "Warren Buffett Fund", "Warren Oracle Buffett", "Warren Buffett Coin X", "Saint Warren Buffett"][i % 5], creator: `wa${i}` });
  const r = row(ev, key);
  assert.ok(r.evidence.aliases?.waren?.burstAt, "warren joined buffett");
  assert.equal(row(ev, "waren"), null);
  // a words-only row (caine, too common to burst on its own) takes the burst of an alias (michael)
  const b = make({ features: { caine: 50, michael: 0 } });
  launch(b.ev, b.clock, { name: "RIPCAINE", creator: "r1" }); launch(b.ev, b.clock, { name: "RIP Caine", creator: "r2", dt: 200 });
  assert.ok(row(b.ev, "caine")?.words_at);
  for (let i = 0; i < 9; i++) launch(b.ev, b.clock, { name: `Michael Caine ${["Alpha", "Bravo", "Charlie", "Delta", "Echo"][i % 5]}`, creator: `mc${i}`, dt: 40 });
  const c = row(b.ev, "caine");
  assert.ok(c.first_burst_at, "the alias burst is recorded on the row"); assert.equal(c.evidence.burst.via, "michael");
});

test("window: units expire after windowS; the warm-up floor uses the baseline's launches per window", () => {
  const { ev, clock } = make({ features: { zorblax: 0 } });
  launch(ev, clock, { name: "Zorblax One", creator: "a" });
  assert.equal(ev.subjects.has("zorblax"), true);
  clock.ms += (EVENTS_DEFAULTS.windowS + 5) * 1000;
  ev.tick();
  assert.equal(ev.subjects.has("zorblax"), false);
  assert.equal(ev.snapshot().window.entries, 0);
  // right after start the expected count is figured on at least 50,000 / 48 h x 30 min = 521 launches
  const b = make({ features: { buffett: 1, warren: 3 } });
  for (const [i, name] of BUFFETT.entries()) launch(b.ev, b.clock, { name, creator: `c${i}` });
  assert.equal(row(b.ev, foldWord("buffett")).evidence.burst.windowLaunches, 521);
  assert.equal(row(b.ev, foldWord("buffett")).evidence.burst.warmFloor, true);
});

test("event words: two launchers with RIP before the same name make a words row (evidence only, never news)", () => {
  const { ev, clock } = make({ features: { caine: 0 } });
  launch(ev, clock, { name: "RIPCAINE", symbol: "MCAINE", creator: "a" });
  assert.equal(ev.list().length, 0);
  launch(ev, clock, { name: "RipCaine", symbol: "MC", creator: "b", dt: 200 });
  const r = row(ev, "caine");
  assert.ok(r); assert.equal(r.words_kind, "rip"); assert.ok(r.words_at);
  assert.equal(r.first_burst_at, null); assert.equal(r.sourced_at, null);
  // "rip" alone and "dead" from many launchers make nothing
  const b = make();
  for (let i = 0; i < 6; i++) launch(b.ev, b.clock, { name: ["rip", "RIP", "dead", "Dead Internet", "DEAD", "R.I.P"][i], creator: `x${i}`, dt: 130 });
  assert.equal(b.ev.list().length, 0);
  // a very common word beside RIP makes no row
  const c = make({ features: { leader: 500 } });
  launch(c.ev, c.clock, { name: "RIP Leader", creator: "a" }); launch(c.ev, c.clock, { name: "Leader RIP", creator: "b", dt: 200 });
  assert.equal(c.ev.list().length, 0); assert.equal(c.ev.snapshot().wordsCommon, 1);
});

test("sourced: a curated news account's event line sources the subject; an independent poster too; the coins' own account never", () => {
  const known = { reuters: { handle: "Reuters", label: "Reuters", type: "news" } };
  const posters = { fan: linked(3), buffettdevs: linked(3, "source"), ownacct: { rows: [{ own: 1, creator: "x" }], role: "self" }, selfrole: { ...linked(2), role: "self" } };
  const { ev, key } = buffettRow({ known, posters });
  ev.line({ postId: "1", handle: "ownacct", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: "2", handle: "selfrole", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 410 });
  assert.equal(row(ev, key).sourced_at, null);
  ev.line({ postId: "3", handle: "BuffettDevs", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 415 });
  assert.equal(row(ev, key).sourced_at, null, "a handle that holds the subject's word is its own account");
  ev.line({ postId: "4", handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 420 });
  let r = row(ev, key);
  assert.equal(r.sourced_at, T0 + 420); assert.equal(r.news_type, "independent"); assert.equal(r.source_handle, "fan"); assert.equal(r.source_post_id, "4");
  assert.equal(r.evidence.sourceMatch, "subject");
  // a curated line naming Buffett only in its sentence is a mention, not a new source
  ev.line({ postId: "5", handle: "Reuters", subject: "Apple", happened: "Poster says Apple shows a tribute to Warren Buffett", kind: "event", at: T0 + 500 });
  r = row(ev, key);
  assert.equal(r.news_type, "independent"); assert.equal(r.evidence.curatedMentionAt, T0 + 500);
  // a curated line through its subject field replaces it (the first is kept as evidence)
  ev.line({ postId: "6", handle: "Reuters", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 600 });
  r = row(ev, key);
  assert.equal(r.news_type, "curated"); assert.equal(r.source_label, "Reuters"); assert.equal(r.evidence.firstSource.handle, "fan");
  assert.ok(ev.snapshot().lines.notIndependent >= 2);
  assert.ok(ev.snapshot().lines.selfNamed >= 1);
});

test("line matching: one word must be the key; several words must all be the key, an alias or the shown name", () => {
  const known = { reuters: { handle: "Reuters", label: "Reuters", type: "news" } };
  const { ev, key } = buffettRow({ known });
  for (const [i, s] of ["Jimmy Buffett", "Elizabeth Warren", "BUF token", "Warren"].entries()) {
    ev.line({ postId: `n${i}`, handle: "Reuters", subject: s, happened: `Poster says ${s} made news`, kind: "event", at: T0 + 400 + i });
  }
  assert.equal(row(ev, key).sourced_at, null);
  ev.line({ postId: "y1", handle: "Reuters", subject: "Buffett", happened: "Poster says Buffett died", kind: "event", at: T0 + 500 });
  assert.equal(row(ev, key).sourced_at, T0 + 500);
  const b = buffettRow({ known });
  b.ev.line({ postId: "y2", handle: "Reuters", subject: "Warren Buffett", happened: "Poster says he died", kind: "event", at: T0 + 500 });
  assert.equal(row(b.ev, b.key).sourced_at, T0 + 500);
});

test("independence: one linking wallet is weak and needs a second such handle; role source counts alone", () => {
  const posters = { one: linked(1), two: linked(1), src: linked(1, "source") };
  const { ev, key } = buffettRow({ posters });
  ev.line({ postId: "1", handle: "one", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  assert.equal(row(ev, key).sourced_at, null);
  ev.line({ postId: "2", handle: "two", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 500 });
  let r = row(ev, key);
  assert.equal(r.sourced_at, T0 + 500); assert.equal(r.news_type, "independent"); assert.deepEqual(r.evidence.sourceQuorum, ["one", "two"]);
  const b = buffettRow({ posters });
  b.ev.line({ postId: "3", handle: "src", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  r = row(b.ev, b.key);
  assert.equal(r.news_type, "independent");
  assert.equal(independentOf({ rows: [] }).why, "unknown");
  assert.equal(independentOf({ rows: [{ own: 0, creator: "a" }] }).weak, true);
  assert.equal(independentOf({ rows: [{ own: 0, creator: "a" }, { own: 0, creator: "b" }] }).independent, true);
  assert.equal(independentOf({ rows: [{ own: 1, creator: "a" }, { own: 0, creator: "b" }], own: false }).independent, true);
});

test("quoted: a line written from a quoted post credits the quoted author, the quoter as via", () => {
  const known = { cnnbrk: { handle: "cnnbrk", label: "CNN Breaking News", type: "news" } };
  const { ev, key } = buffettRow({ known, posters: { quoter: linked(3) }, handles: { q1: "cnnbrk" } });
  ev.line({ postId: "p1", handle: "quoter", subject: "Warren Buffett", happened: "Quoted post says Warren Buffett died", kind: "event", at: T0 + 400, source: "quoted", quotedId: "q1" });
  const r = row(ev, key);
  assert.equal(r.source_handle, "cnnbrk"); assert.equal(r.news_type, "curated"); assert.equal(r.evidence.sourceVia, "quoter");
  // the quoted author unknown: evidence only
  const b = buffettRow({ posters: { quoter: linked(3) } });
  b.ev.line({ postId: "p2", handle: "quoter", subject: "Warren Buffett", happened: "Quoted post says Warren Buffett died", kind: "event", at: T0 + 400, source: "quoted", quotedId: "nope" });
  assert.equal(row(b.ev, b.key).sourced_at, null);
  assert.equal(b.ev.snapshot().lines.quotedUnknown, 1);
  // the wiring from lib/post-lines.mjs onResult
  assert.deepEqual(lineOfResult({ id: "9", state: "ok", line: { subject: "S", happened: "H", kind: "event" }, source: "quoted", quotedId: "8" }), { postId: "9", subject: "S", happened: "H", kind: "event", source: "quoted", quotedId: "8" });
  assert.equal(lineOfResult({ id: "9", state: "refused", line: null }), null);
});

test("retry: a line whose author has no poster rows yet is re-checked on the tick, then settled", () => {
  let ready = false;
  const posters = (id, h) => (h === "late" && ready ? linked(2) : { rows: [], role: null });
  const { ev, clock, key } = buffettRow({ posters });
  ev.line({ postId: "1", handle: "late", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  assert.equal(ev.retry.length, 1); assert.equal(row(ev, key).sourced_at, null);
  ready = true; clock.ms += 5000; ev.tick();
  assert.equal(ev.retry.length, 0); assert.equal(row(ev, key).news_type, "independent");
  // never known: dropped after retryS as unknown
  const b = buffettRow({ posters: () => ({ rows: [], role: null }) });
  b.ev.line({ postId: "2", handle: "ghost", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event" });
  b.clock.ms += (EVENTS_DEFAULTS.retryS + 1) * 1000; b.ev.tick();
  assert.equal(b.ev.retry.length, 0); assert.equal(b.ev.snapshot().lines.unknownPoster, 1); assert.equal(row(b.ev, b.key).sourced_at, null);
});

test("sourced: a claim, a pitch or a personal line never sources; legacyPersonal (old replays) keeps personal through its own subject field", () => {
  const posters = { fan: linked(2) };
  const { ev, key } = buffettRow({ posters });
  ev.line({ postId: "1", handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett loved Coca-Cola", kind: "claim", at: T0 + 400 });
  ev.line({ postId: "2", handle: "fan", subject: "Warren Buffett", happened: "Poster asks if Warren Buffett has died", kind: "pitch", at: T0 + 405 });
  ev.line({ postId: "3", handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett passed away at 96", kind: "personal", at: T0 + 420 });
  assert.equal(row(ev, key).sourced_at, null, "personal is the poster's own life since Dec 3: never news");
  assert.equal(ev.snapshot().lines.eventKind, 0);
  const o = buffettRow({ posters, cfg: { legacyPersonal: true } });
  o.ev.line({ postId: "2", handle: "fan", subject: "My dog", happened: "Poster says Warren Buffett has died and so did my dog", kind: "personal", at: T0 + 410 });
  assert.equal(row(o.ev, o.key).sourced_at, null);
  o.ev.line({ postId: "3", handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett passed away at 96", kind: "personal", at: T0 + 420 });
  assert.equal(row(o.ev, o.key).sourced_at, T0 + 420);
  assert.equal(EVENTS_DEFAULTS.legacyPersonal, false);
});

test("sourced: the model's kind decides, not a list: the poster's own announcement never sources, world news from an unlisted independent author does", () => {
  // no curated list at all: an independent author's world-news line sources
  const posters = { fan: linked(3), b: linked(2), c: linked(2), reuters: linked(3) };
  const a = buffettRow({ posters, known: {} });
  a.ev.line({ postId: "1", handle: "fan", subject: "Warren Buffett", happened: "Poster announces a Warren Buffett coin with fees to charity", kind: "announce", at: T0 + 400 });
  assert.equal(row(a.ev, a.key).sourced_at, null, "an announcement names the row but is not news");
  a.ev.line({ postId: "2", handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 420 });
  assert.equal(row(a.ev, a.key).sourced_at, T0 + 420); assert.equal(row(a.ev, a.key).news_type, "independent");
  assert.equal(a.ev.snapshot().lines.announce, 1); assert.equal(a.ev.snapshot().lines.eventKind, 1);
  // a curated news account's own announcement is no source either: the list is a hint, the kind decides
  const known = { reuters: { handle: "Reuters", label: "Reuters", type: "news" } };
  const c = buffettRow({ posters, known });
  c.ev.line({ postId: "3", handle: "Reuters", subject: "Warren Buffett", happened: "Reuters announces a Warren Buffett tribute series", kind: "announce", at: T0 + 400 });
  assert.equal(row(c.ev, c.key).sourced_at, null);
  // a line written from a quoted post that is the quoted account's own announcement (the prompts judge quoted.by): the
  // quoted author is credited as for news, but "announce" never sources, also for an independent quoted author
  const q = buffettRow({ posters: { quoter: linked(3), founder: linked(3) }, handles: { q9: "founder" }, known: {} });
  q.ev.line({ postId: "p9", handle: "quoter", subject: "Warren Buffett", happened: "Quoted post announces a Warren Buffett tribute coin", kind: "announce", at: T0 + 400, source: "quoted", quotedId: "q9" });
  assert.equal(row(q.ev, q.key).sourced_at, null); assert.equal(q.ev.snapshot().lines.announce, 1);
  q.ev.line({ postId: "p10", handle: "quoter", subject: "Warren Buffett", happened: "Quoted post says Warren Buffett died", kind: "event", at: T0 + 420, source: "quoted", quotedId: "q9" });
  assert.equal(row(q.ev, q.key).sourced_at, T0 + 420, "the same quoted author's world-news line does source");
  // a subject no coin named: two independent handles announcing never pool into a row; two reporting it as news do
  const d = make({ posters });
  d.ev.line({ postId: "4", handle: "b", subject: "Shade Terminal", happened: "Poster announces Shade Terminal is live", kind: "announce", at: T0 });
  d.ev.line({ postId: "5", handle: "c", subject: "Shade Terminal", happened: "Poster announces Shade Terminal is live", kind: "announce", at: T0 + 30 });
  assert.equal(d.ev.list().length, 0); assert.equal(d.ev.snapshot().lines.pending, 0);
  d.ev.line({ postId: "6", handle: "b", subject: "Shade Terminal", happened: "Poster says Shade Terminal was hacked", kind: "event", at: T0 + 60 });
  d.ev.line({ postId: "7", handle: "c", subject: "Shade Terminal", happened: "Poster says Shade Terminal was hacked overnight", kind: "event", at: T0 + 90 });
  assert.equal(row(d.ev, "shadeterminal")?.news_type, "independent");
});

test("a subject no coin named: two handles must share the whole subject; own accounts never count; a curated account alone is", () => {
  const posters = { a: linked(2), b: linked(2), gennykitapp: linked(2), memedotkit: linked(2) };
  const known = { cnn: { handle: "CNN", label: "CNN", type: "news" } };
  const { ev, clock } = make({ posters, known });
  ev.line({ postId: "1", handle: "a", subject: "Dahuang", happened: "Poster says Dahuang the dog died", kind: "event", at: T0 });
  assert.equal(ev.list().length, 0);
  assert.equal(ev.snapshot().lines.pending, 1);
  ev.line({ postId: "2", handle: "b", subject: "Dahuang", happened: "Poster says Dahuang the dog died at 12", kind: "event", at: T0 + 60 });
  const r = row(ev, "dahuang");
  assert.ok(r); assert.equal(r.news_type, "independent"); assert.equal(r.sourced_at, T0 + 60);
  ev.line({ postId: "3", handle: "CNN", subject: "Fiona", happened: "Poster says Fiona the hippo turned 9", kind: "event", at: T0 + 70 });
  assert.equal(row(ev, "fiona").news_type, "curated");
  // two different projects sharing one word never pool; their own accounts never count
  ev.line({ postId: "4", handle: "GennyKitApp", subject: "GennyKit", happened: "Poster announces GennyKit tools", kind: "event", at: T0 + 80 });
  ev.line({ postId: "5", handle: "memedotkit", subject: "meme.kit", happened: "Poster announces meme.kit", kind: "event", at: T0 + 90 });
  ev.line({ postId: "6", handle: "a", subject: "GennyKit", happened: "Poster says GennyKit launched", kind: "event", at: T0 + 100 });
  assert.equal(ev.list().filter((x) => /kit/.test(x.key)).length, 0);
  assert.ok(ev.snapshot().lines.selfNamed >= 1); // @GennyKitApp; @memedotkit only waits alone (pending), it never pools with GennyKit
  assert.ok(selfNamedAny("GennyKitApp", ["genykit"])); assert.equal(selfNamed("GennyKitApp", "kit"), false);
  // a standing figure never starts a row; a subject the sentence does not name starts nothing
  ev.line({ postId: "7", handle: "CNN", subject: "President Trump", happened: "Poster says President Trump signed an order", kind: "event", at: T0 + 110 });
  ev.line({ postId: "8", handle: "CNN", subject: "Zapbeam", happened: "Poster says a country tested a space weapon", kind: "event", at: T0 + 120 });
  assert.equal(row(ev, "presidentrump"), null); assert.equal(row(ev, "zapbeam"), null);
  // a pending line waits only pendingS: an unrelated post days later does not complete it
  ev.line({ postId: "9", handle: "a", subject: "Quokkaville", happened: "Poster says Quokkaville flooded", kind: "event", at: T0 + 130 });
  clock.ms += (EVENTS_DEFAULTS.pendingS + 200) * 1000; ev.tick();
  ev.line({ postId: "10", handle: "b", subject: "Quokkaville", happened: "Poster says Quokkaville flooded", kind: "event" });
  assert.equal(row(ev, "quokavile"), null);
});

test("withdrawal: one rumour line is evidence only; a curated one or two independent handles withdraw; a curated line reinstates", () => {
  const known = { reuters: { handle: "Reuters", label: "Reuters", type: "news" } };
  const posters = { fan: linked(2), other: linked(2), third: linked(2), buffettfan: linked(2) };
  const { ev, key } = buffettRow({ posters, known });
  ev.line({ postId: "1", handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: "2", handle: "other", subject: "Warren Buffett", happened: "Poster says the Warren Buffett death report was a hoax", kind: "claim", at: T0 + 900 });
  ev.line({ postId: "2b", handle: "BuffettFan", subject: "Warren Buffett", happened: "Poster says Warren Buffett is alive", kind: "claim", at: T0 + 910 });
  assert.equal(row(ev, key).withdrawn_at, null);
  ev.line({ postId: "3", handle: "third", subject: "Warren Buffett", happened: "Poster says rumours of Warren Buffett dying are false", kind: "claim", at: T0 + 950 });
  let r = row(ev, key);
  assert.equal(r.withdrawn_at, T0 + 950); assert.equal(r.evidence.withdrawnBy.postId, "3");
  assert.equal(ev.snapshot().lines.withdrawn, 1);
  ev.line({ postId: "4", handle: "Reuters", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 1000 });
  r = row(ev, key);
  assert.equal(r.withdrawn_at, null); assert.equal(r.evidence.reinstated.withdrawnAt, T0 + 950); assert.equal(r.news_type, "curated");
  // a curated rumour line withdraws alone
  const b = buffettRow({ posters, known });
  b.ev.line({ postId: "1", handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  b.ev.line({ postId: "5", handle: "Reuters", subject: "Warren Buffett", happened: "Poster says the Warren Buffett death report was a hoax", kind: "claim", at: T0 + 500 });
  assert.equal(row(b.ev, b.key).withdrawn_at, T0 + 500);
  // a denial is a rumour word only beside a death word
  assert.equal(isRumour("SEC denied the ETF"), false);
  assert.equal(isRumour("His family denied reports that he died"), true);
  assert.equal(isRumour("the hoax was exposed"), true);
});

test("description: a late description (no recent launch) is not counted", () => {
  const { ev, clock } = make({ features: { dahuang: 0 } });
  ev.description("never-seen", "RIP Dahuang 1990-2026");
  launch(ev, clock, { name: "Dahuang", creator: "a" });
  const mint = `m${seq - 1}`;
  clock.ms += (EVENTS_DEFAULTS.pastS + 10) * 1000;
  ev.description(mint, "Rest in peace Dahuang");
  assert.equal(ev.snapshot().staleDescriptions, 2); assert.equal(ev.snapshot().descriptions, 0);
});

test("off: no work, no rows, no timers, health says off", () => {
  const { ev, clock } = make({ mode: "off", features: { buffett: 1 } });
  ev.start();
  for (const [i, name] of BUFFETT.entries()) launch(ev, clock, { name, creator: `c${i}` });
  ev.line({ postId: "1", handle: "x", subject: "Warren Buffett", happened: "died", kind: "event" });
  ev.description("m1", "RIP Warren Buffett 1930-2026");
  assert.deepEqual(ev.snapshot(), { mode: "off" });
  assert.equal(ev.list().length, 0); assert.equal(ev.timers.length, 0); assert.equal(ev.ring.length, 0);
  ev.stop();
  // "on" is read as shadow (nothing may be shown in this step)
  assert.equal(new StoryEvents({ mode: "on" }).mode, "shadow");
});

test("writes: dirty rows go in batches of flushMax in one transaction; restore reads them back; trim deletes old rows", () => {
  const db = new Db(":memory:");
  const posters = { a: { rows: [{ own: 0 }], role: null } };
  const known = { cnn: { handle: "CNN", label: "CNN", type: "news" } };
  const { ev, clock } = make({ db, posters, known, cfg: { flushMax: 2 } });
  let calls = 0;
  const put = db.storyEventsPut.bind(db);
  db.storyEventsPut = (rows) => { calls++; assert.ok(rows.length <= 2); return put(rows); };
  for (const [i, s] of ["Alpha", "Bravo", "Charlie", "Delta", "Echo"].entries()) ev.line({ postId: `p${i}`, handle: "CNN", subject: s, happened: `Poster says ${s} won`, kind: "event", at: T0 + i });
  assert.equal(ev.dirty.size, 5);
  ev.flush(); assert.equal(calls, 1); assert.equal(ev.dirty.size, 3);
  ev.flush(); ev.flush(); assert.equal(ev.dirty.size, 0); assert.equal(calls, 3);
  assert.equal(ev.snapshot().rowsWritten, 5);
  const back = db.storyEventsRecent(0);
  assert.equal(back.length, 5);
  assert.equal(back[0].news_type, "curated"); assert.equal(back[0].source_handle, "CNN"); assert.ok(Array.isArray(back[0].evidence.lines));
  // a new process restores rows updated within holdS
  const b = new StoryEvents({ mode: "shadow", db, now: () => clock.ms, flag: () => false });
  b.start(); b.stop();
  assert.equal(b.snapshot().restored, 5); assert.equal(b.list().length, 5);
  // trim: rows not updated for keepDays go, one chunk a call
  clock.ms += (EVENTS_DEFAULTS.keepDays * 86_400 + 10) * 1000;
  const c = new StoryEvents({ mode: "shadow", db, now: () => clock.ms, flag: () => false, cfg: { trimChunk: 3 } });
  assert.equal(c.trim(), 3); assert.equal(c.trim(), 2); assert.equal(db.storyEventsRecent(0).length, 0);
  db.close();
});

test("description: event words in a tracked coin's description count for its launcher", () => {
  const { ev, clock } = make({ features: { dahuang: 0 } });
  launch(ev, clock, { name: "Dahuang", creator: "a" });
  launch(ev, clock, { name: "Big Yellow", creator: "b" });
  ev.description("m" + (seq - 2), "Rest in peace Dahuang, the best boy");
  assert.equal(ev.list().length, 0);
  ev.description("m" + (seq - 1), "In memory of Dahuang 2014-2026");
  const r = row(ev, "dahuang");
  assert.ok(r?.words_at); assert.equal(r.sourced_at, null);
});

test("config: STORY_EVENTS off by default; shadow needs WAVES=shadow; on is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-se-"));
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).storyEvents, { mode: "off", times: "on" });
    assert.deepEqual(loadConfig({ ...base, WAVES: "shadow", STORY_EVENTS: "shadow" }, { here: dir }).storyEvents, { mode: "shadow", times: "on" });
    // EVENT_TIMES (lib/event-times.mjs): on by default, rides on STORY_EVENTS=shadow; off turns the timing records off
    assert.deepEqual(loadConfig({ ...base, WAVES: "shadow", STORY_EVENTS: "shadow", EVENT_TIMES: "off" }, { here: dir }).storyEvents, { mode: "shadow", times: "off" });
    assert.throws(() => loadConfig({ ...base, WAVES: "shadow", STORY_EVENTS: "shadow", EVENT_TIMES: "shadow" }, { here: dir }), /EVENT_TIMES="shadow" must be one of on, off/);
    assert.throws(() => loadConfig({ ...base, STORY_EVENTS: "shadow" }, { here: dir }), /STORY_EVENTS=shadow needs WAVES=shadow/);
    assert.throws(() => loadConfig({ ...base, WAVES: "shadow", STORY_EVENTS: "on" }, { here: dir }), /STORY_EVENTS="on" is not available yet/);
    assert.throws(() => loadConfig({ ...base, WAVES: "shadow", STORY_EVENTS: "yes" }, { here: dir }), /STORY_EVENTS="yes" must be one of off, shadow/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** A post id whose snowflake time is `tSec` (unix s). */
const sf = (tSec) => String((BigInt(tSec) * 1000n - 1288834974657n) << 22n);

test("old posts: a line whose post is 24 h+ old is evidence only (no source, no line-only row, no counted rumour vote); a fresh one still sources", () => {
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const posters = { fan: linked(3), fan2: linked(3) };
  const { ev, key } = buffettRow({ known, posters, handles: { [sf(T0 - 20 * 86_400)]: "Cointelegraph" } });
  const day = EVENTS_DEFAULTS.sourceMaxAgeS;
  assert.equal(day, 86_400);
  // a 20-day-old curated post, a 24 h-old one (the boundary) and an old quoted post behind a fresh quoting post: none sources
  ev.line({ postId: sf(T0 - 20 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett warned about stocks", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 + 401 - day), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett bought shares", kind: "event", at: T0 + 401 });
  ev.line({ postId: sf(T0 + 300), handle: "fan", subject: "Warren Buffett", happened: "Quoted post says Warren Buffett warned about stocks", kind: "event", at: T0 + 402, source: "quoted", quotedId: sf(T0 - 20 * 86_400) });
  let r = row(ev, key);
  assert.equal(r.sourced_at, null);
  assert.equal(r.evidence.lines.length, 3);
  assert.ok(r.evidence.lines.every((l) => l.oldPost === true && l.newsType == null));
  assert.equal(r.evidence.lines[0].why, "old post");
  assert.equal(ev.snapshot().lines.oldPost, 3);
  assert.equal(ev.snapshot().lines.curated, 0);
  // one second younger than the limit still sources
  ev.line({ postId: sf(T0 + 403 - day + 1), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 403 });
  r = row(ev, key);
  assert.equal(r.sourced_at, T0 + 403); assert.equal(r.news_type, "curated"); assert.equal(r.evidence.sourcePostedAt, T0 + 404 - day);
  // an old curated rumour line casts no counted vote: the news stands
  ev.line({ postId: sf(T0 - 5 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says the Warren Buffett death is a hoax", kind: "event", at: T0 + 500 });
  r = row(ev, key);
  assert.equal(r.withdrawn_at, null);
  assert.equal(r.evidence.rumourVotes.at(-1).newsType, null);
  // an old curated post about a subject no coin named starts no row
  ev.line({ postId: sf(T0 - 10 * 86_400), handle: "Cointelegraph", subject: "Zorblax Labs", happened: "Poster says Zorblax Labs raised funds", kind: "event", at: T0 + 600 });
  assert.equal(row(ev, "zorblaxlabs"), null);
  ev.line({ postId: sf(T0 + 590), handle: "Cointelegraph", subject: "Zorblax Labs", happened: "Poster says Zorblax Labs raised funds", kind: "event", at: T0 + 601 });
  assert.equal(row(ev, "zorblaxlabs")?.news_type, "curated");
  // two independent handles quoting old posts make no quorum for a new subject
  const b = make({ posters });
  b.ev.line({ postId: sf(T0 - 3 * 86_400), handle: "fan", subject: "Quuxcorp", happened: "Poster says Quuxcorp was hacked", kind: "event", at: T0 + 10 });
  b.ev.line({ postId: sf(T0 - 3 * 86_400 + 5), handle: "fan2", subject: "Quuxcorp", happened: "Poster says Quuxcorp was hacked", kind: "event", at: T0 + 20 });
  assert.equal(b.ev.list().length, 0);
  // a post id without a snowflake time (tests, other sources) keeps the old behaviour
  const c = buffettRow({ known });
  c.ev.line({ postId: "7", handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  assert.equal(row(c.ev, c.key).news_type, "curated");
});

test("old posts: a restored row sourced by a 24 h+ old post (before the rule) is unsourced at start and written; oldSource keeps it", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const { ev, clock } = make({ db, known, cfg: { sourceMaxAgeS: Infinity } });
  const old = sf(T0 - 20 * 86_400), fresh = sf(T0 - 60);
  ev.line({ postId: old, handle: "Cointelegraph", subject: "Peter Schiffy", happened: "Poster says Peter Schiffy warns of a decline", kind: "event", at: T0 + 10 });
  ev.line({ postId: fresh, handle: "Cointelegraph", subject: "Stablecoin Demand", happened: "Poster says Stablecoin Demand rose", kind: "event", at: T0 + 20 });
  ev.flush();
  assert.equal(db.storyEventsRecent(0).filter((r) => r.sourced_at != null).length, 2);
  const b = new StoryEvents({ mode: "shadow", db, now: () => clock.ms, flag: () => false });
  b.start(); b.stop();
  assert.equal(b.snapshot().unsourcedOld, 1);
  const back = new Map(db.storyEventsRecent(0).map((r) => [r.key, r]));
  const s = back.get("peterschify"), k = back.get("stablecoindemand");
  assert.equal(s.sourced_at, null); assert.equal(s.source_post_id, null); assert.equal(s.news_type, null);
  assert.equal(s.evidence.oldSource.postId, old); assert.equal(s.evidence.oldSource.sourcedAt, T0 + 10);
  assert.equal(s.evidence.oldSource.postedAt, T0 - 20 * 86_400); assert.equal(s.evidence.oldSource.handle, "Cointelegraph");
  assert.equal(s.evidence.sourceLine, undefined);
  assert.equal(k.sourced_at, T0 + 20); assert.equal(k.news_type, "curated");
  // a second start finds nothing to clear
  const c = new StoryEvents({ mode: "shadow", db, now: () => clock.ms, flag: () => false });
  c.start(); c.stop();
  assert.equal(c.snapshot().unsourcedOld, 0);
  db.close();
});

/** A detector restarted on `db` (restore runs in start()). */
const reopen = (db, clock, { known = {}, posters = {}, cfg = {}, headers } = {}) => {
  const b = new StoryEvents({ mode: "shadow", db, now: () => clock.ms, flag: () => false, cfg, ...(headers ? { headers } : null),
    known: { of: (h) => known[String(h).toLowerCase()] ?? null },
    posters: { handleOf: () => null, posterOf: (id, h) => posters[String(h).toLowerCase()] ?? { rows: [], role: null }, roleOf: (h) => posters[String(h).toLowerCase()]?.role ?? null } });
  b.start(); b.stop();
  return b;
};
const stored = (db, key) => db.storyEventsRecent(0).find((r) => r.key === key) ?? null;

test("old posts at start: age counts from the line's own time (a pending line applied 2 h later stays sourced)", () => {
  const db = new Db(":memory:");
  const posters = { fan: linked(3), fan2: linked(3) };
  const { ev, clock } = make({ db, posters });
  ev.line({ postId: sf(T0 - 23 * 3600), handle: "fan", subject: "Quuxcorp", happened: "Poster says Quuxcorp was hacked", kind: "event", at: T0 });
  ev.line({ postId: sf(T0 + 7000), handle: "fan2", subject: "Quuxcorp", happened: "Poster says Quuxcorp was hacked", kind: "event", at: T0 + 7200 });
  ev.flush();
  const r0 = stored(db, joinedFold("Quuxcorp"));
  assert.equal(r0.sourced_at, T0 + 7200); assert.ok(r0.sourced_at - r0.evidence.sourcePostedAt >= 86_400, "applied 25 h after its post");
  clock.ms += 60_000;
  const b = reopen(db, clock, { posters });
  assert.equal(b.snapshot().unsourcedOld, 0);
  assert.equal(stored(db, joinedFold("Quuxcorp")).sourced_at, T0 + 7200);
  db.close();
});

test("old posts at start: an old post's upgrade gives way to the fresh source it replaced (with its header)", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const posters = { fan: linked(3) };
  const { ev, clock, key } = buffettRow({ db, known, posters, cfg: { sourceMaxAgeS: Infinity } });
  const fresh = sf(T0 + 300), old = sf(T0 - 20 * 86_400);
  ev.line({ postId: fresh, handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 400 });
  ev.line({ postId: old, handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett warned about stocks", kind: "event", at: T0 + 500 });
  assert.equal(row(ev, key).news_type, "curated"); assert.equal(row(ev, key).evidence.firstSource.postId, fresh);
  ev.flush();
  const b = reopen(db, clock, { known, posters, headers: "shadow" });
  assert.equal(b.snapshot().unsourcedOld, 1); assert.equal(b.snapshot().restoredFirst, 1);
  const r = stored(db, key);
  assert.equal(r.sourced_at, T0 + 400); assert.equal(r.source_post_id, fresh); assert.equal(r.source_handle, "fan"); assert.equal(r.news_type, "independent");
  assert.equal(r.evidence.sourcePostedAt, T0 + 300); assert.equal(r.evidence.sourceLine.postId, fresh);
  assert.equal(r.evidence.firstSource, undefined);
  assert.equal(r.evidence.oldSource.postId, old); assert.equal(r.evidence.oldSource.restored, fresh);
  assert.ok(r.evidence.header, "a header is rebuilt for the restored source");
  assert.equal(r.evidence.header.postId, fresh); assert.notEqual(r.evidence.header.refused, "unsourced");
  db.close();
});

test("old posts at start: old-post handles leave the weak quorum; a fresh weak line alone then sources nothing", () => {
  const db = new Db(":memory:");
  const posters = { one: linked(1), two: linked(1), three: linked(1) };
  const { ev, clock, key } = buffettRow({ db, posters, cfg: { sourceMaxAgeS: Infinity } });
  ev.line({ postId: sf(T0 - 5 * 86_400), handle: "one", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 - 5 * 86_400 + 9), handle: "two", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 410 });
  assert.equal(row(ev, key).news_type, "independent");
  ev.flush();
  const b = reopen(db, clock, { posters });
  let r = row(b, key);
  assert.equal(r.sourced_at, null); assert.deepEqual(r.evidence.handles, []); assert.deepEqual(r.evidence.oldHandles, ["one", "two"]);
  b.line({ postId: sf(T0 + 500), handle: "three", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 600 });
  r = row(b, key);
  assert.equal(r.sourced_at, null, "one fresh weak handle is no quorum"); assert.deepEqual(r.evidence.handles, ["three"]);
  db.close();
});

test("old posts at start: with no source left, a withdrawal cast against the old source moves to oldSource (rumourAt kept)", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const { ev, clock, key } = buffettRow({ db, known, cfg: { sourceMaxAgeS: Infinity } });
  ev.line({ postId: sf(T0 - 20 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 + 450), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says the Warren Buffett death is a hoax", kind: "event", at: T0 + 500 });
  assert.equal(row(ev, key).withdrawn_at, T0 + 500);
  ev.flush();
  reopen(db, clock, { known });
  const r = stored(db, key);
  assert.equal(r.sourced_at, null); assert.equal(r.withdrawn_at, null);
  assert.equal(r.evidence.oldSource.withdrawnAt, T0 + 500); assert.equal(r.evidence.oldSource.rumourVotes.length, 1);
  assert.equal(r.evidence.rumourVotes, undefined); assert.equal(r.evidence.withdrawnBy, undefined);
  assert.equal(r.evidence.rumourAt, T0 + 500);
  db.close();
});

test("old posts at start: a weak quorum that needed an old-post handle is undone (the fresh weak line alone sources nothing)", () => {
  const db = new Db(":memory:");
  const posters = { one: linked(1), two: linked(1) };
  const { ev, clock, key } = buffettRow({ db, posters, cfg: { sourceMaxAgeS: Infinity } });
  ev.line({ postId: sf(T0 - 5 * 86_400), handle: "one", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 + 405), handle: "two", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 410 });
  assert.equal(row(ev, key).source_handle, "two");
  ev.flush();
  const b = reopen(db, clock, { posters });
  const r = stored(db, key);
  assert.equal(r.sourced_at, null); assert.deepEqual(r.evidence.handles, ["two"]); assert.deepEqual(r.evidence.oldHandles, ["one"]);
  assert.equal(r.evidence.sourceQuorum, undefined); assert.equal(r.evidence.oldSource.handle, "two"); assert.deepEqual(r.evidence.oldSource.sourceQuorum, ["one", "two"]);
  assert.equal(b.snapshot().unsourcedOld, 1);
  db.close();
});

test("old posts at start: an old source with a later fresh line: the fresh line becomes the source, as live", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const posters = { fan: linked(3) };
  const { ev, clock, key } = buffettRow({ db, known, posters, cfg: { sourceMaxAgeS: Infinity } });
  ev.line({ postId: sf(T0 - 20 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 + 450), handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 500 });
  ev.flush();
  const b = reopen(db, clock, { known, posters, headers: "shadow" });
  const r = stored(db, key);
  assert.equal(r.source_handle, "fan"); assert.equal(r.sourced_at, T0 + 500); assert.equal(r.news_type, "independent");
  assert.equal(r.evidence.oldSource.restored, sf(T0 + 450)); assert.equal(r.evidence.oldSource.handle, "Cointelegraph");
  assert.equal(r.evidence.lines.length, 2); assert.equal(r.evidence.lines[0].oldPost, true);
  assert.equal(b.snapshot().restoredFirst, 1);
  // the same result as running the two lines live under the rule
  const live = buffettRow({ known, posters });
  live.ev.line({ postId: sf(T0 - 20 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  live.ev.line({ postId: sf(T0 + 450), handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 500 });
  const lr = row(live.ev, live.key);
  assert.equal(lr.source_handle, r.source_handle); assert.equal(lr.sourced_at, r.sourced_at);
  db.close();
});

test("old posts at start: a withdrawal by an old post's rumour vote is undone; the fresh source stays (unwithdrawn record)", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const posters = { fan: linked(3) };
  const { ev, clock, key } = buffettRow({ db, known, posters, cfg: { sourceMaxAgeS: Infinity } });
  ev.line({ postId: sf(T0 + 350), handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 - 5 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says the Warren Buffett death is a hoax", kind: "event", at: T0 + 500 });
  assert.equal(row(ev, key).withdrawn_at, T0 + 500);
  ev.flush();
  const b = reopen(db, clock, { known, posters });
  const r = stored(db, key);
  assert.equal(r.withdrawn_at, null); assert.equal(r.source_handle, "fan"); assert.equal(r.sourced_at, T0 + 400);
  assert.equal(r.evidence.rumourVotes.length, 1); assert.equal(r.evidence.rumourVotes[0].newsType, null);
  assert.equal(r.evidence.oldSource.cleared, false); assert.equal(r.evidence.oldSource.withdrawnAt, T0 + 500);
  assert.equal(b.snapshot().unwithdrawnOld, 1); assert.equal(b.snapshot().unsourcedOld, 0);
  const recs = milestonesOf(r);
  assert.equal(recs.filter((x) => x.what === "unsourced").length, 0);
  assert.equal(recs.filter((x) => x.what === "unwithdrawn").length, 1);
  db.close();
});

test("old posts at start: a second start changes nothing (no new oldSource, nothing written)", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const posters = { fan: linked(3) };
  const { ev, clock, key } = buffettRow({ db, known, posters, cfg: { sourceMaxAgeS: Infinity } });
  ev.line({ postId: sf(T0 + 300), handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 - 20 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett warned about stocks", kind: "event", at: T0 + 500 });
  ev.flush();
  reopen(db, clock, { known, posters, headers: "shadow" });
  const a = stored(db, key);
  clock.ms += 60_000;
  let puts = 0;
  const put = db.storyEventsPut.bind(db); db.storyEventsPut = (rows) => { puts += rows.length; return put(rows); };
  const b = reopen(db, clock, { known, posters, headers: "shadow" });
  const r = stored(db, key);
  assert.equal(b.snapshot().unsourcedOld, 0); assert.equal(puts, 0);
  assert.deepEqual(r.evidence.oldSource, a.evidence.oldSource); assert.equal(r.evidence.oldSource.earlier, undefined);
  db.close();
});

test("old posts at start: sources kept apart from evidence.lines (past linesMax) are replayed: a fresh one stays, an old one goes", () => {
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const posters = { a1: linked(1) };
  // a fresh curated source after the lines are full, with an old line among them: it stays
  let db = new Db(":memory:");
  let m = buffettRow({ db, known, posters, cfg: { sourceMaxAgeS: Infinity, linesMax: 2 } });
  m.ev.line({ postId: sf(T0 - 5 * 86_400), handle: "a1", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  m.ev.line({ postId: sf(T0 + 401), handle: "a1", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 410 });
  m.ev.line({ postId: sf(T0 + 495), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 500 });
  assert.equal(row(m.ev, m.key).evidence.lines.length, 2); assert.equal(row(m.ev, m.key).source_handle, "Cointelegraph");
  m.ev.flush();
  let b = reopen(db, m.clock, { known, posters, cfg: { linesMax: 2 }, headers: "shadow" });
  let r = stored(db, m.key);
  assert.equal(r.source_handle, "Cointelegraph"); assert.equal(r.sourced_at, T0 + 500); assert.equal(b.snapshot().unsourcedOld, 0);
  db.close();
  // an old curated source after the lines are full: it goes
  db = new Db(":memory:");
  m = buffettRow({ db, known, posters, cfg: { sourceMaxAgeS: Infinity, linesMax: 2 } });
  m.ev.line({ postId: sf(T0 + 300), handle: "a1", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  m.ev.line({ postId: sf(T0 + 301), handle: "a1", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 410 });
  m.ev.line({ postId: sf(T0 - 20 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 500 });
  m.ev.flush();
  b = reopen(db, m.clock, { known, posters, cfg: { linesMax: 2 } });
  r = stored(db, m.key);
  assert.equal(r.sourced_at, null); assert.equal(r.evidence.oldSource.handle, "Cointelegraph"); assert.equal(b.snapshot().unsourcedOld, 1);
  db.close();
});

test("old posts at start: a reinstatement by an old curated post is undone; the withdrawal it cleared stands again", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" }, cnn: { handle: "CNN", label: "CNN", type: "news" }, reuters: { handle: "Reuters", label: "Reuters", type: "news" } };
  const lines = [
    { postId: sf(T0 + 350), handle: "CNN", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 },
    { postId: sf(T0 + 450), handle: "Reuters", subject: "Warren Buffett", happened: "Poster says the Warren Buffett death is a hoax", kind: "event", at: T0 + 500 },
    { postId: sf(T0 - 20 * 86_400), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 600 },
  ];
  const { ev, clock, key } = buffettRow({ db, known, cfg: { sourceMaxAgeS: Infinity } });
  for (const l of lines) ev.line(l);
  assert.equal(row(ev, key).withdrawn_at, null); assert.ok(row(ev, key).evidence.reinstated);
  ev.flush();
  const live = buffettRow({ known });
  for (const l of lines) live.ev.line(l);
  const b = reopen(db, clock, { known, headers: "shadow" });
  const r = stored(db, key);
  assert.equal(r.withdrawn_at, row(live.ev, live.key).withdrawn_at); assert.equal(r.withdrawn_at, T0 + 500);
  assert.equal(r.evidence.reinstated, undefined); assert.equal(r.evidence.oldSource.reinstatementUndone, true);
  assert.equal(b.snapshot().unreinstatedOld, 1);
  assert.equal(b.headers().length, 0, "a withdrawn row shows no header");
  db.close();
});

test("old posts at start: an unchanged header keeps its card notes; rows made under the rule are never replayed", () => {
  const db = new Db(":memory:");
  const known = { cointelegraph: { handle: "Cointelegraph", label: "Cointelegraph", type: "news" } };
  const posters = { fan: linked(3) };
  const { ev, clock, key } = buffettRow({ db, known, posters, cfg: { sourceMaxAgeS: Infinity }, headers: "shadow" });
  ev.line({ postId: sf(T0 + 350), handle: "Cointelegraph", subject: "Warren Buffett", happened: "Poster says Warren Buffett died", kind: "event", at: T0 + 400 });
  ev.line({ postId: sf(T0 - 9 * 86_400), handle: "fan", subject: "Warren Buffett", happened: "Poster says Warren Buffett loved stocks", kind: "event", at: T0 + 450 });
  assert.ok(row(ev, key).evidence.header && !row(ev, key).evidence.header.refused);
  ev.noteCards(key, [{ key: "n:1", tie: "post" }], T0 + 460);
  ev.flush();
  const before = stored(db, key).evidence.header;
  assert.equal(before.firstCardAt, T0 + 460);
  reopen(db, clock, { known, posters, headers: "shadow" });
  const r = stored(db, key);
  assert.deepEqual(r.evidence.header, before); assert.equal(r.evidence.oldPostRule, 1);
  // a row made under the rule carries the stamp from the start
  const n = buffettRow({ known });
  assert.equal(row(n.ev, n.key).evidence.oldPostRule, 1);
  db.close();
});
