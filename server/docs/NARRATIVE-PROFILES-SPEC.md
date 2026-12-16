# Narrative profiles: who posted, what kind of story, what its coins did

Status: spec (Nov 29). Four pieces, built in order. Everything is off or inert until its switch is on; with the
switches off the server behaves byte for byte as today.

Ground rule for every word shown or stored: measured facts only (counts, medians, times). Nothing here labels a coin,
narrative, poster or deployer good, bad, safe, risky or likely to do anything. "KOL" and "trader" are NOT roles: we only
see posts that coins link to, so we cannot tell them. They may appear only as a curated label a person typed.

## 1. Poster roles (`lib/posters.mjs`, new)

### Data

```sql
-- one row per coin that links a readable post (x_posts.state 'ok', handle known)
CREATE TABLE IF NOT EXISTS poster_coins (
  mint TEXT PRIMARY KEY, handle TEXT NOT NULL, post_id TEXT NOT NULL, creator TEXT, at INTEGER NOT NULL, own INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS poster_coins_handle ON poster_coins(handle, at);
-- one row per handle (lower case), rebuilt from poster_coins for touched handles only
CREATE TABLE IF NOT EXISTS poster_stats (
  handle TEXT PRIMARY KEY, shown TEXT NOT NULL, coins INTEGER NOT NULL, posts INTEGER NOT NULL, deployers INTEGER NOT NULL,
  top_deployer_coins INTEGER NOT NULL, own_coins INTEGER NOT NULL, role TEXT NOT NULL,
  narratives INTEGER NOT NULL DEFAULT 0, peak24_median REAL, peak24_n INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) WITHOUT ROWID;
```

- `handle`: `x_posts.handle` lower-cased (`shown` keeps X's casing). `creator`: `model.creatorKey(c) ?? c.creator`.
- `own` = 1 when the coin's metadata `twitter` is an X account (`xAccountOf`) with the same handle as its post's author.
- Retention: `poster_coins` 90 days by `at` (hourly trim, 5,000 rows a pass); a `poster_stats` row goes when its last
  coin does. No post is withheld for its words; an old row the removed word check blanked (`x_posts.flagged` = 1) reads as not stored and is re-read through the normal line and budgets before it is recorded.

### Roles (pure function `roleOf(stats)`; thresholds exported)

| role | rule | words on the page |
|---|---|---|
| `source` | `deployers >= 5` and `top_deployer_coins / coins <= 0.5` | "N coins from their posts" |
| `self` | `coins >= 2`, every coin's launching wallet known, `deployers <= 2` | "posted by its deployer" (one wallet) / "linked by 2 deployers only" |
| `coin_account` | `own_coins == coins` (every linking coin names this handle as its own account), every coin's launching wallet known, `deployers <= 2` | "the coin's own X account" |
| `unknown` | everything else (too few coins to tell, incl. 1 coin) | nothing shown |

`source` is tested first, then `coin_account`, then `self`. Many unrelated wallets naming a public person's account in
`twitter` and linking their post is that person being linked (a source), never "the coin's own X account"; a coin whose
launching wallet is not known (`creator` NULL, skipped by `COUNT(DISTINCT creator)`) could be anyone's, so neither
`coin_account` nor `self` is given unless every coin's wallet is known. Rows written under older rules are recounted once
(kv `posters_rules`, 500 handles a pass).

### Curated list: `server/data/known-posters.json`

`{ "version": 1, "posters": [{ "handle": "elonmusk", "label": "Elon Musk", "type": "person" }, …] }`; `type` is one of
`person | news | company | project | official` (shown nowhere yet; kept for the later relations view). Public handles
and display names only. Loaded at start, re-read when the file's mtime changes (checked every 5 minutes); validated
(`HANDLE_RE`, label 1-40 chars through `cleanText`; no word check since Dec 16); a bad file logs one warning and counts as empty. A
label is shown beside the measured role, never instead of the count. Seed: ~20 entries (elonmusk, major news outlets,
exchange and launchpad accounts).

### Computation

`Posters` class: `note(mint)`, `tick()`, `of(handle) → { role, label, coins, deployers, posts, narratives, peak24Median, peak24N } | null`
(memory map loaded from `poster_stats`), `snapshot()` for /api/health.

- `note(mint)` is called where a coin's post becomes known: the `#storyPost` path in `lib/coinrows.mjs` (post state
  `ok`) and once at start for coins of the current page. It only queues the mint (a Set, max 5,000).
- `tick()` every 30 s: up to 200 queued mints → `INSERT OR IGNORE poster_coins`; then per touched handle one grouped
  query (`COUNT(*)`, `COUNT(DISTINCT post_id)`, `COUNT(DISTINCT creator)`, the largest creator's count, `SUM(own)`) on
  `poster_coins_handle`, and the row is rewritten. One transaction; expected < 5 ms; no network, no model.
- One-time catch-up (kv `posters_catchup`): 500 coins a tick from the index, oldest first, through the same path, using
  stored `x_posts` rows only (`peek`, never a fetch).

Switch: `POSTER_STATS=on|off` (default on: local data only, no spend).

## 2. Narrative kind (tagger)

### Schema

Two fields per coin entry in `REPLY_SCHEMA` (so the refs and batch variants inherit them); the name `kind` is taken
(`existing|new|none`), so:

```js
nk: { type: "string", enum: ["person", "meme_character", "news_event", "product_company", "crypto_internal", "animal", "other"] },
about: { type: "string" },
```

Both required (structured output wants every field): `nk: "other"`, `about: ""` when the entry's kind is not "new" and
the listed narrative already shows a kind. Exported `NARR_KINDS`.

### Prompt (added by `insertOnce`, as the refs edits are; only with `NARRATIVE_KIND=on`)

About 110 words in the system text (cached): what each value means in one line each; "nk says what the STORY is about,
not the coin; about is the person, character, event, product or animal by its short common name, copied from the coin's
own text; "" when the text names none. Give nk and about with kind "new", and with kind "existing" when the listed
narrative ends in `[kind ?]`; otherwise "other" and ""." The narrative list line gains ` [person: Elon Musk]` when
stored, ` [kind ?]` when not (so old narratives fill in on their next coin).

Token impact: system +~150 tokens once (cache write, then read at 0.1x); list lines +~4 tokens each (150 lines → ~600
input tokens a request, cached with the list); output +10 to 14 tokens a coin (`"nk":"person","about":"Elon Musk",`).
`OUT_PER_COIN*` constants each +16. At today's volume roughly +8% output tokens; the second (quorum) read carries the
same schema and pays the same.

### Validation (`checkAbout(raw, d, { picture, refs })` in `lib/entities.mjs`)

- `nk` not in `NARR_KINDS` → `"other"`.
- `about`: `cleanName` (≤ 40 chars, no $ticker, @handle or link) → dropped (no word check since Dec 16). Kept when `spanIn(about, d)`
  (whole words in the coin's name, description or post, as `checkRef` spans), or when it equals (by `entityKey`) the name
  of a ref of this coin that passed `checkRef` (STORY_LINKS named things: then the entity's stored name is used). A
  name read from the picture alone is never kept on the strength of `nk` (the model can name a person under any kind);
  it stands only as a ref that passed `checkRef`, which never takes a person from a picture. Otherwise `about = null`; `nk` stays. Counted in stats
  (`aboutKept`, `aboutDropped`, `lastAboutDrop`).

### Storage

`ALTER TABLE narratives ADD COLUMN kind TEXT`, `about TEXT`, `kind_at INTEGER` (migrate as `retitled` is).
`narrAdd({ …, kind, about })`; `narrKindSet(id, kind, about)` writes only `WHERE kind IS NULL` (set once; a later read
never flips it). `MemoryTagStore` gets the same. `narrGet`/`narrRecent` return `kind`, `about`.

- Plain first read / careful read that makes a narrative: stored at `narrAdd`.
- "existing" answer for a narrative without a kind: `narrKindSet`.
- Quorum: the first read's pending outcome (`pend`) carries `nk`/`about` (already checked); `sameOutcome` is untouched
  (the tag only). `#agree` passes them to `narrAdd` / `narrKindSet`; the careful read of an unsure coin does the same.
- Careful re-read of a filed coin (`prevId`): only `narrKindSet` when missing.

Switch: `NARRATIVE_KIND=on|off` (default off; the owner turns it on, it changes the cached prompt once).

## 3. Records (`lib/profiles.mjs`, new)

### Tables

```sql
-- outcomes per coin, filled at fixed checks after its launch
CREATE TABLE IF NOT EXISTS coin_outcomes (
  mint TEXT PRIMARY KEY, launch_at INTEGER NOT NULL, supply REAL,
  peak1_usd REAL, buyers1 INTEGER, live1 INTEGER, peak6_usd REAL, buyers6 INTEGER, live6 INTEGER,
  peak24_usd REAL, buyers24 INTEGER, live24 INTEGER, done INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS coin_outcomes_due ON coin_outcomes(launch_at) WHERE done < 3;
-- membership as seen, per narrative ('n:<id>') or persisted story ('s:<id>')
CREATE TABLE IF NOT EXISTS profile_coins (
  pkey TEXT NOT NULL, mint TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, creator TEXT, handle TEXT,
  PRIMARY KEY (pkey, mint)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS profiles (
  pkey TEXT PRIMARY KEY, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
  bursts INTEGER NOT NULL DEFAULT 0, burst_max_deployers INTEGER NOT NULL DEFAULT 0, last_burst_since INTEGER,
  coins INTEGER NOT NULL DEFAULT 0, deployers INTEGER NOT NULL DEFAULT 0, summary TEXT, built_at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
```

Retention: `profile_coins`/`profiles` 30 days after `last_at`; `coin_outcomes` 90 days; hourly, bounded deletes.

### Recording

- `observe(cards, nowS)`: called after each page build where `StoryIds` is fed (`lib/coinrows.mjs`); queues, per card,
  its story id (`s:`), its narrative id (`n:`, when > 0), member mints (copies included) and, for a burst card,
  `{ since, deployers }`. A burst counts once per distinct `since`; `burst_max_deployers` keeps the largest seen.
  Memory only; nothing is written on the page path.
- `tick()` every 60 s: flushes the queue in one transaction (upserts; a new mint also gets a `coin_outcomes` row).
  `launch_at` = `c.createdAt`, else the waves ring's launch time, else the coin's first stored trade (not the launch:
  trades are trimmed, so the row is `partial` from the start and stays out of every median); `supply` from the
  index (the same units as `mcapUsd` in coinrows).
- Outcome checks, in the same tick, at most 50 coins: rows with `done < 3` whose next mark (launch + 1 h / 6 h / 24 h)
  has passed. One indexed query on `trades_mint_time` over `[launch_at, mark]`: `MAX(price_usd)` among trades with
  `value_usd >= 1` × supply = peak mcap; `COUNT(DISTINCT user)` of buys = buyers; `live` = 1 when a trade exists in the
  hour before the mark. Trade retention keeps a coin's last 24 h and newest 2,000 rows, so a check that runs more than
  10 minutes late, or finds no trade near `launch_at` for a coin that has later ones, sets `partial = 1`; a mark missed
  by more than 2 h stays NULL. Never back-filled with guesses.
- Summaries: at most 20 profiles a tick whose data changed, `summary` JSON: per mark `{ n, peakMedianUsd, buyersMedian,
  live }` over the non-partial coins with that mark filled, plus `posters: [{ handle, coins }]` (top 5).
- Poster history: when a coin's 24 h mark fills, its handle (from `poster_coins`) is marked dirty; the tick recomputes
  that handle's `peak24_median` / `peak24_n` (median over its non-partial coins) and `narratives` (distinct `n:` keys in
  `profile_coins` whose earliest coin by `first_at` links that handle's post).

Cost: all sqlite, indexed, bounded per tick (≤ 50 outcome queries, ≤ 20 summaries); target < 20 ms a tick, measured in
`snapshot()` (`lastTickMs`, `maxTickMs`). Attention is not copied: the profile endpoint reads the existing story series.

Switch: `PROFILES=on|off` (default on; local data only).

## 4. API and Discover

### `/api/stories`

- `card.origin.source` (kind "post" or "account") gains, when `Posters.of(handle)` knows it:
  `role` (`source|self|coin_account|unknown`), `label` (curated, or null), `coinsFromPosts`, `deployersFromPosts`.
  Same for a loose row's `head.origin`. Absent with `POSTER_STATS=off`.
- `card.narrative` and a row's `narrative` gain `kind` and `about` (null when unknown).

### `GET /api/narrative/:id/profile`

`:id` is `n<int>` or `s<int>` (no clash with `/api/narrative/:mint`). 404 when unknown. Cached 30 s. Shape:

```json
{ "key": "n:812", "title": "…", "kind": "person", "about": "Elon Musk", "firstAt": 0, "lastAt": 0,
  "coinsN": 41, "deployers": 29, "bursts": { "seen": 3, "maxDeployers": 12 },
  "posters": [{ "handle": "elonmusk", "label": "Elon Musk", "role": "source", "coins": 17, "coinsFromPosts": 207 }],
  "outcomes": { "h1": { "n": 38, "peakMedianUsd": 5400, "buyersMedian": 22, "live": 30 }, "h6": {…}, "h24": {…} },
  "coins": [{ "mint": "…", "symbol": "…", "launchAt": 0, "peak24Usd": null, "buyers24": null, "live24": null }],
  "attention": [{ "t": 0, "buyers": 0 }] }
```

`coins` capped at 100 (most recent first); `attention` from `seriesOf` (24 h). Listed in `lib/openapi.mjs`.

### Web (calm: one more phrase, one chip, no new page)

- `web/src/lib/api.ts`: types for the new fields (all optional).
- `web/src/lib/discover.ts` `originParts`: two new part keys after `source`/`when`:
  - `label`: the curated label ("Elon Musk"), when present;
  - `role`: `source` → "207 coins from their posts"; `self` → "posted by its deployer" (1 deployer) or "linked by 2
    deployers only"; `coin_account` → "the coin's own X account"; `unknown` → no part.
  Result: "From @elonmusk's post · 2 h ago · Elon Musk · 207 coins from their posts · Deployed by …". Each with a
  plain hover title stating what was counted. Dropped with the source when the facts are another coin's (`other`).
- Kind chip: `kindChip(kind, about)` → `{ text: "Person" | "Meme" | "News" | "Product" | "Crypto" | "Animal", title:
  "About: Elon Musk" }`; none for `other`/null. Rendered with the existing header chip style (`DiscoverLine.tsx`), one
  chip, before the other chips. No colour meaning.
- The profile endpoint is not drawn yet (relations view later).

## Tests

- `test/posters.test.mjs`: role rules at each threshold; own-account detection; no word check (a crude label is kept; an old blanked row reads as not stored); known-posters
  file validation and reload; incremental tick equals a full recount; retention.
- `test/narrtags-kind.test.mjs`: off = requests byte-identical to today (snapshot of `buildRequest`); schema carries
  `nk`/`about` in all four variants; `checkAbout` (span, ref name, picture rule, length); set-once storage;
  quorum: pending carries kind, agreement stores it, differing `nk` alone is still agreement; fake clients only.
- `test/profiles.test.mjs`: observe → tick writes; burst counted once per `since`; outcome marks from fixture trades
  (peak, buyers, live, partial, missed mark stays null); medians; poster history; retention; tick bounds.
- `test/api-profile.test.mjs` (or in the stories API test): new origin and narrative fields; profile shape; 404.
- Web: `discover` unit tests for the new origin parts (each role, label, `other` coin) and `kindChip`; `npx tsc -b`.
- Related existing suites to rerun: `narrtags*.test.mjs`, `entities`, `coinrows`/stories API, `db`, `config`.

## Build pieces (sequential; each leaves the tree green)

1. **Poster roles.** Owns: `lib/posters.mjs`, `data/known-posters.json`, `test/posters.test.mjs`. Touches: `lib/db.mjs`
   (two tables, queries), `lib/config.mjs` (`POSTER_STATS`), `lib/coinrows.mjs` (`note` call + origin fields),
   server wiring, health, README.
2. **Narrative kind.** Owns: `test/narrtags-kind.test.mjs`. Touches: `lib/narrtags.mjs` (schema, prompt insert, list
   line, apply paths, `#agree`, stores, OUT constants), `lib/entities.mjs` (`checkAbout`), `lib/db.mjs` (columns,
   `narrAdd`, `narrKindSet`), `lib/config.mjs` (`NARRATIVE_KIND`), `lib/stories.mjs`/`coinrows.mjs` (pass `kind`,
   `about` on `narrative`), `scripts/quorum-probe.mjs` only if its schema import breaks.
3. **Records.** Owns: `lib/profiles.mjs`, `test/profiles.test.mjs`. Touches: `lib/db.mjs` (three tables), `lib/config.mjs`
   (`PROFILES`), `lib/coinrows.mjs` (`observe` call), `lib/posters.mjs` (history columns), `lib/api.mjs` +
   `lib/openapi.mjs` (profile endpoint), health.
4. **Discover.** Owns: web only: `web/src/lib/api.ts`, `web/src/lib/discover.ts` (+ tests), `web/src/components/DiscoverLine.tsx`,
   `web/src/pages/Discover.tsx` if the chip needs a slot.

Not in scope now: the relations view (tokens and narratives as linked entities), comparing outcomes across narratives,
any ranking by outcome.
