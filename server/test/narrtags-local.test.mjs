// The tagger on the local model (NARRATIVE_LOCAL, lib/local-model.mjs), the only model path since the Claude API paths
// were deleted (owner, Dec 18): the internal request (the messages.create shape) as Ollama /api/chat (system blocks,
// pictures, the JSON schema, the model kept loaded), Ollama's failures as the tagger's error classes, every request local
// with no spend or cap, the stored row naming the local model, and the health block. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, classifyError, buildRequest, userText } from "../lib/narrtags.mjs";
import { toOllama, ollamaClientFactory, LocalRoute, loopbackOrigin } from "../lib/local-model.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const LOCAL = "gemma4:12b", DAY = new Date(T0 * 1000).toISOString().slice(0, 10);
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const noneFor = (req) => ({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "none", id: 0, title: "", theme: "other" })) });
const newFor = (req, title) => ({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "new", id: 0, title, theme: "ai" })) });
const localReply = (body) => ({ model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const coin = (mint) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), description: "says what it is about", website: null, twitter: null, post: null, parent: null, asks: 0 });
/** A client factory: `answer(req, n)` gives the n-th response or throws; keeps every request. */
function fake(answer) {
  const calls = [];
  let made = 0;
  const f = async () => { made++; return { messages: { create: async (req, opts) => { calls.push({ req, opts }); return answer(req, calls.length); } } }; };
  f.calls = calls; f.made = () => made;
  return f;
}
const keeper = () => { const lines = []; const push = (m) => lines.push(String(m)); return { lines, info: push, warn: push, error: push }; };

test("toOllama: the system blocks as one text (cache marks dropped), each picture in its own turn after its line, the reply schema, no thinking, the model kept loaded", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const req = buildRequest({ model: "asked-as", coins: [{ ...coin("a"), picture: png }, coin("b")], narratives: [{ id: 1, title: "ai bubble", theme: "ai" }], fresh: [], pictures: true });
  assert.ok(req.system[0].cache_control, "the internal request still carries its cache marks; toOllama drops them");
  const o = toOllama(req, { model: LOCAL, numCtx: 16384 });
  assert.equal(o.model, LOCAL);
  assert.deepEqual([o.stream, o.think, o.keep_alive], [false, false, -1]);
  assert.deepEqual(o.options, { temperature: 0, num_ctx: 16384, num_predict: req.max_tokens });
  assert.deepEqual(o.format, req.output_config.format.schema);
  assert.equal(o.messages[0].role, "system");
  assert.equal(o.messages[0].content, req.system.map((b) => b.text).join(""));
  const withPic = o.messages.filter((m) => m.images);
  assert.equal(withPic.length, 1);
  assert.deepEqual(withPic[0].images, [png.toString("base64")]);
  assert.match(withPic[0].content, /Picture of coin n=1:$/);
  assert.match(o.messages.at(-1).content, /^Label each of the 2 coins above\.$/);
  assert.equal(o.messages.map((m) => m.content).join("").includes("ai bubble"), true, "the narratives are sent");
  const json = JSON.stringify(o);
  for (const k of ["cache_control", "thinking", "effort", "asked-as"]) assert.equal(json.includes(k), false, k);
  // a plain string turn; no schema: plain JSON; the probe keeps its own keep_alive
  const plain = toOllama({ system: "sys", messages: [{ role: "user", content: "hi" }], max_tokens: 50 }, { model: LOCAL, numCtx: 4096, keepAlive: "30m" });
  assert.deepEqual(plain.messages, [{ role: "system", content: "sys" }, { role: "user", content: "hi" }]);
  assert.deepEqual([plain.format, plain.keep_alive], ["json", "30m"]);
});

test("the Ollama client: an answer in the SDK's shape marked local; 404, 5xx, unreachable and timeouts as the tagger's classes, never Ollama's words; a body that is not JSON is an empty answer", async () => {
  const seen = [];
  const res = (status, body) => ({ ok: status < 300, status, json: async () => (typeof body === "string" ? JSON.parse(body) : body) });
  let next = () => res(200, { message: { content: "{\"coins\":[]}" }, done_reason: "stop", prompt_eval_count: 900, eval_count: 40, total_duration: 3e9 });
  const fetchFn = async (url, init) => { seen.push({ url, init }); return next(); };
  const client = await ollamaClientFactory({ host: "http://127.0.0.1:11434/", model: LOCAL, numCtx: 8192, timeoutMs: 1000, fetchFn })();
  const req = { system: [{ type: "text", text: "s" }], messages: [{ role: "user", content: "c" }], max_tokens: 99, output_config: { format: { schema: { type: "object" } } } };
  const r = await client.messages.create(req, { signal: new AbortController().signal });
  assert.equal(seen[0].url, "http://127.0.0.1:11434/api/chat");
  const body = JSON.parse(seen[0].init.body);
  assert.deepEqual([body.model, body.keep_alive, body.options.num_ctx, body.format], [LOCAL, -1, 8192, { type: "object" }]);
  assert.ok(seen[0].init.signal instanceof AbortSignal);
  assert.deepEqual(r, { model: LOCAL, local: true, stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 40 }, content: [{ type: "text", text: "{\"coins\":[]}" }], timing: { totalMs: 3000 } });
  next = () => res(200, { message: { content: "{\"co" }, done_reason: "length" });
  assert.equal((await client.messages.create(req)).stop_reason, "max_tokens");
  next = () => res(200, "<html>not json</html>");
  assert.deepEqual((await client.messages.create(req)).content, [{ type: "text", text: "" }]);
  const cls = async () => { try { await client.messages.create(req); return null; } catch (e) { assert.equal(/model .* not found|secret/i.test(e.message), false); return classifyError(e).cls; } };
  next = () => res(404, { error: "model 'gemma4:12b' not found" });
  assert.equal(await cls(), "model_not_found");
  next = () => res(500, { error: "out of memory" });
  assert.equal(await cls(), "server_error");
  next = () => res(503, {});
  assert.equal(await cls(), "server_error");
  next = () => { throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), { name: "TypeError" }); };
  assert.equal(await cls(), "network");
  next = () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); };
  assert.equal(await cls(), "timeout");
});

test("loopback URLs only: 127.0.0.1, localhost or [::1], http(s), no path or credentials", () => {
  assert.equal(loopbackOrigin("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  assert.equal(loopbackOrigin("https://localhost/"), "https://localhost");
  assert.equal(loopbackOrigin("http://[::1]:1"), "http://[::1]:1");
  for (const u of ["http://10.0.0.1:11434", "http://127.0.0.1.nip.io", "http://127.0.0.1:11434/x", "http://a:b@localhost", "file:///c:/x", "", null]) assert.equal(loopbackOrigin(u), null, String(u));
});

/** An engine on a LocalRoute: a `local` fake factory, a fake clock, a memory store. */
function routed({ local, model = "asked-as", log = quiet, numCtx }) {
  const clock = fakeClock(T0 * 1000), store = new MemoryTagStore();
  const route = new LocalRoute({ model: LOCAL, url: "http://127.0.0.1:11434", numCtx, localFactory: local, now: clock.now, log });
  const e = new TagEngine({ store, model, clientFactory: route.factory, perMin: 600, now: clock.now, log: quiet });
  return { clock, store, route, e };
}

test("every request goes to the local model, books nothing, has no cap to meet, and the stored row names the local model", async () => {
  const local = fake((req) => localReply(newFor(req, "ai bubble")));
  const { store, route, e } = routed({ local });
  store.spendAdd(DAY, { usd: 3, requests: 9 }); // an old row from the Claude days: nothing reads it now
  const r = await e.tag([coin("a"), coin("b")]);
  assert.equal(r.ok, true);
  assert.equal(local.calls.length, 1);
  assert.deepEqual(store.spendGet(DAY), { inTokens: 0, outTokens: 0, usd: 3, requests: 9 }, "nothing reaches the old ledger");
  assert.deepEqual([e.stats.ok, "usd" in e.stats, "refusedCap" in e.stats, typeof e.capped], [1, false, false, "undefined"]);
  assert.equal(store.tagGet("a").model, LOCAL);
  // the request is the engine's own, unchanged
  assert.equal(local.calls[0].req.model, "asked-as");
  assert.ok(local.calls[0].opts.signal instanceof AbortSignal);
  const h = route.snapshot();
  assert.deepEqual({ ...h, lastMs: null, p50Ms: null }, { mode: "on", model: LOCAL, url: "127.0.0.1:11434", requests: 1, ok: 1, failed: 0, lastError: null, lastMs: null, p50Ms: null });
  assert.equal(route.routesLocal(), true);
  for (const k of ["routing", "sinceFallbackAt", "claudeAnswers"]) assert.equal(k in h, false, k);
});

test("the route takes no Claude client: a claudeFactory or mode given is ignored, every request is local", async () => {
  const local = fake((req) => localReply(noneFor(req)));
  const claude = fake(() => assert.fail("no Claude client is ever made"));
  const route = new LocalRoute({ mode: "fallback", claudeFactory: claude, model: LOCAL, localFactory: local, log: quiet });
  const c = await route.factory();
  await c.messages.create(buildRequest({ coins: [coin("a")] }));
  assert.deepEqual([route.mode, claude.made(), local.calls.length], ["on", 0, 1]);
});

test("a missing local model pauses the engine as model_not_found; an unreachable one backs off as a network failure", async () => {
  let fail = { status: 404 };
  const local = fake(() => { throw Object.assign(new Error("ollama 404"), fail); });
  const { route, e } = routed({ local });
  assert.equal((await e.tag([coin("a")])).why, "model_not_found");
  assert.equal(e.pauseInfo().reason, "model_not_found");
  assert.equal(route.snapshot().lastError, "model_not_found");
  fail = { name: "NetworkError" };
  const two = routed({ local });
  assert.equal((await two.e.tag([coin("a")])).why, "network");
  assert.ok(two.e.pausedMs() > 0 && two.e.pauseInfo() === null, "a short backoff, not a setting's pause");
});

test("a request too large for the local model's context (NARRATIVE_LOCAL_CTX) is never sent there: too_large (the caller splits), nothing pauses", async () => {
  const local = fake(() => assert.fail("never sent"));
  const on = routed({ local, numCtx: 2_048 });
  assert.equal((await on.e.tag([coin("a")])).why, "too_large");
  assert.deepEqual([on.e.pausedMs(), on.e.stats.failed, local.calls.length], [0, 0, 0]);
  assert.equal(on.route.snapshot().lastError, "too_large");
  // a context that fits sends it
  const ok = routed({ local: fake((req) => localReply(noneFor(req))), numCtx: 131_072 });
  assert.equal((await ok.e.tag([coin("a")])).ok, true);
});

const fakeModel = () => ({ coins: new Map(), mints: new Map(), meta: new Map(), nameOf: () => ({ name: null, symbol: null }), metaFor: () => null });
const BATCH_ON = { on: true, size: 16, carefulBuyers: 25, carefulAfterS: 1800 };
const LOCAL_CFG = (mode) => ({ mode, url: "http://127.0.0.1:11434", model: LOCAL, numCtx: 16384, timeoutMs: 120000 });

test("NarrTags: on runs every engine on one local route (no key file, price or Claude factory); a test client factory without the local setting is used as given; neither: off", () => {
  const log = keeper();
  const on = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, batch: BATCH_ON, quorum: { on: true }, local: LOCAL_CFG("on") }, localFactory: fake(() => null), log });
  assert.equal(on.on, true, log.lines.join("\n"));
  assert.ok(on.localRoute);
  assert.deepEqual([on.engine.clientFactory, on.quick.clientFactory, on.qb.clientFactory], [on.localRoute.factory, on.localRoute.factory, on.localRoute.factory]);
  assert.deepEqual([on.engine.model, on.quick.model, on.qb.model], [LOCAL, LOCAL, LOCAL], "one model: the batch reads no model of their own");
  for (const eng of [on.engine, on.quick, on.qb]) assert.equal(eng.price, undefined);
  assert.deepEqual(on.snapshot().local, { mode: "on", model: LOCAL, url: "127.0.0.1:11434", api: "ollama", vision: "unknown", requests: 0, ok: 0, failed: 0, lastError: null, lastMs: null, p50Ms: null, p95Ms: null, failedBy: {} });
  // fallback (the retired Claude-first mode, read as on by config) runs the same local route
  const fb = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, local: LOCAL_CFG("fallback") }, localFactory: fake(() => null), log: quiet });
  assert.deepEqual([fb.on, fb.engine.clientFactory === fb.localRoute.factory], [true, true]);
  // tests: a client factory and no local setting
  const client = fake(() => null);
  const plain = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true }, clientFactory: client, log: quiet });
  assert.deepEqual([plain.on, plain.localRoute, plain.engine.clientFactory, "local" in plain.snapshot()], [true, null, client, false]);
  // neither: off, said once
  const l2 = keeper();
  assert.equal(new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, local: LOCAL_CFG("off") }, log: l2 }).on, false);
  assert.match(l2.lines[0], /the local model is off/);
});

// ---- Dec 9 trial counters (docs/QWEN4-RUNBOOK.md P1) ----

test("LocalRoute health: failures by class (too_large counted before sending) with `api`; the client's counters only when given", async () => {
  const fail = { status: 500 };
  const local = fake(() => { throw Object.assign(new Error("boom"), fail); });
  const route = new LocalRoute({ model: LOCAL, url: "http://127.0.0.1:8090", numCtx: 4096, localFactory: local, api: "openai", clientStats: { qwenTextMisses: 2 }, log: quiet });
  const c = await route.factory();
  await assert.rejects(c.messages.create({ model: "x", max_tokens: 10, system: "s", messages: [{ role: "user", content: "a" }] }));
  await assert.rejects(c.messages.create({ model: "x", max_tokens: 10, system: "s", messages: [{ role: "user", content: "b" }] }));
  await assert.rejects(c.messages.create({ model: "x", max_tokens: 10, system: "s", messages: [{ role: "user", content: "x".repeat(60_000) }] }), (e) => e.tooLarge === true);
  const h = route.snapshot();
  assert.deepEqual(h.failedBy, { server_error: 2, too_large: 1 });
  assert.equal(h.failed, 3);
  assert.equal(h.lastError, "too_large");
  assert.deepEqual([h.textMisses, h.picturesMisses, h.thinkingLeaks], [2, 0, 0]);
  h.failedBy.server_error = 99;
  assert.equal(route.snapshot().failedBy.server_error, 2, "a copy, not the live object");
  // without api (tests, older callers) and without the client's counters: none of these fields
  const plain = new LocalRoute({ model: LOCAL, url: "http://127.0.0.1:11434", localFactory: local, log: quiet }).snapshot();
  assert.equal("failedBy" in plain || "textMisses" in plain, false);
  const ollama = new LocalRoute({ model: LOCAL, url: "http://127.0.0.1:11434", localFactory: local, api: "ollama", log: quiet }).snapshot();
  assert.deepEqual([ollama.failedBy, "textMisses" in ollama], [{}, false]);
});

test("NarrTags openai: the client's own counters reach health (one stats object shared by the client and the route); ollama shows none; the careful engine's pictures beside the first reads'", async () => {
  const cfgOf = (api) => ({ on: true, batch: BATCH_ON, quorum: { on: true }, local: { ...LOCAL_CFG("on"), url: "http://127.0.0.1:8090", api, tune: true } });
  const real = globalThis.fetch;
  // llama-server answering with only reasoning text (a thinking leak, counted by the openai client)
  globalThis.fetch = async (u, init) => (init?.body ? { ok: true, json: async () => ({ choices: [{ message: { content: "", reasoning_content: "hmm" }, finish_reason: "stop" }], usage: {} }) } : { ok: false, status: 404, json: async () => ({}) });
  try {
    const nt = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: cfgOf("openai"), log: quiet });
    assert.equal(nt.on, true);
    assert.deepEqual([nt.snapshot().local.textMisses, nt.snapshot().local.picturesMisses, nt.snapshot().local.thinkingLeaks], [0, 0, 0]);
    const c = await nt.localRoute.factory();
    try { await c.messages.create({ model: "x", max_tokens: 10, system: "s", messages: [{ role: "user", content: "a" }] }); } catch { /* an empty answer may be refused; the leak is counted first */ }
    assert.equal(nt.snapshot().local.thinkingLeaks, 1, "the very object the client counts in");
    const img = nt.snapshot().images;
    assert.deepEqual([img.sent, img.carefulSent], [0, 0], "with batching both counts are shown");
    nt.engine.stats.imagesSent = 4; nt.engine.stats.imagesNoVision = 1;
    assert.deepEqual([nt.snapshot().images.carefulSent, nt.snapshot().images.carefulNoVision, nt.snapshot().images.sent], [4, 1, 0]);
  } finally { globalThis.fetch = real; }
  const ol = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: cfgOf("ollama"), localFactory: fake(() => null), log: quiet });
  assert.equal("textMisses" in ol.snapshot().local, false);
  // without batching the one engine's count is `sent`; no careful field
  const one = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { ...cfgOf("ollama"), batch: undefined, quorum: undefined }, localFactory: fake(() => null), log: quiet });
  assert.equal("carefulSent" in one.snapshot().images, false);
});
