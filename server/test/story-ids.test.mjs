// Story identity (lib/story-ids.mjs, docs/STORY-LINKS-SPEC.md P3): a story keeps its id across builds and restarts
// (sqlite), two stories made one card keep the older, a split keeps the id on the larger part and happens only when the
// grouping makes two cards, a named thing finds its story within 36 h, writes are batched once a minute, and the story
// memory starts where it was. Real sqlite in memory; a clock in ms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIds, FLUSH_MS, ENT_WINDOW_S, MEMBER_S } from "../lib/story-ids.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";

const T0 = 1_770_000_000;
const coin = (mint, how = "narrative", ref = "frogs") => ({ mint, why: { how, ref } });
const card = (key, mints, o = {}) => ({ key, kind: "narrative", coinsN: mints.length, coins: mints.map((m) => coin(m)), ...o });
const clock = (s) => { const c = { t: s * 1000 }; c.now = () => c.t; return c; };

test("an id survives builds and a restart; writes wait for FLUSH_MS", () => {
  const db = new Db(":memory:"), c = clock(T0);
  const ids = new StoryIds({ db, now: c.now });
  const a = card("n:1", ["m1", "m2"]);
  ids.assign([a], T0);
  assert.equal(a.sid, "s:1");
  assert.equal(db.storiesCount(), 1, "the first build writes at once");
  c.t += 10_000;
  const b = card("n:1", ["m1", "m2", "m3"]);
  ids.assign([b], T0 + 10);
  assert.equal(b.sid, "s:1");
  assert.equal(db.storyMembersSince(0).length, 2, "m3 waits for the next write");
  c.t += FLUSH_MS;
  ids.assign([card("n:1", ["m1", "m2", "m3"])], T0 + 70);
  assert.equal(db.storyMembersSince(0).length, 3);
  // a restart: the same story for the same coins, under another card key
  const again = new StoryIds({ db, now: c.now });
  const d = card("t:frogs", ["m2", "m3", "m9"]);
  again.assign([d], T0 + 100);
  assert.equal(d.sid, "s:1");
  assert.equal(again.story("s:1").firstAt, T0, "its start stays");
  assert.equal(again.startedOf("m9", T0 + 100), T0);
  const n = card("n:2", ["z1"]);
  again.assign([n], T0 + 100);
  assert.equal(n.sid, "s:2", "a new story takes the next id");
  db.close();
});

test("merge: two stories in one card keep the older id, the other is merged into it", () => {
  const c = clock(T0), ids = new StoryIds({ now: c.now });
  const a = card("n:1", ["a1", "a2"]), b = card("n:2", ["b1", "b2"]);
  ids.assign([a], T0);
  ids.assign([b], T0 + 60);
  const m = card("e:5", ["a1", "a2", "b1", "b2"]);
  ids.assign([m], T0 + 120);
  assert.equal(m.sid, a.sid);
  assert.equal(ids.stories.get(2).mergedInto, 1);
  assert.equal(ids.story(b.sid).id, 1, "the merged id reads as its survivor");
  assert.equal(ids.snapshot().merges, 1);
});

test("split: two cards of one story: the larger part keeps the id, the other gets a new one, counted once", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  ids.assign([card("n:1", ["s1", "s2", "s3", "s4", "s5"])], T0);
  const small = card("n:9", ["s4", "s5"]), big = card("n:1", ["s1", "s2", "s3"]);
  ids.assign([small, big], T0 + 60);
  assert.equal(big.sid, "s:1");
  assert.equal(small.sid, "s:2");
  assert.equal(ids.snapshot().splits, 1);
  ids.assign([card("n:9", ["s4", "s5"]), card("n:1", ["s1", "s2", "s3"])], T0 + 120);
  assert.equal(ids.snapshot().splits, 1, "counted once");
});

test("guests by name are never members; a named thing finds its story within 36 h, not after", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  const a = card("e:7", ["w1", "w2"]);
  a.coins.push({ mint: "g1", byName: true, why: { how: "name", ref: "x" } });
  ids.assign([a], T0, { entsOf: () => [7] });
  assert.equal(ids.members.has("g1"), false);
  // the coins are gone (past MEMBER_S), the thing is still within ENT_WINDOW_S of the story's last build: same story
  const b = card("e:7", ["w8", "w9"]);
  ids.assign([b], T0 + ENT_WINDOW_S - 10, { entsOf: () => [7] });
  assert.equal(b.sid, a.sid);
  const c = card("e:7", ["v1", "v2"]);
  ids.assign([c], T0 + ENT_WINDOW_S - 10 + Math.max(MEMBER_S, ENT_WINDOW_S) + 10, { entsOf: () => [7] });
  assert.notEqual(c.sid, a.sid);
});

test("memoryRows: the story memory starts where the persisted stories left it", () => {
  const db = new Db(":memory:"), c = clock(T0);
  const ids = new StoryIds({ db, now: c.now });
  const head = { kind: "narrative", id: 1, title: "frogs", n: { id: 1, title: "frogs", theme: "animals" } };
  const a = card("n:1", ["m1", "m2"]);
  ids.assign([a], T0, { cardMemo: () => ({ head, labelAt: T0, postId: null, lead: "m1" }), coinMemo: (m) => ({ how: "narrative", ref: "frogs", nid: 1, postId: null, parent: null }) });
  const back = new StoryIds({ db, now: c.now });
  const mem = new StoryMemory();
  const got = mem.load(back.memoryRows(T0 + 60), T0 + 60);
  assert.deepEqual(got, { cards: 1, coins: 2 });
  const v = mem.view(T0 + 60);
  assert.deepEqual(v.cardOf("n:1"), { at: T0, head, postId: null });
  assert.equal(v.holdOf("m1").nid, 1);
  assert.equal(mem.leadOf("n:1"), "m1");
  db.close();
});

test("trim: members, stories and diffs past their time go", () => {
  const db = new Db(":memory:"), c = clock(T0);
  const ids = new StoryIds({ db, now: c.now });
  ids.assign([card("n:1", ["m1", "m2"])], T0);
  db.storyDiffPut({ at: T0, hash: "h", cardsNow: 1, cardsLinks: 1, merges: 0, splits: 0, moved: 0, largestNow: 0.5, largestLinks: 0.5, noWhy: 0, detail: [] });
  const r = ids.trim(T0 + 15 * 86_400);
  assert.deepEqual(r, { members: 2, ents: 0, stories: 1, diffs: 1 });
  assert.equal(ids.stories.size, 0);
  db.close();
});

test("a named thing never takes the id of a continuing story whose own card is on the page (even a smaller one)", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  const b = card("e:7", ["b1", "b2"]);
  ids.assign([b], T0, { entsOf: () => [7] });
  assert.equal(b.sid, "s:1");
  const A = card("n:3", ["a1", "a2", "a3", "a4", "a5"]), B = card("e:7", ["b1", "b2"]);
  ids.assign([A, B], T0 + 300, { entsOf: () => [7] });
  assert.equal(B.sid, "s:1", "the continuing story keeps its id");
  assert.equal(A.sid, "s:2", "the larger new card gets a new one");
  assert.equal(ids.snapshot().splits, 0);
  assert.equal(ids.snapshot().merges, 0);
});

test("one stray coin never merges its story: the card keeps its own story, the rest of the old one keeps its id", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  const B = card("n:1", ["b1", "b2"]);
  ids.assign([B], T0);
  const C = card("n:2", ["c1", "c2", "c3"]);
  ids.assign([C], T0 + 60);
  assert.deepEqual([B.sid, C.sid], ["s:1", "s:2"]);
  const C2 = card("n:2", ["c1", "c2", "c3", "b1"]), B2 = card("n:1", ["b2", "x"]);
  ids.assign([C2, B2], T0 + 120);
  assert.equal(C2.sid, "s:2", "plurality, not the oldest story of any coin");
  assert.equal(B2.sid, "s:1");
  assert.equal(ids.stories.get(1).mergedInto, null);
  assert.equal(ids.snapshot().merges, 0);
  assert.equal(ids.snapshot().splits, 0);
  assert.equal(ids.startedOf("c1", T0 + 120), T0 + 60, "C's start stays its own");
  // alone (its other coin off the page), the stray coin does not merge it either
  const ids2 = new StoryIds({ now: clock(T0).now });
  ids2.assign([card("n:1", ["b1", "b2"])], T0);
  ids2.assign([card("n:2", ["c1", "c2", "c3"])], T0 + 60);
  const C3 = card("n:2", ["c1", "c2", "c3", "b1"]);
  ids2.assign([C3], T0 + 120);
  assert.equal(C3.sid, "s:2");
  assert.equal(ids2.stories.get(1).mergedInto, null);
});

test("peekAll: read only, and no two cards of another timeframe get one id", () => {
  const ids = new StoryIds({ now: clock(T0).now });
  ids.assign([card("n:1", ["m1", "m2", "m3", "m4", "m5", "m6"])], T0);
  const x = card("n:7", ["m1", "m2", "m3", "m4"]), y = card("n:8", ["m5", "m6"]), z = card("n:9", ["q1", "q2"]);
  const before = ids.snapshot();
  assert.deepEqual(ids.peekAll([y, x, z], T0 + 60), [null, "s:1", null]);
  assert.equal(ids.peek(y, T0 + 60), "s:1", "alone it would be its story");
  assert.deepEqual(ids.snapshot(), before, "nothing recorded");
  assert.equal(ids.stories.size, 1);
});
