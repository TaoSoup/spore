// Post lines and story headers on the local model's route (lib/local-model.mjs LocalRoute shared with the tagger), the
// only model path since the Claude API paths were deleted (owner, Dec 18; POST_LINES_LOCAL and STORY_HEADERS_LOCAL are
// retired, only warned of): a request is built with the local instructions, books nothing and has no cap, its line is
// stored under the local model's name / its header by "local"; the local model's failures pause as their class says;
// a local header is never asked again of another model. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PostLines, SYSTEM_TEXT as LINES_SYSTEM, LOCAL_SYSTEM_TEXT as LINES_LOCAL } from "../lib/post-lines.mjs";
import { StoryHeaders, headerInput, SYSTEM_TEXT as HEAD_SYSTEM, LOCAL_SYSTEM_TEXT as HEAD_LOCAL } from "../lib/story-headers.mjs";
import { DEFAULT_MODEL, userText } from "../lib/narrtags.mjs";
import { LocalRoute } from "../lib/local-model.mjs";
import { StoryIds } from "../lib/story-ids.mjs";
import { loadConfig } from "../lib/config.mjs";
import { Db } from "../lib/db.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const quiet = { info() {}, warn() {} };
const LOCAL = "gemma4:12b", DAY = new Date(T0 * 1000).toISOString().slice(0, 10);
const NV = "NVIDIA is launching a buildout in Israel, deploying more than 200,000 Blackwell GPUs through 2030";
const LINE = { subject: "NVIDIA", happened: "Poster says NVIDIA will deploy over 200,000 GPUs in Israel by 2030", kind: "event", keys: ["Israel"] };
const id = (n) => String(1_900_000_000_000_000_000n + BigInt(n));
const offer = (text) => ({ handle: "someone", text, at: T0 - 3600, coinName: "Nvidia coin", coinSymbol: "NVDA", narrativeTitle: null });
const sentPosts = (req) => JSON.parse(userText(req.messages[0]).split("<posts>\n")[1].split("\n</posts>")[0]);
const body = (req) => (req.messages[0].content.includes("<posts>") ? { posts: sentPosts(req).map((c) => ({ n: c.n, ...LINE })) } : { name: "Dolly the sheep", claim: "Cloned in Scotland" });
const plainReply = (req) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body(req)) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const localReply = (req) => ({ model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body(req)) }], usage: { input_tokens: 1000, output_tokens: 200 } });
/** A client factory: `answer(req, n)` gives the n-th response or throws; keeps every request. */
function fake(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return answer(req, calls.length); } } });
  f.calls = calls;
  return f;
}
const routeOf = ({ local = fake(localReply), now }) => ({ route: new LocalRoute({ model: LOCAL, url: "http://127.0.0.1:11435", localFactory: local, now, log: quiet }), local });
const tagCfg = { on: true };
function lines({ route = null, clientFactory = null, clock = fakeClock(T0 * 1000), db = new Db(":memory:") } = {}) {
  const l = new PostLines({ db, cfg: tagCfg, on: true, now: clock.now, perMin: 600, fillMs: 0, log: quiet, ...(route ? { route, clientFactory: route.factory } : { clientFactory }) });
  const run = async (times = 6) => { for (let i = 0; i < times; i++) { await l.pump(); clock.t += 100; } };
  return { l, db, clock, run };
}
// a story of two Dolly coins, one with a line: a story with text (never thin)
const dollyCard = () => ({ key: "n:7", kind: "narrative", coinsN: 2, narrative: { id: 7, title: "Dolly" },
  coins: [{ mint: "d1", name: "Dolly", symbol: "D1", buyers5m: 5, tf: { buyers: 5 }, storyLine: { subject: "Dolly", happened: "Dolly the sheep was cloned in Scotland", source: "post" } }, { mint: "d2", name: "Dolly the sheep", symbol: "D2", buyers5m: 5, tf: { buyers: 5 } }] });
function headers({ route = null, clientFactory = null }) {
  const db = new Db(":memory:"), c = { t: T0 * 1000 }, now = () => c.t, ids = new StoryIds({ db, now }), card = dollyCard();
  const h = new StoryHeaders({ db, ids, cfg: { ...tagCfg }, on: true, now, log: quiet, ...(route ? { route, clientFactory: route.factory } : { clientFactory }) });
  ids.assign([card], T0);
  return { db, c, ids, h, card, input: headerInput(card, {}) };
}

test("settings: POST_LINES_LOCAL / STORY_HEADERS_LOCAL are retired: still set, they only warn; post lines and headers run on the local route with NARRATIVES=on", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-cfg-"));
  const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta"), NARRATIVES: "on" };
  const at = (env) => loadConfig({ ...base, ...env }, { here: dir });
  try {
    const c = at({ POST_LINES: "on", STORY_LINKS: "on", NARRATIVE_LOCAL: "on", POST_LINES_LOCAL: "on", STORY_HEADERS_LOCAL: "yes" });
    assert.deepEqual([c.postLines, c.storyHeaders], [{ on: true }, { thin: false, checks: false }]);
    assert.deepEqual(c.warnings.map((w) => w.split(" ")[0]).sort(), ["POST_LINES_LOCAL", "STORY_HEADERS_LOCAL"]);
    assert.equal(at({ POST_LINES: "on" }).narrTags.local.mode, "on", "NARRATIVES=on: the local route, no other setting");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("post lines on the route: the local instructions, nothing booked, no cap, the line stored under the local model's name", async () => {
  const clock = fakeClock(T0 * 1000);
  const { route, local } = routeOf({ now: clock.now });
  const w = lines({ route, clock });
  w.db.spendAdd(DAY, { usd: 5, requests: 3 }); // an old row from the Claude days
  assert.equal(typeof w.l.capped, "undefined", "no cap");
  w.l.offer(id(1), offer(NV));
  await w.run();
  assert.equal(local.calls.length, 1);
  assert.equal(local.calls[0].system[0].text, LINES_LOCAL);
  const row = w.db.lineGet(id(1));
  assert.deepEqual([row.state, row.happened, row.model], ["ok", LINE.happened, LOCAL]);
  assert.deepEqual(w.db.spendGet(DAY), { ...w.db.spendGet(DAY), usd: 5, requests: 3 }, "nothing booked");
  assert.deepEqual(w.l.snapshot().local, { answered: 1, lines: 1, failed: 0 });
  for (const k of ["usd", "usdToday", "dailyUsd", "capped", "cacheUse"]) assert.equal(k in w.l.snapshot(), false, k);
});

test("post lines: a local model failure stores nothing; too large for its context, the cards are asked alone", async () => {
  const clock = fakeClock(T0 * 1000);
  const down = fake(() => { throw Object.assign(new Error("ollama unreachable"), { name: "NetworkError" }); });
  const { route } = routeOf({ local: down, now: clock.now });
  const w = lines({ route, clock });
  w.l.offer(id(1), offer(NV));
  await w.run(1);
  assert.equal(w.l.snapshot().local.failed, 1);
  assert.equal(w.db.lineGet(id(1)), null, "nothing stored: it waits");
  const small = new LocalRoute({ model: LOCAL, numCtx: 2_048, localFactory: fake(localReply), now: clock.now, log: quiet });
  const s = lines({ route: small, clock });
  for (let i = 1; i <= 3; i++) s.l.offer(id(10 + i), offer(`${NV} ${"and more words ".repeat(120)} ${i}`));
  await s.run(2);
  assert.equal(s.l.snapshot().failed, 0, "too large is not a failure that pauses");
});

test("post lines with a test client (no route): the standard request, the default model name; no local health", async () => {
  const client = fake(plainReply);
  const w = lines({ clientFactory: client });
  w.l.offer(id(1), offer(NV));
  await w.run();
  assert.equal(client.calls[0].system[0].text, LINES_SYSTEM);
  assert.equal(w.db.lineGet(id(1)).model, DEFAULT_MODEL);
  assert.ok(!("local" in w.l.snapshot()));
  assert.equal(w.l.routesLocal(), false);
  // neither a route nor a client: off, said once
  const log = []; const off = new PostLines({ db: new Db(":memory:"), cfg: tagCfg, on: true, log: { info() {}, warn: (m) => log.push(m) } });
  assert.deepEqual([off.on, log.length], [false, 1]);
});

test("story headers on the route: local instructions, nothing booked, stored by 'local' and served; never asked again of another model", async () => {
  const { route, local } = routeOf({ now: () => T0 * 1000 });
  const w = headers({ route });
  assert.equal(w.h.headerOf(w.card, w.input), null);
  await w.h.pump();
  assert.equal(local.calls[0].system[0].text, HEAD_LOCAL);
  const s = w.ids.story(w.card.sid);
  assert.deepEqual([s.headerBy, s.title], ["local", "Dolly the sheep"]);
  assert.equal(w.db.spendGet(DAY).usd, 0);
  assert.deepEqual(w.h.snapshot().local, { answered: 1, written: 1, failed: 0 });
  assert.deepEqual(w.h.headerOf(w.card, w.input, { offer: false }), { title: "Dolly the sheep", claim: "Cloned in Scotland" }, "served as a model header");
  w.h.headerOf(w.card, w.input);
  assert.equal(w.h.queue.size, 0, "a local header is final: no upgrade re-ask");
  for (const k of ["upgradeKept", "upgrades", "capped", "cacheUse"]) assert.equal(k in w.h.snapshot(), false, k);
});

test("story headers with a test client (no route): the standard request and 'model'; no local health", async () => {
  const client = fake(plainReply);
  const w = headers({ clientFactory: client });
  w.h.headerOf(w.card, w.input);
  await w.h.pump();
  assert.equal(client.calls[0].system[0].text, HEAD_SYSTEM);
  assert.equal(w.ids.story(w.card.sid).headerBy, "model");
  assert.ok(!("local" in w.h.snapshot()));
});

test("review: a kept line keeps the model that wrote it", async () => {
  const db = new Db(":memory:");
  // the quoted post can be read now: asked again, and the answer is thin, so the first line is kept
  const thin = fake((req) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ posts: sentPosts(req).map((c) => ({ n: c.n, subject: "NVIDIA", happened: "", kind: "thin", keys: [] })) }) }], usage: { input_tokens: 10, output_tokens: 5 } }));
  const w = lines({ clientFactory: thin, db });
  // stored after the engine starts (its line-rules check at start clears rows of an unknown rules version)
  db.lineSet({ postId: id(1), subject: "NVIDIA", happened: LINE.happened, kind: "event", keys: [], state: "ok", coin: null, at: T0 - 60, source: "post", quotedId: null, chainId: null, chips: ["ai"], asks: 1, model: LOCAL });
  assert.equal(db.lineGet(id(1)).model, LOCAL);
  const quoted = { id: id(2), handle: "other", text: "NVIDIA confirms the Israel buildout of 200,000 GPUs", at: T0 - 7200 };
  assert.equal(w.l.lacksQuote(id(1), quoted), true, "settled without its quoted post (the stories build asks this first)");
  w.l.offer(id(1), { ...offer(NV), quoted });
  await w.run();
  assert.ok(thin.calls.length >= 1, "asked again with its quoted post");
  const row = db.lineGet(id(1));
  assert.deepEqual([row.state, row.happened, row.model], ["ok", LINE.happened, LOCAL]);
});
