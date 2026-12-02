// The tagger's pacing while the local model answers (lib/narrtags.mjs LOCAL_BATCH_FILL_MS, LOCAL_PER_MIN, LOCAL_KICK_MS):
// page coins of a batched first read fill for at most 5 s (20 s for Claude), an engine paces at 30 requests a minute (6
// for Claude), and a new page coin or the fill's end wakes the pump through `later` instead of the next tick. On Claude
// (NARRATIVE_LOCAL off, or fallback while Claude answers) every timer is as before. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, BATCH_FILL_MS, LOCAL_BATCH_FILL_MS, LOCAL_PER_MIN, LOCAL_KICK_MS, PER_MIN, userText } from "../lib/narrtags.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const LOCAL = "gemma4:12b";
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const NO_LINE = { subject: "", happened: "", keys: [] };
const noneReply = (req, local) => ({ ...(local ? { model: LOCAL, local: true } : null), stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE })) }) }], usage: { input_tokens: 1000, output_tokens: 200 } });
function fake(local) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return noneReply(req, local); } } });
  f.calls = calls;
  return f;
}
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, tracked: true }); m.mints.set(mint, { name: `${mint} coin`, symbol: mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description: "says what it is about", twitter: null, website: null }); return mint; };
  return m;
}
const BATCH_ON = { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 };
const LOCAL_CFG = (mode) => ({ mode, url: "http://127.0.0.1:11434", model: LOCAL, numCtx: 16384, timeoutMs: 120000 });
/** A batched tagger; `mode` the local route ("off": Claude only); `timers` collects the `later` calls (run by hand). */
function tagger(mode) {
  const model = fakeModel(), clock = fakeClock(T0 * 1000), timers = [];
  for (const m of ["a", "b"]) model.add(m);
  const claude = fake(false), local = fake(true);
  const later = (ms, fn) => { const h = { ms, fn }; timers.push(h); return h; };
  const t = new NarrTags({ model, db: new Db(":memory:"), cfg: { on: true, model: "careful-model", inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, local: LOCAL_CFG(mode) }, clientFactory: claude, localFactory: local, now: clock.now, later, log: quiet });
  return { t, clock, timers, claude, local };
}

test("constants: the local timers are shorter than Claude's", () => {
  assert.ok(LOCAL_BATCH_FILL_MS < BATCH_FILL_MS && LOCAL_PER_MIN > PER_MIN && LOCAL_KICK_MS > 0);
});

test("local: a page coin goes after LOCAL_BATCH_FILL_MS, not BATCH_FILL_MS; its offer and the fill's end wake the pump", async () => {
  const { t, clock, timers, local } = tagger("on");
  t.offer("a", 30, { hot: true, group: null });
  assert.equal(timers.length, 1, "the offer wakes the pump");
  assert.equal(timers[0].ms, LOCAL_KICK_MS);
  await t.pump();
  assert.equal(local.calls.length, 0, "still filling");
  assert.equal(timers.length, 1, "one wake-up at a time");
  timers.shift(); t.kickTimer = null; // the first fired
  await t.pump();
  assert.equal(timers.length, 1, "the fill's end is set as the next wake-up");
  assert.ok(timers[0].ms <= LOCAL_BATCH_FILL_MS && timers[0].ms >= LOCAL_KICK_MS, `wake in ${timers[0].ms} ms`);
  clock.t += LOCAL_BATCH_FILL_MS;
  const h = timers.shift(); t.kickTimer = null; h.fn();
  await t.idle();
  assert.equal(local.calls.length, 1, "sent at the local fill's end, 15 s before Claude's");
  t.stop();
});

test("Claude (route off): the 20 s fill and the tick as before; no wake-up timer", async () => {
  const { t, clock, timers, claude } = tagger("off");
  t.offer("a", 30, { hot: true, group: null });
  clock.t += LOCAL_BATCH_FILL_MS + 1;
  await t.pump();
  assert.equal(claude.calls.length, 0, "Claude still fills for BATCH_FILL_MS");
  assert.equal(timers.length, 0, "no early wake-up on Claude");
  clock.t += BATCH_FILL_MS;
  await t.pump();
  assert.equal(claude.calls.length, 1);
  t.stop();
});

test("pacing: the first-read engine on the local model allows LOCAL_PER_MIN a minute; other engines and Claude their own; local sends never count against Claude's", () => {
  const clock = fakeClock(T0 * 1000);
  const mk = () => new TagEngine({ store: new MemoryTagStore(), model: DEFAULT_MODEL, clientFactory: async () => ({ messages: { create: async () => null } }), dailyUsd: 1, perMin: PER_MIN, now: clock.now, log: quiet });
  let isLocal = true;
  const first = mk(), careful = mk();
  first.localPace = true;
  for (const e of [first, careful]) e.client = { routesLocal: () => isLocal };
  first.sentLocal.push(clock.now()); careful.sentLocal.push(clock.now());
  assert.equal(first.rateWaitMs(), Math.ceil(60_000 / LOCAL_PER_MIN));
  assert.equal(careful.rateWaitMs(), Math.ceil(60_000 / PER_MIN), "careful reads keep their own pace");
  // 25 local sends in the last minute, then the local spell ends: Claude's window is empty, nothing stalls
  for (let i = 0; i < 25; i++) first.sentLocal.push(clock.now() - i * 2000);
  isLocal = false;
  assert.equal(first.rateWaitMs(), 0, "the local burst is not counted against Claude's per-minute limit");
});

test("wake-ups: an earlier one replaces a later one; none past the tick", async () => {
  const { t, clock, timers } = tagger("on");
  model: {
    t.offer("a", 30, { hot: true, group: null });
    assert.equal(timers.length, 1);
    const first = timers[0];
    clock.t += 100;
    t.offer("b", 30, { hot: true, group: null });
    assert.equal(timers.length, 1, "a later or equal wake-up is not added");
    assert.equal(t.kickTimer, first);
  }
  t.stop();
});
