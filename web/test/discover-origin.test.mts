// The origin line under a Discover header (web/src/lib/discover.ts originParts, originText, besideOrigin;
// components/DiscoverLine.tsx OriginLine): where the story comes from (its post, the coin's X account, or "No post or
// link"), who launched its lead coin (the wallet shortened, its launches in 24 h) and, on a story of several coins, how
// many deployers. Facts only; every link rebuilt by the page and opened in a new tab; text nodes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { StoryOrigin } from "../src/lib/api.ts";
const D = await import("../src/lib/discover.ts");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { KindTag, OriginLine, SubjectLineBlock, RowTags } = await import("../src/components/DiscoverLine.tsx");

const NOW = 1_770_000_000, ID = "1895000000000000001";
const WALLET = `7xQa${"B".repeat(36)}3fAb`;
const dep = (o: Partial<NonNullable<StoryOrigin["deployer"]>> = {}) => ({ wallet: WALLET, short: "7xQa…3fAb", launches24h: 4, ...o });
const post = (o: Record<string, unknown> = {}) => ({ kind: "post" as const, handle: "zoo", at: NOW - 7200, url: `https://x.com/i/status/${ID}`, ...o });
const text = (o: unknown, opts: Parameters<typeof D.originParts>[2] = {}) => D.originText(D.originParts(o, NOW, opts));

test("1. the source: the card's post with who and how long ago, else the coin's X account, else \"No post or link\"", () => {
  assert.equal(text({ source: post(), deployer: dep(), deployers: 1 }), "From @zoo's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text({ source: { kind: "account", handle: "moodeng_zoo", url: "https://x.com/moodeng_zoo" }, deployer: dep(), deployers: 1 }), "X account @moodeng_zoo · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text({ source: null, deployer: dep(), deployers: 1 }), "No post or link · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  // a post without a handle, a post time not known
  assert.equal(text({ source: post({ handle: null, at: null }), deployer: null, deployers: 0 }), "From a linked post");
  // no source from the server, but the card shows a post: still where it comes from
  assert.equal(text({ source: null, deployer: null, deployers: 0 }, { post: { id: ID, handle: "zoo", at: NOW - 60 } }), "From @zoo's post · 1 min ago");
  // a handle that is not one is not drawn; an account without a usable handle is no account
  assert.equal(text({ source: post({ handle: "<b>x</b>" }), deployer: null, deployers: 0 }), "From a linked post · 2 h ago");
  assert.equal(text({ source: { kind: "account", handle: "a b", url: "https://evil.example" }, deployer: null, deployers: 0 }), "No post or link");
  // an older server (no origin) or a damaged one: nothing
  for (const bad of [undefined, null, "x", 7]) assert.equal(D.originParts(bad, NOW), null);
  assert.equal(D.originText(null), "");
});

test("2. the links are rebuilt by the page: a post from its id, an account from its handle; never the server's url as sent", () => {
  const P = D.originParts({ source: post({ url: `https://x.com/zoo/status/${ID}?s=20` }), deployer: null, deployers: 0 }, NOW)!;
  assert.equal(P[0].href, `https://x.com/i/status/${ID}`);
  const odd = D.originParts({ source: post({ url: "javascript:alert(1)" }), deployer: null, deployers: 0 }, NOW)!;
  assert.equal(odd[0].href, null, "an url that is no post: no link");
  assert.equal(D.originParts({ source: post({ url: "javascript:alert(1)" }), deployer: null, deployers: 0 }, NOW, { post: { id: ID } })![0].href, `https://x.com/i/status/${ID}`, "the card's post id rebuilds it");
  const A = D.originParts({ source: { kind: "account", handle: "zoo", url: "https://evil.example/zoo" }, deployer: null, deployers: 0 }, NOW)!;
  assert.equal(A[0].href, "https://x.com/zoo");
});

test("3. the deployer: the wallet shortened by the page (full in the title), its launches in 24 h when known; a group adds its deployers", () => {
  const parts = D.originParts({ source: null, deployer: dep({ short: "<script>" }), deployers: 3 }, NOW, { group: true })!;
  const d = parts.find((p) => p.key === "deployer")!;
  assert.deepEqual([d.text, d.title], ["Deployed by 7xQa…3fAb", WALLET], "shortened from the wallet, not the server's text");
  assert.equal(D.originText(parts), "No post or link · Deployed by 7xQa…3fAb · 4 launches in 24 h · 3 deployers");
  assert.equal(text({ source: null, deployer: dep({ launches24h: 1 }), deployers: 1 }, { group: true }), "No post or link · Deployed by 7xQa…3fAb · 1 launch in 24 h · 1 deployer");
  assert.equal(text({ source: null, deployer: dep({ launches24h: null }), deployers: 2 }), "No post or link · Deployed by 7xQa…3fAb", "unknown count: left out; one coin: no deployers count");
  assert.equal(text({ source: null, deployer: { wallet: "not a wallet", short: "x", launches24h: 3 }, deployers: 0 }, { group: true }), "No post or link", "no usable wallet, no deployers");
  // facts only: no judging word anywhere
  const all = text({ source: post(), deployer: dep({ launches24h: 40 }), deployers: 12 }, { group: true });
  assert.ok(!/\b(good|bad|safe|risky|scam|serial|suspicious)\b/i.test(all), all);
});

test("4. drawn: small and quiet, links open on x.com in a new tab with noopener, the wallet's full address in its title, text nodes only", () => {
  const html = renderToStaticMarkup(createElement(OriginLine, { parts: D.originParts({ source: post({ handle: "zoo" }), deployer: dep(), deployers: 2 }, NOW, { group: true }) }));
  assert.ok(html.startsWith("<p class=\"dsc-origin\">"));
  assert.ok(html.includes(`<a href="https://x.com/i/status/${ID}" target="_blank" rel="noopener noreferrer"`));
  assert.ok(html.includes(`title="${WALLET}">Deployed by 7xQa…3fAb</span>`));
  assert.ok(html.includes("2 deployers"));
  assert.equal(renderToStaticMarkup(createElement(OriginLine, { parts: null })), "");
});

test("5. a header over an origin: who and when are not said twice, the \"no post\" chip goes; the opened post still says them", () => {
  const card = { kind: "post" as const, key: ID, post: { id: ID, handle: "zoo", text: "Moo Deng is back", at: NOW - 60, url: "x" }, family: null, buyers5m: 0, coinsN: 2, coins: [], line: { subject: "Khao Kheow zoo", happened: "Posts a new video of Moo Deng", kind: "event" as const, by: "model" as const, chips: ["ai" as const] } };
  const L = D.subjectLine(card, NOW)!;
  const bare = renderToStaticMarkup(createElement(SubjectLineBlock, { L, bare: true }));
  assert.ok(!bare.includes("dsc-ln-who") && !bare.includes("dsc-ln-when"), "the summary leaves who and when to the origin line");
  assert.ok(bare.includes("dsc-ln-ai") && bare.includes("dsc-ln-m"), "the AI badge and the open mark stay");
  assert.ok(renderToStaticMarkup(createElement(SubjectLineBlock, { L })).includes("dsc-ln-who"), "without an origin it is said as before");
  // a quote line with nothing else on its right still keeps the meta that carries the open mark
  const Q = { ...L, auto: false, badge: null, chips: [], quote: true };
  assert.ok(renderToStaticMarkup(createElement(SubjectLineBlock, { L: Q, bare: true })).includes("dsc-ln-m"));
  const fam = D.subjectLine({ kind: "narrative", key: "n:8", post: null, family: null, buyers5m: 0, coinsN: 3, coins: [], narrative: { id: 8, title: "turkey pardon", theme: "politics" } }, NOW)!;
  assert.ok(fam.chips.some((c) => c.text === D.NO_POST_CHIP));
  assert.ok(!D.besideOrigin(fam, D.originParts({ source: null, deployer: null, deployers: 0 }, NOW)).chips.some((c) => c.text === D.NO_POST_CHIP));
  assert.equal(D.besideOrigin(fam, null), fam, "no origin: unchanged");
});

test("6. a coin row carries no story line, AI badge or theme of its own", () => {
  const r = { mint: "M1", symbol: "MOODENG", name: "Moo Deng", narrative: { id: 8, title: "moo deng the hippo", theme: "animals" }, storyLine: { subject: "Moo Deng", happened: "Viral pygmy hippo", by: "model", source: "picture" } };
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RowTags, { r: r as never })));
  assert.ok(!html.includes("Viral pygmy hippo") && !html.includes("dsc-ln") && !html.includes("Theme"), html);
});

test("review: a header over one coin that is not the story's lead never shows the lead's deployer, account or line", () => {
  const LEAD = "LEADmint", OTHER = "OTHERmint";
  const o = { source: post(), deployer: dep(), deployers: 2, lead: LEAD };
  // the lead coin shown, or no lead named (an older server): every fact
  assert.equal(text(o, { row: LEAD }), "From @zoo's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text({ ...o, lead: undefined }, { row: OTHER }), "From @zoo's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  // another coin of the card shown: the card's own post stays, the lead's deployer goes
  assert.equal(text(o, { row: OTHER, post: { id: ID, handle: "zoo", at: NOW - 7200 } }), "From @zoo's post · 2 h ago");
  // no card post: the lead's account (or its linked post) is not this coin's, and "No post or link" may be false: nothing
  assert.deepEqual(D.originParts({ ...o, source: { kind: "account", handle: "moodeng_zoo", url: "https://x.com/moodeng_zoo" } }, NOW, { row: OTHER }), []);
  assert.deepEqual(D.originParts({ ...o, source: null }, NOW, { row: OTHER }), []);
  // the header line: another coin's own line ("coin_line" of LEAD) is not used for OTHER; its own line is
  const sl = (h: string) => ({ subject: "Moo Deng", happened: h, keys: [], by: "model" as const, source: "description" as const });
  const lead = { mint: LEAD, name: "Moo Deng", symbol: "HIPPO", storyLine: sl("Viral pygmy hippo at Khao Kheow zoo") };
  const other = { mint: OTHER, name: "Moo Deng 2", symbol: "HIPPO2", storyLine: { subject: "Moo Deng 2", happened: "No story stated in its name, description or post", keys: [], by: "server" as const, source: "name" as const } };
  const card = { kind: "post", key: ID, post: { id: ID, handle: "zoo", text: "", at: NOW - 600, url: "x" }, family: null, buyers5m: 0, coinsN: 2, coins: [lead, other],
    line: { subject: "Moo Deng", happened: "Viral pygmy hippo at Khao Kheow zoo", kind: "event", by: "model", quote: false, chips: ["ai", "coin_line"], of: { mint: LEAD, symbol: "HIPPO" } } } as never;
  const mine = D.soloLine(card, lead as never, NOW)!;
  assert.equal(mine.happened, "Viral pygmy hippo at Khao Kheow zoo");
  assert.ok(!mine.chips.some((c) => c.title === D.COIN_LINE_TITLE), "its own line: no \"from $SYM\" chip");
  const theirs = D.soloLine(card, other as never, NOW)!;
  assert.deepEqual([theirs.subject, theirs.happened, theirs.auto], ["Moo Deng 2", "No story stated in its name, description or post", false]);
});

test("profiles 1. the poster: its curated name and what the counts say, after the post and its time", () => {
  const src = (o: Record<string, unknown>) => ({ source: post({ handle: "elonmusk", ...o }), deployer: dep(), deployers: 1 });
  assert.equal(text(src({ role: "source", label: "Elon Musk", coinsFromPosts: 207, deployersFromPosts: 150 })),
    "From @elonmusk's post · 2 h ago · Elon Musk · 207 coins from their posts · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text(src({ role: "self", label: null, coinsFromPosts: 3, deployersFromPosts: 1 })), "From @elonmusk's post · 2 h ago · 3 coins from their posts, all from 1 deployer · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text(src({ role: "self", coinsFromPosts: 4, deployersFromPosts: 2 })), "From @elonmusk's post · 2 h ago · 4 coins from their posts, all from 2 deployers · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text({ source: { kind: "account", handle: "moodeng_zoo", url: "", role: "coin_account", coinsFromPosts: 2, deployersFromPosts: 2 }, deployer: null, deployers: 0 }), "X account @moodeng_zoo · the coin's own X account");
  // unknown, a curated name with nothing counted, a count not known, an older server: only what is known
  assert.equal(text(src({ role: "unknown", coinsFromPosts: 1, deployersFromPosts: 1 })), "From @elonmusk's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text(src({ role: "unknown", label: "Elon Musk", coinsFromPosts: null })), "From @elonmusk's post · 2 h ago · Elon Musk · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text(src({ role: "source", coinsFromPosts: null })), "From @elonmusk's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  assert.equal(text(src({ role: "nonsense", label: 7, coinsFromPosts: "9" })), "From @elonmusk's post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  // a post with no drawn handle: no poster parts
  assert.equal(text(src({ handle: null, role: "source", label: "Elon Musk", coinsFromPosts: 207 })), "From a linked post · 2 h ago · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  // hover titles say what was counted; the name is cleaned and cut
  const P = D.originParts(src({ role: "source", label: "Elon​  Musk", coinsFromPosts: 207, deployersFromPosts: 150 }), NOW)!;
  assert.equal(P.find((p) => p.key === "label")!.text, "Elon Musk");
  assert.match(P.find((p) => p.key === "role")!.title!, /207, launched by 150 different wallets/);
  assert.equal(D.originParts(src({ label: "x".repeat(80) }), NOW)!.find((p) => p.key === "label")!.text.length, 40);
  // facts only
  assert.ok(!/\b(good|bad|safe|risky|scam|kol|trader|influencer)\b/i.test(text(src({ role: "source", label: "Elon Musk", coinsFromPosts: 207, deployersFromPosts: 150 }))));
});

test("profiles 2. the poster parts go with the source when the facts are another coin's", () => {
  const o = { source: post({ role: "source", label: "Elon Musk", coinsFromPosts: 207, deployersFromPosts: 150 }), deployer: dep(), deployers: 2, lead: "LEAD" };
  assert.equal(text(o, { row: "LEAD" }), "From @zoo's post · 2 h ago · Elon Musk · 207 coins from their posts · Deployed by 7xQa…3fAb · 4 launches in 24 h");
  // another coin shown: the card's own post stays, with nothing about its poster (those counts came with the lead's source)
  assert.equal(text(o, { row: "OTHER", post: { id: ID, handle: "zoo", at: NOW - 7200 } }), "From @zoo's post · 2 h ago");
  const html = renderToStaticMarkup(createElement(OriginLine, { parts: D.originParts(o, NOW) }));
  assert.ok(html.replaceAll("&#x27;", "'").includes(`<span class="dsc-or-label"><span class="dsc-dot" aria-hidden="true"> · </span><span title="${D.posterLabelTitle("zoo")}">Elon Musk</span></span>`), html);
});

test("profiles 3. the kind: News for a news event, Meme for a meme character or an animal, the other kinds as their word; none for other or unknown", () => {
  assert.deepEqual(D.kindView("person", "Elon Musk"), { text: "Person", about: "Elon Musk", title: `About Elon Musk. ${D.KIND_NOTE}` });
  assert.deepEqual(["news_event", "meme_character", "animal", "product_company", "crypto_internal"].map((k) => D.kindView(k)!.text), ["News", "Meme", "Meme", "Product", "Crypto"]);
  assert.deepEqual(D.kindView("animal", null), { text: "Meme", about: null, title: D.KIND_NOTE });
  for (const k of ["other", null, undefined, "toString", "Person", 3]) assert.equal(D.kindView(k, "x"), null, String(k));
  assert.equal(D.kindView("person", "x".repeat(90))!.about!.length, D.KIND_ABOUT_MAX);
  // narrativeOf: kind and about only when known, so an older narrative reads exactly as before
  assert.deepEqual(D.narrativeOf({ narrative: { id: 8, title: "t", theme: "x" } }), { id: 8, title: "t", theme: "x" });
  assert.deepEqual(D.narrativeOf({ narrative: { id: 8, title: "t", theme: "x", kind: "person", about: " Elon​Musk " } }), { id: 8, title: "t", theme: "x", kind: "person", about: "Elon Musk" });
  assert.deepEqual(D.narrativeOf({ narrative: { id: 8, title: "t", theme: "x", kind: "valueOf", about: "x" } }), { id: 8, title: "t", theme: "x" });
  // the kind is drawn beside the line (KindTag), no longer as one of the line's chips
  const card = (n: Record<string, unknown>, o: Record<string, unknown> = {}) => ({ kind: "narrative" as const, key: "n:8", post: null, family: null, buyers5m: 0, coinsN: 3, coins: [], narrative: { id: 8, title: "elon pfp", theme: "people", ...n }, ...o });
  const L = D.subjectLine(card({ kind: "person", about: "Elon Musk" }) as never, NOW)!;
  assert.ok(!L.chips.some((c) => c.text === "Person"));
  assert.ok(L.chips.some((c) => c.text === D.NO_POST_CHIP));
});

test("profiles 3b. an entry's kind: the card's storyKind from the server, else its own narrative's; a coin alone: its head's, else its own narrative's (never a coin placed by name)", () => {
  const n = { id: 8, title: "t", theme: "x", kind: "news_event" as const, about: "Fed" };
  assert.deepEqual(D.entryKind({ storyKind: { value: "meme_character", about: "Pepe" }, narrative: n }), { text: "Meme", about: "Pepe", title: `About Pepe. ${D.KIND_NOTE}` }, "the server's pick wins");
  assert.equal(D.entryKind({ storyKind: null, narrative: n })!.text, "News");
  assert.equal(D.entryKind({ storyKind: { value: "other", about: null }, narrative: null }), null);
  assert.equal(D.entryKind({ storyKind: undefined, narrative: null }), null);
  assert.equal(D.entryKind(null, { head: { line: null, origin: null, storyKind: { value: "person", about: "Trump" } }, narrative: null })!.about, "Trump");
  assert.equal(D.entryKind(null, { head: null, narrative: n })!.text, "News");
  assert.equal(D.entryKind(null, { head: null, narrative: n, byName: true }), null, "placed by name: not its own");
  assert.equal(D.entryKind({ storyKind: null, narrative: null }, { head: null, narrative: n })!.text, "News", "a one-coin card without a kind of its own: its coin's");
  // "about" only when the subject does not already say it
  const k = D.kindView("person", "Elon Musk");
  assert.equal(D.aboutBeside(k, "Elon Musk"), null);
  assert.equal(D.aboutBeside(k, "elon musk's dog"), null);
  assert.equal(D.aboutBeside(k, "Musk"), null);
  assert.equal(D.aboutBeside(k, "Profile picture"), "Elon Musk");
  assert.equal(D.aboutBeside(k, null), "Elon Musk");
  assert.equal(D.aboutBeside(D.kindView("animal"), "x"), null);
  // drawn: a small chip and "about ..." in plain words, text only (a coin alone's card: test/discover-onecard.test.mts)
  const html = renderToStaticMarkup(createElement(KindTag, { k, subject: "Profile picture" })).replaceAll("&#x27;", "'");
  assert.ok(html.includes(`<span class="dsc-kind" title="About Elon Musk. ${D.KIND_NOTE}">Person</span><span class="dsc-about">about Elon Musk</span>`), html);
  assert.equal(renderToStaticMarkup(createElement(KindTag, { k: null })), "");
});

test("KIND_NEWS (docs/KIND-TAG-SPEC.md Part A): with the server's switch on, \"News\" comes from the headline's `news` alone, with the subject kind's about; news_event alone draws nothing; off, as before", () => {
  const n = { id: 8, title: "t", theme: "x", kind: "news_event" as const, about: "Fed" };
  const line = (o: Record<string, unknown> = {}) => ({ subject: "Nvidia", happened: "Fell 7% after a delayed filing", kind: "event" as const, by: "model" as const, chips: ["ai" as const], ...o });
  // a News headline: the chip "News", "about X" from the subject kind when there is one (any kind), none without
  assert.deepEqual(D.entryKind({ storyKind: { value: "person", about: "Jensen Huang" }, narrative: null, line: line({ news: true }) }, null, true), { text: "News", about: "Jensen Huang", title: `About Jensen Huang. ${D.NEWS_KIND_NOTE}` });
  assert.deepEqual(D.entryKind({ storyKind: null, narrative: n, line: line({ news: true }) }, null, true), { text: "News", about: "Fed", title: `About Fed. ${D.NEWS_KIND_NOTE}` });
  assert.deepEqual(D.entryKind({ storyKind: null, narrative: null, line: line({ news: true }) }, null, true), { text: "News", about: null, title: D.NEWS_KIND_NOTE }, "no subject kind: the chip still");
  // the narrative kind news_event without a News line: nothing; the other kinds unchanged
  assert.equal(D.entryKind({ storyKind: { value: "news_event", about: "Fed" }, narrative: n, line: line() }, null, true), null);
  assert.equal(D.entryKind({ storyKind: null, narrative: n }, null, true), null);
  assert.equal(D.entryKind(null, { head: null, narrative: n }, true), null, "a coin alone's own news_event narrative too");
  for (const [value, word] of [["person", "Person"], ["meme_character", "Meme"], ["animal", "Meme"], ["product_company", "Product"], ["crypto_internal", "Crypto"]] as const) {
    assert.equal(D.entryKind({ storyKind: { value, about: null }, narrative: null, line: line() }, null, true)!.text, word);
  }
  // a coin alone: its card's line when its header shows it, else its loose row's head line; another coin's line on its card is not its own
  const head = (news?: boolean) => ({ line: line(news ? { news } : {}), origin: null, storyKind: { value: "news_event", about: "Fed" } });
  assert.equal(D.entryKind(null, { mint: "M1", head: head(true), narrative: null }, true)!.text, "News");
  assert.equal(D.entryKind(null, { mint: "M1", head: head(), narrative: null }, true), null);
  assert.equal(D.entryKind({ storyKind: null, narrative: null, line: line({ news: true }) }, { mint: "M1", head: null, narrative: null }, true)!.text, "News");
  assert.equal(D.entryKind({ storyKind: null, narrative: null, line: line({ news: true, of: { mint: "M2", symbol: "B" } }) }, { mint: "M1", head: null, narrative: null }, true), null, "another coin's line");
  // off (the server sent no kindNews): exactly as before, `news` or not
  for (const c of [{ storyKind: null, narrative: n, line: line({ news: true }) }, { storyKind: { value: "person", about: "X" }, narrative: null, line: line({ news: true }) }, { storyKind: null, narrative: null, line: line({ news: true }) }]) {
    assert.deepEqual(D.entryKind(c), D.entryKind({ storyKind: c.storyKind, narrative: c.narrative }));
    assert.deepEqual(D.entryKind(c, null, false), D.entryKind({ storyKind: c.storyKind, narrative: c.narrative }));
  }
  assert.equal(D.entryKind({ storyKind: null, narrative: n, line: line({ news: true }) })!.text, "News", "off: the narrative's word, as today");
  assert.equal(D.entryKind({ storyKind: null, narrative: null, line: line({ news: true }) }), null, "off: no chip without a kind, as today");
  // the view carries the switch only when the server sends it
  assert.equal("kindNews" in D.storiesView({ cards: [], loose: [], dust: [], hidden: { dust: 0 } }, null), false);
  assert.equal(D.storiesView({ cards: [], loose: [], dust: [], hidden: { dust: 0 }, kindNews: true }, null).kindNews, true);
  // drawn: the chip "News" with the about beside it
  const html = renderToStaticMarkup(createElement(KindTag, { k: D.entryKind({ storyKind: { value: "person", about: "Jensen Huang" }, narrative: null, line: line({ news: true }) }, null, true), subject: "Nvidia" }));
  assert.ok(html.includes(">News</span><span class=\"dsc-about\">about Jensen Huang</span>"), html);
});
