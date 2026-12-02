// Post lines and story headers on the local model's route (POST_LINES_LOCAL, STORY_HEADERS_LOCAL; lib/local-model.mjs
// LocalRoute shared with the tagger): settings and their checks; a request the route sends to the local model is built
// with the local instructions, reserves nothing, is never stopped by the day's cap, and its line is stored under the
// local model's name / its header by "local"; in fallback a Claude billing refusal re-sends the request locally and the
// reserve goes back; the local model's failures cost nothing; a local header is asked again once Claude answers; and
// with the settings off every request, row and health field is as before. Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PostLines, SYSTEM_TEXT as LINES_SYSTEM, LOCAL_SYSTEM_TEXT as LINES_LOCAL } from "../lib/post-lines.mjs";
import { StoryHeaders, headerInput, SYSTEM_TEXT as HEAD_SYSTEM, LOCAL_SYSTEM_TEXT as HEAD_LOCAL } from "../lib/story-headers.mjs";
import { DEFAULT_MODEL, userText } from "../lib/narrtags.mjs";
import { LocalRoute, LOCAL_RECHECK_MS } from "../lib/local-model.mjs";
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
const body = (req) => (req.messages[0].content.includes("<posts>") ? { posts: sentPosts(req).map((c) => ({ n: c.n, ...LINE })) } : { name: "Dolly the sheep", claim: "Dolly the sheep was cloned in Scotland" });
const claudeReply = (req) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body(req)) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const localReply = (req) => ({ model: LOCAL, local: true, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body(req)) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const billing = () => { throw Object.assign(new Error("Your credit balance is too low to access the Anthropic API."), { status: 400, error: { error: { message: "Your credit balance is too low" } } }); };
/** A client factory: `answer(req, n)` gives the n-th response or throws; keeps every request. */
function fake(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return answer(req, calls.length); } } });
  f.calls = calls;
  return f;
}
const routeOf = ({ mode = "fallback", claude = fake(billing), local = fake(localReply), now }) => ({ route: new LocalRoute({ mode, model: LOCAL, url: "http://127.0.0.1:11435", claudeFactory: claude, localFactory: local, now, log: quiet }), claude, local });
const tagCfg = { on: true, model: DEFAULT_MODEL, dailyUsd: 1, keyFile: null };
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
  const h = new StoryHeaders({ db, ids, cfg: { ...tagCfg, model: "claude-sonnet-5-5", inUsdPerM: 3, outUsdPerM: 15 }, on: true, now, log: quiet, ...(route ? { route, clientFactory: route.factory } : { clientFactory }) });
  ids.assign([card], T0);
  return { db, c, ids, h, card, input: headerInput(card, {}) };
}

test("settings: POST_LINES_LOCAL / STORY_HEADERS_LOCAL default off; each needs its own switch and NARRATIVE_LOCAL fallback or on", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-cfg-"));
  const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta"), NARRATIVES: "on" };
  const at = (env) => loadConfig({ ...base, ...env }, { here: dir });
  try {
    const off = at({ POST_LINES: "on", STORY_LINKS: "on", NARRATIVE_LOCAL: "fallback" });
    assert.deepEqual([off.postLines, off.storyHeaders], [{ on: true }, { thin: false, checks: false }], "off: the objects are the ones without the settings");
    const on = at({ POST_LINES: "on", STORY_LINKS: "on", NARRATIVE_LOCAL: "fallback", POST_LINES_LOCAL: "on", STORY_HEADERS_LOCAL: "on" });
    assert.deepEqual([on.postLines, on.storyHeaders], [{ on: true, local: true }, { thin: false, checks: false, local: true }]);
    assert.throws(() => at({ POST_LINES: "on", POST_LINES_LOCAL: "on" }), /POST_LINES_LOCAL=on needs NARRATIVE_LOCAL=fallback or on/);
    assert.throws(() => at({ NARRATIVE_LOCAL: "on", POST_LINES_LOCAL: "on" }), /POST_LINES_LOCAL=on needs POST_LINES=on/);
    assert.throws(() => at({ STORY_LINKS: "on", STORY_HEADERS_LOCAL: "on" }), /STORY_HEADERS_LOCAL=on needs NARRATIVE_LOCAL=fallback or on/);
    assert.throws(() => at({ STORY_LINKS: "shadow", NARRATIVE_LOCAL: "on", STORY_HEADERS_LOCAL: "on" }), /STORY_HEADERS_LOCAL=on needs STORY_LINKS=on/);
    assert.throws(() => at({ POST_LINES: "on", NARRATIVE_LOCAL: "on", POST_LINES_LOCAL: "yes" }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("post lines, route local: the local instructions, no reserve, never capped, the line stored under the local model's name", async () => {
  const clock = fakeClock(T0 * 1000);
  const { route, claude, local } = routeOf({ mode: "on", now: clock.now });
  const w = lines({ route, clock });
  w.db.spendAdd(DAY, { usd: 5, requests: 3 }); // the day's $1 long spent on Claude
  w.l.cappedDay = DAY;
  assert.equal(w.l.capped(), false, "a local request is never capped");
  w.l.offer(id(1), offer(NV));
  await w.run();
  assert.equal(claude.calls.length, 0);
  assert.equal(local.calls.length, 1);
  assert.equal(local.calls[0].system[0].text, LINES_LOCAL);
  const row = w.db.lineGet(id(1));
  assert.deepEqual([row.state, row.happened, row.model], ["ok", LINE.happened, LOCAL]);
  assert.deepEqual(w.db.spendGet(DAY), { ...w.db.spendGet(DAY), usd: 5, requests: 3 }, "nothing reserved or spent");
  assert.deepEqual(w.l.snapshot().local, { answered: 1, lines: 1, failed: 0 });
  assert.equal(w.l.snapshot().usd, 0);
});

test("post lines, fallback: Claude's billing refusal re-sends the request locally and the reserve goes back; then local requests use the local instructions", async () => {
  const clock = fakeClock(T0 * 1000);
  const { route, claude, local } = routeOf({ now: clock.now });
  const w = lines({ route, clock });
  w.l.offer(id(1), offer(NV));
  await w.run();
  assert.equal(claude.calls.length, 1, "Claude asked first");
  assert.equal(claude.calls[0].system[0].text, LINES_SYSTEM);
  assert.equal(local.calls.length, 1, "the same request re-sent locally");
  assert.equal(w.db.lineGet(id(1)).model, LOCAL);
  assert.equal(w.db.spendGet(DAY).usd, 0, "the Claude reserve went back whole");
  w.l.offer(id(2), offer(`${NV} again`));
  await w.run();
  assert.equal(claude.calls.length, 1, "inside the 10 minutes nothing goes to Claude");
  assert.equal(local.calls.at(-1).system[0].text, LINES_LOCAL);
  assert.equal(w.db.lineGet(id(2)).model, LOCAL);
});

test("post lines: a local model failure costs nothing; too large for its context, the cards are asked alone", async () => {
  const clock = fakeClock(T0 * 1000);
  const down = fake(() => { throw Object.assign(new Error("ollama unreachable"), { name: "NetworkError" }); });
  const { route } = routeOf({ mode: "on", local: down, now: clock.now });
  const w = lines({ route, clock });
  w.l.offer(id(1), offer(NV));
  await w.run(1);
  assert.equal(w.db.spendGet(DAY).usd, 0);
  assert.equal(w.l.snapshot().local.failed, 1);
  assert.equal(w.db.lineGet(id(1)), null, "nothing stored: it waits");
  const small = new LocalRoute({ mode: "on", model: LOCAL, numCtx: 2_048, localFactory: fake(localReply), now: clock.now, log: quiet });
  const s = lines({ route: small, clock });
  for (let i = 1; i <= 3; i++) s.l.offer(id(10 + i), offer(`${NV} ${"and more words ".repeat(120)} ${i}`));
  await s.run(2);
  assert.equal(s.l.snapshot().failed, 0, "too large is not a failure that pauses");
});

test("post lines off (no route): Claude's own client, the standard request, the model row as before; no local health", async () => {
  const claude = fake(claudeReply);
  const w = lines({ clientFactory: claude });
  w.l.offer(id(1), offer(NV));
  await w.run();
  assert.equal(claude.calls[0].system[0].text, LINES_SYSTEM);
  assert.equal(w.db.lineGet(id(1)).model, DEFAULT_MODEL);
  assert.ok(w.db.spendGet(DAY).usd > 0);
  assert.ok(!("local" in w.l.snapshot()));
  assert.equal(w.l.routesLocal(), false);
});

test("story headers, route local: local instructions, $0, stored by 'local' and served; once Claude answers again it is asked at once and replaced", async () => {
  const { route, claude, local } = routeOf({ now: () => T0 * 1000 });
  const w = headers({ route });
  route.until = Infinity; route.routing = "local"; // inside a local spell (Claude refused the account)
  assert.equal(w.h.headerOf(w.card, w.input), null);
  await w.h.pump();
  assert.equal(claude.calls.length, 0);
  assert.equal(local.calls[0].system[0].text, HEAD_LOCAL);
  const s = w.ids.story(w.card.sid);
  assert.deepEqual([s.headerBy, s.title], ["local", "Dolly the sheep"]);
  assert.equal(w.db.spendGet(DAY).usd, 0);
  assert.deepEqual(w.h.snapshot().local, { answered: 1, written: 1, failed: 0 });
  assert.deepEqual(w.h.headerOf(w.card, w.input, { offer: false }), { title: "Dolly the sheep", claim: "Dolly the sheep was cloned in Scotland" }, "served as a model header");
  // between rechecks routesLocal() reads false for a moment: no re-ask
  route.until = 0;
  w.h.headerOf(w.card, w.input);
  assert.equal(w.h.queue.size, 0, "not requeued while Claude has not answered");
  // routing "claude" alone (as at start-up) is no proof Claude answers: no re-ask
  route.routing = "claude";
  w.h.headerOf(w.card, w.input);
  assert.equal(w.h.queue.size, 0, "not requeued on the start-up default");
  // Claude answers again: the local header is asked at once, with the standard instructions
  route.claudeOk = true; route.claude = { messages: { create: async (req) => { claude.calls.push(req); return claudeReply(req); } } };
  w.h.headerOf(w.card, w.input);
  assert.equal(w.h.queue.size, 1);
  w.h.headerOf(w.card, w.input);
  assert.equal(w.h.queue.size, 1, "once");
  await w.h.pump();
  assert.equal(claude.calls.at(-1).system[0].text, HEAD_SYSTEM);
  assert.equal(w.ids.story(w.card.sid).headerBy, "model");
});

test("story headers off (no route): the standard request and 'model' as before; no local health", async () => {
  const claude = fake(claudeReply);
  const w = headers({ clientFactory: claude });
  w.h.headerOf(w.card, w.input);
  await w.h.pump();
  assert.equal(claude.calls[0].system[0].text, HEAD_SYSTEM);
  assert.equal(w.ids.story(w.card.sid).headerBy, "model");
  assert.ok(!("local" in w.h.snapshot()));
  assert.ok(LOCAL_RECHECK_MS > 0);
});

test("review: after a restart (a new route, Claude still refusing) no local header is asked again; a refused Claude rewrite keeps the local header", async () => {
  const { route, claude } = routeOf({ now: () => T0 * 1000 });
  const w = headers({ route });
  w.ids.setHeader(w.card.sid, { title: "Dolly the sheep", claim: "Dolly the sheep was cloned in Scotland", hash: "x", by: "local", basis: w.input.basis, at: T0 });
  assert.equal(route.routing, "claude", "a new route starts on the default");
  w.h.headerOf(w.card, w.input);
  assert.equal(w.h.queue.size, 0, "no storm of re-asks on start-up");
  assert.equal(claude.calls.length, 0);
  // Claude answers, but its header fails the checks: the local header stays, and it is not asked again
  const bad = fake(() => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ name: "Dolly", claim: "Dolly will moon soon" }) }], usage: { input_tokens: 10, output_tokens: 5 } }));
  route.claudeOk = true; route.claude = (await bad()); 
  w.h.headerOf(w.card, w.input);
  await w.h.pump();
  const s = w.ids.story(w.card.sid);
  assert.deepEqual([s.headerBy, s.title], ["local", "Dolly the sheep"], "nothing wiped");
  assert.equal(w.h.snapshot().upgradeKept, 1);
  w.h.headerOf(w.card, w.input);
  assert.equal(w.h.queue.size, 0, "once per story per process");
});

test("review: a request built for Claude that the route re-sends locally goes with the local instructions", async () => {
  const clock = fakeClock(T0 * 1000);
  const { route, local } = routeOf({ now: clock.now });
  const w = lines({ route, clock });
  w.l.offer(id(1), offer(NV));
  await w.run();
  assert.equal(local.calls[0].system[0].text, LINES_LOCAL, "the re-sent request is the local one");
  const hr = routeOf({ now: () => T0 * 1000 });
  const h = headers({ route: hr.route });
  h.h.headerOf(h.card, h.input);
  await h.h.pump();
  assert.equal(hr.claude.calls[0].system[0].text, HEAD_SYSTEM);
  assert.equal(hr.local.calls[0].system[0].text, HEAD_LOCAL);
  assert.equal(h.ids.story(h.card.sid).headerBy, "local");
});

test("review: a kept line keeps the model that wrote it", async () => {
  const db = new Db(":memory:");
  // the quoted post can be read now: asked again, and Claude's answer is thin, so the first line is kept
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
