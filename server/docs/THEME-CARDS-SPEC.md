# Wave cards: every coin of one wave on one card (TOPIC_TAGS, WAVE_CARDS)

Design by Fable, Dec 4 2026. Stages 1 and 2 are built (175465c, b537fe0), and Stage 3 Part A (3e793a0); Stage 4 is built too; Stage 3 Part B and Stage 5 (themes) are not. Coding is Opus's job; this is the brief.

## Why

Owner, Dec 4: "goy, jewdog, hanukkoin, rabbi should of all been under the same story card. Today is Hanukkah." And:
"if we already understand the narrative/logo/info of a coin we can make a better judgment call about if they relate."

On the page at 19:50 UTC, 17 Hanukkah or Jewish-themed coins sat in 11 places under 15 narratives made in 48 h. Nothing
ties "rabbi" to "hanukkoin" by name, word, post or parent. Every grouping rule works on what two coins literally share.

## The idea

Ask the model the easy question, per coin: **what is this coin about?** Store the answer as topic tags. Let code do the
comparing: coins that share a tag which is running hot right now go on one card.

Tested Dec 4 (Test F below): on the saved 19:50 page the tag "jewish" gathered 15 coins from 10 places, including all
four the owner named, on the free local model, text only, 59 s for 296 coins.

## Stage 1: topic tags per coin (TOPIC_TAGS=off|on, default off; no page change)

1. **Asked with every read.** The tagger's reply gains `topics` for EVERY coin, also when the answer is "none":
   1 to 3 tags, the most specific first, then the broader culture, community, occasion or person it draws on; plain
   everyday words, one or two words each; a coin named for a word, figure, food or slang of a culture or religion gets
   that culture's tag even when it names no occasion; `[]` only when the name and text say nothing. Use the wording of
   the test prompt (scratchpad `kind/topics.mjs`, copied into the appendix) as the instruction section, inserted once
   like `KIND_SECTION`. It rides on whatever the read already carries (text, post, picture): no extra request.
2. **Cleaned in code** (`lib/topics.mjs`, pure): NFKC, lower case, letters digits spaces and hyphens only, at most 2
   words and 24 characters, at most 3 tags, no duplicates. Folded to one spelling: a trailing plural "s" dropped when
   the singular is 3+ letters ("memes" -> "meme", "cats" -> "cat"), hyphens and spaces equal for the key
   ("post-quantum" = "post quantum"). No block list: the owner's rule is that nothing is blocked for crude text.
3. **Stored** on `coin_tags`: `topics` (JSON array as shown) and `topics_v` (1). Columns added only; no RULES_VERSION
   bump; narratives and their ids are untouched. A re-read replaces them.
4. **Coins already on the page with no topics** are asked for topics only: text only, 12 coins a request (as tested),
   at most 20 requests an hour, only while the local route answers, never on the paid route.
5. Health `narrTags.topics { stored, empty, reasked, lastMs }`.

## Stage 2: wave cards (WAVE_CARDS=off|shadow|on, default off)

A pure pass AFTER grouping (`lib/wave-cards.mjs`, called from `lib/coinrows.mjs` once the cards and loose rows are
built; `lib/stories.mjs` is not touched), on the 5m build.

1. **Hot tags.** Count, per tag key, the page coins (dust left out, copies folded) that carry it, and their deployers.
   A tag is hot when ALL hold:
   - 4+ coins from 3+ deployers, and 2+ of them launched in the last 6 h;
   - it is not a standing tag: the seed list (meme, crypto, solana, bitcoin, ai, cat, dog, inu, gaming, finance,
     trading, tech, anime, internet culture, holiday, animal, pump fun, token, coin, community; extended Dec 4 after the
     first live builds, where "memecoin" and "doge" gathered unrelated coins, with words that name a kind of coin or the
     market rather than a subject: memecoin, doge, pepe, runner, pve, degen, rug, airdrop, brainrot, money, news, ...,
     the full list in lib/wave-cards.mjs STANDING_SEED), plus the words of WAVE_STANDING and less those of WAVE_ALLOW
     (comma-separated, compared by topicKey), and any tag carried by more than 12% of the page's coins;
   - once 3 days of history exist: its share of page coins is 3x or more its own median share over the prior 7 days
     at this hour (a new table `topic_hours`: hour, tag, coins, deployers, page coins; written once an hour from the
     5m build; trimmed at 30 days). Before that, the first two tests alone decide.
2. **Nesting.** When 80% or more of tag A's coins also carry hot tag B and B has more coins, A is a sub-tag of B: one
   wave under B, A listed inside it ("hanukkah" inside "jewish"). A coin with two unrelated hot tags goes with its
   first-listed one.
3. **Which cards join.** A wave takes whole entries, never single coins out of a card: a card joins when half or more
   of its coins (copies folded) carry the wave's tag or a sub-tag; a single coin joins when it carries it. A tagged
   coin inside a card that does not join stays where it is and is counted (`strays`). A wave forms only when it joins
   2 or more entries (cards and/or single coins): one card whose coins all share the tag is not wrapped on its own.
   **Changed Dec 5 (xmas inu on the Quantum wave):** live, a 2-coin card ("Amazon": xmas inu tagged christmas, doge,
   dog + Post-Quantum Cat tagged quantum) joined at exactly half and brought a Christmas coin in. The rule is now:
   a card joins when the coins carrying the tag OUTNUMBER the coins tagged with something else; a coin with no stored
   tags counts for neither side (it is unread, not a no), and at least one coin must carry it. A tie does not join
   (the quantum coin is then a stray on its own card). And a member kept by the 10-minute hold (rule 6) stays only
   while a third or more of its tagged coins still carry the tag: a card that keeps its key but changes its coins
   (the 13-coin "brohowthefuckdobitcoinswork" card on the Post-quantum wave) does not ride on the hold.
4. **The wave card.** `{ kind: "narrative", key: "v:<tag key>", wave: { tag, subs: [{ tag, coinsN }], coinsN,
   deployers, entries }, keys, parts, coins, ... }`: the member cards' coins as rows (each keeps its own `why`), `keys`
   and `parts` the union of the members' (so the 5-minute attention series still sums them, as for any card of several
   stories). Rank and buyers as any card (sums).
5. **Header.** Subject: the tag, first letter upper case. Line, written by the server: `<N> coins from <D> deployers:
   <sub or own tags by size, up to 3, e.g. "hanukkah 7, rabbi 3, goy 3">`, with the `ai_group` chip. Under it, as the
   card's post, the post of its most-bought member that has one (so Pump.fun's Hanukkah post shows when it leads).
   A model-written wave header is a later step.
6. **Stability.** A wave is shown once it was hot in two builds a minute or more apart, and kept until it was not hot
   for 10 minutes; a member entry leaves with the same delay. In memory only.
7. **Shadow.** The page is unchanged. Each 5m build fills health `coinRows.waveCards { mode, hot: [{ tag, coins,
   deployers, lift }], waves, entriesWouldJoin, coinsWouldJoin, strays, last: [{ tag, subs, entries: [keys] }] }`.
   `scripts/wave-replay.mjs --snaps <dir> --db <sqlite>` prints the waves for saved page snapshots
   (`scripts/story-snapshot.mjs` files), for reading before the switch goes on.

## Stage 3: the wave header (WAVE_HEADER=off|on, default off)

Design by Fable, Dec 5 2026. Not built.

**What is wrong today** (live page, Dec 5, three waves): the header reads "Quantum: 9 coins from 9 deployers: pokemon 2"
and under it, as the wave's source, the post of its most-bought member: "@thealexmorgan15: The first ever cat to appear
on the blockchain is Bitcat". That post is about one coin, not about quantum. So a wave either shows a post that is not
its own, or (no member has a post) nothing but a count. Both fail "a header simply explains the story".

Two parts. A is the fix and has no model in it. B is optional and was probed.

### Part A: a header built from the wave itself

1. **The line.** `subject`: the tag (as today). `happened`: `<N> coins from <D> deployers` and, when 2 or
   more launched in the last 6 h, `, <F> launched in the last 6 hours` (the tag is not repeated: the title says it;
   owner, Dec 5). The other tags leave the sentence and go to the
   facts line (rule 4). Chips: `ai_group`; never `no_post` (its wording, "No coin of this story links a starting post",
   is not what a wave without its own post means).
2. **The wave's post.** A member's post is shown as the wave's source only when it is ABOUT the wave. It qualifies when
   any holds:
   - its text, or the text of the post it quotes, names the tag or a sub-tag (word match by `topicKey`, plural folded);
   - the coin it belongs to lists the tag or a sub-tag FIRST among its topics (covers spellings: "hanukah" in the
     post, "hanukkah" the tag; Bitcat lists cat, solana, quantum, so its post does not qualify);
   - two or more member entries hang on the same post (same post id, or the same quoted post).
   Among those: the one with the most member entries, then the most buyers, then the earliest. None qualifies:
   `post: null`. The rows keep their own posts either way.
3. **The lead, when there is no wave post.** `wave.lead = { mint, name, symbol, buyers5m, line }`: the most-bought coin
   that lists the tag or a sub-tag first (none: the most-bought coin), `line` its own story line when it has one that is
   not "No story yet". And `wave.firstAt` / `wave.lastAt`: the oldest and newest launch among its coins that have a
   launch time (left out when fewer than 2 have one).
4. **The facts line.** `wave.also: [{ tag, coinsN }]`: what `waveLine` lists today (the coins' other tags, standing
   tags left out, a tag that is no sub-tag only with 2+ coins, at most 3). `wave.subs` unchanged.
5. **WAVE_HEADER=off:** the card is byte for byte as today (line, post, no `lead` / `also` / `firstAt` / `lastAt`).
   Health `coinRows.waveCards.header { mode, withPost, withLead }`.

**Web.** A wave card with `post: null` and a `wave.lead` shows, where the source line sits:
`Most bought: <Name> ($SYM) · "<its line>" · first coin 2 d ago, newest 12 min ago` (the name links to the coin; the
line is marked as that coin's own, not the wave's). The facts line shows `subs`, then `also`, one list, no tag twice.
A server without these fields: exactly today's card.

Worked on the live page: `Quantum` / "9 coins from 9 deployers, 4 launched in the last 6 hours" / source:
"@gettindevvy" only if Quantum Friday's post qualifies (it lists quantum first: it does); the Bitcat post no longer
stands for the wave. `Pumpfun` (3 coins): no qualifying post unless one names pumpfun; else "Most bought: ...".

### Part B: a sentence from the local model (probed Dec 5, not recommended yet)

Probe (scratchpad `kind/wave-line.mjs`, gemma4:12b, free): one request per wave, the tag plus up to 12 coins with
their own lines, "one sentence, what are these coins riding; only what the lines say". 6 to 19 s a wave, the same
answer on two runs.

| Wave | Answer |
|---|---|
| quantum (11 coins) | "These coins are related to quantum technology, security, and energy." |
| post-quantum (11) | "These coins focus on post-quantum cryptography, security, and quantum-proof solutions for Bitcoin and wallets." |
| pumpfun (5) | "These coins are related to PumpFun and Ansem." |
| jewish (saved Dec 4 page, 15) | "These coins are related to Jewish culture, religious figures, and Hanukkah celebrations." |
| hanukkah (saved page, 7) | "These coins are related to the Hanukkah celebration and its historical context." |

True, stable, and it says little more than the tags do. It cannot say WHY NOW ("Hanukkah began today; Pump.fun posted
about it"): that is in no coin's line. Its "two or more lines point to one event" flag was wrong (true for pumpfun).
So Part B is worth building only together with a source for the trigger: the wave post of rule A2 given to the model
with the date. Kept for after Part A has run.

### Tests (Part A)

The line with and without fresh launches; a post that names the tag qualifies; a post whose coin lists the tag first
qualifies; a post of a coin that lists it third does not (the Bitcat case, from the live page); one post under two
entries qualifies; the pick order; no qualifying post gives `post: null` + `lead` (first-tag coin before a more-bought
one that lists it later); `firstAt` / `lastAt` only with 2+ launch times; `also` equals today's list; off = deep-equal
to today's card; the fixture page's "jewish" wave. Web: the lead line; the facts line with subs and also; an old server.

### Build order for Opus

Code check first (where the member card's post text and quoted text are at hand in `waveCards`, or must be passed in;
how `originParts` draws a card with no post). `lib/wave-cards.mjs`, config / index / README row, `web/src/lib/api.ts`,
`discover.ts`, `Discover.tsx`. Only the touched test files; no restart, no dist build, no commit, no server.env edit.

## Web

- Accept `v:` keys wherever `b:` / `w:` are; `whyText` unchanged (rows keep their own reason).
- The wave card's facts line shows the sub-tags; a row's hover says its own tags (`topics` on the row when the wave
  switch is on).

## Tests

Stage 1: cleaning (case, plural, hyphen, length, max 3, duplicates); a "none" answer still stores topics; a re-read
replaces them; the re-ask runs only on the local route and within its cap; TOPIC_TAGS off = not a byte of the prompt
or reply schema changes.
Stage 2: hot rule (coins, deployers, fresh launches, standing list, 12% cap, lift with and without history); nesting
(hanukkah inside jewish; two unrelated hot tags); a card joins at half its coins and not below; a stray stays and is
counted; keys / parts union; stability (two builds, 10-minute hold); shadow = output deep-equal to off with counters
filled; off = output exactly as today.
Fixture: the Dec 4 19:50 page with the tags from Test F (scratchpad `kind/h.json`, `kind/topics-out.json`): expected
one "jewish" wave holding Rabbi x3, goy, GOY, Goyim, Hanukkoin, the hanukkah-celebration card, Happy Hannukah,
Hanukkah Inu, Juicy Enormous Waifu, and Infinite Callout Glitch (a single coin tagged "jewish"); jewdog a stray (it sits on a 3-coin card of another story).

## Build order for Opus

1. Code check first (reply schema and instruction sections in `lib/narrtags.mjs`, the local route's batching, where
   coinrows can run a pass after grouping, how `keys` / `parts` feed attention). Report a mismatch, do not improvise.
2. Stage 1 alone, with tests. Then stop: Fable reviews, the owner decides when it goes on (it needs a restart).
3. Stage 2 in shadow after Stage 1 has run for some hours, checked with the replay script.
4. Only the touched test files; no restart, no dist build, no commit, no server.env edit.

## Open for the owner

- **O1.** Christmas in December will be hot for weeks, then become "normal" under the lift rule and stop forming a
  card. Keep seasonal waves as cards anyway (a short list of occasions), or let them fade? Recommended: let the lift
  rule decide and look at it after a week.
- **O2.** The wave header is counts and tags in this version; a model-written sentence ("Hanukkah began today;
  Pump.fun posted about it") is the next step, on the local model.
- **O3.** The Stage 1 re-ask cap (20 requests of 12 coins an hour).

## Appendix: what was tested on Dec 4 (free, gemma4:12b, the saved 19:50 page)

| Test | Result |
|---|---|
| A. One request: group the 244 entries into waves | "Christmas and Hanukkah" as one wave of 16; missed Rabbi, goy, Goyim |
| A + "include by association" | 236 of 244 entries in one wave |
| B. Find waves, then ask which others join | Same merged holiday wave; Rabbi, goy not added |
| C. "Hanukkah" given by hand, membership over all entries | 6 entries, all right; missed Rabbi, goy, jewdog |
| D. Model names waves, then C per wave | Merged the holidays again; found a real cereal wave |
| E. Model lists a wave's words, code matches names | No "rabbi", "goy", "jew"; "oil" matched an oil fund |
| **F. Tags per coin, grouped in code** | **"jewish": 15 coins, 10 places, all four named coins; "hanukkah": 7 of them** |

A to E asked one call to judge a long list against a wave and told it a broad category is not enough, so it kept only
coins that spell the wave out. F asks one easy question per coin and compares in code. In F, always-present tags were
large too (meme 35, gaming 22, cat 21, ai 20), which is why Stage 2 has the standing list and the lift rule; spellings
varied (meme / memes, quantum / post-quantum), which is why Stage 1 folds them. One snapshot: a feasibility read.

Test F instruction (the Stage 1 section starts from this):

    For each meme coin, say what it is ABOUT as topic tags.
    tags: 1 to 3 lower-case tags, the most specific first, then the broader culture, community, occasion or person it
    draws on. Use the plain everyday word a trader would use, one or two words each ("hanukkah", "jewish",
    "christmas", "elon musk", "zcash", "post-quantum", "pokemon", "cats"). A coin named for a word, figure, food or
    slang of a culture or religion gets that culture's tag even when it names no occasion.
    [] only when the name and text say nothing at all.

## Stage 4: a tag that contains another tag (WAVE_WORDS=off|on)

Design by Fable, Dec 5 2026. Built by Opus the same day (switch default off). Replay of the Dec 5 page: off = "Post-quantum" 8 coins and "Quantum" 5 as two waves; on = one "Quantum" wave of 18 coins with sub-tag "post-quantum" 8, the other waves unchanged.

### Why

The live page showed two waves about one thing: "Quantum" and "Post-quantum". Rule 2 (nesting) merges two tags only when 80% of one's coins also carry the other. The tagger never gives both: on the Dec 5 page 10 coins carried "quantum", 8 "post quantum", 2 "quantum safe", 2 "quantum resistant", and no coin carried two of them. The same gap left The Quantum Cat ("quantum computing") counted as "tagged otherwise" on the Quantum wave.

### The rule

1. **Implied tags.** A coin carrying a tag whose key (topicKey) is a phrase of 2+ words also carries, as an implied tag, every shorter key that is a run of consecutive words inside it ("post quantum" implies "quantum"; "quantum safe" implies "quantum"; "new york city" implies "new york" and "york city" and each single word), but only a shorter key that:
   - IMPLY_MIN (2) or more page coins carry as a stored tag of their own (so "post" is not made up out of "post quantum"), and
   - is not a standing tag ("quantum cat" does not feed "cat").
   A key implies nothing longer than itself and nothing of its own length.
2. **Where it counts.** Everywhere rule 1 to 3 and 6 count carriers: the tag's coins, deployers and fresh launches (hot test, the 12% standing share, lift), nesting, joining ("carriers outnumber coins tagged otherwise"), the hold, strays, and topicHourRows (the hours recorded from now on hold the same counts the hot test uses; older hours hold stored tags only, so a short tag's lift reads a little high for a week: accepted). A coin is counted once per key however it comes by it.
3. **Order.** An implied key sits right after the stored tag it comes from, shortest phrase last among several, and never moves a stored tag. So "the tag a coin lists first" is unchanged for stored tags, and a coin whose first stored tag implies the wave's tag lists the wave first too (the `first` count of rule 3, wavePost's "its coin lists the tag first", waveLead's pick).
4. **Nesting follows.** No new nesting rule: every "post quantum" coin now carries "quantum", so when both are hot the longer one nests at 100% (the shorter has at least as many coins; at equal counts the shorter key is the parent, which rule 2 does not do today: add that tie rule for an implied pair only).
5. **A held wave gives way.** A wave kept only by the hold (not hot now) whose key implies the key (or a sub-tag key) of a wave hot now is dropped from the memory at once, with its members (as a tag that became a sub-tag is today).
6. **What the reader sees.** Nothing new in the payload shape. The wave is titled by the short tag; the longer tags show as sub-tags when hot, else in `wave.also` (they have 2+ coins) with their stored spelling. A row's `topics` stay its stored tags: an implied tag is never written to a row, to the DB or to the model.
7. **Off** (the default): byte for byte as today.

### Code

- `lib/wave-cards.mjs`: pageTopics takes `words` (boolean); the coins keep their stored `keys` / `tags` for what rule 6 shows, and carry the implied keys for counting (how is the builder's choice; one pass, still linear: a tag has at most a few words). waveCards takes `words` and passes it on. Health `waveCards.words { mode, implied }` (`implied`: coins that got 1+ implied key this build), filled only when on.
- `lib/config.mjs` WAVE_WORDS (oneOf off|on, default off), `index.mjs` attach, README row, as WAVE_HEADER was added.
- `lib/coinrows.mjs`: pass the switch to waveCards and to whatever feeds topic_hours.

### Tests (test/wave-cards.test.mjs, test/config.test.mjs; named files only)

- off: a page with "quantum" x5 and "post quantum" x5 gives two hot tags and no nesting, as today.
- on: the same page gives one wave "quantum" (10 coins) with sub-tag "post quantum".
- on: "quantum computing" x1 on a card with two "quantum" coins counts as a carrier (no "tagged otherwise").
- on: "post quantum" x5 with "post" on 1 coin implies no "post"; with "post" on 2 coins it does.
- on: "quantum cat" does not raise the standing tag "cat".
- on: a coin with stored tags ["post quantum", "quantum"] counts once for "quantum".
- on: rows' `topics` in the applied page hold stored tags only.
- on: a held "post quantum" wave is dropped in the build where "quantum" is hot.
- on: equal counts (every "quantum" carrier is implied from "post quantum" plus 2 stored... build a case where both have the same coins): the short key is the parent.
- the Dec 5 fixture still passes with the switch off.

## Stage 5: themes: different tag words, one story (WAVE_THEMES=off|shadow|on)

Design by Fable, Dec 5 2026. The shadow part is built by Opus the same day (build steps 1 and 2 and the wiring: lib/themes.mjs, table tag_links, health, log); step 3 (the wave pass counting themes) is not, so the page is the same in every mode and `on` behaves as shadow for now.

Found while building: "job" and "work" are seed standing tags, so they can be neither root nor member; on the Dec 5 page the job theme can only form around "jobcoin" / "employment" unless WAVE_ALLOW takes them out. Decide from the shadow links. As built: tag_links is keyed (a, b, kind) and also keeps each tag's ask; a pricing-token key is "$" + the parent's mint; requests go only while the tagger is idle and its route answers locally (NARRATIVE_LOCAL=fallback: only during a Claude refusal spell).

### Why

Dec 5 ~08:00 UTC the page held one joke in four places: a "Jobcoin" card, a "Mcdonalds" wave of 2, "Employim" and "Employed" alone. The coins were read, but their tags were job / jobcoin / work / employment / mcdonalds / grimace / fries / neet: no tag on 4 coins, so no wave. Stage 2 compares tags as words and Stage 4 only folds a phrase into a word inside it. Two things were missing: a way to know that different words name one subject, and the fact that most of these coins were priced in $MCDx (the McDonald's stock token), which no rule reads.

### What was probed (free, gemma4:12b, think off, Dec 5; scratchpad kind/link-*.mjs)

| Question | Result |
|---|---|
| **Pick**: one tag + the page's ~260 tags as a numbered list, "which name the same subject or a direct part of it" | job → employment, jobcoin, work, worker, worky. mcdonalds → fries, grimace. employment → job, jobcoin, work, worker, worky. quantum → post-quantum, pqc, quantum computing, quantus, qubit. hanukkah → jewish. spongebob → patrick star. pumpfun → pumping fun. gold → none. Loose but defensible: elon musk → grok, tesla, tsla; cryptography → cybersecurity, hacking, post-quantum, pqc, sha256. 1 to 12 s a tag. |
| **Pair**: two tags with up to 4 coins each and the evidence, "one shared story? yes/no" | 19 of 19 unrelated pairs answered no (14 random page pairs, 5 hand-made). Synonyms mostly yes (job+jobcoin, employment+job, job+work, grimace+mcdonalds), one miss (employment+work). The cross link was not reliable: job+mcdonalds no, jobcoin+mcdonalds yes for the wrong reason. On 45 live pairs that only shared a pricing token or a card it said yes 3 times, each one right. |

Reading: the model is good at "same subject, other word" and at saying no; it cannot be trusted to see a joke that joins two subjects (a job at McDonald's). That bridge has to come from facts in code: the pricing token and coins that carry both.

### The rule

A **theme** is a root tag and the tags linked straight to it. Everything in Stages 2 to 4 that counts a tag counts a theme instead (hot test, the 12% standing share, lift, nesting, joining, hold). Nothing else in the wave pass changes.

1. **Pricing-token tag (code).** A page coin priced in a token other than a base token carries one more key, `$<symbol>` by the parent's mint ("$MCDx"), counted like a stored tag. Base tokens never make one: SOL, USDC, USDT, WBTC, BTC, ETH, PUMP (WAVE_BASES adds to the list), and the 12% share rule covers the rest. Shown as "priced in $MCDx" wherever a tag would be shown. With this alone, 4+ coins from 3+ deployers priced in $MCDx is a wave.
2. **Links (local model, the Pick question).** Each non-standing page tag is asked once against the page's current tag list (pricing tokens are in the list by name: "McDonald's xStock ($MCDx)"). Each pick is then confirmed the other way round with a short list (the first tag among 20 random page tags): both must pick each other. A confirmed link is stored (table `tag_links`: a, b, at; both keys by topicKey) and holds for LINK_TTL (24 h: a link is true for a story, not for ever); a tag is asked again when its last ask is older than that and it is still on the page. Only the local model, never Claude; one request at a time, after the tagger's own work, at most LINK_ASKS_MIN (20) a minute. The coins' text is not sent: tags only.
3. **Themes from links (code).** Root = the linked tag with the most page coins (then the shorter key, then the key). A tag belongs to the theme of the biggest root it is linked to directly; friends of friends do not come along (job - work - "worky" is fine because each is linked to job; cryptography - hacking - "4chan" is not). A standing tag is never a root and never a member.
4. **Bridges (code, then one Pair question).** Two themes are one when BRIDGE_COINS (2) or more coins from 2+ deployers carry both (McJOB tagged job + mcdonalds; Jobcoin tagged job and priced in $MCDx) and the Pair question, shown those coins, says yes. Stored and aged like a link. This is the weakest step in the probe: in shadow its verdicts are logged with the coins shown, and it goes on only if they read right.
5. **The card.** Titled by the root's stored spelling; the other member tags are its sub-tags (rule 5 / `wave.also` as today). Key `v:<root key>`; when the root changes, the wave memory moves with the theme (same members, new key) so a card does not blink out for the hold time.
6. **Guards.** A theme over 12% of the page is standing (as a tag is). At most THEME_TAGS (12) tags a theme: the ones with most coins. A link whose two tags both have 0 fresh coins is not asked. The join rule is unchanged: a card still needs the theme's carriers to outnumber coins tagged otherwise.
7. **Modes.** off: byte for byte as today, no request. shadow: links are asked and stored, themes are worked out and reported, the page is unchanged. on: the wave pass counts themes.

### What the Dec 5 08:00 page would have given (by hand, from the probe)

- Theme **mcdonalds**: mcdonalds + fries + grimace + $MCDx. Carriers: the Jobcoin card's coins priced in $MCDx, Fries In The Bag, McDonalds Inu, McJOB, Grimacecoin: 9+ coins, hot, one wave.
- Theme **job**: job + jobcoin + employment + work + worker + worky. Carriers: the jobcoins, DogWifJob, Employim, Employed, jobcat.
- Bridge: Jobcoin and McJOB carry both, so the Pair question is asked; on yes, one wave of all of them. On no, two waves, and Employim / Employed sit with the job wave only if it is hot on its own (4 coins, 3 deployers, 2 fresh).

### Health and review

`coinRows.waveCards.themes { mode, tags, asked, links, bridges, themes: [{ root, tags, coins }] (top 10), pendingAsks, lastAskMs }`. Shadow also appends each new link and bridge verdict to `local/data/theme-links.log` (one JSON line: at, a, b, kind, verdict, coins shown).

Pass marks before `on` (a day of shadow, read by Fable): 9 in 10 stored links right by reading; no theme over 12% of the page; every bridge yes right; the tagger's queue not slower (health narr pending).

### Code

- new `lib/themes.mjs`: the pick and pair requests (texts, schemas, parse), the asker (queue, pace, TTL, LocalRoute.askLocal only), themesOf(links, counts) pure.
- `lib/db.mjs`: table `tag_links` (a, b, kind link|bridge, verdict, at; primary key a, b), get all younger than TTL, put.
- `lib/wave-cards.mjs`: pageTopics takes `themeOf` (key → root key) and `bases`; a coin's counted keys are mapped through it (stored `keys` / `tags` untouched, as Stage 4 does with `all`); the `$symbol` key.
- `lib/coinrows.mjs`, `lib/config.mjs` (WAVE_THEMES, WAVE_BASES), `index.mjs`, README row.
- Web: none (a wave card as today; "priced in $MCDx" is a tag spelling).

### Tests (named files only)

themes.test.mjs: parse of both replies (bad JSON, numbers out of range); mutual confirm; star rule (no friends of friends); root pick and ties; TTL; standing never root or member; cap of 12 tags. wave-cards.test.mjs: off = today; `$MCDx` key counted, base tokens not; a theme of four 1-coin tags is hot where no tag is; bridge on / off; root change keeps the members. config.test.mjs: the two settings.

### Build order for Opus

1. themes.mjs pure parts + tests. 2. tag_links + the asker, shadow only, health + log. 3. wave-cards `themeOf` + `$symbol` + tests. 4. wiring and README. Stop after 2 if asked: shadow can run a day before 3 is needed.

### Open for the owner

- Is "elon musk → tesla, grok" one story for you, or three? (The Pick prompt can be made stricter; the probe wording allows "a thing that belongs to it".)
- Should every token a coin can be priced in count, or only stock tokens (xStocks)?

### Stage 5, first tightening (Dec 5, after 41 minutes of shadow: 95 links, 4 bridges)

Read by Fable: about 80 of 95 links right. The loose ones were of three kinds: a general kind picked for one example (billionaire = warren buffett, energy = oil, jesus = religion), a neighbouring idea (cryptography = math, death = doom, gift-giving = hanukkah), and a coin used as pricing token linked to its whole field ("Act I : The AI Prophecy ($ACT)" = five AI tags). Bridges: 2 of 4 right (buddy + justice, $SPCX + tesla); the other 2 ($SPCX + quantum, elon musk + quantum) were true of the 2 to 4 crossover coins shown ("Post Quantum X Money" priced in $SPCX) but would have merged a 22-coin theme with a 6-coin one.

**A. The Pick prompt, version 2** (probed on 22 tags, scratchpad kind/pick3.mjs: mcdonalds still picks fries, grimace and the stock token; elon musk still picks musk, tesla, grok and both stock tokens; quantum's family unchanged; mascot, cryptography, math, oil and warren buffett now pick nothing; gift-giving no longer picks hanukkah; still loose one way: billionaire → warren buffett, energy → oil, death → doom, religion → five tags, $ACT → four AI tags, which the confirmation the other way must stop):

```
You get ONE topic tag from a meme coin and a numbered LIST of other tags from coins trending now.
Pick the tags in the LIST that name the SAME subject as the tag, or a direct part of it: another spelling or language, a synonym, the same person, brand, company, event or occasion, or a thing that belongs to it (a brand's mascot or product, a person's company, an occasion's own symbol or figure).
An entry written as "Name ($TICKER)" is a coin or a stock token: it matches tags that name that same coin, company or brand, not tags about the wider field it is in.
If the TAG is itself a general kind of thing ("mascot", "billionaire", "energy", "animal", "religion", "science"), return []: examples of a kind are not the same subject.
Do not pick: a general kind for one example of it; a neighbouring field or idea ("cryptography" and "math", "death" and "doom"); a mood, activity or quality many subjects share ("gift-giving", "motivation"); a different occasion, person or brand, however alike.
Most tags have no match: then return [].
Return JSON only: {"same":[numbers]}
```

The confirmation the other way uses the same text. PICK_VERSION = 2: asks, links and bridges stored under an older version are not read (they stay in the table for review until trimmed) and every page tag is asked again.

**B. The bridge rule.** Rule 4 becomes: two themes are bridge candidates when the coins carrying both are 2+ from 2+ deployers AND are BRIDGE_SHARE (1/3) or more of EACH theme's page coins. Under that share they are crossover coins: no question is asked, nothing is stored, and the health counts them (`crossovers`). Checked on the four logged bridges: buddy + justice 2 of 3 and 2 of 3, asked; $SPCX + quantum 4 of 6 but 4 of 22, not asked; elon musk + quantum 2 of 22, not asked. The Dec 5 job case: about 7 of 9 and 7 of 15, asked.

**C. Review help.** Each log line carries `v` (the pick version). Health `themes` gains `version` and `crossovers`.

Tests: the version gate (older rows ignored at start and re-asked; rows of the current version kept); the share rule on both sides, at the edge (exactly 1/3 passes), and that a crossover pair sends no request; the prompt text constant is the one above.
