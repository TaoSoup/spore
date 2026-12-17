// The speed review's first two pieces (Dec 17 2026): POST_PUSH (lib/post-push.mjs, the listener list of lib/xposts.mjs
// and lib/site-meta.mjs, the New list's extra nudges), POST_RETRY (lib/xposts.mjs stepped retries, the breaker's
// release, the New list waiting for a retry) and the health counters that are always on (lib/header-lag.mjs, refusals,
// answer times, trips by cause). A fake fetch, a fake clock, sqlite in memory; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XPosts, RETRY_MS, RETRY_STEPS_MS, BREAK_AFTER, XPOST_PAUSE_MS, NEW_WAITING, REFUSAL_CAUSES, TRIP_CAUSES, pcts } from "../lib/xposts.mjs";
import { PostPush, PUSH_MINTS_MAX, PUSH_FRESH_WAIT_MS } from "../lib/post-push.mjs";
import { HeaderLag, LAG_STAGES } from "../lib/header-lag.mjs";
import { NewCoins, realHeader, POST_ASK_MS, WATCH_MS } from "../lib/new-coins.mjs";
import { SiteMeta } from "../lib/site-meta.mjs";
import { CURVE_TOKENS } from "../lib/holder-book.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { loadConfig } from "../lib/config.mjs";
import { postUrl } from "../lib/narrative.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const NOW_S = T0 + 63_400_000;
const idAt = (agoS = 3600, n = 0) => String(((BigInt((NOW_S - agoS) * 1000) - 1288834974657n) << 22n) + BigInt(n));
const idOf = (url) => new URL(url).searchParams.get("url").split("/").pop();
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const embed = (id, handle = "tradfi") => ({
  url: `https://twitter.com/${handle}/status/${id}`, author_name: "Someone", author_url: `https://twitter.com/${handle}`,
  html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Hello world</p>&mdash; Someone (@${handle}) <a href="https://twitter.com/${handle}/status/${id}">November 17, 2026</a></blockquote>\n`,
  type: "rich", provider_name: "Twitter", version: "1.0",
});
/** XPosts on a fake clock whose fetch answers `answer(id)` (a status number gives that status, else a post). */
function make({ retry = "off", answer = () => 200, opts = {} } = {}) {
  const clock = fakeClock(NOW_S * 1000), calls = [];
  const fetch = async (url) => { const id = idOf(url); calls.push(id); const a = answer(id, calls.length); return a === 200 ? json(embed(id)) : json({}, a); };
  const x = new XPosts({ perMin: 600, fetch, now: clock.now, sleep: clock.sleep, log: quiet, timeoutMs: 20, retry, ...opts });
  return { x, clock, calls };
}
const fail = async (x, id) => { assert.equal(x.want(id), "ok"); await x.idle(); };

test("listeners: every stored answer is told to onStored, then each addStored listener in order; a throwing one does not stop the rest; a remover takes it off; a failed read tells nobody", async () => {
  let bad = false;
  const { x } = make({ answer: () => (bad ? 503 : 200) }), told = [];
  x.onStored = (id) => told.push(["old", id]);
  x.addStored(() => { throw new Error("boom"); });
  const off = x.addStored((id) => told.push(["a", id]));
  x.addStored((id) => told.push(["b", id]));
  const A = idAt(3600, 1), B = idAt(3600, 2), C = idAt(3600, 3);
  await fail(x, A);
  assert.deepEqual(told, [["old", A], ["a", A], ["b", A]]);
  off(); off();
  await fail(x, B);
  assert.deepEqual(told.slice(3), [["old", B], ["b", B]]);
  bad = true; await fail(x, C);
  assert.equal(told.length, 5, "nothing stored, nobody told");
  assert.equal(typeof x.addStored(null), "function");
  x.stop();
});

test("site reads tell their listeners (url, state) after the read is stored", async () => {
  const s = new SiteMeta({ daily: 10, log: quiet, read: async () => ({ state: "ok", text: "A fox that counts cards in Reno every single night", title: "Fox" }), guard: { check: async () => true } });
  const got = [];
  s.addStored(() => { throw new Error("x"); });
  s.addStored((url, state) => got.push([url, state, s.look(url)?.state]));
  assert.equal(s.want("https://fox.example.org/", "fox.example.org"), "ok");
  await s.idle();
  assert.deepEqual(got, [["https://fox.example.org/", "ok", "ok"]]);
  s.stop();
});

test("POST_PUSH: off sends and counts nothing; shadow counts the would-be events and sends nothing; on sends `post` with the id's digits and the waiting mints only", () => {
  const sent = [], hub = { clients: new Set([1, 2]), emit: (e, d) => sent.push([e, d]) };
  const mint = (i) => new PublicKey(Buffer.alloc(32, i)).toBase58();
  const many = Array.from({ length: 14 }, (_, i) => mint(i + 1));
  const mintsOf = (id) => (id === "1990000000000000001" ? [mint(1), "not a mint", mint(2)] : id === "1990000000000000002" ? many : null);
  const off = new PostPush({ mode: "off", hub, mintsOf }), sh = new PostPush({ mode: "shadow", hub, mintsOf }), on = new PostPush({ mode: "on", hub, mintsOf });
  for (const p of [off, sh, on]) { p.stored("1990000000000000001"); p.stored("1990000000000000003"); p.stored("<script>"); p.stored("0123"); }
  assert.deepEqual(off.snapshot(), { mode: "off", would: 0, sent: 0, withMints: 0, waitingCoins: 0, clients: 0, errors: 0, waited: 0, waitTimeouts: 0, waitMaxMs: 0 });
  assert.deepEqual(sh.snapshot(), { mode: "shadow", would: 2, sent: 0, withMints: 1, waitingCoins: 2, clients: 4, errors: 0, waited: 0, waitTimeouts: 0, waitMaxMs: 0 });
  assert.deepEqual(sent.slice(0, 2), [["post", { id: "1990000000000000001", mints: [mint(1), mint(2)] }], ["post", { id: "1990000000000000003" }]], "on only, no text");
  assert.equal(sent.length, 2);
  on.stored("1990000000000000002"); assert.equal(sent[2][1].mints.length, PUSH_MINTS_MAX);
  assert.equal(new PostPush({ mode: "loud" }).mode, "off");
  const broken = new PostPush({ mode: "on", hub: { emit() { throw new Error("gone"); } }, mintsOf: () => { throw new Error("x"); }, log: quiet });
  broken.stored("1990000000000000001"); assert.deepEqual([broken.stats.would, broken.stats.sent, broken.stats.errors], [1, 0, 1]);
});

test("POST_PUSH on: a post a stories body shows is announced once its rebuild is installed (at most PUSH_FRESH_WAIT_MS later); shadow builds nothing; a post no body shows goes at once", async () => {
  const sent = [], hub = { clients: new Set(), emit: (e, d) => sent.push([e, d.id]) }, timers = [];
  let t = 0, release = null;
  const asked = [];
  const freshen = (id) => { asked.push(id); return id === "1990000000000000001" ? new Promise((r) => { release = r; }) : id === "1990000000000000002" ? new Promise(() => {}) : null; };
  const on = new PostPush({ mode: "on", hub, freshen, now: () => t, later: (ms, fn) => timers.push([ms, fn]) });
  on.stored("1990000000000000003");
  assert.deepEqual(sent, [["post", "1990000000000000003"]], "no body shows it: at once");
  on.stored("1990000000000000001");
  assert.equal(sent.length, 1, "waits for the rebuild");
  t = 300; release(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent[1], ["post", "1990000000000000001"]);
  timers.shift()[1](); assert.equal(sent.length, 2, "the bound after the rebuild sends nothing twice");
  on.stored("1990000000000000002");
  const [ms, fn] = timers.shift(); assert.equal(ms, PUSH_FRESH_WAIT_MS);
  t = 300 + PUSH_FRESH_WAIT_MS; fn();
  assert.deepEqual(sent[2], ["post", "1990000000000000002"], "sent anyway at the bound");
  assert.deepEqual([on.stats.sent, on.stats.waited, on.stats.waitTimeouts, on.stats.waitMaxMs], [3, 2, 1, PUSH_FRESH_WAIT_MS]);
  const sh = new PostPush({ mode: "shadow", hub, freshen });
  asked.length = 0; sh.stored("1990000000000000001");
  assert.deepEqual([asked, sent.length], [[], 3], "shadow: no rebuild, nothing sent");
});

test("POST_RETRY on: a 5xx waits 30 s, then 2 min, then 10 min (the last step repeats); a stored post starts the steps over; other failures keep the flat 10 min", async () => {
  let status = 503;
  const { x, clock } = make({ retry: "on", answer: () => status }), A = idAt(3600, 1);
  const waitOf = async () => { await fail(x, A); const at = x.retryAt(A) - clock.now(); assert.equal(x.canQueue(A), "retry"); clock.t += at - 1; assert.equal(x.canQueue(A), "retry"); clock.t += 1; assert.equal(x.canQueue(A), "ok"); return at; };
  const waits = [];
  for (let i = 0; i < 4; i++) { waits.push(await waitOf()); clock.t += 1000; x.prune(); }
  // a post read in between ends the run (the breaker would trip on the 5th failure in a row)
  assert.deepEqual(waits, [RETRY_STEPS_MS[0], RETRY_STEPS_MS[1], RETRY_STEPS_MS[2], RETRY_STEPS_MS[2]]);
  status = 200; await fail(x, A); assert.equal(x.steps.has(A), false);
  status = 503; clock.t += 15 * 86_400_000; assert.equal(await waitOf(), RETRY_STEPS_MS[0], "the steps start over after a stored answer");
  status = 400; const B = idAt(3600, 2); await fail(x, B); assert.equal(x.retryAt(B) - clock.now(), RETRY_MS, "a 4xx keeps the flat wait");
  const snap = x.snapshot();
  assert.deepEqual([snap.retry.mode, snap.retry.steps, snap.retry.retried, snap.retry.okAfter], ["on", [30, 120, 600], 4, 1]);
  x.stop();
});

test("POST_RETRY off and shadow: the flat 10 min; shadow notes when the steps would have let an ask in and what a later stored post would have saved", async () => {
  for (const mode of ["off", "shadow"]) {
    let status = 503;
    const { x, clock } = make({ retry: mode, answer: () => status }), A = idAt(3600, 1);
    await fail(x, A);
    assert.equal(x.retryAt(A) - clock.now(), RETRY_MS);
    clock.t += RETRY_STEPS_MS[0] + 5_000;
    assert.equal(x.want(A, { low: "new" }), "retry", "refused as before");
    clock.t += 60_000; x.want(A, { low: "new" });
    clock.t = x.failed.get(A) + RETRY_MS; status = 200;
    assert.equal(x.want(A, { low: "new" }), "ok"); await x.idle();
    const r = x.snapshot().retry;
    if (mode === "off") assert.deepEqual([r.wouldAsk, r.okAfter, r.savedS, x.steps.size], [0, 0, null, 0]);
    else {
      assert.deepEqual([r.wouldAsk, r.okAfter, r.savedS.n], [1, 1, 1]);
      assert.equal(r.savedS.max, (RETRY_MS - RETRY_STEPS_MS[0] - 5_000) / 1000, "from the first refused ask the steps would have let in to the stored post");
      assert.equal(r.savedMinTotal, Math.round(((RETRY_MS - RETRY_STEPS_MS[0] - 5_000) / 60_000) * 100) / 100);
    }
    x.stop();
  }
});

test("the breaker: a run of 5xx and network failures releases its ids for one try when the pause ends (on), is counted (shadow); a 429 run releases nothing; trips are counted by cause", async () => {
  for (const mode of ["on", "shadow"]) {
    const { x, clock } = make({ retry: mode, answer: () => 503 }), A = idAt(3600, 1), others = [2, 3, 4, 5].map((n) => idAt(3600, n));
    // A fails three times in a row (its step is 10 min now), then four others: the 5th failure in a row trips
    await fail(x, A); clock.t += RETRY_MS; await fail(x, A); clock.t += RETRY_MS; await fail(x, A);
    for (const id of others.slice(0, 2)) await fail(x, id);
    assert.equal(x.snapshot().tripped, 1);
    assert.equal(x.snapshot().trips.http5xx, 1);
    assert.equal(x.canQueue(A), "busy", "paused");
    clock.t = x.pausedUntil;
    if (mode === "on") {
      assert.deepEqual([x.canQueue(A), x.snapshot().retry.released], ["ok", 3], "released at the pause's end although its step is 10 min");
      await fail(x, A); clock.t += RETRY_STEPS_MS[0]; assert.equal(x.canQueue(A), "retry", "one try: a failed release goes back to the steps");
    } else assert.deepEqual([x.canQueue(A), x.snapshot().retry.wouldRelease, x.snapshot().retry.released], ["retry", 3, 0]);
    x.stop();
  }
  const rl = make({ retry: "on", answer: (id) => (id.endsWith("9") ? 503 : 429) });
  const ids = [idAt(3600, 9), ...[11, 12, 13, 14].map((n) => idAt(3600, n))];
  for (const id of ids) { rl.clock.t = Math.max(rl.clock.t, rl.x.pausedUntil); await fail(rl.x, id); }
  assert.deepEqual([rl.x.snapshot().trips.rateLimited, rl.x.snapshot().retry.released], [1, 0]);
  assert.deepEqual(Object.keys(rl.x.snapshot().trips), TRIP_CAUSES);
  rl.x.stop();
});

test("refusals are counted once per post id and cause; answer times p50/p95/max over the last requests", async () => {
  const { x, clock } = make({ answer: () => 503 }), A = idAt(3600, 1), B = idAt(3600, 2);
  await fail(x, A);
  x.want(A); x.want(A); x.want(A, { low: "new" });
  assert.equal(x.snapshot().refusals.retry, 1);
  x.pausedUntil = clock.now() + 60_000;
  x.want(A); x.want(B); x.want(B);
  assert.deepEqual(x.snapshot().refusals, { paused: 2, lineFull: 0, newCap: 0, retry: 1, budget: 0 });
  x.pausedUntil = 0;
  // the New list's own share of the line
  const held = new XPosts({ perMin: 1, fetch: () => new Promise(() => {}), now: clock.now, sleep: () => new Promise(() => {}), log: quiet });
  for (let n = 0; n <= NEW_WAITING + 1; n++) held.want(idAt(3600, 100 + n), { low: "new" });
  held.want(idAt(3600, 100 + NEW_WAITING + 1), { low: "new" });
  assert.equal(held.snapshot().refusals.newCap, 1, "once for the one id refused twice");
  assert.deepEqual(Object.keys(held.snapshot().refusals), REFUSAL_CAUSES);
  held.stop();
  assert.deepEqual(Object.keys(x.snapshot().answerMs), ["n", "p50", "p95", "max"]);
  assert.equal(x.snapshot().answerMs.n, 1);
  assert.deepEqual(pcts([5, 1, 4, 2, 3], { keys: ["p50", "p90", "max"] }), { n: 5, p50: 3, p90: 5, max: 5 });
  assert.deepEqual([pcts([]), pcts([1500, 2500], { scale: 1000, keys: ["p50"] })], [null, { n: 2, p50: 1.5 }]);
  x.stop();
});

test("header lag: the first time of each stage, seconds after the launch, p50/p90/max over the last coins kept; the nudge after the header only; memory bounded", () => {
  const lag = new HeaderLag({ keep: 3 }), L = 1_000_000; // launch, unix s
  assert.equal(lag.mark("a", L, "details", (L + 2) * 1000), true);
  assert.equal(lag.mark("a", L, "details", (L + 9) * 1000), false, "the first time only");
  lag.mark("a", L, "asked", (L + 3) * 1000); lag.mark("a", L, "stored", (L + 4) * 1000);
  lag.nudged((L + 5) * 1000); assert.equal(lag.coins.get("a").nudged, undefined, "no header yet: no nudge");
  lag.mark("a", L, "header", (L + 6) * 1000); lag.mark("b", L, "header", (L - 5) * 1000);
  lag.nudged((L + 8) * 1000);
  const s = lag.snapshot();
  assert.deepEqual(Object.keys(s), ["coins", "since", "before", ...LAG_STAGES, "storedToHeader", "readyToHeader", "headerToNudge"]);
  assert.deepEqual([s.coins, s.details, s.header, s.storedToHeader, s.headerToNudge], [2, { n: 1, p50: 2, p90: 2, max: 2 }, { n: 2, p50: 0, p90: 6, max: 6 }, { n: 1, p50: 2, p90: 2, max: 2 }, { n: 2, p50: 2, p90: 8, max: 8 }]);
  assert.equal(lag.mark("c", 0, "header", 1), false, "no launch time: not kept");
  assert.equal(lag.mark("a", L, "launch", 1), false, "no such stage");
  for (const m of ["c", "d", "e"]) lag.mark(m, L, "header", (L + 1) * 1000);
  assert.deepEqual([[...lag.coins.keys()], lag.waitNudge.size], [["c", "d", "e"], 3]);
});

test("header lag: a coin dropped past the cap is not recorded again by later marks (its first times stay first); the gone set is bounded", () => {
  const lag = new HeaderLag({ keep: 500, goneKeep: 200 }), L = 1_000_000;
  for (let i = 0; i < 600; i++) lag.mark(`m${i}`, L, "asked", (L + 1) * 1000);
  assert.equal(lag.coins.size, 500);
  assert.equal(lag.has("m1", "asked"), false, "m1 was dropped");
  assert.equal(lag.mark("m1", L, "header", (L + 900) * 1000), false, "a dropped coin still listed is not recreated with a late header");
  assert.equal(lag.mark("m1", L, "asked", (L + 900) * 1000), false);
  assert.equal(lag.coins.has("m1"), false);
  assert.equal(lag.snapshot().header, null, "no late header counted");
  assert.equal(lag.gone.size, 100);
  for (let i = 600; i < 900; i++) lag.mark(`m${i}`, L, "asked", (L + 1) * 1000);
  assert.equal(lag.gone.size, 200, "bounded");
  assert.equal(lag.coins.size, 500);
});

const NOW = 1_790_000_000;
const mintN = (i) => { const b = Buffer.alloc(32, 6); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
/** A small index with one New launch linking post `ID`, and a NewCoins with fake posts. */
function world({ push = "off", retryMode = "off", answer = "ok" } = {}) {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100); model.wakeups.attach({ hub: { emit() {} } });
  const ID = "1990000000000000001", asks = [], stored = new Map(), timers = [];
  const posts = { retryMode, retryAt: () => clock.now() + 30_000, want: (id) => { asks.push([id, clock.now()]); return stored.has(id) ? "cached" : typeof answer === "function" ? answer() : answer; }, peek: (id) => stored.get(id) ?? null, look: (id) => stored.get(id) ?? null, state: (id) => stored.get(id)?.state ?? "wait" };
  model.wakeups.narrative = { posts };
  const sent = [], nc = new NewCoins({ model, hub: { emit: (e) => sent.push(e) }, posts, push, lagSince: 0, now: clock.now, log: quiet, later: (ms, fn) => { timers.push(fn); return timers.length; } });
  model.newCoins = nc;
  const coin = (mint, name, { age = 20, usd = 5000, twitter = postUrl(ID), meta = true } = {}) => {
    model.upsertCoin({ mint, curve: `C_${mint.slice(-8)}`, depth: 0, quoteMint: null, ...base, virtualTokenReserves: String(CURVE_TOKENS), virtualQuoteReserves: String(Math.round(((usd / 1e9) * 1073e6 / 100) * 1e9)), tokenTotalSupply: "1000000000000000", createdAt: NOW - age, launcher: "u", creator: "u", tracked: true });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name, symbol: name.slice(0, 6).toUpperCase(), uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    if (meta) model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: null, description: null, twitter, telegram: null, website: null, fetchedAt: NOW - age + 2, ok: true });
    return mint;
  };
  const fire = async () => { clock.t += 3000; for (const f of timers.splice(0)) f(); await new Promise((r) => setTimeout(r, 60)); };
  return { clock, db, model, nc, posts, asks, stored, timers, sent, coin, fire, ID, close: () => { nc.stop(); model.wakeups.stop(); db.close(); } };
}

test("POST_PUSH: a site read stored while the sliced build ran (after its pending check, before the waits were swapped) still nudges the list", async () => {
  for (const push of ["on", "shadow", "off"]) {
    const w = world({ push }), A = w.coin(mintN(7), "Site Goat", { twitter: null, meta: false });
    w.model.setMeta(`https://ipfs.io/ipfs/${A}`, { image: null, description: null, twitter: null, telegram: null, website: "https://goat.example.org/", fetchedAt: NOW - 18, ok: true });
    let read = false; // the read lands during the build: pending once, then stored
    w.nc.sites = { pending: () => { if (read) return false; read = true; return true; }, look: () => (read ? { state: "ok" } : null) };
    w.nc.record({ mint: A, priceUsd: 5e-6 });
    await w.nc.serve({ stale: true }); await w.nc.job;
    assert.equal(read, push !== "off", `${push}: the build checked the site (off waits for none)`);
    assert.equal(w.nc.snapshot().push.would.site, push === "off" ? 0 : 1, `${push}: counted after the swap`);
    assert.equal(w.nc.waitSites.size, 0, `${push}: nothing left waiting`);
    w.close();
  }
});

test("POST_RETRY on: the New list waits for a refused post's retry time instead of asking every 6 s (shadow and off ask as before)", () => {
  for (const [retryMode, expect] of [["on", [1, 1, 2]], ["shadow", [1, 2, 3]], ["off", [1, 2, 3]]]) {
    const w = world({ retryMode, answer: "retry" }), A = w.coin(mintN(1), "Retry Dog");
    w.nc.record({ mint: A, priceUsd: 5e-6 });
    const n = [w.asks.length];
    w.clock.t += POST_ASK_MS; w.nc.record({ mint: A, priceUsd: 5e-6 }); n.push(w.asks.length);
    w.clock.t += 30_000 - POST_ASK_MS; w.nc.record({ mint: A, priceUsd: 5e-6 }); n.push(w.asks.length);
    assert.deepEqual(n, expect, retryMode);
    assert.equal(w.nc.stats.postRetryWaits, retryMode === "on" ? 2 : 0);
    w.close();
  }
});

test("POST_PUSH in New: a post asked between builds, hurried details and a listed coin's site text build the list (on) or are counted (shadow), at the nudge gap, only while read; off as before; header lag stages recorded", async () => {
  for (const push of ["off", "shadow", "on"]) {
    const w = world({ push });
    const A = w.coin(mintN(1), "First Coin", { age: 60 });
    await w.nc.serve({ stale: true }); await w.nc.job; // read, listed; A's post waits
    assert.deepEqual(w.nc.mintsOfPost(w.ID), [A]);
    // nobody reads for a while: a new launch linking another post gets to $4k and is asked for (no build); then a
    // reader comes back (served the last body) and the post lands before the next build
    w.clock.t += WATCH_MS + 1;
    const B = w.coin(mintN(2), "Second Coin", { age: 10, twitter: postUrl("1990000000000000002") });
    w.nc.record({ mint: B, priceUsd: 5e-6 });
    assert.deepEqual([w.asks.at(-1)[0], w.timers.length], ["1990000000000000002", 0]);
    w.nc.askedAt = w.clock.now();
    w.stored.set("1990000000000000002", { state: "ok", handle: "zoo", text: "A heron stood on one leg in the rain all day", fetchedAt: NOW });
    w.nc.postCame("1990000000000000002");
    assert.equal(w.timers.length, push === "on" ? 1 : 0, `${push}: post between builds`);
    assert.equal(w.nc.snapshot().push.would.postBetween, push === "off" ? 0 : 1);
    await w.fire();
    // details read in a hurry for a coin that was not listed
    w.clock.t += WATCH_MS + 1;
    const C = w.coin(mintN(3), "Third Coin", { age: 5, meta: false });
    w.nc.record({ mint: C, priceUsd: 5e-6 });
    assert.equal(w.timers.length, 0);
    w.nc.askedAt = w.clock.now();
    w.model.setMeta(`https://ipfs.io/ipfs/${C}`, { image: null, description: "A goat that climbs dams in Italy", twitter: null, telegram: null, website: null, fetchedAt: NOW, ok: true });
    assert.equal(w.timers.length, push === "on" ? 1 : 0, `${push}: details`);
    assert.equal(w.nc.snapshot().push.would.details, push === "off" ? 0 : 1);
    await w.fire();
    // a site text for a coin the last build waited on
    w.nc.waitSites.set("https://goat.example.org/", new Set([C]));
    w.nc.siteCame("https://other.example.org/", "ok"); w.nc.siteCame("https://goat.example.org/", "ok"); w.nc.siteCame("https://goat.example.org/", "ok");
    assert.equal(w.timers.length, push === "on" ? 1 : 0, `${push}: site`);
    assert.equal(w.nc.snapshot().push.would.site, push === "off" ? 0 : 1);
    // nobody reads: nothing counted, nothing built
    await w.fire(); w.clock.t += WATCH_MS + 1;
    w.stored.delete("1990000000000000004"); const D = w.coin(mintN(4), "Fourth Coin", { age: 5, twitter: postUrl("1990000000000000004") });
    w.nc.record({ mint: D, priceUsd: 5e-6 }); w.nc.postCame("1990000000000000004");
    assert.deepEqual([w.timers.length, w.nc.snapshot().push.would.postBetween], [0, push === "off" ? 0 : 1]);
    w.clock.t += 6000; await w.nc.serve(); await w.nc.job;
    const lag = w.nc.snapshot().headerLag;
    assert.ok(lag.coins >= 2 && lag.asked.n >= 2 && lag.stored.n >= 1 && lag.header.n >= 1, JSON.stringify(lag));
    if (push === "on") assert.ok(lag.nudged?.n >= 1 && lag.headerToNudge.n >= 1);
    assert.equal(w.nc.snapshot().push.mode, push);
    w.close();
  }
});

test("realHeader: a card line or a coin's model line or quote; never the honest words or a name-only line", () => {
  assert.equal(realHeader({ line: { happened: "A heron stood" }, coins: [] }), true);
  assert.equal(realHeader({ line: null, coins: [{ storyLine: { by: "model", source: "post", happened: "x" } }] }), true);
  assert.equal(realHeader({ line: null, coins: [{ storyLine: { by: "server", quote: true, source: "description", happened: "x" } }] }), true);
  assert.equal(realHeader({ line: null, coins: [{ storyLine: { by: "model", source: "name", happened: "x" } }, { has: { k: 2, text: "No story told yet" } }] }), false);
  assert.equal(realHeader({ line: { happened: "No story told" }, coins: [] }), false);
  assert.equal(realHeader(null), false);
});

test("config: POST_PUSH and POST_RETRY are off, shadow (the default) or on; anything else fails the boot", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-speed-cfg-"));
  try {
    const c = (env) => loadConfig({ DATA_DIR: join(dir, "d"), ...env }, { here: dir });
    assert.deepEqual([c({}).postPush, c({}).postRetry], [{ mode: "shadow" }, { mode: "shadow" }]);
    assert.deepEqual([c({ POST_PUSH: "on" }).postPush.mode, c({ POST_RETRY: "off" }).postRetry.mode, c({ POST_RETRY: "on" }).postRetry.mode], ["on", "off", "on"]);
    assert.throws(() => c({ POST_PUSH: "yes" }), /POST_PUSH="yes" must be one of off, shadow, on/);
    assert.throws(() => c({ POST_RETRY: "1" }), /POST_RETRY="1" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(new XPosts({ retry: "loud", log: quiet }).retryMode, "off");
  assert.ok(BREAK_AFTER === 5 && XPOST_PAUSE_MS === 60_000);
});

test("header lag: only coins launched after `since`; ready and readyToHeader", async () => {
  const { HeaderLag } = await import("../lib/header-lag.mjs");
  const since = 1_800_000_000_000;
  const lag = new HeaderLag({ since });
  assert.equal(lag.mark("old", since / 1000 - 60, "header", since + 1000), false);
  assert.equal(lag.snapshot().coins, 0);
  assert.equal(lag.snapshot().before, 1);
  const l = since / 1000 + 10;
  assert.equal(lag.mark("new", l, "ready", l * 1000 + 5000), true);
  assert.equal(lag.mark("new", l, "header", l * 1000 + 65000), true);
  const s = lag.snapshot();
  assert.equal(s.coins, 1);
  assert.equal(s.ready.p50, 5);
  assert.equal(s.readyToHeader.p50, 60);
});
