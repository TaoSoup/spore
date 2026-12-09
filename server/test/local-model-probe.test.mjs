// scripts/local-model-probe.mjs options and scripts/quorum-probe.mjs seededEntities (the live-shaped requests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "../scripts/local-model-probe.mjs";
import { seededEntities } from "../scripts/quorum-probe.mjs";

const BASE = ["--db", "d", "--ref", "r.json", "--out", "o"];

test("local-model-probe: --tune and --shape", () => {
  const plain = parseArgs(BASE);
  assert.deepEqual([plain.tune, plain.shape, plain.api], ["off", "plain", "ollama"]);
  const live = parseArgs([...BASE, "--api", "openai", "--tune", "on", "--shape", "live"]);
  assert.deepEqual([live.tune, live.shape, live.host, live.model], ["on", "live", "http://127.0.0.1:8090", "qwen4-35b-a3b"]);
  assert.throws(() => parseArgs([...BASE, "--tune", "on"]), /--tune on needs --api openai/);
  assert.throws(() => parseArgs([...BASE, "--api", "openai", "--tune", "yes"]), /--tune must be on or off/);
  assert.throws(() => parseArgs([...BASE, "--shape", "busy"]), /--shape must be plain or live/);
});

test("quorum-probe seededEntities: the entities known at the window end, most recently seen first, none later", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE entities (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)");
  const add = db.prepare("INSERT INTO entities (name, kind, key, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)");
  add.run("Elon Musk", "person", "elon musk", 100, 900);
  add.run("Zcash", "asset", "zcash", 200, 300);
  add.run("Later Thing", "product", "later thing", 2000, 2100); // created after the window end: not offered
  const ents = seededEntities(db, 1000);
  assert.deepEqual(ents.db.entRecent(10).map((e) => e.name), ["Elon Musk", "Zcash"]);
  assert.deepEqual(seededEntities(db, 1000, 1).db.entRecent(10).map((e) => e.name), ["Elon Musk"]);
  // a database without the table: an empty list
  assert.equal(seededEntities(new DatabaseSync(":memory:"), 1000).db.entCount(), 0);
});

// ---- the measurement harness (Dec 9): fair scoring, frozen requests, recorded replies, pass-through options ----
import { compare, scoreSets, labelOutcome, openaiOptions, RecordedRequests, freezeClient, repliesClient, lostAnswers, coinsBlock, coinNames, readShape, narrIds, setLines } from "../scripts/local-model-probe.mjs";

test("local-model-probe: harness flags and their checks", () => {
  const o = parseArgs(BASE);
  assert.deepEqual([o.freezeStrict, o.qwenText, o.order, o.keepNoneLine, o.freeze, o.repliesFrom, o.coins, o.labels], ["off", "off", "answer", "off", undefined, undefined, undefined, undefined]);
  assert.equal(o.given.size, 3); // db, ref, out
  const q = parseArgs([...BASE, "--api", "openai", "--tune", "on", "--qwen-text", "on", "--order", "evidence", "--keep-none-line", "on", "--freeze", "f.jsonl", "--freeze-strict", "on", "--replies-from", "r.jsonl", "--coins", "c.json", "--labels", "l.json", "--compact", "off"]);
  assert.deepEqual([q.qwenText, q.order, q.keepNoneLine, q.freeze, q.freezeStrict, q.repliesFrom, q.coins, q.labels], ["on", "evidence", "on", "f.jsonl", "on", "r.jsonl", "c.json", "l.json"]);
  assert.ok(q.given.has("compact") && !q.given.has("lean"));
  assert.throws(() => parseArgs([...BASE, "--api", "openai", "--order", "first"]), /--order must be answer or evidence/);
  assert.throws(() => parseArgs([...BASE, "--api", "openai", "--qwen-text", "yes"]), /--qwen-text must be on or off/);
  assert.throws(() => parseArgs([...BASE, "--qwen-text", "on"]), /--qwen-text needs --api openai/);
  assert.throws(() => parseArgs([...BASE, "--keep-none-line", "on"]), /--keep-none-line needs --api openai/);
  assert.throws(() => parseArgs([...BASE, "--freeze-strict", "on"]), /--freeze-strict needs --freeze/);
});

test("local-model-probe openaiOptions: unchanged without the new flags; under tune only the switches given", () => {
  const fixed = { host: "http://127.0.0.1:8090", model: "qwen4-35b-a3b", numCtx: 16384, timeoutMs: 15 * 60_000, sampling: { temperature: 0 } };
  // without tune: exactly the object the probe always passed
  assert.deepEqual(openaiOptions(parseArgs([...BASE, "--api", "openai"])), { ...fixed, tune: false, compact: false, lean: false, trim: false, ids: false, sameNew: false });
  assert.deepEqual(openaiOptions(parseArgs([...BASE, "--api", "openai", "--compact", "on", "--trim", "fields"])), { ...fixed, tune: false, compact: true, lean: false, trim: "fields", ids: false, sameNew: false });
  // with tune: TUNE gives the rest (no key at all, not even undefined)
  const t = openaiOptions(parseArgs([...BASE, "--api", "openai", "--tune", "on"]));
  assert.deepEqual(t, { ...fixed, tune: true, ids: false });
  for (const k of ["compact", "lean", "trim", "sameNew", "qwenText", "order", "keepNoneLine"]) assert.ok(!(k in t), k);
  const t2 = openaiOptions(parseArgs([...BASE, "--api", "openai", "--tune", "on", "--compact", "off", "--qwen-text", "on", "--order", "evidence", "--keep-none-line", "off", "--sampling", "temperature=0.7,top_p=0.8,top_k=20,min_p=0,presence_penalty=0,seed=1"]));
  assert.deepEqual(t2, { ...fixed, sampling: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 0, seed: 1 }, tune: true, compact: false, qwenText: true, order: "evidence", keepNoneLine: false, ids: false });
  // without tune the Qwen options still go only when given
  assert.deepEqual(openaiOptions(parseArgs([...BASE, "--api", "openai", "--order", "answer"])).order, "answer");
});

const N = { kind: "none" }, E = (id) => ({ kind: "existing", id }), W = (title) => ({ kind: "new", title });
test("local-model-probe compare: strict counts an unanswered coin as wrong, answered-only as always, split by the reference's answer", () => {
  const ref = [
    { mint: "a", C: N, stratum: "none" }, { mint: "b", C: N, stratum: "none" }, { mint: "c", C: E(5), stratum: "tagged" },
    { mint: "d", C: W("big cat"), stratum: "tagged" }, { mint: "e", C: null }, { mint: "f", C: E(7), stratum: "tagged" },
  ];
  const run = [
    { mint: "a", A: N, B: null, C: E(5) }, { mint: "b", A: null, B: N, C: N }, { mint: "c", A: E(5), B: E(6), C: E(5) },
    { mint: "d", A: W("Big Cat!"), B: N, C: null }, { mint: "e", A: N, B: N, C: N },
    // f: no row at all (the run never read it): unanswered in every read
  ];
  const c = compare(ref, run);
  assert.deepEqual([c.coins, c.refNone, c.refFiled], [5, 2, 3]);
  assert.deepEqual({ agree: c.A.agree, n: c.A.n, strict: c.A.strict, unanswered: c.A.unanswered }, { agree: 3, n: 3, strict: { agree: 3, n: 5 }, unanswered: 2 });
  assert.deepEqual(c.A.byRef, { none: { agree: 1, answered: 1, coins: 2 }, filed: { agree: 2, answered: 2, coins: 3 } });
  assert.deepEqual([c.B.agree, c.B.n, c.B.strict.agree, c.B.unanswered], [1, 3, 1, 2]);
  assert.deepEqual([c.C.agree, c.C.n, c.C.strict.agree, c.C.strict.n], [2, 3, 2, 5]);
  assert.match(setLines("t", c).join("\n"), /\| A quick \(batch prompt\) \| 60\.0 \(3\/5\) \| 100\.0 \(3\/3\) \| 2 \| 50\.0 \(1\/2\) \| 66\.7 \(2\/3\) \|/);
});

test("local-model-probe scoreSets: fair, all, --coins and --labels (split left out)", () => {
  const ref = { rows: [{ mint: "a", C: E(1) }, { mint: "b", C: E(99) }, { mint: "c", C: N }] };
  const report = { offeredIds: [1, 2], rows: [{ mint: "a", A: E(1), B: E(1), C: E(1) }, { mint: "b", A: E(99), B: N, C: N }, { mint: "c", A: N, B: E(2), C: N }] };
  const labels = { a: { kind: "existing", id: 1 }, b: { kind: "split" }, c: { kind: "new", title: "x" } };
  const s = scoreSets(ref, report, { coins: ["b", "c"], labels });
  assert.deepEqual([s.fair.coins, s.fair.leftOutNotOffered, s.all.coins, s.coins.coins, s.labels.coins, s.labels.splitLeftOut, s.labelsCoins.coins], [2, 1, 3, 2, 2, 1, 1]);
  assert.deepEqual([s.all.A.strict.agree, s.labels.A.strict.agree, s.labels.C.strict.agree], [3, 1, 1]);
  assert.deepEqual([labelOutcome({ kind: "split" }), labelOutcome({ kind: "existing" }), labelOutcome({ kind: "new", title: " " })], [null, null, null]);
  assert.deepEqual(labelOutcome({ kind: "new", title: "big cat" }), { kind: "new", title: "big cat" });
  assert.equal(scoreSets(ref, report).labels, undefined);
});

// a request as the tagger builds it (Anthropic-shaped), with a narratives list, things and coins
const reqOf = ({ model = "claude-haiku-5-5", sys = "SYSTEM A", narr = ["9 | culture | nothing ever happens"], things = ["1 | person | Elon"], coins = ['{"n":1,"name":"Cat","symbol":"CAT"}'], group = false } = {}) => ({
  model, max_tokens: 900, system: [{ type: "text", text: sys, cache_control: { type: "ephemeral" } }],
  messages: [{ role: "user", content: [{ type: "text", text: `<narratives>\n${narr.join("\n")}\n</narratives>\n<things>\n${things.join("\n")}\n</things>\n` }, { type: "text", text: `${group ? "<group>\n</group>\n" : ""}<coins>\n[\n${coins.join(",\n")}\n]\n</coins>` }] }],
  output_config: { format: { type: "json_schema", schema: { type: "object", properties: { coins: {}, ...(group ? { group: {} } : null) } } } },
});
const recOf = (req, reply, extra = {}) => ({ system: "x", ns: [1], stop: "end_turn", in: 10, out: 5, reply, req, ...extra });

test("local-model-probe RecordedRequests: exact, same read (other system text), loose by coin names, unmatched, reused", () => {
  assert.equal(coinsBlock("a\n<coins>\n[x]\n</coins>\nb"), "<coins>\n[x]\n</coins>");
  assert.equal(coinNames('<coins>\n[\n{"n":1,"name":"Cat","symbol":"CAT","no_text":true},\n{"n":2,"name":"Dog","symbol":"D"}\n]\n</coins>'), "Cat|CAT\nDog|D");
  assert.notEqual(readShape(reqOf({ group: true })), readShape(reqOf()));
  assert.notEqual(readShape(reqOf({ model: "claude-sonnet-5-5" })), readShape(reqOf()));
  assert.deepEqual([...narrIds(reqOf({ narr: ["9 | a | b", "2839 | c | d [older]"] }))].sort((a, b) => a - b), [9, 2839]);
  const r1 = reqOf(), r2 = reqOf({ coins: ['{"n":1,"name":"Dog","symbol":"D"}'] }), r3 = reqOf({ model: "claude-sonnet-5-5", sys: "SYSTEM C" });
  const book = new RecordedRequests([recOf(r1, "one"), recOf(r2, "two"), recOf(r3, "three"), recOf(r1, "one again")]);
  assert.equal(book.match(reqOf()).rec.reply, "one");
  assert.equal(book.match(reqOf()).rec.reply, "one again"); // the second record of the same key, in order
  const again = book.match(reqOf());
  assert.deepEqual([again.rec.reply, book.stats.reused], ["one again", 1]);
  const shape = book.match(reqOf({ sys: "SYSTEM A, edited since", coins: ['{"n":1,"name":"Dog","symbol":"D"}'] }));
  assert.deepEqual([shape.how, shape.rec.reply], ["shape", "two"]);
  const loose = book.match(reqOf({ model: "claude-sonnet-5-5", sys: "SYSTEM C2", coins: ['{"n":1,"name":"Cat","symbol":"CAT","pair_narrative":"moved on"}'] }));
  assert.deepEqual([loose.how, loose.rec.reply], ["loose", "three"]);
  assert.equal(book.match(reqOf({ coins: ['{"n":1,"name":"Owl","symbol":"O"}'] })), null);
  // another offered list / things than the record: counted
  book.match(reqOf({ sys: "SYSTEM A", narr: ["9 | culture | nothing ever happens", "12 | x | y"], things: [] }));
  const s = book.summary();
  assert.deepEqual([s.requests, s.exact, s.shape, s.loose, s.unmatched, s.narrDrift, s.thingsDrift, s.recordsUnused], [7, 4, 1, 1, 1, 1, 1, 0]);
});

test("local-model-probe RecordedRequests: no loose match between copies of one name (copycats), nor for a request naming a coin twice", () => {
  const X = '{"n":1,"name":"Trumpmas","symbol":"TRUMPMAS","description":"copy X"}', Y = '{"n":1,"name":"Trumpmas","symbol":"TRUMPMAS","description":"copy Y"}';
  const C = { model: "claude-sonnet-5-5", sys: "SYSTEM C" };
  // Y recorded first: before the fix X's drifted request loose-matched Y's record and sent Y's text under X's number
  const book = new RecordedRequests([recOf(reqOf({ ...C, coins: [Y] }), "Y"), recOf(reqOf({ ...C, coins: [X] }), "X")]);
  assert.equal(book.match(reqOf({ ...C, coins: ['{"n":1,"name":"Trumpmas","symbol":"TRUMPMAS","description":"copy X, edited"}'] })), null);
  assert.deepEqual([book.stats.ambiguous, book.stats.unmatched, book.stats.loose], [1, 1, 0]);
  // Y still exact-matches its own record afterwards, unused (nothing reused)
  const y = book.match(reqOf({ ...C, coins: [Y] }));
  assert.deepEqual([y.how, y.rec.reply, book.stats.reused], ["exact", "Y", 0]);
  // the same coin in another read (another shape) does not make the name ambiguous: a lone copy per read still matches loosely
  const solo = new RecordedRequests([recOf(reqOf({ ...C, coins: [Y] }), "Y"), recOf(reqOf({ coins: [X] }), "X quick")]);
  assert.deepEqual([solo.match(reqOf({ ...C, coins: ['{"n":1,"name":"Trumpmas","symbol":"TRUMPMAS","description":"moved on"}'] })).how, solo.stats.ambiguous], ["loose", 0]);
  // the same coin recorded twice in one read with the same line (n apart) is one coin: still matches loosely
  const twice = new RecordedRequests([recOf(reqOf({ ...C, coins: [Y] }), "Y1"), recOf(reqOf({ ...C, coins: ['{"n":2,"name":"Dog","symbol":"D"}', Y.replace('"n":1', '"n":3')] }), "Y2")]);
  assert.equal(twice.match(reqOf({ ...C, coins: ['{"n":1,"name":"Trumpmas","symbol":"TRUMPMAS"}'] })).how, "loose");
  // a card's copies in one request (the name twice): the coin order could differ from the record's, so no loose match
  const card = [X, Y.replace('"n":1', '"n":2')];
  const cards = new RecordedRequests([recOf(reqOf({ ...C, coins: card }), "card")]);
  assert.equal(cards.match(reqOf({ ...C, coins: card })).how, "exact", "an exact match is not affected");
  assert.equal(cards.match(reqOf({ ...C, coins: [X.replace("copy X", "drifted"), Y.replace('"n":1', '"n":2')] })), null);
  assert.deepEqual([cards.summary().ambiguous, cards.summary().unmatched], [1, 1]);
});

test("local-model-probe freezeClient: the recorded system, messages and output_config go out; strict makes a miss an error", async () => {
  const rec = reqOf({ narr: ["9 | culture | nothing ever happens", "2819 | memes | longcat [older]"], things: ["1 | person | Elon", "2 | org | X"] });
  rec.output_config.effort = "medium";
  const book = new RecordedRequests([recOf(rec, "r")]);
  const sent = [];
  const inner = async () => ({ vision: () => "no", messages: { create: async (req) => { sent.push(req); return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins: [{ n: 1, kind: "existing", id: 2819 }, { n: 2, kind: "existing", id: 9 }, { n: 3, kind: "existing", id: 4444 }] }) }] }; } } });
  const c = await freezeClient(inner, book)();
  assert.equal(c.vision(), "no");
  const rebuilt = reqOf({ narr: ["9 | culture | nothing ever happens", "2839 | crypto | longnose [older]"] });
  await c.messages.create({ ...rebuilt, max_tokens: 777 });
  assert.equal(sent[0].max_tokens, 777);
  assert.deepEqual([sent[0].system, sent[0].messages, sent[0].output_config], [rec.system, rec.messages, rec.output_config]);
  // 2819 was offered by the record only: the tagger drops it (4444 was offered by neither: not the freeze's doing)
  assert.deepEqual([book.stats.narrDrift, book.stats.thingsDrift, book.stats.lostAnswers], [1, 1, 1]);
  assert.equal(lostAnswers("not json", new Set(), new Set([1])), 0);
  // a request without a record: sent as rebuilt, or (strict) an error the engines treat as a refused request
  const miss = reqOf({ coins: ['{"n":1,"name":"Owl","symbol":"O"}'] });
  await c.messages.create(miss);
  assert.equal(sent[1], miss);
  const strict = await freezeClient(inner, new RecordedRequests([]), { strict: true })();
  await assert.rejects(strict.messages.create(miss), (e) => e.status === 400 && /--freeze-strict/.test(e.message));
});

test("local-model-probe repliesClient: the recorded reply as the recording client handed it, nothing sent anywhere", async () => {
  const req = reqOf();
  const book = new RecordedRequests([recOf(req, '{"coins":[{"n":1,"kind":"none","topics":[]}]}', { stop: "max_tokens", in: 1200, out: 80, serverMs: 4000 })]);
  const c = await repliesClient(book, { model: "qwen4-35b-a3b" })();
  const res = await c.messages.create(req);
  assert.deepEqual(res, { model: "qwen4-35b-a3b", local: true, stop_reason: "max_tokens", usage: { input_tokens: 1200, output_tokens: 80 }, content: [{ type: "text", text: '{"coins":[{"n":1,"kind":"none","topics":[]}]}' }], timing: { totalMs: 4000 } });
  const none = await c.messages.create(reqOf({ coins: ['{"n":1,"name":"Owl","symbol":"O"}'] }));
  assert.deepEqual([none.content[0].text, book.stats.unmatched], ['{"coins":[]}', 1]);
});
