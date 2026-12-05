// A wave card's header from a server with WAVE_HEADER=on (docs/THEME-CARDS-SPEC.md Stage 3 Part A). Pure helpers of
// web/src/lib/discover.ts: waveLeadView / waveLeadText (the "Most bought: ..." source line of a wave with no post about
// it) and waveSubsText (the facts line: sub-tags, then `also`, one list, no tag twice); an older server draws as before.
import { test } from "node:test";
import assert from "node:assert/strict";
const D = await import("../src/lib/discover.ts");

const NOW = 1_796_500_000;
const MINT = "RabbiMint1111111111111111111111111111111111";
const wave = (more: object = {}) => ({ tag: "jewish", subs: [{ tag: "hanukkah", coinsN: 7 }], coinsN: 15, deployers: 15, entries: 9, ...more });
const lead = { mint: MINT, name: "Rabbi", symbol: "RABBI", buyers5m: 40, line: "Pump.fun posted a Hanukkah greeting" };

test("waveLeadView: the lead line, its coin's own line marked as the coin's, first and newest launch", () => {
  const v = D.waveLeadView({ post: null, wave: wave({ lead, firstAt: NOW - 2 * 86_400 - 60, lastAt: NOW - 12 * 60 }) }, NOW);
  assert.deepEqual(v, { mint: MINT, name: "Rabbi", tick: "$RABBI", line: "Pump.fun posted a Hanukkah greeting", lineTitle: "Rabbi's own story line, not the wave's", when: "first coin 2 d ago, newest 12 min ago" });
  assert.equal(D.waveLeadText(v), "Most bought: Rabbi ($RABBI) · \"Pump.fun posted a Hanukkah greeting\" · first coin 2 d ago, newest 12 min ago");
});

test("waveLeadView: parts with no data are left out", () => {
  const v = D.waveLeadView({ post: null, wave: wave({ lead: { ...lead, line: null, symbol: null } }) }, NOW);
  assert.deepEqual(v, { mint: MINT, name: "Rabbi", tick: null, line: null, lineTitle: null, when: null });
  assert.equal(D.waveLeadText(v), "Most bought: Rabbi");
  // no name: the ticker stands for it
  assert.equal(D.waveLeadView({ post: null, wave: wave({ lead: { ...lead, name: null } }) }, NOW)!.name, "RABBI");
});

test("waveLeadView: none for a wave with a post, an older server (no lead), a damaged lead, or another card", () => {
  assert.equal(D.waveLeadView({ post: { id: "1", handle: "noahxsol", text: "", at: null, url: "" }, wave: wave({ lead }) }, NOW), null);
  assert.equal(D.waveLeadView({ post: null, wave: wave() }, NOW), null);
  assert.equal(D.waveLeadView({ post: null, wave: wave({ lead: { ...lead, mint: 7 } }) } as never, NOW), null);
  assert.equal(D.waveLeadView({ post: null, wave: null }, NOW), null);
  assert.equal(D.waveLeadView(null, NOW), null);
  assert.equal(D.waveLeadText(null), "");
});

test("waveSubsText: the sub-tags, then also, one list with no tag twice; an older server's sub-tags alone", () => {
  const also = [{ tag: "hanukkah", coinsN: 7 }, { tag: "rabbi", coinsN: 3 }, { tag: "goy", coinsN: 2 }];
  assert.equal(D.waveSubsText(wave({ also })), "hanukkah 7 · rabbi 3 · goy 2");
  assert.equal(D.waveSubsText(wave({ subs: [], also: [{ tag: "charizard", coinsN: 3 }, { tag: "Pokemon", coinsN: 3 }] })), "charizard 3 · Pokemon 3");
  assert.equal(D.waveSubsText(wave({ subs: [{ tag: "Hanukkah", coinsN: 7 }], also: [{ tag: "hanukkah", coinsN: 7 }] })), "Hanukkah 7", "the same tag in another case is said once");
  assert.equal(D.waveSubsText(wave()), "hanukkah 7");
  assert.equal(D.waveSubsText(wave({ subs: [], also: [] })), null);
  assert.equal(D.waveSubsText(wave({ also: "x" })), "hanukkah 7", "a damaged also is left out");
});
