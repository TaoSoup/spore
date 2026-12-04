// Topic tags (TOPIC_TAGS, docs/THEME-CARDS-SPEC.md Stage 1; lib/topics.mjs, lib/narrtags.mjs): the cleaning and key
// folding; every read asks for `topics` (one TOPICS section inserted once, the schema field, the allowance) and stores
// them per coin, a "none" answer too, a re-read replacing them, the quorum's first read too, its second read never
// asked; the topics-only re-ask of page coins read before the switch (local model only, 12 coins a request, 20 requests
// an hour, never on Claude); off = not a byte of any prompt, schema or stored row changes. Fakes only: no network, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTopic, cleanTopics, topicKey, TOPICS_VERSION } from "../lib/topics.mjs";
import {
  NarrTags, TagEngine, MemoryTagStore, buildRequest, systemTextOf, schemaOf, readReply, userText,
  SYSTEM_TEXT, KIND_SECTION, TOPICS_SECTION, TOPICS_ONLY_TEXT, REPLY_SCHEMA, REPLY_SCHEMA_REFS, REPLY_SCHEMA_KIND, REPLY_SCHEMA_BATCH, REPLY_SCHEMA_BATCH_REFS_KIND,
  OUT_PER_COIN_TOPICS, TOPICS_REASK_BATCH, TOPICS_REASK_PER_HOUR, buildTopicsRequest,
} from "../lib/narrtags.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const LOCAL = "gemma4:12b";
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const reply = (body, local = false) => ({ ...(local ? { model: LOCAL, local: true } : null), stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const entry = (n, o = {}) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: { subject: "", happened: "", keys: [] }, ...o });
const coin = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), description: "a coin about hanukkah", website: null, twitter: null, post: null, parent: null, asks: 0, ...o });
function fake(answer) {
  const calls = [];
  let made = 0;
  const f = async () => { made++; return { messages: { create: async (req, opts) => { calls.push({ req, opts }); return answer(req, calls.length); } } }; };
  f.calls = calls; f.made = () => made;
  return f;
}
const bothStores = () => [["memory", new MemoryTagStore()], ["sqlite", new Db(":memory:")]];
const ALL = [false, true];

// ---------------------------------------------------------------- lib/topics.mjs
test("cleaning: case and NFKC, letters digits spaces hyphens only, at most 2 words and 24 characters, at most 3 tags, one per key; [] for nothing usable, null for no list", () => {
  assert.equal(cleanTopic("  HANUKKAH "), "hanukkah");
  assert.equal(cleanTopic("Ｊｅｗｉｓｈ"), "jewish", "NFKC folds full-width letters");
  assert.equal(cleanTopic("elon_musk!!"), "elon musk", "other characters become spaces");
  assert.equal(cleanTopic("don't"), "dont", "an apostrophe is taken out");
  assert.equal(cleanTopic("-post-quantum-"), "post-quantum", "hyphens kept inside a word, trimmed at its ends");
  assert.equal(cleanTopic("united states of america"), "united states", "at most 2 words");
  assert.equal(cleanTopic("supercalifragilistic expialidocious"), "supercalifragilistic", "the last word goes past 24 characters");
  assert.equal(cleanTopic("a".repeat(25)), "", "one word past 24 characters is no tag");
  assert.equal(cleanTopic("🕎 ✡"), "", "no letter or digit: nothing");
  assert.equal(cleanTopic(42), "");
  assert.equal(cleanTopic("ханука"), "ханука", "other scripts are letters too");
  assert.deepEqual(cleanTopics(["Memes", "memes", "MEME", "Post-Quantum", "post quantum", "cats", "x"]), ["memes", "post-quantum", "cats"], "one per key, first spelling kept, at most 3");
  assert.deepEqual(cleanTopics(["hanukkah", "jewish", "holiday", "rabbi"]), ["hanukkah", "jewish", "holiday"]);
  assert.deepEqual(cleanTopics(["", "!!", null, 7]), []);
  assert.deepEqual(cleanTopics([]), []);
  assert.equal(cleanTopics(undefined), null);
  assert.equal(cleanTopics("jewish"), null, "a string is not a list");
});

test("key folding: a trailing plural s dropped when 3+ characters are left and it follows a letter; hyphens and spaces alike", () => {
  assert.equal(topicKey("memes"), "meme");
  assert.equal(topicKey("cats"), "cat");
  assert.equal(topicKey("Cats"), "cat");
  assert.equal(topicKey("gas"), "gas", "the singular would be 2 letters");
  assert.equal(topicKey("90s"), "90s", "not after a digit");
  assert.equal(topicKey("internet cats"), "internet cat", "the tag's trailing s");
  assert.equal(topicKey("post-quantum"), topicKey("post quantum"));
  assert.equal(topicKey("post-quantum"), "post quantum");
  assert.equal(topicKey("!!"), "");
});

// ---------------------------------------------------------------- the request
test("off: not a byte of any instructions, schema or request changes (every variant: pictures, named things, batch, kind, continuations)", () => {
  const coins = [coin("a"), coin("b", { description: null })];
  for (const pictures of ALL) for (const refs of ALL) for (const batch of ALL) for (const kind of ALL) for (const cont of ALL) {
    const v = { pictures, refs, batch, kind, cont };
    const t = systemTextOf(v);
    assert.equal(systemTextOf({ ...v, topics: false }), t, JSON.stringify(v));
    assert.equal(t.includes("TOPICS") || t.includes("topics"), false, JSON.stringify(v));
    assert.equal(schemaOf({ refs, batch, kind, topics: false }), schemaOf({ refs, batch, kind }), "the very same schema object");
    assert.equal(JSON.stringify(schemaOf({ refs, batch, kind })).includes("topics"), false);
    const args = { coins, narratives: [{ id: 1, title: "one", theme: "ai" }], fresh: [], pictures, refs, things: [], batch: batch ? { hint: null, page: [] } : null, kind, cont, recalled: cont ? [] : null };
    assert.deepEqual(buildRequest({ ...args, topics: false }), buildRequest(args));
  }
  assert.equal(systemTextOf({}), SYSTEM_TEXT);
  for (const s of [REPLY_SCHEMA, REPLY_SCHEMA_REFS, REPLY_SCHEMA_KIND, REPLY_SCHEMA_BATCH, REPLY_SCHEMA_BATCH_REFS_KIND]) assert.equal(JSON.stringify(s).includes("topics"), false);
  // readReply off: an entry's topics are not read
  const r = readReply(JSON.stringify({ coins: [entry(1, { topics: ["jewish"] })] }), { count: 1, offered: new Set() });
  assert.equal("topics" in r.answers[0], false);
});

test("on: the TOPICS section inserted once before OUTPUT (after STORY KIND), the same bytes in every request; `topics` required in every schema variant; the allowance grows by OUT_PER_COIN_TOPICS a coin", () => {
  for (const pictures of ALL) for (const refs of ALL) for (const batch of ALL) for (const kind of ALL) for (const cont of ALL) {
    const v = { pictures, refs, batch, kind, cont };
    const t = systemTextOf({ ...v, topics: true });
    assert.equal(t.split(TOPICS_SECTION).length, 2, `once: ${JSON.stringify(v)}`);
    assert.equal(t.replace(TOPICS_SECTION, "\n\nOUTPUT\n"), systemTextOf(v), "nothing else differs");
    if (kind) assert.ok(t.indexOf("STORY KIND (every coin)") < t.indexOf("TOPICS (every coin"), "after the kind section");
    const s = schemaOf({ refs, batch, kind, topics: true }), item = s.properties.coins.items;
    assert.deepEqual(item.properties.topics, { type: "array", items: { type: "string" } });
    assert.ok(item.required.includes("topics"));
    assert.equal(schemaOf({ refs, batch, kind, topics: true }), s, "one object per variant");
    assert.deepEqual({ ...item, properties: { ...item.properties, topics: undefined }, required: item.required.filter((k) => k !== "topics") }, { ...schemaOf({ refs, batch, kind }).properties.coins.items, properties: { ...schemaOf({ refs, batch, kind }).properties.coins.items.properties, topics: undefined } });
  }
  assert.ok(systemTextOf({ kind: true, topics: true }).includes(`${KIND_SECTION.replace(/\n\nOUTPUT\n$/, "")}${TOPICS_SECTION}`), "the kind section, then topics, then OUTPUT");
  const args = { coins: [coin("a"), coin("b"), coin("c")], narratives: [], fresh: [] };
  const off = buildRequest(args), on = buildRequest({ ...args, topics: true }), on2 = buildRequest({ ...args, coins: [coin("x")], topics: true });
  assert.equal(on.max_tokens - off.max_tokens, 3 * OUT_PER_COIN_TOPICS);
  assert.equal(on.system[0].text, on2.system[0].text, "no per-request data in the cached instructions");
  assert.deepEqual(on.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(on.messages, off.messages, "the user turn is the same");
});

test("readReply on: topics cleaned on every kind, none too; an entry without a list carries none; a bad list never drops the answer", () => {
  const text = JSON.stringify({ coins: [entry(1, { topics: ["Hanukkah", "Jewish", "jewish", "holidays", "rabbis"] }), entry(2, { kind: "new", title: "rabbi coins", theme: "culture & memes", topics: [] }), entry(3, { kind: "existing", id: 9, topics: "jewish" }), entry(4)] });
  const r = readReply(text, { count: 4, offered: new Set([9]), topics: true });
  assert.deepEqual([r.answers[0].kind, r.answers[0].topics], ["none", ["hanukkah", "jewish", "holidays"]]);
  assert.deepEqual([r.answers[1].kind, r.answers[1].topics], ["new", []]);
  assert.deepEqual([r.answers[2].kind, r.answers[2].id, "topics" in r.answers[2]], ["existing", 9, false], "not a list: nothing to store, the answer stands");
  assert.deepEqual([r.answers[3].kind, "topics" in r.answers[3]], ["none", false]);
});

// ---------------------------------------------------------------- storing
test("every first read stores the coin's topics, a \"none\" answer too ([] stored as asked); a re-read replaces them; off stores none (sqlite: NULL and 0)", async () => {
  for (const [name, store] of bothStores()) {
    let topics = [["hanukkah", "jewish"], []];
    const client = fake((req) => reply({ coins: sentCoins(req).map((c, i) => entry(c.n, { topics: topics[i] })) }));
    const clock = fakeClock(T0 * 1000);
    const e = new TagEngine({ store, clientFactory: client, perMin: 600, topics: true, now: clock.now, log: quiet });
    const r = await e.tag([coin("a"), coin("b")]);
    assert.equal(r.ok, true, name);
    assert.ok(client.calls[0].req.system[0].text.includes("TOPICS (every coin"), name);
    assert.ok(client.calls[0].req.output_config.format.schema.properties.coins.items.required.includes("topics"), name);
    assert.equal(store.tagGet("a").narrativeId, null, `${name}: answered none`);
    assert.deepEqual([store.tagGet("a").topics, store.tagGet("a").topicsV], [["hanukkah", "jewish"], TOPICS_VERSION], name);
    assert.deepEqual([store.tagGet("b").topics, store.tagGet("b").topicsV], [[], TOPICS_VERSION], `${name}: [] is an answer`);
    assert.deepEqual([...r.topics], [["a", ["hanukkah", "jewish"]], ["b", []]]);
    assert.deepEqual([e.stats.topicsStored, e.stats.topicsEmpty], [1, 1]);
    // a re-read (the coin asked again) replaces them
    topics = [["rabbi"]];
    clock.t += 60_000;
    assert.equal((await e.tag([coin("a", { asks: 1 })])).ok, true);
    assert.deepEqual(store.tagGet("a").topics, ["rabbi"], name);
    // off: the same reply's topics are not stored, the row is the one without them
    const off = new TagEngine({ store, clientFactory: fake((req) => reply({ coins: sentCoins(req).map((c) => entry(c.n, { topics: ["jewish"] })) })), perMin: 600, log: quiet });
    const ro = await off.tag([coin("c")]);
    assert.equal(ro.topics, undefined);
    assert.equal(store.tagGet("c").topics, undefined, name);
    assert.equal(store.tagGet("c").topicsV, undefined, name);
    if (name === "sqlite") {
      const row = store.db.prepare("SELECT topics, topics_v FROM coin_tags WHERE mint = 'c'").get();
      assert.deepEqual({ ...row }, { topics: null, topics_v: 0 }, "the columns' defaults: the row as without the switch");
    }
  }
});

test("a line re-read and a careful re-read of a filed coin store the topics they bring (store.tagTopicsSet), the tag untouched; the quorum's first read stores them with its pending answer; its second read is never asked", async () => {
  for (const [name, store] of bothStores()) {
    const id = store.narrAdd({ title: "hanukkah coins", theme: "culture & memes", key: "hanukkah coin", at: T0 });
    store.tagSet({ mint: "r", narrativeId: id, at: T0, model: "m", asks: 1, hadPost: false, lineV: 1, line: null });
    store.tagSet({ mint: "k", narrativeId: id, at: T0, model: "m", asks: 1, hadPost: false, quick: true });
    const client = fake((req) => reply({ coins: sentCoins(req).map((c) => entry(c.n, { kind: "existing", id, topics: ["Hanukkah"] })) }));
    const e = new TagEngine({ store, clientFactory: client, perMin: 600, topics: true, log: quiet });
    const r = await e.tag([coin("r", { reline: true, relineLine: true }), coin("k", { careful: true, prevId: id })]);
    assert.equal(r.ok, true, name);
    for (const m of ["r", "k"]) {
      assert.equal(store.tagGet(m).narrativeId, id, `${name}: the tag stands`);
      assert.deepEqual([store.tagGet(m).topics, store.tagGet(m).topicsV], [["hanukkah"], 1], `${name} ${m}`);
    }
    // the quorum's first read: pending, filed under nothing, topics stored
    const q = new TagEngine({ store, clientFactory: fake((req) => reply({ coins: sentCoins(req).map((c) => entry(c.n, { kind: "new", title: "rabbi coins", theme: "culture & memes", topics: ["rabbi", "jewish"] })) })), perMin: 600, quick: true, quorum: true, topics: true, log: quiet });
    await q.tag([coin("p", { description: "rabbi coins" })], { hint: null, page: [] });
    assert.equal(store.tagGet("p").qs, 1, name);
    assert.equal(store.tagGet("p").narrativeId, null);
    assert.deepEqual(store.tagGet("p").topics, ["rabbi", "jewish"], name);
    // the second read (vote) is never asked for topics, even if handed the setting
    const vc = fake((req) => reply({ coins: sentCoins(req).map((c) => entry(c.n)) }));
    const v = new TagEngine({ store, clientFactory: vc, perMin: 600, vote: true, topics: true, log: quiet });
    await v.tag([coin("p")]);
    assert.equal(v.topics, false);
    assert.equal(vc.calls[0].req.system[0].text.includes("TOPICS"), false);
    assert.equal(JSON.stringify(vc.calls[0].req.output_config).includes("topics"), false);
  }
});

test("sqlite: the columns are added to coin_tags (metadata only) and tagGet reads them back; a damaged value reads as []", () => {
  const db = new Db(":memory:");
  const cols = db.db.prepare("PRAGMA table_info(coin_tags)").all();
  assert.deepEqual(cols.filter((c) => c.name === "topics" || c.name === "topics_v").map((c) => [c.name, c.type, c.notnull, c.dflt_value]), [["topics_v", "INTEGER", 1, "0"], ["topics", "TEXT", 0, null]]);
  db.tagSet({ mint: "a", narrativeId: null, at: T0, model: "m", asks: 1, topics: ["x"], topicsV: 1 });
  assert.deepEqual(db.tagGet("a").topics, ["x"]);
  assert.equal(db.tagTopicsSet({ mint: "zz", topics: ["y"] }), false, "no row, nothing written");
  db.db.prepare("UPDATE coin_tags SET topics = 'not json' WHERE mint = 'a'").run();
  assert.deepEqual(db.tagGet("a").topics, []);
});

// ---------------------------------------------------------------- the topics-only re-ask
const LOCAL_CFG = (mode) => ({ mode, url: "http://127.0.0.1:11434", model: LOCAL, numCtx: 16384, timeoutMs: 120000 });
function world(mints) {
  const coins = new Map(mints.map((m) => [m, { mint: m }]));
  return { coins, mints: new Map(), nameOf: (m) => ({ name: `${m} name`, symbol: m.toUpperCase() }), metaFor: () => ({ ok: true, description: "a coin with some words" }) };
}
/** A tagger with TOPIC_TAGS on the local route `mode` and coins read before the switch (rows without topics). */
function reaskRig({ mode = "on", n = 30, claude = null, topics = true } = {}) {
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:"), mints = Array.from({ length: n }, (_, i) => `m${String(i).padStart(2, "0")}`);
  const local = fake((req) => reply({ coins: sentCoins(req).map((c) => ({ n: c.n, topics: [`topic ${c.n}`, "Jewish"] })) }, true));
  const nt = new NarrTags({ model: world(mints), db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, keyFile: null, local: LOCAL_CFG(mode), topics }, clientFactory: claude ?? fake(() => assert.fail("Claude is never asked")), localFactory: local, now: clock.now, later: null, log: quiet });
  // stored after the tagger's start (a new database's rows go once with the rules version check)
  for (const m of mints) db.tagSet({ mint: m, narrativeId: null, at: T0 - 600, model: "old", asks: 1, hadPost: true, lineV: 4, line: null });
  for (const m of mints) nt.tagOf(m); // the page build reads every listed coin's answer first
  return { clock, db, mints, local, nt };
}

test("re-ask: page coins without topics are asked for them alone on the local model, 12 a request, most bought first, text only; stored, the tag untouched; health narrTags.topics", async () => {
  const { clock, db, mints, local, nt } = reaskRig({ n: 14 });
  mints.forEach((m, i) => nt.topicsAsk(m, i)); // m13 the most bought
  assert.equal(await nt.topicsPump(), true);
  assert.equal(local.calls.length, 1);
  const req = local.calls[0].req, sent = sentCoins(req);
  assert.equal(sent.length, TOPICS_REASK_BATCH);
  assert.equal(sent[0].name, "m13 name", "most buyers first");
  assert.equal(req.system[0].text, TOPICS_ONLY_TEXT);
  assert.deepEqual(req.output_config.format.schema.properties.coins.items.required, ["n", "topics"]);
  assert.equal(JSON.stringify(req).includes("\"image\""), false, "text only");
  assert.equal(req.system[0].text.includes("<narratives>") || userText(req.messages[0]).includes("<narratives>"), false, "no narratives");
  assert.deepEqual(db.tagGet("m13").topics, ["topic 1", "jewish"]);
  assert.equal(db.tagGet("m13").narrativeId, null);
  assert.equal(db.tagGet("m13").model, "old", "only the topics change");
  assert.deepEqual(nt.topicsOf("m13"), ["topic 1", "jewish"]);
  assert.equal(nt.topicsOf("m00"), null, "not asked yet");
  // the 2 left go next; a coin asked is not offered again
  for (const m of mints) nt.topicsAsk(m, 0);
  assert.equal(nt.snapshot().topics.waiting, 2);
  clock.t += 30_000;
  assert.equal(await nt.topicsPump(), true);
  assert.equal(sentCoins(local.calls[1].req).length, 2);
  clock.t += 30_000;
  assert.equal(await nt.topicsPump(), false, "nothing waits");
  assert.equal(db.tagGet("m13").topicsV, 2, "a tags-only answer");
  const h = nt.snapshot().topics;
  assert.deepEqual({ ...h, lastMs: null }, { stored: 14, empty: 0, reasked: 14, lastMs: null, waiting: 0, retried: 0 });
  assert.equal(nt.snapshot().local.requests, 2, "counted on the local route");
  // the request builder strips a picture
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(JSON.stringify(buildTopicsRequest({ coins: [{ ...coin("a"), picture: png }] })).includes("picture"), false);
});

test("re-ask: at most TOPICS_REASK_PER_HOUR requests in any rolling hour; one at a time; never while the first-read pump runs", async () => {
  const { clock, mints, local, nt } = reaskRig({ n: 300 });
  for (const m of mints) nt.topicsAsk(m, 1);
  nt.running = true;
  assert.equal(await nt.topicsPump(), false, "the pump runs: wait");
  nt.running = false;
  const t0 = clock.t;
  for (let i = 0; i < 30; i++) { await nt.topicsPump(); clock.t += 30_000; }
  assert.equal(local.calls.length, TOPICS_REASK_PER_HOUR);
  clock.t = t0 + 3_599_000;
  assert.equal(await nt.topicsPump(), false, "still within the hour");
  clock.t += 2_000;
  assert.equal(await nt.topicsPump(), true, "an hour after the first");
  assert.equal(local.calls.length, TOPICS_REASK_PER_HOUR + 1);
  // one at a time
  let release;
  const slow = new Promise((r) => { release = r; });
  const { nt: nt2, mints: m2 } = reaskRig({ n: 30 });
  nt2.localRoute.local = { messages: { create: async (req) => { await slow; return reply({ coins: sentCoins(req).map((c) => ({ n: c.n, topics: [] })) }, true); } } };
  for (const m of m2) nt2.topicsAsk(m, 1);
  const first = nt2.topicsPump();
  assert.equal(await nt2.topicsPump(), false, "a request is in flight");
  release(); assert.equal(await first, true);
  assert.equal(nt2.snapshot().topics.empty, TOPICS_REASK_BATCH, "[] stored as an answer");
});

test("re-ask: only while the local route answers, never Claude: fallback on Claude sends nothing; NARRATIVE_LOCAL off or TOPIC_TAGS off queues nothing; a failed local request puts its coins back", async () => {
  const claude = fake((req) => reply({ coins: sentCoins(req).map((c) => entry(c.n)) }));
  const fb = reaskRig({ mode: "fallback", n: 5, claude });
  for (const m of fb.mints) fb.nt.topicsAsk(m, 1);
  assert.equal(fb.nt.tp.q.size, 5, "queued: the local route may answer later");
  assert.equal(await fb.nt.topicsPump(), false);
  assert.equal(claude.made() + claude.calls.length + fb.local.calls.length, 0, "nothing sent anywhere");
  await assert.rejects(fb.nt.localRoute.askLocal({ max_tokens: 1, messages: [{ role: "user", content: "x" }] }), (e) => e.notLocal === true);
  // a local spell (Claude refused the account): now it goes, to the local model
  fb.nt.localRoute.routing = "local"; fb.nt.localRoute.until = fb.clock.now() + 600_000;
  assert.equal(await fb.nt.topicsPump(), true);
  assert.equal(fb.local.calls.length, 1);
  assert.equal(claude.calls.length, 0, "Claude never");
  // no local route: nothing queued, nothing sent
  const off = reaskRig({ mode: "off", n: 3, claude });
  for (const m of off.mints) off.nt.topicsAsk(m, 1);
  assert.equal(off.nt.tp.q.size, 0);
  assert.equal(await off.nt.topicsPump(), false);
  // the switch off: no lane, no health block, no-ops
  const no = reaskRig({ n: 3, topics: false });
  for (const m of no.mints) no.nt.topicsAsk(m, 1);
  assert.equal(no.nt.tp, null);
  assert.equal(await no.nt.topicsPump(), false);
  assert.equal(no.nt.snapshot().topics, undefined);
  assert.equal(no.local.calls.length, 0);
  // a failed local request: its coins wait again, nothing goes for a minute
  const bad = reaskRig({ n: 3 });
  bad.nt.localRoute.local = { messages: { create: async () => { throw Object.assign(new Error("down"), { name: "NetworkError" }); } } };
  for (const m of bad.mints) bad.nt.topicsAsk(m, 1);
  assert.equal(await bad.nt.topicsPump(), true);
  assert.equal(bad.nt.tp.q.size, 3);
  assert.equal(await bad.nt.topicsPump(), false, "held after a failure");
  bad.clock.t += 61_000;
  bad.nt.localRoute.local = { messages: { create: async (req) => reply({ coins: sentCoins(req).map((c) => ({ n: c.n, topics: ["x"] })) }, true) } };
  assert.equal(await bad.nt.topicsPump(), true);
  assert.deepEqual(bad.nt.topicsOf(bad.mints[0]), ["x"]);
});

test("re-ask: a coin that already has topics, was never read, or waits for a read is not queued; one the reply skipped is not asked again this run", async () => {
  const { db, mints, nt, local } = reaskRig({ n: 4 });
  db.tagTopicsSet({ mint: mints[0], topics: ["a"] });
  nt.cache.delete(mints[0]); nt.tagOf(mints[0]);
  nt.topicsAsk(mints[0], 1);
  nt.hot.set(mints[1], 0); nt.topicsAsk(mints[1], 1); nt.hot.delete(mints[1]);
  nt.topicsAsk("never-read", 1);
  assert.deepEqual([...nt.tp.q.keys()], []);
  // the reply answers only n=1: the other coin is remembered as asked
  nt.localRoute.local = { messages: { create: async () => reply({ coins: [{ n: 1, topics: ["y"] }] }, true) } };
  nt.topicsAsk(mints[2], 2); nt.topicsAsk(mints[3], 1);
  assert.equal(await nt.topicsPump(), true);
  assert.deepEqual(nt.topicsOf(mints[2]), ["y"]);
  assert.equal(nt.topicsOf(mints[3]), null);
  nt.topicsAsk(mints[3], 1);
  assert.equal(nt.tp.q.size, 0, "tried once this run");
  assert.equal(local.calls.length, 0, "the fake was replaced");
});

test("NarrTags with TOPIC_TAGS on: a first read on the local model stores the topics and topicsOf reads them from memory", async () => {
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:");
  const local = fake((req) => reply({ coins: sentCoins(req).map((c) => entry(c.n, { topics: ["hanukkah", "jewish"] })) }, true));
  const nt = new NarrTags({ model: world(["a"]), db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, keyFile: null, minBuyers: 1, local: LOCAL_CFG("on"), topics: true }, localFactory: local, now: clock.now, hotFillMs: 0, later: null, log: quiet });
  nt.offer("a", 10, { hot: true });
  await nt.pump();
  assert.equal(local.calls.length, 1);
  assert.ok(local.calls[0].req.system[0].text.includes("TOPICS (every coin"));
  assert.deepEqual(nt.topicsOf("a"), ["hanukkah", "jewish"]);
  assert.deepEqual(db.tagGet("a").topics, ["hanukkah", "jewish"]);
  assert.deepEqual({ ...nt.snapshot().topics, lastMs: null }, { stored: 1, empty: 0, reasked: 0, lastMs: null, waiting: 0, retried: 0 });
  assert.equal(db.tagGet("a").topicsV, 1, "given with a read");
  nt.stop();
});

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
/** A tagger on the local model with coins read before the switch (`old`), new coins of `fresh` for first reads, and a local fake that answers first reads and tags-only asks; `gate` holds first-read answers. */
function laneRig({ old = 4, fresh = ["h"], hotFillMs = 60_000 } = {}) {
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:"), mints = Array.from({ length: old }, (_, i) => `m${i}`);
  const gate = { open: true, wait: null, release: null };
  const hold = () => { gate.open = false; gate.wait = new Promise((r) => { gate.release = () => { gate.open = true; r(); }; }); };
  const calls = [];
  const create = async (req) => {
    const only = req.system[0].text === TOPICS_ONLY_TEXT;
    calls.push(only ? "topics" : "first");
    if (!only && !gate.open) await gate.wait;
    return reply({ coins: sentCoins(req).map((c) => (only ? { n: c.n, topics: ["asked"] } : entry(c.n, { topics: ["read"] }))) }, true);
  };
  const nt = new NarrTags({ model: world([...mints, ...fresh]), db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, keyFile: null, minBuyers: 1, local: LOCAL_CFG("on"), topics: true }, localFactory: async () => ({ messages: { create } }), now: clock.now, hotFillMs, later: null, log: quiet });
  for (const m of mints) db.tagSet({ mint: m, narrativeId: null, at: T0 - 600, model: "old", asks: 1, hadPost: true, lineV: 4, line: null });
  for (const m of mints) { nt.tagOf(m); nt.topicsAsk(m, 1); }
  return { clock, db, mints, nt, calls, hold, gate };
}

test("lane: the tags-only ask goes while first reads are pending (the pump's pass ended with nothing to send), never while a request to the local model is in flight, and 30 s after the previous one ended", async () => {
  const { clock, nt, calls, hold, gate, db } = laneRig({ old: 30 });
  nt.offer("h", 10, { hot: true }); // a page coin waiting to fill its first read (60 s)
  await nt.pump();
  await flush();
  assert.deepEqual(calls, ["topics"], "the pass sent nothing; its end let the tags-only ask go");
  assert.ok(nt.pending() > 0, "first reads still pending");
  assert.equal(db.tagGet("m0").topicsV, 2);
  // 30 s after the previous one ended
  assert.equal(await nt.topicsPump(), false, "too soon");
  clock.t += 29_000;
  assert.equal(await nt.topicsPump(), false, "29 s: too soon");
  // a first read in flight: the fill ended, the pump sends, its answer held
  clock.t += 31_000;
  hold();
  const p = nt.pump();
  await flush();
  assert.deepEqual(calls, ["topics", "first"]);
  assert.equal(nt.localRoute.inFlight, 1);
  assert.equal(await nt.topicsPump(), false, "a first read is in flight");
  // any request to the local model in flight counts, also outside a pump pass (a second read's lane, a post line)
  nt.running = false;
  assert.equal(await nt.topicsPump(), false, "the local model is busy");
  nt.running = true;
  gate.release();
  await p;
  await flush();
  assert.deepEqual(calls, ["topics", "first", "topics"], "once the pass ends, the tags-only ask goes");
  assert.deepEqual(nt.topicsOf("h"), ["read"]);
  assert.equal(db.tagGet("h").topicsV, 1);
  nt.stop();
});

test("lane: on a tie the pump goes first (the tick calls the pump, then the tags-only ask)", async () => {
  const { nt, calls } = laneRig({ hotFillMs: 0 });
  nt.offer("h", 10, { hot: true }); // due now
  const p = nt.pump(); // the tick: the pump first ...
  assert.equal(await nt.topicsPump(), false, "... the tags-only ask waits for the pass");
  await p;
  await flush();
  assert.deepEqual(calls, ["first", "topics"]);
  nt.stop();
});

test("lane: [] given with a read (topics_v 1) is asked once on its own, after the coins with none; a tags-only [] is final (topics_v 2); both count as topics for readers", async () => {
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:");
  const asked = [];
  const local = fake((req) => { const s = sentCoins(req); asked.push(s.map((c) => c.name)); return reply({ coins: s.map((c) => ({ n: c.n, topics: [] })) }, true); });
  const nt = new NarrTags({ model: world(["e", "n", "f"]), db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, keyFile: null, local: LOCAL_CFG("on"), topics: true }, localFactory: local, now: clock.now, later: null, log: quiet });
  const row = { narrativeId: null, at: T0, model: "m", asks: 1, hadPost: true };
  db.tagSet({ ...row, mint: "e", topics: [], topicsV: 1 }); // a read said []
  db.tagSet({ ...row, mint: "n" }); // read before the switch
  db.tagSet({ ...row, mint: "f", topics: ["x"], topicsV: 1 }); // a read gave tags
  for (const m of ["e", "n", "f"]) nt.tagOf(m);
  assert.deepEqual(nt.topicsOf("e"), [], "a read's [] is topics for readers");
  assert.equal(nt.topicsOf("n"), null);
  nt.topicsAsk("e", 50); nt.topicsAsk("n", 1); nt.topicsAsk("f", 99);
  assert.deepEqual(nt.snapshot().topics.waiting, 2, "the coin with tags is not asked");
  assert.equal(await nt.topicsPump(), true);
  assert.deepEqual(asked, [["n name", "e name"]], "the coin with none first, then the empty one, whatever their buyers");
  for (const m of ["e", "n"]) { assert.deepEqual([db.tagGet(m).topics, db.tagGet(m).topicsV], [[], 2], m); assert.deepEqual(nt.topicsOf(m), [], m); }
  assert.deepEqual(db.tagGet("f").topicsV, 1);
  const h = nt.snapshot().topics;
  assert.deepEqual([h.reasked, h.retried, h.empty, h.waiting], [2, 1, 2, 0]);
  // final: not asked again, even after a new run's memory (tried forgotten)
  nt.tp.tried.clear();
  clock.t += 60_000;
  nt.topicsAsk("e", 50); nt.topicsAsk("n", 1);
  assert.equal(nt.tp.q.size, 0);
  assert.equal(await nt.topicsPump(), false);
  // a read's [] that a page build sees again after its own answer: the memory says topics_v 2
  assert.equal(nt.cache.get("e").topicsV, 2);
});
