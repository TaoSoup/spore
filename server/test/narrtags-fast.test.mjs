// Faster story filing (docs/TAG-SPEED-SPEC.md): NARRATIVE_QUORUM_FAST (a coin's second read goes as soon as it waits, by a
// lane of its own: at most QUORUM_FAST_INFLIGHT in flight, QUORUM_FAST_GAP_MS apart, the same cap and pauses) and
// NARRATIVE_TIMING (per-coin filing times in tag_timing, batched, each field once, trimmed after 3 days; the report
// script). Off: every request, stored row and health field as without them. A fake client and a fake clock: no network,
// no paid call; the lane's timer is off (`later: null`), the tests drive it with pump().
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NarrTags, DEFAULT_MODEL, QUORUM_FAST_INFLIGHT, QUORUM_FAST_GAP_MS, QUORUM_STALE_MS, QUORUM_FILL_MS, CAREFUL_WAIT_MS, PAUSE_MS, TICK_MS, userText, titleKey } from "../lib/narrtags.mjs";
import { Q } from "../lib/quorum.mjs";
import { TagTiming, TIMING_FLUSH_MS, TIMING_KEEP_MS, TIMING_TRIM_MS, TIMING_FIELDS, TIMING_PENDING_MAX, buyerTimes } from "../lib/tag-timing.mjs";
import { timingReport, readTiming, parseArgs as timingArgs, stats as spanStats, textOf } from "../scripts/tag-timing.mjs";
import { shownMints } from "../lib/coinrows.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";
import { splitModels } from "./helpers/roles.mjs";
/** A tagger whose first reads name DEFAULT_MODEL and careful reads cfg.model, so the fake client can tell them apart. */
const NT = (o) => splitModels(new NarrTags(o));

const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const NO_LINE = { subject: "", happened: "", keys: [] };
const CAREFUL = "careful-model";
const isA = (req) => !!req.output_config.format.schema.properties.group;
const roleOf = (req) => (req.model === CAREFUL ? "C" : isA(req) ? "A" : "B");
const none = (n) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE });
const fresh = (n, title) => ({ n, kind: "new", id: 0, title, theme: "other", retitle: "", line: NO_LINE });
const existing = (n, id) => ({ n, kind: "existing", id, title: "", theme: "other", retitle: "", line: NO_LINE });
/**
 * A client that answers each coin by `answer(role, coin)`, records every request with its role and the clock at the
 * send; `f.hold` true: B replies wait until `f.release()` (then throw `f.failHeld` when set); `f.failB` an error thrown for the
 * next B request (then cleared).
 */
function fakeClient(answer, clock) {
  const calls = [], held = [];
  const f = async () => ({ messages: { create: async (req) => {
    const role = roleOf(req);
    calls.push({ role, req, at: clock.t });
    if (role === "B" && f.failB) { const e = f.failB; f.failB = null; throw e; }
    if (role === "B" && f.hold) { await new Promise((r) => held.push(r)); if (f.failHeld) throw f.failHeld; }
    const body = { coins: sentCoins(req).map((c) => answer(role, c) ?? none(c.n)) };
    if (role === "A") body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } } });
  f.calls = calls;
  f.of = (role) => calls.filter((c) => c.role === role);
  f.release = () => { f.hold = false; for (const r of held.splice(0)) r(); };
  return f;
}
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, o = {}) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: o.createdAt ?? null, tracked: true }); m.mints.set(mint, { name: o.name ?? `${mint} coin`, symbol: o.symbol ?? mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description: o.description ?? "says what it is about", twitter: null, website: null }); return mint; };
  return m;
}
const BATCH_ON = { on: true, size: 16, carefulBuyers: 25, carefulAfterS: 1800 };
const CARD = ["z1", "z2", "z3", "z4"];
const ALL = [...CARD, "x1", "x2"];
/** Four Zorblax coins on one burst card, two coins of no card; narrative 1 "ai bubble popping" exists (as narrtags-quorum.test.mjs). */
function scene({ quorum = { on: true }, timing = undefined, answer, db = new Db(":memory:"), clock = fakeClock(T0 * 1000), model = null } = {}) {
  if (!model) {
    model = fakeModel();
    for (const m of CARD) model.add(m, { name: `Zorblax ${m}`, symbol: m.toUpperCase(), description: "the zorblax saga continues" });
    model.add("x1", { name: "Pin", symbol: "PIN", description: "the ai bubble is about to pop" });
    model.add("x2", { name: "Hat Dog", symbol: "HD", description: "a dog wearing a party hat" });
  }
  const client = fakeClient(answer, clock);
  const cfg = { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, ...(quorum ? { quorum } : null), ...(timing === undefined ? null : { timing }) };
  const t = NT({ model, db, cfg, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, later: null, log: quiet });
  if (!db.narrGet(1)) db.narrAdd({ title: "ai bubble popping", theme: "ai", key: titleKey("ai bubble popping"), at: T0 - 100 });
  const offerAll = () => {
    t.cards([{ key: "b:zorblax", mints: CARD, lead: "z1", burst: { stem: "zorblax", named: 4, deployers: 4, spanS: 300 }, title: null, buyers: 3 }]);
    for (const m of ALL) t.offer(m, 30, { hot: true, group: CARD.includes(m) ? "b:zorblax" : null });
  };
  /** `n` lane steps: the clock moves past the gap, the tick pumps, the lane's requests settle. */
  const steps = async (n = 8, step = QUORUM_FAST_GAP_MS) => { for (let i = 0; i < n; i++) { clock.t += step; await t.pump(); await t.settle(); } };
  return { t, db, clock, client, model, offerAll, steps };
}
/** A and B give the same answers: the Zorblax coins a new story (B with other letters and a plural), x1 narrative 1, x2 none. */
const agreeing = (role, c) => {
  if (/zorblax/i.test(c.name)) return fresh(c.n, role === "B" ? "The Zorblax Sagas" : "zorblax saga");
  if (c.name === "Pin") return existing(c.n, 1);
  return role === "C" ? existing(c.n, 1) : none(c.n);
};
const tagRows = (db) => db.db.prepare("SELECT * FROM coin_tags ORDER BY mint").all().map((r) => ({ ...r }));
const narrRows = (db) => db.db.prepare("SELECT * FROM narratives ORDER BY id").all().map((r) => ({ ...r }));
const timingRows = (db) => db.db.prepare("SELECT * FROM tag_timing ORDER BY mint").all().map((r) => ({ ...r }));

test("off: fast and timing off are the quorum of before, request for request, row for row, field for field; nothing in tag_timing", async () => {
  const run = async (quorum, timing) => {
    const s = scene({ quorum, timing, answer: agreeing });
    s.offerAll();
    s.clock.t += 1_000;
    await s.t.pump();
    s.clock.t += QUORUM_STALE_MS; await s.t.pump();
    for (let i = 0; i < 4; i++) { s.clock.t += QUORUM_FILL_MS; await s.t.pump(); }
    const out = { reqs: JSON.stringify(s.client.calls.map((c) => [c.role, c.at, c.req])), health: JSON.stringify(s.t.snapshot()), tags: tagRows(s.db), narrs: narrRows(s.db), timing: timingRows(s.db), bShape: s.client.of("B").map((c) => [c.at, sentCoins(c.req).length]), tA: s.client.of("A")[0]?.at };
    s.t.stop();
    return out;
  };
  const before = await run({ on: true }, undefined), off = await run({ on: true, fast: false }, false);
  assert.deepEqual(off, before);
  assert.deepEqual(off.timing, []);
  const h = JSON.parse(off.health);
  assert.equal(h.timing, undefined);
  assert.equal(h.quorum.fast, undefined);
  assert.equal(h.quorum.agree, 6);
  // Both runs above go through today's code, so their equality alone shows nothing about the behaviour from before
  // the change: pinned here from the slow quorum's own rules (#bDue), independent of this code. Six coins wait (a card of
  // four): a pick holds one card coin + x1 + x2 = 3 < QUORUM_MIN_FILL of 16, so nothing goes before QUORUM_STALE_MS; then a
  // thin request, and at most one thin request every QUORUM_FILL_MS (the card's other coins one a request).
  const tA = off.tA;
  assert.deepEqual(off.bShape, [[tA + QUORUM_STALE_MS, 3], [tA + QUORUM_STALE_MS + QUORUM_FILL_MS, 1], [tA + QUORUM_STALE_MS + 2 * QUORUM_FILL_MS, 1], [tA + QUORUM_STALE_MS + 3 * QUORUM_FILL_MS, 1]]);
  assert.equal(h.quorum.bThin, 4);
});

test("fast: a coin's second read goes without waiting to fill, card-mates apart, one request every gap at most; agreements file as before", async () => {
  const { t, db, clock, client, offerAll, steps } = scene({ quorum: { on: true, fast: true }, answer: agreeing });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  await t.settle();
  assert.equal(client.of("A").length, 1);
  // at once, in the same pump: no QUORUM_FILL_MS wait; three coins can go together (one of the card, x1, x2)
  const B0 = client.of("B");
  assert.equal(B0.length, 1, "the first second read went with the first read's answer");
  assert.equal(B0[0].at, clock.t);
  assert.deepEqual(sentCoins(B0[0].req).map((c) => c.symbol).filter((s) => s.startsWith("Z")).length, 1);
  // the same instant: the gap holds the next one back
  await t.pump(); await t.settle();
  assert.equal(client.of("B").length, 1);
  await steps(6);
  const B = client.of("B");
  assert.equal(B.length, 4, "the card of four goes one coin a request");
  for (const q of B) assert.ok(sentCoins(q.req).filter((c) => /zorblax/i.test(c.name)).length <= 1, "never two of a card");
  for (let i = 1; i < B.length; i++) assert.ok(B[i].at - B[i - 1].at >= QUORUM_FAST_GAP_MS, "the gap between sends");
  assert.deepEqual(B.flatMap((q) => sentCoins(q.req)).map((c) => c.symbol).sort(), ["HD", "PIN", "Z1", "Z2", "Z3", "Z4"]);
  // filed exactly as the slow quorum files them
  const zid = t.tagOf("z1").id;
  assert.ok(CARD.every((m) => t.tagOf(m).id === zid && db.tagGet(m).qs === Q.AGREED));
  assert.deepEqual([t.tagOf("x1")?.id, t.tagOf("x2"), db.tagGet("x2").qs], [1, null, Q.AGREED]);
  const h = t.snapshot().quorum;
  assert.deepEqual([h.agree, h.disagree, h.bReads, h.bRequests, h.waiting], [6, 0, 6, 4, 0]);
  const f = h.fast;
  assert.deepEqual([f.on, f.inFlight, f.maxInFlight, f.sent, f.coins, f.meanCoinsPerRequest, f.lastError], [true, 0, 1, 4, 6, 1.5, null]);
  // waits: the first three went the moment they waited, the other card coins one gap after another
  assert.deepEqual(f.waitedMs, { p50: QUORUM_FAST_GAP_MS, p90: 3 * QUORUM_FAST_GAP_MS });
  assert.equal(client.of("C").length, 0);
  t.stop();
});

test(`fast: at most ${QUORUM_FAST_INFLIGHT} second-read requests in flight; the next goes when one ends`, async () => {
  const { t, clock, client, offerAll } = scene({ quorum: { on: true, fast: true }, answer: agreeing });
  client.hold = true;
  offerAll();
  clock.t += 1_000;
  await t.pump();
  for (let i = 0; i < 6; i++) { clock.t += QUORUM_FAST_GAP_MS; await t.pump(); }
  assert.equal(client.of("B").length, QUORUM_FAST_INFLIGHT, "three in flight, the fourth waits");
  assert.deepEqual([t.snapshot().quorum.fast.inFlight, t.snapshot().quorum.fast.maxInFlight], [3, 3]);
  client.release();
  await t.settle();
  assert.equal(client.of("B").length, 4, "one ended: the last card coin went");
  assert.equal(t.snapshot().quorum.agree, 6);
  assert.equal(t.snapshot().quorum.fast.inFlight, 0);
  t.stop();
});

test("fast: a failed request pauses the lane (overloaded backs off), counted as refused with timing on; no cap stops it", async () => {
  const { t, clock, client, offerAll, steps } = scene({ quorum: { on: true, fast: true }, timing: true, answer: agreeing });
  client.failB = Object.assign(new Error("overloaded"), { status: 529 });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  await t.settle();
  assert.equal(client.of("B").length, 1, "sent, failed");
  assert.ok(t.qb.pausedMs() > 0, "the second-read engine paused itself");
  assert.equal(t.snapshot().quorum.fast.lastError, "overloaded");
  assert.equal(t.snapshot().quorum.waiting, 6, "its coins went back in line");
  await steps(4, 1_000);
  assert.equal(client.of("B").length, 1, "nothing while paused");
  assert.ok(t.snapshot().timing.refused.paused >= 1);
  clock.t += t.qb.pausedMs();
  await steps(8);
  assert.equal(t.snapshot().quorum.agree, 6, "after the pause the lane goes on");
  // no day's cap any more (the local model costs no money): a stale cappedDay is not read, the lane goes on
  const s = scene({ quorum: { on: true, fast: true }, timing: true, answer: agreeing });
  s.offerAll();
  s.t.qb.cappedDay = s.t.qb.day();
  s.clock.t += 1_000;
  await s.t.pump();
  await s.steps(4);
  assert.deepEqual([s.client.of("A").length, s.client.of("B").length > 0], [1, true]);
  assert.equal(s.t.snapshot().timing.refused.capped ?? 0, 0);
  t.stop(); s.t.stop();
});

test("fast: a restart keeps the quorum open; pending coins offered again go by the lane and are confirmed", async () => {
  const first = scene({ quorum: { on: true, fast: true }, answer: agreeing });
  first.client.hold = true;
  first.offerAll();
  first.clock.t += 1_000;
  await first.t.pump();
  assert.equal(first.client.of("B").length, 1);
  first.t.stop(); // the server restarts with a second read in flight (its reply never comes)
  const again = scene({ quorum: { on: true, fast: true }, answer: agreeing, db: first.db, clock: first.clock, model: first.model });
  assert.equal(again.t.snapshot().quorum.pendingNow, 6);
  for (const m of ALL) again.t.offer(m, 30, { hot: true, group: CARD.includes(m) ? "b:zorblax" : null });
  await again.steps(8);
  assert.equal(again.client.of("A").length, 0, "never read again as a first read");
  assert.equal(again.t.snapshot().quorum.agree, 6);
  assert.ok(CARD.every((m) => again.t.tagOf(m)?.title === "zorblax saga"));
  again.t.stop();
});

test("timing: every step of an agreeing coin, a disagreeing one (careful read) and a none, written once in batched flushes", async () => {
  const answer = (role, c) => (c.name === "Pin" ? (role === "B" ? none(c.n) : existing(c.n, 1)) : agreeing(role, c));
  const { t, db, clock, offerAll, steps } = scene({ quorum: { on: true, fast: true }, timing: true, answer });
  const t0 = clock.t;
  offerAll();
  assert.deepEqual(timingRows(db), [], "nothing written on the hot path");
  clock.t += 1_000;
  await t.pump();
  const tA = clock.t;
  await t.settle();
  await steps(6);
  clock.t += CAREFUL_WAIT_MS;
  for (let i = 0; i < 3; i++) { clock.t += 1_000; await t.pump(); }
  t.sweep(); // the tick: one flush
  const rows = new Map(timingRows(db).map((r) => [r.mint, r]));
  assert.equal(rows.size, 6);
  const z1 = rows.get("z1");
  assert.deepEqual([z1.offered_at, z1.offer, z1.had_meta, z1.first_sent, z1.first_done, z1.first_n, z1.first_model], [t0, "page", 1, tA, tA, 6, DEFAULT_MODEL]);
  assert.ok(z1.second_sent >= tA && z1.second_done === z1.second_sent && z1.second_n >= 1);
  assert.deepEqual([z1.outcome, z1.filed_at, z1.careful_sent, z1.shown_at, z1.b5_at], ["agreed", z1.second_done, null, null, null]);
  const x2 = rows.get("x2");
  assert.deepEqual([x2.outcome, x2.filed_at], ["none", null]);
  // x1: unsure, then the careful read decides it and files it
  const x1 = rows.get("x1");
  assert.equal(x1.outcome, "unsure", "the first outcome stands");
  assert.ok(x1.careful_sent > x1.second_done && x1.careful_done === x1.careful_sent && x1.filed_at === x1.careful_done);
  assert.equal(t.tagOf("x1")?.id, 1);
  // each field once: the same coin offered and read again later does not move its times
  const h = t.snapshot().timing;
  assert.deepEqual([h.on, h.flushes, h.pending, h.failed], [true, 1, 0, 0]);
  assert.deepEqual(Object.keys(h.refused).sort(), ["capped", "paused", "rate", "share"]);
  t.timing.note("z1", { first_sent: 1, outcome: "unsure" });
  t.timingShown(["z1"]);
  t.stop(); // the last notes are written at stop
  const z1b = timingRows(db).find((r) => r.mint === "z1");
  assert.deepEqual([z1b.first_sent, z1b.outcome, z1b.shown_at], [tA, "agreed", clock.t]);
});

test("timing off: no row, no health field; on without the quorum, one read files a coin ('single')", async () => {
  const off = scene({ quorum: { on: true }, timing: false, answer: agreeing });
  off.offerAll(); off.clock.t += 1_000; await off.t.pump(); off.t.sweep(true); off.t.stop();
  assert.deepEqual(timingRows(off.db), []);
  assert.equal(off.t.snapshot().timing, undefined);
  const one = scene({ quorum: null, timing: true, answer: agreeing });
  one.offerAll(); one.clock.t += 1_000; await one.t.pump(); one.t.stop();
  const rows = new Map(timingRows(one.db).map((r) => [r.mint, r]));
  assert.deepEqual([rows.get("x1").outcome, rows.get("x1").filed_at, rows.get("x2").outcome, rows.get("x2").filed_at], ["single", rows.get("x1").first_done, "none", null]);
  assert.deepEqual([rows.get("x1").second_sent, rows.get("x1").second_n], [null, null]);
});

test("TagTiming: the first value wins in memory and in sqlite, one transaction a flush, every TIMING_FLUSH_MS; trim after TIMING_KEEP_MS; buyer and shown times once", () => {
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:");
  let puts = 0;
  const put = db.tagTimingPut.bind(db);
  db.tagTimingPut = (rows) => { puts++; return put(rows); };
  const tm = new TagTiming({ db, now: clock.now, log: quiet });
  tm.note("a", { offered_at: 5, offer: "snap" });
  tm.note("a", { offered_at: 6, offer: "page", first_sent: 7, bogus: 1 });
  tm.note("b", { offered_at: 9 });
  tm.tick(); // the trim's first pass, no flush before TIMING_FLUSH_MS
  assert.equal(puts, 0);
  clock.t += TIMING_FLUSH_MS;
  tm.tick();
  assert.equal(puts, 1, "one transaction for both coins");
  assert.deepEqual(Object.fromEntries(TIMING_FIELDS.map((k) => [k, db.tagTimingGet("a")[k]]).filter(([, v]) => v != null)), { offered_at: 5, offer: "snap", first_sent: 7 });
  // a later note of a written field leaves sqlite as it was (COALESCE), a new field is added
  tm.note("a", { offered_at: 99, first_done: 11 });
  tm.flush();
  assert.deepEqual([db.tagTimingGet("a").offered_at, db.tagTimingGet("a").first_done], [5, 11]);
  // buyer times: asked until the 10th is known; shown once per coin
  assert.ok(tm.wantsBuyers("c"));
  tm.buyers("c", 1_000, null);
  assert.ok(tm.wantsBuyers("c"), "the 10th still unknown");
  tm.buyers("c", 2_000, 3_000);
  assert.ok(!tm.wantsBuyers("c"));
  tm.shown(["c", "c"]); clock.t += 10; tm.shown(["c"]);
  tm.flush();
  assert.deepEqual([db.tagTimingGet("c").b5_at, db.tagTimingGet("c").b10_at, db.tagTimingGet("c").shown_at], [1_000, 3_000, clock.t - 10]);
  // the trim: rows first written more than 3 days ago, once an hour
  clock.t += TIMING_KEEP_MS + 1;
  tm.note("d", { offered_at: 1 });
  tm.tick(true);
  assert.deepEqual(db.db.prepare("SELECT mint FROM tag_timing ORDER BY mint").all().map((r) => r.mint), ["d"]);
  assert.equal(tm.snapshot().trimmed, 3);
  tm.refuse("rate"); tm.refuse("rate"); tm.refuse("store");
  assert.deepEqual(tm.snapshot().refused, { rate: 2, capped: 0, share: 0, paused: 0 });
  // a failing store: counted, never thrown
  db.tagTimingPut = () => { throw Object.assign(new Error("x"), { code: "SQLITE_FULL" }); };
  tm.note("e", { offered_at: 1 });
  assert.doesNotThrow(() => tm.flush());
  assert.deepEqual([tm.snapshot().failed, tm.snapshot().lastError], [1, "SQLITE_FULL"]);
  assert.ok(TIMING_TRIM_MS >= 60_000);
  db.close();
});

test("buyer times and shown coins: the 5th / 10th first buy from a snapshot window's wallets; grouped rows and own-narrative cards", () => {
  const OFF = 8192, w = new Map();
  for (let i = 0; i < 12; i++) w.set(`u${i}`, (10 + i * 3) * OFF + (i === 2 ? 50 : 0)); // first buys at +10, +13, ... (+ a sale)
  w.set("seller", 7); // sold only: no buy
  assert.deepEqual(buyerTimes(w, 1_000, OFF), { b5: (1_000 + 22) * 1000, b10: (1_000 + 37) * 1000 });
  assert.deepEqual(buyerTimes(new Map([...w].slice(0, 7)), 1_000, OFF), { b5: (1_000 + 22) * 1000, b10: null });
  assert.deepEqual(buyerTimes(new Map([...w].slice(0, 4)), 1_000, OFF), { b5: null, b10: null });
  const tags = new Map([["a", { id: 7 }], ["b", { id: 7 }], ["c", { id: 8 }], ["d", { id: 9 }]]);
  const cards = [{ key: "n:7", coins: [{ mint: "a" }, { mint: "b" }] }, { key: "n:8", coins: [{ mint: "c" }] }, { key: "b:x", coins: [{ mint: "d" }] }, { key: "s:1", coins: [{ mint: "e" }, { mint: "f" }] }];
  assert.deepEqual(shownMints(cards, (m) => tags.get(m) ?? null), ["a", "b", "c", "e", "f"]);
});

test("scripts/tag-timing.mjs: percentiles per span, by outcome and offer path, buyer times from trades; read-only", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-timing-"));
  try {
    const file = join(dir, "spore.sqlite"), db = new Db(file), S = 1_000_000;
    const rows = [];
    for (let i = 0; i < 10; i++) rows.push({ mint: `m${i}`, at: S, b5_at: S, offered_at: S + 1_000, offer: i < 6 ? "page" : "snap", first_sent: S + 2_000, first_done: S + (i + 1) * 10_000, second_done: S + (i + 1) * 10_000 + 5_000, filed_at: i < 8 ? S + (i + 1) * 10_000 + 5_000 : null, outcome: i < 8 ? "agreed" : "unsure", shown_at: i < 3 ? S + 60_000 : null });
    rows.push({ mint: "late", at: S, offered_at: S, offer: "snap", first_done: S + 100_000 }); // no b5: from trades
    db.tagTimingPut(rows);
    const tr = db.db.prepare("INSERT INTO trades (sig, mint, idx, slot, time, is_buy, user, base_amount, quote_amount, price_quote, price_usd, value_usd) VALUES (?, 'late', 0, 1, ?, 1, ?, '1', '1', 1, 1, ?)");
    for (let k = 0; k < 11; k++) tr.run(`s${k}`, S / 1000 - 100 + k * 2, `w${k}`, k === 1 ? 0.5 : 5); // w1 under $1: not a buyer
    tr.run("again", S / 1000 - 101, "w0", 5); // a wallet counted once, at its first buy
    db.close();
    const r = readTiming(file, { since: S, until: S + 1 });
    assert.equal(r.rows, 11);
    assert.equal(r.buyersFromTrades, 1);
    // late: 5th distinct $1+ buyer w5 at S/1000 - 100 + 10 (w0 at -101, w2 -96, w3 -94, w4 -92, w5 -90)
    assert.deepEqual(r.spans.all["b5->first_done"], { n: 11, p25: 30, p50: 60, p75: 90, p90: 100 });
    assert.deepEqual(r.spans["offer:snap"]["b5->first_done"].n, 5);
    assert.deepEqual(r.spans["outcome:agreed"]["b5->filed"], { n: 8, p25: 25, p50: 45, p75: 65, p90: 85 });
    assert.deepEqual(r.spans.all["first_done->second_done"], { n: 10, p25: 5, p50: 5, p75: 5, p90: 5 });
    assert.deepEqual(r.spans.all["b5->shown"], { n: 3, p25: 60, p50: 60, p75: 60, p90: 60 });
    assert.deepEqual([r.byOutcome, r.byOffer], [{ agreed: 8, open: 1, unsure: 2 }, { page: 6, snap: 5 }]);
    assert.match(textOf(r), /all\tb5->first_done\t11\t30\t60\t90\t100/);
    assert.equal(readTiming(file, { since: S + 1, until: S + 2 }).rows, 0);
    assert.deepEqual(spanStats([]), { n: 0, p25: null, p50: null, p75: null, p90: null });
    assert.deepEqual(timingReport([]).rows, 0);
    const o = timingArgs(["--db", "x", "--since", "2026-12-01T00:00:00Z", "--json"], Date.parse("2026-12-02T00:00:00Z"));
    assert.deepEqual([o.since, o.until, o.json], [Date.parse("2026-12-01T00:00:00Z"), Date.parse("2026-12-02T00:00:00Z"), true]);
    assert.throws(() => timingArgs(["--since", "x"]), /--since must be an ISO time/);
    assert.throws(() => timingArgs([]), /--db/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("fast: a lane request that throws puts the coins it still held in flight back in line (as the serial pump's error path does) and holds the lane", async () => {
  const { t, clock, client, offerAll } = scene({ quorum: { on: true, fast: true }, answer: agreeing });
  // the first lane request (three coins) throws in its make-up at its second coin: the first is already in flight
  const describe = t.describe.bind(t);
  let calls = 0;
  t.describe = (m) => { if (client.of("A").length && ++calls === 2) throw Object.assign(new Error("io"), { code: "EIO" }); return describe(m); };
  offerAll();
  clock.t += 1_000;
  await t.pump();
  await t.settle();
  assert.equal(client.of("A").length, 1);
  assert.equal(client.of("B").length, 0, "the request threw before it was sent");
  const f = t.snapshot().quorum.fast;
  assert.deepEqual([f.lastError, f.inFlight], ["EIO", 0]);
  assert.equal(t.flight.size, 0, "nothing left in flight for good");
  assert.equal(t.wait.size, 1, "the coin it held went back in line for a new read");
  // the lane holds TICK_MS: no request at the next gap
  t.describe = describe;
  clock.t += QUORUM_FAST_GAP_MS; await t.pump(); await t.settle();
  assert.equal(client.of("B").length, 0, "held");
  clock.t += TICK_MS; await t.pump(); await t.settle();
  assert.ok(client.of("B").length >= 1, "goes on after the hold");
  t.stop();
});

test("fast: a second read that comes back unanswered without pausing the engine ('store') holds the lane TICK_MS, no retry every gap", async () => {
  const { t, db, clock, client, offerAll } = scene({ quorum: { on: true, fast: true }, timing: true, answer: agreeing });
  offerAll();
  // the first read goes; then the store's narrative list fails for every second read
  const recent = db.narrRecent.bind(db);
  let failing = false, tries = 0;
  db.narrRecent = (...a) => { if (failing) { tries++; throw Object.assign(new Error("busy"), { code: "SQLITE_BUSY" }); } return recent(...a); };
  const tag = t.qb.tag.bind(t.qb);
  t.qb.tag = (...a) => { failing = true; return tag(...a); };
  clock.t += 1_000;
  await t.pump(); await t.settle();
  assert.equal(client.of("A").length, 1);
  assert.equal(tries, 1, "the first second read came back 'store'");
  for (let i = 0; i < 9; i++) { clock.t += QUORUM_FAST_GAP_MS; await t.pump(); await t.settle(); } // 4.5 s
  assert.equal(tries, 1, "not tried again every gap");
  clock.t += TICK_MS; await t.pump(); await t.settle();
  assert.equal(tries, 2, "tried again after TICK_MS, as the serial pump's next tick");
  assert.equal(t.qb.pausedMs(), 0, "the engine never paused");
  assert.equal(t.snapshot().quorum.waiting, 6, "its coins wait in line");
  t.stop();
});

test("fast: requests in flight together that all fail (overloaded) are one backoff step, not one per request; the next failure doubles", async () => {
  const { t, clock, client, offerAll } = scene({ quorum: { on: true, fast: true }, answer: agreeing });
  client.hold = true;
  client.failHeld = Object.assign(new Error("overloaded"), { status: 529 });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  for (let i = 0; i < 6; i++) { clock.t += QUORUM_FAST_GAP_MS; await t.pump(); }
  assert.equal(client.of("B").length, QUORUM_FAST_INFLIGHT);
  client.release();
  await t.settle();
  assert.equal(t.qb.backoffMs, PAUSE_MS, "one step for one burst");
  assert.equal(t.qb.pausedMs(), PAUSE_MS);
  // after the pause a new failure is a new event: the backoff doubles as before
  clock.t += PAUSE_MS;
  client.failHeld = null;
  client.failB = Object.assign(new Error("overloaded"), { status: 529 });
  await t.pump(); await t.settle();
  assert.equal(t.qb.backoffMs, 2 * PAUSE_MS);
  t.stop();
});

test("timing: a re-read of a coin with a stored answer (asked again with its description) is not logged as a first read", async () => {
  const s = scene({ quorum: null, timing: true, answer: agreeing });
  // x2 was read hours ago, before the log was on: no post, no description then ("bare"), so it is asked again now
  s.db.tagSet({ mint: "x2", narrativeId: null, at: T0 - 7_200, model: DEFAULT_MODEL, asks: 1, hadPost: false, bare: true });
  assert.equal(s.db.tagGet("x2")?.asks, 1);
  s.offerAll();
  s.clock.t += 1_000;
  await s.t.pump();
  s.t.stop();
  const sent = s.client.of("A").flatMap((c) => sentCoins(c.req)).map((c) => c.symbol);
  assert.ok(sent.includes("HD"), "x2 was asked again");
  const rows = new Map(timingRows(s.db).map((r) => [r.mint, r]));
  assert.ok(rows.get("x1").first_sent != null && rows.get("x1").outcome === "single", "a first read is logged");
  const x2 = rows.get("x2");
  assert.deepEqual([x2?.first_sent ?? null, x2?.first_done ?? null, x2?.first_n ?? null, x2?.outcome ?? null, x2?.filed_at ?? null], [null, null, null, null, null]);
  // quiet keeps the buyers' and the page's times
  const tm = new TagTiming({ db: new Db(":memory:"), now: () => 5, log: quiet });
  tm.quiet("q"); tm.note("q", { first_sent: 1, outcome: "single", b5_at: 2 }); tm.shown(["q"]);
  assert.deepEqual(tm.pending.get("q"), { mint: "q", at: 5, b5_at: 2, shown_at: 5 });
});

test("TagTiming.shown: a coin whose note is dropped (pending full) is not marked shown; a later build notes it", () => {
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:");
  const tm = new TagTiming({ db, now: clock.now, log: quiet });
  for (let i = 0; i < TIMING_PENDING_MAX; i++) tm.note(`p${i}`, { offered_at: 1 });
  tm.shown(["s"]);
  assert.equal(tm.snapshot().dropped, 1);
  assert.ok(!tm.shownSeen.has("s"));
  tm.flush();
  clock.t += 7;
  tm.shown(["s"]);
  tm.flush();
  assert.equal(db.tagTimingGet("s").shown_at, clock.t);
  tm.shown(["s"]); // once only
  assert.equal(tm.pending.size, 0);
  db.close();
});
