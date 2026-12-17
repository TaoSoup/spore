// HEADER_ONE (lib/post-lines.mjs pickQuote, lib/coin-lines.mjs headerQuote and loreLine `one`, lib/coinrows.mjs): one
// quote picker and one ladder for a coin's header on the New list and on Trending. Word lists, capitals, a colon lead-in,
// a link-cut sentence, a picture description and a promise only rank a sentence; boilerplate and side facts still never
// head; off is as before. A fake clock, sqlite in memory, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NewCoins } from "../lib/new-coins.mjs";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { loadConfig } from "../lib/config.mjs";
import { pickQuote, quoteText, tellingQuote, loreQuote, checkLine, quoteRefused, ONE_FLAGS, pairNote, QUOTE_MAX } from "../lib/post-lines.mjs";
import { headerQuote, newStoryLine, loreLine, linePromises, quoteRefusal, headerLine, checkCoinLine } from "../lib/coin-lines.mjs";
import { CURVE_TOKENS } from "../lib/holder-book.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base, T22 } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

const NEMESIS = "GENERATIONAL, ROBLOX IS TESTING A STANDALONE GAME AND IT IS IN THE APP STORE CALLED NEMESIShttps://t.co/D4mfltCVjJ pic.twitter.com/x";
const NEM = { name: "Nemesis", symbol: "NEMESIS" };

test("the Nemesis post: nothing on the New path with HEADER_ONE off, the post quoted whole (in capitals, not one word changed) with it on", () => {
  assert.equal(newStoryLine(null, { ...NEM, post: NEMESIS }), null, "off: the capitals rule refused every sentence");
  assert.equal(loreLine({ ...NEM, post: NEMESIS }), null, "off: the lore ladder found nothing either");
  const l = newStoryLine(null, { ...NEM, post: NEMESIS }, { one: true });
  assert.deepEqual([l.happened, l.quote, l.by, l.source], ["GENERATIONAL, ROBLOX IS TESTING A STANDALONE GAME AND IT IS IN THE APP STORE…", true, "server", "post"]);
  assert.ok(NEMESIS.startsWith(l.happened.replace(/…$/u, "")), "the poster's words as written, only cut at a word for length");
  assert.equal(loreLine({ ...NEM, post: NEMESIS }, { one: true }).line.happened, l.happened);
});

test("news with a price or a hype word is quoted under HEADER_ONE (it was refused whole before)", () => {
  const coins = [{ name: "Moon Cat", symbol: "MCAT" }];
  for (const t of ["Bitcoin hits $150k", "NASA lands on the Moon"]) {
    assert.equal(quoteText(t, coins), null, `off: ${t}`);
    assert.equal(tellingQuote(t, coins), null, `off: ${t}`);
    assert.equal(headerQuote(t, coins).quote, t);
  }
  assert.equal(quoteRefusal("Bitcoin hits $150k", coins), "wordList");
});

test("a clean sentence beats a call to buy; a post that is only a call to buy is quoted as written", () => {
  const coins = [{ name: "Mayor Dog", symbol: "MDOG" }];
  const two = "A dog was elected mayor of a small town in Texas. Buy now, easy 100x";
  assert.equal(headerQuote(two, coins).quote, "A dog was elected mayor of a small town in Texas.");
  assert.equal(headerQuote(two, coins).tier, 0);
  const only = headerQuote("buy now, easy 100x", coins);
  assert.equal(only.quote, "buy now, easy 100x");
  assert.equal(only.tier, ONE_FLAGS.wordList);
  assert.equal(quoteText("buy now, easy 100x", coins), null, "off: refused whole");
  // across the rungs too: the call in the post loses to a clean description
  const got = loreLine({ name: "Mayor Dog", symbol: "MDOG", post: "buy now, easy 100x", description: "The dog that became mayor of a Texas town" }, { one: true });
  assert.deepEqual([got.line.happened, got.line.from], ["The dog that became mayor of a Texas town", "description"]);
});

test("a colon lead-in, a sentence cut by its link, a picture description and a promise rank; nothing is refused for them", () => {
  const coins = [{ name: "Robo", symbol: "ROBO" }];
  assert.equal(headerQuote("Roblox confirmed:\nRobo is coming to every phone", coins).quote, "Roblox confirmed: Robo is coming to every phone");
  assert.equal(headerQuote("The first-ever LLM model for https://t.co/abc", coins).quote, "The first-ever LLM model for", "the link dropped, the sentence kept");
  assert.equal(headerQuote("A frog wearing sunglasses drawn in neon pink", coins).quote, "A frog wearing sunglasses drawn in neon pink");
  assert.deepEqual(headerQuote("A frog wearing sunglasses drawn in neon pink. Frogs took over the city council", coins).quote, "… Frogs took over the city council");
  assert.equal(headerQuote("get in before it's gone", coins).quote, "get in before it's gone");
  assert.equal(headerQuote("Short one", coins).quote, "Short one", "two words may head when nothing longer exists");
  // the robot sentence is still the best; the short one before it comes along as its neighbour (the Dec 17 fix), as quoteText showed it
  const robot = headerQuote("Short one. A robot dog walked into parliament today", coins);
  assert.deepEqual([robot.quote, robot.at, robot.tier], ["Short one. A robot dog walked into parliament today", 1, 0]);
});

test("launch-tool boilerplate is still taken out and side facts still never head", () => {
  const coins = [{ name: "Pixel", symbol: "PIX" }];
  assert.equal(headerQuote("Created on https://rapidlaunch.io", coins), null);
  assert.equal(headerQuote("Created on https://rapidlaunch.io A pixel cat who runs a bakery in Paris", coins).quote, "A pixel cat who runs a bakery in Paris");
  assert.equal(headerQuote("Deployed using j7tracker", coins), null);
  assert.equal(headerQuote("new ca in bio", coins), null, "a side fact");
  assert.equal(headerQuote("paired to USDC", coins), null, "a side fact");
  assert.equal(headerQuote("Pixel PIX", coins), null, "nothing beyond the coin's own names");
  assert.equal(headerQuote("new ca in bio. A pixel cat who runs a bakery in Paris", coins).quote, "… A pixel cat who runs a bakery in Paris");
});

test("the one picker never alters a word, and a text that denies something keeps the denial in view", () => {
  const coins = [{ name: "Elon", symbol: "ELON" }];
  const raw = "This fucking coin is wild. Holy shit it works";
  const q = headerQuote(raw, coins).quote;
  assert.ok(raw.includes(q.replace(/^… /u, "")), q);
  assert.match(headerQuote("Elon bought the moon. Fake news", coins).quote, /Fake/);
  assert.ok(pickQuote("x", []) === null && pickQuote(null, []) === null);
});

test("the model-line checks are unchanged: the word lists still refuse a model's line", () => {
  assert.equal(checkLine({ subject: "Bitcoin", happened: "Hits a price of 150k dollars", kind: "event" }, "Bitcoin hits 150k dollars", {}), "price");
  assert.equal(checkLine({ subject: "NASA", happened: "Lands on the moon", kind: "event" }, "NASA lands on the moon", {}), "hype");
  assert.equal(linePromises({ subject: "Coin", happened: "Buy now before it's gone" }), true);
  assert.equal(quoteRefused("easy money"), true);
  assert.equal(checkCoinLine({ subject: "Mayor Dog", happened: "Get in early, it will pump" }, { name: "Mayor Dog", symbol: "MDOG", description: "get in early it will pump" }).why, "promise");
  // the old pickers are the same too
  assert.equal(loreQuote("buy now, easy 100x", []), null);
});

test("headerLine keeps a picture-like quote of the one picker; the old line of the same words is still left out", () => {
  const got = loreLine({ name: "Frog", symbol: "FROG", post: "A frog wearing sunglasses drawn in neon pink" }, { one: true });
  const row = (storyLine) => ({ mint: "M1", name: "Frog", symbol: "FROG", storyLine, tf: { buyers: 1 }, buyers5m: 1 });
  assert.equal(headerLine([row(got.line), row({ ...got.line })].map((r, i) => ({ ...r, mint: `M${i}` }))).mint, "M0");
});

test("HEADER_ONE in the config: off by default, shadow and on read", () => {
  assert.equal(loadConfig({}).headerOne.mode, "off");
  assert.equal(loadConfig({ HEADER_ONE: "shadow" }).headerOne.mode, "shadow");
  assert.equal(loadConfig({ HEADER_ONE: "on" }).headerOne.mode, "on");
});

// ---------------------------------------------------------------- both lists, one world
const NOW = 1_790_000_000;
const mintN = (i, fill = 6) => { const b = Buffer.alloc(32, fill); b.writeUInt32BE(i, 28); return new PublicKey(b).toBase58(); };
const ID = "1990000000000000201", ID2 = "1990000000000000202";

function world(mode, { postLine = null } = {}) {
  const clock = fakeClock(NOW * 1000), db = new Db(":memory:");
  const model = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet, now: clock.now });
  model.load(); model.setSolUsd(100); model.wakeups.attach({ hub: { emit() {} } });
  if (mode) model.coinRows.setHeaderOne(mode);
  const stored = new Map([[ID, { state: "ok", handle: "roblox_news", text: NEMESIS, flagged: false }], [ID2, { state: "ok", handle: "rabbit_hash", text: "the town has a new mayor https://t.co/x", flagged: false }]]);
  const posts = { peek: (p) => stored.get(p) ?? null, look: (p) => stored.get(p) ?? null, state: (p) => stored.get(p)?.state ?? "idle", linkOf: () => ({ state: "none", kind: null, toId: null, host: null }) };
  model.wakeups.narrative = { postState: (p) => { const r = stored.get(p); return r ? { state: r.state, handle: r.handle, text: r.text } : { state: "idle", handle: null, text: null }; }, posts };
  const nc = new NewCoins({ model, gate: () => ({ watched: new Map() }), now: clock.now, log: quiet });
  let seq = 0;
  const coin = (mint, name, { age = 600, twitter = null, description = null } = {}) => {
    model.upsertCoin({ mint, curve: `C_${mint.slice(-8)}`, depth: 0, quoteMint: null, ...base, virtualTokenReserves: String(CURVE_TOKENS), virtualQuoteReserves: String(Math.round(((10_000 / 1e9) * 1073e6 / 100) * 1e9)), tokenTotalSupply: "1000000000000000", createdAt: NOW - age, launcher: null, tracked: true });
    model.setMint({ mint, decimals: 6, tokenProgram: T22, name, symbol: name.slice(0, 7).toUpperCase(), uri: `https://ipfs.io/ipfs/${mint}`, onchainAt: 1 });
    model.setMeta(`https://ipfs.io/ipfs/${mint}`, { image: `https://ipfs.io/ipfs/img${seq++}`, description, twitter, telegram: null, website: null, fetchedAt: 1, ok: true });
    return mint;
  };
  const trade = (mint, user) => model.recordTrade({ sig: `S${seq++}`, mint, idx: 0, slot: 1, time: Math.floor(clock.t / 1000) - 60, isBuy: true, user, baseAmount: "1000000", quoteAmount: "1", priceQuote: 1, priceUsd: 1e-5, valueUsd: 20 });
  const A = coin(mintN(1), "Nemesis", { twitter: `https://x.com/roblox_news/status/${ID}` });
  const B = coin(mintN(2), "Mayor Dog", { age: 500, description: "buy now, easy 100x" });
  const C = postLine ? coin(mintN(3), "Wilbur", { age: 400, twitter: `https://x.com/rabbit_hash/status/${ID2}`, description: "A dog who is the mayor of a small town in Kentucky" }) : null;
  if (postLine) {
    const pl = { on: true, offer: () => "queued", lineOf: (id) => (id === ID2 ? postLine : null), stateOf: (id) => (id === ID2 ? "ok" : null), lacksQuote: () => false, refsOf: () => ({ quotedId: null, chainId: null }) };
    model.coinRows.attach({ lines: pl });
  }
  for (const m of [A, B, C].filter(Boolean)) for (let i = 0; i < 4; i++) trade(m, `${m.slice(0, 4)}u${i}`);
  return {
    A, B, C, model,
    newBody: async () => { clock.t += 6000; return nc.serve(); },
    stories: async () => { clock.t += 6000; return model.coinRows.stories("5m"); },
    close: () => { model.wakeups.stop(); db.close(); },
  };
}
const rowsOf = (body) => [...(body.cards ?? []).flatMap((c) => c.coins ?? []), ...(body.loose ?? [])];
const lineOf = (body, mint) => rowsOf(body).find((r) => r.mint === mint)?.storyLine ?? null;

test("New and Trending give the same header for the same stored words with HEADER_ONE on; off is as before; shadow shows the old and counts", async () => {
  const off = world(null), sh = world("shadow"), on = world("on");
  try {
    const [nOff, sOff] = [await off.newBody(), await off.stories()];
    const [nSh, sSh] = [await sh.newBody(), await sh.stories()];
    const [nOn, sOn] = [await on.newBody(), await on.stories()];
    // off: the two pickers disagree: Trending quotes Nemesis (no capitals rule there), New has nothing; the call to buy is refused on both
    assert.equal(lineOf(nOff, off.A), null);
    assert.equal(lineOf(sOff, off.A)?.quote, true);
    assert.notEqual(lineOf(sOff, off.B)?.quote, true);
    assert.equal(lineOf(nOff, off.B), null);
    assert.equal("headerOne" in off.model.coinRows.snapshot(), false, "off: nothing in health");
    // shadow: the bodies as off (times aside)
    const strip = (b) => JSON.stringify({ ...b, asOf: 0 });
    assert.equal(strip(nSh), strip(nOff));
    assert.equal(strip(sSh), strip(sOff));
    const h = sh.model.coinRows.snapshot().headerOne;
    assert.equal(h.mode, "shadow");
    assert.ok(h.new.rows >= 2 && h.new.gained >= 2 && h.trending.gained >= 1, JSON.stringify(h));
    assert.equal(h.lost, 0);
    assert.ok(h.reasons.caps >= 1 && h.reasons.wordList >= 1, JSON.stringify(h.reasons));
    assert.ok(h.last.some((x) => x.list === "new" && x.mint === sh.A && x.reason === "caps" && /^GENERATIONAL/.test(x.new)), JSON.stringify(h.last));
    // on: the same words, the same header, on both lists
    for (const m of [on.A, on.B]) {
      const a = lineOf(nOn, m), b = lineOf(sOn, m);
      assert.ok(a?.quote === true && b?.quote === true, JSON.stringify({ a, b }));
      assert.equal(a.happened, b.happened);
    }
    assert.match(lineOf(nOn, on.A).happened, /^GENERATIONAL, ROBLOX IS TESTING/);
    assert.equal(lineOf(nOn, on.B).happened, "buy now, easy 100x");
    assert.equal(on.model.coinRows.snapshot().headerOne.mode, "on");
  } finally { off.close(); sh.close(); on.close(); }
});

test("a coin with its post's stored model line and a description the old picker quotes: New and Trending both show the post's line with HEADER_ONE on", async () => {
  const PL = { subject: "Wilbur", happened: "Poster says a dog was elected mayor of a small town in Kentucky", keys: ["Wilbur"], kind: "event" };
  const off = world(null, { postLine: PL }), on = world("on", { postLine: PL });
  try {
    const [nOff, sOff] = [await off.newBody(), await off.stories()];
    const [nOn, sOn] = [await on.newBody(), await on.stories()];
    // off: the old split (Trending quotes the description before it looks at the post's line; New takes the post's line first)
    assert.equal(lineOf(nOff, off.C)?.happened, PL.happened);
    assert.equal(lineOf(sOff, off.C)?.source, "description");
    const a = lineOf(nOn, on.C), b = lineOf(sOn, on.C);
    assert.equal(a?.happened, PL.happened, JSON.stringify(a));
    assert.equal(b?.happened, PL.happened, JSON.stringify(b));
    assert.equal(b.by, "model");
  } finally { off.close(); on.close(); }
});

test("a colon lead-in that is a side fact or boilerplate never comes along; nothing excluded sits between a lead-in and its sentence", () => {
  const coins = [{ name: "Moon Cat", symbol: "MCAT" }];
  for (const t of ["50% of fees go to holders:\nThe first cat to walk on the moon", "New CA:\nThe first cat to walk on the moon", "Deployed using j7tracker:\nThe first cat to walk on the moon"]) {
    const q = headerQuote(t, coins)?.quote;
    assert.ok(q && /The first cat to walk on the moon$/.test(q) && !/fees|CA:|j7tracker/.test(q), `${t} -> ${q}`);
  }
  const q = headerQuote("Big news: 10% of fees go to holders. Trump signs the order today", coins)?.quote;
  assert.ok(q && !/fees/.test(q) && /Trump signs the order today/.test(q), q);
  assert.equal(headerQuote("Roblox confirmed: a moon cat game is coming to the store", coins).quote, "Roblox confirmed: a moon cat game is coming to the store");
});

test("the site rung keeps its minimum words under HEADER_ONE; a denial before the quote comes into view; a cut quote is trimmed", () => {
  for (const text of ["Coming soon", "Welcome home", "Under construction now"]) assert.equal(loreLine({ name: "Moon Cat", symbol: "MCAT", site: { host: "mooncat.xyz", text } }, { one: true }), null, text);
  assert.equal(loreLine({ name: "Moon Cat", symbol: "MCAT", site: { host: "mooncat.xyz", text: "The first cat to walk on the moon" } }, { one: true })?.line.from, "site");
  const d = headerQuote("jk\nElon Musk buys a giant orange cat today", [{ name: "Orange", symbol: "ORNG" }])?.quote;
  assert.equal(d, "jk Elon Musk buys a giant orange cat today");
  const long = `${"A very long sentence about a cat that keeps going and going ".repeat(8)}end`;
  assert.equal(headerQuote(long, [{ name: "Cat", symbol: "CAT" }]).trimmed, true);
  assert.equal(headerQuote("The first cat to walk on the moon", [{ name: "Cat", symbol: "CAT" }]).trimmed, false);
});

test("the replay tool: reads stored posts and descriptions one row at a time and counts old against new (an in-memory database)", async () => {
  const { replay, parseArgs, compare } = await import("../scripts/header-one-replay.mjs");
  const db = new Db(":memory:"), raw = db.db, nowS = NOW;
  const put = (mint, name, symbol, { description = null, twitter = null, age = 3600 } = {}) => {
    raw.prepare("INSERT INTO coins (mint, curve, depth, creator, created_at) VALUES (?, ?, 0, 'x', ?)").run(mint, `C${mint}`, nowS - age);
    raw.prepare("INSERT INTO mints (mint, name, symbol, uri) VALUES (?, ?, ?, ?)").run(mint, name, symbol, `u:${mint}`);
    raw.prepare("INSERT INTO meta (uri, description, twitter, ok) VALUES (?, ?, ?, 1)").run(`u:${mint}`, description, twitter);
  };
  put("m1", "Nemesis", "NEMESIS", { twitter: `https://x.com/roblox_news/status/${ID}` });
  put("m2", "Mayor Dog", "MDOG", { description: "buy now, easy 100x" });
  put("m3", "Fox", "FOX", { description: "A fox that counts cards in Reno every night" });
  put("m4", "Old", "OLD", { description: "buy now, easy 100x", age: 30 * 86_400 });
  raw.prepare("INSERT INTO x_posts (id, state, handle, text, fetched_at, asked_at, recheck_at) VALUES (?, 'ok', 'roblox_news', ?, ?, ?, ?)").run(ID, NEMESIS, nowS - 60, nowS - 60, nowS);
  const r = replay(raw, { days: 7, nowS });
  assert.deepEqual([r.totals.posts.texts, r.totals.posts.oldQuote, r.totals.posts.newQuote, r.totals.posts.gained, r.totals.posts.lost], [1, 0, 1, 1, 0]);
  assert.equal(r.reasons.posts.caps, 1);
  assert.deepEqual([r.totals.descriptions.texts, r.totals.descriptions.gained, r.totals.descriptions.same], [2, 1, 1], "the 30-day-old coin is outside the window");
  assert.equal(r.reasons.descriptions.wordList, 1);
  assert.equal(r.examples.gained.length, 2);
  assert.equal(compare("Bitcoin hits $150k", { name: "Moon Cat", symbol: "MCAT" }, "post").new, "Bitcoin hits $150k");
  assert.throws(() => parseArgs([]), /--out/);
  assert.equal(parseArgs(["--out", "r.json"], { DATA_DIR: "/data/here" }).db.replace(/\\/g, "/").endsWith("/data/here/spore.sqlite"), true);
  db.close();
});

// ---------------------------------------------------------------- Dec 17 fixes: neighbours come along; pairing notes
test("the one picker keeps the best sentence's neighbours, as wide as quoteText's quote (the live cut-short examples)", () => {
  const cases = [
    ["This is going super viral on instagram right now\nThe onion posted about it this morning and everyone is sharing the clip", { name: "Insta Viral", symbol: "VIRAL" }],
    ["Launch a token on Solana. When its curve graduates, its rune is etched on Bitcoin. Trade it on both chains.", { name: "Runepad", symbol: "RUNE" }],
    ["Permission gateway for AI agents on Solana. Your API key stays with you, agents only get scoped access.", { name: "Gate", symbol: "GATE" }],
    ["Crinch Greenger. Funniest hommie for this Christmas", { name: "Crinch Greenger", symbol: "CRINCH" }],
  ];
  for (const [t, c] of cases) {
    const old = quoteText(t, [c]), got = headerQuote(t, [c]);
    assert.equal(got.quote, old, t);
    assert.ok([...got.quote].length <= QUOTE_MAX);
    assert.equal(got.trimmed, old.endsWith("…"), t);
    assert.equal(got.tier, 0);
  }
  assert.equal(headerQuote(cases[0][0], [cases[0][1]]).quote, "This is going super viral on instagram right now The onion posted about it this…");
  assert.equal(headerQuote(cases[3][0], [cases[3][1]]).quote, "Crinch Greenger. Funniest hommie for this Christmas");
  // a better sentence still wins when the first one is worse ("Oreo getting a rebrand" was a two-word-name fragment)
  assert.equal(headerQuote("Oreo is getting a global rebrand in 2027", [{ name: "Oreo", symbol: "OREO" }]).quote, "Oreo is getting a global rebrand in 2027");
});

test("neighbours that may not come: a tier-2 sentence, a side fact, a pairing note, boilerplate; a name-only sentence only leads", () => {
  const coins = [{ name: "Mayor Dog", symbol: "MDOG" }];
  assert.equal(headerQuote("A dog was elected mayor of a small town. Buy now, easy 100x. He loves bones", coins).quote, "A dog was elected mayor of a small town.");
  assert.equal(headerQuote("Buy now, easy 100x. A dog was elected mayor of a small town", coins).quote, "… A dog was elected mayor of a small town");
  assert.equal(headerQuote("new ca in bio. A dog was elected mayor of a small town", coins).quote, "… A dog was elected mayor of a small town");
  assert.equal(headerQuote("A dog was elected mayor of a small town. pair to BinaryPad", coins).quote, "A dog was elected mayor of a small town.");
  assert.equal(headerQuote("Deployed using j7tracker. A dog was elected mayor of a small town", coins).quote, "… A dog was elected mayor of a small town");
  assert.equal(headerQuote("A dog was elected mayor of a small town. Mayor Dog.", coins).quote, "A dog was elected mayor of a small town.", "a name-only sentence never trails");
  assert.equal(headerQuote("Mayor Dog.", coins), null, "nor heads alone");
  assert.equal(headerQuote("Launch a token on Solana.", [{ name: "Runepad", symbol: "RUNE" }]), null, "a launchpad's line only leads");
  // a first sentence of the same tier keeps the opening (fix B, Dec 17): the quote starts there, cut at a word as quoteText cuts
  const long = "This is a rather long opening sentence about many unrelated things today. The Mayor Dog was elected in Texas";
  assert.deepEqual([headerQuote(long, coins).quote, headerQuote(long, coins).trimmed], [quoteText(long, coins), true]);
});

test("a pairing note heads a card under HEADER_ONE only when nothing else may; a sentence with a pairing clause and four more words is quoted whole", () => {
  for (const t of ["pair to BinaryPad", "Paired with $SOL", "paired w/ USDC", "Pairing: heartbeat", "pair it with BinaryPad now", "Paired to the heartbeat coin"]) assert.equal(pairNote(t), true, t);
  // the only words there are: quoted whole, tier 3 (fix A, Dec 17)
  for (const t of ["pair to BinaryPad", "paired w/ USDC", "Pairing: heartbeat", "pair it with BinaryPad now", "Paired to the heartbeat coin"]) {
    const r = headerQuote(t, [{ name: "Bin", symbol: "BIN" }]);
    assert.deepEqual([r?.quote, r?.tier, r?.flags], [t, ONE_FLAGS.pairNote, ["pairNote"]], t);
  }
  assert.equal(headerQuote("Paired with $SOL", [{ name: "Bin", symbol: "BIN" }]), null, "a side fact (lib/lore.mjs sideFact) stays out, as the old ladder left it out");
  const hb = "Keeping the heartbeat flywheel going, paired to heartbeat.";
  assert.equal(pairNote(hb), false);
  assert.equal(headerQuote(hb, [{ name: "Heart", symbol: "HB" }]).quote, hb, "whole, the clause kept");
  const amc = "Paired with the iconic AMC meme-stock narrative, A Merry Christmas brings holiday cheer to the AMC crowd";
  assert.equal(pairNote(amc), false);
  assert.equal(headerQuote(amc, [{ name: "A Merry Christmas", symbol: "AMC" }]).quote, quoteText(amc, [{ name: "A Merry Christmas", symbol: "AMC" }]));
  assert.equal(pairNote("A pair of pandas was born at the zoo"), false);
  // "a pair on / with", "pairs with" are no pairing notes (review, Dec 17)
  for (const t of ["We found a pair on the beach", "Two cats, a pair with matching hats", "Wine that pairs with everything you cook at home"]) {
    assert.equal(pairNote(t), false, t);
    assert.equal(headerQuote(t, [{ name: "Bin", symbol: "BIN" }]).quote, t, t);
  }
  // a launch line with a site or a time never leads a quote; a launchpad's own line does
  const cat = [{ name: "Roof Cat", symbol: "RCAT" }];
  assert.equal(headerQuote("Launch a coin on pump.fun now. A cat walked on a roof today", cat).quote, "… A cat walked on a roof today");
  assert.equal(headerQuote("Launch your own token in seconds. A cat walked on a roof today", cat).quote, "Launch your own token in seconds. A cat walked on a roof today");
  // a pairing note before a story sentence is left out of the quote, and the old pickers are unchanged by it
  assert.equal(headerQuote("pair to BinaryPad. A binary clock that tells the time in tweets", [{ name: "Bin", symbol: "BIN" }]).quote, "… A binary clock that tells the time in tweets");
  assert.equal(loreLine({ name: "Bin", symbol: "BIN", post: "pair to BinaryPad" }, { one: true }).line.happened, "pair to BinaryPad", "nothing else anywhere: the note heads");
});

test("fix A: a pairing note is the last resort across every rung; the 7-day replay's lost headers come back", () => {
  const coin = { name: "Bin", symbol: "BIN" };
  for (const t of ["Paired to the first coin to hit 10 million in an hr", "paired to spx since it'll vamp the stockmarket", "Needs to be paired to openAI its sam altman"]) {
    const old = loreLine({ ...coin, post: t }, { ownOnly: true })?.line?.happened;
    assert.equal(old, t, "the old ladder quoted it");
    assert.equal(loreLine({ ...coin, post: t }, { ownOnly: true, one: true })?.line?.happened, t, t);
    assert.equal(loreLine({ ...coin, description: t }, { one: true })?.line?.happened, t, t);
  }
  // "floki on sol?" says nothing beyond the coin's names: it leads, the pairing note is the header, the text whole as written
  const floki = "floki on sol? we can even pair it to spacex";
  assert.equal(loreLine({ name: "Floki", symbol: "FLOKI", post: floki }, { ownOnly: true, one: true })?.line?.happened, floki);
  // any other candidate anywhere wins: in the same text, in another rung, even a tier-2 one
  assert.equal(headerQuote("pair to BinaryPad. A binary clock that tells the time in tweets", [coin]).quote, "… A binary clock that tells the time in tweets");
  const got = loreLine({ ...coin, post: "pair to BinaryPad", description: "A binary clock that tells the time in tweets" }, { one: true });
  assert.deepEqual([got.line.happened, got.rung], ["A binary clock that tells the time in tweets", "description"]);
  const call = loreLine({ ...coin, post: "pair to BinaryPad", description: "buy now, easy 100x" }, { one: true });
  assert.deepEqual([call.line.happened, call.rung, call.tier], ["buy now, easy 100x", "description", ONE_FLAGS.wordList]);
  const site = loreLine({ ...coin, description: "pair to BinaryPad", site: { host: "bin.xyz", text: "The first binary clock that tells the time in tweets" } }, { one: true });
  assert.equal(site.rung, "site");
  // the note is below every rung: the pair's words and the filed narrative win over it (the old ladder gave the pair line here too)
  const pair = { mint: "P1", symbol: "PAR", name: "Parent", text: "A parent coin about clocks and time", count: 2 };
  assert.equal(loreLine({ ...coin, post: "Paired to the heartbeat coin", pair, filedTitle: "Clocks" }).rung, "pair", "off: the old ladder");
  assert.equal(loreLine({ ...coin, post: "Paired to the heartbeat coin", pair, filedTitle: "Clocks" }, { one: true }).rung, "pair");
  assert.equal(loreLine({ ...coin, post: "Paired to the heartbeat coin", filedTitle: "Clocks" }, { one: true }).rung, "narrative");
  assert.equal(loreLine({ ...coin, post: "Paired to the heartbeat coin" }, { one: true }).line.happened, "Paired to the heartbeat coin");
  // a pair line that only quotes the parent's pairing note comes after the coin's own note and the filed narrative
  const notePair = { ...pair, text: "pair to BinaryPad" };
  assert.equal(loreLine({ ...coin, post: "Paired to the heartbeat coin", pair: notePair }, { one: true }).rung, "post");
  assert.equal(loreLine({ ...coin, pair: notePair, filedTitle: "Clocks" }, { one: true }).rung, "narrative");
  assert.equal(loreLine({ ...coin, pair: notePair }, { one: true }).rung, "pair");
  // across a card's rows: a row whose line is a pairing note never heads while another row has a line, more buyers or not
  const note = loreLine({ ...coin, post: "pair to BinaryPad" }, { one: true }).line;
  const real = loreLine({ name: "Clock", symbol: "CLK", post: "A binary clock that tells the time in tweets" }, { one: true }).line;
  const rows = [{ mint: "N", name: "Bin", symbol: "BIN", storyLine: note, tf: { buyers: 9 }, buyers5m: 9 }, { mint: "R", name: "Clock", symbol: "CLK", storyLine: real, tf: { buyers: 1 }, buyers5m: 1 }];
  assert.equal(headerLine(rows).mint, "R");
  assert.equal(headerLine(rows, { keep: "N" }).mint, "R");
  assert.equal(headerLine([rows[0]]).line.happened, "pair to BinaryPad");
  // side facts stay out even as a last resort (the old ladder never quoted them either)
  assert.equal(loreLine({ ...coin, post: "new ca in bio" }, { ownOnly: true, one: true }), null);
  assert.equal(loreLine({ ...coin, post: "new ca in bio" }, { ownOnly: true }), null);
});

test("fix B: the text's first candidate starts the quote when it is as good as the best one", () => {
  const rat = "The Artist of the VIRAL RAT RACE VIDEO JUST POSTED A NEW CHRACTER THAT RELATES TO THE AI RACE. WHY ARE FEES TO PAUSEAI ON HIS OWN WEBSITE HE HAS A ANTI AI CHARITY CLICK HIS LINK";
  const coins = [{ name: "PauseAI", symbol: "PAUSEAI" }];
  const r = headerQuote(rat, coins);
  assert.equal(r.quote, "The Artist of the VIRAL RAT RACE VIDEO JUST POSTED A NEW CHRACTER THAT RELATES…");
  assert.deepEqual([r.at, r.trimmed, r.tier], [0, true, 0]);
  assert.equal(r.quote, quoteText(rat, coins), "as wide as the old quote");
  // a worse first sentence is still passed over: a call to buy, a short one before a full one, a pairing note, a side fact
  const dog = [{ name: "Mayor Dog", symbol: "MDOG" }];
  assert.equal(headerQuote("Buy now, easy 100x. A dog was elected mayor of a small town", dog).quote, "… A dog was elected mayor of a small town");
  assert.equal(headerQuote("Short one. A robot dog walked into parliament today", [{ name: "Robo", symbol: "ROBO" }]).at, 1);
  assert.equal(headerQuote("pair to BinaryPad. A dog was elected mayor of a small town", dog).quote, "… A dog was elected mayor of a small town");
  assert.equal(headerQuote("new ca in bio. A dog was elected mayor of a small town", dog).quote, "… A dog was elected mayor of a small town");
  // a sentence naming the coin no longer jumps ahead of an equal first one
  const named = headerQuote("A town in Texas held an election today. The Mayor Dog won it", dog);
  assert.deepEqual([named.quote, named.at], ["A town in Texas held an election today. The Mayor Dog won it", 0]);
});
