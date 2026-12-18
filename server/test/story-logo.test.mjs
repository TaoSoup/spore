// STORY_LOGO (lib/story-logo.mjs + lib/story-index.mjs): logo links in the story index. A real Db in memory, thumbnails
// as PNG bytes in a map (or hashes laid into the address cache), a fake clock, deferred chunks drained by hand. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { StoryIndex, undoJoins } from "../lib/story-index.mjs";
import { LogoLinks, BUDGET_MS } from "../lib/story-logo.mjs";
import { phashOf, hamming, logoRefs, urlKey, padOf } from "../lib/logo-hash.mjs";
import { encodePng, decodePng } from "../lib/png.mjs";
import { parseArgs as undoArgs } from "../scripts/story-undo.mjs";
import { loadConfig } from "../lib/config.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const quiet = { info() {}, warn() {}, error() {}, log() {} };
const B = "123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const mk = (i, end = "pump") => `Mint${B[i % 33]}${B[Math.floor(i / 33) % 33]}${B[Math.floor(i / 1089) % 33]}${"x".repeat(33 - end.length)}${end}`;
const T0 = 1_800_000_000_000;

/** A 64 x 64 RGBA picture of random 8 px blocks (seeded): different seeds give far-apart hashes. */
function picture(seed, { blank = false } = {}) {
  const rgba = new Uint8Array(64 * 64 * 4);
  let s = seed * 2654435761 >>> 0;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const blocks = Array.from({ length: 64 }, () => [rnd() * 255, rnd() * 255, rnd() * 255]);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const i = (y * 64 + x) * 4, b = blocks[(y >> 3) * 8 + (x >> 3)];
    rgba[i] = blank ? 200 : b[0]; rgba[i + 1] = blank ? 200 : b[1]; rgba[i + 2] = blank ? 200 : b[2]; rgba[i + 3] = 255;
  }
  return encodePng(rgba, 64, 64);
}

function world({ logo = { mode: "on" }, db = null } = {}) {
  db ??= new Db(":memory:");
  db.ensureCoinFile();
  const clock = { t: T0 };
  const thumbs = new Map(), posts = new Map();
  const P = { look: (id) => ({ state: "ok", text: posts.get(id) ?? "", handle: "h" }), linkOf: () => ({ state: "none", kind: null, toId: null, host: null }) };
  const deferred = [];
  const ix = new StoryIndex({ db, fileOf: (m) => db.coinFileGet(m), posts: P, thumbOf: (u) => thumbs.get(u) ?? null, cfg: { logo }, now: () => clock.t, log: quiet, defer: (fn) => deferred.push(fn) });
  ix.start();
  const drain = () => { for (let i = 0; i < 10_000 && deferred.length; i++) deferred.shift()(); };
  drain();
  const launch = (i, { mint = mk(i), symbol = `C${B[i % 33]}${B[Math.floor(i / 33) % 33]}`, image = null, post = null, creator = `creator${i}`, name = `Coin ${i}` } = {}) => {
    ix.launched({ mint, creator, symbol, timestamp: Math.floor(clock.t / 1000) }, "sol");
    const row = { mint, kind: "sol", seen_at: clock.t, created_at: Math.floor(clock.t / 1000), uri: null, name, symbol, description: null, twitter: post ? `https://x.com/h/status/${post}` : null, website: null, telegram: null, image, post_id: post, details_at: clock.t, state: "ok", error: null, tries: 1 };
    db.coinFilePutMany([row]);
    ix.onWords(row); drain();
    clock.t += 1000;
    return mint;
  };
  const flush = () => { for (let i = 0; i < 100 && (ix.ops.length || ix.dirty.size); i++) ix.flush(); };
  const member = (m) => { flush(); return db.sxMember(m); };
  const joins = (where = "1=1", ...a) => { flush(); return db.db.prepare(`SELECT * FROM sx_joins WHERE ${where} ORDER BY id`).all(...a); };
  /** Lays a known hash on an address (as if a coin of it was hashed): exact control of distances. */
  const hashAs = (url, hash, sd = 60) => ix.logo.urlHash.set(url, { hash, sd });
  return { db, ix, clock, thumbs, posts, launch, drain, flush, member, joins, hashAs };
}

test("pure: pHash is stable, far for different pictures, blank has no spread; refs and address keys", () => {
  const a = decodePng(picture(1)), b = decodePng(picture(2)), z = decodePng(picture(3, { blank: true }));
  const ha = phashOf(a.rgba, a.w, a.h), hb = phashOf(b.rgba, b.w, b.h);
  assert.match(ha.hash, /^[0-9a-f]{16}$/);
  assert.deepEqual(phashOf(a.rgba, a.w, a.h), ha);
  assert.ok(hamming(ha.hash, hb.hash) > 12, `far apart: ${hamming(ha.hash, hb.hash)}`);
  assert.equal(hamming(ha.hash, ha.hash), 0);
  assert.equal(hamming("000000000000000f", "0000000000000000"), 4);
  assert.ok(ha.sd >= 8);
  assert.equal(phashOf(z.rgba, z.w, z.h).sd, 0);
  const m = mk(7);
  assert.deepEqual(logoRefs(`https://edge.uxento.io/image/${m}`, mk(8)).mints, [m]);
  assert.deepEqual(logoRefs(`https://edge.uxento.io/image/${m}`, m).mints, [], "its own mint is no link");
  assert.deepEqual(logoRefs(`https://axiom-sol-v2.sfo3.cdn.digitaloceanspaces.com/${m}.webp`).mints, [m]);
  const cid = "bafkreibm3wy4sz2gcw4hyvmeuhv3o3jyyjzltwbbya4kt6wunljeijqr5a";
  assert.deepEqual(logoRefs(`https://image.solanatracker.io/proxy?url=${encodeURIComponent(`https://ipfs-forward.solanatracker.io/ipfs/${cid}`)}`).inner, [`ipfs:${cid}`]);
  assert.equal(urlKey(`https://ipfs.io/ipfs/${cid}`), `ipfs:${cid}`);
  assert.equal(urlKey(`https://gateway.pinata.cloud/ipfs/${cid}`), `ipfs:${cid}`);
  assert.equal(urlKey("https://j7m.io/images/524f944c48b94a92"), "j7m.io/images/524f944c48b94a92");
  assert.equal(padOf(mk(1)), "pump"); assert.equal(padOf(mk(1, "bonk")), "bonk"); assert.equal(padOf("So11111111111111111111111111111111111111112"), "other");
});

test("off: nothing built (no logo health, no sx_logos table); config defaults and bounds", () => {
  const db = new Db(":memory:"); db.ensureCoinFile();
  const ix = new StoryIndex({ db, fileOf: () => null, cfg: {}, log: quiet, defer: () => {} });
  assert.equal(ix.logo, null);
  assert.equal("logo" in ix.snapshot(), false);
  assert.equal(ix.snapshot().joinsByRule.logo_hash, undefined);
  assert.equal(db.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name = 'sx_logos'").get().n, 0);
  const dir = mkdtempSync(join(tmpdir(), "logo-cfg-"));
  try {
    const base = { RPC_URL: "https://rpc.example", DATA_DIR: dir };
    assert.deepEqual(loadConfig(base, { here: dir }).storyLogo, { mode: "off", maxDist: 0, waitS: 20, hours: 72 });
    assert.deepEqual(loadConfig({ ...base, STORY_LOGO: "shadow", STORY_LOGO_MAX_DIST: "4", STORY_LOGO_WAIT_S: "5", STORY_LOGO_HOURS: "24" }, { here: dir }).storyLogo, { mode: "shadow", maxDist: 4, waitS: 5, hours: 24 });
    assert.throws(() => loadConfig({ ...base, STORY_LOGO: "shadow", STORY_LOGO_MAX_DIST: "5" }, { here: dir }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(undoArgs(["--db", "x", "--rule", "logo_hash"]).rule, "logo_hash");
});

test("A logo_url (on): a logo naming another coin's mint joins its story; an anchor in no story starts one (logo_start)", () => {
  const w = world({ logo: { mode: "on", waitS: 0 } }); // no thumbnails here: nothing waits for a hash
  const otig = w.launch(1, { image: "https://ipfs.io/ipfs/QmOtig", post: "1900000000000000001" });
  const pig = w.launch(2, { image: `https://edge.uxento.io/image/${otig}` });
  const s = w.member(otig).story_id;
  assert.deepEqual([w.member(pig).story_id, w.member(pig).rule], [s, "logo_url"]);
  const j = w.joins("mint = ? AND kind = 'join'", pig)[0];
  const ev = JSON.parse(j.evidence);
  assert.equal(ev.anchor, otig); assert.equal(ev.names, otig); assert.equal(j.via_join, w.member(otig).join_id);
  // an anchor in no story (no post): the anchor starts one
  const a = w.launch(3, { image: "https://ipfs.io/ipfs/QmA" });
  assert.equal(w.member(a), null);
  const b = w.launch(4, { image: `https://image.solanatracker.io/proxy?url=${encodeURIComponent("https://ipfs.io/ipfs/QmA")}` });
  assert.equal(w.member(a).rule, "logo_start");
  assert.deepEqual([w.member(b).rule, w.member(b).story_id], ["logo_url", w.member(a).story_id]);
  assert.equal(w.db.sxStory(w.member(a).story_id).start_rule, "logo_start");
  const h = w.ix.snapshot().logo;
  assert.deepEqual([h.mode, h.urlJoins, h.starts], ["on", 2, 1]);
  assert.equal(w.ix.snapshot().joinsByRule.logo_url, 2);
  w.ix.stop();
});

test("A shadow: candidate rows with would_join, nothing moves; counted as would-joins", () => {
  const w = world({ logo: { mode: "shadow" } });
  const otig = w.launch(1, { image: "https://ipfs.io/ipfs/QmOtig", post: "1900000000000000001" });
  const pig = w.launch(2, { image: `https://edge.uxento.io/image/${otig}` });
  const chud = w.launch(3, { image: `https://edge.uxento.io/image/${otig}`, post: "1900000000000000002" });
  assert.equal(w.member(pig), null, "shadow moves nothing");
  assert.equal(w.member(chud).rule, "start");
  const rows = w.joins("rule = 'logo_url'");
  assert.deepEqual(rows.map((r) => [r.mint, r.kind, r.would_join, r.story_id]), [[pig, "candidate", 1, w.member(otig).story_id], [chud, "candidate", 1, w.member(otig).story_id]], "on puts the logo link before a start of its own");
  assert.equal(w.ix.snapshot().logo.urlJoins, 2);
  w.ix.stop();
});

test("B logo_hash (on): the same picture under another name and creator joins; the hash computed from the thumbnail", () => {
  const w = world();
  const png = picture(11);
  w.thumbs.set("https://ipfs.io/ipfs/QmOtig", png); w.thumbs.set("https://ipfs.io/ipfs/QmPigis", png);
  const otig = w.launch(1, { image: "https://ipfs.io/ipfs/QmOtig", post: "1900000000000000001", symbol: "OTIG" });
  w.drain();
  const pigis = w.launch(2, { image: "https://ipfs.io/ipfs/QmPigis", symbol: "PIGIS" });
  w.drain();
  assert.deepEqual([w.member(pigis)?.rule, w.member(pigis)?.story_id], ["logo_hash", w.member(otig).story_id]);
  const ev = JSON.parse(w.joins("mint = ? AND kind = 'join'", pigis)[0].evidence);
  assert.equal(ev.distance, 0); assert.equal(ev.hash, ev.anchorHash);
  const h = w.ix.snapshot().logo;
  assert.equal(h.hashJoins, 1); assert.ok(h.hashed >= 2);
  w.flush();
  assert.equal(w.db.db.prepare("SELECT linked FROM sx_logos WHERE mint = ?").get(pigis).linked, 1);
  w.ix.stop();
});

test("B guards: same creator, junk (10 tickers / <= 3 creators), near-blank and a default picture never link", () => {
  const w = world();
  const H = "0123456789abcdef";
  // same creator
  w.hashAs("https://x.io/a1.png", H); w.hashAs("https://x.io/a2.png", H);
  w.launch(1, { image: "https://x.io/a1.png", creator: "dev" });
  const b = w.launch(2, { image: "https://x.io/a2.png", creator: "dev" });
  w.drain();
  assert.equal(w.member(b), null);
  assert.equal(w.ix.snapshot().logo.refusedSameCreator, 1);
  // junk: one picture under 10 tickers from 2 creators
  const J = "fedcba9876543210";
  for (let i = 0; i < 10; i++) { w.hashAs(`https://x.io/j${i}.png`, J); w.launch(20 + i, { image: `https://x.io/j${i}.png`, creator: i % 2 ? "bot1" : "bot2", symbol: `J${B[i]}X` }); }
  w.hashAs("https://x.io/j99.png", J);
  const late = w.launch(40, { image: "https://x.io/j99.png", creator: "someone", symbol: "JUNKY" });
  w.drain();
  assert.equal(w.member(late), null);
  assert.ok(w.ix.snapshot().logo.refusedJunk >= 1);
  // near-blank
  w.hashAs("https://x.io/b1.png", "1111111111111111", 3); w.hashAs("https://x.io/b2.png", "1111111111111111", 3);
  w.launch(50, { image: "https://x.io/b1.png" });
  const b2 = w.launch(51, { image: "https://x.io/b2.png" });
  assert.equal(w.member(b2), null);
  // default: one address on two launchpads under 3 tickers
  const D = "2222222222222222", url = "https://pad.example/default.png";
  w.hashAs(url, D);
  w.launch(60, { image: url, symbol: "AAA" });
  w.launch(61, { mint: mk(61, "bonk"), image: url, symbol: "BBB" });
  const d3 = w.launch(62, { image: url, symbol: "CCC" });
  assert.equal(w.member(d3), null);
  assert.ok(w.ix.snapshot().logo.refusedDefault >= 1);
  w.ix.stop();
});

test("no chaining: with max distance 4, A~B and B~C but A!~C: C does not join through B", () => {
  const w = world({ logo: { mode: "on", maxDist: 4 } });
  w.hashAs("https://x.io/A.png", "0000000000000000"); w.hashAs("https://x.io/B.png", "000000000000000f"); w.hashAs("https://x.io/C.png", "00000000000000ff");
  const a = w.launch(1, { image: "https://x.io/A.png", post: "1900000000000000001" });
  const b = w.launch(2, { image: "https://x.io/B.png" });
  const c = w.launch(3, { image: "https://x.io/C.png" });
  w.drain();
  assert.equal(w.member(b).rule, "logo_hash");
  assert.equal(w.member(c), null);
  assert.equal(w.ix.snapshot().logo.refusedChain, 1);
  // but D within 4 of A joins A directly
  w.hashAs("https://x.io/D.png", "0000000000000f00");
  const d = w.launch(4, { image: "https://x.io/D.png" });
  assert.equal(w.member(d).story_id, w.member(a).story_id);
  // A: a logo naming a coin linked by its logo is no link either
  const e = w.launch(5, { image: `https://edge.uxento.io/image/${b}` });
  assert.equal(w.member(e), null);
  w.ix.stop();
});

test("pending: a thumbnail made after the launch is hashed when it lands; on waits before starting a story of its own", () => {
  const w = world({ logo: { mode: "on", waitS: 20 } });
  const png = picture(21);
  w.thumbs.set("https://ipfs.io/ipfs/QmFirst", png);
  const first = w.launch(1, { image: "https://ipfs.io/ipfs/QmFirst", post: "1900000000000000001" });
  w.drain();
  // no thumbnail yet: no post -> nothing until it lands
  const second = w.launch(2, { image: "https://ipfs.io/ipfs/QmSecond" });
  w.drain();
  assert.equal(w.member(second), null);
  assert.equal(w.ix.snapshot().logo.pending.thumb, 1);
  w.thumbs.set("https://ipfs.io/ipfs/QmSecond", png);
  w.ix.onThumb("https://ipfs.io/ipfs/QmSecond", 64); w.drain();
  assert.equal(w.member(second).story_id, w.member(first).story_id);
  // with a post of its own: waits for the hash, then joins instead of starting
  const third = w.launch(3, { image: "https://ipfs.io/ipfs/QmThird", post: "1900000000000000003" });
  w.drain();
  assert.equal(w.member(third), null, "waiting");
  assert.equal(w.ix.snapshot().logo.pending.waiting, 1);
  w.thumbs.set("https://ipfs.io/ipfs/QmThird", png);
  w.ix.onThumb("https://ipfs.io/ipfs/QmThird", 64); w.drain();
  assert.deepEqual([w.member(third).rule, w.member(third).story_id], ["logo_hash", w.member(first).story_id]);
  // the wait runs out: it starts its own story
  const fourth = w.launch(4, { image: "https://ipfs.io/ipfs/QmFourth", post: "1900000000000000004" });
  w.drain();
  assert.equal(w.member(fourth), null);
  w.clock.t += 21_000; w.ix.tick(); w.drain();
  assert.equal(w.member(fourth).rule, "start");
  assert.equal(w.ix.snapshot().logo.waitExpired, 1);
  w.ix.stop();
});

test("an earlier coin's hash landing late: the later unlinked coin is decided again and joins it", () => {
  const w = world();
  const png = picture(31);
  const a = w.launch(1, { image: "https://ipfs.io/ipfs/QmA1", post: "1900000000000000001" });
  w.thumbs.set("https://ipfs.io/ipfs/QmB1", png);
  const b = w.launch(2, { image: "https://ipfs.io/ipfs/QmB1" });
  w.drain();
  assert.equal(w.member(b), null);
  w.thumbs.set("https://ipfs.io/ipfs/QmA1", png);
  w.ix.onThumb("https://ipfs.io/ipfs/QmA1", 64); w.drain();
  assert.equal(w.member(b).story_id, w.member(a).story_id);
  w.ix.stop();
});

test("bridge (on): a coin already in another story by a post logs a bridge, never moves", () => {
  const w = world();
  w.hashAs("https://x.io/p1.png", "3333333333333333"); w.hashAs("https://x.io/p2.png", "3333333333333333");
  const a = w.launch(1, { image: "https://x.io/p1.png", post: "1900000000000000001" });
  w.launch(2, { post: "1900000000000000002" });
  const c = w.launch(3, { image: "https://x.io/p2.png", post: "1900000000000000002" });
  assert.equal(w.member(c).rule, "post");
  const br = w.joins("mint = ? AND kind = 'bridge'", c);
  assert.deepEqual(br.map((r) => [r.rule, r.story_id]), [["logo_hash", w.member(a).story_id]]);
  w.ix.stop();
});

test("undo: a logo join undone leaves the story and may anchor again; undoing logo_start cascades to its joiners", () => {
  const w = world();
  w.hashAs("https://x.io/u1.png", "4444444444444444"); w.hashAs("https://x.io/u2.png", "4444444444444444");
  const a = w.launch(1, { image: "https://x.io/u1.png" });
  const b = w.launch(2, { image: "https://x.io/u2.png" });
  w.drain(); w.flush();
  assert.equal(w.member(a).rule, "logo_start"); assert.equal(w.member(b).rule, "logo_hash");
  const dry = undoJoins(w.db, { rule: "logo_start" });
  assert.deepEqual([dry.rows, dry.cascade, dry.applied], [1, 1, false]);
  const r = undoJoins(w.db, { rule: "logo_start", apply: true, now: w.clock.t });
  assert.equal(r.applied, true);
  assert.equal(w.db.sxMember(a), null); assert.equal(w.db.sxMember(b), null);
  assert.equal(w.db.db.prepare("SELECT linked FROM sx_logos WHERE mint = ?").get(b).linked, 0);
  w.ix.stop();
});

test("restart: sx_logos is read back, so a coin launched after a restart links to one from before", () => {
  const dir = mkdtempSync(join(tmpdir(), "logo-db-"));
  try {
    const file = join(dir, "s.sqlite");
    const w1 = world({ db: new Db(file) });
    w1.hashAs("https://x.io/r1.png", "5555555555555555");
    const a = w1.launch(1, { image: "https://x.io/r1.png", post: "1900000000000000001" });
    w1.drain(); w1.flush(); w1.ix.stop(); w1.db.close();
    const w2 = world({ db: new Db(file) });
    w2.clock.t = w1.clock.t + 60_000;
    assert.equal(w2.ix.snapshot().logo.loaded, 1);
    w2.hashAs("https://x.io/r2.png", "5555555555555555");
    const b = w2.launch(2, { image: "https://x.io/r2.png" });
    w2.drain();
    assert.equal(w2.member(b).story_id, w2.member(a).story_id);
    w2.ix.stop(); w2.db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("hashing is bounded per chunk: 300 waiting thumbnails take several chunks, each about BUDGET_MS", () => {
  const deferred = [];
  const pics = Array.from({ length: 300 }, (_, i) => picture(1000 + i));
  const L = new LogoLinks({ cfg: { mode: "shadow" }, thumbOf: (u) => pics[Number(u.split("/").pop())], defer: (fn) => deferred.push(fn), now: () => T0, log: quiet });
  for (let i = 0; i < 300; i++) L.see(mk(i), { at: T0 + i, creator: `c${i}`, ticker: `T${i}`, url: `https://x.io/${i}` });
  let chunks = 0;
  while (deferred.length) { deferred.shift()(); chunks++; }
  const s = L.snapshot();
  assert.equal(s.hashed, 300);
  assert.ok(chunks > 1, `chunks ${chunks}`);
  assert.ok(s.hashMsMax < BUDGET_MS + 20, `longest chunk ${s.hashMsMax} ms`);
});

test("async thumbnail reads (the live server): read off the loop, at most READ_MAX at once, then hashed and decided", async () => {
  const w = world();
  const png = picture(41);
  let inFlight = 0, most = 0;
  w.ix.logo.thumbOf = (u) => { const b = w.thumbs.get(u) ?? null; inFlight++; most = Math.max(most, inFlight); return new Promise((r) => setImmediate(() => { inFlight--; r(b); })); };
  for (let i = 0; i < 20; i++) w.thumbs.set(`https://ipfs.io/ipfs/QmAs${i}`, png);
  const first = w.launch(1, { image: "https://ipfs.io/ipfs/QmAs0", post: "1900000000000000001" });
  const rest = [];
  for (let i = 1; i < 20; i++) rest.push(w.launch(10 + i, { image: `https://ipfs.io/ipfs/QmAs${i}` }));
  for (let k = 0; k < 50; k++) { w.drain(); await new Promise((r) => setImmediate(r)); }
  assert.ok(most <= 8, `reads at once ${most}`);
  assert.equal(w.ix.snapshot().logo.hashed, 20);
  // the first came on disk before its story was started? it waited (on), then all joined one story
  const sid = w.member(first).story_id;
  assert.ok(rest.every((m) => w.member(m)?.story_id === sid));
  w.ix.stop();
});

test("A refused by chaining still tries B: a logo naming a logo-linked coin joins by the same picture", () => {
  const w = world({ logo: { mode: "on", waitS: 0 } });
  const H = "6666666666666666";
  w.hashAs("https://x.io/o.png", H);
  const otig = w.launch(1, { image: "https://x.io/o.png", post: "1900000000000000001" });
  const pig = w.launch(2, { image: `https://edge.uxento.io/image/${otig}` }); // A: names Otig
  w.hashAs(`https://edge.uxento.io/image/${pig}`, H);
  const opig = w.launch(3, { image: `https://edge.uxento.io/image/${pig}` }); // names Pig (linked): A refused, B finds Otig
  assert.equal(w.member(pig).rule, "logo_url");
  assert.deepEqual([w.member(opig)?.rule, w.member(opig)?.story_id], ["logo_hash", w.member(otig).story_id]);
  w.ix.stop();
});

test("scripts: logo-sample picks would-join rows beside their anchors; logo-replay links the copies of one picture", async () => {
  const { sample } = await import("../scripts/logo-sample.mjs");
  const { replay, groups } = await import("../scripts/logo-replay.mjs");
  const w = world({ logo: { mode: "shadow" } });
  w.hashAs("https://x.io/s1.png", "7777777777777777"); w.hashAs("https://x.io/s2.png", "7777777777777777");
  const a = w.launch(1, { image: "https://x.io/s1.png", name: "Otig", post: "1900000000000000001" });
  const b = w.launch(2, { image: "https://x.io/s2.png", name: "Pigis" });
  w.drain(); w.flush();
  const rep = sample(w.db.db, { n: 5, imgDir: "/img" });
  assert.equal(rep.rows.length, 1);
  assert.deepEqual([rep.rows[0].coin.mint, rep.rows[0].anchor.mint, rep.rows[0].rule], [b, a, "logo_hash"]);
  assert.match(rep.rows[0].coin.thumb, /\.w64\.png$/);
  w.ix.stop();
  // the replay over a list of launches, thumbnails from a folder (here none: A links only)
  const list = [
    { mint: mk(1), at: T0, name: "Otig", symbol: "Otig", url: "https://j7m.io/images/abc", creator: "c1", post: null },
    { mint: mk(2), at: T0 + 1000, name: "Pig", symbol: "Pig", url: `https://edge.uxento.io/image/${mk(1)}`, creator: "c2", post: null },
    { mint: mk(3), at: T0 + 2000, name: "Chud Pigger", symbol: "Pigger", url: `https://image.solanatracker.io/proxy?url=${encodeURIComponent("https://j7m.io/images/abc")}`, creator: "c3", post: null },
  ];
  const r = replay({ list, imgDir: join(tmpdir(), "no-such-img-dir") });
  assert.deepEqual(r.c.links, { logo_url: 2, logo_hash: 0 });
  assert.deepEqual(r.c.urlKinds, { names: 1, wraps: 1 });
  const g = groups({ ...r, list });
  assert.deepEqual(g.pig.map((x) => x.joins?.how ?? null), [null, "names its mint", "wraps its logo"]);
});

test("seed: an empty sx_logos is seeded once from coin_file (thumbnails on disk): counts junk at once, never decides; waits while writes are behind", () => {
  const db = new Db(":memory:"); db.ensureCoinFile();
  const png = picture(51), thumbs = new Map();
  const rows = [];
  for (let i = 0; i < 10; i++) { const url = `https://x.io/junk${i}.png`; thumbs.set(url, png); rows.push({ mint: mk(100 + i), kind: "sol", seen_at: T0 - 3_600_000 + i, created_at: null, uri: null, name: `J${i}`, symbol: `JK${B[i]}`, description: null, twitter: null, website: null, telegram: null, image: url, post_id: null, details_at: null, state: "ok", error: null, tries: 1 }); }
  db.coinFilePutMany(rows);
  const deferred = [];
  let busy = true;
  const L = new LogoLinks({ cfg: { mode: "on" }, db, thumbOf: (u) => thumbs.get(u) ?? null, busy: () => busy, now: () => T0, defer: (fn) => deferred.push(fn), log: quiet });
  L.start();
  while (deferred.length) deferred.shift()();
  assert.equal(L.snapshot().seeded, 0, "the seed waits while writes are behind");
  busy = false;
  L.stop(); // its retry timer
  const decided = [];
  const L2 = new LogoLinks({ cfg: { mode: "on" }, db, thumbOf: (u) => thumbs.get(u) ?? null, onHashed: (m) => decided.push(...m), now: () => T0, defer: (fn) => deferred.push(fn), log: quiet });
  L2.start();
  while (deferred.length) deferred.shift()();
  const s = L2.snapshot();
  assert.deepEqual([s.seeded, s.hashed, decided.length], [10, 10, 0]);
  // a live coin with the same picture: junk at once (10 tickers, no known creator)
  thumbs.set("https://x.io/live.png", png);
  L2.see(mk(200), { at: T0, creator: "someone", ticker: "LIVE", url: "https://x.io/live.png" });
  while (deferred.length) deferred.shift()();
  assert.deepEqual(decided, [mk(200)]);
  assert.equal(L2.match(mk(200)).refused, "junk");
  L2.stop();
});

// ---- review Dec 18 fixes

/** One script run in shadow and in on: shadow's would_join rows must be the joins on makes. */
function wouldVsOn(mode) {
  const w = world({ logo: { mode, waitS: 20 } });
  const png = picture(51);
  w.thumbs.set("https://ipfs.io/ipfs/QmW0", png);
  const first = w.launch(1, { image: "https://ipfs.io/ipfs/QmW0", post: "1900000000000000001" });
  w.drain();
  // hash lands 5 s after it started alone (inside the wait on gives): on joins, shadow would
  const soon = w.launch(2, { image: "https://ipfs.io/ipfs/QmW1", post: "1900000000000000002" });
  w.drain();
  w.clock.t += 5_000; w.thumbs.set("https://ipfs.io/ipfs/QmW1", png); w.ix.onThumb("https://ipfs.io/ipfs/QmW1", 64); w.drain();
  // hash lands 60 s after (the wait ran out): on starts its own story then bridges; shadow would NOT
  const late = w.launch(3, { image: "https://ipfs.io/ipfs/QmW2", post: "1900000000000000003" });
  w.drain();
  w.clock.t += 21_000; w.ix.tick(); w.drain();
  w.clock.t += 39_000; w.thumbs.set("https://ipfs.io/ipfs/QmW2", png); w.ix.onThumb("https://ipfs.io/ipfs/QmW2", 64); w.drain();
  return { w, first, soon, late };
}

test("review #1: shadow would_join agrees with on (a hash landing after the wait is a bridge in on, so no would-join)", () => {
  const on = wouldVsOn("on");
  const onJoined = [on.soon, on.late].filter((m) => on.w.member(m)?.rule === "logo_hash");
  assert.deepEqual(onJoined, [on.soon]);
  assert.equal(on.w.member(on.late).rule, "start");
  assert.equal(on.w.joins("mint = ? AND kind = 'bridge' AND rule = 'logo_hash'", on.late).length, 1);
  const sh = wouldVsOn("shadow");
  const would = sh.w.joins("kind = 'candidate' AND rule = 'logo_hash' AND would_join = 1").map((r) => r.mint);
  assert.deepEqual(would, [sh.soon]);
  assert.equal(sh.w.joins("mint = ? AND kind = 'candidate' AND rule = 'logo_hash'", sh.late)[0].would_join, 0);
  assert.equal(sh.w.ix.snapshot().logo.hashJoins, on.w.ix.snapshot().logo.hashJoins);
  on.w.ix.stop(); sh.w.ix.stop();
});

test("review #2: undo on the live index unlinks in memory too: an undone coin anchors again, no chain refusal", () => {
  const w = world();
  w.hashAs("https://x.io/v1.png", "6666666666666666"); w.hashAs("https://x.io/v2.png", "6666666666666666");
  const a = w.launch(1, { image: "https://x.io/v1.png", post: "1900000000000000001" });
  const b = w.launch(2, { image: "https://x.io/v2.png" });
  w.drain();
  assert.equal(w.member(b).rule, "logo_hash");
  assert.equal(w.ix.logo.get(b).linked, true);
  const r = w.ix.undo({ rule: "logo_hash" });
  assert.equal(r.applied, true);
  assert.equal(w.ix.logo.get(b).linked, false, "the running index forgets the link");
  assert.equal(w.ix.snapshot().logo.unlinked, 1);
  // a logo naming b: before the fix refused as a chain; now b anchors (starting a story of its own)
  const c = w.launch(3, { image: `https://edge.uxento.io/image/${b}` });
  w.drain();
  assert.equal(w.member(c).rule, "logo_url");
  assert.equal(w.member(b).rule, "logo_start");
  assert.equal(w.ix.snapshot().logo.refusedChain, 0);
  assert.ok(a);
  w.ix.stop();
});

test("review #3: a thumbnail written while its read is in flight is read again at once (no 30 min wait)", async () => {
  const w = world();
  const png = picture(61);
  // the read sees the disk as it was when it started, answers on a later turn
  w.ix.logo.thumbOf = (u) => { const b = w.thumbs.get(u) ?? null; return new Promise((r) => setImmediate(() => r(b))); };
  w.thumbs.set("https://ipfs.io/ipfs/QmR0", png);
  const first = w.launch(1, { image: "https://ipfs.io/ipfs/QmR0", post: "1900000000000000001" });
  for (let k = 0; k < 5; k++) { w.drain(); await new Promise((r) => setImmediate(r)); }
  const ix = w.ix;
  ix.launched({ mint: mk(2), creator: "creator2", symbol: "RR", timestamp: Math.floor(w.clock.t / 1000) }, "sol");
  const row = { mint: mk(2), kind: "sol", seen_at: w.clock.t, created_at: Math.floor(w.clock.t / 1000), uri: null, name: "R", symbol: "RR", description: null, twitter: null, website: null, telegram: null, image: "https://ipfs.io/ipfs/QmR1", post_id: null, details_at: w.clock.t, state: "ok", error: null, tries: 1 };
  w.db.coinFilePutMany([row]); ix.onWords(row);
  w.drain(); // the read of QmR1 starts (nothing on disk yet)
  // the image cache writes it now, while that read is in flight: nobody waits for it yet
  w.thumbs.set("https://ipfs.io/ipfs/QmR1", png); ix.onThumb("https://ipfs.io/ipfs/QmR1", 64);
  for (let k = 0; k < 10; k++) { w.drain(); await new Promise((r) => setImmediate(r)); }
  assert.equal(w.member(mk(2))?.story_id, w.member(first).story_id);
  const h = ix.snapshot().logo;
  assert.equal(h.landedRequeued, 1); assert.equal(h.pending.thumb, 0);
  ix.stop();
});

test("review #5: a launch first met after a restart takes its wallet from the coins table (hash links are not refused noCreator)", () => {
  const w = world();
  const ins = w.db.db.prepare("INSERT INTO coins (mint, curve, depth, creator, launcher) VALUES (?, 'c', 1, ?, ?)");
  w.hashAs("https://x.io/k1.png", "7777777777777777"); w.hashAs("https://x.io/k2.png", "7777777777777777");
  const a = w.launch(1, { image: "https://x.io/k1.png", post: "1900000000000000001" });
  // b was launched before the restart: no launched() call here, only its file and its coins row
  const b = mk(2);
  ins.run(b, "curvePda", "walletB");
  assert.equal(w.db.sxCreatorOf(b), "walletB");
  const row = { mint: b, kind: "sol", seen_at: w.clock.t, created_at: Math.floor(w.clock.t / 1000), uri: null, name: "B", symbol: "BB", description: null, twitter: null, website: null, telegram: null, image: "https://x.io/k2.png", post_id: null, details_at: w.clock.t, state: "ok", error: null, tries: 1 };
  w.db.coinFilePutMany([row]); w.ix.onWords(row); w.drain();
  assert.equal(w.ix.logo.get(b).creator, "walletB");
  assert.deepEqual([w.member(b)?.rule, w.member(b)?.story_id], ["logo_hash", w.member(a).story_id]);
  assert.equal(w.ix.snapshot().logo.refusedNoCreator, 0);
  w.ix.stop();
});

test("review #4/#6/#7/#9: evidence carries tickersSoFar; a coin known only by its file and logo-linked in sx_logos is a chain; seed pages on (seen_at, mint)", () => {
  const w = world();
  w.hashAs("https://x.io/e1.png", "8888888888888888"); w.hashAs("https://x.io/e2.png", "8888888888888888");
  w.launch(1, { image: "https://x.io/e1.png", post: "1900000000000000001" });
  const b = w.launch(2, { image: "https://x.io/e2.png" });
  const ev = JSON.parse(w.joins("mint = ? AND kind = 'join'", b)[0].evidence);
  assert.deepEqual([ev.tickersSoFar, ev.creatorsSoFar], [2, 2]);
  // a named mint not in memory but linked in sx_logos: refused as a chain
  const old = mk(500);
  w.db.coinFilePutMany([{ mint: old, kind: "sol", seen_at: w.clock.t - 100 * 3_600_000, created_at: 0, uri: null, name: "Old", symbol: "OLD", description: null, twitter: null, website: null, telegram: null, image: "https://x.io/old.png", post_id: null, details_at: 0, state: "ok", error: null, tries: 1 }]);
  w.db.db.prepare("INSERT INTO sx_logos (mint, at, url, linked) VALUES (?, ?, ?, 1)").run(old, w.clock.t - 100 * 3_600_000, "https://x.io/old.png");
  const c = w.launch(3, { image: `https://edge.uxento.io/image/${old}` });
  assert.equal(w.member(c), null);
  assert.equal(w.ix.snapshot().logo.refusedChain, 1);
  // seed paging: 3 rows share one seen_at across a page edge of 2
  const db = new Db(":memory:"); db.ensureCoinFile(); db.ensureStoryLogo();
  const rows = [mk(601), mk(602), mk(603)].map((mint) => ({ mint, kind: "sol", seen_at: 5_000, created_at: 5, uri: null, name: "S", symbol: "S", description: null, twitter: null, website: null, telegram: null, image: `https://x.io/${mint}.png`, post_id: null, details_at: 0, state: "ok", error: null, tries: 1 }));
  db.coinFilePutMany(rows);
  const p1 = db.sxLogoSeedPage(1_000, 2), last = p1[p1.length - 1];
  const p2 = db.sxLogoSeedPage(Number(last.seen_at), 2, last.mint);
  assert.deepEqual([...p1, ...p2].map((r) => r.mint).sort(), rows.map((r) => r.mint).sort());
  w.ix.stop();
});

test("review #8: the age sweep drops old entries that sit behind younger ones (seeded rows land out of order)", () => {
  const clock = { t: T0 };
  const L = new LogoLinks({ cfg: { mode: "shadow", hours: 1 }, now: () => clock.t, defer: () => {}, log: quiet });
  L.see(mk(1), { at: T0, creator: "a", ticker: "A", url: "https://x.io/y1.png" });
  L.see(mk(2), { at: T0 - 2 * 3_600_000, creator: "b", ticker: "B", url: "https://x.io/y2.png", quiet: true }); // a late seed row, already old
  L.expire();
  assert.equal(L.get(mk(2)), null); assert.ok(L.get(mk(1)));
  L.stop();
});
