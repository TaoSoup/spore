// Story continuations (NARRATIVE_CONTINUE, docs/STORY-CONTINUE-SPEC.md stage 2): per coin, older stories its own words
// carry are recalled (lib/narr-recall.mjs) and offered in the uncached tail of the narratives block (the snapshot's
// bytes and both cache breakpoints unchanged), as offered ids, titles and kinds; every variant of the instructions
// carries the three-answer rule once; one guard (continueGuard) decides a join to an OLD story wherever an answer
// becomes an outcome or is filed (the store path, #outcomeOf for the quorum's two reads, the title merge, #agree's
// re-check); health counts it. Off: requests, rows and health exactly as before. A fake client and a fake clock: no
// network, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, NARR_ACTIVE, QUORUM_STALE_MS, QUORUM_FILL_MS, CONTINUE_SECTION, KIND_SECTION, SYSTEM_TEXT, SYSTEM_TEXT_BATCH, systemTextOf, buildRequest, userText, titleKey, applyTagRules } from "../lib/narrtags.mjs";
import { NarrRecall, RECALL_MAX } from "../lib/narr-recall.mjs";
import { Q } from "../lib/quorum.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";
import { splitModels } from "./helpers/roles.mjs";
/** A tagger whose first reads name DEFAULT_MODEL and careful reads cfg.model, so the fake client can tell them apart. */
const NT = (o) => splitModels(new NarrTags(o));

const H = 3_600, NO_LINE = { subject: "", happened: "", keys: [] };
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const listed = (req) => userText(req.messages[0]).split("<narratives>\n")[1].split("\n</narratives>")[0].split("\n").map((l) => Number(l.split(" | ")[0]));
const none = (n) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE });
const existing = (n, id, o = {}) => ({ n, kind: "existing", id, title: "", theme: "other", retitle: "", line: NO_LINE, ...o });
const fresh = (n, title, o = {}) => ({ n, kind: "new", id: 0, title, theme: "animals", retitle: "", line: NO_LINE, ...o });
const CAREFUL = "careful-model";
const roleOf = (req) => (req.model === CAREFUL ? "C" : req.output_config.format.schema.properties.group ? "A" : "B");
/** A client answering each coin by `answer(role, coin, req)`; records every request. */
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => {
    const role = roleOf(req);
    calls.push({ role, req });
    f.during?.(role, req);
    const body = { coins: sentCoins(req).map((c) => answer(role, c, req) ?? none(c.n)) };
    if (role === "A") body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } } });
  f.calls = calls;
  f.of = (role) => calls.filter((c) => c.role === role).map((c) => c.req);
  return f;
}
const coin = (mint, name, description = null, o = {}) => ({ mint, name, symbol: mint.toUpperCase(), description, website: null, twitter: null, post: null, parent: null, asks: 0, ...o });
const WINSTON = "winston the viral reddit cat";
/** #1 Winston (filed 80 h ago; `kind`: with its kind), then `newer` stories filed since, the most recent last. */
function seed(store, { newer = NARR_ACTIVE, kind = true, nowS = T0 } = {}) {
  store.narrAdd({ title: WINSTON, theme: "animals", key: titleKey(WINSTON), at: nowS - 80 * H, ...(kind ? { kind: "animal", about: "Winston" } : null) });
  for (let i = 1; i <= newer; i++) store.narrAdd({ title: `quiet story ${i}`, theme: "other", key: `quiet story ${i}`, at: nowS - H + i });
}
function engineOn(store, client, { recall = true, kind = true, clock = fakeClock(T0 * 1000) } = {}) {
  const idx = recall ? new NarrRecall().load(store.narrAll()) : null;
  return { e: new TagEngine({ store, clientFactory: client, perMin: 600, kind, recall: idx, now: clock.now, log: quiet }), idx, clock };
}

test("the rule: CONTINUE_SECTION once in every variant of the instructions (plain, pictures, refs, both, batch, kind) when on; not a byte when off", () => {
  for (const pictures of [false, true]) for (const refs of [false, true]) for (const batch of [false, true]) for (const kind of [false, true]) {
    const off = systemTextOf({ pictures, refs, batch, kind }), on = systemTextOf({ pictures, refs, batch, kind, cont: true });
    assert.equal(off.includes("STORIES CONTINUE"), false);
    assert.equal(on.split(CONTINUE_SECTION).length, 2, JSON.stringify({ pictures, refs, batch, kind }));
    assert.equal(on.replace(CONTINUE_SECTION, "\n\nTITLES\n"), off, "the rule is the only change");
    assert.ok(on.indexOf("STORIES CONTINUE") < on.indexOf("\n\nTITLES\n"));
    if (kind) assert.ok(on.includes(KIND_SECTION));
    if (batch) assert.ok(on.endsWith(SYSTEM_TEXT_BATCH));
  }
  assert.equal(systemTextOf(), SYSTEM_TEXT);
  // the owner chose one story per subject (Nov 30): later developments AND other events of the same subject join it; standing figures keep one story per affair; a different subject with the same name is new
  assert.ok(/SAME specific subject as that story/.test(CONTINUE_SECTION) && /another event around that subject/.test(CONTINUE_SECTION) && /Except standing public figures/.test(CONTINUE_SECTION) && /DIFFERENT subject/.test(CONTINUE_SECTION) && /Winston Churchill/.test(CONTINUE_SECTION));
  // buildRequest without `cont` / `recalled`: no byte changes
  const coins = [coin("a1", "Alpha")], narratives = [{ id: 1, title: "x story", theme: "other" }];
  assert.deepEqual(buildRequest({ coins, narratives, fresh: [] }), buildRequest({ coins, narratives, fresh: [], recalled: null, cont: false }));
  assert.deepEqual(buildRequest({ coins, narratives, fresh: [] }), buildRequest({ coins, narratives, fresh: [], recalled: [] }));
});

test("offering: an old story outside the list is recalled by the coin's own words into the uncached tail; the snapshot block, both breakpoints and the offered set as the rule says", async () => {
  const store = new MemoryTagStore();
  seed(store);
  const client = fakeClient((role, c) => (/winston/i.test(c.name) ? existing(c.n, 1, { nk: "animal", about: "Winston" }) : /luna/i.test(c.name) ? existing(c.n, 1) : null));
  const { e, idx, clock } = engineOn(store, client);
  const plain = fakeClient(() => null), off = new TagEngine({ store: new MemoryTagStore(), clientFactory: plain, perMin: 600, kind: true, now: clock.now, log: quiet });
  seed(off.store);
  const coins = [coin("w1", "RIP Winston", "farewell to the reddit cat"), coin("l1", "Luna", "our shelter kitty luna")];
  const r = await e.tag(coins);
  await off.tag(coins);
  assert.ok(r.ok);
  const req = client.calls[0].req, offReq = plain.calls[0].req, user = req.messages[0].content;
  assert.equal(listed(req).includes(1), true);
  assert.ok(user[0].cache_control && !user[0].text.includes("\n1 | "), "the cached snapshot does not hold #1");
  assert.equal(user[0].text, offReq.messages[0].content[0].text, "the snapshot's bytes are those without recall");
  assert.ok(user[1].text.startsWith(`\n1 | animals | ${WINSTON} [animal: Winston] [older]\n</narratives>`), "recalled, in the uncached tail, marked [older]");
  assert.ok(!user[1].cache_control && req.system[0].cache_control, "both breakpoints where they were");
  assert.ok(req.system[0].text.includes("STORIES CONTINUE") && !offReq.system[0].text.includes("STORIES CONTINUE"));
  // w1 (recalled for it, its text carries winston and reddit) joins the old story; l1 (not recalled for it) does not
  assert.deepEqual([r.done.get("w1"), r.done.get("l1")], [1, null]);
  assert.deepEqual(e.cstats, { requestsWithRecall: 1, recalledLines: 1, recalledBytes: e.lastOffer.recalledBytes, coinsWithRecall: 1, recalledJoins: 1, contRefused: 1, oldJoins: 1, lastRefused: "not_recalled" });
  assert.deepEqual(e.lastOffer.recalled, [1]);
  assert.deepEqual([...e.lastOffer.recalledFor.get("w1")], [1]);
  assert.equal(idx.lastAt(1), T0, "the index follows the filing (narrTouch)");
  // off: #1 is never offered; its id is not accepted
  assert.equal(listed(offReq).includes(1), false);
});

test("the guard on the store path: an OLD listed story needs an anchor in the coin's text and no umbrella; a recent one stands; a new title merging into an old story is checked too", async () => {
  const store = new MemoryTagStore();
  seed(store, { newer: 3 }); // #1 is in the list, but old
  store.narrAdd({ title: "elon musk tariff remarks", theme: "politics", key: titleKey("elon musk tariff remarks"), at: T0 - 90 * H, kind: "person", about: "Elon Musk" }); // #5
  const client = fakeClient((role, c) => ({ k1: existing(c.n, 1), w1: existing(c.n, 1), m1: existing(c.n, 5), q1: existing(c.n, 2), k2: fresh(c.n, WINSTON) }[c.symbol.toLowerCase()] ?? null));
  const { e } = engineOn(store, client);
  const r = await e.tag([coin("k1", "Kitty", "a sad day for cats"), coin("w1", "Winston Forever", "the reddit legend"), coin("m1", "Musk Tariff", "elon tariff remarks again"), coin("q1", "Quiet", "nothing alike"), coin("k2", "Kitty Two", "another sad cat day")]);
  assert.deepEqual(["k1", "w1", "m1", "q1", "k2"].map((m) => r.done.get(m)), [null, 1, null, 2, null]);
  assert.deepEqual([e.cstats.contRefused, e.cstats.oldJoins, e.cstats.recalledJoins], [3, 1, 0]);
  assert.equal(e.stats.forcedNone, 0, "the empty-coin guard's count is its own");
  assert.equal(store.narrCount(), 5, "no narrative made for the refused merge");
});

test("a recalled story without a kind is asked for it and heals; the empty-coin guard reads the recalled title; RECALL_MAX caps the lines; a new story enters the index", async () => {
  const store = new MemoryTagStore();
  seed(store, { kind: false });
  for (let i = 0; i < 20; i++) store.narrAdd({ title: `vorn${String.fromCharCode(97 + i)} saga`, theme: "other", key: `vorn${String.fromCharCode(97 + i)} saga`, at: T0 - 100 * H });
  const client = fakeClient((role, c) => (c.symbol === "W1" ? existing(c.n, 1, { nk: "animal", about: "Winston" }) : c.symbol === "W2" ? existing(c.n, 1) : c.symbol === "Z1" ? fresh(c.n, "zorblax saga", { nk: "meme_character", about: "Zorblax" }) : null));
  const { e, idx, clock } = engineOn(store, client);
  const r = await e.tag([coin("w1", "RIP Winston", "farewell to the reddit cat"), coin("w2", "Winston", null), coin("z1", "Zorblax", "the zorblax saga begins")]);
  const tail = r.ok && client.calls[0].req.messages[0].content[1].text;
  assert.ok(tail.includes(`1 | animals | ${WINSTON} [kind ?]`));
  assert.deepEqual([r.done.get("w1"), r.done.get("w2")], [1, null], "w1's own text names the old story; w2 is only a name: an old story needs text beyond the name (name_only)");
  assert.equal(sentCoins(client.calls[0].req)[1].no_text, true);
  assert.deepEqual([store.narrGet(1).kind, store.narrGet(1).about], ["animal", "Winston"], "healed");
  assert.equal(idx.narr.get(1).about, "Winston", "the index too");
  const z = r.done.get("z1");
  assert.ok(z > 1 && idx.recall(coin("z9", "Zorblax")).includes(z), "a story made here is recalled from now on");
  // 20 coins each recalling its own old story: at most RECALL_MAX lines
  const many = Array.from({ length: 20 }, (_, i) => coin(`v${i}`, `Vorn${String.fromCharCode(97 + i)}`, null));
  clock.t += 60_000;
  await e.tag(many);
  assert.equal(e.lastOffer.recalled.length, RECALL_MAX);
  assert.equal([...e.lastOffer.recalledFor.values()].reduce((s, x) => s + x.size, 0), RECALL_MAX, "a coin past the cap has nothing recalled for it");
});

test("RECALL_MAX is filled by rank across the coins: a coin last in a full batch keeps its best recall, whatever its place (the two quorum reads batch differently)", async () => {
  const store = new MemoryTagStore();
  seed(store);
  const w = (i, j) => `vorn${String.fromCharCode(97 + i)}${String.fromCharCode(97 + j)}`;
  for (let i = 0; i < 15; i++) for (let j = 0; j < 3; j++) store.narrAdd({ title: `${w(i, j)} saga`, theme: "other", key: `${w(i, j)} saga`, at: T0 - 100 * H });
  const zorb = store.narrAdd({ title: "zorblax saga", theme: "other", key: "zorblax saga", at: T0 - 100 * H });
  const client = fakeClient(() => null);
  const { e, clock } = engineOn(store, client);
  const busy = Array.from({ length: 15 }, (_, i) => coin(`b${i}`, `Busy ${i}`, `${w(i, 0)} ${w(i, 1)} ${w(i, 2)}`)), z = coin("z1", "Zorblax", "the zorblax saga");
  for (const coins of [[...busy, z], [z, ...busy]]) {
    await e.tag(coins);
    clock.t += 60_000;
    const lo = e.lastOffer;
    assert.equal(lo.recalled.length, RECALL_MAX);
    assert.deepEqual([...lo.recalledFor.get("z1")], [zorb], "offered its story at either end of the batch");
    assert.ok(busy.every((c) => lo.recalledFor.get(c.mint)?.size === 1), "every coin its best recall first");
    assert.deepEqual([...lo.recalledFor.keys()], coins.map((c) => c.mint), "kept in coin order");
  }
  // fewer coins: the second and third ranks fill what is left
  await e.tag(busy.slice(0, 4));
  assert.deepEqual([e.lastOffer.recalled.length, [...e.lastOffer.recalledFor.values()].map((s) => s.size)], [12, [3, 3, 3, 3]]);
});

// ---------------------------------------------------------------- NarrTags (the quorum, #agree, health, off)
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, name, description) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, tracked: true }); m.mints.set(mint, { name, symbol: mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description, twitter: null, website: null }); return mint; };
  return m;
}
const BATCH_ON = { on: true, size: 16, carefulBuyers: 25, carefulAfterS: 1800 };
function scene({ cont = true, kind = true, live = cont === true, newer = NARR_ACTIVE, answer, extra = null, before = null } = {}) {
  const model = fakeModel(), db = new Db(":memory:"), clock = fakeClock(T0 * 1000), client = fakeClient(answer);
  applyTagRules(db, quiet); // what the tagger does at start, done first: the rules version stored, nothing left to clear
  seed(db, { newer }); // before the tagger: its index is read at start
  before?.(db);
  model.add("w1", "RIP Winston", "farewell to the reddit cat");
  const cfg = { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, quorum: { on: true }, kind, ...(live ? { live: true } : null), ...(cont == null ? null : { continue: cont }), ...extra };
  const t = NT({ model, db, cfg, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
  const run = async () => { t.offer("w1", 30, { hot: true, group: null }); clock.t += 1_000; await t.pump(); clock.t += QUORUM_STALE_MS; await t.pump(); for (let i = 0; i < 4; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); } };
  return { t, db, clock, client, model, run };
}
const winstonAll = (role, c) => (/winston/i.test(c.name) ? existing(c.n, 1) : null);

test("NarrTags on: one index shared by the quick, second and careful reads; both quorum reads are offered the recalled story and agree; filed; health counts", async () => {
  const { t, db, client, run } = scene({ answer: winstonAll });
  assert.ok(t.recall && t.engine.recall === t.recall && t.quick.recall === t.recall && t.qb.recall === t.recall);
  await run();
  for (const role of ["A", "B"]) {
    const reqs = client.of(role);
    assert.equal(reqs.length, 1, role);
    assert.ok(listed(reqs[0]).includes(1) && reqs[0].system[0].text.includes("STORIES CONTINUE"), role);
  }
  assert.deepEqual([t.tagOf("w1")?.id, db.tagGet("w1").qs], [1, Q.AGREED]);
  const h = t.snapshot().continue;
  assert.deepEqual({ ...h, index: null }, { on: true, requestsWithRecall: 2, recalledLines: 2, coinsWithRecall: 2, recalledJoins: 2, contRefused: 0, oldJoins: 2, agreeRefused: 0, agreeOld: 1, lastRefused: null, index: null });
  assert.equal(h.index.narratives, NARR_ACTIVE + 1);
  assert.equal(t.recall.lastAt(1), T0 + QUORUM_STALE_MS / 1000 + 1, "#agree's touch reaches the index");
  t.stop();
});

test("#agree re-checks before filing: a coin whose text lost the story's words between the reads is filed as none (agreed), counted", async () => {
  const { t, db, client, model, run } = scene({ answer: winstonAll });
  client.during = (role) => { if (role === "B") { model.mints.get("w1").name = "Farewell"; model.meta.get("w1").description = "a sad day"; } };
  await run();
  assert.deepEqual([t.tagOf("w1"), db.tagGet("w1").narrativeId, db.tagGet("w1").qs], [null, null, Q.AGREED]);
  const h = t.snapshot().continue;
  assert.deepEqual([h.agreeRefused, h.contRefused, h.recalledJoins], [1, 1, 2]);
  t.stop();
});

/** Pumps until the careful read of an unsure coin has been sent (it waits CAREFUL_WAIT_MS alone). */
async function untilCareful(t, clock) { for (let i = 0; i < 12; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); } }

test("the quorum's reads disagree: the careful read of the unsure coin is offered the recalled story for it and files it there through the guard; counted", async () => {
  // A joins #1 (recalled), B answers none: unsure, sent to the careful read, which joins #1 too
  const { t, db, client, clock, run } = scene({ answer: (role, c) => (/winston/i.test(c.name) && role !== "B" ? existing(c.n, 1) : null) });
  await run();
  assert.equal(db.tagGet("w1").qs === Q.UNSURE || db.tagGet("w1").qs === Q.CAREFUL, true);
  await untilCareful(t, clock);
  const C = client.of("C");
  assert.equal(C.length, 1, "one careful read");
  assert.ok(C[0].messages[0].content[1].text.includes(`\n1 | animals | ${WINSTON}`), "recalled for it, in the uncached tail");
  assert.ok(C[0].system[0].text.includes("STORIES CONTINUE"));
  assert.deepEqual([db.tagGet("w1").narrativeId, db.tagGet("w1").qs, t.tagOf("w1")?.id], [1, Q.CAREFUL, 1]);
  assert.deepEqual([...t.engine.lastOffer.recalledFor.get("w1")], [1]);
  assert.deepEqual([t.engine.cstats.recalledJoins, t.engine.cstats.oldJoins, t.engine.cstats.contRefused], [1, 1, 0]);
  const h = t.snapshot().continue;
  assert.deepEqual([h.requestsWithRecall, h.recalledJoins, h.contRefused], [3, 2, 0], "A joined, B none, C joined");
  t.stop();
});

test("the careful read of an unsure coin names an OLD listed story its text has no word of: refused by the guard on the careful path, filed as none", async () => {
  // #1 is in the list (3 newer stories only) but old; the coin's text carries none of its words
  const { t, db, client, clock, model } = scene({ newer: 3, answer: (role, c) => (c.symbol === "K1" ? (role === "B" ? fresh(c.n, "sad kitty day", { nk: "animal", about: "a cat" }) : existing(c.n, 1)) : null) });
  model.add("k1", "Kitty", "a sad day for cats");
  t.offer("k1", 30, { hot: true, group: null }); clock.t += 1_000; await t.pump(); clock.t += QUORUM_STALE_MS; await t.pump();
  assert.equal(db.tagGet("k1").qs, Q.UNSURE, "A's join refused (none) against B's new title: unsure");
  await untilCareful(t, clock);
  const C = client.of("C");
  assert.equal(C.length, 1);
  assert.ok(listed(C[0]).includes(1) && !C[0].messages[0].content[1]?.text?.includes(`\n1 | animals`), "listed, not recalled");
  assert.deepEqual([db.tagGet("k1").narrativeId, db.tagGet("k1").qs, t.tagOf("k1")], [null, Q.CAREFUL, null]);
  assert.deepEqual([t.engine.cstats.contRefused, t.engine.cstats.lastRefused], [1, "no_anchor"]);
  t.stop();
});

test("off: NARRATIVE_CONTINUE off, absent, on without the kind or on without live stories: no index, the engines' requests carry no recall or rule, health has no continue field", async () => {
  const jsons = [];
  for (const [cont, kind, live] of [[null, true, false], [false, true, false], [true, false, true], [true, true, false]]) {
    const { t, client, run } = scene({ cont, kind, live, answer: winstonAll });
    assert.deepEqual([t.recall, t.engine.recall, t.quick.recall, t.qb.recall], [null, null, null, null]);
    await run();
    for (const { req } of client.calls) { assert.equal(listed(req).includes(1), false); assert.equal(req.system[0].text.includes("STORIES CONTINUE"), false); }
    assert.equal(t.tagOf("w1"), null, "#1 was never offered: the answer is not accepted");
    assert.equal("continue" in t.snapshot(), false);
    if (kind) jsons.push(JSON.stringify(t.snapshot()));
    t.stop();
  }
  assert.equal(jsons[0], jsons[1], "off with or without the setting given: the same health");
  assert.equal(jsons[0], jsons[2], "on without live stories is off: the same health");
});

test("seenOnPage (NARRATIVE_LIVE) makes a story live for the guard: not OLD while it is listed", () => {
  const db = new MemoryTagStore();
  seed(db, { newer: 2 });
  const clock = fakeClock(T0 * 1000);
  const nt = NT({ model: { coins: new Map() }, db, cfg: { on: true, model: DEFAULT_MODEL, dailyUsd: 1, kind: true, live: true, continue: true }, clientFactory: fakeClient(() => null), now: clock.now, log: quiet });
  assert.equal(nt.recall.isOld(1, T0), true);
  nt.seenOnPage([1]);
  assert.equal(nt.recall.isOld(1, T0), false);
  nt.stop();
});

for (const [name, make] of [["Db", () => new Db(":memory:")], ["MemoryTagStore", () => new MemoryTagStore()]]) {
  test(`${name}: narrAll gives every narrative for the recall index (title, about, kind, made, last filed, last listed), oldest id first`, () => {
    const s = make();
    s.narrAdd({ title: "zorblax saga", theme: "other", key: "zorblax saga", at: T0 });
    s.narrAdd({ title: WINSTON, theme: "animals", key: titleKey(WINSTON), at: T0 + 5, kind: "animal", about: "Winston" });
    s.narrTouch(1, T0 + 9); s.narrLive([2], T0 + 20);
    assert.deepEqual(s.narrAll(), [
      { id: 1, title: "zorblax saga", about: null, kind: null, created: T0, seen: T0 + 9, liveAt: null, kindAt: null },
      { id: 2, title: WINSTON, about: "Winston", kind: "animal", created: T0 + 5, seen: T0 + 5, liveAt: T0 + 20, kindAt: T0 + 5 },
    ]);
    s.close?.();
  });
}

test("NARRATIVE_ANSWER_CHECKS: on refuses a join to a day-old live story without the coin's own words and drops a line that copies an offered title; shadow only counts; off as before", async () => {
  const CEO = "nvidia reinstates jensen huang as ceo";
  const copy = { subject: "leather jacket", happened: "nvidia reinstates jensen huang as ceo", keys: [] };
  const run = async (answerChecks) => {
    const store = new MemoryTagStore();
    seed(store, { newer: 3 });
    const ceo = store.narrAdd({ title: CEO, theme: "tech", key: titleKey(CEO), at: T0 - 30 * H, kind: "person", about: "Jensen Huang" }); // #5: a day old
    store.narrTouch(ceo, T0 - H); // filed an hour ago: not OLD
    store.narrAdd({ title: "fresh cat story here", theme: "animals", key: "fresh cat story here", at: T0 - 2 * H }); // #6: two hours old
    const client = fakeClient((role, c) => ({ b1: existing(c.n, ceo), j1: existing(c.n, ceo), f1: existing(c.n, 6, { line: copy }), r1: existing(c.n, 6, { line: { subject: "fresh cat", happened: "a fresh cat story here", keys: [] } }) }[c.symbol.toLowerCase()] ?? null));
    const idx = new NarrRecall().load(store.narrAll());
    const clock = fakeClock(T0 * 1000);
    const e = new TagEngine({ store, clientFactory: client, perMin: 600, kind: true, recall: idx, answerChecks, now: clock.now, log: quiet });
    const r = await e.tag([coin("b1", "Leather Jacket", "the famous leather outfit everyone wants"), coin("j1", "Jensen CEO", "jensen huang back at nvidia"), coin("f1", "Leather Jacket Two", "the jacket is back"), coin("r1", "Fresh Cat", "a fresh cat story here")]);
    return { e, r, store, ceo };
  };
  const on = await run("on");
  assert.deepEqual(["b1", "j1", "f1", "r1"].map((m) => on.r.done.get(m)), [null, on.ceo, 6, 6], "the bare coin is refused; own words join; a story under a day old takes any coin");
  assert.equal(on.store.tagGet("f1").line?.dropped, true, "the copied title line is dropped, the tag stands");
  assert.equal(on.store.tagGet("r1").line?.happened, "a fresh cat story here");
  assert.deepEqual([on.e.astats.agedRefused, on.e.astats.agedWould, on.e.astats.copyDropped, on.e.astats.copyWould], [1, 0, 1, 0]);
  assert.deepEqual(on.e.astats.last.map((x) => [x.kind, x.mint]).sort(), [["agedRefused", "b1"], ["copyDropped", "f1"]]);
  const sh = await run("shadow");
  assert.deepEqual(["b1", "j1", "f1", "r1"].map((m) => sh.r.done.get(m)), [sh.ceo, sh.ceo, 6, 6]);
  assert.equal(sh.store.tagGet("f1").line?.happened, copy.happened);
  assert.deepEqual([sh.e.astats.agedRefused, sh.e.astats.agedWould, sh.e.astats.copyDropped, sh.e.astats.copyWould], [0, 1, 0, 1]);
  const off = await run(undefined);
  assert.deepEqual(["b1", "j1", "f1", "r1"].map((m) => off.r.done.get(m)), [off.ceo, off.ceo, 6, 6]);
  assert.equal(off.e.answerChecks, "off");
  assert.deepEqual([off.e.astats.agedWould, off.e.astats.copyWould, off.e.astats.last.length], [0, 0, 0]);
});

test("NarrTags NARRATIVE_ANSWER_CHECKS: every engine gets the mode (needs the index); #agree re-checks a day-old live story on the coin's words; health answerChecks; absent when off", async () => {
  const recent = (db) => db.narrTouch(1, T0 - H); // Winston: made 80 h ago, filed an hour ago: aged, not OLD
  const on = scene({ answer: winstonAll, extra: { answerChecks: "on" }, before: recent });
  assert.deepEqual([on.t.answerChecks, on.t.engine.answerChecks, on.t.quick.answerChecks, on.t.qb.answerChecks], ["on", "on", "on", "on"]);
  on.client.during = (role) => { if (role === "B") { on.model.mints.get("w1").name = "Farewell"; on.model.meta.get("w1").description = "a sad day"; } };
  await on.run();
  assert.deepEqual([on.t.tagOf("w1"), on.db.tagGet("w1").narrativeId], [null, null], "the words left between the reads: refused at #agree");
  const h = on.t.snapshot().answerChecks;
  assert.deepEqual([h.mode, h.agedRefused, h.agedWould, h.copyDropped, h.copyWould], ["on", 1, 0, 0, 0]);
  on.t.stop();
  const sh = scene({ answer: winstonAll, extra: { answerChecks: "shadow" }, before: recent });
  sh.client.during = (role) => { if (role === "B") { sh.model.mints.get("w1").name = "Farewell"; sh.model.meta.get("w1").description = "a sad day"; } };
  await sh.run();
  assert.equal(sh.t.tagOf("w1")?.id, 1, "shadow: filed as before");
  assert.deepEqual([sh.t.snapshot().answerChecks.agedRefused, sh.t.snapshot().answerChecks.agedWould], [0, 1]);
  sh.t.stop();
  const off = scene({ answer: winstonAll, before: recent });
  await off.run();
  assert.equal(off.t.answerChecks, "off");
  assert.equal("answerChecks" in off.t.snapshot(), false);
  off.t.stop();
  const noIdx = scene({ cont: false, answer: winstonAll, extra: { answerChecks: "on" } });
  assert.equal(noIdx.t.answerChecks, "off", "no recall index: off");
  noIdx.t.stop();
});

test("NARRATIVE_ANSWER_CHECKS on with the quorum: both reads refuse a bare coin's join to a day-old live story alike, agreed none with no careful read; counted once", async () => {
  // the model answers Winston for w1 whatever its text; its own text says nothing of Winston
  const s = scene({ answer: (role, c) => (c.mint === "w1" || /farewell/i.test(c.name) ? existing(c.n, 1) : null), newer: 3, extra: { answerChecks: "on" }, before: (db) => db.narrTouch(1, T0 - H) }); // Winston in the list: no words to recall it by
  s.model.mints.get("w1").name = "Farewell";
  s.model.meta.get("w1").description = "a sad day for all of us";
  await s.run();
  assert.deepEqual([s.t.tagOf("w1"), s.db.tagGet("w1").narrativeId, s.db.tagGet("w1").qs], [null, null, Q.AGREED]);
  assert.equal(s.client.of("C").length, 0, "no disagreement, no careful read");
  const h = s.t.snapshot().answerChecks;
  assert.deepEqual([h.agedRefused, h.agedWould], [1, 0], "one coin, one story: counted once");
  s.t.stop();
});

test("NARRATIVE_ANSWER_CHECKS on: a line its picture grounds is counted (copyPicture), never dropped", async () => {
  const png = () => { const b = Buffer.alloc(45, 7); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "latin1"); b.writeUInt32BE(256, 16); b.writeUInt32BE(256, 20); return b; };
  const CEO = "nvidia reinstates jensen huang as ceo";
  const store = new MemoryTagStore();
  seed(store, { newer: 3 });
  const ceo = store.narrAdd({ title: CEO, theme: "tech", key: titleKey(CEO), at: T0 - 2 * H, kind: "person", about: "Jensen Huang" }); // under a day old
  const line = { subject: "Jensen Huang", happened: "Nvidia reinstates Jensen Huang as CEO", keys: [] };
  const client = fakeClient((role, c) => (c.symbol === "PIC" ? existing(c.n, ceo, { line }) : null));
  const e = new TagEngine({ store, clientFactory: client, perMin: 600, kind: true, pictures: true, recall: new NarrRecall().load(store.narrAll()), answerChecks: "on", now: fakeClock(T0 * 1000).now, log: quiet });
  const r = await e.tag([coin("pic", "Big News", null, { picture: png() })]);
  assert.equal(r.done.get("pic"), ceo);
  assert.equal(store.tagGet("pic").line?.happened, line.happened, "kept");
  assert.deepEqual([e.astats.copyPicture, e.astats.copyDropped], [1, 0]);
});
