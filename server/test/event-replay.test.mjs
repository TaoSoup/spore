// scripts/event-replay.mjs: the --kinds and --legacy-personal options (parseArgs and replay()) on a tiny made-up data set:
// no launches, one handle treated as curated news (hypothetical, no injected posts), lines on a subject no coin named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, replay } from "../scripts/event-replay.mjs";

const T0 = 1_764_700_000;
const data = (lines) => ({ fromT: T0, toT: T0 + 3600, launches: [], feats: [], hours: 0, baseLaunches: 0, estimated: false, posts: [], posterCoins: [],
  lines: lines.map((l, i) => ({ post_id: String(100 + i), subject: "Shade Terminal", happened: "Poster says Shade Terminal was hacked", at: T0 + 60 * (i + 1), source: null, quoted_id: null, quoted_handle: null, handle: "newsy", ...l })) });
const sourced = (res) => res.rows.filter((r) => r.sourced_at != null);

test("parseArgs: --kinds names a file, --legacy-personal sets the flag; both off by default", () => {
  assert.deepEqual([parseArgs([]).kinds, parseArgs([]).legacyPersonal], [null, false]);
  const o = parseArgs(["--kinds=k.json", "--legacy-personal"]);
  assert.deepEqual([o.kinds, o.legacyPersonal], ["k.json", true]);
});

test("replay: --kinds replaces stored kinds (counted in rekinded); an announce line never sources", () => {
  const d = data([{ kind: "event" }]);
  const a = replay(d, { hypothetical: ["newsy"] });
  assert.equal(a.rekinded, 0); assert.equal(sourced(a).length, 1); assert.equal(sourced(a)[0].sourced_at, T0 + 60);
  const b = replay(d, { hypothetical: ["newsy"], kinds: { 100: "announce", 999: "event" } });
  assert.equal(b.rekinded, 1); assert.equal(sourced(b).length, 0); assert.equal(b.stats.lines.announce, 1);
  // a kinds entry equal to the stored kind is no change
  assert.equal(replay(d, { hypothetical: ["newsy"], kinds: { 100: "event" } }).rekinded, 0);
});

test("replay: a personal line sources only with legacyPersonal (passed to the detector's cfg)", () => {
  const d = data([{ kind: "personal", happened: "Poster says Shade Terminal shut down" }]);
  assert.equal(sourced(replay(d, { hypothetical: ["newsy"] })).length, 0);
  const b = replay(d, { hypothetical: ["newsy"], legacyPersonal: true });
  assert.equal(sourced(b).length, 1); assert.equal(sourced(b)[0].sourced_at, T0 + 60);
});
