// Subject joins in the narrative tagger (SUBJECT_JOIN, lib/subject-join.mjs; Fable plan step 4, fixes 1 and 4): a new
// reading whose checked about is an existing distinctive subject goes into that subject's one story (a later event
// becomes an update of it), an answer for a later narrative of the subject goes to the first, one shared word is never a
// shared subject, standing figures keep one story per affair, and a coin filed under nothing joins the story of an
// identical coin a model filed under 6 h ago. Shadow files exactly as off and records; off records nothing. A fake
// client and a fake clock: no network, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, QUORUM_STALE_MS, QUORUM_FILL_MS, userText, titleKey, applyTagRules } from "../lib/narrtags.mjs";
import { NarrRecall } from "../lib/narr-recall.mjs";
import { SubjectJoin } from "../lib/subject-join.mjs";
import { StoryUpdates, updateKey } from "../lib/story-updates.mjs";
import { Q } from "../lib/quorum.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";
import { splitModels } from "./helpers/roles.mjs";
/** A tagger whose first reads name DEFAULT_MODEL and careful reads cfg.model, so the fake client can tell them apart. */
const NT = (o) => splitModels(new NarrTags(o));

const H = 3_600, NO_LINE = { subject: "", happened: "", keys: [] };
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const none = (n) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE });
const existing = (n, id, o = {}) => ({ n, kind: "existing", id, title: "", theme: "other", retitle: "", line: NO_LINE, ...o });
const fresh = (n, title, about, nk = "person") => ({ n, kind: "new", id: 0, title, theme: "other", retitle: "", line: NO_LINE, nk, about });
const CAREFUL = "careful-model";
const roleOf = (req) => (req.model === CAREFUL ? "C" : req.output_config.format.schema.properties.group ? "A" : "B");
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => {
    const role = roleOf(req);
    calls.push({ role, req });
    const body = { coins: sentCoins(req).map((c) => answer(role, c, req) ?? none(c.n)) };
    if (role === "A") body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } } });
  f.calls = calls;
  return f;
}
const coin = (mint, name, description = null, symbol = mint.toUpperCase()) => ({ mint, name, symbol, description, website: null, twitter: null, post: null, parent: null, asks: 0 });
const TRIBUTE = "warren buffett tribute", TRUMPET = "buffett playing trumpet";

/** A store with Buffett's first story (#1, 8 h old), a later one of the same subject (#2) and standing-figure stories. */
function seed(store, nowS = T0) {
  const add = (title, about, at, kind = "person") => store.narrAdd({ title, theme: "other", key: titleKey(title), at, kind, about });
  add(TRIBUTE, "Warren Buffett", nowS - 8 * H);
  add(TRUMPET, "Warren Buffett", nowS - 7 * H);
  add("elon musk rocket launch", "Elon Musk", nowS - 6 * H);
  add("donald trump tariff speech", "Donald Trump", nowS - 6 * H);
  add("white house ballroom", "White House", nowS - 6 * H, "news_event");
  add("trump media dump", "Trump Media", nowS - 6 * H, "product_company");
}
function engine(mode, answer, { store = new MemoryTagStore(), clock = fakeClock(T0 * 1000), creators = new Map(), updates = null } = {}) {
  if (!store.narrCount()) seed(store, Math.floor(clock.now() / 1000));
  const recall = new NarrRecall().load(store.narrAll());
  const sj = mode === "off" ? null : new SubjectJoin({ mode, recall, store, coinInfo: (m) => creators.get(m) ?? null });
  const client = fakeClient(answer);
  const e = new TagEngine({ store, clientFactory: client, perMin: 600, kind: true, recall, subjectJoin: sj, updates, now: clock.now, log: quiet });
  return { e, store, recall, sj, clock, client };
}
const BUFF = (c) => /buffett/i.test(`${c.name} ${c.description ?? ""}`);

test("fix 4, on: a new title about Warren Buffett joins his first story, no second narrative; an answer for his later story goes to the first; recorded applied", async () => {
  const { e, store } = engine("on", (role, c) => (c.name === "Trumpet Buffett" ? fresh(c.n, "buffett trumpet solo", "Warren Buffett") : c.name === "Buffett Two" ? existing(c.n, 2) : null));
  const before = store.narrCount();
  const r = await e.tag([coin("t1", "Trumpet Buffett", "Warren Buffett plays the trumpet"), coin("t2", "Buffett Two", "Warren Buffett again")]);
  assert.equal(r.done.get("t1"), 1); assert.equal(r.done.get("t2"), 1);
  assert.equal(store.narrCount(), before, "no narrative made");
  const rows = store.storyJoinsRecent(0);
  assert.deepEqual(rows.map((x) => [x.mint, x.rule, x.to_id, x.applied]).sort(), [["t1", "subject_new", 1, 1], ["t2", "subject_existing", 1, 1]]);
});

test("fix 4: a later event becomes an update of the subject's one story after a 6 h quiet (NARRATIVE_UPDATES)", async () => {
  const store = new MemoryTagStore(), clock = fakeClock(T0 * 1000);
  const su = new StoryUpdates({ db: store, coinInfo: (m) => ({ fold: m, postId: null }), now: clock.now, log: quiet });
  const { e } = engine("on", (role, c) => (BUFF(c) ? fresh(c.n, "buffett new event", "Warren Buffett") : null), { store, clock, updates: (id, mint, prev, nowS) => su.noteFiling(id, mint, prev, nowS) });
  await e.tag([coin("a1", "Buffett Day", "Warren Buffett tribute day")]);
  const n0 = store.updatesOf(updateKey(1), 10).length;
  clock.t += 7 * H * 1000;
  await e.tag([coin("b1", "Buffett Later", "Warren Buffett news later"), coin("b2", "Buffett Again", "Warren Buffett more news")]);
  assert.equal(store.updatesOf(updateKey(1), 10).length, n0 + 1, "one new update on the one story");
  assert.equal(store.narrCount(), 6);
});

test("one shared word is no shared subject: Jimmy Buffett, Elizabeth Warren, Oracle the company, RIP Michael Caine, RIP Nancy Pelosi and Buffett alone never join Buffett", async () => {
  const answers = new Map([
    ["RipMargaritaville", ["jimmy buffett memorial", "Jimmy Buffett"]],
    ["WARREN", ["senator warren coin", "Elizabeth Warren"]],
    ["Oracle", ["oracle database company", "Oracle"]],
    ["RIP Michael Caine", ["michael caine death", "Michael Caine"]],
    ["RIP NANCY PELOSI", ["nancy pelosi death", "Nancy Pelosi"]],
    ["Buffett", ["buffett alone", "Buffett"]],
  ]);
  const { e, store } = engine("on", (role, c) => { const a = answers.get(c.name); return a ? fresh(c.n, a[0], a[1]) : null; });
  const coins = [coin("j1", "RipMargaritaville", "RIP Jimmy Buffett, margaritaville forever"), coin("w1", "WARREN", "Senator Elizabeth Warren"), coin("o1", "Oracle", "Oracle the database company"), coin("c1", "RIP Michael Caine", "RIP Michael Caine"), coin("p1", "RIP NANCY PELOSI", "RIP Nancy Pelosi"), coin("b1", "Buffett", "Buffett")];
  const r = await e.tag(coins);
  for (const c of coins) { assert.notEqual(r.done.get(c.mint), 1, c.name); assert.notEqual(r.done.get(c.mint), 2, c.name); assert.ok(r.done.get(c.mint) > 6, `${c.name}: a new narrative`); }
  assert.equal(store.storyJoinsRecent(0).length, 0);
});

test("standing figures keep one story per affair: a new title about Elon Musk, Donald Trump or the White House makes a new narrative", async () => {
  const answers = new Map([["Elon Mars", ["elon mars rally", "Elon Musk"]], ["Trump Golf", ["trump golf trip", "Donald Trump"]], ["Ballroom Two", ["white house ballroom fire", "White House"]]]);
  const { e } = engine("on", (role, c) => { const a = answers.get(c.name); return a ? fresh(c.n, a[0], a[1], "person") : null; });
  const r = await e.tag([coin("e1", "Elon Mars", "Elon Musk mars rally"), coin("d1", "Trump Golf", "Donald Trump golf trip"), coin("h1", "Ballroom Two", "White House ballroom fire")]);
  for (const m of ["e1", "d1", "h1"]) assert.ok(r.done.get(m) > 6, m);
});

test("shadow files exactly as off and writes would-join rows (applied 0); off writes nothing", async () => {
  const answer = (role, c) => (c.name === "Trumpet Buffett" ? fresh(c.n, "buffett trumpet solo", "Warren Buffett") : c.name === "Buffett Two" ? existing(c.n, 2) : null);
  const coins = [coin("t1", "Trumpet Buffett", "Warren Buffett plays the trumpet"), coin("t2", "Buffett Two", "Warren Buffett again")];
  const off = engine("off", answer), sh = engine("shadow", answer);
  const ro = await off.e.tag(coins), rs = await sh.e.tag(coins);
  assert.deepEqual([...rs.done], [...ro.done]);
  assert.deepEqual(sh.store.narrAll(), off.store.narrAll());
  assert.equal(off.store.storyJoinsRecent(0).length, 0);
  assert.deepEqual(sh.store.storyJoinsRecent(0).map((x) => [x.mint, x.rule, x.to_id, x.applied]).sort(), [["t1", "subject_new", 1, 0], ["t2", "subject_existing", 1, 0]]);
  assert.equal(sh.e.sj.snapshot().subject.new, 1);
});

test("fix 1: same full name and ticker as a coin a model filed 10 min ago joins its story; a one-word name, 6 h 01, a conflict, an umbrella story and a code-joined-only precedent do not", async () => {
  const creators = new Map();
  // the fake model sees no mint: what it answers is set per phase (`ids`: name -> narrative; empty: "none")
  let ids = new Map([["Warren Currency", 1], ["Plato", 1], ["DONALD DUMP NOW", 6]]);
  const answer = (role, c) => (ids.has(c.name) ? existing(c.n, ids.get(c.name)) : null);
  const { e, store, clock, recall } = engine("on", answer, { creators });
  const nowS = Math.floor(clock.now() / 1000), club = store.narrAdd({ title: "currency club", theme: "other", key: "currency club", at: nowS });
  recall.put({ id: club, title: "currency club", created: nowS, seen: nowS });
  let k = 0;
  const mk = (mint, name, sym) => { creators.set(mint, { creator: `w${k}`, createdAt: Math.floor(clock.now() / 1000) + 100 * k++ }); return coin(mint, name, `${name} by the oracle, a Warren Buffett tribute`, sym); };
  // the precedents: filed by a model (existing #1 / #2 / #6)
  await e.tag([mk("first", "Warren Currency", "WC"), mk("first-b", "Warren Currency", "WC"), mk("first-p", "Plato", "PLATO"), mk("first-p2", "Plato", "PLATO"), mk("first-dump", "DONALD DUMP NOW", "DUMP"), mk("first-dump2", "DONALD DUMP NOW", "DUMP")]);
  clock.t += 10 * 60 * 1000;
  ids = new Map();
  const r = await e.tag([mk("copy", "Warren Currency", "WC"), mk("copy-p", "Plato", "PLATO"), mk("copy-dump", "DONALD DUMP NOW", "DUMP")]);
  assert.equal(r.done.get("copy"), 1, "joined by its name and ticker");
  assert.equal(r.done.get("copy-p"), null, "one word: no code join");
  assert.equal(r.done.get("copy-dump"), null, "an umbrella story: no code join");
  assert.deepEqual(store.storyJoinsRecent(0).filter((x) => x.rule === "name").map((x) => [x.mint, x.to_id, x.applied]), [["copy", 1, 1]]);
  // the precedent coin is kept as such, never as a title
  const nj = store.storyJoinsRecent(0).find((x) => x.rule === "name");
  assert.ok(["first", "first-b"].includes(nj.precedent), nj.precedent); assert.equal(nj.title, null);
  // a conflict: another identical coin a model filed elsewhere
  ids = new Map([["Warren Currency", club]]);
  clock.t += 1_000;
  assert.equal((await e.tag([mk("first-x", "Warren Currency", "WC")])).done.get("first-x"), club);
  ids = new Map();
  clock.t += 60_000;
  assert.equal((await e.tag([mk("copy2", "Warren Currency", "WC")])).done.get("copy2"), null, "conflict");
  // 6 h 01 after the last model filings, the code-joined copy alone is no evidence
  clock.t += 6 * H * 1000 + 60_000;
  assert.equal((await e.tag([mk("copy3", "Warren Currency", "WC")])).done.get("copy3"), null);
  assert.ok(e.sj.snapshot().refused.conflict >= 1 && e.sj.snapshot().refused.weak_name >= 1 && e.sj.snapshot().refused.umbrella >= 1);
});

test("fix 1, the 6 h edge: 5 h 59 after the model filing joins, 6 h 01 does not", async () => {
  for (const [after, want] of [[5 * H + 59 * 60, 1], [6 * H + 60, null]]) {
    let phase = 1;
    const { e, clock } = engine("on", (role, c) => (phase === 1 ? existing(c.n, 1) : null));
    await e.tag([coin("first", "Warren Currency", "a Warren Buffett tribute", "WC"), coin("first-b", "Warren Currency", "a Warren Buffett tribute", "WC")]);
    phase = 2;
    clock.t += after * 1000;
    assert.equal((await e.tag([coin("copy", "Warren Currency", "a Warren Buffett tribute", "WC")])).done.get("copy"), want, String(after));
  }
});

// ---------------------------------------------------------------- the quorum (NarrTags, #agree)
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, name, description) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, creator: `c-${mint}`, tracked: true }); m.mints.set(mint, { name, symbol: mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description, twitter: null, website: null }); return mint; };
  return m;
}
const BATCH_ON = { on: true, size: 16, carefulBuyers: 25, carefulAfterS: 1800 };
function scene(mode, answer) {
  const model = fakeModel(), db = new Db(":memory:"), clock = fakeClock(T0 * 1000), client = fakeClient(answer);
  applyTagRules(db, quiet);
  seed(db);
  model.add("q1", "Trumpet Buffett", "Warren Buffett plays the trumpet");
  const cfg = { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, quorum: { on: true }, kind: true, live: true, continue: true, subjectJoin: mode };
  const t = NT({ model, db, cfg, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
  const run = async () => { t.offer("q1", 30, { hot: true, group: null }); clock.t += 1_000; await t.pump(); clock.t += QUORUM_STALE_MS; await t.pump(); for (let i = 0; i < 12; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); } };
  return { t, db, run };
}

test("quorum, on: a first read inventing a new title about Warren Buffett and a second read naming his later story agree on his one story; recorded at the agreement", async () => {
  const { t, db, run } = scene("on", (role, c) => (role === "A" ? fresh(c.n, "buffett trumpet solo", "Warren Buffett") : role === "B" ? existing(c.n, 2) : null));
  await run();
  assert.deepEqual([db.tagGet("q1").narrativeId, db.tagGet("q1").qs], [1, Q.AGREED]);
  assert.deepEqual(db.storyJoinsRecent(0).map((x) => [x.mint, x.rule, x.to_id, x.applied]), [["q1", "subject_new", 1, 1]]);
  assert.equal(t.snapshot().subjectJoin.mode, "on");
  t.stop();
});

test("quorum, shadow: filed as off (here: the reads disagree, the careful read makes its narrative), the would-join recorded", async () => {
  const answer = (role, c) => (role === "A" || role === "C" ? fresh(c.n, "buffett trumpet solo", "Warren Buffett") : role === "B" ? existing(c.n, 2) : null);
  const off = scene("off", answer), sh = scene("shadow", answer);
  await off.run(); await sh.run();
  assert.equal(sh.db.tagGet("q1").narrativeId, off.db.tagGet("q1").narrativeId);
  assert.notEqual(sh.db.tagGet("q1").narrativeId, 1);
  assert.equal(off.db.storyJoinsRecent(0).length, 0);
  assert.ok(sh.db.storyJoinsRecent(0).some((x) => x.mint === "q1" && x.rule === "subject_new" && x.to_id === 1 && x.applied === 0));
  assert.equal(off.t.snapshot().subjectJoin, undefined);
  off.t.stop(); sh.t.stop();
});

test("quorum, on: the reads disagree (the second invents another title); the careful read's about joins the one story", async () => {
  const { db, run } = scene("on", (role, c) => (role === "A" ? fresh(c.n, "buffett trumpet solo", "Warren Buffett") : role === "B" ? fresh(c.n, "jazz investor", "") : fresh(c.n, "buffett jazz night", "Warren Buffett")));
  await run();
  assert.equal(db.tagGet("q1").narrativeId, 1);
  assert.equal(db.tagGet("q1").qs, Q.CAREFUL);
});

test("quorum, on: both reads give the same new title (only the first carries the about): they agree on the subject's one story, no careful read (review of step 4)", async () => {
  const answer = (role, c) => (role === "A" ? fresh(c.n, "buffett trumpet solo", "Warren Buffett") : role === "B" ? fresh(c.n, "buffett trumpet solo", "") : null);
  const { t, db, run } = scene("on", answer);
  await run();
  assert.deepEqual([db.tagGet("q1").narrativeId, db.tagGet("q1").qs], [1, Q.AGREED]);
  assert.equal(db.narrByKey(titleKey("buffett trumpet solo")), null, "no second narrative");
  t.stop();
  const sh = scene("shadow", answer);
  await sh.run();
  assert.equal(sh.db.tagGet("q1").qs, Q.AGREED, "shadow agrees as off");
  assert.notEqual(sh.db.tagGet("q1").narrativeId, 1);
  sh.t.stop();
});

test("fix 1 never overrides a model answer: a coin whose answer the continuation guard refuses gets no name join (review of step 4)", async () => {
  let phase = 1;
  // phase 2: the model answers a new title that merges into the OLD Elon Musk story (6 h 10 quiet, no anchor in the coin): refused
  const { e, clock, store } = engine("on", (role, c) => (phase === 1 ? existing(c.n, 1) : phase === 2 ? fresh(c.n, "elon musk rocket launch", "Elon Musk") : null));
  await e.tag([coin("first", "Warren Currency", "a Warren Buffett tribute", "WC"), coin("first-b", "Warren Currency", "a Warren Buffett tribute", "WC")]);
  phase = 2;
  clock.t += 10 * 60 * 1000;
  assert.equal((await e.tag([coin("copy", "Warren Currency", "a Warren Buffett tribute", "WC")])).done.get("copy"), null, "the refused answer stands as none");
  assert.equal(store.storyJoinsRecent(0).filter((x) => x.rule === "name").length, 0);
  phase = 3; clock.t += 60_000;
  assert.equal((await e.tag([coin("copy2", "Warren Currency", "a Warren Buffett tribute", "WC")])).done.get("copy2"), 1, "a none answer joins");
});

test("story_joins.precedent: a name join's precedent coin; rows from before, which held it in title, move once at open", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "sj-")), file = join(dir, "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE story_joins (mint TEXT NOT NULL, rule TEXT NOT NULL, at INTEGER NOT NULL, to_id INTEGER, from_id INTEGER, title TEXT, about TEXT, units INTEGER, applied INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (mint, rule)) WITHOUT ROWID");
  old.exec("INSERT INTO story_joins VALUES ('c1', 'name', 100, 7, NULL, 'PrecedentMint111', NULL, 1, 0), ('c2', 'subject_new', 100, 8, NULL, 'warren buffett tribute', 'Warren Buffett', NULL, 0)");
  old.close();
  let db = new Db(file);
  const by = (d) => new Map(d.storyJoinsRecent(0).map((r) => [r.mint, r]));
  let m = by(db);
  assert.equal(m.get("c1").precedent, "PrecedentMint111"); assert.equal(m.get("c1").title, null);
  assert.equal(m.get("c2").title, "warren buffett tribute"); assert.equal(m.get("c2").precedent, null);
  db.storyJoinPut({ mint: "c3", rule: "name", at: 200, to_id: 7, units: 2, applied: 1, precedent: "PrecedentMint222" });
  db.close();
  // a second open moves nothing again
  db = new Db(file);
  m = by(db);
  assert.equal(m.get("c3").precedent, "PrecedentMint222"); assert.equal(m.get("c3").title, null); assert.equal(m.get("c1").precedent, "PrecedentMint111");
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
