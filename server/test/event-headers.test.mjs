// Event headers (EVENT_HEADERS, Fable plan step 5): the header text built by code from a sourced row's source line
// (lib/story-events.mjs eventHeader: curated "reports", quoted authors, unlisted wording, every refusal), the row's
// evidence.header through sourcing, upgrade, withdrawal and reinstatement, headers() and noteCards(), off = rows as
// before; the card side (lib/coinrows.mjs eventTie, cardEvent, applyEventHeader: ties, the 6 h hold, story updates);
// and the EVENT_HEADERS setting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoryEvents, eventHeader, sourceLineOf, groundedInPost, isRumour, foldWord, GRAVE_RE, EVENT_HEADER_MAX_CHARS } from "../lib/story-events.mjs";
import { eventTie, cardEvent, applyEventHeader, eventLeads, eventFresh, EVENT_HEADER_HOLD_S, EVENT_HEADER_MAX_AGE_S } from "../lib/coinrows.mjs";
import { subjectKeyOf } from "../lib/subject-join.mjs";
import { Baseline } from "../lib/name-counts.mjs";
import { loadConfig } from "../lib/config.mjs";

const T0 = 1_796_172_000; // Dec 2 2026, 00:40 UTC
const linked = (n, role = null) => ({ rows: Array.from({ length: n }, (_, i) => ({ own: 0, creator: `lw${i}` })), role });
const NEWS = { watcherguru: { handle: "WatcherGuru", label: "Watcher.Guru", type: "news" }, cnnbrk: { handle: "cnnbrk", label: "CNN Breaking News", type: "news" } };

function make({ headers = "shadow", posters = {}, handles = {}, cfg = {}, features = {}, texts = null } = {}) {
  const clock = { ms: T0 * 1000 };
  const f = {};
  for (const [w, C] of Object.entries(features)) f[w] = { C, W: C, known: false };
  const base = Baseline.of({ launches: 50_000, hours: 48, at: clock.ms, features: f, needHours: 0, needLaunches: 0, staleMs: Infinity });
  const ev = new StoryEvents({
    mode: "shadow", db: null, base: () => base, now: () => clock.ms, cfg, ...(headers === "none" ? null : { headers }),
    known: { of: (h) => NEWS[String(h).toLowerCase()] ?? null },
    posters: {
      handleOf: (id) => handles[id] ?? null,
      posterOf: (id, h) => posters[String(h).toLowerCase()] ?? { rows: [], role: null },
      roleOf: (h) => posters[String(h).toLowerCase()]?.role ?? null,
      ...(texts ? { textOf: (id) => texts[id] ?? null } : null),
    },
  });
  const at = () => Math.floor(clock.ms / 1000);
  const line = (l) => { clock.ms += 60_000; ev.line({ at: at(), kind: "event", ...l }); };
  const row = (k) => ev.list().find((r) => r.key === k) ?? null;
  return { ev, clock, line, row, at };
}

/** A sourced row as stored (for the pure builder). */
const srow = (happened, { news = "curated", label = "Watcher.Guru", handle = "WatcherGuru", kind = "event", via = null, quotedId = null, ...more } = {}) => ({
  key: "x", subject: "Subject", sourced_at: T0, withdrawn_at: null, source_handle: handle, source_post_id: "p1", source_label: news === "curated" ? label : null, news_type: news,
  evidence: { lines: [{ postId: "p1", kind, happened, handle, ...(via ? { via, quotedId } : null) }] }, ...more,
});

test("eventHeader: a curated source reports; other verbs stay; the tail is the line's own, byte for byte", () => {
  const h = eventHeader(srow("Poster says NSA calls for immediate shift to quantum-resistant encryption"));
  assert.equal(h.ok, true);
  assert.equal(h.text, "Watcher.Guru reports NSA calls for immediate shift to quantum-resistant encryption");
  assert.equal(h.show, true);
  assert.equal(h.text.endsWith(h.rest), true);
  assert.equal(h.rest, "NSA calls for immediate shift to quantum-resistant encryption");
  assert.equal(eventHeader(srow("Poster said the SEC fined Pumpfun for 2 million dollars"))?.text?.startsWith("Watcher.Guru reported the SEC"), true);
  // a curated account without a label: its handle
  assert.equal(eventHeader(srow("Poster says X happened", { label: null })).text, "WatcherGuru reports X happened");
  // a death from a listed account, attributed
  const d = eventHeader(srow("Poster says Warren Buffett died at 96", { label: "CNN Breaking News", handle: "cnnbrk" }));
  assert.equal(d.text, "CNN Breaking News reports Warren Buffett died at 96");
});

test("eventHeader: a quoted line names the quoted author; an unlisted source is 'Post by <handle>' and never shown", () => {
  const q = eventHeader(srow("Quoted post says a cat named Blueberry traveled 600 miles home", { via: "noahxsol", quotedId: "q9" }));
  assert.deepEqual([q.ok, q.text, q.originId, q.postId], [true, "Watcher.Guru reports a cat named Blueberry traveled 600 miles home", "q9", "p1"]);
  const u = eventHeader(srow("Poster says a QR code in a Netflix show leads to a site", { news: "independent", handle: "notveloxcity" }));
  assert.deepEqual([u.ok, u.text, u.show], [true, "Post by notveloxcity says a QR code in a Netflix show leads to a site", false]);
  const w = eventHeader(srow("Poster says a QR code in a Netflix show leads to a site", { news: "weak", handle: "@abc" }));
  assert.equal(w.text, "Post by abc says a QR code in a Netflix show leads to a site");
});

test("eventHeader: every refusal, in order", () => {
  assert.equal(eventHeader(null).why, "unsourced");
  assert.equal(eventHeader(srow("Poster says X", { sourced_at: null })).why, "unsourced");
  assert.equal(eventHeader(srow("Poster says X", { withdrawn_at: T0 + 5 })).why, "withdrawn");
  assert.equal(eventHeader({ ...srow("Poster says X"), source_post_id: "other" }).why, "no_line");
  for (const k of ["announce", "claim", "pitch", "personal"]) assert.equal(eventHeader(srow("Poster says X did Y", { kind: k })).why, "kind", k);
  // Dec 4 (post-line rules 4): a line with no opener is the source's own sentence; a verb opening gets its subject back
  assert.deepEqual([eventHeader(srow("NSA calls for a shift")).ok, eventHeader(srow("NSA calls for a shift")).text], [true, "Watcher.Guru reports NSA calls for a shift"]);
  assert.equal(eventHeader(srow("A runaway horse stopped at a McDonald's")).text, "Watcher.Guru reports a runaway horse stopped at a McDonald's");
  assert.equal(eventHeader({ ...srow("Will deploy 200,000 GPUs in Israel"), evidence: { lines: [{ postId: "p1", kind: "event", subject: "NVIDIA", happened: "Will deploy 200,000 GPUs in Israel", handle: "WatcherGuru" }] } }).text, "Watcher.Guru reports NVIDIA will deploy 200,000 GPUs in Israel");
  assert.equal(eventHeader(srow("Calls for a shift")).text, "Watcher.Guru reports Subject calls for a shift", "no subject on the line: the row's");
  // a capitalised first word that is no plain verb is a name or a noun: kept as written, never lower-cased, no subject in front
  const r4 = (subject, happened) => eventHeader({ ...srow(happened), evidence: { lines: [{ postId: "p1", kind: "event", subject, happened, handle: "WatcherGuru" }] } });
  for (const [subject, happened] of [["Moo Deng", "Zoo names her new sibling"], ["Greenland", "Denmark rejects a bid to buy the island"], ["Grok", "Musk unveils a new model"], ["Starship", "Elon said the launch slips to March"], ["SpaceX", "Starlink outage hits millions"], ["Texas", "Paris bans scooters"]]) {
    const h = r4(subject, happened);
    assert.deepEqual([h.ok, h.text, h.rest], [true, `Watcher.Guru reports ${happened}`, happened], `${subject}: ${happened}`);
  }
  assert.equal(r4("Grok", "Unveils a new model").text, "Watcher.Guru reports Grok unveils a new model", "verb first: subject in front");
  assert.equal(r4("Will Smith", "Will Smith wins an award").text, "Watcher.Guru reports Will Smith wins an award");
  assert.equal(eventHeader(srow("Denies the poster's report")).why, "shape", "no opener, but the poster named later");
  assert.equal(eventHeader(srow("Says the poster X")).why, "shape");
  for (const v of ["asks whether X died", "argues X will die soon", "proposes a coin for X", "announces a new coin", "names X the winner", "asked if X died"]) assert.equal(eventHeader(srow(`Poster ${v}`)).why, "verb", v);
  for (const r of ["FT reports Nvidia CEO Jensen Huang will step down", "reports claim X died", "X died according to TMZ", "Reuters reported a deal"]) assert.equal(eventHeader(srow(`Poster says ${r}`)).why, "two_voices", r);
  assert.equal(eventHeader(srow("Quoted post says X sued Y; poster names Z")).why, "two_voices");
  assert.equal(eventHeader(srow("Quoted post says X happened")).why, "quoted_voice", "'Quoted post' on a line the poster said");
  assert.equal(eventHeader(srow("Poster says X happened", { via: "someone", quotedId: "q1" })).why, "quoted_voice");
  for (const s of ["Poster says Warren Buffett died at 96", "Poster says the CEO was arrested in Paris", "Poster says Pumpfun was sued by a trader", "Poster says the rapper was shot", "Poster says he passed away"]) {
    assert.equal(eventHeader(srow(s, { news: "independent", handle: "abc" })).why, "grave_unlisted", s);
    assert.equal(eventHeader(srow(s)).ok, true, `curated: ${s}`);
  }
  assert.equal(GRAVE_RE.test("Poster says a shotgun wedding"), false);
  assert.equal(eventHeader(srow("Poster says X happened", { news: "independent", handle: "abc", evidence: { rumourAt: T0, lines: [{ postId: "p1", kind: "event", happened: "Poster says X happened", handle: "abc" }] } })).why, "rumour_unlisted");
  const long = `Poster says ${"word ".repeat(17)}end`;
  assert.equal(eventHeader(srow(long)).why, "long");
  assert.ok(eventHeader(srow(`Poster says ${"a".repeat(EVENT_HEADER_MAX_CHARS)}`)).why === "long");
});

test("sourceLineOf: the source post's event line first", () => {
  const r = srow("Poster says X");
  r.evidence.lines.unshift({ postId: "p1", kind: "claim", happened: "Poster says not this", handle: "WatcherGuru" });
  assert.equal(sourceLineOf(r).happened, "Poster says X");
  assert.equal(sourceLineOf({ ...r, source_post_id: null }), null);
});

test("StoryEvents headers: a curated line sources and heads at once; headers() lists it; noteCards records the cards", () => {
  const { ev, line, row, at } = make();
  line({ postId: "p1", handle: "WatcherGuru", subject: "NSA", happened: "Poster says NSA calls for immediate shift to quantum-resistant encryption" });
  const r = row("nsa");
  assert.equal(r.news_type, "curated");
  assert.equal(r.evidence.header.text, "Watcher.Guru reports NSA calls for immediate shift to quantum-resistant encryption");
  assert.equal(r.evidence.header.at, r.sourced_at, "the header exists the second the row is sourced");
  const hs = ev.headers();
  assert.equal(hs.length, 1);
  assert.deepEqual([hs[0].key, hs[0].show, hs[0].postId, hs[0].sourcedAt], ["nsa", true, "p1", r.sourced_at]);
  assert.equal(hs[0].wordsKind, null, "the row's event words (STORY_CUES death style): none here");
  ev.noteCards("nsa", [{ key: "p1", tie: "post" }, { key: "n:3", tie: "coins" }], at());
  ev.noteCards("nsa", [{ key: "p1", tie: "post" }], at() + 60);
  const h = row("nsa").evidence.header;
  assert.equal(h.firstCardAt, at());
  assert.deepEqual(h.cards.map((c) => [c.key, c.tie]), [["p1", "post"], ["n:3", "coins"]]);
  assert.equal(ev.snapshot().headers.mode, "shadow");
  assert.equal(ev.snapshot().headers.built, 1);
});

test("StoryEvents headers: unsourced rows give nothing; an unlisted source is recorded but not showable; an upgrade rebuilds", () => {
  const { ev, line, row } = make({ posters: { noahxsol: linked(2), catfan: linked(3) } });
  line({ postId: "p1", handle: "noahxsol", subject: "Blueberry", happened: "Poster says a cat named Blueberry traveled 600 miles home" });
  assert.equal(row("bluebery"), null, "one independent handle waits");
  assert.deepEqual(ev.headers(), []);
  line({ postId: "p2", handle: "catfan", subject: "Blueberry", happened: "Poster says Blueberry the cat walked 600 miles home" });
  let r = row("bluebery");
  assert.equal(r.news_type, "independent");
  assert.equal(r.evidence.header.text, "Post by noahxsol says a cat named Blueberry traveled 600 miles home");
  assert.equal(ev.headers()[0].show, false);
  line({ postId: "p3", handle: "WatcherGuru", subject: "Blueberry", happened: "Poster says Blueberry the cat walked 600 miles back home" });
  r = row("bluebery");
  assert.equal(r.news_type, "curated");
  assert.equal(r.evidence.header.text, "Watcher.Guru reports Blueberry the cat walked 600 miles back home");
  assert.equal(r.evidence.header.show, true);
  assert.equal(ev.snapshot().headers.rebuilt, 1);
});

test("StoryEvents headers: a withdrawal stops the header; a curated reinstatement brings it back", () => {
  const { ev, line } = make();
  line({ postId: "p1", handle: "cnnbrk", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96" });
  assert.equal(ev.headers()[0].text, "CNN Breaking News reports Warren Buffett died at 96");
  line({ postId: "p2", handle: "WatcherGuru", subject: "Warren Buffett", happened: "Poster says reports that Warren Buffett died are a hoax" });
  const r = ev.list()[0];
  assert.ok(r.withdrawn_at);
  assert.ok(r.evidence.header.withdrawnAt);
  assert.deepEqual(ev.headers(), [], "withdrawn: no header");
  line({ postId: "p3", handle: "cnnbrk", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96" });
  assert.equal(ev.list()[0].withdrawn_at, null);
  assert.equal(ev.headers().length, 1, "reinstated");
});

test("StoryEvents headers: announce, claim and pitch lines never head; a legacy personal source is refused 'kind'", () => {
  const { ev, line } = make();
  for (const kind of ["announce", "claim", "pitch", "personal"]) line({ postId: `p${kind}`, handle: "WatcherGuru", subject: "Skydoge", happened: "Poster says Skydoge is a new Bitcoin fork based on Doge", kind });
  assert.deepEqual(ev.headers(), []);
  assert.equal(ev.list().length, 0);
  const L = make({ cfg: { legacyPersonal: true } });
  L.line({ postId: "p1", handle: "WatcherGuru", subject: "Skydoge", happened: "Poster says Skydoge is a new Bitcoin fork based on Doge", kind: "personal" });
  assert.equal(L.ev.list()[0]?.evidence.header.refused, "kind");
  assert.deepEqual(L.ev.headers(), []);
});

test("StoryEvents headers off: rows are exactly as without the option; shadow adds only evidence.header", () => {
  const run = (opts) => {
    const m = make(opts);
    m.line({ postId: "p1", handle: "WatcherGuru", subject: "NSA", happened: "Poster says NSA calls for immediate shift to quantum-resistant encryption" });
    return m.ev;
  };
  const a = run({ headers: "none" }), b = run({ headers: "off" }), c = run({ headers: "shadow" });
  assert.deepEqual(b.list(), a.list());
  assert.deepEqual(b.headers(), []);
  assert.equal(b.snapshot().headers, undefined);
  const strip = (rows) => rows.map((r) => { const { header, sourceLine, ...e } = r.evidence; return { ...r, evidence: e }; }); // eslint-disable-line no-unused-vars
  assert.deepEqual(strip(c.list()), a.list());
  assert.ok(c.list()[0].evidence.header);
});

// ---------------------------------------------------------------- the card side (lib/coinrows.mjs)
const H = (o = {}) => ({ key: "bufet", subject: "Warren Buffett", text: "CNN Breaking News reports Warren Buffett died at 96", source: "CNN Breaking News", handle: "cnnbrk", postId: "777", originId: "777", newsType: "curated", show: true, sourcedAt: T0, postedAt: T0 - 60, subjectKey: "warren buffett", ...o });
const subj = (t) => subjectKeyOf(t).key;
const ids = new Map([["m1", "777"], ["m2", "777"], ["m3", "888"]]);

test("eventTie: the source post's card; 2+ coins linking it (one is not enough); a 2+ word subject on n: and e: cards only", () => {
  assert.equal(eventTie({ key: "777", coins: [] }, H(), ids, subj), "post");
  assert.equal(eventTie({ key: "n:1", post: { id: "777" }, coins: [] }, H(), ids, subj), "post");
  assert.equal(eventTie({ key: "n:1", coins: [{ mint: "m1" }, { mint: "m2" }] }, H({ subjectKey: "" }), ids, subj), "coins");
  assert.equal(eventTie({ key: "n:1", coins: [{ mint: "m1" }, { mint: "m3" }] }, H({ subjectKey: "" }), ids, subj), null, "one linking coin");
  assert.equal(eventTie({ key: "n:5", narrative: { about: "Warren Buffett" }, coins: [] }, H(), ids, subj), "subject");
  assert.equal(eventTie({ key: "e:302", entity: { name: "Warren Buffett" }, narrative: {}, coins: [] }, H(), ids, subj), "subject");
  assert.equal(eventTie({ key: "n:6", narrative: { about: "Jimmy Buffett" }, coins: [] }, H(), ids, subj), null);
  assert.equal(eventTie({ key: "b:bufet", narrative: { about: "Warren Buffett" }, coins: [] }, H(), ids, subj), null, "never a burst stem card");
  assert.equal(eventTie({ key: "n:7", narrative: { about: "Buffett" }, coins: [] }, H(), ids, subj), null, "one word");
  // one-word subjects (NSA) and standing figures have no subject key: rules 1-2 only
  assert.equal(subj("NSA"), "");
  assert.equal(subj("Elon Musk"), "");
  assert.equal(eventTie({ key: "n:8", narrative: { about: "NSA" }, coins: [] }, H({ subject: "NSA", subjectKey: subj("NSA") }), ids, subj), null);
  assert.equal(eventTie({ key: "n:9", narrative: { about: "Elon Musk" }, coins: [] }, H({ subject: "Elon Musk", subjectKey: subj("Elon Musk") }), ids, subj), null);
});

test("cardEvent: curated beats unlisted; the 6 h hold; a newer story update keeps the n: card; after 6 h a model line stays", () => {
  const card = () => ({ key: "n:5", narrative: { about: "Warren Buffett" }, coins: [], line: { by: "model", subject: "Warren Buffett", happened: "Three coins tie to him" } });
  const opt = (nowS, upd = null) => ({ ids, subjectOf: subj, nowS, upd, lead: new Map([["bufet", "n:5"], ["u", "n:5"]]) });
  const unl = H({ key: "u", newsType: "independent", show: false, sourcedAt: T0 + 100, text: "Post by abc says Warren Buffett ..." });
  let ce = cardEvent(card(), [unl, H()], opt(T0 + 600));
  assert.equal(ce.ties.length, 2);
  assert.equal(ce.would.h.key, "bufet", "curated first");
  assert.equal(cardEvent(card(), [unl], opt(T0 + 600)).would, null, "an unlisted header is never shown");
  ce = cardEvent(card(), [H()], opt(T0 + 600, { latestAt: T0 + 300 }));
  assert.equal(ce.would, null, "a story update newer than the source leads on its n: card");
  ce = cardEvent(card(), [H()], opt(T0 + 600, { latestAt: T0 - 300 }));
  assert.equal(ce.would?.tie, "subject");
  ce = cardEvent(card(), [H()], opt(T0 + EVENT_HEADER_HOLD_S + 1));
  assert.equal(ce.would, null, "after 6 h a model's line stays");
  ce = cardEvent({ ...card(), line: { by: "server", subject: "Warren", happened: "Two coins" } }, [H()], opt(T0 + EVENT_HEADER_HOLD_S + 1));
  assert.equal(ce.would?.h.key, "bufet", "after 6 h it still fills a card without a model's line");
  // a subject card (SUBJECT_UPDATES gives it updates) tied by 2 coins: a newer update keeps its line too
  const sc = { key: "t:warren buffett", coins: [{ mint: "m1" }, { mint: "m2" }], line: { by: "model", subject: "Warren Buffett", happened: "x" } };
  assert.equal(cardEvent(sc, [H()], opt(T0 + 600, { latestAt: T0 + 300 })).would, null);
  assert.equal(cardEvent(sc, [H()], opt(T0 + 600, { latestAt: T0 - 300 })).would?.tie, "coins");
  assert.equal(cardEvent(sc, [H()], opt(T0 + 600)).would?.tie, "coins", "no updates (SUBJECT_UPDATES off): as before");
});

test("applyEventHeader: the narrative's about as subject, the AI story chips, the source on card.event; a death keeps the quiet (personal) kind", () => {
  const c = { key: "n:5", narrative: { about: "Warren Buffett" }, coins: [] };
  applyEventHeader(c, H({ originId: "q1" }));
  assert.deepEqual(c.line, { subject: "Warren Buffett", happened: "CNN Breaking News reports Warren Buffett died at 96", kind: "personal", by: "model", quote: false, chips: ["ai", "story"] }, "a death: the quiet style (STORY_CUES step 6)");
  const n = { key: "n:6", coins: [] };
  applyEventHeader(n, H({ subject: "Apple", text: "Watcher.Guru reports Apple shares rose 3%" }));
  assert.equal(n.line.kind, "event", "other news keeps the event kind");
  const w = { key: "n:7", coins: [] };
  applyEventHeader(w, H({ subject: "Caine", text: "Post by abc says Caine tribute", wordsKind: "rip" }));
  assert.equal(w.line.kind, "personal", "the row's RIP words count as a death");
  assert.deepEqual(c.event, { source: "CNN Breaking News", handle: "cnnbrk", postId: "q1", at: T0, postedAt: T0 - 60, newsType: "curated" });
  const p = { key: "777", coins: [] };
  applyEventHeader(p, H());
  assert.equal(p.line.subject, "Warren Buffett");
});

test("config: EVENT_HEADERS off by default; needs STORY_EVENTS=shadow and POST_LINES=on", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-eh-"));
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).eventHeaders, { mode: "off" });
    assert.throws(() => loadConfig({ ...base, EVENT_HEADERS: "shadow" }, { here: dir }), /EVENT_HEADERS=shadow needs STORY_EVENTS=shadow/);
    assert.throws(() => loadConfig({ ...base, WAVES: "shadow", STORY_EVENTS: "shadow", EVENT_HEADERS: "on" }, { here: dir }), /EVENT_HEADERS=on needs POST_LINES=on/);
    assert.deepEqual(loadConfig({ ...base, WAVES: "shadow", STORY_EVENTS: "shadow", POST_LINES: "on", EVENT_HEADERS: "shadow" }, { here: dir }).eventHeaders, { mode: "shadow" });
    assert.throws(() => loadConfig({ ...base, EVENT_HEADERS: "yes" }, { here: dir }), /EVENT_HEADERS="yes" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- review and measurement fixes
test("rumour words: denials and unconfirmed reports call a line a rumour; ordinary words do not", () => {
  for (const s of ["Poster says reports Warren Buffett died are false", "Poster says news of his death is fake news", "Poster says the report is unconfirmed", "Poster says an unverified post claims X died", "Poster says Warren Buffett did not die", "Poster says Warren Buffett has not passed away", "Poster says the death report is not true"]) assert.equal(isRumour(s), true, s);
  for (const s of ["Poster says Warren Buffett died at 96", "Poster says the false flag film opens", "Poster says Apple confirmed the deal"]) assert.equal(isRumour(s), false, s);
});

test("groundedInPost: numbers and capitalised words must be in the post or its quoted post, never a coin name", () => {
  assert.equal(groundedInPost("Warren Buffett died at 96 leaving a fortune of 158 billion", "BREAKING: Warren Buffett has died at 96, leaving a fortune of about $158 billion."), true);
  assert.equal(groundedInPost("a coin called Wrapped Inu launched", "WRAP INU is live, the first dog in a wrap"), false, "Wrapped Inu is a coin's name, not the post's");
  assert.equal(groundedInPost("Warren Buffett died at 95", "Warren Buffett has died at 96"), false, "a number the post does not have");
  assert.equal(groundedInPost("Apple paid 1,000 dollars", "Apple paid 1000 dollars"), true);
  assert.equal(groundedInPost("Apple paid 10 dollars", "Apple paid 1000 dollars"), false, "10 is not 1000");
  assert.equal(groundedInPost("NSA calls for quantum-resistant encryption", "JUST IN: NSA calls for an immediate shift to quantum-resistant encryption"), true);
  assert.equal(groundedInPost("LickCat is the only confirmed Pumpfun mascot", "The only confirmed PumpFun mascot: the Lick Cat"), true, "a glued name of the post's words");
  assert.equal(groundedInPost("X", ""), false);
});

test("eventHeader with textOf: a header whose names or numbers the post does not hold is refused 'ungrounded'; no text 'no_text'", () => {
  const r = srow("Poster says Warren Buffett died at 96");
  assert.equal(eventHeader(r, { textOf: (id) => (id === "p1" ? "Warren Buffett has died at 96" : null) }).ok, true);
  assert.equal(eventHeader(r, { textOf: () => "Berkshire chairman has died" }).why, "ungrounded");
  assert.equal(eventHeader(r, { textOf: () => null }).why, "no_text");
  // a quoted line is checked against the quoted post too
  const q = srow("Quoted post says Blueberry the cat traveled 600 miles home", { via: "noahxsol", quotedId: "q9" });
  assert.equal(eventHeader(q, { textOf: (id) => ({ p1: "wow", q9: "Blueberry the cat traveled nearly 600 MILES home" })[id] ?? null }).ok, true);
});

test("StoryEvents headers: the source line is kept even when the row's 12 lines are full", () => {
  const posters = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`fan${i}`, linked(2)]));
  const { ev, line, row } = make({ posters, features: { buffett: 1, warren: 3 } });
  // a named-only row from two independent fans, then ten more independent lines fill the list
  for (let i = 0; i < 12; i++) line({ postId: `f${i}`, handle: `fan${i}`, subject: "Warren Buffett", happened: `Poster says Warren Buffett sold ${i + 2} shares`, kind: i < 2 ? "event" : "event" });
  const key = foldWord("buffett") === "bufet" && row("warenbufet") ? "warenbufet" : ev.list()[0].key;
  assert.equal(row(key).evidence.lines.length, 12, "the list is full");
  line({ postId: "c1", handle: "cnnbrk", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96" });
  const r = row(key);
  assert.equal(r.news_type, "curated");
  assert.equal(r.evidence.lines.some((x) => x.postId === "c1"), false, "not in the full list");
  assert.equal(r.evidence.sourceLine.postId, "c1");
  assert.equal(r.evidence.header.text, "CNN Breaking News reports Warren Buffett died at 96");
});

/** A Buffett burst row with no source (8 launchers naming him). */
function buffettBurst(opts = {}) {
  const m = make({ features: { buffett: 1, warren: 3 }, ...opts });
  const names = ["Warren Buffett", "Buffett Inu", "BuffettBank", "RIP Warren Buffett", "Buffett Forever", "Oracle Buffett", "Buffett Legacy", "Warren Buffett Coin"];
  for (const [i, name] of names.entries()) { m.clock.ms += 30_000; m.ev.add({ mint: `bm${i}`, creator: `bc${i}`, name, symbol: "", timestamp: Math.floor(m.clock.ms / 1000) }); }
  return { ...m, key: foldWord("buffett") };
}

test("StoryEvents headers: a listed line naming the subject replaces a listed source that only matched through its sentence", () => {
  const { ev, line, row, key } = buffettBurst();
  assert.ok(row(key), "the burst row");
  line({ postId: "w1", handle: "WatcherGuru", subject: "Apple", happened: "Poster says Apple replaced its homepage with a tribute to Warren Buffett" });
  let r = row(key);
  assert.deepEqual([r.news_type, r.evidence.sourceMatch, r.source_post_id], ["curated", "sentence", "w1"]);
  assert.equal(r.evidence.header.text, "Watcher.Guru reports Apple replaced its homepage with a tribute to Warren Buffett");
  // a listed line naming him that states no grave news (an old quote) does not replace it
  line({ postId: "w0", handle: "WatcherGuru", subject: "Warren Buffett", happened: "Quoted post says Warren Buffett warned the stock market was becoming a casino", source: "quoted", quotedId: "q0" });
  assert.equal(row(key).source_post_id, "w1");
  line({ postId: "n1", handle: "cnnbrk", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96" });
  r = row(key);
  assert.deepEqual([r.source_post_id, r.evidence.sourceMatch, r.evidence.firstSource.postId], ["n1", "subject", "w1"]);
  assert.equal(ev.headers()[0].text, "CNN Breaking News reports Warren Buffett died at 96");
  // a subject-matched listed source stays
  line({ postId: "w2", handle: "WatcherGuru", subject: "Warren Buffett", happened: "Poster says Warren Buffett left 99 percent to charity" });
  assert.equal(row(key).source_post_id, "n1");
});

test("StoryEvents headers: a new source whose line cannot head keeps the header before it", () => {
  const { ev, line, row, key } = buffettBurst();
  line({ postId: "w1", handle: "WatcherGuru", subject: "Apple", happened: "Poster says Apple replaced its homepage with a tribute to Warren Buffett" });
  line({ postId: "n1", handle: "cnnbrk", subject: "Warren Buffett", happened: "Poster says Warren Buffett died at 96 and Berkshire shares fell in early trading while his family asked for privacy today" });
  const r = row(key);
  assert.equal(r.source_post_id, "n1");
  assert.equal(r.evidence.header.postId, "w1");
  assert.equal(r.evidence.header.lastRefused.why, "long");
  assert.equal(ev.headers()[0].text, "Watcher.Guru reports Apple replaced its homepage with a tribute to Warren Buffett");
  // a withdrawal still stops it
  line({ postId: "h1", handle: "cnnbrk", subject: "Warren Buffett", happened: "Poster says reports Warren Buffett died are false" });
  assert.deepEqual(ev.headers(), []);
});

test("cardEvent: a subject tie leads only on its lead card; other subject cards keep their model line; none after 24 h", () => {
  const cards = [
    { key: "n:1", narrative: { about: "Warren Buffett" }, coins: [], buyers: 40, line: { by: "model", subject: "Warren Buffett", happened: "A cyborg version" } },
    { key: "n:2", narrative: { about: "Warren Buffett" }, coins: [], buyers: 90, line: { by: "model", subject: "Warren Buffett", happened: "Tribute coins" } },
    { key: "n:3", narrative: { about: "Warren Buffett" }, coins: [], buyers: 5, line: { by: "server", subject: "Warren Buffett", happened: "Two coins" } },
    { key: "n:4", narrative: { about: "Apple" }, coins: [{ mint: "m1" }, { mint: "m2" }], buyers: 1, line: { by: "model", subject: "Apple", happened: "x" } },
  ];
  const lead = eventLeads(cards, [H()], { ids, subjectOf: subj });
  assert.equal(lead.get("bufet"), "n:2", "the most buyers");
  const opt = { ids, subjectOf: subj, nowS: T0 + 600, lead };
  assert.equal(cardEvent(cards[0], [H()], opt).would, null, "not the lead: its model line stays");
  assert.equal(cardEvent(cards[1], [H()], opt).would?.tie, "subject");
  assert.equal(cardEvent(cards[2], [H()], opt).would?.tie, "subject", "no model line: filled");
  assert.equal(cardEvent(cards[3], [H()], opt).would?.tie, "coins", "a coins tie always leads in the hold");
  assert.equal(eventLeads([...cards, { key: "e:302", entity: { name: "Warren Buffett" }, coins: [] }], [H()], { ids, subjectOf: subj }).get("bufet"), "e:302", "a named-thing card first");
  // 24 h from the post's own time
  assert.equal(eventFresh(H(), T0 - 60 + EVENT_HEADER_MAX_AGE_S - 1), true);
  assert.equal(eventFresh(H(), T0 - 60 + EVENT_HEADER_MAX_AGE_S), false);
  const late = cardEvent(cards[2], [H()], { ...opt, nowS: T0 + EVENT_HEADER_MAX_AGE_S });
  assert.deepEqual([late.ties.length, late.would], [0, null]);
});
