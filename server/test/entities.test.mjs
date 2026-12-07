// Named things (lib/entities.mjs): key folding, the span and parody checks, the alias table, the per-day counts and the
// umbrella rules. Pure or over an in-memory store; no request is ever made here.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  entityKey, cleanName, checkRef, acronymOf, checkParody, umbrellaKey, EntityStore, MemoryEntityDb, REF_KINDS, REFS_MAX, REFS_VERSION, ENT_ACTIVE,
  DF_SHARE, DF_MIN_TOTAL, KEEP_DAYS, ALL,
} from "../lib/entities.mjs";
import { Db } from "../lib/db.mjs";
import { T0 } from "./helpers/chain.mjs";

const DAY = 86_400;
const dayOf = (s) => new Date(s * 1000).toISOString().slice(0, 10);
const wlfi = { name: "We Literally Fuck Investors", symbol: "WLFI", description: "World Liberty Financial, the Trump family's crypto venture, per Coffeezilla", website: null, twitter: null, post: { handle: "coffeezilla", text: "WLFI holders locked while insiders sold" } };

test("the constants: five kinds, three refs a coin, version 1, 150 listed", () => {
  assert.deepEqual([REF_KINDS, REFS_MAX, REFS_VERSION, ENT_ACTIVE], [["person", "org", "product", "event", "asset"], 3, 1, 150]);
});

test("entity keys fold accents, case, punctuation, a leading 'the' and a possessive; under two letters is no key", () => {
  assert.equal(entityKey("World Liberty Financial"), "world liberty financial");
  assert.equal(entityKey("  The White-Witch!! "), "white witch");
  assert.equal(entityKey("Café Société"), "cafe societe");
  assert.equal(entityKey("Trump's"), "trump");
  assert.equal(entityKey("Seth Meyers’s show"), "seth meyers show");
  assert.equal(entityKey("USD1"), "usd1");
  for (const s of ["", "a", "!!", "-", null, 7]) assert.equal(entityKey(s), "");
  assert.equal(cleanName("World Liberty Financial"), "World Liberty Financial");
  for (const bad of ["$WLFI", "@coffeezilla", "https://x.com/a", "wlfi.com", "x".repeat(61), "!"]) assert.equal(cleanName(bad), "", bad);
});

test("a ref stands only on its own span: found letter for letter in the coin's text; a picture lets a non-person go without one", () => {
  const ok = checkRef({ id: 0, name: "World Liberty Financial", kind: "org", span: "world  liberty financial" }, wlfi);
  assert.deepEqual(ok, { ref: { id: 0, name: "World Liberty Financial", kind: "org", span: "world liberty financial" }, why: null });
  assert.equal(checkRef({ id: 4, name: "WLFI", kind: "asset", span: "WLFI" }, wlfi).ref.id, 4, "the ticker counts as the coin's text");
  assert.equal(checkRef({ id: 0, name: "Coffeezilla", kind: "person", span: "insiders sold" }, wlfi).why, null, "the post counts too");
  assert.deepEqual([
    checkRef({ id: 0, name: "Bitcoin", kind: "asset", span: "Bitcoin" }, wlfi).why,
    checkRef({ id: 0, name: "Bitcoin", kind: "asset", span: "" }, wlfi).why,
    checkRef({ id: 0, name: "WLF", kind: "token", span: "WLFI" }, wlfi).why,
    checkRef({ id: 0, name: "$WLFI", kind: "asset", span: "WLFI" }, wlfi).why,
    checkRef({ id: 0, name: "", kind: "asset", span: "WLFI" }, wlfi).why,
    checkRef(null, wlfi).why,
    checkRef({ id: 0, name: "W", kind: "asset", span: "W" }, wlfi).why,
  ], ["span", "span", "kind", "name", "name", "missing", "name"]);
  // with the picture: a logo may name an org or product; a person is never named from a picture
  assert.deepEqual(checkRef({ id: 0, name: "Nintendo", kind: "org", span: "" }, wlfi, { picture: true }), { ref: { id: 0, name: "Nintendo", kind: "org", span: null }, why: null });
  assert.equal(checkRef({ id: 0, name: "Seth Meyers", kind: "person", span: "" }, wlfi, { picture: true }).why, "span");
  assert.equal(checkRef({ id: -3, name: "World Liberty Financial", kind: "org", span: "WLFI" }, wlfi).ref.id, 0, "a negative id is no id");
});

test("a span is found as whole words only: never inside a longer word; unspaced scripts and signs at its edges are fine", () => {
  const cat = { name: "Fedora Cat", symbol: "FCAT", description: "Nice cat on the fedora. ICE-cold vibes, by U.S. folks", website: null, twitter: null, post: { handle: "a", text: "你好猫咪 rules" } };
  assert.deepEqual([
    checkRef({ id: 0, name: "Federal Reserve", kind: "org", span: "Fed" }, { ...cat, description: "Nice cat on the fedora" }).why,
    checkRef({ id: 0, name: "U.S. Immigration and Customs Enforcement", kind: "org", span: "ICE" }, { ...cat, description: "Nice cat on the fedora" }).why,
    checkRef({ id: 0, name: "Federal Reserve", kind: "org", span: "ed" }, cat).why,
  ], ["span", "span", "span"]);
  assert.equal(checkRef({ id: 0, name: "U.S. Immigration and Customs Enforcement", kind: "org", span: "ICE" }, cat).why, null, "ICE-cold: a hyphen is a word edge");
  assert.equal(checkRef({ id: 0, name: "United States", kind: "org", span: "U.S." }, cat).why, null, "a span ending in a sign");
  assert.equal(checkRef({ id: 0, name: "Ni Hao Cat", kind: "product", span: "你好" }, cat).why, null, "a span inside an unspaced script");
  assert.equal(checkRef({ id: 0, name: "Fedora", kind: "product", span: "fedora" }, cat).why, null);
});

test("joke tickers: the name's initials must spell the coin's own ticker and the model must name that ticker; it only says what the ticker is known as", () => {
  assert.deepEqual(["We Literally Fuck Investors", "Useless Shitty Dollar 1", "United States Dog Shit 1", "Big Titty Coin", "Xtra Massive Ass Season", "I Am Not Corrupt", "Dollar1 test"].map(acronymOf), ["WLFI", "USD1", "USDS1", "BTC", "XMAS", "IANC", "D1T"]);
  const usd1 = { name: "Useless Shitty Dollar 1", symbol: "$usd1" };
  assert.deepEqual(checkParody({ ticker: "USD1", names: ["USD1 stablecoin", "World Liberty Financial", "extra"] }, usd1), { parody: { ticker: "USD1", names: ["USD1 stablecoin", "World Liberty Financial"] }, why: null });
  assert.deepEqual(checkParody({ ticker: "BTC", names: ["Bitcoin"] }, { name: "Big Titty Coin", symbol: "BTC" }).parody, { ticker: "BTC", names: ["Bitcoin"] });
  assert.equal(checkParody({ ticker: "XMAS", names: ["Christmas"] }, { name: "Xtra Massive Ass Season", symbol: "XMAS" }).why, null);
  assert.deepEqual([
    checkParody({ ticker: "", names: [] }, usd1).why,
    checkParody(null, usd1).why,
    checkParody({ ticker: "TRUMP", names: ["Official Trump"] }, { name: "I Am Not Corrupt", symbol: "TRUMP" }).why,
    checkParody({ ticker: "USD", names: ["US dollar"] }, usd1).why,
    checkParody({ ticker: "USD1", names: ["$USD1", ""] }, usd1).why,
    checkParody({ ticker: "WLFI", names: ["World Liberty Financial"] }, { name: "We Literally Fuck Investors Now", symbol: "WLFI" }).why,
    checkParody({ ticker: "A", names: ["x"] }, { name: "Alpha", symbol: "A" }).why,
  ], ["none", "none", "acronym", "ticker", "names", "acronym", "symbol"]);
  // "United States Dog Shit 1" spells USDS1, not USD1: not a parody of its ticker by this rule
  assert.equal(checkParody({ ticker: "USD1", names: ["USD1 stablecoin"] }, { name: "United States Dog Shit 1", symbol: "USD1" }).why, "acronym");
});

for (const [label, mk] of [["memory", () => new MemoryEntityDb()], ["sqlite", () => new Db(":memory:")]]) {
  test(`the alias table (${label}): a name or span finds its entity again; an offered id wins; a NEVER or taken alias is refused`, () => {
    const db = mk(), ents = new EntityStore({ db, now: () => T0 * 1000 });
    const a = ents.resolve("World Liberty Financial", "org", { span: "WLFI", nowS: T0 });
    assert.deepEqual(a, { id: 1, created: true });
    assert.deepEqual(ents.resolve("WLFI", "asset", { nowS: T0 + 5 }), { id: 1, created: false }, "the span's key became an alias");
    assert.deepEqual(ents.resolve("the world liberty financial’s", "org", { nowS: T0 + 6 }), { id: 1, created: false });
    // poisoning: a span that is a NEVER word never becomes an alias
    const tm = ents.resolve("Trump Media", "org", { span: "Trump", nowS: T0 + 7 });
    const tr = ents.resolve("Trump", "person", { nowS: T0 + 8 });
    assert.notEqual(tm.id, tr.id);
    // a taken alias is not moved to another entity
    const usd1 = ents.resolve("USD1 stablecoin", "asset", { span: "WLFI", nowS: T0 + 9 });
    assert.notEqual(usd1.id, 1);
    assert.equal(ents.resolve("WLFI", "asset", { nowS: T0 + 10 }).id, 1);
    // an offered id is taken when the ref agrees with it (a shared word, an alias); a listed id it does not agree with
    // (a wrong row of the list) is ignored, and no alias is left behind
    assert.equal(ents.resolve("USD1", "asset", { offeredId: usd1.id, nowS: T0 + 11 }).id, usd1.id, "the entity's own word");
    assert.equal(ents.resolve("World Liberty", "org", { offeredId: 1, nowS: T0 + 11 }).id, 1, "a shorter form of the name");
    const moo = ents.resolve("Moo Deng", "person", { offeredId: 1, span: "MooDeng hippo", nowS: T0 + 11 });
    assert.notEqual(moo.id, 1, "a wrong offered id is ignored");
    assert.equal(moo.created, true);
    assert.equal(ents.resolve("moodeng hippo", "person", { nowS: T0 + 11 }).id, moo.id, "the span became Moo Deng's alias, not WLF's");
    assert.equal(ents.resolve("Moo Deng", "person", { nowS: T0 + 11 }).id, moo.id);
    assert.equal(ents.stats.offerRefused, 1);
    assert.equal(ents.resolve("Trump Family", "person", { offeredId: tm.id, nowS: T0 + 11 }).id === tm.id, false, "a NEVER word is no agreement");
    assert.equal(ents.resolve("Fresh Thing", "event", { offeredId: 999, nowS: T0 + 12 }).created, true);
    assert.equal(ents.resolve("!", "org"), null);
    // the request's list: most recently seen first
    assert.deepEqual(ents.active(2).map((x) => x.name), ["Fresh Thing", "Trump Family"]);
    assert.ok(ents.stats.aliasRefused >= 2);
    const s = ents.snapshot(T0);
    assert.deepEqual([s.entities, s.created, s.offerRefused], [7, 7, 2]);
    assert.ok(s.aliases >= 6);
  });

  test(`refs per coin (${label}): stored and read back, a parody's ticker, each coin counted once per UTC day per entity and once under all`, () => {
    const db = mk(), ents = new EntityStore({ db, now: () => T0 * 1000 });
    const w = ents.resolve("World Liberty Financial", "org", { nowS: T0 }).id, s = ents.resolve("USD1 stablecoin", "asset", { nowS: T0 }).id;
    ents.setRefs("usd1", [{ id: s, how: "parody", span: "USD1" }, { id: w, how: "parody", span: "USD1" }, { id: w, how: "parody", span: "USD1" }], T0);
    ents.setRefs("wlfi", [{ id: w, how: "ref", span: "WLFI" }], T0);
    ents.setRefs("none", [], T0);
    assert.deepEqual(ents.refsOf("usd1").map((r) => [r.name, r.how, r.span]).sort(), [["USD1 stablecoin", "parody", "USD1"], ["World Liberty Financial", "parody", "USD1"]]);
    assert.deepEqual([ents.parodyOf("usd1"), ents.parodyOf("wlfi"), ents.refsOf("none"), ents.refsOf("never")], [{ ticker: "USD1" }, null, [], []]);
    // read again the same day: nothing counted twice; a new entity that day is counted
    ents.setRefs("wlfi", [{ id: w, how: "ref", span: "WLFI" }, { id: s, how: "ref", span: "USD1" }], T0 + 60);
    const day = dayOf(T0);
    const n = (id) => db.entDaysOf(id, day).find((r) => r.day === day)?.coins ?? 0;
    assert.deepEqual([n(ALL), n(w), n(s)], [3, 2, 2]);
    // the next day it counts again
    ents.setRefs("wlfi", [{ id: w, how: "ref", span: "WLFI" }], T0 + DAY);
    assert.equal(db.entDaysOf(ALL, day).length, 2);
    // KEEP_DAYS later the coin rows and day rows go
    const gone = ents.trim(T0 + DAY + KEEP_DAYS * DAY + 1);
    assert.ok(gone.refs >= 3 && gone.days >= 3, JSON.stringify(gone));
    assert.deepEqual(ents.refsOf("wlfi"), []);
  });
}

test("umbrellas are decided by fixed rules over counted rows: a NEVER or standing name, 3+ coins on 4+ of 7 days, or a share above 2% of 500+ coins read", () => {
  const db = new Db(":memory:"), ents = new EntityStore({ db, now: () => T0 * 1000 });
  const id = (name) => ents.resolve(name, "org", { nowS: T0 }).id;
  const xmas = id("Christmas"), trump = id("Donald Trump"), musk = id("Elon Musk"), btc = id("Bitcoin"), wlf = id("World Liberty Financial"), seth = id("Seth Meyers"), big = id("Acme Robot");
  assert.deepEqual([umbrellaKey("christmas"), umbrellaKey("donald trump"), umbrellaKey("world liberty financial"), umbrellaKey("bitcoin"), umbrellaKey("btc")], [true, true, false, true, true]);
  const today = dayOf(T0);
  // the first hour after switching on: 60 coins read, 3 carry WLF (5%): too few reads to judge a share, so it is specific
  db.entDayAdd(today, ALL, 60); db.entDayAdd(today, wlf, 3);
  const early = ents.df(wlf, T0);
  assert.deepEqual([early.umbrella, early.why, early.cold, early.total], [false, null, true, 60]);
  assert.ok(early.share > DF_SHARE && early.total < DF_MIN_TOTAL);
  assert.equal(ents.specific(btc, T0), false, "Bitcoin is an umbrella by name from the first hour");
  // the end of day one (cold): 1,500 coins read, a burst of 20 WLF coins (1.3%) stays specific; a thing over 2% does not
  const ents1 = new EntityStore({ db, now: () => T0 * 1000 });
  db.entDayAdd(today, ALL, 1440); db.entDayAdd(today, wlf, 17); db.entDayAdd(today, big, 40); db.entDayAdd(today, seth, 3);
  const df = ents1.df(wlf, T0);
  assert.deepEqual([df.umbrella, df.cold, df.days, df.coins, df.total], [false, true, 1, 20, 1500]);
  assert.deepEqual([ents1.df(big, T0).umbrella, ents1.df(big, T0).why], [true, "share"]);
  assert.deepEqual([xmas, trump, musk, btc].map((x) => ents1.df(x, T0).why), ["never", "never", "never", "never"]);
  // warm (3+ days recorded): the 40-coin day is under 2% of the week; a thing carried by 3+ coins on 4 of 7 days is an umbrella
  const ents2 = new EntityStore({ db, now: () => T0 * 1000 });
  for (let k = 1; k <= 3; k++) db.entDayAdd(dayOf(T0 - k * DAY), ALL, 1000);
  for (let k = 1; k <= 3; k++) db.entDayAdd(dayOf(T0 - k * DAY), seth, 3);
  assert.deepEqual([ents2.df(big, T0).umbrella, ents2.df(big, T0).cold], [false, false]);
  assert.deepEqual([ents2.df(seth, T0).why, ents2.df(seth, T0).carriedDays], ["days", 4]);
  assert.equal(ents2.specific(wlf, T0), true);
  // days older than the 7-day window do not count
  const ents3 = new EntityStore({ db, now: () => T0 * 1000 });
  assert.equal(ents3.df(seth, T0 + 4 * DAY).umbrella, false);
  // memoised: a new row inside 10 minutes is not seen; after it is
  db.entDayAdd(today, wlf, 200); // 220 of 4,700: over 2%
  assert.equal(ents2.specific(wlf, T0 + 60), true);
  assert.equal(ents2.specific(wlf, T0 + 601), false);
  assert.equal(ents2.df(424242, T0).umbrella, true, "an unknown id never links");
});

test("ALIAS_STRICT: a stored loose alias (warren -> Warren Buffett) is used under off and shadow, ignored under on; a loose span is not written under on; an offered id by a shared word only when the ref's strong words are the entity's", () => {
  const seed = (mode) => {
    const ents = new EntityStore({ aliasMode: mode });
    const wb = ents.resolve("Warren Buffett", "person", { nowS: T0 });
    ents.db.aliasAdd("warren", wb.id); ents.db.aliasAdd("him", wb.id);
    return { ents, id: wb.id };
  };
  for (const mode of ["off", "shadow"]) {
    const { ents, id } = seed(mode);
    assert.equal(ents.resolve("Warren", "person", { nowS: T0 + 1 }).id, id, mode);
    assert.equal(ents.resolve("Elizabeth Warren", "person", { offeredId: id, nowS: T0 + 2 }).id, id, `${mode}: today's loose word join`);
  }
  const sh = seed("shadow").ents;
  sh.resolve("Warren", "person", { nowS: T0 + 1 });
  assert.equal(sh.snapshot().aliasStrict.aliasLoose, 1);
  const { ents, id } = seed("on");
  const w = ents.resolve("Warren", "person", { nowS: T0 + 1 });
  assert.notEqual(w.id, id); assert.equal(w.created, true);
  assert.equal(ents.resolve("Warren", "person", { nowS: T0 + 2 }).id, w.id, "the same entity next time (by its key)");
  assert.notEqual(ents.resolve("Elizabeth Warren", "person", { offeredId: id, nowS: T0 + 3 }).id, id, "Elizabeth Warren is refused as Warren Buffett");
  assert.notEqual(ents.resolve("Jimmy Buffett", "person", { offeredId: id, nowS: T0 + 3 }).id, id);
  assert.equal(ents.resolve("Buffett", "person", { offeredId: id, nowS: T0 + 4 }).id, id, "his surname agrees");
  assert.equal(ents.resolve("Warren Buffett", "person", { offeredId: id, nowS: T0 + 4 }).id, id);
  // a loose span ("him") never becomes an alias under on; a distinctive one does
  ents.resolve("Warren Buffett", "person", { span: "Oracle", nowS: T0 + 5 });
  assert.equal(ents.db.entByAlias("oracle"), null);
  ents.resolve("Warren Buffett", "person", { span: "WarrenBuffett", nowS: T0 + 6 });
  assert.equal(ents.db.entByAlias("warrenbuffett"), id);
  assert.ok(ents.snapshot().aliasStrict.aliasNotWritten >= 1);
  // off: every answer exactly as without the setting
  const a = new EntityStore(), b = new EntityStore({ aliasMode: "off" });
  for (const s of [a, b]) { s.resolve("Warren Buffett", "person", { span: "Warren", nowS: T0 }); s.resolve("Warren", "person", { nowS: T0 + 1 }); }
  assert.deepEqual([...a.db.aliases], [...b.db.aliases]);
  assert.equal(b.snapshot().aliasStrict, undefined);
});

test("ALIAS_STRICT health: refusals counted by reason, stage 2 acceptances (ticker, blend, ...) counted and sampled apart", () => {
  const ents = new EntityStore({ aliasMode: "shadow" });
  const btc = ents.resolve("Bitcoin", "asset", { nowS: T0 });
  const wb = ents.resolve("Warren Buffett", "person", { nowS: T0 });
  ents.db.aliasAdd("btc", btc.id); ents.db.aliasAdd("warren", wb.id);
  assert.equal(ents.resolve("BTC", "asset", { nowS: T0 + 1 }).id, btc.id);
  ents.resolve("Warren", "person", { nowS: T0 + 2 });
  const a = ents.snapshot().aliasStrict;
  assert.equal(a.aliasLoose, 1);
  assert.deepEqual(a.looseBy, { given_name: 1 });
  assert.equal(a.last.at(-1).why, "given_name");
  assert.deepEqual(a.widened, { ticker: 1 });
  assert.deepEqual(a.lastWidened.map((x) => [x.alias, x.why]), [["btc", "ticker"]]);
  // under on the ticker is the same entity too
  const on = new EntityStore({ aliasMode: "on" });
  const b2 = on.resolve("Bitcoin", "asset", { nowS: T0 });
  on.db.aliasAdd("btc", b2.id);
  assert.equal(on.resolve("BTC", "asset", { nowS: T0 + 1 }).id, b2.id);
});
