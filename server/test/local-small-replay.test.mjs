// scripts/local-small-replay.mjs: options, the rebuilt requests (read-only database, theme log) and the runs with a fake client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageTags, parseArgs, mixOf, tagAgreement, pickAgreement, topicItems, pickItems, pairItems, coinOfLabel, runTopics, runPick, runPair, runLoad, dumpRequests, spread } from "../scripts/local-small-replay.mjs";

const fakeDb = () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE coin_tags (mint TEXT, tagged_at INTEGER, topics_v INTEGER, topics TEXT); CREATE TABLE mints (mint TEXT, name TEXT, symbol TEXT, uri TEXT); CREATE TABLE meta (uri TEXT, description TEXT, twitter TEXT, website TEXT)");
  const tag = db.prepare("INSERT INTO coin_tags VALUES (?, ?, ?, ?)"), mint = db.prepare("INSERT INTO mints VALUES (?, ?, ?, ?)");
  tag.run("m1", 1000, 1, JSON.stringify(["hanukkah", "jewish"])); mint.run("m1", "Hanukkoin", "HKN", "u1");
  tag.run("m2", 1100, 1, JSON.stringify(["dog"])); mint.run("m2", "Doggo", "DOG", null);
  tag.run("m3", 1200, 2, JSON.stringify(["cats"])); mint.run("m3", "Cat", "CAT", null); // asked again (v2): not a live first answer
  tag.run("m4", 1300, 1, JSON.stringify(["rabbi", "hanukkah"])); mint.run("m4", "Rabbi", "RAB", null);
  db.prepare("INSERT INTO meta VALUES (?, ?, ?, ?)").run("u1", "the festival of lights coin", "hanukkoin", "https://hanukkoin.xyz");
  return db;
};
const reply = (text) => ({ content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } });

test("options: job, api defaults, mix", () => {
  const o = parseArgs(["--db", "d", "--out", "o", "--job", "pick", "--api", "openai"]);
  assert.deepEqual([o.host, o.model, o.n], ["http://127.0.0.1:8090", "qwen4-35b-a3b", 36]);
  assert.equal(parseArgs(["--db", "d", "--out", "o", "--job=topics"]).host, "http://127.0.0.1:11435");
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--job", "all"]), /--job must be one of/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--job", "load", "--host", "http://10.0.0.2:8090"]), /--host must be/);
  assert.deepEqual(mixOf("topics=1, pair=3"), { topics: 1, pick: 0, pair: 3 });
  assert.throws(() => mixOf("coins=2"), /--mix/);
});

test("agreement: tags by topicKey, picks as sets", () => {
  assert.deepEqual(tagAgreement(["Hanukkah", "jews"], ["hanukkah", "jewish"]), { any: true, jaccard: 1 / 3 });
  assert.equal(tagAgreement([], []), null);
  assert.deepEqual(pickAgreement(["quantum"], ["Quantum"]), { same: true, recall: 1, extra: 0 });
  assert.deepEqual(pickAgreement(["quantum", "math"], ["quantum", "pqc"]), { same: false, recall: 0.5, extra: 1 });
  assert.deepEqual(pickAgreement([], []), { same: true, recall: null, extra: 0 });
});

test("topic items: live-stored first answers in the 24 h window, rebuilt with the coin's text", () => {
  const items = topicItems(fakeDb(), { n: 10, until: 1250, seed: 1 });
  assert.deepEqual(items.map((x) => x.mint).sort(), ["m1", "m2"]);
  const h = items.find((x) => x.mint === "m1");
  assert.deepEqual(h.stored, ["hanukkah", "jewish"]);
  assert.equal(h.d.description, "the festival of lights coin");
  assert.equal(h.d.website, "https://hanukkoin.xyz");
});

test("pick and pair items from the theme log", () => {
  const dir = mkdtempSync(join(tmpdir(), "lsr-"));
  const log = join(dir, "theme-links.log");
  writeFileSync(log, [
    { at: 1300, kind: "link", a: "hanukkah", b: "rabbi", verdict: "yes", asked: "rabbi", picked: ["hanukkah"] },
    { at: 1310, kind: "link", a: "hanukkah", b: "rabbi", verdict: "yes", asked: "rabbi", picked: ["hanukkah"] },
    { at: 1320, kind: "link", a: "x", b: "menorah", verdict: "no", asked: "menorah", picked: ["candle light"] },
    { at: 1330, kind: "bridge", a: "SpaceX ($SPCX)", b: "quantum", verdict: "yes", coins: ["Quantum X ($QX) priced in $SPCX"], carry: 3, deployers: 2, shown: { a: ["Quantum X ($QX)"], b: ["Quantum X ($QX)", "PQ ($PQ)"] } },
  ].map((x) => JSON.stringify(x)).join("\n") + "\nnot json\n");
  const picks = pickItems(fakeDb(), log, { n: 5, seed: 1 });
  assert.deepEqual(picks.map((p) => p.tag), ["menorah", "rabbi"]); // newest first, one per asked tag
  assert.ok(picks[0].list.includes("candle light"), "a live pick missing from the rebuilt list is added");
  assert.ok(!picks[1].list.includes("rabbi") && picks[1].list.includes("hanukkah"));
  const pairs = pairItems(log, { n: 5 });
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].live, true);
  assert.deepEqual(pairs[0].args.a.shown[0], { name: "Quantum X", symbol: "QX", parent: "SPCX", line: null });
  assert.deepEqual(pairs[0].args.together, { coins: 3, deployers: 2 });
  assert.deepEqual(coinOfLabel("odd"), { name: "odd", symbol: "", parent: null, line: null });
});

test("runs with a fake client: topics, pick, pair, load", async () => {
  const fake = (fn) => ({ messages: { create: async (req) => fn(req) } });
  const items = topicItems(fakeDb(), { n: 10, until: 1250, seed: 1 });
  const t = await runTopics(fake((req) => reply(JSON.stringify({ coins: [...req.messages[0].content.matchAll(/"n":(\d+)/g)].map((m) => ({ n: Number(m[1]), topics: ["hanukkah"] })) }))), items);
  assert.equal(t.answered, 2);
  assert.equal(t.anyShared, 0.5);
  const p = await runPick(fake(() => reply('{"same":[1]}')), [{ tag: "rabbi", list: ["hanukkah", "dog"], live: ["hanukkah"] }, { tag: "x", list: ["a"], live: [] }]);
  assert.deepEqual([p.asked, p.sameSet, p.unusable], [2, 0.5, 0]);
  const q = await runPair(fake(() => { throw Object.assign(new Error("down"), { name: "TimeoutError" }); }), pairItems(null, { n: 1 }));
  assert.equal(q.asked, 0);
  let clock = 0;
  const l = await runLoad(fake(async () => { clock += 100; return reply("{}"); }), [{ kind: "pick", req: {} }, { kind: "pair", req: {} }], () => clock);
  assert.equal(l.requests, 2);
  assert.equal(l.withinBar, true);
  assert.deepEqual(Object.keys(l.byKind), ["pick", "pair"]);
  assert.deepEqual(spread([]), { n: 0 });
  assert.deepEqual(dumpRequests(null, 3), []);
});

test("pick items: a live pick past the 400-tag cap stays on the list, and the list keeps the cap", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE coin_tags (mint TEXT, tagged_at INTEGER, topics_v INTEGER, topics TEXT)");
  const add = db.prepare("INSERT INTO coin_tags VALUES (?, ?, 1, ?)");
  for (let i = 0; i < 450; i++) for (let k = 0; k <= (450 - i) % 7; k++) add.run(`m${i}-${k}`, 5000, JSON.stringify([`tag${String(i).padStart(3, "0")}`]));
  const tail = pageTags(db, 5000, Infinity).slice(-2); // the two least-carried tags: past the cap
  assert.equal(pageTags(db, 5000, Infinity).length, 450);
  const dir = mkdtempSync(join(tmpdir(), "lsr-"));
  const log = join(dir, "theme-links.log");
  writeFileSync(log, JSON.stringify({ at: 5000, kind: "link", a: "x", b: "y", verdict: "yes", asked: "rare", picked: tail }) + "\n");
  const [it] = pickItems(db, log, { n: 1, seed: 3 });
  assert.equal(it.list.length, 400);
  assert.ok(tail.every((t) => it.list.includes(t)));
  assert.equal(new Set(it.list).size, 400, "no tag twice");
});

test("pick items: a live pick at the cap's edge is kept when another live pick is missing from the page", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE coin_tags (mint TEXT, tagged_at INTEGER, topics_v INTEGER, topics TEXT)");
  const add = db.prepare("INSERT INTO coin_tags VALUES (?, ?, 1, ?)");
  for (let i = 0; i < 450; i++) for (let k = 0; k <= (450 - i) % 7; k++) add.run(`m${i}-${k}`, 5000, JSON.stringify([`tag${String(i).padStart(3, "0")}`]));
  const edge = pageTags(db, 5000, Infinity)[399];
  const dir = mkdtempSync(join(tmpdir(), "lsr-"));
  const log = join(dir, "theme-links.log");
  writeFileSync(log, JSON.stringify({ at: 5000, kind: "link", a: "x", b: "y", verdict: "yes", asked: "rare", picked: [edge, "brand new"] }) + "\n");
  const [it] = pickItems(db, log, { n: 1, seed: 5 });
  assert.equal(it.list.length, 400);
  assert.ok(it.list.includes(edge) && it.list.includes("brand new"));
  assert.equal(new Set(it.list).size, 400);
});

test("topic items --same-as: exactly the given coins, in their order, whatever their tag time", () => {
  const items = topicItems(fakeDb(), { n: 1, until: 5, seed: 9, mints: ["m4", "m1", "gone"] });
  assert.deepEqual(items.map((x) => x.mint), ["m4", "m1"]);
  assert.deepEqual(items[0].stored, ["rabbi", "hanukkah"]);
});

test("pair items with the coins' stored story lines: by symbol and name prefix, the last one tagged before the verdict", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE mints (mint TEXT, name TEXT, symbol TEXT, uri TEXT); CREATE TABLE coin_tags (mint TEXT, tagged_at INTEGER, line TEXT)");
  const m = db.prepare("INSERT INTO mints VALUES (?, ?, ?, NULL)"), t = db.prepare("INSERT INTO coin_tags VALUES (?, ?, ?)");
  const line = (h) => JSON.stringify({ subject: "x", happened: h, keys: [] });
  m.run("q1", "Quantum X Money Extra Long Name That Goes On And On", "QX"); t.run("q1", 1000, line("Old line"));
  m.run("q2", "Quantum X Money Extra Long Name That Goes On And On", "QX"); t.run("q2", 1200, line("Newest line before the verdict"));
  m.run("q3", "Quantum X Money Extra Long Name That Goes On And On", "QX"); t.run("q3", 9000, line("After the verdict: not used"));
  m.run("p1", "PQ", "PQ"); t.run("p1", 1000, line("No story yet"));
  const dir = mkdtempSync(join(tmpdir(), "lsr-"));
  const log = join(dir, "theme-links.log");
  const shownName = "Quantum X Money Extra Long Name That Goes On And On".slice(0, 36);
  writeFileSync(log, JSON.stringify({ at: 1500, kind: "bridge", a: "x", b: "y", verdict: "no", carry: 2, deployers: 2, coins: [], shown: { a: [`${shownName} ($QX)`], b: ["PQ ($PQ)", "Nobody ($NB)"] } }) + "\n");
  const [it] = pairItems(log, { n: 1, db });
  assert.equal(it.args.a.shown[0].line, "Newest line before the verdict");
  assert.deepEqual(it.args.b.shown.map((c) => c.line ?? null), [null, null], "no story yet and not found: no line");
  assert.equal(it.lines, 1);
  assert.equal(pairItems(log, { n: 1 })[0].args.a.shown[0].line, null, "without the database: as before");
});

test("pair lines: a whole logged name matches only that name, not a longer one with the same symbol; --pair-lines is checked", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE mints (mint TEXT, name TEXT, symbol TEXT, uri TEXT); CREATE TABLE coin_tags (mint TEXT, tagged_at INTEGER, line TEXT)");
  const m = db.prepare("INSERT INTO mints VALUES (?, ?, ?, NULL)"), t = db.prepare("INSERT INTO coin_tags VALUES (?, ?, ?)");
  m.run("a", "Pepe", "PEPE"); t.run("a", 100, JSON.stringify({ subject: "Pepe", happened: "The real Pepe line", keys: [] }));
  m.run("b", "Pepe Inu", "PEPE"); t.run("b", 200, JSON.stringify({ subject: "Pepe", happened: "A copycat line", keys: [] }));
  const dir = mkdtempSync(join(tmpdir(), "lsr-"));
  const log = join(dir, "theme-links.log");
  writeFileSync(log, JSON.stringify({ at: 500, kind: "bridge", a: "x", b: "y", verdict: "yes", carry: 2, deployers: 2, coins: [], shown: { a: ["Pepe ($PEPE)"], b: [] } }) + "\n");
  assert.equal(pairItems(log, { n: 1, db })[0].args.a.shown[0].line, "The real Pepe line");
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--job", "pair", "--pair-lines", "of"]), /--pair-lines must be on or off/);
});

test("--pair-note: default, off, or a file's text (set apart with two newlines); openai only; a missing or empty file refused", () => {
  const base = ["--db", "d", "--out", "o", "--job", "pair", "--api", "openai"];
  assert.equal(parseArgs(base).pairNote, "default");
  assert.equal(parseArgs(base).pairNoteText, undefined);
  assert.equal(parseArgs([...base, "--pair-note", "off"]).pairNoteText, "");
  const dir = mkdtempSync(join(tmpdir(), "lsr-note-"));
  writeFileSync(join(dir, "a.txt"), "Say yes when X.\n");
  writeFileSync(join(dir, "b.txt"), "\n\nKept as written.");
  writeFileSync(join(dir, "e.txt"), "  \n");
  assert.equal(parseArgs([...base, "--pair-note", join(dir, "a.txt")]).pairNoteText, "\n\nSay yes when X.");
  assert.equal(parseArgs([...base, "--pair-note", join(dir, "b.txt")]).pairNoteText, "\n\nKept as written.");
  assert.throws(() => parseArgs([...base, "--pair-note", join(dir, "e.txt")]), /the file is empty/);
  assert.throws(() => parseArgs([...base, "--pair-note", join(dir, "none.txt")]), /no such file/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--job", "pair", "--pair-note", "off"]), /openai only/);
});

test("load --route on: through a serial LocalRoute; rows carry waitMs and serviceMs; the bar is read on service time too", async () => {
  const { routedClient } = await import("../scripts/local-small-replay.mjs");
  assert.equal(parseArgs(["--db", "d", "--out", "o", "--job", "load", "--route", "on"]).route, "on");
  assert.equal(parseArgs(["--db", "d", "--out", "o", "--job", "load"]).route, "off");
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--job", "pick", "--route", "on"]), /--route applies to --job load only/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--job", "load", "--route", "maybe"]), /--route must be on or off/);
  // a fake model that takes 10 "ms" of clock per request; the clock moves only when a request is answered
  let t = 0, open = 0, maxOpen = 0;
  const base = async () => ({ messages: { create: async () => { open++; maxOpen = Math.max(maxOpen, open); await new Promise((r) => setImmediate(r)); t += 10; open--; return { content: [{ type: "text", text: "{}" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } });
  const clock = () => t;
  const routed = routedClient(base, "openai", clock);
  const reqs = ["a", "b", "c"].map((k) => ({ kind: "coins", req: { model: "x", max_tokens: 5, system: "s", messages: [{ role: "user", content: k }] } }));
  const r = await runLoad(routed.client, reqs, clock, routed.starts);
  assert.equal(maxOpen, 1, "one at a time");
  assert.deepEqual(r.rows.map((x) => [x.ms, x.waitMs, x.serviceMs]), [[10, 0, 10], [20, 10, 10], [30, 20, 10]]);
  assert.equal(r.serviceMaxMs, 10);
  assert.equal(r.serviceWithinBar, true);
  assert.equal(r.maxMs, 30);
  // without starts: as before, no service fields
  const plain = await runLoad(await base(), reqs, clock);
  assert.equal("serviceMaxMs" in plain, false);
  assert.equal("waitMs" in plain.rows[0], false);
});
