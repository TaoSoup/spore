// The model's incremental indexes (Nov 29 2026 freeze work): descendant counts kept per change instead of rebuilt over
// the whole forest for every new coin, the listed-asset families kept by #index instead of a scan of every coin, and
// the decimals memo left alone when a new mint's decimals go from unknown to the default.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { Model, computedGapMs, COMPUTED_MIN_MS, COMPUTED_MAX_GAP_MS } from "../lib/model.mjs";
import { PublicKey } from "../lib/sdk.mjs";
import { PLATFORM, quiet, base } from "./helpers/tree.mjs";

const key = (i) => { const b = Buffer.alloc(32); b.writeUInt32BE(i + 1, 0); b[31] = 7; return new PublicKey(b).toBase58(); };
const ASSET = key(900_000); // a listed quote asset (not a coin we hold)
const ASSET2 = key(900_001);

function model() {
  const m = new Model(new Db(":memory:"), { platformWallet: PLATFORM, splitBps: [5000, 2500, 1000, 1500], log: quiet });
  m.load();
  m.setGlobal({ maxCurveDepth: 3, initialRealTokenReserves: "793100000000000", createV2Enabled: true, whitelistedQuoteMints: [] });
  m.setSolUsd(100);
  return m;
}
/** What the full rebuild in computed() counts: Σ over tracked children of 1 + the child's count. */
function fullDesc(m) {
  const memo = new Map();
  const desc = (mint, seen = new Set()) => {
    if (memo.has(mint)) return memo.get(mint);
    if (seen.has(mint)) return 0;
    seen.add(mint);
    let n = 0;
    for (const k of m.children.get(mint) ?? []) { const ch = m.coins.get(k); if (ch && ch.tracked) n += 1 + desc(k, seen); }
    seen.delete(mint); memo.set(mint, n); return n;
  };
  return new Map([...m.coins.keys()].map((k) => [k, desc(k)]));
}
/** What the old assetFamilies() scan made. */
function scanFamilies(m) {
  const fam = new Map();
  for (const c of m.coins.values()) {
    if (!c.tracked || c.depth !== 0 || !c.quoteMint || c.quoteMint === "So11111111111111111111111111111111111111112") continue;
    if (!fam.has(c.quoteMint)) fam.set(c.quoteMint, []);
    fam.get(c.quoteMint).push(c);
  }
  return fam;
}
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

test("descendant counts: kept per new coin, equal to a full recount; no rebuild for launches, children before parents, untracked turning tracked or evictions", () => {
  const m = model();
  const mints = [];
  const add = (i, quoteMint, depth, extra = {}) => { m.upsertCoin({ mint: key(i), curve: `C${i}`, depth, quoteMint, ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "1000000", createdAt: 1000 + i, ...extra }); mints.push(key(i)); };
  for (let i = 0; i < 40; i++) add(i, null, 0);
  m.computed(); // the first pass builds the counts once
  assert.equal(m.descStats.rebuilds, 1);
  for (let i = 40; i < 600; i++) {
    const r = rnd();
    if (r < 0.15) add(i, null, 0); // a plain SOL launch
    else if (r < 0.25) add(i, ASSET, 0); // quoted in a listed asset
    else if (r < 0.3) add(i, key(i + 3), 1); // a child that arrives before its parent (backfill order)
    else if (r < 0.35) add(i, mints[Math.floor(rnd() * mints.length)], 1, { tracked: false }); // an on-demand lookup
    else add(i, mints[Math.floor(rnd() * mints.length)], 1);
    if (i % 50 === 0) m.computed();
  }
  // untracked coins turn tracked under the same parent
  for (const c of [...m.coins.values()].filter((c) => !c.tracked).slice(0, 10)) m.upsertCoin({ mint: c.mint, tracked: true });
  assert.equal(m.descStats.rebuilds, 1, "no full rebuild after the first");
  const want = fullDesc(m);
  for (const [mint, n] of want) assert.equal(m.descCache.get(mint) ?? 0, n, `descendants of ${mint}`);
  // computed() reads them: one row each
  m.version++;
  const d = m.computed();
  for (const [mint, n] of want) assert.equal(d.get(mint).descendants, n);
  // evicting idle untracked coins needs no rebuild either
  const before = m.descStats.rebuilds;
  const evicted = m.evictUntracked({ idleMs: -60_000 });
  assert.ok(evicted > 0, "some untracked coins were evicted");
  m.version++; m.computed();
  assert.equal(m.descStats.rebuilds, before);
  for (const [mint, n] of fullDesc(m)) assert.equal(m.descCache.get(mint) ?? 0, n);
});

test("descendant counts: a re-parent rebuilds them in full; a change during a sliced rebuild makes the next pass rebuild again", async () => {
  const m = model();
  for (let i = 0; i < 30; i++) m.upsertCoin({ mint: key(i), curve: `C${i}`, depth: i < 10 ? 0 : 1, quoteMint: i < 10 ? null : key(i % 10), ...base, virtualQuoteReserves: "1000000000000000", createdAt: 1000 + i });
  m.computed();
  m.upsertCoin({ mint: key(15), quoteMint: key(3) }); // moved from key(5) to key(3)
  m.version++;
  let d = m.computed();
  assert.equal(m.descStats.rebuilds, 2);
  for (const [mint, n] of fullDesc(m)) assert.equal(d.get(mint).descendants, n);
  // a launch while a sliced rebuild runs (it may or may not have counted it): that rebuild is not taken as current
  m.computeSliceMinCoins = 1; m.derivedAt = 0; m.derivedMs = 0;
  for (let i = 200; i < 3200; i++) m.upsertCoin({ mint: key(i), curve: `C${i}`, depth: 1, quoteMint: key(i % 10), ...base, virtualQuoteReserves: "1000000000000000", createdAt: 1000 + i });
  m.descStructVersion++; m.version++;
  const realGet = m.children.get.bind(m.children);
  let launched = false, sawBuilding = false;
  m.children.get = (k) => { if (!launched && m.descBuilding) { launched = true; sawBuilding = true; setImmediate(() => m.upsertCoin({ mint: key(100), curve: "C100", depth: 1, quoteMint: key(2), ...base, virtualQuoteReserves: "1000000000000000", createdAt: 5000 })); } return realGet(k); };
  const t0 = Date.now(); while (Date.now() - t0 < 1) { /* let derivedAt age */ }
  m.computed(); // starts the background pass
  for (let i = 0; i < 2000 && m.derivedVersion !== m.version; i++) await new Promise((r) => setImmediate(r));
  assert.ok(sawBuilding, "the pass rebuilt the counts");
  if (m.coins.has(key(100)) && m.descVersion !== m.descStructVersion) {
    m.derivedAt = 0; m.version++;
    m.computed();
    for (let i = 0; i < 2000 && m.derivedVersion !== m.version; i++) await new Promise((r) => setImmediate(r));
  }
  m.children.get = realGet;
  for (let i = 0; i < 50 && !m.coins.has(key(100)); i++) await new Promise((r) => setImmediate(r));
  m.derivedAt = 0; m.version++;
  m.computed();
  for (let i = 0; i < 2000 && m.derivedVersion !== m.version; i++) await new Promise((r) => setImmediate(r));
  d = m.computed();
  for (const [mint, n] of fullDesc(m)) assert.equal(d.get(mint).descendants, n, mint);
  assert.equal(m.descVersion, m.descStructVersion);
});

test("descendant counts: a change while the rebuild runs moves descStructVersion", () => {
  const m = model();
  m.upsertCoin({ mint: key(1), curve: "C1", depth: 0, quoteMint: null, ...base, virtualQuoteReserves: "1000000000000000" });
  m.computed();
  const v = m.descStructVersion;
  m.descBuilding = true;
  m.upsertCoin({ mint: key(2), curve: "C2", depth: 1, quoteMint: key(1), ...base, virtualQuoteReserves: "1000000000000000" });
  m.descBuilding = false;
  assert.equal(m.descStructVersion, v + 1);
});

test("decimals: a new mint going from unknown to the default 6 (or SOL's) keeps the per-coin memo; a real change invalidates it", () => {
  const m = model();
  const v0 = m.decVersion;
  m.setMint({ mint: key(1), decimals: 6, name: "one", symbol: "ONE" });
  m.setMint({ mint: "So11111111111111111111111111111111111111112", decimals: 9 });
  assert.equal(m.decVersion, v0, "null → 6 and SOL change nothing decimalsOf returns");
  m.setMint({ mint: key(2), decimals: 9 });
  assert.equal(m.decVersion, v0 + 1);
  m.setMint({ mint: key(1), decimals: 6 });
  assert.equal(m.decVersion, v0 + 1, "an unchanged value");
  m.setMint({ mint: key(1), decimals: null });
  assert.equal(m.decVersion, v0 + 1, "6 → unknown reads 6 still");
});

test("asset families: the index #index keeps equals a scan of every coin, holds each coin's current object, and needs no pass", () => {
  const m = model();
  for (let i = 0; i < 400; i++) {
    const q = i % 4 === 0 ? ASSET : i % 4 === 1 ? ASSET2 : i % 4 === 2 ? null : key(i - 1);
    m.upsertCoin({ mint: key(i), curve: `C${i}`, depth: q === key(i - 1) ? 1 : 0, quoteMint: q, ...base, virtualQuoteReserves: "1000000000000000", createdAt: 1000 + i, tracked: i % 9 !== 0 });
  }
  const same = () => {
    const want = scanFamilies(m), got = m.assetFamilies();
    assert.deepEqual([...got.keys()].sort(), [...want.keys()].sort());
    for (const [asset, list] of want) assert.deepEqual(got.get(asset).map((c) => c.mint), list.map((c) => c.mint), asset);
    for (const list of got.values()) for (const c of list) assert.equal(c, m.coins.get(c.mint), "the current object");
  };
  same();
  // trades replace coin objects; an untracked member turns tracked; a member moves to another asset
  for (let i = 0; i < 400; i += 4) m.upsertCoin({ mint: key(i), realQuoteReserves: String(1000 + i) });
  m.upsertCoin({ mint: key(9 * 4), tracked: true }); // i % 9 === 0 and i % 4 === 0: joins ASSET's family
  const held = m.assetFamilies().get(ASSET);
  m.upsertCoin({ mint: key(4), quoteMint: ASSET2 });
  assert.ok(held.some((c) => c.mint === key(4)), "a list a reader holds is not changed under it by a removal");
  const want = scanFamilies(m);
  assert.deepEqual(new Set(m.assetFamilies().get(ASSET).map((c) => c.mint)), new Set(want.get(ASSET).map((c) => c.mint)));
  assert.deepEqual(new Set(m.assetFamilies().get(ASSET2).map((c) => c.mint)), new Set(want.get(ASSET2).map((c) => c.mint)));
  // assetFamilies() never walks the coins
  const values = m.coins.values;
  let passes = 0;
  m.coins.values = function () { passes++; return values.call(this); };
  m.version++; m.assetFamilies(); m.familyMembers(ASSET);
  delete m.coins.values;
  assert.equal(passes, 0);
});

test("computed(): the gap between background passes follows the last pass's wall time", () => {
  assert.equal(computedGapMs(0), COMPUTED_MIN_MS);
  assert.equal(computedGapMs(1_000), COMPUTED_MIN_MS);
  assert.equal(computedGapMs(4_000), 12_000);
  assert.equal(computedGapMs(60_000), COMPUTED_MAX_GAP_MS);
});

/** The rows a full synchronous pass makes now (a throwaway copy of computed()'s math on the current coins). */
function fullRows(m) {
  const small = m.computeSliceMinCoins, saved = { derived: m.derived, v: m.derivedVersion, at: m.derivedAt, ms: m.derivedMs };
  m.computeSliceMinCoins = Infinity; m.version++;
  const d = m.computed();
  m.computeSliceMinCoins = small; m.derived = saved.derived; m.derivedVersion = saved.v; m.derivedAt = saved.at; m.derivedMs = saved.ms;
  return d;
}
const FIELDS = ["priceQuote", "priceSol", "priceUsd", "children", "descendants", "lockedQuote", "lockedUsd"];
const sameRow = (got, want, what) => { for (const f of FIELDS) assert.equal(got?.[f], want?.[f], `${what}: ${f}`); };

test("computed() between background passes: a new coin has its row at once, its parent's children / locked value / descendants move with it, a first-time parent is a root; removals recount", () => {
  const m = model();
  for (let i = 0; i < 10; i++) m.upsertCoin({ mint: key(i), curve: `C${i}`, depth: 0, quoteMint: null, ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: String(1_000_000 + i), createdAt: 1000 + i });
  m.upsertCoin({ mint: key(20), curve: "C20", depth: 1, quoteMint: key(1), ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "7000000", createdAt: 2000 });
  m.computed();
  m.computeSliceMinCoins = 1; m.derivedAt = Date.now(); m.derivedMs = 10_000; // the mainnet case: no pass for 30 s
  const passes = () => m.derivedVersion;
  const v0 = passes();
  assert.ok(!m.allRoots().some((c) => c.mint === key(0)), "key(0) has no child yet");
  // a child under a root with none, a grandchild, an untracked lookup that turns tracked, a child before its parent
  m.upsertCoin({ mint: key(30), curve: "C30", depth: 1, quoteMint: key(0), ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "3000000", createdAt: 3000 });
  m.upsertCoin({ mint: key(31), curve: "C31", depth: 2, quoteMint: key(30), ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "2000000", createdAt: 3001 });
  m.upsertCoin({ mint: key(32), curve: "C32", depth: 1, quoteMint: key(1), ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "5000000", createdAt: 3002, tracked: false });
  m.upsertCoin({ mint: key(32), tracked: true });
  m.upsertCoin({ mint: key(41), curve: "C41", depth: 1, quoteMint: key(40), ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "4000000", createdAt: 3003 });
  m.upsertCoin({ mint: key(40), curve: "C40", depth: 0, quoteMint: null, ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "4000000", createdAt: 3004 });
  assert.equal(passes(), v0, "no pass ran");
  const d = m.computed(), want = fullRows(m);
  for (const k of [0, 1, 20, 30, 31, 32, 40, 41]) sameRow(d.get(key(k)), want.get(key(k)), `key(${k})`);
  assert.ok(d.get(key(30)).priceUsd > 0, "the new coin is priced");
  assert.ok(m.allRoots().some((c) => c.mint === key(0)), "a first-time parent is listed at once");
  assert.equal(m.view(m.coins.get(key(31))).priceUsd, d.get(key(31)).priceUsd);
  // a removal (tracked turning off) and a re-parent recount their old parents
  m.upsertCoin({ mint: key(32), tracked: false });
  m.upsertCoin({ mint: key(30), quoteMint: key(2) });
  const d2 = m.computed(), want2 = fullRows(m);
  for (const k of [0, 1, 2]) for (const f of ["children", "lockedQuote", "lockedUsd"]) assert.equal(d2.get(key(k))[f], want2.get(key(k))[f], `key(${k}) ${f}`);
  sameRow(d2.get(key(30)), { ...want2.get(key(30)), descendants: d2.get(key(30)).descendants }, "key(30)"); // descendants wait for the rebuild a re-parent asks for
  assert.ok(!m.allRoots().some((c) => c.mint === key(0)), "key(0) lost its only child");
  assert.equal(passes(), v0, "still no pass");
});

test("computed(): a coin indexed while a sliced pass runs has its row in the table that pass installs", async () => {
  const m = model();
  for (let i = 0; i < 3000; i++) m.upsertCoin({ mint: key(i), curve: `C${i}`, depth: i < 20 ? 0 : 1, quoteMint: i < 20 ? null : key(i % 20), ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "1000000", createdAt: 1000 + i });
  m.computed();
  m.computeSliceMinCoins = 1; m.derivedAt = 0; m.derivedMs = 0; m.version++;
  let added = false, priced = 0;
  // half way through the pass's pricing loop (its row loop is done, so the new coin gets no row from it), launch a coin
  // that is also the first child of a childless one
  m.rootQuoteKind = function (root) {
    if (!added && ++priced === 1500) {
      added = true;
      m.upsertCoin({ mint: key(9000), curve: "C9000", depth: 2, quoteMint: key(25), ...base, virtualQuoteReserves: "1000000000000000", realQuoteReserves: "9000000", createdAt: 9000 });
    }
    return Model.prototype.rootQuoteKind.call(this, root);
  };
  const start = m.derivedVersion;
  m.computed();
  for (let i = 0; i < 5000 && m.derivedVersion === start; i++) await new Promise((r) => setImmediate(r));
  delete m.rootQuoteKind;
  assert.ok(added, "the launch happened mid-pass");
  assert.notEqual(m.derivedVersion, start, "the pass installed its table");
  const d = m.derived, want = fullRows(m);
  for (const k of [9000, 25, 5]) sameRow(d.get(key(k)), want.get(key(k)), `key(${k})`);
  assert.ok(d.get(key(9000)).priceUsd > 0);
  assert.equal(d.get(key(25)).children, 1);
});

test("coin rows: a re-read that changes only refreshedAt is not rewritten but queued, and flushRefreshed writes the queue in one transaction; any stored field still rewrites the row", async () => {
  const m = model();
  m.upsertCoin({ mint: key(1), curve: "C1", depth: 0, quoteMint: null, ...base, virtualQuoteReserves: "1000000000000000", refreshedAt: 100 });
  const up = m.db.upsertCoin.bind(m.db);
  let writes = 0;
  m.db.upsertCoin = (c) => { writes++; return up(c); };
  m.upsertCoin({ mint: key(1), ...base, virtualQuoteReserves: "1000000000000000", refreshedAt: 200 }); // the rolling refresh: the same curve
  assert.equal(writes, 0, "no row rewrite");
  assert.equal(m.get(key(1)).refreshedAt, 200, "memory has the stamp");
  assert.deepEqual([...m.refreshedDue], [[key(1), 200]]);
  let tx = 0;
  const transaction = m.db.transaction.bind(m.db);
  m.db.transaction = (fn) => { tx++; return transaction(fn); };
  assert.equal(m.flushRefreshed(), 1);
  assert.equal(tx, 1);
  assert.equal(m.refreshedDue.size, 0);
  assert.equal(m.db.allCoins().find((c) => c.mint === key(1)).refreshedAt, 200, "stored");
  m.upsertCoin({ mint: key(1), launcher: "L1", refreshedAt: 300 }); // a stored field that moves no map node
  assert.equal(writes, 1);
  assert.equal(m.refreshedDue.size, 0, "the row write carried the stamp");
  m.upsertCoin({ mint: key(1), realQuoteReserves: "5", refreshedAt: 400 });
  assert.equal(writes, 2);
  assert.equal(m.db.allCoins().find((c) => c.mint === key(1)).refreshedAt, 400);
  assert.equal(m.flushRefreshed(), 0, "nothing queued");
  for (let i = 0; i < 120; i++) m.refreshedDue.set(`none${i}`, 5);
  const many = m.db.refreshedMany.bind(m.db), sizes = []; m.db.refreshedMany = (r) => { sizes.push(r.length); return many(r); };
  assert.equal(await m.flushRefreshedSliced(50), 0); assert.deepEqual([sizes, m.refreshedDue.size], [[50, 50, 20], 0], "the server's way: small commits, the loop free between them"); m.db.refreshedMany = many;
});

test("statsAsync({ stale: true }) (GET /api/stats): the last counts at once while the next pass runs, under STATS_STALE_MS; without the flag the current ones", async () => {
  const m = model();
  m.upsertCoin({ mint: key(1), curve: "C1", depth: 0, quoteMint: null, ...base, virtualQuoteReserves: "1000000000000000" });
  const first = await m.statsAsync();
  assert.equal(first.coins, 1);
  const small = m.computeSliceMinCoins;
  m.computeSliceMinCoins = 1; // treat this index like the mainnet one
  m.upsertCoin({ mint: key(2), curve: "C2", depth: 1, quoteMint: key(1), ...base, virtualQuoteReserves: "1000000000000000" });
  const quick = await m.statsAsync({ stale: true });
  assert.equal(quick.coins, 1, "the last counts");
  assert.equal((await m.statsAsync()).coins, 2, "the current ones");
  assert.equal((await m.statsAsync({ stale: true })).coins, 2);
  m.computeSliceMinCoins = small;
  m.upsertCoin({ mint: key(3), curve: "C3", depth: 1, quoteMint: key(1), ...base, virtualQuoteReserves: "1000000000000000" });
  assert.equal((await m.statsAsync({ stale: true })).coins, 3, "a small index counts at once");
});
