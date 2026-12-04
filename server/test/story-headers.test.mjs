// Story headers (lib/story-headers.mjs, docs/STORY-LINKS-SPEC.md P3): one checked "Story name: what is claimed" line per
// story, from a fake model client (no paid call): a name not in the story's own texts is refused, a poster's handle
// as the name is refused, the header is cached by its basis and rewritten only on a material change, the day's cap is
// shared with the tagger (the same spend rows) and reached means no request; without a model header the title falls
// back to the narrative or named thing, never a handle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIds } from "../lib/story-ids.mjs";
import { StoryHeaders, headerInput, ageText, SYSTEM_TEXT, LOCAL_SYSTEM_TEXT, headerHash, materialChange, checkHeader, fallbackTitle, buildRequest, MIN_GAP_S, postRank, sharesWord, COUNT_OPEN_RE, HEADER_FIX_HINTS, POSTS_MAX, thinInput, HEADER_RULES_VERSION, thinHeader } from "../lib/story-headers.mjs";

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
  assert.deepEqual(input.basis, { ents: [1, 2], nids: [], mints: ["tremp", "usd1", "wlfi"], ev: input.data.coins.filter((c) => c.line).length + input.data.posts.filter((p) => p.line || p.quoted).length });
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
  // the evidence sent (ev): more of it is material, less or the same is not; a basis stored before ev reads 0
  assert.equal(materialChange({ ...b, ev: 1 }, { ...b, ev: 2 }), true);
  assert.equal(materialChange({ ...b, ev: 2 }, { ...b, ev: 1 }), false);
  assert.equal(materialChange(b, { ...b, ev: 0 }), false);
  assert.equal(materialChange(b, { ...b, ev: 3 }), false, "a basis stored before ev is compared without it (no re-ask of every header at restart)");
  assert.equal(materialChange({ ...b, ev: 0 }, { ...b, ev: 1 }), true);
  assert.equal(headerHash(b), headerHash({ ...b, ev: undefined }), "a basis without ev hashes as before");
  assert.notEqual(headerHash({ ...b, ev: 1 }), headerHash({ ...b, ev: 2 }));
});

test("post evidence: a post's stored line and quoted text are sent, ranked first; an own post about something else goes last", () => {
  assert.equal(sharesWord("GROKAMI", "Grokami GROKAMI"), true);
  assert.equal(sharesWord("Grokami's anime", "Grok"), true, "a word of the story inside one of the text's");
  assert.equal(sharesWord("MEGA", "GROKAMI Grokami"), false);
  assert.equal(sharesWord("an", "an"), false, "filler words never match");
  assert.equal(sharesWord("AI", "AI Agent AI"), true, "a short word matches whole");
  assert.equal(sharesWord("67", "67 SIXSEVEN"), true, "a number matches whole");
  assert.equal(sharesWord("AI", "Aimbot AIM"), false, "a short word never as a start");
  assert.equal(sharesWord("Dogs", "DOG dog"), true, "a plural matches its singular");
  assert.equal(sharesWord("X", "Elon Musk"), false, "no words: false by default");
  assert.equal(sharesWord("X", "Elon Musk", { empty: true }), true, "no words: the caller's answer");
  assert.equal(postRank({ text: "hi", line: "GM: a morning greeting" }, "Pepe PEPE"), 4, "a subject with no words is not off-topic");
  // whole words or 4+ letter word starts: never a piece inside a word, never filler
  for (const [t, a] of [["Ethereum", "Coins about the Simpsons"], ["The White House", "Ethereum Max EMAX"], ["Elon Musk", "Melon MELON"], ["MEGA", "Omega OMEGA"], ["Bitcoin", "Pepe the frog coin"], ["Catherine", "CAT cat coin"], ["Kanye West", "Nye NYE"]]) assert.equal(sharesWord(t, a), false, `${t} / ${a}`);
  assert.equal(sharesWord("Solana", "Solar SOL"), false, "neither word starts the other");
  assert.equal(sharesWord("币安", "币安人生 BNBLIFE"), true, "a Chinese word inside the other's");
  const about = "GROKAMI Grokami";
  assert.equal(postRank({ text: "x", line: "MEGA: Quoted post says MEGA donates its fees" }, about), -1);
  assert.equal(postRank({ text: "x", line: "GROKAMI: Quoted post says GROKAMI is an original anime", quoted: "An original anime" }, about), 6);
  assert.equal(postRank({ text: "one two three four five six seven eight nine ten" }, about), 2);
  // GROKAMI: the card's own post is a reply about another coin; a coin's post is a link whose line says what GROKAMI is
  const card = { key: "n:9", sid: 9, kind: "narrative", coinsN: 2, narrative: { id: 9, title: "GROKAMI" }, post: { id: "1", handle: "a", text: "Sending fees to his dev wallet?" },
    coins: [{ mint: "g1", name: "Grokami", symbol: "GROKAMI", tf: { buyers: 9 }, buyers5m: 9 }, { mint: "g2", name: "GROKAMI", symbol: "GROK", tf: { buyers: 5 }, buyers5m: 5 }] };
  const posts = [
    { handle: "a", text: "Sending fees to his dev wallet?", line: "MEGA: Poster asks whether MEGA sends its fees to the dev" },
    { handle: "b", text: "神 GROKAMI 👇", line: "GROKAMI: Quoted post says GROKAMI is an original anime set in Neo-Tokyo in 2089", quoted: "GROKAMI. An original anime. Neo-Tokyo, 2089." },
    { handle: "c", text: "https://t.co/x" },
    { handle: "d", text: "grokami" },
  ];
  const input = headerInput(card, { postsOf: () => posts });
  assert.equal(POSTS_MAX, 3);
  assert.deepEqual(input.data.posts.map((p) => p.text), ["神 GROKAMI 👇", "https://t.co/x", "grokami"], "the line first, the off-topic own post dropped past the cap");
  assert.equal(input.data.posts[0].quoted, "GROKAMI. An original anime. Neo-Tokyo, 2089.");
  assert.equal(input.facts.postLines, 1, "the off-topic own post's line counts for nothing");
  assert.equal(input.basis.ev, 1);
  assert.match(input.evidence, /Neo-Tokyo/, "the line and the quoted text ground the claim");
  assert.equal(checkHeader({ name: "GROKAMI", claim: "An original anime set in Neo-Tokyo in 2089" }, input), null);
  // Dec 4: the claim never opens with the name again (the page prints "GROKAMI:" before it)
  assert.equal(checkHeader({ name: "GROKAMI", claim: "GROKAMI is an original anime set in Neo-Tokyo in 2089" }, input), "repeat");
  // with only two posts, the off-topic one is kept, last
  const two = headerInput(card, { postsOf: () => posts.slice(0, 2) });
  assert.deepEqual(two.data.posts.map((p) => p.handle ?? p.text), ["神 GROKAMI 👇", "Sending fees to his dev wallet?"]);
  assert.deepEqual(two.data.posts[1], { text: "Sending fees to his dev wallet?" }, "its text only: the line about MEGA is not sent");
  assert.doesNotMatch(two.evidence, /MEGA/);
  // only the off-topic reply: no evidence, thin as before (the server's count header)
  const off = headerInput(card, { postsOf: () => posts.slice(0, 1) });
  assert.deepEqual([off.basis.ev, off.facts.postLines, thinInput(off)], [0, 0, true]);
  // the card's own long post, its line not stored yet, is not pushed out by links with quoted texts
  const own = { handle: "a", text: "GROKAMI is an anime about a robot girl in a future city, out next year" };
  const links = [1, 2, 3].map((i) => ({ handle: `l${i}`, text: `https://t.co/${i}`, quoted: `quoted ${i}` }));
  assert.equal(headerInput(card, { postsOf: () => [own, ...links] }).data.posts[0].text, own.text);
});

test("count_open: a claim opening by counting or naming the coins is refused over a story with text, with its hint", () => {
  for (const s of ["Three coins are named GROKAMI; one says it is an anime", "Two of five coins share the name Wrapped", "Both coins say X", "Coins named Fork appear", "10 coins share the name", "One coin says hi", "Coins share the name Dolly"]) assert.ok(COUNT_OPEN_RE.test(s), s);
  for (const s of ["The coins share the name X", "These coins share a picture", "Both coins say X", "Dolly coins say nothing further", "Three new Solana coins are named Fork"]) assert.ok(COUNT_OPEN_RE.test(s), s);
  for (const s of ["Coins riff on Frinkcoin from a Simpsons episode", "MOG was the most Googled word of 2026", "Two new quantum coins launched", "Two new coins launched", "Some gold coins were found in a shipwreck", "Two Roman coins sold at auction", "All coins on Solana pay fees", "Many coins rallied", "Some memecoins are rising", "Coinbase lists a new token", "Threecoins is a new chain"]) assert.ok(!COUNT_OPEN_RE.test(s), s);
  assert.ok(HEADER_FIX_HINTS.count_open);
  const card = { key: "n:9", sid: 9, kind: "narrative", coinsN: 2, narrative: { id: 9, title: "Lumen" }, coins: [{ mint: "l1", name: "Lumen", symbol: "LUM" }, { mint: "l2", name: "Lumen", symbol: "LUMEN" }] };
  const withText = headerInput(card, { postsOf: () => [{ handle: "b", text: "https://t.co/x", line: "Lumen: Lumen is a new game where players build cities on Mars" }] });
  const bare = headerInput(card, { postsOf: () => [] });
  assert.equal(checkHeader({ name: "Lumen", claim: "Two coins are named Lumen" }, withText, { checks: true }), "count_open");
  assert.equal(checkHeader({ name: "Lumen", claim: "A new game where players build cities on Mars" }, withText, { checks: true }), null);
  assert.equal(checkHeader({ name: "Lumen", claim: "Two coins are named Lumen" }, bare, { checks: true }), null, "no text: the count is the honest header");
  const linkOnly = headerInput(card, { postsOf: () => [{ handle: "b", text: "https://t.co/x" }] });
  assert.equal(checkHeader({ name: "Lumen", claim: "Two coins are named Lumen" }, linkOnly, { checks: true }), null, "a post that is only a link is no text");
  assert.equal(checkHeader({ name: "Lumen", claim: "Two coins are named Lumen" }, withText), null, "only with the checks setting");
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

test("evidence growth: a header stored before ev is not re-asked at restart; more evidence later is; a refused rewrite keeps the shown header", async () => {
  const s = setup({ answers: [{ name: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }, { name: "coffeezilla", claim: "Insiders sold their tokens" }] });
  const input = inputOf(s.card);
  s.h.headerOf(s.card, input); await s.h.pump();
  assert.equal(s.f.sent.length, 1);
  // as stored before this change: the basis has no ev, the hash was made without it
  // (under the current header rules: a header made under older rules is rewritten anyway, see the rules-version test)
  const legacy = { ...input.basis, v: HEADER_RULES_VERSION }; delete legacy.ev;
  const st = s.ids.story(s.card.sid);
  s.ids.setHeader(s.card.sid, { title: st.title, claim: st.claim, hash: headerHash(legacy), by: "model", basis: legacy, at: st.headerAt });
  s.c.t += MIN_GAP_S * 1000;
  const more = { ...input, basis: { ...input.basis, ev: (input.basis.ev ?? 0) + 2 } };
  s.h.headerOf(s.card, more); await s.h.pump();
  assert.equal(s.f.sent.length, 1, "legacy basis: the same story, not asked again");
  // written with ev: more evidence after 30 min is asked; the refused answer keeps the shown header
  s.ids.setHeader(s.card.sid, { title: st.title, claim: st.claim, hash: headerHash(input.basis), by: "model", basis: input.basis, at: Math.floor(s.c.t / 1000) - MIN_GAP_S });
  s.h.headerOf(s.card, more); await s.h.pump();
  assert.equal(s.f.sent.length, 2, "more evidence: asked again");
  assert.deepEqual(s.h.headerOf(s.card, more), { title: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }, "refused: the shown header stays");
  assert.equal(s.ids.story(s.card.sid).headerHash, headerHash(more.basis), "stored with the new basis: not asked again for it");
  assert.equal(s.ids.story(s.card.sid).headerAt, Math.floor(s.c.t / 1000) - MIN_GAP_S, "the text's own write time is kept: a re-save is not a fresh header");
  assert.equal(s.h.stats.rewriteKept, 1);
  s.db.close();
});

test("a refused rewrite keeps the shown header only when it still fits: not for coins it shares nothing with, not for a newer story update", async () => {
  const ans = () => [{ name: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }, { name: "coffeezilla", claim: "Insiders sold their tokens" }];
  // a basis sharing no coin, named thing or narrative with the shown header
  const s = setup({ answers: ans() });
  const input = inputOf(s.card);
  s.h.headerOf(s.card, input); await s.h.pump();
  s.c.t += MIN_GAP_S * 1000 + 1000;
  const other = { ...input, basis: { ...input.basis, mints: ["Zz1", "Zz2", "Zz3"], ents: ["somethingelse"], nids: [999] } };
  s.h.headerOf(s.card, other); await s.h.pump();
  assert.equal(s.f.sent.length, 2);
  assert.equal(s.ids.story(s.card.sid).headerBy, "refused:handle", "an unsupported header is not stored again with the new basis");
  assert.equal(s.h.headerOf(s.card, other), null);
  s.db.close();
  // a job for a newer story update: the old claim says the earlier one
  const t = setup({ answers: ans() });
  const tin = inputOf(t.card);
  t.h.headerOf(t.card, tin); await t.h.pump();
  t.c.t += MIN_GAP_S * 1000 + 1000;
  const upd = { ...tin, basis: { ...tin.basis, upd: 77 } };
  t.h.headerOf(t.card, upd); await t.h.pump();
  assert.equal(t.f.sent.length, 2, "a new update is asked for");
  assert.equal(t.ids.story(t.card.sid).headerBy, "refused:handle", "the refused update answer does not mark the update written under the old claim");
  assert.equal(t.h.stats.rewriteKept ?? 0, 0);
  t.db.close();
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

test("post ages: each post goes to the header writer with how long ago it was made; both instructions treat a post days old as background", () => {
  assert.deepEqual([ageText(T0 - 30, T0), ageText(T0 - 40 * 60, T0), ageText(T0 - 5 * 3_600, T0), ageText(T0 - 19 * 86_400, T0), ageText(null, T0), ageText(T0, null)], ["1 min", "40 min", "5 h", "19 d", null, null]);
  const card = wlfiCard();
  const posts = [{ handle: "a", text: "Insiders sold their tokens, per this thread about World Liberty Financial", at: T0 - 19 * 86_400 }, { handle: "b", text: "World Liberty Financial insiders sold again today, says the report", at: T0 - 600 }, { handle: "c", text: "no time on this World Liberty Financial post at all here" }];
  const input = headerInput(card, { refsOf: (m) => refs[m] ?? [], specific: () => true, postsOf: () => posts, nowS: T0 });
  assert.deepEqual(input.data.posts.map((p) => p.age ?? null), ["19 d", "10 min", null]);
  assert.equal(headerInput(card, { refsOf: (m) => refs[m] ?? [], specific: () => true, postsOf: () => posts }).data.posts.some((p) => "age" in p), false, "no clock: no ages");
  assert.equal(headerHash(input.basis), headerHash(headerInput(card, { refsOf: (m) => refs[m] ?? [], specific: () => true, postsOf: () => posts, nowS: T0 + 3_600 }).basis), "an age moving on never changes the hash (no rewrite)");
  assert.match(SYSTEM_TEXT, /7\. A post whose age is in days is background/);
  assert.match(LOCAL_SYSTEM_TEXT, /9\. A post whose age is in days \("19 d"\) is old news/);
  for (const s of [SYSTEM_TEXT, LOCAL_SYSTEM_TEXT]) assert.match(s, /\{text, line, quoted, age\}/);
});

test("Dec 4 header rules: a header written under older rules (no basis.v) is shown until it is rewritten once, after the gap; the new one carries its keys", async () => {
  const s = setup({ answers: [
    { name: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts", keys: ["Insiders sold"] },
    { name: "World Liberty Financial", claim: "Insiders reportedly sold their tokens", keys: ["Insiders", "sold their tokens", "not in it"] },
  ] });
  assert.equal(HEADER_RULES_VERSION, 2);
  const input = inputOf(s.card);
  s.h.headerOf(s.card, input); await s.h.pump();
  assert.deepEqual(s.h.headerOf(s.card, input), { title: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts", keys: ["Insiders sold"] }, "keys are stored and served");
  assert.equal(s.ids.story(s.card.sid).headerBasis.v, HEADER_RULES_VERSION);
  // as stored before Dec 4: the same basis without v and without keys
  const st = s.ids.story(s.card.sid);
  s.ids.setHeader(s.card.sid, { title: st.title, claim: st.claim, hash: st.headerHash, by: "model", basis: { ...input.basis }, at: st.headerAt });
  s.h.headerOf(s.card, input); await s.h.pump();
  assert.equal(s.f.sent.length, 1, "inside the gap: not asked yet");
  assert.deepEqual(s.h.headerOf(s.card, input), { title: "World Liberty Financial", claim: "Insiders sold their tokens, per the linked posts" }, "the old header is shown meanwhile");
  s.c.t += MIN_GAP_S * 1000;
  s.h.headerOf(s.card, input); await s.h.pump();
  assert.equal(s.f.sent.length, 2, "older rules: asked once more");
  assert.deepEqual(s.h.headerOf(s.card, input), { title: "World Liberty Financial", claim: "Insiders reportedly sold their tokens", keys: ["Insiders", "sold their tokens"] }, "a key not in the claim is dropped");
  s.c.t += MIN_GAP_S * 1000;
  s.h.headerOf(s.card, input); await s.h.pump();
  assert.equal(s.f.sent.length, 2, "rewritten under the new rules: not asked again");
  s.db.close();
});

test("Dec 4 thin header: short and plain, the count only for a group", () => {
  const one = { key: "m:x", kind: "coin", coinsN: 1, subject: { title: "Dolly" }, coins: [rowOf("x", { name: "Dolly" })] };
  const many = { key: "n:5", kind: "narrative", coinsN: 3, subject: { title: "Dolly" }, coins: ["a", "b", "c"].map((m) => rowOf(m, { name: "Dolly" })) };
  for (const [card, claim] of [[one, "No story yet"], [many, "3 coins, no story yet"]]) {
    const h = thinHeader(card, headerInput(card, { postsOf: () => [] }));
    assert.deepEqual([h.title, h.claim], ["Dolly", claim]);
  }
});
