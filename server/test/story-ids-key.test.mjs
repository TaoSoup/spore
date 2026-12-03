// Story rows per card key (lib/story-ids.mjs steps 0 and 2b): an "n:<id>" card owns one story row whatever its coins
// do, duplicate live rows of one key fold into the kept one (header carried), and other cards keep the coin-based
// matching (a post card takes its own row back only when no coins decide, and never pulls refiled coins back).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIds, KEY_PINNED, KEY_WINDOW_S } from "../lib/story-ids.mjs";

const T0 = 1_770_000_000;
const coin = (mint, how = "narrative", ref = "x") => ({ mint, why: { how, ref } });
const card = (key, mints, o = {}) => ({ key, kind: key.startsWith("n:") ? "narrative" : "post", coinsN: mints.length, coins: mints.map((m) => coin(m)), ...o });
const clock = (s) => { const c = { t: s * 1000 }; c.now = () => c.t; return c; };
const row = (id, key, lastAt, o = {}) => ({ id, key, firstAt: lastAt - 600, lastAt, labelAt: lastAt - 600, head: null, postId: null, lead: null, mergedInto: null, title: null, claim: null, headerHash: null, headerAt: null, headerBy: null, headerBasis: null, ...o });

test("constants", () => {
  assert.deepEqual(KEY_PINNED, ["n:"]);
  assert.equal(KEY_WINDOW_S, 36 * 3600);
});

test("an n: card keeps its row across builds when its coins all change, and over a restart", () => {
  const db = new Db(":memory:"), c = clock(T0);
  const ids = new StoryIds({ db, now: c.now });
  const a = card("n:1", ["a1", "a2"]);
  ids.assign([a], T0);
  assert.equal(a.sid, "s:1");
  // the coins went to another narrative card; n:1 now holds only new coins
  const a2 = card("n:1", ["x1", "x2", "x3"]), b = card("n:2", ["a1", "a2"]);
  ids.assign([b, a2], T0 + 300);
  assert.equal(a2.sid, "s:1", "same key, same row (before: a new row, and n:2 took s:1 by its coins)");
  assert.equal(b.sid, "s:2");
  assert.equal(ids.snapshot().merges, 0);
  c.t += 120_000; ids.flush(T0 + 420, { force: true });
  const back = new StoryIds({ db, now: c.now });
  const a3 = card("n:1", ["y1"]), b2 = card("n:2", ["a1", "a2"]);
  back.assign([a3, b2], T0 + 900);
  assert.deepEqual([a3.sid, b2.sid], ["s:1", "s:2"]);
  db.close();
});

test("an n: card no longer hops to another row its coins mostly belong to: that row merges into its own", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  const n = card("n:1", ["a1", "a2"]), p = card("123", ["b1", "b2", "b3"]);
  ids.assign([n, p], T0);
  assert.deepEqual([n.sid, p.sid], ["s:1", "s:2"]);
  const n2 = card("n:1", ["a1", "b1", "b2", "b3"]);
  ids.assign([n2], T0 + 300);
  assert.equal(n2.sid, "s:1", "before: s:2 (moved whole), leaving s:1 live under n:1");
  assert.equal(ids.stories.get(2).mergedInto, 1);
  assert.equal(ids.stories.get(1).mergedInto, null);
});

test("duplicate live rows of one key fold into the most recently built one, members moved, header carried", () => {
  const db = new Db(":memory:"), c = clock(T0 + 3600);
  db.storiesFlush({
    stories: [
      row(10, "n:7", T0 - 3600, { title: "Old title", claim: "old claim", headerHash: "h10", headerAt: T0 - 3700, headerBy: "model", headerBasis: JSON.stringify({ a: 1 }) }),
      row(11, "n:7", T0 - 1800, { title: "Newer title", claim: "newer claim", headerHash: "h11", headerAt: T0 - 1900, headerBy: "local", headerBasis: JSON.stringify({ b: 2 }) }),
      row(12, "n:7", T0, {}),
      row(13, "n:8", T0 - 60, { title: "Eight" }),
      row(14, "n:8", T0, { title: "Eight kept" }),
    ],
    members: [
      { storyId: 10, mint: "m10", how: "narrative", ref: "x", since: T0 - 4000, seen: T0 - 3600, hold: null },
      { storyId: 11, mint: "m11", how: "narrative", ref: "x", since: T0 - 2000, seen: T0 - 1800, hold: null },
      { storyId: 12, mint: "m12", how: "narrative", ref: "x", since: T0 - 600, seen: T0, hold: null },
    ],
    ents: [],
  });
  const ids = new StoryIds({ db, now: c.now });
  const k7 = card("n:7", ["m12", "new1"]), k8 = card("n:8", ["z1"]);
  ids.assign([k7, k8], T0 + 3600);
  assert.equal(k7.sid, "s:12", "the row built under n:7 last");
  assert.equal(ids.stories.get(10).mergedInto, 12);
  assert.equal(ids.stories.get(11).mergedInto, 12);
  const kept = ids.story("s:12");
  assert.equal(kept.title, "Newer title", "the most recent header of the folded rows");
  assert.equal(kept.claim, "newer claim");
  assert.equal(kept.headerHash, "h11");
  assert.equal(kept.headerBy, "local");
  assert.deepEqual(kept.headerBasis, { b: 2 });
  assert.equal(kept.firstAt, T0 - 3600 - 600, "the oldest folded row's start (row 10), not the kept row's own later one");
  assert.equal(ids.startedOf("m12", T0 + 3600), T0 - 4200, "startedOf does not move later");
  assert.equal(ids.story("s:14").firstAt, T0 - 660, "n:8 starts at row 13's start");
  assert.equal(ids.members.get("m10").storyId, 12, "members moved");
  assert.equal(ids.members.get("m11").storyId, 12);
  assert.equal(k8.sid, "s:14");
  assert.equal(ids.story("s:14").title, "Eight kept", "a kept row's own header stays");
  assert.equal(ids.stories.get(13).mergedInto, 14);
  assert.equal(ids.snapshot().folds, 3);
  // written: one live row per key after the flush
  const rows = db.storiesSince(0).filter((r) => r.mergedInto == null);
  assert.deepEqual(rows.map((r) => r.key).sort(), ["n:7", "n:8"]);
  assert.deepEqual(db.storyMembersSince(0).filter((m) => m.mint.startsWith("m1")).map((m) => m.storyId), [12, 12, 12]);
  db.close();
});

test("a pinned row with no header that takes a whole-moved titled row in: header and earliest start carried", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  const n = card("n:1", ["a1"]), p = card("123", ["b1", "b2", "b3"]);
  ids.assign([p], T0 - 900);
  ids.assign([n], T0);
  assert.deepEqual([p.sid, n.sid], ["s:1", "s:2"]);
  ids.setHeader("s:1", { title: "Post title", claim: "c", hash: "h1", by: "model", at: T0 - 800 });
  const n2 = card("n:1", ["a1", "b1", "b2", "b3"]);
  ids.assign([n2], T0 + 300);
  assert.equal(n2.sid, "s:2");
  assert.equal(ids.stories.get(1).mergedInto, 2);
  const kept = ids.story("s:2");
  assert.equal(kept.title, "Post title", "before: the header stayed on the merged row");
  assert.equal(kept.headerHash, "h1");
  assert.equal(kept.firstAt, T0 - 900, "the absorbed row's earlier start");
  assert.equal(ids.snapshot().folds, 0, "a merge, not a fold");
  // a pinned row with its own header keeps it
  const m = card("n:5", ["k1"]), q = card("789", ["j1", "j2"]);
  ids.assign([m, q], T0 + 400);
  ids.setHeader(m.sid, { title: "Own" }); ids.setHeader(q.sid, { title: "Other" });
  const m2 = card("n:5", ["k1", "j1", "j2"]);
  ids.assign([m2], T0 + 700);
  assert.equal(m2.sid, m.sid);
  assert.equal(ids.story(m2.sid).title, "Own");
});

test("a post card keeps its row by key even when another card holds one of its old coins", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  const p = card("123", ["c1", "c2"]), n = card("n:9", ["d1", "d2", "d3"]);
  ids.assign([p, n], T0);
  const n2 = card("n:9", ["d1", "d2", "d3", "c1"]), p2 = card("123", ["e1"]);
  ids.assign([n2, p2], T0 + 300);
  assert.equal(n2.sid, n.sid);
  assert.equal(p2.sid, p.sid, "its own row, not a new duplicate");
  assert.equal(ids.members.get("c1").storyId, Number(n.sid.slice(2)), "the refiled coin stays with n:9");
});

test("peekAll with a pinned key is read only: it names the kept row, folds nothing", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  ids.stories.set(1, row(1, "n:3", T0 - 600));
  ids.stories.set(2, row(2, "n:3", T0 - 60));
  ids.nextId = 3;
  assert.deepEqual(ids.peekAll([card("n:3", ["q"])], T0), ["s:2"]);
  assert.equal(ids.stories.get(1).mergedInto, null);
  assert.equal(ids.snapshot().folds, 0);
});

test("post cards: matched by their coins as before; refiled coins are not pulled back; own row back within KEY_WINDOW_S", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  const p = card("123", ["c1", "c2", "c3"]), n = card("n:7", ["d1", "d2", "d3", "d4"]);
  ids.assign([p, n], T0);
  assert.deepEqual([p.sid, n.sid], ["s:1", "s:2"]);
  // the post's coins were refiled into n:7 (moved whole: merged into n:7's row)
  const n2 = card("n:7", ["d1", "d2", "d3", "d4", "c1", "c2", "c3"]);
  ids.assign([n2], T0 + 300);
  assert.equal(n2.sid, "s:2");
  assert.equal(ids.stories.get(1).mergedInto, 2);
  // the post card shows again with one of those coins: n:7 keeps them, the post card starts its own row
  const p2 = card("123", ["c1"]), n3 = card("n:7", ["d1", "d2", "d3", "d4", "c2", "c3"]);
  ids.assign([p2, n3], T0 + 600);
  assert.equal(n3.sid, "s:2");
  assert.equal(p2.sid, "s:3");
  assert.equal(ids.members.get("c2").storyId, 2, "coins follow the grouping");
  // its coins gone elsewhere, the post card comes back with new coins: its own row (no coins decide), within the window
  const p3 = card("123", ["e1", "e2"]);
  ids.assign([p3], T0 + 900);
  assert.equal(p3.sid, "s:3");
  // a post card whose coins are members of another row still goes by its coins (plurality before its key)
  const q = card("456", ["f1", "f2"]);
  ids.assign([q], T0 + 1000);
  const p4 = card("123", ["f1", "f2", "e1"]);
  ids.assign([p4], T0 + 1100);
  assert.equal(p4.sid, q.sid, "today's coin rule wins for post cards");
  // past KEY_WINDOW_S the key alone does not bring a post row back
  const p5 = card("123", ["g1"]);
  ids.assign([p5], T0 + 1100 + KEY_WINDOW_S + 10);
  assert.notEqual(p5.sid, p4.sid);
  assert.notEqual(p5.sid, "s:3");
});
