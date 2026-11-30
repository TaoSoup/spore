// scripts/continue-check.mjs: the owner's replay of chosen coins through the production tagging path with story
// continuations on (docs/STORY-CONTINUE-SPEC.md, "Replay before anything goes live"). The fixture's cases and checks,
// the store as of `until` (a story made later is never offered or recalled), the quick, second and careful reads as
// production makes them, the per-case verdicts, the offering and added-input marks, the spend, the dry run that asks
// nobody, and the database left untouched. A fake client: no model provider is ever asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheck, parseArgs, readFixture, judge, aboutKey, addedShare, seedStore, passMarks, runLedger, RULE_BYTES } from "../scripts/continue-check.mjs";
import { narrativesAsOf, offeredFrom } from "../scripts/quorum-probe.mjs";
import { DatabaseSync } from "node:sqlite";
import { Db } from "../lib/db.mjs";
import { userText, titleKey, NARR_ACTIVE, CONTINUE_SECTION, MemoryTagStore } from "../lib/narrtags.mjs";
import { key } from "./helpers/chain.mjs";

const UNTIL = 1_764_530_000, H = 3_600;
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const W1 = key(101), W2 = key(102), L1 = key(103), E1 = key(104);
/**
 * A database as the server leaves one: #1803 "winston the viral reddit cat" (made 80 h before `until`, kind animal,
 * about Winston), #2766 "luna the shelter cat" (2 h before), 150 quieter stories filed in the last hour (so neither of
 * the two is among the NARR_ACTIVE most recent), and #2724 "winston reddit pet memorial", made AFTER `until` by the
 * very coins replayed. Four coins: two about Winston's memorial, one about Luna, one about Winston's birthday.
 */
function fixture(dir) {
  const file = join(dir, "spore.sqlite"), db = new Db(file), raw = db.db;
  const narr = raw.prepare("INSERT INTO narratives (id, title, theme, key, created_at, last_seen_at, kind, about, kind_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const coin = raw.prepare("INSERT INTO coins (mint, curve, depth, quote_mint, creator, tracked, created_at) VALUES (?, ?, 0, NULL, ?, 1, ?)");
  const mint = raw.prepare("INSERT INTO mints (mint, name, symbol, uri) VALUES (?, ?, ?, ?)");
  const meta = raw.prepare("INSERT INTO meta (uri, image, description, twitter, website, ok) VALUES (?, NULL, ?, NULL, NULL, 1)");
  const tag = raw.prepare("INSERT INTO coin_tags (mint, narrative_id, tagged_at, model, asks, had_post) VALUES (?, ?, ?, 'claude-haiku-5-5', 1, 0)");
  raw.exec("BEGIN");
  const t = (s) => titleKey(s);
  narr.run(1803, "winston the viral reddit cat", "animals", t("winston the viral reddit cat"), UNTIL - 80 * H, UNTIL - 77 * H, "animal", "Winston", UNTIL - 80 * H);
  narr.run(2766, "luna the shelter cat", "animals", t("luna the shelter cat"), UNTIL - 2 * H, UNTIL - 2 * H, "animal", "Luna", UNTIL - 2 * H);
  for (let i = 1; i <= NARR_ACTIVE; i++) narr.run(3000 + i, `quiet story ${i}`, "other", `quiet story ${i}`, UNTIL - H + i, UNTIL - H + i, null, null, null);
  narr.run(2724, "winston reddit pet memorial", "animals", t("winston reddit pet memorial"), UNTIL + 600, UNTIL + 900, "animal", "Winston", UNTIL + 600);
  const coins = [[W1, "RIP Winston", "WINSTON", "farewell to winston, the reddit cat"], [W2, "Winston Forever", "WFE", "we will miss the reddit legend"], [L1, "Luna", "LUNA", "luna the shelter cat finds a home"], [E1, "Winston Birthday", "WBDAY", "winston turns five: a birthday bash"]];
  for (const [m, name, sym, desc] of coins) { coin.run(m, `C${sym}`, `dep${sym}`, UNTIL + 60); mint.run(m, name, sym, `uri:${sym}`); meta.run(`uri:${sym}`, desc); }
  // what the server stored for these coins later (#2724): never read by the replay
  for (const [m] of coins.slice(0, 2)) tag.run(m, 2724, UNTIL + 700);
  raw.exec("COMMIT");
  db.close();
  return file;
}
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const listedIds = (req) => userText(req.messages[0]).split("<narratives>\n")[1].split("\n</narratives>")[0].split("\n").map((l) => Number(l.split(" | ")[0]));
const NO_LINE = { subject: "", happened: "", keys: [] };
/** Scripted reads: a Winston memorial coin joins #1803 when it is listed; the birthday is a new story about Winston; Luna joins #2766. */
/** The read a request is: A (batched), B (the plain second read) or C (the careful model). */
const roleOf = (req) => (req.model === "claude-sonnet-5-5" ? "C" : req.output_config.format.schema.properties.group ? "A" : "B");
/** `bNone`: a coin name B answers "none" for (the quorum's reads disagree on it). */
function answer(req, c, { bNone = null } = {}) {
  const ids = new Set(listedIds(req)), base = { id: 0, title: "", theme: "other", retitle: "", line: NO_LINE, nk: "other", about: "" };
  if (bNone && bNone.test(c.name) && roleOf(req) === "B") return { ...base, n: c.n, kind: "none" };
  if (/birthday/i.test(c.name)) return { ...base, n: c.n, kind: "new", title: "winston birthday bash", theme: "animals", nk: "animal", about: "Winston" };
  if (/winston/i.test(c.name) && ids.has(1803)) return { ...base, n: c.n, kind: "existing", id: 1803 };
  if (/luna/i.test(c.name) && ids.has(2766)) return { ...base, n: c.n, kind: "existing", id: 2766 };
  return { ...base, n: c.n, kind: "none" };
}
/** `usage(req)`: the usage a reply reports (default 3000 in, 300 out). */
function fakeClient(reqs, { bNone = null, usage = () => ({ input_tokens: 3000, output_tokens: 300 }) } = {}) {
  return async () => ({ messages: { create: async (req) => {
    reqs.push(req);
    const body = { coins: sentCoins(req).map((c) => answer(req, c, { bNone })) };
    if (req.output_config.format.schema.properties.group) body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", usage: usage(req), content: [{ type: "text", text: JSON.stringify(body) }] };
  } } });
}
const CASES = { until: UNTIL, live: [1803], cases: [
  { mint: W1, expect: { narrative: 1803 }, card: "b:winston" }, { mint: W2, expect: { narrative: 1803 }, card: "b:winston" },
  { mint: L1, expect: { notNarrative: 1803 }, note: "a different cat" }, { mint: E1, expect: { sameAboutAs: 1803 } },
] };

test("arguments and the fixture: the documented options; a bad case is said plainly, a value never echoed", () => {
  const o = parseArgs(["--db", "d", "--fixture", "f", "--out", "o", "--key-file", "k"]);
  assert.deepEqual([o.maxUsd, o.quickModel, o.carefulModel, o.live, o.dryRun, o.until, o.perMin], [0.5, "claude-haiku-5-5", "claude-sonnet-5-5", false, false, null, 20]);
  assert.equal(parseArgs(["--db=d", "--fixture=f", "--out=o", "--dry-run", "--live", "--until", "1764530000"]).until, 1_764_530_000);
  assert.throws(() => parseArgs(["--db", "d", "--fixture", "f", "--out", "o"]), /--key-file <path> is required \(or --dry-run\)/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--dry-run"]), /--fixture/);
  assert.throws(() => parseArgs(["--db", "d", "--fixture", "f", "--out", "o", "--dry-run", "--until", "1.5"]), /--until must be a time/);
  assert.throws(() => parseArgs(["--nope", "x"]), /unknown option --nope/);
  const f = readFixture(JSON.stringify(CASES));
  assert.deepEqual([f.until, f.live, f.cases.length, f.cases[2].note, f.cases[0].card, f.cases[3].card], [UNTIL, [1803], 4, "a different cat", "b:winston", null]);
  assert.throws(() => readFixture("{"), /not JSON/);
  assert.throws(() => readFixture(JSON.stringify({ cases: [] })), /non-empty `cases`/);
  assert.throws(() => readFixture(JSON.stringify({ cases: [{ mint: "not a mint!", expect: { narrative: 1 } }] })), /case 1: `mint`/);
  assert.throws(() => readFixture(JSON.stringify({ cases: [{ mint: W1, expect: { narrative: 1, notNarrative: 2 } }] })), /exactly one of/);
  assert.throws(() => readFixture(JSON.stringify({ cases: [{ mint: W1, expect: { narrative: 0 } }] })), /exactly one of/);
  assert.throws(() => readFixture(JSON.stringify({ cases: [{ mint: W1, expect: { narrative: 1 } }, { mint: W1, expect: { narrative: 1 } }] })), /same mint twice/);
});

test("verdicts and figures: narrative, notNarrative, sameAboutAs (another story, the same about); the added-input share", () => {
  const abouts = { 1: "Winston", 2: "winston's", 3: "Luna", 4: null };
  const of = (id) => abouts[id] ?? null;
  assert.deepEqual(judge({ narrative: 1 }, 1, of), { pass: true, why: null });
  assert.deepEqual(judge({ narrative: 1 }, null, of), { pass: false, why: "not filed" });
  assert.deepEqual(judge({ notNarrative: 1 }, null, of), { pass: true, why: null });
  assert.deepEqual(judge({ notNarrative: 1 }, 1, of), { pass: false, why: "filed under #1" });
  assert.deepEqual(judge({ sameAboutAs: 1 }, 2, of), { pass: true, why: null });
  assert.deepEqual(judge({ sameAboutAs: 1 }, 1, of), { pass: false, why: "joined the story itself" });
  assert.equal(judge({ sameAboutAs: 1 }, 3, of).pass, false);
  assert.equal(judge({ sameAboutAs: 4 }, 3, of).why, "#4 has no about");
  assert.equal(aboutKey("Winston"), aboutKey("winston's"));
  assert.equal(addedShare(1100, 250), 100 / 1000);
  assert.equal(RULE_BYTES, Buffer.byteLength(CONTINUE_SECTION) - Buffer.byteLength("\n\nTITLES\n"));
});

test("the store as of `until`: a story made later is not there; the offered list by last filed (or live); the live ids taken as listed", () => {
  const dir = mkdtempSync(join(tmpdir(), "cont-check-")), file = fixture(dir);
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    const rows = narrativesAsOf(db, UNTIL);
    db.close();
    assert.equal(rows.some((n) => n.id === 2724), false);
    assert.deepEqual(rows.find((n) => n.id === 1803), { id: 1803, title: "winston the viral reddit cat", theme: "animals", key: titleKey("winston the viral reddit cat"), kind: "animal", about: "Winston", created: UNTIL - 80 * H, seen: UNTIL - 80 * H, liveAt: null });
    assert.equal(offeredFrom(rows).some((n) => n.id === 1803), false, "not among the NARR_ACTIVE most recently filed");
    const s = seedStore(rows, { live: [1803], liveAt: UNTIL });
    assert.equal(s.narrRecent(NARR_ACTIVE, { live: true })[0].id, 1803, "taken as live: offered first");
    assert.ok(s.nextId > 3000 + NARR_ACTIVE);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a check reads the cases through the production path with continuations on: recalled, filed, verdicts, marks, spend; never sees #2724; the database is untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cont-check-")), file = fixture(dir), out = join(dir, "out"), fx = join(dir, "cases.json");
  try {
    writeFileSync(fx, JSON.stringify(CASES));
    const before = sha(file), reqs = [], lines = [];
    const r = await runCheck({ db: file, fixture: fx, out, keyFile: "unused" }, { clientFactory: fakeClient(reqs), print: (l) => lines.push(l) });
    assert.equal(sha(file), before, "read only");
    assert.ok(reqs.every((q) => !listedIds(q).includes(2724)), "a story made after `until` is never offered");
    // A (batched, with the kind and the rule) then B (the plain second read); the memorial coins are offered #1803 by recall
    const A = reqs.filter((q) => q.output_config.format.schema.properties.group), B = reqs.filter((q) => !q.output_config.format.schema.properties.group && q.model === "claude-haiku-5-5");
    assert.ok(A.length >= 1 && B.length >= 2, `${A.length} A, ${B.length} B`);
    for (const q of [...A, ...B]) assert.ok(q.system[0].text.includes("STORIES CONTINUE"));
    assert.ok(A.every((q) => !q.messages[0].content[0].text.includes("\n1803 | ")), "not in the cached snapshot");
    assert.deepEqual(r.rows.map((x) => [x.pass, x.final?.id ?? null, x.state]), [[true, 1803, "agreed"], [true, 1803, "agreed"], [true, 2766, "agreed"], [true, r.rows[3].final.id, "agreed"]]);
    assert.ok(r.rows[3].final.id > 3000 + NARR_ACTIVE && r.rows[3].final.about === "Winston" && r.rows[3].final.title === "winston birthday bash");
    assert.deepEqual(r.rows[0].reads.A, { offered: true, recalled: [1803] });
    assert.equal(r.rows[0].reads.C, null, "agreed: no careful read");
    assert.deepEqual([r.passed, r.cases, r.marks.offered.offeredInA, r.marks.offered.cases, r.marks.filed.passed, r.marks.notNarrative.violations, r.marks.sameAbout.passed], [4, 4, 2, 2, 2, 0, 1]);
    // every mark with its verdict, and all of them together
    const inputOk = r.marks.addedInput.max < 0.15;
    assert.deepEqual([r.marks.offered.pass, r.marks.filed.need, r.marks.filed.pass, r.marks.notNarrative.pass, r.marks.addedInput.pass, r.marks.allMet], [true, 2, true, true, inputOk, inputOk]);
    assert.ok(lines.some((l) => l.includes("filed under the expected story: 2 of 2, mark: at least 2 (met)")) && lines.includes(`pass marks: ${inputOk ? "all met" : "NOT all met"}`));
    assert.ok(lines.some((l) => l.includes("notNarrative violations: 0 of 1, mark: none (met)")) && lines.some((l) => l.includes("in every read the coin had: 2 of 2, mark: all (met)")));
    assert.ok(r.marks.addedInput.requests === reqs.length && r.marks.addedInput.max > 0 && r.marks.addedInput.max < 1);
    assert.ok(r.perRequest.every((q) => Number.isInteger(q.recalledLines)) && r.perRequest.some((q) => q.recalledLines >= 1));
    assert.ok(r.spend.total > 0 && r.spend.A > 0 && r.spend.B > 0 && r.spend.C === 0);
    assert.ok(r.continue.recalledJoins >= 2 && r.continue.contRefused === 0);
    assert.ok(existsSync(join(out, "continue.json")) && readFileSync(join(out, "continue.md"), "utf8").includes("4 of 4 cases pass"));
    assert.ok(lines.some((l) => l.includes("filed under the expected story: 2 of 2")));
    assert.ok(!lines.join("\n").includes("unused"), "the key file's path or contents are never printed");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pass marks: each with its verdict; 7 of 9 filed (the same share rounded up for other counts); offered in every read the coin had; a mark without cases is neither", () => {
  const row = (pass, offered = { A: true, B: true, C: null }) => ({ pass, reads: Object.fromEntries(Object.entries(offered).map(([k, v]) => [k, v == null ? null : { offered: v, recalled: [] }])) });
  const nine = (k) => Array.from({ length: 9 }, (_, i) => row(i < k));
  let m = passMarks({ narr: nine(7), not: [row(true)], about: [], shares: [0.05, 0.1], lineShares: [0.01] });
  assert.deepEqual([m.filed.need, m.filed.pass, m.offered.pass, m.notNarrative.pass, m.addedInput.pass, m.allMet], [7, true, true, true, true, true]);
  m = passMarks({ narr: nine(6), not: [row(true)], about: [], shares: [0.05], lineShares: [] });
  assert.deepEqual([m.filed.pass, m.allMet], [false, false]);
  assert.equal(passMarks({ narr: Array.from({ length: 4 }, (_, i) => row(i < 3)), not: [], about: [], shares: [], lineShares: [] }).filed.need, 4, "7/9 of 4, rounded up");
  // offered in A but not in the careful read it had: not 100 %
  m = passMarks({ narr: [...nine(9).slice(1), row(true, { A: true, B: true, C: false })], not: [row(false)], about: [], shares: [0.2], lineShares: [] });
  assert.deepEqual([m.offered.offeredInA, m.offered.offeredInEveryRead, m.offered.pass, m.notNarrative.violations, m.notNarrative.pass, m.addedInput.pass], [9, 8, false, 1, false, false]);
  m = passMarks({ narr: [], not: [], about: [], shares: [], lineShares: [] });
  assert.deepEqual([m.offered.pass, m.filed.pass, m.notNarrative.pass, m.addedInput.pass, m.allMet], [null, null, null, null, false]);
});

test("the quorum's reads disagree on a memorial coin: its careful read is offered #1803, recalled for it, and files it there (as production)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cont-check-")), file = fixture(dir), fx = join(dir, "cases.json");
  try {
    writeFileSync(fx, JSON.stringify(CASES));
    const reqs = [];
    // both memorial coins: B answers none (were one of them agreed first, #1803 would be filed, recent again, and simply listed)
    const r = await runCheck({ db: file, fixture: fx, out: join(dir, "out"), keyFile: "unused" }, { clientFactory: fakeClient(reqs, { bNone: /^(RIP Winston|Winston Forever)$/ }), print: () => {} });
    const C = reqs.filter((q) => roleOf(q) === "C");
    assert.ok(C.length >= 1);
    assert.deepEqual(C.flatMap((q) => sentCoins(q).map((c) => c.name)).sort(), ["RIP Winston", "Winston Forever"], "careful reads for the coins the reads disagreed on only");
    for (const q of C) assert.ok(q.messages[0].content[0].text.indexOf("\n1803 | ") < 0 && q.messages[0].content[1].text.includes("\n1803 | animals | winston the viral reddit cat"), "recalled, in the uncached tail");
    for (const w of r.rows.slice(0, 2)) {
      assert.deepEqual([w.pass, w.state, w.final?.id, w.reads.C], [true, "careful", 1803, { offered: true, recalled: [1803] }]);
      assert.deepEqual([w.reads.A.offered, w.reads.B.offered], [true, true], "B was offered #1803 too and answered none");
    }
    assert.deepEqual([r.marks.offered.offeredInEveryRead, r.marks.offered.pass, r.marks.filed.passed, r.marks.filed.pass], [2, true, 2, true]);
    assert.ok(r.spend.C > 0 && r.requests.C === C.length);
    assert.ok(r.continue.recalledJoins >= 4 && r.continue.contRefused === 0, "A's two joins and C's two");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--max-usd holds over the whole run: a replay standing two minutes before UTC midnight does not get a fresh cap the next day", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cont-check-")), file = fixture(dir), fx = join(dir, "cases.json");
  try {
    const midnight = Math.ceil(UNTIL / 86_400) * 86_400;
    writeFileSync(fx, JSON.stringify({ ...CASES, until: midnight - 120 }));
    const reqs = [];
    // the first read's reply reports far more use than its worst case: the cap is spent after it
    const r = await runCheck({ db: file, fixture: fx, out: join(dir, "out"), keyFile: "unused", maxUsd: 0.1 }, { clientFactory: fakeClient(reqs, { usage: (q) => (roleOf(q) === "A" ? { input_tokens: 400_000, output_tokens: 300 } : { input_tokens: 3000, output_tokens: 300 }) }), print: () => {} });
    assert.equal(r.stopped, "max_usd");
    assert.deepEqual([r.requests.A, r.requests.B, r.requests.C], [1, 0, 0], "nothing more after the cap, before or after midnight");
    assert.ok(r.spend.total >= 0.1 && r.spend.total === r.spend.A);
    // with the cap left: the run goes on past midnight and its second reads go out the next day
    const more = await runCheck({ db: file, fixture: fx, out: join(dir, "out2"), keyFile: "unused", maxUsd: 5 }, { clientFactory: fakeClient([]), print: () => {} });
    assert.ok(!more.stopped && more.requests.B >= 1 && more.passed === 4);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("runLedger: one spend row for the run whatever the day; the careful share's rows apart", () => {
  const s = runLedger(new MemoryTagStore());
  s.spendAdd("2026-11-30", { usd: 0.3, requests: 1 });
  s.spendAdd("2026-12-01", { usd: 0.2, requests: 1 });
  s.spendAdd("2026-12-01:careful", { usd: 0.05, requests: 1 });
  assert.deepEqual([s.spendGet("2026-12-01").usd, s.spendGet("2026-11-30").requests, s.spendGet("2026-11-30:careful").usd], [0.5, 2, 0.05]);
});

test("--live: the fixture's live stories are offered first (in the list, not recalled); --dry-run asks nobody and reports the offering", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cont-check-")), file = fixture(dir), fx = join(dir, "cases.json");
  try {
    writeFileSync(fx, JSON.stringify(CASES));
    const reqs = [];
    const live = await runCheck({ db: file, fixture: fx, out: join(dir, "a"), keyFile: "unused", live: true }, { clientFactory: fakeClient(reqs), print: () => {} });
    assert.deepEqual([live.live, live.liveIds, live.passed], [true, [1803], 4]);
    assert.deepEqual(live.rows[0].reads.A, { offered: true, recalled: [] }, "listed as live: nothing to recall");
    const lines = [];
    const dry = await runCheck({ db: file, fixture: fx, out: join(dir, "b"), dryRun: true }, { print: (l) => lines.push(l) });
    assert.ok(dry.dryRun && lines[0].includes("DRY RUN"));
    assert.deepEqual([dry.marks.offered.offeredInA, dry.marks.filed.passed, dry.rows[2].pass], [2, 0, true], "offered; nothing filed (every answer none)");
    assert.ok(dry.perRequest.length >= 1 && dry.perRequest.every((q) => q.estIn > 0));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
