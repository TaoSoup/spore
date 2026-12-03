// scripts/event-replay.mjs: the --kinds and --legacy-personal options (parseArgs and replay()) on a tiny made-up data set:
// no launches, one handle treated as curated news (hypothetical, no injected posts), lines on a subject no coin named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, replay } from "../scripts/event-replay.mjs";

const T0 = 1_764_700_000;
const data = (lines) => ({ fromT: T0, toT: T0 + 3600, launches: [], feats: [], hours: 0, baseLaunches: 0, estimated: false, posts: [], posterCoins: [],
  lines: lines.map((l, i) => ({ post_id: String(100 + i), subject: "Shade Terminal", happened: "Poster says Shade Terminal was hacked", at: T0 + 60 * (i + 1), source: null, quoted_id: null, quoted_handle: null, handle: "newsy", text: "Shade Terminal was hacked", ...l })) });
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

test("replay: headers in shadow (evidence.header); --hypothetical-line lines replay labelled; headersReport passes marks and grounding, flags negatives", async () => {
  const { hypLinesOf, headersReport, NEVER_HEADED, parseArgs: pa } = await import("../scripts/event-replay.mjs");
  assert.deepEqual([pa(["--hypothetical-line=h.json", "--live=none"]).hypLine, pa(["--live=none"]).live], ["h.json", null]);
  const d = data([{ kind: "event" }]);
  const res = replay(d, { hypothetical: ["newsy"] });
  const r = sourced(res)[0];
  assert.equal(r.evidence.header.text, "newsy reports Shade Terminal was hacked");
  const hl = hypLinesOf({ line: { post_id: "900", handle: "newsy", subject: "Shade Terminal", happened: "Poster says Shade Terminal was hacked again", kind: "event", at: T0 + 30, text: "Shade Terminal hacked again" } });
  assert.equal(hl.length, 1);
  const h2 = replay(data([]), { hypothetical: ["newsy"], hypLines: hl });
  assert.equal(sourced(h2)[0].evidence.header.text, "newsy reports Shade Terminal was hacked again");
  // without the post's text no header is built (grounding needs it); through `texts` it is
  const h3 = replay(data([]), { hypothetical: ["newsy"], hypLines: hl.map(({ text, ...x }) => x) }); // eslint-disable-line no-unused-vars
  assert.equal(sourced(h3)[0].evidence.header.refused, "no_text");
  const h4 = replay(data([]), { hypothetical: ["newsy"], hypLines: hl.map(({ text, ...x }) => x), texts: new Map([["900", "Shade Terminal hacked again"]]) }); // eslint-disable-line no-unused-vars
  assert.equal(sourced(h4)[0].evidence.header.text, "newsy reports Shade Terminal was hacked again");
  // a name the post does not hold: refused
  const h5 = replay(data([{ kind: "event", happened: "Poster says Shade Terminal was hacked by Lazarus" }]), { hypothetical: ["newsy"] });
  assert.equal(sourced(h5)[0].evidence.header.refused, "ungrounded");
  const facts = { posts: new Map([["100", { post: { handle: "newsy", text: "Shade Terminal was hacked", fetched_at: T0 + 30 }, coins: [] }]]), narratives: [{ id: 7, about: "Shade Terminal" }], entities: [] };
  const rep = headersReport(res, d, facts);
  assert.equal(rep.rows.length, 1);
  assert.deepEqual([rep.rows[0].afterRead, rep.rows[0].passRead, rep.rows[0].grounding.pass], [30, true, true]);
  assert.deepEqual(rep.rows[0].ties.map((t) => [t.key, t.tie]), [["100", "post"], ["n:7", "subject"]]);
  assert.deepEqual(rep.negatives, []);
  // a header on a coin-only subject or a non-event line is a negative
  const bad = { rows: [{ ...structuredClone(r), key: NEVER_HEADED[0] }, { ...structuredClone(r), key: "x", evidence: { ...structuredClone(r.evidence), lines: r.evidence.lines.map((l) => ({ ...l, kind: "claim" })), sourceLine: { ...r.evidence.sourceLine, kind: "claim" } } }] };
  assert.equal(headersReport(bad, d, facts).negatives.length, 2);
});

test("replay: event timing records (scripts/event-times.mjs --replay) ride on the detector; gaps reach it; onTick runs before each tick", () => {
  const d = data([{ kind: "event" }]);
  let ticks = 0;
  const res = replay(d, { hypothetical: ["newsy"], times: { refs: () => ({ post: () => ({ readAt: T0 + 30, handle: "newsy" }), links: () => [] }) }, gaps: [{ from: T0 - 100, to: T0 + 10 }], onTick: () => { ticks++; }, endAt: T0 + 1800 });
  const r = sourced(res)[0];
  const recs = res.ev.times.recordsOf(r);
  assert.ok(recs.some((x) => x.what === "sourced" && x.ref === "100" && x.t === T0 + 60));
  assert.ok(recs.some((x) => x.what === "first_read" && x.ref === "100" && x.t === T0 + 30));
  assert.ok(recs.some((x) => x.what === "tie" && x.ref === "100" && x.info.tie === "post"));
  assert.equal(res.ev.snapshot().times.gaps, 1);
  assert.ok(ticks >= 15, "a tick a minute until endAt");
  // without times nothing changes: no detector on the result, no timing in its health
  const plain = replay(d, { hypothetical: ["newsy"] });
  assert.equal(plain.ev, undefined); assert.deepEqual(plain.stats.times, { mode: "off" });
});
