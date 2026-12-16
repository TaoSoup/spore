// LORE_PAIR and LORE_SITE (the lore-headers design 2): the design's acceptance table ($TSZN priced in $AgenC, $nobody's
// site, $Ordynals' description), the pair rung's limits (quote assets, a parent with no words of its own, one hop), and
// both switches through a New build: off as before, shadow counted in health with the body unchanged, on sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NewCoins } from "../lib/new-coins.mjs";
import { CURVE_TOKENS } from "../lib/holder-book.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { loreLine, headerLine } from "../lib/coin-lines.mjs";
import { pairDenied, NO_STORY_TOLD, NO_STORY_TOLD_YET } from "../lib/lore.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

const NOW = 1_790_000_000;
const mintN = (i, fill = 7) => { const b = Buffer.alloc(32, fill); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
const AGENC_WORDS = "Privacy-preserving AI agent coordination protocol with ZK proofs on Solana.";
const NOBODY_SITE = "A pump.fun launchpad where every coin hires its own AI founder. It picks a market, researches it";

test("acceptance table, from stored facts: $TSZN gets $AgenC's words under its label; $nobody its site's; $Ordynals keeps its description", () => {
  const agenc = loreLine({ name: "AgenC", symbol: "AgenC", description: AGENC_WORDS }, { ownOnly: true });
  const pair = { mint: "AgenCmint", symbol: "AgenC", name: "AgenC", text: agenc.line.happened, count: 221 };
  const tszn = loreLine({ name: "Tetsuo szn", symbol: "TSZN", pair });
  assert.equal(tszn.line.happened, `Priced in $AgenC: “${AGENC_WORDS}”`);
  assert.deepEqual([tszn.rung, tszn.line.from, tszn.line.pair, tszn.line.count, tszn.line.quote, tszn.line.source], ["pair", "pair", { mint: "AgenCmint", symbol: "AgenC" }, 221, false, "name"]);
  assert.doesNotMatch(tszn.line.happened, /agent coin|launchpad|likely/i);
  // a quote asset or a parent with nothing of its own: no pair line (the coin says "No story told")
  for (const sym of ["PUMP", "USDC", "SOL", "WBTC", "HYPE", "NVDAx"]) assert.equal(pairDenied(sym), true, sym);
  assert.equal(pairDenied("AgenC"), false);
  assert.equal(pairDenied("OPENAI", "OpenAI Pre-IPO"), true);
  assert.equal(loreLine({ name: "AgenC", symbol: "AgenC" }, { ownOnly: true }), null, "$AgenC with no lore gives no pair line");
  assert.equal(loreLine({ name: "Tetsuo szn", symbol: "TSZN", pair: null }), null);
  // own words only, one hop: a parent's quoted post, filed line or pair line is never its lore
  assert.equal(loreLine({ name: "AgenC", symbol: "AgenC", quoted: "Cats took over the Senate today and passed a nap law", filedTitle: "AI agents", pair }, { ownOnly: true }), null);
  // a long parent text is cut to about 100 characters at a word
  const long = loreLine({ name: "T", symbol: "TSZN", pair: { ...pair, text: "An open protocol where autonomous agents coordinate private payments, share proofs and settle disputes on Solana without trusted parties." } });
  assert.match(long.line.happened, /^Priced in \$AgenC: “.{20,100}…”$/u);
  // $nobody: its site, labelled with the host
  const nobody = loreLine({ name: "nobody", symbol: "nobody", site: { text: NOBODY_SITE, host: "nobodyinc.app" } });
  assert.deepEqual([nobody.line.happened, nobody.rung, nobody.line.from, nobody.line.host, nobody.line.quote], ["A pump.fun launchpad where every coin hires its own AI founder.", "site", "site", "nobodyinc.app", true]);
  // site unreachable (no site text), bio off: nothing
  assert.equal(loreLine({ name: "nobody", symbol: "nobody", site: null }), null);
  // $Ordynals: the description rung wins over its site
  const ord = loreLine({ name: "Ordynals", symbol: "Ordynals", description: "Launch a coin that sweeps a Bitcoin floor.", site: { text: "Launch a numbered coin signed with post-quantum keys.", host: "ordynals.xyz" } });
  assert.deepEqual([ord.line.happened, ord.rung], ["Launch a coin that sweeps a Bitcoin floor.", "description"]);
  // the ladder's order: description, then site, then pair, then the narrative
  assert.equal(loreLine({ name: "x", symbol: "xx", site: { text: NOBODY_SITE, host: "a.app" }, pair, filedTitle: "AI" }).rung, "site");
  assert.equal(loreLine({ name: "x", symbol: "xx", pair, filedTitle: "AI" }).rung, "pair");
  // a Trending coin alone keeps what the page needs for the small print; a pair line never heads a card of several coins
  const one = headerLine([{ mint: "T", name: "Tetsuo szn", symbol: "TSZN", storyLine: tszn.line, tf: { buyers: 3 } }]);
  assert.deepEqual([one.mint, one.line.happened, one.line.from, one.line.pair, one.line.count, one.line.quote], [null, tszn.line.happened, "pair", { mint: "AgenCmint", symbol: "AgenC" }, 221, false]);
  const many = headerLine([{ mint: "T", name: "Tetsuo szn", symbol: "TSZN", storyLine: tszn.line, tf: { buyers: 3 } }, { mint: "U", name: "Other", symbol: "OTH", storyLine: { subject: "Other", happened: "No story yet", source: "name", by: "server" }, tf: { buyers: 1 } }]);
  assert.equal(many.mint, null);
  assert.doesNotMatch(many.line.happened, /Priced in/);
  // junk and sales copy never head from a site
  for (const t of ["The best memecoin on Solana.", "Vite + React + TS"]) assert.equal(loreLine({ name: "x", symbol: "xx", site: { text: t, host: "x.app" } }), null, t);
});

function world() {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100); model.wakeups.attach({ hub: { emit() {} } });
  const nc = new NewCoins({ model, gate: () => ({ watched: new Map() }), now: clock.now, log: quiet });
  let seq = 0;
  const coin = (mint, name, symbol, { age = 600, description = null, website = null, quoteMint = null, usd = 10_000, depth = 0, created = NOW - age } = {}) => {
    model.upsertCoin({ mint, curve: `C_${mint.slice(-8)}`, depth, quoteMint, ...base, virtualTokenReserves: String(CURVE_TOKENS), virtualQuoteReserves: String(Math.round(((usd / 1e9) * 1073e6 / 100) * 1e9)), tokenTotalSupply: "1000000000000000", createdAt: created, launcher: "L", creator: "L", tracked: true });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name, symbol, uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img${seq++}`, description, twitter: null, telegram: null, website, fetchedAt: 1, ok: true });
    return mint;
  };
  return { clock, db, model, nc, rows: model.coinRows, coin, body: async () => { clock.t += 6000; return nc.serve(); }, close: () => { model.wakeups.stop(); db.close(); } };
}
/** A stand-in for lib/site-meta.mjs SiteMeta: pages by url, the asks recorded. */
function reader(pages) {
  const asks = [];
  return { asks, look: (u) => pages.get(u) ?? null, pending: (u) => !pages.has(u), want: (u) => { asks.push(u); return pages.has(u) ? "cached" : "ok"; }, snapshot: () => ({ callsToday: 0 }) };
}

test("LORE_PAIR / LORE_SITE through a New build: off as before; shadow counted in health, the body unchanged; on sent", async () => {
  const AG = mintN(1), TS = mintN(2), NB = mintN(3), OR = mintN(4), PU = mintN(5), PK = mintN(6), PN = mintN(7);
  const pages = new Map([
    ["https://nobodyinc.app/", { url: "https://nobodyinc.app/", host: "nobodyinc.app", state: "ok", text: NOBODY_SITE, title: "nobody", siteName: null, fetchedAt: NOW, tries: 0, nextAt: NOW + 1 }],
    ["https://ordynals.xyz/", { url: "https://ordynals.xyz/", host: "ordynals.xyz", state: "ok", text: "Launch a numbered coin signed with post-quantum keys.", title: "Ordynals", siteName: null, fetchedAt: NOW, tries: 0, nextAt: NOW + 1 }],
  ]);
  const make = (lore, pair, site) => {
    const w = world(), rd = reader(pages);
    w.coin(AG, "AgenC", "AgenC", { age: 86_400 * 3, description: AGENC_WORDS, created: NOW - 86_400 * 3 });
    w.coin(PU, "Pump", "PUMP", { age: 86_400 * 3, description: "The pump.fun token that powers every launch here.", created: NOW - 86_400 * 3 });
    w.coin(TS, "Tetsuo szn", "TSZN", { age: 300, quoteMint: AG, depth: 1, usd: 1e8 });
    w.coin(PK, "Pumpkid", "PKID", { age: 250, quoteMint: PU, depth: 1, usd: 1e8 });
    w.coin(NB, "nobody", "nobody", { age: 200, website: "https://nobodyinc.app" });
    w.coin(PN, "Pending", "PEND", { age: 150, website: "https://pendingsite.app" });
    w.coin(OR, "Ordynals", "Ordynals", { age: 100, description: "Launch a coin that sweeps a Bitcoin floor.", website: "https://ordynals.xyz" });
    if (lore) w.rows.setLore(lore);
    if (pair || site) w.rows.setLoreRungs({ pair: pair ?? "off", site: site ?? "off", reader: rd });
    return { ...w, rd };
  };
  const byName = (b) => Object.fromEntries(b.cards.flatMap((c) => c.coins.map((r) => [r.name, { line: c.line, sl: r.storyLine ?? null, has: r.has ?? null }])));
  const off = make("on"), sh = make("on", "shadow", "shadow"), on = make("on", "on", "on"), fs = make("shadow", "shadow", "shadow");
  const [bOff, bSh, bOn, bFs] = [await off.body(), await sh.body(), await on.body(), await fs.body()];
  const o = byName(bOff);
  assert.ok(o["Tetsuo szn"] && o.Pumpkid && o.nobody && o.Ordynals, `children and sites are on the New list: ${Object.keys(o)}`);
  assert.deepEqual([o["Tetsuo szn"].has.text, o.nobody.has.text, o.Pumpkid.has.text], [NO_STORY_TOLD, NO_STORY_TOLD, NO_STORY_TOLD]);
  // shadow: byte for byte the body without the rungs; health counts what on would head
  assert.equal(JSON.stringify(bSh), JSON.stringify(bOff));
  const s = sh.rows.loreSnapshot();
  assert.deepEqual([s.new.would.pair, s.new.would.site, s.new.rungs.pair, s.new.rungs.site], [1, 1, 1, 1]);
  assert.deepEqual(s.pair.examples.map((x) => [x.symbol, x.parent, x.count, x.text]), [["TSZN", "AgenC", 1, `Priced in $AgenC: “${AGENC_WORDS}”`]]);
  assert.deepEqual(s.site.examples.map((x) => [x.symbol, x.host, x.url, x.text]), [["nobody", "nobodyinc.app", "https://nobodyinc.app/", "A pump.fun launchpad where every coin hires its own AI founder."]]);
  assert.deepEqual([s.pair.mode, s.site.mode, typeof s.site.reader], ["shadow", "shadow", "object"]);
  // the reader is asked for the sites of coins whose own words gave nothing (shadow reads too); never for $Ordynals (its description heads it)
  assert.deepEqual([...new Set(sh.rd.asks)].sort(), ["https://nobodyinc.app/", "https://pendingsite.app/"]);
  // LORE_FALLBACK shadow with both rungs shadow (the live setting): the body as LORE_FALLBACK shadow always is, counted the same
  assert.deepEqual([fs.rows.loreSnapshot().new.would.pair, fs.rows.loreSnapshot().new.would.site], [1, 1]);
  // on: the pair line (a `has` with its label inside the text) and the site quote are sent
  const n = byName(bOn);
  assert.deepEqual(n["Tetsuo szn"].has, { k: -2, text: `Priced in $AgenC: “${AGENC_WORDS}”`, from: "pair", pair: { mint: AG, symbol: "AgenC" }, count: 1 });
  assert.equal(n.Pumpkid.has.text, NO_STORY_TOLD, "a $PUMP child never borrows $PUMP's words");
  assert.deepEqual([n.nobody.sl.happened, n.nobody.sl.from, n.nobody.sl.host, n.nobody.line.from, n.nobody.line.host, n.nobody.line.quote], ["A pump.fun launchpad where every coin hires its own AI founder.", "site", "nobodyinc.app", "site", "nobodyinc.app", true]);
  assert.equal(n.Ordynals.sl.from, "description");
  assert.equal(n.Pending.has.text, NO_STORY_TOLD_YET, "its site is not read yet");
  assert.equal(o.Pending.has.text, NO_STORY_TOLD);
  for (const w of [off, sh, on, fs]) w.close();
});

test("LORE_SITE on: a thin model line's site is asked for; a pending site holds \"No story told yet\" above the pair; a site the reader will not read today says \"No story told\"", async () => {
  const AG = mintN(11), TS = mintN(12), DG = mintN(13), BZ = mintN(14);
  const w = world(), pages = new Map(), asks = [];
  const rd = { asks, look: (u) => pages.get(u) ?? null, pending: () => false, willRead: (u) => u !== "https://busysite.app/", want: (u) => { asks.push(u); return u === "https://busysite.app/" ? "budget" : "ok"; }, snapshot: () => ({ callsToday: 0 }) };
  w.coin(AG, "AgenC", "AgenC", { age: 86_400 * 3, description: AGENC_WORDS, created: NOW - 86_400 * 3 });
  w.coin(TS, "Tetsuo szn", "TSZN", { age: 300, quoteMint: AG, depth: 1, usd: 1e8, website: "https://tszn.app" });
  w.coin(DG, "Doge", "DGX", { age: 200, website: "https://dogesite.app" });
  w.coin(BZ, "Busy", "BUSY", { age: 100, website: "https://busysite.app" });
  // a thin model line for Doge (under three words)
  w.rows.narr = { on: true, tagOf: () => null, storyLineOf: (m) => (m === DG ? { read: true, line: JSON.stringify({ subject: "Doge", happened: "Doge coin", keys: [], source: "post" }) } : null) };
  w.rows.setLore("on");
  w.rows.setLoreRungs({ pair: "on", site: "on", reader: rd });
  const b = await w.body();
  const by = Object.fromEntries(b.cards.flatMap((c) => c.coins.map((r) => [r.name, { sl: r.storyLine ?? null, has: r.has ?? null }])));
  assert.ok(by["Tetsuo szn"] && by.Doge && by.Busy, `on the New list: ${Object.keys(by)}`);
  assert.equal(by["Tetsuo szn"].has?.text, NO_STORY_TOLD_YET, "its site (above the pair) is still to come: no pair line that the site would then replace");
  assert.equal(by.Busy.has?.text, NO_STORY_TOLD, "the reader will not read it today: no \"yet\"");
  assert.deepEqual([by.Doge.sl?.by, by.Doge.sl?.happened], ["model", "Doge coin"], "the thin model line stays while its site is read");
  assert.ok([...new Set(asks)].includes("https://dogesite.app/"), "a thin model line's site is asked for");
  assert.ok([...new Set(asks)].includes("https://tszn.app/"));
  // once the child's site is read and says nothing usable, the pair line heads it
  pages.set("https://tszn.app/", { url: "https://tszn.app/", host: "tszn.app", state: "empty", text: null, title: null, siteName: null, fetchedAt: NOW, tries: 4, nextAt: 0 });
  rd.willRead = () => false;
  const b2 = await w.body();
  const t2 = b2.cards.flatMap((c) => c.coins).find((r) => r.name === "Tetsuo szn");
  assert.equal(t2.has?.text, `Priced in $AgenC: “${AGENC_WORDS}”`);
  w.close();
});

test("LORE_PAIR: one parent's story heads at most PAIR_CARDS_MAX cards of the New list; the rest say \"No story told\" (shadow counts the same)", async () => {
  const { PAIR_CARDS_MAX } = await import("../lib/lore.mjs");
  const AG = mintN(1), kids = Array.from({ length: PAIR_CARDS_MAX + 3 }, (_, i) => mintN(20 + i));
  const make = (pair) => {
    const w = world(), rd = reader(new Map());
    w.coin(AG, "AgenC", "AgenC", { age: 86_400 * 3, description: AGENC_WORDS, created: NOW - 86_400 * 3 });
    kids.forEach((m, i) => w.coin(m, `Kid number ${i}`, `KID${i}`, { age: 100 + i * 10, quoteMint: AG, depth: 1, usd: 1e8 }));
    w.rows.setLore("on");
    w.rows.setLoreRungs({ pair, site: "off", reader: rd });
    return w;
  };
  const on = make("on"), sh = make("shadow");
  const b = await on.body();
  const texts = b.cards.flatMap((c) => c.coins.filter((r) => /^Kid number/.test(r.name)).map((r) => r.has?.text));
  assert.equal(texts.length, kids.length, `all kids are listed: ${texts.length}`);
  assert.equal(texts.filter((t) => t?.startsWith("Priced in $AgenC")).length, PAIR_CARDS_MAX);
  assert.equal(texts.filter((t) => t === NO_STORY_TOLD).length, kids.length - PAIR_CARDS_MAX);
  await sh.body();
  assert.equal(sh.rows.loreSnapshot().new.would.pair, PAIR_CARDS_MAX);
  on.close(); sh.close();
});
