# Story continuations (stages 1 and 2)

Owner's intent (Nov 30 2026): a narrative is often the next development of a story that already exists (Winston the
cat goes viral on Nov 27, Winston's memorial on Nov 30): those coins belong to the existing story. Sometimes it is a
different event about the same person or entity (Elon's tariff remarks vs Elon's rocket launch): that is a separate
story about the same subject. The tagger must tell the two apart, and must never be unable to pick a story because of
how the list it is shown was chosen.

The failure this fixes: the tagger offers the NARR_ACTIVE (150) most recently *tagged* narratives. #1803 "winston the
viral reddit cat" (made Nov 27 13:23, last tagged Nov 27 16:31) ranked ~1017 on Nov 30 20:59 while its coin $WINSTON
(7Y2C...) was the top coin on Discover, so the model made #2724 "winston reddit pet memorial" for 9 new Winston coins
and the page showed two cards (two narrative identities never merge, lib/stories.mjs rule 3b, which stays as it is).

Stage 3 (dated updates on the card, header following the latest development, the "Also about X" link between
separate stories of one subject) is NOT part of this work.

## Settings

- `NARRATIVE_LIVE=off|on` (stage 1, default off).
- `NARRATIVE_CONTINUE=off|on` (stage 2, default off). Needs NARRATIVES=on and NARRATIVE_KIND=on (config error otherwise).
- Off: every request, every stored row and every health field is byte for byte what it is without this work (the
  existing "off = identical request bytes" tests keep passing; add new ones for both settings).
- The quick, quorum second (qb) and careful engines must all get the same setting (the two quorum reads under different
  rules would disagree more).

## Stage 1: live stories are always offered (NARRATIVE_LIVE=on)

- `narratives.live_at INTEGER` (migration in lib/db.mjs, nullable). `Db.narrLive(ids, atS)`: one transaction,
  `UPDATE narratives SET live_at = ? WHERE id = ? AND (live_at IS NULL OR live_at < ?)`. MemoryTagStore gets the same.
- `narrRecent(limit, { live })`: with live, ordered by `MAX(last_seen_at, COALESCE(live_at, 0)) DESC, id DESC`; without,
  exactly today's query.
- lib/coinrows.mjs: after grouping (groupStoriesGen) in the default build (the 5m timeframe), collect the narrative ids
  of the rows that are LISTED (cards that are shown and loose rows that are shown, not every candidate row), cap 60
  (cards in rank order first), and hand them to the tagger (`narrTags.seenOnPage(ids)`), at most once a minute. The
  tagger writes them with narrLive. Cheap: no scan beyond what the build already holds.
- The cached snapshot (SNAP_MS 15 min, NARR_ACTIVE 150) is unchanged; a story that becomes live between snapshots
  reaches requests at once through the existing `fresh` part (recent minus snapshot); verify this in a test.
- Health: `narrTags.live = { on, lastIds, writes }`.

## Stage 2: recall older stories by the coin's own words, and say that stories continue (NARRATIVE_CONTINUE=on)

### Recall (new pure module lib/narr-recall.mjs)
- An in-memory index over all narratives: id, title, about, kind, created, last filed, live_at. Built at start from the
  store, updated on narrAdd / narrKindSet / narrRetitle / narrTouch / narrLive (both Db and MemoryTagStore paths, or
  through the tagger where those calls happen).
- Anchor stems of a narrative: stems of `about` when set, plus the title's words (narrtags stemWord / titleKey words),
  minus: words of entities.mjs umbrellaKey / STANDING names, the prompt's shared common words (cat, dog, inu, ai, coin,
  meme, ... reuse the lists that exist: COMMON in narrtags, COMMON_WORDS in stories.mjs, burst-links AFFIX/stopwords),
  words under 3 letters, and any stem carried by more than RECALL_DF_MAX narratives (start at 12; measure the real
  distribution in a test fixture or report it in health, do not guess).
- `recall(coinDescription, { exclude, max: 3 })`: matches the coin's own name, symbol, description and linked post text
  (the fields coinBlock sends) and returns up to 3 narrative ids ranked by number of matched anchor stems, then
  max(last filed, live_at) most recent first. Deterministic for a coin (same answer for the quick, second and careful read
  of the same coin as long as the index has not changed).
- The probe/replay path must be able to build the index only from narratives that existed at a given time (so a replay
  of the Nov 30 Winston coins does not see #2724, made by those very coins).

### Offering
- TagEngine.tag: per coin, recall ids not already in the snapshot or fresh; union across the request, cap RECALL_MAX 16
  lines; appended to the UNCACHED tail of the narratives block (after the cache_control block; the snapshot bytes and
  both cache breakpoints unchanged). Recalled ids go into the offered set readReply checks, AND into `titles` and
  `listedKind` (so the empty-coin guard sees their titles and a `[kind ?]` story gets its kind asked and heals).
- Remember, per coin, which ids were recalled for it (the guard below accepts a recalled id only for a coin it was
  recalled for).

### The rule the model is told (all system text variants: plain, pictures, refs, pictures+refs, batch, kind; insertOnce)
Three answers, stated plainly:
- `existing` with a listed id when the coin is about the SAME specific subject AND the SAME case, affair or event
  thread as that story, including a later development of it (a listed "winston the viral reddit cat": a coin about that
  cat's memorial joins it).
- `new` (a new title) when the coin is about the same subject but a DIFFERENT event (another affair, another
  announcement, another incident); its `about` names the same subject. A different subject with the same name (another
  cat called Winston, Winston Churchill) is a new story too.
- `none` as today.
No example about a different animal in the same saga (the owner's next cat is a different subject).

### Guard in code (applies wherever an answer is turned into an outcome or filed)
The live configuration files through the quorum: first reads -> #outcomeOf -> pending; second reads -> #outcomeOf;
NarrTags #agree files the agreed outcome; careful reads file directly; there is also a narrByKey merge in #outcomeOf.
Put the guard in ONE helper used by all of these (and re-check in #agree before filing). For an `existing` answer whose
story is OLD (max(last filed, live_at) older than CONTINUE_OLD_S, start 6 h, and not live on the page) the join stands
only when:
  (a) the coin's own text carries one of the story's anchor stems, and
  (b) the story is not an umbrella (umbrellaKey on titleKey(about) and on the title's words).
Otherwise the answer becomes `none` for that coin (counted as `contRefused`), like today's forced none.
"Old" is decided by the story's own age, the same way for both quorum reads.

### Health
`narrTags.continue = { on, recalledLines, coinsWithRecall, recalledJoins, contRefused, oldJoins }` (since start).

## Replay before anything goes live (scripts)
- Extend scripts/quorum-probe.mjs (programmatic options already: `mints`, `until`) so the TagEngines can run with
  live/continue on, and the recall index is built from narratives that existed at the window start.
- New scripts/continue-check.mjs: reads a fixture file of cases
  `{ mint, expect: { narrative: <id> } | { notNarrative: <id> } | { sameAboutAs: <id> } }` and an until time, re-reads
  those coins through the production path with continue on (quick + quorum second read + careful for disagreements,
  as production), and reports per case pass/fail, spend, recalled lines per request.
- Pass marks (fixed now, not tuned afterwards):
  - every Winston coin of the Nov 30 wave that names Winston is OFFERED #1803 (100 %);
  - at least 7 of the 9 file under #1803 after the quorum;
  - zero `notNarrative` violations (different subject with the same name; Luna #2766 cases must not join #1803);
  - added input tokens per request under 15 %.
- The fixture lives under local/backtest/continue/ (the owner's data; the script takes its path).

## Not in this work
Stage 3 (story_updates table, header following the latest development, newest post shown, "Also about X" link,
narrative merge script). No change to lib/stories.mjs.
