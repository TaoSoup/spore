// The narrative kind (lib/narrtags.mjs NARRATIVE_KIND, lib/entities.mjs checkAbout; docs/NARRATIVE-PROFILES-SPEC.md 2):
// every coin entry also says what the story is about (`nk`) and its short name (`about`), asked for a new narrative and
// for a listed one without a kind; `about` is kept only when the coin's own text (or a checked named thing, or its
// picture for a non-person) carries it; the narrative stores both once. Off: the requests are today's, byte for byte.
// A fake client and a fake clock: no network, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, SYSTEM_TEXT, SYSTEM_TEXT_PICTURES, SYSTEM_TEXT_REFS, SYSTEM_TEXT_PICTURES_REFS, SYSTEM_TEXT_BATCH,
  REPLY_SCHEMA, REPLY_SCHEMA_REFS, REPLY_SCHEMA_BATCH, REPLY_SCHEMA_BATCH_REFS, REPLY_SCHEMA_KIND, REPLY_SCHEMA_REFS_KIND, REPLY_SCHEMA_BATCH_KIND, REPLY_SCHEMA_BATCH_REFS_KIND,
  NARR_KINDS, ABOUT_MAX, KIND_SECTION, OUT_PER_COIN_KIND, OUT_BASE, OUT_PER_COIN, QUORUM_STALE_MS, QUORUM_FILL_MS,
  buildRequest, readReply, systemTextOf, schemaOf, kindTag, userText, titleKey,
} from "../lib/narrtags.mjs";
import { checkAbout, EntityStore } from "../lib/entities.mjs";
import { sameOutcome, Q } from "../lib/quorum.mjs";
import { groupStories } from "../lib/stories.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";
import { splitModels } from "./helpers/roles.mjs";
/** A tagger whose first reads name DEFAULT_MODEL and careful reads cfg.model, so the fake client can tell them apart. */
const NT = (o) => splitModels(new NarrTags(o));

const NO_LINE = { subject: "", happened: "", keys: [] };
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const sentNarratives = (req) => userText(req.messages[0]).split("<narratives>\n")[1].split("\n</narratives>")[0].split("\n");
const reply = (coins, extra = {}) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins, ...extra }) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const entry = (n, kind, o = {}) => ({ n, kind, id: 0, title: "", theme: "other", retitle: "", line: NO_LINE, ...o });
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return answer(req, calls.length); } } });
  f.calls = calls;
  return f;
}
const coin = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), description: "says what it is about", website: null, twitter: null, post: null, parent: null, asks: 0, ...o });
const engine = ({ kind = true, store = new MemoryTagStore(), answer, entities = null, pictures = false } = {}) => {
  const clock = fakeClock(T0 * 1000), client = fakeClient(answer);
  return { store, client, clock, e: new TagEngine({ store, clientFactory: client, now: clock.now, log: quiet, kind, entities, pictures }) };
};

test("off: every request is today's byte for byte (instructions, narrative lines, schema, allowance), whatever the narratives carry", () => {
  const coins = [coin("a"), coin("b")];
  const narratives = [{ id: 1, title: "elon musk tweets", theme: "celebrity", kind: "person", about: "Elon Musk" }, { id: 2, title: "moo deng", theme: "animals" }];
  for (const refs of [false, true]) for (const pictures of [false, true]) for (const batch of [null, { hint: null, page: [] }]) for (const careful of [false, true]) {
    const plain = buildRequest({ coins, narratives, refs, pictures, batch, careful });
    const off = buildRequest({ coins, narratives, refs, pictures, batch, careful, kind: false });
    assert.deepEqual(off, plain);
    assert.equal(JSON.stringify(off), JSON.stringify(plain));
    assert.ok(!off.system[0].text.includes("STORY KIND") && !userText(off.messages[0]).includes("[kind"), "no kind text");
    assert.ok(!JSON.stringify(off.output_config.format.schema).includes('"nk"'));
  }
  const r = buildRequest({ coins, narratives });
  assert.equal(r.system[0].text, SYSTEM_TEXT);
  assert.equal(r.output_config.format.schema, REPLY_SCHEMA);
  assert.equal(r.max_tokens, OUT_BASE + OUT_PER_COIN * 2);
  assert.deepEqual(sentNarratives(r), ["1 | celebrity | elon musk tweets", "2 | animals | moo deng"]);
  assert.equal(systemTextOf({}), SYSTEM_TEXT);
  assert.equal(schemaOf({ refs: true, batch: true }), REPLY_SCHEMA_BATCH_REFS);
});

test("on: the STORY KIND section once in every instruction variant, nk and about in all four schemas (required), lines tagged, allowance +OUT_PER_COIN_KIND a coin", () => {
  for (const [base, refs, pictures] of [[SYSTEM_TEXT, false, false], [SYSTEM_TEXT_PICTURES, false, true], [SYSTEM_TEXT_REFS, true, false], [SYSTEM_TEXT_PICTURES_REFS, true, true]]) {
    for (const batch of [false, true]) {
      const t = systemTextOf({ refs, pictures, batch, kind: true });
      assert.equal(t.split("STORY KIND (every coin)").length, 2);
      assert.equal(t, `${base.replace("\n\nOUTPUT\n", KIND_SECTION)}${batch ? SYSTEM_TEXT_BATCH : ""}`, "only the section is added, before OUTPUT");
    }
  }
  // the section stays short (about 150 tokens; the spec allowed ~110 words)
  assert.ok(KIND_SECTION.split(/\s+/).length < 140, `${KIND_SECTION.split(/\s+/).length} words`);
  const pairs = [[REPLY_SCHEMA, REPLY_SCHEMA_KIND], [REPLY_SCHEMA_REFS, REPLY_SCHEMA_REFS_KIND], [REPLY_SCHEMA_BATCH, REPLY_SCHEMA_BATCH_KIND], [REPLY_SCHEMA_BATCH_REFS, REPLY_SCHEMA_BATCH_REFS_KIND]];
  for (const [plain, k] of pairs) {
    const item = k.properties.coins.items, was = plain.properties.coins.items;
    assert.deepEqual(item.properties.nk, { type: "string", enum: [...NARR_KINDS] });
    assert.deepEqual(item.properties.about, { type: "string" });
    assert.deepEqual(item.required, [...was.required, "nk", "about"]);
    assert.equal(item.additionalProperties, false);
    assert.deepEqual(Object.keys(k.properties), Object.keys(plain.properties), "group kept in the batch variants");
    assert.ok(!("nk" in was.properties), "the plain schema is untouched");
  }
  assert.deepEqual(NARR_KINDS, ["person", "meme_character", "news_event", "product_company", "crypto_internal", "animal", "other"]);
  const coins = [coin("a"), coin("b"), coin("c")];
  const narratives = [{ id: 1, title: "elon musk tweets", theme: "celebrity", kind: "person", about: "Elon Musk" }, { id: 2, title: "moo deng", theme: "animals" }, { id: 3, title: "pepe", theme: "culture & memes", kind: "meme_character", about: null }];
  const r = buildRequest({ coins, narratives, kind: true });
  assert.deepEqual(sentNarratives(r), ["1 | celebrity | elon musk tweets [person: Elon Musk]", "2 | animals | moo deng [kind ?]", "3 | culture & memes | pepe [meme_character]"]);
  assert.equal(r.max_tokens, OUT_BASE + (OUT_PER_COIN + OUT_PER_COIN_KIND) * 3);
  assert.equal(r.output_config.format.schema, REPLY_SCHEMA_KIND);
  assert.equal(buildRequest({ coins, narratives, kind: true, refs: true, batch: { hint: null, page: [] } }).output_config.format.schema, REPLY_SCHEMA_BATCH_REFS_KIND);
  assert.equal(kindTag({ kind: "person", about: "x".repeat(80) }), ` [person: ${"x".repeat(ABOUT_MAX)}]`);
});

test("readReply: nk and about come back as given with kind on, never without it; a bad one never drops the answer", () => {
  const text = JSON.stringify({ coins: [entry(1, "new", { title: "elon musk tweets", nk: "person", about: "Elon Musk" }), entry(2, "none", { nk: 7, about: null })] });
  const on = readReply(text, { count: 2, offered: new Set(), kind: true });
  assert.deepEqual([on.answers[0].nk, on.answers[0].about, on.answers[1].kind, on.answers[1].nk, on.answers[1].about], ["person", "Elon Musk", "none", null, null]);
  const off = readReply(text, { count: 2, offered: new Set() });
  assert.ok(!("nk" in off.answers[0]) && !("about" in off.answers[0]));
});

test("checkAbout: a span of the coin's text, a checked named thing's stored name, or (picture sent) a non-person; too long, links and handles go; nk outside the list is other", () => {
  const d = { name: "Musk Rocket", symbol: "MUSK", description: "Elon Musk posted a rocket again", post: { handle: "x", text: "Moo Deng is back" } };
  assert.deepEqual(checkAbout({ nk: "person", about: "Elon Musk" }, d), { nk: "person", about: "Elon Musk", why: null });
  assert.deepEqual(checkAbout({ nk: "animal", about: "moo deng" }, d), { nk: "animal", about: "moo deng", why: null }, "from the post, case aside");
  assert.deepEqual(checkAbout({ nk: "person", about: "Elon" }, d), { nk: "person", about: "Elon", why: null });
  assert.deepEqual(checkAbout({ nk: "person", about: "Donald Trump" }, d), { nk: "person", about: null, why: "span" }, "not in the text: dropped, nk stays");
  assert.deepEqual(checkAbout({ nk: "person", about: "Musk" }, { name: "Muskrat", symbol: "RAT" }), { nk: "person", about: null, why: "span" }, "whole words only");
  assert.deepEqual(checkAbout({ nk: "wizard", about: "" }, d), { nk: "other", about: null, why: null });
  assert.deepEqual(checkAbout({ nk: "person", about: "" }, d), { nk: "person", about: null, why: null });
  assert.equal(checkAbout({ nk: "person", about: "x".repeat(ABOUT_MAX + 1) }, { name: "x".repeat(ABOUT_MAX + 1) }).why, "name");
  assert.equal(checkAbout({ nk: "person", about: "@elonmusk" }, { name: "@elonmusk" }).why, "name");
  assert.equal(checkAbout({ nk: "product_company", about: "pump.fun" }, { name: "pump.fun" }).why, "name");
  // a named thing of the coin that passed checkRef: its stored name is used
  const w = { name: "WLFI Dog", symbol: "WLFD", description: "the WLFI dog" };
  assert.deepEqual(checkAbout({ nk: "crypto_internal", about: "World Liberty Financial" }, w, { refs: [{ name: "World Liberty Financial" }] }), { nk: "crypto_internal", about: "World Liberty Financial", why: null });
  assert.deepEqual(checkAbout({ nk: "crypto_internal", about: "world liberty financial" }, w, { refs: [{ name: "World Liberty Financial" }] }).about, "World Liberty Financial");
  assert.equal(checkAbout({ nk: "crypto_internal", about: "World Liberty Financial" }, w).about, null, "no ref: no span");
  // the picture alone never names anything: a person under any kind (a face read from a picture) is dropped
  assert.equal(checkAbout({ nk: "person", about: "Elon Musk" }, { name: "Frog", symbol: "FROG" }, { picture: true }).about, null);
  const hat = { name: "MAGA HAT", symbol: "HAT" };
  for (const nk of ["news_event", "meme_character", "product_company", "crypto_internal", "other", "animal"])
    assert.deepEqual(checkAbout({ nk, about: "Donald Trump" }, hat, { picture: true }), { nk, about: null, why: "span" }, `${nk}: a name from the picture only`);
  // ... it stands only as a ref of this coin that passed checkRef (a non-person ref may come from the picture)
  assert.equal(checkAbout({ nk: "meme_character", about: "Pepe" }, { name: "Frog", symbol: "FROG" }, { picture: true }).about, null);
  assert.equal(checkAbout({ nk: "meme_character", about: "pepe" }, { name: "Frog", symbol: "FROG" }, { picture: true, refs: [{ name: "Pepe" }] }).about, "Pepe");
});

test("engine: a new narrative is made with its kind; an existing one without a kind gets it once; one with a kind never flips; abouts not in the text dropped and counted", async () => {
  let turn = 0;
  const { e, store, client, clock } = engine({ answer: (req) => {
    turn++;
    const cs = sentCoins(req);
    if (turn === 1) return reply(cs.map((c) => (c.name === "Elon Rocket" ? entry(c.n, "new", { title: "elon musk rocket", theme: "celebrity", nk: "person", about: "Elon Musk" }) : entry(c.n, "new", { title: "moo deng the hippo", theme: "animals", nk: "animal", about: "Not Here" }))));
    // turn 2: both existing; narrative 2 shows " [animal]" (kind set, about dropped) → not asked; the model says other anyway
    return reply(cs.map((c) => entry(c.n, "existing", { id: c.name === "Elon Rocket 2" ? 1 : 2, nk: "news_event", about: "" })));
  } });
  await e.tag([coin("a", { name: "Elon Rocket", description: "Elon Musk launches a rocket" }), coin("b", { name: "Moo Deng", description: "moo deng the hippo" })]);
  assert.deepEqual(store.narrGet(1), { id: 1, title: "elon musk rocket", theme: "celebrity", kind: "person", about: "Elon Musk" });
  assert.deepEqual(store.narrGet(2), { id: 2, title: "moo deng the hippo", theme: "animals", kind: "animal", about: null });
  assert.deepEqual([e.stats.aboutKept, e.stats.aboutDropped, e.stats.lastAboutDrop, e.stats.kindsSet], [1, 1, "span", 2]);
  clock.t += 60_000;
  const res = await e.tag([coin("c", { name: "Elon Rocket 2", description: "Elon Musk again" }), coin("d", { name: "Moo Deng 2", description: "moo deng the hippo" })]);
  assert.deepEqual(sentNarratives(client.calls[1]).sort(), ["1 | celebrity | elon musk rocket [person: Elon Musk]", "2 | animals | moo deng the hippo [animal]"]);
  assert.equal(store.narrGet(1).kind, "person", "set once: never flipped");
  assert.equal(store.narrGet(2).kind, "animal");
  assert.deepEqual(res.kinded, []);
  assert.deepEqual([res.done.get("c"), res.done.get("d")], [1, 2]);
});

test("engine: an existing narrative listed as [kind ?] is filled by the next coin that joins it; a careful re-read fills its kept narrative only when it is the same story", async () => {
  const store = new MemoryTagStore();
  store.narrAdd({ title: "moo deng the hippo", theme: "animals", key: titleKey("moo deng the hippo"), at: T0 - 100 });
  store.narrAdd({ title: "gta 6", theme: "gaming", key: titleKey("gta 6"), at: T0 - 100 });
  const { e, client, clock } = engine({ store, answer: (req) => reply(sentCoins(req).map((c) => (c.name === "Hippo"
    ? entry(c.n, "existing", { id: 1, nk: "animal", about: "Moo Deng" })
    : entry(c.n, "existing", { id: 1, nk: "product_company", about: "GTA 6" })))) });
  const r = await e.tag([coin("a", { name: "Hippo", description: "Moo Deng the pygmy hippo" })]);
  assert.ok(sentNarratives(client.calls[0]).includes("1 | animals | moo deng the hippo [kind ?]"));
  assert.deepEqual(store.narrGet(1), { id: 1, title: "moo deng the hippo", theme: "animals", kind: "animal", about: "Moo Deng" });
  assert.deepEqual(r.kinded, [1]);
  // careful re-read of a coin filed under 2 whose careful answer names 1 (another story): 2 is not given 1's kind
  clock.t += 60_000;
  const rb = await e.tag([coin("b", { name: "Vice City", description: "GTA 6 trailer", careful: true, prevId: 2 })]);
  assert.equal(rb.ok, true);
  assert.equal(store.narrGet(2).kind, undefined);
  // careful re-read whose answer is the same story: its narrative gets the kind
  const { e: e2 } = engine({ store, answer: (req) => reply(sentCoins(req).map((c) => entry(c.n, "existing", { id: 2, nk: "product_company", about: "GTA 6" }))) });
  await e2.tag([coin("c", { name: "Vice City", description: "GTA 6 trailer", careful: true, prevId: 2 })]);
  assert.deepEqual(store.narrGet(2), { id: 2, title: "gta 6", theme: "gaming", kind: "product_company", about: "GTA 6" });
});

test("engine with named things: an about that names a checked ref of the coin is kept under the entity's name; a re-read for the line alone sets no kind", async () => {
  const store = new MemoryTagStore(), ents = new EntityStore();
  const { e } = engine({ store, entities: ents, answer: (req) => reply(sentCoins(req).map((c) => entry(c.n, "new", { title: "wlfi dog", theme: "crypto native", nk: "crypto_internal", about: "world liberty financial", refs: [{ id: 0, name: "World Liberty Financial", kind: "org", span: "WLFI" }], parody_of: { ticker: "", names: [] } }))) });
  await e.tag([coin("a", { name: "WLFI Dog", symbol: "WLFD", description: "the WLFI dog" })]);
  assert.deepEqual(store.narrGet(1), { id: 1, title: "wlfi dog", theme: "crypto native", kind: "crypto_internal", about: "World Liberty Financial" });
  const store2 = new MemoryTagStore();
  const { e: e2 } = engine({ store: store2, answer: (req) => reply(sentCoins(req).map((c) => entry(c.n, "new", { title: "some story", nk: "person", about: "x" }))) });
  store2.tagSet({ mint: "r", narrativeId: null, at: T0, asks: 1 });
  await e2.tag([coin("r", { reline: true })]);
  assert.equal(store2.narrCount(), 0, "a re-read makes no narrative");
});

test("Db: kind, about and kind_at stored once; rows without a kind read exactly as before; an older narratives table is migrated", () => {
  const db = new Db(":memory:");
  const a = db.narrAdd({ title: "elon musk rocket", theme: "celebrity", key: "elon musk rocket", at: T0, kind: "person", about: "Elon Musk" });
  const b = db.narrAdd({ title: "gta 6", theme: "gaming", key: "gta 6", at: T0 });
  assert.deepEqual(db.narrGet(a), { id: a, title: "elon musk rocket", theme: "celebrity", kind: "person", about: "Elon Musk" });
  assert.deepEqual(db.narrGet(b), { id: b, title: "gta 6", theme: "gaming" });
  assert.equal(db.narrKindSet(a, "animal", "x", T0 + 5), false, "never flips");
  assert.equal(db.narrKindSet(b, "product_company", "GTA 6", T0 + 5), true);
  assert.equal(db.narrKindSet(b, "person", "y", T0 + 6), false);
  assert.equal(db.narrKindSet(b, null), false);
  assert.deepEqual(db.narrByKey("gta 6"), { id: b, title: "gta 6", theme: "gaming", kind: "product_company", about: "GTA 6" });
  assert.equal(db.db.prepare("SELECT kind_at FROM narratives WHERE id = ?").get(b).kind_at, T0 + 5);
  assert.deepEqual(db.narrRecent(5).map((n) => n.kind ?? null).sort(), ["person", "product_company"]);
  db.close?.();
  // an older database: narratives without the three columns
  const dir = mkdtempSync(join(tmpdir(), "narrkind-"));
  try {
    const file = join(dir, "old.db"), raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE narratives (id INTEGER PRIMARY KEY, title TEXT NOT NULL, theme TEXT NOT NULL, key TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, retitled INTEGER NOT NULL DEFAULT 0)");
    raw.prepare("INSERT INTO narratives (title, theme, key, created_at, last_seen_at) VALUES ('pepe', 'culture & memes', 'pepe', ?, ?)").run(T0, T0);
    raw.close();
    const d2 = new Db(file);
    assert.deepEqual(d2.narrGet(1), { id: 1, title: "pepe", theme: "culture & memes" });
    assert.ok(d2.narrKindSet(1, "meme_character", "Pepe", T0));
    assert.deepEqual(d2.narrGet(1), { id: 1, title: "pepe", theme: "culture & memes", kind: "meme_character", about: "Pepe" });
    d2.close?.();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("stories: a narrative card carries kind and about once its narrative has one; without one it reads as before", () => {
  const row = (mint, b5 = 10) => ({ mint, symbol: mint.toUpperCase(), name: mint, buyers5m: b5, buyers1h: b5, createdAt: null, family: null, post: null, copies: [] });
  const N = { id: 7, title: "elon musk rocket", theme: "celebrity", kind: "person", about: "Elon Musk" }, M = { id: 8, title: "gta 6", theme: "gaming" };
  const tags = { a: N, b: N, c: M, d: M };
  const g = groupStories({ rows: [row("a", 30), row("b", 20), row("c", 12), row("d", 11)], nowMs: T0 * 1000, tagOf: (r) => tags[r.mint] ?? null, newCoins1hOf: () => 0 });
  const byKey = new Map(g.cards.map((c) => [c.key, c]));
  assert.deepEqual(byKey.get("n:7")?.narrative, { id: 7, title: "elon musk rocket", theme: "celebrity", newCoins1h: 0, kind: "person", about: "Elon Musk" });
  assert.deepEqual(byKey.get("n:8")?.narrative, { id: 8, title: "gta 6", theme: "gaming", newCoins1h: 0 });
  const rowsOf = (k) => byKey.get(k).coins.map((r) => r.narrative);
  assert.deepEqual(rowsOf("n:7")[0], N, "a row's narrative carries them too");
  assert.deepEqual(rowsOf("n:8")[0], M);
});

// ---------------------------------------------------------------- the quorum
const CAREFUL = "careful-model";
const isA = (req) => !!req.output_config.format.schema.properties.group;
const roleOf = (req) => (req.model === CAREFUL ? "C" : isA(req) ? "A" : "B");
function quorumScene({ kind = true, answer }) {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  const add = (mint, name, description) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, tracked: true }); m.mints.set(mint, { name, symbol: mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description, twitter: null, website: null }); };
  add("e1", "Elon Rocket", "Elon Musk launches a rocket");
  add("h1", "Hippo", "Moo Deng the pygmy hippo");
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000), calls = [];
  const client = async () => ({ messages: { create: async (req) => {
    const role = roleOf(req); calls.push({ role, req });
    const body = { coins: sentCoins(req).map((c) => answer(role, c)) };
    if (role === "A") body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } } });
  const t = NT({ model: m, db, cfg: { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, kind, batch: { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 }, quorum: { on: true } }, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
  db.narrAdd({ title: "moo deng the hippo", theme: "animals", key: titleKey("moo deng the hippo"), at: T0 - 100 });
  const of = (role) => calls.filter((c) => c.role === role).map((c) => c.req);
  return { t, db, clock, of };
}

test("quorum: A's pending outcome carries the checked kind, B is not asked for it, the tag alone decides agreement, and #agree stores the kind", async () => {
  const answer = (role, c) => {
    const k = role === "B" ? {} : c.name === "Elon Rocket" ? { nk: "person", about: "Elon Musk" } : { nk: "animal", about: "Moo Deng" };
    return c.name === "Elon Rocket" ? entry(c.n, "new", { title: role === "B" ? "Elon Musk Rockets" : "elon musk rocket", theme: "celebrity", ...k }) : entry(c.n, "existing", { id: 1, ...k });
  };
  const { t, db, clock, of } = quorumScene({ answer });
  for (const m of ["e1", "h1"]) t.offer(m, 30, { hot: true });
  clock.t += 1_000; await t.pump();
  assert.equal(of("A").length, 1);
  assert.ok(of("A")[0].system[0].text.includes("STORY KIND") && "nk" in of("A")[0].output_config.format.schema.properties.coins.items.properties);
  assert.deepEqual(db.tagGet("e1").pend, { kind: "new", key: "elon musk rocket", title: "elon musk rocket", theme: "celebrity", nk: "person", about: "Elon Musk" });
  assert.deepEqual(db.tagGet("h1").pend, { kind: "existing", id: 1, nk: "animal", about: "Moo Deng" });
  assert.equal(db.narrCount(), 1, "nothing made or set before B");
  assert.equal(db.narrGet(1).kind, undefined);
  // differing nk alone does not split an answer
  assert.ok(sameOutcome({ kind: "new", key: "x", nk: "person" }, { kind: "new", key: "x", nk: "animal" }));
  clock.t += QUORUM_STALE_MS; await t.pump();
  for (let i = 0; i < 4; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); }
  const B = of("B");
  assert.ok(B.length >= 1);
  for (const q of B) { assert.equal(q.system[0].text, SYSTEM_TEXT, "B: the plain instructions"); assert.equal(q.output_config.format.schema, REPLY_SCHEMA); }
  assert.equal(db.tagGet("e1").qs, Q.AGREED);
  const eid = db.tagGet("e1").narrativeId;
  assert.deepEqual(db.narrGet(eid), { id: eid, title: "elon musk rocket", theme: "celebrity", kind: "person", about: "Elon Musk" });
  assert.deepEqual(db.narrGet(1), { id: 1, title: "moo deng the hippo", theme: "animals", kind: "animal", about: "Moo Deng" });
  assert.deepEqual(t.tagOf("h1"), { id: 1, title: "moo deng the hippo", theme: "animals", kind: "animal", about: "Moo Deng" }, "the cached narrative is read again");
  const h = t.snapshot();
  assert.equal(h.kind.agreedSet, 2);
  t.stop();
});

test("quorum off-kind: NARRATIVE_KIND off sends today's A requests and stores no kind; health has no kind block", async () => {
  const answer = (role, c) => (c.name === "Elon Rocket" ? entry(c.n, "new", { title: "elon musk rocket", theme: "celebrity" }) : entry(c.n, "existing", { id: 1 }));
  const { t, db, clock, of } = quorumScene({ kind: false, answer });
  for (const m of ["e1", "h1"]) t.offer(m, 30, { hot: true });
  clock.t += 1_000; await t.pump();
  const A = of("A")[0];
  assert.ok(!A.system[0].text.includes("STORY KIND") && !userText(A.messages[0]).includes("[kind"));
  assert.equal(A.output_config.format.schema, REPLY_SCHEMA_BATCH);
  assert.ok(!("nk" in A.output_config.format.schema.properties.coins.items.properties));
  assert.deepEqual(db.tagGet("e1").pend, { kind: "new", key: "elon musk rocket", title: "elon musk rocket", theme: "celebrity" });
  assert.equal(t.snapshot().kind, undefined);
  t.stop();
});
