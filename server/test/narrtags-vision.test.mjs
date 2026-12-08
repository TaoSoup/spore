// Pictures and a local model that cannot read them (NARRATIVE_LOCAL_API=openai, LocalRoute vision() "no", Dec 8 switch
// plan stage 1): while the local model answers and its server says it reads no pictures, the tagger sends the request of
// pictures off (plain instructions, no picture parts), so nothing is stored as read with its picture (had_img), the
// empty-coin guard applies, no picture is counted as sent and the coin can be asked with its picture later. With
// vision "yes" or "unknown", or Claude answering, pictures go as always. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TagEngine, MemoryTagStore, SYSTEM_TEXT, SYSTEM_TEXT_PICTURES, userText } from "../lib/narrtags.mjs";
import { LocalRoute } from "../lib/local-model.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

function png(w = 256, h = w) {
  const b = Buffer.alloc(8 + 25 + 12, 7);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12, "latin1"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const reply = (coins) => ({ local: true, model: "qwen4-35b-a3b", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins }) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const fresh = (n, title) => ({ n, kind: "new", id: 0, title, theme: "culture & memes" });
const bare = (mint, o = {}) => ({ mint, name: "Quack", symbol: "QQ", description: null, website: null, twitter: null, post: null, parent: null, asks: 0, ...o });
const images = (req) => (Array.isArray(req.messages[0].content) ? req.messages[0].content.filter((b) => b.type === "image").length : 0);
const systemOf = (req) => req.system.map((b) => b.text).join("");

/** A LocalRoute ("on") over a fake local client whose vision() says `vis`; keeps each request. */
function route(vis) {
  const calls = [];
  const local = async () => ({ vision: () => vis, messages: { create: async (req) => { calls.push(req); return reply(sentCoins(req).map((c) => fresh(c.n, "giant golden duck"))); } } });
  const r = new LocalRoute({ mode: "on", model: "qwen4-35b-a3b", url: "http://127.0.0.1:8090", localFactory: local, api: "openai", log: quiet });
  return { r, calls };
}

test("vision no: the request of pictures off, had_img false, the empty-coin guard applies, nothing counted as sent, counted as noVision", async () => {
  const { r, calls } = route("no");
  const store = new MemoryTagStore();
  const e = new TagEngine({ store, clientFactory: r.factory, now: fakeClock().now, log: quiet, pictures: true });
  const res = await e.tag([bare("pic", { picture: png() }), bare("nopic")]);
  assert.ok(res.ok);
  assert.equal(r.vision(), "no");
  assert.equal(images(calls[0]), 0, "no picture sent");
  assert.equal(systemOf(calls[0]).startsWith(SYSTEM_TEXT_PICTURES), false, "the instructions without pictures");
  assert.equal(systemOf(calls[0]).startsWith(SYSTEM_TEXT.slice(0, 200)), true);
  assert.equal(sentCoins(calls[0])[0].picture, undefined, "the coin is not marked as having a picture");
  // without its picture a bare coin is guarded to none, as with pictures off
  assert.deepEqual([res.done.get("pic"), e.stats.forcedNone, e.stats.imagesSent, e.stats.imagesNoVision], [null, 2, 0, 1]);
  assert.equal(store.tagGet("pic").hadImg, false);
});

for (const vis of ["yes", "unknown"]) {
  test(`vision ${vis}: pictures go as always`, async () => {
    const { r, calls } = route(vis);
    const store = new MemoryTagStore();
    const e = new TagEngine({ store, clientFactory: r.factory, now: fakeClock().now, log: quiet, pictures: true });
    const res = await e.tag([bare("pic", { picture: png() }), bare("nopic")]);
    assert.ok(res.ok);
    assert.equal(images(calls[0]), 1);
    assert.equal(systemOf(calls[0]).startsWith(SYSTEM_TEXT_PICTURES.slice(0, 200)), true);
    assert.deepEqual([res.done.get("pic"), e.stats.imagesSent, e.stats.imagesNoVision], [1, 1, 0]);
    assert.equal(store.tagGet("pic").hadImg, true);
  });
}

test("vision no but Claude answers (fallback, routing claude): pictures go as always", async () => {
  const calls = [];
  const claude = async () => ({ messages: { create: async (req) => { calls.push(req); return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins: sentCoins(req).map((c) => fresh(c.n, "giant golden duck")) }) }], usage: { input_tokens: 1000, output_tokens: 200 } }; } } });
  const local = async () => ({ vision: () => "no", messages: { create: async () => { throw new Error("not asked"); } } });
  const r = new LocalRoute({ mode: "fallback", model: "qwen4-35b-a3b", url: "http://127.0.0.1:8090", claudeFactory: claude, localFactory: local, api: "openai", log: quiet });
  const e = new TagEngine({ store: new MemoryTagStore(), clientFactory: r.factory, now: fakeClock().now, log: quiet, pictures: true, dailyUsd: 5, price: { inUsdPerM: 1, outUsdPerM: 5 } });
  const res = await e.tag([bare("pic", { picture: png() })]);
  assert.ok(res.ok);
  assert.equal(images(calls[0]), 1);
  assert.equal(e.stats.imagesNoVision, 0);
});

test("LocalRoute.vision(): the local client's answer, unknown without one (Ollama) or before it is made; health shows api, vision and p95Ms only with an api", async () => {
  const r = new LocalRoute({ mode: "on", model: "m", url: "http://127.0.0.1:8090", localFactory: async () => ({ vision: () => "no", messages: { create: async () => reply([]) } }), api: "openai", log: quiet });
  assert.equal(r.vision(), "unknown", "not made yet");
  await r.factory();
  assert.equal(r.vision(), "no");
  assert.equal(r.client.vision(), "no");
  const s = r.snapshot();
  assert.deepEqual([s.api, s.vision, s.p95Ms], ["openai", "no", null]);
  const o = new LocalRoute({ mode: "on", model: "m", url: "http://127.0.0.1:11434", localFactory: async () => ({ messages: { create: async () => reply([]) } }), log: quiet });
  await o.factory();
  assert.equal(o.vision(), "unknown");
  assert.equal("api" in o.snapshot() || "p95Ms" in o.snapshot() || "vision" in o.snapshot(), false);
});
