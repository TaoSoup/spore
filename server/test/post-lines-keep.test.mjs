// Post lines, the Dec 2 settings (lib/post-lines.mjs): POST_LINES_KEEP (a line that passed the checks but keeps none
// of its post's numbers, or none of its 2+ names, is asked once more alone with them named; the second line is used
// only when it passes the checks, the first stays otherwise; never blocks; links, handles and money figures never ask),
// the 'local' instructions (only when chosen; they carry the few-shot examples, each of which passes the checks), the
// batch size option, and that with all of them off every request and stored row is as before. A fake client, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PostLines, BATCH, SYSTEM_TEXT, LOCAL_SYSTEM_TEXT, LOCAL_LINE_EXAMPLES, LOCAL_WORDS_MIN, LOCAL_WORDS_MAX, WORDS_MAX, KINDS, buildRequest, checkLine, keepKeys, keepMissing, keepNumbers, keepNames, keepHint, postText, planOf } from "../lib/post-lines.mjs";
import { DEFAULT_MODEL, userText } from "../lib/narrtags.mjs";
import { Db } from "../lib/db.mjs";
import { fakeClock, T0 } from "./helpers/chain.mjs";

const quiet = { info() {}, warn() {} };
const sentPosts = (req) => JSON.parse(userText(req.messages[0]).split("<posts>\n")[1].split("\n</posts>")[0]);
const reply = (posts) => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ posts }) }], usage: { input_tokens: 1000, output_tokens: 200 } });
const id = (n) => String(1_900_000_000_000_000_000n + BigInt(n));
const NV = "NVIDIA is launching a buildout in Israel, deploying more than 200,000 Blackwell GPUs through 2030";
const offer = (text, o = {}) => ({ handle: "someone", text, at: T0 - 3600, coinName: "Nvidia coin", coinSymbol: "NVDA", narrativeTitle: null, ...o });
/** A PostLines with a fake client that answers each card with `answerOf(card, callNo)`. */
function world({ keep = false, variant, batch, answerOf }) {
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:"), calls = [], results = [];
  const client = async () => ({ messages: { create: async (req) => { calls.push(req); return reply(sentPosts(req).map((c) => ({ n: c.n, ...answerOf(c, calls.length) }))); } } });
  const l = new PostLines({ db, cfg: { on: true, model: DEFAULT_MODEL, dailyUsd: 1, keyFile: null }, on: true, clientFactory: client, now: clock.now, perMin: 600, fillMs: 0, log: quiet, onResult: (r) => results.push(r), keep, ...(variant ? { variant } : null), ...(batch ? { batch } : null) });
  const run = async (times = 8) => { for (let i = 0; i < times; i++) { await l.pump(); clock.t += 100; } };
  return { l, db, calls, results, run, clock };
}
const vague = { subject: "NVIDIA", happened: "Poster says NVIDIA plans a large GPU buildout", kind: "event", keys: [] };
const specific = { subject: "NVIDIA", happened: "Poster says NVIDIA will deploy over 200,000 GPUs in Israel by 2030", kind: "event", keys: ["Israel"] };

test("keepNumbers / keepNames / keepMissing: digit groups and names; links, handles, tickers, hashtags, money figures and multiples are no ask", () => {
  assert.deepEqual(keepNumbers(NV), ["200000", "2030"]);
  assert.deepEqual(keepNumbers("2 mill views in 17 hours"), ["2", "17"]);
  assert.deepEqual(keepNumbers("see https://t.co/a1b2 and x.com/u/status/123456 by @dev42 for $SOL420 #web3 on 4chan"), [], "links, handles, tickers, hashtags and names with digits are no numbers");
  assert.deepEqual(keepNumbers("this will 10x, mcap of 40k, $5 entry, 3 SOL in, 60% of the supply to holders, 5M views"), ["5"], "only the 5M views");
  assert.deepEqual(keepNumbers("address VAMPu679rZ7L9HeTChieXk"), []);
  assert.deepEqual(keepNames("JUST IN: SpaceX $SPCX denies a Washington Post report linking Starlink to the Iran conflict."), ["SPCX", "SpaceX", "Washington", "Post", "Starlink", "Iran"]);
  assert.deepEqual(keepNames("WAIT 4CHAN ADDED A CRYPTO DONATION ADDRESS and they are asking"), [], "a shouted post has no names by case");
  assert.deepEqual(keepNames("look at this, it is big"), []);
  assert.equal(keepMissing(specific, NV), null);
  assert.deepEqual(keepMissing(vague, NV), { numbers: ["200000", "2030"], names: [] }, "NVIDIA is kept, the numbers are not");
  assert.deepEqual(keepMissing({ subject: "Cat", happened: "Poster says a cat walks on a stage" }, "a wizard cat walks with Gandalf and Merlin on a stage"), { numbers: [], names: ["Gandalf", "Merlin"] });
  assert.equal(keepMissing({ subject: "Gandalf", happened: "Poster says Gandalf walks on a stage" }, "Wizard Cat walks with Gandalf and Merlin on a stage"), null, "one name is enough");
  assert.equal(keepMissing({ subject: "Cat", happened: "Poster says a cat walks" }, "a cat walks with Gandalf on a stage"), null, "one name in the post asks nothing");
  assert.equal(keepMissing({ subject: "Link", happened: "Poster shares a link" }, "read https://t.co/Ab12 by @user123"), null, "one handle is under two names");
  assert.deepEqual(keepNames("see https://x.com/elon/status/1 and twitter.com/bob/status/2"), [], "a handle inside a link is no name");
  assert.match(keepHint({ numbers: ["200000", "2030"], names: [] }), /^keep the post's numbers and names: 200000, 2030; /);
});

test("off: the request and the stored row are byte for byte as before; no keep stats in the health", async () => {
  const off = world({ answerOf: () => vague });
  off.l.offer(id(1), offer(NV));
  await off.run();
  assert.equal(off.calls.length, 1);
  assert.deepEqual(off.calls[0], buildRequest({ model: DEFAULT_MODEL, posts: [{ handle: "someone", text: NV, at: T0 - 3600, quoted: null, chain: null, linkKind: null, coins: [{ name: "Nvidia coin", symbol: "NVDA", parent: null, text: null }], hint: null }], nowS: T0 }));
  assert.equal(off.calls[0].system[0].text, SYSTEM_TEXT);
  assert.equal(JSON.stringify(buildRequest({ model: DEFAULT_MODEL, posts: [offer(NV)], nowS: T0 })), JSON.stringify(buildRequest({ model: DEFAULT_MODEL, posts: [offer(NV)], nowS: T0, variant: "standard" })));
  const row = off.db.lineGet(id(1));
  assert.deepEqual([row.state, row.happened, row.asks], ["ok", vague.happened, 1]);
  assert.ok(!("keep" in off.l.snapshot()));
});

test("keep: a line that drops the post's numbers is asked once more alone with them named; the second line is used when it passes", async () => {
  const cat = { subject: "Wizard Cat", happened: "Poster says a wizard cat walks across a wide stage", kind: "event", keys: [] };
  const w = world({ keep: true, answerOf: (c) => (!c.post.text.includes("NVIDIA") ? cat : c.fix ? specific : vague) });
  w.l.offer(id(1), offer(NV));
  w.l.offer(id(2), offer("A wizard cat in a hat walks across a wide stage tonight"));
  await w.run();
  assert.equal(w.calls.length, 2, "the batch, then the one card alone");
  assert.deepEqual(sentPosts(w.calls[0]).map((c) => c.fix ?? null), [null, null]);
  const again = sentPosts(w.calls[1]);
  assert.equal(again.length, 1);
  assert.equal(again[0].fix, "keep the post's numbers and names: 200000, 2030; the other rules still hold");
  const row = w.db.lineGet(id(1));
  assert.deepEqual([row.state, row.happened, row.asks], ["ok", specific.happened, 2]);
  assert.equal(w.db.lineGet(id(2)).happened, cat.happened, "a post with no number or names is not asked again");
  assert.deepEqual(w.l.snapshot().keep, { asked: 1, used: 1, kept: 0 });
});

test("keep: never blocks a line: a second line that fails the checks, is thin, or never comes leaves the first; asked only once", async () => {
  for (const second of [{ subject: "NVIDIA", happened: "Poster says NVIDIA will deploy 300,000 GPUs", kind: "event", keys: [] }, { subject: "NVIDIA", happened: "", kind: "thin", keys: [] }, vague]) {
    const w = world({ keep: true, answerOf: (c) => (c.fix ? second : vague) });
    w.l.offer(id(1), offer(NV));
    await w.run();
    assert.equal(w.calls.length, 2, "one re-ask, never a third");
    const row = w.db.lineGet(id(1));
    assert.deepEqual([row.state, row.happened], ["ok", vague.happened], second.happened);
    assert.deepEqual(w.l.snapshot().keep, { asked: 1, used: second === vague ? 1 : 0, kept: second === vague ? 0 : 1 });
  }
  // an unusable reply to the re-ask: the first line stays (never given up)
  const clock = fakeClock(T0 * 1000), db = new Db(":memory:");
  let n = 0;
  const client = async () => ({ messages: { create: async (req) => { n++; return n === 1 ? reply(sentPosts(req).map((c) => ({ n: c.n, ...vague }))) : { stop_reason: "end_turn", content: [{ type: "text", text: "not json" }], usage: { input_tokens: 10, output_tokens: 10 } }; } } });
  const l = new PostLines({ db, cfg: { on: true, model: DEFAULT_MODEL, dailyUsd: 1, keyFile: null }, on: true, clientFactory: client, now: clock.now, perMin: 600, fillMs: 0, log: quiet, keep: true });
  l.offer(id(1), offer(NV));
  for (let i = 0; i < 6; i++) { await l.pump(); clock.t += 100; }
  assert.equal(n, 2);
  assert.deepEqual([db.lineGet(id(1)).state, db.lineGet(id(1)).happened], ["ok", vague.happened]);
});

test("keep: a URL or handle inside a link never asks; a line refused once is not keep-asked as well", async () => {
  const w = world({ keep: true, answerOf: () => ({ subject: "Wizard Cat", happened: "Poster says a wizard cat walks across a stage", kind: "event", keys: [] }) });
  w.l.offer(id(1), offer("a wizard cat walks across a stage, read https://t.co/Zz99 x.com/someone/status/1234567 @cat2024 now"));
  await w.run();
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.l.snapshot().keep, { asked: 0, used: 0, kept: 0 });
  // refused once (a hype word), then a line that keeps no number: not asked a third time
  const r = world({ keep: true, answerOf: (c) => (c.fix ? vague : { ...vague, happened: "Poster says NVIDIA is bullish on GPUs" }) });
  r.l.offer(id(1), offer(NV));
  await r.run();
  assert.equal(r.calls.length, 2);
  assert.equal(r.db.lineGet(id(1)).happened, vague.happened);
  assert.equal(r.l.snapshot().keep.asked, 0);
});

test("variant and batch: the local instructions only when chosen, with the examples; the batch size is the server's unless set", async () => {
  const posts = [offer(NV)];
  assert.equal(buildRequest({ model: DEFAULT_MODEL, posts, nowS: T0 }).system[0].text, SYSTEM_TEXT);
  const loc = buildRequest({ model: DEFAULT_MODEL, posts, nowS: T0, variant: "local" }), std = buildRequest({ model: DEFAULT_MODEL, posts, nowS: T0 });
  assert.equal(loc.system[0].text, LOCAL_SYSTEM_TEXT);
  assert.deepEqual([loc.messages, loc.output_config.format, loc.max_tokens], [std.messages, std.output_config.format, std.max_tokens]);
  assert.ok(!SYSTEM_TEXT.includes("EXAMPLES"));
  assert.match(LOCAL_SYSTEM_TEXT, new RegExp(`${LOCAL_WORDS_MIN}-${LOCAL_WORDS_MAX} words`)); assert.ok(LOCAL_WORDS_MAX < WORDS_MAX, "rules 4: the local ask sits under the hard cap"); assert.match(LOCAL_SYSTEM_TEXT, /A question stays a question/); assert.match(LOCAL_SYSTEM_TEXT, /"ig" stays "IG"/); assert.match(LOCAL_SYSTEM_TEXT, /Who did what: keep the names and numbers that matter/); assert.match(LOCAL_SYSTEM_TEXT, /Never describe the post, the card, the data or the input/);
  // the examples: 8 to 15, the five common kinds (announce since Dec 3), each in the text, each passing the checks, its keys and the keep check
  assert.ok(LOCAL_LINE_EXAMPLES.length >= 8 && LOCAL_LINE_EXAMPLES.length <= 15);
  // rules 4: every example inside the asked local length, and none opens with a "Poster says" lead
  for (const e of LOCAL_LINE_EXAMPLES) {
    assert.ok(e.happened.split(/\s+/).length <= LOCAL_WORDS_MAX, e.subject);
    assert.doesNotMatch(e.happened, /^(Poster|Quoted post)\b/, e.subject);
  }
  assert.deepEqual([...new Set(LOCAL_LINE_EXAMPLES.map((e) => e.kind))].sort(), ["announce", "claim", "event", "personal", "pitch"]);
  // Dec 3: one announce example, its post from the project's own account ('by' is what makes it the poster's own)
  const own = LOCAL_LINE_EXAMPLES.filter((e) => e.kind === "announce");
  assert.equal(own.length, 1); assert.equal(own[0].post.by, "ShadeTerminal");
  assert.ok(LOCAL_SYSTEM_TEXT.includes(JSON.stringify({ post: own[0].post })), "the example shows who posted it");
  for (const e of LOCAL_LINE_EXAMPLES) {
    const t = postText(e.post.text);
    assert.ok(LOCAL_SYSTEM_TEXT.includes(JSON.stringify({ subject: e.subject, happened: e.happened, kind: e.kind, keys: e.keys, from: "post" })), e.subject);
    assert.ok(KINDS.includes(e.kind));
    assert.equal(checkLine(e, t, {}), null, e.subject);
    assert.deepEqual(keepKeys(e.keys, e.happened), e.keys, e.subject);
    assert.equal(keepMissing(e, t), null, e.subject);
    assert.equal(planOf({ text: e.post.text }).ask, true, `${e.subject}: a post the model is asked about`);
  }
  assert.ok(LOCAL_LINE_EXAMPLES.some((e) => /\d/.test(e.happened)), "some keep numbers");
  // PostLines: local only when chosen; batches of `batch`
  const w = world({ variant: "local", batch: 2, answerOf: () => specific });
  for (let i = 1; i <= 5; i++) w.l.offer(id(i), offer(NV));
  await w.run();
  assert.deepEqual(w.calls.map((c) => sentPosts(c).length), [2, 2, 1]);
  assert.ok(w.calls.every((c) => c.system[0].text === LOCAL_SYSTEM_TEXT));
  const d = world({ answerOf: () => specific });
  for (let i = 1; i <= 7; i++) d.l.offer(id(i), offer(NV));
  await d.run();
  assert.deepEqual(d.calls.map((c) => sentPosts(c).length), [BATCH, 1]);
  assert.ok(d.calls.every((c) => c.system[0].text === SYSTEM_TEXT));
});

test("v3: a decimal comma in the post grounds the same figure with a point; a thousands comma reads as before", () => {
  const src = "This twizzy cat is going viral on X and Tiktok Over 1,5 millions views";
  assert.equal(checkLine({ subject: "Twizzy cat", happened: "Poster says the Twizzy cat got 1.5 million views on Tiktok", kind: "claim" }, src, {}), null);
  assert.equal(checkLine({ subject: "Twizzy cat", happened: "Poster says the Twizzy cat got 15 million views on Tiktok", kind: "claim" }, src, {}), "number");
  assert.equal(checkLine({ subject: "Cat", happened: "Poster says the cat got 1,500 views", kind: "claim" }, "the cat has 1500 views", {}), null);
  assert.equal(checkLine({ subject: "Cat", happened: "Poster says the cat got 1.5 views", kind: "claim" }, "the cat has 1,500 views", {}), "number");
});

test("v3 review: a decimal comma only before a size word; the keep check reads it the same way; lists and times as before", () => {
  // a list or a time is not a decimal: a 1.5 figure stays refused, as before the change
  assert.equal(checkLine({ subject: "Lottery", happened: "Poster says the lottery picks 1.5 million winners", kind: "claim" }, "Lottery draw numbers 1,5 and 9", {}), "number");
  assert.equal(checkLine({ subject: "Show", happened: "Poster says the show starts at 1030", kind: "claim" }, "the show starts at 10,30", {}), null);
  // the keep check asks for the figure the number check accepts
  assert.deepEqual(keepNumbers("Le clip atteint 1,5 millions de vues"), ["1.5"]);
  assert.equal(keepMissing({ subject: "Clip", happened: "Poster says the clip reached 1.5 million views" }, "Le clip atteint 1,5 millions de vues"), null);
  assert.deepEqual(keepNumbers("2,5k holders and 1,500 views"), ["2.5", "1500"]);
});

test("price check: a figure with the currency sign after it is money too; the keep check never asks for one", () => {
  const src = "Warren Buffet was famous for his CocaCola trade where he bought 1.4B at 1$ and held all the way";
  for (const happened of ["Poster proposes a coin for Warren Buffet's CocaCola trade of 1.4B at 1$", "Poster says the coin hit 5 €", "Poster says it reached 2M$ in volume"])
    assert.equal(checkLine({ subject: "Warren Buffet", happened, kind: "pitch" }, `${src} 5 € 2M$`, {}), "price", happened);
  assert.equal(checkLine({ subject: "Warren Buffet", happened: "Poster proposes a coin for Warren Buffet's 1.4B share CocaCola trade", kind: "pitch" }, src, {}), null, "a share count is no price");
  assert.equal(checkLine({ subject: "Show", happened: "Poster says the show had 3 acts and $ signs on stage", kind: "claim" }, "the show had 3 acts and $ signs on stage", {}), null, "a sign apart from a figure is no price");
  assert.deepEqual(keepNumbers(src), ["1.4"], "the 1$ is money: never asked to keep");
});
