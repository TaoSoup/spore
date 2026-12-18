// JOIN_OVERRIDE=shadow (lib/join-override.mjs): answers the join check (continueGuard) refuses for an OLD story are
// counted per reason and read; a copy rule (2+ same-named coins filed there) and a picture read (both text reads and a
// read with the picture pick the story) are recorded as would-be filings; nothing is filed differently. A fake client
// and a fake clock: no network, no paid call. on: the copy rule alone lets such an answer stand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JoinOverride, COPY_MIN, PIC_PER_HOUR } from "../lib/join-override.mjs";
import { NarrTags, TagEngine, MemoryTagStore, DEFAULT_MODEL, QUORUM_STALE_MS, QUORUM_FILL_MS, userText, titleKey, applyTagRules } from "../lib/narrtags.mjs";
import { NarrRecall } from "../lib/narr-recall.mjs";
import { Q } from "../lib/quorum.mjs";
import { Db } from "../lib/db.mjs";
import { loadConfig } from "../lib/config.mjs";
import { quiet } from "./helpers/tree.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";
import { splitModels } from "./helpers/roles.mjs";
/** A tagger whose first reads name DEFAULT_MODEL and careful reads cfg.model, so the fake client can tell them apart. */
const NT = (o) => splitModels(new NarrTags(o));

const H = 3_600, NO_LINE = { subject: "", happened: "", keys: [] };
const coin = (mint, name, o = {}) => ({ mint, name, symbol: name.slice(0, 4).toUpperCase(), description: null, website: null, twitter: null, post: null, parent: null, asks: 0, ...o });

function unit({ same = 0, clock = fakeClock(T0 * 1000), outPath = null } = {}) {
  const asked = [];
  const jo = new JoinOverride({ mode: "shadow", sameNameIn: (id, name, mint) => { asked.push([id, name, mint]); return same; }, titleOf: (id) => `story ${id}`, outPath, now: clock.now, log: quiet });
  return { jo, asked, clock };
}

test("off: nothing counted or asked", () => {
  const asked = [];
  const jo = new JoinOverride({ mode: "off", sameNameIn: () => { asked.push(1); return 9; } });
  jo.refused(coin("a", "Pump-chan"), 7, "name_only", "quick");
  assert.equal(jo.on, false);
  assert.equal(jo.picWanted("a"), null);
  assert.deepEqual([jo.stats.refusedReads.quick, asked.length], [0, 0]);
});

test("refusals counted per read and once per coin and story; other reasons ignored; the copy rule asked once per coin and story", () => {
  const { jo, asked } = unit({ same: COPY_MIN });
  const c = coin("a", " Pump-chan ");
  jo.refused(c, 7, "name_only", "quick");
  jo.refused(c, 7, "name_only", "second");
  jo.refused(c, 8, "umbrella", "quick");
  jo.refused(c, 9, "not_recalled", "quick");
  jo.refused(c, 9, "aged_no_words", "quick");
  assert.deepEqual(jo.stats.refusedReads, { quick: 2, second: 1, careful: 0 });
  assert.deepEqual(jo.stats.refusedCoins, { name_only: 1, no_anchor: 0, umbrella: 1 });
  assert.deepEqual(asked, [[7, "Pump-chan", "a"], [8, "Pump-chan", "a"]], "trimmed name, one lookup per story");
  assert.equal(jo.stats.copyWould, 2);
  assert.deepEqual(jo.last.map((r) => [r.rule, r.story, r.title, r.sameName]), [["copy", 8, "story 8", 2], ["copy", 7, "story 7", 2]]);
});

test("the copy rule needs COPY_MIN same-named coins; a nameless coin is not looked up; a failed lookup is counted", () => {
  const { jo, asked } = unit({ same: COPY_MIN - 1 });
  jo.refused(coin("a", "Solo"), 7, "no_anchor", "quick");
  jo.refused({ mint: "b", name: "  " }, 7, "no_anchor", "quick");
  assert.deepEqual([jo.stats.copyWould, asked.length], [0, 1]);
  const bad = new JoinOverride({ mode: "shadow", sameNameIn: () => { throw new Error("db"); } });
  bad.refused(coin("c", "X"), 1, "name_only", "quick");
  assert.deepEqual([bad.stats.copyErrors, bad.stats.copyWould], [1, 0]);
});

test("picture rule: wanted only when both text reads refused the same story; agree, other, none, no picture, failed; once per coin", () => {
  const { jo } = unit();
  const c = coin("a", "Pump-chan");
  jo.refused(c, 7, "name_only", "quick");
  assert.equal(jo.picWanted("a"), null, "the second read has not refused it");
  jo.refused(c, 8, "name_only", "second");
  assert.equal(jo.picWanted("a"), null, "a different story");
  jo.refused(c, 7, "name_only", "second");
  assert.equal(jo.picWanted("a"), 7);
  assert.equal(jo.picTake("a", 7), true);
  assert.equal(jo.picWanted("a"), null, "asked once");
  jo.refused({ ...c, picture: "png" }, 7, "name_only", "pic", { pic: true }); // the picture read picks it and is refused again
  jo.picDone(c, 7, { kind: "none" });
  assert.deepEqual([jo.stats.picAsked, jo.stats.picAgree, jo.stats.picNone], [1, 1, 0]);
  assert.deepEqual([jo.last[0].rule, jo.last[0].via, jo.last[0].why], ["picture", "picture_read", "name_only"]);
  assert.deepEqual(jo.stats.refusedReads, { quick: 1, second: 2, careful: 0 }, "the picture read is not a refused read of its own");

  const outcomes = [[{ kind: "existing", id: 7 }, "picAgree"], [{ kind: "existing", id: 3 }, "picOther"], [{ kind: "new", key: "x" }, "picOther"], [{ kind: "none" }, "picNone"], [null, "picNone"]];
  outcomes.forEach(([v, k], i) => {
    const m = `m${i}`, before = jo.stats[k];
    jo.refused(coin(m, "Pump-chan"), 7, "no_anchor", "quick"); jo.refused(coin(m, "Pump-chan"), 7, "no_anchor", "second");
    assert.equal(jo.picTake(m, 7), true);
    jo.picDone(coin(m, "Pump-chan"), 7, v);
    assert.equal(jo.stats[k], before + 1, JSON.stringify(v));
  });
  for (const [m, err, k] of [["n1", "no_picture", "picNoPicture"], ["n2", "malformed", "picFailed"]]) {
    jo.refused(coin(m, "Q"), 7, "no_anchor", "quick"); jo.refused(coin(m, "Q"), 7, "no_anchor", "second");
    jo.picTake(m, 7); jo.picDone(coin(m, "Q"), 7, null, err);
    assert.equal(jo.stats[k], 1);
  }
  assert.equal(jo.stats.lastPicError, "malformed");
});

test("a careful read with the picture that picks the story the first read picked counts as the picture rule, no extra read", () => {
  const { jo } = unit();
  const c = coin("a", "Nasdaqistan");
  jo.refused(c, 5, "no_anchor", "quick");
  jo.refused(c, 5, "no_anchor", "careful", { pic: false });
  assert.equal(jo.stats.picAgreeCareful, 0, "a careful read without the picture proves nothing");
  jo.refused(coin("b", "Nasdaqistan"), 5, "no_anchor", "quick");
  jo.refused(coin("b", "Nasdaqistan"), 5, "no_anchor", "careful", { pic: true });
  assert.deepEqual([jo.stats.picAgreeCareful, jo.last[0].via, jo.picWanted("b")], [1, "careful", null]);
});

test("picture reads capped an hour; skips counted; the cap frees after an hour", () => {
  const { jo, clock } = unit();
  const want = (m) => { jo.refused(coin(m, "Q"), 1, "name_only", "quick"); jo.refused(coin(m, "Q"), 1, "name_only", "second"); };
  for (let i = 0; i < PIC_PER_HOUR; i++) { want(`c${i}`); assert.equal(jo.picTake(`c${i}`, 1), true); }
  want("late");
  assert.equal(jo.picTake("late", 1), false);
  assert.deepEqual([jo.stats.picAsked, jo.stats.picSkipped, jo.snapshot().picThisHour], [PIC_PER_HOUR, 1, PIC_PER_HOUR]);
  assert.equal(jo.picWanted("late"), null, "a skipped coin is not asked later");
  clock.t += 3_600_001;
  want("next");
  assert.equal(jo.picTake("next", 1), true);
  jo.picSkip("other", 1);
  assert.equal(jo.stats.picSkipped, 2);
});

test("on: only the copy rule lets an answer stand; other reasons, too few copies and a failed lookup stay refused; no picture rule", () => {
  const same = { 7: COPY_MIN, 8: COPY_MIN - 1 };
  const jo = new JoinOverride({ mode: "on", sameNameIn: (id) => { if (id === 9) throw new Error("db"); return same[id] ?? 0; }, log: quiet });
  const c = coin("a", "Pump-chan");
  for (const why of ["name_only", "no_anchor", "umbrella"]) assert.equal(jo.refused(coin(why, "Pump-chan"), 7, why, "quick"), true, why);
  for (const why of ["not_recalled", "aged_no_words"]) { assert.equal(jo.refused(c, 7, why, "quick"), false, why); assert.equal(jo.allows(c, 7, why), false, why); }
  assert.equal(jo.refused(c, 8, "name_only", "quick"), false, "one copy is not enough");
  assert.equal(jo.refused(c, 9, "name_only", "quick"), false, "a failed lookup refuses");
  assert.equal(jo.allows(c, 8, "name_only"), false);
  assert.equal(jo.allows(c, 7, "name_only"), true);
  assert.equal(jo.refused(c, 8, "name_only", "second"), false);
  assert.equal(jo.picWanted("a"), null, "both reads refused it, yet no picture read");
  assert.equal(jo.refused(c, 8, "name_only", "careful", { pic: true }), false);
  assert.deepEqual([jo.stats.picAgreeCareful, jo.stats.copyAllowed, jo.stats.copyWould, jo.stats.copyErrors], [0, 4, 0, 1]);
  assert.deepEqual([jo.last[0].rule, jo.last[0].mode], ["copy", "on"]);
  const sh = unit({ same: 9 }).jo;
  assert.equal(sh.refused(c, 7, "name_only", "quick"), false, "shadow never lets one stand");
  assert.equal(sh.allows(c, 7, "name_only"), false);
});

test("would-be filings go to the JSONL file; a file that cannot be written is counted", () => {
  const dir = mkdtempSync(join(tmpdir(), "jo-")), out = join(dir, "join-override.jsonl");
  try {
    const { jo } = unit({ same: 3, outPath: out });
    jo.refused(coin("a", "Pump-chan"), 7, "name_only", "quick");
    const rows = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((r) => [r.rule, r.mint, r.name, r.story, r.title, r.why, r.sameName]), [["copy", "a", "Pump-chan", 7, "story 7", "name_only", 3]]);
    assert.equal(jo.stats.written, 1);
    const bad = unit({ same: 3, outPath: join(dir, "missing", "x.jsonl") }).jo;
    bad.refused(coin("a", "Pump-chan"), 7, "name_only", "quick");
    assert.deepEqual([bad.stats.written, bad.stats.writeErrors, bad.stats.copyWould], [0, 1, 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Db.tagSameNameIn: same-named coins under one story, case and outer spaces ignored, the coin itself left out", () => {
  const db = new Db(":memory:");
  const id = db.narrAdd({ title: "pump chan", theme: "other", key: "pump chan", at: T0 });
  const other = db.narrAdd({ title: "other", theme: "other", key: "other", at: T0 });
  const put = (mint, name, nid) => { db.upsertMint({ mint, name }); db.tagSet({ mint, narrativeId: nid, at: T0, model: "m" }); };
  put("a", "Pump-chan", id); put("b", "pump-chan ", id); put("c", "PUMP-CHAN", other); put("d", "Pump chan", id); put("e", "Pump-chan", null);
  assert.equal(db.tagSameNameIn(id, "Pump-chan", "z"), 2);
  assert.equal(db.tagSameNameIn(id, " pump-CHAN ", "a"), 1, "the coin itself is not counted");
  assert.equal(db.tagSameNameIn(other, "pump-chan", "z"), 1);
  assert.equal(db.tagSameNameIn(id, "nobody", "z"), 0);
});

test("config: JOIN_OVERRIDE off by default; shadow needs NARRATIVE_CONTINUE=on; the list goes next to the database", () => {
  const base = { NARRATIVES: "on", ANTHROPIC_KEY_FILE: "x" };
  const off = loadConfig({ ...base });
  assert.equal(off.narrTags.joinOverride, "off");
  assert.throws(() => loadConfig({ ...base, JOIN_OVERRIDE: "yes" }), /JOIN_OVERRIDE/);
  assert.throws(() => loadConfig({ ...base, JOIN_OVERRIDE: "on" }), /needs NARRATIVE_CONTINUE=on/);
  assert.throws(() => loadConfig({ ...base, JOIN_OVERRIDE: "shadow" }), /needs NARRATIVE_CONTINUE=on/);
});

// ---- the tagger: both quorum reads answer an OLD story for a bare coin, both are refused (name_only) -----------------

const sentCoins = (req) => JSON.parse(userText(req.messages[0]).split("<coins>\n")[1].split("\n</coins>")[0]);
const CAREFUL = "careful-model";
const roleOf = (req) => (req.model === CAREFUL ? "C" : req.output_config.format.schema.properties.group ? "A" : "B");
function fakeClient(answer) {
  const calls = [];
  const f = async () => ({ messages: { create: async (req) => {
    const role = roleOf(req);
    calls.push({ role, req });
    const body = { coins: sentCoins(req).map((c) => answer(role, c, req) ?? { n: c.n, kind: "none", id: 0, title: "", theme: "other", retitle: "", line: NO_LINE }) };
    if (role === "A") body.group = { same_story: [], line: NO_LINE };
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  } } });
  f.calls = calls; f.of = (role) => calls.filter((c) => c.role === role).map((c) => c.req);
  return f;
}
/** As test/narrtags-continue.test.mjs. */
function fakeModel() {
  const m = { coins: new Map(), mints: new Map(), meta: new Map(), nameOf: (mint) => ({ name: m.mints.get(mint)?.name ?? null, symbol: m.mints.get(mint)?.symbol ?? null }), metaFor: (c) => m.meta.get(c.mint) ?? null };
  m.add = (mint, name, description = null) => { m.coins.set(mint, { mint, quoteMint: null, createdAt: null, tracked: true }); m.mints.set(mint, { name, symbol: mint.toUpperCase(), uri: `uri:${mint}` }); m.meta.set(mint, { description, twitter: null, website: null }); return mint; };
  return m;
}

test("NarrTags JOIN_OVERRIDE=shadow: both reads refused (name_only) are counted, the copy rule recorded, the coin still filed as none; off: no field", async () => {
  for (const mode of ["shadow", "off"]) {
    const model = fakeModel(), db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
    applyTagRules(db, quiet);
    const winston = db.narrAdd({ title: "winston the viral reddit cat", theme: "animals", key: titleKey("winston the viral reddit cat"), at: T0 - 80 * H, kind: "animal", about: "Winston" });
    for (const m of ["old1", "old2"]) { db.upsertMint({ mint: m, name: "Winston" }); db.tagSet({ mint: m, narrativeId: winston, at: T0 - 80 * H, model: "m" }); }
    model.add("w1", "Winston"); // a bare copy: nothing but its name
    const client = fakeClient((role, c) => (c.mint === "w1" || /winston/i.test(c.name) ? { n: c.n, kind: "existing", id: winston, title: "", theme: "other", retitle: "", line: NO_LINE } : null));
    const cfg = { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 }, quorum: { on: true }, kind: true, live: true, continue: true, joinOverride: mode, joinOverrideLog: null };
    const t = NT({ model, db, cfg, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
    t.offer("w1", 30, { hot: true, group: null }); clock.t += 1_000; await t.pump(); clock.t += QUORUM_STALE_MS; await t.pump();
    for (let i = 0; i < 4; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); }
    assert.deepEqual([t.tagOf("w1"), db.tagGet("w1").narrativeId, db.tagGet("w1").qs], [null, null, Q.AGREED], `${mode}: filed as before`);
    assert.equal(client.of("C").length, 0, `${mode}: no careful read`);
    const h = t.snapshot().joinOverride;
    if (mode === "off") { assert.equal(h, undefined); assert.equal(t.jo, null); t.stop(); continue; }
    assert.deepEqual([h.mode, h.refusedReads, h.refusedCoins.name_only, h.copyWould], ["shadow", { quick: 1, second: 1, careful: 0 }, 1, 1]);
    assert.deepEqual([h.last[0].rule, h.last[0].mint, h.last[0].story, h.last[0].sameName], ["copy", "w1", winston, 2]);
    assert.equal(t.jb, null, "no picture reads without pictures and the local model");
    assert.equal(h.picAsked, 0);
    t.stop();
  }
});

test("NarrTags JOIN_OVERRIDE=on: a bare copy both reads pick is filed under the OLD story; one earlier copy, or reads that disagree, still are not", async () => {
  for (const [label, copies, second, want] of [["two copies", 2, "same", true], ["one copy", 1, "same", false], ["the second read says none", 2, "none", false]]) {
    const model = fakeModel(), db = new Db(":memory:"), clock = fakeClock(T0 * 1000);
    applyTagRules(db, quiet);
    const winston = db.narrAdd({ title: "winston the viral reddit cat", theme: "animals", key: titleKey("winston the viral reddit cat"), at: T0 - 80 * H, kind: "animal", about: "Winston" });
    ["old1", "old2"].forEach((m, i) => { db.upsertMint({ mint: m, name: i < copies ? "Winston" : "Winston Cat" }); db.tagSet({ mint: m, narrativeId: winston, at: T0 - 80 * H, model: "m" }); });
    model.add("w1", "Winston");
    const client = fakeClient((role, c) => (role === "A" || (role === "B" && second === "same") ? { n: c.n, kind: "existing", id: winston, title: "", theme: "other", retitle: "", line: NO_LINE } : null));
    const cfg = { on: true, model: CAREFUL, inUsdPerM: 3, outUsdPerM: 15, dailyUsd: 1, minBuyers: 10, keyFile: null, batch: { on: true, model: DEFAULT_MODEL, size: 16, inUsdPerM: null, outUsdPerM: null, carefulBuyers: 25, carefulAfterS: 1800, carefulShare: 0.5 }, quorum: { on: true }, kind: true, live: true, continue: true, joinOverride: "on", joinOverrideLog: null };
    const t = NT({ model, db, cfg, clientFactory: client, now: clock.now, perMin: 600, hotFillMs: 0, batchFillMs: 0, log: quiet });
    t.offer("w1", 30, { hot: true, group: null }); clock.t += 1_000; await t.pump(); clock.t += QUORUM_STALE_MS; await t.pump();
    for (let i = 0; i < 4; i++) { clock.t += QUORUM_FILL_MS; await t.pump(); }
    const h = t.snapshot().joinOverride;
    assert.equal(db.tagGet("w1").narrativeId, want ? winston : null, label);
    assert.deepEqual([h.mode, h.copyAllowed, h.copyFiled, h.picAsked], ["on", copies >= COPY_MIN ? 1 : 0, want ? 1 : 0, 0], label);
    assert.equal(t.jb, null, "never a picture engine");
    if (want) { assert.equal(db.tagGet("w1").qs, Q.AGREED); assert.equal(t.tagOf("w1")?.id ?? t.tagOf("w1")?.narrativeId ?? winston, winston); assert.deepEqual([h.last[0].mint, h.last[0].story, h.last[0].mode], ["w1", winston, "on"]); }
    t.stop();
  }
});

test("the picture read's engine (a vote with pictures) tells of a refusal with pic: true and stores nothing", async () => {
  const png = Buffer.alloc(45, 7); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0); png.writeUInt32BE(13, 8); png.write("IHDR", 12, "latin1"); png.writeUInt32BE(64, 16); png.writeUInt32BE(64, 20);
  const store = new MemoryTagStore();
  const id = store.narrAdd({ title: "winston the viral reddit cat", theme: "animals", key: titleKey("winston the viral reddit cat"), at: T0 - 80 * H, kind: "animal", about: "Winston" });
  const told = [];
  const client = async () => ({ messages: { create: async (req) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ coins: sentCoins(req).map((c) => ({ n: c.n, kind: "existing", id, title: "", theme: "other", retitle: "" })) }) }], usage: { input_tokens: 10, output_tokens: 10 } }) } });
  const e = new TagEngine({ store, clientFactory: client, perMin: 600, recall: new NarrRecall().load(store.narrAll()), pictures: true, vote: true, onRefused: (c, nid, why, x) => told.push([c.mint, nid, why, x.pic]), now: fakeClock(T0 * 1000).now, log: quiet });
  const res = await e.tag([coin("w1", "Winston", { picture: png })]);
  assert.ok(res.ok);
  assert.deepEqual(told, [["w1", id, "name_only", true]]);
  assert.equal(res.votes.get("w1")?.kind, "none", "refused as before");
  assert.equal(store.tagGet("w1"), null, "a vote stores nothing");
});
