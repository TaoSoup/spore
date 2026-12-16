// Poster roles (lib/posters.mjs, docs/NARRATIVE-PROFILES-SPEC.md 1): stored rows only, a fake index, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Db } from "../lib/db.mjs";
import { Posters, roleOf, parseKnown, KNOWN_FILE, KEEP_S, TICK_MINTS, CATCHUP_PER_TICK, KNOWN_CHECK_MS, CATCHUP_KEY } from "../lib/posters.mjs";

const quiet = { info() {}, warn() {}, error() {} };
const NOW_S = 1_800_000_000;
let seq = 0;
const postId = () => String(1_900_000_000_000_000_000n + BigInt(++seq));

/** A fake index (coins, metadata, launching wallets) over a real in-memory database. */
function world({ on = true, knownFile = null, flag } = {}) {
  const db = new Db(":memory:");
  const clock = { t: NOW_S * 1000 };
  const coins = new Map(), metas = new Map();
  const model = { coins, metaFor: (c) => metas.get(c.mint) ?? null, creatorKey: (c) => c.launcher ?? null };
  let n = 0;
  const coin = ({ post = null, handle = null, launcher = null, twitter, createdAt = NOW_S - 3600, flagged = false, state = "ok", website = null } = {}) => {
    const mint = `M${String(++n).padStart(6, "0")}`;
    coins.set(mint, { mint, createdAt, creator: `curve-${mint}`, launcher });
    const id = post ?? (handle ? postId() : null);
    metas.set(mint, { twitter: twitter !== undefined ? twitter : id ? `https://x.com/${handle ?? "someone"}/status/${id}` : null, website });
    if (id && handle) db.xpostSet({ id, state, handle, text: flagged ? "" : "a post", flagged, fetchedAt: 1, askedAt: 1, recheckAt: 2 });
    return { mint, id };
  };
  const p = new Posters({ db, model, on, knownFile, now: () => clock.t, log: quiet, ...(flag ? { flag } : null) });
  // the catch-up is tested on its own: here it starts as done
  db.kvSet(CATCHUP_KEY, { pos: 0, done: true });
  return { db, model, coins, metas, coin, p, clock, close: () => db.close() };
}
const stats = (db, h) => db.posterStatsGet(h);

test("roleOf: source (5+ wallets, none over half) first, then coin_account and self (every wallet known, 1-2 in all), else unknown", () => {
  assert.equal(roleOf({ coins: 3, deployers: 2, top: 2, own: 3 }), "coin_account");
  assert.equal(roleOf({ coins: 3, deployers: 3, top: 1, own: 3 }), "unknown", "3 wallets all naming the account: not called the coin's own");
  assert.equal(roleOf({ coins: 6, deployers: 6, top: 1, own: 6 }), "source", "six unrelated wallets naming a public person's account and post: a source, not their own coin");
  assert.equal(roleOf({ coins: 4, deployers: 1, top: 1, own: 4, known: 1 }), "unknown", "3 of 4 wallets unknown: not the coin's own account");
  assert.equal(roleOf({ coins: 10, deployers: 1, top: 1, own: 0, known: 1 }), "unknown", "9 of 10 wallets unknown: never 'all from 1 deployer'");
  assert.equal(roleOf({ coins: 3, deployers: 1, top: 3, own: 0, known: 3 }), "self");
  assert.equal(roleOf({ coins: 1, deployers: 1, top: 1, own: 1 }), "coin_account");
  assert.equal(roleOf({ coins: 10, deployers: 5, top: 5, own: 0 }), "source", "exactly half from one wallet still counts");
  assert.equal(roleOf({ coins: 10, deployers: 5, top: 6, own: 0 }), "unknown", "one wallet over half: not a source; 5 wallets: not self either");
  assert.equal(roleOf({ coins: 10, deployers: 4, top: 1, own: 0 }), "unknown", "4 wallets: below the source line");
  assert.equal(roleOf({ coins: 207, deployers: 150, top: 3, own: 2 }), "source");
  assert.equal(roleOf({ coins: 2, deployers: 1, top: 2, own: 0 }), "self");
  assert.equal(roleOf({ coins: 5, deployers: 2, top: 3, own: 1 }), "self");
  assert.equal(roleOf({ coins: 5, deployers: 3, top: 3, own: 0 }), "unknown");
  assert.equal(roleOf({ coins: 1, deployers: 1, top: 1, own: 0 }), "unknown", "one coin tells nothing");
  assert.equal(roleOf({ coins: 3, deployers: 0, top: 0, own: 0 }), "unknown", "no wallet known: not self");
  assert.equal(roleOf({}), "unknown");
});

test("known posters: the repo's file is valid; any bad entry makes the whole list empty with the reason", () => {
  const real = parseKnown(readFileSync(KNOWN_FILE, "utf8"));
  assert.equal(real.error, null);
  assert.ok(real.map.size >= 15);
  assert.deepEqual(real.map.get("elonmusk"), { handle: "elonmusk", label: "Elon Musk", type: "person" });
  const one = (p) => parseKnown(JSON.stringify({ version: 1, posters: [{ handle: "ok_1", label: "Fine", type: "news" }, p] }));
  assert.equal(one({ handle: "Two", label: "  Two\u200b  News ", type: "news" }).map.get("two").label, "Two News", "unseen characters and spaces cleaned");
  for (const [p, why] of [
    [{ handle: "bad-handle", label: "x", type: "news" }, /bad handle/],
    [{ handle: "waytoolonghandle1", label: "x", type: "news" }, /bad handle/],
    [{ handle: "h", label: "", type: "news" }, /1-40/],
    [{ handle: "h", label: "x".repeat(41), type: "news" }, /1-40/],
    [{ handle: "h", label: "x", type: "kol" }, /type must be/],
    [{ handle: "OK_1", label: "x", type: "news" }, /twice/],
  ]) { const r = one(p); assert.equal(r.map.size, 0); assert.match(r.error, why); }
  // no word check: a crude label is kept, a `flag` option is ignored
  const crude = parseKnown(JSON.stringify({ version: 1, posters: [{ handle: "h", label: "shit news", type: "news" }] }), { flag: () => true });
  assert.deepEqual([crude.map.size, crude.error, crude.map.get("h").label], [1, null, "shit news"]);
  assert.match(parseKnown("{").error, /not JSON/);
  assert.match(parseKnown(JSON.stringify({ version: 2, posters: [] })).error, /version: 1/);
});

test("recording: one row per coin with a readable stored post; handle lower case; own account; unreadable posts skipped; a row the old word check blanked is still recorded (its handle is real)", () => {
  const w = world();
  try {
    const a = w.coin({ handle: "ElonMusk", launcher: "W1" });
    const own = w.coin({ handle: "CoinAcct", launcher: "W2" });
    w.metas.get(own.mint).twitter = "https://x.com/coinacct"; w.metas.get(own.mint).website = `https://x.com/CoinAcct/status/${own.id}`;
    const fl = w.coin({ handle: "bad", launcher: "W3", flagged: true });
    const gone = w.coin({ handle: "gone", launcher: "W4", state: "none" });
    const later = w.coin({ post: postId(), launcher: "W5" }); // linked post not stored yet
    const none = w.coin({ launcher: "W6" });
    for (const c of [a, own, fl, gone, later, none]) w.p.note(c.mint);
    assert.equal(w.p.tick(), 3);
    assert.deepEqual(w.db.db.prepare("SELECT mint, handle, post_id, creator, own FROM poster_coins ORDER BY mint").all().map((r) => ({ ...r })), [
      { mint: a.mint, handle: "elonmusk", post_id: a.id, creator: "W1", own: 0 },
      { mint: own.mint, handle: "coinacct", post_id: own.id, creator: "W2", own: 1 },
      { mint: fl.mint, handle: "bad", post_id: fl.id, creator: "W3", own: 0 },
    ].sort((x, y) => (x.mint < y.mint ? -1 : x.mint > y.mint ? 1 : 0)));
    assert.equal(stats(w.db, "elonmusk").shown, "ElonMusk");
    assert.equal(stats(w.db, "coinacct").role, "coin_account");
    assert.ok(stats(w.db, "bad"), "nothing is skipped for its words");
    assert.equal(w.p.stats.flagged, undefined, "no flagged counter");
    // the unreadable post is not looked at again before the retry time, then is once it is stored
    w.db.xpostSet({ id: later.id, state: "ok", handle: "Later", text: "t", flagged: false, fetchedAt: 1, askedAt: 1, recheckAt: 2 });
    w.p.note(later.mint); w.p.tick();
    assert.equal(stats(w.db, "later"), null, "within the retry time");
    w.clock.t += 601_000; w.p.note(later.mint); w.p.tick();
    assert.equal(stats(w.db, "later").coins, 1);
    // a recorded coin is not queued again
    const before = w.p.stats.noted; w.p.note(a.mint); assert.equal(w.p.stats.noted, before);
  } finally { w.close(); }
});

test("roles from counts: source, self, unknown; of() gives the role, the curated label and counts", () => {
  const dir = mkdtempSync(join(tmpdir(), "posters-"));
  const file = join(dir, "known.json");
  writeFileSync(file, JSON.stringify({ version: 1, posters: [{ handle: "elonmusk", label: "Elon Musk", type: "person" }, { handle: "Reuters", label: "Reuters", type: "news" }] }));
  const w = world({ knownFile: file });
  try {
    const p1 = postId(), p2 = postId();
    for (let i = 0; i < 6; i++) w.p.note(w.coin({ post: i < 3 ? p1 : p2, handle: "elonmusk", launcher: `D${i}` }).mint);
    for (let i = 0; i < 3; i++) w.p.note(w.coin({ handle: "dev_guy", launcher: "SAME" }).mint);
    w.p.note(w.coin({ handle: "once", launcher: "X" }).mint);
    w.p.tick();
    assert.deepEqual(w.p.of("ELONMUSK"), { handle: "elonmusk", role: "source", label: "Elon Musk", coins: 6, deployers: 6, posts: 2, narratives: 0, peak24Median: null, peak24N: 0 });
    assert.equal(w.p.of("dev_guy").role, "self");
    assert.equal(w.p.of("dev_guy").label, null);
    assert.equal(w.p.of("once").role, "unknown");
    assert.deepEqual(w.p.of("reuters"), { handle: "Reuters", role: "unknown", label: "Reuters", coins: null, deployers: null, posts: null, narratives: null, peak24Median: null, peak24N: 0 }, "curated, nothing counted yet");
    assert.equal(w.p.of("nobody"), null);
    assert.equal(w.p.of("not a handle"), null);
    // a later coin updates the cached view
    w.p.note(w.coin({ handle: "dev_guy", launcher: "OTHER" }).mint);
    w.p.tick();
    assert.equal(w.p.of("dev_guy").coins, 4);
    assert.equal(w.p.of("dev_guy").deployers, 2);
    // the curated file is re-read when it changes (checked every KNOWN_CHECK_MS)
    writeFileSync(file, JSON.stringify({ version: 1, posters: [{ handle: "dev_guy", label: "Some Dev", type: "person" }] }));
    utimesSync(file, new Date(), new Date(Date.now() + 10_000));
    w.p.tick();
    assert.equal(w.p.of("dev_guy").label, null, "not looked at before the check time");
    w.clock.t += KNOWN_CHECK_MS; w.p.tick();
    assert.equal(w.p.of("dev_guy").label, "Some Dev");
    assert.equal(w.p.of("elonmusk").label, null);
    // a bad file counts as empty
    writeFileSync(file, "{ nope");
    utimesSync(file, new Date(), new Date(Date.now() + 20_000));
    w.clock.t += KNOWN_CHECK_MS; w.p.tick();
    assert.equal(w.p.of("dev_guy").label, null);
    assert.equal(w.p.snapshot().known.error, "not JSON");
  } finally { w.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("incremental passes equal a full recount; the pass is bounded by TICK_MINTS", () => {
  const w = world();
  try {
    const mints = [];
    const handles = ["a1", "b2", "c3"];
    for (let i = 0; i < 260; i++) mints.push(w.coin({ handle: handles[i % 3], launcher: `L${i % 7}`, post: null }).mint);
    for (const m of mints) w.p.note(m);
    assert.equal(w.p.tick(), TICK_MINTS);
    w.p.tick();
    const inc = handles.map((h) => ({ ...stats(w.db, h), updated_at: 0 }));
    // a full recount from poster_coins gives the same rows
    w.db.db.exec("DELETE FROM poster_stats");
    w.db.transaction(() => { for (const h of handles) w.db.posterStatsPut({ handle: h, shown: h, ...(() => { const n = w.db.posterCount(h); return { coins: n.coins, posts: n.posts, deployers: n.deployers, top: n.top, own: n.own, role: roleOf(n), firstAt: n.first, lastAt: n.last }; })(), updatedAt: 0 }); });
    assert.deepEqual(handles.map((h) => ({ ...stats(w.db, h) })), inc);
    assert.equal(inc.reduce((s, r) => s + r.coins, 0), 260);
    assert.equal(inc[0].deployers, 7);
  } finally { w.close(); }
});

test("retention: coins older than 90 days go, a handle's row goes with its last coin and is recounted otherwise", () => {
  const w = world();
  try {
    w.p.note(w.coin({ handle: "old", launcher: "A", createdAt: NOW_S - KEEP_S - 10 }).mint);
    w.p.note(w.coin({ handle: "mixed", launcher: "A", createdAt: NOW_S - KEEP_S - 10 }).mint);
    w.p.note(w.coin({ handle: "mixed", launcher: "B", createdAt: NOW_S - 100 }).mint);
    w.p.note(w.coin({ handle: "mixed", launcher: "B", createdAt: NOW_S - 50 }).mint);
    w.p.tick();
    assert.equal(stats(w.db, "old"), null, "the first pass trims: the old coin went in the same pass");
    assert.equal(stats(w.db, "mixed").coins, 2);
    assert.equal(stats(w.db, "mixed").role, "self");
    assert.equal(w.p.stats.trimmed, 2);
  } finally { w.close(); }
});

test("catch-up: every coin of the index once, CATCHUP_PER_TICK a pass, where it got to kept in kv", () => {
  const w = world();
  try {
    w.db.kvSet(CATCHUP_KEY, null);
    w.db.db.exec(`DELETE FROM kv WHERE key = '${CATCHUP_KEY}'`);
    for (let i = 0; i < CATCHUP_PER_TICK + 20; i++) w.coin(i % 2 ? { handle: "src", launcher: `W${i}` } : { launcher: `W${i}` });
    w.p.tick();
    assert.equal(stats(w.db, "src").coins, CATCHUP_PER_TICK / 2);
    assert.deepEqual(w.db.kvGet(CATCHUP_KEY), { pos: CATCHUP_PER_TICK, done: false });
    // a restart goes on from there
    const p2 = new Posters({ db: w.db, model: w.model, knownFile: null, now: () => w.clock.t, log: quiet });
    p2.tick();
    assert.equal(stats(w.db, "src").coins, (CATCHUP_PER_TICK + 20) / 2);
    assert.deepEqual(w.db.kvGet(CATCHUP_KEY), { pos: CATCHUP_PER_TICK + 20, done: true });
    assert.equal(stats(w.db, "src").role, "source");
    assert.equal(p2.snapshot().catchup.done, true);
  } finally { w.close(); }
});

test("off: nothing queued, nothing written, of() null", () => {
  const w = world({ on: false });
  try {
    const c = w.coin({ handle: "elonmusk", launcher: "A" });
    w.p.note(c.mint);
    assert.equal(w.p.tick(), 0);
    assert.equal(w.p.of("elonmusk"), null);
    assert.deepEqual(w.p.snapshot(), { on: false });
    assert.equal(w.db.posterCounts().coins, 0);
  } finally { w.close(); }
});

test("roles from stored rows: a public person's account named by many wallets is a source; unknown wallets never make 'self'", () => {
  const w = world();
  try {
    // six unrelated wallets: twitter = the person's account, website = the person's post
    const id = postId();
    w.db.xpostSet({ id, state: "ok", handle: "SomeCeleb", text: "a post", flagged: false, fetchedAt: 1, askedAt: 1, recheckAt: 2 });
    for (let i = 0; i < 6; i++) { const { mint } = w.coin({ twitter: "https://x.com/SomeCeleb", website: `https://x.com/SomeCeleb/status/${id}`, launcher: `W${i}` }); w.p.note(mint); }
    // one known wallet, nine coins whose wallet is not known
    const id2 = postId();
    w.db.xpostSet({ id: id2, state: "ok", handle: "half_known", text: "a post", flagged: false, fetchedAt: 1, askedAt: 1, recheckAt: 2 });
    for (let i = 0; i < 10; i++) { const { mint } = w.coin({ post: id2, handle: null, twitter: `https://x.com/half_known/status/${id2}`, launcher: i === 0 ? "W0" : null }); w.p.note(mint); }
    w.coins.forEach((c) => { if (!c.launcher) c.creator = null; });
    w.p.tick();
    const celeb = stats(w.db, "someceleb");
    assert.deepEqual([celeb.coins, celeb.deployers, celeb.own_coins, celeb.role], [6, 6, 6, "source"]);
    const half = stats(w.db, "half_known");
    assert.deepEqual([half.coins, half.deployers, half.role], [10, 1, "unknown"]);
    assert.equal(w.db.posterCount("half_known").known, 1);
  } finally { w.close(); }
});

test("rules recheck: rows written under older role rules are recounted once, then never again", () => {
  const w = world();
  try {
    const id = postId();
    w.db.xpostSet({ id, state: "ok", handle: "celeb2", text: "a post", flagged: false, fetchedAt: 1, askedAt: 1, recheckAt: 2 });
    for (let i = 0; i < 6; i++) { const { mint } = w.coin({ twitter: "https://x.com/celeb2", website: `https://x.com/celeb2/status/${id}`, launcher: `W${i}` }); w.p.note(mint); }
    w.p.tick();
    // as an older version stored it
    const r = stats(w.db, "celeb2");
    w.db.posterStatsPut({ handle: "celeb2", shown: r.shown, coins: r.coins, posts: r.posts, deployers: r.deployers, top: r.top_deployer_coins, own: r.own_coins, role: "coin_account", firstAt: r.first_at, lastAt: r.last_at, updatedAt: 0 });
    w.db.kvSet("posters_rules", null);
    const p2 = new Posters({ db: w.db, model: w.model, knownFile: null, now: () => w.clock.t, log: quiet });
    p2.tick();
    assert.equal(stats(w.db, "celeb2").role, "source");
    assert.equal(w.db.kvGet("posters_rules").done, true);
    const before = p2.stats.recounts;
    p2.tick();
    assert.equal(p2.stats.recounts, before, "nothing left to recheck");
  } finally { w.close(); }
});
