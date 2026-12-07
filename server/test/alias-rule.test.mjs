// Distinctive aliases (ALIAS_STRICT, lib/alias-rule.mjs; Fable plan step 4a): which entity aliases may stand as join
// keys. Measured on the live alias table (read-only): the 28 aliases of Warren Buffett split as the design says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { aliasDistinctive, wordsAgree, strongWords, commonFromBaseline, WEAK } from "../lib/alias-rule.mjs";

const BUFFETT = { key: "warren buffett", kind: "person" };

test("Warren Buffett's 28 stored aliases: the distinctive ones kept, the loose ones dropped", () => {
  const kept = ["buffett", "buffettcoin", "warrenbuffet", "warrenbuffett", "warren buffett", "warren baffett", "warren buffcat", "warren buffet", "warren buffets", "warrent buffett", "werrun beffutt"];
  // 2+ words that are not a spelling of his name are no join key either (review: "warren currency" shares only the given name)
  const dropped = ["warren", "buffet", "him", "currency", "berkshire", "buffetpad", "barkshire", "berk30", "buffcat", "buffdroid", "buffois", "warrennn", "warren buffmas", "warren currency", "warren house", "warren wisdom",
    // Dec 4: a glued word that adds letters of its own names something else, as "warren buffett world" would
    "buffettworld"];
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

test("an alias or ref name that adds a word of its own names something else (review of the shadow switches, Dec 4)", () => {
  const FN2 = { key: "fortnite 2", kind: "product" }, PQC = { key: "post quantum crypto narrative", kind: "product" };
  // the two wrong subject_new joins of Dec 3: "inu" is weak, so the strong words alone passed as "words"
  assert.deepEqual(aliasDistinctive("fortnite inu", FN2), { ok: false, why: "added_words" });
  assert.deepEqual(aliasDistinctive("post quantum inu", PQC), { ok: false, why: "added_words" });
  for (const [a, e] of [["tesla cat", { key: "tesla", kind: "org" }], ["schrodinger cat", { key: "erwin schrodinger", kind: "person" }], ["girl wojak", { key: "wojak", kind: "event" }], ["grok bot dog", { key: "grok", kind: "product" }], ["post quantum money", PQC]])
    assert.equal(aliasDistinctive(a, e).ok, false, a);
  assert.equal(wordsAgree("fortnite inu", FN2), false);
  assert.equal(wordsAgree("post quantum inu", PQC), false);
  assert.equal(wordsAgree("fortnite 2", FN2), true);
  // neutral words, descriptors, memorial words: the same thing
  for (const [a, e] of [["rip warren buffett", BUFFETT], ["the buffett coin", BUFFETT], ["fortnite game", { key: "fortnite", kind: "product" }], ["grok ai", { key: "grok", kind: "product" }], ["simpsons episode", { key: "simpsons", kind: "product" }], ["official shiba inu token", { key: "shiba inu", kind: "asset" }]])
    assert.equal(aliasDistinctive(a, e).ok, true, a);
  assert.equal(wordsAgree("rip warren buffett coin", BUFFETT), true);
  // numbers: a version of a thing with no number is the same thing; another number than the key's is not
  for (const [a, e] of [["grok 5", { key: "grok", kind: "product" }], ["rsa 2048", { key: "rsa encryption", kind: "asset" }], ["optimus v3", { key: "optimus", kind: "product" }], ["fortnite ii", FN2]])
    assert.equal(aliasDistinctive(a, e).ok, true, a);
  assert.deepEqual(aliasDistinctive("fortnite 3", FN2), { ok: false, why: "added_words" });
  assert.equal(wordsAgree("fortnite 3", FN2), false);
  // a ticker inside a key word; the key's letters split differently ("glued", checked after the added word)
  assert.equal(aliasDistinctive("dogecoin doge", { key: "dogecoin", kind: "asset" }).ok, true);
  assert.equal(aliasDistinctive("dogwifhat wif", { key: "dogwifhat", kind: "asset" }).ok, true);
  for (const [a, k] of [["4 chan", "4chan"], ["space x", "spacex"], ["mr beast", "mrbeast"], ["pause ai", "pauseai"], ["youtu be", "youtube"]])
    assert.equal(aliasDistinctive(a, { key: k, kind: "org" }).ok, true, a);
  // site endings as the last word; "year of the ..."; 2-letter function words in memorial phrases
  assert.equal(aliasDistinctive("axiom trade", { key: "axiom", kind: "product" }).ok, true);
  assert.equal(aliasDistinctive("j7tracker io", { key: "j7tracker", kind: "product" }).ok, true);
  assert.equal(aliasDistinctive("year of the fire goat", { key: "fire goat", kind: "event" }).ok, true);
  assert.equal(aliasDistinctive("rest in peace warren buffett", BUFFETT).ok, true);
  // "7up", "5g", "100x" are not version numbers; "v3" and "3" are the same version
  assert.equal(aliasDistinctive("fortnite 7up", { key: "fortnite", kind: "product" }).ok, false);
  assert.equal(aliasDistinctive("optimus 3", { key: "optimus v3", kind: "product" }).ok, true);
  assert.equal(aliasDistinctive("haru 4b", { key: "haru", kind: "product" }).ok, true);
});

test("one glued word adds nothing besides its key word: the Dec 3 wrong joins written as one word stay refused (review, Dec 4)", () => {
  const FN2 = { key: "fortnite 2", kind: "product" }, BTC = { key: "bitcoin", kind: "asset" };
  for (const [a, e] of [["fortniteinu", FN2], ["postquantuminu", { key: "post quantum crypto narrative", kind: "product" }], ["schrodingerscat", { key: "erwin schrodinger", kind: "person" }], ["qbitcoin", BTC], ["buffettworld", BUFFETT], ["bitcoinsat", BTC], ["isabitcoin", BTC], ["fortnite3", FN2]])
    assert.deepEqual(aliasDistinctive(a, e), { ok: false, why: "added_letters" }, a);
  for (const [a, e] of [["buffettcoin", BUFFETT], ["thebuffett", BUFFETT], ["bitcoins", BTC], ["bitcoin2026", BTC], ["anthropicai", { key: "anthropic", kind: "org" }], ["postquantum", { key: "post quantum crypto narrative", kind: "product" }]])
    assert.equal(aliasDistinctive(a, e).ok, true, a);
  assert.equal(aliasDistinctive("space x", { key: "spacex", kind: "org" }).why, "glued");
});

// Dec 6 widening (stage 2): measured on the coin_refs linked through stored aliases Dec 4-6, most refusals were right
// links (tickers, a mononym, spellings, seasonal endings, own sites); the wrong links of that list stay refused.
test("stage 2: tickers, own names, spellings, glued endings and own web addresses name the entity", () => {
  const E = (key, kind) => ({ key, kind });
  const ok = [
    ["btc", E("bitcoin", "asset"), "ticker"], ["xbt", E("bitcoin", "asset"), "ticker"], ["usdc", E("usd coin", "asset"), "ticker"],
    ["zec", E("zcash", "asset"), "ticker"], ["pqc", E("post quantum crypto narrative", "product"), "ticker"],
    ["nvda", E("nvidia", "org"), "ticker"], ["nvdax", E("nvidia", "org"), "ticker"], ["spcx", E("spacex", "org"), "ticker"],
    ["tsla", E("tesla", "org"), "ticker"], ["tslax", E("tesla", "org"), null], ["gta", E("grand theft auto", "product"), "ticker"],
    ["wlfi", E("world liberty financial", "org"), "ticker"],
    ["satoshi", E("satoshi nakamoto", "person"), "own_name"], ["zatoshi", E("satoshi nakamoto", "person"), "spelling"],
    ["satoshicoin", E("satoshi nakamoto", "person"), "blend"], ["fiona", E("fiona the hippo", "person"), "own_name"],
    ["duval", E("duval the white bull", "product"), "own_name"], ["peanutcoin", E("peanut the squirrel", "person"), "blend"],
    ["hannukah", E("hanukkah", "event"), "spelling"], ["hanukah", E("hanukkah", "event"), "spelling"],
    ["hannukkah", E("hanukkah", "event"), "spelling"], ["hanukkat", E("hanukkah", "event"), "spelling"],
    ["hanukkoin", E("hanukkah", "event"), "blend"], ["nvdia", E("nvidia", "org"), null], ["bitcorn", E("bitcoin", "asset"), "spelling"],
    ["dogemas", E("dogecoin", "asset"), "blend"], ["cheemsmas", E("cheems", "org"), "blend"],
    ["jensenmas", E("jensen huang", "person"), "blend"], ["huangmas", E("jensen huang", "person"), "blend"],
    ["grokcoin", E("grok", "product"), "blend"], ["grokbot", E("grok", "product"), "blend"], ["catecoin", E("cate", "person"), "blend"],
    ["trevorbrightonart com", E("trevor brighton", "person"), "site"], ["zcash com", E("zcash", "asset"), "site"],
    ["peta org", E("peta", "org"), "site"], ["tiktok com", E("tiktok", "org"), "site"],
    ["portals fortnite com", E("fortnite 2", "product"), "site"], ["4chan business", E("4chan", "org"), "site"],
    ["pqc market", E("post quantum crypto narrative", "product"), "site"],
  ];
  for (const [a, e, why] of ok) {
    const v = aliasDistinctive(a, e);
    assert.equal(v.ok, true, `${a} -> ${e.key}`);
    if (why) assert.equal(v.why, why, `${a} -> ${e.key}`);
  }
});

test("stage 2 keeps the wrong links of the Dec 4-6 list refused", () => {
  const E = (key, kind) => ({ key, kind });
  const PQC = E("post quantum crypto narrative", "product"), BTC = E("bitcoin", "asset");
  const refused = [
    ...["barron trump", "barron", "donald"].map((a) => [a, E("donald trump", "person")]),
    ...["alon", "marvin", "elonmas"].map((a) => [a, E("elon musk", "person")]),
    ...["usdt", "dollar"].map((a) => [a, E("usd coin", "asset")]),
    ...["cryptocurrency", "btcs", "sats", "bitcoin2x", "bitcoinup", "qbitcoin"].map((a) => [a, BTC]),
    ...["burger", "fries", "mcjob"].map((a) => [a, E("mcdonald", "org")]),
    ["bottom", E("generational bottom", "asset")],
    ...["ant", "jensen"].map((a) => [a, E("nvidia", "org")]),
    ...["ml kem 768", "claude", "claude code"].map((a) => [a, E("anthropic", "org")]),
    ["codex", E("openai", "org")],
    ...["charizard", "pokemon cards"].map((a) => [a, E("pokemon", "product")]),
    ["grok build", E("grok", "product")], ["buttcoin", E("vaguepost", "product")],
    ["black swan event", E("dog in pain", "product")], ["purple bull", E("duval the white bull", "product")],
    ...["abtcsol", "tribeonsol site", "sol"].map((a) => [a, E("solana", "asset")]),
    ...["fortnite inu", "fortniteinu", "fortniteinu com"].map((a) => [a, E("fortnite 2", "product")]),
    ["fortniteinu com", E("fortnite", "product")],
    ...["post quantum inu", "postquantuminu"].map((a) => [a, PQC]),
    ...["warren", "warrenmas", "warrencoin", "buffet", "buffetpad"].map((a) => [a, BUFFETT]),
    ["peter", E("peter griffin", "person")], ["eric", E("eric trump", "person")],
    ["satoshi", E("satoshi kon", "person")], ["jensen", E("jensen ackles", "person")],
    ...["bloom", "energy"].map((a) => [a, E("bloom energy", "org")]),
    ["pve", E("pve runner", "product")], ["npc", E("wojak", "event")], ["mstr", E("michael saylor", "person")],
    ["4plebs org", E("4chan", "org")], ["microsoft com", E("clippy", "product")], ["hannukat", E("ni hao cat", "org")],
    ["cat", E("caterpillar", "org")], ["pizza", E("pizza hut cofounder dan carney", "person")],
    // two edits in a short word make another word (re-measure, Dec 7)
    ["gooby", E("gubby", "product")], ["nascat", E("nasdaq", "org")], ["ginnan", E("ginchan the japanese cat", "animal")],
  ];
  for (const [a, e] of refused) assert.equal(aliasDistinctive(a, e).ok, false, `${a} -> ${e.key}`);
});

test("stage 2 and the baseline: a listed own name needs no baseline; tickers, key-word blends and prefix blends do", () => {
  const PEANUT = { key: "peanut the squirrel", kind: "person" }, SATOSHI = { key: "satoshi nakamoto", kind: "person" };
  assert.deepEqual(aliasDistinctive("peanut", PEANUT, { common: () => true }), { ok: true, why: "own_name" });
  assert.deepEqual(aliasDistinctive("satoshi", SATOSHI, { common: () => true }), { ok: true, why: "own_name" });
  // with a baseline that calls every word common (the live one counts popular names: spcx, gta, pqc, doge, grok, fiona),
  // tickers, blends and listed own names still pass (re-check, Dec 7)
  const all = { common: () => true };
  for (const [a, e] of [["spcx", { key: "spacex", kind: "org" }], ["gta", { key: "grand theft auto vi", kind: "product" }], ["wlfi", { key: "world liberty financial", kind: "org" }],
    ["pqc", { key: "post quantum cryptography", kind: "product" }], ["pqc market", { key: "post quantum cryptography", kind: "product" }], ["btc", { key: "bitcoin", kind: "asset" }],
    ["dogemas", { key: "dogecoin", kind: "asset" }], ["grokcoin", { key: "grok", kind: "product" }], ["fiona", { key: "fiona the hippo", kind: "person" }],
    ["peanut", PEANUT]])
    assert.equal(aliasDistinctive(a, e, all).ok, true, a);
  for (const a of ["doomcoin", "doommas"]) assert.equal(aliasDistinctive(a, { key: "doctor doom", kind: "person" }).ok, false, a);
});

test("review of the widening (Dec 7): plain words, glued words, word endings, unlisted 'X the Y' names and word stems stay refused", () => {
  const E = (key, kind) => ({ key, kind });
  const refused = [
    // plain words read as tickers
    ["space", E("spacex", "org")], ["honey", E("honeytokens", "product")], ["stark", E("starknet", "product")], ["fort", E("fortnite", "product")],
    ["chris", E("christmas", "event")], ["tea", E("tesla", "org")], ["vamp", E("vamps", "product")], ["gol", E("gold", "asset")],
    // another word glued on, read as a spelling
    ["starkcat", E("starknet", "product")], ["anthropad", E("anthropic", "org")], ["clownflare", E("cloudflare", "org")], ["fortnify", E("fortnite", "product")],
    // a word ending that adds a word
    ["bitcoin market", E("bitcoin", "asset")], ["pepe club", E("pepe", "asset")], ["solana market", E("solana", "asset")], ["trump market", E("trump", "person")],
    // an unlisted "X the Y": a person's name or a country
    ["jonathan", E("jonathan the oldest tortoise", "person")], ["niger", E("niger the cat", "person")], ["frankie", E("frankie the capuchin monkey", "person")],
    // a word stem of a one-word key
    ["pumpbot", E("pumpfun", "product")], ["pumpcoin", E("pumpfun", "product")], ["pumptoken", E("pumpfun", "product")],
    // re-check: a vowel inside a ticker makes a word; one letter swapped in a short word makes another
    ["hank", E("hanukkah", "event")], ["bitman", E("batman", "person")], ["batmen", E("batman", "person")],
  ];
  for (const [a, e] of refused) assert.equal(aliasDistinctive(a, e).ok, false, `${a} -> ${e.key}`);
  const ok = [["usdc", E("usd coin", "asset")], ["4chan business", E("4chan", "org")], ["pqc market", E("post quantum crypto narrative", "product")],
    ["nasa gov", E("nasa", "org")], ["federalreserve gov", E("federal reserve", "org")], ["lattice2 site", E("lattice2", "product")],
    ["poppy", E("poppy the opossum", "person")], ["hannukah", E("hanukkah", "event")], ["ansemas", E("ansem", "person")],
    ["x com", E("x", "org")], ["nvdia", E("nvidia", "org")]];
  for (const [a, e] of ok) assert.equal(aliasDistinctive(a, e).ok, true, `${a} -> ${e.key}`);
});

test("stage 2 never widens a 2+ word alias except its own web address", () => {
  const cases = [["elizabeth warren", BUFFETT], ["warren currency", BUFFETT], ["warren buffmas", BUFFETT], ["hal finney", { key: "peanut the squirrel", kind: "animal" }],
    ["black friday", { key: "cyber monday", kind: "event" }], ["tesla cat", { key: "tesla", kind: "org" }], ["girl wojak", { key: "wojak", kind: "event" }],
    ["post quantum money", { key: "post quantum crypto narrative", kind: "product" }], ["fortnite 3", { key: "fortnite 2", kind: "product" }],
    ["bitcoin cat", { key: "bitcoin", kind: "asset" }], ["pokemon inu", { key: "pokemon", kind: "product" }]];
  for (const [a, e] of cases) assert.equal(aliasDistinctive(a, e).ok, false, `${a} -> ${e.key}`);
});
