// LOCAL_FAST (lib/config.mjs; local/qwen-usage-review-2026-12-18.md changes 1-3): while a request goes to the local
// model, post lines and story headers drop Claude's pacing, first reads fill 1 s and careful reads go sooner; a local
// network / 5xx failure pauses at most 60 s and ends when GET /props answers; after 2 minutes down no coin joins a
// story by name alone (GUEST_WHEN_DOWN). Claude-routed requests and LOCAL_FAST off keep every pace, pause and health
// field as before. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../lib/config.mjs";
import { LocalRoute, LOCAL_FAST_PAUSE_MAX_MS, LOCAL_FAST_YIELD_MAX_MS, LOCAL_GUESTS_DOWN_MS, LOCAL_PROBE_MS, pcts } from "../lib/local-model.mjs";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, PAUSE_MS, LOCAL_BATCH_FILL_MS, LOCAL_FAST_BATCH_FILL_MS, LOCAL_FAST_CAREFUL_WAIT_MS, CAREFUL_LEAD_S, OUT_BASE, OUT_PER_COIN_BATCH, userText } from "../lib/narrtags.mjs";
import { PostLines, PER_MIN as LINES_PER_MIN, LOCAL_FAST_FILL_MS } from "../lib/post-lines.mjs";
import { StoryHeaders, headerInput } from "../lib/story-headers.mjs";
import { StoryIds } from "../lib/story-ids.mjs";
import { groupStories } from "../lib/stories.mjs";
import { Db } from "../lib/db.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const quiet = { info() {}, warn() {} };
const LOCAL = "qwen4-35b-a3b";
const netErr = () => Object.assign(new Error("fetch failed"), { name: "NetworkError" });
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const NO_LINE = { subject: "", happened: "", keys: [] };
const noneReply = (req) => ({ model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE })), group: { same_story: [], line: NO_LINE } }) }], usage: { input_tokens: 1000, output_tokens: 200 } });
/** A local client factory: `answer(req, n)` answers or throws; keeps every request. */
function fake(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return answer(req, calls.length); } } });
  f.calls = calls;
  return f;
}
/** A fetch for the /props probe: `ok()` says whether it answers now; keeps the URLs asked. */
function fakeFetch(ok) {
  const urls = [];
  const f = async (url) => { urls.push(url); if (!ok()) throw netErr(); return { ok: true, status: 200 }; };
  f.urls = urls;
  return f;
}
const route = ({ fast = true, local = fake(noneReply), fetchFn = fakeFetch(() => true), clock = fakeClock(T0 * 1000), mode = "on" } = {}) =>
  ({ r: new LocalRoute({ mode, model: LOCAL, url: "http://127.0.0.1:8090", api: "openai", claudeFactory: null, localFactory: local, fast, fetchFn, now: clock.now, log: quiet }), clock, local, fetchFn });

test("settings: LOCAL_FAST off by default (narrTags.local unchanged); on needs NARRATIVES=on (the local model)", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-cfg-"));
  const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta"), NARRATIVES: "on" };
  const at = (env) => loadConfig({ ...base, ...env }, { here: dir });
  try {
    assert.equal("fast" in at({ NARRATIVE_LOCAL: "on" }).narrTags.local, false, "off: the object is the one without it");
    assert.equal(at({ NARRATIVE_LOCAL: "on", LOCAL_FAST: "on" }).narrTags.local.fast, true);
    assert.equal(at({ NARRATIVE_LOCAL: "fallback", LOCAL_FAST: "on" }).narrTags.local.fast, true);
    assert.throws(() => loadConfig({ DATA_DIR: base.DATA_DIR, META_DIR: base.META_DIR, LOCAL_FAST: "on" }, { here: dir }), /LOCAL_FAST=on needs NARRATIVES=on/);
    assert.throws(() => at({ NARRATIVE_LOCAL: "on", LOCAL_FAST: "yes" }), /LOCAL_FAST="yes" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("route off (fast false): no fast methods on the client, no probe, no health fields", async () => {
  const { r, fetchFn } = route({ fast: false, local: fake(() => { throw netErr(); }) });
  const c = await r.factory();
  assert.equal(c.localFast, undefined); assert.equal(c.fastPauseCap, undefined); assert.equal(c.upAfter, undefined);
  await assert.rejects(c.messages.create({ max_tokens: 10, messages: [{ role: "user", content: "x" }] }));
  assert.equal(r.guestsOff(), false);
  assert.equal(await r.probeNow(), false);
  assert.equal(fetchFn.urls.length, 0);
  const s = r.snapshot();
  assert.equal("downSinceMs" in s, false); assert.equal("fast" in s, false);
});

test("route fast: a network failure starts the down clock (cap 60 s for network / server_error only); /props answering ends it; guestsOff after 2 minutes", async () => {
  let up = false;
  const fetchFn = fakeFetch(() => up);
  const { r, clock } = route({ local: fake(() => { if (!up) throw netErr(); return { model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: "{}" }] }; }), fetchFn });
  const c = await r.factory();
  assert.equal(c.fastPauseCap("network"), LOCAL_FAST_PAUSE_MAX_MS);
  assert.equal(c.fastPauseCap("server_error"), LOCAL_FAST_PAUSE_MAX_MS);
  assert.equal(c.fastPauseCap("timeout"), null);
  assert.equal(c.fastPauseCap("rate_limited"), null);
  const t0 = clock.t;
  await assert.rejects(c.messages.create({ max_tokens: 10, messages: [{ role: "user", content: "x" }] }));
  assert.equal(r.snapshot().downSinceMs, t0);
  assert.equal(r.snapshot().fast.probing, true, "the probe runs");
  assert.equal(r.guestsOff(), false, "not yet 2 minutes");
  clock.t += LOCAL_GUESTS_DOWN_MS;
  assert.equal(r.guestsOff(), true);
  assert.equal(await r.probeNow(), false, "still down");
  assert.equal(fetchFn.urls[0], "http://127.0.0.1:8090/props");
  assert.equal(c.upAfter(t0), false);
  up = true; clock.t += LOCAL_PROBE_MS;
  assert.equal(await r.probeNow(), true);
  assert.equal(c.upAfter(t0), true);
  const s = r.snapshot();
  assert.equal(s.downSinceMs, null); assert.equal(s.fast.guestsOff, false); assert.equal(s.fast.probing, false);
  assert.deepEqual([s.fast.probes, s.fast.probeOk, s.fast.probeFailed], [2, 1, 1]);
  r.stop();
});

test("route fast: a 5xx counts as down too, a request answered clears it; the serial queue's waits are kept (p50 / p90)", async () => {
  let n = 0;
  const { r } = route({ local: fake(() => { n++; if (n === 1) throw Object.assign(new Error("x"), { status: 503 }); return { model: LOCAL, local: true, stop_reason: "end_turn", content: [] }; }) });
  const c = await r.factory();
  await assert.rejects(c.messages.create({ max_tokens: 10, messages: [{ role: "user", content: "x" }] }));
  assert.notEqual(r.snapshot().downSinceMs, null);
  await c.messages.create({ max_tokens: 10, messages: [{ role: "user", content: "x" }] });
  assert.equal(r.snapshot().downSinceMs, null);
  assert.deepEqual(r.snapshot().fast.queueWaitMs, { p50: 0, p90: 0, n: 2 });
  assert.deepEqual(pcts([5, 1, 3, 2, 4, 6, 7, 8, 9, 10]), { p50: 5, p90: 9, n: 10 });
  r.stop();
});

test("TagEngine: a local network failure pauses at most 60 s and ends when /props answers; on Claude (no fast route) the shared backoff stands", async () => {
  let up = false;
  const { r, clock } = route({ local: fake((req) => { if (!up) throw netErr(); return noneReply(req); }), fetchFn: fakeFetch(() => up) });
  const e = new TagEngine({ store: new MemoryTagStore(), model: DEFAULT_MODEL, clientFactory: r.factory, dailyUsd: 1, perMin: 600, price: { inUsdPerM: 0, outUsdPerM: 0 }, now: clock.now, log: quiet });
  const coin = (m) => ({ mint: m, name: m, symbol: m.toUpperCase(), description: "says what it is about", asks: 0 });
  // the backoff would double to 60, 120, 240 s: capped at 60 s
  for (let i = 0; i < 4; i++) {
    const res = await e.tag([coin(`a${i}`)]);
    assert.equal(res.why, "network");
    assert.ok(e.pausedMs() <= LOCAL_FAST_PAUSE_MAX_MS && e.pausedMs() > 0, `paused ${e.pausedMs()} ms`);
    clock.t += e.pausedMs();
  }
  await e.tag([coin("b")]);
  assert.ok(e.pausedMs() > 0);
  up = true; clock.t += 1000;
  await r.probeNow();
  assert.equal(e.pausedMs(), 0, "resumed at once");
  assert.equal((await e.tag([coin("c")])).ok, true);
  r.stop();
  // the same failure with LOCAL_FAST off: 30 s, then 60 s, 120 s (unchanged)
  const off = route({ fast: false, local: fake(() => { throw netErr(); }) });
  const e2 = new TagEngine({ store: new MemoryTagStore(), model: DEFAULT_MODEL, clientFactory: off.r.factory, dailyUsd: 1, perMin: 600, price: { inUsdPerM: 0, outUsdPerM: 0 }, now: off.clock.now, log: quiet });
  const waits = [];
  for (let i = 0; i < 3; i++) { await e2.tag([coin(`x${i}`)]); waits.push(e2.pausedMs()); off.clock.t += e2.pausedMs(); }
  assert.deepEqual(waits, [PAUSE_MS, PAUSE_MS * 2, PAUSE_MS * 4]);
});

const tagCfg = { on: true, model: DEFAULT_MODEL, dailyUsd: 1, keyFile: null };
const linesReply = (req) => { const posts = JSON.parse(userText(req.messages[0]).split("<posts>\n")[1].split("\n</posts>")[0]); return { model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ posts: posts.map((c) => ({ n: c.n, subject: "NVIDIA", happened: "Poster says NVIDIA will deploy over 200,000 GPUs in Israel by 2030", kind: "event", keys: [] })) }) }] }; };
const NV = "NVIDIA is launching a buildout in Israel, deploying more than 200,000 Blackwell GPUs through 2030";
const pid = (n) => String(1_900_000_000_000_000_000n + BigInt(n));
const offerOf = (text) => ({ handle: "someone", text, at: T0 - 3600, coinName: "Nvidia coin", coinSymbol: "NVDA", narrativeTitle: null });

test("post lines: with LOCAL_FAST on the local route there is no minute limit and the fill is 2 s; without it 2 a minute and 20 s", async () => {
  for (const fast of [true, false]) {
    const clock = fakeClock(T0 * 1000), local = fake(linesReply);
    const { r } = route({ fast, local, clock });
    const l = new PostLines({ db: new Db(":memory:"), cfg: tagCfg, on: true, now: clock.now, log: quiet, route: r, clientFactory: r.factory });
    for (let i = 1; i <= 3; i++) l.offer(pid(i), offerOf(`${NV} ${i}`));
    clock.t += LOCAL_FAST_FILL_MS; await l.pump();
    assert.equal(local.calls.length, fast ? 1 : 0, fast ? "the 2 s fill" : "Claude's 20 s fill");
    if (!fast) { clock.t += 20_000; await l.pump(); assert.equal(local.calls.length, 1); }
    for (let i = 4; i <= 6; i++) l.offer(pid(i), offerOf(`${NV} ${i}`));
    clock.t += 20_000; await l.pump();
    assert.equal(local.calls.length, fast ? 2 : 1, fast ? "no minute limit" : `the ${LINES_PER_MIN} a minute limit holds the next batch`);
    assert.equal(l.rateWaitMs() > 0, !fast);
    l.stop(); r.stop();
  }
});

test("post lines: a local network failure pauses at most 60 s and resumes when /props answers", async () => {
  let up = false;
  const clock = fakeClock(T0 * 1000), local = fake((req) => { if (!up) throw netErr(); return linesReply(req); });
  const { r } = route({ local, clock, fetchFn: fakeFetch(() => up) });
  const l = new PostLines({ db: new Db(":memory:"), cfg: tagCfg, on: true, now: clock.now, fillMs: 0, log: quiet, route: r, clientFactory: r.factory });
  l.offer(pid(1), offerOf(NV));
  await l.pump();
  assert.ok(l.pausedMs() > 0 && l.pausedMs() <= LOCAL_FAST_PAUSE_MAX_MS);
  up = true; clock.t += 1000; await r.probeNow();
  assert.equal(l.pausedMs(), 0);
  await l.pump();
  assert.equal(l.snapshot().local.answered, 1);
  l.stop(); r.stop();
});

test("story headers: with LOCAL_FAST on the local route there is no hourly limit; without it the hour's cap holds", async () => {
  for (const fast of [true, false]) {
    const db = new Db(":memory:"), clock = fakeClock(T0 * 1000), ids = new StoryIds({ db, now: clock.now });
    const { r } = route({ fast, clock, local: fake(() => ({ model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ name: "Dolly the sheep", claim: "Cloned in Scotland" }) }] })) });
    const h = new StoryHeaders({ db, ids, cfg: { ...tagCfg, model: "claude-sonnet-5-5", inUsdPerM: 3, outUsdPerM: 15 }, on: true, now: clock.now, perHour: 1, log: quiet, route: r, clientFactory: r.factory });
    h.sent.push(clock.t); // one request this hour already: the limit of 1 is reached
    assert.equal(h.rateWaitMs() === 0, fast);
    r.stop();
  }
});

function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, tracked: true }); m.mints.set(mint, { name: `${mint} coin`, symbol: mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description: "says what it is about", twitter: null, website: null }); return mint; };
  return m;
}
const BATCH_ON = { on: true, size: 16, carefulBuyers: 25, carefulAfterS: 1800 };
function tagger(fast, answer = noneReply) {
  const model = fakeModel(), clock = fakeClock(T0 * 1000), timers = [];
  for (const m of ["a", "b", "c", "d"]) model.add(m);
  const local = fake(answer);
  const later = (ms, fn) => { const h = { ms, fn }; timers.push(h); return h; };
  const t = new NarrTags({ model, db: new Db(":memory:"), cfg: { on: true, minBuyers: 10, batch: BATCH_ON, local: { mode: "on", api: "openai", url: "http://127.0.0.1:8090", model: LOCAL, numCtx: 16384, timeoutMs: 120000, ...(fast ? { fast: true, fetchFn: fakeFetch(() => true) } : null) } }, clientFactory: null, localFactory: local, now: clock.now, later, log: quiet });
  return { t, clock, local, timers };
}

test("first reads: with LOCAL_FAST page coins fill 1 s (5 s without); health localFast only with it", async () => {
  for (const fast of [true, false]) {
    const { t, clock, local } = tagger(fast);
    t.offer("a", 30, { hot: true, group: null });
    clock.t += LOCAL_FAST_BATCH_FILL_MS; await t.pump();
    assert.equal(local.calls.length, fast ? 1 : 0);
    clock.t += LOCAL_BATCH_FILL_MS; await t.pump();
    assert.equal(local.calls.length, 1);
    const s = t.snapshot();
    assert.equal("localFast" in s, fast);
    assert.equal("downSinceMs" in s.local, fast);
    if (fast) assert.deepEqual([s.localFast.on, s.localFast.now, s.localFast.guestsOff, s.localFast.dueWaiting, s.localFast.dueDropped], [true, true, false, 0, 1], "answered none: no filing to time, it leaves the due list");
    t.stop();
  }
});

test("first reads: offer -> filed is timed with LOCAL_FAST (dueToFiledMs)", async () => {
  const fresh = (req) => ({ model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "new", id: 0, title: "dolly the sheep", theme: "animals", retitle: "", line: NO_LINE })), group: { same_story: [], line: NO_LINE } }) }] });
  const { t, clock } = tagger(true, fresh);
  t.offer("a", 30, { hot: true, group: null });
  clock.t += 1500; await t.pump();
  const lf = t.snapshot().localFast;
  assert.deepEqual(lf.dueToFiledMs, { p50: 1500, p90: 1500, n: 1 });
  assert.equal(lf.dueWaiting, 0);
  t.stop();
});

test("careful reads: with LOCAL_FAST two leads go after 30 s (600 s without)", async () => {
  for (const fast of [true, false]) {
    const { t, clock, local } = tagger(fast);
    t.cards([{ key: "k", mints: ["a", "b"], lead: null }, { key: "k2", mints: ["c"], lead: null }]);
    for (const m of ["a", "b", "c"]) t.offer(m, 30, { hot: true });
    clock.t += 1000; await t.pump();
    const leads = () => t.cards([{ key: "k", mints: ["a", "b"], lead: "a", buyers: 20 }, { key: "k2", mints: ["c"], lead: "c", buyers: 20 }]);
    leads(); clock.t += CAREFUL_LEAD_S * 1000; leads();
    assert.equal(t.snapshot().careful.waiting, 2);
    // the careful request: no group schema (A has it), a batched read's allowance a coin
    const careful = () => local.calls.filter((r) => !r.output_config.format.schema.properties.group && r.max_tokens === OUT_BASE + OUT_PER_COIN_BATCH * sentCoins(r).length).length;
    clock.t += LOCAL_FAST_CAREFUL_WAIT_MS; await t.pump();
    assert.equal(careful(), fast ? 1 : 0);
    t.stop();
  }
});

test("GUEST_WHEN_DOWN: noGuests keeps an unread coin named by a story as its own row and counts it; without it the guest joins", () => {
  const NOW_MS = 1_770_000_000_000;
  const row = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint, image: `img-${mint}`, createdAt: 1000, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10,
    tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o });
  const JS = { id: 31, title: "jensen spy affair", theme: "tech" };
  const rows = [row("j1", { name: "Jensen Spy", symbol: "JSPY", buyers5m: 50 }), row("j2", { name: "Jensen Affair", symbol: "JAFF", buyers5m: 40 }), row("new", { name: "Jensen Spy Wife", symbol: "WIFE", buyers5m: 15 })];
  const tagOf = (r) => ({ j1: JS, j2: JS })[r.mint] ?? null;
  const on = groupStories({ rows, nowMs: NOW_MS, tagOf });
  assert.deepEqual(on.stats, { byName: 1, released: 0, noWhy: 0 }, "without the switch: as before");
  const down = groupStories({ rows, nowMs: NOW_MS, tagOf, noGuests: true });
  assert.deepEqual(down.stats, { byName: 0, released: 0, noWhy: 0, guestsSkipped: 1 });
  assert.deepEqual(down.cards.find((c) => c.key === "n:31").coins.map((c) => c.mint), ["j1", "j2"]);
  assert.ok(down.loose.some((r) => r.mint === "new"), "its own row: nothing hidden");
});

test("NarrTags.guestsOff: true only with LOCAL_FAST while the local model has gone 2 minutes without an OK answer", async () => {
  let up = false;
  const fail = (req) => { if (!up) throw netErr(); return noneReply(req); };
  const { t, clock } = tagger(true, fail);
  t.offer("a", 30, { hot: true, group: null });
  clock.t += 1000; await t.pump();
  assert.equal(t.guestsOff(), false);
  clock.t += LOCAL_GUESTS_DOWN_MS;
  assert.equal(t.guestsOff(), true);
  t.noteGuestsSkipped(3);
  const lf = t.snapshot().localFast;
  assert.deepEqual([lf.guestsOff, lf.guestBuilds, lf.guestsSkipped, lf.lastGuestsSkipped], [true, 1, 3, 3]);
  up = true; await t.localRoute.probeNow();
  assert.equal(t.guestsOff(), false);
  t.stop();
  const off = tagger(false, () => { throw netErr(); });
  off.t.offer("a", 30, { hot: true, group: null });
  off.clock.t += 10_000; await off.t.pump();
  off.clock.t += LOCAL_GUESTS_DOWN_MS;
  assert.equal(off.t.guestsOff(), false, "without LOCAL_FAST: never");
  off.t.noteGuestsSkipped(3);
  assert.equal("localFast" in off.t.snapshot(), false);
  off.t.stop();
});

// Review round (Dec 18): 5xx with a healthy server, a black-holed tunnel (timeout), coin reads first, Claude-routed with fast on.
const x = () => ({ max_tokens: 10, messages: [{ role: "user", content: "x" }] });
const okReply = { model: LOCAL, local: true, stop_reason: "end_turn", content: [] };
const timeoutErr = () => Object.assign(new Error("timed out"), { name: "TimeoutError" });

test("route fast: after a 5xx the /props probe answering does not end a pause (only a request's OK does); the down clock stays", async () => {
  let fail = true;
  const { r, clock } = route({ local: fake(() => { if (fail) throw Object.assign(new Error("x"), { status: 500 }); return okReply; }) });
  const c = await r.factory();
  const t0 = clock.t;
  await assert.rejects(c.messages.create(x()));
  clock.t += LOCAL_PROBE_MS;
  assert.equal(await r.probeNow(), true, "the server is reachable");
  assert.equal(c.upAfter(t0), false, "no early resume: the same request would fail again");
  assert.equal(r.snapshot().fast.probing, false, "the probe stops");
  assert.equal(r.snapshot().downSinceMs, t0, "its reads still fail");
  fail = false; clock.t += 1000;
  await c.messages.create(x());
  assert.equal(c.upAfter(t0), true); assert.equal(r.snapshot().downSinceMs, null);
  r.stop();
});

test("TagEngine fast: a repeating 5xx is retried at the 60 s cap, never every 15 s; an early resume after an outage keeps the backoff", async () => {
  const { r, clock } = route({ local: fake(() => { throw Object.assign(new Error("x"), { status: 500 }); }) });
  const e = new TagEngine({ store: new MemoryTagStore(), model: DEFAULT_MODEL, clientFactory: r.factory, dailyUsd: 1, perMin: 600, price: { inUsdPerM: 0, outUsdPerM: 0 }, now: clock.now, log: quiet });
  const coin = (m) => ({ mint: m, name: m, symbol: m.toUpperCase(), description: "says what it is about", asks: 0 });
  await e.tag([coin("a")]); assert.equal(e.pausedMs(), PAUSE_MS);
  clock.t += PAUSE_MS; await e.tag([coin("b")]); assert.equal(e.pausedMs(), LOCAL_FAST_PAUSE_MAX_MS);
  clock.t += LOCAL_PROBE_MS; await r.probeNow();
  assert.equal(e.pausedMs(), LOCAL_FAST_PAUSE_MAX_MS - LOCAL_PROBE_MS, "the probe's answer does not end it");
  r.stop();
  // network outage: resumed early by the probe, the next failure pauses 60 s (backoff kept), not 30 s again
  let up = false;
  const n = route({ local: fake((req) => { if (!up) throw netErr(); throw netErr(); }), fetchFn: fakeFetch(() => up) });
  const e2 = new TagEngine({ store: new MemoryTagStore(), model: DEFAULT_MODEL, clientFactory: n.r.factory, dailyUsd: 1, perMin: 600, price: { inUsdPerM: 0, outUsdPerM: 0 }, now: n.clock.now, log: quiet });
  await e2.tag([coin("a")]); n.clock.t += PAUSE_MS; await e2.tag([coin("b")]);
  up = true; n.clock.t += 1000; await n.r.probeNow();
  assert.equal(e2.pausedMs(), 0, "resumed at once");
  up = false; await e2.tag([coin("c")]);
  assert.equal(e2.pausedMs(), LOCAL_FAST_PAUSE_MAX_MS, "backoff kept, at the cap");
  n.r.stop();
});

test("route fast: a local timeout starts the probe; the probe failing too counts as down from the timeout (60 s cap, resume on its answer); the probe answering leaves today's backoff", async () => {
  let up = false;
  const fetchFn = fakeFetch(() => up);
  const { r, clock } = route({ local: fake(() => { throw timeoutErr(); }), fetchFn });
  const c = await r.factory();
  const t0 = clock.t;
  await assert.rejects(c.messages.create(x()));
  assert.equal(r.snapshot().fast.probing, true);
  assert.equal(r.snapshot().downSinceMs, null, "a timeout alone is not down");
  assert.equal(c.fastPauseCap("timeout"), null);
  clock.t += LOCAL_PROBE_MS;
  assert.equal(await r.probeNow(), false);
  assert.equal(r.snapshot().downSinceMs, t0, "down from the timeout");
  assert.equal(c.fastPauseCap("timeout"), LOCAL_FAST_PAUSE_MAX_MS);
  clock.t += LOCAL_GUESTS_DOWN_MS;
  assert.equal(r.guestsOff(), true);
  up = true; assert.equal(await r.probeNow(), true);
  assert.equal(c.upAfter(t0), true, "the tunnel is back: paused engines resume");
  assert.equal(r.snapshot().downSinceMs, null);
  r.stop();
  // only slow: the probe answers at once, nothing is down, no early resume
  const s = route({ local: fake(() => { throw timeoutErr(); }) });
  const c2 = await s.r.factory(), t1 = s.clock.t;
  await assert.rejects(c2.messages.create(x()));
  s.clock.t += 1000;
  assert.equal(await s.r.probeNow(), true);
  assert.equal(c2.upAfter(t1), false); assert.equal(s.r.snapshot().downSinceMs, null); assert.equal(s.r.snapshot().fast.probing, false);
  assert.equal(c2.fastPauseCap("timeout"), null);
  s.r.stop();
});

test("coin reads first: with LOCAL_FAST post lines and story headers wait while the local model is busy, at most 30 s; without it no such wait", async () => {
  for (const fast of [true, false]) {
    const clock = fakeClock(T0 * 1000), { r } = route({ fast, clock });
    const l = new PostLines({ db: new Db(":memory:"), cfg: tagCfg, on: true, now: clock.now, log: quiet, route: r, clientFactory: r.factory });
    const db = new Db(":memory:"), h = new StoryHeaders({ db, ids: new StoryIds({ db, now: clock.now }), cfg: { ...tagCfg, model: "claude-sonnet-5-5", inUsdPerM: 3, outUsdPerM: 15 }, on: true, now: clock.now, log: quiet, route: r, clientFactory: r.factory });
    assert.equal(l.rateWaitMs(), 0); assert.equal(h.rateWaitMs(), 0);
    r.inFlight = 1; // a coin read is with the local model
    assert.equal(l.rateWaitMs() > 0, fast); assert.equal(h.rateWaitMs() > 0, fast);
    if (fast) {
      clock.t += LOCAL_FAST_YIELD_MAX_MS;
      assert.equal(l.rateWaitMs(), 0, "never starved"); assert.equal(h.rateWaitMs(), 0);
    }
    r.inFlight = 0;
    assert.equal(l.rateWaitMs(), 0);
    l.stop(); r.stop();
  }
});

