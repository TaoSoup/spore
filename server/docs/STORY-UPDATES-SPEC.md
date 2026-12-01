# Story updates (stage 3 of story continuations)

Follows docs/STORY-CONTINUE-SPEC.md (stages 1 and 2, live). The owner chose ONE story per subject (Nov 30 2026): a
subject's later developments and its other events join its story; standing figures (Trump, Elon, Bitcoin...) keep one
story per affair. Stage 3 makes a long-running story readable: the card says what happened most recently, when, how
many coins it brought, and what was known before; and the owner can merge stories that were split before stage 2.

Design: Fable's steps 5-7 (Nov 30), adapted to the one-story choice.

## Setting

- `NARRATIVE_UPDATES=off|on`, default off. Needs NARRATIVES=on (config error otherwise).
- Off: every model request, every stored row (no story_updates writes), every API answer and every health field is
  byte for byte what it is today (existing "off = identical" tests keep passing; add new ones).
- The merge script (below) does not depend on the setting.

## 1. Recording updates (code, never the model)

- Table `story_updates (id INTEGER PRIMARY KEY, story_key TEXT NOT NULL, at INTEGER NOT NULL, subject TEXT,
  happened TEXT, post_id TEXT, lead_mint TEXT, coins INTEGER NOT NULL, by TEXT NOT NULL, basis TEXT)`, index
  (story_key, at). Keyed by the card key (`n:<id>`) so post/family stories can use it later; only `n:` keys are written
  now. Db: `updateOpen(row) -> id`, `updateAdd(id, {coins, post_id?, lead_mint?})`, `updateText(id, {subject,
  happened, by})`, `updatesOf(key, limit)` (newest first), `updateLatest(key)`. MemoryTagStore gets the same.
- One helper in lib/narrtags.mjs, `#noteFiling(narrId, mint, prevSeenS, nowS)`, called from EVERY path that files a coin
  under a narrative (TagEngine.tag filing, NarrTags #agree, careful reads, and any other narrTouch-before-file path;
  find them all). It must read the narrative's last filing time BEFORE narrTouch moves it.
  - A narrative's first-ever filing opens its origin update (coins 1).
  - A filing when the previous filing is older than `UPDATE_GAP_S` (6 h, same as CONTINUE_OLD_S) starts a WAVE in
    memory; the wave writes its update row when it reaches 2 distinct coins (copyKey folded, so the same name/ticker
    twice counts once). Later coins of the same wave only raise `coins` (and set lead_mint to the coin with the most
    buyers if that is cheap, else keep the first).
  - A filing inside an open wave or inside the gap raises the latest update's `coins`.
  - Waves are kept in memory; on restart a narrative whose latest update is younger than UPDATE_GAP_S continues it.
- Text: `subject` / `happened` come from the stored post line (post_lines) of the wave's coins' linked post when one
  exists (the earliest linked post shown), else stay null and are filled later: when the card is built and the latest
  update has no text, take its lead coin's post line (no model call). When a header is rewritten for a story because of
  a new update (section 2), the checked claim is written onto that update (by = "header").
- `post_id`: the earliest linked post (x_posts) among the wave's coins.
- Backfill: on start (setting on) and in the merge script, `rebuildUpdates(narrId)` derives the update rows of a
  narrative that has none from coin_tags.tagged_at with the same rule (origin + one row per wave after a 6 h gap, waves
  with fewer than 2 distinct coins are folded into the previous update). Start-up backfill runs in small batches off the
  event loop's hot path (same pattern as other start passes; never a multi-second block) and only for narratives shown
  on the page or filed in the last 7 days.

## 2. What the card and header show

- lib/coinrows.mjs: a narrative card gets `card.updates = { n, since, latest: { at, subject, happened, post, coins },
  earlier: [up to 4, newest first] }` from updatesOf(card.key), ONLY when n >= 2 (a story with one update shows nothing
  new). `since` = the origin update's time. `post` uses the same post shape the card already sends.
- The card's shown post: when the card has updates, the latest update's post is preferred over the runner's post (the
  bestPost `keep` preference in lib/stories.mjs, or an equivalent minimal change; no other change to stories.mjs).
- lib/story-headers.mjs, only with the setting on:
  - headerInput adds `earlier` (the previous update's happened, as data) and marks which coins/posts belong to the
    latest update. SYSTEM_TEXT gains (insertOnce, setting on only): the claim states the latest development the newest
    coins and posts show; `earlier` is what was already known and is never repeated as new.
  - A new update row (newer than the header's write) counts as a material change, so the header is rewritten once per
    wave, still under MIN_GAP_S and PER_HOUR and the shared daily cap.
  - The header name stays the story's stable name (about, else the title); the claim follows the latest update.
- "Also about": with the setting on, when two narrative cards shown on the page share the same `about` (case-folded),
  each card gets `alsoAbout: [{ key, title }]` (max 2). This is for standing figures' separate affairs.
- API: /api/stories (and wherever cards are served) carry `updates` and `alsoAbout`; absent when off.
- Web (spore/web: Discover.tsx, DiscoverLine.tsx, lib/api.ts types, discover.css): under the header one quiet line of
  facts, no badge, no colour, no "NEW": `Update 2 h ago · 9 new coins · story since Nov 27`. Clicking it toggles the
  story's updates, oldest first, one line each: time, what happened, the source post's @handle linked, coin count.
  "Also about Trump: <other title>" is a quiet line that scrolls to that card. No reordering of coins; sort stays
  mcap/volume. If the attention chart component makes it simple, mark update times as small ticks; otherwise skip.
  Wording: facts only (times, counts, who posted); never "back", "reviving", "heating up", "hot".

## 3. Narrative merge (owner-run)

- `narratives.merged_into INTEGER` (nullable). `Db.narrMerge(from, into)` in ONE transaction:
  - coin_tags.narrative_id from -> into;
  - the `from` row stays as an alias: narrByKey on its key returns the survivor (a model writing the old title lands in
    the survivor); narrRecent, the recall index (lib/narr-recall.mjs) and NARR_ACTIVE snapshots skip merged rows;
  - kind/about copied to the survivor when it has none;
  - every table that keys by `n:<from>` re-keyed to `n:<into>`: story_buckets (sum counts on a (key, t) clash, keep the
    leader of the larger buyers), story_coins, story_starts (keep the earlier start), calib, story_gate, profiles /
    profile_coins card keys if they hold n: keys, story_updates. Find every such table (grep the schema for story_key,
    card_key, narrative ids); the script's dry run prints each table and row count it would change;
  - updates of the survivor rebuilt with rebuildUpdates (both stories' filings in one timeline);
  - `stories` / `story_members` (lib/story-ids) are NOT edited: on the next build both page stories carry n:<into> and
    story-ids' existing rule merges them.
- `scripts/narrative-merge.mjs --db <path> --from <id>[,<id>] --into <id> [--apply]`: dry run by default (prints the
  two titles, kind/about, coin counts, per-table row counts, the rebuilt updates). With --apply it refuses when the
  server answers on localhost:8793 (/health) and asks for a backup first (prints the scripts/backup.mjs command; does
  not run it). Never merges by itself; nothing in the server calls narrMerge.
- Planned repair (owner): #2724 "winston reddit pet memorial" and #2766 "winston owner new cat luna" into #1803 "winston
  the viral reddit cat" (#1803 takes animal / Winston from #2724).

## Tests (node --test, spore/server/test)

- Off: identical requests/rows/API (no story_updates rows, no `updates`/`alsoAbout` fields).
- Update rule: origin row; a filing after a 6 h gap opens a wave that writes at 2 distinct coins (copies count once);
  filings inside the gap raise coins; restart continues a recent wave; every filing path calls the helper (quick,
  agree, careful).
- rebuildUpdates from tagged_at matches the live rule on the same filings.
- Card: updates only when n >= 2; earlier max 4; latest update post preferred; alsoAbout only for shared about.
- Header: a new update is a material change; MIN_GAP_S/PER_HOUR still hold; claim written onto the update.
- Merge: every keyed table moved, clashes summed, alias lookup lands in survivor, recall/snapshot skip merged, dry run
  writes nothing, --apply refuses with a live server.

## Not in this work
Model-decided "is this news" fields; automatic merges; reordering coins by update.
