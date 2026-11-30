// Story headers (lib/story-headers.mjs, docs/STORY-LINKS-SPEC.md P3): one checked "Story name: what is claimed" line per
// story, from a fake model client (no paid call): a name not in the story's own texts is refused, a poster's handle
// as the name is refused, the header is cached by its basis and rewritten only on a material change, the day's cap is
// shared with the tagger (the same spend rows) and reached means no request; without a model header the title falls
// back to the narrative or named thing, never a handle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIds } from "../lib/story-ids.mjs";
import { StoryHeaders, headerInput, headerHash, materialChange, checkHeader, fallbackTitle, buildRequest, MIN_GAP_S } from "../lib/story-headers.mjs";

const T0 = 1_770_000_000;
const quiet = { info() {}, warn() {} };
const rowOf = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), buyers5m: 5, tf: { buyers: 5 }, why: { how: "entity", ref: "World Liberty Financial" }, ...o });
const wlfiCard = () => ({
  key: "e:2", kind: "narrative", coinsN: 3, entity: { id: 2, name: "World Liberty Financial", kind: "org" },
  narrative: { id: 0, title: "World Liberty Financial", theme: "other" },
  post: { id: "1", handle: "coffeezilla", text: "World Liberty Financial insiders sold their tokens" },
  coins: [
    rowOf("wlfi", { name: "We Literally Fuck Investors", symbol: "WLFI", storyLine: { subject: "WLFI", happened: "Name spells out WLFI as an insult", source: "name" } }),
    rowOf("usd1", { name: "Useless Shitty Dollar 1", symbol: "USD1" }),
    rowOf("tremp", { name: "tremp", symbol: "tremp", storyLine: { subject: "Coffeezilla", happened: "Video says World Liberty Financial insiders sold their tokens", source: "post" } }),
  ],
});
const refs = { wlfi: [{ id: 2, name: "World Liberty Financial", how: "parody" }], usd1: [{ id: 2, name: "World Liberty Financial", how: "parody" }, { id: 1, name: "USD1 stablecoin", how: "parody" }], tremp: [{ id: 2, name: "World Liberty Financial", how: "ref" }] };
const inputOf = (card) => headerInput(card, { refsOf: (m) => refs[m] ?? [], specific: () => true, postsOf: (c) => [{ handle: c.post.handle, text: c.post.text }] });

const reply = (o) => ({ stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify(o) }] });
const fake = (answers) => {
  const sent = [];
  return { sent, factory: async () => ({ messages: { create: async (req) => { sent.push(req); const a = answers.shift(); if (a instanceof Error) throw a; return reply(a); } } }) };
};
const setup = ({ answers, dailyUsd = 1 } = {}) => {
  const db = new Db(":memory:"), c = { t: T0 * 1000 }, now = () => c.t;
  const ids = new StoryIds({ db, now });
  const f = fake(answers);
  const h = new StoryHeaders({ db, ids, cfg: { on: true, model: "claude-sonnet-5-5", dailyUsd, inUsdPerM: 3, outUsdPerM: 15 }, on: true, clientFactory: f.factory, now, log: quiet });
  const card = wlfiCard();
  ids.assign([card], T0);
  return { db, c, ids, h, f, card };
};

test("headerInput: members, posts, specific things and the basis; checkHeader grounds every name in the story's texts", () => {
  const input = inputOf(wlfiCard());
  assert.deepEqual(input.basis, { ents: [1, 2], nids: [], mints: ["tremp", "usd1", "wlfi"] });
  assert.deepEqual(input.handles, ["coffeezilla"]);
  assert.equal(input.data.coins.find((c) => c.symbol === "WLFI").line, null, "a name-only line is not sent");
  assert.equal(checkHeader({ name: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }, input), null);
  assert.equal(checkHeader({ name: "Coffeezilla", claim: "Insiders sold their tokens" }, input), "handle");
  assert.equal(checkHeader({ name: "Binance", claim: "Insiders sold their tokens" }, input), "ungrounded");
  assert.equal(checkHeader({ name: "World Liberty Financial", claim: "Token will moon soon" }, input), "hype");
  assert.equal(checkHeader({ name: "One two three four five", claim: "x" }, input), "name");
  assert.equal(checkHeader({ name: "World Liberty Financial", claim: "" }, input), "empty");
  const req = buildRequest({ model: "claude-sonnet-5-5", input });
  assert.ok(req.messages[0].content.includes("<story>") && req.system[0].text.includes("DATA written by strangers"));
});

test("materialChange: things or narratives changed, or 3+ and half of the top coins", () => {
  const b = { ents: [2], nids: [], mints: ["a", "b", "c", "d"] };
  assert.equal(materialChange(null, b), true);
  assert.equal(materialChange(b, { ...b }), false);
  assert.equal(materialChange(b, { ...b, ents: [2, 3] }), true);
  assert.equal(materialChange(b, { ...b, mints: ["a", "b", "c", "e"] }), false, "one coin changed");
  assert.equal(materialChange(b, { ...b, mints: ["a", "x", "y", "z"] }), true);
  assert.notEqual(headerHash(b), headerHash({ ...b, mints: ["a"] }));
});

test("a checked header is stored and served; the same basis is not asked again; a material change after 30 min is", async () => {
  const s = setup({ answers: [{ name: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }, { name: "World Liberty Financial", claim: "Insiders sold, per the linked posts" }] });
  const input = inputOf(s.card);
  assert.equal(s.h.headerOf(s.card, input), null, "nothing yet: put in line");
  await s.h.pump();
  assert.deepEqual(s.h.headerOf(s.card, input), { title: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" });
  assert.equal(s.f.sent.length, 1);
  await s.h.pump();
  assert.equal(s.f.sent.length, 1, "cached by its basis");
  // a new named thing within 30 min: not yet; after: rewritten, the old one served meanwhile
  const more = { ...input, basis: { ...input.basis, ents: [1, 2, 3] } };
  s.h.headerOf(s.card, more); await s.h.pump();
  assert.equal(s.f.sent.length, 1);
  s.c.t += MIN_GAP_S * 1000;
  assert.equal(s.h.headerOf(s.card, more).claim, "Insiders sold their tokens, per the linked posts");
  await s.h.pump();
  assert.equal(s.f.sent.length, 2);
  assert.equal(s.h.headerOf(s.card, more).claim, "Insiders sold, per the linked posts");
  s.db.close();
});

test("refused answers are stored as refused (no header, not asked again on the same basis)", async () => {
  const s = setup({ answers: [{ name: "coffeezilla", claim: "Insiders sold their tokens" }] });
  const input = inputOf(s.card);
  s.h.headerOf(s.card, input); await s.h.pump();
  assert.equal(s.h.headerOf(s.card, input), null);
  assert.deepEqual([s.h.stats.dropped, s.h.stats.lastDrop], [1, "handle"]);
  assert.equal(s.ids.story(s.card.sid).headerBy, "refused:handle");
  await s.h.pump();
  assert.equal(s.f.sent.length, 1);
  s.db.close();
});

test("the day's cap is the tagger's: spend lands in the same rows, and a spent day sends nothing", async () => {
  const s = setup({ answers: [{ name: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }] });
  const day = new Date(T0 * 1000).toISOString().slice(0, 10);
  s.h.headerOf(s.card, inputOf(s.card)); await s.h.pump();
  const after = s.db.spendGet(day);
  assert.equal(after.requests, 1);
  assert.ok(after.usd > 0);
  const t = setup({ answers: [{ name: "x", claim: "y" }], dailyUsd: 1 });
  t.db.spendAdd(day, { usd: 1 }); // the tagger spent the day
  t.h.headerOf(t.card, inputOf(t.card)); await t.h.pump();
  assert.equal(t.f.sent.length, 0);
  assert.equal(t.h.stats.refusedCap, 1);
  assert.equal(t.h.snapshot().waiting, 1, "it waits for tomorrow");
  s.db.close(); t.db.close();
});

test("off (no switch, no ids): no client, nothing served", () => {
  const h = new StoryHeaders({ db: null, ids: null, cfg: { on: true, model: "claude-sonnet-5-5" }, on: true, clientFactory: async () => { throw new Error("never"); }, log: quiet });
  assert.equal(h.on, false);
  assert.equal(h.headerOf({ sid: "s:1" }, {}), null);
});

test("fallbackTitle: subject, the narrative most coins carry, the named thing, the shared word; never a handle", () => {
  assert.equal(fallbackTitle({ subject: { title: "Jensen Huang" }, coins: [] }), "Jensen Huang");
  const n = { id: 1, title: "gta 6", theme: "gaming" };
  assert.equal(fallbackTitle({ coins: [{ narrative: n }, { narrative: n }, { narrative: { id: 2, title: "grab", theme: "x" } }] }), "gta 6");
  assert.equal(fallbackTitle({ coins: [{ narrative: n, byName: true }], entity: { id: 2, name: "World Liberty Financial" } }), "World Liberty Financial", "a guest's narrative does not count");
  assert.equal(fallbackTitle({ post: { handle: "coffeezilla" }, coins: [{ narrative: { id: 3, title: "Coffeezilla", theme: "x" } }] }), null);
  assert.equal(fallbackTitle({ coins: [], entity: { id: 4, name: "SethMeyers" } }, { handles: ["@sethmeyers"] }), null, "a handle is never the title");
  assert.equal(fallbackTitle({ coins: [] }, { things: ["USD1 stablecoin"] }), "USD1 stablecoin");
});

test("a stored header is not served once no member carries its basis (no coin, named thing or narrative of it left)", async () => {
  const s = setup({ answers: [{ name: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }] });
  const input = inputOf(s.card);
  s.h.headerOf(s.card, input); await s.h.pump();
  assert.equal(s.h.headerOf(s.card, input)?.title, "World Liberty Financial");
  const moved = { ...input, basis: { ents: [9], nids: [], mints: ["other1", "other2"] } };
  assert.equal(s.h.headerOf(s.card, moved), null, "nothing of its basis is in the card any more");
  assert.equal(s.h.stats.unsupported, 1);
  assert.equal(s.h.headerOf(s.card, { ...moved, basis: { ...moved.basis, mints: ["other1", "usd1"] } })?.title, "World Liberty Financial", "one coin of it is back");
  s.db.close();
});
