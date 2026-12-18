// Early stories builds (lib/coinrows.mjs #early / #earlyBuild, lib/narrtags.mjs earlyBuyers): while the tagger's reads go
// to the local model, a coin's 5th distinct wallet with a $1+ buy schedules one rebuild of the stories view a visitor
// last asked for, as soon as the snapshot may be rebuilt; the page then offers its coins as a visitor's request does.
// Sells, small buys, repeat wallets, the boot seed and untracked coins never count; with earlyBuyers 0 (no local route) nothing is
// counted or built; one timer at a time. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CoinRows, EARLY_MAX, EARLY_BUILD_MIN_MS, SNAP_TTL_MS, HOLD_S } from "../lib/coinrows.mjs";
import { NarrTags, PAGE_MIN_BUYERS, DEFAULT_MODEL } from "../lib/narrtags.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

/** A CoinRows over a fake tagger; `need` what earlyBuyers() answers; `timers` the scheduled early builds; `built` the views rebuilt. */
function rowsWith(need = 5) {
  const timers = [], built = [];
  const narr = { on: true, earlyBuyers: () => need };
  const coins = new Map([["m1", { mint: "m1", tracked: true }], ["m2", { mint: "m2", tracked: true }], ["untracked", { mint: "untracked", tracked: false }]]);
  const rows = new CoinRows({ model: { coins }, now: () => T0 * 1000, later: (ms, fn) => { const h = { ms, fn }; timers.push(h); return h; }, log: quiet }).attach({ narr });
  // the build itself (a tags-only stories pass) is tested in test/coinrows.test.mjs; here the fake model makes it fail quietly
  const buy = (mint, user, o = {}) => rows.record({ mint, time: T0 - 10, isBuy: true, valueUsd: 5, user, priceUsd: 1, ...o }, o.seed ? { seed: true } : undefined);
  const fire = () => { const h = timers.shift(); h.fn(); return h; };
  return { rows, timers, built, buy, fire, narr };
}

test("the 5th distinct $1+ buyer schedules one early build of the view last asked for; repeats, sells, small buys and the seed never count", () => {
  const { rows, timers, built, buy, fire } = rowsWith();
  for (const u of ["a", "b", "c", "d"]) buy("m1", u);
  buy("m1", "a"); buy("m1", "x", { isBuy: false }); buy("m1", "y", { valueUsd: 0.5 }); buy("m1", "z", { seed: true });
  assert.equal(timers.length, 0, "four distinct buyers so far");
  buy("m1", "e");
  assert.equal(timers.length, 1);
  assert.ok(timers[0].ms >= EARLY_BUILD_MIN_MS && timers[0].ms <= SNAP_TTL_MS);
  for (const u of ["a", "b", "c", "d", "e"]) buy("m2", u);
  assert.equal(timers.length, 1, "one timer at a time");
  fire();
  assert.equal(rows.snapshot().early.builds, 1, "one build of the default view");
  assert.equal(rows.lastStoryTf, "5m", "the default view before any visitor");
  assert.equal(rows.snapshot().early.triggers, 2);
});

test("untracked coins never trigger; with earlyBuyers 0 (no local route) nothing is counted, and a build due once it drops to 0 is skipped", () => {
  const a = rowsWith();
  for (const u of ["a", "b", "c", "d", "e"]) a.buy("untracked", u);
  assert.equal(a.timers.length, 0);
  assert.equal(a.rows.snapshot().early.untracked, 1);
  const b = rowsWith(0);
  for (const u of ["a", "b", "c", "d", "e", "f"]) b.buy("m1", u);
  assert.equal(b.timers.length, 0);
  assert.equal(b.rows.snapshot().early.counting, 0, "nothing even counted");
  const c = rowsWith();
  for (const u of ["a", "b", "c", "d", "e"]) c.buy("m1", u);
  let need = 0;
  c.narr.earlyBuyers = () => need; // the tagger stops (or loses its route) before the timer fires
  c.fire();
  assert.equal(c.rows.snapshot().early.builds, 0, "no build once early offers are off");
});

test("past the hour a coin counts afresh; stopTimers clears the timer and the counts", () => {
  const { rows, timers, buy, fire } = rowsWith();
  for (const u of ["a", "b", "c", "d", "e"]) buy("m1", u);
  fire();
  for (const u of ["a", "b", "c", "d", "e"]) buy("m1", u, { time: T0 - 10 + HOLD_S });
  assert.equal(timers.length, 1, "a new hour, a new trigger");
  rows.stopTimers();
  assert.equal(rows.earlyTimer, null);
  assert.equal(rows.snapshot().early.counting, 0);
  assert.ok(EARLY_MAX >= 1000);
});

test("NarrTags: earlyBuyers is PAGE_MIN_BUYERS while reads go to the local model (on, or fallback read as on); a test client without a route never", async () => {
  const LOCAL_CFG = (mode) => ({ mode, url: "http://127.0.0.1:11434", model: "gemma4:12b", numCtx: 16384, timeoutMs: 120000 });
  const model = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: () => ({ name: null, symbol: null }), metaFor: () => null };
  const mk = (mode) => new NarrTags({ model, db: new Db(":memory:"), cfg: { on: true, local: LOCAL_CFG(mode) }, clientFactory: async () => ({ messages: { create: async () => null } }), localFactory: async () => ({ messages: { create: async () => null } }), now: fakeClock(T0 * 1000).now, later: null, log: quiet });
  const on = mk("on"), off = mk("off"), fb = mk("fallback");
  assert.equal(on.earlyBuyers(), PAGE_MIN_BUYERS);
  assert.equal(off.earlyBuyers(), 0, "no local route (a test's own client): never");
  assert.equal(fb.earlyBuyers(), PAGE_MIN_BUYERS, "fallback is the local route too");
  on.stop();
  assert.equal(on.earlyBuyers(), 0, "stopped: never");
  for (const t of [off, fb]) t.stop();
});
