// One card for everything on Discover (owner's design, Dec 4): a coin alone (a one-coin card or a loose row) is drawn
// as the same block as a story, only smaller. Its parts are pure helpers (web/src/lib/discover.ts) rendered here with
// the same components the page uses (components/DiscoverLine.tsx): the headline (soloCardLine, never null: "<Name>: No
// story yet" when there is nothing to say), the source line (soloOrigin: the post and its age, the coin's own text, the
// deployer said once), the big figure (coinFive: the coin's own buyers of the last 5 minutes when its card has no
// attention record), key words drawn as <span class="dsc-key"> (never <mark>). Text nodes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoinStoryLine, StoryCard, StoryRow } from "../src/lib/api.ts";
const D = await import("../src/lib/discover.ts");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { OriginLine, RowTags, SubjectLineBlock } = await import("../src/components/DiscoverLine.tsx");

const NOW = 1_770_000_000, ID = "1895000000000000001";
const WALLET = `7xQa${"B".repeat(36)}3fAb`;
const dep = { wallet: WALLET, short: "7xQa…3fAb", launches24h: 4 };
const sl = (o: Partial<CoinStoryLine> = {}): CoinStoryLine => ({ subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", keys: ["pygmy hippo"], by: "model", source: "description", ...o });
const row = (o: Partial<StoryRow> = {}): StoryRow => ({ mint: "M1", name: "Moo Deng", symbol: "MOODENG", buyers5m: 7, storyLine: sl(), deployer: dep, ...o } as StoryRow);
const postCard = (o: Partial<StoryCard> = {}): StoryCard => ({
  kind: "post", key: ID, family: null, buyers5m: 9, coinsN: 1, coins: [row()],
  post: { id: ID, handle: "zoo", text: "Moo Deng is back with a new video", at: NOW - 8 * 60, url: `https://x.com/zoo/status/${ID}` },
  line: { subject: "Khao Kheow zoo", happened: "New video of Moo Deng at the zoo", kind: "event", by: "model", chips: ["ai"], keys: ["Moo Deng"] },
  origin: { source: { kind: "post", handle: "zoo", at: NOW - 8 * 60, url: `https://x.com/zoo/status/${ID}` }, deployer: dep, deployers: 1, lead: "M1" },
  ...o,
} as StoryCard);
const drawLine = (L: ReturnType<typeof D.soloCardLine>, bare = false) => renderToStaticMarkup(createElement(SubjectLineBlock, { L, bare })).replaceAll("&#x27;", "'");
const drawOrigin = (parts: ReturnType<typeof D.soloOrigin>) => renderToStaticMarkup(createElement(OriginLine, { parts })).replaceAll("&#x27;", "'");

test("1. a one-coin card: the card's headline at the story size, its keys underlined as spans, the post's who and age on the source line", () => {
  const c = postCard(), r = c.coins[0];
  const L = D.soloCardLine(c, r, NOW);
  assert.deepEqual([L.subject, L.happened, L.auto, L.keys], ["Khao Kheow zoo", "New video of Moo Deng at the zoo", true, ["Moo Deng"]]);
  const origin = D.soloOrigin(c, r, L, NOW);
  assert.equal(D.originText(origin), "From @zoo's post · 8 min ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  const html = drawLine(D.besideOrigin(L, origin), true);
  // the same block as a story's header: a <details> (it has a post), the subject in the accent, keys as spans
  assert.ok(html.startsWith("<details class=\"dsc-ln\">"), html);
  assert.ok(html.includes("<b class=\"dsc-ln-s\">Khao Kheow zoo:</b>"));
  assert.ok(html.includes("<span class=\"dsc-ln-h\">New video of <span class=\"dsc-key\">Moo Deng</span> at the zoo</span>"), html);
  assert.ok(!html.includes("<mark"), "never <mark>: a text reader would lift the key words out of the sentence");
  // bare: who and when are said on the source line, not again in the headline
  assert.ok(!html.includes("dsc-ln-who") && !html.includes("dsc-ln-when"));
  const o = drawOrigin(origin);
  assert.ok(o.includes(`href="https://x.com/i/status/${ID}"`) && o.includes("From @zoo's post") && o.includes("8 min ago"), o);
  // the deployer is on the source line: the row leaves its own out
  assert.equal(D.originHasDeployer(origin), true);
  const tags = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RowTags, { r: r as never, noDep: true })));
  assert.ok(!tags.includes("dsc-dep"), tags);
  const tags2 = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RowTags, { r: r as never })));
  assert.ok(tags2.includes("dsc-dep"), "a story's rows keep their deployers");
});

test("2. a loose coin whose line a model read from its own text: \"From its description\" (picture, name) in place of \"No post or link\"", () => {
  const r = row({ head: { line: { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", kind: "event", by: "model", quote: false, chips: ["ai", "coin_line"], keys: ["pygmy hippo"], of: { mint: "M1", symbol: "MOODENG" } }, origin: { source: null, deployer: dep, deployers: 1, lead: "M1" } } });
  const L = D.soloCardLine(null, r, NOW);
  assert.deepEqual([L.subject, L.happened, L.keys, L.chips], ["Moo Deng", "Baby pygmy hippo at a zoo in Thailand", ["pygmy hippo"], []]);
  assert.equal(D.ownTextSource(r, L), "description");
  const origin = D.soloOrigin(null, r, L, NOW);
  assert.equal(D.originText(origin), "From its description · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(origin![0].title, D.OWN_TEXT_TITLE);
  assert.ok(drawLine(L).includes("<span class=\"dsc-key\">pygmy hippo</span>"));
  // the other sources
  for (const [source, said] of [["picture", "From its picture"], ["name", "From its name"], ["post", "From the coin's own text"]] as const) {
    const r2 = row({ storyLine: sl({ source }), head: { line: null, origin: { source: null, deployer: null, deployers: 1, lead: "M1" } } });
    assert.equal(D.originText(D.soloOrigin(null, r2, D.soloCardLine(null, r2, NOW), NOW)), said, source);
  }
  // an X account named in its metadata stays, after where the line was read
  const acc = row({ head: { line: null, origin: { source: { kind: "account", handle: "moodeng_zoo", url: "x" }, deployer: null, deployers: 1, lead: "M1" } } });
  assert.equal(D.originText(D.soloOrigin(null, acc, D.soloCardLine(null, acc, NOW), NOW)), "From its description · X account @moodeng_zoo");
  // an older server with no origin: still says where the line was read
  const bare = row({ head: null });
  assert.equal(D.originText(D.soloOrigin(null, bare, D.soloCardLine(null, bare, NOW), NOW)), "From its description");
  // a quote of the coin's own description: from its description too
  const q = row({ storyLine: { subject: "Moo Deng", happened: "the hippo that bites", by: "server", source: "description", quote: true }, head: null });
  assert.equal(D.originText(D.soloOrigin(null, q, D.soloCardLine(null, q, NOW), NOW)), "From its description");
  // a line from a post: the post is the source, never "From its description"
  const c = postCard({ line: { subject: "Moo Deng", happened: "Baby pygmy hippo at a zoo in Thailand", kind: "event", by: "model", chips: ["ai", "coin_line"], keys: [], of: { mint: "M1", symbol: "MOODENG" } } });
  assert.match(D.originText(D.soloOrigin(c, c.coins[0], D.soloCardLine(c, c.coins[0], NOW), NOW)), /^From @zoo's post/);
});

test("3. nothing to say: \"<Name>: No story yet\", light, no keys, no AI badge; an older server's \"No story stated ...\" said the same way", () => {
  const none = row({ storyLine: null, head: null });
  const L = D.soloCardLine(null, none, NOW);
  assert.deepEqual([L.subject, L.happened, L.tone, L.auto, L.badge, L.keys], ["Moo Deng", D.NO_STORY_TEXT, "light", false, null, []]);
  assert.equal(D.soloCardLine(null, row({ storyLine: null, head: null, name: "" }), NOW).subject, "$MOODENG", "no name: the ticker");
  const old = row({ storyLine: { subject: "Bonk Cat", happened: "No story stated in its name, description or post", by: "server", source: "name" }, head: null });
  const O = D.soloCardLine(null, old, NOW);
  assert.deepEqual([O.subject, O.happened, O.tone], ["Bonk Cat", "No story yet", "light"]);
  // the source line of a thin coin says nothing about its own text (there is no line read from it)
  assert.equal(D.ownTextSource(old, O), null);
  assert.equal(D.originText(D.soloOrigin(null, { ...old, head: { line: null, origin: { source: null, deployer: dep, deployers: 1, lead: "M1" } } }, O, NOW)), "No post or link · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  // drawn in the muted thin style, the same block
  const html = drawLine(L);
  assert.ok(html.includes("dsc-ln-light") && html.includes("<b class=\"dsc-ln-s\">Moo Deng:</b> <span class=\"dsc-ln-h\">No story yet</span>"), html);
  // "Not read yet: ..." keeps its own words
  const unread = row({ storyLine: { subject: "X", happened: "Not read yet: its picture", by: "server", source: "picture" }, head: null });
  assert.equal(D.soloCardLine(null, unread, NOW).happened, "Not read yet: its picture");
  // a stranger's markup in a name is text
  const evil = drawLine(D.soloCardLine(null, row({ storyLine: null, head: null, name: "<img src=x>" }), NOW));
  assert.ok(!evil.includes("<img"), evil);
});

test("3a. a filed line (COIN_LINE_FALLBACK=on, \"Filed under: <title>\"): light, no quote marks, the AI group chip; on a one-coin card and a loose row", () => {
  const filed: CoinStoryLine = { subject: "Warren Coin", happened: "Filed under: warren buffett tribute", keys: [], by: "server", source: "name", filed: true };
  const r = row({ name: "Warren Coin", symbol: "WBT", storyLine: filed, head: null });
  const card = { kind: "narrative", key: "n:7", narrative: { id: 7, title: "warren buffett tribute", theme: "other" }, family: null, post: null, buyers5m: 3, coinsN: 1, coins: [r],
    line: { subject: "Warren Coin", happened: "Filed under: warren buffett tribute", kind: "thin", by: "server", quote: false, chips: ["ai_group"] } } as unknown as StoryCard;
  const loose = row({ name: "Warren Coin", symbol: "WBT", storyLine: filed, head: { line: { subject: "Warren Coin", happened: "Filed under: warren buffett tribute", kind: "thin", by: "server", quote: false, chips: ["ai_group"] }, origin: null } } as never);
  for (const [what, L] of [["one-coin card", D.soloCardLine(card, r, NOW)], ["loose row", D.soloCardLine(null, loose, NOW)], ["row line only", D.soloCardLine(null, r, NOW)]] as const) {
    assert.deepEqual([L.subject, L.happened, L.quote, L.auto, L.badge, L.tone, L.chips.map((c) => c.text)], ["Warren Coin", "Filed under: warren buffett tribute", false, false, null, "light", [D.AI_GROUP_CHIP]], what);
    const html = drawLine(L);
    assert.ok(html.includes("<span class=\"dsc-ln-h\">Filed under: warren buffett tribute</span>") && html.includes(D.AI_GROUP_CHIP), `${what}: ${html}`);
    assert.ok(!/[“”"]Filed under/.test(html) && !html.includes("dsc-ln-quote"), `${what}: no quote marks`);
    // no "From its ..." own-text source: a filed line is not read from the coin's own text
    assert.equal(D.ownTextSource(r, L), null, what);
  }
  // a plain "No story yet" row line still has no chip
  assert.deepEqual(D.soloCardLine(null, row({ storyLine: { ...filed, happened: "No story yet", filed: undefined }, head: null }), NOW).chips, []);
});

test("3b. own-text source plus an X account: every origin part has its own key (React keys stay unique)", () => {
  const acc = row({ head: { line: null, origin: { source: { kind: "account", handle: "RockstarGames", url: "x" }, deployer: dep, deployers: 1, lead: "M1" } } });
  const parts = D.soloOrigin(null, acc, D.soloCardLine(null, acc, NOW), NOW)!;
  assert.equal(D.originText(parts), "From its description · X account @RockstarGames · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  const keys = parts.map((p) => p.key);
  assert.equal(new Set(keys).size, keys.length, `duplicate keys: ${keys.join(",")}`);
  assert.deepEqual(keys.slice(0, 2), ["own", "source"]);
  // drawn: both parts present, once each
  const html = drawOrigin(parts);
  assert.equal(html.split("From its description").length - 1, 1, html);
  assert.equal(html.split("X account @RockstarGames").length - 1, 1, html);
});

test("3c. the server's placeholder subject \"This coin\" on a coin with a name: its name", () => {
  const ph = row({ name: "RETARDMAXXING", symbol: "RMAX", storyLine: { subject: "This coin", happened: "No story stated in its name, description or post", by: "server", source: "name" }, head: null });
  const L = D.soloCardLine(null, ph, NOW);
  assert.deepEqual([L.subject, L.happened, L.tone], ["RETARDMAXXING", D.NO_STORY_TEXT, "light"]);
  const viaHead = row({ name: "RETARDMAXXING", storyLine: null, head: { line: { subject: "This coin", happened: "No story stated in its name, description or post", kind: "event", by: "server", quote: false, chips: [], keys: [], of: { mint: "M1", symbol: "RMAX" } }, origin: null } } as never);
  assert.equal(D.soloCardLine(null, viaHead, NOW).subject, "RETARDMAXXING");
  // no name: the ticker; neither: the placeholder stays
  assert.equal(D.soloCardLine(null, { ...ph, name: "" }, NOW).subject, "$RMAX");
  assert.equal(D.soloCardLine(null, { ...ph, name: "", symbol: "" }, NOW).subject, "This coin");
});

test("4. the big figure of a coin alone without an attention record: its own buyers of the last 5 minutes, copies counted; none without a figure", () => {
  assert.deepEqual(D.coinFive(row({ buyers5m: 12 })), { buyers: "12", label: "buyers · 5 min", title: "Wallets that bought this coin in the last 5 minutes" });
  const withCopies = D.coinFive({ buyers5m: 5, copies: [{ mint: "K1", createdAt: null, firstSeenAt: null, liqUsd: null, buyers5m: 3 }, { mint: "K2", createdAt: null, firstSeenAt: null, liqUsd: null, buyers5m: 9, dust: "paper" }] } as never)!;
  assert.equal(withCopies.buyers, "8", "a dust copy is not counted");
  assert.match(withCopies.title, /copies folded under it/);
  assert.equal(D.coinFive(row({ buyers5m: 0 }))!.buyers, "0");
  for (const bad of [undefined, null, NaN, -1, "7"]) assert.equal(D.coinFive({ buyers5m: bad } as never), null, String(bad));
  assert.equal(D.coinFive(null), null);
});

test("5. the one list keeps its counts: a coin alone is a coin, a story of two rows a story", () => {
  const two = { ...postCard({ coinsN: 2, coins: [row(), row({ mint: "M2" })] }), rank: 0 };
  const one = { ...postCard({ key: "1895000000000000002" }), rank: 1 };
  const loose = { ...row({ mint: "L1" }), rank: 2 };
  const { entries } = D.oneList({ cards: [two, one] as never, loose: [loose] as never }, NOW);
  assert.deepEqual(entries.map((e) => [e.head, e.rows.length]), [[true, 2], [false, 1], [false, 1]]);
  assert.equal(D.moreCounts(entries), "1 more story · 2 more coins");
});
