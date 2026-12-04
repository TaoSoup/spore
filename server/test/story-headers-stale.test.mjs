// Story headers, style-only rewrites (lib/story-headers.mjs, HEADER_RULES_VERSION): a written header made under older
// rules (no basis.v) is rewritten once, but in its own line behind every other job and at most STALE_PER_HOUR an hour,
// so a new story's first header and a material-change rewrite never wait behind them. The old header is shown meanwhile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIds } from "../lib/story-ids.mjs";
import { StoryHeaders, headerInput, headerHash, MIN_GAP_S, PER_HOUR, STALE_PER_HOUR } from "../lib/story-headers.mjs";

const T0 = 1_770_000_000;
const quiet = { info() {}, warn() {} };
const rowOf = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), buyers5m: 5, tf: { buyers: 5 }, ...o });
const cardOf = (i, mints = [`g${i}a`, `g${i}b`, `g${i}c`]) => ({
  key: `e:${100 + i}`, kind: "narrative", coinsN: mints.length, entity: { id: 100 + i, name: `Gadget${i} Corp`, kind: "org" },
  narrative: { id: 0, title: `Gadget${i} Corp`, theme: "other" },
  coins: mints.map((m) => rowOf(m, { why: { how: "entity", ref: `Gadget${i} Corp` }, storyLine: { subject: `Gadget${i} Corp`, happened: "Reportedly shipped a folding phone", source: "post" } })),
});
const inputOf = (card) => headerInput(card, { refsOf: () => [], specific: () => true, postsOf: () => [] });

const setup = () => {
  const db = new Db(":memory:"), c = { t: T0 * 1000 }, now = () => c.t;
  const ids = new StoryIds({ db, now });
  const sent = [];
  // answers with the story's own entity name, read from the request (no paid call)
  const factory = async () => ({ messages: { create: async (req) => {
    const name = /Gadget\d+ Corp/.exec(req.messages[0].content)?.[0] ?? "Gadget Corp";
    sent.push(name);
    return { stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify({ name, claim: "Posts claim it shipped a folding phone" }) }] };
  } } });
  const h = new StoryHeaders({ db, ids, cfg: { on: true, model: "claude-sonnet-5-5", dailyUsd: 100, inUsdPerM: 3, outUsdPerM: 15 }, on: true, clientFactory: factory, now, log: quiet });
  return { db, c, ids, h, sent };
};
/** `n` stories with a model header stored before Dec 4 (no basis.v), written a day ago. */
const staleStories = (s, n, from = 0) => {
  const cards = Array.from({ length: n }, (_, k) => cardOf(from + k));
  s.ids.assign(cards, T0);
  for (const card of cards) {
    const input = inputOf(card);
    s.ids.setHeader(card.sid, { title: card.entity.name, claim: "Posts say it shipped a folding phone", hash: headerHash(input.basis), by: "model", basis: { ...input.basis }, at: T0 - 86_400 });
  }
  return cards;
};

test("a new story's first header goes out ahead of 20 waiting style-only rewrites, in the same pump", async () => {
  const s = setup();
  const stale = staleStories(s, PER_HOUR);
  for (const card of stale) s.h.headerOf(card, inputOf(card));
  const fresh = cardOf(99); s.ids.assign([fresh], T0);
  s.h.headerOf(fresh, inputOf(fresh));
  await s.h.pump();
  assert.equal(s.sent[0], "Gadget99 Corp", "the new story is asked first");
  assert.equal(s.sent.length, 1 + STALE_PER_HOUR, "then style rewrites, at most STALE_PER_HOUR an hour");
  assert.deepEqual(s.h.headerOf(fresh, inputOf(fresh), { offer: false }), { title: "Gadget99 Corp", claim: "Posts claim it shipped a folding phone" });
  // a stale story not yet rewritten keeps showing its old header
  const last = stale.at(-1);
  assert.deepEqual(s.h.headerOf(last, inputOf(last), { offer: false }), { title: "Gadget19 Corp", claim: "Posts say it shipped a folding phone" });
  const snap = s.h.snapshot();
  assert.equal(snap.stale.offered, PER_HOUR);
  assert.equal(snap.stale.sent, STALE_PER_HOUR);
  assert.equal(snap.stale.waiting, PER_HOUR - STALE_PER_HOUR);
  assert.equal(snap.waiting, PER_HOUR - STALE_PER_HOUR, "waiting counts both lines");
  // the next hour: the next STALE_PER_HOUR go
  s.c.t += 3_600_000;
  await s.h.pump();
  assert.equal(s.sent.length, 1 + 2 * STALE_PER_HOUR);
  s.db.close();
});

test("a material-change rewrite goes ahead of style-only rewrites offered before it", async () => {
  const s = setup();
  const stale = staleStories(s, 8);
  for (const card of stale.slice(1)) s.h.headerOf(card, inputOf(card));
  // story 0: its coins all changed (material), offered last
  const moved = cardOf(0, ["x1", "x2", "x3"]); moved.sid = stale[0].sid;
  s.h.headerOf(moved, inputOf(moved));
  await s.h.pump();
  assert.equal(s.sent[0], "Gadget0 Corp", "the material rewrite is asked first");
  assert.equal(s.h.snapshot().stale.sent, STALE_PER_HOUR);
  s.db.close();
});

test("a style-only job already waiting moves up when the story changes materially, and is counted once", async () => {
  const s = setup();
  const stale = staleStories(s, 8);
  for (const card of stale) s.h.headerOf(card, inputOf(card));
  assert.equal(s.h.snapshot().stale.waiting, 8);
  const moved = cardOf(7, ["y1", "y2", "y3"]); moved.sid = stale[7].sid;
  s.h.headerOf(moved, inputOf(moved));
  const snap = s.h.snapshot();
  assert.equal(snap.stale.waiting, 7);
  assert.equal(snap.waiting, 8);
  assert.equal(snap.offered, 8, "not counted twice");
  await s.h.pump();
  assert.equal(s.sent[0], "Gadget7 Corp");
  s.db.close();
});

test("style-only rewrites alone still go out (STALE_PER_HOUR an hour) and are not asked again once rewritten", async () => {
  const s = setup();
  const [card] = staleStories(s, 1);
  s.h.headerOf(card, inputOf(card));
  await s.h.pump();
  assert.deepEqual(s.sent, ["Gadget0 Corp"]);
  s.c.t += MIN_GAP_S * 1000;
  s.h.headerOf(card, inputOf(card)); await s.h.pump();
  assert.equal(s.sent.length, 1, "written under the current rules: not offered again");
  assert.equal(s.h.snapshot().stale.offered, 1);
  s.db.close();
});
