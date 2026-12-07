// Subject joins (SUBJECT_JOIN, lib/subject-join.mjs; Fable plan step 4, fixes 1 and 4): the pure helpers the tagger
// and the offline replay share. No network, no model, no store.
import { test } from "node:test";
import assert from "node:assert/strict";
import { subjectKeyOf, nameKeyOf, nameJoinable, nameNamesSubject, twoPeople, NameBook, SubjectJoin, STANDING_SUBJECTS, NAME_JOIN_WINDOW_S } from "../lib/subject-join.mjs";
import { NarrRecall } from "../lib/narr-recall.mjs";

const T = 1_796_200_000, H = 3_600;

test("subject keys: 2+ words with a strong word join; one word, standing figures and weak words do not; a distinctive alias maps to its entity", () => {
  assert.deepEqual(subjectKeyOf("Warren Buffett"), { key: "warren buffett", why: null });
  assert.equal(subjectKeyOf("Buffett").why, "one_word");
  assert.equal(subjectKeyOf("Oracle").why, "one_word");
  assert.equal(subjectKeyOf("RIP").why, "one_word");
  assert.equal(subjectKeyOf("Elon Musk").why, "standing");
  assert.equal(subjectKeyOf("Donald Trump").why, "standing");
  assert.equal(subjectKeyOf("White House").why, "standing");
  assert.ok(STANDING_SUBJECTS.has("jensen huang"));
  assert.equal(subjectKeyOf("The Coin").why, "one_word");
  assert.equal(subjectKeyOf("official coin").why, "standing", "NEVER words only: an umbrella");
  assert.equal(subjectKeyOf("rip memorial").why, "weak");
  assert.equal(subjectKeyOf("Jimmy Buffett").key, "jimmy buffett");
  assert.equal(subjectKeyOf("Elizabeth Warren").key, "elizabeth warren");
  const ents = new Map([["warren buffet", { key: "warren buffett", kind: "person" }], ["warren", { key: "warren buffett", kind: "person" }], ["bloom corp", { key: "bloom", kind: "org" }]]);
  const aliasOf = (k) => ents.get(k) ?? null;
  assert.equal(subjectKeyOf("Warren Buffet", { aliasOf }).key, "warren buffett");
  assert.equal(subjectKeyOf("Bloom Corp", { aliasOf }).key, "bloom corp", "a one-word entity key is never the subject");
});

test("two people: a read naming another person besides the subject", () => {
  assert.equal(twoPeople([{ name: "Warren Buffett", kind: "person" }, { name: "Nancy Pelosi", kind: "person" }], "warren buffett"), true);
  assert.equal(twoPeople([{ name: "Buffett", kind: "person" }, { name: "Berkshire Hathaway", kind: "org" }], "warren buffett"), false);
  assert.equal(twoPeople(null, "warren buffett"), false);
});

test("names: exact name and ticker; joinable only with 2+ strong words and no standing word", () => {
  assert.equal(nameKeyOf("Warren  Buffett ", "$wb"), "warren buffett|WB");
  assert.notEqual(nameKeyOf("RIP Michael Caine", "RIP"), nameKeyOf("RIP Nancy Pelosi", "RIP"));
  assert.equal(nameKeyOf("", "X"), "");
  assert.equal(nameJoinable("Warren Currency"), true);
  for (const n of ["Plato", "BuffettCoin", "Buffett Coin", "Jew Coin", "Wrapped Inu", "Trump Warren Fund", "Elon Buffett", "RIP Buffett"]) assert.equal(nameJoinable(n), false, n);
});

const filed = (book, mint, o) => book.note({ mint, name: "Warren Currency", symbol: "WC", creator: mint, createdAt: T, at: T, storyId: 7, ...o });

test("NameBook: a model filing under 6 h joins (5 h 59 yes, 6 h 01 no); code-joined coins are never evidence; a conflict never joins", () => {
  assert.equal(new NameBook().minUnits, 2, "two independent launch units by default (the hand check)");
  const b = new NameBook({ minUnits: 1 });
  filed(b, "a1", { createdAt: T - 100 });
  const coin = { mint: "c1", name: "Warren Currency", symbol: "WC", creator: "w9", createdAt: T + 50 };
  assert.equal(b.lookup(coin, T + 5 * H + 59 * 60).to, 7);
  assert.equal(b.lookup(coin, T + 6 * H + 60).to, null);
  assert.equal(NAME_JOIN_WINDOW_S, 6 * H);
  assert.equal(new NameBook().lookup(coin, T + 60).why, "no_precedent");
  const lone = new NameBook(); filed(lone, "a1", { createdAt: T - 100 });
  assert.equal(lone.lookup(coin, T + 60).why, "lone", "one creator's filing is not enough by default");
  const c = new NameBook({ minUnits: 1 });
  filed(c, "a1", { byCode: true });
  assert.equal(c.lookup(coin, T + 60).why, "no_precedent");
  filed(c, "a2", { storyId: 7 }); filed(c, "a3", { storyId: 8, createdAt: T + 30 });
  assert.equal(c.lookup(coin, T + 60).why, "conflict");
  assert.equal(new NameBook().lookup({ mint: "x", name: "Plato", symbol: "PLATO" }, T).why, "weak_name");
  // other names never match ("RIP" + different names)
  const d = new NameBook();
  d.note({ mint: "r1", name: "RIP Michael Caine", symbol: "RIP", creator: "w1", createdAt: T, at: T, storyId: 3 });
  assert.equal(d.lookup({ mint: "r2", name: "RIP Nancy Pelosi", symbol: "RIP", creator: "w2", createdAt: T + 5 }, T + 60).why, "no_precedent");
  assert.equal(d.lookup({ mint: "r3", name: "RIP Caine", symbol: "RIP", creator: "w2", createdAt: T + 5 }, T + 60).why, "weak_name");
});

test("NameBook units: a spray of 10 wallets in one second is one unit; with 2 units needed it joins only from inside the spray", () => {
  const b = new NameBook({ minUnits: 2 });
  for (let i = 0; i < 10; i++) b.note({ mint: `s${i}`, name: "Warren Currency", symbol: "WC", creator: `w${i}`, createdAt: T + (i % 2), at: T + 10, storyId: i === 0 ? 7 : null });
  const inSpray = { mint: "s10", name: "Warren Currency", symbol: "WC", creator: "w10", createdAt: T + 1 };
  const later = { mint: "x1", name: "Warren Currency", symbol: "WC", creator: "w11", createdAt: T + 400 };
  const r = b.lookup(inSpray, T + 60);
  assert.equal(r.to, 7); assert.equal(r.units, 1); assert.equal(r.sameUnit, true);
  assert.equal(b.lookup(later, T + 600).why, "lone");
  assert.equal(new NameBook().lookup(later, T + 600).to, null, "nothing noted");
  const one = new NameBook({ minUnits: 1 });
  for (let i = 0; i < 10; i++) one.note({ mint: `s${i}`, name: "Warren Currency", symbol: "WC", creator: `w${i}`, createdAt: T, at: T + 10, storyId: 7 });
  assert.equal(one.lookup(later, T + 600).units, 1);
});

test("SubjectJoin: a subject's one story, the primary of a later narrative, crossovers refused, umbrella targets refused, rows recorded with the mode", () => {
  const recall = new NarrRecall().load([
    { id: 1, title: "warren buffett tribute", about: "Warren Buffett", kind: "person", created: T, seen: T, kindAt: T },
    { id: 2, title: "buffett playing trumpet", about: "Warren Buffett", kind: "person", created: T + 10, seen: T + 10, kindAt: T + 10 },
    { id: 3, title: "trump media", about: "Trump Media", kind: "product_company", created: T, seen: T, kindAt: T },
  ]);
  const rows = [], store = { storyJoinPut: (r) => rows.push(r) };
  const sj = new SubjectJoin({ mode: "shadow", recall, store });
  assert.deepEqual(sj.forNew("Warren Buffett", null), { to: 1, key: "warren buffett", why: null });
  assert.equal(sj.forNew("Warren Buffett", [{ name: "Nancy Pelosi", kind: "person" }]).why, "two_people");
  assert.equal(sj.forNew("Jimmy Buffett").to, null);
  assert.equal(sj.forNew("Buffett").why, "one_word");
  assert.deepEqual(sj.forExisting(2), { to: 1, why: null });
  assert.equal(sj.forExisting(1).to, null);
  sj.note({ mint: "d1", name: "DONALD DUMP NOW", symbol: "DUMP" }, 3, T); sj.note({ mint: "d0", name: "DONALD DUMP NOW", symbol: "DUMP" }, 3, T);
  assert.equal(sj.forName({ mint: "d2", name: "DONALD DUMP NOW", symbol: "DUMP" }, T + 60).why, "umbrella");
  sj.record({ mint: "m1", rule: "subject_new", to: 1, at: T });
  assert.equal(rows[0].applied, 0);
  assert.equal(sj.snapshot().subject.new, 1);
  assert.equal(new SubjectJoin({ mode: "on", recall, store }).on, true);
});

test("review of step 4: a wrong 2-word alias never remaps a subject; a multi-wallet burst seconds apart is one unit; umbrella titles are never a primary; an OLD story needs the coin's anchors; memory follows a deferred record", () => {
  // a stored "elizabeth warren" / "hal finney" alias pointing at the wrong entity is no join key
  const wrong = () => ({ key: "warren buffett", kind: "person" });
  assert.equal(subjectKeyOf("Elizabeth Warren", { aliasOf: wrong }).key, "elizabeth warren");
  assert.equal(subjectKeyOf("Hal Finney", { aliasOf: () => ({ key: "peanut the squirrel", kind: "animal" }) }).key, "hal finney");
  assert.equal(subjectKeyOf("Warren Buffet", { aliasOf: wrong }).key, "warren buffett");
  // "Ancient Freaking Infinite": bursts of 5 coins 3-6 s apart, each from another wallet: one unit
  const b = new NameBook({ minUnits: 2 });
  [0, 4, 9, 15, 21].forEach((d, i) => b.note({ mint: `a${i}`, name: "Ancient Freaking Infinite", symbol: "AFI", creator: `w${i}`, createdAt: T + d, at: T + 60, storyId: i < 3 ? 9 : null }));
  const late = { mint: "a9", name: "Ancient Freaking Infinite", symbol: "AFI", creator: "w9", createdAt: T + 900 };
  assert.equal(b.lookup(late, T + 1000).why, "lone");
  assert.equal(b.lookup({ ...late, createdAt: T + 40 }, T + 1000).to, 9, "a coin of the same burst joins it");
  // umbrella titles: never a subject's one story
  const recall = new NarrRecall().load([
    { id: 1, title: "trump praises warren buffett", about: "Warren Buffett", kind: "person", created: T, seen: T, kindAt: T },
    { id: 2, title: "warren buffett tribute", about: "Warren Buffett", kind: "person", created: T + 10, seen: T + 10, kindAt: T + 10 },
    { id: 3, title: "pete hegseth hearing", about: "Pete Hegseth", kind: "person", created: T - 30 * 24 * H, seen: T - 30 * 24 * H, kindAt: T - 30 * 24 * H },
  ]);
  assert.equal(recall.subjectStory("warren buffett"), 2);
  const rows = [], sj = new SubjectJoin({ mode: "on", recall, store: { storyJoinPut: (r) => rows.push(r) } });
  assert.equal(sj.forNew("Warren Buffett", null).to, 2);
  assert.equal(sj.fits(1), "umbrella");
  // an OLD story (30 days): only a coin whose own text carries its anchors
  const bare = { mint: "h1", name: "Defense Guy", symbol: "DEF", description: "the new defense guy" };
  const told = { mint: "h2", name: "Hegseth Again", symbol: "HEG", description: "Pete Hegseth hearing round two" };
  assert.equal(sj.forNew("Pete Hegseth", null, bare, T).why, "old");
  assert.equal(sj.forNew("Pete Hegseth", null, told, T).to, 3);
  assert.equal(sj.forNew("Pete Hegseth", null).to, 3, "no coin given: no age check");
  // record: the row is written at once, the counts only when the caller's transaction stands
  const later = [];
  sj.record({ mint: "m1", rule: "subject_new", to: 2, at: T }, (f) => later.push(f));
  assert.equal(rows.length, 1); assert.equal(sj.snapshot().subject.new, 0);
  later.forEach((f) => f());
  assert.equal(sj.snapshot().subject.new, 1);
});

test("one-word names join by name only into a story whose subject they name: BuffettCoin / Buffett Coin yes; Warren Coin, BuffetCoin, Antisocial, Wrapped INU, Jimmy's Margaritaville no", () => {
  const W = "warren buffett";
  for (const n of ["BuffettCoin", "Buffett Coin", "BUFFETT", "buffett inu"]) assert.equal(nameNamesSubject(n, W, "person"), true, n);
  for (const n of ["Warren Coin", "BuffetCoin", "Warren Buffett", "RipMargaritaville", "Margaritaville", "Elizabeth", "Trump Buffett"]) assert.equal(nameNamesSubject(n, W, "person"), false, n);
  assert.equal(nameNamesSubject("BuffettCoin", W, "news_event"), false, "not a person: only the glued key");
  assert.equal(nameNamesSubject("Antisocial", "social trading", "crypto_internal"), false);
  assert.equal(nameNamesSubject("socialtrading", "social trading", "crypto_internal"), true);
  assert.equal(nameNamesSubject("Wrapped INU", "spotify wrapped", "product_company"), false);
  assert.equal(nameNamesSubject("BuffettCoin", W, "person", { common: (w) => w === "buffett" }), false, "a common surname");
});

test("subject keys after the alias rule's Dec 6 widening: the Dec 3 wrong joins still keep their own key", () => {
  const as = (key, kind) => () => ({ key, kind });
  assert.equal(subjectKeyOf("Fortnite Inu", { aliasOf: as("fortnite 2", "product") }).key, "fortnite inu");
  assert.equal(subjectKeyOf("Post Quantum Inu", { aliasOf: as("post quantum crypto narrative", "product") }).key, "post quantum inu");
  assert.equal(subjectKeyOf("Warren Buffet", { aliasOf: as("warren buffett", "person") }).key, "warren buffett");
});
