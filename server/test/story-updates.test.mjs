// Story updates and the narrative merge (docs/STORY-UPDATES-SPEC.md, NARRATIVE_UPDATES): the update rule (an origin, a
// wave after a 6 h gap written at 2 distinct coins with copies once, filings inside the gap raising the latest), the
// rebuild from stored filings matching the live rule, a restart continuing the latest update, every filing path (the
// quick read, the quorum's agreement, the careful read) calling the one helper, the card's updates, the header's
// material change and claim, and the owner's merge (every keyed table, clashes, the alias, recall and snapshot
// skipping merged rows, the script's dry run and refusals). Off: requests, rows and health as before. Fake clients and
// clocks, sqlite in memory or a temp file: no network, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, QUORUM_STALE_MS, QUORUM_FILL_MS, titleKey, applyTagRules } from "../lib/narrtags.mjs";
import { StoryUpdates, planUpdates, foldOf, earlierPost, UPDATE_GAP_S, EARLIER_MAX, BACKFILL_EVERY_MS } from "../lib/story-updates.mjs";
import { NarrRecall } from "../lib/narr-recall.mjs";
import { StoryIds } from "../lib/story-ids.mjs";
import { StoryHeaders, headerInput, buildRequest, SYSTEM_TEXT, SYSTEM_TEXT_UPDATES, MIN_GAP_S } from "../lib/story-headers.mjs";
import { Db } from "../lib/db.mjs";
import { main as mergeMain, serverUp, refused } from "../scripts/narrative-merge.mjs";
import { alsoAboutTitle } from "../lib/coinrows.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";
import { splitModels } from "./helpers/roles.mjs";
/** A tagger whose first reads name DEFAULT_MODEL and careful reads cfg.model, so the fake client can tell them apart. */
const NT = (o) => splitModels(new NarrTags(o));

const H = 3_600;
const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));
const rowsOf = (db, id) => db.updatesOf(`n:${id}`, 99).reverse().map((u) => ({ at: u.at, coins: u.coins, lead: u.lead_mint, post: u.post_id }));

// ---------------------------------------------------------------- the rule
test("planUpdates: origin; inside the gap raises; after a 6 h gap a wave is written at 2 distinct coins (copies once); a wave that never reaches 2 is folded; the earliest post of the update's own coins", () => {
  const f = (mint, at, symbol, postId = null) => ({ mint, at, fold: foldOf({ mint, symbol }), postId });
  const P0 = idAt(T0 - 100), P2 = idAt(T0 + 14 * H), P3 = idAt(T0 + 13 * H);
  const rows = planUpdates([
    f("a1", T0, "A", P0), f("a2", T0 + 600, "B"),
    f("b1", T0 + 7 * H, "C"), f("b2", T0 + 7 * H + 60, "c "), // a copy (same ticker, any case): one distinct coin, never written
    f("c1", T0 + 14 * H, "D"), f("c2", T0 + 14 * H + 100, "E", P2), f("c3", T0 + 15 * H, "F", P3),
    f("d1", T0 + 22 * H, "G"), // a wave of one: folded into the update before it
  ]);
  assert.deepEqual(rows, [{ at: T0, coins: 4, leadMint: "a1", postId: P0 }, { at: T0 + 14 * H, coins: 4, leadMint: "c1", postId: P3 }]);
  assert.equal(UPDATE_GAP_S, 6 * H);
  assert.deepEqual(planUpdates([f("x", T0, "X"), f("y", T0 + UPDATE_GAP_S, "Y")]), [{ at: T0, coins: 2, leadMint: "x", postId: null }], "exactly 6 h is inside the gap");
  assert.deepEqual([earlierPost(null, P0), earlierPost(P2, P3), earlierPost(P0, "x")], [P0, P3, P0]);
  assert.deepEqual([foldOf({ mint: "m", symbol: " Win " }), foldOf({ mint: "m", name: "Win" }), foldOf({ mint: "m" })], ["s:win", "n:win", "m:m"]);
});

/** Narrative #1's filings stored in `db` as the server stores them (mints, meta with the linked post, coin_tags), the live helper called before narrTouch. */
function file(db, up, { mint, at, symbol, post = null }) {
  db.upsertMint({ mint, name: `${symbol} coin`, symbol, uri: `uri:${mint}` });
  db.metaSet({ uri: `uri:${mint}`, twitter: post ? `https://x.com/someone/status/${post}` : null, ok: true, fetchedAt: 1 });
  let prev = null;
  if (!db.narrGet(1)) db.narrAdd({ title: "winston the viral reddit cat", theme: "animals", key: titleKey("winston the viral reddit cat"), at });
  else prev = db.narrSeen(1);
  up.noteFiling(1, mint, prev, at);
  db.narrTouch(1, at);
  db.tagSet({ mint, narrativeId: 1, at });
}
const infoFrom = (db) => (mint) => { const m = db.allMints().find((x) => x.mint === mint); const tw = db.metaGet(`uri:${mint}`)?.twitter ?? null; return { fold: foldOf({ mint, symbol: m?.symbol }), postId: tw ? tw.split("/").pop() : null }; };
const FILINGS = (P0, P2, P3) => [
  { mint: "a1", at: T0, symbol: "A", post: P0 }, { mint: "a2", at: T0 + 600, symbol: "B" },
  { mint: "b1", at: T0 + 7 * H, symbol: "C" }, { mint: "b2", at: T0 + 7 * H + 60, symbol: "C" },
  { mint: "c1", at: T0 + 14 * H, symbol: "D" }, { mint: "c2", at: T0 + 14 * H + 100, symbol: "E", post: P2 }, { mint: "c3", at: T0 + 15 * H, symbol: "F", post: P3 },
  { mint: "d1", at: T0 + 22 * H, symbol: "G" },
];

test("live rule = rebuild: the same filings give the same rows live (noteFiling) and from coin_tags (rebuildUpdates); texts from stored post lines; counted", () => {
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  const P0 = idAt(T0 - 100), P2 = idAt(T0 + 14 * H), P3 = idAt(T0 + 13 * H);
  db.lineSet({ postId: P0, subject: "Winston", happened: "A reddit cat went viral", state: "ok", at: T0 });
  const up = new StoryUpdates({ db, coinInfo: infoFrom(db), now: clock.now, log: quiet });
  for (const x of FILINGS(P0, P2, P3)) file(db, up, x);
  const live = rowsOf(db, 1);
  assert.deepEqual(live, [{ at: T0, coins: 4, lead: "a1", post: P0 }, { at: T0 + 14 * H, coins: 4, lead: "c1", post: P3 }]);
  assert.deepEqual([db.updatesOf("n:1", 9).at(-1).happened, db.updatesOf("n:1", 9).at(-1).by], ["A reddit cat went viral", "post"], "the origin's text: its post's stored line");
  assert.deepEqual(up.snapshot(), { ...up.snapshot(), on: true, opened: 1, waves: 1, raised: 2, backfilled: 0 });
  assert.equal(db.rebuildUpdates(1), 0, "a narrative with rows is left alone");
  assert.equal(db.rebuildUpdates(1, { force: true }), 2);
  assert.deepEqual(rowsOf(db, 1), live, "rebuilt from tagged_at: the same rows");
  db.close();
});

test("restart: a new helper (no waves in memory) continues the latest update for a filing inside the gap; a filing after the gap opens a wave that writes at its second distinct coin", () => {
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  const P0 = idAt(T0 - 100), P2 = idAt(T0 + 14 * H), P3 = idAt(T0 + 13 * H);
  let up = new StoryUpdates({ db, coinInfo: infoFrom(db), now: clock.now, log: quiet });
  for (const x of FILINGS(P0, P2, P3).slice(0, 7)) file(db, up, x); // through c3: the wave's row is written
  up = new StoryUpdates({ db, coinInfo: infoFrom(db), now: clock.now, log: quiet });
  file(db, up, { mint: "c4", at: T0 + 16 * H, symbol: "H" });
  assert.deepEqual(rowsOf(db, 1).map((r) => r.coins), [4, 4], "the latest (the wave: c1-c3) raised; the origin holds a1, a2 and the folded b1, b2");
  file(db, up, { mint: "e1", at: T0 + 30 * H, symbol: "J" });
  assert.deepEqual(rowsOf(db, 1).map((r) => r.coins), [4, 5], "a wave of one counts on the update before it");
  file(db, up, { mint: "e2", at: T0 + 30 * H + 60, symbol: "K" });
  assert.deepEqual(rowsOf(db, 1).map((r) => [r.at, r.coins]), [[T0, 4], [T0 + 14 * H, 4], [T0 + 30 * H, 2]]);
  // a narrative from before the updates (no rows): its stored filings first, then this one
  db.narrAdd({ title: "old story", theme: "other", key: "old story", at: T0 });
  db.tagSet({ mint: "o1", narrativeId: 2, at: T0 }); db.tagSet({ mint: "o2", narrativeId: 2, at: T0 + 60 });
  up.noteFiling(2, "o3", T0 + 60, T0 + 120);
  assert.deepEqual(rowsOf(db, 2).map((r) => [r.at, r.coins]), [[T0, 3]]);
  assert.equal(up.snapshot().backfilled, 1);
  db.close();
});

// ---------------------------------------------------------------- every filing path
const NO_LINE = { subject: "", happened: "", keys: [] };
const CAREFUL = "careful-model";
const roleOf = (req) => (req.model === CAREFUL ? "C" : req.output_config.format.schema.properties.group ? "A" : "B");
const sentCoins = (req) => JSON.parse((typeof req.messages[0].content === "string" ? req.messages[0].content : req.messages[0].content.map((b) => b.text ?? "").join("")).split("<coins>\n")[1].split("\n</coins>")[0]);
const none = (n) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE });
const existing = (n, id) => ({ n, kind: "existing", id, title: "", theme: "other", retitle: "", line: NO_LINE });
const fresh = (n, title) => ({ n, kind: "new", id: 0, title, theme: "animals", retitle: "", line: NO_LINE });
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => {
    const role = roleOf(req);
    calls.push({ role, req });
    const body = { coins: sentCoins(req).map((c) => answer(role, c) ?? none(c.n)) };
    if (role === "A") body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } } });
  f.calls = calls;
  return f;
}
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, name, description) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, tracked: true }); m.mints.set(mint, { name, symbol: mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description, twitter: null, website: null }); return mint; };
  return m;
}
const BATCH_ON = { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 };
function scene({ updates = true, quorum = true, answer }) {
  const model = fakeModel(), db = new Db(":memory:"), clock = fakeClock(T0 * 1000), client = fakeClient(answer);
  applyTagRules(db, quiet);
  model.add("w1", "RIP Winston", "farewell to winston the reddit cat");
  const cfg = { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, ...(quorum ? { quorum: { on: true } } : null), ...(updates == null ? null : { updates }) };
  const t = NT({ model, db, cfg, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
  const calls = [];
  if (t.updates) { const f = t.updates.noteFiling.bind(t.updates); t.updates.noteFiling = (...a) => { calls.push(a); return f(...a); }; }
  const run = async () => { t.offer("w1", 30, { hot: true, group: null }); clock.t += 1_000; await t.pump(); clock.t += QUORUM_STALE_MS; await t.pump(); for (let i = 0; i < 4; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); } };
  const careful = async () => { for (let i = 0; i < 12; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); } };
  return { t, db, clock, client, run, careful, calls };
}
const WIN = "winston reddit cat";

test("every filing path calls the helper: the quick read (no quorum), the quorum's agreement (#agree), the careful read of an unsure coin; each opens the new story's origin", async () => {
  // the quick read files directly
  const q = scene({ quorum: false, answer: (role, c) => fresh(c.n, WIN) });
  await q.run();
  const qid = q.t.tagOf("w1")?.id;
  assert.ok(qid > 0);
  assert.deepEqual(q.calls.map((a) => a.slice(0, 3)), [[qid, "w1", null]], "made by this filing: no previous filing");
  assert.deepEqual(rowsOf(q.db, qid).map((r) => [r.coins, r.lead]), [[1, "w1"]]);
  assert.deepEqual([q.t.snapshot().updates.opened, q.t.snapshot().updates.on], [1, true]);
  q.t.stop();
  // both quorum reads agree: #agree files it
  const a = scene({ answer: (role, c) => fresh(c.n, WIN) });
  await a.run();
  const aid = a.t.tagOf("w1")?.id;
  assert.ok(aid > 0 && a.client.calls.some((c) => c.role === "B"));
  assert.deepEqual(a.calls.map((x) => x.slice(0, 3)), [[aid, "w1", null]]);
  assert.equal(rowsOf(a.db, aid).length, 1);
  a.t.stop();
  // the reads disagree: the careful read files it
  const c = scene({ answer: (role, x) => (role === "B" ? null : fresh(x.n, WIN)) });
  await c.run(); await c.careful();
  const cid = c.t.tagOf("w1")?.id;
  assert.ok(cid > 0 && c.client.calls.some((x) => x.role === "C"), "decided by the careful read");
  assert.deepEqual(c.calls.map((x) => x.slice(0, 3)), [[cid, "w1", null]]);
  assert.equal(rowsOf(c.db, cid).length, 1);
  c.t.stop();
});

test("TagEngine reads the narrative's last filing BEFORE narrTouch moves it and hands it to the helper (an existing story); a new one gets null", async () => {
  const store = new MemoryTagStore(), clock = fakeClock(T0 * 1000), calls = [];
  store.narrAdd({ title: WIN, theme: "animals", key: titleKey(WIN), at: T0 - 9 * H });
  const client = fakeClient((role, c) => (c.symbol === "X1" ? existing(c.n, 1) : fresh(c.n, "zorblax saga begins")));
  const e = new TagEngine({ store, clientFactory: client, perMin: 600, updates: (...a) => calls.push([...a, store.narrSeen(a[0])]), now: clock.now, log: quiet });
  const coin = (mint, name, description) => ({ mint, name, symbol: mint.toUpperCase(), description, website: null, twitter: null, post: null, parent: null, asks: 0 });
  const r = await e.tag([coin("x1", "Winston", "winston the reddit cat again"), coin("x2", "Zorblax", "the zorblax saga begins")]);
  assert.ok(r.ok);
  assert.deepEqual(calls, [[1, "x1", T0 - 9 * H, T0, T0 - 9 * H], [2, "x2", null, T0, T0]], "called before narrTouch (the stored time is still the old one)");
  // off: no helper, not a read more
  const plain = new TagEngine({ store: new MemoryTagStore(), clientFactory: fakeClient(() => null), perMin: 600, now: clock.now, log: quiet });
  assert.equal(plain.updates, null);
});

test("off: NARRATIVE_UPDATES off or absent: the same requests, no story_updates rows, no updates in health; on changes no request either", async () => {
  const answer = (role, c) => fresh(c.n, WIN);
  const out = [];
  for (const updates of [null, false, true]) {
    const s = scene({ updates, answer });
    await s.run();
    assert.equal(updates ? true : s.t.updates === null, true);
    const rows = Number(s.db.db.prepare("SELECT COUNT(*) AS n FROM story_updates").get().n);
    out.push({ reqs: JSON.stringify(s.client.calls.map((c) => c.req)), rows, health: s.t.snapshot(), tag: s.t.tagOf("w1")?.id });
    s.t.stop();
  }
  assert.deepEqual(out.map((o) => o.rows), [0, 0, 1]);
  assert.equal(out[0].reqs, out[1].reqs); assert.equal(out[0].reqs, out[2].reqs);
  assert.equal("updates" in out[0].health || "updates" in out[1].health, false);
  const { updates, ...rest } = out[2].health;
  assert.deepEqual([JSON.stringify(out[0].health), JSON.stringify(out[1].health)], [JSON.stringify(rest), JSON.stringify(rest)]);
  assert.deepEqual(Object.keys(updates).slice(0, 5), ["on", "opened", "waves", "raised", "backfilled"]);
});

test("start-up backfill: narratives filed or listed in the last 7 days without rows get them, a few a step on a timer; older ones and ones with rows are left", async () => {
  const db = new Db(":memory:"), nowS = Math.floor(Date.now() / 1000);
  const mk = (title, at) => db.narrAdd({ title, theme: "other", key: title, at });
  const a = mk("recent story", nowS - 2 * H), b = mk("old story", nowS - 9 * 86_400), c = mk("listed story", nowS - 9 * 86_400), d = mk("has rows", nowS - H);
  db.narrLive([c], nowS - H);
  for (const [id, at] of [[a, nowS - 2 * H], [a, nowS - H], [b, nowS - 9 * 86_400], [c, nowS - 9 * 86_400], [d, nowS - H]]) db.tagSet({ mint: `m${id}-${at}`, narrativeId: id, at });
  db.updateOpen({ story_key: `n:${d}`, at: nowS - H, coins: 1, by: "code" });
  assert.deepEqual(db.updatesBackfillIds(nowS - 7 * 86_400).sort(), [a, c].sort());
  const up = new StoryUpdates({ db, log: quiet }).startBackfill();
  await new Promise((r) => setTimeout(r, BACKFILL_EVERY_MS * 3));
  assert.deepEqual([rowsOf(db, a).map((r) => r.coins), rowsOf(db, b), rowsOf(db, c).map((r) => r.coins), rowsOf(db, d).length], [[2], [], [1], 1]);
  assert.deepEqual([up.snapshot().backfilled, up.snapshot().backfillWaiting], [2, 0]);
  up.stop(); db.close();
});

// ---------------------------------------------------------------- the card
test("cardUpdates: nothing under 2 updates or for another key; earlier at most 4, newest first; n and since over all; a latest update without text takes its lead coin's post line, else the coin's own line (stored once)", () => {
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  const P = idAt(T0 - 50);
  const up = new StoryUpdates({ db, coinInfo: (m) => ({ fold: m, postId: m === "lead2" ? P : null }), now: clock.now, log: quiet });
  db.updateOpen({ story_key: "n:1", at: T0 - 10 * H, coins: 1, by: "code" });
  assert.equal(up.cardUpdates("n:1"), null, "one update shows nothing new");
  assert.equal(up.cardUpdates("p:123"), null);
  for (let i = 1; i <= 5; i++) db.updateOpen({ story_key: "n:1", at: T0 - (10 - 2 * i) * H, coins: i + 1, lead_mint: `lead${i}`, subject: `S${i}`, happened: i === 5 ? null : `happened ${i}`, by: i === 5 ? "code" : "post" });
  clock.t += 60_000; // past the memo
  let lines = 0;
  const v = up.cardUpdates("n:1", { postView: (id) => ({ id, handle: "h", text: "t", at: 1, url: "u" }), coinLine: (m) => { lines++; return m === "lead5" ? { subject: "Lead", happened: "The lead coin says this" } : null; } });
  assert.deepEqual([v.view.n, v.view.since, v.view.latest.at, v.view.latest.coins, v.view.latest.happened, v.view.latest.subject], [6, T0 - 10 * H, T0, 6, "The lead coin says this", "Lead"]);
  assert.deepEqual(v.view.earlier.map((u) => u.happened), ["happened 4", "happened 3", "happened 2", "happened 1"]);
  assert.equal(v.view.earlier.length, EARLIER_MAX);
  assert.deepEqual([v.earlierHappened, db.updateLatest("n:1").by], ["happened 4", "coin"], "stored on the update");
  up.cardUpdates("n:1", { coinLine: () => { lines++; return null; } });
  assert.equal(lines, 1, "filled once");
  // a post line of the lead coin's post comes first
  db.lineSet({ postId: P, subject: "Winston", happened: "The post says this", state: "ok", at: T0 });
  db.updateOpen({ story_key: "n:1", at: T0 + H, coins: 2, lead_mint: "lead2", by: "code" });
  clock.t += 60_000;
  assert.equal(up.cardUpdates("n:1", { coinLine: () => ({ subject: "x", happened: "never" }) }).view.latest.happened, "The post says this");
  db.close();
});

test("SUBJECT_UPDATES: a subject card's narratives on one timeline (each story's opening counted), newest first; its latest post, narrative and quiet spell; the header write drops the right memo; a subject key without nids, or a narrative key, reads as before", () => {
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  const P1 = idAt(T0 - 9 * 86_400), P2 = idAt(T0 - 2 * H);
  const up = new StoryUpdates({ db, now: clock.now, log: quiet });
  // narrative 101: the CEO return, 9 days ago; 3728: the hearing, today (one update each)
  db.updateOpen({ story_key: "n:101", at: T0 - 9 * 86_400, coins: 30, post_id: P1, subject: "Jensen Huang", happened: "Nvidia reinstates Jensen Huang as CEO", by: "post" });
  const hid = db.updateOpen({ story_key: "n:3728", at: T0 - 2 * H, coins: 12, post_id: P2, subject: "Jensen Huang", happened: "Jensen Huang testifies before the Senate", by: "post" });
  db.tagSet({ mint: "old1", narrativeId: 101, at: T0 - 9 * 86_400 + 60 });
  db.tagSet({ mint: "old2", narrativeId: 3728, at: T0 - 5 * H });
  assert.equal(up.cardUpdates("n:101"), null, "one narrative alone: one update, nothing shown");
  assert.equal(up.cardUpdates("s:jensen huang"), null, "a subject key without nids: nothing");
  const v = up.cardUpdates("s:jensen huang", { nids: [101, 3728], quiet: true, postView: (id) => ({ id }) });
  assert.deepEqual([v.view.n, v.view.since, v.view.latest.happened, v.view.latest.post, v.view.earlier.map((u) => u.happened), v.latestNid, v.latestId], [2, T0 - 9 * 86_400, "Jensen Huang testifies before the Senate", { id: P2 }, ["Nvidia reinstates Jensen Huang as CEO"], 3728, hid]);
  assert.equal(v.earlierHappened, "Nvidia reinstates Jensen Huang as CEO", "the header is told what was known before");
  assert.equal(v.quietS, 3 * H, "quiet: since the newest filing of any of its narratives before the latest update");
  assert.equal(up.latestPostId([101, 3728]), P2);
  assert.equal(up.latestPostId([101]), null);
  // a header written for the hearing update lands on its row, and that narrative's memo is dropped
  up.headerWritten(hid, "s:jensen huang", "Jensen Huang hearing", "Jensen Huang answers senators on Nvidia");
  assert.equal(up.cardUpdates("s:jensen huang", { nids: [3728, 101] }).view.latest.happened, "Jensen Huang answers senators on Nvidia");
  db.close();
});

// ---------------------------------------------------------------- the header
test("headerInput with an update: earlier as data, the latest coins and posts marked, basis.upd (not hashed); without one byte for byte as before; the instructions gain the rule once", () => {
  const card = { key: "n:1", coinsN: 2, narrative: { id: 1, title: WIN }, post: null, coins: [{ mint: "a", name: "Winston", symbol: "WIN", tf: { buyers: 9 }, narrative: { id: 1, title: WIN }, storyLine: { subject: "Winston", happened: "a memorial", source: "post" } }, { mint: "b", name: "Winnie", symbol: "WNE", tf: { buyers: 3 }, narrative: { id: 1, title: WIN } }] };
  const postsOf = () => [{ handle: "h", text: "winston memorial today", latest: true }, { handle: "g", text: "winston went viral" }];
  const plain = headerInput(card, { postsOf });
  assert.deepEqual(headerInput(card, { postsOf, update: null }), plain);
  assert.equal(JSON.stringify(plain).includes("latest") || "earlier" in plain.data || "upd" in plain.basis, false);
  const u = headerInput(card, { postsOf, update: { id: 7, earlier: "A reddit cat went viral", isLatest: (m) => m === "a" } });
  assert.deepEqual([u.data.earlier, u.data.coins.map((c) => !!c.latest), u.data.posts.map((p) => !!p.latest), u.basis.upd], ["A reddit cat went viral", [true, false], [true, false], 7]);
  assert.ok(!u.evidence.includes("A reddit cat went viral"), "what was known before is no evidence for the new claim");
  assert.equal(buildRequest({ input: plain }).system[0].text, SYSTEM_TEXT);
  assert.equal(buildRequest({ input: u }).system[0].text, SYSTEM_TEXT_UPDATES);
  assert.equal(SYSTEM_TEXT_UPDATES.split("claim states the latest development").length, 2);
  assert.ok(SYSTEM_TEXT_UPDATES.startsWith(SYSTEM_TEXT.split("\n- things:")[0]));
});

test("StoryHeaders: a newer update is a material change (the same basis otherwise), still MIN_GAP_S apart and PER_HOUR; once per wave; the checked claim is written onto the update", async () => {
  const db = new Db(":memory:"), c = { t: T0 * 1000 }, now = () => c.t;
  const ids = new StoryIds({ db, now }), up = new StoryUpdates({ db, now, log: quiet });
  const sent = [], answers = [{ name: "Winston", claim: "Went viral on reddit" }, { name: "Winston", claim: "A memorial was posted for Winston" }, { name: "Winston", claim: "Has a new cat" }];
  const factory = async () => ({ messages: { create: async (req) => { sent.push(req); return { stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify(answers.shift()) }] }; } } });
  const h = new StoryHeaders({ db, ids, cfg: { on: true }, on: true, clientFactory: factory, now, perHour: 1, updates: up, log: quiet });
  const card = { key: "n:1", kind: "narrative", coinsN: 2, narrative: { id: 1, title: WIN }, post: null, coins: [{ mint: "a", name: "Winston", symbol: "WIN", tf: { buyers: 9 }, narrative: { id: 1, title: WIN }, storyLine: { subject: "Winston", happened: "Winston went viral on reddit, a memorial was posted for Winston, Winston has a new cat", source: "post" } }, { mint: "b", name: "Winnie", symbol: "WNE", tf: { buyers: 3 }, narrative: { id: 1, title: WIN } }] };
  ids.assign([card], T0);
  const u1 = db.updateOpen({ story_key: "n:1", at: T0 - H, coins: 2, by: "code" });
  const input = (id) => headerInput(card, { update: { id, earlier: null, isLatest: () => true } });
  h.headerOf(card, input(u1)); await h.pump();
  assert.equal(sent.length, 1);
  assert.deepEqual([db.updateLatest("n:1").happened, db.updateLatest("n:1").by], ["Went viral on reddit", "header"], "the claim written onto the update");
  h.headerOf(card, input(u1)); await h.pump();
  assert.equal(sent.length, 1, "the same update and basis: not again");
  const u2 = db.updateOpen({ story_key: "n:1", at: T0, coins: 3, by: "code" });
  h.headerOf(card, input(u2)); await h.pump();
  assert.equal(sent.length, 1, "a new update within MIN_GAP_S: not yet");
  c.t += MIN_GAP_S * 1000;
  assert.equal(h.headerOf(card, input(u2)).claim, "Went viral on reddit", "the old header is served meanwhile");
  await h.pump();
  assert.equal(sent.length, 1, "PER_HOUR (1 here): the hour's request went out 30 min ago");
  c.t += MIN_GAP_S * 1000;
  await h.pump();
  assert.deepEqual([sent.length, db.updateLatest("n:1").happened], [2, "A memorial was posted for Winston"]);
  h.headerOf(card, input(u2)); await h.pump();
  assert.equal(sent.length, 2, "once per wave");
  // MIN_GAP_S is counted from the last write
  const u3 = db.updateOpen({ story_key: "n:1", at: T0 + 2 * MIN_GAP_S, coins: 2, by: "code" });
  c.t += MIN_GAP_S * 1000 - 1_000;
  h.headerOf(card, input(u3)); await h.pump();
  assert.equal(sent.length, 2);
  c.t += 1_000;
  h.headerOf(card, input(u3)); await h.pump();
  assert.equal(sent.length, 2, "put in line once MIN_GAP_S passed; the hour's one request went 30 min ago");
  c.t += MIN_GAP_S * 1000;
  await h.pump();
  assert.deepEqual([sent.length, db.updateLatest("n:1").happened], [3, "Has a new cat"]);
  assert.equal(sent[2].system[0].text, SYSTEM_TEXT_UPDATES);
  db.close();
});

// ---------------------------------------------------------------- the merge
function mergeDb(file = ":memory:") {
  const db = new Db(file);
  const add = (title, at, kind = null) => db.narrAdd({ title, theme: "animals", key: titleKey(title), at, ...(kind ? { kind: "animal", about: kind } : null) });
  const into = add("winston the viral reddit cat", T0 - 80 * H), from = add("winston reddit pet memorial", T0 - 2 * H, "Winston"), other = add("winston owner new cat luna", T0 - H);
  for (const [m, id, at] of [["w1", into, T0 - 80 * H], ["w2", into, T0 - 79 * H], ["m1", from, T0 - 2 * H], ["m2", from, T0 - 2 * H + 60], ["l1", other, T0 - H]]) db.tagSet({ mint: m, narrativeId: id, at });
  db.tagSet({ mint: "p1", narrativeId: null, at: T0, qs: 1, pend: { kind: "existing", id: from } });
  const put = (key, t, buyers, leader) => db.q.storyBucketPut.run({ key, t, buyers, buyUsd: buyers * 10, sells: 1, launchesFast: 0, launches: 1, siteBuyers: 1, leaderMint: leader, leaderBuyers: buyers, coins: 1, flags: 0 });
  put(`n:${into}`, T0, 3, "w1"); put(`n:${from}`, T0, 5, "m1"); put(`n:${from}`, T0 + 300, 2, "m2");
  db.q.storyCoinPut.run(T0, "m1", `n:${from}`, null, null, 5, 50, 0, 1, null);
  db.q.storyStartPut.run(`n:${into}`, T0 - 80 * H, "trade", T0 - 80 * H, T0); db.q.storyStartPut.run(`n:${from}`, T0 - 2 * H, "post", T0 - 2 * H, T0);
  db.q.calibPut.run({ key: `n:${into}`, t: T0, phase: "x", multiple: 1, buyers5m: 3, hourBuyers: 3, leaderMint: "w1", leaderPriceUsd: 1, storyBuyUsd: 1 });
  db.q.calibPut.run({ key: `n:${from}`, t: T0, phase: "x", multiple: 1, buyers5m: 5, hourBuyers: 5, leaderMint: "m1", leaderPriceUsd: 1, storyBuyUsd: 1 });
  db.q.calibPut.run({ key: `n:${from}`, t: T0 + 300, phase: "x", multiple: 1, buyers5m: 2, hourBuyers: 2, leaderMint: "m2", leaderPriceUsd: 1, storyBuyUsd: 1 });
  db.q.storyGatePut.run(`n:${from}`, 5, T0 - 100, "on", "memorial", 5, 2, 1, 2, null, "{}");
  db.q.storyGatePut.run(`n:${into}`, 5, T0, "on", "viral", 3, 2, 1, 2, null, "{}");
  db.profilePut({ pkey: `n:${from}`, title: "memorial", cardKey: `n:${from}`, at: T0 - 2 * H }); db.profilePut({ pkey: `n:${into}`, title: "viral", cardKey: "s:9", at: T0 - 80 * H });
  db.profileCoinPut({ pkey: `n:${from}`, mint: "m1", at: T0 - 2 * H }); db.profileCoinPut({ pkey: `n:${from}`, mint: "w1", at: T0 - 2 * H }); db.profileCoinPut({ pkey: `n:${into}`, mint: "w1", at: T0 - 80 * H });
  db.updateOpen({ story_key: `n:${from}`, at: T0 - 2 * H, coins: 2, by: "code" });
  return { db, into, from, other };
}

test("narrMerge: every keyed table moved in one transaction, clashes summed / the earlier kept, pending reads re-pointed, the alias lands in the survivor, recall and the snapshot skip the merged row, updates rebuilt from both", () => {
  const { db, into, from, other } = mergeDb();
  const r = db.narrMerge(from, into);
  assert.deepEqual([r.coin_tags, r.coin_tags_pending, r.story_buckets, r.story_coins, r.story_starts, r.calib, r.story_gate, r.profiles, r.profile_coins, r.story_updates], [2, 1, { rows: 2, clash: 1 }, 1, { rows: 1, clash: 1 }, { rows: 2, clash: 1 }, { rows: 1, clash: 1 }, { rows: 1, clash: 1, cardKeys: 1 }, { rows: 2, clash: 1 }, { from: 1, into: 0 }]);
  const q = (sql, ...a) => db.db.prepare(sql).all(...a);
  assert.deepEqual(q("SELECT mint FROM coin_tags WHERE narrative_id = ? ORDER BY mint", into).map((x) => x.mint), ["m1", "m2", "w1", "w2"]);
  assert.equal(db.tagGet("p1").pend.id, into, "a pending first read naming the old story names the survivor");
  for (const t of ["story_buckets", "story_coins", "story_starts", "calib", "story_gate", "story_updates"]) assert.equal(q(`SELECT COUNT(*) AS n FROM ${t} WHERE story_key = ?`, `n:${from}`)[0].n, 0, t);
  assert.deepEqual(q("SELECT t, buyers, buy_usd, leader_mint, leader_buyers, coins FROM story_buckets WHERE story_key = ? ORDER BY t", `n:${into}`).map((x) => ({ ...x })), [{ t: T0, buyers: 8, buy_usd: 80, leader_mint: "m1", leader_buyers: 5, coins: 2 }, { t: T0 + 300, buyers: 2, buy_usd: 20, leader_mint: "m2", leader_buyers: 2, coins: 1 }], "summed on the clash, the leader of the larger buyers");
  assert.equal(q("SELECT story_key FROM story_coins WHERE mint = 'm1'")[0].story_key, `n:${into}`);
  assert.deepEqual({ ...q("SELECT start_at, source FROM story_starts WHERE story_key = ?", `n:${into}`)[0] }, { start_at: T0 - 80 * H, source: "trade" }, "the earlier start");
  assert.deepEqual(q("SELECT t, buyers5m FROM calib WHERE story_key = ? ORDER BY t", `n:${into}`).map((x) => [x.t, x.buyers5m]), [[T0, 3], [T0 + 300, 2]], "the survivor's snapshot kept on a clash");
  assert.deepEqual(q("SELECT at, title FROM story_gate WHERE story_key = ?", `n:${into}`).map((x) => [x.at, x.title]), [[T0 - 100, "memorial"]], "the earlier pass of the hour");
  assert.deepEqual(q("SELECT pkey, first_at, built_at FROM profiles ORDER BY pkey").map((x) => [x.pkey, x.first_at, x.built_at]), [[`n:${into}`, T0 - 80 * H, 0]]);
  assert.equal(q("SELECT COUNT(*) AS n FROM profiles WHERE card_key = ?", `n:${from}`)[0].n, 0);
  assert.deepEqual(q("SELECT mint, first_at FROM profile_coins WHERE pkey = ? ORDER BY mint", `n:${into}`).map((x) => [x.mint, x.first_at]), [["m1", T0 - 2 * H], ["w1", T0 - 80 * H]]);
  // the survivor takes the kind it lacked; the alias; recall and the offered list skip the merged row
  assert.deepEqual(db.narrGet(into), { id: into, title: "winston the viral reddit cat", theme: "animals", kind: "animal", about: "Winston" });
  assert.equal(db.narrByKey(titleKey("winston reddit pet memorial")).id, into, "a model writing the old title lands in the survivor");
  assert.deepEqual(db.narrRecent(10).map((n) => n.id).sort(), [into, other].sort());
  assert.deepEqual(db.narrRecent(10, { live: true }).map((n) => n.id).sort(), [into, other].sort());
  assert.deepEqual(db.narrAll().map((n) => n.id), [into, other]);
  const idx = new NarrRecall().load(db.narrAll());
  assert.equal(idx.stats().narratives, 2);
  assert.equal(db.narrSeen(into), T0 - 2 * H + 0, "its later last filing");
  assert.deepEqual(rowsOf(db, into).map((x) => [x.at, x.coins]), [[T0 - 80 * H, 2], [T0 - 2 * H, 2]], "both stories' filings in one timeline");
  assert.equal(r.updates, 2);
  // chains flatten; bad pairs throw
  db.narrMerge(other, into);
  assert.throws(() => db.narrMerge(from, other), /already merged/);
  assert.throws(() => db.narrMerge(into, into), /two different/);
  assert.throws(() => db.narrMerge(99, into), /does not exist/);
  db.close();
});

test("scripts/narrative-merge.mjs: the dry run writes nothing (the file's bytes unchanged) and prints the counts and rebuilt updates; --apply refuses with a live server, then without --backed-up; with both it merges", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-merge-"));
  try {
    const file = join(dir, "spore.sqlite");
    const { db, into, from } = mergeDb(file);
    db.close();
    const before = readFileSync(file);
    const lines = [], errs = [], log = { log: (s) => lines.push(s), error: (s) => errs.push(s) };
    const live = async () => ({ status: 200 }), down = async () => { throw new Error("ECONNREFUSED"); };
    assert.equal(await mergeMain(["--db", file, "--from", String(from), "--into", String(into)], { fetchImpl: live, log }), 0);
    assert.ok(readFileSync(file).equals(before), "a dry run writes nothing");
    assert.ok(lines.some((l) => l.includes("winston reddit pet memorial")) && lines.some((l) => /story_buckets: rows 2, clash 1/.test(l)) && lines.some((l) => /story updates of #1 as rebuilt \(2\)/.test(l)), lines.join("\n"));
    assert.equal(await mergeMain(["--db", file, "--from", String(from), "--into", String(into), "--apply", "--backed-up"], { fetchImpl: live, log }), 3);
    assert.ok(errs.at(-1).includes("a server answers on localhost:8793") && readFileSync(file).equals(before));
    assert.equal(await mergeMain(["--db", file, "--from", String(from), "--into", String(into), "--apply"], { fetchImpl: down, log }), 4);
    assert.ok(errs.at(-1).includes("backup.mjs") && readFileSync(file).equals(before), "asks for a backup, runs none, writes nothing");
    assert.equal(await mergeMain(["--db", file, "--from", String(from), "--into", String(into), "--apply", "--backed-up"], { fetchImpl: down, log }), 0);
    const after = new Db(file);
    assert.deepEqual([after.narrByKey(titleKey("winston reddit pet memorial")).id, after.narrTagged(into), after.updateSummary(`n:${into}`).n], [into, 4, 2]);
    after.close();
    assert.equal(await mergeMain(["--db", file, "--from", String(into), "--into", String(into)], { fetchImpl: down, log }), 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- review fixes
test("a quorum agreement is timed as filed (coin_tags.filed_at, setting on only): the rebuild matches the live rule when the agreement comes after the gap but the first read before it", () => {
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  const up = new StoryUpdates({ db, coinInfo: infoFrom(db), now: clock.now, log: quiet });
  file(db, up, { mint: "x0", at: T0, symbol: "X" }); // narrative #1 last filed at T0
  // coin A: its first read at T0 + 5 h 45 (pending, filed under nothing), the agreement at T0 + 6 h 15 files it
  db.upsertMint({ mint: "qa", name: "QA coin", symbol: "QA", uri: "uri:qa" });
  db.tagSet({ mint: "qa", narrativeId: null, at: T0 + 5 * H + 45 * 60, qs: 1, pend: { kind: "existing", id: 1 } });
  const agreeAt = T0 + 6 * H + 15 * 60;
  up.noteFiling(1, "qa", db.narrSeen(1), agreeAt); db.narrTouch(1, agreeAt);
  db.tagQuorumSet({ mint: "qa", narrativeId: 1, qs: 2, pend: null }); db.tagFiledSet({ mint: "qa", at: agreeAt });
  file(db, up, { mint: "qb", at: agreeAt + 300, symbol: "QB" });
  const live = rowsOf(db, 1);
  assert.deepEqual(live.map((r) => [r.at, r.coins, r.lead]), [[T0, 1, "x0"], [agreeAt, 2, "qa"]], "live: the agreement after the 6 h gap opened a wave");
  assert.equal(db.rebuildUpdates(1, { force: true }), 2);
  assert.deepEqual(rowsOf(db, 1), live, "rebuilt: the same rows (timed by filed_at, not the first read's tagged_at)");
  assert.equal(Number(db.db.prepare("SELECT tagged_at FROM coin_tags WHERE mint = 'qa'").get().tagged_at), T0 + 5 * H + 45 * 60, "tagged_at stays the first read's");
  // a later full tag of the coin (INSERT OR REPLACE) clears filed_at: its tagged_at is then that filing's time
  db.tagSet({ mint: "qa", narrativeId: 1, at: agreeAt + 600 });
  assert.equal(db.db.prepare("SELECT filed_at FROM coin_tags WHERE mint = 'qa'").get().filed_at, null);
  // the memory store the same
  const m = new MemoryTagStore();
  m.narrAdd({ title: "x", theme: "other", key: "x", at: T0 });
  m.tagSet({ mint: "x0", narrativeId: 1, at: T0 }); m.tagSet({ mint: "qa", narrativeId: null, at: T0 + 5 * H + 45 * 60, qs: 1, pend: null });
  m.tagQuorumSet({ mint: "qa", narrativeId: 1, qs: 2 }); m.tagFiledSet({ mint: "qa", at: agreeAt }); m.tagSet({ mint: "qb", narrativeId: 1, at: agreeAt + 300 });
  assert.equal(m.rebuildUpdates(1), 2);
  db.close();
});

test("#agree writes filed_at only with NARRATIVE_UPDATES on (off: the coin_tags row as before)", async () => {
  const out = [];
  for (const updates of [false, true]) {
    const s = scene({ updates, answer: (role, c) => fresh(c.n, WIN) });
    await s.run();
    assert.ok(s.t.tagOf("w1")?.id > 0);
    const r = s.db.db.prepare("SELECT tagged_at, filed_at FROM coin_tags WHERE mint = 'w1'").get();
    out.push([r.filed_at == null, Number(r.filed_at) > Number(r.tagged_at)]);
    s.t.stop();
  }
  assert.deepEqual(out, [[true, false], [false, true]], "on: the agreement's time, after the first read's");
});

test("narrRulesReset: the narratives' story updates go with them (ids are reused from 1), other keys stay", () => {
  const db = new Db(":memory:");
  db.narrAdd({ title: "old story", theme: "other", key: "old story", at: T0 });
  db.updateOpen({ story_key: "n:1", at: T0, coins: 3, by: "code" });
  db.updateOpen({ story_key: "p:42", at: T0, coins: 1, by: "code" });
  const r = db.narrRulesReset("narrtags.rules.test", 99);
  assert.equal(r.reset, true);
  assert.deepEqual(Object.keys(r), ["reset", "from", "tags", "narratives"], "the same answer shape");
  assert.equal(db.updateLatest("n:1"), null);
  assert.equal(db.updateSummary("p:42").n, 1);
  const id = db.narrAdd({ title: "new story", theme: "other", key: "new story", at: T0 + H });
  assert.equal(id, 1, "the id is reused");
  const up = new StoryUpdates({ db, now: () => (T0 + H) * 1000, log: quiet });
  up.noteFiling(id, "n1", null, T0 + H);
  assert.deepEqual(rowsOf(db, id).map((x) => [x.at, x.coins, x.lead]), [[T0 + H, 1, "n1"]], "the new story's own origin, nothing inherited");
  db.close();
});

test("restart inside an unwritten wave: the wave is taken up from the stored filings and written at its second distinct coin (the rebuild agrees)", () => {
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  let up = new StoryUpdates({ db, coinInfo: infoFrom(db), now: clock.now, log: quiet });
  file(db, up, { mint: "a1", at: T0, symbol: "A" });
  file(db, up, { mint: "a2", at: T0 + 600, symbol: "B" });
  file(db, up, { mint: "f1", at: T0 + 48 * H, symbol: "FOO" }); // two days quiet: a wave of one, in memory
  assert.deepEqual(rowsOf(db, 1).map((r) => r.coins), [3]);
  up = new StoryUpdates({ db, coinInfo: infoFrom(db), now: clock.now, log: quiet }); // a restart
  file(db, up, { mint: "f2", at: T0 + 48 * H + 60, symbol: "FOO" }); // a copy: still one distinct coin
  assert.deepEqual(rowsOf(db, 1).map((r) => r.coins), [4]);
  file(db, up, { mint: "g1", at: T0 + 48 * H + 120, symbol: "GEE" });
  const live = rowsOf(db, 1);
  assert.deepEqual(live.map((r) => [r.at, r.coins, r.lead]), [[T0, 2, "a1"], [T0 + 48 * H, 3, "f1"]], "the wave written as its own update");
  assert.equal(up.snapshot().resumed, 1);
  file(db, up, { mint: "g2", at: T0 + 48 * H + 180, symbol: "GEF" });
  assert.deepEqual(rowsOf(db, 1).map((r) => r.coins), [2, 4], "looked for once: later filings raise the new update");
  assert.equal(up.snapshot().resumed, 1);
  db.rebuildUpdates(1, { force: true });
  assert.deepEqual(rowsOf(db, 1).map((r) => [r.at, r.coins, r.lead]), [[T0, 2, "a1"], [T0 + 48 * H, 4, "f1"]]);
  db.close();
});

test("rebuild keeps an open wave when it rewrote nothing (a live filing got there first); a forced rebuild drops it and it is taken up again from the filings", () => {
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  const up = new StoryUpdates({ db, coinInfo: infoFrom(db), now: clock.now, log: quiet });
  file(db, up, { mint: "a1", at: T0, symbol: "A" });
  file(db, up, { mint: "w1", at: T0 + 8 * H, symbol: "W" }); // a wave of one in memory
  assert.equal(up.rebuild(1), 0, "it has rows: nothing rewritten");
  assert.equal(up.snapshot().open, 1, "the wave stays");
  file(db, up, { mint: "w2", at: T0 + 8 * H + 60, symbol: "V" });
  assert.deepEqual(rowsOf(db, 1).map((r) => [r.at, r.coins]), [[T0, 1], [T0 + 8 * H, 2]]);
  assert.equal(up.snapshot().resumed, 0, "no need to look");
  file(db, up, { mint: "z1", at: T0 + 20 * H, symbol: "Z" });
  assert.equal(up.snapshot().open, 1);
  assert.equal(up.rebuild(1, { force: true }), 2, "forced: rows rewritten (the wave of one folded)");
  assert.equal(up.snapshot().open, 0);
  file(db, up, { mint: "z2", at: T0 + 20 * H + 60, symbol: "Y" });
  assert.deepEqual(rowsOf(db, 1).map((r) => [r.at, r.coins]), [[T0, 1], [T0 + 8 * H, 2], [T0 + 20 * H, 2]], "taken up again from the filings and written");
  db.close();
});

test("narrMerge: a survivor of the same kind without an about takes the merged one's; an about of another kind is not copied", () => {
  const db = new Db(":memory:");
  const add = (title, kind, about) => db.narrAdd({ title, theme: "animals", key: titleKey(title), at: T0, kind, about });
  const a = add("winston the viral reddit cat", "animal", null), b = add("winston reddit pet memorial", "animal", "Winston");
  db.narrMerge(b, a);
  assert.deepEqual([db.narrGet(a).kind, db.narrGet(a).about], ["animal", "Winston"]);
  const c = add("some person story", "person", null), d = add("a pet of that person", "animal", "Rex");
  db.narrMerge(d, c);
  assert.deepEqual([db.narrGet(c).kind, db.narrGet(c).about], ["person", null]);
  const e = add("kept about story", "animal", "Kept"), f = add("other about story", "animal", "Other");
  db.narrMerge(f, e);
  assert.equal(db.narrGet(e).about, "Kept", "a survivor's own about is never replaced");
  db.close();
});

test("scripts/narrative-merge.mjs serverUp: only a refused connection means no server; a timeout or any other failure counts as a server", async () => {
  const refusedErr = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8793"), { code: "ECONNREFUSED" }) });
  const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError", code: 23 });
  const seen = [];
  assert.equal(await serverUp(async (u) => { seen.push(u); throw refusedErr(); }), false);
  assert.equal(seen.length, 2, "both URLs tried");
  assert.equal(await serverUp(async () => { throw timeout(); }), true, "a busy server that does not answer in time is up");
  assert.equal(await serverUp(async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); }), true);
  assert.equal(await serverUp(async () => ({ status: 503 })), true);
  assert.equal(refused(refusedErr()), true);
  assert.equal(refused(Object.assign(new TypeError("fetch failed"), { cause: { errors: [{ code: "ECONNREFUSED" }] } })), true);
});

test("alsoAbout title: the header's title when it names more than the shared subject, else the narrative's title", () => {
  const card = (story, title, about) => ({ story: story == null ? undefined : { title: story }, narrative: { title, about } });
  assert.equal(alsoAboutTitle(card("Trump", "trump tariff deal", "Trump")), "trump tariff deal", "a header named by the subject itself");
  assert.equal(alsoAboutTitle(card(" trump ", "trump crypto reserve", "Trump")), "trump crypto reserve");
  assert.equal(alsoAboutTitle(card("Trump tariff deal", "trump tariff deal", "Trump")), "Trump tariff deal");
  assert.equal(alsoAboutTitle(card(null, "trump tariff deal", "Trump")), "trump tariff deal");
  assert.equal(alsoAboutTitle(card("Trump", "", "Trump")), "Trump", "nothing better: the header's");
  assert.equal(alsoAboutTitle(card(null, "", "Trump")), null);
});
