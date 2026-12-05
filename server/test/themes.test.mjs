// Themes (WAVE_THEMES, lib/themes.mjs, docs/THEME-CARDS-SPEC.md Stage 5, shadow): the Pick and Pair requests and their
// strict parsers, the pricing-token tag, themesOf (star rule, root pick and ties, standing, the cap), the bridge
// candidates, and the asker with a fake ask function and a fake clock (pacing, TTL, mutual confirmation, the local model
// down, no duplicate asks, a restart that asks nothing again, the log). No network: every reply is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageTopics, standingSet, STANDING } from "../lib/wave-cards.mjs";
import { Db } from "../lib/db.mjs";
import {
  ThemeLinks, themesOf, bridgesOf, themeSnapshot, pricingTag, basesOf, buildPickRequest, readPickReply, buildPairRequest, readPairReply,
  PICK_TEXT, PAIR_TEXT, PICK_SCHEMA, PAIR_SCHEMA, PICK_MAX, THEME_TAGS, LINK_TTL_S, LINK_ASKS_MIN, LINK_RETRY_MS, CONFIRM_OTHERS, PAIR_COINS,
  PICK_VERSION, BRIDGE_SHARE,
} from "../lib/themes.mjs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const NOW_S = 1_796_412_552;
const quiet = { info() {}, warn() {} };

// ---------------------------------------------------------------- the requests and parsers
test("Pick request: the probe's instructions, tags only as a numbered list, a JSON schema, a small allowance", () => {
  const req = buildPickRequest({ tag: "job", list: ["jobcoin", "McDonald's xStock ($MCDx)", "work"] });
  assert.equal(req.system[0].text, PICK_TEXT);
  assert.match(PICK_TEXT, /^You get ONE topic tag from a meme coin and a numbered LIST/);
  assert.match(PICK_TEXT, /Return JSON only: \{"same":\[numbers\]\}$/);
  assert.equal(req.messages[0].content, "TAG: job\n\nLIST:\n1. jobcoin\n2. McDonald's xStock ($MCDx)\n3. work");
  assert.deepEqual(req.output_config.format.schema, PICK_SCHEMA);
  assert.ok(req.max_tokens > 0 && req.max_tokens <= 200);
});

test("Pick reply: strict (bad JSON, not a list, numbers out of range, not integers, too many picks), duplicates once", () => {
  assert.equal(readPickReply("not json", 5), null);
  assert.equal(readPickReply("[1,2]", 5), null, "an array, not the object");
  assert.equal(readPickReply('{"same":3}', 5), null);
  assert.equal(readPickReply('{"other":[1]}', 5), null);
  assert.equal(readPickReply('{"same":[0]}', 5), null, "0 is out of range");
  assert.equal(readPickReply('{"same":[6]}', 5), null, "past the list");
  assert.equal(readPickReply('{"same":[1.5]}', 5), null);
  assert.equal(readPickReply('{"same":["2"]}', 5), null);
  assert.equal(readPickReply(JSON.stringify({ same: Array.from({ length: PICK_MAX + 1 }, (_, i) => i + 1) }), 50), null, "it picked everything");
  assert.deepEqual(readPickReply('{"same":[]}', 5), []);
  assert.deepEqual(readPickReply('{"same":[3,1,3]}', 5), [2, 0]);
});

test("Pair request: the probe's instructions, up to 4 coins a side with name, symbol, pricing token and story line", () => {
  const coin = (n, extra = {}) => ({ name: `Coin ${n}`, symbol: `C${n}`, parent: "", line: "", ...extra });
  const req = buildPairRequest({
    a: { tag: "job", coins: 7, shown: [coin(1, { parent: "MCDx", line: "Jobcoin: a job at McDonald's" }), coin(2), coin(3), coin(4), coin(5)] },
    b: { tag: "mcdonalds", coins: 3, shown: [coin(6)] },
    together: { coins: 2, deployers: 2 },
  });
  assert.equal(req.system[0].text, PAIR_TEXT);
  assert.match(PAIR_TEXT, /ONE shared story/);
  assert.deepEqual(req.output_config.format.schema, PAIR_SCHEMA);
  const u = req.messages[0].content;
  assert.ok(u.startsWith('TAG "job" (7 coins):\n- Coin 1 ($C1) priced in $MCDx: Jobcoin: a job at McDonald\'s\n- Coin 2 ($C2)'));
  assert.ok(!u.includes("Coin 5"), `at most ${PAIR_COINS} a side`);
  assert.ok(u.includes('TAG "mcdonalds" (3 coins):\n- Coin 6 ($C6)'));
  assert.ok(u.endsWith("Seen together: 2 coins carry both tags, from 2 deployers"));
});

test("Pair reply: a boolean `same` or nothing; story null kept null", () => {
  assert.equal(readPairReply("{"), null);
  assert.equal(readPairReply('{"same":"yes"}'), null);
  assert.equal(readPairReply("[true]"), null);
  assert.deepEqual(readPairReply('{"same":true,"story":"a job at mcdonalds","why":"both jokes"}'), { same: true, story: "a job at mcdonalds", why: "both jokes" });
  assert.deepEqual(readPairReply('{"same":false,"story":null,"why":"unrelated"}'), { same: false, story: null, why: "unrelated" });
  assert.deepEqual(readPairReply('{"same":false,"story":"null"}'), { same: false, story: null, why: "" });
});

// ---------------------------------------------------------------- the page
/** A page row: `tags` its stored topic tags, `dep` its deployer, `parent` its pricing token `{ mint, symbol }`. */
const row = (mint, { dep = `d-${mint}`, age = 600, b = 1, parent = null, line = null } = {}) => ({ mint, name: `Name ${mint}`, symbol: mint.toUpperCase(), createdAt: age == null ? null : NOW_S - age, buyers5m: b, deployer: { wallet: dep }, parent, ...(line ? { storyLine: { subject: "x", happened: line } } : null) });
/** The wave pass's page (pageTopics) over loose rows; `tags`: mint → stored tags. */
const pageOf = (rows, tags) => pageTopics({ cards: [], loose: rows, topicsOf: (m) => tags[m] ?? null, creatorOf: (r) => r.deployer.wallet, nowS: NOW_S });
/** `n` filler coins, each with its own one-coin tag (so no tag passes 12% of the page and the short lists have tags). */
const filler = (n, tags, age = 600) => Array.from({ length: n }, (_, i) => { const m = `f${i}`; tags[m] = [`filler ${String.fromCharCode(97 + (i % 26))}${Math.floor(i / 26)}`]; return row(m, { age }); });

test("pricing-token tag: by the parent's mint, spelled $SYMBOL, listed by name when known; base tokens never", () => {
  const bases = basesOf(["jup"]);
  assert.deepEqual(pricingTag({ mint: "MCDXm", symbol: "MCDx" }, bases, () => ({ name: "McDonald's xStock" })), { key: "$MCDXm", tag: "$MCDx", label: "McDonald's xStock ($MCDx)" });
  assert.deepEqual(pricingTag({ mint: "MCDXm", symbol: "MCDx" }, bases, () => ({ name: null })), { key: "$MCDXm", tag: "$MCDx", label: "$MCDx" });
  for (const s of ["SOL", "usdc", "USDT", "WBTC", "BTC", "ETH", "PUMP", "JUP"]) assert.equal(pricingTag({ mint: "m", symbol: s }, bases), null, s);
  assert.equal(pricingTag(null, bases), null);
  assert.equal(pricingTag({ mint: "m", symbol: "" }, bases), null);
  const tags = { a: ["burger"], b: ["burger"], c: [] };
  const pt = pageOf([row("a", { parent: { mint: "MCDXm", symbol: "MCDx" } }), row("b", { parent: { mint: "USDCm", symbol: "USDC" } }), row("c", { parent: { mint: "MCDXm", symbol: "MCDx" } }), ...filler(30, tags)], tags);
  const s = themeSnapshot(pt, { nameOf: () => ({ name: "McDonald's xStock" }) });
  assert.deepEqual({ ...s.tags.get("$MCDXm"), deps: [...s.tags.get("$MCDXm").deps] }, { key: "$MCDXm", tag: "$MCDx", label: "McDonald's xStock ($MCDx)", coins: 2, fresh: 2, deps: ["d-a", "d-c"], idx: [0, 2] });
  assert.ok(![...s.tags.keys()].some((k) => k.includes("USDC")), "a base token makes no tag");
  assert.deepEqual(s.coins[0].keys, ["burger", "$MCDXm"]);
});

test("snapshot: standing tags and tags over 12% of the page are left out", () => {
  const tags = { a: ["meme", "zorb"], b: ["zorb"], c: ["zorb"], d: ["zorb"], e: ["kept"] };
  const pt = pageOf([row("a"), row("b"), row("c"), row("d"), row("e"), ...filler(20, tags)], tags);
  const s = themeSnapshot(pt);
  assert.equal(s.tags.has("meme"), false, "standing");
  assert.equal(s.tags.has("zorb"), false, "4 of 25 coins is over 12%");
  assert.equal(s.tags.has("kept"), true);
  assert.deepEqual(s.coins[0].keys, []);
  const s2 = themeSnapshot(pt, { standing: standingSet({ add: ["kept"] }) });
  assert.equal(s2.tags.has("kept"), false, "WAVE_STANDING");
});

// ---------------------------------------------------------------- themesOf and bridges
const counts = (o) => new Map(Object.entries(o));

test("themesOf: star rule (no friends of friends), the root by coins, then the shorter key, then the key", () => {
  // job - work - worky: each linked to job, all in; cryptography - hacking - 4chan: 4chan is a friend of a friend
  const r = themesOf([["job", "work"], ["job", "worky"], ["work", "worky"], ["cryptography", "hacking"], ["hacking", "4chan"]],
    counts({ job: 5, work: 3, worky: 1, cryptography: 4, hacking: 2, "4chan": 1 }), { standing: new Set() });
  assert.deepEqual(r.themes, [{ root: "job", tags: ["job", "work", "worky"], coins: 9 }, { root: "cryptography", tags: ["cryptography", "hacking"], coins: 6 }]);
  assert.equal(r.themeOf.get("4chan"), undefined, "4chan stays a plain tag");
  assert.equal(r.themeOf.get("worky"), "job");
  // a tag joins the biggest root it is linked to directly
  const r2 = themesOf([["big", "mid"], ["small", "mid"], ["small", "x"]], counts({ big: 9, mid: 2, small: 5, x: 1 }), { standing: new Set() });
  assert.deepEqual(r2.themes.map((t) => [t.root, t.tags]), [["big", ["big", "mid"]], ["small", ["small", "x"]]]);
  // ties: equal coins, the shorter key is the root; equal length, the key
  assert.equal(themesOf([["quantum", "qubit"]], counts({ quantum: 3, qubit: 3 }), { standing: new Set() }).themes[0].root, "qubit");
  assert.equal(themesOf([["abcd", "abce"]], counts({ abcd: 2, abce: 2 }), { standing: new Set() }).themes[0].root, "abcd");
  assert.deepEqual(themesOf([["b", "a"]], counts({ a: 1, b: 1 }), { standing: new Set() }).themes[0].tags, ["a", "b"]);
  // a tag not on the page (0 coins) and a self link make nothing
  assert.deepEqual(themesOf([["a", "a"], ["a", "gone"]], counts({ a: 2 }), { standing: new Set() }).themes, []);
  // distinct coins when idxOf is given
  assert.equal(themesOf([["a", "b"]], counts({ a: 2, b: 2 }), { standing: new Set(), idxOf: (k) => (k === "a" ? [0, 1] : [1, 2]) }).themes[0].coins, 3);
});

test("themesOf: a standing tag is never root or member; a tag over 12% neither; a theme over 12% is marked", () => {
  const r = themesOf([["meme", "pepe coin"], ["meme", "frogs"], ["frogs", "toad"]], counts({ meme: 50, "pepe coin": 2, frogs: 3, toad: 1 }), { standing: STANDING });
  assert.deepEqual(r.themes, [{ root: "frogs", tags: ["frogs", "toad"], coins: 4 }]);
  assert.equal(r.themeOf.has("meme"), false);
  const r2 = themesOf([["huge", "small"], ["mid", "small2"]], counts({ huge: 20, small: 2, mid: 6, small2: 6 }), { standing: new Set(), pageCoins: 100 });
  assert.deepEqual(r2.themes, [{ root: "mid", tags: ["mid", "small2"], coins: 12 }], "huge (20%) is standing; mid + small2 is 12 of 100: not over");
  const r3 = themesOf([["mid", "small2"]], counts({ mid: 7, small2: 6 }), { standing: new Set(), pageCoins: 100 });
  assert.equal(r3.themes[0].standing, true, "13 of 100 is over 12%");
});

test(`themesOf: at most ${THEME_TAGS} tags a theme, the ones with most coins; the rest stay free`, () => {
  const links = [], c = { root: 100 };
  for (let i = 0; i < 15; i++) { links.push(["root", `t${String(i).padStart(2, "0")}`]); c[`t${String(i).padStart(2, "0")}`] = 50 - i; }
  const r = themesOf(links, counts(c), { standing: new Set() });
  assert.equal(r.themes.length, 1);
  assert.equal(r.themes[0].tags.length, THEME_TAGS);
  assert.deepEqual(r.themes[0].tags.slice(-1), ["t10"]);
  assert.equal(r.themeOf.has("t11"), false);
});

test("bridges: two themes that 2+ coins from 2+ deployers carry both; one deployer or one coin is not", () => {
  const themes = [{ root: "job", tags: ["job", "work"] }, { root: "mcdonalds", tags: ["mcdonalds", "$MCD"] }, { root: "solo", tags: ["solo"] }];
  const coins = [{ keys: ["job", "$MCD"], deployer: "d1" }, { keys: ["work", "mcdonalds"], deployer: "d2" }, { keys: ["job", "solo"], deployer: "d3" }, { keys: ["job", "solo"], deployer: "d4" }];
  assert.deepEqual(bridgesOf(themes, coins), [{ a: "job", b: "mcdonalds", idx: [0, 1], deployers: 2 }], "a one-tag 'theme' bridges nothing");
  assert.deepEqual(bridgesOf(themes, coins.map((c) => ({ ...c, deployer: "same" }))), []);
  assert.deepEqual(bridgesOf(themes, coins.slice(0, 1)), []);
});

test(`bridges: the coins carrying both are ${BRIDGE_SHARE.toFixed(3)}+ of EACH theme's page coins (exactly 1/3 passes); under it a crossover`, () => {
  const themes = [{ root: "a", tags: ["a", "a2"] }, { root: "b", tags: ["b", "b2"] }];
  const both = [{ keys: ["a", "b"], deployer: "d1" }, { keys: ["a2", "b2"], deployer: "d2" }];
  const aOnly = (n) => Array.from({ length: n }, (_, i) => ({ keys: ["a"], deployer: `da${i}` }));
  const bOnly = (n) => Array.from({ length: n }, (_, i) => ({ keys: ["b2"], deployer: `db${i}` }));
  const pair = { a: "a", b: "b", idx: [0, 1], deployers: 2 };
  // a: 2 of 6 (exactly 1/3), b: 2 of 3: passes
  let x = [];
  assert.deepEqual(bridgesOf(themes, [...both, ...aOnly(4), ...bOnly(1)], { crossovers: x }), [pair]);
  assert.deepEqual(x, []);
  // a: 2 of 7, under 1/3: a crossover, not a candidate
  x = [];
  assert.deepEqual(bridgesOf(themes, [...both, ...aOnly(5), ...bOnly(1)], { crossovers: x }), []);
  assert.deepEqual(x, [pair]);
  // the other side: b 2 of 7, a 2 of 2
  x = [];
  assert.deepEqual(bridgesOf(themes, [...both, ...bOnly(5)], { crossovers: x }), []);
  assert.deepEqual(x, [pair]);
  // exactly 1/3 on both sides (2 of 6 and 2 of 6)
  assert.deepEqual(bridgesOf(themes, [...both, ...aOnly(4), ...bOnly(4)]), [pair]);
  // one deployer is neither a candidate nor a crossover
  x = [];
  assert.deepEqual(bridgesOf(themes, [...both.map((c) => ({ ...c, deployer: "same" })), ...aOnly(10)], { crossovers: x }), []);
  assert.deepEqual(x, []);
});

// ---------------------------------------------------------------- the asker
/** A fake model: `picks` tag spelling → spellings it calls the same; `pairs` "a|b" → yes. Counts what it was asked. */
function fakeModel({ picks = {}, pairs = {}, fail = null } = {}) {
  const asked = [];
  const ask = async (req) => {
    const u = req.messages[0].content;
    asked.push(u);
    if (fail) { const e = fail(u); if (e) throw e; }
    if (u.startsWith("TAG: ")) {
      const tag = u.slice(5, u.indexOf("\n"));
      const list = u.slice(u.indexOf("LIST:\n") + 6).split("\n").map((l) => l.replace(/^\d+\. /, ""));
      const same = (picks[tag] ?? []).map((t) => list.indexOf(t) + 1).filter((n) => n > 0);
      return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ same }) }] };
    }
    const [, a] = /^TAG "([^"]+)"/.exec(u), [, b] = /\n\nTAG "([^"]+)"/.exec(u);
    const yes = !!(pairs[`${a}|${b}`] ?? pairs[`${b}|${a}`]);
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ same: yes, story: yes ? "one joke" : null, why: "test" }) }] };
  };
  return { ask, asked };
}
/** A memory store with lib/db.mjs Db's three tag_links methods. */
function memStore() {
  const rows = new Map();
  return { rows, tagLinkPut: (r) => { rows.set(`${r.a}\n${r.b}\n${r.kind}`, { ...r }); return true; }, tagLinksSince: (s) => [...rows.values()].filter((r) => r.at >= s), tagLinksTrim: (cut) => { let n = 0; for (const [k, r] of rows) if (r.at < cut) { rows.delete(k); n++; } return n; } };
}
/**
 * The test page: quantum 4 coins, post quantum 2, qubit 1, pqc 1, mcdonalds 2, fries 1, grimace 1; two coins (two
 * deployers) carry quantum and mcdonalds; 40 filler coins. Every coin fresh unless `age` says otherwise.
 */
function testPage({ age = 600, moreQuantum = 0, fill = 40 } = {}) {
  const tags = {
    q1: ["quantum"], q2: ["quantum", "post quantum"], q3: ["post quantum"], q4: ["qubit"], q5: ["pqc"],
    m1: ["mcdonalds"], m2: ["fries"], m3: ["grimace"],
    x1: ["quantum", "mcdonalds"], x2: ["quantum", "mcdonalds"],
  };
  for (let i = 0; i < moreQuantum; i++) tags[`qq${i}`] = ["quantum"];
  const rows = Object.keys(tags).map((m) => row(m, { age, b: m.startsWith("x") ? 9 : 1, line: m === "x1" ? "Quantum burgers" : null }));
  return pageOf([...rows, ...filler(fill, tags, age)], tags);
}
const BRAIN = {
  quantum: ["qubit", "post quantum", "pqc"], qubit: ["quantum"], "post quantum": ["quantum", "pqc"], pqc: ["post quantum"],
  mcdonalds: ["fries", "grimace"], fries: ["mcdonalds"], grimace: ["mcdonalds"],
};
const clockAt = (s = NOW_S) => { const c = { t: s * 1000 }; c.now = () => c.t; return c; };
/** Runs ticks, `stepMs` apart on the fake clock, until `n` ticks sent nothing in a row or `max` ticks. */
async function drain(L, clock, { stepMs = 3_000, max = 2_000 } = {}) {
  let idleN = 0, sent = 0;
  for (let i = 0; i < max && idleN < 30; i++) { const went = await L.tick(); if (went) { sent++; idleN = 0; } else idleN++; clock.t += stepMs; }
  return sent;
}

test("asker: links confirmed both ways, themes by the star rule, a bridge asked with its coins, verdicts logged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "themes-"));
  try {
    const clock = clockAt(), store = memStore(), model = fakeModel({ picks: BRAIN, pairs: { "quantum|mcdonalds": true } });
    const L = new ThemeLinks({ ask: model.ask, store, logFile: join(dir, "theme-links.log"), now: clock.now, rng: () => 0.42, log: quiet });
    assert.equal(await L.tick(), false, "no page yet");
    L.note(testPage());
    await drain(L, clock);
    const h = L.health();
    // quantum-qubit and quantum-post quantum (both picked each other), post quantum-pqc; quantum-pqc refused by pqc's
    // short list. pqc is a friend of a friend of quantum: no theme of its own (its one friend is taken)
    assert.deepEqual(h.themes, [{ root: "quantum", tags: ["quantum", "post quantum", "qubit"], coins: 6 }, { root: "mcdonalds", tags: ["mcdonalds", "fries", "grimace"], coins: 5 }]);
    assert.equal(h.links, 5);
    assert.equal(h.bridges, 1);
    assert.equal(h.pendingAsks, 0);
    assert.equal(h.tags, 47);
    assert.equal(h.asked, 47, "every tag asked once");
    assert.equal(h.mode, "shadow");
    assert.equal(h.failed, 0);
    // the Pick question sends tags only: no coin name or story line
    for (const u of model.asked.filter((x) => x.startsWith("TAG: "))) assert.ok(!u.includes("Name ") && !u.includes("Quantum burgers"));
    // the Pair question shows the coins carrying both first, with their story line
    const pair = model.asked.find((x) => x.startsWith('TAG "'));
    assert.ok(pair.includes("- Name x1 ($X1): Quantum burgers") && pair.includes("Seen together: 2 coins carry both tags, from 2 deployers"));
    // short lists: the confirmed tag among CONFIRM_OTHERS others
    const short = model.asked.filter((x) => x.startsWith("TAG: ") && x.split("\n").length === 3 + CONFIRM_OTHERS + 1);
    assert.ok(short.length >= 1);
    const log = readFileSync(join(dir, "theme-links.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(log.map((x) => `${x.kind} ${x.a}+${x.b} ${x.verdict}`).sort(), [
      "bridge mcdonalds+quantum yes", "link fries+mcdonalds yes", "link grimace+mcdonalds yes", "link post quantum+pqc yes", "link post quantum+quantum yes", "link pqc+quantum no", "link quantum+qubit yes",
    ]);
    const br = log.find((x) => x.kind === "bridge");
    assert.deepEqual(br.coins, ["Name x1 ($X1)", "Name x2 ($X2)"]);
    assert.ok(Number.isInteger(br.at) && br.at >= NOW_S);
    // stored: one ask row per tag, the verdicts
    assert.equal([...store.rows.values()].filter((r) => r.kind === "ask").length, 47);
    assert.equal([...store.rows.values()].filter((r) => r.kind === "link").length, 6);
    assert.equal([...store.rows.values()].filter((r) => r.kind === "bridge" && r.verdict === "yes").length, 1);
    // a restart (same store) asks nothing again within the TTL
    const model2 = fakeModel({ picks: BRAIN });
    const L2 = new ThemeLinks({ ask: model2.ask, store, now: clock.now, log: quiet });
    L2.note(testPage());
    assert.equal(await drain(L2, clock), 0);
    assert.equal(model2.asked.length, 0);
    assert.equal(L2.health().links, 5);
    assert.equal(L2.health().themes.length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("asker: a link both full asks already picked needs no short ask; a refused confirmation is a stored no", async () => {
  const clock = clockAt(), store = memStore();
  // stored full asks: quantum picked qubit and pqc; qubit picked quantum; pqc picked nothing
  store.tagLinkPut({ a: "quantum", b: "", kind: "ask", verdict: JSON.stringify(["qubit", "pqc"]), at: NOW_S - 10, v: PICK_VERSION });
  store.tagLinkPut({ a: "qubit", b: "", kind: "ask", verdict: JSON.stringify(["quantum"]), at: NOW_S - 10, v: PICK_VERSION });
  store.tagLinkPut({ a: "pqc", b: "", kind: "ask", verdict: "[]", at: NOW_S - 10, v: PICK_VERSION });
  const model = fakeModel({ picks: {} });
  const L = new ThemeLinks({ ask: model.ask, store, now: clock.now, rng: () => 0, log: quiet });
  L.note(testPage());
  await L.tick();
  assert.equal(store.rows.get("quantum\nqubit\nlink").verdict, "yes", "mutual from the full asks");
  // the first request was pqc's short confirmation (confirmations go first): it did not pick quantum
  assert.equal(model.asked.length, 1);
  assert.ok(model.asked[0].startsWith("TAG: pqc\n"));
  assert.ok(model.asked[0].includes(". quantum\n") || model.asked[0].endsWith(". quantum"));
  assert.equal(model.asked[0].split("\n").length, 3 + CONFIRM_OTHERS + 1);
  assert.equal(store.rows.get("pqc\nquantum\nlink").verdict, "no");
});

test("asker: a pick whose two tags both have 0 fresh coins is not confirmed", async () => {
  const clock = clockAt(), store = memStore();
  store.tagLinkPut({ a: "quantum", b: "", kind: "ask", verdict: JSON.stringify(["qubit"]), at: NOW_S - 10, v: PICK_VERSION });
  const model = fakeModel({ picks: {} });
  const L = new ThemeLinks({ ask: model.ask, store, now: clock.now, log: quiet });
  L.note(testPage({ age: 30 * 3600 }));
  await L.tick();
  assert.equal(model.asked[0].split("\n").length, 3 + 46, "a full ask (46 other tags), not qubit's short confirmation");
  assert.equal(store.rows.has("quantum\nqubit\nlink"), false);
});

test(`asker: at most ${LINK_ASKS_MIN} requests in any rolling minute, one at a time, nothing while the tagger is busy`, async () => {
  const clock = clockAt();
  let release = null, busy = false;
  const model = fakeModel({ picks: {} });
  const L = new ThemeLinks({ ask: model.ask, now: clock.now, idle: () => !busy, log: quiet });
  L.note(testPage());
  for (let i = 0; i < LINK_ASKS_MIN + 5; i++) await L.tick();
  assert.equal(model.asked.length, LINK_ASKS_MIN);
  clock.t += 59_000;
  assert.equal(await L.tick(), false, "still within the minute");
  clock.t += 1_000;
  assert.equal(await L.tick(), true, "a minute after the first");
  // the tagger busy: nothing goes
  busy = true; clock.t += 120_000;
  assert.equal(await L.tick(), false);
  busy = false;
  // one at a time: a second tick while a request is out sends nothing, and the same tag is never asked twice
  const slow = new ThemeLinks({ ask: (req) => new Promise((res) => { model.asked.push(req.messages[0].content); release = () => res({ stop_reason: "end_turn", content: [{ type: "text", text: '{"same":[]}' }] }); }), now: clock.now, log: quiet });
  slow.note(testPage());
  const n0 = model.asked.length;
  const first = slow.tick();
  assert.equal(await slow.tick(), false, "a request is out");
  assert.equal(model.asked.length, n0 + 1);
  release();
  assert.equal(await first, true);
  const second = slow.tick();
  release();
  await second;
  const tagsAsked = model.asked.slice(n0).map((u) => u.slice(0, u.indexOf("\n")));
  assert.equal(new Set(tagsAsked).size, tagsAsked.length, "no tag asked twice");
  assert.equal(slow.health().asked, 2);
});

test("asker: the local model down: nothing stored, every ask held, the same item asked again later; not local: no hold", async () => {
  const clock = clockAt(), store = memStore();
  let down = true, notLocal = false;
  const model = fakeModel({ picks: BRAIN, fail: () => (notLocal ? Object.assign(new Error("x"), { notLocal: true }) : down ? Object.assign(new Error("ollama unreachable"), { name: "NetworkError" }) : null) });
  const L = new ThemeLinks({ ask: model.ask, store, now: clock.now, log: quiet });
  L.note(testPage());
  assert.equal(await L.tick(), true);
  const firstAsk = model.asked[0];
  assert.equal(store.rows.size, 0);
  assert.equal(L.health().failed, 1);
  assert.equal(L.health().lastError, "network");
  clock.t += LINK_RETRY_MS - 1_000;
  assert.equal(await L.tick(), false, "held after a failure");
  clock.t += 1_000;
  down = false;
  assert.equal(await L.tick(), true);
  assert.equal(model.asked[1], firstAsk, "the same item again");
  assert.equal(store.rows.size, 1);
  // not answering now (askLocal's notLocal): not counted, no hold
  notLocal = true;
  const req0 = L.health().requests;
  assert.equal(await L.tick(), true);
  assert.equal(L.health().requests, req0);
  assert.equal(L.health().lastError, "not_local");
  notLocal = false;
  assert.equal(await L.tick(), true, "no hold");
});

test("asker: an unusable reply is final for its item (no loop)", async () => {
  const clock = clockAt(), store = memStore();
  let n = 0;
  const L = new ThemeLinks({ ask: async () => { n++; return { stop_reason: "end_turn", content: [{ type: "text", text: "nonsense" }] }; }, store, now: clock.now, log: quiet });
  L.note(testPage());
  await L.tick(); await L.tick();
  assert.equal(n, 2);
  const asks = [...store.rows.values()].filter((r) => r.kind === "ask");
  assert.equal(asks.length, 2);
  assert.notEqual(asks[0].a, asks[1].a);
  assert.equal(L.health().malformed, 2);
});

test("asker: the TTL: a tag is asked again after 24 h when still on the page, and a link ends with it", async () => {
  const clock = clockAt(), store = memStore(), model = fakeModel({ picks: BRAIN });
  const L = new ThemeLinks({ ask: model.ask, store, now: clock.now, log: quiet });
  L.note(testPage());
  await drain(L, clock);
  const n = model.asked.length;
  assert.ok(L.health().links >= 5);
  clock.t += 3_600_000;
  L.note(testPage());
  assert.equal(await drain(L, clock), 0, "an hour later: nothing again");
  clock.t = (NOW_S + LINK_TTL_S + 3_600) * 1000;
  assert.equal(L.health().links, 0, "past the TTL the links are gone");
  L.note(testPage());
  assert.ok(await drain(L, clock) > 0);
  assert.ok(model.asked.length > n);
  assert.equal(L.health().links, 5, "asked again: the same links");
});

test("asker: the log is rotated once past its cap; tag_links in the real Db reads back at start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "themes-"));
  const db = new Db(":memory:");
  try {
    const clock = clockAt(), model = fakeModel({ picks: BRAIN, pairs: { "quantum|mcdonalds": true } });
    const file = join(dir, "theme-links.log");
    const L = new ThemeLinks({ ask: model.ask, store: db, logFile: file, logMax: 400, now: clock.now, log: quiet });
    L.note(testPage());
    await drain(L, clock);
    assert.ok(existsSync(`${file}.1`), "rotated");
    assert.ok(readFileSync(file, "utf8").length <= 400 + 300);
    const rows = db.tagLinksSince(0);
    assert.equal(rows.filter((r) => r.kind === "ask").length, 47);
    assert.equal(rows.find((r) => r.kind === "link" && r.a === "quantum" && r.b === "qubit")?.verdict, "yes");
    const L2 = new ThemeLinks({ ask: model.ask, store: db, now: clock.now, log: quiet });
    L2.note(testPage());
    const before = model.asked.length;
    await drain(L2, clock);
    assert.equal(model.asked.length, before, "nothing asked again after a restart");
    assert.equal(db.tagLinksTrim(NOW_S + 10 * 86_400), rows.length);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("asker: a pricing token is in the Pick list by name and can join a theme", async () => {
  const tags = { a: ["burger"], b: ["burger"], c: ["fries"] };
  // a mint key longer than "burger": at equal coins the shorter key is the root
  const rows = [row("a", { parent: { mint: "MCDXmint11", symbol: "MCDx" } }), row("b", { parent: { mint: "MCDXmint11", symbol: "MCDx" } }), row("c")];
  const pt = pageOf([...rows, ...filler(30, tags)], tags);
  const clock = clockAt(), model = fakeModel({ picks: { burger: ["McDonald's xStock ($MCDx)", "fries"], "McDonald's xStock ($MCDx)": ["burger"], fries: ["burger"] } });
  const L = new ThemeLinks({ ask: model.ask, nameOf: () => ({ name: "McDonald's xStock" }), now: clock.now, log: quiet });
  L.note(pt);
  await drain(L, clock);
  assert.ok(model.asked.some((u) => u.startsWith("TAG: McDonald's xStock ($MCDx)\n")));
  assert.deepEqual(L.health().themes, [{ root: "burger", tags: ["burger", "McDonald's xStock ($MCDx)", "fries"], coins: 3 }]);
});

// ---------------------------------------------------------------- Stage 5 first tightening (Dec 5): version 2, the bridge share
test("Pick text: version 2, character for character the spec's block (docs/THEME-CARDS-SPEC.md, first tightening A)", () => {
  const spec = readFileSync(fileURLToPath(new URL("../docs/THEME-CARDS-SPEC.md", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
  const from = spec.indexOf("**A. The Pick prompt, version 2**");
  assert.ok(from > 0);
  const open = spec.indexOf("```\n", from) + 4, close = spec.indexOf("\n```", open);
  assert.equal(PICK_TEXT, spec.slice(open, close));
  assert.equal(PICK_VERSION, 2);
  assert.equal(buildPickRequest({ tag: "x", list: ["y"] }).system[0].text, PICK_TEXT, "the full ask and the confirmation share the text");
});

test("asker: a crossover pair (under 1/3 of a theme) sends no Pair request, stores nothing, is counted in health", async () => {
  const dir = mkdtempSync(join(tmpdir(), "themes-"));
  try {
    // quantum's theme: 8 coins (2 more carry quantum), mcdonalds' 5; x1 and x2 carry both: 2 of 8 is under 1/3
    const clock = clockAt(), store = memStore(), model = fakeModel({ picks: BRAIN, pairs: { "quantum|mcdonalds": true } });
    const file = join(dir, "theme-links.log");
    const L = new ThemeLinks({ ask: model.ask, store, logFile: file, now: clock.now, rng: () => 0.42, log: quiet });
    L.note(testPage({ moreQuantum: 2, fill: 60 }));
    await drain(L, clock);
    const h = L.health();
    assert.deepEqual(h.themes.map((t) => [t.root, t.coins, !!t.standing]), [["quantum", 8, false], ["mcdonalds", 5, false]]);
    assert.equal(model.asked.filter((u) => u.startsWith('TAG "')).length, 0, "no Pair request");
    assert.equal(h.bridges, 0);
    assert.equal(h.crossovers, 1);
    assert.equal(h.version, PICK_VERSION);
    assert.equal(h.pendingAsks, 0);
    assert.equal([...store.rows.values()].filter((r) => r.kind === "bridge").length, 0, "nothing stored");
    const log = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(log.length > 0 && log.every((x) => x.v === PICK_VERSION && x.kind === "link"), "each log line carries v; no bridge line");
    // the plain page (2 of 6, exactly 1/3): asked, no crossover
    const L2 = new ThemeLinks({ ask: fakeModel({ picks: BRAIN, pairs: { "quantum|mcdonalds": true } }).ask, now: clock.now, rng: () => 0.42, log: quiet });
    L2.note(testPage());
    await drain(L2, clock);
    assert.equal(L2.health().bridges, 1);
    assert.equal(L2.health().crossovers, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("asker: the version gate: rows of an older version (or none) are not read at start and every tag is asked again; current rows are", async () => {
  const clock = clockAt();
  const old = memStore(), model = fakeModel({ picks: BRAIN });
  // a whole page asked under the old version (rows with no v, as every row in the table today)
  const L0 = new ThemeLinks({ ask: model.ask, store: old, now: clock.now, rng: () => 0.42, log: quiet });
  L0.note(testPage());
  await drain(L0, clock);
  assert.ok([...old.rows.values()].every((r) => r.v === PICK_VERSION));
  for (const r of old.rows.values()) delete r.v;
  const old1 = memStore();
  for (const r of old.rows.values()) old1.tagLinkPut({ ...r, v: 1 });
  for (const store of [old, old1]) {
    const m = fakeModel({ picks: BRAIN });
    const L = new ThemeLinks({ ask: m.ask, store, now: clock.now, rng: () => 0.42, log: quiet });
    L.note(testPage());
    const h0 = L.health();
    assert.equal(h0.asked, 0, "nothing of the old version read");
    assert.equal(h0.links, 0);
    assert.equal(h0.pendingAsks > 0, true);
    await drain(L, clock);
    assert.equal(m.asked.filter((u) => u.startsWith("TAG: ") && u.split("\n").length > 3 + CONFIRM_OTHERS + 1).length, 47, "every page tag asked again");
    assert.equal(L.health().links, 5);
  }
  // rows of the current version: read at start, nothing asked
  const m2 = fakeModel({ picks: BRAIN });
  const L2 = new ThemeLinks({ ask: m2.ask, store: old1, now: clock.now, log: quiet });
  L2.note(testPage());
  assert.equal(await drain(L2, clock), 0);
  assert.equal(L2.health().asked, 47);
});

test("tag_links: an old table (no v) gets v = 1 in its key; old rows stay beside the new version's and are not read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "themes-"));
  const file = join(dir, "old.sqlite");
  let db = null;
  try {
    const raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE tag_links (a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL, verdict TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (a, b, kind)) WITHOUT ROWID; CREATE INDEX tag_links_at ON tag_links(at);");
    raw.prepare("INSERT INTO tag_links (a, b, kind, verdict, at) VALUES (?, ?, ?, ?, ?)").run("quantum", "", "ask", JSON.stringify(["qubit"]), NOW_S - 10);
    raw.prepare("INSERT INTO tag_links (a, b, kind, verdict, at) VALUES (?, ?, ?, ?, ?)").run("quantum", "qubit", "link", "yes", NOW_S - 10);
    raw.close();
    db = new Db(file);
    const cols = db.db.prepare("PRAGMA table_info(tag_links)").all();
    assert.ok(cols.find((c) => c.name === "v")?.pk > 0, "v is in the key");
    assert.deepEqual(db.tagLinksSince(0).map((r) => `${r.a}|${r.b}|${r.kind}|${r.v}`).sort(), ["quantum|qubit|link|1", "quantum||ask|1"]);
    const clock = clockAt(), model = fakeModel({ picks: BRAIN });
    const L = new ThemeLinks({ ask: model.ask, store: db, now: clock.now, rng: () => 0.42, log: quiet });
    L.note(testPage());
    assert.equal(L.health().links, 0, "the old link is not read");
    await drain(L, clock);
    assert.ok(model.asked.some((u) => u.startsWith("TAG: quantum\n")), "quantum asked again");
    const rows = db.tagLinksSince(0);
    assert.equal(rows.find((r) => r.a === "quantum" && r.kind === "ask" && r.v === 1)?.verdict, JSON.stringify(["qubit"]), "the old ask kept for review");
    assert.ok(rows.some((r) => r.a === "quantum" && r.kind === "ask" && r.v === PICK_VERSION));
    assert.ok(rows.some((r) => r.a === "quantum" && r.b === "qubit" && r.kind === "link" && r.v === 1));
    assert.ok(rows.some((r) => r.a === "quantum" && r.b === "qubit" && r.kind === "link" && r.v === PICK_VERSION && r.verdict === "yes"));
    db.close(); db = null;
    // opened again: no rebuild, the rows as they were
    db = new Db(file);
    assert.equal(db.tagLinksSince(0).length, rows.length);
  } finally { db?.close(); rmSync(dir, { recursive: true, force: true }); }
});
