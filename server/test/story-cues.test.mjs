// Story cues (STORY_CUES, Fable plan step 6 "Pills"; lib/story-cues.mjs cardCue): one "why now" pill per story card at
// most, News > Back > Update > New; News only when the event header is on the card; Back and Update while the latest
// update is under 24 h old; New counted, never sent; a death named by nothing but `event.type`. Also the STORY_CUES
// setting, StoryUpdates' quiet spell (cardUpdates quiet), and the store reads (MemoryTagStore and the sqlite Db).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardCue, eventIsDeath, DEATH_RE, CUE_SEND_NEW, CUE_UPDATE_MAX_S, CUE_BACK_QUIET_S, CUE_NEW_MAX_S } from "../lib/story-cues.mjs";
import { StoryUpdates } from "../lib/story-updates.mjs";
import { MemoryTagStore } from "../lib/narrtags.mjs";
import { loadConfig } from "../lib/config.mjs";

const NOW = 1_796_300_000, H = 3600, D = 86_400;
const coins = (n, o = {}) => Array.from({ length: n }, (_, i) => ({ mint: `m${i}`, createdAt: null, ...o }));
const card = (o = {}) => ({ key: "n:7", coins: coins(3), ...o });
const view = (o = {}) => ({ n: 3, since: NOW - 12 * D, latest: { at: NOW - 10 * H, coins: 15 }, earlier: [], ...o });
const upd = (o = {}) => ({ latestAt: NOW - 10 * H, view: view(), quietS: 2 * H, ...o });
const ev = (o = {}) => ({ key: "bufet", subject: "Warren Buffett", text: "Watcher.Guru reports Apple shares rose 3%", source: "Watcher.Guru", handle: "WatcherGuru", postId: "2128329942144323974", originId: "2128329942144323974", label: "Watcher.Guru", newsType: "curated", show: true, sourcedAt: NOW - 2 * H, postedAt: NOW - 2 * H - 60, wordsKind: null, ...o });

test("nothing to say: no cue, no pill; a single coin gets nothing", () => {
  assert.deepEqual(cardCue(card(), { nowS: NOW }), { cue: null, pill: null, raw: { news: false, back: false, update: false, new: false }, newsHeld: false });
  assert.equal(cardCue(null, { nowS: NOW }).pill, null);
  const one = cardCue(card({ coins: coins(1), updates: view() }), { nowS: NOW, upd: upd() });
  assert.equal(one.pill, null, "one coin: drawn as a plain row, no pill");
});

test("news: only when the header is on the card; shown on the card or held; the source and times", () => {
  const r = cardCue(card(), { nowS: NOW, ev: ev(), evShown: true });
  assert.equal(r.pill, "news");
  assert.deepEqual(r.cue, { pill: "news", until: NOW - 2 * H - 60 + D, event: { type: "news", source: { handle: "WatcherGuru", label: "Watcher.Guru", postId: "2128329942144323974", at: NOW - 2 * H - 60 }, setAt: NOW - 2 * H } });
  const held = cardCue(card({ updates: view() }), { nowS: NOW, ev: ev(), evShown: false, upd: upd() });
  assert.equal(held.newsHeld, true);
  assert.equal(held.raw.news, true);
  assert.equal(held.pill, "update", "held news falls through to the update");
  assert.equal(cardCue(card(), { nowS: NOW, ev: ev({ show: false }), evShown: true }).pill, null, "an unlisted source never gets a News pill");
  assert.equal(cardCue(card(), { nowS: NOW, ev: ev({ postedAt: NOW - D - 1, sourcedAt: NOW - H }), evShown: true }).pill, null, "24 h from the post's own time");
  const noLabel = cardCue(card(), { nowS: NOW, ev: ev({ label: null, postedAt: null }), evShown: true }).cue;
  assert.deepEqual(noLabel.event.source, { handle: "WatcherGuru", label: null, postId: "2128329942144323974", at: NOW - 2 * H });
});

test("death: the sentence or the row's event words; an arrest is not a death", () => {
  assert.equal(eventIsDeath(ev({ text: "CNN Breaking News reports Warren Buffett died at 96" })), true);
  assert.equal(eventIsDeath(ev({ text: "Reuters reports the singer has passed away" })), true);
  assert.equal(eventIsDeath(ev({ text: "Watcher.Guru reports Do Kwon arrested in Montenegro" })), false);
  assert.equal(eventIsDeath(ev({ text: "Watcher.Guru reports Deadmau5 tour" })), false, "letter boundaries");
  assert.equal(eventIsDeath(ev({ wordsKind: "rip" })), true);
  assert.equal(eventIsDeath(ev({ wordsKind: "years" })), true);
  assert.equal(eventIsDeath(null), false);
  assert.ok(!DEATH_RE.test("sentenced"));
  const r = cardCue(card(), { nowS: NOW, ev: ev({ text: "CNN Breaking News reports Warren Buffett died at 96" }), evShown: true });
  assert.equal(r.cue.event.type, "death");
  assert.doesNotMatch(JSON.stringify(r.cue), /died|Buffett/i, "only the type says it; the sentence does not travel");
});

test("update: under 24 h yes, at 24 h no; until is the latest update plus 24 h", () => {
  const at = (age) => cardCue(card({ updates: view() }), { nowS: NOW, upd: upd({ latestAt: NOW - age }) });
  const r = at(CUE_UPDATE_MAX_S - 60);
  assert.equal(r.pill, "update");
  assert.deepEqual(r.cue, { pill: "update", until: NOW - CUE_UPDATE_MAX_S + 60 + CUE_UPDATE_MAX_S, fresh: { state: "update", at: NOW - CUE_UPDATE_MAX_S + 60, quietDays: null, coins: 15, startedAt: NOW - 12 * D, startedFrom: "updates" } });
  assert.equal(at(CUE_UPDATE_MAX_S).pill, null);
  assert.equal(cardCue(card(), { nowS: NOW, upd: upd() }).pill, null, "no updates on the card: nothing");
  assert.equal(cardCue(card({ updates: view({ latest: { at: NOW - 10 * H, coins: 0 } }) }), { nowS: NOW, upd: upd({ view: view({ latest: { at: NOW - 10 * H, coins: 0 } }) }) }).cue.fresh.coins, null);
});

test("back: 7 d of quiet before the latest update; beats update; news beats back; days floored", () => {
  const b = (quietS, o = {}) => cardCue(card({ updates: view() }), { nowS: NOW, upd: upd({ quietS }), ...o });
  const r = b(CUE_BACK_QUIET_S);
  assert.equal(r.pill, "back");
  assert.equal(r.cue.fresh.quietDays, 7);
  assert.deepEqual([r.raw.back, r.raw.update], [true, true], "every Back card is also an Update card");
  assert.equal(b(CUE_BACK_QUIET_S - H).pill, "update", "6 d 23 h: an update");
  assert.equal(b(null).pill, "update", "no earlier filing: no Back");
  assert.equal(b(11 * D + 20 * H).cue.fresh.quietDays, 11);
  assert.equal(b(11 * D, { ev: ev(), evShown: true }).pill, "news");
  assert.equal(cardCue(card({ updates: view() }), { nowS: NOW, upd: upd({ quietS: 11 * D, latestAt: NOW - D - 1 }) }).pill, null, "an old update: no Back either");
});

test("new: every launch time known, the first under 1 h; narrative as young; counted, never sent", () => {
  assert.equal(CUE_SEND_NEW, false);
  const young = coins(3, { createdAt: NOW - 240 });
  let asked = 0;
  const created = (t) => () => { asked++; return t; };
  let r = cardCue(card({ key: "b:anime", coins: young, narrative: null }), { nowS: NOW, narrCreatedAt: created(null) });
  assert.deepEqual([r.pill, r.cue, r.raw.new], ["new", null, true], "counted as New, not sent");
  assert.equal(asked, 0, "no narrative: not asked");
  r = cardCue(card({ coins: young, narrative: { id: 5 } }), { nowS: NOW, narrCreatedAt: created(NOW - 600) });
  assert.equal(r.pill, "new");
  r = cardCue(card({ coins: young, narrative: { id: 5 } }), { nowS: NOW, narrCreatedAt: created(NOW - 2 * H) });
  assert.equal(r.pill, null, "a narrative 2 h old");
  r = cardCue(card({ coins: young, narrative: { id: 5 } }), { nowS: NOW, narrCreatedAt: created(null) });
  assert.equal(r.pill, null, "an unknown creation time is not young");
  asked = 0;
  r = cardCue(card({ coins: [...young, { mint: "x", createdAt: null }], narrative: { id: 5 } }), { nowS: NOW, narrCreatedAt: created(NOW) });
  assert.deepEqual([r.pill, asked], [null, 0], "one coin without a launch time: no New, the narrative is not read");
  r = cardCue(card({ coins: coins(3, { createdAt: NOW - CUE_NEW_MAX_S }) }), { nowS: NOW });
  assert.equal(r.pill, null, "an hour old");
  r = cardCue(card({ coins: young, post: { id: "1", at: NOW - 2 * H } }), { nowS: NOW });
  assert.equal(r.pill, null, "a post card whose post is older than an hour");
  r = cardCue(card({ coins: young, updates: view() }), { nowS: NOW, upd: upd() });
  assert.equal(r.pill, "update", "a story with updates is not new");
});

test("config: STORY_CUES off by default; shadow and on; a bad value is an error", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-cue-"));
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).storyCues, { mode: "off" });
    assert.deepEqual(loadConfig({ ...base, STORY_CUES: "shadow" }, { here: dir }).storyCues, { mode: "shadow" });
    assert.deepEqual(loadConfig({ ...base, STORY_CUES: "on" }, { here: dir }).storyCues, { mode: "on" });
    assert.throws(() => loadConfig({ ...base, STORY_CUES: "yes" }, { here: dir }), /STORY_CUES="yes" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("StoryUpdates cardUpdates quiet: the gap before the latest update from the stored filings; no key without the option", () => {
  const db = new MemoryTagStore(), clock = { ms: NOW * 1000 };
  const id = db.narrAdd({ title: "winston", theme: "animals", key: "winston", at: NOW - 20 * D });
  db.tagSet({ mint: "a", narrativeId: id, at: NOW - 20 * D });
  db.tagSet({ mint: "b", narrativeId: id, at: NOW - 12 * D });
  db.tagSet({ mint: "c", narrativeId: id, at: NOW - 10 * H });
  db.tagSet({ mint: "d", narrativeId: id, at: NOW - 9 * H });
  db.updateOpen({ story_key: `n:${id}`, at: NOW - 20 * D, coins: 2 });
  db.updateOpen({ story_key: `n:${id}`, at: NOW - 10 * H, coins: 2 });
  assert.equal(db.updFilingBefore(id, NOW - 10 * H), NOW - 12 * D);
  assert.equal(db.updFilingBefore(id, NOW - 20 * D), null);
  assert.equal(db.narrCreatedAt(id), NOW - 20 * D);
  assert.equal(db.narrCreatedAt(999), null);
  const U = new StoryUpdates({ db, now: () => clock.ms, log: { warn() {}, info() {} } });
  const plain = U.cardUpdates(`n:${id}`);
  assert.equal("quietS" in plain, false);
  const q = U.cardUpdates(`n:${id}`, { quiet: true });
  assert.equal(q.quietS, 12 * D - 10 * H);
  // cached in the memo: a new filing is not seen until the memo goes (no second read)
  db.tagSet({ mint: "e", narrativeId: id, at: NOW - 11 * H });
  assert.equal(U.cardUpdates(`n:${id}`, { quiet: true }).quietS, 12 * D - 10 * H);
  clock.ms += 31_000;
  assert.equal(U.cardUpdates(`n:${id}`, { quiet: true }).quietS, H);
});

test("Db reads: updFilingBefore (filed_at, else tagged_at) and narrCreatedAt", async () => {
  const { Db } = await import("../lib/db.mjs");
  const dir = mkdtempSync(join(tmpdir(), "spore-cue-db-"));
  const db = new Db(join(dir, "t.sqlite"));
  try {
    const id = db.narrAdd({ title: "winston", theme: "animals", key: "winston", at: NOW - 20 * D });
    assert.equal(db.narrCreatedAt(id), NOW - 20 * D);
    assert.equal(db.narrCreatedAt(id + 99), null);
    db.tagSet({ mint: "a", narrativeId: id, at: NOW - 20 * D });
    db.tagSet({ mint: "b", narrativeId: id, at: NOW - 12 * D });
    db.tagSet({ mint: "c", narrativeId: id, at: NOW - 13 * D });
    db.tagFiledSet({ mint: "c", at: NOW - 9 * H });
    assert.equal(db.updFilingBefore(id, NOW - 10 * H), NOW - 12 * D, "c counts at its filing, after the time");
    assert.equal(db.updFilingBefore(id, NOW), NOW - 9 * H);
    assert.equal(db.updFilingBefore(id, NOW - 20 * D), null);
    assert.ok(!("created_at" in (db.narrGet(id) ?? {})), "narrRow is unchanged");
  } finally { db.close?.(); rmSync(dir, { recursive: true, force: true }); }
});

test("review fixes: death phrasing only; Back only on a one-narrative card; a burst card's id 0 is no narrative", () => {
  for (const t of ["Reuters reports the singer was found dead", "AP reports Warren Buffett dead at 96", "CNN reports two climbers were killed"]) assert.equal(eventIsDeath(ev({ text: t })), true, t);
  for (const t of ["CoinDesk reports a dead cat bounce in ETH", "Reuters reports the Senate killed the bill", "Watcher.Guru reports deadline moved"]) assert.equal(eventIsDeath(ev({ text: t })), false, t);
  const b = (keys) => cardCue(card({ keys, updates: view() }), { nowS: NOW, upd: upd({ quietS: 11 * D }) }).pill;
  assert.equal(b(["n:7", "2127098052616016315", "e:25"]), "back", "a post and an event key: still one narrative");
  assert.equal(b(["n:7", "n:9"]), "update", "another narrative on the card: no Back");
  const young = coins(3, { createdAt: NOW - 240 });
  let asked = 0;
  const r = cardCue(card({ key: "b:inevitable", coins: young, narrative: { id: 0 } }), { nowS: NOW, narrCreatedAt: () => { asked++; return null; } });
  assert.deepEqual([r.pill, asked], ["new", 0], "id 0: no narrative, counted as New, nothing read");
});

test("StoryUpdates quiet: a filing at the update's own time is not before it; a filing drifted earlier gives a short gap (no Back, safe)", () => {
  const db = new MemoryTagStore(), clock = { ms: NOW * 1000 };
  const id = db.narrAdd({ title: "drift", theme: "animals", key: "drift", at: NOW - 20 * D });
  db.tagSet({ mint: "a", narrativeId: id, at: NOW - 20 * D });
  db.tagSet({ mint: "c", narrativeId: id, at: NOW - 10 * H });
  db.updateOpen({ story_key: `n:${id}`, at: NOW - 20 * D, coins: 1 });
  db.updateOpen({ story_key: `n:${id}`, at: NOW - 10 * H, coins: 1 });
  const U = new StoryUpdates({ db, now: () => clock.ms, log: { warn() {}, info() {} } });
  assert.equal(U.cardUpdates(`n:${id}`, { quiet: true }).quietS, 20 * D - 10 * H, "the update's own filing (same second) is not counted as before it");
  db.tagSet({ mint: "d", narrativeId: id, at: NOW - 10 * H - 2 });
  clock.ms += 31_000;
  const q = U.cardUpdates(`n:${id}`, { quiet: true }).quietS;
  assert.equal(q, 2, "a filing stamped 2 s before its update: a 2 s gap");
  assert.equal(cardCue(card({ updates: view() }), { nowS: NOW, upd: upd({ quietS: q }) }).pill, "update", "so Back never fires; Update still does");
});
