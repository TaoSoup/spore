// scripts/story-groups.mjs: stories found from attention (shared distinctive word + shared buyers), replayed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoGroup, medianOverlap, anchorOk, scoreLabels, parseArgs, STOP, ranged } from "../scripts/story-groups.mjs";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const n = (id, title, ws) => ({ id, title, buyers: ws.length, wallets: new Set(ws) });
const range = (p, a, b) => Array.from({ length: b - a }, (_, i) => `${p}${a + i}`);

test("anchorOk: never-words, everyday words and bare numbers are not anchors", () => {
  assert.deepEqual(["jensen", "trump", "movie", "128", "gta6", "fees", "helius"].map(anchorOk), [true, false, false, false, true, false, true]);
  assert.ok(STOP.includes("movie") && STOP.includes("support"));
});

test("medianOverlap: the median share of each narrative's wallets also bought by the others; bots left out", () => {
  const a = n(1, "a", ["w1", "w2", "w3", "w4"]), b = n(2, "b", ["w1", "w2", "x1", "x2"]), c = n(3, "c", ["y1", "y2"]);
  assert.equal(medianOverlap([a, b, c]), 0.5, "a 50%, b 50%, c 0%: the median is 50%");
  assert.equal(medianOverlap([a, b], new Set(["w1", "w2"])), 0, "the shared wallets are bots: nothing shared");
});

test("autoGroup: a word joins narratives only when they share buyers; launches alone never do; one group per narrative", () => {
  const story = range("s", 0, 60);
  const ns = [
    n(1, "jensen the white leather jacket", [...story.slice(0, 40), ...range("a", 0, 40)]),
    n(2, "nvidia reinstates jensen huang ceo", [...story.slice(20, 60), ...range("b", 0, 30)]),
    n(3, "stand with jensen huang", [...story.slice(10, 30), ...range("c", 0, 10)]),
    n(4, "2006 nvidia frog mascot", range("d", 0, 50)),
    n(5, "ninja nvidia office dog", range("e", 0, 40)),
    n(6, "post quantum crypto narrative", range("f", 0, 60)),
    n(7, "post quantum wallets", range("g", 0, 30)),
    n(8, "upside down cat", range("h", 0, 30)), n(9, "elon chips down", range("h", 0, 30)), // shared buyers, but "down" is an everyday word
  ];
  const launches = new Map([["jensen", { now: 300, base: 10 }], ["quantum", { now: 15, base: 1 }], ["nvidia", { now: 60, base: 6 }]]);
  const g = autoGroup(ns, launches, { yieldWords: new Set(["nvidia"]) });
  assert.deepEqual(g.map((x) => [x.key, x.members.map((m) => m.id).sort()]), [["t:huang-jensen", [1, 2, 3]]],
    "Jensen joins (shared buyers); nvidia qualifies only through Jensen's titles, then shares nothing and is dropped; quantum bursts in launches but shares no buyers; 'down' is never an anchor");
  assert.match(g[0].why, /launches \+ shared buyers/);
  assert.equal(g[0].buyers, new Set(ns.slice(0, 3).flatMap((m) => [...m.wallets])).size);
});

test("autoGroup: two tiny narratives that overlap by chance do not make a story", () => {
  const ns = [n(1, "kabosumama cate", ["a", "b", "c"]), n(2, "kabosumama peanut", ["a", "b"])];
  assert.deepEqual(autoGroup(ns, new Map(), {}), [], "the second one has under 20 buyers");
  assert.equal(autoGroup(ns, new Map(), { minSecond: 2 }).length, 1);
});

test("scoreLabels: the group holding most active 'in' ids, and the 'out' ids it wrongly holds", () => {
  const groups = [{ key: "t:jensen", members: [{ id: 1 }, { id: 2 }, { id: 9 }] }, { key: "t:x", members: [{ id: 3 }] }];
  assert.deepEqual(scoreLabels(groups, { subjects: { "t:huang-jensen": { in: [1, 2, 3, 4], out: [9] } } }, new Set([1, 2, 3])),
    [{ key: "t:huang-jensen", activeIn: 3, group: "t:jensen", found: 2, wrong: [9] }]);
});

test("parseArgs", () => {
  const o = parseArgs(["--db", "x", "--hours", "1", "--base-hours", "24", "--steady", "10"]);
  assert.deepEqual([o.hours, o.baseHours, o.steady, o.minLaunches, o.burst], [1, 24, 10, 5, 3]);
  assert.throws(() => parseArgs([]), /required/);
  assert.throws(() => parseArgs(["--db", "x", "--hours", "0"]), /above 0/);
});

test("StoryGroups (live): one pass at a time; the answer maps each narrative to its group; a failed pass keeps the last map", async () => {
  const { StoryGroups } = await import("../lib/story-groups-live.mjs");
  const { EventEmitter } = await import("node:events");
  let sent = 0, w = null;
  class FakeWorker extends EventEmitter { constructor() { super(); w = this; } postMessage() { sent++; } unref() {} terminate() { return Promise.resolve(); } }
  let now = 1_000_000;
  const sg = new StoryGroups({ file: "x", table: "y", Worker: FakeWorker, log: { warn() {} }, now: () => now }).start();
  sg.run(); sg.run();
  assert.equal(sent, 1, "a second ask while busy is not sent");
  w.emit("message", { ok: true, at: now, groups: [{ key: "t:huang-jensen", ids: [925, 1021] }, { key: "t:hao", ids: [7] }] });
  assert.deepEqual([sg.keyOf(925), sg.keyOf(7), sg.keyOf(3)], ["g:huang-jensen", "g:hao", null], "group keys are g:, apart from the table's t:");
  sg.run();
  w.emit("message", { ok: false, error: "locked" });
  assert.deepEqual([sg.keyOf(925), sg.stats.errors, sg.stats.groups], ["g:huang-jensen", 1, 2]);
  // the words shift but the narratives are mostly the same: the key stays
  sg.run();
  w.emit("message", { ok: true, at: now, groups: [{ key: "t:huang-jacket-jensen", ids: [925, 1021, 1035] }] });
  assert.deepEqual([sg.keyOf(1035), sg.stats.kept], ["g:huang-jensen", 1]);
  // an answer over 3 passes old files nothing; a worker that ended is let go and started again at the next tick
  now += 4 * sg.everyMs;
  assert.equal(sg.keyOf(925), null);
  w.emit("exit", 1);
  assert.equal(sg.stats.alive, false);
  await sg.stop();
});

test("readWindow's ranged reads: consecutive [from, to) statements give every row of the window once, in time order, and no statement stays open between them (a file-backed WAL database: a checkpoint between ranges is never held up by the reader)", () => {
  const dir = mkdtempSync(join(tmpdir(), "story-groups-wal-"));
  const file = join(dir, "t.db");
  const w = new DatabaseSync(file);
  let r = null;
  try {
    w.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (time INTEGER, v INTEGER); CREATE INDEX t_time ON t (time); CREATE TABLE side (x INTEGER)");
    const ins = w.prepare("INSERT INTO t VALUES (?, ?)");
    for (let i = 0; i < 500; i++) ins.run(1000 + i * 7, i);
    const side = w.prepare("INSERT INTO side VALUES (?)");
    // the writer appends to the log, then a TRUNCATE checkpoint: busy = 1 when a reader still holds a snapshot in it
    const pinned = () => { side.run(1); return w.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy === 1; };
    r = new DatabaseSync(file, { readOnly: true });
    const stmt = r.prepare("SELECT v FROM t WHERE time >= ? AND time < ? ORDER BY time");
    const whole = stmt.all(1000, 4000).map((x) => x.v);
    assert.equal(pinned(), false, "nothing open after .all()");
    // the probe can fail: a partly read iterator holds the log
    const open = stmt.iterate(1000, 4000);
    open.next();
    assert.equal(pinned(), true, "a partly read statement pins the log");
    open.return?.();
    assert.equal(pinned(), false);
    // between two ranges (each next range's statement starts only after the last one ran out) the log is free;
    // inside a range it is held, as it must be while rows are read
    let starts = 0, freeBetween = 0, heldInside = 0;
    const probe = { iterate: (a, b) => { if (starts++ > 0 && !pinned()) freeBetween++; return stmt.iterate(a, b); } };
    const parts = [];
    for (const x of ranged(probe, 1000, 4000, 300)) { if (parts.length === 1 && pinned()) heldInside++; parts.push(x.v); }
    assert.deepEqual(parts, whole);
    assert.equal(starts, 10);
    assert.equal(freeBetween, starts - 1, "no statement stays open between ranges");
    assert.equal(heldInside, 1, "the probe sees a range that is being read");
    assert.equal(pinned(), false, "and none after the last");
  } finally {
    r?.close(); w.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
