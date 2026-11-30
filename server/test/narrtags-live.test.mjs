// Live stories (NARRATIVE_LIVE, docs/STORY-CONTINUE-SPEC.md stage 1): the narratives of the coins Discover lists are
// marked live (narratives.live_at, Db.narrLive / MemoryTagStore.narrLive, never moved back) and the tagger's engines are
// offered the NARR_ACTIVE most recently filed OR live narratives, so a story on the page is never missing from the list
// because no coin was filed under it for a while. A story that becomes live between snapshots reaches the next request
// at once through the uncached `fresh` part; the snapshot's cached bytes stay. Off: every request, stored row and
// health field is today's. A fake client and a fake clock: no network, no paid call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NarrTags, TagEngine, MemoryTagStore, NARR_ACTIVE, SNAP_MS, LIVE_IDS_MAX, userText } from "../lib/narrtags.mjs";
import { Db } from "../lib/db.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const sentIds = (req) => userText(req.messages[0]).split("<narratives>\n")[1].split("\n</narratives>")[0].split("\n").map((l) => Number(l.split(" | ")[0]));
const reply = (coins) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins }) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const none = (n) => ({ n, kind: "none", id: 0, title: "", theme: "other" });
function fakeClient() {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => { calls.push(req); return reply(sentCoins(req).map((c) => none(c.n))); } } });
  f.calls = calls;
  return f;
}
const coin = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), description: "says what it is about", website: null, twitter: null, post: null, parent: null, asks: 0, ...o });
/** `n` narratives, #1 the oldest seen (at T0 + id). */
function fill(store, n) { for (let i = 1; i <= n; i++) store.narrAdd({ title: `story number ${i}`, theme: "other", key: `story number ${i}`, at: T0 + i }); }

for (const [name, make] of [["Db", () => new Db(":memory:")], ["MemoryTagStore", () => new MemoryTagStore()]]) {
  test(`${name}: narrLive moves live_at forward only; narrRecent without live is the order by last filed, with live by the later of filed and live`, () => {
    const s = make();
    fill(s, 5);
    const plain = s.narrRecent(10);
    assert.deepEqual(plain.map((n) => n.id), [5, 4, 3, 2, 1]);
    assert.equal(s.narrLive([1, 3, 99], T0 + 100), 2, "an unknown id moves nothing");
    assert.equal(s.narrLive([1], T0 + 50), 0, "never moved back");
    assert.equal(s.narrLive([1], T0 + 100), 0, "the same time: no write");
    assert.equal(s.narrLive([], T0 + 200), 0);
    assert.deepEqual(s.narrRecent(10), plain, "without live: exactly as before");
    assert.deepEqual(s.narrRecent(10, {}), plain);
    assert.deepEqual(s.narrRecent(10, { live: true }).map((n) => n.id), [3, 1, 5, 4, 2], "live first (equal times: the higher id), then by last filed");
    assert.deepEqual(s.narrRecent(2, { live: true }).map((n) => n.id), [3, 1]);
    // a coin filed under #2 after its peers went live puts it first; live rows read exactly like the rest
    s.narrTouch(2, T0 + 150);
    assert.deepEqual(s.narrRecent(3, { live: true }).map((n) => n.id), [2, 3, 1]);
    assert.deepEqual(s.narrRecent(1, { live: true })[0], { id: 2, title: "story number 2", theme: "other" }, "no live_at in the row the tagger reads");
    assert.deepEqual(s.narrGet(1), { id: 1, title: "story number 1", theme: "other" });
    s.close?.();
  });
}

test("Db: live_at is a nullable column, NULL until narrLive; an older narratives table is migrated", () => {
  const db = new Db(":memory:");
  fill(db, 2);
  assert.deepEqual(db.db.prepare("SELECT id, live_at FROM narratives ORDER BY id").all().map((r) => ({ ...r })), [{ id: 1, live_at: null }, { id: 2, live_at: null }]);
  db.narrLive([2], T0 + 9);
  assert.equal(db.db.prepare("SELECT live_at FROM narratives WHERE id = 2").get().live_at, T0 + 9);
  db.close?.();
  const dir = mkdtempSync(join(tmpdir(), "narrlive-"));
  try {
    const file = join(dir, "old.db"), raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE narratives (id INTEGER PRIMARY KEY, title TEXT NOT NULL, theme TEXT NOT NULL, key TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, retitled INTEGER NOT NULL DEFAULT 0)");
    raw.prepare("INSERT INTO narratives (title, theme, key, created_at, last_seen_at) VALUES ('pepe', 'culture & memes', 'pepe', ?, ?)").run(T0, T0);
    raw.close();
    const d2 = new Db(file);
    assert.ok(d2.db.prepare("PRAGMA table_info(narratives)").all().some((c) => c.name === "live_at"));
    assert.deepEqual(d2.narrRecent(5, { live: true }), [{ id: 1, title: "pepe", theme: "culture & memes" }]);
    assert.equal(d2.narrLive([1], T0 + 1), 1);
    d2.close?.();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("TagEngine off: the store is asked exactly as before (narrRecent(NARR_ACTIVE), one argument) and the request bytes ignore live_at", async () => {
  const mk = () => { const s = new MemoryTagStore(); fill(s, NARR_ACTIVE + 5); return s; };
  const plainStore = mk(), liveStore = mk();
  liveStore.narrLive([1, 2], T0 + 10_000); // rows marked live, but the setting is off
  const args = [];
  const spy = Object.create(liveStore); spy.narrRecent = (...a) => { args.push(a); return liveStore.narrRecent(...a); };
  const run = async (store, opts) => { const c = fakeClient(), clock = fakeClock(T0 * 1000 + 20_000_000); const e = new TagEngine({ store, clientFactory: c, now: clock.now, log: quiet, ...opts }); await e.tag([coin("a")]); return c.calls[0]; };
  const a = await run(plainStore, {}), b = await run(spy, { live: false });
  assert.equal(JSON.stringify(b), JSON.stringify(a), "byte for byte the request without the setting");
  assert.deepEqual(args, [[NARR_ACTIVE]]);
  assert.ok(!sentIds(a).includes(1), "the oldest stories are not offered");
});

test("TagEngine live: a story that becomes live between snapshots reaches the next request at once through `fresh`; the cached snapshot block keeps its bytes until it is renewed", async () => {
  const store = new MemoryTagStore();
  fill(store, NARR_ACTIVE + 5); // #1..#5 are past the NARR_ACTIVE most recently filed
  const client = fakeClient(), clock = fakeClock((T0 + 1_000) * 1000);
  const e = new TagEngine({ store, clientFactory: client, now: clock.now, log: quiet, live: true, perMin: 600 });
  await e.tag([coin("a")]);
  const first = client.calls[0];
  assert.ok(!sentIds(first).includes(1), "#1 is old and not live: not offered");
  assert.ok(!/(^|\n)1 \| /.test(first.messages[0].content[1].text), "nothing fresh");
  // #1 is listed on Discover now (Winston's old story while its coin tops the page)
  clock.t += 120_000;
  assert.equal(store.narrLive([1], Math.floor(clock.now() / 1000)), 1);
  await e.tag([coin("b")]);
  const second = client.calls[1];
  assert.ok(sentIds(second).includes(1), "offered at once");
  const parts = second.messages[0].content;
  assert.ok(Array.isArray(parts), "the snapshot block, then the uncached tail");
  assert.deepEqual(parts[0], { ...parts[0], cache_control: { type: "ephemeral" } });
  assert.deepEqual(parts[0], first.messages[0].content[0], "the cached snapshot block: the same bytes");
  assert.ok(!/\n1 \| /.test(parts[0].text), "not in the cached snapshot");
  assert.match(parts[1].text, /(^|\n)1 \| other \| story number 1(\n|$)/, "in the uncached part");
  assert.equal(parts[1].cache_control, undefined);
  // the snapshot is renewed after SNAP_MS: #1 is in it now (live is the latest time of all)
  clock.t += SNAP_MS;
  await e.tag([coin("c")]);
  const third = client.calls[2];
  assert.ok(sentIds(third).includes(1));
  assert.match(third.messages[0].content[0].text, /\n1 \| other \| story number 1(\n|$)/, "in the renewed snapshot itself");
  assert.ok(!/(^|\n)1 \| /.test(third.messages[0].content[1].text), "no longer fresh");
});

test("NarrTags off (NARRATIVE_LIVE off): engines without live, seenOnPage writes nothing, health has no live field; on: every engine (careful, quick, second read) live, rows marked, health counts", async () => {
  const mk = (live) => {
    const db = new MemoryTagStore(); fill(db, 3);
    const clock = fakeClock(T0 * 1000 + 50_000_000);
    const nt = new NarrTags({ model: { coins: new Map() }, db, cfg: { on: true, model: "claude-haiku-5-5", dailyUsd: 1, batch: { on: true, model: "claude-haiku-5-5" }, quorum: { on: true }, ...(live == null ? null : { live }) }, clientFactory: fakeClient(), now: clock.now, log: quiet });
    return { db, nt, clock };
  };
  for (const live of [undefined, false]) {
    const { db, nt } = mk(live);
    assert.deepEqual([nt.engine.live, nt.quick.live, nt.qb.live], [false, false, false]);
    assert.equal(nt.live, null);
    assert.equal(nt.seenOnPage([1, 2]), 0);
    assert.equal([...db.narr.values()].some((n) => n.liveAt != null), false, "no row touched");
    assert.equal("live" in nt.snapshot(), false, "no health field");
    nt.stop();
  }
  // the health of off is the same object with or without the setting given
  { const a = mk(undefined), b = mk(false); assert.equal(JSON.stringify(b.nt.snapshot()), JSON.stringify(a.nt.snapshot())); a.nt.stop(); b.nt.stop(); }
  const { db, nt, clock } = mk(true);
  assert.deepEqual([nt.engine.live, nt.quick.live, nt.qb.live], [true, true, true], "the quick, second and careful reads get one setting");
  assert.deepEqual(nt.snapshot().live, { on: true, lastIds: [], writes: 0 });
  assert.equal(nt.seenOnPage([2, 2, 1, -1, "x", 1.5]), 2, "each id once; junk dropped");
  const atS = Math.floor(clock.now() / 1000);
  assert.deepEqual([db.narr.get(1).liveAt, db.narr.get(2).liveAt, db.narr.get(3).liveAt ?? null], [atS, atS, null]);
  assert.deepEqual(nt.snapshot().live, { on: true, lastIds: [2, 1], writes: 2 });
  assert.equal(nt.seenOnPage([2]), 0, "the same second: nothing moves");
  assert.deepEqual(nt.snapshot().live, { on: true, lastIds: [2], writes: 2 });
  assert.equal(nt.seenOnPage(Array.from({ length: 100 }, (_, i) => i + 1)), 1, "#3 only (the rest were marked this second, unknown ids move nothing)");
  assert.equal(nt.snapshot().live.lastIds.length, LIVE_IDS_MAX);
  assert.equal(nt.seenOnPage(null), 0);
  nt.stop();
  assert.equal(nt.seenOnPage([1]), 0, "stopped: nothing");
});

test("NarrTags with NARRATIVES off: seenOnPage is a no-op whatever cfg.live says", () => {
  const db = new MemoryTagStore(); fill(db, 2);
  const nt = new NarrTags({ model: { coins: new Map() }, db, cfg: { on: false, live: true }, log: quiet });
  assert.equal(nt.seenOnPage([1]), 0);
  assert.equal(db.narr.get(1).liveAt, undefined);
  assert.deepEqual(nt.snapshot(), { on: false });
});
