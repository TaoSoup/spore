# Same-name coins on one card (SAME_NAME)

Design by Fable, Dec 4 2026. Not built. Coding is Opus's job; this is the brief.

## Why

The reader's main question on Discover is "which of these identical-looking coins is the right one". Today coins with
the same name and ticker are only side by side when the tagger happened to give them the same narrative, post, named
thing or burst word. The only code join for identical coins is same ticker + same image (copies).

Measured on two page reads (Dec 4, scratchpad `review/twins.cjs`):

| | 16:40 UTC read | 17:20 UTC read |
|---|---|---|
| Groups of 2+ coins with the same name and ticker | 14 | 20 |
| ...shown in more than one place (dust left out) | 6 | 15 |
| Coins that sit away from their namesake | 7 | 24 |

Examples: Falcon $Falcon on the two top cards; So Did Jesus $Jesus on two cards; Zatoshi $ZAT (7 on one card, the
biggest alone); the official-linked $310k Suzy coin alone while its smaller namesake sits on the story card; Tima,
Microduck, PVE each as two or three single coins.

## The rule

1. **Twin key.** For every row that is not dust: `name` and `symbol`, each NFKC-normalised, lower-cased, with everything
   except letters, combining marks and digits removed (`[^\p{L}\p{M}\p{N}]`; marks stay, so Thai and other scripts keep
   their vowels). Key = `w:<name>|<symbol>`. No key when the name is under 2 characters or the symbol is empty.
   `OP_CAT $OP_CAT` and `OP_CAT $OPCAT` share a key; `Suzy $SUZY` and `หมูชาซู $SUZY` do not.
2. **Twin label.** Two or more page coins with the same key (copies folded count once) carry the label `w:...`. It is
   made in step 2 of `lib/stories.mjs` beside the burst labels. The pairing (parent) plays no part: twins priced in
   different tokens still join (the pair chip on the row tells them apart).
3. **Strength.** A twin label is a strong link, like copies ("one coin"): in step 3b it is part of the identities, so a
   coin alone on its own post card DOES join its namesake's story (Suzy, the 8th Zatoshi), and two single coins with
   different posts join each other (Tima).
4. **Guard.** The label is in `GUARDED` (step 3). So one twin pair never glues two stories that each have two or more
   other coins (Block Inu in two unrelated 5-coin cards): the pair stays apart, and is counted (`guardCut`). Two or more
   twin pairs between the same two cards do merge them (Falcon, So Did Jesus). When the guard reads any other label
   (narrative, subject, named thing, burst, child, post, family), twin labels are left out of the groups the other labels
   make, so a twin pair never makes a coin a lone bridge of its own story and never costs it its own card.
5. **Dust.** A dust row makes no label and joins none. Unchanged: a dust coin with a card coin's ticker and image is
   still folded as a copy (5b).
6. **Card head.** `KIND_RANK`: twin comes after `post` and before `family`, so a card that has a narrative, subject,
   named thing, burst or post keeps that head and the twins are just coins in it. A card held by nothing but the twin
   label follows the burst-card precedent: `kind: "narrative"`, `key: "w:..."`, `narrative.id` = its most-bought tagged
   coin's narrative else 0, `narrative.title` = the name as its most-bought coin wrote it, plus
   `twin: { name, symbol, coinsN, deployers }`. Its headline is the best line of its coins by the existing rules; with
   none, the server line reads `<Name>: <N> coins with this name and ticker, from <D> deployers`.
7. **Why.** A coin whose first label by precedence is the twin label gets `why: { how: "twin", ref: <name as written> }`.
   Web `whyText`: `Same name and ticker as another coin on this card`.
8. **Memory (step 6).** A coin placed for `twin` is remembered like a burst coin; the reason stands while another coin
   with the same key is on the page.
9. **Attention series.** Do what `b:` cards do today (find it in `lib/attention.mjs` / `coinStoryKey`); no new series.

## Switch

`SAME_NAME=off|shadow|on`, default `off`, in `lib/config.mjs` with the other mode switches (pattern:
`BURST_DATED_MODES`).

- `shadow`: the page is unchanged. Each Discover build also computes what `on` would do and counts it in health under
  `coinRows.sameName`: `{ mode, groups, coinsWouldMove, cardsWouldMerge, guardCut, nameOnly, last: [up to 10 of
  { key, from: [card keys or "loose"], to, coins: [mint] }] }`. `nameOnly` counts groups with the same name key but
  different tickers (Zatoshi $ZAT / $ZIT, Anthropic $ANT / $ANTS): NOT joined in this version, counted to decide later.
- `on`: the rule applies.

Same ticker with different names is deliberately not joined and not counted: it is wrong too often ($PUFF Puffcoin vs
The Magic Dragon, $BTC jokes, $XMAS).

## Web

- `lib/discover.ts` `whyText`: the `twin` case. Any code that reads a card key prefix (`n:`, `t:`, `e:`, `b:`) must
  accept `w:` wherever it accepts `b:`.
- Rows of a card that share a ticker already show the start of the mint (`dup`); nothing else changes.

## Tests (server/test, in the style of the existing stories tests)

1. Loose coin + its twin in a 3-coin narrative card: one card, 4 coins, twin row `why.how === "twin"`.
2. Two single-coin post cards with the same name and ticker, different posts: one card, head is the more-bought coin's
   post, `keys` lists both posts and the `w:` key.
3. Two loose "none" twins: one `w:` card with the server line of rule 6.
4. One twin pair across two cards of 3+ other coins each: not merged, `guardCut` 1.
5. Two twin pairs across the same two cards: merged.
6. Twins priced in different parents: joined.
7. A dust twin: stays dust, makes no label.
8. Key: `OP_CAT`/`OPCAT` equal; Thai name keeps its marks; 1-character name gives no key.
9. `shadow`: output identical to `off` (deep equal) and the counters are filled.
10. With `SAME_NAME=off` every existing stories test passes unchanged.

## Build order for Opus

1. Code check first: confirm steps 3, 3b, 4 and 6 of `lib/stories.mjs` can take a strong, guarded label as described.
   If any rule above does not fit the code, stop and report instead of improvising.
2. Server: label, guard, head, why, memory, switch, health counters, tests. Run only the stories / coinrows / config
   test files (the full suite can hang).
3. Web: `whyText` and key-prefix handling, typecheck, the touched test files.
4. No restart, no dist build, no commit: Fable reviews the diff, then the server runs `SAME_NAME=shadow` and the
   counters are read before the owner decides on `on`.

## Open for the owner

- **O1.** Same name, different ticker (`nameOnly`): looked right in all 7 cases seen on Dec 4; proposed as the next
  step after reading the shadow counts.
- **O2.** This groups coins on the page only. Teaching the tagger to give a namesake its twin's narrative (so the
  header and kind tag follow) is a separate, later change.
