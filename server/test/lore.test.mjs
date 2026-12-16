// LORE_FALLBACK (lib/lore.mjs, lib/post-lines.mjs loreQuote, lib/coin-lines.mjs loreLine): the side-fact filter, quotes
// with the sentences that may not be quoted left out, the ladder's order, the honest words and the link chip, and the
// lore-headers design's real cases (stored texts of Dec 15 2026). Pure: no network, no model, no DB.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sideFact, NO_STORY_TOLD, NO_STORY_TOLD_YET, LORE_MODES, SIDE_WORDS_MAX } from "../lib/lore.mjs";
import { loreQuote, tellingQuote, quoteText } from "../lib/post-lines.mjs";
import { loreLine, lorePlaceholder, linkKindOf, honestFact, linkFact, headerLine, NO_STORY } from "../lib/coin-lines.mjs";

test("sideFact: the real side-fact lines of the design's examples are side facts; lore lines are not", () => {
  for (const s of ["spelt wrong mb", "god narratrive not paired???", "New ca in bio", "Relaunching due to an 8% holder blocking the original", "wrong github bonded", "logo on github",
    "he has wallet", "Wrong git", "Previous dumped to absolute oblivion, this one will not.", "nala running but itsn ot on usdc? should 100% be paired to usdc", "SI-01 is the correct name of the project",
    "Sending fees to his dev wallet?", "0% fees and 50% protocol fee share to $COLLIDER holders.", "Github linked on the website", "CTO", "Proposal to launch coin paired to AMC stock for movie"]) assert.equal(sideFact(s), true, s);
  for (const s of ["Meet Dogimus our official AI robot dog, built 100% with Grok", "We brought the trenches to Roblox. Launch your own memecoins", "Polymarket for Solana degeneracy. Bet YES or NO on spicy CT rumors",
    "We can finally run 401k paired to SPY for the boomers to retire on.", "Since Boomers are the majority holders in crypto now.", "Solana wojak", "People need to prove they are human.",
    "Unreleased OpenAI model solves Beal’s Conjecture, a 33-year-old mathematical problem", "Poster says Solana Foundation hid a robot mascot named Forge in GitHub code",
    "Krusty the Clown mentioned his own crypto coin in a new Simpsons episode", "His name is Pikku, a capybara that lives on a small island", "a cat coin launched under USDC is fitting", "Moon landing detected",
    // news lore that shares a plumbing word: it needs a word of a coin's launch beside it (review of slice 1)
    "Elon Musk relaunches Vine", "SpaceX redeploys Starlink satellites", "Mars migration begins as Elon sends first humans", "Trump migration crackdown starts", "Birds migrate south for winter",
    "OpenAI CTO Mira Murati resigns", "Facebook changed name to Meta", "Kanye changed name to Ye", "Twitter changed logo to a dog", "The real contract with the devil", "Trump has a wallet",
    "BlackRock's 1% fee ETF", "No risk no reward", "Bitcoin dev typo costs a fortune", "Old dead tree in the park", "My first coin died, now a museum honours it", "Wine paired with cheese"]) assert.equal(sideFact(s), false, s);
  // the same words beside a coin's launch are still side facts
  for (const s of ["Relaunch, dev sold the first one", "Migrating the token to a new contract", "cto by the community", "Logo updated on the coin", "ticker typo, fixed", "paired to SOL", "Real contract in bio", "1% fee to holders", "no rewards for holders"]) assert.equal(sideFact(s), true, s);
  // only short lines: a long sentence that mentions a relaunch states more than that
  const long = "Relaunch of the famous zoo hippo campaign after the Thai government announced a national holiday for the baby hippo this year";
  assert.ok(long.split(" ").length > SIDE_WORDS_MAX); assert.equal(sideFact(long), false);
  for (const x of [null, undefined, 5, "", "   "]) assert.equal(sideFact(x), false);
  assert.deepEqual([LORE_MODES, NO_STORY_TOLD, NO_STORY_TOLD_YET], [["off", "shadow", "on"], "No story told", "No story told yet"]);
});

test("loreQuote: a sentence with a call to buy, a promise, hype or price words is left out and the best remaining one quoted; every old rule holds", () => {
  const dog = [{ name: "Dogimus", symbol: "DOGI" }];
  // the first sentence says "buy now 100x", the second states the lore: the lore sentence, marked as cut
  const t = "Buy now, 100x incoming. Meet Dogimus our official AI robot dog, built 100% with Grok.";
  assert.equal(tellingQuote(t, dog), null, "today: the whole text is refused");
  assert.deepEqual(loreQuote(t, dog), { quote: "… Meet Dogimus our official AI robot dog, built 100% with Grok.", trimmed: true });
  // a text tellingQuote quotes already: the same words, not trimmed
  assert.deepEqual(loreQuote("Meet Dogimus our official AI robot dog, built 100% with Grok.", dog), { quote: "Meet Dogimus our official AI robot dog, built 100% with Grok.", trimmed: false });
  // never stitched across a left-out sentence: the run before it alone
  assert.deepEqual(loreQuote("A dog in a bag rode the subway. Buy it now. He is now a city legend.", [{ name: "Bag", symbol: "BAG" }]), { quote: "A dog in a bag rode the subway.", trimmed: true });
  // a denial must stay in view, a colon lead-in is never quoted past, nothing left: null
  assert.equal(loreQuote("Moo Deng has died at the zoo today. Buy it now. It was fake.", [{ name: "Moo", symbol: "MOO" }])?.quote, "… It was fake.", "only words that keep the denial in view");
  assert.equal(loreQuote("Moo Deng has died at the zoo today, they say. Buy it now. Just a rumour", [{ name: "Moo", symbol: "MOO" }])?.quote.includes("died"), false);
  assert.equal(loreQuote("He said:\nMoo Deng signed a deal with Nike. Buy now", [{ name: "Moo", symbol: "MOO" }]), null, "led in by a colon");
  assert.equal(loreQuote("He said this:\nMoo Deng signed a deal with Nike. Buy now", [{ name: "Moo", symbol: "MOO" }])?.quote, "He said this: Moo Deng signed a deal with Nike.", "the lead-in in view, as tellingQuote does");
  assert.equal(loreQuote("Buy now. Pump it to the moon. 100x", dog), null);
  // shown words pass the checks themselves: a price sentence is left out, hype too
  assert.deepEqual(loreQuote("The cat costs $5 a share. A cat that sleeps on keyboards at a bank.", [{ name: "Cat", symbol: "CAT" }]), { quote: "… A cat that sleeps on keyboards at a bank.", trimmed: true });
  assert.deepEqual(loreQuote("Turtle is a giga gem. A turtle crossed the finish line first at the city marathon.", [{ name: "Turtle", symbol: "TURT" }]), { quote: "… A turtle crossed the finish line first at the city marathon.", trimmed: true });
  // a side fact is skipped: the next sentence
  assert.deepEqual(loreQuote("New ca in bio\nThe first frog to sail around the world alone", [{ name: "Frog", symbol: "FROG" }]), { quote: "… The first frog to sail around the world alone", trimmed: false }, "the sentence naming the coin, as ever");
  const panic = "Panic Dog relaunching due to an 8% holder blocking the original\nThe crypto space is shaking like the dog in that old gif";
  assert.equal(tellingQuote(panic, [{ name: "Panic Dog", symbol: "PANIC" }]), "Panic Dog relaunching due to an 8% holder blocking the original", "today: the relaunch");
  assert.deepEqual(loreQuote(panic, [{ name: "Panic Dog", symbol: "PANIC" }]), { quote: "… The crypto space is shaking like the dog in that old gif", trimmed: true });
  assert.equal(loreQuote("spelt wrong mb", [{ name: "Freefall", symbol: "FREEFALL" }]), null);
  // the old functions are unchanged without `min`
  assert.equal(quoteText("Solana wojak", []), null);
  assert.equal(quoteText("Solana wojak", [], { min: 2 }), "Solana wojak");
  for (const x of [null, 3, undefined]) assert.equal(loreQuote(x, dog), null);
  // a refused word past the CAPS.text cut of one long sentence still drops that sentence
  const cats = [{ name: "Cats", symbol: "CATS" }];
  const long = `We are 100x. Cats are the best animals in the world${" and they sleep all day long in the warm sun by the window".repeat(12)} so buy now`;
  assert.equal(tellingQuote(long, cats), null);
  assert.equal(loreQuote(long, cats), null);
  // a colon lead-in whose sentence was dropped is never quoted alone
  assert.equal(loreQuote("He never said this:\nI will buy cats.\nDogs are great.", cats), null);
  assert.deepEqual(loreQuote("Cats sleep on the bank's keyboards. He said this:\nI will buy cats.", cats), { quote: "Cats sleep on the bank's keyboards.", trimmed: true });
});

// The stored texts of the design's cases (lib/xposts.mjs x_posts and meta rows, Dec 15 2026).
const BEAL = "BREAKING: Unreleased OpenAI model solves Beal’s Conjecture, a 33-year-old mathematical problem carrying a $1 million prize.";
const ESTELA = "The contest for the first Mars mascot to travel with Nasa has been going on since May 8–9, 2026. The winner was just announced on their website. I've been tracking this for a very very long time. The results are finally in.\n\n\"This mascot will not only fly during the campaign, it…";
const RETIRE = "Since Boomers are the majority holders in crypto now.\n\nThey love to invest in their \"401k\"\n\nWe can finally run 401k paired to SPY for the boomers to retire on.https://t.co/iaAvazuZnP";
const HUMAN = "A new Captcha is going GIGA viral on X.\n\nEvery big AI account is already retweeting it.\n\nPeople need to prove they are human.\n\nFirst we had Proof of AI. Now we have \"Proof Of Human\".https://t.co/Prn3zcF6iq pic.twitter.com/OgRMYzY6Rr";
const BLOX = "We brought the trenches to Roblox.\n\nLaunch your own memecoins, snipe bonding curves, follow whales and try not to get rugged.\n\nAll the chaos of memecoin trading, without risking real money.\n\nWelcome to Pumpblox. 👑\n\n🎮 Play now";
const COLLIDER = "Polymarket for Solana degeneracy. Bet YES or NO on spicy CT rumors, OnlyFans creator rugs, KOL bundle exposes, and live Pump.fun breakouts. 0% fees and 50% protocol fee share to $COLLIDER holders.";

test("loreLine: the design's table, from stored facts only", () => {
  const L = (f) => loreLine(f);
  const beal = L({ name: "Beal’s Conjecture⁠", symbol: "BC", post: BEAL, handle: "Polymarket", linkKind: "x_post" });
  assert.deepEqual([beal.rung, beal.line.from, beal.line.handle, beal.line.source, beal.line.quote, beal.line.linkKind, beal.line.by], ["post", "post", "Polymarket", "post", true, "x_post", "server"]);
  assert.match(beal.line.happened, /^BREAKING: Unreleased OpenAI model solves Beal’s Conjecture, a 33-year-old/);
  const est = L({ name: "Estela", symbol: "Estela", post: ESTELA, handle: "LoreFinder_", description: "Deployed using https://j7tracker.io" });
  assert.deepEqual([est.rung, est.trimmed, est.line.handle], ["post", true, "LoreFinder_"]);
  assert.match(est.line.happened, /^The contest for the first Mars mascot to travel with Nasa/);
  const retire = L({ name: "buy and retire", symbol: "401K", post: RETIRE, handle: "FrFrFrFrrFrFrF" });
  assert.deepEqual([retire.line.happened, retire.trimmed], ["Since Boomers are the majority holders in crypto now.", true], "the sentence with \"invest\" left out");
  assert.equal(L({ name: "Proof Of Human", symbol: "PoH", post: HUMAN, handle: "Nigeloooooo" }).line.happened, "… People need to prove they are human.");
  assert.equal(L({ name: "Pump Blox", symbol: "PUMPBLOX", post: BLOX, handle: "pumpsblox", description: "Launched on discord.gg/uxento" }).line.happened, "We brought the trenches to Roblox.");
  const sol = L({ name: "Soljack", symbol: "$SLJK", description: "Solana wojak" });
  assert.deepEqual([sol.rung, sol.line.happened, sol.line.source, sol.line.from], ["description", "Solana wojak", "description", "description"]);
  // COLLIDER: its pitch holds a denial word ("rumors": a quote must keep it in view) and a block-list word in the same
  // sentence, and its last sentence is a fee side fact, so nothing may be quoted: the honest words with its X account
  assert.equal(L({ name: "COLLIDER", symbol: "COLLIDER", description: COLLIDER }), null);
  const col = honestFact(linkFact({ meta: { twitter: "https://x.com/colliderfun", website: "https://collider.fun/", description: COLLIDER }, account: "colliderfun" }), linkKindOf({ meta: { twitter: "https://x.com/colliderfun" }, account: "colliderfun" }));
  assert.deepEqual(col, { k: 3, text: NO_STORY_TOLD, linkKind: "x_account", link: "X @colliderfun" });
  // Dog In Bag: an Instagram post only, no text
  const bag = { meta: { website: "https://www.instagram.com/p/Dg-GDsLiK2I/", description: null } };
  assert.equal(L({ name: "Dog In Bag", symbol: "PHIL" }), null);
  assert.deepEqual(honestFact(linkFact(bag), linkKindOf(bag)), { k: 4, text: NO_STORY_TOLD, linkKind: "instagram", link: "Instagram" });
  // nothing at all
  assert.equal(L({ name: "Nameless", symbol: "NONE" }), null);
  assert.deepEqual(honestFact(linkFact({ meta: { description: null } }), linkKindOf({ meta: {} })), { k: 7, text: NO_STORY_TOLD });
  // Dogimus: its own post is a side fact ("he has wallet"), the post it quotes tells the story
  const dogi = L({ name: "Dogimus", symbol: "Dogimus", post: "he has wallet https://t.co/Qmt7NPsXN0", handle: "FolkPepe200", quoted: "Meet Dogimus our official AI robot dog, built 100% with Grok. Feed him, pet him", quotedHandle: "dogimus_ai" });
  assert.deepEqual([dogi.rung, dogi.line.from, dogi.line.handle, dogi.line.source], ["quoted", "quoted", "dogimus_ai", "quoted"], "source quoted: an old page never credits these words to the linked post");
  assert.match(dogi.line.happened, /^Meet Dogimus our official AI robot dog, built 100% with Grok/);
  // NIO: a picture-only post, the description tells it (nothing is blocked for crude words: there is no word list)
  const nio = L({ name: "nigga its over", symbol: "NIO", post: "pic.twitter.com/abc", description: "It has been all over normie Twitter. I brought this image to life" });
  assert.equal(nio.rung, "description");
});

// The owner's two posts (Dec 16 report: shown as "No story told" because the old word check stored their texts empty).
// Crude words are never a reason to hide, blank or refuse text: both are quoted as the coin's lore header. The coin names
// here are stand-ins; the sentence picked depends on the coin's own name (tellingQuote prefers one that holds it).
test("the owner's crude posts are quoted as lore headers: \"retarded\" and \"shit\" are never refused", () => {
  const P1 = "GOOGLE MEMECOIN GOING VIRAL\n\nIf you ask Google to make an image of a coin it makes this retarded looking LibertyCoin\n\nPeople are posting on X and saying how bad it looks and making memes of it!\n\nLiterally a memecoin made by Google";
  const P2 = "bro everyone is dying in doomsday\n\nthor, spiderman, antman\n\nshit is gonna be so viral i swear like when half the people died in infinity war";
  const a = loreLine({ name: "LibertyCoin", symbol: "LIBERTY", post: P1, handle: "PetalSoI", linkKind: "x_post" });
  assert.deepEqual([a.rung, a.line.subject, a.line.happened, a.line.handle, a.line.quote], ["post", "LibertyCoin", "… If you ask Google to make an image of a coin it makes this retarded looking…", "PetalSoI", true]);
  const b = loreLine({ name: "Doomsday", symbol: "DOOM", post: P2, handle: "lilbruhfish", linkKind: "x_post" });
  assert.deepEqual([b.rung, b.line.subject, b.line.happened, b.line.handle], ["post", "Doomsday", "bro everyone is dying in doomsday", "lilbruhfish"]);
  // the sentence with the crude word itself, when it is the one about the coin: quoted whole ("viral" is no hype word)
  const c = loreLine({ name: "Infinity War", symbol: "INFINITY", post: P2, handle: "lilbruhfish" });
  assert.equal(c.line.happened, "… shit is gonna be so viral i swear like when half the people died in infinity war");
  assert.equal(quoteText("shit is gonna be so viral i swear like when half the people died in infinity war"), "shit is gonna be so viral i swear like when half the people died in infinity war");
  assert.equal(quoteText("If you ask Google to make an image of a coin it makes this retarded looking LibertyCoin"), "If you ask Google to make an image of a coin it makes this retarded looking…", "cut only for length");
  // as the card's header: the quote heads it, never "No story told"
  const h = headerLine([{ mint: "m1", name: "LibertyCoin", symbol: "LIBERTY", tf: { buyers: 5 }, buyers5m: 1, storyLine: a.line }]);
  assert.equal(h.line.happened, a.line.happened);
  assert.notEqual(h.line.happened, NO_STORY_TOLD);
});

test("loreLine: the ladder's order, side facts skipped, then the narrative, then nothing", () => {
  const base = { name: "Frog", symbol: "FROG" };
  const post = "The first frog to sail around the world alone", quoted = "A frog was found living in a museum's vending machine", desc = "Frog that learned to skateboard in Lisbon";
  assert.equal(loreLine({ ...base, post, quoted, description: desc }).rung, "post");
  assert.equal(loreLine({ ...base, post: "relaunched, wrong pair", quoted, description: desc }).rung, "quoted");
  assert.equal(loreLine({ ...base, post: "New ca in bio", quoted: "spelt wrong mb", description: desc }).rung, "description");
  const n = loreLine({ ...base, post: "New ca in bio", description: "logo on github", filedTitle: "sailing frog record", linkKind: "x_post" });
  assert.deepEqual(n, { line: { subject: "Frog", happened: "Filed under: sailing frog record", keys: [], by: "server", source: "name", filed: true, from: "narrative", linkKind: "x_post" }, rung: "narrative", trimmed: false });
  assert.equal(loreLine({ ...base, post: "New ca in bio", filedTitle: "frog" }), null, "a title that only repeats the name says nothing");
  // a quote that is only the coin's name and empty words says nothing
  assert.equal(loreLine({ ...base, description: "the official frog coin on solana" }), null);
  // a handle that is no X handle is left out
  assert.equal("handle" in loreLine({ ...base, post, handle: "not a handle!" }).line, false);
});

test("lorePlaceholder, honestFact, linkKindOf, and a side-fact row never heads a card", () => {
  const s = (happened, extra) => ({ subject: "X", happened, keys: [], by: "server", source: "name", ...extra });
  assert.deepEqual([NO_STORY, "Not read yet: its picture and post", "Filed under: frogs"].map((h, i) => lorePlaceholder(s(h, i === 2 ? { filed: true } : null))), [true, true, true]);
  assert.equal(lorePlaceholder(s("spelt wrong mb", { quote: true, source: "post" })), true);
  assert.equal(lorePlaceholder(s("A frog sailed around the world", { quote: true, source: "post" })), false);
  assert.equal(lorePlaceholder({ subject: "X", happened: "No story yet", by: "model", source: "post" }), false);
  assert.equal(lorePlaceholder(s("Ticker USD1 re-expanded as a joke name")), false);
  assert.equal(lorePlaceholder(null), false);
  // the waiting states stay while they last; an unread post is "No story told yet"
  assert.deepEqual(["links an X post · reading it", "reading its details"].map((text, i) => honestFact({ k: i ? 5 : 1, text }).text), ["links an X post · reading it", "reading its details"]);
  assert.equal(honestFact({ k: 2, text: "links an X post · not read yet" }, { kind: "x_post", text: "X post" }).text, NO_STORY_TOLD_YET);
  assert.equal(honestFact(null), null);
  // a post that can never be read (X refused it, it was deleted) is no "yet"
  assert.equal(honestFact(linkFact({ post: { state: "none", handle: "a_b" } })).text, NO_STORY_TOLD);
  assert.equal(honestFact(linkFact({ post: { state: "idle", handle: "a_b" } })).text, NO_STORY_TOLD_YET);
  const k = (f) => linkKindOf(f)?.kind ?? null;
  assert.deepEqual([k({ post: { handle: "a_b" } }), linkKindOf({ post: { handle: "a_b" } }).text, linkKindOf({ post: {} }).text, k({ account: "colliderfun" }),
    k({ meta: { website: "https://www.tiktok.com/@x/video/1" } }), k({ meta: { website: "https://youtu.be/abc" } }), k({ meta: { telegram: "https://t.me/x" } }),
    linkKindOf({ meta: { website: "https://etchy.fun" } }).text, k({ meta: { twitter: "https://x.com/i/communities/1" } }), k({ meta: {} })],
  ["x_post", "X post @a_b", "X post", "x_account", "tiktok", "youtube", "telegram", "site etchy.fun", "x_community", null]);
  // a side-fact quote marked `side` gives way to any other coin's line; alone it says "No story told"
  const row = (mint, happened, extra, buyers = 0) => ({ mint, name: mint, symbol: mint, tf: { buyers }, buyers5m: 0, storyLine: s(happened, { quote: true, source: "post", ...extra }) });
  assert.equal(headerLine([row("A", "spelt wrong mb", { side: true }, 9), row("B", "A frog sailed around the world alone", null, 1)]).mint, "B");
  assert.deepEqual(headerLine([row("A", "spelt wrong mb", { side: true }, 9)]).line.happened, NO_STORY_TOLD);
  // the lore fields go with a header made from a lore quote; none on any other
  const lore = headerLine([row("A", "A frog sailed around the world alone", { from: "post", handle: "frogs", linkKind: "x_post" })]).line;
  assert.deepEqual([lore.from, lore.handle, lore.linkKind, lore.quote], ["post", "frogs", "x_post", true]);
  assert.equal("from" in headerLine([row("A", "A frog sailed around the world alone")]).line, false);
});

test("lore: launch-tool boilerplate is never a quote", () => {
  const L = (f) => loreLine(f, { flag: () => false });
  assert.equal(L({ name: "Rapid", symbol: "RPD", description: "Created on https://rapidlaunch.io" }), null);
  for (const d of ["Deployed using https://j7tracker.io", "Launched on pump.fun", "Launched with bonk", "Launched via https://x.io/abc", "Made with https://rapidlaunch.io", "Made on pump.fun", "Minted on www.mint.xyz", "Built on letsbonk.fun"]) {
    assert.equal(L({ name: "Rapid", symbol: "RPD", description: d }), null, d);
    assert.equal(loreQuote(d, [], { flag: () => false, min: 2 }), null, d);
  }
  // the lead-in goes, the coin's own words after it stay; plain "Made with love" is no launch tool
  assert.equal(L({ name: "Rapid", symbol: "RPD", description: "Created on https://rapidlaunch.io. A dog who learned to surf" }).line.happened, "A dog who learned to surf");
  assert.equal(L({ name: "Rapid", symbol: "RPD", description: "Made with love by my grandma" }).line.happened, "Made with love by my grandma");
  assert.equal(L({ name: "Soljack", symbol: "$SLJK", description: "Solana wojak" }).line.happened, "Solana wojak");
});

test("lore: a short bare call to act is no lore", () => {
  const L = (f) => loreLine(f, { flag: () => false });
  for (const d of ["hold it", "Trade Attention", "just hodl", "Buy and hold"]) assert.equal(L({ name: "Thing", symbol: "THG", description: d }), null, d);
  assert.equal(L({ name: "Thing", symbol: "THG", post: "send believ edrop!" }), null);
  assert.equal(loreQuote("send believ edrop!", [], { flag: () => false }), null);
  // longer lore that holds the words stays
  assert.equal(L({ name: "Thing", symbol: "THG", description: "Bought the top. Sold the bottom." }).line.happened, "Bought the top. Sold the bottom.");
  assert.equal(L({ name: "Thing", symbol: "THG", post: "Starting a new series where I let my cat decide my trades" }).line.happened, "Starting a new series where I let my cat decide my trades");
  // a bare call beside real lore is left out, the lore is quoted
  const r = L({ name: "Thing", symbol: "THG", description: "My cat knocked over the lamp at 3am again. Hold it." });
  assert.ok(r && !/Hold it/.test(r.line.happened), r?.line.happened);
});

test("sideFact: fees are a side fact when they go to the launch itself or nowhere said, the story when they go to a person or a cause", () => {
  for (const t of ["Sending fees to his dev wallet?", "1% fee to holders", "10% of the creator fee goes to their wallet.", "Dev claimed fees", "fees sent to the burn address", "5% fee on this coin", "All fees go to $DOG holders"]) assert.equal(sideFact(t), true, t);
  for (const t of ["A token to send all fees to Tommy Robinson before he goes to prison.", "The Solana launchpad where every creator fee goes to the person you name", "All fees go to St Jude children hospital", "BlackRock's 1% fee ETF", "Claim your PumpFun fees."]) assert.equal(sideFact(t), false, t);
});

test("sideFact after the audit of 19,000 stored posts: cashback mode, short fixes with a link, a reason first, news that says name or GitHub", () => {
  for (const t of ["no cashback?", "Run it on cashback", "wrong image https://t.co/OzKz53PZkM pic.twitter.com/H8gRCiZFUP", "After the original token got rugged, I've decided to launch my own.", "As the CTO lead of $FLOKI Inu, I've seen it all."]) assert.equal(sideFact(t), true, t);
  for (const t of ["Introducing $SOLVIA - The cashback token for all your purchases.", "All eligible transactions have 2% cashback paid in $SOLVEX", "With $AMC running on Robinhood again, I'm redeploying it on SOL.",
    "Nobel Prize winner Sir Roger Penrose just said Artificial Intelligence is the wrong name.", "Just found something insane in the Solana Foundation's official GitHub", "sending all fee's to also help out the polar bears."]) assert.equal(sideFact(t), false, t);
});

test("loreQuote: a sentence its link was cut from mid-way is not quoted; the next one is", async () => {
  const { loreQuote, dangling } = await import("../lib/post-lines.mjs");
  assert.deepEqual([dangling("The first-ever LLM model for"), dangling("Built for the people."), dangling("Cats took over the Senate")], [true, false, false]);
  const r = loreQuote("The first-ever LLM model for https://t.co/P9RJRdsPey.\n\nWhat if you could recreate the entire https://t.co/P9RJRdsPey ecosystem inside an artificial intelligence?", [{ name: "Pillax", symbol: "PILLAX" }]);
  assert.match(r.quote, /^… What if you could recreate the entire ecosystem/);
});

test("disclaimers say what a coin is not: never its header (UFC COIN), whatever their length; NFA and DYOR only alone", async () => {
  const { disclaimer } = await import("../lib/lore.mjs");
  for (const t of ["It isn't affiliated with, endorsed by, or connected to the UFC or any fighter.", "Not financial advice.", "Not affiliated with Polymarket or Kalshi.", "NOPE is a meme coin created for entertainment purposes only.", "No intrinsic value.", "NFA.", "DYOR"]) {
    assert.equal(disclaimer(t), true, t); assert.equal(sideFact(t), true, t);
  }
  for (const t of ["Meet DYOR 1.0.2, our AI model for checking coins", "Introducing NFA, Non Fungible Agent.", "animals aren't ours to exploit for entertainment", "The cat is connected to the internet", "UFC fans celebrate the champion"]) assert.equal(disclaimer(t), false, t);
  const { loreLine } = await import("../lib/coin-lines.mjs");
  const ufc = loreLine({ name: "UFC COIN", symbol: "ufc", post: null, description: "The UFC fan coin for fight nights. It isn't affiliated with, endorsed by, or connected to the UFC or any fighter." });
  assert.equal(ufc?.line.happened.includes("affiliated"), false, JSON.stringify(ufc));
  const only = loreLine({ name: "UFC COIN", symbol: "ufc", post: null, description: "It isn't affiliated with, endorsed by, or connected to the UFC or any fighter." });
  assert.equal(only, null, "a disclaimer alone is no story");
});

test("a launchpad's own description is lore: \"Launch a coin that …\" says what it does ($Ordynals); launch lines stay noise", async () => {
  const { isNoise } = await import("../lib/post-lines.mjs");
  const { loreLine } = await import("../lib/coin-lines.mjs");
  assert.equal(isNoise("Launch a coin that sweeps a Bitcoin floor."), false);
  for (const t of ["Launching the coin soon", "launch a coin with me", "Launch a coin on pump.fun"]) assert.equal(isNoise(t), true, t);
  assert.equal(loreLine({ name: "ordynals", symbol: "ORDYNALS", description: "Launch a coin that sweeps a Bitcoin floor.", linkKind: "x_account" })?.line.happened, "Launch a coin that sweeps a Bitcoin floor.");
});

test("a quote is not cut off when it ends in a verb's own word or in a shortening \"…\" (CommGame); a removed link still is (Pillax)", async () => {
  const { dangling } = await import("../lib/post-lines.mjs");
  const { loreLine } = await import("../lib/coin-lines.mjs");
  for (const q of ["The first-ever LLM model for", "A token made for", "Powered by"]) assert.equal(dangling(q), true, q);
  for (const q of ["A multiplayer game that grows every round from what people ask for", "an AI swarm builds live from…", "This is what it stands for."]) assert.equal(dangling(q), false, q);
  const post = "CommGame is a 3D multiplayer browser game that an AI swarm builds live from your ideas\n\nType two words, vote, watch the agents study, code, test and ship it. Then play it with everyone. No sign-uphttps://t.co/5lRzJONNj6 pic.twitter.com/rTMsBcR9r7";
  const d = "A multiplayer game that grows every round from what people ask for";
  assert.match(loreLine({ name: "CommGame", symbol: "CG", post, handle: "CommGamefun", description: d, linkKind: "x_post" })?.line.happened ?? "", /^CommGame is a 3D multiplayer browser game/);
  assert.equal(loreLine({ name: "CommGame", symbol: "CG", description: d })?.line.happened, d);
});

test("a spelling correction of the name is a side fact, never a pair story ($Pokémon: \"its Pokémon not Pokemon\")", () => {
  for (const t of ["its Pokémon not Pokemon", "it's $WIF not $WIFF", "It is spelled Achi not Achii."]) assert.equal(sideFact(t), true, t);
  for (const t of ["It's a dog not a cat that saved the town", "Its owner is not selling"]) assert.equal(sideFact(t), false, t);
});
