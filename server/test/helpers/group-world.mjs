// A model in memory with the New list and its grouped coins (lib/group-rows.mjs) on a fake clock, for test/group-rows.test.mjs and
// the page's own check against this server (web/test/group-server.test.mts). No network and no chain.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { NewCoins } from "../../lib/new-coins.mjs";
import { OlderNames } from "../../lib/older-names.mjs";
import { GroupRows } from "../../lib/group-rows.mjs";
import { SameTicker } from "../../lib/same-ticker.mjs";
import { SpreadBook, reduceSpread, SPREAD_SQL } from "../../lib/wallet-spread.mjs";
import { Db } from "../../lib/db.mjs";
import { Model } from "../../lib/model.mjs";
import { createApp } from "../../lib/api.mjs";
import { EventHub } from "../../lib/events.mjs";
import { ImageCache } from "../../lib/meta.mjs";
import { PublicKey } from "../../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./tree.mjs";
import { fakeClock } from "./chain.mjs";

export const NOW = 1_797_252_060, M = 60, H = 3600, D = 86_400;
export const mintN = (i, fill = 6) => { const b = Buffer.alloc(32, fill); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
export const W = "FcbEAMqBvJVsfcFWDbED7geyBLR88ypcY88BoUSgmeT5";
export const WBTC = mintN(1, 9), USDC = mintN(2, 9), MCDX = mintN(3, 9), MSFTX = mintN(4, 9);

export function world({ groups = true, fees = {}, posts = null, ticks = false } = {}) {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100); model.wakeups.attach({ hub: { emit() {} } });
  if (posts) model.wakeups.narrative = { posts };
  const noted = [], peeked = [], reads = [], q = db.db.prepare(SPREAD_SQL);
  model.coinRows.attach({ facts: { rewards: { note: (m) => noted.push([...m]), rewardOf: (m) => fees[m] ?? null, peek: async (m) => { peeked.push([...m]); } }, book: null } });
  const older = new OlderNames({ model, now: clock.now, log: quiet }), nc = new NewCoins({ model, older, now: clock.now, log: quiet });
  const w = { clock, db, model, older, nc, noted, peeked, reads, hang: null, broken: false };
  // the worker's side: the same statement over the same rows; it is the only place that reads a coin's trades
  const reader = { read: async (mint, since) => { reads.push(mint); if (w.hang) await w.hang; if (w.broken) throw new Error("broken"); return reduceSpread(q.all(mint, since)); } };
  w.book = new SpreadBook({ reader, now: clock.now, log: quiet });
  if (groups) w.g = nc.groups = new GroupRows({ model, older, spreads: w.book, now: clock.now, log: quiet });
  if (groups && ticks) w.t = w.g.ticks = new SameTicker({ model, now: clock.now, log: quiet }); // SAME_TICKER=on
  let seq = 0;
  w.nowS = () => Math.floor(clock.t / 1000);
  for (const [m, symbol, name] of [[WBTC, "WBTC", "Wrapped BTC (Wormhole)"], [USDC, "USDC", "USD Coin"], [MCDX, "MCDx", "McDonald's xStock"], [MSFTX, "MSFTx", "Microsoft xStock"]]) model.setMint({ mint: m, decimals: 6, tokenProgram: T22, name, symbol, uri: null, onchainAt: 1 });
  w.coin = (i, name, { age = 600, cap = 10_000, quote = null, dated = true, twitter = null, symbol = "T" + i, image = `https://ipfs.io/ipfs/img${i}`, extra = {} } = {}) => {
    const mint = mintN(i), vq = String(Math.round(((cap / 1e9) * 1073e6 / 100) * 1e9));
    model.upsertCoin({ mint, curve: `C_${i}`, depth: 0, quoteMint: quote, ...base, virtualTokenReserves: "1073000000000000", virtualQuoteReserves: vq, tokenTotalSupply: "1000000000000000", createdAt: dated ? w.nowS() - age : null, launcher: W, creator: W, tracked: true, ...extra });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name, symbol, uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image, description: null, twitter, telegram: null, website: null, fetchedAt: 1, ok: true });
    return mint;
  };
  w.trade = (mint, usd, { ago = 8, user = `u${seq}`, isBuy = true, cap = 10_000 } = {}) => model.recordTrade({ sig: `S${seq++}`, mint, idx: 0, slot: 1, time: w.nowS() - ago, isBuy, user, baseAmount: "1000000", quoteAmount: "1", priceQuote: cap / 1e9 / 100, priceUsd: cap / 1e9, valueUsd: usd });
  /** `usd` of volume from `n` buyers, `t3` % of it from three of them. */
  w.vol = (mint, usd, t3, n, o = {}) => {
    const top = (usd * t3) / 100;
    if (n <= 3) { for (let i = 0; i < n; i++) w.trade(mint, usd / n, { ...o, user: `b${i}` }); return mint; }
    for (let i = 0; i < 3; i++) w.trade(mint, top / 3, { ...o, user: `b${i}` });
    for (let i = 3; i < n; i++) w.trade(mint, (usd - top) / (n - 3), { ...o, user: `b${i}` });
    return mint;
  };
  /** A coin with its 24 h figures. */
  w.put = (i, name, { age, cap, v = 0, t3 = 0, b = 0, ago, ...o }) => { const m = w.coin(i, name, { age, cap, ...o }); if (v) w.vol(m, v, t3, b, { cap, ago }); return m; };
  w.body = async (s = 31) => { clock.t += s * 1000; return nc.serve(); };
  w.card = async (name, s) => { const b = await w.body(s), c = b.cards.find((x) => x.coins.some((r) => r.name === name)); assert.ok(c, name); return c; };
  w.close = async () => { nc.stop(); model.wakeups.narrative = null; model.wakeups.stop(); db.close(); };
  return w;
}

/** The app over a world, on a free port of this machine. */
export async function http(w) {
  const dir = mkdtempSync(join(tmpdir(), "spore-grp-")), hub = new EventHub({ heartbeatMs: 60_000 });
  const app = createApp({ model: w.model, indexer: { fetchCoin: async () => null, snapshot: () => ({ phase: "test" }) }, rpc: { call: async () => { throw new Error("no chain in this test"); } }, hub, images: new ImageCache(dir), meta: null, platformWallet: PLATFORM, splitBps: [5000, 2500, 1000, 1500], distDir: null, log: quiet, now: w.clock.now, newCoins: w.nc });
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); }), url = `http://127.0.0.1:${server.address().port}`;
  return { get: (p, headers = {}) => fetch(url + p, { headers }), close: async () => { await new Promise((r) => server.close(r)); hub.close(); rmSync(dir, { recursive: true, force: true }); } };
}
