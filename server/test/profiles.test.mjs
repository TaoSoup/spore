// Narrative records (lib/profiles.mjs, docs/NARRATIVE-PROFILES-SPEC.md 3): a real in-memory database, a fake index,
// fixture trades; no network, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { Profiles, outcomesOf, median, MARKS, MISSED_S, OUTCOMES_PER_TICK, SUMMARIES_PER_TICK, KEEP_PROFILE_S, KEEP_OUTCOME_S, TRIM_EVERY_MS, PROFILE_TTL_MS } from "../lib/profiles.mjs";

const quiet = { info() {}, warn() {}, error() {} };
const L = 1_800_000_000; // a launch time (unix s)
const SUPPLY_RAW = "1000000000000000"; // 1e9 tokens at 6 decimals

function world({ on = true, waves = null, posters = null, ids = null } = {}) {
  const db = new Db(":memory:");
  const clock = { t: L * 1000 };
  const coins = new Map(), mints = new Map();
  const model = { coins, mints, creatorKey: (c) => c.launcher ?? null, decimalsOf: () => 6, attention: null };
  let n = 0;
  const coin = ({ createdAt = L, launcher = null, symbol = null } = {}) => {
    const mint = `M${String(++n).padStart(6, "0")}`;
    coins.set(mint, { mint, createdAt, creator: `curve-${mint}`, launcher, tokenTotalSupply: SUPPLY_RAW });
    mints.set(mint, { symbol: symbol ?? `T${n}` });
    return mint;
  };
  let sig = 0;
  const trade = (mint, time, { buy = true, usd = 5, price = 1e-5, user = "U1" } = {}) =>
    db.insertTrade({ sig: `S${++sig}`, mint, idx: 0, slot: sig, time, isBuy: buy, user, baseAmount: "1", quoteAmount: "1", priceQuote: 1, priceUsd: price, valueUsd: usd });
  const p = new Profiles({ db, model, on, waves, posters, ids, now: () => clock.t, log: quiet });
  const at = (s) => { clock.t = s * 1000; };
  return { db, model, coins, coin, trade, p, clock, at, close: () => db.close() };
}
const card = (sid, coins, extra = {}) => ({ key: `k-${sid}`, sid, coins: coins.map((m) => (typeof m === "string" ? { mint: m } : m)), ...extra });
const raw = (db, sql, ...a) => db.db.prepare(sql).all(...a);

test("median and outcomesOf: medians over non-partial coins measured at each mark; live counted", () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([null, 5, undefined]), 5);
  const rows = [
    { partial: 0, peak1_usd: 100, buyers1: 2, live1: 1, peak6_usd: 300, buyers6: 4, live6: 0, peak24_usd: null, buyers24: null, live24: null },
    { partial: 0, peak1_usd: 300, buyers1: 6, live1: 0, peak6_usd: null, buyers6: 1, live6: 1, peak24_usd: null, buyers24: null, live24: null },
    { partial: 1, peak1_usd: 1e9, buyers1: 999, live1: 1, peak6_usd: 1e9, buyers6: 999, live6: 1, peak24_usd: 1e9, buyers24: 999, live24: 1 },
  ];
  assert.deepEqual(outcomesOf(rows), {
    h1: { n: 2, peakMedianUsd: 200, buyersMedian: 4, live: 1 },
    h6: { n: 2, peakMedianUsd: 300, buyersMedian: 2.5, live: 1 },
    h24: { n: 0, peakMedianUsd: null, buyersMedian: null, live: 0 },
  });
});

test("observe → tick: stories (copies in, guests by name out), narratives by the coins' own tags, outcome rows; nothing written before the tick", () => {
  const w = world();
  try {
    const a = w.coin({ launcher: "W1" }), b = w.coin({ launcher: "W2" }), cp = w.coin({ launcher: "W3" }), guest = w.coin(), lo = w.coin({ launcher: "W1" });
    const tags = new Map([[a, { id: 7, title: "Moo Deng" }], [b, { id: 7, title: "Moo Deng" }], [lo, { id: 9, title: "Other" }]]);
    w.at(L + 60);
    w.p.observe([card("s:3", [{ mint: a, copies: [{ mint: cp }] }, b, { mint: guest, why: { how: "name" } }], { story: { title: "The zoo" } }), card(null, [a])], L + 60, { loose: [{ mint: lo }], tagOf: (m) => tags.get(m) ?? null });
    assert.equal(raw(w.db, "SELECT COUNT(*) AS n FROM profile_coins")[0].n, 0, "memory only until the tick");
    const out = w.p.tick();
    assert.equal(out.written, 6);
    assert.deepEqual(raw(w.db, "SELECT mint FROM profile_coins WHERE pkey = 's:3' ORDER BY mint").map((r) => r.mint), [a, b, cp].sort());
    assert.deepEqual(raw(w.db, "SELECT mint FROM profile_coins WHERE pkey = 'n:7' ORDER BY mint").map((r) => r.mint), [a, b].sort());
    assert.deepEqual(raw(w.db, "SELECT mint FROM profile_coins WHERE pkey = 'n:9'").map((r) => r.mint), [lo]);
    const s3 = w.db.profileGet("s:3");
    assert.equal(s3.title, "The zoo"); assert.equal(s3.card_key, "k-s:3");
    assert.equal(w.db.profileGet("n:7").title, "Moo Deng");
    assert.deepEqual(raw(w.db, "SELECT mint FROM coin_outcomes ORDER BY mint").map((r) => r.mint), [a, b, cp, lo].sort(), "one row per coin written; the guest by name is in no profile");
    const o = w.db.outcomeGet(a);
    assert.equal(o.launch_at, L); assert.equal(o.supply, 1e9); assert.equal(o.done, 0); assert.equal(o.next_at, L + 3600);
    // the summaries (counts) follow in the next pass
    assert.equal(w.db.profileGet("s:3").coins, 0);
    w.p.tick();
    assert.equal(w.db.profileGet("s:3").coins, 3);
    assert.equal(w.db.profileGet("s:3").deployers, 3);
    // a second build: last seen moves, first seen stays, no duplicate
    w.at(L + 600);
    w.p.observe([card("s:3", [a])], L + 600);
    w.p.tick();
    const r = raw(w.db, "SELECT first_at, last_at FROM profile_coins WHERE pkey = 's:3' AND mint = ?", a)[0];
    assert.deepEqual([r.first_at, r.last_at], [L + 60, L + 600]);
    assert.equal(w.db.profileGet("s:3").last_at, L + 600);
  } finally { w.close(); }
});

test("launch time: the index's createdAt, else the waves ring, else the first stored trade; none: no outcome row yet", () => {
  const ring = new Map();
  const w = world({ waves: { launchedAt: (m) => ring.get(m) ?? null } });
  try {
    const a = w.coin({ createdAt: null }), b = w.coin({ createdAt: null }), c = w.coin({ createdAt: null });
    ring.set(a, L + 5);
    w.trade(b, L + 40);
    w.at(L + 100);
    w.p.observe([card("s:1", [a, b, c])], L + 100);
    w.p.tick();
    assert.equal(w.db.outcomeGet(a).launch_at, L + 5);
    assert.equal(w.db.outcomeGet(a).partial, 0, "the waves ring saw the launch");
    assert.equal(w.db.outcomeGet(b).launch_at, L + 40);
    assert.equal(w.db.outcomeGet(b).partial, 1, "the first stored trade is not the launch: partial from the start");
    assert.equal(w.p.stats.launchFromTrades, 1);
    assert.equal(w.db.outcomeGet(c), null);
    assert.equal(w.p.stats.noLaunch, 1);
    w.trade(c, L + 200);
    w.p.observe([card("s:1", [c])], L + 300);
    w.p.tick();
    assert.equal(w.db.outcomeGet(c).launch_at, L + 200, "tried again when seen again");
  } finally { w.close(); }
});

test("an old coin with no createdAt (a wake-up): launch from its oldest stored trade stays partial, out of the medians and the poster's 24 h peak", () => {
  const w = world();
  try {
    const old = w.coin({ createdAt: null, launcher: "W1" }), fresh = w.coin({ launcher: "W2" });
    const T = L + 5 * 86_400; // the old coin's oldest stored trade, days after its real launch
    w.trade(old, T); w.trade(old, T + 600, { price: 2e-5, user: "U2" });
    w.trade(fresh, L + 10);
    w.at(T + 60);
    w.p.observe([card("s:1", [old])], T + 60);
    w.p.tick();
    assert.equal(w.db.outcomeGet(old).launch_at, T);
    for (const h of [3600, 21_600, 86_400]) { w.at(T + h + 30); w.p.tick(); }
    const o = w.db.outcomeGet(old);
    assert.equal(o.done, 3);
    assert.equal(o.partial, 1, "measured but never clean");
    const sum = JSON.parse(w.db.profileGet("s:1").summary);
    assert.equal(sum.h24.n, 0, "not in the 24 h median");
    assert.equal(sum.h1.n, 0);
  } finally { w.close(); }
});

test("outcome marks from stored trades: peak cap of $1+ trades x supply, distinct $1+ buyers, live in the hour before; late check partial; missed mark NULL", () => {
  const w = world();
  try {
    const m = w.coin();
    w.trade(m, L + 10, { usd: 5, price: 1e-5, user: "A" });
    w.trade(m, L + 100, { usd: 0.5, price: 9e-5, user: "DUST" }); // under $1: neither the peak nor a buyer
    w.trade(m, L + 1800, { usd: 2, price: 3e-5, user: "B" });
    w.trade(m, L + 1900, { usd: 2, price: 2e-5, user: "A" }); // the same wallet again
    w.trade(m, L + 5000, { buy: false, usd: 3, price: 2.5e-5, user: "C" }); // a sale: in the peak, not a buyer
    w.at(L + 30);
    w.p.observe([card("s:1", [m])], L + 30);
    w.p.tick();
    w.at(L + 3600 + 30);
    assert.equal(w.p.tick().marks, 1);
    let o = w.db.outcomeGet(m);
    assert.deepEqual([o.peak1_usd, o.buyers1, o.live1, o.partial, o.done, o.next_at], [30_000, 2, 1, 0, 1, L + 21_600]);
    w.at(L + 21_600 + 60);
    w.p.tick();
    o = w.db.outcomeGet(m);
    assert.deepEqual([o.peak6_usd, o.buyers6, o.live6, o.partial, o.done], [30_000, 2, 0, 0, 2], "no trade in the hour before the 6 h mark");
    // the 24 h check runs an hour late: measured, but partial
    w.at(L + 86_400 + 3600);
    w.p.tick();
    o = w.db.outcomeGet(m);
    assert.deepEqual([o.peak24_usd, o.buyers24, o.live24, o.partial, o.done], [30_000, 2, 0, 1, 3]);
    // done: never due again
    w.at(L + 200_000);
    assert.equal(w.p.tick().marks, 0);
  } finally { w.close(); }
});

test("outcome marks: a mark missed by more than 2 h stays NULL; an old coin gets no checks; no trade near the launch is partial", () => {
  const w = world();
  try {
    const late = w.coin(), old = w.coin({ createdAt: L - 40 * 3600 }), gap = w.coin();
    w.trade(late, L + 10); w.trade(gap, L + 1200); // gap: first stored trade 20 min after launch
    w.at(L + 3600 + MISSED_S + 1);
    w.p.observe([card("s:1", [late, old, gap])], L + 3600 + MISSED_S + 1);
    w.p.tick();
    const o1 = w.db.outcomeGet(late);
    assert.equal(o1.done, 1, "1 h mark passed over when the row was made"); assert.equal(o1.peak1_usd, null); assert.equal(o1.buyers1, null);
    const o2 = w.db.outcomeGet(old);
    assert.equal(o2.done, 3); assert.equal(o2.peak24_usd, null);
    // gap's own 1 h mark was missed too; its 6 h mark is measured on time and is partial (no trade near launch)
    w.at(L + 21_600 + 30);
    w.p.tick();
    const o3 = w.db.outcomeGet(gap);
    assert.equal(o3.buyers1, null); assert.equal(o3.buyers6, 1); assert.equal(o3.partial, 1);
    assert.equal(w.db.outcomeGet(late).partial, 0);
  } finally { w.close(); }
});

test("bursts: counted once per start, the most deployers kept; a later start counts again; for the story and the card's narrative", () => {
  const w = world();
  try {
    const a = w.coin();
    const burst = (since, deployers) => card("s:2", [a], { narrative: { id: 5, title: "x" }, burst: { since, deployers } });
    w.p.observe([burst(L, 4)], L + 60); w.p.tick();
    w.p.observe([burst(L, 9)], L + 120); w.p.tick();
    w.p.observe([burst(L, 6)], L + 180); w.p.tick();
    let s = w.db.profileGet("s:2");
    assert.deepEqual([s.bursts, s.burst_max_deployers, s.last_burst_since], [1, 9, L]);
    w.p.observe([burst(L + 7200, 3)], L + 7300); w.p.tick();
    w.p.observe([burst(L, 20)], L + 7400); w.p.tick(); // an older start shown again: not a new burst
    s = w.db.profileGet("s:2");
    assert.deepEqual([s.bursts, s.burst_max_deployers, s.last_burst_since], [2, 20, L + 7200]);
    const n = w.db.profileGet("n:5");
    assert.equal(n.bursts, 2, "the card's narrative too");
  } finally { w.close(); }
});

test("summaries: medians of the profile's coins, top posters; poster history: median 24 h peak and narratives started", () => {
  const forgot = [];
  const w = world({ posters: { forget: (h) => forgot.push(h), of: (h) => (h === "elonmusk" ? { handle: "elonmusk", role: "source", label: "Elon Musk", coins: 207 } : null) } });
  try {
    const [a, b, c] = [w.coin({ launcher: "W1" }), w.coin({ launcher: "W2" }), w.coin({ launcher: "W3" })];
    for (const [m, i] of [[a, 1], [b, 2], [c, 3]]) w.db.posterCoinPut({ mint: m, handle: "elonmusk", postId: `P${i}`, creator: `W${i}`, at: L, own: false });
    w.db.posterStatsPut({ handle: "elonmusk", shown: "elonmusk", coins: 3, posts: 3, deployers: 3, top: 1, own: 0, role: "source", firstAt: L, lastAt: L, updatedAt: L });
    w.trade(a, L + 10, { price: 1e-5, user: "A" });
    w.trade(b, L + 20, { price: 2e-5, user: "A" }); w.trade(b, L + 30, { price: 2e-5, user: "B" });
    w.trade(c, L + 40, { price: 6e-5, user: "A" });
    const tags = new Map([[a, { id: 1, title: "Elon" }], [b, { id: 1, title: "Elon" }], [c, { id: 1, title: "Elon" }]]);
    w.at(L + 50);
    w.p.observe([card("s:4", [a, b, c])], L + 50, { tagOf: (m) => tags.get(m) });
    w.p.tick(); w.p.tick(); w.p.tick(); // written, summarized (first coin's handle), the handle's history
    assert.equal(w.db.profileGet("n:1").first_handle, "elonmusk");
    assert.equal(w.db.posterStatsGet("elonmusk").narratives, 1, "the narrative's earliest coin links their post");
    w.at(L + 86_400 + 60);
    w.p.tick(); w.p.tick();
    const st = w.db.posterStatsGet("elonmusk");
    assert.deepEqual([st.peak24_median, st.peak24_n, st.narratives], [20_000, 3, 1]);
    assert.ok(forgot.includes("elonmusk"), "the posters' cached view is dropped");
    const sum = JSON.parse(w.db.profileGet("n:1").summary);
    assert.deepEqual(sum.h24, { n: 3, peakMedianUsd: 20_000, buyersMedian: 1, live: 0 });
    assert.deepEqual(sum.posters, [{ handle: "elonmusk", coins: 3 }]);
    // the endpoint
    const body = w.p.profile("n1");
    assert.equal(body.key, "n:1"); assert.equal(body.title, "Elon"); assert.equal(body.coinsN, 3); assert.equal(body.deployers, 3);
    assert.deepEqual(body.posters, [{ handle: "elonmusk", label: "Elon Musk", role: "source", coins: 3, coinsFromPosts: 207 }]);
    assert.deepEqual(body.outcomes.h24, sum.h24);
    assert.equal(body.coins.length, 3);
    assert.deepEqual(Object.keys(body.coins[0]), ["mint", "symbol", "launchAt", "peak24Usd", "buyers24", "live24", "partial"]);
    assert.deepEqual(body.bursts, { seen: 0, maxDeployers: 0 });
    assert.deepEqual(body.attention, []);
  } finally { w.close(); }
});

test("profile(): kind and about from the narrative, story title from the story ids, attention from the story series, cached 30 s; unknown or bad ids null", () => {
  const w = world({ ids: { story: (id) => (id === 8 ? { id: 8, title: "Header title" } : null) } });
  try {
    const nid = w.db.narrAdd({ title: "Moo Deng", theme: "animals", key: "moo deng", at: L, kind: "animal", about: "Moo Deng" });
    const a = w.coin();
    const asked = [];
    w.model.attention = { seriesOf: (k, since) => { asked.push([k, since]); return { buckets: [{ t: L, buyers: 4, siteBuyers: 9 }] }; } };
    w.at(L + 60);
    w.p.observe([card("s:8", [a], { narrative: { title: "fallback" } })], L + 60, { tagOf: () => ({ id: nid, title: "Moo Deng" }) });
    w.p.tick();
    const n = w.p.profile(`n${nid}`);
    assert.deepEqual([n.kind, n.about, n.title], ["animal", "Moo Deng", "Moo Deng"]);
    assert.deepEqual(n.attention, [{ t: L, buyers: 4 }]);
    const s = w.p.profile("s8");
    assert.deepEqual([s.title, s.kind, s.about], ["Header title", null, null]);
    assert.deepEqual(asked, [[`n:${nid}`, L + 60 - 86_400], ["k-s:8", L + 60 - 86_400]], "a story's series is its last card key's");
    assert.equal(w.p.profile(`n${nid}`), n, "cached");
    w.at(L + 60 + PROFILE_TTL_MS / 1000 + 1);
    assert.notEqual(w.p.profile(`n${nid}`), n, "built again after 30 s");
    for (const bad of ["n0", "x1", "n", "", null, "n1;"]) assert.equal(w.p.profile(bad), null);
    assert.equal(w.p.profile("n999"), null);
    assert.equal(Profiles.keyOf("s12"), "s:12");
  } finally { w.close(); }
});

test("tick bounds: at most 50 outcome checks and 20 summaries a pass; the rest wait", () => {
  const w = world();
  try {
    const ms = Array.from({ length: OUTCOMES_PER_TICK + 20 }, () => w.coin());
    w.at(L + 10);
    w.p.observe(ms.map((m, i) => card(`s:${i + 1}`, [m])), L + 10);
    const first = w.p.tick();
    assert.equal(first.summaries, 0, "dirtied in this pass: summarized from the next");
    assert.equal(w.p.dirty.size, OUTCOMES_PER_TICK + 20);
    assert.equal(w.p.tick().summaries, SUMMARIES_PER_TICK);
    w.at(L + 3600 + 5);
    const t = w.p.tick();
    assert.equal(t.marks, OUTCOMES_PER_TICK);
    assert.equal(w.p.tick().marks, 20);
    assert.ok(w.p.snapshot().maxTickMs < 500);
  } finally { w.close(); }
});

test("retention: profiles and their coins 30 days after last seen, outcomes 90 days after launch; hourly", () => {
  const w = world();
  try {
    const a = w.coin(), b = w.coin();
    w.at(L + 10);
    w.p.observe([card("s:1", [a]), card("s:2", [b])], L + 10);
    w.p.tick();
    w.at(L + 20 * 86_400);
    w.p.observe([card("s:2", [b])], L + 20 * 86_400);
    w.p.tick();
    w.at(L + 10 + KEEP_PROFILE_S + 1 + TRIM_EVERY_MS / 1000);
    w.p.tick();
    assert.equal(w.db.profileGet("s:1"), null);
    assert.notEqual(w.db.profileGet("s:2"), null);
    assert.deepEqual(raw(w.db, "SELECT mint FROM profile_coins").map((r) => r.mint), [b]);
    assert.notEqual(w.db.outcomeGet(a), null, "outcomes outlive the profile");
    w.at(L + KEEP_OUTCOME_S + 1 + 2 * TRIM_EVERY_MS / 1000);
    w.p.tick();
    assert.equal(w.db.outcomeGet(a), null);
    assert.equal(w.db.profileGet("s:2"), null);
  } finally { w.close(); }
});

test("off: observe, tick and profile do nothing", () => {
  const w = world({ on: false });
  try {
    const a = w.coin();
    w.p.observe([card("s:1", [a])], L);
    assert.deepEqual(w.p.tick(), { written: 0, marks: 0, summaries: 0, handles: 0 });
    assert.equal(w.db.profileGet("s:1"), null);
    assert.equal(w.p.profile("s1"), null);
    assert.deepEqual(w.p.snapshot(), { on: false });
    assert.equal(w.p.start().timer, null);
  } finally { w.close(); }
});

test("a failed pass rolls back and keeps the summaries to redo", () => {
  const w = world();
  try {
    const a = w.coin();
    w.p.observe([card("s:1", [a])], L + 10);
    w.p.tick();
    const real = w.db.profileSummarySet.bind(w.db);
    w.db.profileSummarySet = () => { throw new Error("disk full"); };
    w.p.observe([card("s:1", [a])], L + 20);
    const out = w.p.tick();
    assert.equal(out.summaries, 0); assert.equal(w.p.stats.errors, 1);
    assert.ok(w.p.dirty.has("s:1"));
    w.db.profileSummarySet = real;
    w.p.tick();
    assert.equal(w.db.profileGet("s:1").coins, 1);
  } finally { w.close(); }
});

test("MARKS are 1 h, 6 h, 24 h", () => assert.deepEqual([...MARKS], [3600, 21_600, 86_400]));
