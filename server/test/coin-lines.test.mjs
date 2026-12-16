// Coin story lines (lib/coin-lines.mjs) and how the tagger asks for, checks and stores them (lib/narrtags.mjs): the
// reply's `line`, the checks (the post lines' own: caps, hype, price, links, grounding; a picture lets a name or number
// through), the source rule, the server's own line for every coin the model has not written one for ("Name only" when
// there is nothing, a quote of the coin's own text when it passes the quote rules), the card header chosen from them
// (no counted sentence), storage beside the tag (coin_tags.line / line_v, migrated), the one re-read of listed coins
// tagged before lines, and health. A fake client and a fake clock: no network, no model provider, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COIN_LINE_VERSION, COIN_LINE_SHOWN, noStoryMany, NAME_ONLY, NAME_ONLY_MANY, NAME_ONLY_UNREAD, NAME_ONLY_SOME, NO_STORY, NO_STORY_MANY, NO_STORY_UNREAD, readCoinLine, checkCoinLine, lineSource, storedLine, coinServerLine, coinStoryLine, headerLine, nameOnly, lineOpener, lineVisual,
} from "../lib/coin-lines.mjs";
import {
  NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, REPLY_SCHEMA, SYSTEM_TEXT, SYSTEM_TEXT_PICTURES, OUT_BASE, OUT_PER_COIN, buildRequest, readReply, userText, RELINE_MAX, applyTagRules,
  LINE_SUBJECT_MAX, LINE_HAPPENED_MAX, LINE_WORDS_MAX, LINE_HAPPENED_TARGET, LINE_WORDS_TARGET,
} from "../lib/narrtags.mjs";
import { SUBJECT_MAX, HAPPENED_MAX, WORDS_MAX, HAPPENED_TARGET, WORDS_TARGET, CHIPS, quoteText, plainQuote } from "../lib/post-lines.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const flag = (t) => /badword/i.test(t);
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const reply = (coins) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins }) }], usage: { input_tokens: 1000, output_tokens: 300 } });
const L = (subject, happened, keys = []) => ({ subject, happened, keys });
const none = (n, line = L("", "")) => ({ n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line });
const fresh = (n, title, line = L("", "")) => ({ n, kind: "new", id: 0, title, theme: "animals", retitle: "", line });
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return answer(req, calls.length); } } });
  f.calls = calls;
  return f;
}
const hippo = { mint: "hippo", name: "Moo Deng", symbol: "MOODENG", description: "the baby pygmy hippo at a zoo in Thailand", website: null, twitter: null, post: null, parent: null, asks: 0 };

test("the instructions and the schema carry the line; its caps are the post lines' caps; the output allowance is sized for it", () => {
  assert.deepEqual([LINE_SUBJECT_MAX, LINE_HAPPENED_MAX, LINE_WORDS_MAX, LINE_HAPPENED_TARGET, LINE_WORDS_TARGET], [SUBJECT_MAX, HAPPENED_MAX, WORDS_MAX, HAPPENED_TARGET, WORDS_TARGET]);
  for (const t of [SYSTEM_TEXT, SYSTEM_TEXT_PICTURES]) {
    assert.match(t, /THE LINE \(every coin, whatever its kind\)/);
    assert.match(t, /Write it ONLY from what this request shows of THAT coin/);
    assert.match(t, /happened is "" and keys is \[\]: do not guess/);
    assert.ok(t.indexOf("THE LINE") < t.indexOf("\nOUTPUT\n"));
    assert.doesNotMatch(t, /recommend|likely to rise|\bearly\b|\bsignal\b|\balpha\b|\binvest|\bbuy\b|\bprofit/i);
  }
  assert.ok(SYSTEM_TEXT_PICTURES.indexOf("THE LINE") < SYSTEM_TEXT_PICTURES.indexOf("PICTURES\n"), "the picture rules still sit right before the output");
  const item = REPLY_SCHEMA.properties.coins.items;
  assert.ok(item.required.includes("line"));
  assert.deepEqual(item.properties.line, { type: "object", properties: { subject: { type: "string" }, happened: { type: "string" }, keys: { type: "array", items: { type: "string" } } }, required: ["subject", "happened", "keys"], additionalProperties: false });
  assert.equal(OUT_PER_COIN, 112);
  assert.equal(buildRequest({ coins: [hippo, hippo, hippo, hippo, hippo, hippo, hippo] }).max_tokens, OUT_BASE + 7 * OUT_PER_COIN);
  // Dec 4 headline rules: version 4 re-lines page coins; version 3 lines keep showing until then
  assert.equal(COIN_LINE_VERSION, 4);
  assert.equal(COIN_LINE_SHOWN, 3);
  assert.ok(CHIPS.includes("coin_line"));
});

test("the reply: a line rides on its answer, cleaned; a missing or unusable line never drops the tag", () => {
  const r = readReply(JSON.stringify({ coins: [
    { ...fresh(1, "moo deng the hippo"), line: { subject: " Moo Deng ", happened: "Baby pygmy hippo at a zoo in Thailand.", keys: ["Moo Deng", "pygmy hippo", "not there"] } },
    { ...none(2), line: "nope" },
    { n: 3, kind: "none", id: 0, title: "", theme: "other", retitle: "" },
    { ...none(4), line: L("Bonk", "") },
  ] }), { count: 4, offered: new Set() });
  assert.deepEqual(r.answers, [
    { kind: "new", title: "moo deng the hippo", theme: "animals", line: { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"] } },
    { kind: "none" }, { kind: "none" }, { kind: "none", line: { subject: "Bonk", happened: "", keys: [] } },
  ]);
  assert.equal(readCoinLine(null), null);
  assert.deepEqual(readCoinLine({ subject: "A", happened: "🚀 Moo Deng sleeps in a bucket 🚀", keys: ["bucket"] }), { subject: "A", happened: "Moo Deng sleeps in a bucket", keys: ["bucket"] });
});

test("the checks: the post lines' checks over the coin's own texts; a picture lets a name or number through, nothing else", () => {
  const ok = checkCoinLine(L("Moo Deng", "Baby pygmy hippo at a zoo in Thailand", ["pygmy hippo"]), hippo);
  assert.deepEqual(ok, { line: { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"], source: "description" }, why: null });
  assert.deepEqual(checkCoinLine(L("Moo Deng", ""), hippo), { line: null, why: "empty" });
  assert.deepEqual(checkCoinLine(null, hippo), { line: null, why: "missing" });
  const bad = (subject, happened, d = hippo, o) => checkCoinLine(L(subject, happened), d, o).why;
  assert.equal(bad("Moo Deng", "Baby hippo coin is the next big gem on Solana"), "hype");
  assert.equal(bad("Moo Deng", "Baby hippo heads for a 2M market cap", { ...hippo, description: "a hippo coin, 2M strong" }), "price", "a figure the texts have is still no price");
  assert.equal(bad("Moo Deng", "Baby hippo at https://zoo.example"), "link");
  assert.equal(bad("Moo Deng", "Baby hippo was born yesterday at the zoo"), "day");
  assert.equal(bad("Moo Deng", "Baby hippo ".repeat(12)), "long");
  assert.equal(bad("Elon Musk", "Elon Musk posts about a baby hippo"), "ungrounded", "a name the coin's texts do not have");
  assert.equal(bad("Moo Deng", "Baby hippo born 3 times at a zoo"), "number");
  // with its picture sent the name or number may be the picture's; a price or hype word never is
  const bare = { ...hippo, description: null };
  assert.equal(bad("Moo Deng", "Baby hippo Moo Deng and the 67 meme", bare, { picture: true }), null);
  assert.equal(bad("Duck King", "A golden crown on Duck King", bare, { picture: true }), null);
  assert.equal(bad("Duck King", "A golden crown on Duck King", bare), "ungrounded");
  // Dec 4: the line never opens with its subject again (the page prints "Duck King:" before it)
  assert.equal(bad("Duck King", "Duck King in a golden crown", bare, { picture: true }), "repeat");
  assert.equal(bad("Duck King", "A 10x gem with a crown", bare, { picture: true }), "hype");
});

test("the source rule: post, then description, then picture; name when the line adds nothing to the name", () => {
  const d = { ...hippo, post: { handle: "zoo", text: "Our hippo learned to swim in the big pool" } };
  assert.equal(lineSource(L("Moo Deng", "Zoo hippo learned to swim in the big pool"), d), "post");
  assert.equal(lineSource(L("Moo Deng", "Pygmy calf from Thailand"), d), "description");
  assert.equal(lineSource(L("Moo Deng", "Cartoon hippo with a crown"), { ...hippo, description: null }, { picture: true }), "picture");
  assert.equal(lineSource(L("Moo Deng", "Coin named Moo Deng"), hippo), "name");
});

test("the server's own line: never blank; a quote of the coin's own text while the model has not read it; \"No story stated\" or \"Not read yet\" otherwise", () => {
  const f = (o) => coinServerLine({ name: "Bonk Cat", symbol: "BCAT", ...o }, { flag });
  assert.deepEqual(f({}), { subject: "Bonk Cat", happened: NO_STORY, keys: [], by: "server", source: "name" });
  assert.equal(NO_STORY, "No story yet");
  assert.deepEqual([NAME_ONLY, NAME_ONLY_MANY, NAME_ONLY_UNREAD, NAME_ONLY_SOME], [NO_STORY, NO_STORY_MANY, NO_STORY_UNREAD, NO_STORY_MANY], "the old names are the new lines");
  assert.deepEqual(f({ description: "a cat that bonks people on the head" }), { subject: "Bonk Cat", happened: "a cat that bonks people on the head", keys: [], by: "server", source: "description", quote: true });
  assert.deepEqual(f({ post: "the cat bonked a dog on stream https://t.co/x" }), { subject: "Bonk Cat", happened: "the cat bonked a dog on stream", keys: [], by: "server", source: "post", quote: true });
  // a description that may not be quoted: hype, a call to buy, noise, launcher text
  assert.equal(f({ description: "Deployed using https://j7tracker.io" }).happened, NO_STORY, "launcher text is no description");
  for (const description of ["next 100x gem, send it", "buy now before it is too late", "lol"]) assert.equal(f({ description }).happened, "Not read yet: its description", description);
  assert.equal(f({ image: true }).happened, "Not read yet: its picture");
  assert.equal(f({ image: true, description: "lol", post: "Sending 10%" }).happened, "Not read yet: its description, picture and post");
  // read by the model, nothing stated: no quote (the model judged it), and the picture is never described
  assert.equal(f({ read: true, description: "a cat that bonks people", image: true, hadImg: true }).happened, NO_STORY);
  assert.equal(f({ read: true, description: "a cat that bonks people", image: true }).happened, NO_STORY);
  assert.equal(f({ read: true, image: true }).happened, NO_STORY);
  assert.equal(f({ read: true }).happened, NO_STORY);
  // a description that describes the coin's picture is not quoted either
  assert.equal(f({ description: "a cat wearing sunglasses drawn in neon pink and purple" }).happened, "Not read yet: its description");
  // read, but its line failed the checks: the coin's own words may still be quoted
  assert.equal(f({ read: true, dropped: true, description: "a cat that bonks people on the head" }).quote, true);
  // no word is ever refused (owner rule): a crude name is the subject, a `flag` option is ignored
  assert.equal(coinServerLine({ name: "badword", symbol: "OKAY" }, { flag }).subject, "badword");
  assert.equal(coinServerLine({ name: "Shit Retarded", symbol: "SHIT" }).subject, "Shit Retarded");
});

test("a coin's story line: the model's stored line when it wrote one under this version, else the server's", () => {
  const m = { read: true, line: { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo", "nope"], source: "description" }, hadImg: false };
  assert.deepEqual(coinStoryLine(m, { name: "Moo Deng" }), { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"], by: "model", source: "description" }, "keys are checked again on the way out");
  assert.deepEqual(coinStoryLine({ ...m, read: false }, { name: "Moo Deng" }).by, "server", "a line made under an older version is not shown");
  assert.equal(coinStoryLine(null, { name: "X" }).happened, NO_STORY);
  assert.equal(storedLine('{"dropped":true}'), null);
  assert.equal(storedLine("not json"), null);
  assert.equal(nameOnly({ source: "name" }), true);
});

test("the card header: the most-bought coin whose line says more than its name, a model's line first; kept while it holds; never a counted sentence", () => {
  const row = (mint, buyers, storyLine, o = {}) => ({ mint, symbol: mint.toUpperCase(), name: `${mint} coin`, tf: { buyers }, buyers5m: buyers, storyLine, ...o });
  const model = (s, h) => ({ subject: s, happened: h, keys: [], by: "model", source: "description" });
  const quote = (h) => ({ subject: "Q", happened: h, keys: [], by: "server", source: "description", quote: true });
  const nameOnlyL = (n, h = NAME_ONLY) => ({ subject: n, happened: h, keys: [], by: "server", source: "name" });
  const rows = [row("a", 9, nameOnlyL("a coin")), row("b", 5, quote("the hippo sleeps")), row("c", 3, model("Moo Deng", "Baby hippo at a zoo")), row("d", 4, { ...model("Moo Deng", "Hippo learns to swim"), keys: ["swim"] })];
  const h = headerLine(rows);
  assert.deepEqual(h, { mint: "d", line: { subject: "Moo Deng", happened: "Hippo learns to swim", kind: "event", by: "model", quote: false, chips: ["ai", "coin_line"], keys: ["swim"], of: { mint: "d", symbol: "D" } } });
  assert.equal(headerLine(rows, { keep: "c" }).mint, "c", "the coin chosen before stays while it has a model's line");
  assert.equal(headerLine(rows, { keep: "b" }).mint, "d", "a quote does not hold the header against a model's line");
  assert.deepEqual(headerLine(rows.slice(0, 2), { grouped: true }).line, { subject: "Q", happened: "the hippo sleeps", kind: "thin", by: "server", quote: true, chips: ["coin_line", "ai_group"], of: { mint: "b", symbol: "B" } });
  // nothing but names: one row keeps its own line; several their shared name and what they lack
  assert.deepEqual(headerLine([row("a", 1, nameOnlyL("Whited"))]).line, { subject: "Whited", happened: NO_STORY, kind: "thin", by: "server", quote: false, chips: [] });
  const many = (lines) => headerLine(lines.map((l, i) => row(`w${i}`, 1, l, { name: `Whited ${i}`, symbol: `W${i}` })), { familySymbol: "PAR" }).line;
  assert.deepEqual(many([nameOnlyL("x"), nameOnlyL("y")]), { subject: "Whited", happened: noStoryMany(2), kind: "thin", by: "server", quote: false, chips: [] });
  assert.equal(noStoryMany(2), "2 coins, no story yet");
  assert.equal(noStoryMany(1), "Several coins, no story yet", "never a count of one for a group");
  assert.equal(many([nameOnlyL("x"), nameOnlyL("y", "Not read yet: its picture")]).happened, NO_STORY_UNREAD);
  assert.equal(NO_STORY_UNREAD, "Not read yet: what these coins say");
  assert.equal(many([nameOnlyL("x", "Not read yet: its picture"), nameOnlyL("y", "Not read yet: its description")]).happened, NO_STORY_UNREAD);
  assert.equal(headerLine([row("a", 1, nameOnlyL("a")), row("b", 1, nameOnlyL("b"))], { familySymbol: "PAR" }).line.subject, "$PAR", "no shared word: the family's ticker");
  assert.equal(headerLine([row("a", 1, nameOnlyL("a")), row("b", 1, nameOnlyL("b"))], { title: "turkey pardon" }).line.subject, "Turkey pardon");
  assert.deepEqual(headerLine([]), { mint: null, line: null });
  for (const l of [h.line, many([nameOnlyL("x"), nameOnlyL("y")])]) assert.doesNotMatch(l.happened, /are named|launched under/);
  // Dec 4: the one count left is the short "N coins, no story yet" the owner chose
  assert.match(many([nameOnlyL("x"), nameOnlyL("y")]).happened, /^\d+ coins, no story yet$/);
});

// ---------------------------------------------------------------- storage and the tagger
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, o = {}) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, tracked: true }); m.mints.set(mint, { name: o.name ?? `${mint} coin`, symbol: o.symbol ?? mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description: "description" in o ? o.description : "says what it is about", twitter: o.twitter ?? null, website: null }); return mint; };
  return m;
}
function tagger(o = {}) {
  const clock = fakeClock(T0 * 1000), db = o.db ?? new Db(":memory:"), model = o.model ?? fakeModel();
  const t = new NarrTags({ model, db, cfg: { on: true, model: DEFAULT_MODEL, dailyUsd: 1, minBuyers: 10, keyFile: null }, posts: o.posts ?? null, clientFactory: o.client, now: clock.now, perMin: 600, hotFillMs: 0, log: quiet });
  return { t, clock, db, model };
}

test("the engine stores each coin's checked line beside its tag; a line that fails is stored as dropped and the tag stands; stats count them", async () => {
  const store = new MemoryTagStore(), clock = fakeClock(T0 * 1000);
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => (c.symbol === "MOODENG" ? fresh(c.n, "moo deng the hippo", L("Moo Deng", "Baby pygmy hippo at a zoo in Thailand", ["pygmy hippo", "Moo Deng"])) : c.symbol === "HYPE" ? fresh(c.n, "moo deng the hippo", L("Moo Deng", "Baby hippo is the next big gem")) : none(c.n)))));
  const e = new TagEngine({ store, clientFactory: client, now: clock.now, log: quiet });
  const r = await e.tag([hippo, { ...hippo, mint: "hype", symbol: "HYPE" }, { ...hippo, mint: "bare", symbol: "BARE" }]);
  assert.equal(r.ok, true);
  assert.deepEqual(store.tagGet("hippo").line, { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"], source: "description" }, "a key phrase not in the sentence is dropped");
  assert.deepEqual([store.tagGet("hippo").lineV, store.tagGet("hype").narrativeId, store.tagGet("hype").line, store.tagGet("bare").line, store.tagGet("bare").lineV], [COIN_LINE_VERSION, 1, { dropped: true }, null, COIN_LINE_VERSION]);
  assert.deepEqual([e.stats.linesKept, e.stats.linesDropped, e.stats.linesEmpty, e.stats.lastLineDrop], [1, 1, 1, "hype"]);
  assert.deepEqual([...r.lines.keys()], ["hippo", "hype", "bare"]);
});

test("sqlite: line and line_v are added to an older coin_tags, an older row reads without them, a line-only write keeps the tag, counts skip dropped lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-coinline-"));
  try {
    const file = join(dir, "t.sqlite");
    const raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE coin_tags (mint TEXT PRIMARY KEY, narrative_id INTEGER, tagged_at INTEGER NOT NULL, model TEXT, asks INTEGER NOT NULL DEFAULT 1, had_post INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID");
    raw.prepare("INSERT INTO coin_tags (mint, narrative_id, tagged_at, model) VALUES ('old', 3, 1, 'm')").run();
    raw.close();
    const db = new Db(file);
    try {
      assert.deepEqual(db.tagGet("old"), { mint: "old", narrativeId: 3, at: 1, model: "m", asks: 1, hadPost: false, bare: false, hadImg: false }, "an older row: no line fields");
      assert.equal(db.tagLineSet({ mint: "old", line: { subject: "A", happened: "B c d", keys: [], source: "name" }, lineV: 1 }), true);
      assert.deepEqual(db.tagGet("old"), { mint: "old", narrativeId: 3, at: 1, model: "m", asks: 1, hadPost: false, bare: false, hadImg: false, line: { subject: "A", happened: "B c d", keys: [], source: "name" }, lineV: 1 });
      assert.equal(db.tagLineSet({ mint: "nope", line: null, lineV: 1 }), false);
      db.tagSet({ mint: "dropped", narrativeId: null, at: 2, model: "m", line: { dropped: true }, lineV: 1 });
      db.tagSet({ mint: "empty", narrativeId: null, at: 2, model: "m", line: null, lineV: 1 });
      assert.deepEqual([db.tagLineCount(), db.tagCounts(), db.tagGet("empty").line, db.tagGet("dropped").line], [1, { tagged: 1, none: 2 }, null, { dropped: true }]);
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("re-read for the line alone: a listed coin answered before lines waits once, most 5-minute buyers first, in the same queue; its tag is kept; health counts it", async () => {
  const db = new Db(":memory:"), model = fakeModel();
  applyTagRules(db, quiet); // a database on the current tag rules: what is stored stays
  for (const m of ["a", "b", "c", "gone", "fresh"]) model.add(m, { description: `${m} is a hippo at a zoo` });
  const id = db.narrAdd({ title: "hippo story", theme: "animals", key: "hippo story", at: T0 - 500 });
  for (const m of ["a", "b", "c"]) db.tagSet({ mint: m, narrativeId: m === "c" ? null : id, at: T0 - 400, model: DEFAULT_MODEL, asks: 2 });
  db.tagSet({ mint: "gone", narrativeId: null, at: T0 - 10, model: "gave-up", asks: 2 });
  db.tagSet({ mint: "fresh", narrativeId: id, at: T0 - 400, model: DEFAULT_MODEL, line: { subject: "Fresh", happened: "fresh is a hippo at a zoo", keys: [], source: "description" }, lineV: COIN_LINE_VERSION });
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => fresh(c.n, "some other story", L(c.name, `${c.symbol.toLowerCase()} is a hippo at a zoo`)))));
  const { t } = tagger({ db, model, client });
  for (const m of ["a", "b", "c", "gone", "fresh", "never"]) t.tagOf(m); // the stories build reads each row's answer first
  t.reline("a", 2); t.reline("b", 9); t.reline("c", 5); t.reline("gone", 50); t.reline("fresh", 50); t.reline("never", 50);
  t.reline("a", 3); // offered again: its buyers are updated, it waits once
  assert.equal(t.pending(), 3, "only coins with an answer made before lines; not a given-up coin, one with its line, or one never answered");
  assert.equal(t.snapshot().lines.rereadWaiting, 3);
  await t.pump();
  assert.deepEqual(sentCoins(client.calls[0]).map((c) => c.symbol), ["B", "C", "A"], "most buyers of the last 5 minutes first");
  // the tags stand (no narrative made for "some other story"); only the lines were written
  assert.deepEqual(["a", "b", "c"].map((m) => db.tagGet(m).narrativeId), [id, id, null]);
  assert.equal(db.narrByKey("some other story"), null);
  assert.deepEqual(db.tagGet("b").line, { subject: "b coin", happened: "b is a hippo at a zoo", keys: [], source: "description" });
  assert.deepEqual(t.storyLineOf("b"), { read: true, line: { subject: "b coin", happened: "b is a hippo at a zoo", keys: [], source: "description" }, hadImg: false, dropped: false });
  assert.equal(t.tagOf("a").title, "hippo story");
  // once: offered again, nothing waits
  for (const m of ["a", "b", "c"]) t.reline(m, 99);
  assert.equal(t.pending(), 0);
  const h = t.snapshot();
  assert.deepEqual([h.lines.version, h.lines.reread, h.lines.rereadWaiting, h.lines.kept, h.lines.stored, h.tagged, h.none], [COIN_LINE_VERSION, 3, 0, 3, 4, 3, 2]);
  assert.equal(client.calls.length, 1);
  assert.ok(RELINE_MAX >= 100);
  t.stop(); db.close();
});

test("a re-read that keeps failing is given up for its line only: the tag stays and the coin is not read again for it", async () => {
  const db = new Db(":memory:"), model = fakeModel();
  applyTagRules(db, quiet);
  model.add("a");
  db.tagSet({ mint: "a", narrativeId: null, at: T0 - 400, model: DEFAULT_MODEL, asks: 2 });
  const client = fakeClient(() => reply([])); // a usable reply with no answer for the coin
  const { t } = tagger({ db, model, client });
  t.tagOf("a"); t.reline("a", 4);
  for (let i = 0; i < 4 && t.pending(); i++) await t.pump();
  assert.deepEqual([db.tagGet("a").model, db.tagGet("a").asks, db.tagGet("a").line, db.tagGet("a").lineV, t.snapshot().lines.rereadGaveUp], [DEFAULT_MODEL, 2, { dropped: true }, COIN_LINE_VERSION, 1]);
  t.reline("a", 4);
  assert.equal(t.pending(), 0);
  t.stop(); db.close();
});

test("the checks: a coin line never carries a prediction, a promise of gain or a call to act, attributed or not, picture or not", () => {
  const d = { name: "Pepe King", symbol: "PK", description: "Pepe King will make every holder rich. Buy now before it pumps, guaranteed gains", website: null, twitter: null, post: null };
  for (const [happened, picture] of [
    ["Pepe King will make every holder rich", false],
    ["Holders should buy now before it pumps", false],
    ["Buy now before it pumps, guaranteed gains, per its description", false],
    ["A frog that will go up a lot", true],
    ["A frog; buy before it's gone", true],
    ["A frog; before it’s gone", true],
    ["A frog that is going to double", true],
    ["A frog; don't miss it", true],
  ]) assert.equal(checkCoinLine(L("Pepe King", happened), d, { picture }).why, "promise", happened);
  assert.equal(checkCoinLine(L("Rich Frog", "A frog in a crown"), d, { picture: true }).why, "promise", "the subject is checked too");
  assert.equal(checkCoinLine(L("Pepe King", "Frog crowned king of memes as Pepe King"), d, { picture: true }).why, null);
  assert.equal(checkCoinLine(L("Pepe King", "A frog that can run fast and grow a beard, per its description"), { ...d, description: "the frog can run fast and grow a beard" }).why, null, "ordinary words stay");
  // the server's own line refuses to quote the same description: the coin falls back to Name only
  assert.equal(coinServerLine({ name: "Pepe King", symbol: "PK", description: d.description, post: null, image: false, read: true, dropped: true }).happened, NO_STORY);
});

test("a headline, not a report: a line that opens with its source is refused (\"opener\"); a light attribution at the end stays", () => {
  const d = { name: "Fries Cat", symbol: "TATO", description: "a cat inside a McDonald's fries bag labeled tato; one small step for MoonBoy", website: "people.com/viral-pygmy-hippo-moo-deng", twitter: null, post: { handle: "zoo", text: "Elon Musk posted a frog" } };
  for (const happened of [
    "Description says it is a cat inside a fries bag",
    "Picture shows a cat inside a McDonald's fries bag labeled tato",
    "Site points to a People article about a viral pygmy hippo",
    "Linked post says Elon Musk posted a frog",
    "Post says Elon Musk posted a frog",
    "The description says a cat in a fries bag",
    "Its picture: a cat in a fries bag",
    "This coin is a cat in a fries bag",
    "The coin refers to a cat in a fries bag",
    "Token shows a cat in a fries bag",
    "Per its description, a cat in a fries bag",
    "According to its post, Elon Musk posted a frog",
    "“Description says a cat in a fries bag”",
    "X post says a cat in a fries bag",
    "Linked X post says a cat in a fries bag",
    "Their post says a cat in a fries bag",
    "Ticker refers to a cat in a fries bag",
    "Name refers to a cat in a fries bag",
    "Name means a cat in a fries bag",
    "Dev says a cat in a fries bag",
    "The dev's post says a cat in a fries bag",
    "Symbol: a cat in a fries bag",
  ]) {
    assert.equal(lineOpener(happened), true, happened);
    assert.deepEqual(checkCoinLine(L("Fries cat", happened), d, { picture: true }), { line: null, why: "opener" }, happened);
  }
  // the owner's examples of the new style pass, and so does a rare attribution at the end
  for (const [subject, happened] of [
    ["Fries cat", "McDonald's fries bag cat meme called tato"],
    ["Moo Deng", "People article on viral pygmy hippo Moo Deng"],
    ["Frog", "Elon Musk posted a frog, per its post"],
    ["MoonBoy", "One small step for MoonBoy"],
  ]) {
    assert.equal(lineOpener(happened), false, happened);
    assert.equal(checkCoinLine(L(subject, happened), d, { picture: true }).why, null, happened);
  }
  // words that only look like a source stay: a name, a kind of thing, a source word later in the line
  // Dec 4: "A coin about ..." filler is refused like an opener; the coin's story is told, not that it is a coin
  for (const happened of ["A coin about a hippo at a zoo", "Token for the frog meme", "The official coin of the Dog Day parade", "Meme coin inspired by a cat"]) assert.equal(lineOpener(happened), true, happened);
  for (const happened of ["Post Malone fan art", "Page Six story on a hippo", "Token of love from a frog", "Pictures of cats in hats", "Text message meme from a dog", "Launchpad linking Hyperliquid perps to coins", "Name tag on a frog", "Dev team meme from a cat", "Ticker tape parade for a dog", "X marks the spot treasure map"]) assert.equal(lineOpener(happened), false, happened);
  assert.equal(lineOpener(""), false);
  assert.equal(lineOpener(null), false);
  // the instructions ask for the headline and name the openers to avoid; the old "Description says ..." example is gone
  for (const t of [SYSTEM_TEXT, SYSTEM_TEXT_PICTURES]) {
    // Dec 4 headline rules: about 10 words, the hard cap said, no repeat of the subject, no "A coin about" filler
    assert.match(t, /About 10 words; never more than 14 words or 80 characters/);
    assert.match(t, /happened never opens with the subject's name again/);
    assert.match(t, /No filler: never "A coin about"/);
    assert.match(t, /Never open with the source \("Description says", "Picture shows", "Site points to", "Linked post says", "This coin is"\)/);
    assert.match(t, /"Forgotten 4chan meme from 2018 meant to replace Pepe"/);
    assert.doesNotMatch(t, /"A cat peeking out of a McDonald's fries bag"|shown as a Shiba/, "no picture description is an example any more");
    assert.match(t, /its verb says whose word it is/);
    assert.doesNotMatch(t, /An opinion, a claim or a plan is attributed: "Description says/);
  }
});

test("quotes in full-width or styled letters are shown and checked in their plain form", () => {
  assert.equal(plainQuote("Ｂｉｌｌｉｏｎｓ Ｍｕｓｔ Ｍｉｄｃｕｒｖｅ"), "Billions Must Midcurve");
  assert.equal(plainQuote("𝐁𝐢𝐥𝐥𝐢𝐨𝐧𝐬  must\n\u00a0 𝘮𝘪𝘥𝘤𝘶𝘳𝘷𝘦"), "Billions must midcurve");
  assert.equal(plainQuote(null), "");
  assert.equal(quoteText("Ｂｉｌｌｉｏｎｓ Ｍｕｓｔ Ｍｉｄｃｕｒｖｅ", [], { flag }), "Billions Must Midcurve");
  // the checks read the plain form: a call to buy in full-width letters is refused like the plain one
  assert.equal(quoteText("ｂｕｙ ｎｏｗ ｂｅｆｏｒｅ ｉｔ ｉｓ ｔｏｏ ｌａｔｅ", [], { flag }), null);
  assert.equal(quoteText("ａ ｃａｔ ｔｈａｔ ｉｓ ａ ｓｈｉｔ ｗｏｒｄ", [], { flag }), "a cat that is a shit word", "no word check: a crude word is quoted in its plain form");
  // the server's coin line quotes the plain form
  const l = coinServerLine({ name: "Billions", symbol: "BMM", description: "Ｂｉｌｌｉｏｎｓ Ｍｕｓｔ Ｍｉｄｃｕｒｖｅ" }, { flag });
  assert.deepEqual([l.happened, l.quote, l.source], ["Billions Must Midcurve", true, "description"]);
});

test("version 2: a coin whose line was written under version 1 (\"Description says ...\") is not shown and is read once more for its line", async () => {
  const db = new Db(":memory:"), model = fakeModel();
  applyTagRules(db, quiet);
  model.add("old", { name: "Fries Cat", symbol: "TATO", description: "a cat inside a McDonald's fries bag" });
  db.tagSet({ mint: "old", narrativeId: null, at: T0 - 400, model: DEFAULT_MODEL, asks: 1, line: { subject: "Fries Cat", happened: "Description says it is a cat inside a McDonald's fries bag", keys: [], source: "description" }, lineV: 1 });
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => none(c.n, L("Fries cat", "A cat inside a McDonald's fries bag", ["fries bag"])))));
  const { t } = tagger({ db, model, client });
  t.tagOf("old");
  assert.equal(t.storyLineOf("old").read, false, "a version 1 line is not shown as read");
  t.reline("old", 3);
  assert.equal(t.pending(), 1);
  await t.pump();
  assert.deepEqual([db.tagGet("old").lineV, db.tagGet("old").line.happened], [COIN_LINE_VERSION, "A cat inside a McDonald's fries bag"]);
  assert.equal(t.storyLineOf("old").read, true);
  t.reline("old", 3);
  assert.equal(t.pending(), 0, "once");
  t.stop(); db.close();
});

test("version 3: a line that describes the coin's picture is refused (\"visual\"); the narrative stays, a brand or meme name included", () => {
  const refuse = [
    "A cat wearing sunglasses drawn in neon pink and purple",
    "Pixel pepe-style green face with white hair on a gold coin",
    "A low-poly guy with a lightbulb over his head",
    "An astronaut cartoon character taking one small step for indie art",
    "A cat peeking out of a McDonald's fries bag",
    "A dog with a job, shown as a Shiba on a phone",
    "Frog depicted holding a sign",
    "Smiling dog on a blue background",
    "Pixelated hippo in 3D render",
    "Illustration of a frog",
    "Picture of a hippo in a hat",
    "Anime-style girl with a sword",
    "A frog in red and blue tones",
    "Blue-coloured frog mascot",
  ];
  const keep = [
    "Rockstar Games logo meme for GTA 6",
    "Viral smirking baboon meme",
    "People article on viral pygmy hippo Moo Deng",
    "Forgotten 4chan meme from 2018 meant to replace Pepe",
    "Launchpad linking Hyperliquid perps to coins",
    "Pepe the green frog",
    "Google Pixel 10 launch",
    "Stolen painting from the Louvre",
    "SNL sketch about a pygmy hippo",
    "Wojak meme of a man who regrets selling",
    "Netflix show about a zoo hippo",
  ];
  for (const t of refuse) assert.equal(lineVisual(t), true, t);
  for (const t of keep) assert.equal(lineVisual(t), false, t);
  assert.equal(lineVisual({ subject: "Neon cat", happened: "Cat meme" }), true, "the subject is read too");
  assert.equal(lineVisual(null), false);
  // the check: grounded or not, picture or not, "visual" comes before the grounding checks
  const d = { name: "Bright Idea", symbol: "IDEA", description: "a low-poly guy with a lightbulb over his head", website: null, twitter: null, post: null };
  assert.deepEqual(checkCoinLine(L("Bright idea", "A low-poly guy with a lightbulb over his head"), d), { line: null, why: "visual" });
  assert.deepEqual(checkCoinLine(L("Cool cat", "A cat wearing sunglasses drawn in neon pink and purple"), { ...d, description: null }, { picture: true }), { line: null, why: "visual" });
  const gta = { name: "GTA 6", symbol: "GTA6", description: null, website: null, twitter: null, post: null };
  assert.equal(checkCoinLine(L("GTA 6", "Rockstar Games logo meme for GTA 6"), gta, { picture: true }).why, null, "a brand recognised in the picture may be named");
  assert.equal(checkCoinLine(L("GTA 6", "Rockstar Games logo meme for GTA 6"), gta).why, "ungrounded", "without the picture, a name the texts do not have is not");
});

test("version 3: a stored picture description is never shown; the coin's own words are quoted instead, else \"No story stated\"; a header never picks one", () => {
  const visual = { subject: "Cool cat", happened: "A cat wearing sunglasses drawn in neon pink", keys: [], source: "picture" };
  assert.equal(storedLine(visual), null);
  assert.equal(storedLine(JSON.stringify(visual)), null);
  const m = { read: true, line: visual, hadImg: true, dropped: false };
  assert.deepEqual(coinStoryLine(m, { name: "Cool Cat", symbol: "CC", description: "the cat that judged the 2024 cat show", image: true }), { subject: "Cool Cat", happened: "the cat that judged the 2024 cat show", keys: [], by: "server", source: "description", quote: true });
  assert.equal(coinStoryLine(m, { name: "Cool Cat", symbol: "CC", image: true }).happened, NO_STORY);
  // headers: a visual quote is never chosen; one row of it says "No story stated"
  const row = (mint, buyers, storyLine) => ({ mint, symbol: mint.toUpperCase(), name: `${mint} coin`, tf: { buyers }, buyers5m: buyers, storyLine });
  const q = (h) => ({ subject: "Q", happened: h, keys: [], by: "server", source: "description", quote: true });
  const h = headerLine([row("a", 9, q("a frog wearing a crown on a purple background")), row("b", 1, q("the frog that won the 2024 pond race"))]);
  assert.deepEqual([h.mint, h.line.happened], ["b", "the frog that won the 2024 pond race"]);
  assert.deepEqual(headerLine([row("a", 9, q("a frog wearing a crown"))]).line.happened, NO_STORY);
});

test("version 3, review: one news word is no picture; a coin's own name is not read as one; common picture descriptions are refused", () => {
  // a single pose, picture or colour word is common in real headlines: these stay
  const news = [
    "Trump wearing a garbage vest after Biden remark",
    "Viral photo of Trump raising fist after rally shooting",
    "Gold and silver hit record highs",
    "White House posts Black Friday deal",
    "White House changes tone on tariffs",
    "Sitting senator posts about pygmy hippo",
    "Standing ovation for Jensen Huang at GTC",
    "Holding company buys Bitcoin",
    "Elon posts picture of his dog",
    "Netflix shows about hippos",
    "Gangnam-style dance meme from 2012",
    "Pixels game on Ronin network",
    "Neon Genesis Evangelion anime character",
    "Smiling Friends Adult Swim show character",
    "Cartoon Network show Regular Show",
    "Serverless Postgres company bought by Databricks",
  ];
  for (const t of news) assert.equal(lineVisual(t), false, t);
  // pictures described as a creature or person with features, accessories or a setting: refused
  const pics = [
    "A frog with big eyes and a tiny hat",
    "Smug dog in a red cap on a beach",
    "Cute hamster in a tiny spacesuit",
    "A man with a beard and glasses in a suit",
    "Anime girl with long hair and cat ears",
    "Cat face with laser eyes",
  ];
  for (const t of pics) assert.equal(lineVisual(t), true, t);
  // the coin's own name in the subject is not a picture word; the rest of the line still is
  assert.equal(lineVisual({ subject: "Pink Panther Black", happened: "Tribute to the 1963 Blake Edwards film about a jewel thief" }, { own: "Pink Panther Black PPB" }), false);
  assert.equal(lineVisual({ subject: "Smiling Neon Cat", happened: "Cat meme from 2014" }, { own: "Smiling Neon Cat SNC" }), false);
  assert.equal(lineVisual({ subject: "Smiling Neon Cat", happened: "Cat meme from 2014" }), true, "without the name: read as written");
  assert.equal(lineVisual({ subject: "Neon", happened: "A cat wearing sunglasses drawn in neon pink" }, { own: "Neon NEON" }), true);
  // so such a coin keeps its description quote and its model line as its header
  const pink = { name: "Pink Panther Black", symbol: "PPB", description: "Tribute to the 1963 Blake Edwards film about a jewel thief" };
  const sl = coinStoryLine(null, pink);
  assert.equal(sl.happened, "Tribute to the 1963 Blake Edwards film about a jewel thief");
  const one = headerLine([{ mint: "p", name: pink.name, symbol: pink.symbol, tf: { buyers: 3 }, buyers5m: 1, storyLine: sl }]);
  assert.deepEqual([one.mint, one.line.subject, one.line.happened], ["p", "Pink Panther Black", pink.description]);
  const neon = { name: "Neon", symbol: "NEON", description: "Neon the serverless Postgres company was bought by Databricks", website: null, twitter: null, post: null };
  const c = checkCoinLine(L("Neon", "Serverless Postgres company bought by Databricks"), neon);
  assert.equal(c.why, null);
  const m = { read: true, line: c.line, hadImg: false, dropped: false };
  const story = coinStoryLine(m, { name: "Neon", symbol: "NEON", description: neon.description });
  assert.deepEqual([story.by, story.happened], ["model", "Serverless Postgres company bought by Databricks"]);
  assert.equal(headerLine([{ mint: "n", name: "Neon", symbol: "NEON", tf: { buyers: 1 }, buyers5m: 0, storyLine: story }]).line.happened, "Serverless Postgres company bought by Databricks");
});

test("version 3: a coin whose line was written under version 2 (a picture description) is read once more; the narrative replaces it", async () => {
  const db = new Db(":memory:"), model = fakeModel();
  applyTagRules(db, quiet);
  model.add("cat", { name: "Cool Cat", symbol: "COOL", description: "the cat from the 2016 deal with it meme" });
  db.tagSet({ mint: "cat", narrativeId: null, at: T0 - 400, model: DEFAULT_MODEL, asks: 1, line: { subject: "Cool cat", happened: "A cat wearing sunglasses drawn in neon pink and purple", keys: [], source: "picture" }, lineV: 2 });
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => none(c.n, L("Cool cat", "Cat from the 2016 deal with it meme", ["deal with it"])))));
  const { t } = tagger({ db, model, client });
  t.tagOf("cat");
  assert.equal(t.storyLineOf("cat").read, false);
  t.reline("cat", 3);
  await t.pump();
  assert.deepEqual([db.tagGet("cat").lineV, db.tagGet("cat").line.happened], [COIN_LINE_VERSION, "Cat from the 2016 deal with it meme"]);
  t.stop(); db.close();
});

test("version 4 (Dec 4 headlines): a version 3 line keeps showing until the coin is re-lined; the re-read replaces it with the new style", async () => {
  const db = new Db(":memory:"), model = fakeModel();
  applyTagRules(db, quiet);
  model.add("hip", { name: "Moo Deng", symbol: "MOO", description: "moo deng the baby pygmy hippo at a zoo in thailand" });
  const OLD = { subject: "Moo Deng", happened: "Moo Deng is a baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"], source: "description" };
  db.tagSet({ mint: "hip", narrativeId: null, at: T0 - 400, model: DEFAULT_MODEL, asks: 1, line: OLD, lineV: 3 });
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => none(c.n, L("Moo Deng", "Baby pygmy hippo at a zoo in Thailand", ["pygmy hippo"])))));
  const { t } = tagger({ db, model, client });
  t.tagOf("hip");
  assert.deepEqual([t.storyLineOf("hip").read, t.storyLineOf("hip").line.happened], [true, OLD.happened], "shown meanwhile: no page coin goes blank");
  t.reline("hip", 3);
  assert.equal(t.pending(), 1, "re-read once for its line");
  await t.pump();
  assert.deepEqual([db.tagGet("hip").lineV, db.tagGet("hip").line.happened], [4, "Baby pygmy hippo at a zoo in Thailand"]);
  t.reline("hip", 3);
  assert.equal(t.pending(), 0, "re-lined: not asked again");
  t.stop(); db.close();
});

test("version 4 re-read: a shown version 3 line stays when the re-read states none, its line fails the newer checks, or it gives up; stamped version 4, not asked again, counted", async () => {
  const OLD = { subject: "Moo Deng", happened: "Moo Deng is a baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"], source: "description" };
  const scene = (answer, rows) => {
    const db = new Db(":memory:"), model = fakeModel();
    applyTagRules(db, quiet);
    for (const [mint, line, lineV] of rows) {
      model.add(mint, { name: "Moo Deng", symbol: mint.toUpperCase(), description: "moo deng the baby pygmy hippo at a zoo in thailand" });
      db.tagSet({ mint, narrativeId: null, at: T0 - 400, model: DEFAULT_MODEL, asks: 1, line, lineV });
    }
    const client = fakeClient(answer);
    return { db, ...tagger({ db, model, client }) };
  };
  // "empty": nothing stated; "repeat": the subject again (refused by v4 only); "opener": filler; "old2": a version 2
  // line (not shown) and "drop3": a dropped version 3 line are not kept: the re-read's answer is stored as before
  const answers = { EMPTY: L("", ""), REPEAT: L("Moo Deng", "Moo Deng is a baby pygmy hippo at a zoo in Thailand"), FILLER: L("Moo Deng", "Token that is about a baby pygmy hippo at a zoo"), OLD2: L("", ""), DROP3: L("", "") };
  const s = scene((req) => reply(sentCoins(req).map((c) => none(c.n, answers[c.symbol]))), [["empty", OLD, 3], ["repeat", OLD, 3], ["filler", OLD, 3], ["old2", OLD, 2], ["drop3", { dropped: true }, 3]]);
  for (const m of ["empty", "repeat", "filler", "old2", "drop3"]) { s.t.tagOf(m); s.t.reline(m, 3); }
  assert.equal(s.t.pending(), 5);
  await s.t.pump();
  for (const m of ["empty", "repeat", "filler"]) {
    assert.deepEqual([db0(s, m).lineV, db0(s, m).line], [COIN_LINE_VERSION, OLD], `${m}: the shown line stays, stamped with the current version`);
    assert.deepEqual([s.t.storyLineOf(m).read, s.t.storyLineOf(m).line.happened, s.t.storyLineOf(m).dropped], [true, OLD.happened, false]);
  }
  assert.deepEqual([db0(s, "old2").line, db0(s, "old2").lineV, db0(s, "drop3").line, db0(s, "drop3").lineV], [null, COIN_LINE_VERSION, null, COIN_LINE_VERSION]);
  for (const m of ["empty", "repeat", "filler", "old2", "drop3"]) s.t.reline(m, 3);
  assert.equal(s.t.pending(), 0, "not asked again");
  assert.equal(s.t.snapshot().lines.rereadKept, 3);
  s.t.stop(); s.db.close();
  // a re-read that gives up keeps the shown line too
  const g = scene(() => reply([]), [["gone", OLD, 3]]);
  g.t.tagOf("gone"); g.t.reline("gone", 4);
  for (let i = 0; i < 4 && g.t.pending(); i++) await g.t.pump();
  assert.deepEqual([db0(g, "gone").line, db0(g, "gone").lineV, g.t.snapshot().lines.rereadGaveUp, g.t.snapshot().lines.rereadKept], [OLD, COIN_LINE_VERSION, 1, 1]);
  assert.equal(g.t.storyLineOf("gone").line.happened, OLD.happened);
  g.t.reline("gone", 4);
  assert.equal(g.t.pending(), 0);
  g.t.stop(); g.db.close();
});
const db0 = (s, m) => s.db.tagGet(m);

test("a joke ticker: a coin read with no story of its own gets the fact that its name spells out a known ticker, source name; a quote or a model line still wins", async () => {
  const { parodyLine, coinServerLine: line, coinStoryLine: story, headerLine: header, NO_STORY: none } = await import("../lib/coin-lines.mjs");
  assert.deepEqual([parodyLine("usd1"), parodyLine("$BTC"), parodyLine("XMAS "), parodyLine(""), parodyLine("TOOLONG1"), parodyLine("U"), parodyLine(null)], ["Ticker USD1 re-expanded as a joke name", "Ticker BTC re-expanded as a joke name", "Ticker XMAS re-expanded as a joke name", null, null, null, null]);
  const usd1 = { name: "Useless Shitty Dollar 1", symbol: "USD1", description: null, post: null, image: true, read: true };
  assert.deepEqual(line({ ...usd1, parody: { ticker: "USD1" } }), { subject: "Useless Shitty Dollar 1", happened: "Ticker USD1 re-expanded as a joke name", keys: [], by: "server", source: "name" }, "a crude word never hides the name: it is the subject");
  assert.equal(line(usd1).happened, none, "no parody: no story stated, as before");
  assert.equal(line({ ...usd1, parody: { ticker: "" } }).happened, none);
  // a quotable description of its own is still quoted while the model's line is missing or dropped
  const quoted = line({ ...usd1, read: true, dropped: true, description: "The useless dollar that nobody asked for at all", parody: { ticker: "USD1" } });
  assert.deepEqual([quoted.source, quoted.quote], ["description", true]);
  // a model line wins over it
  const m = { read: true, line: { subject: "USD1", happened: "Joke on the World Liberty stablecoin", keys: [], source: "name" }, hadImg: false, dropped: false };
  assert.equal(story(m, { ...usd1, parody: { ticker: "USD1" } }).by, "model");
  // as a name-only line it never heads a card while another coin has a line
  const rows = [
    { mint: "u", name: "Useless Shitty Dollar 1", symbol: "USD1", tf: { buyers: 90 }, buyers5m: 9, storyLine: line({ ...usd1, parody: { ticker: "USD1" } }) },
    { mint: "w", name: "We Literally Fuck Investors", symbol: "WLFI", tf: { buyers: 10 }, buyers5m: 1, storyLine: { subject: "World Liberty Financial", happened: "Insiders sold while holders were locked", keys: [], by: "model", source: "description" } },
  ];
  assert.equal(header(rows).mint, "w");
});

// COIN_LINE_FALLBACK (docs/HEADER-FALLBACK-SPEC.md): a coin the model read but wrote no line for. On: its description
// quoted, else its post quoted (the same quote rules), else the parody fact, else "Filed under: <narrative title>",
// else "No story yet". Off: as before.
test("fallback on: a read coin with no line is quoted (description, then post), else parody, else filed under its narrative's title, else No story yet", async () => {
  const { coinServerLine: line, coinStoryLine: story, headerLine: header, filedLine, FILED_UNDER } = await import("../lib/coin-lines.mjs");
  const on = (o) => line({ name: "Bonk Cat", symbol: "BCAT", read: true, image: true, ...o }, { flag, fallback: true });
  // 1. a description that passes the quote rules: quoted, as for an unread coin
  assert.deepEqual(on({ description: "a cat that bonks people on the head", filedTitle: "warren buffett tribute" }), { subject: "Bonk Cat", happened: "a cat that bonks people on the head", keys: [], by: "server", source: "description", quote: true });
  // 2. a boilerplate description and a post that passes: the post quoted
  assert.deepEqual(on({ description: "Deployed using https://j7tracker.io", post: "the cat bonked a dog on stream https://t.co/x", filedTitle: "warren buffett tribute" }), { subject: "Bonk Cat", happened: "the cat bonked a dog on stream", keys: [], by: "server", source: "post", quote: true });
  // the quote rules are not loosened: a promise of gain, one word, launcher text are still refused
  for (const description of ["next 100x gem, send it", "buy now before it is too late", "lol", "Deployed using https://j7tracker.io"]) assert.equal(on({ description }).happened, NO_STORY, description);
  // 3. nothing quotable, filed under a narrative: "Filed under: <title>", source name, filed; the header of a coin alone
  // carries "ai_group" (a model's grouping) and no quote marks
  const filed = on({ description: "lol", filedTitle: "warren buffett tribute" });
  assert.deepEqual(filed, { subject: "Bonk Cat", happened: "Filed under: warren buffett tribute", keys: [], by: "server", source: "name", filed: true });
  assert.equal(FILED_UNDER, "Filed under");
  assert.deepEqual(header([{ mint: "b", name: "Bonk Cat", symbol: "BCAT", tf: { buyers: 3 }, buyers5m: 3, storyLine: filed }]), { mint: null, line: { subject: "Bonk Cat", happened: "Filed under: warren buffett tribute", kind: "thin", by: "server", quote: false, chips: ["ai_group"] } });
  assert.deepEqual(header([{ mint: "b", name: "Bonk Cat", symbol: "BCAT", tf: { buyers: 3 }, buyers5m: 3, storyLine: filed }], { grouped: true }).line.chips, ["ai_group"], "never twice");
  // through coinStoryLine: a read coin with no stored line, and one whose stored line was dropped
  assert.equal(story({ read: true, line: null, hadImg: false, dropped: false }, { name: "Bonk Cat", symbol: "BCAT", filedTitle: "warren buffett tribute" }, { flag, fallback: true }).happened, "Filed under: warren buffett tribute");
  assert.equal(story({ read: true, line: null, hadImg: false, dropped: true }, { name: "Bonk Cat", symbol: "BCAT", filedTitle: "warren buffett tribute" }, { flag, fallback: true }).filed, true);
  // a coin the model has not read keeps "Not read yet": the filed line is for a read coin only
  assert.equal(line({ name: "Bonk Cat", symbol: "BCAT", image: true, filedTitle: "warren buffett tribute" }, { flag, fallback: true }).happened, "Not read yet: its picture");
  // 4. a title that only repeats the coin's name or ticker: "No story yet"
  assert.equal(line({ name: "Fiona the Hippo", symbol: "FIONA", read: true, filedTitle: "fiona the hippo" }, { flag, fallback: true }).happened, NO_STORY);
  assert.equal(line({ name: "Fiona Hippo", symbol: "FIONA", read: true, filedTitle: "the fiona" }, { flag, fallback: true }).happened, NO_STORY, "a stop word adds nothing");
  assert.equal(filedLine("fiona the hippo tribute", { name: "Fiona the Hippo", symbol: "FIONA" }, flag), "Filed under: fiona the hippo tribute");
  // 5. a crude title is filed like any other (no word check); an empty one: "No story yet"
  assert.equal(on({ filedTitle: "shit coin tribute" }).happened, "Filed under: shit coin tribute");
  for (const filedTitle of [undefined, null, "", "  ", "!!"]) assert.equal(on({ filedTitle }).happened, NO_STORY, String(filedTitle));
  // 6. the parody fact beats the filed line
  assert.deepEqual([on({ parody: { ticker: "USD1" }, filedTitle: "warren buffett tribute" }).happened, on({ parody: { ticker: "USD1" }, filedTitle: "warren buffett tribute" }).filed], ["Ticker USD1 re-expanded as a joke name", undefined]);
  // a long title is cut so the line stays within the caps
  assert.ok([...on({ filedTitle: "a very long narrative title ".repeat(6) }).happened].length <= HAPPENED_MAX);
});

test("fallback: a card of several coins with only filed lines keeps the header it has today; a filed line never heads a card", async () => {
  const { coinServerLine: line, headerLine: header } = await import("../lib/coin-lines.mjs");
  const row = (mint, buyers, storyLine, o = {}) => ({ mint, symbol: mint.toUpperCase(), name: `Whited ${mint}`, tf: { buyers }, buyers5m: buyers, storyLine, ...o });
  const facts = (o) => ({ name: o.name, symbol: o.symbol, read: true, filedTitle: "warren buffett tribute" });
  // 7. the same rows with the switch off and on: the same shared-name header
  for (const extra of [[], [row("u", 1, line({ name: "Whited u", symbol: "U", image: true }, { flag }))]]) {
    const mk = (fallback) => [row("a", 9, line(facts({ name: "Whited a", symbol: "A" }), { flag, fallback })), row("b", 5, line(facts({ name: "Whited b", symbol: "B" }), { flag, fallback })), ...extra];
    const off = header(mk(false), { familySymbol: "PAR", grouped: true }), on = header(mk(true), { familySymbol: "PAR", grouped: true });
    assert.equal(mk(true)[0].storyLine.happened, "Filed under: warren buffett tribute");
    assert.deepEqual(on, off, `rows: ${2 + extra.length}`);
    assert.equal(on.mint, null);
  }
  assert.deepEqual(header([row("a", 9, line(facts({ name: "Whited a", symbol: "A" }), { flag, fallback: true })), row("b", 5, line(facts({ name: "Whited b", symbol: "B" }), { flag, fallback: true }))], { grouped: true }).line, { subject: "Whited", happened: noStoryMany(2), kind: "thin", by: "server", quote: false, chips: ["ai_group"] });
  // a quote of a read coin (on) heads a card like any quote; its filed neighbour never does
  const q = line({ name: "Whited q", symbol: "Q", read: true, description: "a cat that bonks people on the head" }, { flag, fallback: true });
  assert.equal(header([row("a", 9, line(facts({ name: "Whited a", symbol: "A" }), { flag, fallback: true })), row("q", 1, q)]).mint, "q");
});

test("fallback off: every server line is what it was (deep-equal over the existing cases), the facts' filedTitle is ignored", () => {
  const cases = [{}, { description: "a cat that bonks people on the head" }, { post: "the cat bonked a dog on stream https://t.co/x" }, { description: "Deployed using https://j7tracker.io" }, { image: true }, { read: true, description: "a cat that bonks people", image: true, hadImg: true }, { read: true }, { read: true, dropped: true, description: "a cat that bonks people on the head" }, { read: true, parody: { ticker: "USD1" } }];
  for (const c of cases) {
    const before = coinServerLine({ name: "Bonk Cat", symbol: "BCAT", ...c }, { flag });
    assert.deepEqual(coinServerLine({ name: "Bonk Cat", symbol: "BCAT", ...c, filedTitle: "warren buffett tribute" }, { flag }), before, JSON.stringify(c));
    assert.deepEqual(coinServerLine({ name: "Bonk Cat", symbol: "BCAT", ...c, filedTitle: "warren buffett tribute" }, { flag, fallback: false }), before, JSON.stringify(c));
    assert.equal(before.filed, undefined);
  }
  assert.deepEqual(coinStoryLine({ read: true, line: null, hadImg: false, dropped: false }, { name: "Bonk Cat", symbol: "BCAT", description: "a cat that bonks people on the head", filedTitle: "warren buffett tribute" }), { subject: "Bonk Cat", happened: NO_STORY, keys: [], by: "server", source: "name" });
});

test("the linked post of a new coin: its first read waits for a post about to be read, 8 s at most; one read without it and left with no telling line is read once more for the line", async () => {
  const db = new Db(":memory:"), model = fakeModel(), stored = new Map(), near = new Set(), heard = [];
  applyTagRules(db, quiet);
  const pid = (n) => `170000000000000000${n}`, link = (n) => ({ twitter: `https://x.com/who/status/${pid(n)}` });
  const say = (n) => { near.delete(pid(n)); stored.set(pid(n), { id: pid(n), state: "ok", handle: "who", text: "a hippo at a zoo bit its keeper", flagged: false }); };
  const posts = { peek: (id) => stored.get(id) ?? null, state: (id) => (stored.has(id) ? "ok" : near.has(id) ? "wait" : "idle") };
  const client = fakeClient((req) => reply(sentCoins(req).map((c) => fresh(c.n, "hippo story", L(c.name, "a hippo at a zoo")))));
  const { t, clock } = tagger({ db, model, client, posts });
  t.onLine = (m) => heard.push(m);
  const add = (m, n, age = 60) => { model.add(m, { description: null, ...link(n) }); model.coins.get(m).createdAt = Math.floor(clock.t / 1000) - age; };
  const asked = () => client.calls.flatMap((c) => sentCoins(c).map((x) => x.symbol));
  add("a", 1); add("old", 2, 7200); add("idle", 3); near.add(pid(1)); near.add(pid(2));
  for (const m of ["a", "old", "idle"]) t.offer(m, 9, { hot: true });
  await t.pump();
  assert.deepEqual(asked().sort(), ["IDLE", "OLD"], "an hour-old coin, and one whose post nobody is reading, do not wait");
  clock.t += 1000; say(1); t.postCame("a"); await t.pump();
  assert.ok(asked().includes("A")); assert.equal(db.tagGet("a").hadPost, true); assert.ok(heard.includes("a"));
  clock.t += 1000; add("slow", 4); near.add(pid(4)); t.offer("slow", 9, { hot: true });
  await t.pump(); assert.ok(!asked().includes("SLOW"));
  clock.t += 8_000; await t.pump(); assert.ok(asked().includes("SLOW"), "no longer than that");
  // its post stored while it is in a request: told once the answer is stored
  clock.t += 1000; add("mid", 6); let seen = 0; const was = posts.peek;
  posts.peek = (p) => { if (p === pid(6) && !stored.has(p)) { seen++; queueMicrotask(() => { if (!stored.has(p)) { say(6); t.postCame("mid"); } }); } return was(p); };
  t.offer("mid", 9, { hot: true }); await t.pump(); posts.peek = was;
  assert.deepEqual([seen > 0, db.tagGet("mid").hadPost, t.latePosts.size], [true, false, 0]);
  // the same for a read that tells nobody (a second or careful read): at the next pump
  t.flight.add("mid"); t.postCame("mid"); assert.equal(t.latePosts.size, 1); await t.pump(); assert.equal(t.latePosts.size, 1, "still in a request");
  t.flight.delete("mid"); await t.pump(); assert.equal(t.latePosts.size, 0);
  // tagged with no line: the line alone is read again, once; a coin with a line of its own is left alone
  const id = db.narrByKey("hippo story").id;
  for (const [m, line] of [["bare", null], ["fine", { subject: "Fine", happened: "fine is a hippo at a zoo", keys: [], source: "description" }]]) { add(m, 5); db.tagSet({ mint: m, narrativeId: id, at: T0 - 5, model: DEFAULT_MODEL, line, lineV: COIN_LINE_VERSION }); t.tagOf(m); }
  t.postCame("bare"); assert.equal(t.pending(), 0, "its post says nothing yet");
  say(5); t.postCame("bare"); t.postCame("fine"); assert.equal(t.pending(), 1);
  heard.length = 0; clock.t += 1000; await t.pump();
  assert.deepEqual([heard, db.tagGet("bare").line?.happened, db.tagGet("bare").lineV, db.tagGet("bare").narrativeId], [["bare"], "a hippo at a zoo", COIN_LINE_VERSION, id]);
  t.stop(); db.close();
});
