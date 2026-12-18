# Pair stories: the parent a coin is priced in says what it is about

Owner decision, Dec 4 2026 ("Yes, final spec"); revised the same day after a three-reviewer check against the code
(every finding is resolved or decided below; see "Review decisions"). A coin priced in another token (a "pair" of that
"parent") is almost always about the parent: a derivative, a riff, or a coin with a purpose around it. A Jensen Huang
meme is paired with NVIDIA, an Elon meme with SpaceX or Tesla, a Saylor meme with Bitcoin or Strategy. The story still
comes first: when Elon says something about Bitcoin, that story's coins may be priced in WBTC or in SPCX and belong
on one card.

Four rules:

1. The tagger is told what every outside parent stands for, and treats that as a strong hint (not proof).
2. Story first: one story's coins share a card whatever they are priced in (grouping unchanged; better tags).
3. Parent shelf as the fallback: pairs with no story beyond their parent's family are drawn together. When the parent
   coin is on the page (Pois) they are drawn under its card and its headline leads; otherwise under a neutral
   "Paired with NVIDIA" heading. 8 entries shown + "+N more"; the shelf sits at the rank of its strongest entry.
4. Stablecoins (USDC, USDT, USD1) and PUMP are meaning-free: no hint, no shelf. Health flags further candidates; only
   the owner changes the list.

Kept from the Nov 30 identities rule (lib/stories.mjs step 3b, the Jensen protection): two independent stories, each
with coins outside one family, never merge through a shared parent. Here it holds by construction: lib/stories.mjs is
not changed at all, and a shelf never takes a card that holds a coin with its own story outside the family.

## Owner decisions (each has a recommendation; the spec below is written for the recommended answer)

Decided Dec 4 2026: the owner accepted the recommendation for O1, O2, O3, O4, O5 and O6. O7 waits for the owner to
confirm the USDT and USD1 mints.

- **O1. Loosen the empty-coin guard for hinted pairs?** Today a coin whose own text names no subject is filed only
  under a title that names the coin itself; "the coin it is priced in does not stand in for text" (narrtags.mjs
  ~1566). Without an exception the hint changes almost nothing: "Daddy" priced in NVIDIA goes back to "none".
  Recommended: yes, narrowly: only for a curated outside parent, only to join a narrative that already exists, and
  only when that narrative's title or `about` carries one of the parent's anchor words. Counted in health.
- **O2. Let the parent's anchors open the older-story guards?** A Jensen story a day old refuses a coin whose own
  words do not carry it (`aged_no_words`, live since Dec 4), and recall never offers it. Recommended: yes for curated
  parents: their anchors count as the coin's words for recall, `aged_no_words` and `no_anchor`. `name_only` (a story
  idle 6 h+ needs the coin's own description or post) stays as it is.
- **O3. A coin outside the family that sits on a family's card only by a weak link** (the SOL coin "Pois" 2LVz on the
  "Pois House" card through the "pois" name burst). Recommended: it goes along with that card onto the parent's shelf
  (it is a coin named for the parent). The alternative leaves "Pois House" a card of its own (three Pois cards, not two).
- **O4. A real story of 2+ coins that are all pairs of one outside parent** (a "jensen white leather jacket" story
  told only by NVDAx pairs). Recommended: it stays its own card with its own headline, updates and rank, and shows
  "priced in NVIDIA"; the neutral shelf takes only single coins and small non-story cards. Under a parent that is ON
  the page (Pois) it is drawn as a chapter under the parent's card, headline kept. This narrows the earlier "always a
  chapter" call: a neutral shelf has no headline of its own to put above a real story.
- **O5. A parent coin that itself sits on a bigger story's card** (QI is on the NAEST quantum card; its pair $QW).
  Recommended: the pair is drawn under that card, marked "priced in QI". The alternative is a separate "Paired with
  QI" block.
- **O6. Headline and `about` stay from the coin's own text.** The hint decides which story a coin joins, never what
  its own row says. Recommended: keep (no change to the line check or to checkAbout); rows like "Daddy" keep a plain
  headline and the shelf heading says what they are priced in.
- **O7. USDT and USD1 mints**: not parents in the index today; the owner confirms the mints before they go in the list.

## Why (measured Dec 4, read only, local/data/spore.sqlite)

- The split that started this: 14 pairs of $Pois on five cards (Pois and Speter / Pois House / $LOIS / Patrick Star /
  PoisHouse), because POISHOUSE's and LOIS's own posts do not spell "Pois" (the word-match rescue of step 3b).
- Words cannot decide: of 646 parents with 30-999 children, the share of children naming the parent is the same for
  launched (median 17%) and outside parents (15%); Pois itself 34%.
- Pairs are about their parent. Share of tagger-read pairs whose name or narrative mentions the parent's world (keyword
  floor): NVDA 65% (95 read), PEPE 61%, TSLAx 59% (426), WOJAK 57%, DOGE 56%, NVDAx 48% (986), TTWO 48% (577),
  SPCX 46% (1,985), DJT 46%, WBTC 40% (1,080), hSOL 36%, ZEC 32%. Against: PUMP 21% (1,916; mostly pump.fun's own news),
  USDC 15% (792; 162 unrelated subjects). Thin samples to watch: HYPE 23% (106), SPYx 22% (89).
- The tagger gets no hint today for outside parents: lib/narrtags.mjs `describe()` sets `parent` only when the parent
  is a coin of the index (`model.coins.has(q)`). 12,203 stored answers are for pairs of outside parents other than
  USDC; 6,841 of them (56%) are "none".
- The Dec 4 page: NVDAx pairs NI ("Nvidia holding"), HUNG (Jensen), Cudie ("the Nvidia Cat") on three one-coin cards;
  TSLAx pairs FSD and OPTIMUS apart; six SPCX pairs (Grok, Elon, compute) in six places; seven USDC pairs with nothing
  in common (Quant, XDC Network, Pitaya, All in Cat...).
- The shelf rule of section 3 was run on that page's API body (scratchpad pois-split/sim.mjs): Pois 5 cards -> 2
  blocks; SPCX 6 entries -> 1; WBTC 8 -> 1 (PQB stays on NAEST); NVDAx 3 -> 1; TSLAx 2 -> 1; USDC / PUMP untouched.

## Settings

- `PAIR_HINTS=off|shadow|on`, default off. Needs NARRATIVES=on (config error otherwise). Sections 1-2.
- `PAIR_CARDS=off|shadow|on`, default off. Sections 3-4. Independent of PAIR_HINTS. An old web build ignores the new
  `shelves` field and draws today's page, so `on` is safe before the dist rebuild and visible after it.
- Off, each: every model request, every API answer and every health field is byte for byte today's, and no stored
  value differs. One exception, stated so the test is worded right: the `coin_tags.pair_v` column is added at DB open
  whatever the switches say (default 0, never written while PAIR_HINTS is not `on`).
- lib/config.mjs beside SUBJECT_JOIN / STORY_CUES (`oneOf(...)`); README settings table. The server.env lines are the
  owner's to add.

## 0. The parents table

`spore/server/subjects/parents.json`, read by a new pure `lib/pair-parents.mjs`. Outside parents only: a parent that
is a coin of the index (Pois, Jesus) never has an entry; its title is its ticker.

```json
{
  "note": "Parents (the token a coin is priced in). meaningFree: no hint, no shelf. parents: what an outside parent stands for; an outside parent not listed falls back to its cleaned token name.",
  "meaningFree": [
    { "mint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "symbol": "USDC", "why": "stablecoin; 15% about-parent over 792 read" },
    { "mint": "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", "symbol": "PUMP", "why": "the launchpad's own token; 21% over 1,916 read" }
  ],
  "parents": [
    { "mint": "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", "symbol": "NVDAx", "title": "NVIDIA", "standsFor": "NVIDIA, the chip company; Jensen Huang, its CEO", "anchors": ["nvidia", "nvda", "jensen", "huang"] },
    { "mint": "NVDAVuiB7hwd3m5Wa1JuHNovPaPG6BH1QNztbKFxNjv", "symbol": "NVDA", "title": "NVIDIA", "standsFor": "NVIDIA, the chip company; Jensen Huang, its CEO", "anchors": ["nvidia", "nvda", "jensen", "huang"] },
    { "mint": "SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb", "symbol": "SPCX", "title": "SpaceX", "standsFor": "SpaceX; Elon Musk and his companies", "anchors": ["spacex", "elon", "musk", "starship", "grok", "xai"] },
    { "mint": "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", "symbol": "TSLAx", "title": "Tesla", "standsFor": "Tesla; Elon Musk", "anchors": ["tesla", "tsla", "elon", "musk", "optimus", "fsd"] },
    { "mint": "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", "symbol": "WBTC", "title": "Bitcoin", "standsFor": "Bitcoin", "anchors": ["bitcoin", "btc", "satoshi", "saylor"] },
    { "mint": "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", "symbol": "MSTRx", "title": "Strategy", "standsFor": "Strategy (MicroStrategy), the Bitcoin treasury company; Michael Saylor", "anchors": ["strategy", "microstrategy", "mstr", "saylor", "bitcoin"] },
    { "mint": "DJTu7vi8norVzdVAffgvb39VP7wjKeTsgaMBJrzfxvoF", "symbol": "DJT", "title": "Trump Media", "standsFor": "Trump Media (Truth Social); Donald Trump", "anchors": ["trump", "djt", "truth social"] },
    { "mint": "TTWofwAge91oFhZs7kpQdyrVRkmevgM88xijGvQFbKo", "symbol": "TTWO", "title": "Take-Two", "standsFor": "Take-Two Interactive, maker of Grand Theft Auto", "anchors": ["gta", "grand theft auto", "rockstar", "take-two"] }
  ]
}
```

- Every mint above was read from the `mints` table. USDT and USD1 are added to `meaningFree` once the owner has
  confirmed their Solana mints (O7); until then no coin is priced in them, so nothing depends on it.
- Seed `parents` for the outside parents with 1,000+ children (51 on Dec 4; `scripts/pair-about.mjs --seed` prints
  stubs from `mints`); the owner reviews each `standsFor`: plain facts (company, product, person and role), under 80
  characters, never an opinion. `anchors` are lower-case words or phrases matched as whole words.
- API: `loadParents(url?) -> table` (throws on a missing file, bad JSON, a duplicate mint, or a mint in both lists);
  `meaningFree(table, mint)`; `standsFor(table, mint, {name, symbol}) -> { title, standsFor, anchors, curated }`;
  `cleanParentName(name)`; `anchorHit(anchors, text) -> boolean` (case-folded whole-word match, the one function the
  guard exceptions and the health share both use).
- Where it loads: lib/subjects.mjs logs and returns null on a bad file, which is NOT the pattern here. index.mjs calls
  `loadParents()` once at start, after config and before the tagger and CoinRows are built; when it throws and either
  switch is not off the server refuses to boot with the error (same exit as a config error); with both off the error
  is logged and the table is null (nothing reads it).
- A NEW or unlisted outside parent needs nothing: `standsFor` falls back to the token's own name from the `mints`
  table (`model.nameOf(mint)`; all 250 outside parents had a name and symbol on Dec 4) through `cleanParentName`:
  strip a trailing " xStock", " PreStocks", " - Backpack Securities", " Common Stock", " (Wormhole)" and a leading
  "Wrapped "; collapse spaces ("Tesla xStock" -> "Tesla", "Wrapped BTC (Wormhole)" -> "BTC"). title = the cleaned name
  (else the symbol), standsFor = the same, anchors = [], curated = false. An unlisted parent gets the prompt hint and
  a shelf, but never opens a guard (sections 2.2-2.3 need `curated`). Health lists unlisted parents by read pairs.
- SOL is never a parent (as today). `wideOf` (lib/wakeups.mjs wideParent) is not touched and not read by any of this.

## 1. Tagger input (PAIR_HINTS=on)

lib/narrtags.mjs `describe()` (~2834):

- Parent in the index: exactly as today, `{ name, symbol, narrative }`. No new field, no behaviour change.
- Outside parent, not meaning-free: `parent = { name: <cleaned name>, symbol, narrative: null, standsFor, anchors,
  curated }`. `describe()` also sets `pairHinted: true` and `pairCurated: curated` on what it returns; every later
  check reads those two flags from the batch entry and never works them out again.
- Meaning-free parent or SOL: no parent (as today for USDC).
- Request entry (~554; type comment ~536): `paired_with` and `pair_narrative` as today; new `pair_stands_for` =
  `cleanText(d.parent.standsFor, CAPS.pairStandsFor)` with `CAPS.pairStandsFor = 80`, only when `pairHinted`.
  `coinStems` / `coinTextStems` (lib/narr-recall.mjs) keep leaving all three out.
- Off or shadow: `describe()` and the entry are today's bytes.

## 2. Tagger rules (PAIR_HINTS=on)

### 2.1 Prompt

There are four system texts plus the batch text: SYSTEM_TEXT, SYSTEM_TEXT_PICTURES, SYSTEM_TEXT_REFS,
SYSTEM_TEXT_PICTURES_REFS (narrtags.mjs 573-676) and SYSTEM_TEXT_BATCH (appended, 681). Add `withPairText(s)` (three
`insertOnce` edits, like `withKindText`; it throws at load when a target sentence is missing) and apply it to all four
when the switch is on. SYSTEM_TEXT_BATCH needs no edit. Tests hash all four off texts.

Edit 1, the `<coins>` field list (~577), after `pair_narrative`: `pair_stands_for (what the token it is priced in
stands for: a company, a person, an asset)`.

Edit 2: the sentence at ~597 ("paired_with and pair_narrative are not the coin's own text ... the pairing alone decides
nothing.") STAYS, so a pair of an indexed coin is answered as today. Inserted after it:

```
- pair_stands_for says what the token a coin is priced in stands for. It is not the coin's own text either, but it is a strong hint: a coin is usually priced in a stock or asset token because it is about that company, person or asset. Priced in NVIDIA: usually Nvidia or Jensen Huang. Priced in SpaceX or Tesla: usually Elon Musk or those companies. Priced in Bitcoin or Strategy: usually Bitcoin or Michael Saylor.
- Read the coin's name, ticker, description and post in that light. When they can be read as being about what pair_stands_for names, read them that way: "Daddy" or "Leather Jacket" priced in NVIDIA is about Jensen Huang, and joins a listed narrative about him that it fits: the same affair, never merely the same person. This is the one case where a coin whose text names no subject may join a listed narrative without carrying its distinctive word.
- The hint never starts a narrative. A coin whose own text names no subject and that fits no listed narrative about what pair_stands_for names is "none": the page shows it with the token it is priced in.
- The coin's own text decides when it plainly points at a different story: a coin priced in SpaceX whose post is Elon Musk on Bitcoin belongs to that Bitcoin story, with the coins priced in Bitcoin that tell it.
```

Edit 3, THE LINE (~610): "Never from another coin, a narrative's title, paired_with or outside knowledge" becomes
"... a narrative's title, paired_with, pair_stands_for or outside knowledge" (O6). KIND_SECTION is not edited: `about`
stays "copied from the coin's own text" and checkAbout (lib/entities.mjs 140-151) is not changed.

### 2.2 The empty-coin guard (O1)

`fits = pic || saysSubject(c) || titleFitsName(title, c)` exists twice: the direct filing (~1569) and `#outcomeOf`
(~1679; the quorum, vote and careful paths). The quick engines have no pictures, so every first read of a bare pair is
guarded. Both closures gain one more way to pass, identical in both (one shared helper `pairFits(c, narr)`):

- PAIR_HINTS is on, `c.pairCurated` is true, the answer is kind "existing" (never "new"), and
  `anchorHit(c.parent.anchors, narr.title + " " + (narr.about ?? ""))` is true for the narrative chosen.
- Counted: `pairHints.guardPassed` (filed by this exception alone), `pairHints.guardRefused` (a hinted coin's
  "existing" or "new" answer the guard still turned to "none").
- Off / shadow: the closures are today's.

### 2.3 Recall and the older-story guard (O2)

- narrtags.mjs ~1299: for a `pairCurated` coin the stems passed to `recall.recall(...)` and stored in `stemsOf` are
  `coinStems(c)` plus the stems of the parent's anchors (same stemmer). So an older Jensen story can be listed for
  "Daddy", and `continueGuard`'s `aged_no_words` and `no_anchor` checks (narr-recall.mjs 256-277; called at ~1482 and
  ~2633, both must get the widened stems) see the anchors.
- `name_only` reads `coinTextStems(coin)` and is NOT widened: a story idle for 6 h+ still takes a coin only on its own
  description, site, x or post.
- Counted: `pairHints.guardOpened` (a continueGuard pass that would have been `aged_no_words` or `no_anchor` on the
  coin's own stems; compute both ways when `pairCurated`), `pairHints.stillRefused: { name_only, umbrella,
  not_recalled }`.

### 2.4 pair_v and the re-read

- `PAIR_HINT_VERSION = 1`. No RULES_VERSION bump (that deletes every stored answer).
- Column `coin_tags.pair_v INTEGER NOT NULL DEFAULT 0` in the migration list (db.mjs ~550). It must also be added to:
  tagGet's SELECT and tagSet's INSERT OR REPLACE column list (db.mjs 742-744; a column missing from that list is reset
  to 0 by every write), MemoryTagStore.tagSet (narrtags.mjs ~1056), the cache record `#rec` (~1924) and `#remember`
  (~3110).
- Written as `PAIR_HINT_VERSION` only by the writes that DECIDE the tag for an entry with `c.pairHinted`: ~1562 and
  ~1622 and `#remember`. Other tag-deciding writes carry the stored value forward. `tagLineSet` / `tagRefsSet` (a
  reline, a refs re-read, a careful read that keeps an existing narrative) never touch it, so a "none" coin whose line
  alone was re-read stays eligible. The GAVE_UP write (~2980) stores 0 (it stores no answer).
- No existing path re-asks an unchanged "none" (offer() ~2240 returns on a settled row; #take's prior branch ~2895
  re-asks only on new text or `#picAsk`, and `#picAsk` needs `!this.quick`). New predicate beside `#picAsk`:

  `#pairAsk(r, mint)` = PAIR_HINTS on, `r` exists, `r.model !== GAVE_UP`, `r.id == null`, `!qUnsure(r.qs)` (not
  pending, not unsure), `!(this.quick && r.quick)` (no quick answer still waiting for its careful read), `(r.pairV ??
  0) < PAIR_HINT_VERSION`, the coin is not in `flight`, `careQ` or `bQ`, the coin's parent gives a hint now
  (`describe(mint)?.pairHinted`; memoise per mint), and the hourly bucket has a token. It does not depend on
  `!this.quick`.
- Used in three places, each next to `#picAsk`: offer() (`#settled(r) && !(hot && (#picAsk || #pairAsk))`), the
  `#take()` prior branch (a third `else if (pairAsk) { d.reask = true; }` before the final `drop()`; the token is
  spent here, when the coin is actually sent), and reline()'s skip test (a coin due a pair re-ask is not queued for a
  line-only reline first).
- Page coins only (the callers pass `hot`), at most `PAIR_REREAD_PER_HOUR = 60` (a token bucket refilled hourly), under
  the shared daily cap. No ordering by buyers and no "after first reads" promise: the coin rides the hot path like a
  picture re-ask. Coins that already have a narrative are never re-read; coins off the page never; new coins get the
  hint on their first read.
- Cost: the system texts grow by about 260 tokens (cached; one cache rewrite when the switch turns on). A hinted coin
  adds about 15-25 input tokens; about 10,000 of 28,028 stored answers were for such pairs, so roughly +2% input
  tokens per request, plus at most 60 re-reads an hour while the page's "none" backlog drains. No new call kinds.

### 2.5 Shadow and health

Shadow changes no request, no guard and no stored value. `narrTags.pairHints`:

- `mode`, `version`; `wouldHint` (read coins since start that would have carried `pair_stands_for`), `wouldReread`
  (page coins meeting `#pairAsk` apart from the switch);
- on: `hinted`, `reread`, `rereadWaiting`, `filed` (hinted reads stored with a narrative), `noneAfter`, `guardPassed`,
  `guardRefused`, `guardOpened`, `stillRefused`;
- `parents`: top 20 outside parents by read pairs since start: `{ mint, symbol, title, curated, listed (meaning-free),
  read, about, share }`; a read pair is "about" when `anchorHit` matches its name, ticker, narrative title or
  narrative `about` (unlisted parents: the words of their cleaned name);
- `candidates`: not listed, read >= 200, share < 0.25 (a flag only); `unlisted`: outside parents with 20+ read pairs
  and no entry.

`scripts/pair-about.mjs` (read only, short indexed queries: coins_quote -> coin_tags -> narratives) prints the same
table over the whole DB and, with `--seed`, the stub entries. It is the number list changes are decided on.

## 3. Parent shelves (PAIR_CARDS; lib/pair-shelves.mjs, lib/coinrows.mjs)

A shelf is a way of DRAWING finished cards and single coins together. It is built after the grouping, the story ids,
every header step and the rank, from the cards and loose rows as they are. lib/stories.mjs, lib/story-memory.mjs,
lib/story-ids.mjs, lib/story-headers.mjs, lib/attention.mjs, the tagger's card batches (#tagCards) and the story gate
are not changed and never see a shelf.

New pure module `lib/pair-shelves.mjs`: `pairShelves({ cards, loose, parentOf, ownPostOf }) -> { shelves, stats }`.
`parentOf(mint) -> { title, curated } | null` (null: meaning-free, SOL, unknown; for a parent in the index the title
is its ticker); `ownPostOf(mint) -> post id | null` (the snapshot's `ids`). Words:

- An ENTRY is a card or a loose row, as ranked by `rankOne` (each has `rank`). Dust rows are never entries.
- For a parent P (any mint that some row on the page is priced in and `parentOf` answers for), the FAMILY is P's own
  row plus every row whose `parent.mint` is P. A row's folded `copies` are ignored (they go where their lead goes).
- A row outside the family is STRONG when its `why.how` is "post", "narrative" or "subject", or when the post it
  links itself (`ownPostOf`) is one of its card's `keys`. Otherwise it is WEAK (burst, entity, parody, child, family,
  held, name): it is on the card for a name or a hold, not for a story of its own (O3).
- P's HOME is the entry that holds P's own row, when P is on the page (a card of any kind, or a loose row).

An entry E (not the home) BELONGS to P when all hold:

1. E has at least one row priced in P.
2. E has no strong row outside the family, and fewer rows outside the family than inside it.
3. When P has no home: E is not a card of kind "narrative" with 2+ rows (O4; subject cards arrive as kind
   "narrative"). Such a card gets `pairOf: { mint, symbol, title }` in the shelf answer's `context` list instead
   (the page shows "priced in NVIDIA" on it) and stays where it is.
4. E is not the home of another parent, with one fold-in: when a home (MoonBoy, home of MoonGirl) itself belongs to
   another shelf (SPCX), it joins that shelf and its own members follow it there, directly after it. Parents form a
   tree, so this ends; apply it until nothing changes.

A shelf is made when a home has 1+ members, or (no home) 2+ members. Several parents with the same home card make one
shelf (`parents` lists them). A member is on one shelf only; rule 2 already forbids a card whose rows are priced in
two parents for stories of their own.

Shelf: `{ key, parents: [{ mint, symbol, title, curated }], home: { t: "card" | "loose", key } | null, members: [{ t,
key, parent }] (by `rank`, a folded-in home followed by its own members), shown: 8, coinsN (rows of home + members,
copies not counted), rank (the smallest rank among home and members) }`. `key` is the home's key, else `p:<parent
mint>`; it names nothing but the shelf (no series, no memory, no story id; parseStoryKey is not touched).

lib/coinrows.mjs, at the end of the stories build, after `rankOne`: with PAIR_CARDS=on the answer of GET /api/stories
gains `shelves: [...]` and `shelfContext: [{ key, pairOf }]`; `cards` and `loose` are exactly as without it (order,
rank, buyers, lines, sids). Shadow: computed, health only. The snapshot (storiesSnapshot) gains nothing: `ids`,
`rows` and parents are already in it.

Health `coinRows.pairCards: { mode, shelves, withHome, neutral, members, largest, context, skipped: { strongOutside,
ownStory }, last: [up to 20 { key, parents: [title], home: title | null, members: [symbol or card subject] }] }`, and in
shadow one log line per shelf key not seen before (parent, each member's symbols and headline; capped at 200 a day).

What the Jensen protection is here: rule 2. A card that holds any coin with its own story outside the family is never
a member, and a member is only drawn elsewhere, never merged: every card keeps its key, story id, headline, updates,
buyers and series.

## 4. Web (spore/web: lib/api.ts, lib/discover.ts, pages/Discover.tsx, DiscoverLine.tsx, discover.css)

- lib/api.ts: `StoriesBody.shelves?`, `shelfContext?` types. `StoryCard.kind` and the `storiesView` kind filter
  (discover.ts ~988) are NOT changed: every member is one of today's kinds.
- lib/discover.ts `oneList`: after the list is built as today, each shelf whose home or members are in the list
  becomes one list entry at the position of its best-ranked part; the parts leave their own positions. A shelf counts
  as one entry for the page's "Show 20 more". A shelf none of whose parts is listed is ignored; one with a single
  part left is drawn as that part alone.
- Drawing a shelf:
  - With a home: the home is drawn first, exactly as it is today (its own headline, rows, sort and "+N more coins").
    Under it one quiet line, "Also priced in Pois · 4 coins" (when the home card belongs to a bigger story, O5:
    "Priced in QI · 1 coin"), then the members.
  - Neutral: a heading in the card's headline type, "Paired with NVIDIA · 3 coins", with the parent's logo; no "AI"
    chip, no buyers figure (the heading is built by the page from `parents[0].title` and `coinsN`; it is not a
    `line`, so `lineOf` is not touched).
  - Each member is drawn the way it is drawn on its own today: a card with its headline and rows (its own `storyRows`
    sort and its own 3-row cap), a single coin as a single-coin card. One outer box per shelf; members separated by
    a hairline, no inner boxes.
  - The first 8 members show; "+N more" opens the rest (same control and wording as "+N more coins").
- A card listed in `shelfContext` shows a quiet "priced in NVIDIA" beside its coin count.
- While the page is in use (the existing hold): the list keeps its entries as drawn; a shelf forms, grows or dissolves
  only when the page is idle, like a card's row order.
- Wording: facts only; never "play", "beta", "exposure", "bullish", good/bad/safe/risky.

## 5. Replay checks, pass marks set in advance

Inputs. Before build step 5 starts, capture from the live server with scripts/story-snapshot.mjs (GET
/api/stories/snapshot?tf=5m) AND the matching GET /api/stories?tf=5m body, at a moment the page shows pairs of a
launched parent, of NVDAx or SPCX, of WBTC and of USDC; store both under local/backtest/pair-cards/. Also copy
scratchpad pois-split/stories-5m.json there: it is an API body, not a snapshot, but `pairShelves` is pure and runs on
an API body (cards, loose, `why`, `parent`; `ownPostOf` then answers null, the `why` test alone decides). The Dec 3
Jensen builds are the head-snaps (snap-17963*.json, 19:59-20:49 UTC), replayed from their own tags as
scripts/story-replay.mjs does; no database is needed.

`scripts/pair-cards-replay.mjs` (read only). Pass only when ALL hold:

1. Dec 4 09:58 body, Pois: one shelf with home "Pois and Speter" and members "Pois House" (POISHOUSE FN89, PINU,
   Trollois, and the SOL coin Pois 2LVz with it), "$LOIS" (Hj2b) and "PoisHouse" (uadS). "Patrick Star" (PATRICK 8mnJ
   and 4A7m, Tiktok Pois Bf8b held there) is not a member. Five blocks become two. (Bf8b joins the shelf once its hold
   ends; not part of the mark.)
2. Same body: neutral shelves "Paired with NVIDIA" (NI, HUNG, Cudie), "Paired with Tesla" (FSD, OPTIMUS), "Paired
   with SpaceX" (SI, Ca, SI, Banger, CI, MoonBoy with MoonGirl folded in after it).
3. Same body: "Paired with Bitcoin" has exactly ELON, LMEOW, SBTC, SC, BITCOPE, FOMOMAS (DOGEMAS folded in after it),
   SIRIUS, BTC (BNB folded in after it); its rank is ELON's; PQB stays on the NAEST card, which is on no neutral shelf. $QW is under NAEST (O5).
4. USDC and PUMP pairs are on no shelf. With PAIR_CARDS on, `cards` and `loose` of every replayed build are
   byte-identical to the off build (the shelves are extra fields only).
5. Never glued, over every replayed build: no shelf member holds a strong row outside its parent's family (count 0).
   Dec 3 Jensen snapshots: the cards "nvidia reinstates jensen huang ceo", "jensen huang hearing", "jensen huang
   currency of ai", "stand with jensen huang" and the "Jensen Huang" subject card are members of no neutral shelf;
   each that holds only NVDAx / NVDA pairs appears in `shelfContext`.
6. Fresh capture: the off build equals the captured /api/stories body in `cards` and `loose` (keys and coins).
7. Both switches off: every answer byte-identical to today's.

PAIR_HINTS, before `on`: `scripts/pair-hints-replay.mjs` runs a fixed sample twice (without and with the hint, same
model, about 500 reads) through the real filing path (TagEngine with the guards of 2.2-2.3 and a recall index frozen
at sample time, `aged` on, writing to a MemoryTagStore), and reports the model's raw answer and the stored outcome
separately. Sample: 200 stored "none" pairs of NVDAx / SPCX / TSLAx / WBTC (half with no text of their own), 100 such
pairs that already have a narrative, 100 pairs of indexed parents (half answered "none"), 100 USDC / PUMP pairs. Plus
two fixed cases: a bare-name NVDAx pair against a Jensen story that is 24 h+ old and still live (expected: filed,
`guardOpened` 1), and against one idle 6 h+ (expected: refused `name_only`). Pass:

- of the 200, at least 10% are STORED with a narrative, and of those the owner hand-checks up to 40: at most 2 wrong;
- of the 100 with a narrative, at most 3 are stored under another narrative;
- of the 100 indexed-parent pairs, at most 3 stored outcomes differ;
- the 100 meaning-free requests differ only in the system text; at most 2 stored outcomes differ;
- `guardRefused` and `stillRefused` are reported, so "the hint did not work" and "a guard refused it" can be told apart.

Live shadow, one day each. PAIR_CARDS: the owner reads the logged shelves (about 50); go `on` when at most 1 in 20
members is plainly not about its parent and `largest` stayed under 30 entries. PAIR_HINTS: `wouldHint`, `wouldReread`
and the `parents` table look sane (no parent under 25% that is not already flagged).

## 6. Build steps, in order

1. lib/pair-parents.mjs, subjects/parents.json, scripts/pair-about.mjs, the start-up load in index.mjs. Tests:
   meaningFree; cleanParentName on each suffix; fallback (anchors empty, curated false); anchorHit whole words;
   duplicate or doubly-listed mint throws; boot refused only when a switch is not off.
2. Config: PAIR_HINTS, PAIR_CARDS (parse, errors, health `mode`). Tests: off = identical; bad values refused.
3. PAIR_HINTS shadow: `pair_v` migration and every read/write site of 2.4 (written 0 only), counters, health. Tests:
   request bytes and stored values unchanged in shadow; pair_v survives a tagSet, a reline and a GAVE_UP write as 2.4
   says; counts on a fixture with NVDAx, USDC and an indexed parent.
4. PAIR_HINTS on: describe() flags, entry field, `withPairText` on the four texts, `pairFits` in both closures, the
   widened stems at ~1299 / ~1482 / ~2633, `#pairAsk` in offer / #take / reline with the bucket,
   scripts/pair-hints-replay.mjs. Tests: an NVDAx pair's request carries `pair_stands_for`, a USDC / PUMP / SOL coin's
   and an indexed-parent pair's request are today's; the four off hashes; bare "Daddy" on NVDAx under a Jensen title
   is filed with the switch on and "none" with it off (extend narrtags.test.mjs 894 / 993, do not weaken them); under
   a non-anchor title still "none"; an unlisted parent never passes; kind "new" never passes; aged story opened,
   idle story `name_only`; a GAVE_UP row, a PENDING row with `pend`, an UNSURE row and a quick row awaiting its
   careful read are never re-asked or replaced; a settled "none" page coin is re-asked once and stores pair_v 1; the
   61st in an hour waits.
5. lib/pair-shelves.mjs. Tests, each a fixture: the Pois body (mark 1); three lone NVDAx pairs; a card with a strong
   outside row is never a member; a weak outside row goes along, but not when outside rows are half or more; O4 (a
   2-row narrative card of NVDAx pairs is context, not a member; the same under an on-page parent is a member); O5; the
   fold-in (MoonBoy / MoonGirl under SPCX); two parents with one home; meaning-free untouched; one member and no home
   = no shelf; input arrays not mutated.
6. coinrows.mjs: the call after rankOne, `shelves` / `shelfContext` on the answer, health, the shadow log. Tests:
   on = off plus the two fields; shadow = off; lib/stories.mjs output untouched (existing suites).
7. Web: types, `oneList` fold, the shelf block, context text, hold behaviour; `npm run typecheck`; dist rebuild; the
   preview stub of earlier steps. Tests: an old-shape body (no `shelves`) draws as today; a shelf takes its best
   part's position; members keep their own row sort under both Mcap and Volume; 8 members show for the WBTC fixture;
   a shelf with one listed part draws that part alone; nothing moves while the page is held.
8. scripts/pair-cards-replay.mjs; run the replays; record the marks in this file.
9. Owner: a day of shadow each, then `on` (PAIR_CARDS first: it helps without the hints).

## Review decisions (what the check found, what was decided)

- The pair card as a grouping label (first draft: label `p:` in step 2, a pass in 3b, `KIND_RANK.pair`, `why: pair`)
  is withdrawn. Verified in the code: the chaining guard builds its graph from every label (stories.mjs 650-651), the
  rescue fires on any shared label (712), by-name guests skip any labelled coin (798), `placed` files coins under the
  card key (1135) and StoryIds merges stories that move whole onto one card for good. A label would have changed all
  of them. A shelf drawn from finished cards changes none, which settles in one move: the guard, rescue, child-link
  and guest findings; the sticky-memory and "ignored keys" findings; story ids; `#storyHeader` and the group line of
  batched reads; `card.buyers` (untouched; the shelf's rank is its best part's own rank, so no `rankBuyers` and no
  gate question); the web kind filter (no new kind; an old build draws today's page); the web's row re-sort and 3-row
  cap (members keep their own); the `line` shape `lineOf` refuses (the heading is not a line); a parent with no live
  family label (the home is wherever the parent's row is); a coin that is both a pair and a parent (rule 4).
- Pois mark and bursts: decided by strong and weak rows (O3), checked on the Dec 4 body: 5 -> 2.
- Story first against parent heading: O4.
- Replay input: a snapshot capture plus the API body; the Jensen replay from the head-snaps' own tags; the card names
  in mark 5 are the ones in those snapshots.
- Tagger: empty-coin guard O1 (2.2); recall and continueGuard O2 (2.3); the KIND / checkAbout line dropped and the
  line rule kept (O6, 2.1 edit 3); the re-ask path written out as `#pairAsk` with the settled-"none" test (2.4);
  pair_v read and write sites listed (2.4); indexed parents unchanged (the old sentence stays, `pair_stands_for` is
  for outside parents only) and sampled in the replay; all four system texts named; the always-on migration stated;
  the parents.json load point stated; the hint replay measures stored outcomes, not raw answers.

## Failure cases left

- A lone pair whose story is NOT about its parent (priced in SpaceX for the liquidity) is drawn on the parent's shelf
  until a second coin outside the family tells its story. Its own headline is on its row, and the heading only says
  what it is priced in. Dec 4 examples to watch: TTWO (Monk NFT, Dacity Coin), ZEC (Bonsai Cat, STAMP).
- One very active lone pair lifts its whole shelf to its rank; the other members ride along below it.
- Launched parents that may be venues rather than stories (SQUADS 968 children, NTRNDM 968: 0-2% of children name
  them, almost none read) get shelves; the `candidates` flag needs 200 reads.
- A pair on a card with a strong outside row stays there (PATRICK 4A7m on "Patrick Star"), and a coin held on such a
  card stays until its hold ends (Tiktok Pois, up to 60 min).
- The hint joins existing narratives only. A first bare pair of a new affair is "none" and sits on the shelf until a
  coin with text starts the story; hinted coins read before that are not re-read again (pair_v is already 1).
- A story idle 6 h+ still refuses a bare-name pair (`name_only`), so late riffs on an old Jensen story stay on the
  shelf.
- The about-parent share and both guard exceptions are word matches on curated anchors: only as good as the anchors.
  A wide anchor ("elon" for SpaceX) lets a bare SPCX pair into any listed Elon affair the model picks; the replay
  bounds it at 2 wrong in 40.
- Outside memes with no curated entry (CHILLHOUSE, WOJAK) get the prompt hint from their name but open no guard.
- A shelf changes as cards change: a member leaves the moment its card gains a strong outside row. One visible move,
  held back while the page is in use.
