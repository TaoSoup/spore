// READ_ALL (lib/read-all.mjs): every launch's metadata read once at sight, through the meta fetcher's own pacer, kept in
// coin_file. Fake fetch, fake clock; the pacer's spacing is 0 and its sleep instant.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";
import { Model } from "../lib/model.mjs";
import { HostPacer, IPFS_GATEWAYS } from "../lib/meta.mjs";
import { ReadAll, RETRY_MS, PAUSE_MIN_MS, BLOCK_RUN, PROMO_MAX_MS } from "../lib/read-all.mjs";
import { PLATFORM, quiet } from "./helpers/tree.mjs";

const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const URI = (i) => `https://m.example.com/m/${i}`;
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
const META = { name: "X", description: "a frog that reads", twitter: "https://x.com/someone/status/1234567890", website: "https://frog.example", image: "https://img.example.com/frog.png" };

/** An in-memory stand-in for the coin_file helpers. */
function fakeDb() {
  const rows = new Map();
  return { rows, writes: 0,
    coinFilePutMany(rs) { this.writes++; for (const r of rs) rows.set(r.mint, { ...r }); return rs.length; },
    coinFileGet(m) { return rows.get(m) ?? null; }, coinFileCount() { return rows.size; }, coinFileTrim() { return 0; } };
}
function fakeModel() {
  const meta = new Map(), set = [];
  return { meta, set, setMeta(uri, m) { set.push([uri, m]); meta.set(uri, { uri, ...m }); } };
}
function lane({ fetchImpl, cfg = {}, db = fakeDb(), model = fakeModel(), meta = { request: () => {} }, clock = { t: 1_000_000 } } = {}) {
  const calls = [];
  const pacer = new HostPacer({ fetchImpl: async (u, init) => { calls.push(u); return fetchImpl(u, init); }, sleep: async () => {}, spacingMs: 0 });
  const ra = new ReadAll({ db, model, meta, pacer, cfg: { mode: "shadow", workers: 3, queue: 2000, ...cfg }, log: quiet, now: () => clock.t });
  return { ra, db, model, calls, clock, pacer };
}

test("note: a plain SOL launch, a pair and a pool coin each get a row; model.meta and model.mints are not touched", async () => {
  const db = new Db(":memory:");
  const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet }); m.load();
  const w = lane({ fetchImpl: async () => json(META), db, model: m });
  w.ra.note({ mint: "S1", uri: URI(1), name: "Sol", symbol: "SOL1", timestamp: 1_700_000_000 }, "sol", 5);
  w.ra.note({ mint: "P1", uri: URI(2), name: "Pair", symbol: "PR" }, "pair", 6);
  w.ra.note({ mint: "L1", uri: URI(3), name: "Pool", symbol: "PL" }, "pool");
  await settle(); w.ra.flush();
  const rows = ["S1", "P1", "L1"].map((x) => db.coinFileGet(x));
  assert.deepEqual(rows.map((r) => [r.kind, r.state]), [["sol", "ok"], ["pair", "ok"], ["pool", "ok"]]);
  assert.equal(rows[0].description, "a frog that reads"); assert.equal(rows[0].post_id, "1234567890"); assert.equal(rows[0].created_at, 1_700_000_000);
  assert.equal(rows[0].image, "https://img.example.com/frog.png", "the picture URL is kept as text");
  assert.equal(m.meta.size, 0, "model.meta unchanged"); assert.equal(m.mints.size, 0, "model.mints unchanged");
  const s = w.ra.snapshot();
  assert.deepEqual(s.byKind, { sol: 1, pair: 1, pool: 1 }); assert.equal(s.fetched, 3); assert.equal(s.lagMs.n, 3);
  // no uri, or one that cannot be fetched: nouri, no error
  w.ra.note({ mint: "N1", uri: "" }, "sol"); w.ra.note({ mint: "N2", uri: "http://plain.example/x" }, "sol"); w.ra.flush();
  assert.equal(db.coinFileGet("N1").state, "nouri"); assert.equal(db.coinFileGet("N2").state, "nouri");
  assert.equal(w.ra.snapshot().nouri, 2); assert.deepEqual(w.ra.snapshot().errors, { timeout: 0, http: 0, parse: 0, blocked: 0 });
  // a uri the model already read for a tracked coin: copied, no request
  m.setMeta(URI(9), { image: null, description: "known", twitter: null, telegram: null, website: null, fetchedAt: 1, ok: true, error: null, attempts: 0, deadStreak: 0 });
  const before = w.calls.length;
  w.ra.note({ mint: "K1", uri: URI(9) }, "sol"); w.ra.flush();
  assert.equal(w.calls.length, before); assert.equal(db.coinFileGet("K1").description, "known"); assert.equal(w.ra.snapshot().copied, 1);
  db.close();
});

test("queue: newest is read first; past the bound the oldest is dropped and counted", async () => {
  const w = lane({ fetchImpl: async () => json(META), cfg: { workers: 1, queue: 3 } });
  for (let i = 1; i <= 5; i++) w.ra.note({ mint: `M${i}`, uri: URI(i) }, "sol");
  await settle(); w.ra.flush();
  assert.deepEqual(w.calls, [URI(5), URI(4), URI(3)], "newest first; the two oldest never read");
  assert.equal(w.db.rows.get("M1").state, "dropped"); assert.equal(w.db.rows.get("M2").state, "dropped");
  assert.equal(w.ra.snapshot().dropped, 2);
});

test("two mints with one uri make one request; no request ever goes to an image URL", async () => {
  const w = lane({ fetchImpl: async () => json(META) });
  w.ra.note({ mint: "A", uri: URI(7) }, "sol"); w.ra.note({ mint: "B", uri: URI(7) }, "sol");
  await settle(); w.ra.flush();
  assert.deepEqual(w.calls, [URI(7)]);
  assert.equal(w.db.rows.get("A").state, "ok"); assert.equal(w.db.rows.get("B").state, "ok");
  assert.equal(w.ra.snapshot().fetched, 1); assert.equal(w.ra.snapshot().copied, 1);
  assert.equal(w.ra.snapshot().lagMs.n, 1, "lag counts only the row this lane read itself");
  assert.ok(!w.calls.some((u) => u.includes("img.example.com")), "the picture is never fetched");
});

test("errors are classified; timeout and blocked retry after 20 s and 120 s, then are final", async () => {
  const big = "x".repeat(70 * 1024);
  const fetchImpl = async (u) => {
    if (u.endsWith("/t")) throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    if (u.endsWith("/h")) return new Response("no", { status: 404 });
    if (u.endsWith("/p")) return new Response("{not json", { status: 200 });
    if (u.endsWith("/big")) return new Response(JSON.stringify({ description: big }), { status: 200 });
    if (u.includes("blocked.example")) return new Response("", { status: 429 });
    return json(META);
  };
  const w = lane({ fetchImpl });
  w.ra.note({ mint: "T", uri: "https://m.example.com/t" }, "sol");
  w.ra.note({ mint: "H", uri: "https://m.example.com/h" }, "sol");
  w.ra.note({ mint: "P", uri: "https://m.example.com/p" }, "sol");
  w.ra.note({ mint: "G", uri: "https://m.example.com/big" }, "sol");
  w.ra.note({ mint: "B", uri: "https://blocked.example/b" }, "sol");
  await settle(40); w.ra.flush();
  let s = w.ra.snapshot();
  assert.deepEqual(s.firstTryErrors, { timeout: 1, http: 1, parse: 2, blocked: 1 });
  assert.deepEqual(s.errors, { timeout: 0, http: 1, parse: 2, blocked: 0 }, "http and parse are final at once");
  assert.equal(w.db.rows.get("H").state, "error"); assert.equal(w.db.rows.get("H").error, "http");
  assert.equal(w.db.rows.get("G").error, "parse");
  assert.equal(w.db.rows.get("T").state, "queued"); assert.equal(w.db.rows.get("T").error, "timeout");
  const tReads = () => w.calls.filter((u) => u.endsWith("/t")).length;
  assert.equal(tReads(), 1);
  w.clock.t += RETRY_MS[0] - 1; w.ra.tick(); await settle(40);
  assert.equal(tReads(), 1, "not before 20 s");
  w.clock.t += 1; w.pacer.pausedUntil.clear(); w.ra.tick(); await settle(40);
  assert.equal(tReads(), 2, "second try at 20 s");
  w.clock.t += RETRY_MS[1] - 1; w.pacer.pausedUntil.clear(); w.ra.tick(); await settle(40);
  assert.equal(tReads(), 2);
  w.clock.t += 1; w.pacer.pausedUntil.clear(); w.ra.tick(); await settle(40);
  assert.equal(tReads(), 3, "third try at 120 s more");
  w.ra.flush(); s = w.ra.snapshot();
  assert.equal(w.db.rows.get("T").state, "error"); assert.equal(w.db.rows.get("T").tries, 3);
  assert.equal(w.db.rows.get("B").state, "error"); assert.equal(w.db.rows.get("B").error, "blocked");
  assert.deepEqual(s.errors, { timeout: 1, http: 1, parse: 2, blocked: 1 });
  assert.equal(s.retried, 4, "two retries each for T and B");
});

test("backoff: 20 refusals in a row from the gateways pause intake, doubling; other hosts do not; byHost is bounded", async () => {
  const G = IPFS_GATEWAYS.length;
  const IP = (i) => `https://ipfs.io/ipfs/bafkcid${i}`;
  const w = lane({ fetchImpl: async () => new Response("", { status: 403 }), cfg: { workers: 1 } });
  for (let i = 0; i < 60; i++) w.ra.note({ mint: `F${i}`, uri: IP(i) }, "sol");
  await settle(800);
  assert.equal(w.calls.length, BLOCK_RUN * G, "intake stops after 20 reads refused by every gateway");
  let s = w.ra.snapshot();
  assert.equal(s.backoffs, 1); assert.equal(s.blockedHosts, 1); assert.equal(s.paused, true);
  assert.deepEqual(s.byHost["ipfs.io"], { ok: 0, s429: 0, s403: 20, other: 0, timeout: 0, net: 0 });
  w.ra.tick(); await settle(20);
  assert.equal(w.calls.length, BLOCK_RUN * G, "queued rows wait while paused");
  w.clock.t += PAUSE_MIN_MS; w.ra.tick(); await settle(800);
  assert.equal(w.calls.length, 2 * BLOCK_RUN * G, "resumed for 20 more reads, then paused again");
  s = w.ra.snapshot(); assert.equal(s.backoffs, 2);
  assert.equal(w.ra.pauseUntil - w.clock.t, 2 * PAUSE_MIN_MS, "the second pause is twice as long");
  // a launchpad's own host refusing: not a gateway, the lane goes on; its answers share the bounded "other" key
  const o = lane({ fetchImpl: async () => new Response("", { status: 403 }), cfg: { workers: 1 } });
  for (let i = 0; i < 30; i++) o.ra.note({ mint: `O${i}`, uri: URI(100 + i) }, "sol");
  await settle(200);
  assert.equal(o.calls.length, 30); assert.equal(o.ra.snapshot().backoffs, 0);
  assert.deepEqual(Object.keys(o.ra.snapshot().byHost), ["other"]); assert.equal(o.ra.snapshot().byHost.other.s403, 30);
  // a host the pacer paused after a 429 is not asked: blocked, no request
  const v = lane({ fetchImpl: async () => json(META) });
  v.pacer.pausedUntil.set("m.example.com", Date.now() + 60_000);
  v.ra.note({ mint: "Q", uri: URI(1) }, "sol"); await settle(); v.ra.flush();
  assert.equal(v.calls.length, 0); assert.equal(v.ra.snapshot().firstTryErrors.blocked, 1);
  // one IPFS gateway paused in the pacer (this IP rate-limited there): the lane still reads, through the others
  const one = lane({ fetchImpl: async () => json(META) });
  one.pacer.pausedUntil.set(new URL(IPFS_GATEWAYS[2]).hostname, Date.now() + 60_000);
  one.ra.note({ mint: "R0", uri: URI(3) }, "sol"); await settle();
  assert.equal(one.calls.length, 1); assert.equal(one.ra.snapshot().holding, false); assert.equal(one.ra.snapshot().holds, 0);
  // half or more of the IPFS gateways paused: the lane holds (no read), and goes on once they are not
  const g = lane({ fetchImpl: async () => json(META) });
  const half = IPFS_GATEWAYS.slice(0, Math.ceil(IPFS_GATEWAYS.length / 2)).map((u) => new URL(u).hostname);
  for (const h of half) g.pacer.pausedUntil.set(h, Date.now() + 60_000);
  g.ra.note({ mint: "R", uri: URI(2) }, "sol"); await settle();
  assert.equal(g.calls.length, 0); assert.equal(g.ra.snapshot().holds, 1); assert.equal(g.ra.snapshot().holding, true); assert.equal(g.ra.snapshot().backoffs, 0); assert.equal(g.ra.snapshot().queued, 1);
  for (const h of half) g.pacer.pausedUntil.delete(h); g.ra.tick(); await settle();
  assert.equal(g.calls.length, 1); assert.equal(g.ra.snapshot().holding, false);
  // a 429 from a gateway to the lane's own read pauses the lane at once (even when another gateway then answered)
  const pin = new URL(IPFS_GATEWAYS[0]).hostname;
  const l = lane({ fetchImpl: async (u) => (new URL(u).hostname === pin ? new Response("", { status: 429 }) : json(META)), cfg: { workers: 1 } });
  l.ra.note({ mint: "L1", uri: "ipfs://bafkcidL1" }, "sol"); l.ra.note({ mint: "L2", uri: "ipfs://bafkcidL2" }, "sol");
  await settle(40);
  s = l.ra.snapshot();
  assert.equal(s.backoffs, 1); assert.equal(s.paused, true); assert.equal(s.fetched, 1); assert.equal(s.queued, 1, "the next read waits");
});

test("tracked reads first: no lane read starts while the tracked fetcher has reads waiting", async () => {
  const meta = { request: () => {}, quick: new Set(), queue: ["https://t.example/1"], head: 0 };
  const w = lane({ fetchImpl: async () => json(META), meta });
  w.ra.note({ mint: "Y", uri: URI(1) }, "sol"); await settle();
  assert.equal(w.calls.length, 0); assert.equal(w.ra.snapshot().yielding, true);
  meta.head = 1; meta.quick.add("q"); w.ra.tick(); await settle();
  assert.equal(w.calls.length, 0, "a quick try of a new launch waits too");
  meta.quick.clear(); w.ra.tick(); await settle();
  assert.equal(w.calls.length, 1); assert.equal(w.ra.snapshot().yielding, false);
});

test("a uri that answers with a picture is not read (no image bytes); a throw in a result ends the job", async () => {
  let bodyRead = false;
  const img = () => new Response(new ReadableStream({ pull(c) { bodyRead = true; c.enqueue(new Uint8Array(1024)); c.close(); } }, { highWaterMark: 0 }), { status: 200, headers: { "content-type": "image/png" } });
  const w = lane({ fetchImpl: async () => img() });
  w.ra.note({ mint: "I", uri: URI(1) }, "sol"); await settle(); w.ra.flush();
  assert.equal(w.db.rows.get("I").state, "error"); assert.equal(w.db.rows.get("I").error, "parse"); assert.equal(bodyRead, false);
  // READ_ALL=on, an adopted read whose setMeta throws: warned, the job ends, nothing stuck in reading
  let release; const gate = new Promise((r) => { release = r; });
  const model = fakeModel(); model.setMeta = () => { throw new Error("SQLITE_BUSY"); };
  const v = lane({ fetchImpl: async () => { await gate; return json(META); }, cfg: { mode: "on" }, model });
  v.ra.note({ mint: "J", uri: URI(2) }, "sol"); await settle();
  assert.equal(v.ra.adopt(URI(2), "J"), true);
  release(); await settle();
  const s = v.ra.snapshot();
  assert.equal(s.inFlight + s.queued + s.waiting, 0); assert.equal(v.ra.jobs.size, 0); assert.equal(v.ra.pending.size, 0);
  // after stop(), a read that lands writes nothing
  let rel2; const gate2 = new Promise((r) => { rel2 = r; });
  const x = lane({ fetchImpl: async () => { await gate2; return json(META); } });
  x.ra.note({ mint: "K", uri: URI(3) }, "sol"); await settle(); x.ra.stop();
  rel2(); await settle();
  assert.equal(x.db.rows.get("K").state, "queued");
});

test("a later note of a stored mint (a missed-coin look-up) leaves its row alone; an ok row is never overwritten", async () => {
  const db = new Db(":memory:");
  const w = lane({ fetchImpl: async () => json(META), db });
  w.clock.t = 5_000_000;
  w.ra.note({ mint: "S", uri: URI(1), timestamp: 1_700_000_000 }, "sol"); await settle(); w.ra.flush();
  const first = db.coinFileGet("S");
  w.ra.lru.clear(); w.clock.t += 5 * 3_600_000;
  const n = w.calls.length;
  w.ra.note({ mint: "S", uri: URI(1) }, "pool"); await settle(); w.ra.flush();
  const after = db.coinFileGet("S");
  assert.equal(w.calls.length, n, "no second read");
  assert.equal(after.kind, "sol"); assert.equal(after.seen_at, first.seen_at); assert.equal(after.description, "a frog that reads");
  // the table itself: a queued row never replaces an ok one; kind and seen_at stay the first ones
  db.coinFilePutMany([{ mint: "S", kind: "pool", seen_at: 9, uri: URI(1), state: "queued" }]);
  const d = db.coinFileGet("S"); assert.equal(d.state, "ok"); assert.equal(d.kind, "sol"); assert.equal(d.seen_at, first.seen_at);
  const out = {}; db.coinFilePutMany([{ mint: "S", state: "ok", seen_at: 1 }, { mint: "S2", state: "queued", seen_at: 2 }], out);
  assert.equal(out.inserted, 1, "inserts are counted, replacements are not");
  db.close();
});

test("metaCame: rows that ended without words take a tracked read's words; restart marks rows left queued", async () => {
  const db = new Db(":memory:");
  const w = lane({ fetchImpl: async () => new Response("", { status: 404 }), db });
  w.ra.note({ mint: "E", uri: URI(1) }, "sol"); await settle(); w.ra.flush();
  assert.equal(db.coinFileGet("E").state, "error");
  w.ra.metaCame(URI(1), { description: "came later", twitter: null, website: null, telegram: null, image: null }); w.ra.flush();
  assert.equal(db.coinFileGet("E").state, "ok"); assert.equal(db.coinFileGet("E").description, "came later"); assert.equal(w.ra.snapshot().late, 1);
  // shadow promotions whose tracked read never came are forgotten after 10 min
  const v = lane({ fetchImpl: async () => json(META) });
  v.ra.note({ mint: "P", uri: URI(2) }, "sol"); await settle(); v.ra.flush();
  v.ra.adopt(URI(2), "P"); assert.equal(v.ra.promoAt.size, 1);
  v.clock.t += PROMO_MAX_MS + 1; v.ra.tick(); assert.equal(v.ra.promoAt.size, 0);
  // a restart: rows a stopped server left queued become error 'restart'; the row count is read once
  db.coinFilePutMany([{ mint: "Q1", kind: "sol", seen_at: 10, state: "queued" }, { mint: "Q2", kind: "sol", seen_at: 11, state: "ok" }]);
  const ra = new ReadAll({ db, model: fakeModel(), meta: null, pacer: w.pacer, cfg: { mode: "shadow" }, log: quiet, now: () => 20 }).start();
  ra.stop();
  assert.equal(db.coinFileGet("Q1").state, "error"); assert.equal(db.coinFileGet("Q1").error, "restart"); assert.equal(db.coinFileGet("Q2").state, "ok");
  assert.equal(ra.snapshot().restart, 1); assert.equal(ra.snapshot().rows, 3);
  db.close();
});

test("off creates nothing: coin_file exists only once a ReadAll is built", () => {
  const db = new Db(":memory:");
  const has = () => !!db.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'coin_file'").get();
  assert.equal(has(), false);
  new ReadAll({ db, model: fakeModel(), meta: null, pacer: new HostPacer({ fetchImpl: async () => json({}) }), cfg: { mode: "shadow" }, log: quiet });
  assert.equal(has(), true);
  db.close();
});

test("trim deletes by age and by row cap, one chunk per call", () => {
  const db = new Db(":memory:");
  const day = 86_400_000, now = 100 * day;
  const rows = [];
  for (let i = 0; i < 3000; i++) rows.push({ mint: `old${i}`, kind: "sol", seen_at: now - 10 * day + i, state: "ok" });
  for (let i = 0; i < 2500; i++) rows.push({ mint: `new${i}`, kind: "sol", seen_at: now - day + i, state: "ok" });
  db.coinFilePutMany(rows);
  assert.equal(db.coinFileCount(), 5500);
  assert.equal(db.coinFileTrim(now - 7 * day, 2000), 2000, "one chunk of old rows");
  assert.equal(db.coinFileTrim(now - 7 * day, 2000), 1000);
  assert.equal(db.coinFileCount(), 2500);
  assert.equal(db.coinFileTrim(now - 7 * day, 2000, 1000), 1500, "over the cap: the oldest go");
  assert.equal(db.coinFileCount(), 1000);
  assert.equal(db.coinFileGet("new0"), null); assert.ok(db.coinFileGet("new2499"));
  // through the lane's tick
  const ra = new ReadAll({ db, model: fakeModel(), meta: null, pacer: new HostPacer({ fetchImpl: async () => json({}) }), cfg: { mode: "shadow", keepDays: 7, maxRows: 600 }, log: quiet, now: () => now });
  ra.trimTick(); assert.equal(ra.snapshot().rows, 600); assert.equal(ra.snapshot().trimmed, 400);
  ra.trimTick(); assert.equal(ra.snapshot().trimmed, 400, "nothing over the cap: nothing more");
  assert.equal(db.coinFileByUri("nothing").length, 0);
  db.close();
});

test("shadow: adopt is always false and counts wouldSave; metaCame gives the saved ms and drops a queued read", async () => {
  const w = lane({ fetchImpl: async () => json(META) });
  w.ra.note({ mint: "S", uri: URI(1) }, "sol"); await settle(); w.ra.flush();
  assert.equal(w.ra.adopt(URI(1), "S"), false);
  assert.equal(w.ra.snapshot().wouldSave.n, 1);
  w.clock.t += 1500;
  w.ra.metaCame(URI(1), { description: "d" });
  assert.equal(w.ra.snapshot().wouldSave.msP50, 1500);
  // a queued read a tracked read takes over: no read here; its words come from metaCame
  const v = lane({ fetchImpl: async () => json(META), cfg: { workers: 1 } });
  v.ra.note({ mint: "Q", uri: URI(2) }, "pair");
  assert.equal(v.ra.adopt(URI(2), "Q"), false);
  await settle();
  assert.equal(v.calls.length, 0, "the tracked read has priority");
  v.ra.metaCame(URI(2), { description: "tracked words", twitter: null, website: null, telegram: null, image: null });
  v.ra.flush();
  assert.equal(v.db.rows.get("Q").state, "ok"); assert.equal(v.db.rows.get("Q").description, "tracked words");
});

test("on: an ok row is adopted with zero fetches and one setMeta; a read under way that fails goes to meta.request", async () => {
  const req = [];
  let fail = false;
  const w = lane({ fetchImpl: async () => (fail ? new Response("", { status: 404 }) : json(META)), cfg: { mode: "on" }, meta: { request: (u, o) => req.push([u, o]) } });
  w.ra.note({ mint: "A", uri: URI(1) }, "sol"); await settle(); w.ra.flush();
  const n = w.calls.length;
  assert.equal(w.ra.adopt(URI(1), "A"), true);
  assert.equal(w.calls.length, n, "no fetch at promotion");
  assert.equal(w.model.set.length, 1); assert.equal(w.model.set[0][1].description, "a frog that reads"); assert.equal(w.model.set[0][1].ok, true);
  assert.equal(req.length, 0);
  // in flight, then failure: handed to the tracked read
  fail = true;
  let release; const gate = new Promise((r) => { release = r; });
  const v = lane({ fetchImpl: async () => { await gate; return new Response("", { status: 404 }); }, cfg: { mode: "on" }, meta: { request: (u, o) => req.push([u, o]) } });
  v.ra.note({ mint: "B", uri: URI(2) }, "sol"); await settle();
  assert.equal(v.ra.snapshot().inFlight, 1);
  assert.equal(v.ra.adopt(URI(2), "B"), true);
  release(); await settle();
  assert.deepEqual(req, [[URI(2), { front: true }]]);
  assert.equal(v.model.set.length, 0);
  // in flight, then success: setMeta once
  let rel2; const gate2 = new Promise((r) => { rel2 = r; });
  const x = lane({ fetchImpl: async () => { await gate2; return json(META); }, cfg: { mode: "on" } });
  x.ra.note({ mint: "C", uri: URI(3) }, "sol"); await settle();
  assert.equal(x.ra.adopt(URI(3), "C"), true);
  rel2(); await settle();
  assert.equal(x.model.set.length, 1);
  // nothing known: false (read as before)
  assert.equal(x.ra.adopt(URI(4), "D"), false);
});

test("model.load() does not read coin_file", () => {
  const db = new Db(":memory:");
  db.coinFilePutMany([{ mint: "Z", kind: "sol", seen_at: 1, uri: URI(1), state: "ok", description: "words" }]);
  for (const k of ["coinFileGet", "coinFileByUri", "coinFileCount", "coinFileTrim", "coinFilePutMany", "ensureCoinFile"]) db[k] = () => { throw new Error(`${k} read at load`); };
  db.qf = new Proxy({}, { get: (_, k) => { throw new Error(`coin_file statement ${String(k)} used at load`); } });
  // and no SQL that names the table, whatever path it takes
  const sql = [];
  const prep = db.db.prepare.bind(db.db), exec = db.db.exec.bind(db.db);
  db.db.prepare = (q) => { sql.push(q); return prep(q); }; db.db.exec = (q) => { sql.push(q); return exec(q); };
  const m = new Model(db, { platformWallet: PLATFORM, splitBps: [5000, 0, 0, 5000], mode: "all", log: quiet });
  m.load();
  assert.equal(sql.filter((q) => /coin_file/i.test(q)).length, 0);
  assert.equal(m.meta.has(URI(1)), false); assert.equal(m.mints.has("Z"), false);
  db.db.prepare = prep; db.db.exec = exec;
  db.close();
});

test("10,000 launches on SQLite, flushed, then trims of a 200,000-row table: no slice over 50 ms", { timeout: 120_000 }, async () => {
  const db = new Db(":memory:");
  const w = lane({ fetchImpl: () => new Promise(() => {}), cfg: { workers: 3, queue: 2000 }, db });
  for (let i = 0; i < 10_000; i++) w.ra.note({ mint: `N${i}`, uri: URI(i), name: `n${i}`, symbol: "N" }, "sol");
  for (let i = 0; i < 40 && w.ra.buffer.size; i++) w.ra.flush();
  let s = w.ra.snapshot();
  assert.equal(s.seen, 10_000); assert.equal(s.dropped, 10_000 - 2000); assert.equal(w.ra.buffer.size, 0);
  assert.equal(s.slicesOver50, 0, `longest ${s.longestSliceMs} ms`);
  db.close();
  // a table at the planned size: seeded outside the lane, then the lane's trim ticks (by age, then by the cap)
  const big = new Db(":memory:");
  const day = 86_400_000, now = 100 * day;
  for (let b = 0; b < 200; b++) {
    const rows = [];
    for (let i = 0; i < 1000; i++) { const k = b * 1000 + i; rows.push({ mint: `B${k}`, kind: "sol", seen_at: now - (k < 20_000 ? 10 * day : day) + k, uri: `https://ipfs.io/ipfs/bafk${k}`, description: "d".repeat(300), twitter: "https://x.com/a/status/1", website: "https://w.example", image: "https://ipfs.io/ipfs/img", post_id: String(k), state: "ok" }); }
    big.coinFilePutMany(rows);
  }
  const ra = new ReadAll({ db: big, model: fakeModel(), meta: null, pacer: new HostPacer({ fetchImpl: async () => json({}) }), cfg: { mode: "shadow", keepDays: 7, maxRows: 150_000 }, log: quiet, now: () => now }).start();
  for (let i = 0; i < 10; i++) ra.trimTick();
  s = ra.snapshot(); ra.stop();
  assert.equal(s.rows, 200_000 - s.trimmed); assert.ok(s.trimmed >= 5_000);
  assert.equal(s.slicesOver50, 0, `longest ${s.longestSliceMs} ms`);
  big.close();
});
