// What a Discover coin row is priced in (its pair: the parent its pool is quoted in). Pure helpers of
// web/src/lib/discover.ts: pairView (the row's chip, "in $ZEC"; nothing for no parent, or a parent that is SOL or a
// dollar stablecoin) and pairMix (a story card's head: "all priced in $ZEC", or the counts with SOL last).
import { test } from "node:test";
import assert from "node:assert/strict";
const D = await import("../src/lib/discover.ts");
const { short } = await import("../src/lib/format.ts");

const ZEC = { mint: "ZECmint111111111111111111111111111111111111", symbol: "ZEC", image: "https://img/zec.png" };
const WBTC = { mint: "WBTCmint11111111111111111111111111111111111", symbol: "WBTC", image: null };
const NVDA = { mint: "NVDAmint11111111111111111111111111111111111", symbol: "NVDAx", image: null };
const SPCX = { mint: "SPCXmint11111111111111111111111111111111111", symbol: "SPCX", image: null };
const WSOL = { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", image: null };
const USDC = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", image: null };
type P = { mint: string; symbol: string | null; image: string | null } | null;
const rows = (...ps: P[]) => ps.map((parent) => ({ parent }));

test("pairView: nothing without a parent or with a broken one", () => {
  assert.equal(D.pairView({ parent: null }), null);
  assert.equal(D.pairView({}), null);
  assert.equal(D.pairView(null), null);
  assert.equal(D.pairView({ parent: { mint: 42 as unknown as string, symbol: "X", image: null } }), null);
});

test("pairView: a parent with a symbol says $SYMBOL, with its logo and what it means", () => {
  assert.deepEqual(D.pairView({ parent: ZEC }), {
    mint: ZEC.mint, tick: "$ZEC", image: ZEC.image, text: "in $ZEC",
    title: "Priced in $ZEC: its price and market cap move with $ZEC",
  });
});

test("pairView: a parent with no symbol says the short mint, and no image is null", () => {
  const v = D.pairView({ parent: { mint: ZEC.mint, symbol: null, image: null } });
  assert.ok(v);
  assert.equal(v.tick, short(ZEC.mint));
  assert.equal(v.text, `in ${short(ZEC.mint)}`);
  assert.equal(v.image, null);
});

test("pairView: SOL (wrapped) and dollar stablecoins get no pair (priced-in.ts plainQuote)", () => {
  assert.equal(D.pairView({ parent: WSOL }), null);
  assert.equal(D.pairView({ parent: USDC }), null);
});

test("pairMix: nothing for fewer than two rows", () => {
  assert.equal(D.pairMix([]), null);
  assert.equal(D.pairMix(rows(ZEC)), null);
});

test("pairMix: nothing when no row has a pair (all in SOL, a stablecoin counted as SOL)", () => {
  assert.equal(D.pairMix(rows(null, null, null)), null);
  assert.equal(D.pairMix(rows(null, USDC)), null);
});

test("pairMix: one pair for every row", () => {
  assert.equal(D.pairMix(rows(ZEC, ZEC, ZEC)), "all priced in $ZEC");
});

test("pairMix: mixed pairs, largest first, SOL last", () => {
  assert.equal(D.pairMix(rows(null, WBTC, ZEC, null, ZEC, null)), "2 in $ZEC · 1 in $WBTC · 3 in SOL");
  assert.equal(D.pairMix(rows(ZEC, null)), "1 in $ZEC · 1 in SOL");
  // same count: the order of their first row
  assert.equal(D.pairMix(rows(WBTC, ZEC)), "1 in $WBTC · 1 in $ZEC");
});

test("pairMix: past three pairs, the rest's coins as +N more, SOL still last", () => {
  assert.equal(D.pairMix(rows(ZEC, ZEC, ZEC, WBTC, WBTC, NVDA, SPCX, SPCX, null, { mint: "Othermint1111111111111111111111111111111111", symbol: "OTH", image: null })),
    "3 in $ZEC · 2 in $WBTC · 2 in $SPCX · +2 more · 1 in SOL");
});
