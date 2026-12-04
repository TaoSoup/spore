// A coin's own story line on Discover (web/src/lib/discover.ts rowLine, soloLine and the "coin_line" header in
// subjectLine): every row of a newer server carries `storyLine`, but no row draws it: a story has one header, and a
// coin alone is headed by soloLine (its card's line, else the server's `head.line`, else its own story line). A model's
// line is marked AI with what it read, its keys checked again; a quote of the coin's own text is in quote marks; "No
// story stated ..." is light; a card headed by a coin's own line (chip "coin_line", with or without a post) says whose
// line it is. The markup is rendered to a string: text nodes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoinStoryLine, StoryCard, StoryRow } from "../src/lib/api.ts";
const D = await import("../src/lib/discover.ts");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SubjectLineBlock } = await import("../src/components/DiscoverLine.tsx");

const NOW = 1_770_000_000, ID = "1895000000000000001";
const sl = (o: Partial<CoinStoryLine> = {}): CoinStoryLine => ({ subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"], by: "model", source: "description", ...o });
const row = (o: Partial<StoryRow> = {}): StoryRow => ({ mint: "M1", name: "Moo Deng", symbol: "MOODENG", storyLine: sl(), ...o } as StoryRow);
const card = (o: Partial<StoryCard> = {}): StoryCard => ({ kind: "family", key: "F", post: null, family: { mint: "F", symbol: "FAM", image: null, startedAt: NOW - 600 }, buyers5m: 0, coinsN: 2, coins: [row(), row({ mint: "M2" })], ...o });
const draw = (L: NonNullable<ReturnType<typeof D.rowLine>>) => renderToStaticMarkup(createElement(SubjectLineBlock, { L }));

test("1. a row's story line: a model's line is AI with what it read and its key phrases; a quote in quote marks; No story stated light; nothing for an older server", () => {
  const L = D.rowLine(row())!;
  assert.deepEqual([L.subject, L.happened, L.auto, L.quote, L.tone, L.keys, L.chips, L.href], ["Moo Deng", "Baby pygmy hippo at a zoo in Thailand", true, false, "normal", ["pygmy hippo"], [], null]);
  assert.deepEqual(L.badge, { text: "AI", title: D.COIN_AI_TITLE.description });
  assert.equal(D.rowLine(row({ storyLine: sl({ source: "picture" }) }))!.badge!.title, "Read from this coin's picture by a model. It can be wrong.");
  assert.deepEqual(D.rowLine(row({ storyLine: sl({ keys: ["not in it", "Thailand"] }) }))!.keys, ["Thailand"], "keys are checked again");
  const Q = D.rowLine(row({ storyLine: { subject: "Moo Deng", happened: "the hippo that bites", by: "server", source: "description", quote: true } }))!;
  assert.deepEqual([Q.auto, Q.badge, Q.quote, Q.keys, Q.tone], [false, null, true, [], "normal"]);
  const N = D.rowLine(row({ storyLine: { subject: "Bonk Cat", happened: "No story stated in its name, description or post", keys: [], by: "server", source: "name" } }))!;
  assert.deepEqual([N.auto, N.badge, N.quote, N.tone, N.happened], [false, null, false, "light", "No story stated in its name, description or post"]);
  for (const bad of [undefined, null, { subject: "A" }, { subject: "", happened: "x" }, { subject: "A", happened: "  " }, "text"]) assert.equal(D.rowLine({ storyLine: bad }), null, JSON.stringify(bad));
  // drawn as the subject line: the subject, the sentence with its key marked, the AI badge; plain text, no link
  const html = draw(L);
  assert.ok(html.startsWith("<div class=\"dsc-ln\">"), "nothing to open");
  assert.ok(html.includes("<b class=\"dsc-ln-s\">Moo Deng:</b>") && html.includes("<span class=\"dsc-key\">pygmy hippo</span>") && html.includes("class=\"dsc-ln-ai\""));
  assert.ok(draw(Q).includes("“the hippo that bites”"));
  assert.ok(draw(N).includes("dsc-ln-light") && !draw(N).includes("dsc-ln-ai"));
  const evil = draw(D.rowLine(row({ storyLine: sl({ subject: "<img src=x>", happened: "<script>alert(1)</script> hippo" }) }))!);
  assert.ok(!evil.includes("<script>") && !evil.includes("<img"), "text nodes only");
});

test("2. a coin alone has one header (soloLine): its card's line, else the server's head line, else its own story line; never the \"from $SYM\" chip", () => {
  const coinHead = { subject: "Moo Deng", happened: "Viral pygmy hippo at a zoo in Thailand", kind: "event" as const, by: "model" as const, quote: false, chips: ["ai" as const, "coin_line" as const], keys: ["pygmy hippo"], of: { mint: "M1", symbol: "MOODENG" } };
  // a loose row (no card): the server's head line, a model's line with its AI badge, no chip naming the one coin
  const r = row({ head: { line: coinHead, origin: null } });
  const L = D.soloLine(null, r, NOW)!;
  assert.deepEqual([L.subject, L.happened, L.auto, L.keys, L.chips], ["Moo Deng", "Viral pygmy hippo at a zoo in Thailand", true, ["pygmy hippo"], []]);
  assert.equal(L.badge?.text, "AI");
  // "No story stated" from the server: said plainly, light, no badge
  const none = D.soloLine(null, row({ head: { line: { subject: "Semi genius", happened: "No story stated in its name, description or post", kind: "thin", by: "server", quote: false, chips: [] }, origin: null } }), NOW)!;
  assert.deepEqual([none.subject, none.happened, none.tone, none.auto, none.badge], ["Semi genius", "No story stated in its name, description or post", "light", false, null]);
  // a quote of the coin's own words
  const q = D.soloLine(null, row({ head: { line: { subject: "Moo Deng", happened: "the hippo that bites", kind: "thin", by: "server", quote: true, chips: ["coin_line"], of: { mint: "M1", symbol: "MOODENG" } }, origin: null } }), NOW)!;
  assert.deepEqual([q.quote, q.chips], [true, []]);
  // an older server with no head: the coin's own story line; nothing at all: null (a plain row)
  assert.equal(D.soloLine(null, row(), NOW)!.happened, "Baby pygmy hippo at a zoo in Thailand");
  assert.equal(D.soloLine(null, row({ storyLine: null }), NOW), null);
  // a one-coin card: the card's own line (a post's model line), else the coin's own line
  const P = D.soloLine(card({ kind: "post", key: ID, family: null, coinsN: 1, post: { id: ID, handle: "zoo", text: "Moo Deng is back", at: NOW - 60, url: "x" }, line: { subject: "Khao Kheow zoo", happened: "Posts a new video of Moo Deng", kind: "event", by: "model", chips: ["ai"] } }), row(), NOW)!;
  assert.deepEqual([P.subject, P.auto, P.who], ["Khao Kheow zoo", true, "@zoo"]);
  const S = D.soloLine(card({ coinsN: 1, line: { subject: "Bonk", happened: "No story stated in its name, description or post", kind: "thin", by: "server", quote: false, chips: [] } }), row(), NOW)!;
  assert.equal(S.happened, "Baby pygmy hippo at a zoo in Thailand", "a one-coin card's server sentence gives way to the coin's own line");
  const C = D.soloLine(card({ coinsN: 1, line: coinHead }), row(), NOW)!;
  assert.deepEqual([C.happened, C.chips], ["Viral pygmy hippo at a zoo in Thailand", []]);
});

test("3. a card headed by a coin's own line: a model's line with or without a post, AI with its own badge title, the chip saying whose line it is; a quote of a coin's text the same, no AI", () => {
  const coinHead = { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", kind: "event" as const, by: "model" as const, quote: false, chips: ["ai" as const, "coin_line" as const], keys: ["pygmy hippo"], of: { mint: "M1", symbol: "MOODENG" } };
  const L = D.subjectLine(card({ line: coinHead }), NOW)!;
  assert.deepEqual([L.subject, L.happened, L.auto, L.keys, L.href], ["Moo Deng", "Baby pygmy hippo at a zoo in Thailand", true, ["pygmy hippo"], null]);
  assert.deepEqual(L.badge, { text: "AI", title: D.COIN_HEAD_AI_TITLE });
  assert.deepEqual(L.chips, [{ text: "from $MOODENG", title: D.COIN_LINE_TITLE }]);
  // the same over a post without words: the post stays one tap away (who, when, its link)
  const P = D.subjectLine(card({ kind: "post", key: ID, family: null, post: { id: ID, handle: "zoo", text: "https://t.co/abc", at: NOW - 3600, url: "x" }, line: { ...coinHead, chips: ["ai", "coin_line", "ai_group"] } }), NOW)!;
  assert.deepEqual([P.auto, P.who, P.chips.map((c) => c.text)], [true, "@zoo", ["from $MOODENG", "AI group"]]);
  assert.ok(P.href?.includes(ID));
  // a damaged `of` is no ticker
  assert.equal(D.subjectLine(card({ line: { ...coinHead, of: { mint: "M1", symbol: 7 as unknown as string } } }), NOW)!.chips[0].text, "from one coin");
  // a coin's quote heading a story
  const Q = D.subjectLine(card({ line: { subject: "Moo Deng", happened: "the hippo that bites", kind: "thin", by: "server", quote: true, chips: ["coin_line"], of: { mint: "M1", symbol: "MOODENG" } } }), NOW)!;
  assert.deepEqual([Q.auto, Q.quote, Q.chips.map((c) => c.text)], [false, true, ["from $MOODENG"]]);
  // a model's line without a post and without coin_line is still not used (a post line needs its post)
  assert.equal(D.subjectLine(card({ line: { ...coinHead, chips: ["ai"] } }), NOW)!.subject, "FAM");
  // a "No story stated" header over several coins: light, as written; over ONE row the page uses soloLine instead
  const N = D.subjectLine(card({ line: { subject: "FAM", happened: "No story stated in these coins' names, descriptions or posts", kind: "thin", by: "server", quote: false, chips: [] } }), NOW)!;
  assert.deepEqual([N.happened, N.tone, N.auto], ["No story stated in these coins' names, descriptions or posts", "light", false]);
  assert.equal(D.subjectLine(card({ coinsN: 1, line: { subject: "Bonk", happened: "Not read yet: its picture", kind: "thin", by: "server", quote: false, chips: [] } }), NOW, true, { row: row() }), null);
  assert.ok(D.LINE_CHIPS.includes("coin_line"));
});
