// The tagger on a local model (NARRATIVE_LOCAL, lib/local-model.mjs): the Anthropic request as Ollama /api/chat (system
// blocks, pictures, the JSON schema, Claude-only fields left out, the model kept loaded), Ollama's failures as the
// tagger's error classes, "on" (every request local, $0, never refused by the day's cap, no key file needed, the stored
// row names the local model), "fallback" (a billing or auth refusal from Claude re-sends that request locally and pauses
// nothing; local for 10 minutes, then one request tries Claude again; any other Claude failure as without it), "off"
// (the engines get Claude's own factory, the requests and ledger as before) and the health block. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, LOCAL_PRICE, classifyError, buildRequest, userText } from "../lib/narrtags.mjs";
import { toOllama, ollamaClientFactory, LocalRoute, LOCAL_RECHECK_MS, loopbackOrigin } from "../lib/local-model.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const LOCAL = "gemma4:12b", DAY = new Date(T0 * 1000).toISOString().slice(0, 10);
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const noneFor = (req) => ({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "none", id: 0, title: "", theme: "other" })) });
const newFor = (req, title) => ({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "new", id: 0, title, theme: "ai" })) });
const claudeReply = (body) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } });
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
const billing = () => { throw Object.assign(new Error("Your credit balance is too low to access the Anthropic API."), { status: 400, error: { error: { message: "Your credit balance is too low" } } }); };
const keeper = () => { const lines = []; const push = (m) => lines.push(String(m)); return { lines, info: push, warn: push, error: push }; };

test("toOllama: the system blocks as one text (cache marks dropped), each picture in its own turn after its line, the reply schema, no thinking, the model kept loaded", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const req = buildRequest({ model: "claude-haiku-5-5", coins: [{ ...coin("a"), picture: png }, coin("b")], narratives: [{ id: 1, title: "ai bubble", theme: "ai" }], fresh: [], pictures: true });
  assert.ok(req.thinking && req.system[0].cache_control, "a Claude request carries Claude-only fields");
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
  for (const k of ["cache_control", "thinking", "effort", "claude-haiku"]) assert.equal(json.includes(k), false, k);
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

/** An engine on a LocalRoute: `claude` and `local` fake factories, a fake clock, a memory store. */
function routed({ mode, claude, local, dailyUsd = 1, price = null, model = "claude-sonnet-5-5", log = quiet, numCtx, share = null }) {
  const clock = fakeClock(T0 * 1000), store = new MemoryTagStore();
  const route = new LocalRoute({ mode, model: LOCAL, url: "http://127.0.0.1:11434", numCtx, claudeFactory: claude, localFactory: local, now: clock.now, log });
  const e = new TagEngine({ store, model, clientFactory: route.factory, dailyUsd, perMin: 600, price, share, now: clock.now, log: quiet });
  return { clock, store, route, e };
}

test("on: every request goes to the local model, costs nothing, is never refused by the day's cap (even at $0 with Claude spend on the books), and the stored row names the local model", async () => {
  const claude = fake(() => assert.fail("Claude is never asked")), local = fake((req) => localReply(newFor(req, "ai bubble")));
  const { store, route, e } = routed({ mode: "on", claude, local, dailyUsd: 0 });
  store.spendAdd(DAY, { usd: 3, requests: 9 }); // spent on Claude earlier today: the cap would refuse any paid request
  const r = await e.tag([coin("a"), coin("b")]);
  assert.equal(r.ok, true);
  assert.equal(claude.made(), 0, "no Claude client is even made");
  assert.equal(local.calls.length, 1);
  assert.deepEqual(store.spendGet(DAY), { inTokens: 0, outTokens: 0, usd: 3, requests: 9 }, "nothing reaches the ledger");
  assert.equal(e.capped(), false);
  assert.deepEqual([e.stats.usd, e.stats.refusedCap, e.stats.ok], [0, 0, 1]);
  assert.equal(store.tagGet("a").model, LOCAL);
  // the request is the engine's own, unchanged
  assert.equal(local.calls[0].req.model, "claude-sonnet-5-5");
  assert.ok(local.calls[0].opts.signal instanceof AbortSignal);
  const h = route.snapshot();
  assert.deepEqual({ ...h, lastMs: null, p50Ms: null }, { mode: "on", model: LOCAL, url: "127.0.0.1:11434", requests: 1, ok: 1, failed: 0, lastError: null, lastMs: null, p50Ms: null, sinceFallbackAt: null });
});

test("on: a missing local model pauses the engine as model_not_found; an unreachable one backs off as a network failure; nothing is charged", async () => {
  let fail = { status: 404 };
  const local = fake(() => { throw Object.assign(new Error("ollama 404"), fail); });
  const { store, route, e } = routed({ mode: "on", claude: null, local });
  assert.equal((await e.tag([coin("a")])).why, "model_not_found");
  assert.equal(e.pauseInfo().reason, "model_not_found");
  assert.equal(route.snapshot().lastError, "model_not_found");
  assert.deepEqual(store.spendGet(DAY).usd, 0);
  fail = { name: "NetworkError" };
  const two = routed({ mode: "on", claude: null, local });
  assert.equal((await two.e.tag([coin("a")])).why, "network");
  assert.ok(two.e.pausedMs() > 0 && two.e.pauseInfo() === null, "a short backoff, not a setting's pause");
});

test("fallback: Claude's billing refusal sends that same request to the local model at once; nothing pauses, the reserve is given back; local for 10 minutes, then one request tries Claude again", async () => {
  let claudeAnswer = billing;
  const claude = fake((req) => claudeAnswer(req)), local = fake((req) => localReply(newFor(req, "ai bubble"))), log = keeper();
  const { clock, store, route, e } = routed({ mode: "fallback", claude, local, log });
  const r = await e.tag([coin("a")]);
  assert.equal(r.ok, true);
  assert.equal(claude.calls.length, 1);
  assert.equal(local.calls.length, 1);
  assert.equal(local.calls[0].req, claude.calls[0].req, "the very request Claude refused");
  assert.deepEqual([e.pausedMs(), e.pauseInfo(), e.stats.failed, e.stats.lastError], [0, null, 0, null]);
  assert.equal(store.spendGet(DAY).usd, 0, "the Claude reserve is given back whole");
  assert.equal(store.tagGet("a").model, LOCAL);
  assert.equal(log.lines.filter((l) => /local model gemma4:12b for 10 min/.test(l)).length, 1);
  assert.equal(log.lines.some((l) => /credit balance/i.test(l)), false, "never the provider's words");
  let h = route.snapshot();
  assert.deepEqual([h.routing, h.sinceFallbackAt, h.requests], ["local", T0, 1]);
  // within the 10 minutes: straight to the local model, nothing reserved
  clock.t += 5 * 60_000;
  const before = store.spendGet(DAY);
  assert.equal((await e.tag([coin("b")])).ok, true);
  assert.deepEqual([claude.calls.length, local.calls.length], [1, 2]);
  assert.deepEqual(store.spendGet(DAY), before);
  // after them: one request tries Claude; billing again -> another 10 minutes local
  clock.t += LOCAL_RECHECK_MS;
  assert.equal((await e.tag([coin("c")])).ok, true);
  assert.deepEqual([claude.calls.length, local.calls.length], [2, 3]);
  assert.equal(claude.made(), 2, "Claude's client is made again (a corrected key file is read)");
  clock.t += 60_000;
  await e.tag([coin("d")]);
  assert.deepEqual([claude.calls.length, local.calls.length], [2, 4]);
  assert.equal(route.snapshot().sinceFallbackAt, T0, "one spell since the first refusal");
  // Claude answers again: back to Claude, charged as before
  clock.t += LOCAL_RECHECK_MS;
  claudeAnswer = (req) => claudeReply(noneFor(req));
  assert.equal((await e.tag([coin("e")])).ok, true);
  assert.deepEqual([claude.calls.length, local.calls.length], [3, 4]);
  assert.equal(store.tagGet("e").model, "claude-sonnet-5-5");
  assert.ok(store.spendGet(DAY).usd > 0);
  h = route.snapshot();
  assert.deepEqual([h.routing, h.sinceFallbackAt], ["claude", null]);
  assert.equal(log.lines.filter((l) => /Claude answers the tagger again/.test(l)).length, 1);
  clock.t += 1_000; // past the minute limit's spacing
  await e.tag([coin("f")]);
  assert.deepEqual([claude.calls.length, local.calls.length], [4, 4]);
});

test("fallback: an auth refusal falls back too; a rate limit, an overload or a refused request do not (the engine pauses as without the local model)", async () => {
  const auth = fake(() => { throw Object.assign(new Error("invalid x-api-key"), { status: 401 }); }), local = fake((req) => localReply(noneFor(req)));
  const a = routed({ mode: "fallback", claude: auth, local });
  assert.equal((await a.e.tag([coin("a")])).ok, true);
  assert.equal(local.calls.length, 1);
  for (const [status, cls] of [[429, "rate_limited"], [529, "overloaded"], [400, "bad_request"], [500, "server_error"]]) {
    const l = fake((req) => localReply(noneFor(req)));
    const c = fake(() => { throw Object.assign(new Error("x"), { status }); });
    const { e, route } = routed({ mode: "fallback", claude: c, local: l });
    assert.equal((await e.tag([coin("a")])).why, cls);
    assert.equal(l.calls.length, 0, `${status} does not fall back`);
    assert.ok(e.pausedMs() > 0);
    assert.equal(route.snapshot().routing, "claude");
  }
});

test("fallback: when the local re-send of a request Claude refused for billing fails (unreachable, timeout), nobody billed it: the reserve goes back, the cap never fills with it", async () => {
  for (const name of ["NetworkError", "TimeoutError"]) {
    const claude = fake(billing), local = fake(() => { throw Object.assign(new Error("ollama unreachable"), { name }); });
    const { clock, store, route, e } = routed({ mode: "fallback", claude, local, dailyUsd: 0.5 });
    for (let i = 0; i < 40; i++) {
      const r = await e.tag([coin(`c${i}`)]);
      assert.equal(r.why, name === "TimeoutError" ? "timeout" : "network");
      assert.equal(store.spendGet(DAY).usd, 0, "no phantom reserve stays");
      clock.t += Math.max(LOCAL_RECHECK_MS, e.pausedMs()) + 1; // every request a recheck that tries Claude first, past the backoff
    }
    assert.equal(claude.calls.length, 40);
    assert.equal(local.calls.length, 40);
    assert.deepEqual([e.capped(), e.stats.refusedCap, route.snapshot().failed], [false, 0, 40]);
  }
});

test("fallback: a day's cap or a spent share set earlier on Claude does not stop the local model's reads; once Claude is tried again they apply as before", async () => {
  const claude = fake(billing), local = fake((req) => localReply(noneFor(req)));
  const { clock, e } = routed({ mode: "fallback", claude, local, share: { usd: 0.5 } });
  assert.equal((await e.tag([coin("a")])).ok, true); // Claude refuses for billing: a local spell begins
  e.cappedDay = e.day(); e.shareDay = e.day(); // stopped earlier today on Claude's spend
  assert.deepEqual([e.routesLocal(), e.capped(), e.shareStopped()], [true, false, false]);
  clock.t += 1_000; // past the minute limit's spacing
  assert.equal((await e.tag([coin("b")])).ok, true);
  assert.equal(local.calls.length, 2);
  clock.t += LOCAL_RECHECK_MS + 1;
  assert.deepEqual([e.routesLocal(), e.capped(), e.shareStopped()], [false, true, true], "the next request would be Claude's: paid, so limited");
});

test("a request too large for the local model's context (NARRATIVE_LOCAL_CTX) is never sent there: too_large (the caller splits), nothing pauses, nothing is charged", async () => {
  const local = fake(() => assert.fail("never sent"));
  const on = routed({ mode: "on", claude: null, local, numCtx: 2_048 });
  assert.equal((await on.e.tag([coin("a")])).why, "too_large");
  assert.deepEqual([on.e.pausedMs(), on.e.stats.failed, local.calls.length], [0, 0, 0]);
  assert.equal(on.route.snapshot().lastError, "too_large");
  // fallback: the request Claude refused would not fit either; its reserve goes back
  const fb = routed({ mode: "fallback", claude: fake(billing), local, numCtx: 2_048 });
  assert.equal((await fb.e.tag([coin("a")])).why, "too_large");
  assert.deepEqual([fb.store.spendGet(DAY).usd, fb.e.pausedMs(), local.calls.length], [0, 0, 0]);
  // a context that fits sends it
  const ok = routed({ mode: "on", claude: null, local: fake((req) => localReply(noneFor(req))), numCtx: 131_072 });
  assert.equal((await ok.e.tag([coin("a")])).ok, true);
});

test("fallback while on Claude: the request object reaches Claude unchanged and the ledger is charged as without the local model", async () => {
  const run = async (viaRoute) => {
    const clock = fakeClock(T0 * 1000), store = new MemoryTagStore(), claude = fake((req) => claudeReply(noneFor(req)));
    const factory = viaRoute ? new LocalRoute({ mode: "fallback", claudeFactory: claude, localFactory: fake(() => assert.fail("not local")), now: clock.now, log: quiet }).factory : claude;
    const e = new TagEngine({ store, model: DEFAULT_MODEL, clientFactory: factory, dailyUsd: 1, perMin: 600, now: clock.now, log: quiet });
    await e.tag([coin("a"), coin("b")]);
    return { req: claude.calls[0].req, spend: store.spendGet(DAY), tag: store.tagGet("a"), stats: e.stats };
  };
  const [plain, viaRoute] = [await run(false), await run(true)];
  assert.deepEqual(viaRoute.req, plain.req);
  assert.deepEqual(viaRoute.spend, plain.spend);
  assert.deepEqual(viaRoute.tag, plain.tag);
  assert.equal(viaRoute.stats.usd, plain.stats.usd);
});

const fakeModel = () => ({ coins: new Map(), mints: new Map(), meta: new Map(), nameOf: () => ({ name: null, symbol: null }), metaFor: () => null });
const BATCH_ON = { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 };
const LOCAL_CFG = (mode) => ({ mode, url: "http://127.0.0.1:11434", model: LOCAL, numCtx: 16384, timeoutMs: 120000 });

test("NarrTags off: every engine gets Claude's own factory, no route, no health block; on: no key file or price needed, every engine priced $0 on one route", () => {
  const claude = fake(() => null);
  const off = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, model: "careful-model", inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, keyFile: null, batch: BATCH_ON, quorum: { on: true }, local: LOCAL_CFG("off") }, clientFactory: claude, log: quiet });
  assert.equal(off.on, true);
  assert.deepEqual([off.engine.clientFactory, off.quick.clientFactory, off.qb.clientFactory], [claude, claude, claude]);
  assert.equal(off.localRoute, null);
  assert.equal("local" in off.snapshot(), false);
  // the same without any local setting at all (older configs)
  const none = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, model: DEFAULT_MODEL, dailyUsd: 1, keyFile: null }, clientFactory: claude, log: quiet });
  assert.equal(none.engine.clientFactory, claude);
  // on: no key file, a model PRICES does not list, no Claude factory given
  const log = keeper();
  const on = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, model: "unpriced-model", dailyUsd: 0, keyFile: null, batch: BATCH_ON, quorum: { on: true }, local: LOCAL_CFG("on") }, localFactory: fake(() => null), log });
  assert.equal(on.on, true, log.lines.join("\n"));
  assert.ok(on.localRoute);
  assert.deepEqual([on.engine.clientFactory, on.quick.clientFactory, on.qb.clientFactory], [on.localRoute.factory, on.localRoute.factory, on.localRoute.factory]);
  for (const eng of [on.engine, on.quick, on.qb]) assert.deepEqual([eng.price.inUsdPerM, eng.price.outUsdPerM], [LOCAL_PRICE.inUsdPerM, LOCAL_PRICE.outUsdPerM]);
  assert.deepEqual(on.snapshot().local, { mode: "on", model: LOCAL, url: "127.0.0.1:11434", api: "ollama", vision: "unknown", requests: 0, ok: 0, failed: 0, lastError: null, lastMs: null, p50Ms: null, p95Ms: null, failedBy: {}, sinceFallbackAt: null });
  // fallback keeps the key rules: no key file and no Claude factory -> off, as today
  const fb = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, model: DEFAULT_MODEL, dailyUsd: 1, keyFile: null, local: LOCAL_CFG("fallback") }, localFactory: fake(() => null), log: quiet });
  assert.equal(fb.on, false);
  const fb2 = new NarrTags({ model: fakeModel(), db: new Db(":memory:"), cfg: { on: true, model: DEFAULT_MODEL, dailyUsd: 1, keyFile: null, local: LOCAL_CFG("fallback") }, clientFactory: claude, localFactory: fake(() => null), log: quiet });
  assert.equal(fb2.on, true);
  assert.equal(fb2.snapshot().local.routing, "claude");
  assert.equal(fb2.engine.price.inUsdPerM > 0, true, "fallback keeps Claude's price");
});

// ---- Dec 9 trial counters (docs/QWEN4-RUNBOOK.md P1) ----

test("LocalRoute health: failures by class (too_large counted before sending) with `api`; the client's counters only when given", async () => {
  const fail = { status: 500 };
  const local = fake(() => { throw Object.assign(new Error("boom"), fail); });
  const route = new LocalRoute({ mode: "on", model: LOCAL, url: "http://127.0.0.1:8090", numCtx: 4096, localFactory: local, api: "openai", clientStats: { qwenTextMisses: 2 }, log: quiet });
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
  const plain = new LocalRoute({ mode: "on", model: LOCAL, url: "http://127.0.0.1:11434", localFactory: local, log: quiet }).snapshot();
  assert.equal("failedBy" in plain || "textMisses" in plain, false);
  const ollama = new LocalRoute({ mode: "on", model: LOCAL, url: "http://127.0.0.1:11434", localFactory: local, api: "ollama", log: quiet }).snapshot();
  assert.deepEqual([ollama.failedBy, "textMisses" in ollama], [{}, false]);
});

test("NarrTags openai: the client's own counters reach health (one stats object shared by the client and the route); ollama shows none; the careful engine's pictures beside the first reads'", async () => {
  const cfgOf = (api) => ({ on: true, model: "unpriced-model", dailyUsd: 0, keyFile: null, batch: BATCH_ON, quorum: { on: true }, local: { ...LOCAL_CFG("on"), url: "http://127.0.0.1:8090", api, tune: true } });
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
