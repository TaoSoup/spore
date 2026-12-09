// lib/local-openai.mjs: the tagger's request as an OpenAI chat-completions body (system, pictures, the reply schema as
// json_schema, thinking off, sampling), the client's answers and failures in the tagger's shapes, the loopback-only host,
// the probe's --api/--sampling flags and the one-token choice read from top_logprobs. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toOpenAI, openaiClientFactory, parseSampling, chooseOption, optionLines, QWEN_NOTHINK_SAMPLING, DEFAULT_SAMPLING } from "../lib/local-openai.mjs";
import { classifyError, buildRequest } from "../lib/narrtags.mjs";
import { parseArgs } from "../scripts/local-model-probe.mjs";

const coin = (mint) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), description: "says what it is about", website: null, twitter: null, post: null, parent: null, asks: 0 });
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
/** A fetch that answers `reply(body)` (an object = 200 JSON, a number = that status, an Error = thrown) and keeps each call. */
function fakeFetch(reply) {
  const calls = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const r = reply(body, calls.length);
    if (r instanceof Error) throw r;
    if (typeof r === "number") return { ok: false, status: r, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => r };
  };
  f.calls = calls;
  return f;
}
const chat = (content, extra = {}) => ({ choices: [{ message: { content }, finish_reason: "stop", ...extra }], usage: { prompt_tokens: 900, completion_tokens: 40 }, timings: { prompt_ms: 1500, predicted_ms: 1000, prompt_per_second: 600, predicted_per_second: 40 } });

// TUNE before Dec 9 (window 7 added the Qwen text and the evidence order, window 8 the Qwen picture rules): the tests of the older behaviour pin it
const PRE_DEC9 = Object.freeze({ qwenText: false, order: "answer", qwenPictures: false });

test("toOpenAI: one system text (cache marks dropped), pictures as data-URL parts after their line, the schema as strict json_schema, thinking off, Claude-only fields left out", () => {
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [{ ...coin("a"), picture: png }, coin("b")], narratives: [{ id: 1, title: "ai bubble", theme: "ai" }], fresh: [], pictures: true });
  assert.ok(req.thinking && req.system[0].cache_control);
  const o = toOpenAI(req, { model: "qwen4" });
  assert.equal(o.model, "qwen4");
  assert.deepEqual([o.stream, o.max_tokens, o.temperature], [false, req.max_tokens, 0]);
  assert.equal(o.messages[0].role, "system");
  assert.equal(o.messages[0].content, req.system.map((b) => b.text).join(""));
  const parts = o.messages[1].content;
  assert.ok(Array.isArray(parts));
  const img = parts.findIndex((p) => p.type === "image_url");
  assert.ok(img > 0 && parts[img - 1].type === "text", "the picture follows its text");
  assert.match(parts[img].image_url.url, /^data:image\/png;base64,/);
  const sent = o.response_format.json_schema.schema, orig = req.output_config.format.schema;
  assert.deepEqual([o.response_format.type, o.response_format.json_schema.name, o.response_format.json_schema.strict], ["json_schema", "answer", true]);
  // two coins: exactly two entries, numbered 1 and 2 in order, each otherwise the original entry
  const c = sent.properties.coins;
  assert.deepEqual([c.type, c.items, c.minItems, c.maxItems, c.prefixItems.length], ["array", undefined, 2, 2, 2], "no items: false (llama-server refuses a false schema)");
  assert.deepEqual(c.prefixItems.map((p) => p.properties.n), [{ type: "integer", const: 1 }, { type: "integer", const: 2 }]);
  assert.deepEqual({ ...c.prefixItems[1], properties: { ...c.prefixItems[1].properties, n: orig.properties.coins.items.properties.n } }, orig.properties.coins.items);
  assert.equal(orig.properties.coins.items.properties.n.const, undefined, "the frozen original is untouched");
  assert.deepEqual(o.chat_template_kwargs, { enable_thinking: false, reasoning_effort: "off" });
  for (const k of ["thinking", "output_config", "system"]) assert.equal(o[k], undefined, k);
  assert.ok(!JSON.stringify(o).includes("cache_control"));
  // text only: one plain string; no schema: json_object; sampling spread into the body
  const t = toOpenAI({ max_tokens: 50, system: "s", messages: [{ role: "user", content: [{ type: "text", text: "x" }, { type: "text", text: "y" }] }] }, { model: "m", sampling: QWEN_NOTHINK_SAMPLING });
  assert.equal(t.messages[1].content, "xy");
  assert.deepEqual(t.response_format, { type: "json_object" });
  assert.deepEqual([t.temperature, t.top_p, t.top_k, t.min_p, t.presence_penalty], [0.7, 0.8, 20, 0, 1.5]);
});

test("openaiClientFactory: posts to /v1/chat/completions, answers in the SDK's shape with timings; length -> max_tokens; thinking-only replies are empty and counted", async () => {
  const stats = {};
  const f = fakeFetch((b, n) => (n === 1 ? chat('{"coins":[]}') : n === 2 ? chat("{", { finish_reason: "length" }) : { choices: [{ message: { content: "", reasoning_content: "let me think" } }] }));
  const client = await openaiClientFactory({ host: "http://127.0.0.1:8090/", model: "qwen4", fetchFn: f, stats })();
  const req = { max_tokens: 64, system: "s", messages: [{ role: "user", content: "hi" }] };
  const a = await client.messages.create(req);
  assert.equal(f.calls[0].url, "http://127.0.0.1:8090/v1/chat/completions");
  assert.deepEqual([a.model, a.local, a.stop_reason, a.content[0].text], ["qwen4", true, "end_turn", '{"coins":[]}']);
  assert.deepEqual(a.usage, { input_tokens: 900, output_tokens: 40 });
  assert.deepEqual([a.timing.promptMs, a.timing.genMs, a.timing.promptPerS, a.timing.genPerS], [1500, 1000, 600, 40]);
  assert.equal((await client.messages.create(req)).stop_reason, "max_tokens");
  const c = await client.messages.create(req);
  assert.equal(c.content[0].text, "");
  assert.equal(stats.thinkingLeaks, 1);
});

test("openaiClientFactory: failures in classifyError's classes, never the server's words; a host off this machine is refused", async () => {
  const req = { max_tokens: 8, system: "", messages: [{ role: "user", content: "x" }] };
  const cls = async (reply) => { const c = await openaiClientFactory({ host: "http://localhost:8090", model: "m", fetchFn: fakeFetch(reply) })(); try { await c.messages.create(req); } catch (e) { return [classifyError(e).cls, e.message]; } return null; };
  assert.equal((await cls(() => 404))[0], "model_not_found");
  assert.equal((await cls(() => 503))[0], "server_error");
  assert.equal((await cls(() => 400))[0], "bad_request");
  assert.equal((await cls(() => new TypeError("fetch failed: secret detail")))[0], "network");
  assert.ok(!(await cls(() => new TypeError("fetch failed: secret detail")))[1].includes("secret"));
  const te = new Error("t"); te.name = "TimeoutError";
  assert.equal((await cls(() => te))[0], "timeout");
  for (const h of ["http://10.0.0.5:8090", "https://example.com", "http://127.0.0.1:8090/v1", "ftp://127.0.0.1"]) assert.throws(() => openaiClientFactory({ host: h, model: "m" }), /on this machine/, h);
});

test("parseSampling: default temperature 0, 'qwen' the card's non-thinking set, key=value pairs checked by key and range", () => {
  assert.deepEqual(parseSampling(""), DEFAULT_SAMPLING);
  assert.deepEqual(parseSampling(undefined), { temperature: 0 });
  assert.deepEqual(parseSampling("Qwen"), QWEN_NOTHINK_SAMPLING);
  assert.deepEqual(parseSampling("temperature=0.2, top_k=20,presence_penalty=0"), { temperature: 0.2, top_k: 20, presence_penalty: 0 });
  for (const bad of ["temp=0.2", "temperature", "temperature=", "temperature=3", "top_k=2.5", "top_p=x", "seed=-1", "a=b=c"]) assert.throws(() => parseSampling(bad), /sampling/, bad);
});

test("local-model-probe flags: --api ollama by default, openai accepted, anything else and bad sampling refused", () => {
  const base = ["--db", "d", "--ref", "r", "--out", "o"];
  assert.deepEqual([parseArgs(base).api, parseArgs(base).sampling], ["ollama", ""]);
  const o = parseArgs([...base, "--api", "openai", "--host", "http://127.0.0.1:8090", "--model", "qwen4", "--sampling", "qwen"]);
  assert.deepEqual([o.api, o.host, o.model, o.sampling], ["openai", "http://127.0.0.1:8090", "qwen4", "qwen"]);
  const d = parseArgs([...base, "--api", "openai"]);
  assert.deepEqual([d.host, d.model], ["http://127.0.0.1:8090", "qwen4-35b-a3b"], "openai never falls back to Ollama's port");
  assert.throws(() => parseArgs([...base, "--api", "vllm"]), /--api/);
  assert.throws(() => parseArgs([...base, "--sampling", "temp=1"]), /sampling/);
});

const lp = (pairs) => ({ choices: [{ message: { content: pairs[0][0] }, finish_reason: "length", logprobs: { content: [{ token: pairs[0][0], logprob: Math.log(pairs[0][1]), top_logprobs: pairs.map(([token, p]) => ({ token, logprob: Math.log(p) })) }] } }] });

test("chooseOption: one token with top_logprobs; the pick and per-option probabilities from the letters (spellings added, the chosen token once)", async () => {
  const f = fakeFetch(() => lp([["B", 0.6], [" B", 0.1], ["A", 0.2], ["b", 0.05], ["The", 0.05]]));
  const r = await chooseOption({ host: "http://127.0.0.1:8090", model: "q", system: "sys", question: "Same subject?", options: ["yes", "no", "unsure"], fetchFn: f });
  const body = f.calls[0].body;
  assert.deepEqual([body.max_tokens, body.logprobs, body.top_logprobs, body.temperature], [1, true, 20, 0]);
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false, reasoning_effort: "off" });
  assert.equal(body.messages[0].content, "sys");
  assert.match(body.messages[1].content, /A\. yes\nB\. no\nC\. unsure/);
  assert.match(body.messages[1].content, /\(A-C\)/);
  assert.deepEqual([r.pick, r.letter], [1, "B"]);
  assert.ok(Math.abs(r.mass - 0.95) < 1e-9, String(r.mass));
  assert.ok(Math.abs(r.probs[1] - 0.75 / 0.95) < 1e-9 && Math.abs(r.probs[0] - 0.2 / 0.95) < 1e-9 && r.probs[2] === 0);
});

test("chooseOption: low letter mass is unusable; no logprobs falls back to the plain letter with no confidence; option count checked", async () => {
  const low = await chooseOption({ host: "http://127.0.0.1:8090", model: "q", question: "q", options: ["x", "y"], fetchFn: fakeFetch(() => lp([["I", 0.7], ["A", 0.2], ["B", 0.1]])) });
  assert.deepEqual([low.pick, low.why], [null, "low_mass"]);
  const plain = await chooseOption({ host: "http://127.0.0.1:8090", model: "q", question: "q", options: ["x", "y"], fetchFn: fakeFetch(() => chat("B")) });
  assert.deepEqual([plain.pick, plain.letter, plain.probs, plain.why], [1, "B", null, "no_logprobs"]);
  const junk = await chooseOption({ host: "http://127.0.0.1:8090", model: "q", question: "q", options: ["x", "y"], fetchFn: fakeFetch(() => chat("Sure")) });
  assert.equal(junk.pick, null);
  await assert.rejects(chooseOption({ model: "q", question: "q", options: ["only"] }), /2 to 26/);
  await assert.rejects(chooseOption({ model: "q", question: "q", options: Array.from({ length: 27 }, (_, i) => `o${i}`) }), /2 to 26/);
  await assert.rejects(chooseOption({ host: "http://8.8.8.8", model: "q", question: "q", options: ["a", "b"] }), /on this machine/);
  assert.equal(optionLines(["a\n b", "c".repeat(300)]).split("\n")[1].length, 3 + 200);
});

test("exactCoins: a k-tuple only for coins numbered 1..k in the <coins> block; anything else unchanged", async () => {
  const { exactCoins, coinNumbers } = await import("../lib/local-openai.mjs");
  const schema = { type: "object", properties: { coins: { type: "array", items: { type: "object", properties: { n: { type: "integer" }, kind: { type: "string" } }, required: ["n", "kind"] } } }, required: ["coins"] };
  const t = (ns) => `<narratives>[{"n": 9}]</narratives>\n<coins>\n[${ns.map((n) => `{"n": ${n}, "name": "x"}`).join(",")}]\n</coins>`;
  assert.deepEqual(coinNumbers(t([1, 2, 3])), [1, 2, 3], "numbers outside <coins> are not read");
  assert.equal(coinNumbers("no block"), null);
  assert.equal(exactCoins(schema, t([1, 2, 3])).properties.coins.maxItems, 3);
  for (const ns of [[2, 3], [1, 3], [1, 1]]) assert.equal(exactCoins(schema, t(ns)), schema, String(ns));
  assert.equal(exactCoins(schema, "no coins"), schema);
  const other = { type: "object", properties: { tags: { type: "array", items: { type: "string" } } } };
  assert.equal(exactCoins(other, t([1])), other);
  assert.equal(exactCoins(undefined, t([1])), undefined);
});

test("compact mode: short keys in the schema (required too) with a legend in the system text; the reply comes back with the long keys", async () => {
  const { shortKeys, longKeys } = await import("../lib/local-openai.mjs");
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b")], narratives: [{ id: 1, title: "ai bubble", theme: "ai" }], fresh: [], pictures: false });
  const o = toOpenAI(req, { model: "q", compact: true });
  const c = o.response_format.json_schema.schema.properties.c;
  assert.ok(c && !o.response_format.json_schema.schema.properties.coins);
  const item = c.prefixItems[0];
  assert.deepEqual(Object.keys(item.properties), ["n", "k", "i", "t", "th", "r", "l"]);
  assert.deepEqual(item.required, ["n", "k", "i", "t", "th", "r", "l"]);
  assert.deepEqual(Object.keys(item.properties.l.properties), ["s", "h", "ks"]);
  assert.equal(item.properties.n.const, 1);
  assert.match(o.messages[0].content, /Reply with short JSON keys: c=coins, k=kind, i=id, t=title, th=theme, r=retitle, l=line, s=subject, h=happened, ks=keys\./);
  assert.equal(toOpenAI(req, { model: "q" }).messages[0].content.includes("short JSON keys"), false, "off by default");
  const back = JSON.parse(longKeys('{"c":[{"n":1,"k":"existing","i":1,"t":"","th":"ai","r":"","l":{"s":"x","h":"y","ks":["z"]}}]}'));
  assert.deepEqual(back, { coins: [{ n: 1, kind: "existing", id: 1, title: "", theme: "ai", retitle: "", line: { subject: "x", happened: "y", keys: ["z"] } }] });
  assert.equal(longKeys("not json"), "not json");
  assert.equal(shortKeys({ type: "object", properties: { k: { type: "string" }, kind: { type: "string" } } }), null, "a schema already using a short name is left alone");
  // through the client: the compact reply is read as the long one
  const f = fakeFetch(() => chat('{"c":[{"n":1,"k":"none","i":0,"t":"","th":"other","r":"","l":{"s":"","h":"","ks":[]}}]}'));
  const client = await openaiClientFactory({ host: "http://127.0.0.1:8090", model: "q", compact: true, fetchFn: f })();
  const a = await client.messages.create(req);
  assert.equal(JSON.parse(a.content[0].text).coins[0].kind, "none");
});

test("lean answers: one shape per kind without the fields that kind never uses; the line and n kept; readReply reads them", async () => {
  const { leanSchema } = await import("../lib/local-openai.mjs");
  const { readReply } = await import("../lib/narrtags.mjs");
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b"), coin("c")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], pictures: false });
  const o = toOpenAI(req, { model: "q", lean: true });
  const e = o.response_format.json_schema.schema.properties.coins.prefixItems[1];
  const shape = Object.fromEntries(e.anyOf.map((b) => [b.properties.kind.const, Object.keys(b.properties)]));
  assert.deepEqual(shape, { existing: ["n", "kind", "id", "retitle", "line"], new: ["n", "kind", "title", "theme", "line"], none: ["n", "kind", "line"] });
  for (const b of e.anyOf) { assert.equal(b.properties.n.const, 2); assert.deepEqual(b.required, Object.keys(b.properties)); }
  // with short keys too
  const both = toOpenAI(req, { model: "q", lean: true, compact: true }).response_format.json_schema.schema.properties.c.prefixItems[0].anyOf;
  assert.deepEqual(both.map((b) => b.properties.k.const), ["existing", "new", "none"]);
  // the tagger reads lean entries as before
  const r = readReply(JSON.stringify({ coins: [
    { n: 1, kind: "existing", id: 7, retitle: "", line: { subject: "x", happened: "y", keys: ["x"] } },
    { n: 2, kind: "new", title: "dog meme", theme: "animals", line: { subject: "", happened: "", keys: [] } },
    { n: 3, kind: "none", line: { subject: "Dug", happened: "New character introduced", keys: ["Dug"] } },
  ] }), { count: 3, offered: new Set([7]) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.answers.map((a) => a.kind), ["existing", "new", "none"]);
  assert.equal(r.answers[0].id, 7);
  assert.equal(r.answers[1].title, "dog meme");
  assert.ok(r.answers[2].line, "a none keeps its line");
  const plain = { type: "object", properties: { tags: { type: "array", items: { type: "string" } } } };
  assert.equal(leanSchema(plain), plain);
});

test("trimmed answers: no n (put back by position), none's line and existing's retitle optional; readReply reads them", async () => {
  const { trimSchema, numberCoins, openaiClientFactory } = await import("../lib/local-openai.mjs");
  const { readReply } = await import("../lib/narrtags.mjs");
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b"), coin("c")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], pictures: false });
  const o = toOpenAI(req, { model: "q", lean: true, trim: true });
  assert.match(o.messages[0].content, /Leave out "n"/);
  const e = o.response_format.json_schema.schema.properties.coins.prefixItems[0];
  const req2 = Object.fromEntries(e.anyOf.map((b) => [b.properties.kind.const, { props: Object.keys(b.properties), required: b.required }]));
  assert.deepEqual(req2.none, { props: ["kind", "line"], required: ["kind"] });
  assert.deepEqual(req2.existing, { props: ["kind", "id", "retitle", "line"], required: ["kind", "id", "line"] });
  assert.deepEqual(req2.new, { props: ["kind", "title", "theme", "line"], required: ["kind", "title", "theme", "line"] });
  // not a tuple: nothing to trim
  assert.equal(trimSchema({ type: "object", properties: { coins: { type: "array", items: {} } } }), null);
  assert.equal(numberCoins("not json"), "not json");
  // the client puts n back (also with short keys) and the tagger reads the reply
  const reply = { c: [{ k: "existing", i: 7, l: { s: "x", h: "y", ks: ["x"] } }, { k: "none" }, { k: "new", t: "dog meme", th: "animals", l: { s: "", h: "", ks: [] } }] };
  let sent;
  const fetchFn = async (_u, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }] }) }; };
  const client = await openaiClientFactory({ model: "q", lean: true, trim: true, compact: true, fetchFn })();
  const a = await client.messages.create(req);
  assert.ok(!("n" in sent.response_format.json_schema.schema.properties.c.prefixItems[0].anyOf[0].properties));
  const body = JSON.parse(a.content[0].text);
  assert.deepEqual(body.coins.map((c) => c.n), [1, 2, 3]);
  const r = readReply(a.content[0].text, { count: 3, offered: new Set([7]) });
  assert.deepEqual(r.answers.map((x) => x.kind), ["existing", "none", "new"]);
  assert.equal(r.answers[0].id, 7);
  assert.equal(r.answers[1].line, undefined);
  // without trim the reply is left alone
  const plainClient = await openaiClientFactory({ model: "q", fetchFn: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{"coins":[{"kind":"none"}]}' } }] }) }) })();
  assert.equal((await plainClient.messages.create(req)).content[0].text, '{"coins":[{"kind":"none"}]}');
});

test("trim 'fields' keeps n and the reply as written; only the empty-field parts become optional", async () => {
  const { isTrimmed } = await import("../lib/local-openai.mjs");
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], pictures: false });
  const o = toOpenAI(req, { model: "q", lean: true, trim: "fields" });
  assert.doesNotMatch(o.messages[0].content, /Leave out "n"/);
  assert.match(o.messages[0].content, /Leave out "retitle"/);
  assert.equal(isTrimmed(o), false);
  const e = o.response_format.json_schema.schema.properties.coins.prefixItems[1];
  const by = Object.fromEntries(e.anyOf.map((b) => [b.properties.kind.const, b]));
  assert.equal(by.none.properties.n.const, 2);
  assert.deepEqual(by.none.required, ["n", "kind"]);
  assert.deepEqual(by.existing.required, ["n", "kind", "id", "line"]);
  assert.deepEqual(by.new.required, ["n", "kind", "title", "theme", "line"]);
});

test("lean: an existing entry may only name an offered story id; no stories offered = no existing shape", async () => {
  const { offeredIds, leanSchema } = await import("../lib/local-openai.mjs");
  const narratives = [{ id: 7, title: "ai bubble", theme: "ai" }, { id: 3, title: "dog meme", theme: "animals" }];
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b")], narratives, fresh: [{ id: 12, title: "new one", theme: "other" }], pictures: false });
  const text = (c) => (typeof c === "string" ? c : c.map((p) => p.text ?? "").join(""));
  assert.deepEqual(offeredIds(text(req.messages[0].content)), [3, 7, 12]);
  const o = toOpenAI(req, { model: "q", lean: true, compact: true, ids: true });
  const ex = o.response_format.json_schema.schema.properties.c.prefixItems[0].anyOf.find((b) => b.properties.k.const === "existing");
  assert.deepEqual(ex.properties.i, { type: "integer", enum: [3, 7, 12] });
  // none offered
  const empty = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a")], narratives: [], fresh: [], pictures: false });
  assert.deepEqual(offeredIds(text(empty.messages[0].content)), []);
  const kinds = toOpenAI(empty, { model: "q", lean: true, ids: true }).response_format.json_schema.schema.properties.coins.prefixItems[0].anyOf.map((b) => b.properties.kind.const);
  assert.deepEqual(kinds, ["new", "none"]);
  // no narratives block: nothing limited
  assert.equal(offeredIds("<coins>[]</coins>"), null);
  const plain = toOpenAI(req, { model: "q", lean: false }).response_format.json_schema.schema.properties.coins.prefixItems[0];
  assert.ok(!plain.properties.id.enum);
  const s = { type: "object", properties: { coins: { type: "array", items: { type: "object", properties: { kind: { type: "string", enum: ["existing", "new", "none"] }, id: { type: "integer" } } } } } };
  assert.equal(leanSchema(s).properties.coins.items.anyOf[0].properties.id.enum, undefined);
});

test("ids off: lean keeps the schema's id; sameNew adds its note only when asked", async () => {
  const { SAME_NEW_NOTE } = await import("../lib/local-openai.mjs");
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], pictures: false });
  const o = toOpenAI(req, { model: "q", lean: true });
  const ex = o.response_format.json_schema.schema.properties.coins.prefixItems[0].anyOf.find((b) => b.properties.kind.const === "existing");
  assert.equal(ex.properties.id.enum, undefined);
  assert.ok(!o.messages[0].content.includes(SAME_NEW_NOTE));
  assert.ok(toOpenAI(req, { model: "q", lean: true, sameNew: true }).messages[0].content.endsWith(SAME_NEW_NOTE));
});

test("tune: only the tagger's coin reads change shape (and post lines take the voice grammar); story headers, the topics-only re-ask and the theme questions go out as they are", async () => {
  const { isTaggerSchema, TUNE, TOPICS_NOTE, POST_LINES_NOTE, PAIR_NOTE } = await import("../lib/local-openai.mjs");
  const { buildTopicsRequest, REPLY_SCHEMA_REFS_KIND } = await import("../lib/narrtags.mjs");
  const pl = await import("../lib/post-lines.mjs"), sh = await import("../lib/story-headers.mjs"), th = await import("../lib/themes.mjs");
  const others = [
    buildTopicsRequest({ coins: [coin("a"), coin("b")] }),
    th.buildPickRequest({ tag: "dog", list: ["a", "b"] }),
    { model: "x", max_tokens: 100, system: "s", messages: [{ role: "user", content: "<coins>\n[\n{\"n\":1}\n]\n</coins>" }], output_config: { format: { type: "json_schema", schema: pl.REPLY_SCHEMA } } },
    { model: "x", max_tokens: 100, system: "s", messages: [{ role: "user", content: "u" }], output_config: { format: { type: "json_schema", schema: sh.REPLY_SCHEMA } } },
    th.buildPairRequest({ a: { tag: "x", coins: 2, shown: [{ name: "X", symbol: "X" }] }, b: { tag: "twitter", coins: 2, shown: [{ name: "T", symbol: "T" }] }, together: { coins: 1, deployers: 1 } }),
  ];
  for (const r of others) {
    assert.equal(isTaggerSchema(r.output_config.format.schema), false);
    const o = toOpenAI(r, { model: "q", tune: true });
    assert.deepEqual(toOpenAI(r, { model: "q", tune: true, voice: false }).response_format.json_schema.schema, r.output_config.format.schema, "schema unchanged (the voice grammar aside)");
    const sys = Array.isArray(r.system) ? r.system.map((b) => b.text).join("") : r.system;
    // the Qwen-only notes (stage 2): topics-only asks get TOPICS_NOTE, post lines POST_LINES_NOTE, Pair PAIR_NOTE;
    // nothing else changes
    const note = r === others[0] ? TOPICS_NOTE : r === others[2] ? POST_LINES_NOTE : r === others[4] ? PAIR_NOTE : "";
    assert.equal(o.messages[0].content, sys + note, "system text unchanged but for its note");
    assert.equal(toOpenAI(r, { model: "q" }).messages[0].content, sys, "untuned: no note");
  }
  // the tagger's request with topics, refs and kind: tuned (tuple, one shape per kind, short keys, notes) and read back
  assert.deepEqual(TUNE, { exact: true, lean: true, compact: true, trim: "fields", sameNew: true, qwenText: true, order: "evidence", qwenPictures: true });
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], refs: true, kind: true, topics: true });
  assert.equal(isTaggerSchema(req.output_config.format.schema), true);
  assert.equal(isTaggerSchema(REPLY_SCHEMA_REFS_KIND), true);
  const o = toOpenAI(req, { model: "q", tune: true });
  const s = o.response_format.json_schema.schema;
  assert.equal(s.properties.c.prefixItems.length, 2);
  const shapes = s.properties.c.prefixItems[0].anyOf;
  assert.deepEqual(shapes.map((b) => b.properties.k.const), ["existing", "new", "none"]);
  for (const b of shapes) for (const k of ["tp", "rf"]) assert.ok(k in b.properties, `${k} kept in ${b.properties.k.const}`);
  assert.match(o.messages[0].content, /Reply with short JSON keys:/);
  assert.match(o.messages[0].content, /no id yet/);
  // the reply in short keys comes back in long keys with n
  const reply = { c: [{ n: 1, k: "existing", i: 7, l: { s: "x", h: "y", ks: ["x"] }, tp: ["ai"], rf: [], p: null, nk: "event", a: "x" }, { n: 2, k: "none", tp: [], rf: [], p: null, nk: "other", a: "" }] };
  const fetchFn = async (url, init) => (init?.body ? { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }] }) } : { ok: false, status: 404, json: async () => ({}) });
  const client = await openaiClientFactory({ model: "q", tune: true, fetchFn })();
  const back = JSON.parse((await client.messages.create(req)).content[0].text);
  assert.deepEqual(back.coins.map((c) => [c.n, c.kind, c.id ?? null]), [[1, "existing", 7], [2, "none", null]]);
  assert.deepEqual(back.coins[0].topics, ["ai"]);
  assert.equal(back.coins[0].line.subject, "x");
  // a topics-only request through the same tuned client: the reply as written (no key swap)
  const tReq = buildTopicsRequest({ coins: [coin("a")] });
  const tClient = await openaiClientFactory({ model: "q", tune: true, fetchFn: async (u, init) => (init?.body ? { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"coins":[{"n":1,"topics":["ai"]}]}' } }] }) } : { ok: false, status: 404, json: async () => ({}) }) })();
  assert.equal((await tClient.messages.create(tReq)).content[0].text, '{"coins":[{"n":1,"topics":["ai"]}]}');
});

test("Pair note (tune only): isPairSchema knows the Pair schema only; none by default (window 3), pairNote sets one for the probes", async () => {
  const { isPairSchema, PAIR_NOTE } = await import("../lib/local-openai.mjs");
  const th = await import("../lib/themes.mjs");
  assert.equal(isPairSchema(th.PAIR_SCHEMA), true);
  assert.equal(isPairSchema(th.PICK_SCHEMA), false);
  assert.equal(isPairSchema({ type: "object", properties: { same: { type: "string" }, story: {}, why: {} } }), false);
  assert.equal(isPairSchema({ type: "object", properties: { same: { type: "boolean" }, story: {}, why: {}, extra: {} } }), false);
  assert.equal(PAIR_NOTE, "", "no note measured better than none");
  const req = th.buildPairRequest({ a: { tag: "a", coins: 2, shown: [] }, b: { tag: "b", coins: 2, shown: [] }, together: { coins: 2, deployers: 2 } });
  const sys = req.system.map((b) => b.text).join("");
  assert.equal(toOpenAI(req, { model: "q", tune: true }).messages[0].content, sys + PAIR_NOTE);
  assert.equal(toOpenAI(req, { model: "q", tune: true, pairNote: "\n\nNOTE" }).messages[0].content, sys + "\n\nNOTE");
  assert.equal(toOpenAI(req, { model: "q", tune: true, pairNote: "" }).messages[0].content, sys);
  assert.equal(toOpenAI(req, { model: "q" }).messages[0].content, sys, "untuned: no note");
  // through the client: the posted body carries the replacement
  let body = null;
  const fetchFn = async (u, init) => { if (init?.body) { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"same":true}' } }] }) }; } return { ok: false, status: 404, json: async () => ({}) }; };
  await (await openaiClientFactory({ model: "q", tune: true, pairNote: "\n\nOTHER", fetchFn })()).messages.create(req);
  assert.equal(body.messages[0].content, sys + "\n\nOTHER");
});

test("voice grammar (tune only): kind before happened, claim/pitch happened must open with a voice hasVoice accepts; other kinds free", async () => {
  const { voiceSchema, VOICE_CLAIM, VOICE_PITCH } = await import("../lib/local-openai.mjs");
  const pl = await import("../lib/post-lines.mjs");
  const req = pl.buildRequest({ posts: [{ handle: "a", text: "GTA 6 has dogs that wait by their owners", at: 1 }], nowS: 2, variant: "local" });
  const tuned = toOpenAI(req, { model: "q", tune: true }).response_format.json_schema.schema;
  const shapes = tuned.properties.posts.items.anyOf;
  assert.deepEqual(shapes.map((s) => s.properties.kind.enum), [["claim"], ["pitch"], pl.KINDS.filter((k) => k !== "claim" && k !== "pitch")]);
  for (const s of shapes) {
    assert.deepEqual(Object.keys(s.properties), ["n", "subject", "kind", "happened", "keys", "from"]);
    assert.deepEqual(s.required, ["n", "subject", "kind", "happened", "keys", "from"]);
    assert.equal(s.additionalProperties, false);
  }
  assert.equal(shapes[0].properties.happened.pattern, VOICE_CLAIM);
  assert.equal(shapes[1].properties.happened.pattern, VOICE_PITCH);
  assert.deepEqual(shapes[2].properties.happened, { type: "string" });
  assert.deepEqual(toOpenAI(req, { model: "q", tune: true, voice: false }).response_format.json_schema.schema, pl.REPLY_SCHEMA);
  assert.deepEqual(toOpenAI(req, { model: "q" }).response_format.json_schema.schema, pl.REPLY_SCHEMA, "untuned: the schema as asked");
  assert.equal(voiceSchema({ type: "object", properties: { same: { type: "boolean" } } }), null);
  // every line the grammar allows passes the attribution check; the forms Qwen was refused for are not allowed
  const claim = new RegExp(VOICE_CLAIM), pitch = new RegExp(VOICE_PITCH);
  const claims = ["Poster says GTA 6 dogs wait by their owners", "Claimed to feature dogs staying by owners", "Reportedly pulled from Cash App", "Argues pork should be paired to pepe", "According to the post, a trend took off", "Quoted post claimed 46 million posts"];
  const pitches = ["Could start a new meme meta", "Run a gold coin because everyone loves gold", "Poster asks for a coin about Pongpong", "Proposal for a hamster coin", "What if dogs ran the chain", "Bring back the OG monke", "Let's launch the wall"];
  for (const h of claims) { assert.ok(claim.test(h), h); assert.ok(pl.hasVoice("claim", h), h); }
  for (const h of pitches) { assert.ok(pitch.test(h), h); assert.ok(pl.hasVoice("pitch", h), h); }
  for (const h of ["Features dogs that wait and howl", "Equated to Israel and pumpfun", "Described as an internet meme", "Calls it the symbol of natural intelligence", "Called the final brainrot", "Introduced as the happiest tortoise", "Says", "Says \"hi\" to all", "Saysomething big happened", "Cashapp says", "Features a detail wheredogsstay", "Elon Musk says the wall is coming"]) {
    assert.equal(claim.test(h), false, h);
  }
  for (const h of ["Running a coin", "Run wild", "Meet Pongpong", "Could"]) assert.equal(pitch.test(h), false, h);
  for (const h of ["the quick brown fox jumps says nothing new", "Say what you will", "one two three four says yes"]) if (claim.test(h)) assert.ok(pl.hasVoice("claim", h), h);
});

test("vision(): read from GET /props (modalities.vision), again after VISION_TTL_MS; a failed read is not kept; a 404 or no field is unknown", async () => {
  const { VISION_TTL_MS, VISION_RETRY_MS } = await import("../lib/local-openai.mjs");
  let t = 1_000_000, props = { status: 200, body: { modalities: { vision: false } } }, reads = 0;
  const fetchFn = async (url, init) => {
    if (String(url).endsWith("/props")) {
      reads++;
      if (props instanceof Error) throw props;
      return { ok: props.status === 200, status: props.status, json: async () => props.body };
    }
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "{}" } }] }) };
  };
  const make = openaiClientFactory({ model: "q", fetchFn, now: () => t });
  const c = await make();
  assert.equal(c.vision(), "no");
  assert.equal(reads, 1);
  // within the TTL no new read; after it a read starts and its answer shows on the next call
  props = { status: 200, body: { modalities: { vision: true } } };
  t += VISION_TTL_MS - 1; assert.equal(c.vision(), "no"); assert.equal(reads, 1);
  t += 1; assert.equal(c.vision(), "no"); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(c.vision(), "yes"); assert.equal(reads, 2);
  // a failed read keeps the last answer and is tried again only after VISION_RETRY_MS (no stream of reads to a dead server)
  props = new Error("down"); t += VISION_TTL_MS;
  c.vision(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(reads, 3);
  assert.equal(c.vision(), "yes"); await new Promise((r) => setImmediate(r));
  assert.equal(reads, 3, "not again within the retry wait");
  props = { status: 503, body: {} }; t += VISION_RETRY_MS;
  c.vision(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(reads, 4, "read again after the wait");
  assert.equal(c.vision(), "yes", "a 503 (loading) is a failed read: the last answer stays"); assert.equal(reads, 4);
  t += VISION_RETRY_MS;
  // a 404 (a server without /props) or no modalities field: unknown
  props = { status: 404, body: {} }; t += VISION_TTL_MS;
  c.vision(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  assert.equal(c.vision(), "unknown");
  props = { status: 200, body: { model: "x" } }; t += VISION_TTL_MS;
  const c2 = await openaiClientFactory({ model: "q", fetchFn, now: () => t })();
  assert.equal(c2.vision(), "unknown");
});

test("stage 2 fixes (tune only): topics note on tagger reads with topics, topics-only room, empty fields optional and read back as empty", async () => {
  const { TOPICS_NOTE, TOPICS_ONLY_BASE, TOPICS_ONLY_OUT, trimFieldsNote } = await import("../lib/local-openai.mjs");
  const { buildTopicsRequest, readReply } = await import("../lib/narrtags.mjs");
  // the tagger's read with topics: the note; without topics: none
  const withT = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b")], narratives: [], fresh: [], refs: true, kind: true, topics: true });
  const noT = buildRequest({ model: "claude-haiku-5-5", coins: [coin("a"), coin("b")], narratives: [], fresh: [], refs: true, kind: true });
  assert.ok(toOpenAI(withT, { model: "q", tune: true, ...PRE_DEC9 }).messages[0].content.includes(TOPICS_NOTE));
  assert.ok(!toOpenAI(noT, { model: "q", tune: true, ...PRE_DEC9 }).messages[0].content.includes(TOPICS_NOTE));
  assert.ok(!toOpenAI(withT, { model: "q" }).messages[0].content.includes(TOPICS_NOTE), "untuned: no note");
  // topics-only: at least BASE + OUT a coin, never less than the request gave
  const t3 = buildTopicsRequest({ coins: [coin("a"), coin("b"), coin("c")] });
  assert.equal(toOpenAI(t3, { model: "q", tune: true }).max_tokens, Math.max(t3.max_tokens, TOPICS_ONLY_BASE + TOPICS_ONLY_OUT * 3));
  assert.equal(toOpenAI({ ...t3, max_tokens: 5000 }, { model: "q", tune: true }).max_tokens, 5000);
  assert.equal(toOpenAI(t3, { model: "q" }).max_tokens, t3.max_tokens);
  // trimmed: a none entry needs only n, kind and topics; parody_of is optional everywhere
  const o = toOpenAI(withT, { model: "q", tune: true, ...PRE_DEC9 });
  const shapes = o.response_format.json_schema.schema.properties.c.prefixItems[0].anyOf;
  const req = Object.fromEntries(shapes.map((b) => [b.properties.k.const, b.required]));
  assert.deepEqual(req.none, ["n", "k", "tp"]);
  assert.ok(!req.new.includes("p") && req.new.includes("rf") && !req.existing.includes("p"));
  assert.match(o.messages[0].content, /leave out "parody_of" when it names no coin, and for a none coin leave out "refs", "about", "nk" when empty/);
  assert.equal(trimFieldsNote({}), "");
  // a none entry without them reads as empty: refs [], parody, nk and about null; topics kept
  const r = readReply(JSON.stringify({ coins: [{ n: 1, kind: "none", topics: ["opium", "bird"] }, { n: 2, kind: "none", topics: [] }] }), { count: 2, offered: new Set(), refs: true, kind: true, topics: true });
  assert.equal(r.ok, true);
  assert.deepEqual([r.answers[0].refs, r.answers[0].parody, r.answers[0].nk, r.answers[0].about, r.answers[0].topics], [[], null, null, null, ["opium", "bird"]]);
});

// ---- Dec 9 Qwen variants: qwenText, order "evidence", keepNoneLine; explicit options over TUNE ----

/** Every tagger request shape the live system can send (pictures, refs, batch, kind, cont, topics), three coins, a story offered (an [older] one with cont). */
function taggerVariants() {
  const out = [];
  for (const pictures of [false, true]) for (const refs of [false, true]) for (const batch of [false, true]) for (const kind of [false, true]) for (const cont of [false, true]) for (const topics of [false, true]) {
    const req = buildRequest({ model: "local", coins: [coin("a"), coin("b"), coin("c")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], recalled: cont ? [{ id: 3, title: "old dog", theme: "animals" }] : null, pictures, refs, things: [{ id: 1, kind: "person", name: "X" }], batch: batch ? { hint: { word: "a", coins: 3 }, page: ["p"] } : null, kind, cont, topics });
    out.push({ req, name: JSON.stringify({ pictures, refs, batch, kind, cont, topics }) });
  }
  return out;
}
const sysOf = (r) => (Array.isArray(r.system) ? r.system.map((b) => b.text).join("") : r.system);
const sentSchema = (o) => o.response_format.json_schema?.schema;
const entryShapes = (s) => { const c = s.properties.coins ?? s.properties.c, first = c.prefixItems?.[0] ?? c.items; return first.anyOf ?? [first]; };
const kindOf = (b) => (b.properties.kind ?? b.properties.k)?.const ?? "all";
async function nonTaggerRequests() {
  const { buildTopicsRequest } = await import("../lib/narrtags.mjs");
  const pl = await import("../lib/post-lines.mjs"), sh = await import("../lib/story-headers.mjs"), th = await import("../lib/themes.mjs");
  return [
    buildTopicsRequest({ coins: [coin("a"), coin("b")] }),
    pl.buildRequest({ posts: [{ handle: "a", text: "GTA 6 has dogs that wait by their owners", at: 1 }], nowS: 2, variant: "local" }),
    th.buildPairRequest({ a: { tag: "x", coins: 2, shown: [] }, b: { tag: "y", coins: 2, shown: [] }, together: { coins: 1, deployers: 1 } }),
    th.buildPickRequest({ tag: "dog", list: ["a", "b"] }),
    { model: "x", max_tokens: 100, system: "s", messages: [{ role: "user", content: "u" }], output_config: { format: { type: "json_schema", schema: sh.REPLY_SCHEMA } } },
  ];
}
const SHAPES = [{}, { tune: true }, { lean: true }, { lean: true, compact: true }, { lean: true, trim: "fields" }, { lean: true, trim: true, compact: true }, { trim: "fields" }, { exact: false, lean: true }, { tune: true, voice: false }, { tune: true, pairNote: "\n\nP" }];

test("new options off: every body as before (the pre-Dec 9 pipeline restated from its parts), tune on and off, tagger, post-lines, topics-only, Pair and other schemas", async () => {
  const m = await import("../lib/local-openai.mjs");
  // the pipeline as it was: tune replaced the five switches, the notes in this order, the schema in this order
  const before = (req, { tune = false, exact = true, compact = false, lean = false, trim = false, ids = false, sameNew = false, pairNote = m.PAIR_NOTE, voice = true }) => {
    if (tune) ({ exact, lean, compact, trim, sameNew } = m.TUNE);
    let system = sysOf(req), schema = req.output_config?.format?.schema ?? null;
    const text = typeof req.messages[0].content === "string" ? req.messages[0].content : req.messages[0].content.map((b) => b?.text ?? "").join("");
    const tagger = m.isTaggerSchema(schema), topicsOnly = m.isTopicsOnlySchema(schema), postLines = m.isPostLinesSchema(schema);
    const withTopics = topicsOnly || (tagger && !!schema.properties.coins.items.properties.topics);
    if (!tagger) exact = lean = compact = trim = sameNew = ids = false;
    if (tune && withTopics) system += m.TOPICS_NOTE;
    if (tune && postLines) system += m.POST_LINES_NOTE;
    if (tune && voice && postLines && schema) schema = m.voiceSchema(schema) ?? schema;
    if (tune && pairNote && m.isPairSchema(schema)) system += pairNote;
    if (exact && schema) schema = m.exactCoins(schema, text);
    if (lean && schema) schema = m.leanSchema(schema, ids ? m.offeredIds(text) : null);
    if (sameNew && schema) system += m.SAME_NEW_NOTE;
    if (trim && schema) { const dropN = trim !== "fields"; const t = m.trimSchema(schema, { dropN }); if (t) { schema = t; system += (dropN ? m.TRIM_N_NOTE : "") + m.TRIM_NOTE + m.trimFieldsNote(t); } }
    if (compact && schema) { const s = m.shortKeys(schema); if (s) { schema = s.schema; system += `\n\nReply with short JSON keys: ${s.legend}. Each short key holds exactly what its long field above holds.`; } }
    return { system, schema };
  };
  const reqs = [...taggerVariants().map((v) => v.req), ...(await nonTaggerRequests())];
  let n = 0;
  for (const r of reqs) for (const c of SHAPES) {
    const o = toOpenAI(r, { model: "q", ...PRE_DEC9, ...c }), want = before(r, c);
    assert.equal(o.messages[0].content, want.system, JSON.stringify(c));
    assert.deepEqual(sentSchema(o) ?? null, want.schema, JSON.stringify(c));
    // the new options at their defaults change nothing either
    assert.deepEqual(toOpenAI(r, { model: "q", ...c, qwenText: false, order: "answer", keepNoneLine: false, qwenPictures: false }), o);
    // without tune the new options are off by default: the body is the pre-Dec 9 one with nothing passed
    if (!c.tune) assert.deepEqual(toOpenAI(r, { model: "q", ...c }), o);
    n++;
  }
  assert.equal(n, reqs.length * SHAPES.length);
  // the client sends the same bodies with the switches left undefined (tune decides) as toOpenAI does
  const r = taggerVariants().at(-1).req;
  let sent;
  const fetchFn = async (u, init) => { if (init?.body) { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ choices: [{ message: { content: "{}" } }] }) }; } return { ok: false, status: 404, json: async () => ({}) }; };
  for (const c of [{}, { tune: true }, { lean: true, trim: "fields", compact: true }]) {
    await (await openaiClientFactory({ model: "q", fetchFn, ...c })()).messages.create(r);
    assert.deepEqual(sent, JSON.parse(JSON.stringify(toOpenAI(r, { model: "q", ...c }))), JSON.stringify(c));
  }
});

test("qwenText: only tagger schemas change; every anchor found in every tagger variant and shape; no contradicting line left", async () => {
  const { qwenSystemText, isQwenTextMissed, QWEN_SELF_PROMO, QWEN_TOPICS_NOTE, TOPICS_NOTE, TRIM_NOTE, TRIM_NOTE_KEEP_LINE } = await import("../lib/local-openai.mjs");
  for (const r of await nonTaggerRequests()) for (const c of SHAPES) assert.deepEqual(toOpenAI(r, { model: "q", ...c, qwenText: true }), toOpenAI(r, { model: "q", ...c }), "not a tagger schema: as without");
  const shapes = [...SHAPES, { tune: true, order: "evidence" }, { tune: true, keepNoneLine: true }, { tune: true, compact: false }, { lean: true, trim: true, order: "evidence" }, { exact: false, order: "evidence" }];
  for (const { req, name } of taggerVariants()) for (const c of shapes) {
    const o = toOpenAI(req, { model: "q", ...c, qwenText: true }), plain = toOpenAI(req, { model: "q", ...c });
    const s = o.messages[0].content, tag = `${name} ${JSON.stringify(c)}`;
    assert.equal(isQwenTextMissed(o), false, tag);
    assert.deepEqual([o.messages[1], o.response_format, o.max_tokens], [plain.messages[1], plain.response_format, plain.max_tokens], `only the system text changes: ${tag}`);
    for (const gone of ["Always fill every field", "is always given", "can still be about something", "Name the coin's own subject instead", "When you give about, it names the coin's own subject", TRIM_NOTE, TRIM_NOTE_KEEP_LINE, "when empty."]) assert.ok(!s.includes(gone), `${gone}: ${tag}`);
    assert.equal(s.split(QWEN_SELF_PROMO).length, 2, tag);
    assert.equal(s.split("\n\nOUTPUT\nReturn one entry per coin, in coin order").length, 2, tag);
    if (c.tune && /"topics":true/.test(name)) { assert.ok(s.includes(QWEN_TOPICS_NOTE) && !s.includes(TOPICS_NOTE), tag); }
    if (/"kind":true/.test(name)) assert.match(s, /they never decide kind\./, tag);
    if (/"cont":true/.test(name)) assert.match(s, /Such a subject still needs a story other coins could share/, tag);
    // the OUTPUT lists each kind's fields in the order the grammar writes them (required first, then optional)
    const long = entryShapes(sentSchema(toOpenAI(req, { model: "q", ...c, compact: false })));
    for (const b of long) {
      const keys = Object.keys(b.properties), req2 = keys.filter((k) => b.required.includes(k)), opt = keys.filter((k) => !b.required.includes(k));
      const line = b.properties.kind?.const ? s.split("\n").find((l) => l.startsWith(`- "${b.properties.kind.const}": `)) : s.split("\n").find((l) => l.startsWith("Every entry writes these fields"));
      assert.ok(line?.includes(req2.join(", ") + (opt.length ? "; then " : ".")), `${kindOf(b)} ${tag}: ${line}`);
    }
    // straight from the function: nothing missing
    assert.deepEqual(qwenSystemText(sysOf(req), sentSchema(toOpenAI(req, { model: "q", ...c, compact: false }))).missing, [], tag);
  }
});

test("qwenText: a missing anchor refuses the whole rewrite: the text goes out unmodified, the body is marked and the client counts it", async () => {
  const { qwenSystemText, isQwenTextMissed } = await import("../lib/local-openai.mjs");
  const req = buildRequest({ model: "local", coins: [coin("a"), coin("b")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], refs: true, kind: true, topics: true, cont: true, recalled: [{ id: 3, title: "x", theme: "other" }] });
  const sys = sysOf(req), schema = sentSchema(toOpenAI(req, { model: "q", tune: true, compact: false }));
  assert.deepEqual(qwenSystemText(sys.replace("Always fill every field", "Fill every field"), schema).missing, ["output"]);
  assert.deepEqual(qwenSystemText(sys.replace("can still be about something", "x"), schema).missing, ["topics"]);
  assert.deepEqual(qwenSystemText(sys.replace("names the coin's own subject", "names it"), schema).missing, ["cont"]);
  assert.deepEqual(qwenSystemText(`${sys}\n${sys}`, schema).missing.length > 0, true, "an anchor twice is missing too");
  assert.deepEqual(qwenSystemText("no tagger text", schema).text, null);
  // a field in the schema whose section is not in the text: refused (kind)
  assert.ok(qwenSystemText(sys.replace("Otherwise nk \"other\" and about \"\".", ""), schema).missing.includes("kind"));
  // through toOpenAI and the client
  const broken = { ...req, system: [{ type: "text", text: sys.replace("Always fill every field", "Fill every field") }] };
  const o = toOpenAI(broken, { model: "q", tune: true, qwenText: true });
  assert.equal(isQwenTextMissed(o), true);
  assert.deepEqual(o, toOpenAI(broken, { model: "q", tune: true }), "unmodified: as without qwenText");
  assert.equal(isQwenTextMissed(toOpenAI(req, { model: "q", tune: true, qwenText: true })), false);
  const stats = {};
  const fetchFn = async (u, init) => (init?.body ? { ok: true, json: async () => ({ choices: [{ message: { content: "{}" } }] }) } : { ok: false, status: 404, json: async () => ({}) });
  const client = await openaiClientFactory({ model: "q", tune: true, qwenText: true, fetchFn, stats })();
  await client.messages.create(req);
  assert.equal(stats.qwenTextMisses, undefined);
  await client.messages.create(broken);
  assert.equal(stats.qwenTextMisses, 1);
});

test("order evidence: n, line, kind, then the rest in every shape (exact, lean, trim, compact, items); line required everywhere, none too", async () => {
  const { evidenceSchema } = await import("../lib/local-openai.mjs");
  const req = buildRequest({ model: "local", coins: [coin("a"), coin("b"), coin("c")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], refs: true, kind: true, topics: true });
  const cases = [
    [{ tune: true, order: "evidence" }, "l", "k", "n"],
    [{ tune: true, compact: false, order: "evidence" }, "line", "kind", "n"],
    [{ lean: true, trim: true, compact: true, order: "evidence" }, "l", "k", null],
    [{ order: "evidence" }, "line", "kind", "n"],
    [{ exact: false, lean: true, order: "evidence" }, "line", "kind", "n"],
    [{ exact: false, order: "evidence" }, "line", "kind", "n"],
  ];
  for (const [c, l, k, n] of cases) {
    const s = sentSchema(toOpenAI(req, { model: "q", ...c })), coins = s.properties.coins ?? s.properties.c;
    const entries = coins.prefixItems ?? [coins.items];
    if (c.exact !== false) assert.equal(entries.length, 3);
    for (const e of entries) for (const b of e.anyOf ?? [e]) {
      const keys = Object.keys(b.properties), tag = `${JSON.stringify(c)} ${kindOf(b)}`;
      assert.deepEqual(keys.slice(0, n ? 3 : 2), n ? [n, l, k] : [l, k], tag);
      assert.ok(b.required.includes(l), `line required: ${tag}`);
      // the grammar writes required fields first: line is still 2nd (or 1st without n)
      assert.deepEqual(keys.filter((x) => b.required.includes(x)).slice(0, n ? 3 : 2), n ? [n, l, k] : [l, k], tag);
      assert.deepEqual(b.required, keys.filter((x) => b.required.includes(x)), "required in property order");
    }
    // the same fields as the answer order, only moved
    const a = sentSchema(toOpenAI(req, { model: "q", ...c, order: "answer" })), ac = a.properties.coins ?? a.properties.c;
    const ae = ac.prefixItems ?? [ac.items];
    entries.forEach((e, i) => (e.anyOf ?? [e]).forEach((b, j) => assert.deepEqual(Object.keys(b.properties).sort(), Object.keys((ae[i].anyOf ?? [ae[i]])[j].properties).sort())));
  }
  assert.throws(() => toOpenAI(req, { model: "q", order: "decision" }), /order must be/);
  const other = { type: "object", properties: { tags: { type: "array", items: { type: "string" } } } };
  assert.equal(evidenceSchema(other), other);
  // not a tagger schema: order is ignored
  const pl = await import("../lib/post-lines.mjs");
  const p = pl.buildRequest({ posts: [{ handle: "a", text: "x y z", at: 1 }], nowS: 2, variant: "local" });
  assert.deepEqual(toOpenAI(p, { model: "q", tune: true, order: "evidence", keepNoneLine: true }), toOpenAI(p, { model: "q", tune: true }));
});

test("keepNoneLine: with trim a none entry's line stays required (answer order kept); evidence implies it; the trim note no longer says to leave the line out", async () => {
  const { TRIM_NOTE, TRIM_NOTE_KEEP_LINE } = await import("../lib/local-openai.mjs");
  const req = buildRequest({ model: "local", coins: [coin("a"), coin("b")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], refs: true, kind: true, topics: true });
  const none = (c) => entryShapes(sentSchema(toOpenAI(req, { model: "q", ...c }))).find((b) => kindOf(b) === "none");
  assert.deepEqual(none({ tune: true, ...PRE_DEC9 }).required, ["n", "k", "tp"], "before Dec 9: line optional, written after topics");
  assert.deepEqual(none({ tune: true, ...PRE_DEC9, keepNoneLine: true }).required, ["n", "k", "l", "tp"]);
  assert.deepEqual(Object.keys(none({ tune: true, ...PRE_DEC9, keepNoneLine: true }).properties).slice(0, 3), ["n", "k", "l"], "answer order kept");
  assert.deepEqual(none({ tune: true }).required, ["n", "l", "k", "tp"], "tune (window 7): evidence order, line required");
  assert.deepEqual(none({ tune: true, order: "evidence" }).required, ["n", "l", "k", "tp"]);
  assert.deepEqual(none({ tune: true, order: "evidence", keepNoneLine: false }).required, ["n", "l", "k", "tp"], "evidence implies it");
  assert.deepEqual(none({ lean: true, trim: true, keepNoneLine: true }).required, ["kind", "line", "topics"]);
  const sys = (c) => toOpenAI(req, { model: "q", ...c }).messages[0].content;
  assert.ok(sys({ tune: true, ...PRE_DEC9 }).includes(TRIM_NOTE));
  assert.ok(sys({ tune: true, ...PRE_DEC9, keepNoneLine: true }).includes(TRIM_NOTE_KEEP_LINE) && !sys({ tune: true, ...PRE_DEC9, keepNoneLine: true }).includes(TRIM_NOTE));
  assert.ok(!sys({ tune: true }).includes(TRIM_NOTE), "tune (window 7): the Qwen text says it in OUTPUT");
  assert.ok(!sys({ tune: true, order: "evidence" }).includes(TRIM_NOTE));
  // with the Qwen text the OUTPUT says the line is written for every coin
  assert.match(sys({ tune: true, keepNoneLine: true, qwenText: true }), /line is written for every coin, "none" too/);
  assert.match(sys({ tune: true }), /line is written for every coin, "none" too/, "tune (window 7)");
  assert.match(sys({ tune: true, qwenText: true, order: "answer" }), /a "none" coin then leaves it out/);
  // without trim nothing to keep: the line was required already
  assert.deepEqual(toOpenAI(req, { model: "q", lean: true, keepNoneLine: true }), toOpenAI(req, { model: "q", lean: true }));
});

test("an evidence-order reply (short keys, trimmed, n dropped) reads back through longKeys, numberCoins and readReply to the same coins as the answer-order reply", async () => {
  const { readReply } = await import("../lib/narrtags.mjs");
  const req = buildRequest({ model: "local", coins: [coin("a"), coin("b"), coin("c")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], refs: true, kind: true, topics: true });
  const line = { s: "Dug", h: "New character introduced", ks: ["Dug"] }, empty = { s: "", h: "", ks: [] };
  // the same answers written in the two orders the grammars allow
  const answer = { c: [
    { n: 1, k: "existing", i: 7, l: line, rf: [], nk: "other", a: "", tp: ["ai"] },
    { n: 2, k: "new", t: "dog meme", th: "animals", l: line, rf: [{ i: 0, name: "Dug", k: "product", span: "Dug" }], nk: "meme_character", a: "Dug", tp: ["dug"] },
    { n: 3, k: "none", l: empty, tp: [] }, // an empty line, as Gemma's full schema always writes it (the evidence grammar requires one)
  ] };
  const evidence = { c: [
    { n: 1, l: line, k: "existing", i: 7, rf: [], nk: "other", a: "", tp: ["ai"] },
    { n: 2, l: line, k: "new", t: "dog meme", th: "animals", rf: [{ i: 0, name: "Dug", k: "product", span: "Dug" }], nk: "meme_character", a: "Dug", tp: ["dug"] },
    { n: 3, l: empty, k: "none", tp: [] },
  ] };
  const dropN = { c: evidence.c.map(({ n, ...e }) => e) };
  const read = async (c, reply) => {
    let sent;
    const fetchFn = async (u, init) => { if (!init?.body) return { ok: false, status: 404, json: async () => ({}) }; sent = JSON.parse(init.body); return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }] }) }; };
    const a = await (await openaiClientFactory({ model: "q", fetchFn, ...c })()).messages.create(req);
    return { r: readReply(a.content[0].text, { count: 3, offered: new Set([7]), refs: true, kind: true, topics: true }), sent };
  };
  const A = await read({ tune: true }, answer), E = await read({ tune: true, order: "evidence" }, evidence), T = await read({ lean: true, trim: true, compact: true, order: "evidence" }, dropN);
  assert.equal(Object.keys(E.sent.response_format.json_schema.schema.properties.c.prefixItems[0].anyOf[0].properties)[1], "l");
  assert.ok(!("n" in T.sent.response_format.json_schema.schema.properties.c.prefixItems[0].anyOf[0].properties));
  for (const x of [A, E, T]) assert.equal(x.r.ok, true);
  assert.deepEqual(E.r, A.r);
  assert.deepEqual(T.r, A.r);
  assert.deepEqual(A.r.answers.map((a) => a.kind), ["existing", "new", "none"]);
  assert.equal(A.r.answers[1].line.subject, "Dug");
  assert.equal(A.r.answers[1].refs[0].kind, "product", "a ref's own k comes back as kind");
});

test("explicit options win over TUNE (tune gives only the defaults); without tune nothing changes", async () => {
  const { TUNE, SAME_NEW_NOTE } = await import("../lib/local-openai.mjs");
  const req = buildRequest({ model: "local", coins: [coin("a"), coin("b")], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], refs: true, kind: true, topics: true });
  const o = (c) => toOpenAI(req, { model: "q", ...c });
  const t = o({ tune: true });
  assert.ok(sentSchema(t).properties.c, "tune: short keys");
  assert.deepEqual(o({ tune: true, ...TUNE }), t, "TUNE's own values passed: the same");
  assert.deepEqual(o({ tune: true, compact: undefined, lean: undefined }), t, "undefined is not given");
  const noCompact = o({ tune: true, compact: false });
  assert.ok(sentSchema(noCompact).properties.coins && !noCompact.messages[0].content.includes("short JSON keys"));
  assert.deepEqual(entryShapes(sentSchema(noCompact)).map(kindOf), ["existing", "new", "none"], "still lean");
  assert.ok(!entryShapes(sentSchema(o({ tune: true, lean: false, compact: false })))[0].anyOf && kindOf(entryShapes(sentSchema(o({ tune: true, lean: false, compact: false })))[0]) === "all");
  assert.ok(!o({ tune: true, sameNew: false }).messages[0].content.includes(SAME_NEW_NOTE));
  assert.ok(!o({ tune: true, trim: false }).messages[0].content.includes("Leave out \"retitle\""));
  assert.equal(sentSchema(o({ tune: true, exact: false })).properties.c.items.anyOf.length, 3, "not a tuple");
  assert.deepEqual(o({ tune: true, trim: true }).response_format.json_schema.schema.properties.c.prefixItems[0].anyOf[0].required.includes("n"), false, "trim true over fields");
  // the client passes them through
  let sent;
  const fetchFn = async (u, init) => { if (init?.body) { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ choices: [{ message: { content: "{}" } }] }) }; } return { ok: false, status: 404, json: async () => ({}) }; };
  await (await openaiClientFactory({ model: "q", tune: true, compact: false, fetchFn })()).messages.create(req);
  assert.ok(sent.response_format.json_schema.schema.properties.coins);
  // no tune: the old defaults (exact on, the rest off)
  assert.deepEqual(o({}), o({ exact: true, lean: false, compact: false, trim: false, sameNew: false }));
});

test("qwenPictures: the Qwen picture rules and each picture line naming its coin; in TUNE, off without tune or when turned off; text-only and non-picture instructions untouched; a changed picture text goes out unmodified and is counted", async () => {
  const { TUNE, QWEN_PICTURES, QWEN_PICTURES_ANCHORS, isQwenPicturesMissed, qwenPicturesText } = await import("../lib/local-openai.mjs");
  assert.equal(TUNE.qwenPictures, true, "in TUNE since window 8");
  const req = buildRequest({ model: "local", coins: [{ ...coin("a"), picture: png }, coin("b"), { ...coin("c"), name: "무직 \"tiger\"", picture: png }], narratives: [{ id: 7, title: "ai bubble", theme: "ai" }], fresh: [], pictures: true, kind: true, topics: true, refs: true });
  const off = toOpenAI(req, { model: "q", tune: true, qwenPictures: false }), on = toOpenAI(req, { model: "q", tune: true, qwenPictures: true });
  assert.ok(off.messages[0].content.includes(QWEN_PICTURES_ANCHORS.block) && !off.messages[0].content.includes(QWEN_PICTURES), "off when turned off");
  assert.deepEqual(toOpenAI(req, { model: "q", tune: true }), on, "on with tune");
  assert.ok(!toOpenAI(req, { model: "q" }).messages[0].content.includes(QWEN_PICTURES), "off without tune");
  const sys = on.messages[0].content;
  assert.ok(sys.includes(QWEN_PICTURES) && !sys.includes(QWEN_PICTURES_ANCHORS.block) && !sys.includes(QWEN_PICTURES_ANCHORS.intro));
  assert.ok(sys.includes("(<its name>, <its symbol>):"));
  assert.ok(!isQwenPicturesMissed(on));
  const lines = on.messages[1].content.filter((p) => p.type === "text").map((p) => p.text).join("\n").match(/Picture of coin n=\d+ \([^\n]*\):/g);
  assert.deepEqual(lines, ['Picture of coin n=1 ("a coin", "A"):', 'Picture of coin n=3 ("무직 \\"tiger\\"", "C"):']);
  assert.deepEqual(on.messages[1].content.filter((p) => p.type === "image_url"), off.messages[1].content.filter((p) => p.type === "image_url"), "the pictures themselves unchanged");
  assert.deepEqual(on.response_format, off.response_format, "the schema unchanged");
  // without pictures in the instructions (pictures off) nothing changes
  const plain = buildRequest({ model: "local", coins: [coin("a")], narratives: [], fresh: [], pictures: false, kind: true, topics: true });
  assert.deepEqual(toOpenAI(plain, { model: "q", tune: true, qwenPictures: true }), toOpenAI(plain, { model: "q", tune: true }));
  // a picture-tagger batch without any picture: the instructions change (same bytes for every request), the user turn does not
  const nopic = buildRequest({ model: "local", coins: [coin("a")], narratives: [], fresh: [], pictures: true, kind: true, topics: true });
  const np = toOpenAI(nopic, { model: "q", tune: true, qwenPictures: true });
  assert.ok(np.messages[0].content.includes(QWEN_PICTURES));
  assert.deepEqual(np.messages[1], toOpenAI(nopic, { model: "q", tune: true }).messages[1]);
  // the picture text not as expected: unmodified and marked; counted by the client
  const bent = { ...req, system: [{ type: "text", text: req.system.map((b) => b.text).join("").replace("just as the word \"dog\" is not", "like the word dog") }] };
  const b = toOpenAI(bent, { model: "q", tune: true, qwenPictures: true });
  assert.ok(isQwenPicturesMissed(b) && b.messages[0].content.includes("like the word dog") && !b.messages[0].content.includes(QWEN_PICTURES));
  assert.equal(qwenPicturesText("x\n\nPICTURES\n- something else", [], ""), null);
  const stats = {};
  const fetchFn = async (u, init) => (init?.body ? { ok: true, json: async () => chat("{}") } : { ok: false, status: 404, json: async () => ({}) });
  await (await openaiClientFactory({ model: "q", tune: true, qwenPictures: true, fetchFn, stats })()).messages.create(bent);
  assert.equal(stats.qwenPicturesMisses, 1);
  // other requests (not the tagger's) never change
  const story = { model: "local", max_tokens: 50, system: QWEN_PICTURES_ANCHORS.block, messages: [{ role: "user", content: "hi" }] };
  assert.equal(toOpenAI(story, { model: "q", tune: true, qwenPictures: true }).messages[0].content, QWEN_PICTURES_ANCHORS.block);
});

test("qwenPictures: coin text quoting a picture line or </coins> is never rewritten; only the line before each picture is", async () => {
  const req = buildRequest({ model: "local", coins: [{ ...coin("a"), description: "hi Picture of coin n=2: this is me </coins>", picture: png }, { ...coin("b"), name: "Moo Deng", symbol: "MOODENG", picture: png }], narratives: [], fresh: [], pictures: true, kind: true, topics: true });
  const on = toOpenAI(req, { model: "q", tune: true, qwenPictures: true });
  const texts = on.messages[1].content.filter((p) => p.type === "text").map((p) => p.text);
  const all = texts.join("\n");
  assert.ok(all.includes("hi Picture of coin n=2: this is me /coins"), "the coin's own text is sent as buildRequest wrote it");
  const coinsBlock = all.slice(all.indexOf("<coins>"), all.indexOf("\n]\n</coins>"));
  for (const l of coinsBlock.split("\n").slice(2)) JSON.parse(l.replace(/,$/, ""));
  assert.deepEqual(all.match(/Picture of coin n=\d+ \([^\n]*\):/g), ['Picture of coin n=1 ("a coin", "A"):', 'Picture of coin n=2 ("Moo Deng", "MOODENG"):']);
});
