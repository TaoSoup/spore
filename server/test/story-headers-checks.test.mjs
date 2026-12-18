// Story headers, the Dec 2 settings (lib/story-headers.mjs): STORY_HEADERS_THIN (a story of only same-named coins gets
// the server's own counted header, no model call, stored by 'server'; the model is asked once text arrives),
// STORY_HEADERS_CHECKS (wording about the data and a "nothing is said" claim over a story with text are refused, a
// refused answer is asked once more alone with the reason, then refused as before), the 'local' instructions (only when
// chosen; they carry the few-shot examples), and that with all of them off every request and stored row is as before.
// A fake model client (no paid call, no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Db } from "../lib/db.mjs";
import { StoryIds } from "../lib/story-ids.mjs";
import { loadConfig } from "../lib/config.mjs";
import { StoryHeaders, headerInput, checkHeader, buildRequest, thinInput, thinHeader, SYSTEM_TEXT, SYSTEM_TEXT_UPDATES, LOCAL_SYSTEM_TEXT, LOCAL_SYSTEM_TEXT_UPDATES, LOCAL_HEADER_EXAMPLES, HEADER_FIX_HINTS, DATA_META, NOTHING_SAID, COUNT_OPEN_RE } from "../lib/story-headers.mjs";

const T0 = 1_770_000_000;
const quiet = { info() {}, warn() {} };
const row = (mint, name, o = {}) => ({ mint, name, symbol: mint.toUpperCase(), buyers5m: 5, tf: { buyers: 5 }, ...o });
/** A story of coins named Dolly: no coin line, no post (thin), unless `line` / `post` give one. */
const dollyCard = ({ line = null, post = null, extra = [] } = {}) => ({
  key: "n:7", kind: "narrative", coinsN: 2 + extra.length, narrative: { id: 7, title: "Dolly" },
  ...(post ? { post: { id: "1", handle: "someone", text: post } } : null),
  coins: [row("d1", "Dolly", line ? { storyLine: { subject: "Dolly", happened: line, source: "post" } } : {}), row("d2", "Dolly the sheep"), ...extra],
});
const inputOf = (card) => headerInput(card, { postsOf: (c) => (c.post ? [{ handle: c.post.handle, text: c.post.text }] : []) });
const reply = (o) => ({ stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify(o) }] });
const fake = (answers) => {
  const sent = [];
  let made = 0;
  const factory = async () => { made++; return { messages: { create: async (req) => { sent.push(req); const a = answers.shift(); if (a instanceof Error) throw a; return reply(a); } } }; };
  return { sent, factory, made: () => made };
};
const setup = ({ answers = [], card = dollyCard(), ...opt } = {}) => {
  const db = new Db(":memory:"), c = { t: T0 * 1000 }, now = () => c.t;
  const ids = new StoryIds({ db, now });
  const f = fake(answers);
  const h = new StoryHeaders({ db, ids, cfg: { on: true, model: "claude-sonnet-5-5", dailyUsd: 1, inUsdPerM: 3, outUsdPerM: 15 }, on: true, clientFactory: f.factory, now, log: quiet, ...opt });
  ids.assign([card], T0);
  return { db, c, ids, h, f, card };
};

test("settings: STORY_HEADERS_THIN and STORY_HEADERS_CHECKS default off, need STORY_LINKS=on; POST_LINES_KEEP needs POST_LINES=on and leaves postLines as it was when off", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-cfg-"));
  const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta"), NARRATIVES: "on" };
  const at = (env) => loadConfig({ ...base, ...env }, { here: dir });
  try {
  assert.deepEqual(at({}).storyHeaders, { thin: false, checks: false });
  assert.deepEqual(at({ STORY_LINKS: "on", STORY_HEADERS_THIN: "on", STORY_HEADERS_CHECKS: "on" }).storyHeaders, { thin: true, checks: true });
  assert.throws(() => at({ STORY_LINKS: "shadow", STORY_HEADERS_THIN: "on" }), /STORY_HEADERS_THIN=on needs STORY_LINKS=on/);
  assert.throws(() => at({ STORY_HEADERS_CHECKS: "on" }), /STORY_HEADERS_CHECKS=on needs STORY_LINKS=on/);
  assert.throws(() => at({ STORY_LINKS: "on", STORY_HEADERS_THIN: "yes" }));
  assert.deepEqual(at({ POST_LINES: "on" }).postLines, { on: true });
  assert.deepEqual(at({ POST_LINES: "on", POST_LINES_KEEP: "on" }).postLines, { on: true, keep: true });
  assert.throws(() => at({ POST_LINES_KEEP: "on" }), /POST_LINES_KEEP=on needs POST_LINES=on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("off: a thin story is asked as before; the request is byte for byte the standard one; nothing new in the stored row or the health", async () => {
  const { h, f, ids, card } = setup({ answers: [{ name: "Dolly", claim: "The data contains no claims regarding Dolly" }] });
  const input = inputOf(card);
  assert.equal(h.headerOf(card, input), null);
  await h.pump();
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0], buildRequest({ model: "claude-sonnet-5-5", input }));
  assert.equal(JSON.stringify(buildRequest({ model: "claude-sonnet-5-5", input })), JSON.stringify(buildRequest({ model: "claude-sonnet-5-5", input, variant: "standard", fix: null })));
  assert.equal(f.sent[0].system[0].text, SYSTEM_TEXT);
  assert.ok(f.sent[0].messages[0].content.endsWith("</story>\nName this story and say what is claimed."));
  // without the checks, the meta claim passes as it did
  const s = ids.story(card.sid);
  assert.deepEqual([s.headerBy, s.title, s.claim], ["model", "Dolly", "The data contains no claims regarding Dolly"]);
  const snap = h.snapshot();
  assert.ok(!("thin" in snap) && !("checks" in snap));
  assert.equal(checkHeader({ name: "Dolly", claim: "The data contains no claims regarding Dolly" }, input), null);
});

test("thin: the server writes the header itself, no model call, never a count (owner, Dec 18); text arriving brings the model in at once", async () => {
  const { h, f, ids, card } = setup({ thin: true, answers: [{ name: "Dolly", claim: "Poster says Dolly the sheep was cloned in Scotland in a lab" }] });
  const input = inputOf(card);
  assert.equal(thinInput(input), true);
  assert.deepEqual(h.headerOf(card, input), { title: "Dolly", claim: "No story yet", by: "server" });
  await h.pump();
  assert.equal(f.made(), 0, "no client was ever made");
  assert.equal(f.sent.length, 0);
  const s = ids.story(card.sid);
  assert.deepEqual([s.headerBy, s.title, s.claim], ["server", "Dolly", "No story yet"]);
  assert.deepEqual(h.snapshot().thin, { served: 1, written: 1 });
  // the same header again: served, not written again
  h.headerOf(card, input);
  assert.deepEqual(h.snapshot().thin, { served: 2, written: 1 });
  // a post of more than 8 words arrives: no longer thin, the model is asked at once (its server header never waits MIN_GAP_S)
  const withPost = dollyCard({ post: "Dolly the sheep was cloned in Scotland in a lab long ago" });
  withPost.sid = card.sid;
  const in2 = inputOf(withPost);
  assert.equal(thinInput(in2), false);
  assert.equal(h.headerOf(withPost, in2), null, "a server header is never served over a story with text");
  await h.pump();
  assert.equal(f.sent.length, 1);
  assert.equal(ids.story(card.sid).headerBy, "model");
});

test("thinHeader: the neutral placeholder for any number of coins, part of the coins, short posts, and a coin line or an update is never thin", () => {
  const three = dollyCard({ extra: [row("x1", "Sheep clone")] });
  // Dec 18 (owner): no counted header; the title says what they share, the page shows the coins
  assert.equal(thinHeader(three, inputOf(three)).claim, "No story yet");
  const shortPost = dollyCard({ post: "Dolly is back" });
  assert.equal(thinInput(inputOf(shortPost)), true, "a post of 8 words or fewer is no text");
  assert.equal(thinHeader(shortPost, inputOf(shortPost)).claim, "No story yet", "the page shows the short post itself");
  const none = { key: "n:8", narrative: { id: 8, title: "Farm animals" }, coins: [row("a", "Cow", { narrative: { id: 8, title: "Farm animals" } }), row("b", "Goat", { narrative: { id: 8, title: "Farm animals" } })] };
  assert.deepEqual(thinHeader(none, inputOf(none)), { title: "Farm animals", claim: "No story yet" });
  assert.equal(thinInput(inputOf(dollyCard({ line: "Dolly the sheep was cloned" }))), false);
  const upd = headerInput(dollyCard(), { update: { id: 3, earlier: null, isLatest: () => false } });
  assert.equal(thinInput(upd), false);
});

test("checks: wording about the data and a 'nothing is said' claim over a story with text are refused by name; a normal header passes", () => {
  assert.ok(DATA_META.length >= 8 && NOTHING_SAID.length >= 5);
  const withText = inputOf(dollyCard({ line: "Dolly the sheep was cloned in Scotland", post: "Dolly the sheep was cloned in Scotland in a lab long ago" }));
  const empty = inputOf(dollyCard());
  const c = (claim, input = withText, name = "Dolly") => checkHeader({ name, claim }, input, { checks: true });
  assert.equal(c("The sheep was cloned in Scotland, per the linked posts"), null);
  assert.equal(c("Dolly the sheep was cloned in Scotland, per the linked posts"), "repeat", "Dec 4: never the name again at the claim's start");
  for (const claim of ["The data contains no claims regarding Dolly", "The texts provided name Dolly the sheep", "Two entries name Dolly", "The information given names Dolly", "The input names Dolly the sheep"]) assert.equal(c(claim), "data_meta", claim);
  assert.equal(c("The sheep was cloned in Scotland, unprovided"), null, "whole words only: 'unprovided' is not 'provided'");
  for (const claim of ["Two coins share the name Dolly; no texts say more", "Two coins named Dolly, but no claims are made", "Dolly coins say nothing further"]) assert.equal(c(claim), "nothing_said", claim);
  assert.equal(c("Two coins share the name Dolly; no texts say more", empty), null, "true over a story with no text");
  // without the setting, neither check runs
  assert.equal(checkHeader({ name: "Dolly", claim: "The data contains no claims regarding Dolly" }, withText), null);
  for (const why of ["data_meta", "nothing_said", "ungrounded", "hype", "name", "long", "visual", "promise"]) assert.ok(HEADER_FIX_HINTS[why], why);
});

test("checks: a refused header is asked once more alone with the reason; refused again it is stored refused as today", async () => {
  const card = dollyCard({ line: "Dolly the sheep was cloned in Scotland" });
  // refused, then a good answer: the second is stored
  {
    const { h, f, ids } = setup({ card, checks: true, answers: [{ name: "Dolly", claim: "The data says Dolly the sheep was cloned" }, { name: "Dolly", claim: "The sheep was cloned in Scotland" }] });
    const input = inputOf(card);
    h.headerOf(card, input);
    await h.pump();
    assert.equal(f.sent.length, 2);
    assert.ok(!f.sent[0].messages[0].content.includes("refused"));
    assert.ok(f.sent[1].messages[0].content.endsWith(`\nYour earlier answer for this story was refused by this service: ${HEADER_FIX_HINTS.data_meta}. Answer again without that fault.`));
    assert.equal(f.sent[1].system[0].text, SYSTEM_TEXT, "the same instructions");
    const s = ids.story(card.sid);
    assert.deepEqual([s.headerBy, s.claim], ["model", "The sheep was cloned in Scotland"]);
    assert.deepEqual(h.snapshot().checks, { reasked: 1, reaskOk: 1, reaskRefused: 0, lastReask: "data_meta" });
  }
  // refused twice: refused, by the second reason, never asked a third time
  {
    const { h, f, ids } = setup({ card, checks: true, answers: [{ name: "Dolly", claim: "No texts say anything about Dolly" }, { name: "Dolly", claim: "The input names Dolly" }, { name: "Dolly", claim: "Dolly the sheep was cloned" }] });
    h.headerOf(card, inputOf(card));
    await h.pump();
    assert.equal(f.sent.length, 2);
    assert.match(f.sent[1].messages[0].content, /coin lines or posts have words/);
    const s = ids.story(card.sid);
    assert.deepEqual([s.headerBy, s.title, s.claim], ["refused:data_meta", null, null]);
    assert.equal(h.snapshot().dropped, 1);
  }
});

test("variant: the local instructions only when chosen, with the few-shot examples; the same data and schema", async () => {
  const card = dollyCard({ line: "Dolly the sheep was cloned in Scotland" });
  const input = inputOf(card);
  const std = buildRequest({ model: "claude-sonnet-5-5", input }), loc = buildRequest({ model: "claude-sonnet-5-5", input, variant: "local" });
  assert.equal(std.system[0].text, SYSTEM_TEXT);
  assert.equal(loc.system[0].text, LOCAL_SYSTEM_TEXT);
  assert.deepEqual([loc.messages, loc.output_config.format], [std.messages, std.output_config.format]);
  assert.ok(LOCAL_HEADER_EXAMPLES.length >= 4 && LOCAL_HEADER_EXAMPLES.length <= 6);
  // v4: no example opens by counting or naming the coins (count_open), one reads a link-only post's line and quoted text,
  // and the attribution ending only on the opinion
  assert.ok(LOCAL_HEADER_EXAMPLES.every((e) => !COUNT_OPEN_RE.test(e.claim)), "no count opening");
  assert.ok(LOCAL_HEADER_EXAMPLES.some((e) => /quoted text/.test(e.had)));
  // Dec 4: an opinion keeps its voice through the verb ("Posts claim ..."), no example opens with its name, each has keys
  assert.equal(LOCAL_HEADER_EXAMPLES.filter((e) => /^Posts claim\b/.test(e.claim)).length, 1);
  for (const e of LOCAL_HEADER_EXAMPLES) {
    assert.ok(!e.claim.toLowerCase().startsWith(e.name.toLowerCase().split(" ")[0]), e.name);
    assert.ok(e.keys.length >= 1 && e.keys.every((k) => e.claim.includes(k)), e.name);
    assert.ok(e.claim.split(/\s+/).length <= 12, e.name);
  }
  assert.match(LOCAL_SYSTEM_TEXT, /The story is all its coins/); assert.match(LOCAL_SYSTEM_TEXT, /Each detail stays with the coin or post that wrote it/);
  for (const e of LOCAL_HEADER_EXAMPLES) assert.ok(LOCAL_SYSTEM_TEXT.includes(JSON.stringify({ name: e.name, claim: e.claim, keys: e.keys })), e.name);
  assert.ok(!SYSTEM_TEXT.includes("EXAMPLES") && !SYSTEM_TEXT_UPDATES.includes("EXAMPLES"));
  assert.match(LOCAL_SYSTEM_TEXT, /never describe the data or the input/i);
  assert.equal(buildRequest({ model: "claude-sonnet-5-5", input: { ...input, basis: { ...input.basis, upd: 4 } }, variant: "local" }).system[0].text, LOCAL_SYSTEM_TEXT_UPDATES);
  // the link-only example says what the thing is (from the post's line and quoted text), never about the data; a story
  // with no text at all gets the server's thin header (STORY_HEADERS_THIN), so no example teaches the shared-name claim
  assert.ok(LOCAL_HEADER_EXAMPLES.some((e) => /only a link/.test(e.had) && !DATA_META.some((w) => new RegExp(`\\b${w}\\b`, "i").test(e.claim))));
  assert.ok(!LOCAL_HEADER_EXAMPLES.some((e) => /share the name/.test(e.claim)));
  // StoryHeaders sends it only with variant 'local'
  const a = setup({ card, variant: "local", answers: [{ name: "Dolly", claim: "The sheep was cloned in Scotland" }] });
  a.h.headerOf(card, input); await a.h.pump();
  assert.equal(a.f.sent[0].system[0].text, LOCAL_SYSTEM_TEXT);
  const b = setup({ card, answers: [{ name: "Dolly", claim: "The sheep was cloned in Scotland" }] });
  b.h.headerOf(card, input); await b.h.pump();
  assert.equal(b.f.sent[0].system[0].text, SYSTEM_TEXT);
});

// ---- the Dec 2 review fixes

test("thin, review: a story whose coins are 'Not read yet' is not thin (its honest header stays); thinness is over every coin and post; copies count as the page counts them", async () => {
  // coins whose description waits for the tagger: their line is the server's "Not read yet" (source "name")
  const unread = dollyCard();
  for (const r of unread.coins) r.storyLine = { subject: "Dolly", happened: "Not read yet: its description", source: "name", by: "server" };
  const inU = inputOf(unread);
  assert.equal(inU.facts.unread, 2);
  assert.equal(thinInput(inU), false, "unread coins are not 'no texts'");
  {
    const { h, f, ids } = setup({ card: unread, thin: true, answers: [{ name: "Dolly", claim: "Dolly the sheep coins launched together" }] });
    assert.equal(h.headerOf(unread, inU), null, "no server header over unread coins");
    assert.equal(ids.story(unread.sid).headerBy ?? null, null, "nothing stored by the server");
    await h.pump();
    assert.equal(f.sent.length, 1, "the model is asked as without the setting");
  }
  // read and found nothing ("No story stated", source "name"): thin as before
  const read = dollyCard();
  for (const r of read.coins) r.storyLine = { subject: "Dolly", happened: "No story stated in its name, description or post", source: "name", by: "server" };
  assert.equal(thinInput(inputOf(read)), true);
  // 9 coins: only the 9th by buyers has a line of its own (headerInput sends the top 8): still not thin
  const many = dollyCard({ extra: Array.from({ length: 7 }, (_, i) => row(`m${i}`, "Dolly", { tf: { buyers: 50 }, buyers5m: 50 })) });
  many.coins[0].storyLine = { subject: "Dolly", happened: "Dolly the sheep was cloned in Scotland", source: "post", by: "model" };
  many.coins[0].tf = { buyers: 1 }; many.coins[0].buyers5m = 1;
  const inM = inputOf(many);
  assert.equal(inM.data.coins.length, 8);
  assert.ok(inM.data.coins.every((c) => c.line == null), "the coin with the line is not among those sent");
  assert.equal(inM.facts.lines, 1);
  assert.equal(thinInput(inM), false);
  // a fourth worded post of more than 8 words (only POSTS_MAX = 3 are sent, the long one ranked first): not thin
  const in3 = headerInput(dollyCard(), { postsOf: () => [{ handle: "a", text: "Dolly" }, { handle: "b", text: "Dolly sheep" }, { handle: "d", text: "Dolly!" }, { handle: "c", text: "Dolly the sheep was cloned in Scotland in a lab long ago" }] });
  assert.equal(in3.data.posts.length, 3);
  assert.equal(in3.data.posts[0].text, "Dolly the sheep was cloned in Scotland in a lab long ago");
  assert.equal(thinInput(in3), false);
  // a post of a few words whose stored line or quoted text says more: not thin, and sent with them
  const inL = headerInput(dollyCard(), { postsOf: () => [{ handle: "a", text: "Dolly 👇", line: "Dolly: Quoted post says Dolly the sheep was cloned", quoted: "Dolly the sheep was cloned in Scotland" }] });
  assert.deepEqual(inL.data.posts, [{ text: "Dolly 👇", line: "Dolly: Quoted post says Dolly the sheep was cloned", quoted: "Dolly the sheep was cloned in Scotland" }]);
  assert.equal(inL.facts.postLines, 1);
  assert.equal(thinInput(inL), false);
  // copies: 3 rows, each with one copy and one dust copy, counted as the page counts (6), with n for the page's guard
  const copies = { key: "n:7", kind: "narrative", coinsN: 6, narrative: { id: 7, title: "Dolly" }, coins: ["d1", "d2", "d3"].map((m) => row(m, "Dolly", { copies: [{ mint: `${m}c` }, { mint: `${m}x`, dust: true }] })) };
  const inC = inputOf(copies);
  assert.equal(inC.facts.coins, 6);
  assert.deepEqual(thinHeader(copies, inC), { title: "Dolly", claim: "No story yet" });
  const one = setup({ card: copies, thin: true });
  assert.deepEqual(one.h.headerOf(copies, inC), { title: "Dolly", claim: "No story yet", by: "server" });
  // guests by name are left out of the count (the page's coinsN has them: n lets the page say its own count)
  const guest = dollyCard({ extra: [row("g1", "Dolly", { byName: true })] });
  assert.deepEqual(thinHeader(guest, inputOf(guest)), { title: "Dolly", claim: "No story yet" }, "no count, so no `n` for the page");
});

test("checks, review: facts about the world that use 'data', 'provided', 'entries' or say what a named actor did not say pass; the material wording is still refused", () => {
  const ev = "SpaceX will use Bloom Energy fuel cells at a data center SpaceX builds in Texas. Elon Musk gives no further details. Bloom Energy provided fuel cells to SpaceX. Contest entries opened for the Fortnite cup. Elon Musk does not say when SpaceX starts using Bloom Energy fuel cells in Texas";
  const input = { evidence: ev, names: [], handles: [], data: { coins: [{ name: "Bloom", symbol: "BLOOM", line: "SpaceX will use Bloom Energy fuel cells in Texas", things: [], narrative: null }], posts: [{ text: ev }], things: [] } };
  const c = (name, claim) => checkHeader({ name, claim }, input, { checks: true });
  for (const [name, claim] of [
    ["SpaceX data center", "Bloom Energy will power the SpaceX data center in Texas"],
    ["SpaceX data center", "Bloom Energy provided fuel cells to SpaceX, per the linked posts"],
    ["Fortnite cup", "Contest entries opened for the Fortnite cup, per the linked posts"],
    ["Bloom Energy SpaceX", "SpaceX will use Bloom Energy fuel cells; Elon Musk gives no further details"],
    ["Bloom Energy SpaceX", "Elon Musk does not say when SpaceX starts using Bloom Energy"],
  ]) {
    assert.equal(checkHeader({ name, claim }, input), null, `off: ${claim}`);
    assert.equal(c(name, claim), null, claim);
  }
  for (const claim of ["The data shows Bloom Energy fuel cells in Texas", "No text in the data says more about Bloom Energy", "The posts provided name Bloom Energy and SpaceX", "Two entries name Bloom Energy"]) assert.equal(c("Bloom Energy", claim), "data_meta", claim);
  for (const claim of ["No texts say more about Bloom Energy", "Two coins named Bloom Energy, no posts saying what they claim", "The coins give no claims about Bloom Energy", "Bloom Energy coins, but no claims are made"]) assert.equal(c("Bloom Energy", claim), "nothing_said", claim);
});

test("checks, review: a refused answer while a newer offer for the story waits re-asks with the reason, and only a re-ask that goes out is counted", async () => {
  const card = dollyCard({ line: "Dolly the sheep was cloned in Scotland" });
  const input = inputOf(card);
  let h = null;
  const sent = [];
  const answers = [{ name: "Dolly", claim: "The data says Dolly the sheep was cloned" }, { name: "Dolly", claim: "The sheep was cloned in Scotland" }];
  const db = new Db(":memory:"), now = () => T0 * 1000, ids = new StoryIds({ db, now });
  ids.assign([card], T0);
  // the first request: a newer offer for the same story comes in while it is out
  const factory = async () => ({ messages: { create: async (req) => { sent.push(req); if (sent.length === 1) h.headerOf(card, input); return reply(answers.shift()); } } });
  h = new StoryHeaders({ db, ids, cfg: { on: true, model: "claude-sonnet-5-5", dailyUsd: 1, inUsdPerM: 3, outUsdPerM: 15 }, on: true, clientFactory: factory, now, log: quiet, checks: true });
  h.headerOf(card, input);
  await h.pump();
  assert.equal(sent.length, 2, "one re-ask, never a third request");
  assert.match(sent[1].messages[0].content, /refused by this service: the claim describes the data/);
  assert.deepEqual(h.snapshot().checks, { reasked: 1, reaskOk: 1, reaskRefused: 0, lastReask: "data_meta" });
  assert.equal(ids.story(card.sid).claim, "The sheep was cloned in Scotland");
  assert.equal(h.queue.size, 0);
});

test("local examples, review: no header example is a judged story's stored header; each passes the checks on its own words", () => {
  // stories the Dec 1 probe judged (their stored Claude headers) are never examples
  const judged = ["Bloom Energy SpaceX Deal", "Bloom Energy mascot", "Winston the Reddit cat", "Fortnite 2 name", "Burncoin", "Dolly", "Cursor", "Krusty Krypto", "Rockycoin"];
  for (const e of LOCAL_HEADER_EXAMPLES) {
    assert.ok(!judged.includes(e.name), e.name);
    assert.equal(checkHeader({ name: e.name, claim: e.claim }, { evidence: `${e.name} ${e.claim}`, names: [], handles: [] }, { checks: true }), null, e.name);
  }
});
