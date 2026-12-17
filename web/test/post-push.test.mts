// The server's `post` event on the page (web/src/lib/post-push.ts): its body checked, which lists it concerns, and the
// throttle that keeps a burst of posts to one read per 500 ms.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Narrative } from "../src/lib/api.ts";
const P = await import("../src/lib/post-push.ts");

const MINT = "7xQaBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB3fAb", OTHER = "9xQaBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB3fAb";

test("parsePostEvent: a post id's digits only; mints that are no mint are dropped", () => {
  assert.deepEqual(P.parsePostEvent({ id: "1990000000000000001" }), { id: "1990000000000000001" });
  assert.deepEqual(P.parsePostEvent({ id: "1990000000000000001", mints: [MINT, "<b>", 5] }), { id: "1990000000000000001", mints: [MINT] });
  for (const x of [null, "1990", { id: 1990 }, { id: "0199" }, { id: "1".repeat(20) }, { id: "19x" }]) assert.equal(P.parsePostEvent(x), null, JSON.stringify(x));
});

test("narrativeWants: a post on the coin's timeline, or an event naming the coin", () => {
  const ev = (id: string, o: Partial<{ state: string }> = {}) => ({ id, url: "", at: 1, lastAt: 1, postAt: 1, coins: 2, usd24: 0, state: "wait", handle: null, text: null, top: [], ...o });
  const n = { mint: MINT, asOf: 1, members: 2, linked: 2, events: [ev("11")], earlier: 0, own: { ...ev("22"), siblings: null, parent: null }, under: null, pending: true } as unknown as Narrative;
  assert.deepEqual(["11", "22", "33"].map((id) => P.narrativeWants(n, MINT, { id })), [true, true, false]);
  assert.equal(P.narrativeWants(null, MINT, { id: "33", mints: [MINT] }), true);
  assert.equal(P.narrativeWants(null, MINT, { id: "33", mints: [OTHER] }), false);
  assert.equal(P.narrativeWants(n, null, { id: "33" }), false);
});

test("trendingWants: a card's post or quoted post, a coin it shows, or any post while a row waits for an unread one", () => {
  const row = (mint: string, has: { k: number; text: string } | null = null) => ({ mint, has });
  const v = { cards: [{ post: { id: "11" }, quoted: { id: "12" }, coins: [row(MINT)] }], loose: [row(OTHER, { k: 2, text: "links an X post that cannot be read" })] };
  assert.deepEqual(["11", "12", "13"].map((id) => P.trendingWants(v, { id })), [true, true, false]);
  assert.equal(P.trendingWants(v, { id: "13", mints: [OTHER] }), true);
  assert.equal(P.trendingWants({ ...v, loose: [row(OTHER, { k: 1, text: "links an X post · reading it" })] }, { id: "13" }), true, "a row reading its post: any post");
  assert.equal(P.trendingWants({ ...v, loose: [row(OTHER, { k: 2, text: "links an X post · not read yet" })] }, { id: "13" }), true);
  assert.equal(P.trendingWants(null, { id: "11" }), false);
});

test("throttled: the first call runs at once, calls within 500 ms become one call at its end, cancel drops a call put off", () => {
  let t = 1_000;
  const timers: { f: () => void; at: number }[] = [], runs: number[] = [];
  const clock = { now: () => t, later: (f: () => void, ms: number) => { const x = { f, at: t + ms }; timers.push(x); return x; }, clear: (x: unknown) => { const i = timers.indexOf(x as (typeof timers)[number]); if (i >= 0) timers.splice(i, 1); } };
  const go = P.throttled(() => runs.push(t), P.POST_READ_GAP_MS, clock);
  go(); assert.deepEqual(runs, [1_000]);
  t = 1_100; go(); go(); go();
  assert.deepEqual([runs.length, timers.length, timers[0].at], [1, 1, 1_500], "one call put off to the gap's end");
  t = 1_500; timers.shift()!.f(); assert.deepEqual(runs, [1_000, 1_500]);
  t = 2_100; go(); assert.deepEqual(runs, [1_000, 1_500, 2_100], "a gap passed: at once");
  t = 2_200; go(); go.cancel(); assert.deepEqual([timers.length, runs.length], [0, 3]);
  // at most one read per 500 ms over a burst of 20 events
  const many = P.throttled(() => runs.push(t), 500, clock); runs.length = 0; timers.length = 0;
  for (let i = 0; i < 20; i++) { t = 10_000 + i * 50; many(); while (timers.length && timers[0].at <= t) timers.shift()!.f(); }
  t = 11_500; while (timers.length) timers.shift()!.f();
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i] - runs[i - 1] >= 500, String(runs));
  assert.ok(runs.length <= 3);
});
