// The quorum of the narrative tagger (lib/narrtags.mjs NARRATIVE_QUORUM, lib/quorum.mjs, docs/BURST-BATCH-SPEC.md
// "Quorum"): every batched first read (A) is followed by a second cheap read (B: the batch model, the plain first-read
// instructions, card-mates in different requests); the same answer files the coin (confirmed), another leaves it unsure
// (linked to nothing) and sends it to the careful read, which decides it; with the careful share spent it stays unsure
// and is counted. Off: exactly the reads without it. The probe (scripts/quorum-probe.mjs) and the tagger share one
// sameness rule. A fake client and a fake clock: no network, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NarrTags, DEFAULT_MODEL, SYSTEM_TEXT, QUORUM_FILL_MS, QUORUM_STALE_MS, CAREFUL_WAIT_MS, userText, titleKey, shareDayKey } from "../lib/narrtags.mjs";
import * as quorum from "../lib/quorum.mjs";
import * as probe from "../scripts/quorum-probe.mjs";
import { groupStories } from "../lib/stories.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const { Q, sameOutcome, normOutcome, dealB, pickB, rng } = quorum;
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const NO_LINE = { subject: "", happened: "", keys: [] };
const CAREFUL = "careful-model";
const isA = (req) => !!req.output_config.format.schema.properties.group;
const roleOf = (req) => (req.model === CAREFUL ? "C" : isA(req) ? "A" : "B");
const none = (n) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE });
const fresh = (n, title) => ({ n, kind: "new", id: 0, title, theme: "other", retitle: "", line: NO_LINE });
const existing = (n, id) => ({ n, kind: "existing", id, title: "", theme: "other", retitle: "", line: NO_LINE });
/** A client that answers each coin by `answer(role, coin)` (role A, B or C), records every request with its role. */
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => {
    const role = roleOf(req);
    calls.push({ role, req });
    if (f.bad?.(role)) return { stop_reason: "end_turn", content: [{ type: "text", text: "not json at all" }], usage: { input_tokens: 1000, output_tokens: 20 } };
    const body = { coins: sentCoins(req).map((c) => answer(role, c) ?? none(c.n)).filter((e) => e !== false) }; // false: no entry for that coin
    if (role === "A") body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } } });
  f.calls = calls;
  f.of = (role) => calls.filter((c) => c.role === role).map((c) => c.req);
  return f;
}
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, o = {}) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: o.createdAt ?? null, tracked: true }); m.mints.set(mint, { name: o.name ?? `${mint} coin`, symbol: o.symbol ?? mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description: o.description ?? "says what it is about", twitter: null, website: null }); return mint; };
  return m;
}
const BATCH_ON = { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 };
const CARD = ["z1", "z2", "z3", "z4"];
/** Four Zorblax coins on one burst card, two coins of no card; narrative 1 "ai bubble popping" exists. */
function scene({ quorumCfg = { on: true }, answer, dailyUsd = 1 } = {}) {
  const model = fakeModel();
  for (const m of CARD) model.add(m, { name: `Zorblax ${m}`, symbol: m.toUpperCase(), description: "the zorblax saga continues" });
  model.add("x1", { name: "Pin", symbol: "PIN", description: "the ai bubble is about to pop" });
  model.add("x2", { name: "Hat Dog", symbol: "HD", description: "a dog wearing a party hat" });
  const db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
  const client = fakeClient(answer);
  const t = new NarrTags({ model, db, cfg: { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd, minBuyers: 10, keyFile: null, batch: BATCH_ON, ...(quorumCfg ? { quorum: quorumCfg } : null) }, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
  // after the tagger is made (it clears answers made under older rules from an unversioned database)
  db.narrAdd({ title: "ai bubble popping", theme: "ai", key: titleKey("ai bubble popping"), at: T0 - 100 });
  const offerAll = () => {
    t.cards([{ key: "b:zorblax", mints: CARD, lead: "z1", burst: { stem: "zorblax", named: 4, deployers: 4, spanS: 300 }, title: null, buyers: 3 }]);
    for (const m of [...CARD, "x1", "x2"]) t.offer(m, 30, { hot: true, group: CARD.includes(m) ? "b:zorblax" : null });
  };
  const drain = async (n = 12, step = 1_000) => { for (let i = 0; i < n; i++) { clock.t += step; await t.pump(); } };
  // the six coins' second reads: too few to fill a request, so the first goes once the oldest waited QUORUM_STALE_MS
  // (z1, x1, x2: one coin of the card), then one thin request every QUORUM_FILL_MS for each other card coin
  const bRounds = async (n = 4) => { clock.t += QUORUM_STALE_MS; await t.pump(); await drain(n, QUORUM_FILL_MS); };
  return { t, db, clock, client, model, offerAll, drain, bRounds };
}
/** A and B give the same answers: the Zorblax coins a new story (B with other letters and a plural), x1 narrative 1, x2 none. */
const agreeing = (role, c) => {
  if (/zorblax/i.test(c.name)) return fresh(c.n, role === "B" ? "The Zorblax Sagas" : "zorblax saga");
  if (c.name === "Pin") return existing(c.n, 1);
  return role === "C" ? existing(c.n, 1) : none(c.n);
};

test("shared sameness: the probe and the tagger use lib/quorum.mjs's one rule and one B make-up", () => {
  assert.equal(probe.sameOutcome, sameOutcome);
  assert.equal(probe.dealB, dealB);
  assert.equal(probe.rng, rng);
  assert.ok(sameOutcome({ kind: "none" }, { kind: "none" }) && sameOutcome({ kind: "existing", id: 3 }, { kind: "existing", id: 3 }));
  assert.ok(sameOutcome({ kind: "new", key: titleKey("The Zorblax Sagas") }, { kind: "new", key: titleKey("zorblax saga") }));
  assert.ok(!sameOutcome({ kind: "existing", id: 3 }, { kind: "none" }) && !sameOutcome(null, null));
  // a title a narrative was made with in between is that narrative
  const byKey = (k) => (k === "zorblax saga" ? { id: 9 } : null);
  assert.deepEqual(normOutcome({ kind: "new", key: "zorblax saga", title: "zorblax saga" }, byKey), { kind: "existing", id: 9 });
  assert.deepEqual(normOutcome({ kind: "new", key: "other" }, byKey), { kind: "new", key: "other" });
  assert.ok(sameOutcome(normOutcome({ kind: "new", key: "zorblax saga" }, byKey), { kind: "existing", id: 9 }));
});

test("agree: A's answers wait (no narrative made, nothing linked) until B gives the same; then the tags stand, confirmed; B is the plain prompt with card-mates apart", async () => {
  const { t, db, clock, client, offerAll, bRounds } = scene({ answer: agreeing });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  assert.equal(client.of("A").length, 1, "one batched first read");
  assert.equal(client.of("B").length, 0, "B waits to fill");
  // pending: stored with the first read's answer, filed under nothing, no narrative made, the coin counts as read
  assert.equal(db.narrCount(), 1);
  for (const m of [...CARD, "x1", "x2"]) { assert.equal(t.tagOf(m), null, m); assert.equal(db.tagGet(m).qs, Q.PENDING); assert.ok(t.answered(m)); }
  assert.deepEqual(db.tagGet("z1").pend, { kind: "new", key: "zorblax saga", title: "zorblax saga", theme: "other" });
  assert.deepEqual(db.tagGet("x1").pend, { kind: "existing", id: 1 });
  assert.deepEqual(t.snapshot().quorum.pendingNow, 6);
  // offered again meanwhile: not read again as a first read
  offerAll();
  clock.t += QUORUM_FILL_MS;
  await t.pump();
  assert.equal(client.of("B").length, 0, "3 coins can go together (one of the card): too thin before QUORUM_STALE_MS");
  await bRounds();
  assert.equal(client.of("A").length, 1);
  const B = client.of("B");
  // B: the batch model, SYSTEM_TEXT exactly (no group blocks), every coin once, never two Zorblax coins together
  assert.ok(B.length >= 4, `${B.length} B requests: the card of 4 spread`);
  for (const q of B) {
    assert.equal(q.model, DEFAULT_MODEL);
    assert.equal(q.system[0].text, SYSTEM_TEXT);
    assert.ok(!userText(q.messages[0]).includes("<group>") && !userText(q.messages[0]).includes("<page_stories>"));
    assert.ok(sentCoins(q).filter((c) => /zorblax/i.test(c.name)).length <= 1, "card-mates in different requests");
    assert.ok(userText(q.messages[0]).includes("1 | ai | ai bubble popping"), "offered the same narrative as A");
  }
  assert.deepEqual(B.flatMap(sentCoins).map((c) => c.symbol).sort(), ["HD", "PIN", "Z1", "Z2", "Z3", "Z4"]);
  // agreed: one narrative made for the four (A's title; B's other letters agree by titleKey), x1 under 1, x2 none
  assert.equal(db.narrCount(), 2);
  const zid = t.tagOf("z1").id;
  assert.deepEqual(CARD.map((m) => t.tagOf(m)?.title), Array(4).fill("zorblax saga"));
  assert.ok(CARD.every((m) => t.tagOf(m).id === zid && db.tagGet(m).qs === Q.AGREED && !db.tagGet(m).pend));
  assert.deepEqual([t.tagOf("x1")?.id, t.tagOf("x2"), db.tagGet("x2").qs], [1, null, Q.AGREED]);
  assert.equal(t.newCoins1h(zid), 0, "no creation times in this scene");
  const h = t.snapshot().quorum;
  assert.deepEqual([h.on, h.bReads, h.agree, h.disagree, h.agreeRate, h.escalated, h.unsureNow, h.pendingNow, h.capStopped], [true, 6, 6, 0, 1, 0, 0, 0, 0]);
  assert.ok(h.usdB > 0 && h.bRequests === B.length);
  assert.equal(client.of("C").length, 0, "no careful read for agreeing coins");
  assert.equal(t.snapshot().tagged, 5);
  t.stop();
});

test("disagree: the coin is unsure (linked to nothing) and goes to the careful read first (after leads), once; the careful answer decides it", async () => {
  // A: x1 under narrative 1; B: none. x2 agrees on none.
  const answer = (role, c) => (c.name === "Pin" ? (role === "B" ? none(c.n) : existing(c.n, 1)) : agreeing(role, c));
  const { t, db, clock, client, offerAll, drain, bRounds } = scene({ answer });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  await bRounds();
  assert.equal(db.tagGet("x1").qs, Q.UNSURE);
  assert.deepEqual(db.tagGet("x1").pend, { kind: "existing", id: 1 });
  assert.equal(t.tagOf("x1"), null, "unsure: no tag, so no narrative link");
  assert.ok(t.answered("x1"), "read: never placed by name, never read again as a first read");
  let h = t.snapshot().quorum;
  assert.deepEqual([h.agree, h.disagree, h.escalated, h.unsureNow, h.capStopped], [5, 1, 1, 1, 0]);
  assert.equal(t.snapshot().careful.waiting, 1);
  // a busy trigger on the same coin does not put it in line twice; a pending coin is not read carefully yet
  assert.equal(t.careful("x1", { buyers: 99 }), false);
  // an agreed quick-read coin with more buyers waits behind the quorum coin
  assert.equal(t.careful("x2", { buyers: 500 }), true);
  clock.t += CAREFUL_WAIT_MS;
  await drain(3);
  const C = client.of("C");
  assert.equal(C.length, 1);
  assert.deepEqual(sentCoins(C[0]).map((c) => c.symbol), ["PIN", "HD"], "the quorum coin before a busy one");
  // decided by the careful read: filed, the quorum closed
  assert.equal(t.tagOf("x1")?.id, 1);
  assert.deepEqual([db.tagGet("x1").qs, db.tagGet("x1").pend, db.tagGet("x1").quick], [Q.CAREFUL, null, undefined], "decided, no pending answer, no longer a quick read");
  h = t.snapshot().quorum;
  assert.deepEqual([h.resolvedByCareful, h.carefulSidedA, h.unsureNow, h.escalated], [1, 1, 0, 1]);
  // x2 (agreed none) was re-read carefully as before: the careful read may tag a quick none (counted as changed)
  assert.equal(t.snapshot().careful.changedOnCareful, 1);
  // offered again: no second careful read
  offerAll();
  clock.t += CAREFUL_WAIT_MS;
  await drain(3);
  assert.equal(client.of("C").length, 1);
  t.stop();
});

test("a pending coin is not read carefully by a lead or busy trigger; a second read with no usable answer counts as a disagreement after its tries", async () => {
  // B never answers z1 (no entry for it in a usable reply)
  const { t, db, clock, offerAll, bRounds } = scene({ answer: (role, c) => (role === "B" && c.symbol === "Z1" ? false : agreeing(role, c)) });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  assert.equal(t.careful("z1", { lead: true }), false, "pending: waits for its second read");
  // first B: no entry for z1, so it goes again (after its card-mates); the second miss makes it unsure
  await bRounds(5);
  const h = t.snapshot().quorum;
  assert.equal(db.tagGet("z1").qs, Q.UNSURE);
  assert.deepEqual([h.bMissed, h.disagree, h.escalated], [1, 1, 1]);
  t.stop();
});

test("careful share spent: a disagreeing coin stays unsure and unlinked, counted once, and is not read carefully", async () => {
  const answer = (role, c) => (c.name === "Pin" ? (role === "B" ? none(c.n) : existing(c.n, 1)) : agreeing(role, c));
  const { t, db, clock, client, offerAll, drain, bRounds } = scene({ answer });
  // the careful reads' share of the day ($0.50 of $1) is spent already
  db.spendAdd(shareDayKey(new Date(T0 * 1000).toISOString().slice(0, 10)), { usd: 0.5, requests: 3 });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  await bRounds();
  assert.deepEqual([db.tagGet("x1").qs, t.tagOf("x1")], [Q.UNSURE, null]);
  let h = t.snapshot().quorum;
  assert.deepEqual([h.disagree, h.escalated, h.capStopped, h.unsureNow], [1, 0, 1, 1]);
  assert.equal(t.snapshot().careful.waiting, 0);
  // seen again on the page: still stopped, not counted twice; no careful request
  offerAll();
  clock.t += CAREFUL_WAIT_MS;
  await drain(3);
  h = t.snapshot().quorum;
  assert.deepEqual([h.capStopped, h.unsureNow, client.of("C").length], [1, 1, 0]);
  // the agreeing coins were filed meanwhile all the same
  assert.equal(t.tagOf("z1")?.title, "zorblax saga");
  t.stop();
});

test("a restart keeps the quorum open: pending coins go back in line when offered again and are confirmed; health counts read from sqlite", async () => {
  const { t, db, clock, model, offerAll } = scene({ answer: agreeing });
  offerAll();
  clock.t += 1_000;
  await t.pump();
  t.stop();
  // the server restarts before the second reads: a new tagger over the same database
  const client = fakeClient(agreeing);
  const t2 = new NarrTags({ model, db, cfg: { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, quorum: { on: true } }, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
  assert.equal(t2.snapshot().quorum.pendingNow, 6, "read from sqlite at start");
  for (const m of [...CARD, "x1", "x2"]) t2.offer(m, 30, { hot: true, group: CARD.includes(m) ? "b:zorblax" : null });
  for (let i = 0; i < 4; i++) { clock.t += 1_000; await t2.pump(); }
  assert.equal(client.of("A").length, 0, "not read again as a first read");
  clock.t += QUORUM_STALE_MS;
  await t2.pump();
  for (let i = 0; i < 4; i++) { clock.t += QUORUM_FILL_MS; await t2.pump(); }
  assert.ok(client.of("B").length >= 2);
  assert.equal(t2.tagOf("z3")?.title, "zorblax saga");
  assert.deepEqual([t2.snapshot().quorum.agree, t2.snapshot().quorum.pendingNow], [6, 0]);
  t2.stop();
});

test("unsure tags link nothing in groupStories: no narrative card, no row narrative, no by-name guest; other links still apply", () => {
  const NOW_MS = 1_770_000_000_000;
  const row = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint, image: `img-${mint}`, createdAt: 1000, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10,
    tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o });
  const AI = { id: 7, title: "ai bubble popping", theme: "ai" };
  const rows = [row("a"), row("b"), row("c")];
  const sure = groupStories({ rows, nowMs: NOW_MS, tagOf: (r) => AI });
  assert.equal(sure.cards.length, 1);
  assert.equal(sure.cards[0].key, "n:7");
  const unsure = groupStories({ rows, nowMs: NOW_MS, tagOf: (r) => ({ ...AI, unsure: true }) });
  assert.equal(unsure.cards.length, 0);
  assert.ok(unsure.loose.every((r) => !("narrative" in r)));
  // two confirmed, one unsure: the unsure one is not on the card
  const mixed = groupStories({ rows, nowMs: NOW_MS, tagOf: (r) => (r.mint === "c" ? { ...AI, unsure: true } : AI) });
  assert.deepEqual(mixed.cards[0].coins.map((r) => r.mint), ["a", "b"]);
  // a by-name guest: a coin of no tag whose name the title names joins as a guest; an unsure one does not
  const named = [row("a"), row("b"), row("pop", { name: "Bubble Popping", symbol: "BUBBLE" })];
  const guest = groupStories({ rows: named, nowMs: NOW_MS, tagOf: (r) => (r.mint === "pop" ? null : AI) });
  assert.ok(guest.cards[0].coins.some((r) => r.mint === "pop"), "unread: placed by name");
  const noGuest = groupStories({ rows: named, nowMs: NOW_MS, tagOf: (r) => (r.mint === "pop" ? { ...AI, unsure: true } : AI) });
  assert.ok(!noGuest.cards[0].coins.some((r) => r.mint === "pop"), "unsure: counts as read, not placed by name");
  // a shared post still links unsure coins
  const posts = { "1990000000000000001": { handle: "who", text: "the post" } };
  const byPost = groupStories({ rows, nowMs: NOW_MS, postIdOf: () => "1990000000000000001", postOf: (id) => posts[id] ?? null, tagOf: (r) => ({ ...AI, unsure: true }) });
  assert.deepEqual([byPost.cards.length, byPost.cards[0].kind, byPost.cards[0].coins.length], [1, "post", 3]);
});

test("off: NARRATIVE_QUORUM off (or absent) makes exactly today's requests and stores, with no quorum health", async () => {
  const run = async (quorumCfg) => {
    const { t, db, clock, client, offerAll, bRounds } = scene({ quorumCfg, answer: agreeing });
    offerAll();
    clock.t += 1_000;
    await t.pump();
    await bRounds();
    const h = t.snapshot();
    const tags = [...CARD, "x1", "x2"].map((m) => db.tagGet(m));
    t.stop();
    return { reqs: client.calls.map((c) => c.req), tags, h, narr: db.narrCount(), tagOf: t.tagOf("z1")?.title ?? null };
  };
  const a = await run(null), b = await run({ on: false });
  assert.deepEqual(b.reqs, a.reqs);
  assert.deepEqual(b.tags, a.tags);
  assert.equal(a.reqs.length, 1, "one first read, no second");
  assert.ok(a.tags.every((r) => !("qs" in r) && !("pend" in r)));
  assert.deepEqual([a.narr, a.tagOf], [2, "zorblax saga"], "filed at the first read");
  assert.ok(!("quorum" in a.h) && !("quorum" in b.h));
  assert.ok(!("quorum" in a.h.pendingBy));
});

test("B make-up: dealB never puts two coins of one card in one request and splits a lone request (the probe's deal)", () => {
  const mk = (i, key = null) => ({ mint: `M${i}`, key });
  const round = [...[0, 1, 2, 3, 4].map((i) => mk(i, "b:zorb")), ...Array.from({ length: 15 }, (_, i) => mk(10 + i))];
  const d = dealB(round, (c) => c.key, rng(2));
  assert.equal(d.length, 5);
  assert.ok(d.every((q) => q.coins.filter((c) => c.key).length === 1 && q.coins.length <= quorum.QUICK_SIZE));
  assert.deepEqual(d.flatMap((q) => q.coins.map((c) => c.mint)).sort(), round.map((c) => c.mint).sort());
  const small = dealB([mk(1), mk(2), mk(3)], (c) => c.key, rng(1));
  assert.ok(small.length >= 2 && small.every((q) => q.coins.length < 3));
});

/** `cards` cards of `per` coins each (card i: coins c<i>_<j>), all on the page; every read says none, so all agree. */
function cardScene(cards, per) {
  const model = fakeModel(), db = new Db(":memory:"), clock = fakeClock(T0 * 1000), client = fakeClient((role, c) => none(c.n));
  const list = Array.from({ length: cards }, (_, i) => ({ key: `n:${i}`, mints: Array.from({ length: per }, (_, j) => model.add(`c${i}_${j}`, { name: `Coin ${i} ${j}` })) }));
  const t = new NarrTags({ model, db, cfg: { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, quorum: { on: true } }, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
  t.cards(list.map((c) => ({ key: c.key, mints: c.mints, lead: null, burst: null, title: null, buyers: 1 })));
  for (const c of list) for (const m of c.mints) t.offer(m, 30, { hot: true, group: c.key });
  const cardsIn = (req) => sentCoins(req).map((c) => c.symbol.replace(/^C(\d+)_\d+$/, "$1"));
  return { t, db, clock, client, cardsIn };
}

test("B fill: coins of a few big cards wait for other cards' coins; thin requests only past QUORUM_STALE_MS, one every QUORUM_FILL_MS", async () => {
  // two cards of 16: two first-read requests; the old deal sent 16 requests of 2 coins at once (32 waiting)
  const { t, clock, client, cardsIn } = cardScene(2, 16);
  for (let i = 0; i < 2; i++) { clock.t += 1_000; await t.pump(); }
  assert.equal(client.of("A").length, 2);
  assert.equal(t.snapshot().quorum.waiting, 32);
  clock.t += QUORUM_FILL_MS;
  await t.pump();
  assert.equal(client.of("B").length, 0, "2 coins a request (one of each card): too thin to go at QUORUM_FILL_MS");
  clock.t = T0 * 1000 + 1_000 + QUORUM_STALE_MS; // the first card's coins waited QUORUM_STALE_MS
  await t.pump();
  assert.equal(client.of("B").length, 1, "one thin request once the oldest waited QUORUM_STALE_MS");
  clock.t += QUORUM_FILL_MS - 1_000;
  await t.pump();
  assert.equal(client.of("B").length, 1, "the next thin one waits QUORUM_FILL_MS");
  clock.t += 1_000;
  await t.pump();
  assert.equal(client.of("B").length, 2);
  for (const q of client.of("B")) { const k = cardsIn(q); assert.equal(new Set(k).size, k.length, "never two of a card"); assert.equal(k.length, 2); }
  const h = t.snapshot().quorum;
  assert.deepEqual([h.bThin, h.bRequests, h.agree, h.waiting], [2, 2, 4, 28]);
  t.stop();
});

test("B fill: with many cards waiting, requests go full (one coin of each card) at QUORUM_FILL_MS, never repeating a first read's make-up", async () => {
  // 12 cards of 2: first reads 16 + 8 coins; second reads 12 + 12, each one coin of every card
  const { t, clock, client, cardsIn } = cardScene(12, 2);
  for (let i = 0; i < 2; i++) { clock.t += 1_000; await t.pump(); }
  const A = client.of("A");
  assert.deepEqual(A.map((q) => sentCoins(q).length), [16, 8]);
  clock.t += QUORUM_FILL_MS;
  await t.pump();
  clock.t += 1_000;
  await t.pump();
  const B = client.of("B");
  assert.equal(B.length, 2);
  for (const q of B) { const k = cardsIn(q); assert.equal(k.length, 12); assert.equal(new Set(k).size, 12); }
  // of the first read's 16 coins, at most half a request in one second read
  const first = new Set(sentCoins(A[0]).map((c) => c.symbol));
  for (const q of B) assert.ok(sentCoins(q).filter((c) => first.has(c.symbol)).length <= 8);
  const h = t.snapshot().quorum;
  assert.deepEqual([h.bThin, h.bRequests, h.bCoinsPerRequest, h.agree, h.pendingNow], [0, 2, 12, 24, 0]);
  t.stop();
});

test("pickB: one coin of a card, at most half a request and never all of one first-read request; oldest first", () => {
  const e = (mint, group = null, aReq = null) => ({ mint, group, aReq });
  const a1 = { n: 1, size: 3 }, a2 = { n: 2, size: 20 };
  const w = [e("p", "g1", a1), e("q", "g1", a1), e("r", null, a1), e("s", null, a1), ...Array.from({ length: 20 }, (_, i) => e(`l${i}`, null, a2)), e("z", "g2")];
  const pick = pickB(w, rng(1), { size: 16 }).map((x) => x.mint);
  assert.ok(pick.includes("p") && !pick.includes("q"), "one of card g1, the older");
  assert.equal(pick.filter((m) => ["p", "q", "r", "s"].includes(m)).length, 2, "a1 (3 coins): 2 at most, never all");
  assert.equal(pick.filter((m) => m.startsWith("l")).length, 8, "a2: half a request at most");
  assert.ok(pick.includes("z") && pick.length === 11);
  // a first-read request of one coin: that coin may go
  assert.deepEqual(pickB([e("o", null, { n: 3, size: 1 })], rng(1)).map((x) => x.mint), ["o"]);
});

for (const how of ["left out of the reply", "malformed replies"]) {
  test(`an unsure coin the careful read gives no usable answer for (${how}) is sent once more alone, then stays unsure and is counted`, async () => {
    const answer = (role, c) => (c.name === "Pin" ? (role === "B" ? none(c.n) : role === "C" ? (how === "left out of the reply" ? false : null) : existing(c.n, 1)) : agreeing(role, c));
    const { t, db, clock, client, model, offerAll, drain, bRounds } = scene({ answer });
    if (how === "malformed replies") client.bad = (role) => role === "C";
    offerAll();
    clock.t += 1_000;
    await t.pump();
    await bRounds();
    assert.equal(db.tagGet("x1").qs, Q.UNSURE);
    clock.t += CAREFUL_WAIT_MS;
    await drain(3);
    for (let i = 0; i < 30 && client.of("C").length < 2; i++) await drain(1, 60_000);
    const C = client.of("C");
    assert.equal(C.length, 2, "the careful read, then once more alone");
    assert.ok(C.every((q) => sentCoins(q).length === 1 && sentCoins(q)[0].symbol === "PIN"));
    let h = t.snapshot().quorum;
    assert.deepEqual([h.carefulGaveUp, h.unsureGaveUpNow, h.unsureNow, h.resolvedByCareful, h.escalated], [1, 1, 1, 0, 1]);
    assert.deepEqual([db.tagGet("x1").qs, db.tagGet("x1").quick, t.tagOf("x1")], [Q.UNSURE, undefined, null]);
    // offered again, and after a restart: not put in line again; the count is read from sqlite
    offerAll();
    for (let i = 0; i < 5; i++) await drain(1, CAREFUL_WAIT_MS);
    assert.equal(client.of("C").length, 2);
    t.stop();
    const t2 = new NarrTags({ model, db, cfg: { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: BATCH_ON, quorum: { on: true } }, clientFactory: fakeClient(answer), now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
    h = t2.snapshot().quorum;
    assert.deepEqual([h.unsureGaveUpNow, h.unsureNow], [1, 1]);
    t2.stop();
  });
}

test("off after on: coins a quorum run left pending or unsure (with a post, or asked twice) are read again as today, and that read replaces the row", async () => {
  const { t, db, clock, client, offerAll } = scene({ quorumCfg: { on: false }, answer: agreeing });
  const at = T0 - 50, pendZ = { kind: "new", key: "zorblax saga", title: "zorblax saga", theme: "other" };
  // as a quorum run stores them: filed under nothing, the first answer in `pend`
  for (const m of CARD) db.tagSet({ mint: m, narrativeId: null, at, model: DEFAULT_MODEL, asks: 1, hadPost: true, quick: true, qs: Q.PENDING, pend: pendZ });
  db.tagSet({ mint: "x1", narrativeId: null, at, model: DEFAULT_MODEL, asks: 2, hadPost: true, quick: true, qs: Q.UNSURE, pend: { kind: "existing", id: 1 } });
  db.tagSet({ mint: "x2", narrativeId: null, at, model: DEFAULT_MODEL, asks: 1, hadPost: true, quick: true, qs: Q.UNSURE, pend: { kind: "none" } });
  for (const m of [...CARD, "x1", "x2"]) assert.equal(t.answered(m), false, `${m}: not an answer with the quorum off`);
  offerAll();
  clock.t += 1_000;
  await t.pump();
  const A = client.of("A");
  assert.equal(A.length, 1);
  assert.deepEqual(sentCoins(A[0]).map((c) => c.symbol).sort(), ["HD", "PIN", "Z1", "Z2", "Z3", "Z4"]);
  assert.equal(client.of("B").length, 0);
  // read again: filed as today, the quorum state gone
  assert.equal(t.tagOf("z1")?.title, "zorblax saga");
  assert.equal(t.tagOf("x1")?.id, 1);
  for (const m of [...CARD, "x1", "x2"]) { const r = db.tagGet(m); assert.ok(!("qs" in r) && !("pend" in r), m); assert.equal(r.asks, 1, m); }
  // tagged now; x2 a "none" asked once without a post: as today, not settled (asked again when a post shows)
  assert.deepEqual([...CARD, "x1", "x2"].map((m) => t.answered(m)), [true, true, true, true, true, false]);
  t.stop();
  // the same rows with the quorum on stay read (waiting for their second read or the careful read), not asked again
  const on = scene({ answer: agreeing });
  on.db.tagSet({ mint: "z1", narrativeId: null, at, model: DEFAULT_MODEL, asks: 1, hadPost: true, quick: true, qs: Q.PENDING, pend: pendZ });
  assert.equal(on.t.answered("z1"), true);
  on.t.stop();
});
