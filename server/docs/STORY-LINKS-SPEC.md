# Story links: implementation spec (A-E)

Status: spec only, nothing built. Flag `STORY_LINKS=off|shadow|on`, default off. With `off` every request, prompt byte,
table write and page body is exactly as today, except piece P1 (a bug fix, always on).

Ground rules for every piece: the working tree has uncommitted edits in `lib/coin-lines.mjs`, `lib/coinrows.mjs`,
`lib/narrtags.mjs`, `lib/waves.mjs`, `lib/narrative.mjs` and the web Discover files; build on top of them, never revert.
No paid API calls in tests (fake clients). Nothing under `C:\Dev\sporepad\local` is read. No rating words anywhere
(lines, `why` texts, headers): facts only, they/them.

## Data model (all pieces)

New in `lib/db.mjs` (`CREATE TABLE IF NOT EXISTS`, which is their migration; one `ALTER` via the existing
`PRAGMA table_info(coin_tags)` loop):

```sql
-- P2
ALTER TABLE coin_tags ADD COLUMN refs_v INTEGER NOT NULL DEFAULT 0;
CREATE TABLE entities (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
CREATE UNIQUE INDEX entities_key ON entities(key);
CREATE INDEX entities_seen ON entities(last_seen_at);
CREATE TABLE entity_aliases (alias TEXT PRIMARY KEY, entity_id INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE coin_refs (mint TEXT NOT NULL, entity_id INTEGER NOT NULL, how TEXT NOT NULL,   -- 'ref' | 'parody'
  span TEXT, at INTEGER NOT NULL, PRIMARY KEY (mint, entity_id, how)) WITHOUT ROWID;
CREATE INDEX coin_refs_entity ON coin_refs(entity_id, at);
CREATE TABLE entity_days (day TEXT NOT NULL, entity_id INTEGER NOT NULL, coins INTEGER NOT NULL,
  PRIMARY KEY (day, entity_id)) WITHOUT ROWID;       -- entity_id 0 = all coins read with refs that day
-- P3
CREATE TABLE stories (id INTEGER PRIMARY KEY, key TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
  label_at INTEGER NOT NULL, head TEXT, post_id TEXT, lead TEXT, merged_into INTEGER,
  title TEXT, claim TEXT, header_hash TEXT, header_at INTEGER, header_by TEXT);
CREATE INDEX stories_key ON stories(key); CREATE INDEX stories_last ON stories(last_at);
CREATE TABLE story_members (story_id INTEGER NOT NULL, mint TEXT NOT NULL, how TEXT NOT NULL, ref TEXT,
  since INTEGER NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (mint)) WITHOUT ROWID;
CREATE INDEX story_members_story ON story_members(story_id);
CREATE TABLE story_ents (entity_id INTEGER NOT NULL, story_id INTEGER NOT NULL, seen INTEGER NOT NULL,
  PRIMARY KEY (entity_id, story_id)) WITHOUT ROWID;
CREATE TABLE story_link_diffs (at INTEGER NOT NULL, hash TEXT NOT NULL, cards_now INTEGER, cards_links INTEGER,
  merges INTEGER, splits INTEGER, moved INTEGER, largest_now REAL, largest_links REAL, no_why INTEGER, detail TEXT,
  PRIMARY KEY (at, hash)) WITHOUT ROWID;
```

Retention (the existing periodic trim pass): `coin_refs` and `entity_days` 14 days; `story_members` not seen 48 h;
`stories` not seen 7 days; `story_link_diffs` 14 days.

## P1. Sticky fix + `why` (owns `lib/stories.mjs`, `lib/story-memory.mjs`, `test/stories.test.mjs`, `test/story-sticky.test.mjs`)

Cause confirmed in code: step 2d (`stories.mjs` ~336-359) does `tg.L.idx.add(i)`, so the by-name coin is a full member
of the label; line ~471 `placed.set(live[i].mint, card.key)` records every coin of the component; from then on
`stk[i] != null` (a) keeps it in the card with no label and (b) makes 2d skip it (`if (lab[i].size || stk[i] != null) return`),
so `byName` is lost and the tagger's "none" never removes it.

Changes in `groupStories`:
1. New per-index `why[i]`: `{ how, key, ref }`, `how` one of `"post" | "family" | "narrative" | "subject" | "name" |
   "held"` (P3 adds `"entity" | "parody" | "child"`). Filled after the cuts and 2d from the surviving labels, first by
   `KIND_RANK`; `ref` is the human handle of the evidence (post handle, family ticker, narrative/subject title).
2. By-name coins are guests: 2d writes `guest.set(i, L.key)` instead of touching `L.idx` / `lab[i]`; step 3 joins a guest
   to its label's component (`uf.joinAll([i, ...L.idx])`) after all labels; `why = { how: "name", ... }`; the row keeps
   `byName: true`. Guests are never counted in `distinct()` for the guard, in `parts`, or as the coin `bestPost` reads.
3. `placed` becomes `mint -> { key, how, ref, nid, postId, parent }` and holds only coins with a firm `why` (not
   `"name"`, not released).
4. A hold needs evidence that still stands. `sticky.keyOf(mint)` is replaced by `sticky.holdOf(mint) -> { key, how, ref,
   nid, postId, parent }`. A remembered coin with no live label of its card's key is held (`how: "held"`, `ref` = the
   recorded reason) only while `evidenceHolds`: recorded `post` -> the coin still links that post and it may be shown;
   `family`/`child` -> `row.parent.mint` unchanged; `narrative`/`subject` -> the coin's current tag is that narrative
   (or one of the subject's `nids`). `answeredOf(row)` true with a different tag or none releases it. Released coins get
   `stk[i] = null` and are placed afresh (loose, another card, or by name if unread).
5. Final sweep before building cards: any index in a component with `why[i] == null` is moved to `loose` (counter
   `noWhy`; must be 0 in tests).
6. Every card coin row carries `why: { how, ref }`. The result adds `stats: { byName, released, noWhy }`.

`story-memory.mjs`: `coins` entries gain `how, ref, nid, postId, parent`; `view()` exposes `holdOf`; `record()` reads the
new `placed` shape; a coin absent from `placed` is not refreshed (it expires by `UNLISTED_S` as today). File head
comments updated in both files.

Tests (new cases): a by-name coin shows `byName` on every build and never appears in `placed`; tagger answers none ->
loose next build; a tag re-read to none releases a held coin; tag unchanged with the narrative below 2 coins keeps it;
a post that may no longer be shown (gone) releases; no card coin without `why`; all existing sticky tests pass (merge keeps the oldest key, guard).

## P2. Tagger refs + parody + alias table (owns `lib/narrtags.mjs`, new `lib/entities.mjs`, `lib/coin-lines.mjs`, `lib/db.mjs` P2 tables, `lib/config.mjs` flag, their tests)

`lib/entities.mjs` (pure functions + a small store class):
- `REFS_VERSION = 1`, `REF_KINDS = ["person","org","product","event","asset"]`, `REFS_MAX = 3`, `ENT_ACTIVE = 150`.
- `entityKey(name)`: NFKD fold, lower case, strip punctuation and a leading "the", collapse spaces, drop a trailing
  possessive; "" for under 2 letters.
- `checkRef(raw, d, { picture })` -> `{ ref, why }`: `name` cleaned (<= 60 chars, no `$ticker`, `@handle`, link; no word check since
  Dec 16); `kind` in `REF_KINDS`; `span` 2-60 chars and found verbatim (case-insensitive, whitespace collapsed) in
  `evidenceOf(d)` (name, desc, post; reused from `coin-lines.mjs`); with a picture sent the span may be absent only
  for a kind other than `person` (the latitude `checkCoinLine` gives). Reasons: `"missing" | "span" | "name" | "kind"` (no word check).
- `acronymOf(name)`: initials of the name's word tokens, digit runs kept whole ("Useless Shitty Dollar 1" -> "USD1",
  "Xtra Massive Ass Season" -> "XMAS"). `checkParody(raw, d)`: valid only when `acronymOf(d.name)` equals the coin's own
  symbol (case-insensitive, `$` stripped, 2-6 chars) and `raw.ticker` equals it; `raw.names` is 1-2 cleaned names (what
  the ticker is known as, and the organisation or person behind it when well known). Whether a name is a re-expansion
  is decided by code; the model only says what the ticker normally stands for.
- `EntityStore({ db })`: `resolve(name, kind, { offeredId, span })` -> entity id: an offered id is taken when the ref
  agrees with it (its name or span is the entity's key or an alias, shares a meaningful word with it, or is its
  initials; a wrong row of the list is ignored, counted `offerRefused`); else
  `entity_aliases[entityKey(name)]`; else insert entity + alias. The span's key becomes an alias of that entity only
  when free, >= 3 letters and not on the NEVER lists (`scripts/subject-replay.mjs`). `active(n)` for the prompt;
  `refsOf(mint)` (LRU 50k, like `NarrTags.cache`); `setRefs(mint, refs, nowS)` replaces the coin's rows and counts the
  coin once per UTC day in `entity_days`.
- `specific(id, nowS)` (memo 10 min). Umbrella when ANY of: its key is on the NEVER lists; it was carried by >= 3 coins
  on >= 4 of the last 7 UTC days; its share of coins read in the last 7 days is > 2%, judged only once >= 500 coins
  were read in the window (fewer reads say nothing). Cold start (fewer than 3 days in `entity_days`): the same 2% mark
  (one day's share cannot tell a story's own burst from an umbrella, so a stricter mark would make every real burst an
  umbrella); standing names (trump, elon, bitcoin, btc, ethereum, eth ...) are umbrellas from the first hour; health
  reports `df.days`. No model judgement. A span is checked as whole words (never inside a longer word).

`lib/narrtags.mjs`:
- `SYSTEM_TEXT_REFS`, built with the existing `insertOnce` pattern (it composes with `SYSTEM_TEXT_PICTURES`), used only
  when `cfg.refs` (STORY_LINKS != off), so the off prompt stays byte-identical. Inserted before `OUTPUT`:

  > NAMED THINGS (every coin, whatever its kind). refs: up to 3 specific named things this coin's own name, description,
  > site, x or post points at: a person, organisation, product, event or real asset. For each: name (its usual full
  > name), kind, id (from <things> when it is listed, else 0), span (the words of THIS coin's text that name it, copied
  > letter for letter). No kinds of thing (cat, ai), no slang, nothing guessed: an empty list is a good answer.
  > parody_of: only when the coin's name spells out its own ticker as a joke and that ticker is a known one: ticker,
  > and names = what that ticker is known as, plus the organisation or person behind it when well known (USD1 -> "USD1
  > stablecoin", "World Liberty Financial"; BTC -> "Bitcoin"). Knowing a ticker is allowed here and only here; it never
  > changes kind or line. Otherwise ticker "" and names [].

  The existing rules stay word for word ("Do not guess from a ticker" still governs `kind`).
- A `<things>` block in the user turn after `<narratives>`: `ENT_ACTIVE` most recently seen entities (id, kind, name),
  snapshotted and cached like the narratives (`SNAP_MS`).
- `REPLY_SCHEMA_REFS` = the schema + required `refs` (items `{ id, name, kind, span }`, at most 3) and `parody_of`
  `{ ticker, names }`. `OUT_PER_COIN` 112 -> 184 with refs on; `estimateInputTokens` covers the things block.
- `TagEngine`, after the line check: `checkRef` / `checkParody` per coin, `EntityStore.resolve`, then
  `store.tagRefsSet({ mint, refs, refsV })` with `tagSet` / `tagLineSet`. A failed ref is dropped, never the tag.
  Stats: `refsKept, refsDropped, lastRefDrop, parodies, entitiesNew`.
- Re-read: the `NarrTags.reline()` condition becomes `lineV < COIN_LINE_VERSION || (refsOn && refsV < REFS_VERSION)`;
  queue, order (most 5-min buyers first), `RELINE_MAX` and the daily cap are unchanged; a re-read stores the line only
  when its `lineV` was old. `COIN_LINE_VERSION` is NOT bumped. `MemoryTagStore` gets the same methods.
- `NarrTags.refsOf(mint)` -> `[{ id, name, kind, how }]`; `snapshot().refs = { version, stored, rereadWaiting, ... }`.

`lib/coin-lines.mjs`: `coinServerLine(f)` gains `f.parody` (`{ ticker }`): with no quotable text and no model line,
`happened = "Ticker <TICKER> re-expanded as a joke name"`, `source: "name"` (so it never heads a multi-coin card).
`NO_STORY` only when there is no parody either.

`lib/config.mjs`: `STORY_LINKS` (`oneOf`, default off); needs `NARRATIVES=on` (else an error line and mode off).

Tests: `test/entities.test.mjs` (key folding; span check; acronym cases WLFI, USD1, BTC, XMAS and the non-acronym
"$TRUMP I Am Not Corrupt"; alias reuse; alias poisoning refused; umbrella rules over fixed day rows; cold start);
`narrtags.test.mjs` (off = identical request bytes; refs stored; bad span dropped while the tag is kept; re-read for
refs under the cap; cap reached -> nothing sent); `coin-lines.test.mjs` (parody line); `db.test.mjs` (old schema migrates).

## P3. Linker, story ids, headers, integration, web (owns new `lib/story-links.mjs`, `lib/story-ids.mjs`, `lib/story-headers.mjs`; `lib/stories.mjs`, `lib/story-memory.mjs` (`load`), `lib/coinrows.mjs`, `lib/db.mjs` P3 tables, `lib/api.mjs` health, `index.mjs`, web)

**Linker** (`story-links.mjs`, pure): `linkLabels({ live, refsOf, specific, startedOf })` -> labels for `groupStories`:
- `entity`, key `e:<id>`: every specific entity carried (by `ref` or `parody`) by 2+ distinct coins on the page (copies
  folded). An umbrella entity makes no label (counter `umbrella`), so a BTC or XMAS parody joins nothing and keeps
  its factual line.
- `child`, key `c:<parent mint>`: a row whose `parent.mint` is on the page in a story and whose `createdAt` (else
  `firstSeenAt`) is >= `startedOf(parent mint)` (the persisted story's `first_at`; null: no label).
- Both go through the existing lone-bridge guard like narrative labels, so one shared name or one child never glues
  two stories of 2+ coins each; two independent links do. A child label is anchored at its parent: the parent is never
  cut from it and children of no other label never count as a story against it (any number of children join the
  parent's card); only a child sitting in another story of 2+ coins is cut from the label (it stays there). Co-activity: page rows are active now; across time the
  36 h window is applied by the story ids (below).

`groupStories` gets `links = null` (`{ refsOf, specific, startedOf }`). `KIND_RANK = { subject: 0, narrative: 1, entity: 2,
post: 3, family: 4, child: 5 }`. An entity-led card follows the subject precedent: `kind: "narrative"`, `key: "e:<id>"`,
`narrative: { id: the leading coin's narrative id or 0, title: entity name, theme, newCoins1h: 0 }`, `entity: { id, name,
kind }`. `parseStoryKey` keeps rejecting `e:` / `c:` (attention files coins under their narrative, post or family as
today; `cardAttention` sums `keys`). `why.how` gains `"entity"`, `"parody"`, `"child"`; `partTitle` covers the new
kinds. By-name (2d) is skipped for a coin with stored refs (it has been read). `lib/subjects.mjs` is untouched: the
table stays as manual overrides.

**Story ids** (`story-ids.mjs`, class `StoryIds({ db, now })`):
- `assign(cards, nowS)` matches the whole build's cards to stories at once: (1) a live story with more than half of
  its live members (`story_members`, seen <= 48 h) in one card resolves to that card; two or more resolving to one
  card: the older `first_at` survives, the others get `merged_into` (one stray coin never merges its story); (2) else
  the remaining (card, story) pairs by the plurality of the card's member mints, each card and story taken once (the
  larger part keeps the id); (3) else a story sharing a specific entity (`story_ents`) with `last_at` within 36 h that
  no card of the build holds coins of (a continuing story on the page keeps its id); (4) else a new row. A split is
  counted when a card starts a new story while holding coins of a story another card took; it happens only because
  the grouping made two cards (evidence gone, P1 rule 4). Sets `card.sid = "s:<id>"`. `peekAll(cards)`: the same
  matching read only, for the 1h / 24h builds (no new ids, no two cards with one id).
- Persistence: dirty rows flushed in one transaction at most every 60 s, from the default 5m build only. On start
  `StoryMemory.load(rows)` fills each timeframe's memory from `stories` + `story_members`, so a restart keeps cards,
  heads, shown posts and first-placed times.
- `startedOf(mint)` for the linker.

**Headers** (`story-headers.mjs`, class `StoryHeaders`, modelled on `PostLines`: same client factory, model, key file and
the shared `spendGet` / `spendAdd` day reserve, so `NARRATIVE_DAILY_USD` covers it):
- Offered: listed cards of 2+ coins with `STORY_LINKS=on`.
- Input (a data block under the tagger's "written by strangers" rule): up to 8 members by buyers (name, ticker, stored
  line, refs, narrative title); up to 2 worded posts (text only, 280 chars); the card's specific entity names.
- Output schema `{ name, claim }`: `name` 1-4 words naming the story; `claim` <= 90 chars / 18 words, what is claimed,
  with attribution when it is an accusation ("..., per the linked posts").
- `checkHeader`: `post-lines.mjs checkLine` over the joined member evidence (grounding of every name and number, hype,
  price; no word is withheld for being crude or offensive), `linePromises`, `lineVisual`; plus `name` must not equal a member post's handle.
- Cache: `hash = sha1(sorted specific entity ids | sorted narrative ids | top-8 mints)` in `stories.header_hash`.
  Rewritten only on material change (entity set changed, or members changed by >= 3 and >= 50%), never within 30 min of
  `header_at`, at most 20 requests an hour.
- `fallbackTitle(card)` (no model): the subject title, else the narrative title most coins carry, else the leading
  specific entity's name, else `sharedWord`; never a handle. Claim "" then.

**`coinrows.mjs`**: `attach({ links: { mode, ents, ids, headers } })`. In `#storyGen`:
- `on`: pass `links` to `groupStories`; `ids.assign`; in `#cardLine` a checked header wins for cards of 2+ coins:
  `card.line = { subject: title, happened: claim, kind: "event", by: "model", chips: ["ai", "story"] }`,
  `card.story = { id, title, claim, by: "model" | "server" }`. Without one, the existing line stays, but a `subject`
  that is a post handle is replaced by `fallbackTitle`.
- `shadow`: the page uses `links: null`. On the 5m build, at most once a minute, a second `groupStories` with links
  (its own `StoryMemory`), `diffGroupings(a, b)`, one `story_link_diffs` row when the diff hash changed. No headers asked.
- `#rowStoryLine` passes `parody` to `coinServerLine` (shadow and on).

**API shape** (additive): row `why?: { how, ref }`; card `sid?: string`, `story?: { id, title, claim, by }`,
`entity?: { id, name, kind }`; `parts[].kind` may be `"entity" | "child"`; `LineChip` gains `"story"`.

**Health**: `storyLinks: { mode, entities, aliases, refs: { stored, rereadWaiting, kept, dropped, parodies },
df: { days, specific, umbrella }, labels: { entity, child, cut }, members: { byName, released, noWhy },
shadow: { builds, differing, merges, splits, moved, lastAt }, headers: { written, kept, dropped, lastDrop, waiting },
ids: { stories, merges, splits, flushed, lastFlushMs } }`.

**Web** (minimal): `lib/api.ts`: the types above. `lib/discover.ts`: `whyText(why)` -> one plain sentence ("Links the
same post as this story", "Tagged with the same narrative: <ref>", "Names <ref>", "Ticker re-expanded from <ref>",
"Priced in <ref>, launched during this story", "Placed by name, not read yet", "Placed earlier: <ref>"); `cardKey`
prefers `sid`; `lineChips` maps `"story"` to the hover text "Written by a model from these coins' texts".
`Discover.tsx`: the coin row's existing element gets `title={whyText(r.why)}`; no new visible element.
`DiscoverLine.tsx`: no layout change (the header already renders "Subject: happened"). Tests:
`web/test/discover-why.test.mts`, additions to `discover-header.test.mts`; `npx tsc -b`.

Server tests: `story-links.test.mjs` (WLFI fixture: the WLFI + tremp post card, both USD1 parodies and the WLFI child
end in one card; BTC and XMAS parodies stay out and carry the factual line; a single shared entity between two 2-coin
stories is cut; an umbrella makes no label), `story-ids.test.mjs` (id survives a restart, merge keeps the oldest, split
only after a release, flush batching), `story-headers.test.mjs` (fake client: ungrounded name refused, handle as name
refused, hash cache, cap reached -> fallback, shared spend), `stories.test.mjs`, `coinrows.test.mjs` (off = body
unchanged; shadow = page unchanged + a diff row), `config.test.mjs`, `db.test.mjs`.

## P4. Eval and replay tooling (owns `scripts/story-snapshot.mjs`, `scripts/story-replay.mjs`, `test/fixtures/story-links/*`, `test/story-replay.test.mjs`, one route in `lib/api.mjs`)

- `GET /api/stories/snapshot?tf=5m` (loopback only, 404 otherwise): the exact inputs of `groupStories` plus texts:
  `{ at, tf, rows, ids (mint -> post id), posts (id -> { handle, text }), wakes, tags, answered, texts (mint ->
  NarrTags.describe() without the picture), refs (mint -> stored refs), specific (entity id -> bool), started }`.
  Nothing beyond what `/api/stories` and the coin pages already show.
- `scripts/story-snapshot.mjs [--url http://localhost:8793] [--tf 5m] [--every 300 --count 12] --out <dir>`: writes
  `snap-<unix>.json`. Reads only the API.
- `scripts/story-replay.mjs --snaps <dir> --pairs <file> [--mode now|links] [--refs <file>] [--json]`: runs
  `groupStories` per snapshot (links mode uses the snapshot's refs, or a `--refs` sidecar of hand-entered refs for
  snapshots taken before P2; never a model call). Reports per mode: pairwise precision over the labelled pairs
  (cannot-link violations), must-link recall, members without `why`, cards joined only by an umbrella entity, largest
  card share; and, over 2+ snapshots in time order with one `StoryMemory` carried through, churn = coins that changed
  card + cards that changed key/sid per build. Exit 1 when a pass mark fails: precision >= 0.95, recall >= 0.7,
  no-why = 0, umbrella-only cards = 0, largest share (links) <= largest share (now).
- `test/fixtures/story-links/pairs.draft.json`: `{ must: [[a, b, note]], cannot: [[a, b, note]], soft: [...] }` keyed by
  mint, name and ticker in the note. Draft from Nov 28. must: $WLFI "We Literally Fuck Investors" with $tremp, with
  both $USD1 parodies, with its child $TRUMP. cannot: "Big Titty Christmas" with any Ni Hao Cat coin; "Grab That Ass"
  with the gta 6 coins; "The White Witch" with the duval coins; the USD1s with "useful coin vs useless coin"; $BTC "Big
  Titty Coin" with any Bitcoin-story coin; $XMAS with any Christmas coin. soft (reported, not scored): the other Seth
  Meyers $TRUMP coins with $WLFI. The P4 builder fills the mints from a snapshot; the owner confirms the file before it
  gates anything.
- `test/story-replay.test.mjs`: a 3-snapshot synthetic fixture exercising every score and the exit code.

## Rollout

1. P1 ships alone (bug fix, live after the owner's next restart).
2. P2 + P3 with `STORY_LINKS=shadow`: refs are collected through the re-read queue inside the same daily cap (the cap
   will be the limiter for a day or two), diffs are logged, the page is unchanged.
3. After >= 3 days of `entity_days` and a passing replay on fresh snapshots, the owner sets `on`.

Each step needs a server restart and a web build by the owner; no piece does either, and none commits.

## Open points for the owner

- The umbrella thresholds (4 of 7 days, 2% share) are first guesses; the replay's umbrella-only count and the shadow
  diffs tune them.
- The Seth Meyers $TRUMP card joins the WLFI story only through two independent links (the child plus a shared specific
  entity); with one it stays its own card by the lone-bridge guard. Listed as soft in the pairs file.
- Header calls: about one small request per changed multi-coin story, at most 20 an hour, inside the existing day cap.
- The snapshot route adds coin texts to a loopback-only endpoint; say if it should sit behind an env switch instead.
