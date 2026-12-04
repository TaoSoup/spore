// Batched first reads (lib/narrtags.mjs NARRATIVE_BATCH, docs/BURST-BATCH-SPEC.md P2): off sends exactly today's
// requests; on, a card's coins (the stock-pairing burst) go out together to the batch model without pictures, with the
// page's story titles and the group's counts, and the reply's group line is checked against those coins' own texts; a
// bad entry drops only its coin, a bad group line only the line; nine "new" answers with one title make one narrative;
// both engines spend from one day row under one cap, the careful reads stop at their share; the spend per coin comes
// from the usage; a cut-off reply steps the batch down; a careful read keeps a quick tag (and clears `quick`) and may tag
// a quick "none". A fake client and a fake clock: no network, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, OUT_BASE, OUT_PER_COIN, OUT_PER_COIN_REFS, OUT_BASE_BATCH, OUT_PER_COIN_BATCH, OUT_PER_COIN_BATCH_REFS, SYSTEM_TEXT, SYSTEM_TEXT_BATCH, REPLY_SCHEMA, REPLY_SCHEMA_BATCH, REPLY_SCHEMA_BATCH_REFS, BATCH_FILL_MS, CAREFUL_BATCH, CAREFUL_FILL, CAREFUL_FILL_MS, CAREFUL_WAIT_MS, CAREFUL_WINDOW_S, CAREFUL_LEAD_S, CAREFUL_LEAD_BUYERS, PRICES,
  buildRequest, readReply, userText, groupHint, shareDayKey, priceOf, costOf,
} from "../lib/narrtags.mjs";
import { checkGroupLine } from "../lib/coin-lines.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const between = (req, tag) => { const t = userText(req.messages[0]); return t.includes(`<${tag}>\n`) ? t.split(`<${tag}>\n`)[1].split(`\n</${tag}>`)[0] : null; };
const NO_LINE = { subject: "", happened: "", keys: [] };
const reply = (coins, { group, usage = { input_tokens: 1000, output_tokens: 200 }, stop = "end_turn" } = {}) => ({ stop_reason: stop, content: [{ type: "text", text: JSON.stringify(group === undefined ? { coins } : { coins, group }) }], usage });
const none = (n) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE });
const fresh = (n, title, theme = "finance & stocks", line = NO_LINE) => ({ n, kind: "new", id: 0, title, theme, retitle: "", line });
const existing = (n, id) => ({ n, kind: "existing", id, title: "", theme: "other", retitle: "", line: NO_LINE });
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return answer(req, calls.length); } } });
  f.calls = calls;
  return f;
}
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, o = {}) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: o.createdAt ?? null, tracked: true }); m.mints.set(mint, { name: o.name ?? `${mint} coin`, symbol: o.symbol ?? mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description: "description" in o ? o.description : "says what it is about", twitter: o.twitter ?? null, website: null }); return mint; };
  return m;
}
const CAREFUL = "careful-model"; // priced by NARRATIVE_IN/OUT_USD_PER_M; the batch model is Claude Haiku 5.5 from PRICES
const BATCH_ON = { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 };
function tagger({ batch = BATCH_ON, client, model = fakeModel(), posts = null, dailyUsd = 1, db = new Db(":memory:") } = {}) {
  const clock = fakeClock(T0 * 1000);
  const t = new NarrTags({ model, db, cfg: { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd, minBuyers: 10, keyFile: null, ...(batch ? { batch } : null) }, posts, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, log: quiet });
  return { t, clock, db, model };
}

// The stock-pairing story of Nov 28: Memestock (its own description), seven Pump Stocks copies (no text), Meme Inu
// (a post "STOCKS GOT REMOVED ..."), and two coins of other cards.
const POST = "1990000000000000001";
function stockScene() {
  const model = fakeModel();
  model.add("memestock", { name: "Memestock", symbol: "MSTOCK", description: "the stock pairings were removed so memes take their place" });
  const copies = [];
  for (let i = 1; i <= 7; i++) copies.push(model.add(`pstock${i}`, { name: "Pump Stocks", symbol: "PSTOCKS", description: null }));
  model.add("memeinu", { name: "Meme Inu", symbol: "MI", description: null, twitter: `https://x.com/EXRDEV/status/${POST}` });
  model.add("other1", { name: "Bubble", symbol: "BUB", description: "the ai bubble" });
  model.add("other2", { name: "Hippo", symbol: "HIPPO", description: "a famous hippo" });
  const posts = { peek: (id) => (id === POST ? { id, state: "ok", handle: "EXRDEV", text: "STOCKS GOT REMOVED. why don't we send $MI Meme Inu and pair a bunch of OG memes", flagged: false } : null) };
  const stock = ["memestock", ...copies, "memeinu"];
  return { model, posts, stock };
}
const STOCK_CARD = (stock, buyers = 12) => ({ key: "b:stock", mints: stock, lead: "memestock", burst: { stem: "stock", named: 8, deployers: 6, spanS: 540 }, title: null, buyers });
const GROUP_LINE = { subject: "Stock pairings", happened: "Removed, so memes take their place", keys: ["memes take their place"] };

test("off: NARRATIVE_BATCH off (or absent) sends exactly today's requests, with one engine and no batch health", async () => {
  const run = async (batch) => {
    const { model, posts, stock } = stockScene();
    const client = fakeClient((req) => reply(sentCoins(req).map((c) => none(c.n))));
    const { t, clock } = tagger({ batch, client, model, posts });
    t.cards([STOCK_CARD(stock)]); // a no-op off
    for (const m of ["other1", ...stock]) t.offer(m, 30, { hot: true, group: m === "other1" ? null : "b:stock" });
    clock.t += 1000;
    await t.pump();
    const h = t.snapshot();
    t.stop();
    return { reqs: client.calls, quick: t.quick, h };
  };
  const a = await run(null), b = await run({ ...BATCH_ON, on: false });
  assert.deepEqual(b.reqs, a.reqs);
  assert.equal(a.reqs.length, 1);
  assert.equal(a.reqs[0].model, CAREFUL);
  assert.equal(a.reqs[0].system[0].text, SYSTEM_TEXT, "no batch instructions");
  assert.deepEqual(sentCoins(a.reqs[0]).map((c) => c.name)[0], "Bubble", "arrival order");
  assert.equal(between(a.reqs[0], "group"), null);
  assert.deepEqual([a.quick, b.quick, "batch" in a.h, "careful" in b.h], [null, null, false, false]);
  // and buildRequest without `batch` is the request it always was
  const coins = [{ mint: "x", name: "X", symbol: "X", description: "about x" }];
  const plain = buildRequest({ coins, narratives: [{ id: 1, title: "t", theme: "ai" }] });
  assert.equal(plain.max_tokens, 64 + 112);
  assert.equal(plain.output_config.format.schema, REPLY_SCHEMA);
});

test("the stock-pairing burst goes as one request to the batch model: its coins first, <group> counts, <page_stories>, no pictures, the group line kept for the card", async () => {
  const { model, posts, stock } = stockScene();
  const client = fakeClient((req) => {
    const cs = sentCoins(req), title = "stock pairings removed";
    const isStock = (c) => /stock|meme inu/i.test(c.name);
    return reply(cs.map((c) => (isStock(c) ? fresh(c.n, title) : none(c.n))), { group: { same_story: cs.filter(isStock).map((c) => c.n), line: GROUP_LINE }, usage: { input_tokens: 4000, output_tokens: 1500 } });
  });
  const { t, clock, db } = tagger({ client, model, posts });
  t.cards([{ key: "p:1", mints: ["other1"], lead: "other1", title: "ai bubble popping" }, STOCK_CARD(stock), { key: "n:9", mints: ["other2"], lead: null, title: "moo deng the hippo" }]);
  // arrival interleaved: an unrelated coin first, then the burst's coins, then another
  t.offer("other1", 30, { hot: true });
  for (const m of stock) t.offer(m, 30, { hot: true });
  t.offer("other2", 30, { hot: true });
  // fewer than a batch wait, but every card's coins are waiting: the request need not wait to fill
  clock.t += 1000;
  await t.pump();
  assert.equal(client.calls.length, 1);
  const req = client.calls[0];
  assert.equal(req.model, "claude-haiku-5-5");
  assert.ok(req.system[0].text.startsWith(SYSTEM_TEXT) && req.system[0].text.endsWith(SYSTEM_TEXT_BATCH), "the batch block is appended to the cached instructions");
  assert.ok(req.system[0].cache_control);
  const sent = sentCoins(req);
  assert.deepEqual(sent.slice(0, 9).map((c) => c.name), ["Memestock", ...Array(7).fill("Pump Stocks"), "Meme Inu"], "the burst's card first, its coins together");
  assert.deepEqual(sent.slice(9).map((c) => c.name), ["Bubble", "Hippo"], "then the others by card");
  assert.deepEqual(sent[8].post, { by: "EXRDEV", text: "STOCKS GOT REMOVED. why don't we send $MI Meme Inu and pair a bunch of OG memes" });
  assert.ok(sent.every((c) => !c.picture));
  assert.ok(!req.messages[0].content.some?.((b) => b.type === "image"));
  assert.equal(between(req, "group"), JSON.stringify({ word: "stock", coins: 8, deployers: 6, minutes: 9 }));
  assert.equal(between(req, "page_stories"), "ai bubble popping\nmoo deng the hippo");
  assert.equal(req.max_tokens, OUT_BASE_BATCH + OUT_PER_COIN_BATCH * 11);
  assert.equal(req.output_config.format.schema, REPLY_SCHEMA_BATCH);
  assert.deepEqual([req.thinking, req.output_config.effort], [{ type: "disabled" }, "low"]);
  // nine "new" answers with one title: one narrative; quick reads stored as such
  assert.equal(db.narrCount(), 1);
  assert.deepEqual(stock.map((m) => t.tagOf(m)?.title), Array(9).fill("stock pairings removed"));
  assert.deepEqual([db.tagGet("memeinu").quick, db.tagGet("memeinu").model, db.tagGet("other1").quick], [true, "claude-haiku-5-5", true]);
  // the group line: kept under the burst's card, shown while half of its coins are on the card
  assert.deepEqual(t.groupLineOf("b:stock", stock), GROUP_LINE);
  assert.deepEqual(t.groupLineOf("b:stock", stock.slice(0, 5)), GROUP_LINE, "5 of 9 still on it");
  assert.equal(t.groupLineOf("b:stock", stock.slice(0, 4)), null, "fewer than half");
  assert.equal(t.groupLineOf("p:1", ["other1"]), null);
  const h = t.snapshot();
  assert.deepEqual([h.batch.requests, h.batch.coins, h.batch.groups, h.batch.groupLines.kept, h.batch.groupLines.held, h.batch.model], [1, 11, 1, 1, 1, "claude-haiku-5-5"]);
  // the spend a coin, from the usage at Haiku 5.5's own price (the careful model's override does not reach it)
  const usd = costOf({ input_tokens: 4000, output_tokens: 1500 }, PRICES["claude-haiku-5-5"]);
  assert.ok(Math.abs(h.batch.usd - usd) < 1e-9 && Math.abs(h.batch.usdPerCoin - Math.round((usd / 11) * 1e6) / 1e6) < 1e-9, JSON.stringify(h.batch));
  assert.ok(Math.abs(h.usdToday - usd) < 1e-6, "one day row");
  // the card's lead goes in line for its careful read once its quick read is stored and it has led the card
  // CAREFUL_LEAD_S with CAREFUL_LEAD_BUYERS+ buyers in 5 minutes (a later build's cards)
  assert.equal(h.careful.waiting, 0, "not read yet when the card was listed");
  clock.t += 200_000; t.cards([STOCK_CARD(stock)]);
  assert.equal(t.snapshot().careful.waiting, 0, "led its card under CAREFUL_LEAD_S");
  clock.t += CAREFUL_LEAD_S * 1000 - 201_000; t.cards([STOCK_CARD(stock, CAREFUL_LEAD_BUYERS - 1)]);
  assert.equal(t.snapshot().careful.waiting, 0, "the card has too few buyers");
  t.cards([STOCK_CARD(stock)]);
  const h2 = t.snapshot();
  assert.deepEqual([h2.careful.waiting, h2.careful.leads, h2.pendingBy.careful, h2.careful.qualified], [1, 1, 1, { lead: 1, busy: 0 }]);
  t.stop(); db.close();
});

test("a group of the page waits to fill at most BATCH_FILL_MS, and goes at once when all its coins wait", async () => {
  const model = fakeModel();
  for (const m of ["a", "b", "c"]) model.add(m);
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => none(c.n)), { group: { same_story: [], line: NO_LINE } }));
  const { t, clock } = tagger({ client, model });
  t.cards([{ key: "k", mints: ["a", "b", "c"], lead: null }]);
  t.offer("a", 30, { hot: true }); t.offer("b", 30, { hot: true });
  await t.pump();
  assert.equal(client.calls.length, 0, "c of the card is not waiting yet");
  clock.t += BATCH_FILL_MS - 1;
  await t.pump();
  assert.equal(client.calls.length, 0);
  t.offer("c", 30, { hot: true });
  await t.pump();
  assert.deepEqual(sentCoins(client.calls[0]).map((c) => c.symbol), ["A", "B", "C"], "the whole card waits: it goes");
  // a lone coin of no card waits the fill time
  model.add("d"); t.offer("d", 30, { hot: true });
  clock.t += 1000; await t.pump();
  assert.equal(client.calls.length, 1);
  clock.t += BATCH_FILL_MS; await t.pump();
  assert.equal(client.calls.length, 2);
  t.stop();
});

test("the reply: read with and without the group; a bad entry of 16 drops only that coin; a bad group line drops only the line", async () => {
  const body = { coins: [none(1), none(2)], group: { same_story: [1, 2], line: GROUP_LINE } };
  const offered = new Set([5]);
  assert.deepEqual(readReply(JSON.stringify(body), { count: 2, offered, batch: true }).group, body.group);
  assert.equal("group" in readReply(JSON.stringify(body), { count: 2, offered }), false, "not a batched read: no group");
  assert.equal(readReply(JSON.stringify({ coins: [none(1)] }), { count: 1, offered, batch: true }).group, null, "a missing group is no line, the reply stands");
  assert.deepEqual(groupHint({ word: "<stock>!", coins: 3, deployers: "x", minutes: -1, extra: "no" }), { word: "stock", coins: 3 });
  assert.deepEqual(groupHint(null), {});

  const model = fakeModel(), mints = [];
  for (let i = 1; i <= 16; i++) mints.push(model.add(`c${i}`));
  const client = fakeClient((req, n) => {
    const cs = sentCoins(req);
    if (n === 1) return reply(cs.map((c) => (c.n === 7 ? existing(7, 999) : fresh(c.n, "one story"))), { group: { same_story: cs.map((c) => c.n), line: { subject: "Story", happened: "It will moon soon", keys: [] } } });
    return reply(cs.map((c) => none(c.n)), { group: { same_story: [], line: NO_LINE } });
  });
  const { t, clock, db } = tagger({ client, model });
  t.cards([{ key: "k", mints, lead: null }]);
  for (const m of mints) t.offer(m, 30, { hot: true });
  clock.t += 1000;
  await t.pump();
  assert.equal(sentCoins(client.calls[0]).length, 16);
  assert.equal(db.tagGet("c7"), null, "the coin with an id that was not offered: missed alone");
  assert.equal(mints.filter((m) => db.tagGet(m)?.narrativeId != null).length, 15);
  const h = t.snapshot();
  assert.deepEqual([h.batch.groupLines.kept, h.batch.groupLines.dropped, h.batch.groupLines.lastDrop, h.batch.missed, t.groupLineOf("k", mints)], [0, 1, "promise", 1, null]);
  // the missed coin goes again in a smaller batch
  clock.t += BATCH_FILL_MS + 1000;
  await t.pump();
  assert.deepEqual(sentCoins(client.calls[1]).map((c) => c.symbol), ["C7"]);
  t.stop(); db.close();
});

test("group line checks: 2+ coins of the request, grounded in their own texts only, no handle, no promise, no picture", () => {
  const coins = [
    { mint: "ms", name: "Memestock", symbol: "MSTOCK", description: "the stock pairings were removed so memes take their place" },
    { mint: "ps", name: "Pump Stocks", symbol: "PSTOCKS", description: null },
    { mint: "mi", name: "Meme Inu", symbol: "MI", post: { handle: "EXRDEV", text: "STOCKS GOT REMOVED. pair a bunch of OG memes" } },
    { mint: "x", name: "Coinbase Fan", symbol: "CB", description: "coinbase listing news" },
  ];
  const ok = checkGroupLine({ same_story: [1, 2, 3, 3, 9], line: GROUP_LINE }, coins);
  assert.deepEqual(ok, { line: GROUP_LINE, mints: ["ms", "ps", "mi"], why: null });
  const why = (same, line) => checkGroupLine({ same_story: same, line }, coins).why;
  assert.equal(why([1], GROUP_LINE), "same_story");
  assert.equal(why([], NO_LINE), "same_story");
  assert.equal(why([1, 2], NO_LINE), "empty");
  assert.equal(why([2, 3], { subject: "EXRDEV", happened: "Stock pairings removed", keys: [] }), "handle");
  assert.equal(why([1, 2], { subject: "Stock pairings", happened: "Removed by Coinbase", keys: [] }), "ungrounded", "Coinbase is only in a coin outside same_story");
  assert.equal(why([1, 2, 4], { subject: "Stock pairings", happened: "Removed by Coinbase", keys: [] }), null);
  assert.equal(why([1, 2], { subject: "Stock", happened: "A frog wearing sunglasses drawn in neon pink", keys: [] }), "visual");
  assert.equal(checkGroupLine(null, coins).why, "missing");
});

test("spend: both engines write one day row under one cap; the careful engine stops at its share and first reads go on", async () => {
  const clock = fakeClock(T0 * 1000), store = new MemoryTagStore();
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => none(c.n)), { group: req.output_config.format.schema === REPLY_SCHEMA_BATCH ? { same_story: [], line: NO_LINE } : undefined, usage: { input_tokens: 2000, output_tokens: 300 } }));
  const careful = new TagEngine({ store, model: CAREFUL, price: { inUsdPerM: 3, outUsdPerM: 15 }, clientFactory: client, dailyUsd: 1, perMin: 600, share: { usd: 0.5 }, now: clock.now, log: quiet });
  const quick = new TagEngine({ store, model: DEFAULT_MODEL, clientFactory: client, dailyUsd: 1, perMin: 600, quick: true, now: clock.now, log: quiet });
  const coin = (m) => ({ mint: m, name: m, symbol: m.toUpperCase(), description: "says what it is about", asks: 0 });
  const day = new Date(clock.t).toISOString().slice(0, 10);
  assert.equal((await quick.tag([coin("q1"), coin("q2")])).ok, true);
  clock.t += 1000;
  assert.equal((await careful.tag([{ ...coin("c1"), careful: true, prevId: null }])).ok, true);
  const real = costOf({ input_tokens: 2000, output_tokens: 300 }, { inUsdPerM: 3, outUsdPerM: 15 }) + costOf({ input_tokens: 2000, output_tokens: 300 }, PRICES[DEFAULT_MODEL]);
  assert.ok(Math.abs(store.spendGet(day).usd - real) < 1e-9, "one row: both engines");
  assert.equal(store.spendGet(day).requests, 2);
  assert.ok(Math.abs(store.spendGet(shareDayKey(day)).usd - careful.stats.usd) < 1e-9, "the careful share's own row");
  assert.equal(store.spendGet(shareDayKey(day)).requests, 1);
  // a share that cannot hold the worst case of another request: refused, first reads go on
  careful.share.usd = careful.shareSpent().usd + 0.001;
  clock.t += 1000;
  assert.deepEqual(await careful.tag([{ ...coin("c2"), careful: true, prevId: null }]), { ok: false, why: "share" });
  assert.deepEqual([careful.shareStopped(), careful.stats.shareStopped, careful.capped()], [true, 1, false]);
  assert.equal((await quick.tag([coin("q3")])).ok, true);
  // the day's cap refuses either engine
  const capped = new TagEngine({ store, model: DEFAULT_MODEL, clientFactory: client, dailyUsd: store.spendGet(day).usd, perMin: 600, quick: true, now: clock.now, log: quiet });
  clock.t += 1000;
  assert.deepEqual(await capped.tag([coin("q4")]), { ok: false, why: "capped" });
  // the next UTC day starts both over (the share's own row too)
  careful.share.usd = 0.5;
  clock.t += 86_400_000;
  assert.equal(careful.shareStopped(), false);
  assert.equal((await careful.tag([{ ...coin("c2"), careful: true, prevId: null }])).ok, true);
  assert.equal(priceOf(DEFAULT_MODEL), PRICES[DEFAULT_MODEL]);
});

test("a cut-off batched reply steps the batch down: the coins go again five at a time", async () => {
  const model = fakeModel(), mints = [];
  for (let i = 1; i <= 12; i++) mints.push(model.add(`c${i}`));
  const client = fakeClient((req, n) => (n === 1 ? reply([], { stop: "max_tokens" }) : reply(sentCoins(req).map((c) => none(c.n)), { group: { same_story: [], line: NO_LINE } })));
  const { t, clock } = tagger({ client, model });
  t.cards([{ key: "k", mints, lead: null }]);
  for (const m of mints) t.offer(m, 30, { hot: true });
  clock.t += 1000;
  await t.pump();
  assert.equal(sentCoins(client.calls[0]).length, 12);
  for (let i = 0; i < 4; i++) { clock.t += 60_000; await t.pump(); }
  assert.deepEqual(client.calls.slice(1).map((r) => sentCoins(r).length), [5, 5, 2]);
  assert.equal(t.snapshot().batch.cutOff, 1);
  t.stop();
});

test("careful reads: a lead keeps its quick tag (its line, refs and picture flag are stored, quick cleared), a quick 'none' may be tagged; leads of two cards go in one request; a busy page coin waits its window; once each", async () => {
  const model = fakeModel();
  for (const m of ["a", "b", "c", "d"]) model.add(m);
  let carefulAnswer = null;
  const client = fakeClient((req) => {
    const cs = sentCoins(req);
    if (req.model === CAREFUL) return reply(cs.map((c) => carefulAnswer(c)), { usage: { input_tokens: 3000, output_tokens: 400 } });
    return reply(cs.map((c) => (c.symbol === "A" || c.symbol === "B" ? fresh(c.n, "first story") : none(c.n))), { group: { same_story: [], line: NO_LINE } });
  });
  const { t, clock, db } = tagger({ client, model });
  t.cards([{ key: "k", mints: ["a", "b", "c", "d"], lead: null }]);
  for (const m of ["a", "b", "c", "d"]) t.offer(m, 30, { hot: true });
  clock.t += 1000;
  await t.pump();
  assert.deepEqual(["a", "b", "c", "d"].map((m) => db.tagGet(m).quick), [true, true, true, true]);
  const nid = db.tagGet("a").narrativeId;
  // the page's leads: a (tagged) and c (none), once they have led their cards CAREFUL_LEAD_S
  const leads = () => t.cards([{ key: "k", mints: ["a", "b", "c", "d"], lead: "a", buyers: 20 }, { key: "k2", mints: ["c"], lead: "c", buyers: 20 }]);
  leads(); clock.t += CAREFUL_LEAD_S * 1000; leads();
  assert.equal(t.snapshot().careful.waiting, 2);
  carefulAnswer = (c) => (c.symbol === "A" ? fresh(c.n, "another story", "other", { subject: "First story", happened: "Coin about what it is about", keys: [] }) : fresh(c.n, "third story"));
  clock.t += 1000; await t.pump();
  assert.equal(client.calls.filter((r) => r.model === CAREFUL).length, 0, "two coins wait to fill");
  clock.t += CAREFUL_WAIT_MS; await t.pump();
  const careReqs = client.calls.filter((r) => r.model === CAREFUL);
  assert.equal(careReqs.length, 1, "the two leads in one request");
  assert.deepEqual(sentCoins(careReqs[0]).map((c) => c.symbol).sort(), ["A", "C"]);
  assert.equal(careReqs[0].system[0].text, SYSTEM_TEXT, "the careful request is today's request");
  assert.equal(between(careReqs[0], "group"), null);
  const a = db.tagGet("a");
  assert.deepEqual([a.narrativeId, a.quick, a.model], [nid, undefined, "claude-haiku-5-5"], "a re-read never moves a coin between stories; quick cleared");
  assert.equal(t.tagOf("a").title, "first story");
  const c = db.tagGet("c");
  assert.deepEqual([c.quick, t.tagOf("c")?.title], [undefined, "third story"], "a quick none may be tagged by the careful read");
  let h = t.snapshot();
  assert.deepEqual([h.careful.requests, h.careful.coins, h.careful.changedOnCareful, h.careful.leads, h.careful.waiting, h.careful.coinsPerRequest], [1, 2, 2, 2, 0, 2]);
  assert.ok(h.careful.usdPerCoin > 0 && h.careful.shareUsd === 0.5);
  // once each: a lead offered again is not read again (counted once as skipped)
  leads();
  assert.equal(t.snapshot().careful.skipped, 0, "off the page for over CAREFUL_LEAD_S: they lead anew");
  clock.t += CAREFUL_LEAD_S * 1000; leads(); leads();
  assert.deepEqual([t.snapshot().careful.waiting, t.snapshot().careful.skipped], [0, 2]);
  // busy: b, a page coin, with 25+ buyers in the last 30 minutes, counted 30 minutes (and AFTER_S) after its quick read
  const read = db.tagGet("b").at * 1000;
  t.offer("b", 40, { hot: true, recent: 40 });
  assert.equal(t.snapshot().careful.waiting, 0, "too soon");
  clock.t = read + CAREFUL_WINDOW_S * 1000;
  t.offer("b", 40, { hot: true, recent: 24 });
  assert.equal(t.snapshot().careful.waiting, 0, "too few buyers in the window");
  t.offer("b", 40, { recent: 40 });
  assert.equal(t.snapshot().careful.waiting, 0, "not on the page");
  t.offer("b", 40, { hot: true });
  assert.equal(t.snapshot().careful.waiting, 0, "no window count");
  t.offer("b", 40, { hot: true, recent: 40 });
  h = t.snapshot();
  assert.deepEqual([h.careful.waiting, h.careful.busy, h.careful.qualified], [1, 1, { lead: 2, busy: 1 }]);
  carefulAnswer = (x) => existing(x.n, nid);
  clock.t += CAREFUL_WAIT_MS; await t.pump();
  assert.equal(db.tagGet("b").quick, undefined);
  assert.equal(t.snapshot().careful.changedOnCareful, 2, "the same narrative: not counted as changed");
  t.stop(); db.close();
});

test("careful reads stop at their share in the queue too, and first reads go on", async () => {
  const model = fakeModel();
  for (const m of ["a", "b", "c"]) model.add(m);
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => fresh(c.n, "a story")), req.model === CAREFUL ? {} : { group: { same_story: [], line: NO_LINE } }));
  // a share too small for one careful request
  const { t, clock, db } = tagger({ client, model, batch: { ...BATCH_ON, carefulShare: 0.001 } });
  t.cards([{ key: "k", mints: ["a", "b"], lead: null }]);
  t.offer("a", 30, { hot: true }); t.offer("b", 30, { hot: true });
  clock.t += 1000; await t.pump();
  t.cards([{ key: "k", mints: ["a", "b"], lead: "a", buyers: 20 }]); clock.t += CAREFUL_LEAD_S * 1000; t.cards([{ key: "k", mints: ["a", "b"], lead: "a", buyers: 20 }]);
  t.offer("c", 30, { hot: true });
  clock.t += CAREFUL_WAIT_MS; await t.pump();
  assert.equal(client.calls.filter((r) => r.model === CAREFUL).length, 0);
  assert.equal(db.tagGet("c").quick, true, "first reads went on");
  const h = t.snapshot();
  assert.deepEqual([h.careful.capStopped >= 1, h.careful.stopped, h.careful.waiting], [true, true, 1]);
  t.stop(); db.close();
});

test("named things on: the batched request asks for refs with the larger allowance and the refs schema with the group", () => {
  const coins = [{ mint: "x", name: "X", symbol: "X", description: "about x" }, { mint: "y", name: "Y", symbol: "Y", description: "about y" }];
  const req = buildRequest({ coins, refs: true, batch: { hint: { word: "x", coins: 2 }, page: ["one", "two <b>"] } });
  assert.equal(req.max_tokens, OUT_BASE_BATCH + OUT_PER_COIN_BATCH_REFS * 2);
  assert.equal(req.output_config.format.schema, REPLY_SCHEMA_BATCH_REFS);
  assert.ok(REPLY_SCHEMA_BATCH_REFS.required.includes("group") && REPLY_SCHEMA_BATCH_REFS.properties.coins.items.required.includes("refs"));
  const t = userText(req.messages[0]);
  assert.ok(t.indexOf("</things>") < t.indexOf("<page_stories>") && t.indexOf("</group>") < t.indexOf("<coins>"));
  assert.equal(between(req, "page_stories"), "one\ntwo b", "titles are cleaned data: no angle brackets");
  assert.ok(CAREFUL_BATCH === 5);
});

// ---------------------------------------------------------------- careful reads: the allowance, cut-offs, lines, health
test("a careful request gets a batched read's allowance a coin (the old one was cut off); plain and batched requests are unchanged", () => {
  const coins = [{ mint: "x", name: "X", symbol: "X", description: "about x", careful: true }, { mint: "y", name: "Y", symbol: "Y", description: "about y", careful: true }];
  assert.equal(buildRequest({ coins, careful: true }).max_tokens, OUT_BASE + OUT_PER_COIN_BATCH * 2);
  assert.equal(buildRequest({ coins, careful: true, refs: true }).max_tokens, OUT_BASE + OUT_PER_COIN_BATCH_REFS * 2);
  assert.equal(buildRequest({ coins }).max_tokens, OUT_BASE + OUT_PER_COIN * 2, "not careful: as it was");
  assert.equal(buildRequest({ coins, refs: true }).max_tokens, OUT_BASE + OUT_PER_COIN_REFS * 2);
  assert.equal(buildRequest({ coins, careful: true, batch: { hint: null, page: [] } }).max_tokens, OUT_BASE_BATCH + OUT_PER_COIN_BATCH * 2, "a batch keeps its own");
});

/** Two coins quick-read under "first story" with a checked line, then both in line for a careful read of one card. */
async function carefulScene(carefulAnswer, { dailyUsd = 1 } = {}) {
  const model = fakeModel();
  for (const m of ["a", "b"]) model.add(m, { description: "a pygmy hippo named Moo Deng went viral at the zoo" });
  // as stored: checked, with the text it stands on
  const QUICK_LINE = { subject: "Moo Deng", happened: "Pygmy hippo named Moo Deng went viral at the zoo", keys: [], source: "description" };
  const client = fakeClient((req, n) => {
    const cs = sentCoins(req);
    if (req.model === CAREFUL) return carefulAnswer(cs, n);
    return reply(cs.map((c) => fresh(c.n, "first story", "other", QUICK_LINE)), { group: { same_story: [], line: NO_LINE } });
  });
  const w = tagger({ client, model, dailyUsd });
  w.t.cards([{ key: "k", mints: ["a", "b"], lead: null }]);
  for (const m of ["a", "b"]) w.t.offer(m, 30, { hot: true });
  w.clock.t += 1000;
  await w.t.pump();
  assert.deepEqual(["a", "b"].map((m) => [w.db.tagGet(m).quick, w.db.tagGet(m).line]), [[true, QUICK_LINE], [true, QUICK_LINE]], "both quick-read with a checked line");
  for (const m of ["a", "b"]) assert.equal(w.t.careful(m, { lead: true, group: "k" }), true);
  return { ...w, client, QUICK_LINE };
}
const carefulReqs = (client) => client.calls.filter((r) => r.model === CAREFUL);

test("careful reads: a cut-off reply for several coins sends each once more alone; one cut off alone keeps its quick answer for good; health counts both", async () => {
  const w = await carefulScene((cs, n) => {
    if (cs.length > 1) return reply([], { stop: "max_tokens" });
    if (cs[0].symbol === "B") return reply([], { stop: "max_tokens" });
    return reply(cs.map((c) => existing(c.n, 1)));
  });
  w.clock.t += CAREFUL_WAIT_MS; await w.t.pump();
  assert.deepEqual(carefulReqs(w.client).map((r) => sentCoins(r).length), [2]);
  let h = w.t.snapshot().careful;
  assert.deepEqual([h.cutOff, h.malformed, h.retriedAlone, h.missed, h.waiting], [1, 1, 2, 0, 2], "both back in line, to go alone");
  for (let i = 0; i < 4; i++) { w.clock.t += 31 * 60_000; await w.t.pump(); }
  assert.deepEqual(carefulReqs(w.client).map((r) => sentCoins(r).map((c) => c.symbol)), [["A", "B"], ["A"], ["B"]], "each once more, alone");
  h = w.t.snapshot().careful;
  assert.deepEqual([h.cutOff, h.retriedAlone, h.missed, h.waiting, h.coins], [2, 2, 1, 0, 1]);
  assert.equal(w.db.tagGet("a").quick, undefined, "A was read carefully");
  const b = w.db.tagGet("b");
  assert.deepEqual([b.quick, b.narrativeId, b.line], [undefined, w.db.tagGet("a").narrativeId, w.QUICK_LINE], "B, cut off alone, keeps its quick answer, stored as no longer waiting for a careful read");
  // a restart forgets `cared`: B is still turned away (the store says it was tried), and nothing is sent
  w.t.cared = new Map(); w.t.cache.delete("b");
  assert.equal(w.t.careful("b", { buyers: 99, group: "k" }), false);
  w.clock.t += CAREFUL_WAIT_MS; await w.t.pump();
  assert.equal(carefulReqs(w.client).length, 3);
  w.t.stop(); w.db.close();
});

test("careful reads: a coin the careful reply leaves out is stored as tried, so a restart does not send it again", async () => {
  // the careful reply answers A only
  const w = await carefulScene((cs) => reply(cs.filter((c) => c.symbol === "A").map((c) => existing(c.n, 1))));
  w.clock.t += CAREFUL_WAIT_MS; await w.t.pump();
  assert.deepEqual(carefulReqs(w.client).map((r) => sentCoins(r).length), [2]);
  assert.equal(w.t.snapshot().careful.missed, 1);
  assert.deepEqual([w.db.tagGet("b").quick, w.db.tagGet("b").line], [undefined, w.QUICK_LINE], "B keeps its quick answer, quick cleared");
  w.t.cared = new Map(); w.t.cache.delete("b"); w.t.cache.delete("a");
  assert.deepEqual([w.t.careful("a", { buyers: 99 }), w.t.careful("b", { buyers: 99 })], [false, false], "after a restart neither goes again");
  w.t.stop(); w.db.close();
});

test("careful reads: a quick line that passed stays when the careful reply states none or fails the checks; a careful line that passes replaces it", async () => {
  const PIC = { subject: "Moo Deng", happened: "A frog wearing sunglasses drawn in neon pink", keys: [] };
  const NEW = { subject: "Moo Deng", happened: "The pygmy hippo went viral", keys: [] };
  const w = await carefulScene((cs) => reply(cs.map((c) => ({ ...existing(c.n, 1), line: c.symbol === "A" ? NO_LINE : PIC }))));
  w.clock.t += CAREFUL_WAIT_MS; await w.t.pump();
  for (const m of ["a", "b"]) {
    const s = w.db.tagGet(m);
    assert.deepEqual([s.quick, s.line], [undefined, w.QUICK_LINE], `${m}: read carefully, the quick line kept`);
    assert.deepEqual(w.t.storyLineOf(m).line, w.QUICK_LINE);
  }
  assert.equal(w.t.snapshot().careful.linesKept, 2);
  // a careful line that passes takes the place of the quick one
  const v = await carefulScene((cs) => reply(cs.map((c) => ({ ...existing(c.n, 1), line: NEW }))));
  v.clock.t += CAREFUL_WAIT_MS; await v.t.pump();
  assert.deepEqual(["a", "b"].map((m) => v.db.tagGet(m).line), [{ ...NEW, source: "description" }, { ...NEW, source: "description" }]);
  assert.equal(v.t.snapshot().careful.linesKept, 0);
  w.t.stop(); w.db.close(); v.t.stop(); v.db.close();
});

test("careful reads: a quick line of an older version still shown (COIN_LINE_SHOWN) stays when the careful reply states none, stored under the current version", async () => {
  const w = await carefulScene((cs) => reply(cs.map((c) => ({ ...existing(c.n, 1), line: NO_LINE }))));
  for (const m of ["a", "b"]) w.t.cache.get(m).lineV = m === "a" ? 3 : 2; // a: v3, still shown; b: v2, not shown
  w.clock.t += CAREFUL_WAIT_MS; await w.t.pump();
  assert.deepEqual([w.db.tagGet("a").line, w.db.tagGet("a").lineV], [w.QUICK_LINE, 4], "a: its shown line kept");
  assert.deepEqual([w.db.tagGet("b").line, w.db.tagGet("b").lineV], [null, 4], "b: nothing to keep");
  assert.equal(w.t.snapshot().careful.linesKept, 1);
  w.t.stop(); w.db.close();
});

test("health `capped` is the first reads' engine: the day's cap refusing quick reads shows although the careful engine never tried", async () => {
  const w = await carefulScene((cs) => reply(cs.map((c) => existing(c.n, 1))));
  // the careful share spent (the careful engine stops without being refused by the cap), then the day's cap reached
  w.t.engine.share.usd = 0;
  assert.deepEqual(await w.t.engine.tag([{ mint: "z", name: "Z", symbol: "Z", description: "about z", asks: 0, careful: true, prevId: null }]), { ok: false, why: "share" });
  assert.equal(w.t.engine.shareStopped(), true);
  w.t.engine.dailyUsd = w.t.quick.dailyUsd = w.t.quick.spent().usd;
  w.model.add("c");
  w.t.offer("c", 30, { hot: true });
  w.clock.t += BATCH_FILL_MS + 1000; await w.t.pump();
  assert.equal(w.t.quick.capped(), true);
  assert.equal(w.t.engine.capped(), false, "the careful engine was never refused for the cap");
  const h = w.t.snapshot();
  assert.deepEqual([h.capped, w.t.pageStats().capped, h.careful.capped], [true, true, false]);
  w.t.stop(); w.db.close();
});

// ---------------------------------------------------------------- careful reads: grouping, fill wait, once, triggers
/** `mints` quick-read under "first story" (one batched request), the careful model answering each with that narrative. */
async function quickRead(mints, { batch = BATCH_ON } = {}) {
  const model = fakeModel();
  for (const m of mints) model.add(m);
  let nid = null;
  const client = fakeClient((req) => {
    const cs = sentCoins(req);
    if (req.model === CAREFUL) return reply(cs.map((c) => existing(c.n, nid)));
    return reply(cs.map((c) => fresh(c.n, "first story")), { group: { same_story: [], line: NO_LINE } });
  });
  const w = tagger({ client, model, batch });
  for (const m of mints) w.t.offer(m, 30, { hot: true });
  w.clock.t += BATCH_FILL_MS + 1000;
  await w.t.pump();
  nid = w.db.tagGet(mints[0]).narrativeId;
  assert.ok(mints.every((m) => w.db.tagGet(m)?.quick), "all quick-read");
  return { ...w, client, nid };
}

test("careful requests: up to CAREFUL_BATCH coins of one card, filled with whole cards up to CAREFUL_FILL; the rest waits to fill", async () => {
  const k1 = ["a1", "a2", "a3", "a4", "a5", "a6"], k2 = ["b1", "b2", "b3"], k3 = ["c1", "c2"];
  const w = await quickRead([...k1, ...k2, ...k3]);
  for (const m of k1) assert.equal(w.t.careful(m, { buyers: 50, group: "k1" }), true);
  for (const m of k2) w.t.careful(m, { buyers: 40, group: "k2" });
  for (const m of k3) w.t.careful(m, { buyers: 30, group: "k3" });
  await w.t.pump();
  const reqs = carefulReqs(w.client).map((r) => sentCoins(r).map((c) => c.symbol));
  assert.deepEqual(reqs, [["A1", "A2", "A3", "A4", "A5", "B1", "B2", "B3"]], "five of k1 (its card has five waiting: it goes at once), then k2 whole");
  assert.equal(CAREFUL_BATCH + k2.length, CAREFUL_FILL);
  // a6, c1, c2 left: three wait CAREFUL_FILL_MS, then go together (k3 does not split)
  w.clock.t += CAREFUL_FILL_MS - 1000; await w.t.pump();
  assert.equal(carefulReqs(w.client).length, 1);
  w.clock.t += 1000; await w.t.pump();
  assert.deepEqual(carefulReqs(w.client).slice(1).map((r) => sentCoins(r).map((c) => c.symbol)), [["A6", "C1", "C2"]]);
  const h = w.t.snapshot().careful;
  assert.deepEqual([h.requests, h.coins, h.coinsPerRequest, h.waiting, h.qualified], [2, 11, 5.5, 0, { lead: 0, busy: 11 }]);
  w.t.stop(); w.db.close();
});

test("careful requests: never more than CAREFUL_BATCH coins of one card; a card with more waiting is not split into a fill", async () => {
  const k1 = ["a1", "a2", "a3", "a4", "a5", "a6", "a7"], k2 = ["b1", "b2"];
  const w = await quickRead([...k1, ...k2]);
  for (const m of k1) w.t.careful(m, { buyers: 50, group: "k1" });
  for (const m of k2) w.t.careful(m, { buyers: 40, group: "k2" });
  await w.t.pump();
  assert.deepEqual(carefulReqs(w.client).map((r) => sentCoins(r).map((c) => c.symbol)), [["A1", "A2", "A3", "A4", "A5", "B1", "B2"]], "five of k1, its other two not taken along; k2 fills whole");
  w.t.stop(); w.db.close();
  // the first coin's card is small; a card with more than CAREFUL_BATCH waiting does not fill it, it gets its own request
  const j1 = ["c1", "c2"], j2 = ["d1", "d2", "d3", "d4", "d5", "d6"];
  const v = await quickRead([...j1, ...j2]);
  for (const m of j1) v.t.careful(m, { buyers: 50, group: "j1" });
  for (const m of j2) v.t.careful(m, { buyers: 40, group: "j2" });
  await v.t.pump();
  v.clock.t += 1000; await v.t.pump();
  const reqs = carefulReqs(v.client).map((r) => sentCoins(r).map((c) => c.symbol));
  assert.deepEqual(reqs[0], ["C1", "C2"], "j2 (six waiting) is not cut down to fill");
  for (const r of reqs) {
    const per = new Map();
    for (const s of r) per.set(s[0], (per.get(s[0]) ?? 0) + 1);
    assert.ok([...per.values()].every((n) => n <= CAREFUL_BATCH), `at most ${CAREFUL_BATCH} of one card: ${r}`);
  }
  assert.deepEqual(reqs.slice(1), [["D1", "D2", "D3", "D4", "D5"]], "j2's own request: five, the sixth waits");
  assert.equal(v.t.snapshot().careful.waiting, 1);
  v.t.stop(); v.db.close();
});

test("careful fill wait: one coin waits CAREFUL_WAIT_MS unless more come; CAREFUL_FILL go at once", async () => {
  const mints = Array.from({ length: 10 }, (_, i) => `m${i}`);
  const w = await quickRead(mints);
  w.t.careful("m0", { buyers: 30 });
  for (const dt of [1000, CAREFUL_FILL_MS, 60_000]) { w.clock.t += dt; await w.t.pump(); }
  assert.equal(carefulReqs(w.client).length, 0, "one coin waits");
  // two more due: three wait, the oldest past CAREFUL_FILL_MS: they go together
  w.t.careful("m1", { buyers: 30 }); w.t.careful("m2", { buyers: 30 });
  await w.t.pump();
  assert.deepEqual(carefulReqs(w.client).map((r) => sentCoins(r).length), [3]);
  // a lone coin goes after CAREFUL_WAIT_MS
  w.t.careful("m3", { buyers: 30 });
  w.clock.t += CAREFUL_WAIT_MS - 1000; await w.t.pump();
  assert.equal(carefulReqs(w.client).length, 1);
  w.clock.t += 1000; await w.t.pump();
  assert.deepEqual(carefulReqs(w.client).map((r) => sentCoins(r).length), [3, 1]);
  // CAREFUL_FILL coins of no card go at once, the ninth waits
  for (let i = 4; i < 10; i++) w.t.careful(mints[i], { buyers: 30 });
  w.clock.t += 1000; await w.t.pump();
  assert.equal(carefulReqs(w.client).length, 2, "six wait (oldest under CAREFUL_FILL_MS)");
  w.t.stop(); w.db.close();
  const v = await quickRead(mints);
  for (const m of mints.slice(0, 9)) v.t.careful(m, { buyers: 30 });
  await v.t.pump();
  assert.deepEqual(carefulReqs(v.client).map((r) => sentCoins(r).length), [CAREFUL_FILL]);
  assert.equal(v.t.snapshot().careful.waiting, 1);
  v.t.stop(); v.db.close();
});

test("careful reads once: a coin read carefully is turned away (counted once) until a later quick read files it under another narrative", async () => {
  const w = await quickRead(["a"]);
  w.t.careful("a", { buyers: 30 });
  w.clock.t += CAREFUL_WAIT_MS; await w.t.pump();
  assert.equal(carefulReqs(w.client).length, 1);
  assert.equal(w.db.tagGet("a").quick, undefined);
  for (let i = 0; i < 3; i++) assert.equal(w.t.careful("a", { buyers: 99 }), false);
  assert.equal(w.t.snapshot().careful.skipped, 1, "counted once");
  // a quick read under the same narrative again (e.g. re-asked): still not read again
  const row = (id) => w.db.tagSet({ mint: "a", narrativeId: id, at: Math.floor(w.clock.t / 1000), model: DEFAULT_MODEL, asks: 2, hadPost: false, quick: true });
  row(w.nid); w.t.cache.delete("a");
  assert.equal(w.t.careful("a", { buyers: 99 }), false);
  // under another narrative: read again
  row(null); w.t.cache.delete("a");
  assert.equal(w.t.careful("a", { buyers: 99 }), true, "its narrative changed (here to none)");
  w.t.stop(); w.db.close();
});

test("careful triggers: a lead needs CAREFUL_LEAD_S of leading (a new lead or a card gone that long starts over) and CAREFUL_LEAD_BUYERS; busy counts only page coins over the window after the read", async () => {
  const w = await quickRead(["a", "b", "c"], { batch: { ...BATCH_ON, carefulAfterS: 3600 } });
  const card = (lead, buyers = 20) => w.t.cards([{ key: "k", mints: ["a", "b", "c"], lead, buyers }]);
  const waiting = () => w.t.snapshot().careful.waiting;
  card("a"); w.clock.t += 200_000; card("b"); w.clock.t += 200_000; card("b");
  assert.equal(waiting(), 0, "b leads 200 s: a header that flips costs nothing");
  w.clock.t += 100_000; card("b", null);
  assert.equal(waiting(), 0, "no buyer count");
  card("b");
  assert.equal(waiting(), 1, "b led 300 s with 20 buyers");
  card("c"); w.clock.t += CAREFUL_LEAD_S * 1000 + 1; card("c");
  assert.equal(waiting(), 1, "the card unlisted longer than CAREFUL_LEAD_S: c starts over");
  // busy with NARRATIVE_CAREFUL_AFTER_S 3600 over the 30-minute window: the longer of the two
  const read = w.db.tagGet("a").at * 1000;
  w.clock.t = read + CAREFUL_WINDOW_S * 1000;
  w.t.offer("a", 60, { hot: true, recent: 60 });
  assert.equal(waiting(), 1, "under NARRATIVE_CAREFUL_AFTER_S");
  w.clock.t = read + 3600 * 1000;
  w.t.offer("a", 60, { recent: 60 });
  assert.equal(waiting(), 1, "off the page");
  w.t.offer("a", 60, { hot: true, recent: 60 });
  assert.equal(waiting(), 2);
  assert.deepEqual(w.t.snapshot().careful.qualified, { lead: 1, busy: 1 });
  w.t.stop(); w.db.close();
});
