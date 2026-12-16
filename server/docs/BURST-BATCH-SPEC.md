# Burst links and group-aware reads (spec, Nov 28)

Goal: group first from what is visible at a glance, with no model; then reading explains the groups.
Two build pieces: P1 burst link in the grouping (`BURST_LINKS`), P2 group-aware reads in the tagger (`NARRATIVE_BATCH`).
Both default off; off means byte-for-byte today's requests and cards.

## 0. What the code and live health say (corrections to the brief)

Read from the code and `GET /api/health` (22:31 UTC, server up 7.6 h):

- The tagger already batches: `BATCH = 20`, ladder 20 / 5 / 1, 6 requests a minute. Live: 95 requests, 86 usable,
  1,306 coin answers = about 15 coins a request. "2 cents" is the cost of a request, or of a coin sent alone.
- Capacity is 120 coins a minute, far above 145 an hour. The 668 waiting coins wait because the day is capped
  ($9.98 of $10, 556 requests with post lines), plus the 120 s fill wait for page coins.
- Sonnet runs at $3 / $15 per M (derived from the post-lines counters). Per coin today about $0.003, so about
  $10.5 a day at 3,500 new coins, plus re-reads. The need is about $11-13 a day, not $50.
- 9 of 95 replies were cut off at `max_tokens` (billed, unusable, re-sent in fives): about 10% waste.
- Batches are filled in arrival order. The model does see up to 20 coins, but not which belong together, and it
  writes nothing about the group. Isolation is in the batch make-up and the prompt, not in the batch size.

So P2 is: batch by card, a cheaper first-read model without pictures, a group line, and careful reads only where
they matter. P1 is unchanged from the agreed direction.

## 1. P1: burst link

### New module `lib/burst-links.mjs` (pure, no sqlite, no model)

- `burstStems(name, symbol, vocab)`: `nameFeatures` (lib/name-features.mjs: whole words, camelCase parts, known-token
  splits, symbol words), each lower-cased and stemmed (`stemWord` + the plural rule of lib/narrtags.mjs `singular`,
  to be exported). "Stocks", "pStocks" (p + Stocks), "memestock" (meme + stock when "stock" is a known token) all
  give `stock`. Returns `[{ stem, how: "name" | "symbol" }]`.
- `textStems(text)`: plain words of a description or post text, stemmed. No splits.
- `stemOk(stem)`: 4+ letters, and not in the stop set: `anchorOk` (scripts/story-groups.mjs NEVER + STOP), narrtags
  `FILLER`, `KIND`, `COMMON` (export them), name-features `NAME_FILLER` and `FUNCTION_WORDS`. This is what keeps
  inu, cat, dog, pump, coin, sol, meme out. One list, composed, none copied.
- `affixCarrier(word, stem)`: a name word that starts or ends with an OPEN stem of 5+ letters, the remainder being
  2 letters or fewer, a filler/kind word or a known token ("memestock" yes, "stockholm" no).
- `BurstBook` (memory only): open bursts `stem -> { since, lastPassAt, creators, launches }`.
  `tick(nowS)` tests every stem with `minCreators`+ creators; `open(stem)`; `snapshot()`.
- `burstLabels({ live, stemsOf, textOf, creatorOf, open, copyKeyOf })` -> `[{ stem, idx: Map<index, "name" | "text"> }]`.

### The test (when a stem is a burst)

Over ALL launches, dropped ones included. With n = distinct creators of the stem in the last `windowS`, N = all
launches in that window, share = the stem's forms' baseline share (lib/name-counts.mjs `Baseline.get`, summed over
stem, stem+s, stem+es), e = share x N:

- share <= `maxShare` (a week-common word never links, whatever its burst);
- n >= `minCreators`, n >= 3 max(e, 1), and `poissonTail(n, e) <= 1e-4` (lib/waves.mjs, reused);
- (Was: `flagText(stem)` clear. Removed Dec 16: no word is ever refused for being crude or offensive.)

Fixes of Nov 29 (seen in shadow, before `on`):

- a stem that is only a word ending never opens (`AFFIX_STEMS`: the name features' `SUFFIXES`, -ize/-ise/-ify forms,
  -tion/-sion, and the -maxxing pieces: "ized" from "Tokenized", "maxx" from "GOVMAXXING"; counter `affix`);
- at least half of a stem's creators (and two) must have written it whole: a name word or a camelCase part. A stem
  only ever cut out of longer words (a known-token split) never opens (counter `split`). lib/word-bursts.mjs keeps
  those creators (`stemWhole`); `stemCandidates` gives `[stem, n, whole]`;
- a stem inside a longer stem that passes in the same tick or is open, with `subOverlap` (0.5) of its creators that
  longer stem's too, does not open, and closes if open (counter `sub`): "govmaxx" opens, "maxx" does not. In
  `burstLabels` labels are made longest stem first: a coin leaves the shorter label only when the longer label is made
  and holds it by name; a coin the longer label never makes, or reaches only by text, keeps the shorter label it carries
  by name (name beats text: it leaves the longer label's text joins). The shorter label must hold by the coins it keeps;
  no coin is under two labels of one word, and none falls out of both (Pengu Penguin with no penguin label stays in pengu);
- short stems: 3-letter stems (ADA, ASI) only from a whole name word as written or the exact one-word symbol (not when
  the symbol only shortens a longer name word: DOM on "Domain"), never from a camelCase part, a cut or a stemmed
  longer word; not in `SHORT_STOPS` (sol, eth, btc, usd, ai, the, cat, dog, inu, ceo, max, og ...); 6+ creators
  (`shortMinCreators`), the exact token's own baseline share (no forms) <= `shortMaxShare` 0.0005, n >= 5 max(e, 1),
  tail <= 1e-6 (counter `short`). A 2-letter stem is never in the baseline (name features need 3 letters), so it
  never opens. In a text a short stem counts only as a ticker: written in capitals ("ADA") or after a $ ("$ada");
- what a reader sees is the word as written, never the stem: card title, `burst.word`, the header, part titles, the
  rows' `why.ref` (the memory keeps the stem as its `ref`; a held coin's row shows its card's word) and health
  `top[].word` (lib/word-bursts.mjs `stemShown`). (No word check: removed Dec 16, owner rule.)

A burst stays open `holdS` after it last passed, at most `maxLifeS` from `since`. No baseline ready: no burst
(counter `noBaseline`). Live check of the guard: "buy" (20 creators) and "domain" (32) are bursting words now and
must fail on share.

### Reuse: `lib/word-bursts.mjs`

`WordBursts` gains, behind `cfg.stems` (the story gate's words stay as they are):
`byStem` (stem -> creator -> last time, same shape and sweep), fed in `add()` from `burstStems`;
`stemCreators(stem, nowS, windowS)`; `launchesIn(windowS, nowS)` (per-minute counts, 60 buckets).
index.mjs creates it when `STORY_GATE` or `BURST_LINKS` is not off.

### Page rule (lib/stories.mjs `groupStories`, new arg `bursts`)

`bursts: { stemsOf(row), textStemsOf(row), creatorOf(row), open(stem) } | null`. After the story-links block:

- A coin carries an open stem by "name" (name, symbol, affix) or by "text" (its description, or the post it links
  when that post may be shown).
- A label `burst`, key `b:<stem>` (`storyKey("burst", stem)`; `parseStoryKey` rejects it like `e:` and `c:`), is made
  when 2+ name carriers (copies folded) from 2+ different deployers are on the page. Text carriers then join.
  Text alone never makes a label. Meme Inu joins "stock" through "STOCKS GOT REMOVED"; "inu" is a stop word.
- `KIND_RANK`: subject 0, narrative 1, entity 2, burst 3, post 4, family 5, child 6. `GUARDED` gains "burst", so the
  lone-bridge guard cuts a single carrier that would glue two stories.
- `why: { how: "burst", ref: stem }`. Sticky: `placed.how = "burst"`, `ref` the stem; `stands()` holds while the burst
  is open and the row still carries the stem. lib/story-memory.mjs needs no new field. A closed burst releases its
  coins; a tag, post or named thing read meanwhile keeps them together by its own label.
- A card led by a burst follows the entity precedent: `{ kind: "narrative", key: "b:stock", narrative: { id: lead
  tag's or 0, title: the stem, theme }, burst: { stem, coins, deployers, windowS, since }, post: bestPost, ... }`.
  `headOf` / `headOk` / `rememberedLabel` / `partTitle` learn the kind (`h.b`).
- Discover-only coins are ordinary rows here; nothing changes for the map.

### Header before any read

lib/coin-lines.mjs `burstHeader(burst)`: `{ subject: "stock", happened: "6 new coins named for this word in the last
10 min, from 5 deployers", kind: "thin", by: "server", chips: ["burst"] }`. Counts only. lib/coinrows.mjs uses it
when the card has no model line; the card's `post` (the poster's quote) shows as today. A group line (P2) or a
story header (STORY_LINKS=on) replaces it once stored.

### Settings (lib/config.mjs)

`BURST_LINKS=off|shadow|on` (off). Needs `WAVES=shadow` (the baseline), else a startup error.
`BURST_WINDOW_S` 600, `BURST_MIN_CREATORS` 4, `BURST_MAX_SHARE` 0.001, `BURST_HOLD_S` 1800, `BURST_MAX_LIFE_S` 21600.
Whether "stock" is under 0.001 this week is not known (stock pairings ran for days): shadow first, read `common`.

### Shadow and health

Shadow reuses `#shadowRun` in lib/coinrows.mjs: a second grouping with `bursts`, its own `StoryMemory`,
`diffGroupings`, stored through `storyDiffPut` with the detail marked `"src":"burst"` (no schema change). With
STORY_LINKS also in shadow, two runs, two memories. Health `burstLinks`: `{ mode, open, top: [{ stem, creators,
share }], tested, rejected: { stop, common, lift, flagged, noBaseline }, labels, textJoined, cut, shadow: { builds,
merges, splits, moved } }`.

### Web (small)

`api.ts`: `StoryWhyHow` and `StoryPart.kind` gain "burst", `StoryCard.burst`. `discover.ts`: why text "Named for
<ref>, launched in the same burst". No new component.

### P1 tests

`test/burst-links.test.mjs`: stems (stocks, pStocks, memestock, stockholm); stop words; the test (share over the cap
fails with 50 creators; lift; hold and max life); no baseline.
`test/stories.test.mjs` (stock scenario, end to end): Memestock (own post), 7 Pump Stocks copies (no post, unread),
Meme Inu (post text "STOCKS GOT REMOVED...") -> one card, key `b:stock`, each coin's `why`; a second "Inu" coin does
not join by "inu"; a week-common word makes no label; all carriers from one deployer make no label; text carriers
without two name carriers make no label; one carrier inside another 2+ coin story is cut; sticky release after the
burst closes; `bursts: null` leaves the result deep-equal to today's.

## 2. P2: group-aware first reads

### Shape

A second `TagEngine` (`quick`) beside the careful one: same store, same `narrative_spend` day row (one cap), same
checks and write path. Its model is `NARRATIVE_BATCH_MODEL`, pictures off, refs as STORY_LINKS says.
Its price comes from `PRICES` or `NARRATIVE_BATCH_IN_USD_PER_M` / `_OUT_`; the careful model's override must not
reach it (`priceOf` prefers the override).

### Queue (lib/narrtags.mjs `NarrTags`)

- `offer(mint, buyers, { hot, group })`: `group` is the coin's card key on the page (`b:stock`, a post id, ...) or
  null. lib/coinrows.mjs passes it at its two offer sites.
- `#take` with the flag on, in order: careful reads of card leads; quick reads by group (the group with the most
  waiting page coins first, burst groups before others, the whole group up to `NARRATIVE_BATCH_SIZE`, filled with
  other page coins by arrival); relines; the rest.
- A group goes when it is whole or its oldest coin waited `BATCH_FILL_MS` (20 s, as post lines), not 120 s.
- Careful read: `careful(mint, { lead, buyers })` for a listed card's lead coin once it has led the card
  `CAREFUL_LEAD_S` (300 s, builds in a row) and the card has `CAREFUL_LEAD_BUYERS` (10)+ buyers in 5 minutes, and for
  a quick-read page coin with `NARRATIVE_CAREFUL_BUYERS`+ buyers in the last 30 minutes, counted at least 30 minutes
  and `NARRATIVE_CAREFUL_AFTER_S` after its quick read (every buyer counted came after the read). Coins off the page
  are never read carefully. Each coin once, until a later quick read files it under another narrative; a coin the
  careful read gives no usable answer for keeps its quick answer and is stored with `quick` cleared
  (`store.tagQuickClear`), so a restart does not send it again. (Nov 29 fix:
  live, every careful request carried one coin: off-page coins with no card, each sent the moment it qualified, and the
  hour's count included the buyers that had triggered the quick read.)
  Requests: up to 5 coins of one card (never more), filled with whole other cards of at most 5 waiting (then coins of
  no card) up to `CAREFUL_FILL` 8; a card with more than 5 waiting is never cut down to fill another card's request;
  one goes when 8 wait, a card has 5 waiting, 3 wait and the oldest waited 30 s, or the oldest waited 10 min.
  It runs on the careful engine with its picture, as a re-read
  (the `reline` path): it stores line, refs and `had_img`, and changes the tag only when the quick answer was "none".
  A re-read never moves a coin between stories, as today.
- Careful reads stop at `NARRATIVE_CAREFUL_SHARE` of the day's cap, so first reads never starve.

### Request (`buildRequest({ ..., batch: { hint, page } })`)

- System: `SYSTEM_TEXT(_REFS)` plus one appended block `SYSTEM_TEXT_BATCH` (cached with it): the coins of this
  request arrived together and may be one story; say so only when their own texts show it; a shared word alone is
  not a story; write one group line under the same line rules.
- User, after the narratives and things: `<page_stories>` (titles of the cards listed now, at most 20, data), and
  `<group>`: counts only, e.g. `{"word":"stock","coins":9,"deployers":6,"minutes":10}`, or `{}`.
- Schema: the per-coin entry unchanged (`REPLY_SCHEMA` / `_REFS`), plus top-level
  `group: { same_story: [n], line: { subject, happened, keys } }`.
- `max_tokens`: 96 + 200 a coin (224 with refs). Today's 112 / 184 is what the cut-offs hit.

### Validation

- Per coin exactly today's: `readReply` (ids offered only, themes from the list, `cleanTitle`), the empty-coin guard
  with no picture exception, `checkCoinLine`, `checkRef`, `checkParody`. A coin with no usable entry is missed alone
  and goes down the 20 / 5 / 1 ladder; the others are stored.
- Coins answered "new" with the same words merge by `titleKey` as today: unread siblings land in one narrative.
- Group line: `checkGroupLine(group, coins)`: `same_story` has 2+ numbers of this request; the line passes
  lib/post-lines.mjs `checkLine` against the joined texts of those coins only, `linePromises`, `lineVisual`; the
  subject is no handle. A failing group line is dropped; no coin is.
- Kept in memory (`groupLines`: card key -> `{ line, mints, at }`, 6 h, 500 entries); lib/coinrows.mjs shows it as the
  header (chips `["ai", "ai_group"]`) while half of those coins are still on the card.

### Data

sqlite (lib/db.mjs): `coin_tags.quick INTEGER NOT NULL DEFAULT 0` (added like `bare`), written by `tagSet`, cleared
by a careful read; `MemoryTagStore` too. Nothing else is stored.

### Settings

`NARRATIVE_BATCH=off|on` (off), `NARRATIVE_BATCH_MODEL` (claude-haiku-5-5), `NARRATIVE_BATCH_SIZE` 16 (4-20),
`NARRATIVE_BATCH_IN_USD_PER_M` / `NARRATIVE_BATCH_OUT_USD_PER_M` (unset), `NARRATIVE_CAREFUL_BUYERS` 25,
`NARRATIVE_CAREFUL_AFTER_S` 1800 (was 600), `NARRATIVE_CAREFUL_SHARE` 0.5.

### Cost model

Tokens by the code's own estimate (`estimateInputTokens`, bytes / 2.5: deliberately high), measured offline.
Fixed per request with refs: about 9,300 (instructions 4,600, schema 500, 150 narratives 2,700, 150 things 1,800);
7,300 of it sits in the cached blocks (0.1x on a hit within 5 minutes, 1.25x on a write).
Per coin: about 105 text, 108 for a 256 px picture, about 120 out (allowance 184).

| Read | Model, rates per M | Per request | Per coin |
|---|---|---|---|
| Today, 15-20 coins, pictures | Sonnet 5.5, $3 / $15 | $0.05-0.06 | about $0.003 |
| Today, one coin alone | same | $0.011 hit, $0.036 miss | same |
| Quick, 16 coins, no pictures | Haiku 5.5, $0.10 / $0.50 | about $0.002 | about $0.0001 |
| Careful, up to 5 of a card, pictures | Sonnet 5.5 | about $0.02 | about $0.004-0.005 |

A day at 3,500 new coins: today about $10.5 plus about 10% cut-off waste and re-reads (the cap). With P2: quick
reads about $0.4-0.5, careful reads of about 600 coins about $3: about $3.5-4, cap share for careful $5.
The estimates overstate real tokens by roughly a third; real spend is still corrected from `usage`.
Haiku's quality on this task failed an earlier saga test (Nov 25); the first week should compare quick tags with
the careful re-reads (`changedOnCareful` below) before trusting it.

### Health (`narrTags`)

`batch: { on, model, requests, coins, usd, usdPerCoin, groups, groupLines: { kept, dropped, lastDrop }, cutOff,
missed }`, `careful: { requests, coins, usd, usdPerCoin, waiting, leads, busy, coinsPerRequest, qualified: { lead, busy }, skipped,
capStopped, changedOnCareful }`.
`pending` splits into `{ quick, careful, relines, rest }`.

### P2 tests (fake clients only)

`test/narrtags-batch.test.mjs`: off = requests deep-equal today's; a burst group goes as one request with `<group>`
and `<page_stories>`; reply parsing with and without `group`; one bad entry of 16 drops only that coin; a bad group
line drops only the line; nine "new" answers with one title make one narrative; spend: both engines add to one day
row, the cap refuses either, careful stops at its share; `usdPerCoin` from usage; a cut-off reply steps the batch
down; a careful read keeps the tag and clears `quick`; a careful read of a "none" coin may tag it.
`test/db.test.mjs` (column), `test/config.test.mjs` (settings, the price rule).

## 2b. Quorum (NARRATIVE_QUORUM, Nov 29)

Measured first (scripts/quorum-probe.mjs, 145 coins, Sonnet careful read C as the reference): one Haiku quick read A
matches C for 59 %; a second independent Haiku read B (plain prompt, card-mates in different requests) agrees with A
for 69 %; P(A~C | A~B) 77 % against P(A~C | A!~B) 19 %; sending only the A!~B coins (31 %) to C makes the final answer
match C for 84 %, at about $0.0008 a coin against $0.0022 for C on every coin (C at about 8 coins a request). The
owner chose to build it. C is a reference, not the truth.

### Flow

1. A (the quick engine, unchanged request) answers. With the quorum on its answer is not filed: the row is stored with
   `quorum = 1` (pending) and `pend` (A's outcome after every check: the empty-coin guard, the title merge by titleKey),
   `narrative_id` NULL. No narrative is made or touched, no retitle applied. Its line and refs are stored as ever.
2. B (a third engine `qb`: NARRATIVE_BATCH_MODEL and its price, SYSTEM_TEXT exactly, no `<group>` / `<page_stories>`,
   no pictures, no named things, nothing stored) reads every pending coin. Each B request is made up anew from the
   coins waiting, oldest first, by lib/quorum.mjs `pickB` (the probe's `dealB` rule, one request at a time): at most one
   coin of a card, and of one A request at most half a request and never all its coins (so B never repeats A's
   make-up), up to NARRATIVE_BATCH_SIZE, shuffled. It goes when full; when the oldest coin waited 120 s
   (QUORUM_FILL_MS) and it has half a request (QUORUM_MIN_FILL); or, thinner, when the oldest waited 10 min
   (QUORUM_STALE_MS), at most one such thin request every 120 s (`bThin`). Why: A takes coins card by card, so the coins
   waiting are often a few cards' worth; dealing them all at once (the first build) made one request per card-mate,
   two cards of 16 = 16 requests of 2 coins, each paying the whole prompt. Now a card's other coins wait and fill later
   requests with the coins that come in meanwhile; a lone card's coins trickle out one a request at most every 120 s.
   B shares A's narrative snapshot (`snapOf`), so both are offered the same list (plus what was made since, uncached).
3. Compare: `sameOutcome(normOutcome(A), normOutcome(B))` (lib/quorum.mjs, the probe's own rule: the same id, new titles
   with the same titleKey, none = none; `normOutcome` turns a new title a narrative has meanwhile been made with into that
   narrative). The probe imports the same functions.
   - Agree: the coin is filed under the answer, a new narrative made now (`narrAdd`, or the one with the key),
     `quorum = 2` (confirmed), `pend` cleared.
   - Disagree (or B had no usable answer twice, `bMissed`): `quorum = 3` (unsure), no tag. It goes in line for the
     careful read as reason "quorum": after leads, before busy coins; never twice (a lead or busy trigger only raises
     its place); a pending coin is never read carefully before its B. The careful read decides it like a first read
     (it may make a narrative; `quorum = 4`). A careful read with no usable answer for it (left out of the reply, or
     an unusable reply) sends it once more alone; when that fails too it stays unsure for good (`quick` cleared, so it
     is never put in line again, after a restart too) and is counted: `carefulGaveUp` (since start) and
     `unsureGaveUpNow` (stored: quorum 3 with quick 0). It has no quick answer to keep, unlike a busy or lead coin.
4. The careful share (NARRATIVE_CAREFUL_SHARE of NARRATIVE_DAILY_USD) covers these reads. When it (or the day's cap) is
   spent, a disagreeing coin stays unsure and unlinked; it is counted once (`capStopped`) and put in line again when
   it is offered on a later day. B's spend goes to the day's row (one cap), never the careful share.

Restarts: the pending and unsure rows are in sqlite; a coin offered again goes back to B (pending) or the careful line
(unsure). Nothing else is persisted.

### Why pending, not "filed now, maybe undone"

Every request is offered the narratives that exist. If A's unconfirmed "new" answer made its narrative at once, later
coins (A's and B's alike) could be filed under it before anyone checked it, and an A-only story would gather coins that
then link through it. Pending answers make a narrative only once two reads agree or the careful read decides, so an
unsure answer can neither link coins nor seed one. Cost: a coin links to its narrative story after its B (about 2
minutes at busy times; up to 10 minutes and more for the later coins of a big lone card); its line, post, family, burst and named-thing links apply from its first read.

### Page

`NarrTags.tagOf` returns null for a pending or unsure coin (no narrative or subject label, no sticky hold by
narrative, not a parent's narrative in a child's request, not counted in story attention), and `answered()` is true
(never placed by name, never read again as a first read). `groupStories` also skips any tag passed with
`unsure: true` (a guard for other callers): no label, no row narrative, no by-name target; post, family, entity,
child and burst links still apply. The coin's story line still shows.

### Data

`coin_tags.quorum INTEGER NOT NULL DEFAULT 0` and `coin_tags.pend TEXT` (added when absent); `Db.tagQuorumSet`,
`Db.tagQuorumCounts` (`{ pending, unsure, gaveUp }`); `MemoryTagStore` too. Off: both columns stay 0 / NULL. A row left
pending or unsure by a run with the quorum on (filed under nothing, A's answer unused in `pend`) is no answer at all
with it off: `#settled` does not count it and the first read treats it as a coin never read (asks 0), whatever its
post or asks, so it is read again as today and that read replaces the row (quorum 0, `pend` NULL). (The first build
counted such a row with a post, or on its second ask, as a settled "none": never read again.)

### Settings

`NARRATIVE_QUORUM=off|on` (off). On needs `NARRATIVE_BATCH=on` (config error otherwise; a batch model without a price
leaves it off with a warning). Off: requests, queue, stores and health are exactly those without it (tested).

### Health (`narrTags.quorum`, only when on)

`{ on, model, bReads, bRequests, bThin, bCoinsPerRequest, waiting, agree, disagree, agreeRate, bMissed, escalated,
resolvedByCareful, carefulSidedA, carefulGaveUp, pendingNow, unsureNow, unsureGaveUpNow, capStopped, usdB, usdPerCoinB,
malformed, failed, storeFailed, lastError }`;
`careful.changedOnCareful` is kept (quorum coins are not counted in it; a careful tag of one counts in the careful
engine's `quorumTagged`); `pendingBy.quorum`.

### Cost at 3,500 coins a day

From the probe's per-coin costs: A about $0.0001 (as today), B about $0.00006-0.0001 at 8-16 coins a request (fewer
tokens than A: no group blocks, no refs). B requests go with at least 8 coins except the thin ones, at most one every
2 minutes (720 a day at the very most; `bThin` and `bCoinsPerRequest` show how many and how full), 31 % escalated at $0.0022 a coin (C at 8 a request) to about
$0.0045 (thin escalation-only requests, refs on). A + B + escalations: about $2.8 a day at the probe's fill
(3,500 x $0.0008), $3.5-5 at thinner fills. Escalations (about 1,100 coins) share the careful budget with the lead and
busy reads; at NARRATIVE_DAILY_USD=10 the share is $5, and what does not fit stays unsure (`capStopped`).

### Tests (fake clients only)

`test/narrtags-quorum.test.mjs`: the probe and the tagger share `sameOutcome` / `dealB` (`pickB` applies its rule one
request at a time); B fill (two cards of 16 send nothing before 10 min, then one thin request every 2 min; twelve
cards of 2 go as two full requests of one coin per card; `pickB`'s caps); a careful read with no usable answer for an
unsure coin (left out, or malformed) sends it once more alone, then it stays unsure, counted, never re-queued, after a
restart too; off after on reads pending/unsure rows again as today; agree (pending, no narrative
until B, then filed and confirmed, B's request make-up and prompt); disagree goes to the careful read first and once,
which decides it; a pending coin is not read carefully, a B miss twice is a disagreement; careful share spent leaves
it unsure, counted once; a restart keeps the quorum open; unsure tags link nothing in `groupStories`; off = today's
requests and rows. `test/config.test.mjs` (the setting and its rule).

## 3. Split

| | P1 burst link | P2 batched reads |
|---|---|---|
| Own files | lib/burst-links.mjs (new), lib/word-bursts.mjs, lib/stories.mjs, lib/coin-lines.mjs, web api.ts / discover.ts, test/burst-links.test.mjs, test/stories.test.mjs, test/story-sticky.test.mjs | lib/narrtags.mjs, lib/db.mjs, test/narrtags-batch.test.mjs, test/db.test.mjs |
| Shared, own region | lib/config.mjs (BURST_*), index.mjs (WordBursts), lib/api.mjs (health), lib/coinrows.mjs (`bursts` look-ups, shadow run, burst header) | lib/config.mjs (NARRATIVE_BATCH*), lib/api.mjs (none expected), lib/coinrows.mjs (offer `group`, `careful()`, group-line header) |

Build P1 first. P2 works without it (groups are then card keys of posts and narratives), and its `<group>` word
appears once P1 is on. lib/narrtags.mjs exports three word sets for P1 (one line each): P1 lands that line.
Order of switching on: BURST_LINKS=shadow, read the diffs and `rejected.common`; NARRATIVE_BATCH=on; BURST_LINKS=on.

Open points: lib/story-ids.mjs (STORY_LINKS=on) persists `how`; check that "burst" round-trips or is skipped there.
The "past week" baseline is the 30-day one minus the last 24 h (what exists); a 7-day read would be a new query.
