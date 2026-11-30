// The stories grouping in steps (lib/stories.mjs groupStoriesGen, run by lib/coinrows.mjs on the sliced scheduler): the
// same result as groupStories, yields labelled "group:<phase>", the memory read once at the start (a build recording
// into it meanwhile changes nothing), the chaining guard's one-walk graph (cutGraph) against a union-find per label, and
// titleFitsName in prepared halves. Plain rows and look-ups: no index, no sqlite, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupStories, groupStoriesGen, cutGraph } from "../lib/stories.mjs";
import { titleFitsName, fitTitle, fitName, fitsPrepared } from "../lib/narrtags.mjs";
import { drain } from "../lib/sliced.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";

const NOW = 1_800_000_000;
/** A seeded random source (the same worlds every run). */
const rng = (seed) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const WORDS = ["dog", "cat", "pepe", "moon", "frog", "trump", "baby", "king", "ai", "jensen"];

/** A random page: rows with parents, posts, tags (some unsure), subjects, wake-ups, named things and story starts. */
function world(seed, n) {
  const rnd = rng(seed), pick = (a) => a[Math.floor(rnd() * a.length)];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const w = pick(WORDS), w2 = pick(WORDS);
    rows.push({
      mint: `M${i}x`, name: rnd() < 0.5 ? `${w} ${w2}` : w, symbol: w.toUpperCase(), image: rnd() < 0.2 ? `img${Math.floor(rnd() * 5)}` : `img-${i}`,
      buyers5m: Math.floor(rnd() * 20), liqUsd: 5000 + Math.floor(rnd() * 50000), mcapUsd: 10000 + Math.floor(rnd() * 100000), createdAt: NOW - Math.floor(rnd() * 7200),
      parent: rnd() < 0.4 && i > 0 ? { mint: `M${Math.floor(rnd() * i)}x`, symbol: "P" } : null, tf: { buyers: 5, volUsd: 500 },
    });
  }
  const posts = {};
  for (let k = 0; k < 6; k++) posts[`19${k}0000000000000000`] = { handle: `h${k}`, text: k % 2 ? "words here" : "https://x" };
  const ids = {}, tags = {}, answered = {}, refs = {}, started = {};
  const narr = Array.from({ length: 6 }, (_, k) => ({ id: k + 1, title: `${pick(WORDS)} ${pick(WORDS)}`, theme: pick(["a", "b"]) }));
  const ents = Array.from({ length: 5 }, (_, k) => ({ id: k + 1, name: `E${k}`, kind: "x" }));
  for (const r of rows) {
    if (rnd() < 0.3) ids[r.mint] = pick(Object.keys(posts));
    const u = rnd();
    if (u < 0.5) tags[r.mint] = pick(narr); else if (u < 0.55) tags[r.mint] = { ...pick(narr), unsure: true };
    if (rnd() < 0.3) answered[r.mint] = true;
    if (rnd() < 0.3) refs[r.mint] = [{ ...pick(ents), how: rnd() < 0.2 ? "parody" : "ref" }];
    if (rnd() < 0.3) started[r.mint] = NOW - 3600 - Math.floor(rnd() * 3600);
  }
  const subjects = rnd() < 0.5 ? { 1: { key: "t:s1", title: "Subj", quiet: false }, 2: { key: "t:s1", title: "Subj", quiet: false } } : {};
  const wakes = new Map();
  for (const r of rows) if (rnd() < 0.08) wakes.set(r.mint, { mint: r.mint, symbol: r.symbol, image: null, startedAt: NOW - 600, postId: rnd() < 0.5 ? pick(Object.keys(posts)) : null });
  return { rnd, pick, rows, posts, ids, tags, answered, subjects, wakes, refs, started };
}
const argsOf = (W, rows, sticky) => ({
  rows, postIdOf: (r) => W.ids[r.mint] ?? null, postOf: (id) => W.posts[id] ?? null, wakes: W.wakes, nowMs: NOW * 1000,
  tagOf: (r) => W.tags[r.mint] ?? null, newCoins1hOf: (id) => id, subjectOf: (t) => W.subjects[t.id] ?? null, answeredOf: (r) => !!W.answered[r.mint], keepAll: true, sticky,
  links: { refsOf: (r) => W.refs[r.mint] ?? [], specific: (id) => id !== 5, startedOf: (m) => W.started[m] ?? null },
});

test("groupStoriesGen in steps gives what groupStories gives, with memory carried over builds; every yield is a group:<phase> label", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const W = world(seed, 20 + seed * 3), ma = new StoryMemory(), mb = new StoryMemory();
    for (let round = 0; round < 3; round++) {
      const rows = W.rows.filter(() => W.rnd() < 0.9), at = NOW + round * 60;
      for (const r of W.rows) if (W.rnd() < 0.1) W.ids[r.mint] = W.rnd() < 0.5 ? undefined : W.pick(Object.keys(W.posts));
      const a = groupStories(argsOf(W, rows, ma.view(at)));
      const gen = groupStoriesGen(argsOf(W, rows, mb.view(at))), labels = [];
      let r;
      while (!(r = gen.next()).done) labels.push(r.value);
      assert.deepStrictEqual(r.value, a, `seed ${seed} round ${round}`);
      assert.ok(labels.length >= 5, "the phases yield at least once each");
      for (const l of labels) assert.match(l, /^group:[a-z]+$/);
      ma.record(a, at); mb.record(r.value, at);
    }
  }
  assert.deepStrictEqual(drain(groupStoriesGen()), groupStories(), "no arguments: the empty grouping either way");
});

test("the memory is read once, in the first steps: a build that records into it while this one is paused changes nothing here", () => {
  const W = world(7, 80), mem = new StoryMemory();
  mem.record(groupStories(argsOf(W, W.rows, mem.view(NOW))), NOW); // a memory with holds
  for (const r of W.rows) if (W.rnd() < 0.3) W.tags[r.mint] = null; // some reasons no longer stand: released, held or not
  const fresh = groupStories(argsOf(W, W.rows, new StoryMemory().view(NOW + 60))); // the same page with no memory
  const copy = new StoryMemory(); copy.coins = new Map(mem.coins); copy.cards = new Map(mem.cards);
  const want = groupStories(argsOf(W, W.rows, copy.view(NOW + 60)));
  assert.notDeepStrictEqual(want, fresh, "the memory matters for this page");
  const gen = groupStoriesGen(argsOf(W, W.rows, mem.view(NOW + 60)));
  let r;
  while (!(r = gen.next()).done) if (r.value === "group:memory") { mem.coins.clear(); mem.cards.clear(); } // another build forgets everything
  assert.deepStrictEqual(r.value, want);
});

test("cutGraph: the pieces without each label are the groups a union-find of every other label (and prior card) makes", () => {
  const rnd = rng(11);
  for (let t = 0; t < 300; t++) {
    const n = 2 + Math.floor(rnd() * 30), nl = 1 + Math.floor(rnd() * 8), nh = Math.floor(rnd() * 4);
    const sub = () => { const s = new Set(); const k = 1 + Math.floor(rnd() * 5); for (let j = 0; j < k; j++) s.add(Math.floor(rnd() * n)); return s; };
    const LS = Array.from({ length: nl }, () => ({ idx: sub() })), HS = Array.from({ length: nh }, () => ({ idx: sub(), label: rnd() < 0.5 ? Math.floor(rnd() * nl) : -1 }));
    const G = cutGraph(n, LS, HS);
    const deg = new Array(n).fill(0);
    for (const X of [...LS, ...HS]) for (const i of X.idx) deg[i]++;
    assert.deepEqual([...G.deg], deg);
    for (let li = 0; li < nl; li++) {
      // brute force: union-find over the other labels, prior cards joined with their key's label unless it is this one
      const up = Array.from({ length: n }, (_, i) => i), find = (i) => (up[i] === i ? i : (up[i] = find(up[i]))), join = (a, b) => { up[find(a)] = find(b); };
      const joinAll = (s) => { const a = [...s]; for (const x of a) join(a[0], x); };
      LS.forEach((M, j) => { if (j !== li) joinAll(M.idx); });
      for (const H of HS) joinAll(H.label >= 0 && H.label !== li ? [...H.idx, ...LS[H.label].idx] : H.idx);
      const others = new Set();
      LS.forEach((M, j) => { if (j !== li) for (const i of M.idx) others.add(i); });
      for (const H of HS) for (const i of H.idx) others.add(i);
      const pieceOf = G.around(li), per = new Map();
      for (const i of LS[li].idx) {
        assert.equal(G.deg[i] >= 2, others.has(i));
        if (!others.has(i)) continue;
        for (const j of LS[li].idx) if (others.has(j)) assert.equal(pieceOf(i) === pieceOf(j), find(i) === find(j), `trial ${t} label ${li}: ${i} ${j}`);
        per.set(pieceOf(i), true);
      }
      for (const [r, m] of G.members(li, per)) {
        const root = find([...LS[li].idx].find((i) => others.has(i) && pieceOf(i) === r));
        const want = [];
        for (let i = 0; i < n; i++) if (others.has(i) && find(i) === root) want.push(i);
        assert.deepEqual(m, want, `trial ${t} label ${li} piece ${r}`);
      }
    }
  }
});

test("titleFitsName in prepared halves: fitsPrepared(fitTitle(title), fitName(coin)) is titleFitsName(title, coin)", () => {
  const titles = ["trump files on bigfoot", "fiona the hippo", "dogs in hats", "the baby coin", "nema the cat", "anything", "ai agents", "2024", "jensen ceo return", "", "pepe the frog"];
  const coins = [{ name: "Turkey Time", symbol: "TURKEY" }, { name: "Bigfoot", symbol: "BF" }, { name: "BabyFiona", symbol: "BBF" }, { name: "Dog", symbol: "D" }, { name: "The Baby Coin", symbol: "THE" },
    { name: "Catalyst", symbol: "CTL" }, { name: null, symbol: undefined }, { name: "AI", symbol: "AI" }, { name: "2024", symbol: "2024" }, { name: "Jensen", symbol: "JENSEN" }, { name: "PepeFrog", symbol: "PF" }];
  let yes = 0;
  for (const t of titles) for (const c of coins) { const v = titleFitsName(t, c); if (v) yes++; assert.equal(fitsPrepared(fitTitle(t), fitName(c)), v, `${t} / ${c.name}`); }
  assert.ok(yes > 0);
});
