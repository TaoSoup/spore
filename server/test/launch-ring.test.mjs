// The launch ring (lib/launch-ring.mjs): what is left of the name waves after the owner retired the wave recording on
// Dec 18. The 24 h ring (launches24h, launchesSince, launchedAt), the hold until the first baseline answer, the name
// counts fed, the ring's own rows (wave_launches) written and restored, the write buffer cap, and nothing written to the
// retired wave tables. Fixed clock, in-memory Db, a fake counter holding the baseline, no worker, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { LaunchRing, RING_DEFAULTS } from "../lib/launch-ring.mjs";
import * as waves from "../lib/waves.mjs";

const quiet = { info() {}, warn() {}, error() {} };
const NOW = 1_795_000_000;
const IDLE = { tickMs: 1e9, trimEveryMs: 1e9 };

const baseOf = (clock) => Baseline.of({ H: Math.floor(clock.s / 3600), hours: 600, launches: 100_000, at: clock.s * 1000, features: { cat: { C: 3000, W: 3000, known: true }, veto: { C: 5, W: 5, known: true } } });
function fakeCounts(base) {
  return { base, firstDone: true, added: [], gaps: [], dropped: [], add(x) { this.added.push(x); }, gap(a, b) { this.gaps.push([a, b]); }, markDropped(h) { this.dropped.push(h); }, start() {}, stop() { return Promise.resolve(); }, snapshot() { return { fake: true }; } };
}
function world({ db = new Db(":memory:"), clock = { s: NOW }, cfg = {}, counts = fakeCounts(baseOf(clock)) } = {}) {
  const r = new LaunchRing({ db, counts, now: () => clock.s * 1000, log: quiet, cfg: { ...IDLE, ...cfg } }).start();
  return { db, r, clock, counts };
}
let seq = 0;
const feed = (r, name, creator, { mint = `M${++seq}`, symbol = "", t } = {}) => { r.add({ mint, creator, name, symbol, timestamp: t ?? Math.floor(r.now() / 1000) }); return mint; };
const all = (db, sql, ...a) => db.db.prepare(sql).all(...a);

test("lib/waves.mjs keeps only poissonTail (story events read it): the wave forming, its classes and constants are gone", () => {
  assert.deepEqual(Object.keys(waves).sort(), ["poissonTail"]);
  assert.ok(Math.abs(waves.poissonTail(5, 1) - 0.00366) < 1e-4);
  assert.ok(Object.isFrozen(RING_DEFAULTS));
});

test("launches24h / launchesSince / launchedAt: the 24 h ring, leaving as the window moves; null before start", () => {
  const { r, clock, db } = world();
  feed(r, "Alpha one", "DEV1", { mint: "A1" }); feed(r, "Beta two", "DEV1", { mint: "B2" }); feed(r, "Gamma three", "DEV2", { mint: "C3" });
  assert.deepEqual([r.launches24h("DEV1"), r.launches24h("DEV2"), r.launches24h("NOBODY"), r.launches24h("")], [2, 1, 0, null]);
  assert.deepEqual(r.launchesSince(NOW - 60).map((L) => L.mint), ["C3", "B2", "A1"], "newest first");
  assert.equal(r.launchedAt("B2"), NOW);
  clock.s += 24 * 3600 + 5;
  feed(r, "Delta four", "DEV2", { mint: "D4" });
  assert.equal(r.launches24h("DEV1"), 0, "launched over 24 h ago: gone from the ring");
  assert.equal(r.launches24h("DEV2"), 1);
  assert.equal(r.launchedAt("B2"), null);
  const idle = new LaunchRing({ db: new Db(":memory:"), counts: fakeCounts(baseOf(clock)), now: () => clock.s * 1000, log: quiet, cfg: IDLE });
  assert.deepEqual([idle.launches24h("DEV1"), idle.launchesSince(0), idle.launchedAt("D4")], [null, null, null], "not started: unknown");
  r.stop(); db.close();
});

test("every launch's name features go to the name counts; a stream gap reaches them; a duplicate mint is counted once; add() never throws", () => {
  const { r, counts, db } = world();
  feed(r, "Mr Veto", "A", { mint: "DUP" }); feed(r, "Mr Veto", "A", { mint: "DUP" });
  assert.deepEqual([r.stats.launches, r.stats.dup, counts.added.length], [1, 1, 1]);
  assert.ok(counts.added[0].feats.some((x) => x.f === "veto"));
  r.add({ name: "x" }); r.add({ mint: "Z" }); r.add(null);
  assert.equal(r.stats.ignored, 3);
  r.gap(1000, 2000);
  assert.deepEqual(counts.gaps, [[1000, 2000]]);
  counts.add = () => { throw new Error("boom"); };
  assert.doesNotThrow(() => feed(r, "Veto", "B"));
  assert.deepEqual([r.stats.errors, r.stats.lastError], [1, "boom"]);
  r.stop(); db.close();
});

test("launches wait for the first baseline answer (seconds), then are split with its vocabulary, in arrival order", async () => {
  const db = new Db(":memory:"), clock = { s: NOW };
  const counts = fakeCounts(null); counts.firstDone = false;
  const r = new LaunchRing({ db, counts, now: () => clock.s * 1000, log: quiet, cfg: IDLE }).start();
  feed(r, "vetocat", "A", { mint: "H1" }); feed(r, "Moon", "B", { mint: "H2" });
  assert.equal(r.stats.launches, 0);
  assert.equal(r.snapshot().holding, 2);
  counts.base = baseOf(clock); counts.firstDone = true;
  feed(r, "Sun", "C", { mint: "H3" });
  await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
  assert.deepEqual(r.a.map((x) => x.mint), ["H1", "H2", "H3"]);
  assert.ok(counts.added[0].feats.some((x) => x.f === "veto" && x.how === "s"), "split with the vocabulary that arrived");
  r.stop(); db.close();
});

test("the ring's rows are written to wave_launches and a new instance restores the last 24 h; the retired wave tables get nothing", async () => {
  const db = new Db(":memory:"), clock = { s: NOW };
  const a = world({ db, clock });
  feed(a.r, "Alpha one", "DEV1", { mint: "A1m" }); feed(a.r, "Beta two", "DEV2", { mint: "B2m" });
  a.r.flush();
  const row = all(db, "SELECT seen, bh, feats FROM wave_launches WHERE mint = 'A1m'")[0];
  assert.deepEqual([row.seen, row.bh], [NOW * 1000, Math.floor(NOW / 3600)]);
  assert.match(row.feats, /alpha/);
  for (const t of ["waves", "wave_coins", "wave_cands", "wave_hours", "story_gate", "story_coins"]) assert.equal(all(db, `SELECT COUNT(*) AS n FROM ${t}`)[0].n, 0, t);
  await a.r.stop();
  const b = world({ db, clock });
  assert.equal(b.r.snapshot().ring, 2);
  assert.equal(b.r.launches24h("DEV1"), 1);
  assert.equal(b.r.launchedAt("B2m"), NOW);
  b.r.stop(); db.close();
});

test("the write buffer is capped: the oldest row goes and its hour is marked partial in the counts; a trim lets its timers go", async () => {
  const { r, db, counts } = world({ cfg: { launchBufMax: 30, trimPauseMs: 1 } });
  for (let i = 0; i < 40; i++) feed(r, `zz${i}`, `D${i}`);
  assert.equal(r.bufL.length, 30);
  assert.ok(counts.dropped.length > 0 && r.snapshot().write.dropped === 10);
  await r.trim();
  assert.equal(r.trimTimers.size, 0);
  r.stop(); db.close();
});
