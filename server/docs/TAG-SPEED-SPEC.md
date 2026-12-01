# Faster story filing: second reads at once + per-coin timing (Fable step 1, Dec 1 2026)

Problem (owner): busy new coins show as single rows because they are not filed under a story yet. Measured Dec 1
02:00-03:55 UTC: 5th buyer to first read median 95 s, p90 ~26 min; first read to filed (quorum agreement) median ~3.5
min, p90 ~9.5 min. Fable's review: the biggest cut for agreeing coins (~60%) is the second-read fill wait
(#bDue: 16 coins, or 8 after QUORUM_FILL_MS 120 s, or thin after QUORUM_STALE_MS 600 s), plus a serial pump with a 10 s
gap per engine. Until filed, tagOf returns nothing and the coin shows alone.

## Setting
- `NARRATIVE_QUORUM_FAST=off|on`, default off; needs NARRATIVE_QUORUM=on (config error otherwise).
- Off: every request, stored row and health field byte for byte as today (existing "off = identical" tests keep
  passing; add new ones). The timing log (below) is its own setting.

## Fast second reads (NARRATIVE_QUORUM_FAST=on)
- A second read is due as soon as a coin waits in bQ: #bDue returns #bPick's coins with no fill wait (keep pickB's rule:
  no two coins of one card in a request, same snapshot, same prompt variant). Coins that arrive while requests are in
  flight join the next pick.
- Second reads get their own lane, separate from the serial pump: up to `QUORUM_FAST_INFLIGHT` (3) requests in flight,
  no 10 s spacing (a small minimum gap, `QUORUM_FAST_GAP_MS` 500 ms, between sends), counted in the same daily cap and
  shared spend ledger as today, under the same pause/backoff on errors (a failure pauses the lane like the engine's
  existing pause; 429 / overloaded back off). The first-read and careful paths are unchanged.
- Everything after the second read is unchanged: sameOutcome -> #agree files it; otherwise unsure -> careful line.
- Health (on only): `narrTags.quorum.fast = { on, inFlight, maxInFlight, sent, coins, meanCoinsPerRequest, waitedMs:
  {p50, p90} (bQ enter -> sent), lastError }`.

## Per-coin timing log (`NARRATIVE_TIMING=off|on`, default off; independent of the fast setting)
- Table `tag_timing (mint TEXT PRIMARY KEY, b5_at, b10_at, offered_at, offer TEXT ('page'|'snap'|...), had_meta INTEGER,
  first_sent, first_done, first_n INTEGER, first_model TEXT, second_sent, second_done, second_n INTEGER, outcome TEXT
  ('agreed'|'unsure'|'single'|'careful'|'none'|'gave-up'), careful_sent, careful_done, filed_at, shown_at)`, all times
  unix ms (INTEGER), nullable, each written once (first value wins; `INSERT ... ON CONFLICT DO UPDATE SET x =
  COALESCE(x, excluded.x)`). Writes batched (no per-event write on the hot path; flush every few seconds in one
  transaction). Rows kept 3 days (trimmed in the existing sweep).
- b5_at / b10_at: the time of the coin's 5th / 10th distinct buyer, taken from what the server already holds in memory
  when the coin is offered (activity / coinrows data); if not cheaply known, leave null and compute later in the report
  script from trades.
- offered_at/offer: when the tagger first took the coin as a candidate and from which path (page build vs snapshot vs
  other). shown_at: the first stories build (coinrows default 5m build) in which the coin is listed inside a card whose
  key is its narrative (n:<id>) or otherwise grouped with 2+ coins - whichever the build already knows cheaply; document
  what you used.
- Also count, per reason, sends that were due but refused (rate, capped, share spent, paused) in health
  `narrTags.timing.refused`.
- `scripts/tag-timing.mjs --db <path> [--since <iso>] [--until <iso>]`: read-only report: counts and p25/p50/p75/p90 for
  b5->first_done, b5->filed, first_done->second_done, second_done->filed, b5->shown, split by outcome and by offer path;
  fills b5/b10 from trades when null. Prints a short table; `--json` for machine output.

## Replay
- scripts/quorum-probe.mjs: an option `--quorum-fast` (programmatic `quorumFast: true`) so the second reads are dealt as
  production would in fast mode (small requests: a request takes the coins that would be waiting at that moment;
  simplest faithful model: second-read requests of at most `--fast-size` coins, default 4, still no two of one card) and
  the report shows the agreement rate and match with Sonnet, to compare with today's 84% on the same sample.

## Tests
- Off identical; fast on: a coin's second read goes without waiting for fill; no two coins of one card per request;
  at most QUORUM_FAST_INFLIGHT in flight; gap respected; cap/pause stop the lane; agreement filing unchanged; restart
  safe (bQ in memory as today).
- Timing: each field written once, batched flush, trim, report percentiles on a fixture db.

## Pass marks (live, after on)
- First read -> filed for agreeing coins: median <= 30 s, p90 <= 90 s.
- Agreement rate within 3 points of the previous day; spend up by <= $1/day.
