// Same-ticker rows (lib/same-ticker.mjs, SAME_TICKER=on; docs/NEW-VIEW-SPEC.md 9.1): rule D as tested, the fields it reads, and
// the counts it needs from memory. The cards in lib/group-rows.mjs are in test/group-rows.test.mjs. A fake clock, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fold, cidOf, postIdOf, pairOf, matchD, REASONS, SameTicker, OLD_KEEP, NAMES_KEEP, LAUNCH_CAP, COUNT_GAP_MS, FAN_AGAIN_MS, TICK_AGAIN_MS, KEEP_MS, INDEX_MS } from "../lib/same-ticker.mjs";
import { drain } from "../lib/sliced.mjs";
import { SOL_MINT } from "../lib/jupiter.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock } from "./helpers/chain.mjs";

// the rule as the backtest wrote it (scratchpad m3 design.json "fable2-D")
const D = (m, c) => !!(m.tick && ((m.post && m.postFan <= 20) || (m.img && m.imgFan <= 5) || (m.creator && m.creatorLaunches <= 10) || (c.tickLen >= 3 && m.ageH <= 72 && (((m.post || m.img || m.creator) && (m.pair || c.old24 <= 30)) || (m.pair && c.old24 <= 10) || (m.pair && m.ageH <= 1 && (c.old24 <= 30 || c.old24names <= 5 || (c.old24 <= 100 && c.old24names <= 10))) || (m.tickIsLeadName && m.usd >= 50000 && m.ageH <= 24 && m.pair && c.old24names <= 5)))));
const M0 = { tick: true, pair: false, post: false, postFan: 0, img: false, imgFan: 0, creator: false, creatorLaunches: 0, ageH: 100, tickIsLeadName: false, usd: 0 };
const C0 = { tickLen: 4, old24: 500, old24names: 50 };

test("fold, cidOf, postIdOf, pairOf: the backtest's", () => {
  assert.deepEqual([fold("$Sky-Dive ２"), fold("ＳＫＹ"), fold(null), fold("🐸")], ["skydive2", "sky", "", ""]);
  const q = "QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco", b = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
  assert.deepEqual([cidOf(`https://ipfs.io/ipfs/${q}`), cidOf(`https://x.mypinata.cloud/ipfs/${b}?img-width=64`), cidOf("https://a.b/c.png?x=1#y"), cidOf("?x"), cidOf(""), cidOf(null)], [q, b, "https://a.b/c.png", null, null, null]);
  assert.deepEqual([postIdOf({ twitter: "https://x.com/a/status/1789?s=20" }), postIdOf({ twitter: "https://x.com/a", website: "https://twitter.com/b/status/55" }), postIdOf({ twitter: "https://x.com/a" }), postIdOf(null)], ["1789", "55", null, null]);
  assert.deepEqual([pairOf({ quoteMint: null }), pairOf({ quoteMint: SOL_MINT }), pairOf({ quoteMint: "Q" }), pairOf(null)], ["SOL", "SOL", "Q", "SOL"]);
});

test("matchD: each clause of D is a reason, in their order; some reason holds exactly when D does", () => {
  const r = (m, c = {}) => matchD({ ...M0, ...m }, { ...C0, ...c });
  assert.deepEqual(r({ tick: false, post: true, postFan: 1 }), [], "no ticker, nothing");
  assert.deepEqual([r({ post: true, postFan: 20 }), r({ post: true, postFan: 21 }), r({ post: true, postFan: 21, ageH: 72, pair: true })], [["post"], [], ["post"]]);
  assert.deepEqual([r({ img: true, imgFan: 5 }), r({ img: true, imgFan: 6 }), r({ img: true, imgFan: 6, ageH: 2 }, { old24: 30 })], [["picture"], [], ["picture"]]);
  assert.deepEqual([r({ creator: true, creatorLaunches: 10 }), r({ creator: true, creatorLaunches: 11 }), r({ creator: true, creatorLaunches: 11, ageH: 2 }, { tickLen: 2, old24: 0 })], [["launcher"], [], []]);
  assert.deepEqual([r({ pair: true, ageH: 72 }, { old24: 10 }), r({ pair: true, ageH: 73 }, { old24: 10 }), r({ pair: false, ageH: 2 }, { old24: 0 })], [["rare"], [], []]);
  assert.deepEqual([r({ pair: true, ageH: 1 }, { old24: 31, old24names: 5 }), r({ pair: true, ageH: -0.2 }, { old24: 100, old24names: 10 }), r({ pair: true, ageH: 1 }, { old24: 101, old24names: 6 })], [["hour"], ["hour"], []]);
  assert.deepEqual([r({ pair: true, ageH: 24, tickIsLeadName: true, usd: 50_000 }, { old24names: 5 }), r({ pair: true, ageH: 24, tickIsLeadName: true, usd: 49_999 }, { old24names: 5 })], [["name"], []]);
  assert.deepEqual(r({ post: true, postFan: 2, img: true, imgFan: 1, creator: true, creatorLaunches: 1, pair: true, ageH: 0.5, tickIsLeadName: true, usd: 1e6 }, { old24: 3, old24names: 2 }), REASONS);
  // every combination of the fields at the edges D tests
  let n = 0, hits = 0;
  const pick = { tick: [true, false], post: [true, false], postFan: [20, 21], img: [true, false], imgFan: [5, 6], creator: [true, false], creatorLaunches: [10, 11], ageH: [-1, 1, 1.01, 24, 72, 73, Infinity], tickIsLeadName: [true, false], usd: [50_000, 49_999], pair: [true, false] };
  const cs = [];
  for (const tickLen of [2, 3]) for (const old24 of [10, 11, 30, 31, 100, 101]) for (const old24names of [5, 6, 10, 11]) cs.push({ tickLen, old24, old24names });
  const keys = Object.keys(pick), walk = (i, m) => {
    if (i === keys.length) { for (const c of cs) { n++; const a = matchD(m, c).length > 0; if (a) hits++; assert.equal(a, D(m, c), JSON.stringify({ m, c })); } return; }
    for (const v of pick[keys[i]]) walk(i + 1, { ...m, [keys[i]]: v });
  };
  walk(0, {});
  assert.ok(n > 3e5 && hits > 0 && hits < n);
});

/** A model with what SameTicker reads: mints, coins, meta, 24 h volumes, creators. */
function fakeModel() {
  const model = { mints: new Map(), coins: new Map(), meta: new Map(), creators: new Map(), vols: new Map(), volumes() { return this.vols; } };
  model.add = (mint, { name, symbol, createdAt = null, launcher = null, creator = null, twitter = null, image = null, traded = false }) => {
    model.mints.set(mint, { mint, name, symbol, uri: `u:${mint}` }); model.coins.set(mint, { mint, createdAt, launcher, creator });
    model.meta.set(`u:${mint}`, { twitter, website: null, image });
    for (const w of [launcher, creator]) if (w) { if (!model.creators.has(w)) model.creators.set(w, new Set()); model.creators.get(w).add(mint); }
    if (traded) model.vols.set(mint, { usd: 1 });
  };
  return model;
}

test("SameTicker: the index of traded tickers, the oldest coins of a ticker, a post's and a picture's fans, in steps and once a minute", async () => {
  const clock = fakeClock(1e12), model = fakeModel(), T = new SameTicker({ model, now: clock.now, log: quiet }), nowS = 1e9;
  for (let i = 0; i < 400; i++) model.add(`o${i}`, { name: `Name ${(i * 7) % 150}`, symbol: i % 2 ? "SKY" : "$sky", createdAt: i < 3 ? null : nowS - 10 * 86_400 + i * 600, image: "https://ipfs.io/ipfs/QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco", twitter: i < 25 ? `https://x.com/a/status/${i < 21 ? 7 : 8}` : null, traded: i >= 390 });
  model.add("other", { name: "Other", symbol: "MOON", createdAt: nowS, traded: true });
  drain(T.indexGen());
  assert.deepEqual([T.tradedOf("sky").length, T.tradedOf("moon"), T.stats.index], [10, ["other"], 2]);
  clock.t += 1000; assert.equal([...T.indexGen()].length, 0, "again within INDEX_MS: nothing");
  assert.deepEqual(T.need("sky", "7", "QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco"), { tick: null, postFan: null, imgFan: null }, "not counted yet");
  assert.deepEqual(T.need("moon", null, null), { tick: null, postFan: 0, imgFan: 0 }, "no post, no picture: nothing to count of them");
  await T.count(); assert.equal(T.count(), null, "once a minute at most");
  const got = T.need("sky", "7", "QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco"), t = got.tick;
  assert.deepEqual([got.postFan, got.imgFan, t.n, t.cas.length, t.names.length, T.stats.counts], [21, 400, 400, OLD_KEEP, NAMES_KEEP, 1]);
  // old24 and old24names against a plain count, for cuts all along: exact up to what D asks, "over" beyond
  const all = [...model.coins.values()].map((c) => [c.createdAt ?? 0, fold(model.mints.get(c.mint).name)]);
  for (const cut of [0, 1, nowS - 10 * 86_400 + 5 * 600, nowS - 10 * 86_400 + 40 * 600, nowS - 9 * 86_400, nowS]) {
    const old = all.filter((x) => x[0] < cut), names = new Set(old.map((x) => x[1])).size, o = T.oldOf(t, cut);
    assert.deepEqual([o.old24, o.old24names], [Math.min(old.length, OLD_KEEP), Math.min(names, NAMES_KEEP)], `cut ${cut}`);
  }
  assert.deepEqual(T.oldOf(T.need("moon", null, null).tick, nowS), { old24: 0, old24names: 0 });
  // a post's copies come fast: counted again after FAN_AGAIN_MS; a ticker after TICK_AGAIN_MS; forgotten after KEEP_MS unused
  model.add("late", { name: "Late", symbol: "SKY", createdAt: nowS, twitter: "https://x.com/z/status/7" });
  clock.t += COUNT_GAP_MS; T.need("sky", "7", null); await T.count();
  assert.equal(T.need("sky", "7", null).postFan, 21);
  clock.t += FAN_AGAIN_MS + 1; T.need("sky", "7", null); await T.count();
  assert.deepEqual([T.need("sky", "7", null).postFan, T.need("sky", null, null).tick.n], [22, 400]);
  clock.t += TICK_AGAIN_MS; T.need("sky", null, null); clock.t += COUNT_GAP_MS; await T.count(); assert.equal(T.need("sky", null, null).tick.n, 401);
  clock.t += KEEP_MS + INDEX_MS; drain(T.indexGen()); assert.deepEqual([T.ticks.size, T.fans.size], [0, 0]);
  // what lists ask for again while a pass runs is counted by that pass: nothing left for the next one
  clock.t += COUNT_GAP_MS; T.need("sky", "7", null); const run = T.count(); T.need("sky", "7", null); T.need("moon", null, null);
  assert.ok(T.counting && T.want.size >= 2); await run;
  assert.deepEqual([...T.want], ["t:moon"], "only the key the running pass did not have is still wanted");
});

test("SameTicker: a wallet's launches in the day before the card, up to LAUNCH_CAP, by the launcher (else the curve creator)", () => {
  const clock = fakeClock(1e12), model = fakeModel(), T = new SameTicker({ model, now: clock.now, log: quiet }), first = 1e9;
  for (let i = 0; i < 5; i++) model.add(`a${i}`, { name: "x", symbol: "x", createdAt: first - i * 3600, launcher: "W" });
  model.add("old", { name: "x", symbol: "x", createdAt: first - 86_400, launcher: "W" }); model.add("after", { name: "x", symbol: "x", createdAt: first + 1, launcher: "W" });
  model.add("cr", { name: "x", symbol: "x", createdAt: first, creator: "W" }); model.add("other", { name: "x", symbol: "x", createdAt: first, launcher: "V", creator: "W" });
  assert.equal(drain(T.launchesGen("W", first)), 6, "five launched, one created with no launcher; the curve creator of another's launch is not its");
  for (let i = 0; i < 300; i++) model.add(`b${i}`, { name: "x", symbol: "x", createdAt: first - 60, launcher: "B" });
  assert.deepEqual([drain(T.launchesGen("B", first)), drain(T.launchesGen("none", first))], [LAUNCH_CAP, 0]);
});
