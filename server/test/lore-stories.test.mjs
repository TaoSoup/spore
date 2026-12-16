// LORE_FALLBACK on the Discover stories (lib/coinrows.mjs #loreRow, #loreNoteCard): a coin whose line only stands in for
// a story ("Not read yet: its picture and post") takes the lore ladder; a side-fact quote never heads; off is the body as
// before, shadow too (health `lore` counts), on sends the lore. A fake clock and sqlite in memory. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUCKET_S, BASE_BUCKETS } from "../lib/wakeups.mjs";
import { Narrative } from "../lib/narrative.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { createApp } from "../lib/api.mjs";
import { EventHub } from "../lib/events.mjs";
import { ImageCache } from "../lib/meta.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

const B = BUCKET_S, DAY = 86_400, NOW = 1_770_000_000, K0 = NOW / B, OLD = NOW - 2 * DAY;
const mintN = (i, fill = 6) => { const b = Buffer.alloc(32, fill); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
const idAt = (s, n = 0) => String(((BigInt(s * 1000) - 1288834974657n) << 22n) + BigInt(n));

async function run(mode, { quotedOnly = false } = {}) {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100);
  model.wakeups.firstK = K0 - BASE_BUCKETS - 100;
  model.wakeups.attach({ hub: { emit() {} } });
  if (mode) model.coinRows.setLore(mode);
  let seq = 0;
  const coin = (mint, symbol, { description = null, twitter = null } = {}) => {
    model.upsertCoin({ mint, curve: `C_${mint.slice(0, 8)}`, depth: 0, quoteMint: null, ...base, virtualQuoteReserves: "100000000000", createdAt: OLD, launcher: null, tracked: true });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name: `${symbol} coin`, symbol, uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img-${symbol}`, description, twitter, telegram: null, website: null, fetchedAt: 1, ok: true });
    return mint;
  };
  const trade = (mint, user, time) => model.recordTrade({ sig: `S${seq++}`, mint, idx: 0, slot: seq, time, isBuy: true, user, baseAmount: "1000", quoteAmount: "1", priceQuote: 1, priceUsd: 1e-5, valueUsd: 20 });
  const T0 = K0 * B, X = idAt(T0 - 600, 1);
  const H = [coin(mintN(10), "POH", { twitter: `https://x.com/anyone/status/${X}` }), coin(mintN(11), "HUMAN", { twitter: `https://x.com/anyone/status/${X}` })];
  const F = coin(mintN(12), "FREEFALL", { description: "spelt wrong mb" });
  for (let i = 0; i < 4; i++) trade(H[0], `a${i}`, T0 + 60 + i);
  for (let i = 0; i < 2; i++) trade(H[1], `b${i}`, T0 + 60 + i);
  trade(F, "f0", T0 + 61);
  // quotedOnly: the card's post (@Nigeloooooo) is only a link to @zoo's post, which tells a story
  const Q = idAt(T0 - 900, 2);
  const records = new Map(quotedOnly
    ? [[X, { id: X, state: "ok", handle: "Nigeloooooo", text: "https://t.co/abcdefghij", flagged: false }], [Q, { id: Q, state: "ok", handle: "zoo", text: "Cats took over the Senate today and passed a nap law", flagged: false }]]
    : [[X, { id: X, state: "ok", handle: "Nigeloooooo", text: "A new Captcha is going GIGA viral on X.\n\nPeople need to prove they are human.", flagged: false }]]);
  const peeked = [];
  const posts = { peek: (id) => { peeked.push(id); return records.get(id) ?? null; }, look: (id) => records.get(id) ?? null, canQueue: (id) => (records.has(id) ? "cached" : "ok"), want: () => "ok", state: () => "wait",
    linkOf: (id) => (quotedOnly && id === X ? { state: "ok", kind: "post", toId: Q, host: null } : { state: "none" }), snapshot: () => ({}), start() {}, stop() {} };
  model.wakeups.attach({ narrative: new Narrative({ model, posts, now: clock.now, log: quiet }) });
  clock.t = (T0 + 100) * 1000;
  const dir = mkdtempSync(join(tmpdir(), "spore-lore-"));
  const hub = new EventHub({ heartbeatMs: 60_000 });
  const app = createApp({ model, indexer: { fetchCoin: async () => null, snapshot: () => ({ phase: "test" }) }, rpc: { call: async () => { throw new Error("no chain"); } }, hub, images: new ImageCache(dir), meta: null, platformWallet: PLATFORM, splitBps: [5000, 2500, 1000, 1500], distDir: null, log: quiet, now: clock.now });
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const get = (p) => fetch(`http://127.0.0.1:${server.address().port}${p}`).then((r) => r.json());
  try {
    const stories = await get("/api/stories"), health = await get("/api/health");
    return { stories, lore: health.lore, X, F, Q, peeked };
  } finally { await new Promise((r) => server.close(r)); hub.close(); model.wakeups.stop(); db.close(); rmSync(dir, { recursive: true, force: true }); }
}

test("LORE_FALLBACK on the stories: off as before, shadow the same body with health counts, on the lore quote heads the card and a side fact heads nothing", async () => {
  const off = await run(null), sh = await run("shadow"), on = await run("on");
  const card = (r) => r.stories.cards.find((c) => c.key === r.X), loose = (r) => r.stories.loose.find((x) => x.mint === r.F);
  // off: the coins wait for a reader; the post's words are refused whole ("GIGA")
  assert.equal(card(off).line.happened, "Not read yet: what these coins say");
  assert.equal(card(off).coins[0].storyLine.happened, "Not read yet: its picture and post");
  assert.equal(loose(off).head.line.happened, "spelt wrong mb");
  assert.deepEqual(off.lore, { mode: "off", new: null, stories: null, last: [] });
  // shadow: the body as off (the build's time aside), counted in health
  const strip = (b) => JSON.stringify({ ...b, asOf: 0 });
  assert.equal(strip(sh.stories), strip(off.stories));
  assert.equal(sh.lore.mode, "shadow");
  assert.ok(sh.lore.stories.changed >= 2 && sh.lore.stories.sideFacts === 1, JSON.stringify(sh.lore.stories));
  assert.ok(sh.lore.last.some((x) => x.list === "stories" && x.key === sh.X && x.old === "POH coin: Not read yet: what these coins say" && x.new === "POH coin: … People need to prove they are human." && x.rung === "post"), JSON.stringify(sh.lore.last));
  // on: the lore heads the card, from the post, with its poster; the side fact stays on its row and heads nothing
  const l = card(on).line;
  assert.deepEqual([l.happened, l.quote, l.by, l.from, l.handle], ["… People need to prove they are human.", true, "server", "post", "Nigeloooooo"]);
  assert.deepEqual([loose(on).storyLine.happened, loose(on).storyLine.side, loose(on).head.line.happened], ["spelt wrong mb", true, "No story told"]);
  // the card's placeholder is gone; the coin alone now says plainly that it tells no story (its side fact was a quote)
  assert.deepEqual([on.lore.stories.changed, on.lore.stories.placeholdersBefore, on.lore.stories.placeholdersAfter, on.lore.stories.rungs.post, on.lore.stories.sideFacts], [2, 1, 1, 1, 1]);
});

test("LORE_FALLBACK on the stories: the post a card's post quotes never heads it (the card names its own post's poster under the header)", async () => {
  const on = await run("on", { quotedOnly: true }), sh = await run("shadow", { quotedOnly: true });
  const card = on.stories.cards.find((c) => c.key === on.X);
  assert.ok(card, "the card is listed");
  const said = JSON.stringify(on.stories);
  assert.equal(said.includes("Cats took over the Senate"), false, "@zoo's words are not put under @Nigeloooooo's post");
  assert.equal(on.lore.stories.rungs.quoted, 0);
  // shadow only counts: the quoted post is never read with peek (no touch, no cache move)
  assert.equal(sh.peeked.includes(sh.Q), false);
});
