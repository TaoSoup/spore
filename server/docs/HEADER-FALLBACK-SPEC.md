# A coin's header when the model wrote no line (COIN_LINE_FALLBACK)

Design by Fable, Dec 4 2026. Not built. Coding is Opus's job; this is the brief.

## Why

A single coin's card is headed by its own line. When the model read the coin and wrote no line, the server writes
"No story yet" (`lib/coin-lines.mjs` `coinServerLine`, the `f.read` branch), even when the coin's description, its post
or the tagger's own narrative title says what it is. The description and post are quoted today only for a coin that was
NOT read, or whose line was dropped.

Measured on the live page, Dec 4 ~18:10 UTC (scratchpad `review/nostory.mjs`, the existing quote rules applied):

| Single-coin cards headed "No story yet" | 68 |
|---|---|
| Description passes the existing quote rules | 15 |
| No quote, but the tagger filed it under a narrative | 12 |
| Nothing usable (no text, launcher boilerplate, one word) | 41 |

So 27 of 68 empty headers can say something with what is already stored, at no model cost. The other 41 have only a
picture or a name; they stay "No story yet" (reading pictures is a separate tagger change).

## The rule

In `coinServerLine`, for a coin the model read that has no line to show, try in this order:

1. **Its description, quoted** (`quoteText`, not `lineVisual`), exactly as for an unread coin: `quote: true`,
   source "description".
2. **Its linked post, quoted**, same rules: `quote: true`, source "post"; but when the post has a stored model line (the
   existing `#viaPostLine` result) that line is shown instead, as today: the fallback never replaces it with a quote.
3. **The parody fact** (unchanged).
4. **The narrative it is filed under**: `happened` = `Filed under: <title>`, source "name", plus `filed: true`. Only the
   title is used, never the narrative's `about` or `kind` (on Dec 4 "trump one dollar coin" carried about "Elon Musk"
   and "fiona the hippo" about "Ezemvelo"). The title goes through `cleanField` like any shown text (no word is withheld for being crude or offensive).
   Not when the title says nothing beyond the coin's own name (every title word is a word of the name or ticker).
5. **"No story yet"** (unchanged).

Notes:
- The quote rules are not loosened. A description they refuse today ("Deployed using ...", one word, a promise of
  gain) is still refused.
- Source "name" on the filed line means it never heads a multi-coin card (`nameOnly`), where the card already shows
  its narrative. It only shows on a coin alone.
- A filed line is a model's grouping, so the header carries the existing `ai_group` chip (the page already explains
  it). No new chip.
- `coinrows.mjs` `#rowStoryLine` passes the coin's narrative title into the facts (`f.filedTitle`), from the same
  `tagOf` the row's `narrative` comes from.
- `COIN_LINE_VERSION` is not bumped: nothing stored changes, this is only the server's fallback text.

## Switch

`COIN_LINE_FALLBACK=off|on`, default `off`, in `lib/config.mjs` beside the other switches. Off: output exactly as today.
Health `coinRows.lineFallback`: per last 5m build `{ mode, description, post, filed, none }` (counts of read coins with
no model line by what they got). With the switch off the same counts are still filled (what on WOULD show), so the
effect can be read before turning it on.

## Web

- The filed line needs no new component: it is a thin server line. Check that a single coin's header shows the
  `ai_group` chip when `line.chips` has it, and that `Filed under: ...` is not drawn in quote marks.
- `web/src/lib/api.ts`: `filed?: boolean` on the story line type.

## Tests (server/test, beside the existing coin-lines tests)

1. Read coin, no line, description that passes the quote rules: the quote, `quote: true`, source "description".
2. Read coin, no line, boilerplate description, a post that passes: the post quote.
3. Read coin, nothing quotable, filed under "warren buffett tribute": `Filed under: warren buffett tribute`, source
   "name", `filed: true`; the single-coin header carries `ai_group`.
4. Title that only repeats the name (coin "Fiona the Hippo", title "fiona the hippo"): "No story yet".
5. A crude or offensive title is shown as written (no word check; owner rule).
6. Parody beats the filed line.
7. A multi-coin card whose coins only have filed lines: header unchanged from today (shared-name header).
8. Switch off: every existing coin-lines / coinrows test passes unchanged and output is deep-equal; counters filled.

## Build order for Opus

1. Code check: confirm `coinServerLine`, `coinStoryLine`, `headerLine` and `#rowStoryLine` take the rule as written;
   report a mismatch instead of improvising.
2. Server + tests (only the coin-lines / coinrows / config test files; never the full suite).
3. Web check + typecheck.
4. No restart, no dist build, no commit, no server.env edit.

## Open for the owner

- **O1.** The 41 coins with nothing usable need the picture read (review finding AF3); not part of this.
- **O2.** Wording of rule 4: "Filed under: <title>". Titles are the tagger's lower-case phrases.
