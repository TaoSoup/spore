// Distinctive aliases (ALIAS_STRICT, lib/alias-rule.mjs; Fable plan step 4a): which entity aliases may stand as join
// keys. Measured on the live alias table (read-only): the 28 aliases of Warren Buffett split as the design says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { aliasDistinctive, wordsAgree, strongWords, commonFromBaseline, WEAK } from "../lib/alias-rule.mjs";

const BUFFETT = { key: "warren buffett", kind: "person" };

test("Warren Buffett's 28 stored aliases: the distinctive ones kept, the loose ones dropped", () => {
  const kept = ["buffett", "buffettcoin", "buffettworld", "warrenbuffet", "warrenbuffett", "warren buffett", "warren baffett", "warren buffcat", "warren buffet", "warren buffets", "warrent buffett", "werrun beffutt"];
  // 2+ words that are not a spelling of his name are no join key either (review: "warren currency" shares only the given name)
  const dropped = ["warren", "buffet", "him", "currency", "berkshire", "buffetpad", "barkshire", "berk30", "buffcat", "buffdroid", "buffois", "warrennn", "warren buffmas", "warren currency", "warren house", "warren wisdom"];
  assert.equal(kept.length + dropped.length, 28);
  for (const a of kept) assert.equal(aliasDistinctive(a, BUFFETT).ok, true, a);
  for (const a of dropped) assert.equal(aliasDistinctive(a, BUFFETT).ok, false, a);
  assert.equal(aliasDistinctive("warren", BUFFETT).why, "given_name");
  assert.equal(aliasDistinctive("him", BUFFETT).why, "weak");
  assert.equal(aliasDistinctive("warrenbuffett", BUFFETT).why, "glued");
});

test("never an alias: oracle / omaha for Buffett, melania for Trump, jensen for Nvidia, claude for Anthropic, energy / bloom for Bloom Energy; trump for Donald Trump is", () => {
  assert.equal(aliasDistinctive("oracle", BUFFETT).ok, false);
  assert.equal(aliasDistinctive("omaha", BUFFETT).ok, false);
  assert.equal(aliasDistinctive("melania", { key: "donald trump", kind: "person" }).ok, false);
  assert.equal(aliasDistinctive("jensen", { key: "nvidia", kind: "org" }).ok, false);
  assert.equal(aliasDistinctive("claude", { key: "anthropic", kind: "org" }).ok, false);
  assert.equal(aliasDistinctive("energy", { key: "bloom energy", kind: "org" }).ok, false);
  assert.equal(aliasDistinctive("bloom", { key: "bloom energy", kind: "org" }).why, "part_of_name");
  assert.equal(aliasDistinctive("trump", { key: "donald trump", kind: "person" }).ok, true);
  // a nickname shares no word with the key: it cannot be told from a wrong link, so it is no join key either
  assert.equal(aliasDistinctive("oracle of omaha", BUFFETT).ok, false);
  // no letter folding: buffet is not buffett
  assert.equal(aliasDistinctive("buffet", BUFFETT).ok, false);
});

test("the baseline: a key word launch names use commonly is no alias alone; without a baseline the structural rules stand", () => {
  const apple = { key: "apple inc", kind: "org" }, person = { key: "jimmy buffett", kind: "person" };
  assert.equal(aliasDistinctive("buffett", person, { common: (w) => w === "buffett" }).why, "common");
  assert.equal(aliasDistinctive("buffett", person).ok, true);
  const base = { launches: 10_000, get: (w) => (w === "buffett" ? { C: 5 } : w === "rare" ? { C: 0 } : null) };
  const common = commonFromBaseline(() => base);
  assert.equal(common("buffett"), true); assert.equal(common("rare"), false); assert.equal(common("nothing"), false);
  assert.equal(commonFromBaseline(() => null)("buffett"), false);
  assert.equal(aliasDistinctive("apple", apple).why, "part_of_name");
});

test("wordsAgree: every strong word of the ref is the entity's and one is not the given name", () => {
  assert.equal(wordsAgree("buffett", BUFFETT), true);
  assert.equal(wordsAgree("warren buffett", BUFFETT), true);
  assert.equal(wordsAgree("elizabeth warren", BUFFETT), false);
  assert.equal(wordsAgree("jimmy buffett", BUFFETT), false);
  assert.equal(wordsAgree("warren", BUFFETT), false);
  assert.equal(wordsAgree("rip warren buffett", BUFFETT), true, "memorial words are weak");
  assert.deepEqual(strongWords("rip michael caine coin"), ["michael", "caine"]);
  assert.ok(WEAK.has("official") && WEAK.has("inu") && WEAK.has("rip"));
});

test("2+ word aliases must spell the entity's own name: a wrong link is no join key (review of step 4)", () => {
  for (const a of ["elizabeth warren", "jimmy buffett", "warren currency"]) assert.equal(aliasDistinctive(a, BUFFETT).why, "other_words", a);
  assert.equal(aliasDistinctive("hal finney", { key: "peanut the squirrel", kind: "animal" }).ok, false);
  assert.equal(aliasDistinctive("black friday", { key: "cyber monday", kind: "event" }).ok, false);
  assert.equal(aliasDistinctive("frontier ai", { key: "artificial intelligence", kind: "topic" }).ok, false);
  assert.equal(aliasDistinctive("lemon pig", { key: "moo deng", kind: "animal" }).ok, false);
  assert.equal(aliasDistinctive("mariah carey defrosting", { key: "alon cohen", kind: "person" }).ok, false);
  // spellings, glued forms and initials stay
  assert.equal(aliasDistinctive("warren buffet", BUFFETT).why, "words");
  assert.equal(aliasDistinctive("rip warren buffett", BUFFETT).why, "words");
  assert.equal(aliasDistinctive("gta 6", { key: "grand theft auto vi", kind: "product" }).why, "acronym");
  assert.equal(aliasDistinctive("gta vi", { key: "grand theft auto vi", kind: "product" }).why, "acronym");
  assert.equal(aliasDistinctive("spider man", { key: "spiderman", kind: "person" }).why, "glued");
  assert.equal(aliasDistinctive("peter parker", { key: "spider man", kind: "person" }).ok, false);
  assert.equal(aliasDistinctive("pump fun", { key: "pump fun", kind: "org" }).why, "key");
});
