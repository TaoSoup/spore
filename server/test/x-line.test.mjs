// X_LINE's priority line (lib/x-line.mjs), pure: class order, promotion, the floor only when backed up, expiry, bounds,
// the caps by tier, the virtual clock of shadow and the slice gauge. A fake clock; no fetch, no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { XLine, TTL_LOW_MS, TTL_HIGH_MS, MAX_MINTS, HOT_MAX } from "../lib/x-line.mjs";

const T = 1_800_000_000_000;
const clock = () => { const c = { t: T, now: () => c.t }; return c; };
const make = (over = {}) => { const c = over.clock ?? clock(); return { c, l: new XLine({ mode: "on", now: c.now, gapMs: 3_000, ...over }) }; };
const drain = (l, t, allow = {}) => { const out = []; for (let a; (a = l.take(t, allow));) out.push(a.type === "link" ? `link:${a.id}` : a.id); return out; };

test("1. class order: P1 (shared), P2 (new, reserve, hot), P3 (pair), P4; P1-P3 oldest first, P4 newest first", () => {
  const { c, l } = make();
  assert.equal(l.add("41", { from: "low" }), "ok");
  c.t += 1; l.add("42", { from: "words", mint: "m42" });
  c.t += 1; l.add("31", { from: "words", mint: "p1", pair: true });
  c.t += 1; l.add("21", { from: "new" });
  c.t += 1; l.add("32", { from: "words", mint: "p2", pair: true });
  c.t += 1; l.add("22", { from: "reserve" });
  c.t += 1; l.add("11", { from: "words", mint: "a" }); l.add("11", { from: "words", mint: "b" });
  assert.deepEqual(l.snapshot().waiting, { p1: 1, p2: 2, p3: 2, p4: 2, link: 0 });
  assert.deepEqual(drain(l, c.t), ["11", "21", "22", "31", "32", "42", "41"]);
  const s = l.snapshot();
  assert.deepEqual([s.taken, s.shared, s.from], [{ p1: 1, p2: 2, p3: 2, p4: 2, link: 0 }, 1, { words: 5, new: 1, low: 1, link: 0, reserve: 1 }]);
  assert.equal(l.size, 0);
});

test("2. promotion: a hot mint moves its post to P2, a second launch on the same post to P1 (counted once); a hot mint's words come in as P2", () => {
  const { c, l } = make();
  l.add("40", { from: "words", mint: "m0" });
  l.add("41", { from: "words", mint: "m1" });
  l.add("42", { from: "words", mint: "m2" });
  assert.equal(l.hot("m1"), true);
  assert.equal(l.hot("nobody"), false, "remembered, nothing waits");
  assert.equal(l.add("42", { from: "words", mint: "m3" }), "queued");
  l.add("42", { from: "words", mint: "m4" }); // a third launch: still one share
  assert.equal(l.add("50", { from: "words", mint: "nobody" }), "ok");
  assert.deepEqual(l.snapshot().waiting, { p1: 1, p2: 2, p3: 0, p4: 1, link: 0 });
  assert.deepEqual(drain(l, c.t), ["42", "41", "50", "40"]);
  const s = l.snapshot();
  assert.deepEqual([s.shared, s.promoted, s.hot], [1, 2, 2]);
  // the hot set is bounded
  for (let i = 0; i < HOT_MAX + 10; i++) l.hot(`h${i}`);
  assert.equal(l.snapshot().hot, HOT_MAX);
  // at most MAX_MINTS mints an ask
  for (let i = 0; i < MAX_MINTS + 5; i++) l.add("60", { from: "words", mint: `x${i}` });
  assert.equal(l.asks.get("p:60").mints.size, MAX_MINTS);
});

test("3. a link goes right after its post, in its class; a quoted post inherits its starter's class at the front; two starters make it P1", () => {
  const { c, l } = make();
  l.add("20", { from: "new" }); l.add("21", { from: "new" }); l.add("40", { from: "words", mint: "m" });
  assert.equal(l.take(c.t).id, "20");
  assert.equal(l.add("20", { type: "link", from: "link" }), "ok");
  assert.equal(l.classOf("20"), 2);
  assert.deepEqual(drain(l, c.t).slice(0, 1), ["link:20"], "before 21, the P2 that waited");
  // a quoted post of 20 (P2) goes to the front of P2
  l.add("22", { from: "new" }); l.add("23", { from: "new" });
  assert.equal(l.add("99", { from: "link", parent: "20" }), "ok");
  assert.equal(l.asks.get("p:99").cls, 2);
  assert.equal(l.take(c.t).id, "99");
  // two starting posts link to one post: P1
  l.add("98", { from: "link", parent: "20" });
  assert.equal(l.asks.get("p:98").cls, 2);
  l.add("98", { from: "link", parent: "40" });
  assert.equal(l.asks.get("p:98").cls, 1);
  assert.equal(l.take(c.t).id, "98");
  // a link while the link reads are paused waits; the posts go on
  l.take(c.t); l.take(c.t); // 22, 23
  l.add("22", { type: "link", from: "link" });
  assert.equal(l.take(c.t, { link: false }), null, "only the link waits");
  assert.equal(l.take(c.t).type, "link");
});

test("4. the floor holds a P4 launch under it only while more than `backlog` asks wait; an ask with no launch waits behind the launches then", () => {
  const caps = { lo: 100, hi: 5_000, lo2: 100 };
  const { c, l } = make({ backlog: 2, floor: 2_500, capOf: (m) => caps[m] ?? null });
  l.add("1", { from: "words", mint: "lo" }); c.t++;
  l.add("2", { from: "words", mint: "hi" }); c.t++;
  l.add("3", { from: "words", mint: "lo2" }); c.t++;
  assert.equal(l.take(c.t).id, "2", "3 wait: the newest under the floor stays, the one over it goes");
  assert.equal(l.snapshot().floorHeld, 1);
  assert.equal(l.take(c.t).id, "3", "2 wait: no floor");
  assert.equal(l.take(c.t).id, "1");
  // backed up with only asks under the floor: nothing (they stay)
  for (const [id, m] of [["5", "lo"], ["6", "lo2"], ["7", "lo"]]) l.add(id, { from: "words", mint: m });
  assert.equal(l.take(c.t), null);
  assert.equal(l.size, 3);
  l.add("8", { from: "low" }); // a page's low read: no launch, held while backed up (it never goes ahead of launches)
  assert.equal(l.take(c.t), null);
  assert.equal(l.snapshot().floorHeld, 5);
});

test("5. expiry: P4 after 10 min, P1-P3 after 30 min, counted; capRefused names the cap that held the class meanwhile", () => {
  const { c, l } = make();
  l.add("40", { from: "low" }); l.add("20", { from: "new" }); l.add("30", { from: "words", mint: "p", pair: true });
  assert.equal(l.take(c.t, { lo: "newDaily" }).id, "20", "P3-P4 capped, P2 reads");
  c.t += TTL_LOW_MS;
  assert.equal(l.take(c.t, { lo: "newDaily" }), null);
  assert.deepEqual([l.snapshot().expired, l.snapshot().capRefused, l.size], [1, { newDaily: 1, daily: 0 }, 1], "the P4 aged out while capped");
  c.t += TTL_HIGH_MS - TTL_LOW_MS - 1;
  assert.equal(l.take(c.t).id, "30", "not yet 30 min");
  l.add("21", { from: "new" }); c.t += TTL_HIGH_MS;
  assert.equal(l.take(c.t), null);
  assert.deepEqual([l.snapshot().expired, l.size], [2, 0]);
});

test("6. bounds: past `max` the oldest P4 is dropped; with no P4 the new ask is refused (both counted)", () => {
  const { c, l } = make({ max: 3 });
  l.add("1", { from: "low" }); c.t++; l.add("2", { from: "low" }); c.t++; l.add("3", { from: "new" }); c.t++;
  assert.equal(l.add("4", { from: "low" }), "ok");
  assert.equal(l.has("1"), false, "the oldest P4 went");
  assert.equal(l.snapshot().dropped, 1);
  const b = make({ max: 2 });
  b.l.add("1", { from: "new" }); b.l.add("2", { from: "new" });
  assert.equal(b.l.add("3", { from: "low" }), "busy");
  assert.deepEqual([b.l.snapshot().dropped, b.l.size], [1, 2]);
  // a full ask takes an id out of the line
  assert.equal(b.l.remove("1"), true);
  assert.deepEqual([b.l.size, b.l.snapshot().tookOver], [1, 1]);
});

test("7. shadow's virtual clock: one take per gapMs, none during a pause, a page's read takes its slot, the caps from its own day count", () => {
  const { c, l } = make({ mode: "shadow", newDaily: 2 });
  for (const id of ["1", "2", "3", "4", "5"]) l.add(id, { from: "words", mint: `m${id}` });
  assert.equal(l.advance(c.t), 1, "the first slot is now");
  assert.equal(l.advance(c.t + 2_999), 0, "never two inside gapMs");
  assert.equal(l.advance(c.t + 3_000), 1);
  assert.equal(l.advance(c.t + 9_000, { pausedUntil: c.t + 100_000 }), 0, "a pause: nothing");
  // newDaily 2 reached: the rest wait (P4) and age out as capped
  assert.equal(l.advance(c.t + 106_000), 0);
  assert.deepEqual([l.snapshot().wouldReadToday, l.size], [2, 3]);
  assert.equal(l.advance(c.t + TTL_LOW_MS + 1), 0);
  assert.deepEqual([l.snapshot().capRefused.newDaily, l.size], [3, 0]);
  // a P2 ask after a page read: the page took the slot
  const b = make({ mode: "shadow" });
  b.l.add("20", { from: "new" }); b.l.fullSent(b.c.t);
  assert.equal(b.l.advance(b.c.t + 2_999), 0);
  assert.equal(b.l.advance(b.c.t + 3_000), 1);
  const s = b.l.snapshot(b.c.t + 3_000);
  assert.deepEqual([s.waitS.p2, s.wouldReadToday, s.mode], [{ n: 1, p50: 3, p90: 3, max: 3 }, 2, "shadow"]);
  // "on" has no virtual clock
  const on = make();
  on.l.add("1", { from: "low" });
  assert.deepEqual([on.l.advance(on.c.t + 60_000), on.l.snapshot().wouldReadToday], [0, null]);
});

test("8. new post ids a minute (each id once); off accepts nothing; 5 000 asks taken in O(1) slices", () => {
  const { c, l } = make({ max: 6_000 });
  for (let i = 0; i < 3; i++) l.add(String(100 + i), { from: "words", mint: `a${i}` });
  l.add("100", { from: "words", mint: "b" }); // the same id again: not new
  c.t += 60_000; l.add("200", { from: "new" });
  c.t += 120_000; l.add("300", { from: "new" });
  const s = l.snapshot().newIdsPerMin;
  assert.deepEqual([s.minutes, s.max, s.now, s.last], [3, 3, 1, 0], "minutes 3, 1, 0 (a quiet minute counts 0), the current one 1");
  const off = new XLine({ mode: "off" });
  assert.deepEqual([off.add("1"), off.take(), off.hot("m"), off.size], ["stopped", null, false, 0]);
  const big = make({ max: 6_000 });
  for (let i = 0; i < 5_000; i++) big.l.add(String(1_000 + i), { from: i % 3 ? "words" : "new", mint: `m${i}` });
  let n = 0; while (big.l.take(big.c.t)) n++;
  assert.equal(n, 5_000);
  assert.ok(big.l.snapshot().longestSliceMs < 50, `${big.l.snapshot().longestSliceMs} ms`);
  assert.equal(big.l.snapshot().slicesOver50, 0);
});

test("9. the floor lane: a launch the indexer saw cross the floor is taken while 32+ newer sub-floor asks wait", () => {
  const { c, l } = make({ backlog: 2, floor: 2_500, capOf: () => 100 });
  l.add("100", { from: "words", mint: "big" }); c.t++;
  for (let i = 0; i < 40; i++) { l.add(String(200 + i), { from: "words", mint: `s${i}` }); c.t++; }
  assert.equal(l.take(c.t), null, "all under the floor (the scan sees only the newest 32)");
  assert.equal(l.cap("big", 1_000), false, "under the floor: nothing");
  assert.equal(l.cap("big", 3_000), true);
  assert.equal(l.take(c.t).id, "100");
  // a mint seen at the floor before its words: the ask goes to the lane when it comes
  l.cap("early", 2_600);
  l.add("300", { from: "words", mint: "early" });
  assert.equal(l.take(c.t).id, "300");
  const s = l.snapshot();
  assert.deepEqual([s.floorLane, s.floorTaken, s.capped], [2, 2, 2]);
});

test("10. shadow's virtual day starts from the fetcher's stored day (a restart keeps the count); another day's is ignored", () => {
  const day = Math.floor(1_700_000_000_000 / 86_400_000);
  const c = { t: 1_700_000_000_000 };
  const l = new XLine({ mode: "shadow", now: () => c.t }).bind({ gapMs: 3_000, daily: 1_000, newDaily: 500, reserve: 300, now: () => c.t, day, used: 690, newUsed: 500 });
  const s = l.snapshot();
  assert.equal(s.wouldReadToday, 690);
  assert.deepEqual(s.seededFrom, { day, all: 690, lo: 500 });
  l.add("1", { from: "words", mint: "a" });
  c.t += 3_000; l.advance(c.t);
  assert.equal(l.size, 1, "P4 stopped by the seeded newDaily cap");
  const old = new XLine({ mode: "shadow", now: () => c.t }).bind({ gapMs: 3_000, now: () => c.t, day: day - 1, used: 690, newUsed: 500 });
  assert.equal(old.snapshot().seededFrom, null);
  assert.equal(old.snapshot().wouldReadToday, 0);
});
