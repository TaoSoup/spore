// The story-links eval tooling (scripts/story-replay.mjs, scripts/story-snapshot.mjs; docs/STORY-LINKS-SPEC.md P4): a
// 3-snapshot synthetic page (the Nov 28 WLFI split beside a gta 6 card, Bitcoin and Christmas stories and two joke
// tickers) replayed as the page groups today and with story links, every score checked, and the CLI's exit code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  replay, replayMode, marksOf, checkPairs, resolveSide, scoreList, placements, churnOf, noWhyOf, umbrellaOnlyCards,
  largestShare, linksOf, groupSnapshot, loadSnapshots, parseArgs, MARKS,
} from "../scripts/story-replay.mjs";
import { parseArgs as snapArgs, takeSnapshot } from "../scripts/story-snapshot.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/story-replay.mjs", import.meta.url));
const DRAFT = fileURLToPath(new URL("./fixtures/story-links/pairs.draft.json", import.meta.url));
const T0 = 1_770_000_000;
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
const P_ZILLA = idAt(T0 - 900, 1);
const row = (mint, o = {}) => ({
  mint, name: `${mint} coin`, symbol: mint.toUpperCase(), image: `img-${mint}`, createdAt: T0 - 7200, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10,
  tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o,
});
const ENT = { 1: "USD1 stablecoin", 2: "World Liberty Financial", 9: "Bitcoin", 10: "Christmas" };
const ref = (id, how = "ref") => ({ id, name: ENT[id], kind: "org", how });
const BTC = { id: 31, title: "bitcoin", theme: "crypto native" }, XM = { id: 32, title: "christmas", theme: "culture & memes" }, GTA = { id: 23, title: "gta 6", theme: "gaming" };

// One snapshot as GET /api/stories/snapshot gives it.
const snap = (nowS, { retag = {}, refs: moreRefs = {} } = {}) => {
  const rows = [
    row("wlfi", { name: "We Literally Fuck Investors", symbol: "WLFI", buyers5m: 40 }), row("tremp", { name: "eruc tremp", symbol: "tremp" }),
    row("usd1a", { name: "Useless Shitty Dollar 1", symbol: "USD1" }), row("usd1b", { name: "United States Dog Shit 1", symbol: "USD1" }),
    row("kid", { name: "I Am Not Corrupt", symbol: "TRUMP", parent: { mint: "wlfi", symbol: "WLFI" }, createdAt: T0 - 600 }),
    row("btcp", { name: "Big Titty Coin", symbol: "BTC" }), row("btc1", { name: "Bitcoin pizza", symbol: "PIZZA" }), row("btc2", { name: "Satoshi", symbol: "SATO" }),
    row("xmasp", { name: "Xtra Massive Ass Season", symbol: "XMAS" }), row("x1", { name: "Santa", symbol: "SANTA" }), row("x2", { name: "Elf", symbol: "ELF" }),
    ...["g1", "g2", "g3", "g4", "g5", "g6"].map((m) => row(m, { name: `Vice ${m}`, symbol: m.toUpperCase() })),
  ];
  const tags = { btc1: BTC, btc2: BTC, x1: XM, x2: XM, g1: GTA, g2: GTA, g3: GTA, g4: GTA, g5: GTA, g6: GTA, ...retag };
  return {
    v: 1, at: nowS * 1000, nowS, tf: "5m", links: "shadow", tagging: true, rows,
    ids: { wlfi: P_ZILLA, tremp: P_ZILLA }, posts: { [P_ZILLA]: { handle: "coffeezilla", text: "World Liberty Financial insiders sold" } },
    wakes: {}, tags, answered: Object.fromEntries(rows.map((r) => [r.mint, true])), subjects: {}, newCoins1h: {},
    texts: { wlfi: { mint: "wlfi", name: "We Literally Fuck Investors", symbol: "WLFI", description: null } },
    refs: {
      wlfi: [ref(2, "parody")], tremp: [ref(2)], usd1a: [ref(1, "parody"), ref(2, "parody")], usd1b: [ref(1, "parody"), ref(2, "parody")],
      btcp: [ref(9, "parody")], btc1: [ref(9)], btc2: [ref(9)], xmasp: [ref(10, "parody")], x1: [ref(10)], x2: [ref(10)], ...moreRefs,
    },
    specific: { 1: true, 2: true, 9: false, 10: false }, parody: { usd1a: { ticker: "USD1" }, btcp: { ticker: "BTC" } }, started: { wlfi: T0 - 3600 },
  };
};
// Three 5-minute builds; in the third, $SATO is read again and tagged as a Christmas coin.
const SNAPS = () => [snap(T0 - 600), snap(T0 - 300), snap(T0, { retag: { btc2: XM } })];
const PAIRS = {
  must: [["wlfi", "tremp", "WLFI with tremp"], ["wlfi", ["usd1a", "usd1b"], "WLFI with the USD1 parodies"], ["wlfi", { parent: "wlfi", symbol: "TRUMP" }, "WLFI with its child"]],
  cannot: [["btcp", { narrativeHas: "bitcoin" }, "BTC parody with Bitcoin coins"], ["xmasp", { narrativeHas: "christmas" }, "XMAS parody with Christmas coins"]],
  soft: [["btc1", "x1", "unrelated"]],
};

test("today's grouping misses the WLFI story; with links it is one card and every mark passes", () => {
  const r = replay(SNAPS(), PAIRS);
  assert.equal(r.snapshots, 3);
  // now: only the post pair is grouped (1 of 4 must-link pairs per snapshot); nothing wrongly grouped
  assert.deepEqual([r.now.must.linked, r.now.must.n], [3, 12]);
  assert.equal(r.now.recall, 0.25);
  assert.equal(r.now.precision, 1);
  // links: all four, the joke tickers stay out of the Bitcoin and Christmas stories
  assert.deepEqual([r.links.must.linked, r.links.must.n], [12, 12]);
  assert.equal(r.links.recall, 1);
  assert.deepEqual([r.links.cannot.linked, r.links.cannot.n], [0, 12], "2 + 2 pairs per snapshot; in the third BTC x 1 and XMAS x 3 once SATO is a Christmas coin");
  assert.equal(r.links.precision, 1);
  assert.equal(r.links.noWhy, 0);
  assert.deepEqual(r.links.umbrellaOnly, []);
  assert.deepEqual(r.links.soft, { n: 3, linked: 0 });
  // the gta 6 card (6 of 17 coins) stays the largest; the WLFI card (5) does not pass it
  assert.equal(r.now.largest, Math.round((6 / 17) * 1e4) / 1e4);
  assert.equal(r.links.largest, r.now.largest);
  assert.deepEqual(r.marks.map((m) => [m.mark, m.ok]), [["precision", true], ["recall", true], ["noWhy", true], ["umbrellaOnly", true], ["largest", true]]);
  assert.equal(r.pass, true);
  assert.equal(r.links.snapshots.length, 3);
  assert.deepEqual(r.links.snapshots[0].must, [4, 4]);
});

test("churn: the same page twice moves nothing; a re-tag moves one coin", () => {
  const now = replayMode(SNAPS(), checkPairs(PAIRS), { mode: "now" });
  assert.equal(now.churn.steps.length, 2);
  assert.deepEqual(now.churn.steps[0], { at: T0 - 300, coinsMoved: 0, cardsRekeyed: 0 });
  assert.equal(now.churn.steps[1].coinsMoved, 1, "$SATO left the Bitcoin card for the Christmas one");
  assert.equal(now.churn.coinsMoved, 1);
  // cards re-keyed: a card whose coins mostly sat under another key before
  const prev = new Map([["a", "k1"], ["b", "k1"], ["c", "k2"], ["d", null]]);
  const cur = new Map([["a", "k9"], ["b", "k9"], ["c", "k2"], ["d", "k2"], ["e", "k2"]]);
  assert.deepEqual(churnOf(prev, cur), { coinsMoved: 3, cardsRekeyed: 1 });
});

test("pass marks fail: recall in today's grouping, a cannot-link pair grouped, the largest card grown", () => {
  const r = replay(SNAPS(), PAIRS, { mode: "now" });
  assert.equal(r.links, undefined);
  assert.deepEqual(r.marks.filter((m) => !m.ok).map((m) => m.mark), ["recall"]);
  assert.equal(r.pass, false);
  // a hand-entered sidecar calling Bitcoin specific: the BTC parody joins the Bitcoin coins (a cannot-link pair grouped)
  // and the e:9 card is joined by an umbrella name only where no narrative holds it
  const side = { specific: { 9: true } };
  const bad = replay(SNAPS(), PAIRS, { mode: "links", side });
  assert.ok(bad.links.cannot.linked > 0);
  assert.ok(bad.links.precision < MARKS.precision);
  assert.ok(bad.links.violations.some((v) => v.a === "btcp" || v.b === "btcp"));
  assert.equal(bad.pass, false);
  // the largest-share mark compares with today's grouping
  const m = marksOf({ mode: "links", precision: 1, recall: 1, noWhy: 0, umbrellaOnly: [], largest: 0.5 }, { largest: 0.4 });
  assert.deepEqual(m.find((x) => x.mark === "largest").ok, false);
  // no must-link pair on the page: recall unknown, a failed mark
  assert.equal(marksOf({ mode: "now", precision: 1, recall: null, noWhy: 0, umbrellaOnly: [], largest: 0 }).find((x) => x.mark === "recall").ok, false);
});

test("umbrella-only cards and coins without a why are counted", () => {
  const g = { cards: [
    { key: "e:9", keys: ["e:9"], entity: { id: 9, name: "Bitcoin", kind: "asset" }, coins: [{ mint: "a", why: { how: "entity", ref: "Bitcoin" } }, { mint: "b" }] },
    { key: "e:2", keys: ["e:2", "n:5"], entity: { id: 2, name: "World Liberty Financial", kind: "org" }, coins: [{ mint: "c", why: { how: "entity" } }] },
    { key: "e:7", entity: { id: 7, name: "Acme", kind: "org" }, coins: [{ mint: "d", why: { how: "entity" } }] },
  ], loose: [], stats: { noWhy: 2 } };
  // e:9 by its name; e:7 because the day counts call it an umbrella; e:2 has a narrative beside it
  const links = { specific: (id) => id !== 7, names: new Map() };
  assert.deepEqual(umbrellaOnlyCards(g, links).map((c) => c.key), ["e:9", "e:7"]);
  assert.deepEqual(umbrellaOnlyCards(g, null).map((c) => c.key), ["e:9"]);
  assert.deepEqual(umbrellaOnlyCards(g, links, []).map((c) => c.key), ["e:7"], "the pairs file's umbrella list replaces the built-in one");
  assert.equal(noWhyOf(g), 3, "one card coin without a why plus the two the grouping sent loose");
  assert.equal(largestShare({ cards: [{ key: "k", coins: [{ mint: "a", copies: [{ mint: "a2" }] }] }], loose: [{ mint: "z" }] }), Math.round((2 / 3) * 1e4) / 1e4);
});

test("pairs: sides resolve by mint, list and selector; only coins on the page count; a pair is counted once", () => {
  const s = snap(T0);
  assert.deepEqual(resolveSide({ symbol: "$usd1" }, s), ["usd1a", "usd1b"]);
  assert.deepEqual(resolveSide({ parent: "wlfi" }, s), ["kid"]);
  assert.deepEqual(resolveSide({ narrative: ["Bitcoin", "christmas"], not: "x2" }, s), ["btc1", "btc2", "x1"]);
  assert.deepEqual(resolveSide({ narrativeHas: "gta", name: "Vice g1" }, s), ["g1"]);
  const where = new Map([["usd1a", "k"], ["usd1b", "k"], ["wlfi", null]]);
  const sc = scoreList([["usd1a", "usd1b", "x"], ["usd1b", "usd1a", "again"], ["usd1a", "usd1a"], ["wlfi", "usd1a"], ["gone", "usd1a"]], s, where);
  assert.deepEqual([sc.n, sc.linked], [2, 1]);
  assert.throws(() => checkPairs({ must: [["a"]] }), /not \[a, b, note\]/);
  assert.throws(() => checkPairs({ cannot: "x" }), /not a list/);
  // the draft file parses and resolves on a snapshot without throwing (its mints are not on this page: nothing counted)
  const draft = checkPairs(JSON.parse(readFileSync(DRAFT, "utf8")));
  assert.ok(draft.must.length >= 3 && draft.cannot.length >= 6 && draft.soft.length >= 1);
  const r = replayMode([s], draft, { mode: "links" });
  assert.equal(r.must.n, 0);
});

test("every loose coin is scored, however far down the list: a must-link left loose far down is a miss, and the largest share counts it", () => {
  const s = snap(T0);
  // 40 loose coins listed ahead of them push the USD1 parodies far down (every loose row is on the page since Nov 30 2026)
  s.rows = [...Array.from({ length: 40 }, (_, i) => row(`z${i}`, { name: `filler ${i}`, symbol: `Z${i}`, buyers5m: 500 - i })), ...s.rows];
  s.answered = Object.fromEntries(s.rows.map((r) => [r.mint, true]));
  const g = groupSnapshot(s);
  assert.ok(g.loose.length > 30 && g.loose.some((r) => r.mint === "usd1a"), "no loose cap");
  const where = placements(g);
  assert.equal(where.get("usd1a"), null, "still placed (loose)");
  assert.equal(where.size, s.rows.length);
  const now = replayMode([s], PAIRS, { mode: "now" });
  assert.ok(now.misses.some((x) => [x.a, x.b].includes("usd1a") && [x.a, x.b].includes("wlfi")), "counted as a miss");
  assert.equal(now.snapshots[0].coins, s.rows.length);
  assert.equal(largestShare(g), Math.round((Math.max(...(g.all ?? g.cards).map((c) => c.coins.reduce((n, r) => n + 1 + (r.copies?.length ?? 0), 0))) / s.rows.length) * 1e4) / 1e4);
});

test("links look-ups: the sidecar wins, an unflagged id is specific unless its name is an umbrella; groupSnapshot without links is the page", () => {
  const s = snap(T0);
  const L = linksOf(s, { refs: { g1: [{ id: 50, name: "Rockstar Games", kind: "org", how: "ref" }], g2: [{ id: 51, name: "Bitcoin", kind: "asset", how: "ref" }] }, started: { kid: 5 } });
  assert.equal(L.specific(50), true);
  assert.equal(L.specific(51), false);
  assert.equal(L.specific(9), false);
  assert.equal(L.startedOf("kid"), 5);
  assert.equal(L.startedOf("wlfi"), T0 - 3600);
  assert.deepEqual(L.refsOf({ mint: "g1" }).map((x) => x.id), [50]);
  const g = groupSnapshot(s);
  assert.equal(g.stats.links, undefined);
  assert.equal(placements(g).get("wlfi"), P_ZILLA);
});

test("CLI: exit 0 when the marks pass, 1 when one fails, 2 on bad input; snapshots load oldest first", () => {
  const dir = mkdtempSync(join(tmpdir(), "story-replay-"));
  try {
    const snaps = SNAPS();
    for (const s of [snaps[2], snaps[0], snaps[1]]) writeFileSync(join(dir, `snap-${s.nowS}.json`), JSON.stringify(s));
    writeFileSync(join(dir, "notes.txt"), "not a snapshot");
    assert.deepEqual(loadSnapshots(dir).map((s) => s.nowS), [T0 - 600, T0 - 300, T0]);
    const pairs = join(dir, "pairs.json");
    writeFileSync(pairs, JSON.stringify(PAIRS));
    const run = (...a) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", SCRIPT, ...a], { encoding: "utf8" });
    const ok = run("--snaps", dir, "--pairs", pairs);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /PASS$/m);
    const now = run("--snaps", dir, "--pairs", pairs, "--mode", "now");
    assert.equal(now.status, 1);
    assert.match(now.stdout, /FAIL {2}recall/);
    assert.match(now.stdout, /must, apart: \$WLFI "We Literally Fuck Investors"/);
    const js = run("--snaps", dir, "--pairs", pairs, "--json");
    assert.equal(JSON.parse(js.stdout).pass, true);
    const side = join(dir, "side.json");
    writeFileSync(side, JSON.stringify({ specific: { 9: true } }));
    assert.equal(run("--snaps", dir, "--pairs", pairs, "--refs", side).status, 1);
    assert.equal(run("--snaps", dir).status, 2);
    assert.equal(run("--snaps", join(dir, "missing"), "--pairs", pairs).status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => parseArgs(["--snaps", "a", "--pairs", "b", "--mode", "x"]), /links or now/);
});

test("story-snapshot: arguments, this machine only, one file per snapshot", async () => {
  assert.throws(() => snapArgs([]), /--out/);
  assert.throws(() => snapArgs(["--out", "x", "--url", "http://example.com:8793"]), /this machine/);
  assert.throws(() => snapArgs(["--out", "x", "--tf", "2m"]), /--tf/);
  assert.deepEqual(snapArgs(["--out", "x", "--every", "60", "--count", "3"]), { url: "http://localhost:8793", tf: "5m", every: 60, count: 3, out: "x" });
  const dir = mkdtempSync(join(tmpdir(), "story-snap-"));
  try {
    const s = snap(T0);
    let asked = null;
    const r = await takeSnapshot({ out: dir, fetchFn: async (u) => { asked = u; return { ok: true, status: 200, json: async () => s }; } });
    assert.equal(asked, "http://localhost:8793/api/stories/snapshot?tf=5m");
    assert.equal(r.rows, s.rows.length);
    assert.deepEqual(readdirSync(dir), [`snap-${T0}.json`]);
    await assert.rejects(takeSnapshot({ out: dir, fetchFn: async () => ({ ok: false, status: 404 }) }), /404/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("groupSnapshot: the snapshot's wide parents glue nothing in the replay, as on the page", () => {
  const r = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint, image: null, buyers5m: 5, mcapUsd: 1e4, liqUsd: 5e3, tf: { buyers: 5, volUsd: 100 }, parent: null, ...o });
  const s = { v: 1, at: 1_770_000_000_000, nowS: 1_770_000_000, rows: [r("a", { parent: { mint: "W" } }), r("b", { parent: { mint: "W" } })], wakes: { W: { mint: "W", symbol: "WBTC", startedAt: 1, postId: null } } };
  assert.deepEqual(groupSnapshot(s).cards.map((c) => c.key), ["W"], "an older snapshot (no wide list) groups as before");
  assert.deepEqual(groupSnapshot({ ...s, wide: ["W"] }).cards.length, 0);
});
