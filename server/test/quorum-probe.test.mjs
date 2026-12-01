// scripts/quorum-probe.mjs: the owner's read-only probe of whether two independent cheap reads agreeing predicts the
// careful read agreeing. The sample, the three reads (models, prompts, batch make-up, pictures), the sameness rules,
// the report's arithmetic, the hard --max-usd stop and the dry run. A fake client: no model provider is ever asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProbe, parseArgs, pickSample, sameOutcome, agreement, summarize, wilson, planRounds, cardsOf, dealB, sharedPairs, poolWeights, rng, readAt, QUICK_SIZE, FAST_SIZE } from "../scripts/quorum-probe.mjs";
import { pickB } from "../lib/quorum.mjs";
import { Db } from "../lib/db.mjs";
import { userText, titleKey, systemTextOf, CAREFUL_FILL } from "../lib/narrtags.mjs";

const NOW = 1_770_000_000, KEY = "sk-ant-quorum-SECRET-7", BAD_RUN = 8;
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const IMG_URL = "https://img.example/coin4.png";

/**
 * A database as the server leaves one: 40 coins a minute apart. Coin i: "about the ai bubble" (even) or "a dog in a hat"
 * (odd); stored tagged to narrative 1 when even; 6 $5 buyers (coins 0 and 1: 2); coin 3 given up; coin 39 tagged a
 * day before the window; coins 10-13 named "Zorblax" by 4 deployers (a burst card), and two more Zorblax launches
 * (40, 41) by 2 more deployers that nobody bought and the tagger never read; coins 20 and 21 link one post; coin 4 has
 * a picture. Narratives 1 and 2 are older than the window; narrative 3 was made inside it, and coin 12 is stored under it.
 */
function fixture(dir) {
  const file = join(dir, "spore.sqlite"), db = new Db(file), raw = db.db;
  const coin = raw.prepare("INSERT INTO coins (mint, curve, depth, quote_mint, creator, tracked, created_at) VALUES (?, ?, 0, NULL, ?, 1, ?)");
  const mint = raw.prepare("INSERT INTO mints (mint, name, symbol, uri) VALUES (?, ?, ?, ?)");
  const meta = raw.prepare("INSERT INTO meta (uri, image, description, twitter, website, ok) VALUES (?, ?, ?, ?, NULL, 1)");
  const trade = raw.prepare("INSERT INTO trades (sig, mint, idx, slot, time, is_buy, user, base_amount, quote_amount, price_quote, price_usd, value_usd) VALUES (?, ?, 0, 1, ?, 1, ?, '1', '1', 1, 1, 5)");
  const tag = raw.prepare("INSERT INTO coin_tags (mint, narrative_id, tagged_at, model, asks, had_post) VALUES (?, ?, ?, ?, 1, 0)");
  const narr = raw.prepare("INSERT INTO narratives (id, title, theme, key, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)");
  raw.exec("BEGIN");
  narr.run(1, "ai bubble popping", "ai", titleKey("ai bubble popping"), NOW - 3 * 86_400, NOW);
  narr.run(2, "dog in a hat", "animals", titleKey("dog in a hat"), NOW - 3 * 86_400, NOW - 10);
  narr.run(3, "zorblax saga", "other", titleKey("zorblax saga"), NOW - 500, NOW);
  for (let i = 0; i < 40; i++) {
    const m = `M${String(i).padStart(3, "0")}`, at = NOW - (40 - i) * 60;
    coin.run(m, `C${i}`, i >= 10 && i <= 13 ? `dep${i}` : `cr${i % 3}`, at);
    mint.run(m, i >= 10 && i <= 13 ? "Zorblax" : `Coin ${i}`, `T${i}`, `uri:${m}`);
    meta.run(`uri:${m}`, i === 4 ? IMG_URL : null, i % 2 ? "a dog in a hat" : "about the ai bubble", i === 20 || i === 21 ? "https://x.com/who/status/1700000000000000009" : null);
    for (let b = 0; b < (i < 2 ? 2 : 6); b++) trade.run(`S${i}_${b}`, m, at + b, `w${b}`);
    tag.run(m, i % 2 ? null : i === 12 ? 3 : 1, i === 39 ? NOW - 2 * 86_400 : NOW - 100 + i, i === 3 ? "gave-up" : "claude-haiku-5-5");
  }
  for (const i of [40, 41]) { coin.run(`M0${i}`, `C${i}`, `dep${i}`, NOW - (66 - i) * 60); mint.run(`M0${i}`, "Zorblax", `T${i}`, `uri:M0${i}`); }
  db.xpostSet({ id: "1700000000000000009", state: "ok", handle: "who", text: "the post behind coins 20 and 21", flagged: false, fetchedAt: NOW, askedAt: NOW, recheckAt: NOW + 1 });
  raw.exec("COMMIT");
  db.close();
  return file;
}
const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const idx = (c) => Number(c.symbol.slice(1));
const isBatch = (req) => !!req.output_config.format.schema.properties.group;
/** The scripted reads: A (batched) files ai coins under 1, else none; B the same but coins 0, 5, 10 ... get a new "Moon Fish"; C the same but coins 0, 3, 6 ... */
function answer(req, c) {
  const i = idx(c), ai = (c.description ?? "").includes("ai");
  const moon = req.model === "claude-sonnet-5-5" ? i % 3 === 0 : !isBatch(req) && i % 5 === 0;
  const line = { subject: "", happened: "", keys: [] };
  if (moon) return { n: c.n, kind: "new", id: 0, title: "Moon Fish", theme: "other", retitle: "", line };
  return ai ? { n: c.n, kind: "existing", id: 1, title: "", theme: "other", retitle: "", line } : { n: c.n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line };
}
const expected = (read, i) => {
  const moon = read === "C" ? i % 3 === 0 : read === "B" && i % 5 === 0;
  return moon ? { kind: "new", key: "moon fish" } : i % 2 ? { kind: "none" } : { kind: "existing", id: 1 };
};
function fakeClient(reqs, { usage = { input_tokens: 2000, output_tokens: 300 } } = {}) {
  return async () => ({ messages: { create: async (req) => {
    reqs.push(req);
    const body = { coins: sentCoins(req).map((c) => answer(req, c)) };
    if (isBatch(req)) body.group = { same_story: [], line: { subject: "", happened: "", keys: [] } };
    return { stop_reason: "end_turn", usage, content: [{ type: "text", text: JSON.stringify(body) }] };
  } } });
}

test("arguments: the documented options and defaults; a missing database, output or key is said plainly, a value never echoed", () => {
  const o = parseArgs(["--db", "d", "--key-file", "k", "--out", "o"]);
  assert.deepEqual([o.sample, o.sinceHours, o.maxUsd, o.seed, o.minBuyers, o.bAngle, o.quickModel, o.carefulModel, o.carefulInUsdPerM, o.carefulOutUsdPerM, o.dryRun], [150, 24, 1, 1, 5, "both", "claude-haiku-5-5", "claude-sonnet-5-5", null, null, false]);
  assert.equal(parseArgs(["--db=d", "--out=o", "--dry-run", "--b-angle", "no-post", "--sample", "40"]).sample, 40);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o"]), /--key-file <path> is required \(or --dry-run\)/);
  assert.throws(() => parseArgs(["--out", "o", "--dry-run"]), /--db/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--dry-run", "--b-angle", "x"]), /--b-angle must be/);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--dry-run", "--key", KEY]), (e) => /unknown option --key/.test(e.message) && !e.message.includes(KEY));
});

test("sameness: none = none, the same listed id, new titles by titleKey; no answer never agrees", () => {
  assert.ok(sameOutcome({ kind: "none" }, { kind: "none" }));
  assert.ok(sameOutcome({ kind: "existing", id: 3 }, { kind: "existing", id: 3 }));
  assert.ok(!sameOutcome({ kind: "existing", id: 3 }, { kind: "existing", id: 4 }));
  assert.ok(sameOutcome({ kind: "new", key: titleKey("The Moon Fish") }, { kind: "new", key: titleKey("moon fish") }));
  assert.ok(!sameOutcome({ kind: "new", key: "moon fish" }, { kind: "none" }));
  assert.ok(!sameOutcome(null, null) && !sameOutcome({ kind: "none" }, null));
});

test("report arithmetic: agreement, the conditional rates, both-wrong-alike and the escalation economics", () => {
  const N = { kind: "none" }, X = { kind: "existing", id: 1 }, Y = { kind: "existing", id: 2 };
  // 10 coins: 6 A~B (5 of them A~C, 1 both wrong alike), 4 A!~B (1 A~C, 3 A!~C), and one row without C (left out)
  const rows = [
    ...Array.from({ length: 5 }, () => ({ A: X, B: X, C: X, stratum: "tagged", hadPost: true })),
    { A: N, B: N, C: X, stratum: "none", hadPost: false },
    { A: X, B: N, C: X, stratum: "tagged", hadPost: false },
    ...Array.from({ length: 3 }, () => ({ A: X, B: N, C: Y, stratum: "none", hadPost: false })),
    { A: X, B: X, C: null, stratum: "tagged", hadPost: true },
  ];
  const a = agreement(rows);
  assert.equal(a.coins, 10);
  assert.deepEqual([a.aC.agree, a.aB.agree, a.pAcGivenAb.k, a.pAcGivenAb.n, a.pAcGivenNotAb.k, a.pAcGivenNotAb.n], [6, 6, 5, 6, 1, 4]);
  assert.ok(Math.abs(a.lift - (5 / 6 - 1 / 4)) < 1e-12);
  assert.deepEqual([a.bothWrongSame.coins, a.bothWrongSame.shareOfCoins], [1, 0.1]);
  assert.deepEqual([a.escalation.escalated, a.escalation.share, a.escalation.aCDisagreements, a.escalation.caught, a.escalation.catchRate, a.escalation.finalMatchesC], [4, 0.4, 4, 3, 0.75, 0.9]);
  const s = summarize(rows);
  assert.deepEqual([s.byStratum.tagged.coins, s.byStratum.none.coins, s.byHadPost.post.coins, s.byHadPost.noPost.coins], [6, 4, 5, 5]);
  assert.deepEqual(s.aVsCKinds, { tagTag: 9, tagNone: 0, noneTag: 1, noneNone: 0 });
  assert.deepEqual(s.answered, { A: 11, B: 11, C: 10, all: 10, of: 11 });
  // reweighted to a pool that is 25 % tagged: the 6 tagged rows weigh 0.25 / 0.6, the 4 none rows 0.75 / 0.4
  const w = poolWeights(rows, { tagged: 0.25, none: 0.75 }), p = agreement(rows, w);
  // tagged rows: 5 X/X/X (A~B, A~C) + X/N/X (A!~B, A~C); none rows: N/N/X (A~B, A!~C) + 3 X/N/Y (A!~B, A!~C)
  const wt = 0.25 / 0.6, wn = 0.75 / 0.4, tot = 6 * wt + 4 * wn;
  assert.ok(Math.abs(p.aC.rate - 6 * wt / tot) < 1e-12 && Math.abs(p.aB.rate - (5 * wt + wn) / tot) < 1e-12);
  assert.ok(Math.abs(p.pAcGivenAb.rate - (5 * wt) / (5 * wt + wn)) < 1e-12 && Math.abs(p.escalation.share - (wt + 3 * wn) / tot) < 1e-12);
  assert.ok(Math.abs(p.escalation.catchRate - (3 * wn) / (4 * wn)) < 1e-12 && p.pAcGivenAb.ci95 === null && p.coins === 10);
  assert.equal(poolWeights(rows.filter((x) => x.stratum === "tagged"), { tagged: 0.5, none: 0.5 }), null, "a stratum the pool has but the rows lack: no weighting");
  // fidelity counts only coins whose stored answer A could give
  const f = summarize([{ A: X, stored: X, storedIn: "offered" }, { A: N, stored: N, storedIn: "none" }, { A: X, stored: { kind: "existing", id: 9 }, storedIn: "notOffered" }]).fidelity;
  assert.deepEqual([f.aMatchesStored, f.of, f.leftOutNotOffered], [2, 2, 1]);
  const [lo, hi] = wilson(5, 6);
  assert.ok(lo > 0.4 && lo < 5 / 6 && hi > 5 / 6 && hi <= 1);
  assert.equal(agreement([]).pAcGivenAb.rate, null);
});

test("sampling is reproducible, mixes tagged and none, and fills a short stratum", () => {
  const pool = Array.from({ length: 30 }, (_, i) => ({ mint: `M${i}`, tagged: i < 8 }));
  const a = pickSample(pool, 12, { share: 0.5, seed: 3 }), b = pickSample([...pool].reverse(), 12, { share: 0.5, seed: 3 }), c = pickSample(pool, 12, { share: 0.5, seed: 4 });
  assert.deepEqual(a.map((x) => x.mint), b.map((x) => x.mint), "the same seed, the same sample, whatever the row order");
  assert.notDeepEqual(a.map((x) => x.mint), c.map((x) => x.mint));
  assert.deepEqual([a.filter((x) => x.tagged).length, a.length], [6, 12]);
  const short = pickSample(pool, 20, { share: 0.8, seed: 1 });
  assert.deepEqual([short.filter((x) => x.tagged).length, short.length], [8, 20], "only 8 tagged: the rest from none");
});

test("the plan: A keeps a card together with unscored card-mates, B splits it across requests, C takes 5 of a card and 8 a request", () => {
  const mk = (i, extra = {}) => ({ mint: `M${i}`, createdAt: 1000 + i, creator: `d${i % 4}`, stems: [], postId: null, ...extra });
  const sample = [...[0, 1, 2, 3, 4, 5].map((i) => mk(i, { stems: ["zorb"] })), ...Array.from({ length: 30 }, (_, i) => mk(10 + i))];
  const pool = [...sample, mk(90, { stems: ["zorb"] }), mk(91, { stems: ["zorb"] })];
  const cards = cardsOf(sample, pool);
  assert.equal(cards.get("M0").key, "b:zorb");
  assert.deepEqual(cards.get("M0").burst, { word: "zorb", coins: 8, deployers: 4, minutes: 2 });
  const [r] = planRounds(sample, cards, { round: 48, companions: 5, seed: 1 });
  const first = r.A[0];
  assert.deepEqual(first.coins.slice(0, 8).map((c) => c.mint), ["M0", "M1", "M2", "M3", "M4", "M5", "M90", "M91"]);
  assert.ok(first.coins[6].companion && !first.coins[0].companion);
  assert.deepEqual(first.ctx.hint, cards.get("M0").burst);
  assert.ok(r.A.every((q) => q.coins.length <= QUICK_SIZE));
  assert.equal(r.A.flatMap((q) => q.coins).filter((c) => !c.companion).length, 36);
  // B: every sampled coin once, none of the card's coins with another of them
  const b = r.B.map((q) => q.coins.map((c) => c.mint));
  assert.deepEqual(b.flat().sort(), sample.map((c) => c.mint).sort());
  assert.ok(b.every((q) => q.filter((m) => ["M0", "M1", "M2", "M3", "M4", "M5"].includes(m)).length <= 2), "a card of 6 dealt over 3 requests");
  // C: at most 5 of the card in one request, at most 8 a request, every coin once
  assert.ok(r.C.every((q) => q.coins.length <= CAREFUL_FILL && q.coins.filter((c) => c.stems.length).length <= 5));
  assert.equal(r.C.flatMap((q) => q.coins).length, 36);
});

test("B's make-up: never two of a card in one request, never one request for 2+ coins, B2 another deal; burst counts from all launches", () => {
  const mk = (i, key = null) => ({ mint: `M${i}`, key });
  // a small round (5 coins, A would send them as one request): B still splits them
  const small = [0, 1, 2, 3, 4].map((i) => mk(i));
  const b = dealB(small, (c) => c.key, rng(1));
  assert.ok(b.length >= 2 && b.every((q) => q.coins.length < 5));
  assert.equal(sharedPairs([{ coins: small }], b).shared < 10, true);
  // a card of 5 among 20 coins: ceil(20/16) = 2 requests would not do; 5 requests, one card coin in each
  const round = [...[0, 1, 2, 3, 4].map((i) => mk(i, "b:zorb")), ...Array.from({ length: 15 }, (_, i) => mk(10 + i))];
  const d = dealB(round, (c) => c.key, rng(2)), d2 = dealB(round, (c) => c.key, rng(3), { mix: true });
  assert.equal(d.length, 5);
  assert.ok(d.every((q) => q.coins.filter((c) => c.key).length === 1 && q.coins.length <= QUICK_SIZE));
  assert.deepEqual(d.flatMap((q) => q.coins.map((c) => c.mint)).sort(), round.map((c) => c.mint).sort());
  assert.deepEqual(sharedPairs([{ coins: round.slice(0, 5) }], d), { shared: 0, of: 10 });
  assert.ok(d2.every((q) => q.coins.filter((c) => c.key).length <= 1));
  assert.deepEqual(sharedPairs([{ coins: [mk(1), mk(2)] }, { coins: [mk(3)] }], [{ coins: [mk(1), mk(2), mk(3)] }]), { shared: 1, of: 1 });
  // the card is made of page coins, its counts of every launch of the stem near it
  const pc = (i, extra) => ({ mint: `P${i}`, createdAt: 1000 + 60 * i, creator: `d${i}`, stems: ["zorb"], postId: null, ...extra });
  const pool = [pc(0), pc(1)], launches = [...pool, pc(2), pc(3), pc(4, { createdAt: 1000 + 10_000 })];
  const cards = cardsOf([pool[0]], pool, launches);
  assert.deepEqual(cards.get("P0").burst, { word: "zorb", coins: 4, deployers: 4, minutes: 3 });
  assert.deepEqual(cards.get("P0").mates.map((c) => c.mint), ["P0", "P1"]);
  assert.equal(cardsOf([pool[0]], [pool[0]], launches).size, 0, "one page coin of the stem: no card, whatever the launches");
});

test("a run reads each sampled coin three times, through the production path, with the right models, prompts, batches and pictures; the report matches the rows; the database file is untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-quorum-"));
  try {
    const file = fixture(dir), before = sha(file), reqs = [], lines = [];
    const imgDir = join(dir, "img");
    mkdirSync(imgDir);
    writeFileSync(join(imgDir, `${createHash("sha256").update(IMG_URL).digest("hex")}.w256.png`), PNG);
    const r = await runProbe({ db: file, keyFile: join(dir, "never-read.key"), out: join(dir, "out"), sample: 20, sinceHours: 24, maxUsd: 1, imgDir, perMin: 1e6, until: NOW }, { clientFactory: fakeClient(reqs), print: (l) => lines.push(l) });
    // 40 read in the window minus coin 39 (older) and coin 3 (given up) = 38; minus coins 0 and 1 (2 buyers) = 36
    assert.deepEqual([r.coinsReadInWindow, r.poolActive, r.sampled, r.sampledTagged, r.narrativesOffered, r.stopped], [38, 36, 20, 10, 2, null]);
    const sampled = new Set(r.rows.map((x) => x.mint));
    // the offered list is the one at the window's start: narrative 3 (made inside the window, coin 12's stored answer) is offered to nobody
    assert.ok(reqs.every((q) => !userText(q.messages[0]).includes("zorblax saga")));
    const s12 = sampled.has("M012") ? 1 : 0;
    assert.deepEqual([r.sampledStoredNotOffered, r.sampledStoredMadeInWindow, r.fidelity.leftOutNotOffered, r.fidelity.rate], [s12, s12, s12, 1]);
    if (s12) assert.equal(r.rows.find((x) => x.mint === "M012").storedIn, "notOffered");
    assert.ok(![...sampled].some((m) => ["M000", "M001", "M003", "M039"].includes(m)));
    // every outcome is the scripted one, compared by the code's rules
    for (const row of r.rows) { const i = Number(row.mint.slice(1)); for (const k of ["A", "B", "B2", "C"]) assert.ok(sameOutcome(row[k], expected(k === "B2" ? "B" : k, i)), `${k} of ${row.mint}`); }
    assert.deepEqual(r.overall, agreement(r.rows));
    assert.deepEqual(r.withB2.overall, agreement(r.rows.map((x) => ({ ...x, B: x.B2 }))));
    // pool-weighted: the pool is 19 of 36 tagged (even coins 2-38), the sample 10 of 20
    assert.deepEqual([r.poolTagged, r.poolActive], [19, 36]);
    assert.deepEqual(r.overallPool, agreement(r.rows, poolWeights(r.rows, { tagged: 19 / 36, none: 17 / 36 })));
    assert.ok(r.overallPool.weighted && r.overallPool.pAcGivenAb.ci95 === null && Math.abs(r.economics.escalatedShare - r.overallPool.escalation.share) < 1e-12);
    const A = reqs.filter((q) => q.model === "claude-haiku-5-5" && isBatch(q)), B = reqs.filter((q) => q.model === "claude-haiku-5-5" && !isBatch(q)), C = reqs.filter((q) => q.model === "claude-sonnet-5-5");
    assert.equal(A.length + B.length + C.length, reqs.length);
    // A: the batch prompt with its group blocks, Haiku settings, at most 16 coins
    for (const q of A) {
      assert.ok(q.system[0].text === systemTextOf({ batch: true }) && userText(q.messages[0]).includes("<group>") && userText(q.messages[0]).includes("<page_stories>"));
      assert.deepEqual([q.thinking, q.output_config.effort], [{ type: "disabled" }, "low"]);
      assert.ok(sentCoins(q).length <= QUICK_SIZE);
    }
    // B and B2: the plain first-read prompt, no group blocks; every sampled coin once each; no request the same coins as an
    // A request; never two Zorblax (one card) coins in one request; B2 leaves the post out
    for (const q of B) assert.ok(q.system[0].text === systemTextOf() && !userText(q.messages[0]).includes("<group>"));
    const syms = (q) => sentCoins(q).map((c) => c.symbol).sort().join(",");
    assert.equal(B.flatMap((q) => sentCoins(q)).length, 40);
    const aSets = new Set(A.map(syms));
    assert.ok(B.every((q) => sentCoins(q).length < 2 || !aSets.has(syms(q))));
    assert.ok(B.every((q) => sentCoins(q).filter((c) => c.name === "Zorblax").length <= 1));
    assert.deepEqual([r.bRequestSharing.B.cardMates.shared, r.bRequestSharing.B2.cardMates.shared], [0, 0]);
    if (sampled.has("M020")) { const t = B.flatMap(sentCoins).filter((c) => c.symbol === "T20"); assert.deepEqual([t.length, t.filter((c) => c.post).length], [2, 1]); }
    // C: Sonnet with its thinking setting, the picture prompt, at most 8 coins, coin 4's picture when sampled
    for (const q of C) { assert.ok(q.system[0].text === systemTextOf({ pictures: true }) && q.thinking.type === "between_tools" && sentCoins(q).length <= CAREFUL_FILL); }
    // cost a coin read: each read's spend over the coins in its requests (companions included)
    for (const k of ["A", "B", "B2", "C"]) assert.ok(Math.abs(r.economics.usdPerCoin[k] - r.reads[k].usd / r.reads[k].coinsSent) < 1e-12);
    assert.ok(r.reads.A.coinsSent > r.reads.A.scoredSent && r.reads.A.scoredSent === 20);
    assert.equal(C.flatMap((q) => sentCoins(q)).length, 20);
    const imgs = C.flatMap((q) => (Array.isArray(q.messages[0].content) ? q.messages[0].content : []).filter((b) => b.type === "image"));
    assert.equal(imgs.length, sampled.has("M004") ? 1 : 0);
    assert.equal(r.rows.find((x) => x.mint === "M004")?.hadPic ?? false, sampled.has("M004"));
    // the Zorblax burst: the page card is coins 10-13 (unscored card-mates included); its <group> counts are every launch
    // of the word (40 and 41 too, never bought, never read): 6 coins, 6 deployers, 5 minutes
    const zq = A.find((q) => sentCoins(q).some((c) => c.name === "Zorblax"));
    assert.ok(zq && userText(zq.messages[0]).includes('{"word":"zorblax","coins":6,"deployers":6,"minutes":5}'));
    assert.equal(sentCoins(zq).filter((c) => c.name === "Zorblax").length, 4, "sampled coins of the card plus its page card-mates, not the unread launches");
    // the posted coins carry their post in A and B
    const t20 = A.flatMap(sentCoins).find((c) => c.symbol === "T20");
    if (sampled.has("M020")) assert.deepEqual(t20.post, { by: "who", text: "the post behind coins 20 and 21" });
    // spend: usage at the published Haiku price and the given Sonnet price
    const haiku = (2000 * 0.10 + 300 * 0.50) / 1e6, sonnet = (2000 * 2 + 300 * 10) / 1e6; // lib/narrtags.mjs PRICES
    assert.ok(Math.abs(r.spentUsd - ((A.length + B.length) * haiku + C.length * sonnet)) < 1e-9);
    assert.ok(Math.abs(r.reads.C.usd - C.length * sonnet) < 1e-9);
    assert.equal(sha(file), before, "the database file is byte for byte what it was");
    assert.ok(existsSync(join(dir, "out", "quorum.json")) && readFileSync(join(dir, "out", "quorum.md"), "utf8").includes("P(A~C | A~B)"));
    // a second run with the same seed reads the same coins
    const again = await runProbe({ db: file, keyFile: "k", out: join(dir, "out2"), sample: 20, maxUsd: 1, perMin: 1e6, until: NOW }, { clientFactory: fakeClient([]), print() {} });
    assert.deepEqual(again.rows.map((x) => x.mint), r.rows.map((x) => x.mint));
    // --b-angle no-post: B leaves the post out, A keeps it
    const np = [];
    await runProbe({ db: file, keyFile: "k", out: join(dir, "out3"), sample: 36, maxUsd: 1, perMin: 1e6, until: NOW, bAngle: "no-post" }, { clientFactory: fakeClient(np), print() {} });
    const pick = (f) => np.filter(f).flatMap(sentCoins).find((c) => c.symbol === "T20");
    assert.ok(pick((q) => isBatch(q)).post && !pick((q) => q.model === "claude-haiku-5-5" && !isBatch(q)).post);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--max-usd is a hard stop for the three reads together; a failing provider stops by class and the key is never printed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-quorum-"));
  try {
    const file = fixture(dir), reqs = [];
    const r = await runProbe({ db: file, keyFile: "k", out: join(dir, "o1"), sample: 36, maxUsd: 0.02, perMin: 1e6, until: NOW, round: 16 }, { clientFactory: fakeClient(reqs, { usage: { input_tokens: 4000, output_tokens: 600 } }), print() {} });
    assert.equal(r.stopped, "max_usd");
    assert.ok(r.spentUsd <= 0.02 && r.spentUsd > 0);
    assert.ok(r.roundsDone < r.rounds);
    assert.ok(r.overall.coins <= r.roundsDone * 16 + 16, "complete triples only from the rounds that ran");
    const lines = [];
    const refused = async () => ({ messages: { create: async () => { throw Object.assign(new Error(`invalid x-api-key ${KEY}`), { status: 401 }); } } });
    const auth = await runProbe({ db: file, keyFile: "k", out: join(dir, "o2"), sample: 10, maxUsd: 1, perMin: 1e6, until: NOW }, { clientFactory: refused, print: (l) => lines.push(l) });
    assert.deepEqual([auth.stopped, auth.spentUsd, auth.overall.coins], ["A:auth", 0, 0]);
    assert.ok(!lines.join("\n").includes(KEY) && !JSON.stringify(auth).includes(KEY) && !readFileSync(join(dir, "o2", "quorum.md"), "utf8").includes(KEY));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a refused picture: C reads those coins again without it (counted, no picture flag); passing failures stop a read only when they come in a row", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-quorum-"));
  try {
    const file = fixture(dir), imgDir = join(dir, "img");
    mkdirSync(imgDir);
    writeFileSync(join(imgDir, `${createHash("sha256").update(IMG_URL).digest("hex")}.w256.png`), PNG);
    let t = NOW * 1000;
    const clock = { now: () => t, sleep: async (ms) => { t += ms; } };
    const reqs = [], inner = fakeClient(reqs);
    const hasImg = (q) => Array.isArray(q.messages[0].content) && q.messages[0].content.some((b) => b.type === "image");
    const refusing = async () => { const c = await inner(); return { messages: { create: async (q) => { if (hasImg(q)) { reqs.push(q); throw Object.assign(new Error("image refused"), { status: 400 }); } return c.messages.create(q); } } }; };
    const r = await runProbe({ db: file, keyFile: "k", out: join(dir, "o1"), sample: 36, maxUsd: 1, imgDir, perMin: 1e6, until: NOW }, { clientFactory: refusing, print() {}, ...clock });
    const m4 = r.rows.find((x) => x.mint === "M004");
    assert.equal(r.stopped, null);
    assert.equal(r.picturesRefused, 1);
    assert.ok(m4.C && sameOutcome(m4.C, expected("C", 4)) && m4.hadPic === false, "answered without its picture, not flagged as seen");
    assert.equal(r.answered.C, 36);
    // overloaded every other request: 30+ failures in all, never 9 in a row: the run finishes
    let k = 0;
    const flaky = async () => { const c = await fakeClient([])(); return { messages: { create: async (q) => { if (k++ % 2 === 0) throw Object.assign(new Error("overloaded"), { status: 529 }); return c.messages.create(q); } } }; };
    const f = await runProbe({ db: file, keyFile: "k", out: join(dir, "o2"), sample: 36, maxUsd: 1, perMin: 1e6, until: NOW }, { clientFactory: flaky, print() {}, ...clock });
    assert.ok(f.stopped === null && f.answered.all === 36 && f.reads.A.failed + f.reads.B.failed + f.reads.C.failed > BAD_RUN);
    // always overloaded: the first read stops after its run of failures
    const down = async () => ({ messages: { create: async () => { throw Object.assign(new Error("overloaded"), { status: 529 }); } } });
    const g = await runProbe({ db: file, keyFile: "k", out: join(dir, "o3"), sample: 10, maxUsd: 1, perMin: 1e6, until: NOW }, { clientFactory: down, print() {}, ...clock });
    assert.deepEqual([g.stopped, g.reads.A.failed], ["A:overloaded", BAD_RUN + 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a dry run builds every request, estimates their cost and asks nobody", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-quorum-"));
  try {
    const file = fixture(dir), before = sha(file);
    let called = 0;
    const never = async () => { called++; throw new Error("no client in a dry run"); };
    const r = await runProbe({ db: file, out: join(dir, "out"), sample: 30, maxUsd: 0.0001, dryRun: true, until: NOW }, { clientFactory: never, print() {} });
    assert.equal(called, 0);
    assert.deepEqual([r.dryRun, r.stopped, r.sampled], [true, null, 30]);
    const h = r.dryEstimate["claude-haiku-5-5"], s = r.dryEstimate["claude-sonnet-5-5"];
    assert.ok(h.coins >= 60 && s.coins === 30 && h.estInputTokens > 0 && s.likelyUsd > 0 && s.worstUsd >= s.likelyUsd);
    assert.ok(readFileSync(join(dir, "out", "quorum.md"), "utf8").includes("dry run"));
    assert.equal(sha(file), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--live / --continue: every read runs with the setting (A and C with the kind), recall over the narratives of the window start only; the flags parse; without them the report has no settings", async () => {
  const o = parseArgs(["--db", "d", "--out", "o", "--dry-run", "--live", "--continue"]);
  assert.deepEqual([o.live, o.cont], [true, true]);
  assert.deepEqual([parseArgs(["--db", "d", "--out", "o", "--dry-run"]).live, parseArgs(["--db", "d", "--out", "o", "--dry-run"]).cont], [false, false]);
  const dir = mkdtempSync(join(tmpdir(), "spore-quorum-"));
  try {
    const file = fixture(dir), before = sha(file), reqs = [];
    const r = await runProbe({ db: file, keyFile: join(dir, "never-read.key"), out: join(dir, "out"), sample: 12, sinceHours: 24, maxUsd: 1, perMin: 1e6, until: NOW, bAngle: "isolated", live: true, cont: true }, { clientFactory: fakeClient(reqs), print() {} });
    assert.equal(sha(file), before);
    const kindOf = (q) => q.system[0].text.includes("STORY KIND");
    for (const q of reqs) {
      assert.ok(q.system[0].text.includes("STORIES CONTINUE"), "the rule in every read");
      assert.equal(kindOf(q), isBatch(q) || q.model === "claude-sonnet-5-5", "the kind for A and C, not B");
      assert.ok(!userText(q.messages[0]).split("</narratives>")[0].includes("\n3 | "), "narrative 3 was made inside the window: never offered nor recalled");
    }
    assert.deepEqual([r.settings.live, r.settings.cont, r.settings.recall.A.index.narratives], [true, true, 2], "the two narratives of the window start (A makes none here)");
    assert.equal(r.settings.recall.C.index.narratives, 3, "C's own index follows the story C made (Moon Fish)");
    // the ai coins still join narrative 1 (old as of the window start, but their text carries its words)
    assert.ok(r.rows.filter((x) => x.A?.kind === "existing").length > 0 && r.settings.recall.A.contRefused === 0);
    const off = await runProbe({ db: file, keyFile: join(dir, "never-read.key"), out: join(dir, "out2"), sample: 12, sinceHours: 24, maxUsd: 1, perMin: 1e6, until: NOW, bAngle: "isolated" }, { clientFactory: fakeClient([]), print() {} });
    assert.equal("settings" in off, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--continue judges a story OLD at each request's time, not at the window start: a story filed 2 h before the start is old for a coin 10 h into the window", async () => {
  assert.deepEqual([readAt(100, []), readAt(100, [{ createdAt: 50 }, { createdAt: 160 }, { createdAt: 130 }]), readAt(100, [{ createdAt: null }])], [100, 160, 100]);
  const dir = mkdtempSync(join(tmpdir(), "spore-quorum-"));
  try {
    const from = NOW - 24 * 3_600, file = join(dir, "spore.sqlite"), db = new Db(file), raw = db.db;
    raw.exec("BEGIN");
    raw.prepare("INSERT INTO narratives (id, title, theme, key, created_at, last_seen_at) VALUES (1, 'glorp rally', 'other', ?, ?, ?)").run(titleKey("glorp rally"), from - 3 * 86_400, from - 2 * 3_600);
    const coin = raw.prepare("INSERT INTO coins (mint, curve, depth, quote_mint, creator, tracked, created_at) VALUES (?, ?, 0, NULL, ?, 1, ?)");
    const mint = raw.prepare("INSERT INTO mints (mint, name, symbol, uri) VALUES (?, ?, ?, ?)");
    const meta = raw.prepare("INSERT INTO meta (uri, image, description, twitter, website, ok) VALUES (?, NULL, ?, NULL, NULL, 1)");
    const tag = raw.prepare("INSERT INTO coin_tags (mint, narrative_id, tagged_at, model, asks, had_post) VALUES (?, ?, ?, 'claude-haiku-5-5', 1, 0)");
    // the story's last filing: 2 h before the window start
    coin.run("OLD1", "C1", "cr1", from - 3 * 3_600); mint.run("OLD1", "Glorp", "T1", "uri:OLD1"); meta.run("uri:OLD1", "glorp rally"); tag.run("OLD1", 1, from - 2 * 3_600);
    // a coin launched 10 h into the window, with none of the story's words (the scripted reads answer it "existing 1")
    coin.run("M007", "C7", "cr7", from + 10 * 3_600); mint.run("M007", "Coin 7", "T7", "uri:M007"); meta.run("uri:M007", "about the ai craze"); tag.run("M007", null, from + 10 * 3_600 + 60);
    raw.exec("COMMIT");
    db.close();
    const r = await runProbe({ db: file, keyFile: join(dir, "never-read.key"), out: join(dir, "out"), mints: ["M007"], sinceHours: 24, maxUsd: 1, perMin: 1e6, until: NOW, bAngle: "isolated", cont: true }, { clientFactory: fakeClient([]), print() {} });
    assert.deepEqual([r.settings.recall.A.contRefused, r.settings.recall.A.lastRefused, r.rows[0].A], [1, "no_anchor", { kind: "none" }], "old at the read's time: the join needs an anchor");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--quorum-fast: B dealt per A request into requests of at most --fast-size, never two of a card, every scored coin once; the report says so; the flags parse; the default plan is unchanged", async () => {
  const o = parseArgs(["--db", "d", "--out", "o", "--dry-run", "--quorum-fast", "--fast-size", "3"]);
  assert.deepEqual([o.quorumFast, o.fastSize], [true, 3]);
  const d = parseArgs(["--db", "d", "--out", "o", "--dry-run"]);
  assert.deepEqual([d.quorumFast, d.fastSize], [false, FAST_SIZE]);
  assert.throws(() => parseArgs(["--db", "d", "--out", "o", "--dry-run", "--fast-size", "0"]), /--fast-size must be 1 or more/);
  // the plan: fast B requests come from one A request each, at most `fast` coins, no two of a card
  const sample = Array.from({ length: 24 }, (_, i) => ({ mint: `m${i}`, createdAt: i }));
  const cards = new Map(sample.slice(0, 8).map((c) => [c.mint, { key: "b:zorblax", burst: null, mates: [] }]));
  const plain = planRounds(sample, cards, { round: 48, companions: 0, seed: 1 }), [fast] = planRounds(sample, cards, { round: 48, companions: 0, seed: 1, fast: 4 });
  assert.deepEqual(planRounds(sample, cards, { round: 48, companions: 0, seed: 1, fast: null }), plain, "no fast: the plan of before");
  // the plan of before, as written before --quorum-fast (not through the fast branch): B and B2 dealt from all scored coins
  const keyOf = (c) => cards.get(c.mint)?.key ?? null, [p0] = plain, scored = p0.A.flatMap((r) => r.coins);
  assert.deepEqual(p0.B, dealB(scored, keyOf, rng(1 + 7919)));
  assert.deepEqual(p0.B2, dealB(scored, keyOf, rng(1 + 104_729), { mix: true }));
  assert.ok(fast.B.every((r) => r.coins.length <= 4 && r.coins.filter((c) => cards.has(c.mint)).length <= 1));
  assert.deepEqual(fast.B.flatMap((r) => r.coins.map((c) => c.mint)).sort(), sample.map((c) => c.mint).sort());
  for (const r of fast.B) assert.equal(new Set(r.coins.map((c) => fast.A.findIndex((a) => a.coins.includes(c)))).size, 1, "a fast B request holds coins of one A request");
  const dir = mkdtempSync(join(tmpdir(), "spore-quorum-"));
  try {
    const file = fixture(dir), reqs = [];
    const r = await runProbe({ db: file, keyFile: join(dir, "never-read.key"), out: join(dir, "out"), sample: 20, sinceHours: 24, maxUsd: 1, perMin: 1e6, until: NOW, bAngle: "isolated", quorumFast: true, fastSize: 4 }, { clientFactory: fakeClient(reqs), print() {} });
    const B = reqs.filter((q) => q.model === "claude-haiku-5-5" && !isBatch(q));
    assert.ok(B.length >= 5 && B.every((q) => sentCoins(q).length <= 4), `${B.length} B requests of at most 4`);
    assert.ok(B.every((q) => sentCoins(q).filter((c) => c.name === "Zorblax").length <= 1), "never two of a card");
    assert.equal(B.flatMap(sentCoins).length, r.sampled, "every sampled coin read by B once");
    assert.match(r.design.bFast, /at most 4/);
    assert.match(readFileSync(join(dir, "out", "quorum.md"), "utf8"), /- B dealt as fast second reads .*A~B \d/);
    const off = await runProbe({ db: file, keyFile: join(dir, "never-read.key"), out: join(dir, "out2"), sample: 20, sinceHours: 24, maxUsd: 1, perMin: 1e6, until: NOW, bAngle: "isolated" }, { clientFactory: fakeClient([]), print() {} });
    assert.equal(off.design.bFast, undefined);
    assert.ok(!readFileSync(join(dir, "out2", "quorum.md"), "utf8").includes("B dealt as"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--quorum-fast's default deals B as production's fast lane picks: a full A request goes as two B requests of half, never all of an A request's coins", () => {
  assert.equal(FAST_SIZE, Math.ceil(QUICK_SIZE / 2));
  // production: the lane picks (pickB, NARRATIVE_BATCH_SIZE = QUICK_SIZE) the moment the first read is answered, again and again
  const waiting = Array.from({ length: QUICK_SIZE }, (_, i) => ({ mint: `m${i}`, group: null, aReq: { n: 1, size: QUICK_SIZE } }));
  const prod = [];
  for (let left = [...waiting]; left.length;) { const p = pickB(left, rng(3), { size: QUICK_SIZE }); prod.push(p.length); left = left.filter((e) => !p.includes(e)); }
  const sample = waiting.map((e, i) => ({ mint: e.mint, createdAt: i }));
  const [plan] = planRounds(sample, new Map(), { round: 48, companions: 0, seed: 1, fast: FAST_SIZE });
  assert.equal(plan.A.length, 1);
  assert.deepEqual(plan.B.map((r) => r.coins.length).sort(), prod.sort(), "the probe's B sizes are production's");
  assert.deepEqual(prod, [QUICK_SIZE / 2, QUICK_SIZE / 2]);
  // a small A request: never all of its coins in one B request (pickB's size - 1), even with a larger --fast-size
  const [small] = planRounds(sample.slice(0, 3), new Map(), { round: 48, companions: 0, seed: 1, fast: FAST_SIZE });
  assert.ok(small.B.every((r) => r.coins.length <= 2) && small.B.flatMap((r) => r.coins).length === 3);
});
