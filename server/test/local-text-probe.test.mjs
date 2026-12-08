// scripts/local-text-probe.mjs: the owner's probe of the local model on the post lines and the story headers. That the
// requests are the production ones (the same system text, data, schema and batches of 6, turned into an Ollama chat by
// lib/local-model.mjs), that the production checks and the re-ask apply, that a header's input is rebuilt from the
// stored basis, that the blinding is seeded and complete, and that the database is only read and nothing else is asked
// (a fake Ollama fetch; X and every other address throw).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProbe, parseArgs, spreadSample, rng, spreadOf, requestCards, exampleLeaks, NO_OUTPUT } from "../scripts/local-text-probe.mjs";
import { Db } from "../lib/db.mjs";
import { BATCH, LOCAL_LINE_EXAMPLES, SYSTEM_TEXT as LINES_SYSTEM, LOCAL_SYSTEM_TEXT as LINES_LOCAL, REPLY_SCHEMA as LINES_SCHEMA } from "../lib/post-lines.mjs";
import { LOCAL_HEADER_EXAMPLES, SYSTEM_TEXT as HEAD_SYSTEM, SYSTEM_TEXT_UPDATES as HEAD_SYSTEM_UPDATES, LOCAL_SYSTEM_TEXT as HEAD_LOCAL, LOCAL_SYSTEM_TEXT_UPDATES as HEAD_LOCAL_UPDATES, REPLY_SCHEMA as HEAD_SCHEMA, buildRequest as headRequest, headerHash, OUT_TOKENS } from "../lib/story-headers.mjs";
import { toOllama } from "../lib/local-model.mjs";

const NOW = 1_770_000_000;
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const idAt = (agoS, n = 0) => String(((BigInt((NOW - agoS) * 1000) - 1288834974657n) << 22n) + BigInt(n));
const POSTS = [1, 2, 3, 4, 5, 6, 7].map((n) => idAt(3600 + n, n));
const [THIN, REJ, Q, HP, SRV] = [11, 12, 13, 14, 15].map((n) => idAt(3600 + n, n));
const LONG = "a wizard cat walks across a wide stage in a small town tonight";

/**
 * A database as the server leaves one: seven model lines (one post whose link the server read to a quoted post, one
 * never read), a thin and a refused line, and four stories. With `serverPost`, an eighth model line for a post the
 * server answers itself today (a few words; the quoted post its stored line was written with is not in x_posts).
 */
function fixture(dir, { serverPost = false, thinStory = false, leak = false } = {}) {
  const file = join(dir, "spore.sqlite"), db = new Db(file), raw = db.db;
  const mint = raw.prepare("INSERT INTO mints (mint, name, symbol, uri) VALUES (?, ?, ?, ?)");
  const meta = raw.prepare("INSERT INTO meta (uri, description, twitter, website, image, ok) VALUES (?, ?, ?, NULL, ?, 1)");
  const coin = (m, name, symbol, postId, description = null) => { mint.run(m, name, symbol, `uri:${m}`); meta.run(`uri:${m}`, description, postId ? `https://x.com/someone/status/${postId}` : null, null); };
  const post = (id, handle, text) => db.xpostSet({ id, state: "ok", handle, text, flagged: false, fetchedAt: NOW, askedAt: NOW, recheckAt: NOW + 1 });
  const line = (id, subject, happened, kind, coinMint, state = "ok", at = NOW - 100) => db.lineSet({ postId: id, subject, happened, kind, state, asks: 1, model: "claude-sonnet-5-5", at, coin: coinMint });
  POSTS.forEach((id, i) => {
    coin(`M${i}`, "Wizard Cat", "WIZ", id, "the wizard cat coin");
    post(id, "someone", i === 1 ? `bad: ${LONG}` : i === 2 ? "look https://t.co/Ab12" : i === 3 ? `read this: ${LONG} https://t.co/Zz99` : `one ${i}: ${LONG}`);
    line(id, "Wizard Cat", "A wizard cat walks across a stage", i === 4 ? "claim" : "event", `M${i}`, "ok", NOW - 100 - i);
  });
  // post 2's link: read by the server, to a post it holds; post 3's: never read
  raw.prepare("INSERT INTO post_links (post_id, to_kind, to_post_id, host, tries, next_try_at, at) VALUES (?, 'post', ?, 'x.com', 1, 0, ?)").run(POSTS[2], Q, NOW);
  post(Q, "dv3333333", "New lore: a perp whale outdid Rasmr in the trenches");
  coin("MT", "Thin", "THN", THIN); post(THIN, "someone", `thin: ${LONG}`); line(THIN, "Wizard Cat", "", "thin", "MT", "thin");
  coin("MR", "Rej", "REJ", REJ); post(REJ, "someone", `rej: ${LONG}`); line(REJ, null, null, null, "MR", "rejected");
  // stories: 11 (two coins, a specific named thing, the story's post), 12 (written for an update), 13 (a server title), 14 (no claim)
  if (serverPost) { coin("MS", "Wizard Cat", "WIZ", SRV); post(SRV, "someone", "lol https://t.co/Qq11"); db.lineSet({ postId: SRV, subject: "Wizard Cat", happened: "Quoted post says a wizard cat walks on stage", kind: "claim", state: "ok", asks: 1, model: "claude-sonnet-5-5", at: NOW - 100, coin: "MS", quotedId: idAt(9000, 99) }); }
  raw.prepare("INSERT INTO narratives (id, title, theme, key, created_at, last_seen_at) VALUES (1, 'wizard cat on stage', 'animals', 'wizard cat on stage', ?, ?), (2, 'dogs on the moon', 'animals', 'dogs on the moon', ?, ?)").run(NOW, NOW, NOW, NOW);
  coin("H1", "Wizard Cat", "WIZ", HP); coin("H2", "Stage Cat", "STG", null); coin("H3", "Moon Dog", "MDOG", null); coin("H4", "Dog Two", "DOG2", null);
  post(HP, "catfan", `stage: ${LONG}`);
  const tag = raw.prepare("INSERT INTO coin_tags (mint, narrative_id, tagged_at, model, line, line_v) VALUES (?, ?, ?, 'claude-sonnet-5-5', ?, ?)");
  tag.run("H1", 1, NOW - 500, JSON.stringify({ subject: "Wizard Cat", happened: "A wizard cat walks on a stage", source: "post" }), 3);
  tag.run("H2", 1, NOW - 500, null, 0);
  tag.run("H3", 2, NOW - 300, JSON.stringify({ subject: "Moon Dog", happened: "A dog lands on the moon", source: "description" }), 3);
  tag.run("H4", 2, NOW - 9000, null, 0);
  raw.prepare("INSERT INTO entities (id, name, kind, key, created_at, last_seen_at) VALUES (5, 'Wizard Cat', 'meme', 'wizard cat', ?, ?), (6, 'The Moon', 'place', 'the moon', ?, ?)").run(NOW, NOW, NOW, NOW);
  raw.prepare("INSERT INTO coin_refs (mint, entity_id, how, span, at) VALUES ('H1', 5, 'ref', NULL, ?), ('H1', 0, 'read', NULL, ?)").run(NOW, NOW);
  const trade = raw.prepare("INSERT INTO trades (sig, mint, idx, slot, time, is_buy, user, base_amount, quote_amount, price_quote) VALUES (?, ?, 0, 1, ?, 1, ?, '1', '1', 1)");
  ["u1", "u2", "u3"].forEach((u, i) => trade.run(`s2${i}`, "H2", NOW - 600, u)); trade.run("s10", "H1", NOW - 600, "u1");
  raw.prepare("INSERT INTO story_updates (id, story_key, at, subject, happened, post_id, lead_mint, coins, \"by\") VALUES (6, 'n:2', ?, 'Moon Dog', 'Dogs were said to be on the moon', NULL, 'H4', 1, 'coin'), (7, 'n:2', ?, NULL, NULL, NULL, 'H3', 1, 'code')").run(NOW - 9000, NOW - 200);
  const basis11 = { ents: [5], nids: [1], mints: ["H1", "H2"] }, basis12 = { ents: [6], nids: [2], mints: ["H3", "H4"], upd: 7 };
  const story = raw.prepare("INSERT INTO stories (id, key, first_at, last_at, label_at, post_id, title, claim, header_hash, header_at, header_by, header_basis) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  story.run(11, "n:1", NOW - 900, NOW, NOW, HP, "Wizard Cat", "A wizard cat walks across a stage", headerHash(basis11), NOW - 100, "model", JSON.stringify(basis11));
  story.run(12, "n:2", NOW - 900, NOW, NOW, null, "Moon Dog", "A dog lands on the moon", headerHash(basis12), NOW - 150, "model", JSON.stringify(basis12));
  story.run(13, "n:3", NOW - 900, NOW, NOW, null, "Server", "", null, NOW - 100, "server", JSON.stringify(basis11));
  story.run(14, "n:4", NOW - 900, NOW, NOW, null, null, null, null, NOW - 100, "model", JSON.stringify(basis11));
  // with `thinStory`: story 16, two coins named Dolly with no line and no post (STORY_HEADERS_THIN writes its header)
  if (thinStory) {
    coin("D1", "Dolly", "DOLLY", null); coin("D2", "Dolly the sheep", "DOL", null);
    const basis16 = { ents: [], nids: [], mints: ["D1", "D2"] };
    story.run(16, "n:9", NOW - 900, NOW, NOW, null, "Dolly", "Two coins are named Dolly but no texts say anything", headerHash(basis16), NOW - 50, "model", JSON.stringify(basis16));
  }
  // with `leak`: a post that holds a few-shot example's post (a link added) and a story whose stored header is an example
  if (leak) {
    const e = LOCAL_LINE_EXAMPLES[0], hx = LOCAL_HEADER_EXAMPLES[0], LK = idAt(3620, 20);
    coin("LK", "Leak", "LEAK", LK); post(LK, "someone", `${e.post.text} https://t.co/Lk11`); line(LK, e.subject, e.happened, e.kind, "LK");
    story.run(17, "n:17", NOW - 900, NOW, NOW, null, hx.name, hx.claim, headerHash(basis11), NOW - 40, "model", JSON.stringify(basis11));
  }
  db.close();
  return file;
}

/** Ollama as it answers /api/chat: post lines from the cards (a hype line for the "bad" post until it is asked with the reason), headers (an ungrounded claim for the dog story). */
function fakeOllama() {
  const calls = [];
  const f = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const user = body.messages.at(-1).content;
    let out;
    if (user.includes("<posts>")) {
      const cards = JSON.parse(user.split("<posts>\n")[1].split("\n</posts>")[0]);
      out = { posts: cards.map((p) => (p.post.text.startsWith("bad") && !p.fix ? { n: p.n, subject: "Wizard Cat", happened: "Poster says the wizard cat is a gem", kind: "claim", keys: [] }
        : p.quoted ? { n: p.n, subject: "Rasmr", happened: "Quoted post says a perp whale outdid Rasmr", kind: "claim", keys: [] }
          : { n: p.n, subject: "Wizard Cat", happened: "Poster says a wizard cat walks across a stage in a small town", kind: "claim", keys: [] })) };
    } else {
      const data = JSON.parse(user.split("<story>\n")[1].split("\n</story>")[0]);
      out = data.coins.some((c) => c.name === "Moon Dog") ? { name: "Moon Dog", claim: "Elon Musk sends a dog into space" } : { name: "Wizard Cat", claim: "A wizard cat walks across a wide stage in a small town" };
    }
    return new Response(JSON.stringify({ message: { role: "assistant", content: JSON.stringify(out) }, done: true, done_reason: "stop", prompt_eval_count: 900, eval_count: 80, total_duration: 2e9 }), { status: 200 });
  };
  f.calls = calls;
  return f;
}
const clockOf = (laterS = 0) => { const c = { t: (NOW + laterS) * 1000, ms: 0, now: () => c.t, sleep: async (ms) => { c.t += ms; }, clock: () => (c.ms += 1500) }; return c; };

/** The probe as Claude's own production runs today: the standard instructions and every new switch off. */
const STANDARD = Object.freeze({ variant: "standard", checks: "off", thin: "off", keep: "off" });
async function run(dir, extra = STANDARD, { laterS = 0, fx = {} } = {}) {
  const file = fixture(dir, fx), out = join(dir, `out-${extra.seed ?? 1}`), fetchFn = fakeOllama(), c = clockOf(laterS), printed = [];
  const before = sha(file);
  const realFetch = globalThis.fetch;
  const elsewhere = [];
  globalThis.fetch = async (u) => { elsewhere.push(String(u)); throw new Error("no network in a test"); };
  try {
    const r = await runProbe({ db: file, out, lines: 60, headers: 40, ...extra }, { fetchFn, now: c.now, clock: c.clock, sleep: c.sleep, print: (l) => printed.push(String(l)) });
    return { ...r, file, before, out, fetchFn, elsewhere, printed };
  } finally { globalThis.fetch = realFetch; }
}

test("probe arguments: the documented options and defaults; the local host must be this machine", () => {
  const NEW = { variant: "local", lineBatch: 6, checks: "on", thin: "on", keep: "on", api: "ollama", voice: "on" };
  assert.deepEqual(parseArgs(["--db", "d.sqlite", "--out", "o"]), { model: "gemma4:12b", host: "http://127.0.0.1:11435", numCtx: 16384, lines: 60, headers: 40, seed: 1, ...NEW, db: "d.sqlite", out: "o" });
  assert.deepEqual(parseArgs(["--db=d", "--out=o", "--model", "qwen3.5:9b", "--host=http://localhost:11434", "--num-ctx", "8192", "--lines", "5", "--headers=0", "--seed", "9"]), { model: "qwen3.5:9b", host: "http://localhost:11434", numCtx: 8192, lines: 5, headers: 0, seed: 9, ...NEW, db: "d", out: "o" });
  assert.deepEqual(parseArgs(["--db", "d", "--out", "o", "--variant", "standard", "--line-batch=2", "--checks", "off", "--thin=off", "--keep", "off"]), { model: "gemma4:12b", host: "http://127.0.0.1:11435", numCtx: 16384, lines: 60, headers: 40, seed: 1, variant: "standard", lineBatch: 2, checks: "off", thin: "off", keep: "off", api: "ollama", voice: "on", db: "d", out: "o" });
  // --api openai: llama-server's own port and model name unless given; a bad choice is refused
  const oa = parseArgs(["--db", "d", "--out", "o", "--api", "openai"]);
  assert.deepEqual([oa.api, oa.host, oa.model], ["openai", "http://127.0.0.1:8090", "qwen4-35b-a3b"]);
  assert.equal(parseArgs(["--db", "d", "--out", "o", "--api=openai", "--host", "http://127.0.0.1:9000", "--model=m"]).host, "http://127.0.0.1:9000");
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--api", "vllm"]), /--api must be one of ollama, openai/);
  assert.equal(parseArgs(["--db", "d", "--out", "o", "--api", "openai", "--voice", "off"]).voice, "off");
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--voice", "maybe"]), /--voice must be one of on, off/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--variant", "big"]), /one of local, standard/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--keep", "yes"]), /one of on, off/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--line-batch", "0"]), /1 or more/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--host", "http://10.0.0.5:11434"]), /this machine/);
  assert.throws(() => parseArgs(["--out", "o"]), /--db/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--lines", "x"]), /whole number/);
});

test("the sample: most recent first, one per slice of the recent pool, the same for the same seed", () => {
  const rows = Array.from({ length: 100 }, (_, i) => i);
  const a = spreadSample(rows, 4, rng(1)), b = spreadSample(rows, 4, rng(1));
  assert.deepEqual(a, b);
  assert.equal(a.length, 4);
  a.forEach((x, k) => assert.ok(x >= k * 5 && x < (k + 1) * 5, "slice k of the 20 most recent"));
  assert.deepEqual(spreadSample(rows.slice(0, 3), 4, rng(1)), [0, 1, 2]);
  assert.deepEqual(spreadOf([5, 1, 3, 2, 4, 6, 7, 8, 9, 10]), { n: 10, median: 5, p90: 9 });
});

test("a probe run: production requests to the local model, the production checks and re-ask, rebuilt headers, a complete seeded blinding, the database untouched, nothing else asked", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-text-probe-"));
  try {
    const r = await run(dir);
    assert.equal(sha(r.file), r.before, "the database file is never written");
    const db = new Db(r.file);
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM post_lines").get().n, 9);
    assert.equal(db.db.prepare("SELECT claim FROM stories WHERE id = 12").get().claim, "A dog lands on the moon");
    db.close();
    // nothing but the local model was asked: every request to Ollama's chat on this machine, no X, no other address
    assert.deepEqual([...new Set(r.fetchFn.calls.map((c) => c.url))], ["http://127.0.0.1:11435/api/chat"]);
    assert.deepEqual(r.elsewhere, []);
    assert.equal(r.report.totals.xFetches, 0);
    // ---- post lines: the sample is the seven model lines (not the thin, not the refused one)
    const R = r.report, lines = Object.fromEntries(R.lines.map((l) => [l.id, l]));
    assert.deepEqual(R.lines.map((l) => l.id).sort(), [...POSTS].sort());
    const lineCalls = r.fetchFn.calls.filter((c) => c.body.messages.at(-1).content.includes("<posts>"));
    // the production request: its system text, its schema, the local model's name and context, batches of BATCH, then the refused card alone
    for (const c of lineCalls) {
      assert.equal(c.body.messages[0].content, LINES_SYSTEM);
      assert.deepEqual(c.body.format, LINES_SCHEMA);
      assert.deepEqual([c.body.model, c.body.options.num_ctx, c.body.think, c.body.stream], ["gemma4:12b", 16384, false, false]);
    }
    assert.equal(BATCH, 6);
    const sizes = lineCalls.map((c) => requestCards({ messages: [{ content: c.body.messages.at(-1).content }] }).length);
    assert.deepEqual(sizes, [6, 1, 1], "a batch of six, the refused card alone with its reason, the seventh");
    // each card sent is exactly the source the report keeps for it
    const sent = lineCalls.flatMap((c) => requestCards({ messages: [{ content: c.body.messages.at(-1).content }] }));
    const fixed = sent.filter((c) => c.fix);
    assert.equal(fixed.length, 1);
    for (const card of sent.filter((c) => !c.fix)) { const { n, ...rest } = card; assert.ok(R.lines.some((l) => JSON.stringify(l.source) === JSON.stringify(rest)), `card ${n} is a report source`); }
    // the checks: the hype line was refused, asked again alone with the reason, then shown
    const bad = lines[POSTS[1]];
    assert.deepEqual([bad.state, bad.rejectReasons, bad.asks], ["ok", ["hype"], 2]);
    assert.match(fixed[0].fix, /praise or prediction/);
    assert.equal(bad.tries[0].happened, "Poster says the wizard cat is a gem");
    // links: the one the server read is used with its quoted post; the one it never read is asked without
    assert.deepEqual([lines[POSTS[2]].link.resolved, lines[POSTS[2]].link.quotedRead, lines[POSTS[2]].source.quoted.text], [true, true, "New lore: a perp whale outdid Rasmr in the trenches"]);
    assert.deepEqual([lines[POSTS[3]].link.stored, lines[POSTS[3]].source.quoted], [false, undefined]);
    assert.deepEqual(lines[POSTS[0]].stored, { subject: "Wizard Cat", happened: "A wizard cat walks across a stage", kind: "event", model: "claude-sonnet-5-5" });
    assert.deepEqual(lines[POSTS[0]].local, { subject: "Wizard Cat", happened: "Poster says a wizard cat walks across a stage in a small town", kind: "claim" });
    assert.ok(R.lines.every((l) => l.latencyMs > 0 && l.requests >= 1));
    assert.deepEqual(R.totals.lines.byState, { ok: 7 });
    assert.deepEqual(R.totals.lines.kindsStored, { event: 6, claim: 1 });
    // ---- headers: stories 11 and 12 (a model header with a claim); their inputs rebuilt from the stored basis
    const heads = Object.fromEntries(R.headers.map((h) => [h.id, h]));
    assert.deepEqual(Object.keys(heads).sort(), ["s:11", "s:12"]);
    const h11 = heads["s:11"], h12 = heads["s:12"];
    assert.equal(h11.hashMatch, true);
    assert.deepEqual(h11.source, {
      coins: [{ name: "Stage Cat", symbol: "STG", line: null, things: [], narrative: "wizard cat on stage" }, { name: "Wizard Cat", symbol: "WIZ", line: "Wizard Cat: A wizard cat walks on a stage", things: ["Wizard Cat"], narrative: "wizard cat on stage" }],
      posts: [{ text: `stage: ${LONG}` }], things: ["Wizard Cat"],
    }, "most buyers first; the coin's stored line and named things; the story's post");
    assert.deepEqual([h11.state, h11.local, h11.stored], ["ok", { title: "Wizard Cat", claim: "A wizard cat walks across a wide stage in a small town" }, { title: "Wizard Cat", claim: "A wizard cat walks across a stage" }]);
    // the update header: the update instructions, what was known before, the latest coin marked; its ungrounded claim refused
    assert.deepEqual([h12.source.earlier, h12.source.coins.map((c) => [c.name, !!c.latest]), h12.source.things], ["Dogs were said to be on the moon", [["Moon Dog", true], ["Dog Two", false]], ["The Moon"]]);
    assert.deepEqual([h12.state, h12.rejectReasons, h12.refused, h12.local], ["rejected", ["ungrounded"], { name: "Moon Dog", claim: "Elon Musk sends a dog into space", keys: [] }, null]);
    const headCalls = r.fetchFn.calls.filter((c) => c.body.messages.at(-1).content.includes("<story>"));
    assert.equal(headCalls.length, 2);
    for (const c of headCalls) {
      const isUpd = c.body.messages.at(-1).content.includes("Moon Dog");
      const input = { data: (isUpd ? h12 : h11).source, basis: isUpd ? { upd: 7 } : {} };
      assert.deepEqual(c.body, toOllama(headRequest({ model: "claude-sonnet-5-5", input }), { model: "gemma4:12b", numCtx: 16384, keepAlive: "30m" }), "exactly the production request, turned into an Ollama chat");
      assert.equal(c.body.messages[0].content, isUpd ? HEAD_SYSTEM_UPDATES : HEAD_SYSTEM);
      assert.deepEqual([c.body.format, c.body.options.num_predict], [HEAD_SCHEMA, OUT_TOKENS]);
    }
    // ---- the blinding: every asked item once, the local side as the key says, "(no output)" for none
    const judge = JSON.parse(readFileSync(join(r.out, "judge-input.json"), "utf8")), key = JSON.parse(readFileSync(join(r.out, "judge-key.json"), "utf8"));
    assert.equal(judge.length, 9);
    assert.deepEqual(judge.map((p) => p.pairId).sort(), Object.keys(key).sort());
    assert.deepEqual(Object.values(key).map((k) => k.id).sort(), [...POSTS, "s:11", "s:12"].sort());
    for (const p of judge) {
      const k = key[p.pairId], localText = p[k.local], storedText = p[k.local === "a" ? "b" : "a"];
      if (k.type === "line") { assert.equal(localText, `${lines[k.id].local.subject}: ${lines[k.id].local.happened} [${lines[k.id].local.kind}]`); assert.equal(storedText, `${lines[k.id].stored.subject}: ${lines[k.id].stored.happened} [${lines[k.id].stored.kind}]`); assert.deepEqual(p.source, lines[k.id].source); }
      else { assert.equal(localText, heads[k.id].local ? `${heads[k.id].local.title}: ${heads[k.id].local.claim}` : NO_OUTPUT); assert.deepEqual(p.source, heads[k.id].source); }
      assert.ok(!("local" in p) && !("id" in p), "a pair says nothing of its sides");
    }
    const md = readFileSync(join(r.out, "text-probe.md"), "utf8");
    assert.match(md, /By state: ok 7/); assert.match(md, /rejected 1/); assert.match(md, /9 blinded pairs/);
    // the same seed: the same pairs in the same order with the same sides; another seed: another blinding of the same pairs
    const again = await run(mkdtempSync(join(dir, "again-")));
    assert.deepEqual(again.judge, r.judge); assert.deepEqual(again.key, r.key);
    const other = await run(mkdtempSync(join(dir, "other-")), { ...STANDARD, seed: 2 });
    assert.notDeepEqual(other.key, r.key);
    assert.deepEqual(Object.values(other.key).map((k) => k.id).sort(), Object.values(r.key).map((k) => k.id).sort());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("lines asked as of their stored time; a post the server answers itself stays in the judge set as (no output)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-text-probe-"));
  try {
    // the probe runs 20 days after the lines were written: Claude saw each post at 0 days, so must the local model
    const r = await run(dir, { ...STANDARD, headers: 0 }, { laterS: 20 * 86_400, fx: { serverPost: true } });
    const R = r.report, lines = Object.fromEntries(R.lines.map((l) => [l.id, l]));
    const lineCalls = r.fetchFn.calls.filter((c) => c.body.messages.at(-1).content.includes("<posts>"));
    const sent = lineCalls.flatMap((c) => requestCards({ messages: [{ content: c.body.messages.at(-1).content }] }));
    assert.ok(sent.length >= 7);
    for (const card of sent) assert.equal(card.post.age_days, 0, "the age Claude saw, not the age today");
    assert.equal(lines[POSTS[2]].source.quoted.age_days, 0, "the quoted post's age too");
    for (const id of POSTS) { assert.deepEqual(lines[id].ages.sent, lines[id].ages.claude); assert.equal(lines[id].ages.today.post, 20); assert.equal(lines[id].source.post.age_days, 0); }
    assert.deepEqual(R.totals.lines.ages, { sent: 7, sentDiffers: 0, todayDiffers: 8 });
    // the post the server answers itself: never sent, still judged, its side "(no output)" and the reason in the key
    assert.deepEqual([lines[SRV].state, lines[SRV].local, lines[SRV].ages.sent], ["server", null, null]);
    assert.ok(!sent.some((c) => c.post.text.startsWith("lol")));
    const judge = JSON.parse(readFileSync(join(r.out, "judge-input.json"), "utf8")), key = JSON.parse(readFileSync(join(r.out, "judge-key.json"), "utf8"));
    assert.equal(judge.length, 8);
    const [pid, k] = Object.entries(key).find(([, v]) => v.id === SRV);
    assert.deepEqual([k.type, k.reason], ["line", "server"]);
    const p = judge.find((x) => x.pairId === pid);
    assert.equal(p[k.local], NO_OUTPUT);
    assert.equal(p[k.local === "a" ? "b" : "a"], "Wizard Cat: Quoted post says a wizard cat walks on stage [claim]");
    assert.ok(!("reason" in p), "a pair says nothing of its sides");
    assert.equal(Object.values(key).filter((v) => v.reason).length, 1);
    const md = readFileSync(join(r.out, "text-probe.md"), "utf8");
    assert.match(md, /no local attempt at all .*: line server 1\./);
    assert.match(md, /7 posts sent, 0 of them with an age_days other than Claude's.*8 posts would have had other ages/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the probe's own defaults: the local instructions, the keep re-ask, the server's thin header judged, the settings recorded; options flow through", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-text-probe-"));
  try {
    const r = await run(dir, { lineBatch: 3 }, { fx: { thinStory: true } });
    const R = r.report;
    assert.deepEqual(R.settings, { variant: "local", lineBatch: 3, checks: true, thin: true, keep: true });
    assert.equal(sha(r.file), r.before, "the database file is never written");
    // post lines: the local instructions, batches of 3; every fake line keeps none of its post's number ("one 3: ...") and is re-asked alone once
    const lineCalls = r.fetchFn.calls.filter((c) => c.body.messages.at(-1).content.includes("<posts>"));
    for (const c of lineCalls) assert.equal(c.body.messages[0].content, LINES_LOCAL);
    const sizes = lineCalls.map((c) => requestCards({ messages: [{ content: c.body.messages.at(-1).content }] }).length);
    assert.ok(sizes.every((n) => n <= 3) && sizes.filter((n) => n === 3).length >= 2, `batches of at most 3: ${sizes}`);
    const keepCards = lineCalls.flatMap((c) => requestCards({ messages: [{ content: c.body.messages.at(-1).content }] })).filter((c) => /^keep the post's numbers and names: /.test(c.fix ?? ""));
    assert.ok(keepCards.length >= 1, "a keep re-ask went out with its hint");
    const lines = Object.fromEntries(R.lines.map((l) => [l.id, l]));
    assert.equal(lines[POSTS[4]].keepReasked, true);
    assert.equal(lines[POSTS[4]].state, "ok", "the keep re-ask never blocks a line");
    assert.match(readFileSync(join(r.out, "text-probe.md"), "utf8"), /Settings: local instructions, post-lines batches of 3, STORY_HEADERS_CHECKS on, STORY_HEADERS_THIN on, POST_LINES_KEEP on\./);
    // headers: the local instructions; the thin story is written by the server (no request) and judged with it
    const heads = Object.fromEntries(R.headers.map((h) => [h.id, h]));
    assert.deepEqual(Object.keys(heads).sort(), ["s:11", "s:12", "s:16"]);
    const h16 = heads["s:16"];
    assert.deepEqual([h16.state, h16.requests, h16.local], ["server", 0, { title: "Dolly", claim: "2 coins, no story yet" }]);
    const headCalls = r.fetchFn.calls.filter((c) => c.body.messages.at(-1).content.includes("<story>"));
    assert.ok(headCalls.length >= 2 && !headCalls.some((c) => c.body.messages.at(-1).content.includes("Dolly")));
    for (const c of headCalls) assert.ok([HEAD_LOCAL, HEAD_LOCAL_UPDATES].includes(c.body.messages[0].content));
    const judge = JSON.parse(readFileSync(join(r.out, "judge-input.json"), "utf8")), key = JSON.parse(readFileSync(join(r.out, "judge-key.json"), "utf8"));
    const [pid, k] = Object.entries(key).find(([, v]) => v.id === "s:16");
    assert.deepEqual([k.by, k.reason], ["server", undefined]);
    assert.equal(judge.find((p) => p.pairId === pid)[k.local], "Dolly: 2 coins, no story yet");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("leak guard: a sampled post or story header that a few-shot example of the local instructions carries is left out and counted", async () => {
  const L = exampleLeaks();
  const e = LOCAL_LINE_EXAMPLES[1];
  assert.equal(L.line(`RT ${e.post.text.toUpperCase()} https://t.co/abc`), true, "any case, a link aside");
  assert.equal(L.line(e.post.text.split(" ").slice(0, 5).join(" ")), false, "fewer than 8 words of an example in a row is not a leak");
  assert.equal(L.line("a wizard cat walks across a wide stage in a small town tonight"), false);
  const h = LOCAL_HEADER_EXAMPLES[2];
  assert.equal(L.header("Something else", `${h.claim}.`), true);
  assert.equal(L.header(h.name.toLowerCase(), "Another claim"), true);
  assert.equal(L.header("Wizard Cat", "A wizard cat walks across a stage"), false);
  const dir = mkdtempSync(join(tmpdir(), "spore-text-probe-"));
  try {
    const r = await run(dir, STANDARD, { fx: { leak: true } });
    const R = r.report;
    assert.deepEqual(R.leaks, { lines: [idAt(3620, 20)], headers: ["s:17"] });
    assert.ok(!R.lines.some((l) => l.id === idAt(3620, 20)) && !R.headers.some((x) => x.id === "s:17"), "neither is sampled");
    assert.equal(R.lines.length, 7);
    assert.match(readFileSync(join(r.out, "text-probe.md"), "utf8"), /Left out as few-shot examples of the local instructions \(exampleLeaks\): 1 posts, 1 story headers\./);
    assert.equal(sha(r.file), r.before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
