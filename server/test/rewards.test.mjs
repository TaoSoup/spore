// Reward types (lib/rewards.mjs, lib/reward-names.mjs; docs/NEW-VIEW-SPEC.md 3.1): the SDK's decoders on real accounts
// (test/fixtures/reward-accounts.json, read from mainnet Dec 13 2026), every kind of label and every case that must have
// none, the reads (only listed coins, batched, configs then recipients, 10 a minute, growing waits, kept in sqlite, due
// again after 7 days or an hour), the endpoint rules (no Helius, no redirects), and the names. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Rewards, rewardsRpc, refusedRpc, labelOf, decodeConfig, decodeRecipient, PerWindow, REWARD_TEXT, REWARDS_SINCE, LOCKED_TTL_MS, OPEN_TTL_MS, LISTED_MS, CALLS_PER_MIN } from "../lib/rewards.mjs";
import { RewardNames, SOURCES, cleanName, getJson, NAME_TTL_MS, NAME_FAIL_MS, NAME_MAX_AGE_MS, NAME_MAX_BYTES } from "../lib/reward-names.mjs";
import { Db } from "../lib/db.mjs";
import { feeSharingConfigPda, pk } from "../lib/sdk.mjs";
import { quiet } from "./helpers/tree.mjs";
import { key } from "./helpers/chain.mjs";

const FX = JSON.parse(readFileSync(new URL("./fixtures/reward-accounts.json", import.meta.url), "utf8")).coins;
const FEES = "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ", SYSTEM = "11111111111111111111111111111111";
const AT = REWARDS_SINCE + 86_400, NOW = (AT + 600) * 1000;
const raw = (b64, owner = FEES) => ({ owner, data: Buffer.from(b64, "base64"), lamports: 1 });
const pdaOf = (mint) => feeSharingConfigPda(pk(mint)).toBase58();
const coinOf = (f, more = {}) => ({ mint: f.mint, launcher: f.launcher, creator: pdaOf(f.mint), createdAt: AT, refreshedAt: AT + 5, holderReward: false, ...more });
/** The chain as the fixtures have it: address → account, answered as the RPC does; `edit` changes it. */
function chain(list = Object.values(FX)) {
  const acc = new Map();
  for (const f of list) { acc.set(pdaOf(f.mint), { owner: FEES, data: f.config }); for (const [a, v] of Object.entries(f.recipients)) if (v) acc.set(a, v); }
  const calls = [], c = { acc, calls, fail: null };
  c.fetch = async (url, init) => {
    const body = JSON.parse(init.body), keys = body.params[0];
    calls.push({ url, keys, redirect: init.redirect });
    if (c.fail) return c.fail();
    const value = keys.map((k) => { const v = acc.get(k); return v ? { owner: v.owner, lamports: 1, executable: false, data: [v.data, "base64"] } : null; });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value } }), { status: 200 });
  };
  return c;
}
function world({ coins = Object.values(FX).map((f) => coinOf(f)), names = null, ch = chain(), db = new Db(":memory:"), rpcOff = false } = {}) {
  const clock = { t: NOW }, now = () => clock.t;
  const model = { db, coins: new Map(coins.map((c) => [c.mint, c])) };
  const rpc = rpcOff ? null : rewardsRpc({ url: "https://api.mainnet-beta.solana.com", log: quiet, fetchImpl: ch.fetch, now });
  const r = new Rewards({ model, db, rpc, names, now, log: quiet, later: () => 1 });
  return { clock, db, model, ch, r, go: async (mints) => { r.note(mints); await r.run(); } };
}

test("the SDK's decoders on real accounts: configs (recipients, shares, adminRevoked), donation and social escrows, wallets", () => {
  const cfg = (k) => decodeConfig(raw(FX[k].config), FX[k].mint);
  assert.deepEqual([cfg("donation").recipients.length, cfg("donation").locked, cfg("creatorOpen").locked, cfg("creatorLocked").locked], [1, true, false, true]);
  assert.deepEqual(cfg("creatorOpen").recipients, [{ a: FX.creatorOpen.launcher, bps: 10_000 }]);
  assert.deepEqual(cfg("split").recipients.map((r) => r.bps), [8000, 2000]);
  assert.deepEqual(cfg("fiveDonations").recipients.map((r) => r.bps), [2000, 2000, 2000, 2000, 2000]);
  const rec = (k) => Object.entries(FX[k].recipients).map(([a, v]) => decodeRecipient(v && raw(v.data, v.owner), a));
  const d = rec("donation")[0];
  assert.deepEqual([d.k, d.mint], ["donation", FX.donation.mint]);
  assert.ok(SOURCES.donate.valid(d.id));
  const s = rec("github")[0];
  assert.deepEqual([s.k, s.p], ["social", 2]);
  assert.ok(SOURCES.github.valid(s.id));
  assert.equal(new Set(rec("fiveDonations").map((x) => x.id)).size, 5);
  assert.notEqual(rec("fiveDonations")[0].mint, FX.fiveDonations.mint, "a coin paying into escrows made for another coin");
  assert.deepEqual(rec("other"), [{ k: "wallet" }]);
  // refused: another coin's config, another owner, another type, a paused config, shares that are not 100 %
  assert.equal(decodeConfig(raw(FX.donation.config), FX.github.mint), null);
  assert.equal(decodeConfig(raw(FX.donation.config, SYSTEM), FX.donation.mint), null);
  assert.equal(decodeConfig(raw(Object.values(FX.donation.recipients)[0].data), FX.donation.mint), null);
  assert.equal(decodeConfig(null, FX.donation.mint), null);
  const edit = (fn) => { const i = raw(FX.donation.config); fn(i.data); return decodeConfig(i, FX.donation.mint); };
  assert.equal(edit((b) => { b[10] = 0; }), null, "paused");
  assert.equal(edit((b) => { b.writeUInt16LE(9000, 112); }), null, "90 %");
  assert.equal(edit((b) => { b.fill(255, 76, 80); }), null, "broken");
  // recipients we cannot name: a fee-program account of another type, a program address with nothing at it
  assert.deepEqual(decodeRecipient(raw(FX.donation.config), key(5)), { k: null });
  assert.deepEqual(decodeRecipient(null, Object.keys(FX.donation.recipients)[0]), { k: null }, "an escrow not made yet");
  assert.deepEqual(decodeRecipient(null, FX.other.launcher), { k: "wallet" }, "a wallet with no money in it");
});

test("labelOf: every kind with its exact words, and no label when anything is unknown", () => {
  const L = key(60), O = key(61), M = key(81), P = pdaOf(M), c = { mint: M, launcher: L, creator: P, createdAt: AT, refreshedAt: AT + 1, holderReward: false };
  const cfg = (...rs) => ({ pda: P, cfg: { recipients: rs } }), names = (n) => (k, id) => n[`${k}:${id}`] ?? null;
  const don = (id, bps = 10_000) => ({ a: id, bps, k: "donation", id }), ch = (name) => ({ ok: true, type: "charity", name });
  const is = (got, kind, name = null, pct = null) => assert.deepEqual(got, kind && { kind, text: REWARD_TEXT[kind][0], name, pct, title: REWARD_TEXT[kind][1] });
  is(labelOf({ ...c, holderReward: true, createdAt: 1 }), "holders"); // also an old one
  is(labelOf({ ...c, creator: L }, { pda: P }), "creator");
  is(labelOf({ ...c, creator: L, refreshedAt: AT }, { pda: P }), null); // not re-read after the launch
  is(labelOf({ ...c, creator: L }, {}), null);                          // the config address is not worked out yet
  is(labelOf({ ...c, creator: L, createdAt: REWARDS_SINCE - 1 }, { pda: P }), null); // an old coin
  is(labelOf({ ...c, creator: L, createdAt: null }, { pda: P }), null);
  is(labelOf(c, { pda: P }), null);                                     // a config not read yet
  is(labelOf(c, cfg({ a: L, bps: 10_000, k: "wallet" })), "creator");
  is(labelOf(c, cfg({ a: O, bps: 10_000, k: "wallet" })), "other");
  is(labelOf({ ...c, launcher: null }, cfg({ a: O, bps: 10_000, k: "wallet" })), null);
  is(labelOf(c, cfg({ a: O, bps: 10_000, k: null })), null);
  is(labelOf(c, cfg(don("A"))), "donation");
  is(labelOf(c, cfg(don("A")), names({ "donate:A": { ok: false } })), "donation");
  is(labelOf(c, cfg(don("A")), names({ "donate:A": { ok: true, type: "unavailable", name: null } })), "donation");
  is(labelOf(c, cfg(don("A")), names({ "donate:A": ch("Red Cross") })), "charity", "Red Cross");
  is(labelOf(c, cfg(don("A", 5000), don("B", 5000)), names({ "donate:A": ch("X"), "donate:B": ch("Y") })), "charity");
  is(labelOf(c, cfg(don("A", 5000), don("B", 5000)), names({ "donate:A": ch("X") })), "donation"); // one not resolved
  is(labelOf(c, cfg(don("A", 4950), { a: O, bps: 5050, k: "wallet" })), "split", null, 49.5);
  is(labelOf(c, cfg({ a: L, bps: 5000, k: "wallet" }, { a: O, bps: 5000, k: "wallet" })), "split");
  const gh = { a: O, bps: 10_000, k: "social", p: 2, id: "7" };
  is(labelOf(c, cfg(gh)), "github");
  is(labelOf(c, cfg(gh), names({ "github:7": { ok: true, type: "user", name: "octo" } })), "github", "octo");
  is(labelOf(c, cfg({ ...gh, p: 1 })), "other"); // an account on another platform
  assert.equal(labelOf(null), null);
});

test("the reads: only coins a list named, configs then recipients in one request each, labels from memory, kept in sqlite across a restart", async () => {
  const w = world(), F = (k) => FX[k].mint, all = Object.keys(FX).map(F);
  assert.equal(w.r.rewardOf(F("other")), null);
  assert.equal(w.ch.calls.length, 0, "asking for a label reads nothing");
  await w.go(all);
  assert.deepEqual(Object.fromEntries(Object.keys(FX).map((k) => [k, w.r.rewardOf(F(k))?.kind])),
    { split: "split", donation: "donation", github: "github", other: "other", creatorOpen: "creator", fiveDonations: "donation", creatorLocked: "creator" });
  assert.deepEqual([w.ch.calls.length, w.ch.calls[0].keys.length, w.ch.calls[0].redirect], [2, all.length, "error"]);
  assert.deepEqual(new Set(w.ch.calls[0].keys), new Set(all.map(pdaOf)), "configs first");
  assert.ok(!w.ch.calls[1].keys.includes(FX.creatorOpen.launcher), "the launcher needs no read");
  await w.go(all);
  assert.equal(w.ch.calls.length, 2, "nothing is due");
  const s = w.r.snapshot();
  assert.deepEqual([s.mode, s.reads, s.rpcCalls, s.rpcErrors, s.queued, s.known.donation, s.known.creator], ["on", "on", 2, 0, 0, 2, 2]);
  // a restart: the stored rows answer, no request
  const again = world({ db: w.db });
  await again.go(all);
  assert.deepEqual([again.ch.calls.length, again.r.rewardOf(F("split")).kind, again.r.rewardOf(F("github")).kind], [0, "split", "github"]);
  // an open config is due after an hour, a locked one after 7 days; only while listed
  again.clock.t += OPEN_TTL_MS + 1000;
  again.ch.acc.set(pdaOf(F("creatorOpen")), { owner: FEES, data: (() => { const b = Buffer.from(FX.creatorOpen.config, "base64"); pk(FX.other.launcher).toBuffer().copy(b, 80); return b.toString("base64"); })() });
  await again.go(all);
  assert.deepEqual(again.ch.calls.map((c) => c.keys), [[pdaOf(F("creatorOpen"))], [FX.other.launcher]]);
  assert.equal(again.r.rewardOf(F("creatorOpen")).kind, "other", "its fee was sent elsewhere since");
  again.clock.t += LOCKED_TTL_MS;
  await again.r.run();
  assert.equal(again.ch.calls.length, 2, "nobody lists them: nothing is read");
  await again.go([F("donation")]);
  assert.deepEqual(again.ch.calls[2].keys, [pdaOf(F("donation"))]);
  w.r.stop(); again.r.stop(); w.db.close();
});

test("the reads: coins that need none are never asked for; a missing config waits and grows; a wrong answer is no label", async () => {
  const plain = { mint: key(90), launcher: key(60), creator: key(60), createdAt: AT, refreshedAt: AT + 1 }, held = { ...plain, mint: key(91), holderReward: true }, old = { ...plain, mint: key(92), creator: pdaOf(key(92)), createdAt: REWARDS_SINCE - 10 };
  const gone = { ...plain, mint: key(93), creator: pdaOf(key(93)) };
  const w = world({ coins: [plain, held, old, gone] });
  await w.go([plain.mint, held.mint, old.mint, key(99)]);
  assert.deepEqual([w.ch.calls.length, w.r.rewardOf(plain.mint).kind, w.r.rewardOf(held.mint).kind, w.r.rewardOf(old.mint), w.r.rewardOf(key(99))], [0, "creator", "holders", null, null]);
  await w.go([gone.mint]); await w.go([gone.mint]);
  assert.deepEqual([w.ch.calls.length, w.r.rewardOf(gone.mint)], [1, null]);
  w.clock.t += 60_000; await w.go([gone.mint]); assert.equal(w.ch.calls.length, 2, "after a minute");
  w.clock.t += 60_000; await w.go([gone.mint]); assert.equal(w.ch.calls.length, 2, "then two");
  w.clock.t += 60_000; await w.go([gone.mint]); assert.equal(w.ch.calls.length, 3);
  w.db.close();
});

test("the reads: an escrow made after the first read is found within minutes, and an old answer is never used for a new read", async () => {
  const w = world({ coins: [coinOf(FX.github)] }), m = FX.github.mint, [a, v] = Object.entries(FX.github.recipients)[0];
  w.ch.acc.delete(a);
  await w.go([m]);
  assert.deepEqual([w.ch.calls.length, w.r.rewardOf(m)], [2, null]);
  w.ch.acc.set(a, v);
  w.clock.t += 59_000; await w.go([m]); assert.equal(w.ch.calls.length, 2, "not before a minute");
  w.clock.t += 1_000; await w.go([m]);
  assert.deepEqual([w.ch.calls.length, w.r.rewardOf(m)?.kind], [4, "github"]);
  w.db.close();
  // never made: asked after 1, 2, 4 ... minutes, an hour at most
  const n = world({ coins: [coinOf(FX.github)] }); n.ch.acc.delete(a);
  const at = []; let seen = 0;
  for (let min = 0; min <= 250; min++) { await n.go([m]); if (n.ch.calls.length > seen) { seen = n.ch.calls.length; at.push(min); } n.clock.t += 60_000; }
  assert.deepEqual(at, [0, 1, 3, 7, 15, 31, 63, 123, 183, 243]);
  n.db.close();
  // a wallet's answer past its hour: the coin waits for the fresh one
  const o = world({ coins: [coinOf(FX.other)] }), mo = FX.other.mint, ao = Object.keys(FX.other.recipients)[0];
  await o.go([mo]); assert.equal(o.r.rewardOf(mo).kind, "other");
  o.r.coins.get(mo).next = 0; o.clock.t += OPEN_TTL_MS + 1; o.ch.acc.set(ao, v); // now an escrow
  await o.go([mo]);
  assert.equal(o.r.rewardOf(mo).kind, "github");
  o.db.close();
});

test("limits: 100 accounts a request, 10 requests in any minute, growing waits after a failure, a 429 is not retried at once", async () => {
  const coins = Array.from({ length: 1150 }, (_, i) => { const b = Buffer.alloc(32, 9); b.writeUInt32BE(i, 28); const mint = pk(b).toBase58(); return { mint, launcher: key(60), creator: null, createdAt: AT, refreshedAt: AT + 1 }; });
  for (const c of coins) c.creator = pdaOf(c.mint);
  const w = world({ coins, ch: chain([]) });
  await w.go(coins.map((c) => c.mint));
  assert.deepEqual([w.ch.calls.length, Math.max(...w.ch.calls.map((c) => c.keys.length)), w.r.queued], [CALLS_PER_MIN, 100, 150]);
  w.clock.t += 59_000; await w.r.run(); assert.equal(w.ch.calls.length, 10);
  w.clock.t += 1_001; await w.r.run(); assert.deepEqual([w.ch.calls.length, w.r.queued], [12, 0]);
  w.db.close();
  const f = world({ ch: chain() }), m = FX.other.mint;
  f.ch.fail = () => new Response("slow down", { status: 429 });
  await f.go([m]);
  assert.deepEqual([f.ch.calls.length, f.r.snapshot().rpcErrors, f.r.snapshot().lastError, f.r.rewardOf(m)], [1, 1, "HTTP 429", null]);
  f.clock.t += 4_999; await f.r.run(); assert.equal(f.ch.calls.length, 1);
  f.clock.t += 1; await f.r.run(); assert.equal(f.ch.calls.length, 2);
  f.clock.t += 9_999; await f.r.run(); assert.equal(f.ch.calls.length, 2, "10 s after the second");
  f.ch.fail = null; f.clock.t += 1; await f.r.run();
  assert.equal(f.r.rewardOf(m).kind, "other");
  // a coin off every list for LISTED_MS is let go while it waits
  f.ch.fail = () => new Response("", { status: 500 });
  await f.go([FX.split.mint]); const n = f.ch.calls.length;
  f.ch.fail = null; f.clock.t += LISTED_MS + 1; await f.r.run();
  assert.deepEqual([f.ch.calls.length, f.r.queued], [n, 0]);
  f.db.close();
});

test("the endpoint: a Helius host is refused and nothing is used instead; with no client the stored labels still answer", async () => {
  assert.equal(refusedRpc("https://mainnet.helius-rpc.com/?api-key=x"), "its host is Helius");
  assert.equal(refusedRpc("https://api.mainnet-beta.solana.com"), null);
  assert.equal(rewardsRpc({ url: "https://rpc.HELIUS.xyz", log: quiet }), null);
  assert.ok(refusedRpc("nonsense"));
  const w = world(); await w.go([FX.split.mint]);
  const off = world({ db: w.db, rpcOff: true });
  await off.go([FX.split.mint, FX.other.mint]);
  assert.deepEqual([off.r.rewardOf(FX.split.mint).kind, off.r.rewardOf(FX.other.mint), off.ch.calls.length, off.r.snapshot().reads], ["split", null, 0, "off"]);
  w.db.close();
});

const D1 = SOURCES.donate, ID = decodeRecipient(raw(Object.values(FX.donation.recipients)[0].data), "x").id;
test("names: what each answer says; ids checked before they go in a URL; outside text made plain", () => {
  const item = (o) => ({ items: [{ type: "charity", available: true, name: "Red Cross", ...o }], nextCursor: null });
  assert.deepEqual(D1.read(item()), { type: "charity", name: "Red Cross" });
  assert.deepEqual(D1.read(item({ available: false, name: "Opted Out Charity" })), { type: "unavailable", name: null });
  assert.equal(D1.read(item({ type: "person" })).type, "other:person");
  assert.deepEqual([D1.read({ items: [] }).type, D1.read({ items: [{}, {}] }).type], ["none", "many"]);
  assert.throws(() => D1.read({}));
  assert.deepEqual(SOURCES.github.read({ login: "octo", id: 7 }, "7"), { type: "user", name: "octo" });
  assert.throws(() => SOURCES.github.read({ login: "octo", id: 8 }, "7"), "another account than the one asked for");
  for (const bad of ["", "../x", "7?a=1", "0", "12345678901234567890123", 7, null]) assert.equal(SOURCES.github.valid(bad), false, String(bad));
  for (const bad of ["", "abc", `${ID}/..`, "0".repeat(44), null]) assert.equal(D1.valid(bad), false, String(bad));
  assert.ok(D1.valid(ID) && SOURCES.github.valid("210164001"));
  assert.equal(cleanName("A\u0000\u202eB\n\tC\u200b"), "A B C");
  assert.equal(cleanName("x".repeat(200)).length, 80);
  assert.deepEqual([cleanName(" \u200b "), cleanName(5)], [null, null]);
});

test("getJson: a timeout signal, a plain User-Agent, redirects on the same host only, 256 KB at most", async () => {
  const seen = [], answer = (list) => async (u, init) => { seen.push({ u: String(u), ua: init.headers["user-agent"], redirect: init.redirect, signal: !!init.signal }); return list.shift(); };
  const to = (loc) => new Response(null, { status: 302, headers: { location: loc } });
  assert.deepEqual(await getJson("https://a.test/x", { fetchImpl: answer([to("/y"), new Response("{\"v\":1}")]) }), { v: 1 });
  assert.deepEqual(seen, [{ u: "https://a.test/x", ua: "reward-label-reader/1.0", redirect: "manual", signal: true }, { u: "https://a.test/y", ua: "reward-label-reader/1.0", redirect: "manual", signal: true }]);
  for (const loc of ["https://b.test/x", "http://a.test/x"]) await assert.rejects(getJson("https://a.test/x", { fetchImpl: answer([to(loc)]) }), /redirected elsewhere/);
  await assert.rejects(getJson("https://a.test/x", { fetchImpl: answer([new Response("no", { status: 404 })]) }), /HTTP 404/);
  await assert.rejects(getJson("https://a.test/x", { fetchImpl: answer([new Response(`"${"x".repeat(NAME_MAX_BYTES + 10)}"`)]) }));
});

test("RewardNames: each id once, kept 7 days and across a restart, a failure again after an hour, 10 a minute; the label takes the name", async () => {
  const db = new Db(":memory:"), clock = { t: NOW }, now = () => clock.t, urls = [];
  let bad = true;
  const fetchImpl = async (u) => { urls.push(u); return bad ? new Response("", { status: 500 }) : new Response(JSON.stringify({ items: [{ type: "charity", available: true, name: "Red Cross" }] })); };
  const names = new RewardNames({ db, fetchImpl, now, later: () => 1 });
  const w = world({ db, names }); w.clock.t = clock.t;
  await w.go([FX.donation.mint]); await names.settle();
  assert.deepEqual([urls, w.r.rewardOf(FX.donation.mint).kind, names.stats.errors], [[`https://api.donate.gg/api/v2/configs/${ID}/beneficiaries`], "donation", 1]);
  bad = false; names.want("donate", ID); await names.settle(); assert.equal(urls.length, 1);
  clock.t += NAME_FAIL_MS; names.want("donate", ID); names.want("donate", ID); await names.settle();
  assert.equal(urls.length, 2);
  assert.deepEqual([w.r.rewardOf(FX.donation.mint).kind, w.r.rewardOf(FX.donation.mint).name], ["charity", "Red Cross"]);
  const n2 = new RewardNames({ db, fetchImpl, now, later: () => 1 });
  n2.want("donate", ID); await n2.settle();
  assert.deepEqual([urls.length, n2.get("donate", ID).name], [2, "Red Cross"]);
  // a later failure keeps the name for the hour until the next try
  clock.t += NAME_TTL_MS; bad = true; n2.want("donate", ID); await n2.settle();
  assert.deepEqual([urls.length, n2.get("donate", ID).name], [3, "Red Cross"]);
  n2.want("donate", ID); await n2.settle(); assert.equal(urls.length, 3);
  n2.want("github", "7/../../x"); assert.equal(urls.length, 3, "a bad id is never asked");
  clock.t += 120_000;
  for (let i = 0; i < 15; i++) n2.want("donate", key(100 + i));
  await n2.settle(); while (n2.lanes.donate.busy) await n2.settle();
  assert.equal(urls.length, 13, "10 in a minute");
  names.stop(); n2.stop(); db.close();
});

test("RewardNames: a 404 or 410 drops a name at once; other failures keep it until it is two weeks old, also across a restart", async () => {
  for (const [status, want] of [[404, null], [410, null], [500, "octo"], [429, "octo"]]) {
    const clock = { t: NOW }, db = new Db(":memory:"); let code = 200, calls = 0;
    const make = () => new RewardNames({ db, now: () => clock.t, later: () => 1, fetchImpl: async () => { calls++; return code === 200 ? new Response(JSON.stringify({ login: "octo", id: 7 })) : new Response("", { status: code }); } });
    let n = make(); const ask = async () => { n.want("github", "7"); await n.settle(); return n.get("github", "7")?.name ?? null; };
    assert.equal(await ask(), "octo");
    code = status; clock.t += NAME_TTL_MS;
    assert.equal(await ask(), want, `HTTP ${status}`);
    assert.equal(calls, 2); await ask(); assert.equal(calls, 2, "the next try is an hour later");
    n.stop(); n = make();
    while (clock.t < NOW + NAME_MAX_AGE_MS - NAME_FAIL_MS) { clock.t += NAME_FAIL_MS; await ask(); }
    if (want) assert.equal(await ask(), clock.t < NOW + NAME_MAX_AGE_MS ? want : null);
    clock.t = NOW + NAME_MAX_AGE_MS;
    assert.equal(n.get("github", "7")?.name ?? null, null, "too old, whether it was asked again or not");
    assert.equal(await ask(), null);
    code = 200; clock.t += NAME_FAIL_MS; assert.equal(await ask(), "octo");
    n.stop(); db.close();
  }
});

test("PerWindow: at most n in any window", () => {
  let t = 0; const p = new PerWindow(2, 100, () => t);
  assert.deepEqual([p.take(), p.take(), p.take(), p.wait()], [true, true, false, 100]);
  t = 99; assert.equal(p.take(), false); t = 100; assert.equal(p.take(), true);
});
