// Wave cards (WAVE_CARDS, lib/wave-cards.mjs, docs/THEME-CARDS-SPEC.md Stage 2): hot tags, nesting, which entries join,
// the wave card's shape, stability, and the Dec 4 19:50 page with the tags Test F gave its coins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { waveCards, hotTags, pageTopics, liftOf, topicHourRows, WaveMemory, STANDING, standingSet, SHOW_AFTER_S, HOLD_S, FRESH_S } from "../lib/wave-cards.mjs";

const NOW = 1_796_412_552;
/** A row: `tags` its stored topic tags, `dep` its deployer, `age` seconds since launch (null: unknown). */
const row = (mint, { dep = `d-${mint}`, age = 600, b = 1, extra = {} } = {}) => ({ mint, name: mint, symbol: mint.toUpperCase(), createdAt: age == null ? null : NOW - age, buyers5m: b, tf: { buyers: b }, deployer: { wallet: dep }, ...extra });
const card = (key, rows, extra = {}) => ({ kind: "post", key, post: null, family: null, buyers5m: rows.length, coinsN: rows.length, buyers: rows.length, coins: rows, ...extra });
/** Runs the pass over `cards` / `loose` with `tags` (mint → tags) on the page. */
const run = (cards, loose, tags, more = {}) => waveCards({ cards, loose, topicsOf: (m) => tags[m] ?? null, nowS: NOW, ...more });
/** `n` loose rows m0..m(n-1) tagged `t`, each its own deployer and fresh. */
const looseN = (p, n, t, tags, opt = {}) => Array.from({ length: n }, (_, i) => { const m = `${p}${i}`; tags[m] = t; return row(m, opt); });
/** Padding so a tag stays under 12% of the page: `n` untagged loose rows. */
const pad = (n) => Array.from({ length: n }, (_, i) => row(`pad${i}`));

test("hot rule: 4+ coins from 3+ deployers, 2+ launched in 6 h; standing tags and the 12% cap are never hot", () => {
  const tags = {};
  const loose = [
    ...looseN("a", 4, ["alpha"], tags),                       // hot
    ...looseN("b", 3, ["beta"], tags),                        // 3 coins: not
    ...looseN("c", 4, ["gamma"], tags, { dep: "same" }),      // 1 deployer: not
    ...looseN("e", 4, ["delta"], tags, { age: FRESH_S + 10 }), // none fresh: not
    ...looseN("f", 4, ["memes"], tags),                        // standing (memes = meme)
    ...pad(60),
  ];
  // two deployers among four coins (0 and 1 share one): not; three: yes
  const g = looseN("g", 4, ["eps"], tags).map((r, i) => ({ ...r, deployer: { wallet: `gd${Math.min(i, 2)}` } }));
  const h = looseN("h", 4, ["zeta"], tags).map((r, i) => ({ ...r, deployer: { wallet: `hd${i % 2}` } }));
  // two fresh of four: hot; one fresh: not
  const k = looseN("k", 4, ["eta"], tags).map((r, i) => ({ ...r, createdAt: i < 2 ? NOW - 60 : null }));
  const q = looseN("q", 4, ["theta"], tags).map((r, i) => ({ ...r, createdAt: i < 1 ? NOW - 60 : NOW - FRESH_S - 1 }));
  const pt = pageTopics({ cards: [], loose: [...loose, ...g, ...h, ...k, ...q], topicsOf: (m) => tags[m] ?? null, creatorOf: (r) => r.deployer.wallet, nowS: NOW });
  assert.deepEqual(hotTags(pt).map((x) => x.tag).sort(), ["alpha", "eps", "eta"]);
  assert.ok(STANDING.has("meme") && STANDING.has("internet culture") && STANDING.has("pump fun"));
  // the 12% cap: 4 of 30 coins (13%) is standing, 4 of 34 (11.8%) is not
  const t2 = {};
  const few = [...looseN("a", 4, ["alpha"], t2), ...pad(26)];
  assert.deepEqual(run([], few, t2).stats.hot, []);
  assert.deepEqual(run([], [...few, ...pad(30).map((r) => ({ ...r, mint: `x${r.mint}` }))], t2).stats.hot.map((x) => x.tag), ["alpha"]);
});

test("hot rule: the lift applies only once 3 days of this hour exist; 3x its median share passes, less fails, a median of 0 passes", () => {
  const tags = {};
  const loose = [...looseN("a", 4, ["alpha"], tags), ...pad(36)]; // share 0.1
  const day = (share) => ({ pageCoins: 100, tags: new Map(share ? [["alpha", Math.round(share * 100)]] : []) });
  assert.equal(liftOf("alpha", 0.1, [day(0.05), day(0.05)]), null, "two days: no lift yet");
  assert.deepEqual(run([], loose, tags, { history: [day(0.05), day(0.05)] }).stats.hot.map((h) => [h.tag, h.lift]), [["alpha", null]], "two days: the first two tests alone decide");
  assert.deepEqual(run([], loose, tags, { history: [day(0.05), day(0.04), day(0.05)] }).stats.hot, [], "lift 2: not hot");
  assert.deepEqual(run([], loose, tags, { history: [day(0.03), day(0.02), day(0.03), day(0.5)] }).stats.hot.map((h) => [h.tag, h.lift]), [["alpha", 3.33]], "median 0.03: lift 3.3");
  assert.deepEqual(run([], loose, tags, { history: [day(0), day(0), day(0)] }).stats.hot.map((h) => [h.tag, h.lift]), [["alpha", null]], "never seen at this hour: hot (lift reads null)");
});

test("nesting: hanukkah (all its coins also jewish) is a sub-tag inside the jewish wave; two unrelated hot tags make two waves and a coin goes with its first-listed", () => {
  const tags = {};
  const loose = [
    ...looseN("h", 5, ["hanukkah", "jewish"], tags),
    ...looseN("j", 4, ["jewish", "rabbi"], tags),
    ...looseN("x", 4, ["xmas"], tags),
    ...pad(100),
  ];
  // a coin with two unrelated hot tags: with the one it lists first
  tags.both = ["xmas", "jewish"]; loose.push(row("both"));
  const r = run([], loose, tags);
  assert.deepEqual(r.waves.map((w) => [w.tag, w.subs, w.entries.length]), [["jewish", [{ tag: "hanukkah", coinsN: 5 }, { tag: "rabbi", coinsN: 4 }], 9], ["xmas", [], 5]]);
  assert.ok(r.waves[1].entries.some((e) => e.key === "both"), "xmas first: the xmas wave");
  assert.deepEqual(r.waves[0].strays.map((x) => x.mint), ["both"], "it carries jewish too: a stray of that wave");
  assert.equal(r.waveCards[0].line.happened, "9 coins from 9 deployers: hanukkah 5, rabbi 4");
  assert.deepEqual(r.stats.hot.map((h) => [h.tag, h.coins]), [["jewish", 10], ["hanukkah", 5], ["rabbi", 4], ["xmas", 5]].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
  assert.equal(r.waveCards[0].line.subject, "Jewish");
});

test("joining: a card joins at half its coins (copies folded) and not below; a carrying coin of a card that does not join is a stray", () => {
  const tags = {};
  const loose = [...looseN("w", 4, ["wave"], tags), ...pad(60)];
  // half of 4 rows join (a copy under a row is the row's coin); 1 of 3 does not
  const half = card("half", [row("h0"), row("h1", { extra: { copies: [{ mint: "h1c", buyers: 2 }] } }), row("h2"), row("h3")], { coinsN: 5 });
  tags.h0 = ["wave"]; tags.h1 = ["Waves"]; tags.h2 = ["other"];
  const third = card("third", [row("t0"), row("t1"), row("t2")]);
  tags.t0 = ["wave"];
  const r = run([half, third], loose, tags);
  const w = r.waves[0];
  assert.deepEqual(w.entries.map((e) => e.key), ["half", "w0", "w1", "w2", "w3"]);
  assert.deepEqual(w.strays.map((x) => x.mint), ["t0"]);
  assert.equal(r.stats.strays, 1);
  assert.equal(r.stats.entriesWouldJoin, 5);
  assert.equal(r.stats.coinsWouldJoin, 8, "4 rows of the card and 4 single coins (the copy folded)");
  assert.equal(r.waveCards[0].coinsN, 9, "the card's coinsN counts its copy, as any card's");
});

test("the wave card: keys and parts the union of the members', buyers summed, the most-bought member's post, single coins lose their head and rank; apply replaces the members, off leaves the page untouched", () => {
  const tags = {};
  const a = card("n:7", [row("a0", { b: 4 }), row("a1", { b: 2 })], { kind: "narrative", narrative: { id: 7, title: "seven", theme: "other" }, buyers: 5, buyers5m: 6, post: { id: "111", handle: "small" } });
  const b = card("222", [row("b0", { b: 9 }), row("b1")], { buyers: 9, buyers5m: 10, post: { id: "222", handle: "big" }, keys: ["222", "n:8"], parts: [{ kind: "post", key: "222", title: "big", coinsN: 1, buyers5m: 9 }, { kind: "narrative", key: "n:8", title: "eight", coinsN: 1, buyers5m: 1 }] });
  for (const m of ["a0", "a1", "b0", "b1"]) tags[m] = ["wave", "extra"];
  const loose = [...looseN("w", 2, ["wave"], tags).map((r, i) => ({ ...r, rank: 10 + i, head: { line: null } })), ...pad(60)];
  const before = JSON.stringify({ a, b, loose });
  const off = run([a, b], loose, tags);
  assert.equal(JSON.stringify({ a, b, loose }), before, "the pass changes nothing it was given");
  assert.equal(off.loose, loose); assert.deepEqual(off.cards, [a, b]);
  const c = off.waveCards[0];
  assert.equal(c.key, "v:wave"); assert.equal(c.kind, "narrative");
  assert.deepEqual(c.keys, ["n:7", "222", "n:8"]);
  assert.deepEqual(c.parts.map((p) => p.key), ["n:7", "222", "n:8"]);
  assert.deepEqual(c.parts[0], { kind: "narrative", key: "n:7", title: "seven", coinsN: 2, buyers5m: 6 });
  assert.equal(c.buyers, 5 + 9 + 1 + 1); assert.equal(c.buyers5m, 6 + 10 + 1 + 1); assert.equal(c.coinsN, 6);
  assert.deepEqual(c.post, { id: "222", handle: "big" }, "the most-bought member with a post");
  // "extra" is hot too, and every coin of it carries "wave": a sub-tag
  assert.deepEqual(c.wave, { tag: "wave", subs: [{ tag: "extra", coinsN: 4 }], coinsN: 6, deployers: 6, entries: 4 });
  assert.deepEqual(c.line, { subject: "Wave", happened: "6 coins from 6 deployers: extra 4", kind: "thin", by: "server", quote: false, chips: ["ai_group"], n: 6 });
  assert.deepEqual(c.narrative, { id: 0, title: "Wave", theme: "other", newCoins1h: 0 });
  const single = c.coins.find((r) => r.mint === "w0");
  assert.equal("head" in single || "rank" in single, false);
  const on = run([a, b], loose, tags, { apply: true });
  assert.deepEqual(on.cards.map((x) => x.key), ["v:wave"]);
  assert.equal(on.loose.length, 60);
  assert.deepEqual(on.cards[0].coins.find((r) => r.mint === "a0").topics, ["wave", "extra"], "on: a row says its own tags");
  assert.equal(on.loose[0].topics, undefined, "an untagged row has none");
});

test("a wave needs 2+ entries: one 4-coin card from 3 deployers, all tagged alike and nothing else carrying the tag, is not wrapped", () => {
  const tags = {};
  const one = card("n:5", ["a0", "a1", "a2", "a3"].map((m, i) => { tags[m] = ["solo"]; return row(m, { dep: `d${Math.min(i, 2)}` }); }));
  const loose = pad(60);
  const r = run([one], loose, tags, { apply: true });
  assert.deepEqual(r.stats.hot.map((h) => [h.tag, h.coins, h.deployers]), [["solo", 4, 3]], "hot");
  assert.deepEqual([r.waves.length, r.stats.waves, r.stats.entriesWouldJoin, r.stats.coinsWouldJoin, r.waveCards.length], [0, 0, 0, 0, 0]);
  assert.equal(r.cards[0], one, "the card unchanged");
  assert.equal(r.cards[0].key, "n:5");
});

test("standing words never make a wave (the first live builds, Dec 4 21:03: memecoin, doge); WAVE_STANDING adds a word, WAVE_ALLOW takes a seed word out", () => {
  const tags = {};
  const coins = (names, t) => names.map((n, i) => { const m = `${t[0]}${i}`; tags[m] = t; return row(m, { extra: { name: n } }); });
  const loose = [
    ...coins(["Fiat Inu", "Fiat Inu", "Final Inu", "Final Inu", "Big Titty Coin", "SMOOVE OFF", "DacityCoin"], ["memecoin"]),
    ...coins(["Average Inu", "Average Inu", "SHALOM INU", "DogWifJob", "Catecoin", "dogwifquantum"], ["doge", "dogs"]),
    ...coins(["Runner A", "Runner B", "Runner C", "Runner D"], ["runners", "pve"]),
    ...coins(["Sigma A", "Sigma B", "Sigma C", "Sigma D"], ["sigma"]),
    ...pad(80),
  ];
  for (const w of ["memecoin", "meme coin", "doge", "pve", "runner", "news", "politics"]) assert.ok(STANDING.has(w === "news" ? "new" : w === "politics" ? "politic" : w), w);
  const r = run([], loose, tags);
  assert.deepEqual(r.stats.hot.map((h) => h.tag), ["sigma"], "memecoin, doge, runners, pve: standing; sigma is not");
  assert.deepEqual(r.waves.map((w) => w.tag), ["sigma"]);
  // WAVE_STANDING: "sigma" added; WAVE_ALLOW: "doge" taken out (it becomes a wave again), compared by key
  const st = standingSet({ add: ["Sigma"], allow: ["Doge", "runners"] });
  assert.equal(st.has("sigma") && !st.has("doge") && !st.has("runner") && st.has("memecoin"), true);
  const r2 = run([], loose, tags, { standing: st });
  assert.deepEqual(r2.waves.map((w) => w.tag).sort(), ["doge", "runners"]);
  assert.equal(r2.waveCards.find((c) => c.key === "v:doge").line.happened, "6 coins from 6 deployers", "\"dogs\" is the standing \"dog\": no tag after the counts");
  assert.equal(standingSet().size, STANDING.size, "nothing added or taken: the seed");
});

test("stability: shown once hot in two builds a minute apart, kept 10 minutes after it was last hot; a member leaves 10 minutes after it last joined", () => {
  const tags = {};
  const ws = looseN("w", 4, ["wave"], tags);
  const big = card("big", [row("c0"), row("c1")]);
  tags.c0 = ["wave"];
  const mem = new WaveMemory();
  const at = (t, loose, cards = [big]) => waveCards({ cards, loose: [...loose, ...pad(60)], topicsOf: (m) => tags[m] ?? null, nowS: NOW + t, memory: mem });
  assert.equal(at(0, ws).stats.waves, 0, "first build: not yet");
  assert.equal(at(SHOW_AFTER_S - 1, ws).stats.waves, 0, "under a minute later: not yet");
  assert.deepEqual(at(SHOW_AFTER_S, ws).waves.map((w) => [w.tag, w.entries.map((e) => e.key)]), [["wave", ["big", "w0", "w1", "w2", "w3"]]]);
  // the card's carrier leaves its tags: it no longer joins but is held for HOLD_S
  tags.c0 = ["other"];
  const t1 = SHOW_AFTER_S + 30;
  assert.deepEqual(at(t1, ws).waves[0].entries.filter((e) => e.held).map((e) => e.key), ["big"]);
  // not hot any more (two coins left the page): held as it was
  const two = ws.slice(0, 2);
  const held = at(t1 + 60, two);
  assert.deepEqual(held.waves.map((w) => [w.tag, w.held, w.entries.map((e) => e.key)]), [["wave", true, ["big", "w0", "w1"]]]);
  assert.equal(at(SHOW_AFTER_S + HOLD_S - 1, two).stats.waves, 1, "the member hold and the wave hold still run");
  const late = at(t1 + HOLD_S, two);
  assert.equal(late.stats.waves, 0, "10 minutes not hot: gone");
  assert.equal(mem.size, 0);
});

test("topicHourRows: the page itself and every tag with 2+ coins; nothing when no coin has tags", () => {
  const tags = {};
  const loose = [...looseN("a", 3, ["alpha"], tags), ...looseN("b", 1, ["beta"], tags), ...pad(4)];
  const pt = pageTopics({ cards: [], loose, topicsOf: (m) => tags[m] ?? null, creatorOf: (r) => r.deployer.wallet, nowS: NOW });
  assert.deepEqual(topicHourRows(pt), [{ tag: "", coins: 8, deployers: 8 }, { tag: "alpha", coins: 3, deployers: 3 }]);
  assert.deepEqual(topicHourRows(pageTopics({ cards: [], loose: pad(4), topicsOf: () => null, creatorOf: () => null, nowS: NOW })), []);
});

test("the Dec 4 19:50 page (Test F tags): one jewish wave with hanukkah inside, jewdog a stray; every wave it forms; one pass in a few ms", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/wave-cards/dec4-page.json", import.meta.url), "utf8"));
  const topicsOf = (m) => f.topics[m] ?? null;
  const t0 = performance.now();
  let r;
  for (let i = 0; i < 20; i++) r = waveCards({ cards: f.cards, loose: f.loose, topicsOf, nowS: f.asOf });
  const ms = (performance.now() - t0) / 20;
  assert.ok(ms < 25, `one pass over ${f.cards.length} cards and ${f.loose.length} single coins took ${ms.toFixed(2)} ms`);
  // every wave the page forms, with its coins (copies folded) and entries
  assert.deepEqual(r.waves.map((w) => [w.tag, w.rows, w.entries.length, w.subs.map((s) => s.tag)]), [["quantum", 23, 18, []], ["christmas", 14, 12, []], ["jewish", 15, 9, ["hanukkah"]]]);
  const j = r.waves.find((w) => w.tag === "jewish");
  const names = j.entries.flatMap((e) => (e.card ? e.card.coins : [e.row]).map((x) => x.name));
  for (const n of ["Rabbi", "goy", "GOY", "Goyim", "Hanukkoin", "Hanukkah coin", "Hanukkat", "Kiss The Wall", "Happy Hannukah", "Hanukkah Inu", "Juicy Enormous Waifu"]) assert.ok(names.includes(n), n);
  assert.equal(names.filter((n) => n === "Rabbi").length, 3);
  assert.ok(j.entries.some((e) => e.key === "n:3161"), "the hanukkah-celebration card joins whole (3 of its 4 coins tagged)");
  // a single coin tagged "jewish" only (its own post card): rule 3 takes it; not on the spec's expected list
  assert.ok(names.includes("Infinite Callout Glitch"));
  assert.deepEqual(j.strays.map((x) => x.name), ["jewdog"], "jewdog sits on a 3-coin card of another story");
  assert.equal(r.waveCards.find((c) => c.key === "v:jewish").line.happened, "15 coins from 15 deployers: hanukkah 7, rabbi 3, goy 2");
});
