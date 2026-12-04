# The news / meme / person tag on every card (KIND_NEWS, COIN_KIND)

Design by Fable, Dec 4 2026. Not built. Coding is Opus's job; this is the brief.

## Why

The owner wants a tag on each card saying whether it is news, a meme or a person. Today the only tag is the narrative's
kind (`nk`, `lib/narrtags.mjs` NARR_KINDS), drawn as Person / Meme / News / Product / Crypto. Two problems:

1. **Most entries have none.** The kind lives on a narrative; a coin with no narrative has no kind. Dec 4 16:40 UTC:
   166 of 235 entries drew no tag. Dec 4 18:45 UTC (small page just after a restart): 44 of 66, and 13 of the top 20.
2. **"News" is wrong where shown.** The narrative kind says what the story is ABOUT, not what the post IS. On Dec 4
   all four "News" tags were on non-news (a charity coin, a film coin), and the one today sits on a claim ("Poster
   says Adam Beck ... compares it to a shitcoin").

Two readings already exist and are stored:

| Reading | Where | Values |
|---|---|---|
| What the story is about | narrative `kind` / `about` | person, meme_character, animal, product_company, crypto_internal, news_event, other |
| What the post does | `post_lines.kind` | event (world news), announce (the poster's own launch), claim, pitch, personal, thin |

On the 18:45 page, the 9 post lines of kind "event" were real news in 5 cases ("Nvidia: Crashed 7.36% after reports of
delayed 10-Q filing", "Jacob Hillhouse: Was deported ...") and the poster's own launch in 3 ("Sapling: Now live ...",
stored before the "announce" kind existed or misread).

Of the 44 untagged entries only 8 had a post line; 36 had a coin line, a quote or nothing. So the post reading fixes
"News", but coverage needs a kind per COIN, not per narrative.

## Part A: "News" from the post, not from the subject (KIND_NEWS, no model calls)

1. A card or single coin is **News** when its headline is a post line (or a story header built on one) whose STORED
   kind is `event` (never `announce`, `claim`, `pitch`, `personal`), the post is under 24 h old, and the line was
   written under post-lines rules 4 or later (rows from before the "announce" kind are not trusted). The server sets
   `line.news: true`; the page draws the chip word "News" and keeps "about X" from the subject kind when there is one.
   As built (code check, Dec 4): "a story header built on one" means the post's line kept as the card's line beside a
   model's story header; a header the model wrote from several posts, an event header or a group line is never News.
2. A narrative kind `news_event` alone no longer draws "News". It draws nothing unless rule 1 holds.
3. Everything else is unchanged: Person, Meme (meme_character, animal), Product, Crypto.

Switch `KIND_NEWS=off|on`, default off. Health `coinRows.kindNews`: per last 5m build `{ mode, news, newsEventHidden }`
filled in both modes.

## Part B: a kind for every coin (COIN_KIND, tagger, free on the local model)

1. The tagger already returns `nk` and `about` for every coin but is told to answer "other" unless the coin starts or
   joins a narrative whose kind is unknown. Change the instruction (KIND_SECTION): give `nk` and `about` for EVERY
   coin, also when the answer is "none" or an existing narrative, as what THIS COIN is about. "other" only when none
   fits; a made-up character, joke or picture with no real-world subject is `meme_character`.
2. Store it per coin: new columns `coin_tags.kind`, `coin_tags.about` (nullable; a migration that adds columns only).
   The existing about check (the name must be in the coin's own text) applies; a failed check stores the kind without
   the about.
3. An entry's kind, in order: the card's narrative kind (as today) -> its runner coin's own kind -> for a coin alone,
   its own kind. `news_event` as a coin kind draws nothing (Part A decides News).
4. Old coins: no mass re-read. A page coin with no kind is re-asked for its kind only (a small request, text only),
   at most 60 an hour, only while the local model route is the one answering, never on the paid route.
5. A narrative kind is not changed by a coin kind.

Switch `COIN_KIND=off|shadow|on`, default off. Shadow: asked and stored, page unchanged, health
`narrTags.coinKind { asked, stored, other, aboutDropped, reasked }` and `coinRows.coinKind { wouldTag, untagged }`.
The prompt change resets nothing: no RULES_VERSION bump, narratives and their ids stay.

## Web

- `lib/discover.ts` `entryKind` / `kindView`: "News" from `line.news`; `news_event` -> no word; a coin's own kind as
  the last fallback. Chip, hover note and "about X" as today.

## Tests

Part A: event post line under 24 h -> News; announce / claim / pitch / personal -> not; 30 h old -> not; rules under 4
-> not; narrative news_event without a News line -> no chip; switch off -> output deep-equal to today.
Part B: reply with nk on a "none" answer is stored; about not in the coin's text -> kind kept, about null; entry kind
order; re-ask cap and local-route-only; shadow -> page deep-equal to off, counters filled.

## Build order for Opus

1. Part A alone first (server flag on the line, web chip, tests). Code check first; report a mismatch, do not improvise.
2. Part B after the owner has seen Part A, in shadow.
3. Only the touched test files; no restart, no dist build, no commit, no server.env edit.

## Open for the owner

- **O1.** Keep "Product" and "Crypto" beside News / Meme / Person (recommended: calling a product a meme is wrong), or
  show only the three.
- **O2.** A news story about a person shows "News" with "about <name>" (recommended), not "Person".
- **O3.** Part B's hourly re-ask cap (60) and local-model-only rule.
