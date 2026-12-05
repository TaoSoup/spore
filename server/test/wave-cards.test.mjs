// Wave cards (WAVE_CARDS, lib/wave-cards.mjs, docs/THEME-CARDS-SPEC.md Stage 2): hot tags, nesting, which entries join,
// the wave card's shape, stability, and the Dec 4 19:50 page with the tags Test F gave its coins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { waveCards, waveLine, waveLead, namesTag, hotTags, pageTopics, liftOf, topicHourRows, runsOf, WaveMemory, STANDING, standingSet, SHOW_AFTER_S, HOLD_S, FRESH_S } from "../lib/wave-cards.mjs";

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

test("joining: a card joins when its carriers outnumber its coins tagged otherwise (copies folded, untagged coins count for neither); a carrying coin of a card that does not join is a stray", () => {
  const tags = {};
  const loose = [...looseN("w", 4, ["wave"], tags), ...pad(60)];
  // 2 carriers of 4 rows against 1 tagged otherwise (h3 untagged) join (a copy under a row is the row's coin); 1 against 2 does not
  const half = card("half", [row("h0"), row("h1", { extra: { copies: [{ mint: "h1c", buyers: 2 }] } }), row("h2"), row("h3")], { coinsN: 5 });
  tags.h0 = ["wave"]; tags.h1 = ["Waves"]; tags.h2 = ["other"];
  const third = card("third", [row("t0"), row("t1"), row("t2")]);
  tags.t0 = ["wave"]; tags.t1 = ["other"]; tags.t2 = ["else"];
  const r = run([half, third], loose, tags);
  const w = r.waves[0];
  assert.deepEqual(w.entries.map((e) => e.key), ["half", "w0", "w1", "w2", "w3"]);
  assert.deepEqual(w.strays.map((x) => x.mint), ["t0"]);
  assert.equal(r.stats.strays, 1);
  assert.equal(r.stats.entriesWouldJoin, 5);
  assert.equal(r.stats.coinsWouldJoin, 8, "4 rows of the card and 4 single coins (the copy folded)");
  assert.equal(r.waveCards[0].coinsN, 9, "the card's coinsN counts its copy, as any card's");
});

test("joining (Dec 5): a 1-1 tie does not join (xmas inu + Post-Quantum Cat); 1 carrier + 1 untagged joins; 2 against 1 joins, 1 against 2 and 0 carriers do not", () => {
  const tags = {};
  const loose = [...looseN("q", 4, ["quantum"], tags), ...pad(60)];
  const amazon = card("e:264", [row("xmas"), row("pqcat")]);
  tags.xmas = ["christmas", "doge", "dog"]; tags.pqcat = ["quantum", "ai", "tech"];
  const r = run([amazon], loose, tags);
  assert.deepEqual(r.waves.map((w) => [w.tag, w.entries.map((e) => e.key)]), [["quantum", ["q0", "q1", "q2", "q3"]]], "the wave forms from its other entries");
  assert.deepEqual(r.waves[0].strays.map((x) => x.mint), ["pqcat"]);
  // a twin pair, one copy unread: joins
  const twin = card("twin", [row("t0"), row("t1")]);
  tags.t0 = ["quantum"];
  const two = card("two", [row("a0"), row("a1"), row("a2")]), one = card("one", [row("b0"), row("b1"), row("b2")]), none = card("none", [row("n0"), row("n1")]);
  tags.a0 = ["quantum"]; tags.a1 = ["Quantums", "cat"]; tags.a2 = ["xa"];
  tags.b0 = ["quantum"]; tags.b1 = ["xb"]; tags.b2 = ["yb"];
  const r2 = run([twin, two, one, none], loose, tags);
  assert.deepEqual(r2.waves[0].entries.map((e) => e.key), ["twin", "two", "q0", "q1", "q2", "q3"]);
  assert.deepEqual(r2.waves[0].strays.map((x) => x.mint), ["b0"]);
});

test("hold (Dec 5): a member kept only by the hold stays while a third of its tagged coins carry the wave; under that it leaves at once and its hold is dropped", () => {
  const go = (keep) => {
    const tags = {};
    const ws = looseN("w", 4, ["wave"], tags);
    const ms = ["m0", "m1", "m2", "m3", "m4", "m5"];
    const big = card("big", ms.map((m) => row(m)));
    ms.forEach((m, i) => { tags[m] = i < 4 ? ["wave"] : [`o${i}`]; });
    const mem = new WaveMemory();
    const at = (t) => waveCards({ cards: [big], loose: [...ws, ...pad(60)], topicsOf: (m) => tags[m] ?? null, nowS: NOW + t, memory: mem });
    at(0);
    assert.deepEqual(at(SHOW_AFTER_S).waves[0].entries.find((e) => e.key === "big"), { key: "big", card: big, row: null, held: false }, "4 of 6: joins");
    // same key, its coins changed: `keep` of 6 tagged coins carry it
    ms.forEach((m, i) => { tags[m] = i < keep ? ["wave"] : [`o${i}`]; });
    return { r: at(SHOW_AFTER_S + 30), mem, tags, at };
  };
  const stay = go(2);
  assert.deepEqual(stay.r.waves[0].entries.filter((e) => e.held).map((e) => e.key), ["big"], "2 of 6: held");
  const leave = go(1);
  assert.equal(leave.r.waves[0].entries.some((e) => e.key === "big"), false, "1 of 6: leaves");
  assert.equal(leave.mem.members.get("wave").has("big"), false, "its hold entry dropped");
  // back to 2 of 6 a build later: it does not join on its own and has no hold left
  leave.tags.m1 = ["wave"];
  assert.equal(leave.at(SHOW_AFTER_S + 60).waves[0].entries.some((e) => e.key === "big"), false);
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
  const big = card("big", [row("c0"), row("c1"), row("c2")]);
  tags.c0 = ["wave"]; tags.c1 = ["wave"]; tags.c2 = ["other"];
  const mem = new WaveMemory();
  const at = (t, loose, cards = [big]) => waveCards({ cards, loose: [...loose, ...pad(60)], topicsOf: (m) => tags[m] ?? null, nowS: NOW + t, memory: mem });
  assert.equal(at(0, ws).stats.waves, 0, "first build: not yet");
  assert.equal(at(SHOW_AFTER_S - 1, ws).stats.waves, 0, "under a minute later: not yet");
  assert.deepEqual(at(SHOW_AFTER_S, ws).waves.map((w) => [w.tag, w.entries.map((e) => e.key)]), [["wave", ["big", "w0", "w1", "w2", "w3"]]]);
  // a carrier leaves its tags (1 of 3 tagged coins still carries it): it no longer joins but is held for HOLD_S
  tags.c1 = ["other"];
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
  assert.deepEqual(r.waves.map((w) => [w.tag, w.rows, w.entries.length, w.subs.map((s) => s.tag)]), [["quantum", 21, 17, []], ["christmas", 14, 12, []], ["jewish", 15, 9, ["hanukkah"]]]);
  // Dec 5: the "Amazon" card e:264 (xmas inu + Post-Quantum Cat) ties 1 to 1 and no longer joins quantum; its quantum coin is a stray
  const q = r.waves.find((w) => w.tag === "quantum");
  assert.equal(q.entries.some((e) => e.key === "e:264"), false);
  assert.ok(q.strays.some((x) => x.name === "Post-Quantum Cat"));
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

// ---- Stage 3 Part A: the wave header (WAVE_HEADER, lib/wave-cards.mjs rule 7)

/**
 * A "quantum" wave: four single coins tagged quantum first (q0 the most bought among them, 6 buyers) and the members
 * `cards` brings; `posts` id → the post postOf gives, `links` mint → the post it links.
 */
const quantum = (cards, { posts = {}, links = {}, loose = [], header = "on" } = {}) => {
  const tags = {};
  const qs = looseN("q", 4, ["quantum"], tags).map((r, i) => ({ ...r, tf: { buyers: i === 0 ? 6 : 1 }, buyers5m: i === 0 ? 6 : 1, createdAt: NOW - 600 * (i + 1) }));
  for (const c of cards) for (const r of c.coins) tags[r.mint] = r.tags;
  for (const r of loose) tags[r.mint] = r.tags;
  return waveCards({ cards, loose: [...qs, ...loose, ...pad(60)], topicsOf: (m) => tags[m] ?? null, nowS: NOW, header, postIdOf: (m) => links[m] ?? null, postOf: (id) => posts[id] ?? null }).waveCards[0];
};
/** A member card of one coin with `tags` and `b` buyers, showing `post`; its coin links that post. */
const pcard = (key, mint, tags, b, post, extra = {}) => card(key, [{ ...row(mint, { b }), tags }], { buyers: b, buyers5m: b, post, ...extra });
const bitcat = (text = "The first ever cat to appear on the blockchain is Bitcat") => pcard("n:1", "bitcat", ["cat", "solana", "quantum"], 50, { id: "100", handle: "thealexmorgan15", text, at: NOW - 3000 });

test("wave header: the line says counts and fresh launches, no tags; the tags go to also (exactly the list the old line named)", () => {
  const tags = {};
  const loose = [...looseN("w", 4, ["wave", "extra"], tags), ...looseN("o", 2, ["wave"], tags, { age: FRESH_S + 60 }), ...pad(60)];
  const off = waveCards({ cards: [], loose, topicsOf: (m) => tags[m] ?? null, nowS: NOW }).waveCards[0];
  const on = waveCards({ cards: [], loose, topicsOf: (m) => tags[m] ?? null, nowS: NOW, header: "on" }).waveCards[0];
  assert.equal(off.line.happened, "6 coins from 6 deployers: extra 4");
  assert.deepEqual(on.line, { ...off.line, happened: "6 coins from 6 deployers, 4 launched in the last 6 hours" });
  assert.deepEqual(on.wave.also, [{ tag: "extra", coinsN: 4 }]);
  assert.equal(`${off.line.happened.split(": ")[1]}`, on.wave.also.map((e) => `${e.tag} ${e.coinsN}`).join(", "));
  assert.deepEqual(on.wave.subs, off.wave.subs);
  // fewer than 2 fresh (a held wave's coins aged): the counts alone
  assert.equal(waveLine({ key: "wave", tag: "wave", subs: [] }, [], { coinsN: 6, deployers: 5, header: true, fresh: 1 }).happened, "6 coins from 5 deployers");
  assert.equal(waveLine({ key: "wave", tag: "wave", subs: [] }, [], { coinsN: 6, deployers: 5, header: true, fresh: 2 }).happened, "6 coins from 5 deployers, 2 launched in the last 6 hours");
});

test("wave header: the Bitcat post (quantum listed third, no word of it) is not the wave's; post null, the lead the most-bought coin listing quantum first, first and newest launch", () => {
  const c = quantum([bitcat()], { links: { bitcat: "100" } });
  assert.equal(c.post, null);
  assert.deepEqual(c.wave.lead, { mint: "q0", name: "q0", symbol: "Q0", buyers5m: 6, line: null }, "q0 (6 buyers) before Bitcat (50), which lists quantum third");
  assert.equal(c.wave.firstAt, NOW - 2400); assert.equal(c.wave.lastAt, NOW - 600);
  assert.deepEqual(Object.keys(c.wave), ["tag", "subs", "coinsN", "deployers", "entries", "also", "lead", "firstAt", "lastAt"]);
  // its own story line, unless it says nothing
  const told = quantum([bitcat()], { loose: [{ ...row("qq", { b: 9 }), tags: ["quantum"], storyLine: { happened: "Google's chip broke a key" } }] });
  assert.deepEqual(told.wave.lead, { mint: "qq", name: "qq", symbol: "QQ", buyers5m: 9, line: "Google's chip broke a key" });
  assert.equal(quantum([bitcat()], { loose: [{ ...row("qq", { b: 9 }), tags: ["quantum"], storyLine: { happened: "No story yet" } }] }).wave.lead.line, null);
  // nobody lists quantum first: the most bought
  const tags = {};
  // ("solana" is standing: zeta is listed second by every coin)
  const loose = [...looseN("z", 4, ["solana", "zeta"], tags).map((r, i) => ({ ...r, tf: { buyers: i + 1 }, createdAt: i < 2 ? NOW - 60 - i : null })), ...pad(60)];
  const z = waveCards({ cards: [], loose, topicsOf: (m) => tags[m] ?? null, nowS: NOW, header: "on" }).waveCards[0];
  assert.equal(z.key, "v:zeta");
  assert.equal(z.wave.lead.mint, "z3");
  assert.deepEqual([z.wave.firstAt, z.wave.lastAt], [NOW - 61, NOW - 60], "two launch times of four coins");
  const one = waveLead({ keys: new Set(["zeta"]), rowsInfo: [{ row: { mint: "a", createdAt: NOW }, keys: ["zeta"] }, { row: { mint: "b", createdAt: null }, keys: ["zeta"] }] });
  assert.equal("firstAt" in one || "lastAt" in one, false, "one launch time: left out");
});

test("wave header: a post qualifies when its text or its quoted post names the tag (plural folded), or its coin lists the tag first", () => {
  assert.equal(quantum([bitcat("Quantums are coming for bitcoin")], { links: { bitcat: "100" } }).post.id, "100", "its text names it");
  assert.equal(quantum([bitcat("gm")], { links: { bitcat: "100" } }).post, null);
  // the card's quoted post
  assert.equal(quantum([{ ...bitcat("gm"), quoted: { id: "900", text: "#QUANTUM computing is here" } }], { links: { bitcat: "100" } }).post.id, "100", "the quoted post names it");
  // a single coin's post read through postOf, its quoted post with it
  const s = { ...row("s0", { b: 3 }), tags: ["cat", "quantum"] };
  const c = quantum([], { loose: [s], links: { s0: "500" }, posts: { 500: { id: "500", handle: "x", text: "look", at: NOW - 100, url: "u", quoted: { id: "901", text: "new wallets" } } } });
  assert.equal(c.post, null);
  assert.equal(quantum([], { loose: [s], links: { s0: "500" }, posts: { 500: { id: "500", handle: "x", text: "look", at: NOW - 100, url: "u", quoted: { id: "901", text: "post-quantum wallets" } } } }).post.id, "500", "a hyphen parts words, as topicKey reads it");
  const c2 = quantum([], { loose: [s], links: { s0: "500" }, posts: { 500: { id: "500", handle: "x", text: "look", at: NOW - 100, url: "u", quoted: { id: "901", text: "quantum wallets" } } } });
  assert.deepEqual(c2.post, { id: "500", handle: "x", text: "look", at: NOW - 100, url: "u" });
  // the coin it belongs to lists the tag first (Quantum Friday): its card's post, though it says nothing of it
  const fri = pcard("n:2", "friday", ["quantum", "friday"], 5, { id: "200", handle: "gettindevvy", text: "gm", at: NOW - 50 });
  assert.equal(quantum([bitcat(), fri], { links: { bitcat: "100", friday: "200" } }).post.id, "200");
  // the card's post but no coin of it links that post: no coin it belongs to
  assert.equal(quantum([fri], { links: {} }).post, null);
});

test("wave header: one post under two member entries qualifies (same id, or the same quoted post); the pick: most entries, then buyers, then the earliest", () => {
  const p = (id, at, quoted = null) => ({ id, handle: `h${id}`, text: "gm", at, url: `u${id}`, quoted });
  const s0 = { ...row("s0", { b: 1 }), tags: ["cat", "quantum"] }, s1 = { ...row("s1", { b: 1 }), tags: ["cat", "quantum"] };
  // two single coins linking post 300: it qualifies, and beats the more-bought Quantum Friday (one entry)
  const fri = pcard("n:2", "friday", ["quantum", "friday"], 40, { id: "200", handle: "gettindevvy", text: "gm", at: NOW - 50 });
  const posts = { 300: p("300", NOW - 900), 301: p("301", NOW - 800, { id: "999", text: "gm" }), 302: p("302", NOW - 700, { id: "999", text: "gm" }) };
  assert.equal(quantum([fri], { loose: [s0, s1], links: { s0: "300", s1: "300", friday: "200" }, posts }).post.id, "300");
  assert.equal(quantum([], { loose: [s0], links: { s0: "300" }, posts }).post, null, "one entry: not");
  // two posts quoting the same post: each qualifies; the earlier of equal buyers
  assert.equal(quantum([], { loose: [s0, s1], links: { s0: "301", s1: "302" }, posts }).post.id, "301");
  // a card's post and a single coin quoting it hang on it together
  const card9 = pcard("n:9", "c9", ["cat", "quantum"], 2, { id: "999", handle: "src", text: "gm", at: NOW - 5000 });
  assert.equal(quantum([card9], { loose: [s0], links: { s0: "301", c9: "999" }, posts }).post.id, "999", "2 entries, 3 buyers beat the quoting post's 1");
  // equal entries: the most buyers, then the earliest
  const a = pcard("n:3", "a", ["quantum"], 9, { id: "31", handle: "a", text: "gm", at: NOW - 10 });
  const b = pcard("n:4", "b", ["quantum"], 4, { id: "32", handle: "b", text: "gm", at: NOW - 900 });
  const b2 = pcard("n:4", "b", ["quantum"], 9, { id: "32", handle: "b", text: "gm", at: NOW - 900 });
  assert.equal(quantum([a, b], { links: { a: "31", b: "32" } }).post.id, "31", "more buyers");
  assert.equal(quantum([a, b2], { links: { a: "31", b: "32" } }).post.id, "32", "same buyers: the earlier");
});

test("wave header off: the card deep-equal to today's (line with tags, the most-bought member's post, no new fields); health header counts what on gives", () => {
  // the same page through today's call (no header, no post callbacks) and with WAVE_HEADER=off and the callbacks
  const page = (more) => { const tags = { bitcat: ["cat", "solana", "quantum"] }; const qs = looseN("q", 4, ["quantum"], tags).map((r, i) => ({ ...r, tf: { buyers: i === 0 ? 6 : 1 } })); return waveCards({ cards: [pcard("n:1", "bitcat", undefined, 50, bitcat().post)], loose: [...qs, ...pad(60)], topicsOf: (m) => tags[m] ?? null, nowS: NOW, ...more }); };
  const today = page({}), off = page({ header: "off", postIdOf: () => "100", postOf: () => ({ id: "100", handle: "x", text: "quantum", quoted: null }) });
  assert.deepEqual(off.waveCards, today.waveCards);
  assert.equal(off.waveCards[0].line.happened, "5 coins from 5 deployers");
  assert.deepEqual(off.waveCards[0].post, bitcat().post, "today: the most-bought member's post");
  assert.deepEqual(Object.keys(off.waveCards[0].wave), ["tag", "subs", "coinsN", "deployers", "entries"]);
  assert.deepEqual(today.stats.header, { mode: "off", withPost: 0, withLead: 1 }, "on would show the lead");
  const on = quantum([bitcat("quantum")], { links: { bitcat: "100" } });
  assert.equal(on.post.id, "100");
  assert.equal("lead" in on.wave || "firstAt" in on.wave, false, "a wave post: no lead");
});

test("wave header on the Dec 4 19:50 page: the jewish wave keeps the Rabbi card's post (jewish listed first); quantum drops the Charizard post for OP_CAT's", () => {
  const f = JSON.parse(readFileSync(new URL("./fixtures/wave-cards/dec4-page.json", import.meta.url), "utf8"));
  // the fixture has no link map: each coin of a card that shows a post links that post
  const link = new Map();
  for (const c of f.cards) if (c.post?.id) for (const r of c.coins) link.set(r.mint, c.post.id);
  const r = waveCards({ cards: f.cards, loose: f.loose, topicsOf: (m) => f.topics[m] ?? null, nowS: f.asOf, header: "on", postIdOf: (m) => link.get(m) ?? null });
  const j = r.waveCards.find((c) => c.key === "v:jewish");
  assert.equal(j.line.happened, "15 coins from 15 deployers, 12 launched in the last 6 hours");
  assert.deepEqual(j.post, { id: "2128934267845562851", handle: "noahxsol" });
  assert.deepEqual(j.wave.also, [{ tag: "hanukkah", coinsN: 7 }, { tag: "rabbi", coinsN: 3 }, { tag: "goy", coinsN: 2 }]);
  assert.deepEqual(j.wave.subs, [{ tag: "hanukkah", coinsN: 7 }]);
  const q = r.waveCards.find((c) => c.key === "v:quantum");
  assert.equal(q.post.handle, "ChimpRH", "Post Quantum Charizard's card (141 buyers) lists charizard first and its post says nothing: not the wave's");
  assert.deepEqual(r.stats.header, { mode: "on", withPost: 3, withLead: 0 });
});

test("namesTag: words and two words in a row by topicKey, plural folded, punctuation and hashtags apart", () => {
  const k = new Set(["hanukkah", "post quantum"]);
  assert.equal(namesTag("Happy #Hanukkahs everyone", k), true);
  assert.equal(namesTag("Post-Quantum wallets", k), true);
  assert.equal(namesTag("hanukah", k), false, "another spelling: only the first-tag rule covers it");
  assert.equal(namesTag("quantum", k), false);
  assert.equal(namesTag(null, k), false);
});

// Stage 4 (WAVE_WORDS, rule 8): a tag that contains another ("post quantum" holds "quantum") also counts for it.
/** The Dec 5 split: `n` coins tagged "quantum" (q*) and `n` tagged "post quantum" (p*), padded to stay under 12%. */
const quantumPage = (tags, n = 5) => [...looseN("q", n, ["quantum"], tags), ...looseN("p", n, ["post-quantum"], tags), ...pad(80)];

test("wave words off: quantum x5 and post quantum x5 are two hot tags, no nesting, as today; no words in health", () => {
  const tags = {};
  const r = run([], quantumPage(tags), tags);
  assert.deepEqual(r.stats.hot.map((h) => [h.tag, h.coins]), [["post-quantum", 5], ["quantum", 5]]);
  assert.deepEqual(r.waves.map((w) => [w.tag, w.subs.length]), [["post-quantum", 0], ["quantum", 0]]);
  assert.equal("words" in r.stats, false);
  assert.deepEqual(run([], quantumPage(tags), tags, { words: false }), r, "words false: deep-equal to no argument");
});

test("wave words on: the same page is one quantum wave of 10 coins with post quantum inside; a coin whose first tag implies quantum lists it first (the lead)", () => {
  const tags = {};
  const loose = quantumPage(tags).map((r) => (r.mint === "q0" ? { ...r, tf: { buyers: 20 } } : r.mint === "p0" ? { ...r, tf: { buyers: 5 } } : r));
  for (const m of ["q0", "q1", "q2", "q3", "q4"]) tags[m] = ["cat", "quantum"]; // quantum listed second
  const r = run([], loose, tags, { words: true, header: "on" });
  assert.deepEqual(r.stats.hot.map((h) => [h.tag, h.coins]), [["quantum", 10], ["post-quantum", 5]]);
  assert.deepEqual(r.waves.map((w) => [w.tag, w.subs, w.rows]), [["quantum", [{ tag: "post-quantum", coinsN: 5 }], 10]]);
  assert.deepEqual(r.stats.words, { mode: "on", implied: 5 });
  assert.equal(r.waveCards[0].wave.lead.mint, "p0", "p0 lists post quantum first, which implies quantum; q0 is bought more but lists cat first");
  assert.deepEqual(r.waveCards[0].wave.also.map((a) => a.tag), ["post-quantum"], "shown with its stored spelling; the standing cat left out");
});

test("wave words on: a quantum computing coin is a carrier, not tagged otherwise (The Quantum Cat)", () => {
  const go = (words) => {
    const tags = {};
    const loose = [...looseN("q", 4, ["quantum"], tags), ...pad(60)];
    const c = card("qc", [row("a0"), row("a1"), row("a2"), row("o0"), row("o1")]);
    tags.a0 = ["quantum"]; tags.a1 = ["quantum"]; tags.a2 = ["quantum computing"]; tags.o0 = ["xmas"]; tags.o1 = ["frogs"];
    return run([c], loose, tags, { words });
  };
  assert.equal(go(false).waves[0].entries.some((e) => e.key === "qc"), false, "off: 2 carriers against 3 tagged otherwise");
  const on = go(true);
  assert.equal(on.waves[0].entries.some((e) => e.key === "qc"), true, "on: 3 carriers against 2");
  assert.deepEqual(on.waves[0].strays, []);
});

test("wave words on: a shorter key is implied only when 2+ page coins store it, never a standing tag, once per key", () => {
  const pt = (tags, loose) => pageTopics({ cards: [], loose, topicsOf: (m) => tags[m] ?? null, creatorOf: (r) => r.deployer.wallet, nowS: NOW, words: true });
  // "post" on 1 coin: not implied; on 2: implied by every post quantum coin
  const t1 = {};
  const p1 = pt(t1, [...looseN("p", 5, ["post quantum"], t1), ...looseN("s", 1, ["post"], t1)]);
  assert.equal(p1.counts.get("post").coins, 1); assert.equal(p1.counts.get("quantum"), undefined, "no coin stores quantum");
  assert.equal(p1.implied, 0);
  const t2 = {};
  const p2 = pt(t2, [...looseN("p", 5, ["post quantum"], t2), ...looseN("s", 2, ["post"], t2)]);
  assert.equal(p2.counts.get("post").coins, 7); assert.equal(p2.counts.get("post").tag, "post");
  assert.deepEqual(p2.coins[0].keys, ["post quantum"], "stored keys untouched");
  assert.deepEqual(p2.coins[0].all, ["post quantum", "post"]);
  // the standing cat is never fed by quantum cat
  const t3 = {};
  const p3 = pt(t3, [...looseN("k", 3, ["quantum cat"], t3), ...looseN("c", 2, ["cats"], t3)]);
  assert.equal(p3.counts.get("cat").coins, 2);
  // stored ["post quantum", "quantum"]: counted once for quantum
  const t4 = {};
  const p4 = pt(t4, [...looseN("b", 2, ["post quantum", "quantum"], t4), ...looseN("q", 1, ["quantum"], t4)]);
  assert.equal(p4.counts.get("quantum").coins, 3);
  assert.deepEqual(p4.counts.get("quantum").idx, [0, 1, 2]);
  assert.deepEqual(p4.coins[0].all, ["post quantum", "quantum"]);
  assert.equal(p4.implied, 0, "nothing new on any coin");
  // the hour rows count what the hot test counts
  assert.deepEqual(topicHourRows(p2), [{ tag: "", coins: 7, deployers: 7 }, { tag: "post quantum", coins: 5, deployers: 5 }, { tag: "post", coins: 7, deployers: 7 }]);
  // runs of a 3-word key, longest first, each by topicKey
  assert.deepEqual(runsOf("new york city"), ["new york", "york city", "new", "york", "city"]);
  assert.deepEqual(runsOf("quantum"), []);
});

test("wave words on: rows' topics on the applied page hold stored tags only", () => {
  const tags = {};
  const r = run([], quantumPage(tags), tags, { words: true, apply: true });
  const rows = r.cards.find((c) => c.key === "v:quantum").coins;
  assert.deepEqual(rows.find((x) => x.mint === "p0").topics, ["post-quantum"]);
  assert.deepEqual(rows.find((x) => x.mint === "q0").topics, ["quantum"]);
});

test("wave words on: a held post quantum wave gives way in the build where quantum is hot (off: it stays held)", () => {
  const go = (words) => {
    const tags = {};
    const ps = looseN("p", 5, ["post quantum"], tags);
    const mem = new WaveMemory();
    const at = (t, loose) => waveCards({ cards: [], loose: [...loose, ...pad(80)], topicsOf: (m) => tags[m] ?? null, nowS: NOW + t, memory: mem, words });
    at(0, ps);
    assert.deepEqual(at(SHOW_AFTER_S, ps).waves.map((w) => w.tag), ["post quantum"]);
    // two post quantum coins leave (not hot: held); five quantum coins arrive (quantum hot, with the three implied)
    const r = at(SHOW_AFTER_S + 30, [...ps.slice(0, 3), ...looseN("q", 5, ["quantum"], tags)]);
    return { r, mem };
  };
  const off = go(false);
  assert.deepEqual(off.r.waves.map((w) => [w.tag, !!w.held]), [["post quantum", true]]);
  const on = go(true);
  assert.deepEqual(on.r.stats.hot.map((h) => [h.tag, h.coins]), [["quantum", 8]]);
  assert.deepEqual(on.r.waves, [], "post quantum dropped, quantum not shown yet (hot once)");
  assert.equal(on.mem.waves.has("post quantum") || on.mem.members.has("post quantum"), false);
});

test("wave words on: equal counts in an implied pair, the shorter key is the parent", () => {
  const tags = {};
  const loose = [...looseN("b", 2, ["post quantum", "quantum"], tags), ...looseN("p", 3, ["post quantum"], tags), ...pad(80)];
  const r = run([], loose, tags, { words: true });
  assert.deepEqual(r.stats.hot.map((h) => [h.tag, h.coins]), [["post quantum", 5], ["quantum", 5]]);
  assert.deepEqual(r.waves.map((w) => [w.tag, w.subs]), [["quantum", [{ tag: "post quantum", coinsN: 5 }]]]);
  // two unrelated tags with equal coins still do not nest (beta forms no wave: every coin lists alpha first)
  const t2 = {};
  const both = [...looseN("x", 5, ["alpha", "beta"], t2), ...pad(80)];
  assert.deepEqual(run([], both, t2, { words: true }).waves.map((w) => [w.tag, w.subs]), [["alpha", []]]);
});
