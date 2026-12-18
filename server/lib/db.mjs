// Persistence on node:sqlite (built in, no native module). The in-memory model (model.mjs) is the
// working set; this layer is the write-through store that makes restarts cheap: coins, mints and
// metadata come back from disk and the backfill continues where it stopped.
//
// Every u64 is stored as a decimal TEXT string: JS numbers lose precision above 2^53 and sqlite's
// INTEGER would silently round. Prices (REAL) are derived values and may lose precision freely.
import { DatabaseSync, backup } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { planUpdates, filingOf } from "./story-updates.mjs";

export const SCHEMA_VERSION = 3;
/** Trade retention per mint (insertTrade): its newest TRADE_KEEP rows whatever their age, and every row of the last TRADE_DAY_S. */
export const TRADE_KEEP = 2000, TRADE_DAY_S = 86_400;

/** The calibration log's columns (story attention, lib/attention.mjs); keyed time first (migrate: a close's rows share a bucket time). */
const CALIB_COLS = `story_key TEXT NOT NULL, t INTEGER NOT NULL, phase TEXT NOT NULL, multiple REAL, buyers5m INTEGER NOT NULL, hour_buyers INTEGER NOT NULL,
  leader_mint TEXT, leader_price_usd REAL, story_buy_usd REAL NOT NULL,
  buyers_1h INTEGER, price_1h REAL, filled_1h INTEGER NOT NULL DEFAULT 0,
  buyers_6h INTEGER, price_6h REAL, filled_6h INTEGER NOT NULL DEFAULT 0, cov_1h INTEGER, cov_6h INTEGER`;
const CALIB_INDEXES = "CREATE INDEX IF NOT EXISTS calib_due1 ON calib(t) WHERE filled_1h = 0; CREATE INDEX IF NOT EXISTS calib_due6 ON calib(t) WHERE filled_6h = 0;";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS backfill_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mints (
  mint TEXT PRIMARY KEY, decimals INTEGER, token_program TEXT, supply TEXT,
  name TEXT, symbol TEXT, uri TEXT, onchain_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS coins (
  mint TEXT PRIMARY KEY, curve TEXT NOT NULL, depth INTEGER NOT NULL, quote_mint TEXT, creator TEXT NOT NULL,
  tracked INTEGER NOT NULL DEFAULT 1,
  vtr TEXT NOT NULL DEFAULT '0', vqr TEXT NOT NULL DEFAULT '0', rtr TEXT NOT NULL DEFAULT '0', rqr TEXT NOT NULL DEFAULT '0',
  supply TEXT NOT NULL DEFAULT '0', ivqr TEXT NOT NULL DEFAULT '0',
  complete INTEGER NOT NULL DEFAULT 0, migrated INTEGER NOT NULL DEFAULT 0, mayhem INTEGER NOT NULL DEFAULT 0,
  holder_reward INTEGER NOT NULL DEFAULT 0, creator_fee_bps INTEGER NOT NULL DEFAULT 0,
  pool TEXT, pool_base_vault TEXT, pool_quote_vault TEXT, pool_base TEXT, pool_quote TEXT,
  created_at INTEGER, created_slot INTEGER, created_probe INTEGER NOT NULL DEFAULT 0,
  shares TEXT, shares_at INTEGER NOT NULL DEFAULT 0,
  refreshed_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0,
  fee_paid TEXT, pool_vquote TEXT, launcher TEXT, created_before INTEGER
);
CREATE INDEX IF NOT EXISTS coins_quote ON coins(quote_mint);
CREATE INDEX IF NOT EXISTS coins_depth ON coins(depth);
CREATE INDEX IF NOT EXISTS coins_created ON coins(created_at);
CREATE TABLE IF NOT EXISTS trades (
  sig TEXT NOT NULL, mint TEXT NOT NULL, idx INTEGER NOT NULL DEFAULT 0,
  slot INTEGER NOT NULL, time INTEGER NOT NULL, is_buy INTEGER NOT NULL, user TEXT NOT NULL,
  base_amount TEXT NOT NULL, quote_amount TEXT NOT NULL,
  price_quote REAL NOT NULL, price_usd REAL, value_usd REAL,
  PRIMARY KEY (sig, mint, idx)
);
CREATE INDEX IF NOT EXISTS trades_mint_time ON trades(mint, time);
CREATE INDEX IF NOT EXISTS trades_time ON trades(time);
CREATE TABLE IF NOT EXISTS meta (
  uri TEXT PRIMARY KEY, image TEXT, description TEXT, twitter TEXT, telegram TEXT, website TEXT,
  fetched_at INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 0, error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0, dead_streak INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS backfill_curves (
  curve TEXT PRIMARY KEY, depth INTEGER NOT NULL, quote_mint TEXT, data TEXT NOT NULL,
  graduated INTEGER NOT NULL DEFAULT 0, rq REAL NOT NULL DEFAULT 0,
  mint TEXT, resolved_at INTEGER NOT NULL DEFAULT 0, error TEXT
);
CREATE INDEX IF NOT EXISTS backfill_pending ON backfill_curves(resolved_at, graduated, rq, depth);
CREATE TABLE IF NOT EXISTS uploads (
  name TEXT PRIMARY KEY, kind TEXT NOT NULL, pair TEXT, ip TEXT, bytes INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS uploads_at ON uploads(at);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, contact TEXT, hash TEXT NOT NULL UNIQUE,
  tier TEXT NOT NULL DEFAULT 'partner', created_at INTEGER NOT NULL, revoked_at INTEGER, last_used_at INTEGER,
  requests INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agents (
  root_mint TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'dry' CHECK (status IN ('dry', 'paused')),
  profile_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  last_run_at INTEGER, next_run_at INTEGER, runs INTEGER NOT NULL DEFAULT 0, proposals INTEGER NOT NULL DEFAULT 0,
  last_score INTEGER, last_reason TEXT
);
CREATE TABLE IF NOT EXISTS agent_proposals (
  id TEXT PRIMARY KEY, root_mint TEXT NOT NULL, created_at INTEGER NOT NULL,
  name TEXT NOT NULL, symbol TEXT NOT NULL, description TEXT NOT NULL, image_file TEXT,
  score INTEGER NOT NULL, reason TEXT NOT NULL, sim_json TEXT,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'rejected')), rejected_reason TEXT,
  source TEXT NOT NULL DEFAULT 'fallback', runners_json TEXT, metadata_uri TEXT
);
CREATE INDEX IF NOT EXISTS agent_proposals_root ON agent_proposals(root_mint, created_at);
CREATE INDEX IF NOT EXISTS agent_proposals_created ON agent_proposals(created_at);
CREATE TABLE IF NOT EXISTS img_fail (
  url TEXT PRIMARY KEY, kind TEXT NOT NULL, error TEXT, attempts INTEGER NOT NULL DEFAULT 1,
  failed_at INTEGER NOT NULL, retry_at INTEGER NOT NULL, gone_attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pnl_wallets (
  wallet TEXT PRIMARY KEY, added_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued', before_sig TEXT, oldest_time INTEGER,
  scanned INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0,
  cut INTEGER NOT NULL DEFAULT 0, rows INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0, failed_at INTEGER NOT NULL DEFAULT 0, error TEXT, gap_from INTEGER
);
CREATE TABLE IF NOT EXISTS wallet_trades (
  wallet TEXT NOT NULL, sig TEXT NOT NULL, mint TEXT NOT NULL, idx INTEGER NOT NULL DEFAULT 0,
  slot INTEGER NOT NULL DEFAULT 0, time INTEGER NOT NULL, is_buy INTEGER NOT NULL,
  base_amount TEXT NOT NULL, quote_amount TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, sig, mint, idx)
);
CREATE TABLE IF NOT EXISTS pnl_unread (
  wallet TEXT NOT NULL, sig TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL, next_at INTEGER, errors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, sig)
);
CREATE INDEX IF NOT EXISTS pnl_unread_due ON pnl_unread(next_at) WHERE next_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS fill_coins (
  mint TEXT PRIMARY KEY,
  done TEXT NOT NULL DEFAULT '[]',
  whole TEXT NOT NULL DEFAULT '[]',
  partial TEXT NOT NULL DEFAULT '[]',
  day INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0,
  rows INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0, cut INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS fill_coins_at ON fill_coins(at);
CREATE TABLE IF NOT EXISTS chart_history (
  mint TEXT NOT NULL, res INTEGER NOT NULL, unit TEXT NOT NULL, state TEXT NOT NULL,
  pools TEXT NOT NULL DEFAULT '[]', cov_from INTEGER NOT NULL, cov_to INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL, asked_at INTEGER NOT NULL, data TEXT NOT NULL DEFAULT '[]', mig_at INTEGER,
  PRIMARY KEY (mint, res, unit)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS chart_history_asked ON chart_history(asked_at);
CREATE TABLE IF NOT EXISTS chart_samples (
  mint TEXT PRIMARY KEY, state TEXT NOT NULL, from_t INTEGER NOT NULL, to_t INTEGER NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, asked_at INTEGER NOT NULL,
  retry_at INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL DEFAULT '[]', retry_ext INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS chart_samples_asked ON chart_samples(asked_at);
CREATE TABLE IF NOT EXISTS x_posts (
  id TEXT PRIMARY KEY, state TEXT NOT NULL, handle TEXT, text TEXT, flagged INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL, asked_at INTEGER NOT NULL, recheck_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS x_posts_asked ON x_posts(asked_at);
-- What a starting post's t.co link leads to (lib/xposts.mjs link reading): to_kind 'post' (to_post_id: the quoted
-- post, read through the same embed call), 'article', 'website' or 'picture' (host: where it points; never fetched), or
-- NULL while the redirect could not be read (tries so far; next_try_at unix s, 0 = no further try). at: the last read.
CREATE TABLE IF NOT EXISTS post_links (
  post_id TEXT PRIMARY KEY, to_kind TEXT, to_post_id TEXT, host TEXT,
  tries INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
-- What a coin's linked website says of itself (lib/site-meta.mjs, LORE_SITE): per url, state 'ok' | 'empty' |
-- 'placeholder' | 'unreachable' | 'refused', the cleaned meta text (300 characters at most; 'ok' and 'placeholder' only),
-- its title and og:site_name (for the name test), when it was read (unix s), how many reads in a row did not give 'ok'
-- (tries) and when it may be read again (next_at, 0 = never). A new table only; pruned by fetched_at.
CREATE TABLE IF NOT EXISTS site_meta (
  url TEXT PRIMARY KEY, host TEXT NOT NULL, state TEXT NOT NULL, text TEXT, title TEXT, site_name TEXT,
  fetched_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS site_meta_fetched ON site_meta(fetched_at);
-- Story events, shadow only (lib/story-events.mjs, STORY_EVENTS=shadow; read by nothing on a page): per subject (its
-- folded name word) and row start (started_at, unix s; a subject quiet for 72 h starts a new row) what code saw: the
-- first coin naming it (first_seen), when many independent launchers named it (first_burst_at, burst_creators: launch
-- units, farms folded), when event words stood beside it (words_at, words_kind: rip | memory | years), when a post line
-- sourced it (sourced_at, source_handle, source_post_id, source_label: the curated label, news_type: curated |
-- independent) and when a later line called it a rumour (withdrawn_at); evidence: JSON (aliases, burst test, lines).
-- Written in small batched transactions; kept 14 days by updated_at.
CREATE TABLE IF NOT EXISTS story_events (
  subject_key TEXT NOT NULL, started_at INTEGER NOT NULL, subject TEXT, first_seen INTEGER, first_burst_at INTEGER, burst_creators INTEGER,
  words_at INTEGER, words_kind TEXT, sourced_at INTEGER, source_handle TEXT, source_post_id TEXT, source_label TEXT, news_type TEXT,
  withdrawn_at INTEGER, mode TEXT NOT NULL, updated_at INTEGER NOT NULL, evidence TEXT NOT NULL,
  PRIMARY KEY (subject_key, started_at)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS story_events_updated ON story_events(updated_at);
-- Event timing records (lib/event-times.mjs, Fable plan step 7; with STORY_EVENTS=shadow unless EVENT_TIMES=off; read
-- by nothing on a page): per story_events row (subject_key, started_at) one row per milestone (what: first_coin, burst,
-- words, sourced, first_read, first_link, header, tie, peak, peak_sum, window ...; ref: what it is about, a fold, post id
-- or story key, '' = the row) with its own time t (unix s; each milestone has its clock), a number and a small JSON info;
-- at: when Spore wrote it. Writes only add information (insert or ignore; peaks only rise; first buyers only move
-- earlier). event_coins: the row's tracked coins (how: "name" a launch of its run, with the fold that named it and its
-- launch unit, spray folded; "link" a coin linking its source post). Both kept 90 days from the row's started_at (a
-- row's records go together; the "row" record keeps the subject's text).
CREATE TABLE IF NOT EXISTS event_times (
  subject_key TEXT NOT NULL, started_at INTEGER NOT NULL, what TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '',
  t INTEGER, value REAL, info TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (subject_key, started_at, what, ref)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS event_times_started ON event_times(started_at);
CREATE TABLE IF NOT EXISTS event_coins (
  subject_key TEXT NOT NULL, started_at INTEGER NOT NULL, mint TEXT NOT NULL, t INTEGER NOT NULL, how TEXT NOT NULL,
  narrative_id INTEGER, post_id TEXT, unit TEXT, fold TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (subject_key, started_at, mint)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS event_coins_started ON event_coins(started_at);
-- The trending gate (lib/trend-gate.mjs): every launch it passed, in shadow mode too, with what it measured (why: JSON)
-- and what was done: "shadow" (only recorded), "promoted" (inserted into the tree), "capped" (over the hourly cap) or
-- "tree" (already in the tree another way, e.g. a child launched in it pulled it in: nothing promoted, no slot used).
-- The story gate (retired Dec 18; the table is kept, no longer written; the timeline reads old rows): a story that passed, once per story per hour (the first pass of the hour), with
-- what it measured (why: JSON) and the mode it ran in.
CREATE TABLE IF NOT EXISTS story_gate (story_key TEXT NOT NULL, hour INTEGER NOT NULL, at INTEGER NOT NULL, mode TEXT NOT NULL, title TEXT, buyers INTEGER, lift REAL, inflow_sol REAL, coins5 INTEGER, word TEXT, why TEXT NOT NULL, PRIMARY KEY (story_key, hour)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS story_gate_at ON story_gate(at);
-- Wave cards (lib/wave-cards.mjs, WAVE_CARDS=shadow|on; docs/THEME-CARDS-SPEC.md Stage 2): once an hour (the first 5m
-- stories build of the hour whose page has tagged coins) the page's topic tags: per tag key with 2+ page coins its
-- coins and distinct deployers, beside the page's own coins (page_coins); tag '' is the page itself. hour: unix s of
-- the hour's start. Read back at the same hour of the 7 days before (the lift rule); trimmed at 30 days.
CREATE TABLE IF NOT EXISTS topic_hours (hour INTEGER NOT NULL, tag TEXT NOT NULL, coins INTEGER NOT NULL, deployers INTEGER NOT NULL, page_coins INTEGER NOT NULL, PRIMARY KEY (hour, tag)) WITHOUT ROWID;
-- Themes (lib/themes.mjs, WAVE_THEMES=shadow|on; docs/THEME-CARDS-SPEC.md Stage 5): what the local model said of page
-- tags. kind 'link' (two tags name one subject: both picked each other) and 'bridge' (two themes are one story; a, b
-- their root keys): verdict 'yes' or 'no'; kind 'ask' (b ''): a tag's full Pick ask, verdict the JSON list of the keys
-- it picked. Keys by lib/topics.mjs topicKey, or '$' + mint for a pricing token; a < b. at: unix s. Rows younger than
-- LINK_TTL_S count (read at start, so a restart asks nothing again); kept 7 days for review, then trimmed. v: the Pick
-- version it was asked under (lib/themes.mjs PICK_VERSION; 1 = rows from before versions); only the current one is read,
-- and v is in the key, so a re-ask under a new version leaves the older row in place for review.
CREATE TABLE IF NOT EXISTS tag_links (a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL, verdict TEXT NOT NULL, at INTEGER NOT NULL, v INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (a, b, kind, v)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tag_links_at ON tag_links(at);
CREATE TABLE IF NOT EXISTS trend_gate (mint TEXT PRIMARY KEY, at INTEGER NOT NULL, created_at INTEGER, outcome TEXT NOT NULL, symbol TEXT, name TEXT, mcap_usd REAL, why TEXT NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS trend_gate_at ON trend_gate(at);
CREATE TABLE IF NOT EXISTS launch_flow (mint TEXT PRIMARY KEY, bought REAL NOT NULL, sold REAL NOT NULL, created_at INTEGER NOT NULL, sniped REAL) WITHOUT ROWID;
-- Post lines (lib/post-lines.mjs): per starting X post the "subject: what happened" line a language model wrote from
-- the post's own text, kept for good by post id (a post does not change). state 'ok' (shown), 'rejected' (it failed the
-- server's checks twice: never shown, never asked again), 'thin' (the model found nothing stated: no sentence is kept,
-- the server writes the card's line itself) or 'gave-up' (no usable answer); asks: requests it was part of;
-- coin: the mint of the coin named to the model (a line of kind 'mismatch' is about that coin and shown only on its card);
-- source: what the sentence was written from ('post', 'quoted' or 'both'); quoted_id / chain_id: the quoted post and
-- the post that one quotes, when they were part of the request; chips: a JSON array of the chip codes the server set;
-- keys: a JSON array of the key phrases of the sentence (the words the page marks; added Nov 27, NULL = none).
-- rules_v: the line rules version the row was made under (lib/post-lines.mjs LINE_RULES_VERSION; added Dec 4, NULL =
-- made before rows carried it, version 3): an older row keeps showing and is asked once more while its card is listed.
CREATE TABLE IF NOT EXISTS post_lines (
  post_id TEXT PRIMARY KEY, subject TEXT, happened TEXT, kind TEXT, state TEXT NOT NULL,
  asks INTEGER NOT NULL DEFAULT 1, model TEXT, at INTEGER NOT NULL, coin TEXT,
  source TEXT, quoted_id TEXT, chain_id TEXT, chips TEXT, keys TEXT, rules_v INTEGER
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS narratives (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, theme TEXT NOT NULL, key TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, retitled INTEGER NOT NULL DEFAULT 0,
  kind TEXT, about TEXT, kind_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS narratives_key ON narratives(key);
CREATE INDEX IF NOT EXISTS narratives_seen ON narratives(last_seen_at);
CREATE TABLE IF NOT EXISTS coin_tags (
  mint TEXT PRIMARY KEY, narrative_id INTEGER, tagged_at INTEGER NOT NULL, model TEXT,
  asks INTEGER NOT NULL DEFAULT 1, had_post INTEGER NOT NULL DEFAULT 0, bare INTEGER NOT NULL DEFAULT 0,
  had_img INTEGER NOT NULL DEFAULT 0, line TEXT, line_v INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS coin_tags_narrative ON coin_tags(narrative_id);
CREATE TABLE IF NOT EXISTS narrative_spend (
  day TEXT PRIMARY KEY, in_tokens INTEGER NOT NULL DEFAULT 0, out_tokens INTEGER NOT NULL DEFAULT 0,
  usd REAL NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
-- Per-coin filing times (NARRATIVE_TIMING, lib/tag-timing.mjs, docs/TAG-SPEED-SPEC.md): unix ms, each written once (the
-- first value wins), batched; at: when the row was first written (the 3-day trim goes by it). Written only with the
-- setting on; scripts/tag-timing.mjs reads it.
CREATE TABLE IF NOT EXISTS tag_timing (
  mint TEXT PRIMARY KEY, at INTEGER NOT NULL, b5_at INTEGER, b10_at INTEGER, offered_at INTEGER, offer TEXT, had_meta INTEGER,
  first_sent INTEGER, first_done INTEGER, first_n INTEGER, first_model TEXT, second_sent INTEGER, second_done INTEGER,
  second_n INTEGER, outcome TEXT, careful_sent INTEGER, careful_done INTEGER, filed_at INTEGER, shown_at INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tag_timing_at ON tag_timing(at);
-- Named things (lib/entities.mjs, STORY_LINKS): one row per entity (its name, kind and folded key), the aliases its
-- names are found under, per coin the entities it carries (how 'ref' or 'parody'; a parody's span is its ticker; one
-- entity_id 0 row 'read' marks when the coin was read with refs), and per UTC day the coins that carried each entity
-- (entity_id 0: every coin read with refs that day). coin_refs and entity_days are kept 14 days.
CREATE TABLE IF NOT EXISTS entities (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entities_key ON entities(key);
CREATE INDEX IF NOT EXISTS entities_seen ON entities(last_seen_at);
CREATE TABLE IF NOT EXISTS entity_aliases (alias TEXT PRIMARY KEY, entity_id INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS coin_refs (
  mint TEXT NOT NULL, entity_id INTEGER NOT NULL, how TEXT NOT NULL, span TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (mint, entity_id, how)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS coin_refs_entity ON coin_refs(entity_id, at);
CREATE TABLE IF NOT EXISTS entity_days (
  day TEXT NOT NULL, entity_id INTEGER NOT NULL, coins INTEGER NOT NULL,
  PRIMARY KEY (day, entity_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS entity_days_entity ON entity_days(entity_id, day);
-- Story identity (lib/story-ids.mjs, STORY_LINKS=on): one row per Discover story (key: its card key when last built,
-- head: the story memory's head as JSON, merged_into: the story it was merged into; the header a model wrote for it:
-- title, claim, the hash of what it was written from and that basis as JSON); its member coins (one story per coin;
-- hold: the evidence the story memory checks, as JSON); which named things it carries. A shadow run's diffs against the
-- page's grouping (story_link_diffs). Members not seen for 48 h, stories for 7 days, diffs after 14 days go.
CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, label_at INTEGER NOT NULL,
  head TEXT, post_id TEXT, lead TEXT, merged_into INTEGER,
  title TEXT, claim TEXT, header_hash TEXT, header_at INTEGER, header_by TEXT, header_basis TEXT
);
CREATE INDEX IF NOT EXISTS stories_key ON stories(key);
CREATE INDEX IF NOT EXISTS stories_last ON stories(last_at);
CREATE TABLE IF NOT EXISTS story_members (
  story_id INTEGER NOT NULL, mint TEXT NOT NULL, how TEXT NOT NULL, ref TEXT, since INTEGER NOT NULL, seen INTEGER NOT NULL, hold TEXT,
  PRIMARY KEY (mint)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS story_members_story ON story_members(story_id);
CREATE TABLE IF NOT EXISTS story_ents (entity_id INTEGER NOT NULL, story_id INTEGER NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (entity_id, story_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS story_link_diffs (
  at INTEGER NOT NULL, hash TEXT NOT NULL, cards_now INTEGER, cards_links INTEGER, merges INTEGER, splits INTEGER, moved INTEGER,
  largest_now REAL, largest_links REAL, no_why INTEGER, detail TEXT,
  PRIMARY KEY (at, hash)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS story_buckets (
  story_key TEXT NOT NULL, t INTEGER NOT NULL, buyers INTEGER NOT NULL, buy_usd REAL NOT NULL, sells INTEGER NOT NULL,
  launches_fast INTEGER NOT NULL, launches INTEGER NOT NULL, site_buyers INTEGER NOT NULL,
  leader_mint TEXT, leader_buyers INTEGER NOT NULL DEFAULT 0, coins INTEGER NOT NULL, flags INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (story_key, t)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS story_buckets_t ON story_buckets(t);
-- One row per coin of a story per 5-minute bucket (lib/attention.mjs): its buyers, buy USD, sells and last price, the
-- story it was filed under (n:, post, family), the subject or automatic group it belongs to (t:, or null) and its copy
-- key (same ticker and image: copycats). The outcome study reads price change and peak per coin from these.
CREATE TABLE IF NOT EXISTS story_coins (
  t INTEGER NOT NULL, mint TEXT NOT NULL, story_key TEXT NOT NULL, subject_key TEXT, group_key TEXT,
  buyers INTEGER NOT NULL, buy_usd REAL NOT NULL, sells INTEGER NOT NULL, price_usd REAL, copy_key TEXT,
  PRIMARY KEY (t, mint)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS story_starts (
  story_key TEXT PRIMARY KEY, start_at INTEGER NOT NULL, source TEXT NOT NULL, first_buyers_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS calib (
  ${CALIB_COLS},
  PRIMARY KEY (t, story_key)
) WITHOUT ROWID;
${CALIB_INDEXES}
CREATE TABLE IF NOT EXISTS coin_days (
  mint TEXT NOT NULL, day TEXT NOT NULL, high_usd REAL, low_usd REAL, close_usd REAL, close_t INTEGER,
  buyers INTEGER NOT NULL DEFAULT 0, buys INTEGER NOT NULL DEFAULT 0, trades INTEGER NOT NULL DEFAULT 0, volume_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (mint, day)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS event_buckets (
  event_id TEXT NOT NULL, t INTEGER NOT NULL, buyers INTEGER NOT NULL, pre_buyers INTEGER NOT NULL, new_buyers INTEGER NOT NULL,
  pre_coins INTEGER NOT NULL, new_coins INTEGER NOT NULL, site_buyers INTEGER NOT NULL, flags INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, t)
) WITHOUT ROWID;
-- Name waves (lib/name-counts.mjs; the wave recording, WAVES=shadow, was retired Dec 18: waves, wave_coins, wave_cands,
-- wave_hours and wave_tests are kept, no longer written; wave_launches is the launch ring's, lib/launch-ring.mjs). Times are unix s, h = floor(t / 3600).
-- name_hours: one row per hour the counter closed (partial: 1 process start, 2 stream gap or silence, 4 thin, 16 rows
-- dropped; src 0 live, 1 bootstrap from the launch log); name_counts: per clean hour and feature its distinct creators,
-- launches and whole-word carriers (insert-only; readers join on name_hours.partial = 0, so an orphan row is never read).
CREATE TABLE IF NOT EXISTS name_hours (h INTEGER PRIMARY KEY, launches INTEGER NOT NULL, creators INTEGER NOT NULL, non_ascii INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL, gap_s INTEGER NOT NULL DEFAULT 0, src INTEGER NOT NULL DEFAULT 0, feats INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS name_counts (h INTEGER NOT NULL, feature TEXT NOT NULL, creators INTEGER NOT NULL, launches INTEGER NOT NULL, whole INTEGER NOT NULL, PRIMARY KEY (h, feature)) WITHOUT ROWID;
-- wave_launches: every launch with its features as counted, its arrival time (seen, ms) and the baseline hour (bh)
-- whose vocabulary split it; waves: one row per wave key with every input of its formation; wave_coins: one row per coin
-- that became a candidate (its home is set once); wave_cands: every (coin, wave) candidacy and association, insert-only;
-- wave_hours: each open wave per closed hour; wave_tests: near misses, one per feature per hour.
CREATE TABLE IF NOT EXISTS wave_launches (t INTEGER NOT NULL, mint TEXT NOT NULL, seen INTEGER NOT NULL, creator TEXT, name TEXT, symbol TEXT, feats TEXT NOT NULL, bh INTEGER, PRIMARY KEY (t, mint)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS waves (
  key TEXT PRIMARY KEY, feature TEXT NOT NULL, kind TEXT NOT NULL, v INTEGER NOT NULL, formed_t INTEGER NOT NULL, formed_at INTEGER NOT NULL,
  win INTEGER NOT NULL, n INTEGER NOT NULL, ctx INTEGER NOT NULL, e REAL NOT NULL, r REAL, tail REAL, share0 REAL NOT NULL, c_base INTEGER, c_missing INTEGER,
  base_n INTEGER, base_hours INTEGER, base_h INTEGER, n_win INTEGER, last_t INTEGER, ended_t INTEGER, reopens INTEGER NOT NULL DEFAULT 0,
  members INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0, unconfirmed INTEGER NOT NULL DEFAULT 0, why TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS waves_feature ON waves(feature);
CREATE TABLE IF NOT EXISTS wave_coins (
  mint TEXT PRIMARY KEY, t INTEGER NOT NULL, at INTEGER NOT NULL, wave_key TEXT, reason TEXT NOT NULL, r REAL, decided_at INTEGER, tracked INTEGER,
  how TEXT, name TEXT, symbol TEXT, creator TEXT, bh INTEGER, cands TEXT, why TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS wave_coins_key ON wave_coins(wave_key, t);
CREATE INDEX IF NOT EXISTS wave_coins_t ON wave_coins(t);
CREATE INDEX IF NOT EXISTS wave_coins_pending ON wave_coins(t) WHERE reason = 'pending';
CREATE TABLE IF NOT EXISTS wave_cands (mint TEXT NOT NULL, key TEXT NOT NULL, r REAL, how TEXT, t INTEGER NOT NULL, PRIMARY KEY (mint, key)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS wave_cands_t ON wave_cands(t);
CREATE TABLE IF NOT EXISTS wave_hours (h INTEGER NOT NULL, key TEXT NOT NULL, n6 INTEGER, n24 INTEGER, all6 INTEGER, all24 INTEGER, e6 REAL, e24 REAL, members INTEGER, pending INTEGER, unconfirmed INTEGER, PRIMARY KEY (h, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS wave_tests (h INTEGER NOT NULL, feature TEXT NOT NULL, v INTEGER NOT NULL, win INTEGER, n INTEGER, ctx INTEGER, e REAL, c_base INTEGER, c_missing INTEGER, tail REAL, fail TEXT, PRIMARY KEY (h, feature)) WITHOUT ROWID;
-- Poster roles (lib/posters.mjs, docs/NARRATIVE-PROFILES-SPEC.md): one row per coin that links a readable
-- stored post (handle lower case; creator: the coin's launching wallet; own: the coin's own X account is the post's
-- author; at: the coin's creation time, else when it was recorded), kept 90 days by at; and one row per handle counted
-- from them (rewritten for the handles a pass touched; role: lib/posters.mjs roleOf).
CREATE TABLE IF NOT EXISTS poster_coins (mint TEXT PRIMARY KEY, handle TEXT NOT NULL, post_id TEXT NOT NULL, creator TEXT, at INTEGER NOT NULL, own INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS poster_coins_handle ON poster_coins(handle, at);
CREATE INDEX IF NOT EXISTS poster_coins_at ON poster_coins(at);
CREATE TABLE IF NOT EXISTS poster_stats (
  handle TEXT PRIMARY KEY, shown TEXT NOT NULL, coins INTEGER NOT NULL, posts INTEGER NOT NULL, deployers INTEGER NOT NULL,
  top_deployer_coins INTEGER NOT NULL, own_coins INTEGER NOT NULL, role TEXT NOT NULL,
  narratives INTEGER NOT NULL DEFAULT 0, peak24_median REAL, peak24_n INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) WITHOUT ROWID;
-- Narrative records (lib/profiles.mjs, docs/NARRATIVE-PROFILES-SPEC.md 3; PROFILES=on). coin_outcomes: per coin seen on
-- Discover, measured at fixed marks after its launch (1 h, 6 h, 24 h): peak cap (USD), $1+ buyers, a trade in the hour
-- before the mark; done = marks passed (0-3), next_at = when the next one is due; partial: the stored trades did not
-- cover the window (a late check, or none near launch). Kept 90 days by launch_at.
CREATE TABLE IF NOT EXISTS coin_outcomes (
  mint TEXT PRIMARY KEY, launch_at INTEGER NOT NULL, supply REAL, next_at INTEGER NOT NULL,
  peak1_usd REAL, buyers1 INTEGER, live1 INTEGER, peak6_usd REAL, buyers6 INTEGER, live6 INTEGER,
  peak24_usd REAL, buyers24 INTEGER, live24 INTEGER, done INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS coin_outcomes_due ON coin_outcomes(next_at) WHERE done < 3;
CREATE INDEX IF NOT EXISTS coin_outcomes_launch ON coin_outcomes(launch_at);
-- profile_coins: membership as seen, per narrative ('n:<id>', by the coin's tag) or persisted story ('s:<id>', by its
-- card); handle: the author of the post the coin links (poster_coins), once known. profiles: one row per key (title and
-- card_key as last seen; first_handle: the handle of its earliest coin; bursts counted once per burst start). Both kept
-- 30 days after last_at.
CREATE TABLE IF NOT EXISTS profile_coins (
  pkey TEXT NOT NULL, mint TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, creator TEXT, handle TEXT,
  PRIMARY KEY (pkey, mint)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS profile_coins_mint ON profile_coins(mint);
CREATE INDEX IF NOT EXISTS profile_coins_last ON profile_coins(last_at);
CREATE TABLE IF NOT EXISTS profiles (
  pkey TEXT PRIMARY KEY, title TEXT, card_key TEXT, first_handle TEXT, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
  bursts INTEGER NOT NULL DEFAULT 0, burst_max_deployers INTEGER NOT NULL DEFAULT 0, last_burst_since INTEGER,
  coins INTEGER NOT NULL DEFAULT 0, deployers INTEGER NOT NULL DEFAULT 0, summary TEXT, built_at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS profiles_last ON profiles(last_at);
CREATE INDEX IF NOT EXISTS profiles_first_handle ON profiles(first_handle) WHERE first_handle IS NOT NULL;
-- Story updates (lib/story-updates.mjs, docs/STORY-UPDATES-SPEC.md; NARRATIVE_UPDATES=on): a story's dated developments,
-- recorded by code from its filings: keyed by the card key ("n:<id>"); at: when the update began (unix s); its text
-- (subject / happened: a post line, a coin's line, or the checked header claim written for it; by: "code" while it has
-- none, then "post", "coin" or "header"); post_id: the earliest linked post of its coins; lead_mint: its first coin;
-- coins: the coins filed under it. No rows while the setting is off.
CREATE TABLE IF NOT EXISTS story_updates (
  id INTEGER PRIMARY KEY, story_key TEXT NOT NULL, at INTEGER NOT NULL, subject TEXT, happened TEXT, post_id TEXT,
  lead_mint TEXT, coins INTEGER NOT NULL, "by" TEXT NOT NULL, basis TEXT
);
CREATE INDEX IF NOT EXISTS story_updates_key ON story_updates(story_key, at);
-- Subject joins (lib/subject-join.mjs, SUBJECT_JOIN shadow / on; Fable plan step 4): per coin and rule, a join of the
-- coin into a subject's one story (rule subject_new: a new answer whose about is an existing subject; subject_existing:
-- an answer for a narrative whose subject's story is another; name: same full name and ticker as a coin a model filed
-- under 6 h ago). to_id: the story joined; from_id: the narrative answered (subject_existing) or the precedent's
-- narrative; title / about: the new answer's (subject_new); precedent: the mint of the coin whose filing a name join
-- copies (name; held in title before Dec 3); units: the precedent's launch units (name); applied: 1 when filed so (on),
-- 0 when only recorded (shadow). Kept 14 days. No rows while the setting is off.
CREATE TABLE IF NOT EXISTS story_joins (
  mint TEXT NOT NULL, rule TEXT NOT NULL, at INTEGER NOT NULL, to_id INTEGER, from_id INTEGER, title TEXT, about TEXT,
  units INTEGER, applied INTEGER NOT NULL DEFAULT 0, precedent TEXT, PRIMARY KEY (mint, rule)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS story_joins_at ON story_joins(at);
`;

const now = () => Math.floor(Date.now() / 1000);
/** A narratives row as the tagger reads it (Db narrGet / narrRecent / narrByKey): kind and about only once known. */
const narrRow = (r) => (r.kind ? { id: Number(r.id), title: r.title, theme: r.theme, kind: r.kind, about: r.about ?? null } : { id: Number(r.id), title: r.title, theme: r.theme });
/** A story_updates row as lib/story-updates.mjs reads it. */
const updRow = (r) => ({ id: Number(r.id), story_key: r.story_key, at: Number(r.at), subject: r.subject ?? null, happened: r.happened ?? null, post_id: r.post_id ?? null, lead_mint: r.lead_mint ?? null, coins: Number(r.coins), by: r.by, basis: r.basis ?? null });

// Read-all's table (see ensureCoinFile).
const COIN_FILE_SCHEMA = `
-- Read-all (lib/read-all.mjs, READ_ALL=shadow|on): every launch's metadata JSON as read when it was seen, tracked or not.
-- kind: 'sol' | 'pair' | 'pool'; seen_at and details_at in ms, created_at in s; image is the URL text only (never fetched
-- here); post_id: the X status id the twitter or website link names (lib/narrative.mjs postOf, as the rows read it); state: queued | ok |
-- error | dropped | nouri; error: the error kind (timeout | http | parse | blocked); tries: reads made. Never read by
-- model.load(). Created by db.ensureCoinFile() when lib/read-all.mjs is constructed (READ_ALL=off creates nothing).
-- Trimmed by age (READ_ALL_KEEP_DAYS) and row cap (READ_ALL_MAX_ROWS), oldest first, in chunks.
CREATE TABLE IF NOT EXISTS coin_file (mint TEXT PRIMARY KEY, kind TEXT, seen_at INTEGER, created_at INTEGER, uri TEXT, name TEXT, symbol TEXT, description TEXT, twitter TEXT, website TEXT, telegram TEXT, image TEXT, post_id TEXT, details_at INTEGER, state TEXT, error TEXT, tries INTEGER) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS coin_file_seen ON coin_file(seen_at);
CREATE INDEX IF NOT EXISTS coin_file_uri ON coin_file(uri);
CREATE INDEX IF NOT EXISTS coin_file_post ON coin_file(post_id);
`;
// STORY_INDEX=shadow (lib/story-index.mjs, slice 4 of docs/system-review-2026-12-17): stories grown launch by launch from
// hard links only (same post, a quoted post, same article url, a member's mint or a ticker in the text), with every join
// and its reason kept and reversible, word-only links logged as candidates (never joined), and an outcome row for every
// launch. Tables of their own (sx_): the older `stories` / `story_members` / `story_joins` feed live Trending ids and
// SUBJECT_JOIN and are not touched. Times in ms. Created by ensureStoryIndex() only (STORY_INDEX=off creates nothing);
// trimmed by age (STORY_INDEX_KEEP_DAYS) and row cap (STORY_INDEX_MAX_ROWS per table), oldest first, in chunks.
//  - sx_stories: one row per story (members: live members; chapters: joins after STORY_INDEX_CHAPTER_H quiet;
//    merged_into: a one-coin story folded into another; start_mint / start_rule: the launch and key that started it).
//  - sx_members: one story per launch (rule: how it joined, 'start' for the first; join_id: the sx_joins row it holds by).
//    sx_keys: what finds a story (p:<post id>, u:<url>, t:<FOLDED TICKER>:<story id>; join_id / mint: the join row and
//    launch that registered it). sx_joins: every decision (kind 'join' | 'key' (keys a member learnt later) | 'candidate'
//    | 'bridge'; evidence JSON; signs / would_join for candidates; via_join: the row that registered the key or held the
//    member it matched (undo follows it); undone_at when undone by scripts/story-undo.mjs). Join and key rows are trimmed
//    with their member (never apart while it is held); candidate and bridge rows by age and the row cap.
//  - sx_outcomes: per launch what became of it (bar 'watching' | 'never' | 'dropped' | 'tracked', the trend gate's counts
//    when its watch ended, market cap and holders 1 h / 6 h / 24 h after launch for tracked coins; checked: bits 1/2/4 for
//    the 1 h / 6 h / 24 h checks done, so a restart does them once).
const STORY_INDEX_SCHEMA = `
CREATE INDEX IF NOT EXISTS post_links_to ON post_links(to_post_id);
CREATE INDEX IF NOT EXISTS post_links_url ON post_links(url);
CREATE TABLE IF NOT EXISTS sx_stories (id INTEGER PRIMARY KEY, first_at INTEGER, last_at INTEGER, members INTEGER NOT NULL DEFAULT 0, chapters INTEGER NOT NULL DEFAULT 0, merged_into INTEGER, start_mint TEXT, start_rule TEXT);
CREATE INDEX IF NOT EXISTS sx_stories_last ON sx_stories(last_at);
CREATE TABLE IF NOT EXISTS sx_members (mint TEXT PRIMARY KEY, story_id INTEGER NOT NULL, rule TEXT, at INTEGER, join_id INTEGER) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sx_members_story ON sx_members(story_id);
CREATE INDEX IF NOT EXISTS sx_members_at ON sx_members(at);
CREATE INDEX IF NOT EXISTS sx_members_story_at ON sx_members(story_id, at);
CREATE TABLE IF NOT EXISTS sx_keys (key TEXT PRIMARY KEY, story_id INTEGER NOT NULL, at INTEGER, join_id INTEGER, mint TEXT) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sx_keys_at ON sx_keys(at);
CREATE TABLE IF NOT EXISTS sx_joins (id INTEGER PRIMARY KEY, story_id INTEGER, mint TEXT, rule TEXT, evidence TEXT, at INTEGER, chapter INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, signs INTEGER, would_join INTEGER, undone_at INTEGER, via_join INTEGER);
CREATE INDEX IF NOT EXISTS sx_joins_at ON sx_joins(at);
CREATE INDEX IF NOT EXISTS sx_joins_kind ON sx_joins(kind, at);
CREATE INDEX IF NOT EXISTS sx_joins_mint ON sx_joins(mint);
CREATE INDEX IF NOT EXISTS sx_joins_rule ON sx_joins(rule, at);
CREATE TABLE IF NOT EXISTS sx_outcomes (mint TEXT PRIMARY KEY, seen_at INTEGER, story_id INTEGER, bar TEXT, counted INTEGER, inflow_sol REAL, trades INTEGER, buys INTEGER, swept_at INTEGER,
  mcap_1h REAL, holders_1h INTEGER, mcap_6h REAL, holders_6h INTEGER, mcap_24h REAL, holders_24h INTEGER, checked INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sx_outcomes_seen ON sx_outcomes(seen_at);
CREATE INDEX IF NOT EXISTS sx_outcomes_due ON sx_outcomes(seen_at) WHERE bar = 'tracked' AND checked < 7;
`;
/** Columns added to the sx_ tables after their first version (a file made by an earlier build gets them, NULL). */
const SX_ADDED = Object.freeze([["sx_members", "join_id", "INTEGER"], ["sx_keys", "join_id", "INTEGER"], ["sx_keys", "mint", "TEXT"], ["sx_joins", "via_join", "INTEGER"]]);
/** The sx_ tables and the column each is trimmed by (oldest first). */
export const SX_TABLES = Object.freeze({ sx_stories: ["id", "last_at"], sx_members: ["mint", "at"], sx_keys: ["key", "at"], sx_joins: ["id", "at"], sx_outcomes: ["mint", "seen_at"] });

export class Db {
  /**
   * `busyMs`: how long a write waits for another connection's write lock before failing. The API-key
   * CLI (scripts/keys.mjs) writes to the same file as the running server; its transactions take
   * well under a millisecond, so a short wait turns a would-be SQLITE_BUSY into a tiny pause.
   */
  constructor(file, { busyMs = 2_000, rebuild = true } = {}) {
    this.rebuild = rebuild; // one-time table rebuilds (calib below): the server only, never a script beside a running server
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.tradeAdds = new Map(); // mint → rows inserted since its last trim (insertTrade)
    this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyMs))}; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = OFF; PRAGMA temp_store = MEMORY;`);
    this.migrate();
    this.#prepare();
  }

  /** Idempotent: CREATE IF NOT EXISTS for the base schema, then per-version column additions. */
  migrate() {
    this.db.exec(SCHEMA);
    const current = Number(this.db.prepare("SELECT value FROM kv WHERE key = 'schema_version'").get()?.value ?? 0);
    // v2: the launch fee a verified spawn paid. Guarded by the column's absence rather than the
    // version alone, since a fresh database already has it from the CREATE TABLE above.
    if (current < 2 && !this.db.prepare("PRAGMA table_info(coins)").all().some((c) => c.name === "fee_paid")) this.db.exec("ALTER TABLE coins ADD COLUMN fee_paid TEXT");
    // A migrated coin's pool `virtual_quote_reserves` (signed i128 as decimal TEXT), part of its pool price
    // (pricing.mjs poolPriceQuote). Guarded by the column's absence alone, so it needs no version bump.
    if (!this.db.prepare("PRAGMA table_info(coins)").all().some((c) => c.name === "pool_vquote")) this.db.exec("ALTER TABLE coins ADD COLUMN pool_vquote TEXT");
    // `coins.launcher`: the wallet of the coin's CreateEvent (`creator` follows the curve, which names the fee-sharing
    // config's PDA once one exists). Guarded by the column's absence alone, like pool_vquote; rows from before stay
    // NULL, and the model then goes by `creator` and the fee shares (lib/model.mjs #launchWallets).
    if (!this.db.prepare("PRAGMA table_info(coins)").all().some((c) => c.name === "launcher")) this.db.exec("ALTER TABLE coins ADD COLUMN launcher TEXT");
    // `coins.created_before` (AGE_PROBE, lib/age-probe.mjs): an undated coin's oldest curve signature the deep look-up read
    // (unix s), a lower bound of its age; `created_probe` 2 marks that look-up done (1: the start-up 4-page probe only).
    // Guarded by the column's absence alone; rows from before stay NULL.
    if (!this.db.prepare("PRAGMA table_info(coins)").all().some((c) => c.name === "created_before")) this.db.exec("ALTER TABLE coins ADD COLUMN created_before INTEGER");
    // v3: `coins.updated_at` moves from seconds to milliseconds (the map's delta-sync stamp,
    // DESIGN §11.5: `since=<ms>` returns the rows with `updated_at > since`) and `meta.attempts`
    // counts consecutive failed fetches so the retry backoff survives a restart.
    if (current < 3) {
      if (!this.db.prepare("PRAGMA table_info(meta)").all().some((c) => c.name === "attempts")) this.db.exec("ALTER TABLE meta ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
      this.db.exec("UPDATE coins SET updated_at = updated_at * 1000 WHERE updated_at > 0 AND updated_at < 100000000000");
    }
    // `meta.dead_streak`: consecutive "dead" failures (a non-IPFS host's 404/410, a name that does not resolve); the
    // weekly retry needs META_DEAD_AFTER of them in a row (lib/meta.mjs metaRetryS). Guarded by the column's absence
    // alone, like pool_vquote; rows from before start at 0, so none is asked weekly before it failed that way 5 times.
    // `story_joins.precedent`: a name join's precedent coin, held in `title` before; moved once, when the column is added
    if (!this.db.prepare("PRAGMA table_info(story_joins)").all().some((c) => c.name === "precedent")) {
      this.db.exec("ALTER TABLE story_joins ADD COLUMN precedent TEXT");
      this.db.exec("UPDATE story_joins SET precedent = title, title = NULL WHERE rule = 'name' AND title IS NOT NULL");
    }
    if (!this.db.prepare("PRAGMA table_info(meta)").all().some((c) => c.name === "dead_streak")) this.db.exec("ALTER TABLE meta ADD COLUMN dead_streak INTEGER NOT NULL DEFAULT 0");
    // `api_keys` (partner API keys, DESIGN §12) and `agents` / `agent_proposals` (root agents,
    // DESIGN §13; statements in lib/agents/registry.mjs) are new tables only, so CREATE IF NOT
    // EXISTS above is their migration. So is `img_fail` (the image proxy's failed downloads and
    // undrawable logos with their kind and next retry, lib/meta.mjs ImageCache; times in ms).
    // `pnl_wallets` / `wallet_trades` (the wallets whose profit and loss was asked for and their own trades, lib/pnl-tracker.mjs)
    // are new tables only as well. wallet_trades is never touched by the per-mint trim of `trades`. Its `ord` (the order of
    // a wallet's transactions inside one slot) and pnl_wallets' `gap_from` came a build later: added when absent, and the
    // index follows the order every read uses (time, slot, ord, idx), so a page of a wallet's trades is never sorted.
    if (!this.db.prepare("PRAGMA table_info(wallet_trades)").all().some((c) => c.name === "ord")) this.db.exec("ALTER TABLE wallet_trades ADD COLUMN ord INTEGER NOT NULL DEFAULT 0");
    if (!this.db.prepare("PRAGMA table_info(pnl_wallets)").all().some((c) => c.name === "gap_from")) this.db.exec("ALTER TABLE pnl_wallets ADD COLUMN gap_from INTEGER");
    this.db.exec("DROP INDEX IF EXISTS wallet_trades_time; CREATE INDEX IF NOT EXISTS wallet_trades_order ON wallet_trades(wallet, time, slot, ord, idx)");
    // `pnl_unread` (the transactions of a tracked wallet its history scan could not read, kept to be tried again:
    // lib/pnl-tracker.mjs; times in ms, `next_at` null = given up) is a new table only. Its `errors` (tries in a row the
    // endpoint did not answer at all, which are not tries of the transaction) is added when a table made before it has none.
    if (!this.db.prepare("PRAGMA table_info(pnl_unread)").all().some((c) => c.name === "errors")) this.db.exec("ALTER TABLE pnl_unread ADD COLUMN errors INTEGER NOT NULL DEFAULT 0");
    // `img_fail.gone_attempts`: the permanent failures since the last success, carried across temporary ones in between
    // (lib/meta.mjs ImageCache #fail), so a url alternating 404 and 502 still reaches the weekly wait. Guarded by the
    // column's absence alone, like dead_streak (a table made before it has none); old rows start at 0, and a "gone" row
    // counts with its own `attempts` anyway.
    if (!this.db.prepare("PRAGMA table_info(img_fail)").all().some((c) => c.name === "gone_attempts")) this.db.exec("ALTER TABLE img_fail ADD COLUMN gone_attempts INTEGER NOT NULL DEFAULT 0");
    // `fill_coins` (the trade gap fill's state per coin, lib/trade-fill.mjs) is a new table only as well: `done`, the JSON
    // gap ids finished for the coin (filled, cut, or skipped as irrelevant); `whole`, those filled completely (the listing
    // reached the gap's start and nothing was left unread), which a child's USD price relies on; `partial`, those in which
    // a transaction was left unread or decoded incomplete (a later run skips it, so such a gap is never whole); `day` and `calls`, its
    // chain calls on that UTC day (FILL_COIN_DAILY); totals of rows, unread transactions and cut gaps (health,
    // debugging); and `at`, the unix s of its last save, by which rows older than the fill's 48 h are pruned.
    // `chart_history` and `chart_samples` (the chart history before a coin's first stored trade, lib/chart-history.mjs)
    // are new tables only as well: one row of GeckoTerminal candles per (mint, res, unit) with the state and stretch of its
    // last fetch (`data` a JSON [[t,o,h,l,c,v],…], unit 'usd' or 'quote'; the SOL/USD reference under SOL's mint), and
    // per coin the prices sampled from the chain (`data` [[time, priceQuote, priceUsd|null, quoteAtoms, exact],…], the
    // stretch [from_t, to_t), `retry_at` 0 = final, `retry_ext` 1 when that retry is an extension an outage or the day's
    // cap stopped); both pruned by `asked_at` (unix s, written at most hourly). `retry_ext` came a build later: added
    // when absent, like gone_attempts. So did `mig_at` (a graduated coin's row: the bucket where its pool's candles meet
    // its curve's, the migration's, once the curve was fetched; null otherwise or in rows written before it).
    // `x_posts` (the linked posts' texts, lib/xposts.mjs) is a new table only too: one row per X post id with what X's
    // embed API answered, `state` 'ok' (with `handle` and `text`; `flagged` 1 = a row the removed word check blanked; no text is withheld for its words now, and such a row reads as not stored and is re-read through the normal line and budgets) or
    // 'none' (no such post, or not shown to us), the unix s of the fetch, of the next recheck and of the last ask
    // (`asked_at`, written at most hourly, by which rows are pruned).
    // `launch_flow` (lib/wakeups.mjs, the "creator sold its buy within 10 min" fact) is a new table only too: per coin the
    // base units its launcher bought and sold in its first 10 min, written once that window was seen whole, because the
    // per-mint trim of `trades` deletes a busy coin's launch rows within a day. One row per tracked child, like `coins`.
    // `launch_flow.sniped` (the base units non-creator wallets bought in the launch slot or the first 3 s, the Discover
    // row's sniper share) came later: null in rows written before it, which then read as unknown.
    // `narratives`, `coin_tags` and `narrative_spend` (the narrative tags, lib/narrtags.mjs) are new tables only too:
    // a narrative's title and theme with `key` (its title folded for the near-duplicate check, unique) and the unix s it
    // was made and last given to a coin; per coin the narrative a language model put it under (`narrative_id` NULL = it
    // answered "none"), when, by which model, how many times the coin was asked about (`asks`) and whether its linked
    // post's text was part of the last ask (`had_post`) and whether that ask carried neither a description nor a post
    // (`bare`, added later: 0 in older rows) and whether the coin's picture was sent with it (`had_img`, added later
    // still: 0 in older rows, which were all asked without one); and per UTC day ('YYYY-MM-DD') the tokens, USD and requests
    // spent, which is what the daily cap goes by across restarts. `narratives.retitled` (1 = its title was widened once,
    // which is the only time it may be: lib/narrtags.mjs TagEngine #retitle) came later: added when absent, 0 in older
    // rows. The version of the tagging rules the stored answers were made under is the kv row 'narr_rules_version'
    // (narrRulesReset below; not a schema version: the tables stay, their rows go). `coin_tags.line` and `line_v` (the
    // coin's story line, lib/coin-lines.mjs, Nov 28) came later still: the line as JSON `{ subject, happened, keys,
    // source }`, `{ dropped: true }` for one that failed the checks, NULL when the model stated nothing; `line_v` the
    // line rules it was asked under (COIN_LINE_VERSION; 0 in older rows: asked before lines, read once more for it).
    // `coin_tags.refs_v` (the named-things rules the coin's refs were read under, lib/entities.mjs REFS_VERSION; 0 = not
    // read for them) the same way; `coin_tags.quick` (1: the answer is a quick first read of the batched reads,
    // NARRATIVE_BATCH, not re-read carefully yet; 0 in older rows and for every careful read) too; so are `coin_tags.quorum`
    // (NARRATIVE_QUORUM, lib/quorum.mjs Q: 0 none, 1 first read waiting for its second, 2 both agreed, 3 unsure, 4 decided
    // by the careful read; 0 in older rows) and `coin_tags.pend` (the first read's answer as JSON while 1 or 3, else NULL); `entities`, `entity_aliases`, `coin_refs` and `entity_days` are new tables only, and so
    // are `stories`, `story_members`, `story_ents` and `story_link_diffs` (story identity, lib/story-ids.mjs).
    // `story_buckets`, `story_starts`, `calib`, `coin_days` and `event_buckets` (story attention, lib/attention.mjs) are new
    // tables only too: what each story drew per 5 minutes (one row per story with a trade in it, plus one `story_key` '*'
    // row for the whole site; `t` the bucket's start, unix s; `flags` 1 = the bucket the process started in, partial),
    // kept 14 days by a sliced trim of its own (never by the trades trim); when each story started and saw its first
    // buyers; a snapshot per story every 5 minutes with what followed 1 h and 6 h later and how many of those buckets the
    // server saw whole (`cov_1h` / `cov_6h`, added when absent; kept 90 days); per coin per UTC day
    // ('YYYY-MM-DD') its high, low and close USD price, buyers, buys, trades and volume (never trimmed); and per
    // pre-registered event (server/prereg/events.json) the buyers of its matching coins per 5 minutes (never trimmed).
    // `name_hours`, `name_counts`, `wave_launches`, `waves`, `wave_coins`, `wave_cands`, `wave_hours` and `wave_tests`
    // (name counts, lib/name-counts.mjs, and the launch ring, lib/launch-ring.mjs; the wave rows are no longer written)
    // are new tables only too: per closed hour the launches, distinct creators and whether the hour was seen whole, and
    // per clean hour each name feature's creators, launches and whole-word carriers (the 30-day baseline and the known-
    // token vocabulary; kept WAVES_KEEP_DAYS); every launch with its features as counted, when it arrived and which
    // baseline split it (kept 26 h, for restarts); every wave formed with each input of its test (n, contexts, expected
    // count, the baseline's prior for the feature, tail, window, rules version) and its hourly state; every coin that
    // became a candidate of a wave with its home (set once: reason lexical, post, tag or buyers; pending; unconfirmed);
    // every candidacy and association of a coin with a wave, a home or not (wave_cands: how 'w'/'p'/'s'/'y', 'companion',
    // 'post-x'); and near misses. All kept 90 days. Written in small buffered transactions, never one per launch. A
    // rules-version change (kv waveRulesV) empties waves, wave_coins, wave_cands and wave_hours (wavesRulesReset).
    if (!this.db.prepare("PRAGMA table_info(launch_flow)").all().some((c) => c.name === "sniped"))this.db.exec("ALTER TABLE launch_flow ADD COLUMN sniped REAL");
    if (!this.db.prepare("PRAGMA table_info(chart_samples)").all().some((c) => c.name === "retry_ext")) this.db.exec("ALTER TABLE chart_samples ADD COLUMN retry_ext INTEGER NOT NULL DEFAULT 0");
    if (!this.db.prepare("PRAGMA table_info(chart_history)").all().some((c) => c.name === "mig_at")) this.db.exec("ALTER TABLE chart_history ADD COLUMN mig_at INTEGER");
    if (!this.db.prepare("PRAGMA table_info(post_lines)").all().some((c) => c.name === "coin")) this.db.exec("ALTER TABLE post_lines ADD COLUMN coin TEXT"); // a table made before the column was in its CREATE
    // `post_lines.source`, `quoted_id`, `chain_id` and `chips` (line rules version 3: the quoted post a line drew on and
    // the chips the server set) are added when absent; NULL in rows from before, which the new rules version deletes anyway.
    // `post_lines.keys` (the key phrases, Nov 27) the same way, without a new rules version: NULL in older rows, which
    // keep their lines and simply have no keys.
    // `post_links` (what a starting post's link leads to) is a new table only.
    // `post_links.url` (STORY_INDEX, Dec 17): an article's or website's address as a label (host + path + query, no utm_*
    // parameters, no fragment, at most 300 characters; lib/xposts.mjs classifyTarget), never fetched. Added NULL in older
    // rows (a metadata-only ALTER); written for every link read from then on, whatever STORY_INDEX is.
    if (!this.db.prepare("PRAGMA table_info(post_links)").all().some((c) => c.name === "url")) this.db.exec("ALTER TABLE post_links ADD COLUMN url TEXT");
    { const lineCols = this.db.prepare("PRAGMA table_info(post_lines)").all(); for (const c of ["source", "quoted_id", "chain_id", "chips", "keys"]) if (!lineCols.some((x) => x.name === c)) this.db.exec(`ALTER TABLE post_lines ADD COLUMN ${c} TEXT`); if (!lineCols.some((x) => x.name === "rules_v")) this.db.exec("ALTER TABLE post_lines ADD COLUMN rules_v INTEGER"); }
    // `post_lines.rules_v` (Dec 4, lib/post-lines.mjs LINE_RULES_VERSION 4): added NULL in older rows (version 3), which
    // keep their lines; no rows are rewritten (a metadata-only ALTER, instant on the live table).
    // `coin_tags.topics` and `topics_v` (TOPIC_TAGS, Dec 4, lib/topics.mjs; docs/THEME-CARDS-SPEC.md Stage 1): the coin's
    // topic tags as a JSON array (`["hanukkah","jewish"]`, `[]` when its read said nothing) and the topic rules they were
    // asked under (TOPICS_VERSION; 0 = never asked); added NULL and 0 in older rows (metadata-only ALTERs, no row
    // rewritten), and written only with the switch on. No rules-version change: narratives and tags stay.
    { const tagCols = this.db.prepare("PRAGMA table_info(coin_tags)").all(); for (const c of ["bare", "had_img", "line_v", "refs_v", "quick", "quorum", "topics_v"]) if (!tagCols.some((x) => x.name === c)) this.db.exec(`ALTER TABLE coin_tags ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`); for (const c of ["line", "pend", "topics"]) if (!tagCols.some((x) => x.name === c)) this.db.exec(`ALTER TABLE coin_tags ADD COLUMN ${c} TEXT`); if (!tagCols.some((x) => x.name === "filed_at")) this.db.exec("ALTER TABLE coin_tags ADD COLUMN filed_at INTEGER"); }
    // `coin_tags.filed_at` (NARRATIVE_UPDATES=on only, docs/STORY-UPDATES-SPEC.md 1): when a quorum agreement filed the coin
    // (tagFiledSet), which is later than its first read's tagged_at; the story updates' rebuild times a filing by it (else
    // by tagged_at, the filing time of every other path). NULL in every row while the setting is off; a later tagSet
    // (INSERT OR REPLACE) clears it, its tagged_at being that filing's time.
    if (!this.db.prepare("PRAGMA table_info(narratives)").all().some((c) => c.name === "retitled")) this.db.exec("ALTER TABLE narratives ADD COLUMN retitled INTEGER NOT NULL DEFAULT 0");
    // `narratives.kind` / `about` / `kind_at` (NARRATIVE_KIND, docs/NARRATIVE-PROFILES-SPEC.md 2): what the story is
    // about (lib/narrtags.mjs NARR_KINDS) and its short name, set once; NULL in older rows (filled on their next coin).
    // `narratives.live_at` (NARRATIVE_LIVE, docs/STORY-CONTINUE-SPEC.md stage 1): when a coin of the story was last
    // listed on Discover (narrLive, at most once a minute); NULL in older rows and in every row while the setting is off.
    // `narratives.merged_into` (docs/STORY-UPDATES-SPEC.md 3, the owner's merge script only): the narrative this one was
    // merged into (narrMerge); NULL in every row no merge touched. A merged row stays as an alias of its key.
    { const nCols = this.db.prepare("PRAGMA table_info(narratives)").all(); for (const [c, t] of [["kind", "TEXT"], ["about", "TEXT"], ["kind_at", "INTEGER"], ["live_at", "INTEGER"], ["merged_into", "INTEGER"]]) if (!nCols.some((x) => x.name === c)) this.db.exec(`ALTER TABLE narratives ADD COLUMN ${c} ${t}`); }
    const calibCols = this.db.prepare("PRAGMA table_info(calib)").all();
    for (const c of ["cov_1h", "cov_6h"]) if (!calibCols.some((x) => x.name === c)) this.db.exec(`ALTER TABLE calib ADD COLUMN ${c} INTEGER`);
    // calib keyed time first (Nov 23 2026; it was story first): a close writes ~300 snapshots of one bucket time and fills
    // ~300 outcomes of one or two bucket times, which key-first spread over one page per story (~250-280 WAL pages a
    // commit on a copy of the live rows; time first, ~20), about 750 fewer pages a close, so the close brings on fewer
    // WAL checkpoints. Rebuilt once, in one transaction; the time index it needed goes.
    const calibFirst = calibCols.find((c) => c.pk === 1)?.name;
    if (this.rebuild && calibFirst !== "t") {
      const cols = "story_key, t, phase, multiple, buyers5m, hour_buyers, leader_mint, leader_price_usd, story_buy_usd, buyers_1h, price_1h, filled_1h, buyers_6h, price_6h, filled_6h, cov_1h, cov_6h";
      this.db.exec("BEGIN");
      try {
        this.db.exec(`CREATE TABLE calib_new (${CALIB_COLS}, PRIMARY KEY (t, story_key)) WITHOUT ROWID; INSERT INTO calib_new (${cols}) SELECT ${cols} FROM calib; DROP TABLE calib; ALTER TABLE calib_new RENAME TO calib; ${CALIB_INDEXES}`);
        this.db.exec("COMMIT");
      } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* none open */ } throw e; }
    }
    if (this.rebuild || calibFirst === "t") this.db.exec("DROP INDEX IF EXISTS calib_t"); // a story-first table still needs it (its trim)
    // `tag_links.v` (Dec 5, lib/themes.mjs PICK_VERSION 2): the Pick version a row was asked under; rows from before are
    // version 1. Added when absent (metadata-only), then, the server only, the small table is rebuilt once in one
    // transaction with v in its key, so a re-ask under a new version keeps the older row for review. A script (rebuild
    // off) gets the column only: its writes replace the row of the same (a, b, kind), whatever its version.
    {
      const tl = this.db.prepare("PRAGMA table_info(tag_links)").all();
      if (!tl.some((c) => c.name === "v")) this.db.exec("ALTER TABLE tag_links ADD COLUMN v INTEGER NOT NULL DEFAULT 1");
      if (this.rebuild && !(tl.find((c) => c.name === "v")?.pk > 0)) {
        this.db.exec("BEGIN");
        try {
          this.db.exec(`CREATE TABLE tag_links_new (a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL, verdict TEXT NOT NULL, at INTEGER NOT NULL, v INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (a, b, kind, v)) WITHOUT ROWID;
            INSERT INTO tag_links_new (a, b, kind, verdict, at, v) SELECT a, b, kind, verdict, at, v FROM tag_links; DROP TABLE tag_links; ALTER TABLE tag_links_new RENAME TO tag_links;
            CREATE INDEX IF NOT EXISTS tag_links_at ON tag_links(at);`);
          this.db.exec("COMMIT");
        } catch (e) { try { this.db.exec("ROLLBACK"); } catch { /* none open */ } throw e; }
      }
    }
    if (current < SCHEMA_VERSION) this.db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  }

  #prepare() {
    const p = (sql) => this.db.prepare(sql);
    this.q = {
      kvGet: p("SELECT value FROM kv WHERE key = ?"),
      kvSet: p("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)"),
      bfGet: p("SELECT value FROM backfill_state WHERE key = ?"),
      bfSet: p("INSERT OR REPLACE INTO backfill_state (key, value) VALUES (?, ?)"),
      bfAll: p("SELECT key, value FROM backfill_state"),
      mintUpsert: p(`INSERT INTO mints (mint, decimals, token_program, supply, name, symbol, uri, onchain_at) VALUES (@mint, @decimals, @tokenProgram, @supply, @name, @symbol, @uri, @onchainAt)
        ON CONFLICT(mint) DO UPDATE SET decimals = COALESCE(excluded.decimals, decimals), token_program = COALESCE(excluded.token_program, token_program), supply = COALESCE(excluded.supply, supply),
        name = COALESCE(excluded.name, name), symbol = COALESCE(excluded.symbol, symbol), uri = COALESCE(excluded.uri, uri), onchain_at = MAX(excluded.onchain_at, onchain_at)`),
      mintsAll: p("SELECT * FROM mints"),
      coinUpsert: p(`INSERT INTO coins (mint, curve, depth, quote_mint, creator, tracked, vtr, vqr, rtr, rqr, supply, ivqr, complete, migrated, mayhem, holder_reward, creator_fee_bps,
          pool, pool_base_vault, pool_quote_vault, pool_base, pool_quote, pool_vquote, created_at, created_slot, created_probe, shares, shares_at, refreshed_at, updated_at, fee_paid, launcher, created_before)
        VALUES (@mint, @curve, @depth, @quoteMint, @creator, @tracked, @vtr, @vqr, @rtr, @rqr, @supply, @ivqr, @complete, @migrated, @mayhem, @holderReward, @creatorFeeBps,
          @pool, @poolBaseVault, @poolQuoteVault, @poolBase, @poolQuote, @poolVirtualQuote, @createdAt, @createdSlot, @createdProbe, @shares, @sharesAt, @refreshedAt, @updatedAt, @feePaid, @launcher, @createdBefore)
        ON CONFLICT(mint) DO UPDATE SET curve = excluded.curve, depth = excluded.depth, quote_mint = excluded.quote_mint, creator = excluded.creator, tracked = MAX(excluded.tracked, tracked),
          vtr = excluded.vtr, vqr = excluded.vqr, rtr = excluded.rtr, rqr = excluded.rqr, supply = excluded.supply, ivqr = excluded.ivqr,
          complete = excluded.complete, migrated = excluded.migrated, mayhem = excluded.mayhem, holder_reward = excluded.holder_reward, creator_fee_bps = excluded.creator_fee_bps,
          pool = excluded.pool, pool_base_vault = excluded.pool_base_vault, pool_quote_vault = excluded.pool_quote_vault, pool_base = excluded.pool_base, pool_quote = excluded.pool_quote, pool_vquote = excluded.pool_vquote,
          created_at = COALESCE(excluded.created_at, created_at), created_slot = COALESCE(excluded.created_slot, created_slot), created_probe = MAX(excluded.created_probe, created_probe),
          shares = COALESCE(excluded.shares, shares), shares_at = MAX(excluded.shares_at, shares_at), refreshed_at = excluded.refreshed_at, updated_at = excluded.updated_at,
          fee_paid = COALESCE(excluded.fee_paid, fee_paid), launcher = COALESCE(excluded.launcher, launcher), created_before = COALESCE(excluded.created_before, created_before)`),
      coinsAll: p("SELECT * FROM coins"),
      coinTouch: p("UPDATE coins SET updated_at = ? WHERE mint = ? AND updated_at < ?"),
      coinRefreshed: p("UPDATE coins SET refreshed_at = ? WHERE mint = ?"),
      tradeInsert: p(`INSERT OR IGNORE INTO trades (sig, mint, idx, slot, time, is_buy, user, base_amount, quote_amount, price_quote, price_usd, value_usd)
        VALUES (@sig, @mint, @idx, @slot, @time, @isBuy, @user, @baseAmount, @quoteAmount, @priceQuote, @priceUsd, @valueUsd)`),
      tradeTrim: p("DELETE FROM trades WHERE mint = ? AND rowid NOT IN (SELECT rowid FROM trades WHERE mint = ? ORDER BY time DESC, rowid DESC LIMIT ?)"),
      tradeTrimOld: p("DELETE FROM trades WHERE mint = ?1 AND time < ?2 AND rowid NOT IN (SELECT rowid FROM trades WHERE mint = ?1 ORDER BY time DESC, rowid DESC LIMIT ?3)"),
      trimNth: p("SELECT time, rowid AS id FROM trades WHERE mint = ? ORDER BY time DESC, rowid DESC LIMIT 1 OFFSET ?"),
      trimRows: p("SELECT rowid AS id FROM trades WHERE mint = ? AND time <= ? AND (time, rowid) < (?, ?) ORDER BY time, rowid LIMIT ?"),
      trimDrop: p("DELETE FROM trades WHERE rowid = ?"),
      tradeCount: p("SELECT COUNT(*) AS n FROM trades WHERE mint = ?"),
      // A trade's place: time (1 s), then its slot (rows read back later by the gap fill, lib/trade-fill.mjs, can be stored
      // after live rows of the same second, or a child's after the rest of its own), then the rowid (the arrival order).
      tradesFor: p("SELECT * FROM trades WHERE mint = ? ORDER BY time DESC, slot DESC, rowid DESC LIMIT ?"),
      tradesSince: p("SELECT * FROM trades WHERE mint = ? AND time >= ? ORDER BY time ASC, slot ASC, rowid ASC"),
      // An older page of the coin page's chart (/api/candles before=): [from, to), and the newest trade below a page.
      tradesRange: p("SELECT * FROM trades WHERE mint = ? AND time >= ? AND time < ? ORDER BY time ASC, slot ASC, rowid ASC"),
      tradeTimeBefore: p("SELECT MAX(time) AS t FROM trades WHERE mint = ? AND time < ?"),
      tradesWindow: p("SELECT mint, slot, time, is_buy, value_usd, price_usd, user, base_amount FROM trades WHERE time >= ? ORDER BY time, rowid"),
      // A launcher's own buys and sells of its coin in a time range (lib/wakeups.mjs: "the creator sold its buy within 10 min").
      // The (mint, time) index narrows the rows; amounts are u64 strings, summed as REAL (a ratio needs no more precision).
      creatorFlow: p("SELECT is_buy, SUM(CAST(base_amount AS REAL)) AS amt FROM trades WHERE mint = ? AND time >= ? AND time < ? AND user = ? GROUP BY is_buy"),
      tradeFirstTime: p("SELECT MIN(time) AS t FROM trades WHERE mint = ?"),
      // The newest stored USD price of a mint (lib/wakeups.mjs: a coin the model prices in its parent only); (mint, time) index, newest first.
      lastPriceUsd: p("SELECT price_usd FROM trades WHERE mint = ? AND price_usd > 0 ORDER BY time DESC LIMIT 1"),
      launchFlowGet: p("SELECT bought, sold, created_at, sniped FROM launch_flow WHERE mint = ?"),
      sniperFlow: p("SELECT COALESCE(SUM(CAST(base_amount AS REAL)), 0) AS amt FROM trades WHERE mint = ?1 AND time >= ?2 AND time <= ?3 AND is_buy = 1 AND user != ?4 AND (time <= ?5 OR slot = ?6)"),
      // Wave cards' topic hours (lib/wave-cards.mjs): insert-only, the first write of an hour wins; trimmed oldest first in chunks.
      topicHourPut: p("INSERT OR IGNORE INTO topic_hours (hour, tag, coins, deployers, page_coins) VALUES (?, ?, ?, ?, ?)"),
      topicHoursAt: p("SELECT tag, coins, deployers, page_coins FROM topic_hours WHERE hour = ?"),
      topicHoursTrim: p("DELETE FROM topic_hours WHERE (hour, tag) IN (SELECT hour, tag FROM topic_hours WHERE hour < ? ORDER BY hour LIMIT ?)"),
      // Themes' tag links (lib/themes.mjs): one row per (a, b, kind), the newest verdict wins; read by age; trimmed by age.
      tagLinkPut: p("INSERT OR REPLACE INTO tag_links (a, b, kind, verdict, at, v) VALUES (?, ?, ?, ?, ?, ?)"),
      tagLinksSince: p("SELECT a, b, kind, verdict, at, v FROM tag_links WHERE at >= ?"),
      tagLinksTrim: p("DELETE FROM tag_links WHERE at < ?"),
      storyGatePut: p("INSERT OR IGNORE INTO story_gate (story_key, hour, at, mode, title, buyers, lift, inflow_sol, coins5, word, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
      // Story events (lib/story-events.mjs): one upsert per dirty row, batched; restore by updated_at; trim in chunks.
      storyEventPut: p(`INSERT INTO story_events (subject_key, started_at, subject, first_seen, first_burst_at, burst_creators, words_at, words_kind, sourced_at, source_handle, source_post_id, source_label, news_type, withdrawn_at, mode, updated_at, evidence)
        VALUES (:key, :startedAt, :subject, :firstSeen, :burstAt, :burstCreators, :wordsAt, :wordsKind, :sourcedAt, :sourceHandle, :sourcePostId, :sourceLabel, :newsType, :withdrawnAt, :mode, :updatedAt, :evidence)
        ON CONFLICT (subject_key, started_at) DO UPDATE SET subject = excluded.subject, first_seen = excluded.first_seen, first_burst_at = excluded.first_burst_at, burst_creators = excluded.burst_creators,
        words_at = excluded.words_at, words_kind = excluded.words_kind, sourced_at = excluded.sourced_at, source_handle = excluded.source_handle, source_post_id = excluded.source_post_id,
        source_label = excluded.source_label, news_type = excluded.news_type, withdrawn_at = excluded.withdrawn_at, mode = excluded.mode, updated_at = excluded.updated_at, evidence = excluded.evidence`),
      storyEventsRecent: p("SELECT * FROM story_events WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT ?"),
      storyEventsTrim: p("DELETE FROM story_events WHERE (subject_key, started_at) IN (SELECT subject_key, started_at FROM story_events WHERE updated_at < ? ORDER BY updated_at LIMIT ?)"),
      // Event timing records (lib/event-times.mjs): once (insert or ignore), max (peaks only rise), min (first buyers only earlier)
      eventTimeOnce: p("INSERT OR IGNORE INTO event_times (subject_key, started_at, what, ref, t, value, info, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
      eventTimeMax: p(`INSERT INTO event_times (subject_key, started_at, what, ref, t, value, info, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (subject_key, started_at, what, ref) DO UPDATE SET t = excluded.t, value = excluded.value, info = excluded.info, at = excluded.at WHERE excluded.value > COALESCE(event_times.value, -1e308)`),
      eventTimeMin: p(`INSERT INTO event_times (subject_key, started_at, what, ref, t, value, info, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (subject_key, started_at, what, ref) DO UPDATE SET t = excluded.t, value = excluded.value, info = excluded.info, at = excluded.at
        WHERE excluded.t < COALESCE(event_times.t, 1e308) OR (excluded.t = event_times.t AND excluded.value > COALESCE(event_times.value, -1e308))`),
      eventCoinPut: p("INSERT OR IGNORE INTO event_coins (subject_key, started_at, mint, t, how, narrative_id, post_id, unit, fold, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
      eventTimesOf: p("SELECT what, ref, t, value, info, at FROM event_times WHERE subject_key = ? AND started_at = ?"),
      eventCoinsOf: p("SELECT mint, t, how, narrative_id, post_id, unit, fold, at FROM event_coins WHERE subject_key = ? AND started_at = ?"),
      // by the row's started_at (event_times_started / event_coins_started): a row's records go together
      eventTimesTrim: p("DELETE FROM event_times WHERE (subject_key, started_at, what, ref) IN (SELECT subject_key, started_at, what, ref FROM event_times WHERE started_at < ? ORDER BY started_at LIMIT ?)"),
      eventCoinsTrim: p("DELETE FROM event_coins WHERE (subject_key, started_at, mint) IN (SELECT subject_key, started_at, mint FROM event_coins WHERE started_at < ? ORDER BY started_at LIMIT ?)"),
      storyGateRecent: p("SELECT story_key, hour, at, mode, title, buyers, lift, inflow_sol, coins5, word, why FROM story_gate WHERE at >= ? ORDER BY at DESC LIMIT ?"),
      storyGateIn: p("SELECT story_key, at, title, buyers, lift, inflow_sol, coins5, word FROM story_gate WHERE at >= ? AND at < ? ORDER BY at LIMIT ?"),
      trendGateIn: p("SELECT mint, at, created_at, outcome, symbol, mcap_usd FROM trend_gate WHERE at >= ? AND at < ? AND outcome <> 'early' ORDER BY at LIMIT ?"),
      trendGatePut: p("INSERT OR IGNORE INTO trend_gate (mint, at, created_at, outcome, symbol, name, mcap_usd, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
      trendGateRecent: p("SELECT mint, at, created_at, outcome, symbol, name, mcap_usd, why FROM trend_gate WHERE at >= ? ORDER BY at DESC LIMIT ?"),
      trendGatePromoted: p("SELECT mint FROM trend_gate WHERE outcome IN ('promoted', 'missed')"),
      trendGateOutcome: p("SELECT outcome FROM trend_gate WHERE mint = ?"),
      trendGateEarly: p("SELECT mint FROM trend_gate WHERE outcome = 'early'"),
      trendGateConfirm: p("UPDATE trend_gate SET outcome = 'promoted', at = ?, mcap_usd = ?, why = ? WHERE mint = ? AND outcome = 'early'"),
      // TREND_REJUDGE: a launch recorded capped (or shadow) that a later burst let in
      trendGateRedo: p("UPDATE trend_gate SET outcome = ?, at = ?, mcap_usd = ?, why = ? WHERE mint = ? AND outcome IN ('capped', 'shadow')"),
      trendGateCounts: p("SELECT outcome, count(*) n FROM trend_gate GROUP BY outcome"),
      // The first whole record wins: a late print in a coin's window seen after it was written must not replace it.
      launchFlowPut: p("INSERT OR IGNORE INTO launch_flow (mint, bought, sold, created_at, sniped) VALUES (?, ?, ?, ?, ?)"),
      vol24: p("SELECT COUNT(*) AS n, COALESCE(SUM(value_usd), 0) AS usd FROM trades WHERE mint = ? AND time >= ?"),
      vol24All: p("SELECT mint, COUNT(*) AS n, COALESCE(SUM(value_usd), 0) AS usd FROM trades WHERE time >= ? GROUP BY mint"),
      metaGet: p("SELECT * FROM meta WHERE uri = ?"),
      metaAll: p("SELECT * FROM meta"),
      metaSet: p(`INSERT OR REPLACE INTO meta (uri, image, description, twitter, telegram, website, fetched_at, ok, error, attempts, dead_streak) VALUES (@uri, @image, @description, @twitter, @telegram, @website, @fetchedAt, @ok, @error, @attempts, @deadStreak)`),
      bfCurveUpsert: p(`INSERT INTO backfill_curves (curve, depth, quote_mint, data, graduated, rq) VALUES (@curve, @depth, @quoteMint, @data, @graduated, @rq)
        ON CONFLICT(curve) DO UPDATE SET depth = excluded.depth, quote_mint = excluded.quote_mint, data = excluded.data, graduated = excluded.graduated, rq = excluded.rq`),
      bfCurvePending: p("SELECT curve, depth, quote_mint, data FROM backfill_curves WHERE resolved_at = 0 AND error IS NULL ORDER BY graduated DESC, rq DESC, depth DESC LIMIT ?"),
      bfCurveResolve: p("UPDATE backfill_curves SET mint = ?, resolved_at = ?, error = NULL WHERE curve = ?"),
      bfCurveFail: p("UPDATE backfill_curves SET error = ?, resolved_at = ? WHERE curve = ?"),
      bfCurveStats: p("SELECT COUNT(*) AS total, SUM(resolved_at > 0 AND error IS NULL) AS resolved, SUM(error IS NOT NULL) AS failed FROM backfill_curves"),
      bfCurveByKey: p("SELECT curve, depth, quote_mint, data, mint, resolved_at FROM backfill_curves WHERE curve = ?"),
      bfCurveState: p("SELECT resolved_at > 0 AND error IS NULL AS resolved, error IS NOT NULL AS failed FROM backfill_curves WHERE curve = ?"),
      bfCurvesUnresolvedKeys: p("SELECT curve FROM backfill_curves WHERE resolved_at = 0"),
      uploadInsert: p("INSERT OR IGNORE INTO uploads (name, kind, pair, ip, bytes, at) VALUES (@name, @kind, @pair, @ip, @bytes, @at)"),
      uploadStale: p("SELECT name, kind, pair, at FROM uploads WHERE at < ? ORDER BY at ASC LIMIT ?"),
      uploadDelete: p("DELETE FROM uploads WHERE name = ?"),
      uploadPairCount: p("SELECT COUNT(*) AS n FROM uploads WHERE kind = 'json' AND pair = ?"),
      uploadCount: p("SELECT COUNT(*) AS n FROM uploads"),
      priceBefore: p("SELECT price_quote, price_usd, time FROM trades WHERE mint = ? AND time <= ? ORDER BY time DESC, slot DESC, rowid DESC LIMIT 1"),
      priceAfter: p("SELECT price_quote, price_usd, time FROM trades WHERE mint = ? AND time > ? ORDER BY time ASC, slot ASC, rowid ASC LIMIT 1"),
      usdPriceBefore: p("SELECT price_usd, time FROM trades WHERE mint = ? AND time <= ? AND price_usd IS NOT NULL ORDER BY time DESC, slot DESC, rowid DESC LIMIT 1"),
      // The trade gap fill (lib/trade-fill.mjs): whether a signature is stored (a primary-key prefix), the listing's anchor,
      // a count that stops at its cap, and the bounds of what the mint's retention keeps.
      tradeHas: p("SELECT 1 AS x FROM trades WHERE sig = ? AND mint = ? LIMIT 1"),
      tradeAfter: p("SELECT sig, time FROM trades WHERE mint = ? AND time > ? ORDER BY time ASC, slot ASC, rowid ASC LIMIT 1"),
      tradesBetween: p("SELECT COUNT(*) AS n FROM (SELECT 1 FROM trades WHERE mint = ? AND time > ? AND time <= ? LIMIT ?)"),
      tradeOldest: p("SELECT MIN(time) AS t FROM trades WHERE mint = ?"),
      tradeNth: p("SELECT time FROM trades WHERE mint = ? ORDER BY time DESC, rowid DESC LIMIT 1 OFFSET ?"),
      fillCoinGet: p("SELECT * FROM fill_coins WHERE mint = ?"),
      fillCoinSet: p("INSERT OR REPLACE INTO fill_coins (mint, done, whole, partial, day, calls, rows, unread, cut, at) VALUES (@mint, @done, @whole, @partial, @day, @calls, @rows, @unread, @cut, @at)"),
      fillCoinsPrune: p("DELETE FROM fill_coins WHERE at < ?"),
      // The chart history (lib/chart-history.mjs). The kept key (?2-?4: the SOL/USD reference row) survives both prunes
      // while a samples row was written since ?1 (?4 '' keeps nothing).
      histGet: p("SELECT * FROM chart_history WHERE mint = ? AND res = ? AND unit = ?"),
      histSet: p(`INSERT OR REPLACE INTO chart_history (mint, res, unit, state, pools, cov_from, cov_to, fetched_at, asked_at, data, mig_at)
        VALUES (@mint, @res, @unit, @state, @pools, @covFrom, @covTo, @fetchedAt, @askedAt, @data, @migAt)`),
      histTouch: p("UPDATE chart_history SET asked_at = ?1 WHERE mint = ?2 AND res = ?3 AND unit = ?4 AND asked_at < ?1"),
      histPruneOld: p(`DELETE FROM chart_history WHERE asked_at < ?1
        AND NOT (mint = ?2 AND res = ?3 AND unit = ?4 AND EXISTS (SELECT 1 FROM chart_samples WHERE at >= ?1))`),
      histPruneOver: p(`DELETE FROM chart_history WHERE (mint, res, unit) IN (SELECT mint, res, unit FROM chart_history
        WHERE NOT (mint = ?2 AND res = ?3 AND unit = ?4 AND EXISTS (SELECT 1 FROM chart_samples WHERE at >= ?1)) ORDER BY asked_at ASC LIMIT ?5)`),
      histCount: p("SELECT COUNT(*) AS n FROM chart_history"),
      // The linked posts' texts (lib/xposts.mjs).
      xpostGet: p("SELECT * FROM x_posts WHERE id = ?"),
      xpostSet: p(`INSERT OR REPLACE INTO x_posts (id, state, handle, text, flagged, fetched_at, asked_at, recheck_at)
        VALUES (@id, @state, @handle, @text, @flagged, @fetchedAt, @askedAt, @recheckAt)`),
      xpostDel: p("DELETE FROM x_posts WHERE id = ?"),
      xpostTouch: p("UPDATE x_posts SET asked_at = ?1 WHERE id = ?2 AND asked_at < ?1"),
      xpostPruneOld: p("DELETE FROM x_posts WHERE asked_at < ?"),
      xpostPruneOver: p("DELETE FROM x_posts WHERE id IN (SELECT id FROM x_posts ORDER BY asked_at ASC, id ASC LIMIT ?)"),
      xpostCount: p("SELECT COUNT(*) AS n FROM x_posts"),
      // What a starting post's link leads to (lib/xposts.mjs).
      linkGet: p("SELECT post_id, to_kind, to_post_id, host, tries, next_try_at, at, url FROM post_links WHERE post_id = ?"),
      linkSet: p(`INSERT OR REPLACE INTO post_links (post_id, to_kind, to_post_id, host, tries, next_try_at, at, url)
        VALUES (:postId, :kind, :toId, :host, :tries, :nextTryAt, :at, :url)`),
      linkPrune: p("DELETE FROM post_links WHERE post_id NOT IN (SELECT id FROM x_posts)"),
      linkCount: p("SELECT COUNT(*) AS n FROM post_links"),
      // What coins' linked websites say (lib/site-meta.mjs).
      siteGet: p("SELECT url, host, state, text, title, site_name, fetched_at, tries, next_at FROM site_meta WHERE url = ?"),
      siteSet: p(`INSERT OR REPLACE INTO site_meta (url, host, state, text, title, site_name, fetched_at, tries, next_at)
        VALUES (:url, :host, :state, :text, :title, :siteName, :fetchedAt, :tries, :nextAt)`),
      sitePruneOld: p("DELETE FROM site_meta WHERE fetched_at < ?"),
      sitePruneOver: p("DELETE FROM site_meta WHERE url IN (SELECT url FROM site_meta ORDER BY fetched_at ASC, url ASC LIMIT ?)"),
      siteCount: p("SELECT COUNT(*) AS n FROM site_meta"),
      siteCounts: p("SELECT state, COUNT(*) AS n FROM site_meta GROUP BY state"),
      // The narrative tags (lib/narrtags.mjs).
      // a merged narrative (merged_into, narrMerge) is never offered nor indexed: its key leads to the survivor (narrByKey)
      narrRecent: p("SELECT id, title, theme, kind, about FROM narratives WHERE merged_into IS NULL ORDER BY last_seen_at DESC, id DESC LIMIT ?"),
      narrRecentLive: p("SELECT id, title, theme, kind, about FROM narratives WHERE merged_into IS NULL ORDER BY MAX(last_seen_at, COALESCE(live_at, 0)) DESC, id DESC LIMIT ?"),
      narrLive: p("UPDATE narratives SET live_at = ?1 WHERE id = ?2 AND (live_at IS NULL OR live_at < ?1)"),
      narrAll: p("SELECT id, title, kind, about, created_at, last_seen_at, live_at, kind_at FROM narratives WHERE merged_into IS NULL ORDER BY id"),
      storyJoinPut: p("INSERT INTO story_joins (mint, rule, at, to_id, from_id, title, about, units, applied, precedent) VALUES (:mint, :rule, :at, :to_id, :from_id, :title, :about, :units, :applied, :precedent) ON CONFLICT(mint, rule) DO UPDATE SET at = excluded.at, to_id = excluded.to_id, from_id = excluded.from_id, title = excluded.title, about = excluded.about, units = excluded.units, applied = excluded.applied, precedent = excluded.precedent"),
      storyJoinsRecent: p("SELECT mint, rule, at, to_id, from_id, title, about, units, applied, precedent FROM story_joins WHERE at >= ? ORDER BY at DESC LIMIT ?"),
      storyJoinsTrim: p("DELETE FROM story_joins WHERE at < ?"),
      // the NameBook's start (lib/subject-join.mjs): coins launched since ? (coins_created) with a stored narrative
      nameBookRows: p(`SELECT c.mint AS mint, c.creator AS creator, c.created_at AS created_at, m.name AS name, m.symbol AS symbol, t.narrative_id AS narrative_id, COALESCE(t.filed_at, t.tagged_at) AS at
        FROM coins c JOIN coin_tags t ON t.mint = c.mint LEFT JOIN mints m ON m.mint = c.mint WHERE c.created_at > ?`),
      narrGet: p("SELECT id, title, theme, kind, about FROM narratives WHERE id = ?"),
      narrByKey: p("SELECT id, title, theme, kind, about, merged_into FROM narratives WHERE key = ?"),
      narrSeen: p("SELECT last_seen_at FROM narratives WHERE id = ?"),
      narrAdd: p("INSERT INTO narratives (title, theme, key, created_at, last_seen_at, kind, about, kind_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
      narrKindSet: p("UPDATE narratives SET kind = ?, about = ?, kind_at = ? WHERE id = ? AND kind IS NULL"),
      narrTouch: p("UPDATE narratives SET last_seen_at = ?1 WHERE id = ?2 AND last_seen_at < ?1"),
      narrCount: p("SELECT COUNT(*) AS n FROM narratives"),
      narrRetitled: p("SELECT retitled FROM narratives WHERE id = ?"),
      narrRetitle: p("UPDATE narratives SET title = ?, key = ?, retitled = 1 WHERE id = ? AND retitled = 0"),
      narrTagged: p("SELECT COUNT(*) AS n FROM coin_tags WHERE narrative_id = ?"),
      // JOIN_OVERRIDE (lib/join-override.mjs): same-named coins filed under one story (coin_tags_narrative index, then the mint row)
      tagSameNameIn: p("SELECT COUNT(*) AS n FROM coin_tags t JOIN mints m ON m.mint = t.mint WHERE t.narrative_id = ? AND lower(trim(m.name)) = lower(?) AND t.mint <> ?"),
      narrWipe: p("DELETE FROM narratives"),
      tagWipe: p("DELETE FROM coin_tags"),
      tagGet: p("SELECT mint, narrative_id, tagged_at, model, asks, had_post, bare, had_img, line, line_v, refs_v, quick, quorum, pend, topics, topics_v FROM coin_tags WHERE mint = ?"),
      tagSet: p(`INSERT OR REPLACE INTO coin_tags (mint, narrative_id, tagged_at, model, asks, had_post, bare, had_img, line, line_v, refs_v, quick, quorum, pend, topics, topics_v)
        VALUES (:mint, :narrativeId, :at, :model, :asks, :hadPost, :bare, :hadImg, :line, :lineV, :refsV, :quick, :quorum, :pend, :topics, :topicsV)`),
      // TOPIC_TAGS (lib/topics.mjs): only the topic tags of a stored answer (a re-read, the topics-only re-ask)
      tagTopicsSet: p("UPDATE coin_tags SET topics = :topics, topics_v = :topicsV WHERE mint = :mint"),
      tagQuorumSet: p("UPDATE coin_tags SET narrative_id = :narrativeId, quorum = :quorum, pend = :pend WHERE mint = :mint"),
      tagFiledSet: p("UPDATE coin_tags SET filed_at = :at WHERE mint = :mint"),
      // NARRATIVE_TIMING (lib/tag-timing.mjs): every field written once, the first value wins
      tagTimingPut: p("INSERT INTO tag_timing (mint, at, b5_at, b10_at, offered_at, offer, had_meta, first_sent, first_done, first_n, first_model, second_sent, second_done, second_n, outcome, careful_sent, careful_done, filed_at, shown_at) VALUES (:mint, :at, :b5_at, :b10_at, :offered_at, :offer, :had_meta, :first_sent, :first_done, :first_n, :first_model, :second_sent, :second_done, :second_n, :outcome, :careful_sent, :careful_done, :filed_at, :shown_at) ON CONFLICT(mint) DO UPDATE SET b5_at = COALESCE(b5_at, excluded.b5_at), b10_at = COALESCE(b10_at, excluded.b10_at), offered_at = COALESCE(offered_at, excluded.offered_at), offer = COALESCE(offer, excluded.offer), had_meta = COALESCE(had_meta, excluded.had_meta), first_sent = COALESCE(first_sent, excluded.first_sent), first_done = COALESCE(first_done, excluded.first_done), first_n = COALESCE(first_n, excluded.first_n), first_model = COALESCE(first_model, excluded.first_model), second_sent = COALESCE(second_sent, excluded.second_sent), second_done = COALESCE(second_done, excluded.second_done), second_n = COALESCE(second_n, excluded.second_n), outcome = COALESCE(outcome, excluded.outcome), careful_sent = COALESCE(careful_sent, excluded.careful_sent), careful_done = COALESCE(careful_done, excluded.careful_done), filed_at = COALESCE(filed_at, excluded.filed_at), shown_at = COALESCE(shown_at, excluded.shown_at)"),
      tagTimingGet: p("SELECT * FROM tag_timing WHERE mint = ?"),
      tagTimingTrim: p("DELETE FROM tag_timing WHERE mint IN (SELECT mint FROM tag_timing WHERE at < ? LIMIT ?)"),
      tagQuorumCounts: p("SELECT COALESCE(SUM(quorum = 1), 0) AS pending, COALESCE(SUM(quorum = 3), 0) AS unsure, COALESCE(SUM(quorum = 3 AND quick = 0), 0) AS gave_up FROM coin_tags"),
      tagLineSet: p("UPDATE coin_tags SET line = :line, line_v = :lineV, had_img = MAX(had_img, :hadImg), quick = COALESCE(:quick, quick) WHERE mint = :mint"),
      tagQuickClear: p("UPDATE coin_tags SET quick = 0 WHERE mint = ? AND quick = 1"),
      tagRefsSet: p("UPDATE coin_tags SET refs_v = :refsV WHERE mint = :mint"),
      tagRefsCount: p("SELECT COUNT(*) AS n FROM coin_tags WHERE refs_v >= ?"),
      // Named things (lib/entities.mjs).
      entByAlias: p("SELECT entity_id FROM entity_aliases WHERE alias = ?"),
      entGet: p("SELECT id, name, kind, key FROM entities WHERE id = ?"),
      entByKey: p("SELECT id FROM entities WHERE key = ?"),
      entAdd: p("INSERT INTO entities (name, kind, key, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)"),
      aliasAdd: p("INSERT OR IGNORE INTO entity_aliases (alias, entity_id) VALUES (?, ?)"),
      entTouch: p("UPDATE entities SET last_seen_at = ?1 WHERE id = ?2 AND last_seen_at < ?1"),
      entRecent: p("SELECT id, name, kind FROM entities ORDER BY last_seen_at DESC, id DESC LIMIT ?"),
      entCount: p("SELECT COUNT(*) AS n FROM entities"),
      aliasCount: p("SELECT COUNT(*) AS n FROM entity_aliases"),
      refsGet: p("SELECT entity_id, how, span, at FROM coin_refs WHERE mint = ?"),
      refsDel: p("DELETE FROM coin_refs WHERE mint = ?"),
      refsPut: p("INSERT OR REPLACE INTO coin_refs (mint, entity_id, how, span, at) VALUES (?, ?, ?, ?, ?)"),
      refsTrim: p("DELETE FROM coin_refs WHERE (mint, entity_id, how) IN (SELECT mint, entity_id, how FROM coin_refs WHERE at < ? LIMIT ?)"),
      entDayAdd: p("INSERT INTO entity_days (day, entity_id, coins) VALUES (?1, ?2, ?3) ON CONFLICT(day, entity_id) DO UPDATE SET coins = coins + ?3"),
      entDaysOf: p("SELECT day, coins FROM entity_days WHERE entity_id = ? AND day >= ? ORDER BY day"),
      entDaysTrim: p("DELETE FROM entity_days WHERE day < ?"),
      // Story identity (lib/story-ids.mjs).
      storiesSince: p("SELECT id, key, first_at, last_at, label_at, head, post_id, lead, merged_into, title, claim, header_hash, header_at, header_by, header_basis FROM stories WHERE last_at >= ?"),
      storiesMaxId: p("SELECT MAX(id) AS n FROM stories"),
      storyPut: p(`INSERT OR REPLACE INTO stories (id, key, first_at, last_at, label_at, head, post_id, lead, merged_into, title, claim, header_hash, header_at, header_by, header_basis)
        VALUES (:id, :key, :firstAt, :lastAt, :labelAt, :head, :postId, :lead, :mergedInto, :title, :claim, :headerHash, :headerAt, :headerBy, :headerBasis)`),
      storyMembersSince: p("SELECT story_id, mint, how, ref, since, seen, hold FROM story_members WHERE seen >= ?"),
      storyMemberPut: p("INSERT OR REPLACE INTO story_members (story_id, mint, how, ref, since, seen, hold) VALUES (?, ?, ?, ?, ?, ?, ?)"),
      storyEntsSince: p("SELECT entity_id, story_id, seen FROM story_ents WHERE seen >= ?"),
      storyEntPut: p("INSERT OR REPLACE INTO story_ents (entity_id, story_id, seen) VALUES (?, ?, ?)"),
      storiesCount: p("SELECT COUNT(*) AS n FROM stories"),
      storyMembersTrim: p("DELETE FROM story_members WHERE seen < ?"),
      storyEntsTrim: p("DELETE FROM story_ents WHERE seen < ?"),
      storiesTrim: p("DELETE FROM stories WHERE last_at < ?"),
      storyDiffPut: p(`INSERT OR REPLACE INTO story_link_diffs (at, hash, cards_now, cards_links, merges, splits, moved, largest_now, largest_links, no_why, detail)
        VALUES (:at, :hash, :cardsNow, :cardsLinks, :merges, :splits, :moved, :largestNow, :largestLinks, :noWhy, :detail)`),
      storyDiffsTrim: p("DELETE FROM story_link_diffs WHERE at < ?"),
      // Story updates (lib/story-updates.mjs): by the (story_key, at) index; a narrative's filings by coin_tags_narrative.
      updOpen: p(`INSERT INTO story_updates (story_key, at, subject, happened, post_id, lead_mint, coins, "by", basis) VALUES (:key, :at, :subject, :happened, :postId, :leadMint, :coins, :by, :basis)`),
      updAdd: p("UPDATE story_updates SET coins = MAX(0, coins + :coins), post_id = COALESCE(:postId, post_id), lead_mint = COALESCE(:leadMint, lead_mint) WHERE id = :id"),
      updText: p(`UPDATE story_updates SET subject = ?, happened = ?, "by" = ? WHERE id = ?`),
      updsOf: p(`SELECT id, story_key, at, subject, happened, post_id, lead_mint, coins, "by" AS by, basis FROM story_updates WHERE story_key = ? ORDER BY at DESC, id DESC LIMIT ?`),
      updSummary: p("SELECT COUNT(*) AS n, MIN(at) AS since FROM story_updates WHERE story_key = ?"),
      updDel: p("DELETE FROM story_updates WHERE story_key = ?"),
      // a filing's time: when a quorum agreement filed it (filed_at), else its read (tagged_at)
      updFilings: p(`SELECT t.mint AS mint, COALESCE(t.filed_at, t.tagged_at) AS at, m.symbol AS symbol, m.name AS name, me.twitter AS twitter, me.website AS website
        FROM coin_tags t LEFT JOIN mints m ON m.mint = t.mint LEFT JOIN meta me ON me.uri = m.uri WHERE t.narrative_id = ?`),
      updFilingsSince: p(`SELECT t.mint AS mint, COALESCE(t.filed_at, t.tagged_at) AS at, m.symbol AS symbol, m.name AS name, me.twitter AS twitter, me.website AS website
        FROM coin_tags t LEFT JOIN mints m ON m.mint = t.mint LEFT JOIN meta me ON me.uri = m.uri WHERE t.narrative_id = ? AND COALESCE(t.filed_at, t.tagged_at) >= ?`),
      // story cues (STORY_CUES): the newest filing of a narrative before a time (coin_tags_narrative), a narrative's creation
      updFilingBefore: p("SELECT MAX(COALESCE(filed_at, tagged_at)) AS t FROM coin_tags WHERE narrative_id = ? AND COALESCE(filed_at, tagged_at) < ?"),
      narrCreatedAt: p("SELECT created_at FROM narratives WHERE id = ?"),
      updWipeNarr: p("DELETE FROM story_updates WHERE story_key LIKE 'n:%'"),
      updBackfillIds: p(`SELECT id FROM narratives n WHERE merged_into IS NULL AND MAX(last_seen_at, COALESCE(live_at, 0)) >= ?
        AND NOT EXISTS (SELECT 1 FROM story_updates u WHERE u.story_key = 'n:' || n.id) ORDER BY MAX(last_seen_at, COALESCE(live_at, 0)) DESC, id DESC LIMIT ?`),
      tagCounts: p("SELECT COUNT(narrative_id) AS tagged, COUNT(*) AS n FROM coin_tags"),
      tagLineCount: p("SELECT COUNT(*) AS n FROM coin_tags WHERE line IS NOT NULL AND line NOT LIKE '{\"dropped\"%'"),
      tagRecentCreated: p("SELECT c.mint AS mint, t.narrative_id AS id, c.created_at AS created_at FROM coins c JOIN coin_tags t ON t.mint = c.mint WHERE c.created_at > ? AND t.narrative_id IS NOT NULL"),
      lineGet: p("SELECT post_id, subject, happened, kind, state, asks, model, at, coin, source, quoted_id, chain_id, chips, keys, rules_v FROM post_lines WHERE post_id = ?"),
      lineSet: p(`INSERT OR REPLACE INTO post_lines (post_id, subject, happened, kind, state, asks, model, at, coin, source, quoted_id, chain_id, chips, keys, rules_v)
        VALUES (:postId, :subject, :happened, :kind, :state, :asks, :model, :at, :coin, :source, :quotedId, :chainId, :chips, :keys, :rulesV)`),
      lineWipe: p("DELETE FROM post_lines"),
      lineCounts: p("SELECT state, COUNT(*) AS n FROM post_lines GROUP BY state"),
      spendGet: p("SELECT in_tokens, out_tokens, usd, requests FROM narrative_spend WHERE day = ?"),
      spendAdd: p(`INSERT INTO narrative_spend (day, in_tokens, out_tokens, usd, requests) VALUES (:day, :inTokens, :outTokens, :usd, :requests)
        ON CONFLICT(day) DO UPDATE SET in_tokens = in_tokens + :inTokens, out_tokens = out_tokens + :outTokens, usd = MAX(0, usd + :usd), requests = requests + :requests`),
      // Deep rows (data longer than ?1 bytes: grown backward by older pages) asked before ?3, or past the ?2 most recently asked.
      // octet_length reads a value's size from the record header; length() of TEXT loads (and counts) the whole value, which
      // read every row's data on each hourly prune.
      histDeep: p(`SELECT mint, res, unit FROM chart_history WHERE octet_length(data) > ?1 AND (asked_at < ?3 OR (mint, res, unit) NOT IN
        (SELECT mint, res, unit FROM chart_history WHERE octet_length(data) > ?1 ORDER BY asked_at DESC LIMIT ?2))`),
      samplesGet: p("SELECT * FROM chart_samples WHERE mint = ?"),
      samplesSet: p(`INSERT OR REPLACE INTO chart_samples (mint, state, from_t, to_t, calls, at, asked_at, retry_at, retry_ext, data)
        VALUES (@mint, @state, @fromT, @toT, @calls, @at, @askedAt, @retryAt, @retryExt, @data)`),
      samplesTouch: p("UPDATE chart_samples SET asked_at = ?1 WHERE mint = ?2 AND asked_at < ?1"),
      samplesPruneOld: p("DELETE FROM chart_samples WHERE asked_at < ?"),
      samplesPruneOver: p("DELETE FROM chart_samples WHERE rowid IN (SELECT rowid FROM chart_samples ORDER BY asked_at ASC LIMIT ?)"),
      samplesCount: p("SELECT COUNT(*) AS n FROM chart_samples"),
      keyInsert: p("INSERT INTO api_keys (name, contact, hash, tier, created_at) VALUES (?, ?, ?, ?, ?)"),
      keyByHash: p("SELECT id, name, tier, revoked_at FROM api_keys WHERE hash = ?"),
      keysAll: p("SELECT id, name, contact, tier, created_at, revoked_at, last_used_at, requests FROM api_keys ORDER BY id"),
      keyRevoke: p("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"),
      keyUsage: p("UPDATE api_keys SET requests = requests + ?, last_used_at = MAX(COALESCE(last_used_at, 0), ?) WHERE id = ?"),
      imgFailAll: p("SELECT url, kind, error, attempts, gone_attempts, failed_at, retry_at FROM img_fail"),
      imgFailSet: p("INSERT OR REPLACE INTO img_fail (url, kind, error, attempts, gone_attempts, failed_at, retry_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
      imgFailDelete: p("DELETE FROM img_fail WHERE url = ?"),
      imgFailPrune: p("DELETE FROM img_fail WHERE retry_at < ?"),
      imgFailDropKind: p("DELETE FROM img_fail WHERE kind = ?"),
      pnlWalletsAll: p("SELECT * FROM pnl_wallets"),
      pnlWalletInsert: p("INSERT OR IGNORE INTO pnl_wallets (wallet, added_at, last_seen_at, state) VALUES (?, ?, ?, ?)"),
      pnlWalletSeen: p("UPDATE pnl_wallets SET last_seen_at = ? WHERE wallet = ?"),
      pnlWalletSave: p(`UPDATE pnl_wallets SET state = @state, before_sig = @beforeSig, oldest_time = @oldestTime, scanned = @scanned, total = @total, unread = @unread,
        cut = @cut, rows = @rows, attempts = @attempts, failed_at = @failedAt, error = @error, gap_from = @gapFrom WHERE wallet = @wallet`),
      pnlWalletsGap: p("UPDATE pnl_wallets SET gap_from = MIN(COALESCE(gap_from, ?1), ?1) WHERE added_at <= ?1"),
      pnlWalletRows: p("UPDATE pnl_wallets SET rows = ?, cut = ? WHERE wallet = ?"),
      pnlWalletDelete: p("DELETE FROM pnl_wallets WHERE wallet = ?"),
      walletTradeInsert: p(`INSERT OR IGNORE INTO wallet_trades (wallet, sig, mint, idx, slot, time, is_buy, base_amount, quote_amount, ord)
        VALUES (@wallet, @sig, @mint, @idx, @slot, @time, @isBuy, @baseAmount, @quoteAmount, @ord)`),
      // Trade order = the index's order: time, slot, ord (the transaction's place in its slot), idx, then the rowid.
      walletTradesPage: p(`SELECT rowid AS id, sig, mint, idx, slot, ord, time, is_buy, base_amount, quote_amount FROM wallet_trades
        WHERE wallet = ?1 AND (time, slot, ord, idx, rowid) > (?2, ?3, ?4, ?5, ?6) ORDER BY time ASC, slot ASC, ord ASC, idx ASC, rowid ASC LIMIT ?7`),
      walletTradesNewest: p(`SELECT rowid AS id, sig, mint, idx, slot, ord, time, is_buy, base_amount, quote_amount FROM wallet_trades
        WHERE wallet = ?1 AND (time, slot, ord, idx, rowid) < (?2, ?3, ?4, ?5, ?6) ORDER BY time DESC, slot DESC, ord DESC, idx DESC, rowid DESC LIMIT ?7`),
      walletTradeAt: p("SELECT rowid AS id, time, slot, ord, idx FROM wallet_trades WHERE rowid = ? AND wallet = ?"),
      walletTradesTrim: p("DELETE FROM wallet_trades WHERE rowid IN (SELECT rowid FROM wallet_trades WHERE wallet = ? ORDER BY time ASC, slot ASC, ord ASC, idx ASC, rowid ASC LIMIT ?)"),
      walletTradesDrop: p("DELETE FROM wallet_trades WHERE wallet = ?"),
      walletTradesCount: p("SELECT COUNT(*) AS n FROM wallet_trades WHERE wallet = ?"),
      pnlUnreadInsert: p("INSERT OR IGNORE INTO pnl_unread (wallet, sig, ord, attempts, added_at, next_at) VALUES (?, ?, ?, 0, ?, ?)"),
      pnlUnreadHas: p("SELECT 1 AS x FROM pnl_unread WHERE wallet = ? AND sig = ?"),
      pnlUnreadDelete: p("DELETE FROM pnl_unread WHERE wallet = ? AND sig = ?"),
      pnlUnreadDrop: p("DELETE FROM pnl_unread WHERE wallet = ?"),
      pnlUnreadTried: p("UPDATE pnl_unread SET attempts = ?, next_at = ?, errors = ? WHERE wallet = ? AND sig = ?"),
      pnlUnreadDue: p("SELECT wallet, sig, ord, attempts, next_at, errors FROM pnl_unread WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at ASC LIMIT ?"),
      pnlUnreadNext: p("SELECT MIN(next_at) AS at FROM pnl_unread WHERE next_at IS NOT NULL"),
      pnlUnreadCount: p("SELECT COUNT(*) AS n FROM pnl_unread"),
      pnlUnreadCountOf: p("SELECT COUNT(*) AS n FROM pnl_unread WHERE wallet = ?"),
      pnlUnreadOf: p("SELECT wallet, sig, ord, attempts, next_at, errors FROM pnl_unread WHERE wallet = ? ORDER BY added_at ASC, sig ASC"),
      pnlWalletsUnstored: p("SELECT wallet FROM pnl_wallets WHERE unread > 0 AND NOT EXISTS (SELECT 1 FROM pnl_unread u WHERE u.wallet = pnl_wallets.wallet)"),
      // Story attention (lib/attention.mjs): every read goes by a primary key or the t index.
      storyBucketPut: p(`INSERT OR REPLACE INTO story_buckets (story_key, t, buyers, buy_usd, sells, launches_fast, launches, site_buyers, leader_mint, leader_buyers, coins, flags)
        VALUES (:key, :t, :buyers, :buyUsd, :sells, :launchesFast, :launches, :siteBuyers, :leaderMint, :leaderBuyers, :coins, :flags)`),
      storyRows: p("SELECT t, buyers, buy_usd, sells, launches_fast, launches, site_buyers, leader_mint, leader_buyers, coins, flags FROM story_buckets WHERE story_key = ? AND t >= ? ORDER BY t ASC LIMIT ?"),
      storyBuyersIn: p("SELECT COALESCE(SUM(buyers), 0) AS n, COUNT(*) AS c FROM story_buckets WHERE story_key = ? AND t >= ? AND t < ?"),
      siteSeenIn: p("SELECT COUNT(*) AS c FROM story_buckets WHERE story_key = '*' AND t >= ? AND t < ? AND (flags & 1) = 0"),
      storyBaseRows: p("SELECT t, buyers, site_buyers, flags FROM story_buckets WHERE story_key = ? AND t >= ? ORDER BY t ASC LIMIT ?"),
      // story by story ("+": through the time index, sorted, not a walk of the whole key), so one step's rows share pages;
      // storyTrim bounds the window to the oldest hour, so the sort is of one hour's rows however long the backlog
      storyCoinPut: p("INSERT OR REPLACE INTO story_coins (t, mint, story_key, subject_key, group_key, buyers, buy_usd, sells, price_usd, copy_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
      storyCoinsTrim: p("DELETE FROM story_coins WHERE (t, mint) IN (SELECT t, mint FROM story_coins WHERE t < ? ORDER BY t LIMIT ?)"),
      storyTrim: p("DELETE FROM story_buckets WHERE (story_key, t) IN (SELECT story_key, t FROM story_buckets WHERE t < ? ORDER BY +story_key LIMIT ?)"),
      storyMinT: p("SELECT MIN(t) AS m FROM story_buckets"),
      storyStartGet: p("SELECT start_at, source, first_buyers_at FROM story_starts WHERE story_key = ?"),
      // the story timeline (lib/timeline.mjs): every story's buckets in a window (the t index), and the starts of a list of keys
      // the story timeline (lib/timeline.mjs): one grouped pass over the window (the t index) for each story's peak and first
      // bucket, then the window's rows of the listed stories only (the primary key, one range per story)
      timelinePeaks: p("SELECT story_key, max(buyers) AS peak, min(t) AS first_t FROM story_buckets WHERE t >= ?1 AND t < ?2 AND story_key <> '*' AND substr(story_key, 1, 2) NOT IN ('t:', 'g:') GROUP BY story_key"),
      timelineRowsOf: p("SELECT b.story_key, b.t, b.buyers, b.buy_usd, b.launches, b.leader_mint, b.leader_buyers, b.coins FROM json_each(?3) k JOIN story_buckets b ON b.story_key = k.value AND b.t >= ?1 AND b.t < ?2"),
      timelineStarts: p("SELECT story_key, start_at, source FROM story_starts WHERE story_key IN (SELECT value FROM json_each(?))"),
      storyStartPut: p(`INSERT INTO story_starts (story_key, start_at, source, first_buyers_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
        ON CONFLICT(story_key) DO UPDATE SET start_at = excluded.start_at, source = excluded.source, updated_at = excluded.updated_at`),
      calibPut: p(`INSERT OR IGNORE INTO calib (story_key, t, phase, multiple, buyers5m, hour_buyers, leader_mint, leader_price_usd, story_buy_usd)
        VALUES (:key, :t, :phase, :multiple, :buyers5m, :hourBuyers, :leaderMint, :leaderPriceUsd, :storyBuyUsd)`),
      calibDue1: p("SELECT story_key, t, leader_mint FROM calib WHERE filled_1h = 0 AND t <= ? ORDER BY t ASC LIMIT ?"),
      calibDue6: p("SELECT story_key, t, leader_mint FROM calib WHERE filled_6h = 0 AND t <= ? ORDER BY t ASC LIMIT ?"),
      calibFill1: p("UPDATE calib SET buyers_1h = ?, price_1h = ?, cov_1h = ?, filled_1h = 1 WHERE story_key = ? AND t = ?"),
      calibFill6: p("UPDATE calib SET buyers_6h = ?, price_6h = ?, cov_6h = ?, filled_6h = 1 WHERE story_key = ? AND t = ?"),
      calibTrim: p("DELETE FROM calib WHERE (story_key, t) IN (SELECT story_key, t FROM calib WHERE t < ? LIMIT ?)"),
      coinDayAdd: p(`INSERT INTO coin_days (mint, day, high_usd, low_usd, close_usd, close_t, buyers, buys, trades, volume_usd)
        VALUES (:mint, :day, :high, :low, :close, :closeT, :buyers, :buys, :trades, :volume)
        ON CONFLICT(mint, day) DO UPDATE SET
          high_usd = CASE WHEN excluded.high_usd IS NULL THEN high_usd WHEN high_usd IS NULL OR excluded.high_usd > high_usd THEN excluded.high_usd ELSE high_usd END,
          low_usd = CASE WHEN excluded.low_usd IS NULL THEN low_usd WHEN low_usd IS NULL OR excluded.low_usd < low_usd THEN excluded.low_usd ELSE low_usd END,
          close_usd = CASE WHEN excluded.close_t IS NOT NULL AND (close_t IS NULL OR excluded.close_t >= close_t) THEN excluded.close_usd ELSE close_usd END,
          close_t = CASE WHEN excluded.close_t IS NOT NULL AND (close_t IS NULL OR excluded.close_t >= close_t) THEN excluded.close_t ELSE close_t END,
          buyers = buyers + excluded.buyers, buys = buys + excluded.buys, trades = trades + excluded.trades, volume_usd = volume_usd + excluded.volume_usd`),
      coinDaysOf: p("SELECT day, high_usd, low_usd, close_usd, close_t, buyers, buys, trades, volume_usd FROM coin_days WHERE mint = ? AND day >= ? ORDER BY day ASC"),
      eventBucketPut: p(`INSERT OR REPLACE INTO event_buckets (event_id, t, buyers, pre_buyers, new_buyers, pre_coins, new_coins, site_buyers, flags)
        VALUES (:id, :t, :buyers, :preBuyers, :newBuyers, :preCoins, :newCoins, :siteBuyers, :flags)`),
      // Name counts and the launch ring (lib/name-counts.mjs, lib/launch-ring.mjs): insert-only rows, time-first keys, trims oldest first in chunks.
      nameCountPut: p("INSERT OR IGNORE INTO name_counts (h, feature, creators, launches, whole) VALUES (?, ?, ?, ?, ?)"),
      nameHourPut: p("INSERT OR IGNORE INTO name_hours (h, launches, creators, non_ascii, partial, gap_s, src, feats, at) VALUES (:h, :launches, :creators, :nonAscii, :partial, :gapS, :src, :feats, :at)"),
      nameHoursIn: p("SELECT h, launches, creators, non_ascii, partial, gap_s, src, feats, at FROM name_hours WHERE h >= ? AND h < ? ORDER BY h"),
      nameCountsTrim: p("DELETE FROM name_counts WHERE (h, feature) IN (SELECT h, feature FROM name_counts WHERE h < ? ORDER BY h LIMIT ?)"),
      nameHoursTrim: p("DELETE FROM name_hours WHERE h IN (SELECT h FROM name_hours WHERE h < ? ORDER BY h LIMIT ?)"),
      waveLaunchPut: p("INSERT OR IGNORE INTO wave_launches (t, mint, seen, creator, name, symbol, feats, bh) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
      waveLaunchesSince: p("SELECT t, mint, seen, creator, name, symbol, feats, bh FROM wave_launches WHERE t >= ? ORDER BY t LIMIT ?"),
      waveLaunchesTrim: p("DELETE FROM wave_launches WHERE (t, mint) IN (SELECT t, mint FROM wave_launches WHERE t < ? ORDER BY t LIMIT ?)"),
      wavePut: p(`INSERT OR IGNORE INTO waves (key, feature, kind, v, formed_t, formed_at, win, n, ctx, e, r, tail, share0, c_base, c_missing, base_n, base_hours, base_h, n_win, last_t, ended_t, reopens, members, pending, unconfirmed, why)
        VALUES (:key, :feature, :kind, :v, :formedT, :formedAt, :win, :n, :ctx, :e, :r, :tail, :share0, :cBase, :cMissing, :baseN, :baseHours, :baseH, :nWin, :lastT, :endedT, :reopens, :members, :pending, :unconfirmed, :why)`),
      waveUpdate: p("UPDATE waves SET last_t = :lastT, ended_t = :endedT, reopens = :reopens, members = :members, pending = :pending, unconfirmed = :unconfirmed, why = :why WHERE key = :key"),
      wavesOpen: p("SELECT * FROM waves WHERE ended_t IS NULL"),
      wavesRecent: p("SELECT * FROM waves WHERE ended_t IS NOT NULL AND ended_t >= ?"),
      wavesTrim: p("DELETE FROM waves WHERE key IN (SELECT key FROM waves WHERE ended_t IS NOT NULL AND ended_t < ? LIMIT ?)"),
      waveCoinPut: p(`INSERT OR IGNORE INTO wave_coins (mint, t, at, wave_key, reason, r, decided_at, tracked, how, name, symbol, creator, bh, cands, why)
        VALUES (:mint, :t, :at, :waveKey, :reason, :r, :decidedAt, :tracked, :how, :name, :symbol, :creator, :bh, :cands, :why)`),
      waveCoinDecide: p("UPDATE wave_coins SET wave_key = :waveKey, reason = :reason, r = :r, decided_at = :decidedAt, how = COALESCE(:how, how), tracked = COALESCE(:tracked, tracked), cands = COALESCE(:cands, cands), why = :why WHERE mint = :mint AND reason = 'pending'"),
      waveCoinCands: p("UPDATE wave_coins SET cands = ? WHERE mint = ? AND reason = 'pending'"),
      waveCoinsPending: p("SELECT mint, t, at, how, name, symbol, creator, bh, cands, tracked FROM wave_coins WHERE reason = 'pending' ORDER BY t LIMIT ?"),
      waveCoinsSince: p("SELECT mint, wave_key, reason FROM wave_coins WHERE t >= ?"),
      waveCoinGet: p("SELECT * FROM wave_coins WHERE mint = ?"),
      waveCoinsTrim: p("DELETE FROM wave_coins WHERE mint IN (SELECT mint FROM wave_coins WHERE t < ? ORDER BY t LIMIT ?)"),
      waveCandPut: p("INSERT OR IGNORE INTO wave_cands (mint, key, r, how, t) VALUES (?, ?, ?, ?, ?)"),
      waveCandsTrim: p("DELETE FROM wave_cands WHERE (mint, key) IN (SELECT mint, key FROM wave_cands WHERE t < ? ORDER BY t LIMIT ?)"),
      waveHourPut: p("INSERT OR IGNORE INTO wave_hours (h, key, n6, n24, all6, all24, e6, e24, members, pending, unconfirmed) VALUES (:h, :key, :n6, :n24, :all6, :all24, :e6, :e24, :members, :pending, :unconfirmed)"),
      waveHoursTrim: p("DELETE FROM wave_hours WHERE (h, key) IN (SELECT h, key FROM wave_hours WHERE h < ? ORDER BY h LIMIT ?)"),
      // Poster roles (lib/posters.mjs)
      posterCoinHas: p("SELECT 1 AS x FROM poster_coins WHERE mint = ?"),
      posterCoinPut: p("INSERT OR IGNORE INTO poster_coins (mint, handle, post_id, creator, at, own) VALUES (?, ?, ?, ?, ?, ?)"),
      posterCount: p("SELECT COUNT(*) AS coins, COUNT(DISTINCT post_id) AS posts, COUNT(DISTINCT creator) AS deployers, COALESCE(SUM(creator IS NOT NULL), 0) AS known, COALESCE(SUM(own), 0) AS own, MIN(at) AS first, MAX(at) AS last FROM poster_coins WHERE handle = ?"),
      posterTop: p("SELECT COUNT(*) AS n FROM poster_coins WHERE handle = ? AND creator IS NOT NULL GROUP BY creator ORDER BY n DESC LIMIT 1"),
      posterStatsGet: p("SELECT * FROM poster_stats WHERE handle = ?"),
      posterStatsPut: p(`INSERT INTO poster_stats (handle, shown, coins, posts, deployers, top_deployer_coins, own_coins, role, first_at, last_at, updated_at)
        VALUES (:handle, :shown, :coins, :posts, :deployers, :top, :own, :role, :firstAt, :lastAt, :updatedAt)
        ON CONFLICT(handle) DO UPDATE SET shown = excluded.shown, coins = excluded.coins, posts = excluded.posts, deployers = excluded.deployers, top_deployer_coins = excluded.top_deployer_coins,
          own_coins = excluded.own_coins, role = excluded.role, first_at = excluded.first_at, last_at = excluded.last_at, updated_at = excluded.updated_at`),
      posterStatsDel: p("DELETE FROM poster_stats WHERE handle = ?"),
      posterStatsAfter: p("SELECT handle FROM poster_stats WHERE handle > ? ORDER BY handle LIMIT ?"),
      posterStatsN: p("SELECT COUNT(*) AS n FROM poster_stats"),
      posterCoinsN: p("SELECT COUNT(*) AS n FROM poster_coins"),
      posterCoinsOld: p("SELECT mint, handle FROM poster_coins WHERE at < ? ORDER BY at LIMIT ?"),
      posterCoinDel: p("DELETE FROM poster_coins WHERE mint = ?"),
      posterHandleOf: p("SELECT handle FROM poster_coins WHERE mint = ?"),
      posterPeaks24: p(`SELECT o.peak24_usd AS v FROM poster_coins pc JOIN coin_outcomes o ON o.mint = pc.mint
        WHERE pc.handle = ? AND o.peak24_usd IS NOT NULL AND o.partial = 0`),
      posterNarratives: p("SELECT COUNT(*) AS n FROM profiles WHERE first_handle = ? AND pkey LIKE 'n:%'"),
      posterHistorySet: p("UPDATE poster_stats SET narratives = ?, peak24_median = ?, peak24_n = ? WHERE handle = ?"),
      // Narrative records (lib/profiles.mjs)
      outcomeAdd: p("INSERT OR IGNORE INTO coin_outcomes (mint, launch_at, supply, next_at, done, partial) VALUES (:mint, :launchAt, :supply, :nextAt, :done, :partial)"),
      outcomeGet: p("SELECT * FROM coin_outcomes WHERE mint = ?"),
      outcomesDue: p("SELECT * FROM coin_outcomes WHERE done < 3 AND next_at <= ? ORDER BY next_at LIMIT ?"),
      outcomeSet: p(`UPDATE coin_outcomes SET next_at = :nextAt, done = :done, partial = :partial,
        peak1_usd = :peak1, buyers1 = :buyers1, live1 = :live1, peak6_usd = :peak6, buyers6 = :buyers6, live6 = :live6,
        peak24_usd = :peak24, buyers24 = :buyers24, live24 = :live24 WHERE mint = :mint`),
      outcomeWindow: p(`SELECT MAX(CASE WHEN value_usd >= 1 THEN price_usd END) AS peak,
        COUNT(DISTINCT CASE WHEN is_buy = 1 AND value_usd >= 1 THEN user END) AS buyers, COUNT(*) AS n
        FROM trades WHERE mint = ? AND time >= ? AND time <= ?`),
      outcomeLive: p("SELECT EXISTS (SELECT 1 FROM trades WHERE mint = ? AND time > ? AND time <= ?) AS x"),
      outcomesTrim: p("DELETE FROM coin_outcomes WHERE mint IN (SELECT mint FROM coin_outcomes WHERE launch_at < ? ORDER BY launch_at LIMIT ?)"),
      outcomesN: p("SELECT COUNT(*) AS n, COALESCE(SUM(done < 3), 0) AS open FROM coin_outcomes"),
      profileCoinPut: p(`INSERT INTO profile_coins (pkey, mint, first_at, last_at, creator, handle)
        VALUES (:pkey, :mint, :at, :at, :creator, (SELECT handle FROM poster_coins WHERE mint = :mint))
        ON CONFLICT(pkey, mint) DO UPDATE SET last_at = MAX(profile_coins.last_at, excluded.last_at),
          creator = COALESCE(profile_coins.creator, excluded.creator), handle = COALESCE(profile_coins.handle, excluded.handle)`),
      profilePut: p(`INSERT INTO profiles (pkey, title, card_key, first_at, last_at) VALUES (:pkey, :title, :cardKey, :at, :at)
        ON CONFLICT(pkey) DO UPDATE SET last_at = MAX(profiles.last_at, excluded.last_at),
          title = COALESCE(excluded.title, profiles.title), card_key = COALESCE(excluded.card_key, profiles.card_key)`),
      profileBurst: p(`UPDATE profiles SET bursts = bursts + (CASE WHEN last_burst_since IS NULL OR :since > last_burst_since THEN 1 ELSE 0 END),
        burst_max_deployers = MAX(burst_max_deployers, :deployers), last_burst_since = MAX(COALESCE(last_burst_since, :since), :since) WHERE pkey = :pkey`),
      profileGet: p("SELECT * FROM profiles WHERE pkey = ?"),
      profileCounts: p("SELECT COUNT(*) AS coins, COUNT(DISTINCT creator) AS deployers FROM profile_coins WHERE pkey = ?"),
      profileFirstHandle: p("SELECT handle FROM profile_coins WHERE pkey = ? ORDER BY first_at, mint LIMIT 1"),
      profilePosters: p("SELECT handle, COUNT(*) AS coins FROM profile_coins WHERE pkey = ? AND handle IS NOT NULL GROUP BY handle ORDER BY coins DESC, handle LIMIT ?"),
      profileOutcomes: p(`SELECT o.done, o.partial, o.peak1_usd, o.buyers1, o.live1, o.peak6_usd, o.buyers6, o.live6, o.peak24_usd, o.buyers24, o.live24
        FROM profile_coins pc JOIN coin_outcomes o ON o.mint = pc.mint WHERE pc.pkey = ?`),
      profileCoinsList: p(`SELECT pc.mint, pc.first_at, o.launch_at, o.peak24_usd, o.buyers24, o.live24, o.done, o.partial
        FROM profile_coins pc LEFT JOIN coin_outcomes o ON o.mint = pc.mint WHERE pc.pkey = ?
        ORDER BY COALESCE(o.launch_at, pc.first_at) DESC, pc.mint LIMIT ?`),
      profileSummarySet: p("UPDATE profiles SET coins = ?, deployers = ?, first_handle = ?, summary = ?, built_at = ? WHERE pkey = ?"),
      profileKeysOf: p("SELECT pkey FROM profile_coins WHERE mint = ?"),
      profileCoinsTrim: p("DELETE FROM profile_coins WHERE (pkey, mint) IN (SELECT pkey, mint FROM profile_coins WHERE last_at < ? ORDER BY last_at LIMIT ?)"),
      profilesTrim: p("DELETE FROM profiles WHERE pkey IN (SELECT pkey FROM profiles WHERE last_at < ? ORDER BY last_at LIMIT ?)"),
      profilesN: p("SELECT COUNT(*) AS n FROM profiles"),
      profileCoinsN: p("SELECT COUNT(*) AS n FROM profile_coins"),
      waveTestPut: p("INSERT OR IGNORE INTO wave_tests (h, feature, v, win, n, ctx, e, c_base, c_missing, tail, fail) VALUES (:h, :feature, :v, :win, :n, :ctx, :e, :cBase, :cMissing, :tail, :fail)"),
      waveTestsTrim: p("DELETE FROM wave_tests WHERE (h, feature) IN (SELECT h, feature FROM wave_tests WHERE h < ? ORDER BY h LIMIT ?)"),
      wavesAnyRows: p("SELECT EXISTS (SELECT 1 FROM waves) OR EXISTS (SELECT 1 FROM wave_coins) AS n"),
      wavesResetWaves: p("DELETE FROM waves"),
      wavesResetCoins: p("DELETE FROM wave_coins"),
      wavesResetCands: p("DELETE FROM wave_cands"),
      wavesResetHours: p("DELETE FROM wave_hours"),
    };
  }

  transaction(fn) {
    const bf = this.#bf && { ...this.#bf }; // the backfill counts as they were, for a rollback
    this.db.exec("BEGIN");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) {
      this.#bf = bf; // first: SQLite may have rolled the transaction back itself (a full disk, an I/O error), and then ROLLBACK throws
      try { this.db.exec("ROLLBACK"); } catch (r) { if (this.db.isTransaction !== false) throw r; } // none left to roll back: the first error is the one to report
      throw e;
    }
  }

  kvGet(key, fallback = null) { const r = this.q.kvGet.get(key); return r ? JSON.parse(r.value) : fallback; }
  kvSet(key, value) { this.q.kvSet.run(key, JSON.stringify(value)); }
  backfillGet(key, fallback = null) { const r = this.q.bfGet.get(key); return r ? JSON.parse(r.value) : fallback; }
  backfillSet(key, value) { this.q.bfSet.run(key, JSON.stringify(value)); }
  backfillAll() { return Object.fromEntries(this.q.bfAll.all().map((r) => [r.key, JSON.parse(r.value)])); }

  upsertMint(m) { this.q.mintUpsert.run({ mint: m.mint, decimals: m.decimals ?? null, tokenProgram: m.tokenProgram ?? null, supply: m.supply ?? null, name: m.name ?? null, symbol: m.symbol ?? null, uri: m.uri ?? null, onchainAt: m.onchainAt ?? 0 }); }
  allMints() { return this.q.mintsAll.all().map((r) => ({ mint: r.mint, decimals: r.decimals, tokenProgram: r.token_program, supply: r.supply, name: r.name, symbol: r.symbol, uri: r.uri, onchainAt: r.onchain_at })); }

  upsertCoin(c) {
    this.q.coinUpsert.run({
      mint: c.mint, curve: c.curve, depth: c.depth, quoteMint: c.quoteMint ?? null, creator: c.creator, tracked: c.tracked ? 1 : 0,
      vtr: c.virtualTokenReserves, vqr: c.virtualQuoteReserves, rtr: c.realTokenReserves, rqr: c.realQuoteReserves, supply: c.tokenTotalSupply, ivqr: c.initialVirtualQuoteReserves ?? "0",
      complete: c.complete ? 1 : 0, migrated: c.migrated ? 1 : 0, mayhem: c.mayhem ? 1 : 0, holderReward: c.holderReward ? 1 : 0, creatorFeeBps: c.creatorFeeBps ?? 0,
      pool: c.pool ?? null, poolBaseVault: c.poolBaseVault ?? null, poolQuoteVault: c.poolQuoteVault ?? null, poolBase: c.poolBase ?? null, poolQuote: c.poolQuote ?? null, poolVirtualQuote: c.poolVirtualQuote ?? null,
      createdAt: c.createdAt ?? null, createdSlot: c.createdSlot ?? null, createdProbe: c.createdProbe === 2 ? 2 : c.createdProbe ? 1 : 0, shares: c.shares ? JSON.stringify(c.shares) : null, sharesAt: c.sharesAt ?? 0,
      refreshedAt: c.refreshedAt ?? 0, updatedAt: c.updatedAt ?? Date.now(), feePaid: c.feePaid ?? null, launcher: c.launcher ?? null, createdBefore: c.createdBefore ?? null,
    });
  }
  /** Moves a coin's `updated_at` (ms) forward without rewriting the row (a child's trade changes the parent's locked value). */
  touchCoin(mint, at) { this.q.coinTouch.run(at, mint, at); }
  /** Writes many refreshedAt stamps (`[[mint, at]]`) in one transaction (a refresh tick's unchanged curves); returns how many rows moved. */
  refreshedMany(rows) { let n = 0; if (rows.length) this.transaction(() => { for (const [mint, at] of rows) n += Number(this.q.coinRefreshed.run(at, mint).changes); }); return n; }
  allCoins() {
    return this.q.coinsAll.all().map((r) => ({
      mint: r.mint, curve: r.curve, depth: r.depth, quoteMint: r.quote_mint, creator: r.creator, tracked: !!r.tracked,
      virtualTokenReserves: r.vtr, virtualQuoteReserves: r.vqr, realTokenReserves: r.rtr, realQuoteReserves: r.rqr, tokenTotalSupply: r.supply, initialVirtualQuoteReserves: r.ivqr,
      complete: !!r.complete, migrated: !!r.migrated, mayhem: !!r.mayhem, holderReward: !!r.holder_reward, creatorFeeBps: r.creator_fee_bps,
      pool: r.pool, poolBaseVault: r.pool_base_vault, poolQuoteVault: r.pool_quote_vault, poolBase: r.pool_base, poolQuote: r.pool_quote, poolVirtualQuote: r.pool_vquote ?? null,
      createdAt: r.created_at, createdSlot: r.created_slot, createdProbe: r.created_probe === 2 ? 2 : !!r.created_probe, shares: r.shares ? JSON.parse(r.shares) : null, sharesAt: r.shares_at,
      refreshedAt: r.refreshed_at, updatedAt: r.updated_at, feePaid: r.fee_paid ?? null, launcher: r.launcher ?? null, createdBefore: r.created_before ?? null,
    }));
  }

  /**
   * Inserts a trade. Returns whether the row is new: a replayed (sig, mint, idx) — both live streams can
   * deliver one transaction — is ignored, so the in-memory activity counters never count it twice.
   *
   * Retention per mint (DESIGN §6.5): its newest `keep` rows (2 000) whatever their age, and every row of the last
   * 24 h up to `max` (50 000). The 24 h part is what the activity counters are seeded from at boot: a graduated coin
   * makes thousands of pool trades a day, and capped at 2 000 its 24 h volume fell to its last hour or two on every
   * restart. The trim runs once per `every` new rows of a mint, not per insert: on a mint at the cap it used to cost
   * 1.5 ms a trade (a 2 000-row subquery to delete one row).
   */
  insertTrade(t, keep = TRADE_KEEP, { max = 50_000, every = 200, dayS = TRADE_DAY_S } = {}) {
    const r = this.q.tradeInsert.run({ sig: t.sig, mint: t.mint, idx: t.idx ?? 0, slot: t.slot, time: t.time, isBuy: t.isBuy ? 1 : 0, user: t.user, baseAmount: t.baseAmount, quoteAmount: t.quoteAmount, priceQuote: t.priceQuote, priceUsd: t.priceUsd ?? null, valueUsd: t.valueUsd ?? null });
    if (!(Number(r.changes) > 0)) return false;
    const n = (this.tradeAdds.get(t.mint) ?? 0) + 1;
    if (n < every) { this.tradeAdds.set(t.mint, n); return true; }
    this.tradeAdds.delete(t.mint);
    if (this.trimQueue) { this.trimQueue.set(t.mint, null); return true; } // trimStep does it, a few rows at a time
    this.q.tradeTrimOld.run(t.mint, Math.floor(Date.now() / 1000) - dayS, keep);
    if (max > keep) this.q.tradeTrim.run(t.mint, t.mint, max);
    return true;
  }
  /**
   * The server's way to trim: insertTrade only notes the coin, and trimStep (a timer) deletes a few rows a call. In the
   * insert, a busy coin's trim (200 rows and a list of up to 50,000) held the loop 0.1-1 s, about ten times a minute
   * (Dec 13 2026), and every launch waited behind it.
   */
  trimInSteps() { this.trimQueue ??= new Map(); return this; }
  /** Deletes up to `rows` of the oldest rows due of the coin first in line; the same rows as insertTrade's own trim. Returns how many. */
  trimStep(rows = 20, { keep = TRADE_KEEP, max = 50_000, dayS = TRADE_DAY_S } = {}) {
    const first = this.trimQueue?.entries().next().value;
    if (!first) return 0;
    const mint = first[0];
    let b = first[1];
    if (!b) { // kept: the newest `keep` rows and the last day's, at most `max` in all. Everything before `b` goes.
      const nth = (n) => this.q.trimNth.get(mint, n - 1), older = (x, y) => (x.time - y.time || x.id - y.id) < 0;
      const k = nth(keep), day = { time: Math.floor(Date.now() / 1000) - dayS, id: 0 };
      b = k && (older(k, day) ? k : day);
      const m = b && max > keep ? nth(max) : null;
      if (m && older(b, m)) b = m;
      if (!b) { this.trimQueue.delete(mint); return 0; }
      this.trimQueue.set(mint, b);
    }
    const ids = this.q.trimRows.all(mint, b.time, b.time, b.id, rows);
    if (ids.length) this.transaction(() => { for (const r of ids) this.q.trimDrop.run(r.id); });
    if (ids.length < rows) this.trimQueue.delete(mint);
    return ids.length;
  }
  static trade(r) { return { sig: r.sig, mint: r.mint, slot: r.slot, time: r.time, isBuy: !!r.is_buy, user: r.user, baseAmount: r.base_amount, quoteAmount: r.quote_amount, priceQuote: r.price_quote, priceUsd: r.price_usd, valueUsd: r.value_usd }; }
  tradesFor(mint, limit = 50) { return this.q.tradesFor.all(mint, limit).map(Db.trade); }
  tradesSince(mint, since) { return this.q.tradesSince.all(mint, since).map(Db.trade); }
  /** The mint's trades with `from <= time < to`, in (time, slot, rowid) order (as tradesSince). */
  tradesRange(mint, from, to) { return this.q.tradesRange.all(mint, from, to).map(Db.trade); }
  /** The time of the mint's newest trade strictly before `t`; null when it has none. */
  tradeTimeBefore(mint, t) { return this.q.tradeTimeBefore.get(mint, t)?.t ?? null; }
  /** Every stored trade at or after `sinceS`, oldest first (trades_time index): what seeds the activity counters at boot. */
  /** Trades since `sinceS` in time order, one at a time: the boot seed reads millions of rows, and as one array they were 1.7 GB of heap at 3M. */
  *tradesWindow(sinceS) { for (const r of this.q.tradesWindow.iterate(sinceS)) yield { mint: r.mint, slot: r.slot, time: r.time, isBuy: !!r.is_buy, valueUsd: r.value_usd, priceUsd: r.price_usd, user: r.user, baseAmount: r.base_amount }; }
  /** `{ bought, sold }`: base units (as numbers) `user` bought and sold of `mint` with `from <= time < to`. */
  creatorFlow(mint, from, to, user) {
    let bought = 0, sold = 0;
    for (const r of this.q.creatorFlow.all(mint, from, to, user)) { if (r.is_buy) bought = r.amt ?? 0; else sold = r.amt ?? 0; }
    return { bought, sold };
  }
  /** The time of the mint's oldest stored trade, or null. */
  tradeFirstTime(mint) { return this.q.tradeFirstTime.get(mint)?.t ?? null; }
  /** The USD price of the mint's newest stored trade that has one, or null. */
  lastPriceUsd(mint) { return this.q.lastPriceUsd.get(mint)?.price_usd ?? null; }
  /** A coin's launch-window creator flow `{ bought, sold, createdAt, sniped }` (lib/wakeups.mjs; `sniped` null when not recorded), or null. */
  launchFlowGet(mint) { const r = this.q.launchFlowGet.get(mint); return r ? { bought: r.bought, sold: r.sold, createdAt: r.created_at, sniped: r.sniped ?? null } : null; }
  /** Story event rows (lib/story-events.mjs: `{ key, started_at, subject, ..., evidence }`), upserted in one transaction. */
  storyEventsPut(rows) {
    if (!rows?.length) return 0;
    let n = 0;
    this.transaction(() => {
      for (const r of rows) {
        n += Number(this.q.storyEventPut.run({ key: r.key, startedAt: r.started_at, subject: r.subject ?? null, firstSeen: r.first_seen ?? null, burstAt: r.first_burst_at ?? null, burstCreators: r.burst_creators ?? null,
          wordsAt: r.words_at ?? null, wordsKind: r.words_kind ?? null, sourcedAt: r.sourced_at ?? null, sourceHandle: r.source_handle ?? null, sourcePostId: r.source_post_id ?? null, sourceLabel: r.source_label ?? null,
          newsType: r.news_type ?? null, withdrawnAt: r.withdrawn_at ?? null, mode: r.mode ?? "shadow", updatedAt: r.updated_at, evidence: JSON.stringify(r.evidence ?? {}) }).changes);
      }
    });
    return n;
  }
  /** Story event rows updated since `since` (unix s), newest first (a cut at `limit` keeps the newest), in the shape storyEventsPut takes. */
  storyEventsRecent(since, limit = 5000) {
    return this.q.storyEventsRecent.all(since, limit).map((x) => ({ key: x.subject_key, started_at: x.started_at, subject: x.subject, first_seen: x.first_seen, first_burst_at: x.first_burst_at, burst_creators: x.burst_creators,
      words_at: x.words_at, words_kind: x.words_kind, sourced_at: x.sourced_at, source_handle: x.source_handle, source_post_id: x.source_post_id, source_label: x.source_label, news_type: x.news_type,
      withdrawn_at: x.withdrawn_at, updated_at: x.updated_at, evidence: (() => { try { return JSON.parse(x.evidence); } catch { return {}; } })() }));
  }
  /** Deletes up to `limit` story event rows not updated since `cut` (unix s); the count deleted. */
  storyEventsTrim(cut, limit) { return Number(this.q.storyEventsTrim.run(cut, limit).changes); }
  /**
   * Event timing records (lib/event-times.mjs) in one transaction: `records` `[{ key, startedAt, what, ref, mode: once |
   * max | min, t, value, info, at }]`, `coins` `[{ key, startedAt, mint, t, how, narrativeId, postId, unit, fold, at }]`. Only adds
   * information: once never overwrites, max only rises, min only moves earlier (or keeps its time with more). The rows written.
   */
  eventTimesPut(records = [], coins = []) {
    let n = 0;
    this.transaction(() => {
      for (const r of records) {
        const st = r.mode === "max" ? this.q.eventTimeMax : r.mode === "min" ? this.q.eventTimeMin : this.q.eventTimeOnce;
        n += Number(st.run(r.key, r.startedAt, r.what, r.ref ?? "", r.t ?? null, r.value ?? null, r.info == null ? null : JSON.stringify(r.info), r.at).changes);
      }
      for (const c of coins) n += Number(this.q.eventCoinPut.run(c.key, c.startedAt, c.mint, c.t, c.how, c.narrativeId ?? null, c.postId ?? null, c.unit == null ? null : String(c.unit), c.fold ?? null, c.at).changes);
    });
    return n;
  }
  /** A story event row's timing records `[{ what, ref, t, value, info, at }]` (primary key). */
  eventTimesOf(key, startedAt) {
    return this.q.eventTimesOf.all(key, startedAt).map((x) => ({ what: x.what, ref: x.ref, mode: /^(?:first_buyers|earliest_coin|first_coin_key)$/.test(x.what) ? "min" : /^peak/.test(x.what) ? "max" : "once", t: x.t, value: x.value, info: (() => { try { return x.info == null ? null : JSON.parse(x.info); } catch { return null; } })(), at: x.at }));
  }
  /** A story event row's coins `[{ mint, t, how, narrativeId, postId, unit, fold, at }]` (primary key). */
  eventCoinsOf(key, startedAt) { return this.q.eventCoinsOf.all(key, startedAt).map((x) => ({ mint: x.mint, t: x.t, how: x.how, narrativeId: x.narrative_id, postId: x.post_id, unit: x.unit ?? null, fold: x.fold ?? null, at: x.at })); }
  /** Deletes up to `limit` timing records and `limit` coins of rows that started before `cut` (unix s); the count deleted. */
  eventTimesTrim(cut, limit) { return Number(this.q.eventTimesTrim.run(cut, limit).changes) + Number(this.q.eventCoinsTrim.run(cut, limit).changes); }
  /** A story gate pass (the gate was retired Dec 18: no longer called by the server), once per story per hour; false when that hour already has one. */
  /**
   * Wave cards: one hour's page tags (`rows`: `[{ tag, coins, deployers }]`, tag "" the page itself; `pageCoins` the
   * page's coins), one transaction; rows of an hour already written stay (the first write wins). Returns rows inserted.
   */
  topicHoursPut(hour, rows, pageCoins) { let n = 0; if (rows?.length) this.transaction(() => { for (const r of rows) n += Number(this.q.topicHourPut.run(hour, r.tag, r.coins, r.deployers, pageCoins).changes); }); return n; }
  /** The rows of one hour: `[{ tag, coins, deployers, pageCoins }]` (empty when that hour was not written). */
  topicHoursAt(hour) { return this.q.topicHoursAt.all(hour).map((x) => ({ tag: x.tag, coins: x.coins, deployers: x.deployers, pageCoins: x.page_coins })); }
  /** Deletes the hours before `cutHour`, `limit` rows a statement until none is left; returns rows deleted. */
  topicHoursTrim(cutHour, limit = 5_000) { let n = 0, k; do { k = Number(this.q.topicHoursTrim.run(cutHour, limit).changes); n += k; } while (k === limit); return n; }
  /** Themes: one ask or verdict (`{ a, b, kind, verdict, at, v }`, v the Pick version, 1 when absent), replacing the row of the same (a, b, kind, v). */
  tagLinkPut({ a, b = "", kind, verdict, at, v = 1 }) { return Number(this.q.tagLinkPut.run(a, b, kind, String(verdict), at, v).changes) > 0; }
  /** Themes: the rows written at `since` (unix s) or later, every version: `[{ a, b, kind, verdict, at, v }]`. */
  tagLinksSince(since) { return this.q.tagLinksSince.all(since).map((x) => ({ a: x.a, b: x.b, kind: x.kind, verdict: x.verdict, at: x.at, v: x.v })); }
  /** Themes: deletes the rows written before `cut` (unix s); returns rows deleted (a small table: one statement). */
  tagLinksTrim(cut) { return Number(this.q.tagLinksTrim.run(cut).changes); }
  storyGatePut({ key, hour, at, mode, title = null, v }) { return Number(this.q.storyGatePut.run(key, hour, at, mode, title, v.buyers, v.lift, v.inflowSol, v.coins5, v.word?.word ?? null, JSON.stringify(v)).changes) > 0; }
  /** The story gate's passes since `since` (unix s), newest first. */
  storyGateRecent(since, limit = 200) { return this.q.storyGateRecent.all(since, limit).map((x) => ({ key: x.story_key, hour: x.hour, at: x.at, mode: x.mode, title: x.title, buyers: x.buyers, lift: x.lift, inflowSol: x.inflow_sol, coins5: x.coins5, word: x.word, why: JSON.parse(x.why) })); }
  /** The story gate's passes with `from <= at < to`, oldest first (the story timeline). */
  storyGateIn(from, to, limit = 5000) { return this.q.storyGateIn.all(from, to, limit).map((x) => ({ key: x.story_key, at: x.at, title: x.title, buyers: x.buyers, lift: x.lift, inflowSol: x.inflow_sol, coins5: x.coins5, word: x.word })); }
  /** The trending gate's passes with `from <= at < to`, oldest first (the story timeline). */
  trendGateIn(from, to, limit = 5000) { return this.q.trendGateIn.all(from, to, limit).map((x) => ({ mint: x.mint, at: x.at, createdAt: x.created_at, outcome: x.outcome, symbol: x.symbol, mcapUsd: x.mcap_usd })); }
  /** One pass of the trending gate (lib/trend-gate.mjs); false when the mint was already recorded. */
  trendGatePut({ mint, at, createdAt = null, outcome, symbol = null, name = null, mcapUsd = null, why }) { return Number(this.q.trendGatePut.run(mint, at, createdAt, outcome, symbol, name, mcapUsd, JSON.stringify(why ?? {})).changes) > 0; }
  /** The gate's passes since `since` (unix s), newest first. */
  /** Every mint the gate promoted (the model's Discover-only set, lib/model.mjs discoverOnly): a few thousand a day at most. */
  /** Every mint let in early that has not passed (model.provisional), and the pass of one: its row becomes a promotion's. */
  trendGateEarly() { return this.q.trendGateEarly.all().map((x) => x.mint); }
  trendGateConfirm({ mint, at, mcapUsd = null, why }) { return Number(this.q.trendGateConfirm.run(at, mcapUsd, JSON.stringify(why ?? {}), mint).changes) > 0; }
  /** TREND_REJUDGE: an earlier capped / shadow row of `mint` takes `outcome` (promoted); whether a row changed. */
  trendGateRedo({ mint, outcome = "promoted", at, mcapUsd = null, why }) { return Number(this.q.trendGateRedo.run(outcome, at, mcapUsd, JSON.stringify(why ?? {}), mint).changes) > 0; }
  /** The Discover-only coins: the gate's promotions and the missed plain SOL coins added later (MISSED_COINS, outcome "missed"). */
  trendGatePromoted() { return this.q.trendGatePromoted.all().map((x) => x.mint); }
  /** The gate's (or the missed-coin look-up's) outcome for one mint, null when it has no row: one primary-key read. */
  trendGateOutcome(mint) { return this.q.trendGateOutcome.get(mint)?.outcome ?? null; }
  /** Passes recorded per outcome, all time: `{ shadow, promoted, capped, tree }` (health; read once at boot). */
  trendGateCounts() { const out = {}; for (const x of this.q.trendGateCounts.all()) out[x.outcome] = Number(x.n); return out; }
  /**
   * Read-all (lib/read-all.mjs): creates table coin_file and its statements. Called by the ReadAll constructor only, so
   * READ_ALL=off creates nothing. Idempotent.
   */
  ensureCoinFile() {
    if (this.qf) return this.qf;
    this.db.exec(COIN_FILE_SCHEMA);
    const p = (sql) => this.db.prepare(sql);
    const cols = "mint, kind, seen_at, created_at, uri, name, symbol, description, twitter, website, telegram, image, post_id, details_at, state, error, tries";
    const vals = cols.split(", ").map((c) => `:${c}`).join(", ");
    const upd = cols.split(", ").filter((c) => !["mint", "kind", "seen_at"].includes(c)).map((c) => (c === "created_at" ? "created_at = COALESCE(coin_file.created_at, excluded.created_at)" : `${c} = excluded.${c}`)).join(", ");
    this.qf = {
      // One row per mint. A second write keeps the first kind and seen_at, and never puts a non-ok state over an ok row.
      put: p(`INSERT INTO coin_file (${cols}) VALUES (${vals}) ON CONFLICT(mint) DO UPDATE SET ${upd} WHERE coin_file.state IS NOT 'ok' OR excluded.state = 'ok'`),
      has: p("SELECT 1 FROM coin_file WHERE mint = ?"),
      get: p("SELECT * FROM coin_file WHERE mint = ?"),
      byUri: p("SELECT * FROM coin_file WHERE uri = ? LIMIT 50"),
      byPost: p("SELECT * FROM coin_file WHERE post_id = ? LIMIT 50"), // HEADER_NOW (lib/header-now.mjs): the launches that link a post (index coin_file_post)
      recentPosts: p("SELECT * FROM coin_file WHERE seen_at >= ? AND post_id IS NOT NULL AND state = 'ok' ORDER BY seen_at LIMIT ?"), // X_LINE's boot replay (index coin_file_seen)
      count: p("SELECT count(*) n FROM coin_file"),
      trimOld: p("DELETE FROM coin_file WHERE mint IN (SELECT mint FROM coin_file WHERE seen_at < ? ORDER BY seen_at LIMIT ?)"),
      trimOver: p("DELETE FROM coin_file WHERE mint IN (SELECT mint FROM coin_file ORDER BY seen_at LIMIT ?)"),
      // rows a stopped server left 'queued' (their reads died with it), in the last hour before its newest row (seen_at index)
      restart: p("UPDATE coin_file SET state = 'error', error = 'restart' WHERE seen_at >= (SELECT max(seen_at) FROM coin_file) - 3600000 AND state = 'queued'"),
    };
    return this.qf;
  }
  /**
   * Writes rows (`{ mint, kind, seen_at, ... }`, the coin_file columns) in one transaction; returns rows written. With
   * `out`, `out.inserted` is the count of mints that had no row before (the caller keeps its row count without count(*)).
   */
  coinFilePutMany(rows, out = null) {
    const q = this.ensureCoinFile();
    let n = 0, ins = 0;
    if (rows?.length) this.transaction(() => { for (const r of rows) { const had = out ? !!q.has.get(r.mint) : true; const c = Number(q.put.run(Db.coinFileRow(r)).changes); n += c; if (!had && c) ins++; } });
    if (out) out.inserted = ins;
    return n;
  }
  static coinFileRow(r) {
    const v = (k) => r[k] ?? null;
    return { mint: r.mint, kind: v("kind"), seen_at: v("seen_at"), created_at: v("created_at"), uri: v("uri"), name: v("name"), symbol: v("symbol"), description: v("description"), twitter: v("twitter"), website: v("website"), telegram: v("telegram"), image: v("image"), post_id: v("post_id"), details_at: v("details_at"), state: v("state"), error: v("error"), tries: v("tries") };
  }
  /** One mint's row (the coin_file columns as named there), or null: one primary-key read. */
  coinFileGet(mint) { return this.ensureCoinFile().get.get(mint) ?? null; }
  /** The rows of one metadata uri (at most 50). */
  coinFileByUri(uri) { return this.ensureCoinFile().byUri.all(uri); }
  /** The rows that link X post `id` (at most 50; HEADER_NOW). */
  coinFileByPost(id) { return this.ensureCoinFile().byPost.all(id); }
  /** X_LINE (index.mjs boot replay): ok rows seen at or after `sinceMs` that link a post, oldest first, at most `limit`. */
  coinFileRecentPosts(sinceMs, limit = 5_000) { return this.ensureCoinFile().recentPosts.all(sinceMs, limit); }
  /** count(*): scans an index; read-all calls it once at start, never per tick. */
  coinFileCount() { return Number(this.ensureCoinFile().count.get().n); }
  /** Rows a stopped server left 'queued' become error 'restart'; returns how many. */
  coinFileRestart() { return Number(this.ensureCoinFile().restart.run().changes); }
  /**
   * One chunk of trimming: up to `limit` rows seen before `cutMs` (ms); when none were that old and `maxRows` is given,
   * up to `limit` of the oldest rows over that cap. `rows`: the caller's row count (counted here when not given).
   * Returns rows deleted. A caller with more to trim calls again on its next tick.
   */
  coinFileTrim(cutMs, limit = 2_000, maxRows = Infinity, rows = null) {
    const q = this.ensureCoinFile();
    let n = Number(q.trimOld.run(cutMs, limit).changes);
    if (!n && Number.isFinite(maxRows)) { const over = (rows ?? this.coinFileCount()) - maxRows; if (over > 0) n += Number(q.trimOver.run(Math.min(over, limit)).changes); }
    return n;
  }
  /**
   * STORY_INDEX (lib/story-index.mjs): creates the sx_ tables, the post_links indexes it reads and their statements.
   * Called by the StoryIndex constructor and the story scripts only, so STORY_INDEX=off creates nothing. Idempotent.
   */
  ensureStoryIndex() {
    if (this.qs) return this.qs;
    for (const [t, col, type] of SX_ADDED) {
      const has = this.db.prepare(`PRAGMA table_info(${t})`).all();
      if (has.length && !has.some((c) => c.name === col)) this.db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${type}`);
    }
    this.db.exec(STORY_INDEX_SCHEMA);
    const p = (sql) => this.db.prepare(sql);
    const q = {
      storyGet: p("SELECT * FROM sx_stories WHERE id = ?"),
      storyPut: p(`INSERT INTO sx_stories (id, first_at, last_at, members, chapters, merged_into, start_mint, start_rule) VALUES (:id, :first_at, :last_at, :members, :chapters, :merged_into, :start_mint, :start_rule)
        ON CONFLICT(id) DO UPDATE SET first_at = excluded.first_at, last_at = excluded.last_at, members = excluded.members, chapters = excluded.chapters, merged_into = excluded.merged_into, start_mint = excluded.start_mint, start_rule = excluded.start_rule`),
      storyMax: p("SELECT max(id) AS n FROM sx_stories"),
      memberGet: p("SELECT * FROM sx_members WHERE mint = ?"),
      memberHas: p("SELECT 1 FROM sx_members WHERE mint = ?"),
      memberPut: p("INSERT OR REPLACE INTO sx_members (mint, story_id, rule, at, join_id) VALUES (:mint, :story_id, :rule, :at, :join_id)"),
      memberDel: p("DELETE FROM sx_members WHERE mint = ?"),
      membersOf: p("SELECT count(*) AS n FROM sx_members WHERE story_id = ?"),
      // STORY_CARDS (lib/story-index.mjs membersOfStory): a story's first members, index sx_members_story_at (no sort)
      membersOfStory: p("SELECT mint, rule, at FROM sx_members WHERE story_id = ? ORDER BY at LIMIT ?"),
      // BORROWED_POST (lib/story-index.mjs #borrowGuard): a hold row already written for this coin and story (index sx_joins_mint)
      heldHas: p("SELECT 1 FROM sx_joins WHERE mint = ? AND story_id = ? AND kind = 'candidate' AND rule = 'post' AND evidence LIKE '%\"reason\":\"borrowed_post\"%' LIMIT 1"),
      keyGet: p("SELECT * FROM sx_keys WHERE key = ?"),
      keyRange: p("SELECT * FROM sx_keys WHERE key >= ? AND key < ? LIMIT 50"),
      keyPut: p("INSERT OR IGNORE INTO sx_keys (key, story_id, at, join_id, mint) VALUES (:key, :story_id, :at, :join_id, :mint)"),
      // the live stories holding ticker keys t:<T>:* (a story active since ?), at most ? (a full page: treat as more)
      tickerLive: p("SELECT DISTINCT k.story_id AS id FROM sx_keys k JOIN sx_stories s ON s.id = k.story_id WHERE k.key >= ? AND k.key < ? AND s.last_at >= ? AND s.members > 0 LIMIT ?"),
      keyMove: p("UPDATE sx_keys SET story_id = :to WHERE key = :key AND story_id = :from"),
      keyDel: p("DELETE FROM sx_keys WHERE key = ? AND story_id = ?"),
      joinPut: p("INSERT INTO sx_joins (id, story_id, mint, rule, evidence, at, chapter, kind, signs, would_join, via_join) VALUES (:id, :story_id, :mint, :rule, :evidence, :at, :chapter, :kind, :signs, :would_join, :via_join)"),
      joinGet: p("SELECT * FROM sx_joins WHERE id = ?"),
      joinMax: p("SELECT max(id) AS n FROM sx_joins"),
      // the join / key rows that matched a key (or member) row ? registered: undo follows them
      joinsVia: p("SELECT * FROM sx_joins WHERE via_join = ? AND kind IN ('join', 'key') AND undone_at IS NULL LIMIT 5000"),
      // the keys a member learnt later in a story
      keyRowsOf: p("SELECT * FROM sx_joins WHERE mint = ? AND story_id = ? AND kind = 'key' AND undone_at IS NULL"),
      joinLive: p("SELECT * FROM sx_joins WHERE mint = ? AND kind = 'join' AND undone_at IS NULL ORDER BY id DESC LIMIT 1"),
      joinsByRule: p("SELECT * FROM sx_joins WHERE rule = ? AND kind = 'join' AND at >= ? AND undone_at IS NULL AND id > ? ORDER BY id LIMIT ?"),
      joinUndo: p("UPDATE sx_joins SET undone_at = ? WHERE id = ? AND undone_at IS NULL"),
      joinMints: p("SELECT DISTINCT mint FROM sx_joins WHERE mint > ? ORDER BY mint LIMIT ?"),
      storyRecount: p("UPDATE sx_stories SET members = :n, merged_into = CASE WHEN :n > 0 THEN NULL ELSE merged_into END WHERE id = :id"),
      storyIds: p("SELECT id FROM sx_stories WHERE id > ? ORDER BY id LIMIT ?"),
      outWatch: p("INSERT INTO sx_outcomes (mint, seen_at, bar) VALUES (:mint, :seen_at, 'watching') ON CONFLICT(mint) DO NOTHING"),
      outSwept: p(`INSERT INTO sx_outcomes (mint, seen_at, bar, counted, inflow_sol, trades, buys, swept_at) VALUES (:mint, :seen_at, :bar, :counted, :inflow_sol, :trades, :buys, :swept_at)
        ON CONFLICT(mint) DO UPDATE SET bar = CASE WHEN sx_outcomes.bar = 'tracked' THEN 'tracked' ELSE excluded.bar END, counted = excluded.counted, inflow_sol = excluded.inflow_sol, trades = excluded.trades, buys = excluded.buys, swept_at = excluded.swept_at`),
      outTracked: p("INSERT INTO sx_outcomes (mint, seen_at, bar) VALUES (:mint, :seen_at, 'tracked') ON CONFLICT(mint) DO UPDATE SET bar = 'tracked'"),
      outStory: p("UPDATE sx_outcomes SET story_id = :story_id WHERE mint = :mint"),
      outCheck1: p("UPDATE sx_outcomes SET mcap_1h = :mcap, holders_1h = :holders, checked = checked | 1 WHERE mint = :mint"),
      outCheck6: p("UPDATE sx_outcomes SET mcap_6h = :mcap, holders_6h = :holders, checked = checked | 2 WHERE mint = :mint"),
      outCheck24: p("UPDATE sx_outcomes SET mcap_24h = :mcap, holders_24h = :holders, checked = checked | 4 WHERE mint = :mint"),
      outGet: p("SELECT * FROM sx_outcomes WHERE mint = ?"),
      // tracked launches seen at or after ? (ms) with a check still to do, oldest first (index sx_outcomes_seen)
      // (the partial index sx_outcomes_due holds only these rows)
      outDue: p("SELECT mint, seen_at, checked FROM sx_outcomes WHERE seen_at >= ? AND bar = 'tracked' AND checked < 7 ORDER BY seen_at LIMIT ?"),
      // trimming: members with their join / key rows; candidate and bridge rows apart; join / key rows of no member
      trimMembersOld: p("SELECT mint FROM sx_members WHERE at < ? ORDER BY at LIMIT ?"),
      trimMembersOver: p("SELECT mint FROM sx_members ORDER BY at LIMIT ?"),
      joinsOfMintDel: p("DELETE FROM sx_joins WHERE mint = ? AND kind IN ('join', 'key')"),
      trimKindOld: p("DELETE FROM sx_joins WHERE id IN (SELECT id FROM sx_joins WHERE kind = ? AND at < ? ORDER BY at LIMIT ?)"),
      trimKindOver: p("DELETE FROM sx_joins WHERE id IN (SELECT id FROM sx_joins WHERE kind = ? ORDER BY at LIMIT ?)"),
      trimHeldOld: p("DELETE FROM sx_joins WHERE id IN (SELECT j.id FROM sx_joins j WHERE j.kind = ? AND j.at < ? AND NOT EXISTS (SELECT 1 FROM sx_members m WHERE m.mint = j.mint) ORDER BY j.at LIMIT ?)"),
      linksTo: p("SELECT post_id FROM post_links WHERE to_post_id = ? AND to_kind = 'post' LIMIT 20"),
      linksUrl: p("SELECT post_id FROM post_links WHERE url = ? LIMIT 20"),
    };
    for (const [t, [pk, col]] of Object.entries(SX_TABLES)) {
      q[`count_${t}`] = p(`SELECT count(*) AS n FROM ${t}`);
      if (t === "sx_members" || t === "sx_joins") continue; // trimmed by sxTrim's own rules
      q[`trimOld_${t}`] = p(`DELETE FROM ${t} WHERE ${pk} IN (SELECT ${pk} FROM ${t} WHERE ${col} < ? ORDER BY ${col} LIMIT ?)`);
      q[`trimOver_${t}`] = p(`DELETE FROM ${t} WHERE ${pk} IN (SELECT ${pk} FROM ${t} ORDER BY ${col} LIMIT ?)`);
    }
    this.qs = q;
    return q;
  }
  /**
   * Runs buffered story-index writes `ops` (`[statement name, params, table?]`, params named, an array of positional
   * values or one value; in order) in one transaction; returns how many ran. `added` (optional): per `table` named in an
   * op, how many of its statements changed a row (an ignored insert adds nothing). A statement that throws ends the
   * transaction (rolled back) and is rethrown.
   */
  sxPutMany(ops, added = null) {
    const q = this.ensureStoryIndex();
    let n = 0;
    const got = {};
    if (ops?.length) this.transaction(() => { for (const [name, params, table] of ops) { const st = q[name]; if (!st) throw new Error(`sx: no statement ${name}`); const r = Array.isArray(params) ? st.run(...params) : st.run(params); n++; if (table && Number(r.changes) > 0) got[table] = (got[table] ?? 0) + 1; } });
    if (added) for (const [t, v] of Object.entries(got)) added[t] = (added[t] ?? 0) + v;
    return n;
  }
  /**
   * STORY_LOGO (lib/story-logo.mjs): table sx_logos (one row per launch with a logo: its launch time, logo address, pHash
   * as 16 hex digits (null until its thumbnail was hashed), grey spread, creator, folded ticker, launchpad class, and
   * linked = 1 once it joined (or in shadow would join) a story by its logo) and its statements, added to the story
   * index's (sxPutMany runs them). Called only when STORY_LOGO is not off, so off creates nothing. Idempotent.
   */
  ensureStoryLogo() {
    const q = this.ensureStoryIndex();
    if (q.logoPut) return q;
    this.ensureCoinFile(); // the boot seed reads it (STORY_INDEX runs only with READ_ALL, which made it already)
    this.db.exec(`CREATE TABLE IF NOT EXISTS sx_logos (mint TEXT PRIMARY KEY, at INTEGER NOT NULL, url TEXT, hash TEXT, sd INTEGER, creator TEXT, ticker TEXT, pad TEXT, linked INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sx_logos_at ON sx_logos(at);`);
    const p = (sql) => this.db.prepare(sql);
    q.logoPut = p(`INSERT INTO sx_logos (mint, at, url, hash, sd, creator, ticker, pad, linked) VALUES (:mint, :at, :url, :hash, :sd, :creator, :ticker, :pad, :linked)
      ON CONFLICT(mint) DO UPDATE SET url = excluded.url, hash = COALESCE(excluded.hash, sx_logos.hash), sd = COALESCE(excluded.sd, sx_logos.sd), creator = COALESCE(excluded.creator, sx_logos.creator), ticker = excluded.ticker, pad = excluded.pad, linked = max(sx_logos.linked, excluded.linked)`);
    q.logoLinked = p("UPDATE sx_logos SET linked = 1 WHERE mint = ?");
    q.logoUnlink = p("UPDATE sx_logos SET linked = 0 WHERE mint = ?"); // undoJoins of a logo join
    q.logoPage = p("SELECT * FROM sx_logos WHERE (at > ? OR (at = ? AND mint > ?)) ORDER BY at, mint LIMIT ?");
    q.logoCount = p("SELECT count(*) AS n FROM sx_logos");
    q.logoTrim = p("DELETE FROM sx_logos WHERE mint IN (SELECT mint FROM sx_logos WHERE at < ? ORDER BY at LIMIT ?)");
    // the boot seed (an empty sx_logos): coin_file rows with a logo seen after (seen_at, mint) (index coin_file_seen, which
    // holds the primary key, so the order needs no sort), with the launch wallet where the coins table has the coin
    q.logoSeedPage = p(`SELECT f.mint, f.seen_at, f.symbol, f.image, COALESCE(c.launcher, c.creator) AS creator FROM coin_file f LEFT JOIN coins c ON c.mint = f.mint
      WHERE f.seen_at >= ? AND (f.seen_at > ? OR f.mint > ?) AND f.image IS NOT NULL ORDER BY f.seen_at, f.mint LIMIT ?`);
    q.logoGet = p("SELECT linked FROM sx_logos WHERE mint = ?");
    // a launch's wallet after a restart (the index's launch cache lost it): its CreateEvent wallet, else the curve creator
    q.logoCreator = p("SELECT COALESCE(launcher, creator) AS creator FROM coins WHERE mint = ?");
    return q;
  }
  /** sx_logos row of `mint` ({ linked }) or null. */
  sxLogoGet(mint) { return this.ensureStoryLogo().logoGet.get(mint) ?? null; }
  /** The launch wallet of `mint` from the coins table, or null. */
  sxCreatorOf(mint) { return this.ensureStoryLogo().logoCreator.get(mint)?.creator ?? null; }
  /** sx_logos rows launched after (`at`, `mint`) in launch order, at most `limit`. */
  sxLogoPage(at, mint, limit = 2_000) { return this.ensureStoryLogo().logoPage.all(at, at, mint ?? "", limit); }
  sxLogoCount() { return Number(this.ensureStoryLogo().logoCount.get().n); }
  /** Deletes up to `limit` sx_logos rows launched before `cutMs`; returns how many. */
  sxLogoTrim(cutMs, limit = 500) { return Number(this.ensureStoryLogo().logoTrim.run(cutMs, limit).changes); }
  /** coin_file rows with a logo seen after (`sinceMs`, `afterMint`), oldest first (the logo index's boot seed). */
  sxLogoSeedPage(sinceMs, limit = 500, afterMint = "") { return this.ensureStoryLogo().logoSeedPage.all(sinceMs, sinceMs, afterMint ?? "", limit); }
  sxStory(id) { return this.ensureStoryIndex().storyGet.get(id) ?? null; }
  sxStoryMax() { return Number(this.ensureStoryIndex().storyMax.get()?.n ?? 0); }
  sxJoinMax() { return Number(this.ensureStoryIndex().joinMax.get()?.n ?? 0); }
  /** The live stories (members > 0, last_at >= `sinceMs`) holding a t:<ticker>: key, at most `limit` ids. */
  sxTickerLive(ticker, sinceMs, limit = 4) { return this.ensureStoryIndex().tickerLive.all(`t:${ticker}:`, `t:${ticker}:\uffff`, sinceMs, limit).map((r) => Number(r.id)); }
  sxMember(mint) { return this.ensureStoryIndex().memberGet.get(mint) ?? null; }
  /** The first `limit` members of story `id`, oldest first (STORY_CARDS; index sx_members_story_at). */
  sxMembersOfStory(id, limit = 12) { return this.ensureStoryIndex().membersOfStory.all(id, limit); }
  /** Whether a BORROWED_POST hold row exists for `mint` in story `id` (one per coin and story, across restarts). */
  sxHeldHas(mint, id) { return !!this.ensureStoryIndex().heldHas.get(mint, id); }
  sxKey(key) { return this.ensureStoryIndex().keyGet.get(key) ?? null; }
  /** Keys starting with `prefix` (at most 50, in key order: a listing for scripts and tests, never a decision; the ticker rule uses sxTickerLive). */
  sxKeysWith(prefix) { return this.ensureStoryIndex().keyRange.all(prefix, `${prefix}￿`); }
  sxOutcome(mint) { return this.ensureStoryIndex().outGet.get(mint) ?? null; }
  /** Starting posts whose link quotes post `id` (index post_links_to; at most 20). */
  sxLinksTo(id) { return this.ensureStoryIndex().linksTo.all(id).map((r) => r.post_id); }
  /** Starting posts whose link leads to `url` (index post_links_url; at most 20). */
  sxLinksUrl(url) { return this.ensureStoryIndex().linksUrl.all(url).map((r) => r.post_id); }
  /** Tracked launches seen at or after `sinceMs` with a 1 h / 6 h / 24 h check still to do, oldest first, at most `limit`. */
  sxDue(sinceMs, limit = 500) { return this.ensureStoryIndex().outDue.all(sinceMs, limit); }
  /** count(*) of each sx_ table (index scans). */
  sxCounts() { return Object.fromEntries(Object.keys(SX_TABLES).map((t) => [t, this.sxCount(t)])); }
  /** count(*) of one sx_ table. */
  sxCount(t) { if (!SX_TABLES[t]) throw new Error(`sx: no table ${t}`); return Number(this.ensureStoryIndex()[`count_${t}`].get().n); }
  /**
   * One chunk of trimming of table `t`: up to `limit` rows older than `cutMs`; when none were that old, up to `limit` of
   * the oldest over `maxRows` (`rows`: the caller's count). Returns rows deleted from `t` (coinFileTrim's shape); `also`
   * (optional) gets the rows deleted from other tables with them. sx_members: each member goes with its join and key rows
   * (one transaction), so a held member always keeps its stored reason. sx_joins: candidate rows, then bridge rows, by
   * age and over the cap; join and key rows only by age and only once no member holds their launch.
   */
  sxTrim(t, cutMs, limit = 500, maxRows = Infinity, rows = null, also = null) {
    const q = this.ensureStoryIndex();
    if (!SX_TABLES[t]) throw new Error(`sx: no table ${t}`);
    const over = () => (Number.isFinite(maxRows) ? (rows ?? Number(q[`count_${t}`].get().n)) - maxRows : 0);
    if (t === "sx_members") {
      let mints = q.trimMembersOld.all(cutMs, limit);
      if (!mints.length) { const o = over(); if (o > 0) mints = q.trimMembersOver.all(Math.min(o, limit)); }
      let n = 0, j = 0;
      if (mints.length) this.transaction(() => { for (const { mint } of mints) { n += Number(q.memberDel.run(mint).changes); j += Number(q.joinsOfMintDel.run(mint).changes); } });
      if (also && j) also.sx_joins = (also.sx_joins ?? 0) + j;
      return n;
    }
    if (t === "sx_joins") {
      let n = 0;
      for (const kind of ["candidate", "bridge"]) if (n < limit) n += Number(q.trimKindOld.run(kind, cutMs, limit - n).changes);
      for (const kind of ["join", "key"]) if (n < limit) n += Number(q.trimHeldOld.run(kind, cutMs, limit - n).changes);
      if (!n) { let o = over(); for (const kind of ["candidate", "bridge"]) if (o > 0) { const d = Number(q.trimKindOver.run(kind, Math.min(o, limit - n)).changes); n += d; o -= d; } }
      return n;
    }
    let n = Number(q[`trimOld_${t}`].run(cutMs, limit).changes);
    if (!n) { const o = over(); if (o > 0) n += Number(q[`trimOver_${t}`].run(Math.min(o, limit)).changes); }
    return n;
  }
  trendGateRecent(since, limit = 200) { return this.q.trendGateRecent.all(since, limit).map((x) => ({ mint: x.mint, at: x.at, createdAt: x.created_at, outcome: x.outcome, symbol: x.symbol, name: x.name, mcapUsd: x.mcap_usd, why: JSON.parse(x.why) })); }
  /** Writes it unless the coin has one; returns whether it was written. */
  launchFlowPut(mint, bought, sold, createdAt, sniped = null) { return Number(this.q.launchFlowPut.run(mint, bought, sold, createdAt, sniped).changes) > 0; }
  /**
   * Base units (as a number) wallets other than `user` bought of `mint` from its creation `at` through `at + snipeS`, or in
   * its creation slot `slot` (null: none) up to `at + upToS`: the sniper share's rows while they still reach the launch.
   */
  sniperFlow(mint, at, snipeS, user, slot = null, upToS = 600) { return this.q.sniperFlow.get(mint, at, at + upToS, user, at + snipeS, slot ?? -1)?.amt ?? 0; }
  volume24h(mint) { const r = this.q.vol24.get(mint, now() - 86_400); return { trades: r.n, usd: r.usd }; }
  /** A fresh GROUP BY over 24 h of trades; the API reads the in-memory counters (activity.mjs) instead, this is their reference. */
  volume24hAll() { return new Map(this.q.vol24All.all(now() - 86_400).map((r) => [r.mint, { trades: r.n, usd: r.usd }])); }

  metaGet(uri) { const r = this.q.metaGet.get(uri); return r ? Db.meta(r) : null; }
  allMeta() { return this.q.metaAll.all().map(Db.meta); }
  static meta(r) { return { uri: r.uri, image: r.image, description: r.description, twitter: r.twitter, telegram: r.telegram, website: r.website, fetchedAt: r.fetched_at, ok: !!r.ok, error: r.error, attempts: r.attempts ?? 0, deadStreak: r.dead_streak ?? 0 }; }
  metaSet(m) { this.q.metaSet.run({ uri: m.uri, image: m.image ?? null, description: m.description ?? null, twitter: m.twitter ?? null, telegram: m.telegram ?? null, website: m.website ?? null, fetchedAt: m.fetchedAt ?? now(), ok: m.ok ? 1 : 0, error: m.error ?? null, attempts: m.attempts ?? 0, deadStreak: m.deadStreak ?? 0 }); }

  backfillCurveUpsert(c) {
    // one lookup, not #bfWrite's two: the asset walk upserts tens of thousands of rows in one transaction, and an upsert
    // never touches resolved_at or error, so a row it creates is pending and a row it updates keeps its state
    const isNew = this.#bf ? this.#bfState(c.curve) == null : false;
    const r = this.q.bfCurveUpsert.run({ curve: c.curve, depth: c.depth, quoteMint: c.quoteMint ?? null, data: c.data, graduated: c.graduated ? 1 : 0, rq: c.rq });
    if (isNew && this.#bf) this.#bf.total++;
    return r;
  }
  backfillPending(limit) { return this.q.bfCurvePending.all(limit).map((r) => ({ curve: r.curve, depth: r.depth, quoteMint: r.quote_mint, data: r.data })); }
  backfillResolve(curve, mint) { this.#bfWrite(curve, () => this.q.bfCurveResolve.run(mint, now(), curve)); }
  backfillFail(curve, error) { this.#bfWrite(curve, () => this.q.bfCurveFail.run(String(error).slice(0, 200), now(), curve)); }
  /**
   * `{ total, resolved, failed }` over backfill_curves. Counted once, then kept: every write through this class moves
   * them (the upsert, #bfWrite) and a rolled-back transaction restores them. The COUNT reads every row (~450k with their curve
   * data on the local index) and held the event loop ~0.25 s, twice per resolve batch (Nov 13 2026). A row changed
   * by another process (a manual reset of failed rows) shows after backfillRecount() or a restart.
   */
  backfillStats() {
    if (!this.#bf) { const r = this.q.bfCurveStats.get(); this.#bf = { total: r.total ?? 0, resolved: r.resolved ?? 0, failed: r.failed ?? 0 }; }
    return { ...this.#bf };
  }
  /** backfillStats() counted again from the table. */
  backfillRecount() { this.#bf = null; return this.backfillStats(); }
  #bf = null;
  /** The row's state ("resolved" | "failed" | "pending", null when absent) before and after `write`, applied to the counts. */
  #bfWrite(curve, write) {
    if (!this.#bf) return write();
    const before = this.#bfState(curve), r = write(), after = this.#bfState(curve);
    if (before !== after) {
      const b = this.#bf;
      if (before == null) b.total++; else if (before !== "pending") b[before]--;
      if (after == null) b.total--; else if (after !== "pending") b[after]++;
    }
    return r;
  }
  #bfState(curve) { const r = this.q.bfCurveState.get(curve); return !r ? null : r.failed ? "failed" : r.resolved ? "resolved" : "pending"; }
  backfillCurve(curve) { const r = this.q.bfCurveByKey.get(curve); return r ? { curve: r.curve, depth: r.depth, quoteMint: r.quote_mint, data: r.data, mint: r.mint, resolvedAt: r.resolved_at } : null; }
  backfillUnresolvedCurves() { return new Set(this.q.bfCurvesUnresolvedKeys.all().map((r) => r.curve)); }

  // Ledger of the files /api/upload wrote (metahost.mjs garbage-collects unclaimed ones; files
  // written by other tools are not listed and therefore never touched).
  uploadRecord(u) { this.q.uploadInsert.run({ name: u.name, kind: u.kind, pair: u.pair ?? null, ip: u.ip ?? null, bytes: u.bytes ?? 0, at: u.at ?? now() }); }
  uploadsStale(before, limit = 500) { return this.q.uploadStale.all(before, limit).map((r) => ({ name: r.name, kind: r.kind, pair: r.pair, at: r.at })); }
  uploadForget(name) { this.q.uploadDelete.run(name); }
  uploadsUsingImage(name) { return this.q.uploadPairCount.get(name).n; }
  uploadCount() { return this.q.uploadCount.get().n; }

  /**
   * The price a coin last traded at, at or before `t` (unix s), else its first trade after `t`:
   * the reference of a 24 h change (the second case is a coin whose history starts inside the window).
   */
  /** A mint's price row at time `t`: its last trade at or before it (priceAt), its first one after it (priceAfterT). */
  priceAt(mint, t) { const r = this.q.priceBefore.get(mint, t); return r ? { priceQuote: r.price_quote, priceUsd: r.price_usd, time: r.time } : null; }
  /** A mint's last trade at or before `t` that has a USD price, `{ priceUsd, time }` (a trade stored while its quote's USD was unknown is skipped). */
  usdPriceAt(mint, t) { const r = this.q.usdPriceBefore.get(mint, t); return r ? { priceUsd: r.price_usd, time: r.time } : null; }
  priceAfterT(mint, t) { const r = this.q.priceAfter.get(mint, t); return r ? { priceQuote: r.price_quote, priceUsd: r.price_usd, time: r.time } : null; }
  // ---- the trade gap fill (lib/trade-fill.mjs)
  tradeHas(sig, mint) { return !!this.q.tradeHas.get(sig, mint); }
  tradeAfter(mint, t) { const r = this.q.tradeAfter.get(mint, t); return r ? { sig: r.sig, time: r.time } : null; }
  /** The mint's trades with a time in (a, b], counted up to `cap` (the count stops there, so a busy coin costs no more). */
  tradesBetween(mint, a, b, cap = 1000) { return this.q.tradesBetween.get(mint, a, b, cap).n; }
  tradeOldestTime(mint) { return this.q.tradeOldest.get(mint)?.t ?? null; }
  /** The time of the mint's n-th newest trade (1 = the newest); null when it has fewer. */
  tradeNthTime(mint, n) { return n >= 1 ? this.q.trimNth.get(mint, n - 1)?.time ?? null : null; }
  /** The fill's row of a mint, its gap id lists as Sets; null when it has none. */
  fillCoin(mint) {
    const r = this.q.fillCoinGet.get(mint);
    if (!r) return null;
    const ids = (v) => { try { const a = JSON.parse(v); return new Set(Array.isArray(a) ? a.filter(Number.isInteger) : []); } catch { return new Set(); } };
    return { mint: r.mint, done: ids(r.done), whole: ids(r.whole), partial: ids(r.partial), day: r.day, calls: r.calls, rows: r.rows, unread: r.unread, cut: r.cut, at: r.at };
  }
  fillCoinSave(f) { this.q.fillCoinSet.run({ mint: f.mint, done: JSON.stringify([...f.done]), whole: JSON.stringify([...f.whole]), partial: JSON.stringify([...(f.partial ?? [])]), day: f.day ?? 0, calls: f.calls ?? 0, rows: f.rows ?? 0, unread: f.unread ?? 0, cut: f.cut ?? 0, at: f.at ?? 0 }); }
  fillCoinsPrune(beforeS) { return Number(this.q.fillCoinsPrune.run(beforeS).changes); }
  // ---- the chart history (lib/chart-history.mjs): rows come back raw (`pools` and `data` JSON strings), the caller parses them once into its cache
  histGet(mint, res, unit) { return this.q.histGet.get(mint, res, unit) ?? null; }
  histSet(r) { this.q.histSet.run({ mint: r.mint, res: r.res, unit: r.unit, state: r.state, pools: typeof r.pools === "string" ? r.pools : JSON.stringify(r.pools ?? []), covFrom: r.covFrom, covTo: r.covTo, fetchedAt: r.fetchedAt, askedAt: r.askedAt, data: typeof r.data === "string" ? r.data : JSON.stringify(r.data ?? []), migAt: r.migAt ?? null }); }
  histTouch(mint, res, unit, askedAt) { return Number(this.q.histTouch.run(askedAt, mint, res, unit).changes) > 0; }
  samplesGet(mint) { return this.q.samplesGet.get(mint) ?? null; }
  samplesSet(r) { this.q.samplesSet.run({ mint: r.mint, state: r.state, fromT: r.fromT, toT: r.toT, calls: r.calls ?? 0, at: r.at, askedAt: r.askedAt, retryAt: r.retryAt ?? 0, retryExt: r.retryExt ? 1 : 0, data: typeof r.data === "string" ? r.data : JSON.stringify(r.data ?? []) }); }
  samplesTouch(mint, askedAt) { return Number(this.q.samplesTouch.run(askedAt, mint).changes) > 0; }
  /**
   * Drops rows of both tables not asked for since `beforeS`, then the least recently asked past `maxRows` and
   * `maxSampleRows`; `keep` (`{ mint, res, unit }`: the SOL/USD reference) stays while any samples row was written since
   * `beforeS`. Returns how many rows went.
   */
  histPrune(beforeS, maxRows, maxSampleRows, keep = null) {
    const k = [keep?.mint ?? "", keep?.res ?? 0, keep?.unit ?? ""];
    return this.transaction(() => {
      let n = Number(this.q.samplesPruneOld.run(beforeS).changes) + Number(this.q.histPruneOld.run(beforeS, ...k).changes);
      const hs = this.q.histCount.get().n - maxRows;
      if (hs > 0) n += Number(this.q.histPruneOver.run(beforeS, ...k, hs).changes);
      const ss = this.q.samplesCount.get().n - maxSampleRows;
      if (ss > 0) n += Number(this.q.samplesPruneOver.run(ss).changes);
      return n;
    });
  }
  /**
   * Keys `{ mint, res, unit }` of the rows whose data JSON is longer than `minBytes` that were asked before `beforeS` or
   * are past the `keep` most recently asked such rows (lib/chart-history.mjs trims them to their newest candles).
   */
  histDeep(minBytes, keep, beforeS) { return this.q.histDeep.all(minBytes, keep, beforeS).map((r) => ({ mint: r.mint, res: r.res, unit: r.unit })); }
  histCounts() { return { history: this.q.histCount.get().n, samples: this.q.samplesCount.get().n }; }
  // ---- the linked posts' texts (lib/xposts.mjs): one row per X post id, times in unix s
  xpostGet(id) { const r = this.q.xpostGet.get(id); return r ? { id: r.id, state: r.state, handle: r.handle, text: r.text, flagged: !!r.flagged, fetchedAt: r.fetched_at, askedAt: r.asked_at, recheckAt: r.recheck_at } : null; }
  xpostSet(r) { this.q.xpostSet.run({ id: r.id, state: r.state, handle: r.handle ?? null, text: r.text ?? null, flagged: r.flagged ? 1 : 0, fetchedAt: r.fetchedAt, askedAt: r.askedAt, recheckAt: r.recheckAt }); }
  xpostDel(id) { return Number(this.q.xpostDel.run(id).changes) > 0; }
  xpostTouch(id, at) { return Number(this.q.xpostTouch.run(at, id).changes) > 0; }
  /** Writes many asked-for times (`[[id, at]]`) in one transaction; returns how many rows moved. */
  xpostTouchMany(rows) { let n = 0; if (rows.length) this.transaction(() => { for (const [id, at] of rows) n += Number(this.q.xpostTouch.run(at, id).changes); }); return n; }
  /** Drops the rows not asked for since `beforeS`, then the least recently asked past `maxRows`; returns how many went. */
  xpostPrune(beforeS, maxRows) { return this.transaction(() => { let n = Number(this.q.xpostPruneOld.run(beforeS).changes); const over = this.q.xpostCount.get().n - maxRows; if (over > 0) n += Number(this.q.xpostPruneOver.run(over).changes); return n; }); }
  xpostCount() { return this.q.xpostCount.get().n; }
  // ---- what a starting post's link leads to (lib/xposts.mjs link reading): one row per starting post id, times in unix s
  /** `{ postId, kind, toId, host, tries, nextTryAt, at }` or null: `kind` null while the redirect could not be read. */
  linkGet(postId) { const r = this.q.linkGet.get(postId); return r ? { postId: r.post_id, kind: r.to_kind ?? null, toId: r.to_post_id ?? null, host: r.host ?? null, url: r.url ?? null, tries: r.tries, nextTryAt: r.next_try_at, at: r.at } : null; }
  linkSet(l) { this.q.linkSet.run({ postId: l.postId, kind: l.kind ?? null, toId: l.toId ?? null, host: l.host ?? null, url: l.url ?? null, tries: l.tries ?? 0, nextTryAt: l.nextTryAt ?? 0, at: l.at ?? 0 }); }
  /** Drops the link rows whose starting post is no longer stored; returns how many went. */
  linkPrune() { return Number(this.q.linkPrune.run().changes); }
  linkCount() { return this.q.linkCount.get().n; }
  // ---- what coins' linked websites say (lib/site-meta.mjs): one row per url, times in unix s
  /** `{ url, host, state, text, title, siteName, fetchedAt, tries, nextAt }` or null. */
  siteGet(url) { const r = this.q.siteGet.get(url); return r ? { url: r.url, host: r.host, state: r.state, text: r.text ?? null, title: r.title ?? null, siteName: r.site_name ?? null, fetchedAt: r.fetched_at, tries: r.tries, nextAt: r.next_at } : null; }
  siteSet(r) { this.q.siteSet.run({ url: r.url, host: r.host, state: r.state, text: r.text ?? null, title: r.title ?? null, siteName: r.siteName ?? null, fetchedAt: r.fetchedAt, tries: r.tries ?? 0, nextAt: r.nextAt ?? 0 }); }
  /** Drops the rows read before `beforeS`, then the oldest past `maxRows`; returns how many went. */
  sitePrune(beforeS, maxRows) { return this.transaction(() => { let n = Number(this.q.sitePruneOld.run(beforeS).changes); const over = this.q.siteCount.get().n - maxRows; if (over > 0) n += Number(this.q.sitePruneOver.run(over).changes); return n; }); }
  /** Stored pages by state, `{ ok, empty, ... }`. */
  siteCounts() { const o = {}; for (const r of this.q.siteCounts.all()) o[r.state] = r.n; return o; }

  // ---- the narrative tags (lib/narrtags.mjs): the store its tagger reads and writes; times in unix s
  // A narrative row as the tagger reads it: `{ id, title, theme }`, plus `kind` and `about` (null when none) once its
  // kind is known (NARRATIVE_KIND); rows without one read exactly as before.
  // With `live` (NARRATIVE_LIVE=on, docs/STORY-CONTINUE-SPEC.md stage 1) a story listed on Discover counts as seen when
  // it was last listed (`live_at`), so the tagger is offered it however long ago a coin was filed under it; without,
  // exactly the query before it.
  narrRecent(limit = 150, { live = false } = {}) { return (live ? this.q.narrRecentLive : this.q.narrRecent).all(limit).map(narrRow); }
  /** Marks narratives `ids` as listed on Discover at `atS` (never moves `live_at` back), in one transaction; how many rows moved. */
  narrLive(ids, atS) { let n = 0; if (ids?.length) this.transaction(() => { for (const id of ids) n += Number(this.q.narrLive.run(atS, id).changes); }); return n; }
  /**
   * Every narrative for the recall index (NARRATIVE_CONTINUE, lib/narr-recall.mjs): `[{ id, title, about, kind, created,
   * seen, liveAt }]` (times unix s; `liveAt` null when never listed), oldest id first. Read once at start, never by a
   * request.
   */
  narrAll() { return this.q.narrAll.all().map((r) => ({ id: Number(r.id), title: r.title, about: r.about ?? null, kind: r.kind ?? null, created: Number(r.created_at), seen: Number(r.last_seen_at), liveAt: r.live_at == null ? null : Number(r.live_at), kindAt: r.kind_at == null ? null : Number(r.kind_at) })); }
  // ---------------------------------------------------------------- subject joins (lib/subject-join.mjs, SUBJECT_JOIN)
  /** One join made or recorded (`{ mint, rule, at, to_id, from_id, title, about, units, applied, precedent }`), replacing the coin's row of that rule. */
  storyJoinPut(r) { this.q.storyJoinPut.run({ mint: r.mint, rule: r.rule, at: r.at, to_id: r.to_id ?? null, from_id: r.from_id ?? null, title: r.title ?? null, about: r.about ?? null, units: r.units ?? null, applied: r.applied ? 1 : 0, precedent: r.precedent ?? null }); }
  /** Joins at or after `sinceS`, newest first. */
  storyJoinsRecent(sinceS, limit = 1_000) { return this.q.storyJoinsRecent.all(sinceS, limit).map((r) => ({ mint: r.mint, rule: r.rule, at: Number(r.at), to_id: r.to_id == null ? null : Number(r.to_id), from_id: r.from_id == null ? null : Number(r.from_id), title: r.title ?? null, about: r.about ?? null, units: r.units == null ? null : Number(r.units), applied: Number(r.applied), precedent: r.precedent ?? null })); }
  /** Rows older than `cutS`; returns rows deleted. */
  storyJoinsTrim(cutS) { return Number(this.q.storyJoinsTrim.run(cutS).changes); }
  /**
   * The NameBook's start: coins launched after `createdSinceS` (the coins_created index; never a scan of coin_tags,
   * which has no index on its time) whose stored answer was filed or read at or after `atSinceS`, with the narrative
   * they stand under (null: none). `byCode` from story_joins rows of rule name applied by code.
   */
  nameBookRows(createdSinceS, atSinceS) {
    const code = new Set(this.storyJoinsRecent(atSinceS, 100_000).filter((r) => r.rule === "name" && r.applied).map((r) => r.mint));
    return this.q.nameBookRows.all(createdSinceS).filter((r) => Number(r.at) >= atSinceS).map((r) => ({ mint: r.mint, name: r.name ?? null, symbol: r.symbol ?? null, creator: r.creator ?? null, createdAt: r.created_at == null ? null : Number(r.created_at), at: Number(r.at), storyId: r.narrative_id == null ? null : Number(r.narrative_id), byCode: code.has(r.mint) }));
  }
  narrGet(id) { const r = this.q.narrGet.get(id); return r ? narrRow(r) : null; }
  /** The narrative with title key `key`; a merged narrative's key (narrMerge: an alias) leads to the one it was merged into. */
  narrByKey(key) { const r = this.q.narrByKey.get(key); if (r?.merged_into != null) return this.narrGet(Number(r.merged_into)); return r ? narrRow(r) : null; }
  /** When a coin was last filed under narrative `id` (unix s), or null when there is none (story updates: read before narrTouch). */
  narrSeen(id) { const r = this.q.narrSeen.get(id); return r ? Number(r.last_seen_at) : null; }
  /** A new narrative; `kind` / `about` (NARRATIVE_KIND, already checked) stored with it when given. */
  narrAdd({ title, theme, key, at, kind = null, about = null }) { return Number(this.q.narrAdd.run(title, theme, key, at, at, kind ?? null, kind ? (about ?? null) : null, kind ? at : null).lastInsertRowid); }
  /** Narrative `id`'s kind and about, set once: only while it has none (a later read never flips it); whether it was set. */
  narrKindSet(id, kind, about = null, at = Math.floor(Date.now() / 1000)) { return !!kind && Number(this.q.narrKindSet.run(kind, about ?? null, at, id).changes) > 0; }
  narrTouch(id, at) { this.q.narrTouch.run(at, id); }
  narrCount() { return this.q.narrCount.get().n; }
  /** Whether narrative `id` had its one retitle. */
  narrRetitled(id) { return !!this.q.narrRetitled.get(id)?.retitled; }
  /** Gives narrative `id` a new title and key, once in its life (the theme stays); false when it was retitled before or is not there. */
  narrRetitle(id, title, key) { return Number(this.q.narrRetitle.run(title, key, id).changes) > 0; }
  /** Coins stored under narrative `id` (the coin_tags_narrative index). */
  narrTagged(id) { return this.q.narrTagged.get(id).n; }
  /** Coins other than `mint` filed under narrative `id` whose name is `name` (case and outer spaces ignored). */
  tagSameNameIn(id, name, mint) { return Number(this.q.tagSameNameIn.get(id, String(name).trim(), mint ?? "").n) || 0; }

  // ---- story updates (lib/story-updates.mjs, docs/STORY-UPDATES-SPEC.md 1): rows keyed by the card key ("n:<id>"), unix s
  /** Runs `fn` in a transaction of its own, or inside the one already open (a filing's). */
  #tx(fn) { return this.db.isTransaction ? fn() : this.transaction(fn); }
  /** A new update row `{ story_key, at, coins, by, subject?, happened?, post_id?, lead_mint?, basis? }`; its id. */
  updateOpen(r) { return Number(this.q.updOpen.run({ key: r.story_key, at: r.at, subject: r.subject ?? null, happened: r.happened ?? null, postId: r.post_id ?? null, leadMint: r.lead_mint ?? null, coins: Number(r.coins) || 0, by: r.by ?? "code", basis: r.basis == null ? null : typeof r.basis === "string" ? r.basis : JSON.stringify(r.basis) }).lastInsertRowid); }
  /** Adds `coins` (may be negative; never below 0) to update `id`, and sets its post / lead coin when given. */
  updateAdd(id, { coins = 0, post_id = null, lead_mint = null } = {}) { return Number(this.q.updAdd.run({ id, coins: Number(coins) || 0, postId: post_id ?? null, leadMint: lead_mint ?? null }).changes) > 0; }
  /** Update `id`'s text and where it came from (`by`: "post", "coin", "header"). */
  updateText(id, { subject = null, happened = null, by = "code" } = {}) { return Number(this.q.updText.run(subject ?? null, happened ?? null, by, id).changes) > 0; }
  /** The updates of `key`, newest first, at most `limit`: `[{ id, story_key, at, subject, happened, post_id, lead_mint, coins, by, basis }]`. */
  updatesOf(key, limit = 5) { return this.q.updsOf.all(key, Math.max(1, Math.floor(limit))).map(updRow); }
  /** The newest update of `key`, or null. */
  updateLatest(key) { const r = this.q.updsOf.get(key, 1); return r ? updRow(r) : null; }
  /** `{ n, since }`: how many updates `key` has and when the first began (null: none). */
  updateSummary(key) { const r = this.q.updSummary.get(key); return { n: Number(r?.n) || 0, since: r?.since == null ? null : Number(r.since) }; }
  /**
   * The update rows of narrative `narrId` derived from its stored filings (coin_tags.tagged_at, lib/story-updates.mjs
   * planUpdates: the live rule), texts from the stored post lines of their posts; only when it has none (`force`: its
   * rows are replaced). One transaction (or the caller's). Rows written.
   */
  rebuildUpdates(narrId, { force = false } = {}) {
    const key = `n:${narrId}`;
    return this.#tx(() => {
      if (!force && this.q.updsOf.get(key, 1)) return 0;
      this.q.updDel.run(key);
      const rows = planUpdates(this.q.updFilings.all(narrId).map(filingOf));
      for (const r of rows) {
        let t = null;
        if (r.postId) { try { const l = this.lineGet(r.postId); if (l?.state === "ok" && typeof l.happened === "string" && l.happened) t = l; } catch { t = null; } }
        this.updateOpen({ story_key: key, at: r.at, coins: r.coins, lead_mint: r.leadMint, post_id: r.postId, subject: t?.subject ?? null, happened: t?.happened ?? null, by: t ? "post" : "code" });
      }
      return rows.length;
    });
  }
  /** Narrative `narrId`'s filings at or after `sinceS` as planUpdates takes them (`[{ mint, at, fold, postId }]`, any order). */
  updateFilingsSince(narrId, sinceS) { return this.q.updFilingsSince.all(narrId, sinceS).map(filingOf); }
  /** The newest filing time (filed_at, else tagged_at) of narrative `narrId` before `atS`, or null (STORY_CUES: Back). */
  updFilingBefore(narrId, atS) { const r = this.q.updFilingBefore.get(narrId, atS); return r?.t == null ? null : Number(r.t); }
  /** When narrative `id` was made (unix s), or null. Kept out of narrRow, so no row JSON changes. */
  narrCreatedAt(id) { const r = this.q.narrCreatedAt.get(id); return r?.created_at == null ? null : Number(r.created_at); }
  /** Narratives (not merged) filed or listed on Discover at or after `sinceS` that have no update rows, most recent first. */
  updatesBackfillIds(sinceS, limit = 5_000) { return this.q.updBackfillIds.all(sinceS, limit).map((r) => Number(r.id)); }

  // ---- narrative merge (docs/STORY-UPDATES-SPEC.md 3; scripts/narrative-merge.mjs only: nothing in the server calls it)
  /**
   * What merging narrative `from` into `into` would change, per table (row counts; `clash`: rows of `from` whose key
   * the survivor already has, which are combined): reads only.
   */
  narrMergeCounts(from, into) {
    // a table an older file does not have yet (no migration on a read-only open) counts 0
    const F = `n:${from}`, I = `n:${into}`, one = (sql, ...a) => { try { return Number(this.db.prepare(sql).get(...a)?.n ?? 0); } catch (e) { if (/no such (table|column)/.test(String(e?.message))) return 0; throw e; } };
    return {
      coin_tags: one("SELECT COUNT(*) AS n FROM coin_tags WHERE narrative_id = ?", from),
      coin_tags_pending: one("SELECT COUNT(*) AS n FROM coin_tags WHERE pend IS NOT NULL AND json_valid(pend) AND json_extract(pend, '$.kind') = 'existing' AND json_extract(pend, '$.id') = ?", from),
      narratives_aliases: one("SELECT COUNT(*) AS n FROM narratives WHERE merged_into = ?", from),
      story_buckets: { rows: one("SELECT COUNT(*) AS n FROM story_buckets WHERE story_key = ?", F), clash: one("SELECT COUNT(*) AS n FROM story_buckets f JOIN story_buckets i ON i.story_key = ? AND i.t = f.t WHERE f.story_key = ?", I, F) },
      story_coins: one("SELECT COUNT(*) AS n FROM story_coins WHERE story_key = ?", F),
      story_starts: { rows: one("SELECT COUNT(*) AS n FROM story_starts WHERE story_key = ?", F), clash: one("SELECT COUNT(*) AS n FROM story_starts WHERE story_key = ? AND EXISTS (SELECT 1 FROM story_starts WHERE story_key = ?)", F, I) },
      calib: { rows: one("SELECT COUNT(*) AS n FROM calib WHERE story_key = ?", F), clash: one("SELECT COUNT(*) AS n FROM calib f JOIN calib i ON i.story_key = ? AND i.t = f.t WHERE f.story_key = ?", I, F) },
      story_gate: { rows: one("SELECT COUNT(*) AS n FROM story_gate WHERE story_key = ?", F), clash: one("SELECT COUNT(*) AS n FROM story_gate f JOIN story_gate i ON i.story_key = ? AND i.hour = f.hour WHERE f.story_key = ?", I, F) },
      profiles: { rows: one("SELECT COUNT(*) AS n FROM profiles WHERE pkey = ?", F), clash: one("SELECT COUNT(*) AS n FROM profiles WHERE pkey = ? AND EXISTS (SELECT 1 FROM profiles WHERE pkey = ?)", F, I), cardKeys: one("SELECT COUNT(*) AS n FROM profiles WHERE card_key = ?", F) },
      profile_coins: { rows: one("SELECT COUNT(*) AS n FROM profile_coins WHERE pkey = ?", F), clash: one("SELECT COUNT(*) AS n FROM profile_coins f JOIN profile_coins i ON i.pkey = ? AND i.mint = f.mint WHERE f.pkey = ?", I, F) },
      story_updates: { from: one("SELECT COUNT(*) AS n FROM story_updates WHERE story_key = ?", F), into: one("SELECT COUNT(*) AS n FROM story_updates WHERE story_key = ?", I) },
    };
  }
  /**
   * Merges narrative `from` into `into` in ONE transaction: its coins (and pending first reads naming it) move to `into`;
   * the `from` row stays as an alias (merged_into; narrByKey on its key returns `into`; narrRecent and narrAll skip
   * it); `into` takes its kind and about when it has none (its about alone when it has the same kind but no about),
   * and its later last filing / listing; every table keyed by
   * "n:<from>" is re-keyed to "n:<into>" (story_buckets: counts summed on a (key, t) clash, the leader of the bucket
   * with more buyers kept; story_coins; story_starts: the earlier start kept; calib and story_gate: the survivor's row
   * kept on a clash (story_gate: the earlier pass of the hour); profiles / profile_coins: combined); the survivor's
   * story updates rebuilt from both stories' filings. `stories` / `story_members` are not touched (lib/story-ids.mjs
   * merges the page stories on the next build). Returns narrMergeCounts as before plus `updates` (rows rebuilt). Throws
   * on a bad pair (same id, missing, already merged).
   */
  narrMerge(from, into) {
    from = Number(from); into = Number(into);
    if (!Number.isInteger(from) || !Number.isInteger(into) || from <= 0 || into <= 0 || from === into) throw new Error("narrMerge: two different narrative ids are needed");
    const row = (id) => this.db.prepare("SELECT id, kind, about, kind_at, merged_into FROM narratives WHERE id = ?").get(id);
    const f = row(from), i = row(into);
    if (!f || !i) throw new Error(`narrMerge: narrative ${!f ? from : into} does not exist`);
    if (f.merged_into != null) throw new Error(`narrMerge: narrative ${from} was already merged into ${f.merged_into}`);
    if (i.merged_into != null) throw new Error(`narrMerge: narrative ${into} was merged into ${i.merged_into}; merge into that one`);
    const F = `n:${from}`, I = `n:${into}`, run = (sql, ...a) => Number(this.db.prepare(sql).run(...a).changes);
    return this.transaction(() => {
      const counts = this.narrMergeCounts(from, into);
      run("UPDATE coin_tags SET narrative_id = ? WHERE narrative_id = ?", into, from);
      run("UPDATE coin_tags SET pend = json_set(pend, '$.id', ?) WHERE pend IS NOT NULL AND json_valid(pend) AND json_extract(pend, '$.kind') = 'existing' AND json_extract(pend, '$.id') = ?", into, from);
      run("UPDATE narratives SET merged_into = ? WHERE id = ? OR merged_into = ?", into, from, from);
      run(`UPDATE narratives SET kind = (SELECT kind FROM narratives WHERE id = ?1), about = (SELECT about FROM narratives WHERE id = ?1), kind_at = (SELECT kind_at FROM narratives WHERE id = ?1)
        WHERE id = ?2 AND kind IS NULL AND (SELECT kind FROM narratives WHERE id = ?1) IS NOT NULL`, from, into);
      // a survivor of the same kind without an about takes the merged one's (an about of another kind is not its subject)
      run(`UPDATE narratives SET about = (SELECT about FROM narratives WHERE id = ?1)
        WHERE id = ?2 AND about IS NULL AND kind IS NOT NULL AND kind = (SELECT kind FROM narratives WHERE id = ?1) AND (SELECT about FROM narratives WHERE id = ?1) IS NOT NULL`, from, into);
      run(`UPDATE narratives SET last_seen_at = MAX(last_seen_at, (SELECT last_seen_at FROM narratives WHERE id = ?1)),
        live_at = CASE WHEN (SELECT live_at FROM narratives WHERE id = ?1) IS NULL THEN live_at ELSE MAX(COALESCE(live_at, 0), (SELECT live_at FROM narratives WHERE id = ?1)) END WHERE id = ?2`, from, into);
      run(`INSERT INTO story_buckets (story_key, t, buyers, buy_usd, sells, launches_fast, launches, site_buyers, leader_mint, leader_buyers, coins, flags)
        SELECT ?1, t, buyers, buy_usd, sells, launches_fast, launches, site_buyers, leader_mint, leader_buyers, coins, flags FROM story_buckets WHERE story_key = ?2
        ON CONFLICT(story_key, t) DO UPDATE SET buyers = buyers + excluded.buyers, buy_usd = buy_usd + excluded.buy_usd, sells = sells + excluded.sells,
          launches_fast = launches_fast + excluded.launches_fast, launches = launches + excluded.launches, site_buyers = site_buyers + excluded.site_buyers,
          coins = coins + excluded.coins, flags = flags | excluded.flags,
          leader_mint = CASE WHEN excluded.buyers > buyers THEN excluded.leader_mint ELSE leader_mint END,
          leader_buyers = CASE WHEN excluded.buyers > buyers THEN excluded.leader_buyers ELSE leader_buyers END`, I, F);
      run("DELETE FROM story_buckets WHERE story_key = ?", F);
      run("UPDATE story_coins SET story_key = ? WHERE story_key = ?", I, F);
      run(`INSERT INTO story_starts (story_key, start_at, source, first_buyers_at, updated_at) SELECT ?1, start_at, source, first_buyers_at, updated_at FROM story_starts WHERE story_key = ?2
        ON CONFLICT(story_key) DO UPDATE SET source = CASE WHEN excluded.start_at < start_at THEN excluded.source ELSE source END, start_at = MIN(start_at, excluded.start_at),
          first_buyers_at = MIN(first_buyers_at, excluded.first_buyers_at), updated_at = MAX(updated_at, excluded.updated_at)`, I, F);
      run("DELETE FROM story_starts WHERE story_key = ?", F);
      run("UPDATE OR IGNORE calib SET story_key = ? WHERE story_key = ?", I, F);
      run("DELETE FROM calib WHERE story_key = ?", F);
      run("DELETE FROM story_gate WHERE story_key = ?1 AND EXISTS (SELECT 1 FROM story_gate f WHERE f.story_key = ?2 AND f.hour = story_gate.hour AND f.at < story_gate.at)", I, F);
      run("UPDATE OR IGNORE story_gate SET story_key = ? WHERE story_key = ?", I, F);
      run("DELETE FROM story_gate WHERE story_key = ?", F);
      run(`INSERT INTO profiles (pkey, title, card_key, first_handle, first_at, last_at, bursts, burst_max_deployers, last_burst_since, coins, deployers, summary, built_at)
        SELECT ?1, title, card_key, first_handle, first_at, last_at, bursts, burst_max_deployers, last_burst_since, coins, deployers, summary, 0 FROM profiles WHERE pkey = ?2
        ON CONFLICT(pkey) DO UPDATE SET first_handle = CASE WHEN excluded.first_at < first_at THEN COALESCE(excluded.first_handle, first_handle) ELSE COALESCE(first_handle, excluded.first_handle) END,
          first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at), bursts = bursts + excluded.bursts,
          burst_max_deployers = MAX(burst_max_deployers, excluded.burst_max_deployers), last_burst_since = NULLIF(MAX(COALESCE(last_burst_since, 0), COALESCE(excluded.last_burst_since, 0)), 0),
          built_at = 0`, I, F);
      run("DELETE FROM profiles WHERE pkey = ?", F);
      run("UPDATE profiles SET card_key = ? WHERE card_key = ?", I, F);
      run(`INSERT INTO profile_coins (pkey, mint, first_at, last_at, creator, handle) SELECT ?1, mint, first_at, last_at, creator, handle FROM profile_coins WHERE pkey = ?2
        ON CONFLICT(pkey, mint) DO UPDATE SET first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at),
          creator = COALESCE(creator, excluded.creator), handle = COALESCE(handle, excluded.handle)`, I, F);
      run("DELETE FROM profile_coins WHERE pkey = ?", F);
      run("DELETE FROM story_updates WHERE story_key = ?", F);
      const updates = this.rebuildUpdates(into, { force: true });
      return { ...counts, updates };
    });
  }
  /**
   * The tagging rules changed (lib/narrtags.mjs applyTagRules): when the version stored under `key` is below `version`
   * (no row = 1), every row of `coin_tags` and `narratives` is deleted and `version` stored, in one transaction;
   * `narrative_spend` is not touched. `{ reset, from, tags, narratives }`: whether it ran, the version before, the rows deleted.
   */
  narrRulesReset(key, version) {
    const from = Number(this.kvGet(key, 1)) || 1;
    if (from >= version) return { reset: false, from, tags: 0, narratives: 0 };
    return this.transaction(() => {
      const tags = Number(this.q.tagWipe.run().changes), narratives = Number(this.q.narrWipe.run().changes);
      // the narratives' story updates go with them: narrative ids are reused from 1 after the wipe, and a new
      // narrative must not inherit an old one's "n:<id>" rows (none while NARRATIVE_UPDATES is off)
      this.q.updWipeNarr.run();
      this.kvSet(key, version);
      return { reset: true, from, tags, narratives };
    });
  }
  /**
   * A coin's stored answer `{ mint, narrativeId, at, model, asks, hadPost, bare, hadImg, line?, lineV? }`, or null. `line`
   * and `lineV` (its story line, lib/coin-lines.mjs) only for a row asked under a line version (line_v > 0): `line` the
   * parsed JSON or null (a damaged value reads as null).
   */
  tagGet(mint) {
    const r = this.q.tagGet.get(mint);
    if (!r) return null;
    const o = { mint: r.mint, narrativeId: r.narrative_id == null ? null : Number(r.narrative_id), at: r.tagged_at, model: r.model, asks: r.asks, hadPost: !!r.had_post, bare: !!r.bare, hadImg: !!r.had_img };
    if (r.line_v > 0) { let line = null; try { line = r.line ? JSON.parse(r.line) : null; } catch { line = null; } o.line = line && typeof line === "object" ? line : null; o.lineV = Number(r.line_v); }
    if (r.refs_v > 0) o.refsV = Number(r.refs_v);
    if (r.quick) o.quick = true;
    // the quorum (NARRATIVE_QUORUM): its state, and the first read's answer while it waits (a damaged value reads as null)
    if (r.quorum) { o.qs = Number(r.quorum); let pend = null; try { pend = r.pend ? JSON.parse(r.pend) : null; } catch { pend = null; } o.pend = pend && typeof pend === "object" ? pend : null; }
    // topic tags (TOPIC_TAGS): only for a row asked for them (topics_v > 0); a damaged value reads as []
    if (r.topics_v > 0) { let tp = null; try { tp = r.topics ? JSON.parse(r.topics) : null; } catch { tp = null; } o.topics = Array.isArray(tp) ? tp.filter((x) => typeof x === "string") : []; o.topicsV = Number(r.topics_v); }
    return o;
  }
  /** `topics` / `topicsV` (TOPIC_TAGS) only with topicsV set: otherwise NULL and 0, the columns' defaults (the row as without them). */
  tagSet(t) { this.q.tagSet.run({ mint: t.mint, narrativeId: t.narrativeId ?? null, at: t.at, model: t.model ?? null, asks: t.asks ?? 1, hadPost: t.hadPost ? 1 : 0, bare: t.bare ? 1 : 0, hadImg: t.hadImg ? 1 : 0, line: t.lineV && t.line ? JSON.stringify(t.line) : null, lineV: Number.isInteger(t.lineV) ? t.lineV : 0, refsV: Number.isInteger(t.refsV) ? t.refsV : 0, quick: t.quick ? 1 : 0, quorum: Number.isInteger(t.qs) ? t.qs : 0, pend: t.qs && t.pend ? JSON.stringify(t.pend) : null,
    topics: Number.isInteger(t.topicsV) && t.topicsV > 0 && Array.isArray(t.topics) ? JSON.stringify(t.topics) : null, topicsV: Number.isInteger(t.topicsV) && t.topicsV > 0 && Array.isArray(t.topics) ? t.topicsV : 0 }); }
  /** Only the topic tags of a stored answer (TOPIC_TAGS: a re-read, the topics-only re-ask); false when the coin has no row. */
  tagTopicsSet({ mint, topics, topicsV = 1 }) { if (!Array.isArray(topics)) return false; return Number(this.q.tagTopicsSet.run({ mint, topics: JSON.stringify(topics), topicsV: Number.isInteger(topicsV) && topicsV > 0 ? topicsV : 1 }).changes) > 0; }
  /** Only the quorum of a stored answer (NARRATIVE_QUORUM): its narrative (null: none), state and pending first answer; false when the coin has no row. */
  /** `{ pending, unsure, gaveUp }`: coins waiting for their second read, coins whose two reads disagreed, and of those the ones the careful read gave up on (quick 0) (NARRATIVE_QUORUM health; one pass, read once at start). */
  tagQuorumCounts() { const r = this.q.tagQuorumCounts.get(); return { pending: Number(r.pending) || 0, unsure: Number(r.unsure) || 0, gaveUp: Number(r.gave_up) || 0 }; }
  tagQuorumSet({ mint, narrativeId = null, qs = 0, pend = null }) { return Number(this.q.tagQuorumSet.run({ mint, narrativeId: narrativeId ?? null, quorum: Number.isInteger(qs) ? qs : 0, pend: qs && pend ? JSON.stringify(pend) : null }).changes) > 0; }
  /** When a quorum agreement filed the coin (NARRATIVE_UPDATES=on only; the story updates' rebuild times it so); false when the coin has no row. */
  tagFiledSet({ mint, at }) { return Number(this.q.tagFiledSet.run({ mint, at }).changes) > 0; }
  /** Per-coin filing times (NARRATIVE_TIMING): rows `{ mint, at, ...fields }` (unix ms; a field left out or null is not written), one transaction; a field already stored keeps its value. */
  tagTimingPut(rows) { if (rows?.length) this.transaction(() => { for (const r of rows) this.q.tagTimingPut.run({ mint: r.mint, at: r.at, b5_at: r.b5_at ?? null, b10_at: r.b10_at ?? null, offered_at: r.offered_at ?? null, offer: r.offer ?? null, had_meta: r.had_meta ?? null, first_sent: r.first_sent ?? null, first_done: r.first_done ?? null, first_n: r.first_n ?? null, first_model: r.first_model ?? null, second_sent: r.second_sent ?? null, second_done: r.second_done ?? null, second_n: r.second_n ?? null, outcome: r.outcome ?? null, careful_sent: r.careful_sent ?? null, careful_done: r.careful_done ?? null, filed_at: r.filed_at ?? null, shown_at: r.shown_at ?? null }); }); }
  /** One coin's timing row as stored (snake_case columns), or null. */
  tagTimingGet(mint) { return this.q.tagTimingGet.get(mint) ?? null; }
  /** Deletes up to `limit` timing rows first written before `beforeMs`; how many went. */
  tagTimingTrim(beforeMs, limit = 5_000) { return Number(this.q.tagTimingTrim.run(beforeMs, limit).changes); }
  /** Only the named-things version of a stored answer (lib/narrtags.mjs: its refs were read, lib/entities.mjs); false when the coin has no row. */
  tagRefsSet({ mint, refsV }) { return Number(this.q.tagRefsSet.run({ mint, refsV: Number.isInteger(refsV) ? refsV : 0 }).changes) > 0; }
  /** Coins whose refs were read under `version` or later (health; one pass, read once at start). */
  tagRefsCount(version) { return this.q.tagRefsCount.get(version).n; }

  // ---------------------------------------------------------------- named things (lib/entities.mjs EntityStore)
  entByAlias(alias) { const r = this.q.entByAlias.get(alias); return r ? Number(r.entity_id) : null; }
  entGet(id) { const r = this.q.entGet.get(id); return r ? { id: Number(r.id), name: r.name, kind: r.kind, key: r.key } : null; }
  /** A new entity, or the id of the one with this key already. */
  entAdd({ name, kind, key, at }) { const had = this.q.entByKey.get(key); return had ? Number(had.id) : Number(this.q.entAdd.run(name, kind, key, at, at).lastInsertRowid); }
  /** False when the alias is taken. */
  aliasAdd(alias, id) { return Number(this.q.aliasAdd.run(alias, id).changes) > 0; }
  entTouch(id, at) { this.q.entTouch.run(at, id); }
  entRecent(limit = 150) { return this.q.entRecent.all(limit).map((r) => ({ id: Number(r.id), name: r.name, kind: r.kind })); }
  entCount() { return this.q.entCount.get().n; }
  aliasCount() { return this.q.aliasCount.get().n; }
  /** `[{ entityId, how, span, at }]` of a coin (its read marker, entity 0, included). */
  refsGet(mint) { return this.q.refsGet.all(mint).map((r) => ({ entityId: Number(r.entity_id), how: r.how, span: r.span ?? null, at: r.at })); }
  /** Replaces a coin's rows; call inside a transaction. */
  refsReplace(mint, rows) { this.q.refsDel.run(mint); for (const r of rows) this.q.refsPut.run(mint, r.entityId, r.how, r.span ?? null, r.at); }
  entDayAdd(day, entityId, n) { this.q.entDayAdd.run(day, entityId, n); }
  /** `[{ day, coins }]` of an entity from `sinceDay` ('YYYY-MM-DD') on. */
  entDaysOf(entityId, sinceDay) { return this.q.entDaysOf.all(entityId, sinceDay).map((r) => ({ day: r.day, coins: r.coins })); }
  /** Rows of coin_refs older than `cutS`, in chunks of `limit`; returns rows deleted. */
  refsTrim(cutS, limit = 5_000) { let n = 0, k; do { k = Number(this.q.refsTrim.run(cutS, limit).changes); n += k; } while (k === limit); return n; }
  entDaysTrim(cutDay) { return Number(this.q.entDaysTrim.run(cutDay).changes); }
  // ---------------------------------------------------------------- story identity (lib/story-ids.mjs StoryIds)
  /** Stories seen at or after `sinceS`, as stored (JSON columns as text). */
  storiesSince(sinceS) {
    return this.q.storiesSince.all(sinceS).map((r) => ({ id: Number(r.id), key: r.key, firstAt: r.first_at, lastAt: r.last_at, labelAt: r.label_at, head: r.head ?? null, postId: r.post_id ?? null, lead: r.lead ?? null, mergedInto: r.merged_into == null ? null : Number(r.merged_into), title: r.title ?? null, claim: r.claim ?? null, headerHash: r.header_hash ?? null, headerAt: r.header_at ?? null, headerBy: r.header_by ?? null, headerBasis: r.header_basis ?? null }));
  }
  storiesMaxId() { return Number(this.q.storiesMaxId.get().n ?? 0); }
  storiesCount() { return this.q.storiesCount.get().n; }
  storyMembersSince(sinceS) { return this.q.storyMembersSince.all(sinceS).map((r) => ({ storyId: Number(r.story_id), mint: r.mint, how: r.how, ref: r.ref ?? null, since: r.since, seen: r.seen, hold: r.hold ?? null })); }
  storyEntsSince(sinceS) { return this.q.storyEntsSince.all(sinceS).map((r) => ({ entityId: Number(r.entity_id), storyId: Number(r.story_id), seen: r.seen })); }
  /** Writes dirty story rows, members and named things in one transaction (`stories` rows with JSON columns as text). */
  storiesFlush({ stories = [], members = [], ents = [] } = {}) {
    if (!stories.length && !members.length && !ents.length) return 0;
    return this.transaction(() => {
      for (const s of stories) this.q.storyPut.run({ id: s.id, key: s.key, firstAt: s.firstAt, lastAt: s.lastAt, labelAt: s.labelAt, head: s.head ?? null, postId: s.postId ?? null, lead: s.lead ?? null, mergedInto: s.mergedInto ?? null, title: s.title ?? null, claim: s.claim ?? null, headerHash: s.headerHash ?? null, headerAt: s.headerAt ?? null, headerBy: s.headerBy ?? null, headerBasis: s.headerBasis ?? null });
      for (const m of members) this.q.storyMemberPut.run(m.storyId, m.mint, m.how, m.ref ?? null, m.since, m.seen, m.hold ?? null);
      for (const e of ents) this.q.storyEntPut.run(e.entityId, e.storyId, e.seen);
      return stories.length + members.length + ents.length;
    });
  }
  /** Drops members not seen since `membersS`, named-thing rows and stories not seen since `storiesS`, diffs before `diffsS`. */
  storiesTrim({ membersS, storiesS, diffsS }) {
    return this.transaction(() => ({
      members: Number(this.q.storyMembersTrim.run(membersS).changes), ents: Number(this.q.storyEntsTrim.run(storiesS).changes),
      stories: Number(this.q.storiesTrim.run(storiesS).changes), diffs: Number(this.q.storyDiffsTrim.run(diffsS).changes),
    }));
  }
  /** One shadow diff row (lib/story-links.mjs diffGroupings); `detail` stored as JSON. */
  storyDiffPut(r) {
    this.q.storyDiffPut.run({ at: r.at, hash: r.hash, cardsNow: r.cardsNow ?? null, cardsLinks: r.cardsLinks ?? null, merges: r.merges ?? null, splits: r.splits ?? null, moved: r.moved ?? null, largestNow: r.largestNow ?? null, largestLinks: r.largestLinks ?? null, noWhy: r.noWhy ?? null, detail: r.detail == null ? null : JSON.stringify(r.detail) });
  }

  /** Only the story line of a stored answer (a line-only re-read, lib/narrtags.mjs reline): the tag stays; false when the coin has no row. */
  // `quick` false: a careful read (NARRATIVE_BATCH) re-read the coin, which is no longer a quick read only; null leaves it.
  tagLineSet({ mint, line = null, lineV, hadImg = false, quick = null }) { return Number(this.q.tagLineSet.run({ mint, line: line ? JSON.stringify(line) : null, lineV: Number.isInteger(lineV) ? lineV : 0, hadImg: hadImg ? 1 : 0, quick: quick == null ? null : quick ? 1 : 0 }).changes) > 0; }
  /** Only `quick` cleared, nothing else of the answer touched: a careful read (NARRATIVE_BATCH) that got no usable answer
   * for the coin, which keeps its quick answer for good (not read carefully again after a restart). Whether a row changed. */
  tagQuickClear(mint) { return Number(this.q.tagQuickClear.run(mint).changes) > 0; }
  /** `{ tagged, none }`: coins under a narrative, and coins the model answered "none" for. */
  tagCounts() { const r = this.q.tagCounts.get(); return { tagged: r.tagged, none: r.n - r.tagged }; }
  /** Coins with a story line kept (lib/coin-lines.mjs; health). One pass over the table, read once at start. */
  tagLineCount() { return this.q.tagLineCount.get().n; }
  /** The tagged coins created after `sinceS`, `[{ mint, id, createdAt }]` (the coins_created index: a boot read of the last hour). */
  tagRecentCreated(sinceS) { return this.q.tagRecentCreated.all(sinceS).map((r) => ({ mint: r.mint, id: Number(r.id), createdAt: r.created_at })); }
  /**
   * A post's stored line (lib/post-lines.mjs) `{ postId, subject, happened, kind, state, asks, model, at, coin, source,
   * quotedId, chainId, chips, keys?, rulesV }`, or null: one indexed read. `rulesV`: the line rules version it was made
   * under, null for a row from before rows carried it. `chips`: the chip codes as an array (a damaged value reads as none);
   * `keys`: the key phrases as an array, only when the row has any (NULL, a damaged value or an empty array: no field).
   */
  lineGet(postId) {
    const r = this.q.lineGet.get(postId);
    if (!r) return null;
    let chips = [], keys = [];
    try { const k = r.keys ? JSON.parse(r.keys) : []; if (Array.isArray(k)) keys = k.filter((x) => typeof x === "string"); } catch { keys = []; }
    try { const c = r.chips ? JSON.parse(r.chips) : []; if (Array.isArray(c)) chips = c.filter((x) => typeof x === "string"); } catch { chips = []; }
    return { postId: r.post_id, subject: r.subject, happened: r.happened, kind: r.kind, state: r.state, asks: r.asks, model: r.model, at: r.at, coin: r.coin ?? null, source: r.source ?? null, quotedId: r.quoted_id ?? null, chainId: r.chain_id ?? null, chips, ...(keys.length ? { keys } : null), rulesV: Number.isInteger(r.rules_v) ? r.rules_v : null };
  }
  lineSet(l) { this.q.lineSet.run({ postId: l.postId, subject: l.subject ?? null, happened: l.happened ?? null, kind: l.kind ?? null, state: l.state, asks: l.asks ?? 1, model: l.model ?? null, at: l.at, coin: l.coin ?? null, source: l.source ?? null, quotedId: l.quotedId ?? null, chainId: l.chainId ?? null, chips: Array.isArray(l.chips) && l.chips.length ? JSON.stringify(l.chips) : null, keys: Array.isArray(l.keys) && l.keys.length ? JSON.stringify(l.keys) : null, rulesV: Number.isInteger(l.rulesV) ? l.rulesV : null }); }
  /**
   * The rules of the post lines changed (lib/post-lines.mjs applyLineRules): when the version stored under `key` is
   * below `version` (no row = 1), every row of `post_lines` is deleted and `version` stored, in one transaction;
   * `narrative_spend` is not touched. `{ reset, from, lines }`: whether it ran, the version before, the rows deleted.
   */
  lineRulesReset(key, version) {
    const from = Number(this.kvGet(key, 1)) || 1;
    if (from >= version) return { reset: false, from, lines: 0 };
    return this.transaction(() => {
      const lines = Number(this.q.lineWipe.run().changes);
      this.kvSet(key, version);
      return { reset: true, from, lines };
    });
  }
  /** How many stored lines there are per state: `{ ok, rejected, gaveUp, thin }`. */
  lineCounts() { const o = { ok: 0, rejected: 0, gaveUp: 0, thin: 0 }; for (const r of this.q.lineCounts.all()) { if (r.state === "ok") o.ok = r.n; else if (r.state === "rejected") o.rejected = r.n; else if (r.state === "gave-up") o.gaveUp = r.n; else if (r.state === "thin") o.thin = r.n; } return o; }
  spendGet(day) { const r = this.q.spendGet.get(day); return r ? { inTokens: r.in_tokens, outTokens: r.out_tokens, usd: r.usd, requests: r.requests } : { inTokens: 0, outTokens: 0, usd: 0, requests: 0 }; }
  spendAdd(day, { inTokens = 0, outTokens = 0, usd = 0, requests = 0 } = {}) { this.q.spendAdd.run({ day, inTokens, outTokens, usd, requests }); }
  priceRef(mint, t) { const r = this.q.priceBefore.get(mint, t) ?? this.q.priceAfter.get(mint, t); return r ? { priceQuote: r.price_quote, priceUsd: r.price_usd, time: r.time } : null; }

  // Partner API keys (lib/apikeys.mjs owns the logic; only the sha256 of a key is ever stored).
  apiKeyInsert({ name, contact = null, hash, tier = "partner", createdAt = now() }) { return Number(this.q.keyInsert.run(name, contact, hash, tier, createdAt).lastInsertRowid); }
  apiKeyByHash(hash) { const r = this.q.keyByHash.get(hash); return r ? { id: r.id, name: r.name, tier: r.tier, revokedAt: r.revoked_at } : null; }
  apiKeys() { return this.q.keysAll.all().map((r) => ({ id: r.id, name: r.name, contact: r.contact, tier: r.tier, createdAt: r.created_at, revokedAt: r.revoked_at, lastUsedAt: r.last_used_at, requests: r.requests })); }
  apiKeyRevoke(id, at = now()) { return Number(this.q.keyRevoke.run(at, id).changes) > 0; }
  /** Adds batched per-key counters (`[{ id, requests, lastUsedAt }]`) in one transaction. */
  apiKeyUsage(rows) { if (rows.length) this.transaction(() => { for (const r of rows) this.q.keyUsage.run(r.requests, r.lastUsedAt, r.id); }); }

  // The image proxy's failure memory (lib/meta.mjs ImageCache): one row per url that failed, with its
  // kind ("gone" | "temp" | "nothumb"), consecutive attempts, the permanent failures since the last
  // success (`goneAttempts`) and the time (ms) it may be tried again.
  imgFailAll() { return this.q.imgFailAll.all().map((r) => ({ url: r.url, kind: r.kind, error: r.error, attempts: r.attempts, goneAttempts: r.gone_attempts ?? 0, at: r.failed_at, retryAt: r.retry_at })); }
  imgFailSet(f) { this.q.imgFailSet.run(f.url, f.kind, f.error == null ? null : String(f.error).slice(0, 200), f.attempts ?? 1, f.goneAttempts ?? 0, f.at ?? Date.now(), f.retryAt ?? Date.now()); }
  imgFailDelete(url) { this.q.imgFailDelete.run(url); }
  /** Forgets rows whose retry time is before `before` (ms); returns how many went. */
  imgFailPrune(before) { return Number(this.q.imgFailPrune.run(before).changes); }
  imgFailDropKind(kind) { return Number(this.q.imgFailDropKind.run(kind).changes); }

  // Wallet profit and loss (lib/pnl-tracker.mjs owns the logic): the tracked wallets with their history-scan state,
  // and each tracked wallet's own trades. Every read goes by the primary key or the (wallet, time) index.
  static pnlWallet(r) { return { wallet: r.wallet, addedAt: r.added_at, lastSeenAt: r.last_seen_at, state: r.state, beforeSig: r.before_sig ?? null, oldestTime: r.oldest_time ?? null, scanned: r.scanned, total: r.total, unread: r.unread, cut: !!r.cut, rows: r.rows, attempts: r.attempts, failedAt: r.failed_at, error: r.error ?? null, gapFrom: r.gap_from ?? null }; }
  pnlWallets() { return this.q.pnlWalletsAll.all().map(Db.pnlWallet); }
  pnlWalletAdd(wallet, at, state = "queued") { return Number(this.q.pnlWalletInsert.run(wallet, at, at, state).changes) > 0; }
  pnlWalletSeen(wallet, at) { this.q.pnlWalletSeen.run(at, wallet); }
  pnlWalletSave(w) { this.q.pnlWalletSave.run({ wallet: w.wallet, state: w.state, beforeSig: w.beforeSig ?? null, oldestTime: w.oldestTime ?? null, scanned: w.scanned, total: w.total, unread: w.unread, cut: w.cut ? 1 : 0, rows: w.rows, attempts: w.attempts ?? 0, failedAt: w.failedAt ?? 0, error: w.error == null ? null : String(w.error).slice(0, 200), gapFrom: w.gapFrom ?? null }); }
  /** Every wallet tracked at or before `at` may have missed trades since then (the server was down): its `gap_from` moves back to it. */
  pnlWalletsGap(at) { return Number(this.q.pnlWalletsGap.run(at).changes); }
  pnlWalletRows(wallet, rows, cut) { this.q.pnlWalletRows.run(rows, cut ? 1 : 0, wallet); }
  /** Forgets a wallet and its trades (eviction); returns how many trade rows went. */
  pnlWalletDrop(wallet) { return this.transaction(() => { this.q.pnlWalletDelete.run(wallet); this.q.pnlUnreadDrop.run(wallet); return Number(this.q.walletTradesDrop.run(wallet).changes); }); }
  // The transactions a wallet's scan could not read (at most a couple of hundred per wallet): the signature, the `ord`
  // its trades get, how often it was tried again and when it is tried next (ms; null = given up: the row stays, so the
  // transaction is not counted a second time).
  static pnlUnread(r) { return { wallet: r.wallet, sig: r.sig, ord: r.ord, attempts: r.attempts, nextAt: r.next_at ?? null, errors: r.errors ?? 0 }; }
  /** Remembers an unread transaction; false when it is stored already. */
  pnlUnreadAdd(wallet, sig, ord, addedAt, nextAt) { return Number(this.q.pnlUnreadInsert.run(wallet, sig, ord ?? 0, addedAt, nextAt ?? null).changes) > 0; }
  pnlUnreadHas(wallet, sig) { return !!this.q.pnlUnreadHas.get(wallet, sig); }
  /** Forgets one (it was read); true when it was stored. */
  pnlUnreadDelete(wallet, sig) { return Number(this.q.pnlUnreadDelete.run(wallet, sig).changes) > 0; }
  /** Forgets a wallet's; returns how many went. */
  pnlUnreadDrop(wallet) { return Number(this.q.pnlUnreadDrop.run(wallet).changes); }
  /** After one more try: `attempts` (the endpoint answered, the transaction still does not read) or `errors` (it did not answer, in a row) moved on. */
  pnlUnreadTried(wallet, sig, attempts, nextAt, errors = 0) { this.q.pnlUnreadTried.run(attempts, nextAt ?? null, errors, wallet, sig); }
  /** Those whose next try is due at `at` (ms), the longest waiting first. */
  pnlUnreadDue(at, limit = 20) { return this.q.pnlUnreadDue.all(at, limit).map(Db.pnlUnread); }
  /** When the next one is due (ms), null when none waits. */
  pnlUnreadNext() { return this.q.pnlUnreadNext.get()?.at ?? null; }
  pnlUnreadCount(wallet = null) { return wallet == null ? this.q.pnlUnreadCount.get().n : this.q.pnlUnreadCountOf.get(wallet).n; }
  pnlUnreadOf(wallet) { return this.q.pnlUnreadOf.all(wallet).map(Db.pnlUnread); }
  /** Wallets that count unread transactions but have none stored (rows from before they were stored). */
  pnlWalletsUnstored() { return this.q.pnlWalletsUnstored.all().map((r) => r.wallet); }
  /** Inserts one trade of a tracked wallet; false when the row (wallet, sig, mint, idx) is already there. */
  insertWalletTrade(wallet, t) { return Number(this.q.walletTradeInsert.run({ wallet, sig: t.sig, mint: t.mint, idx: t.idx ?? 0, slot: t.slot ?? 0, time: t.time, isBuy: t.isBuy ? 1 : 0, baseAmount: String(t.baseAmount), quoteAmount: String(t.quoteAmount), ord: t.ord ?? 0 }).changes) > 0; }
  static walletTrade(r) { return { id: r.id, sig: r.sig, mint: r.mint, idx: r.idx, slot: r.slot, ord: r.ord, time: r.time, isBuy: !!r.is_buy, baseAmount: r.base_amount, quoteAmount: r.quote_amount }; }
  /**
   * A wallet's trades in trade order, oldest first: `limit` rows after the row `after` (a row this returned, null = from
   * the start). The caller pages through them between event-loop turns; each page is one range of the index.
   */
  walletTradesPage(wallet, after = null, limit = 2000) {
    const m = Number.MIN_SAFE_INTEGER, a = after ?? { time: m, slot: m, ord: m, idx: m, id: m };
    return this.q.walletTradesPage.all(wallet, a.time, a.slot, a.ord, a.idx, a.id, limit).map(Db.walletTrade);
  }
  /** A wallet's newest trades in trade order, newest first: `limit` rows before the place `before` (`{ time, slot, ord, idx, id }`, null = from the newest). */
  walletTradesNewest(wallet, before = null, limit = 50) {
    const M = Number.MAX_SAFE_INTEGER, b = before ?? { time: M, slot: M, ord: M, idx: M, id: M };
    return this.q.walletTradesNewest.all(wallet, b.time, b.slot, b.ord, b.idx, b.id, limit).map(Db.walletTrade);
  }
  /** The place of one stored trade of the wallet (an activity cursor), null when the row is gone. */
  walletTradeAt(wallet, id) { return this.q.walletTradeAt.get(id, wallet) ?? null; }
  /** Removes a wallet's `n` oldest trades; returns how many went. */
  walletTradesTrim(wallet, n) { return Number(this.q.walletTradesTrim.run(wallet, n).changes); }
  walletTradesCount(wallet) { return this.q.walletTradesCount.get(wallet).n; }

  // ---- story attention (lib/attention.mjs): times in unix s; a bucket's `t` is its start (a multiple of 300)
  /** Writes story bucket rows (`[{ key, t, buyers, buyUsd, sells, launchesFast, launches, siteBuyers, leaderMint, leaderBuyers, coins, flags }]`) in one transaction. */
  storyBucketsPut(rows) {
    if (!rows.length) return;
    this.transaction(() => { for (const r of rows) this.q.storyBucketPut.run({ key: r.key, t: r.t, buyers: r.buyers, buyUsd: r.buyUsd ?? 0, sells: r.sells ?? 0, launchesFast: r.launchesFast ?? 0, launches: r.launches ?? 0, siteBuyers: r.siteBuyers ?? 0, leaderMint: r.leaderMint ?? null, leaderBuyers: r.leaderBuyers ?? 0, coins: r.coins ?? 0, flags: r.flags ?? 0 }); });
  }
  /** Writes per-coin story rows (`[{ t, mint, storyKey, subjectKey, groupKey, buyers, buyUsd, sells, priceUsd, copyKey }]`) in one transaction. */
  storyCoinsPut(rows) {
    if (!rows.length) return;
    this.transaction(() => { for (const r of rows) this.q.storyCoinPut.run(r.t, r.mint, r.storyKey, r.subjectKey ?? null, r.groupKey ?? null, r.buyers, r.buyUsd ?? 0, r.sells ?? 0, r.priceUsd ?? null, r.copyKey ?? null); });
  }
  /** Deletes at most `limit` per-coin story rows older than `beforeT`, oldest first; returns how many went. */
  storyCoinsTrim(beforeT, limit) { return Number(this.q.storyCoinsTrim.run(beforeT, limit).changes); }
  /** A story's rows from `sinceT` on, oldest first, at most `limit`. */
  storyRows(key, sinceT, limit = 5000) {
    return this.q.storyRows.all(key, sinceT, limit).map((r) => ({ t: r.t, buyers: r.buyers, buyUsd: r.buy_usd, sells: r.sells, launchesFast: r.launches_fast, launches: r.launches, siteBuyers: r.site_buyers, leaderMint: r.leader_mint, leaderBuyers: r.leader_buyers, coins: r.coins, flags: r.flags }));
  }
  /** A story's rows from `sinceT` on for its baseline (lib/attention.mjs baselineOf): `[{ t, buyers, siteBuyers, flags }]`, oldest first, at most `limit`. */
  storyBaseRows(key, sinceT, limit) { return this.q.storyBaseRows.all(key, sinceT, limit).map((r) => ({ t: r.t, buyers: r.buyers, siteBuyers: r.site_buyers, flags: r.flags })); }
  /** `{ buyers, rows }`: the sum of a story's bucket buyers with `from <= t < to`, and how many rows that was. */
  storyBuyersIn(key, from, to) { const r = this.q.storyBuyersIn.get(key, from, to); return { buyers: Number(r.n), rows: Number(r.c) }; }
  /** How many site rows ('*') with `from <= t < to` are not partial: the buckets of that window the server saw whole. */
  siteSeenIn(from, to) { return Number(this.q.siteSeenIn.get(from, to).c); }
  /** Deletes at most `limit` story bucket rows older than `beforeT`, from the oldest hour of them, story by story; returns how many went (0: none older is left). */
  storyTrim(beforeT, limit) {
    const m = this.q.storyMinT.get()?.m;
    if (m == null || m >= beforeT) return 0;
    return Number(this.q.storyTrim.run(Math.min(beforeT, m + 3600), limit).changes);
  }
  /** The story timeline's grouped pass: `[{ key, peak, firstT }]` per story with buckets in `from <= t < to`, site row and t:/g: filings left out. */
  timelinePeaks(from, to) { return this.q.timelinePeaks.all(from, to).map((r) => ({ key: r.story_key, peak: r.peak, firstT: r.first_t })); }
  /** The window's rows of the stories `keys`: `[{ key, t, buyers, buyUsd, launches, leaderMint, leaderBuyers, coins }]`. */
  timelineRowsOf(keys, from, to) { return keys.length ? this.q.timelineRowsOf.all(from, to, JSON.stringify(keys)).map((r) => ({ key: r.story_key, t: r.t, buyers: r.buyers, buyUsd: r.buy_usd, launches: r.launches, leaderMint: r.leader_mint, leaderBuyers: r.leader_buyers, coins: r.coins })) : []; }
  /** Map key to `{ startAt, source }` for the stored starts of `keys`. */
  timelineStarts(keys) { const m = new Map(); if (keys.length) for (const r of this.q.timelineStarts.all(JSON.stringify(keys))) m.set(r.story_key, { startAt: r.start_at, source: r.source }); return m; }
  storyStartGet(key) { const r = this.q.storyStartGet.get(key); return r ? { startAt: r.start_at, source: r.source, firstBuyersAt: r.first_buyers_at } : null; }
  /** Writes story starts (`[{ key, startAt, source, firstBuyersAt }]`) in one transaction: a new row, or a moved `startAt` (first_buyers_at never changes). */
  storyStartsPut(rows, at) { if (rows.length) this.transaction(() => { for (const r of rows) this.q.storyStartPut.run(r.key, r.startAt, r.source, r.firstBuyersAt, at); }); }
  /** Writes calibration snapshots in one transaction (one per story and bucket: a second is ignored). */
  calibPut(rows) {
    if (!rows.length) return;
    this.transaction(() => { for (const r of rows) this.q.calibPut.run({ key: r.key, t: r.t, phase: r.phase, multiple: r.multiple ?? null, buyers5m: r.buyers5m, hourBuyers: r.hourBuyers, leaderMint: r.leaderMint ?? null, leaderPriceUsd: r.leaderPriceUsd ?? null, storyBuyUsd: r.storyBuyUsd ?? 0 }); });
  }
  /** Snapshots whose 1 h (`h` 1) or 6 h (`h` 6) outcome is not filled, with `t <= upToT`, oldest first: `[{ key, t, leaderMint }]`. */
  calibDue(h, upToT, limit) { return (h === 6 ? this.q.calibDue6 : this.q.calibDue1).all(upToT, limit).map((r) => ({ key: r.story_key, t: r.t, leaderMint: r.leader_mint })); }
  /** Fills outcomes (`[{ key, t, buyers, priceUsd, cov }]`; `cov`: the window's buckets seen whole) of horizon `h` (1 or 6) in one transaction. */
  calibFill(h, rows) { if (rows.length) this.transaction(() => { const q = h === 6 ? this.q.calibFill6 : this.q.calibFill1; for (const r of rows) q.run(r.buyers ?? null, r.priceUsd ?? null, r.cov ?? null, r.key, r.t); }); }
  calibTrim(beforeT, limit) { return Number(this.q.calibTrim.run(beforeT, limit).changes); }
  /** Adds coin-day deltas (`[{ mint, day, high, low, close, closeT, buyers, buys, trades, volume }]`) in one transaction: high/low widen, the newest close wins, counts add up. */
  coinDaysAdd(rows) {
    if (!rows.length) return;
    this.transaction(() => { for (const r of rows) this.q.coinDayAdd.run({ mint: r.mint, day: r.day, high: r.high ?? null, low: r.low ?? null, close: r.close ?? null, closeT: r.closeT ?? null, buyers: r.buyers ?? 0, buys: r.buys ?? 0, trades: r.trades ?? 0, volume: r.volume ?? 0 }); });
  }
  /** A coin's day rows from `sinceDay` ('YYYY-MM-DD') on, oldest first. */
  coinDays(mint, sinceDay = "0000-00-00") { return this.q.coinDaysOf.all(mint, sinceDay).map((r) => ({ day: r.day, highUsd: r.high_usd, lowUsd: r.low_usd, closeUsd: r.close_usd, closeT: r.close_t, buyers: r.buyers, buys: r.buys, trades: r.trades, volumeUsd: r.volume_usd })); }
  /** Writes event bucket rows (`[{ id, t, buyers, preBuyers, newBuyers, preCoins, newCoins, siteBuyers, flags }]`) in one transaction. */
  eventBucketsPut(rows) {
    if (!rows.length) return;
    this.transaction(() => { for (const r of rows) this.q.eventBucketPut.run({ id: r.id, t: r.t, buyers: r.buyers, preBuyers: r.preBuyers, newBuyers: r.newBuyers, preCoins: r.preCoins, newCoins: r.newCoins, siteBuyers: r.siteBuyers, flags: r.flags ?? 0 }); });
  }

  // ---------------------------------------------------------------- name counts and the launch ring (lib/name-counts.mjs, lib/launch-ring.mjs); the wave rows are kept, no longer written
  // Single-row writers are called inside the caller's own transaction (one per flush); the plural ones open their own.
  /** `rows`: `[[h, feature, creators, launches, whole]]`, one transaction. Returns rows inserted. */
  nameCountsPut(rows) { let n = 0; if (rows.length) this.transaction(() => { for (const r of rows) n += Number(this.q.nameCountPut.run(r[0], r[1], r[2], r[3], r[4]).changes); }); return n; }
  /** One closed hour (`{ h, launches, creators, nonAscii, partial, gapS, src, feats, at }`); false when the hour is already there. */
  nameHourPut(r) { return Number(this.q.nameHourPut.run({ h: r.h, launches: r.launches, creators: r.creators, nonAscii: r.nonAscii ?? 0, partial: r.partial ?? 0, gapS: r.gapS ?? 0, src: r.src ?? 0, feats: r.feats ?? 0, at: r.at ?? now() }).changes) > 0; }
  nameHoursIn(fromH, toH) { return this.q.nameHoursIn.all(fromH, toH).map((x) => ({ h: x.h, launches: x.launches, creators: x.creators, nonAscii: x.non_ascii, partial: x.partial, gapS: x.gap_s, src: x.src, feats: x.feats, at: x.at })); }
  nameCountsTrim(cutH, limit) { return Number(this.q.nameCountsTrim.run(cutH, limit).changes); }
  nameHoursTrim(cutH, limit) { return Number(this.q.nameHoursTrim.run(cutH, limit).changes); }
  /** `[t, mint, seen, creator, name, symbol, feats, bh]` */
  waveLaunchPut(r) { return Number(this.q.waveLaunchPut.run(r[0], r[1], r[2], r[3] ?? null, r[4] ?? null, r[5] ?? null, r[6] ?? "", r[7] ?? null).changes) > 0; }
  waveLaunchesPut(rows) { let n = 0; if (rows.length) this.transaction(() => { for (const r of rows) n += this.waveLaunchPut(r) ? 1 : 0; }); return n; }
  waveLaunchesSince(t, limit = 200_000) { return this.q.waveLaunchesSince.all(t, limit); }
  waveLaunchesTrim(cutT, limit) { return Number(this.q.waveLaunchesTrim.run(cutT, limit).changes); }
  wavePut(w) {
    return Number(this.q.wavePut.run({ key: w.key, feature: w.feature, kind: w.kind, v: w.v, formedT: w.formedT, formedAt: w.formedAt, win: w.win, n: w.n, ctx: w.ctx, e: w.e, r: w.r ?? null, tail: w.tail ?? null, share0: w.share0,
      cBase: w.cBase ?? null, cMissing: w.cMissing == null ? null : w.cMissing ? 1 : 0, baseN: w.baseN ?? null, baseHours: w.baseHours ?? null, baseH: w.baseH ?? null, nWin: w.nWin ?? null, lastT: w.lastT ?? null, endedT: w.endedT ?? null,
      reopens: w.reopens ?? 0, members: w.members ?? 0, pending: w.pending ?? 0, unconfirmed: w.unconfirmed ?? 0, why: JSON.stringify(w.why ?? {}) }).changes) > 0;
  }
  waveUpdate(w) { return Number(this.q.waveUpdate.run({ key: w.key, lastT: w.lastT ?? null, endedT: w.endedT ?? null, reopens: w.reopens ?? 0, members: w.members ?? 0, pending: w.pending ?? 0, unconfirmed: w.unconfirmed ?? 0, why: JSON.stringify(w.why ?? {}) }).changes) > 0; }
  #waveRow(x) { return { key: x.key, feature: x.feature, kind: x.kind, v: x.v, formedT: x.formed_t, formedAt: x.formed_at, win: x.win, n: x.n, ctx: x.ctx, e: x.e, r: x.r, tail: x.tail, share0: x.share0, cBase: x.c_base, cMissing: x.c_missing == null ? null : !!x.c_missing, baseN: x.base_n, baseHours: x.base_hours, baseH: x.base_h, nWin: x.n_win, lastT: x.last_t, endedT: x.ended_t, reopens: x.reopens, members: x.members, pending: x.pending, unconfirmed: x.unconfirmed, why: JSON.parse(x.why) }; }
  wavesOpen() { return this.q.wavesOpen.all().map((x) => this.#waveRow(x)); }
  /** Waves that ended at or after `sinceT` (unix s). */
  wavesRecent(sinceT) { return this.q.wavesRecent.all(sinceT).map((x) => this.#waveRow(x)); }
  wavesTrim(cutT, limit) { return Number(this.q.wavesTrim.run(cutT, limit).changes); }
  /** INSERT OR IGNORE: a coin's first row stands. Returns whether it was written. */
  waveCoinPut(c) {
    return Number(this.q.waveCoinPut.run({ mint: c.mint, t: c.t, at: c.at ?? now(), waveKey: c.waveKey ?? null, reason: c.reason, r: c.r ?? null, decidedAt: c.decidedAt ?? null, tracked: c.tracked == null ? null : c.tracked ? 1 : 0, how: c.how ?? null,
      name: c.name ?? null, symbol: c.symbol ?? null, creator: c.creator ?? null, bh: c.bh ?? null, cands: c.cands ? JSON.stringify(c.cands) : null, why: c.why ? JSON.stringify(c.why) : null }).changes) > 0;
  }
  /** Decides a pending coin once (a home, or `waveKey` null with reason 'unconfirmed'); false when it was not pending. */
  waveCoinDecide(d) {
    return Number(this.q.waveCoinDecide.run({ mint: d.mint, waveKey: d.waveKey ?? null, reason: d.reason, r: d.r ?? null, decidedAt: d.decidedAt ?? now(), how: d.how ?? null, tracked: d.tracked == null ? null : d.tracked ? 1 : 0, cands: d.cands ? JSON.stringify(d.cands) : null, why: d.why ? JSON.stringify(d.why) : null }).changes) > 0;
  }
  waveCoinCands(mint, cands) { return Number(this.q.waveCoinCands.run(JSON.stringify(cands ?? []), mint).changes) > 0; }
  waveCoinsPending(limit = 10_000) { return this.q.waveCoinsPending.all(limit).map((x) => ({ mint: x.mint, t: x.t, at: x.at, how: x.how, name: x.name, symbol: x.symbol, creator: x.creator, bh: x.bh, tracked: x.tracked, cands: x.cands ? JSON.parse(x.cands) : [] })); }
  waveCoinsSince(t) { return this.q.waveCoinsSince.all(t).map((x) => ({ mint: x.mint, waveKey: x.wave_key, reason: x.reason })); }
  waveCoinGet(mint) { const x = this.q.waveCoinGet.get(mint); return x ? { ...x, cands: x.cands ? JSON.parse(x.cands) : null, why: x.why ? JSON.parse(x.why) : null } : null; }
  waveCoinsTrim(cutT, limit) { return Number(this.q.waveCoinsTrim.run(cutT, limit).changes); }
  waveCandPut(mint, key, r, how, t) { return Number(this.q.waveCandPut.run(mint, key, r ?? null, how ?? null, t).changes) > 0; }
  waveCandsTrim(cutT, limit) { return Number(this.q.waveCandsTrim.run(cutT, limit).changes); }
  waveHourPut(r) { return Number(this.q.waveHourPut.run({ h: r.h, key: r.key, n6: r.n6 ?? null, n24: r.n24 ?? null, all6: r.all6 ?? null, all24: r.all24 ?? null, e6: r.e6 ?? null, e24: r.e24 ?? null, members: r.members ?? 0, pending: r.pending ?? 0, unconfirmed: r.unconfirmed ?? 0 }).changes) > 0; }
  waveHoursTrim(cutH, limit) { return Number(this.q.waveHoursTrim.run(cutH, limit).changes); }
  waveTestPut(r) { return Number(this.q.waveTestPut.run({ h: r.h, feature: r.feature, v: r.v, win: r.win ?? null, n: r.n ?? null, ctx: r.ctx ?? null, e: r.e ?? null, cBase: r.cBase ?? null, cMissing: r.cMissing == null ? null : r.cMissing ? 1 : 0, tail: r.tail ?? null, fail: r.fail ?? null }).changes) > 0; }
  waveTestsTrim(cutH, limit) { return Number(this.q.waveTestsTrim.run(cutH, limit).changes); }
  /** Poster roles (lib/posters.mjs): whether `mint` is recorded; record it (false when it already was). */
  posterCoinHas(mint) { return !!this.q.posterCoinHas.get(mint); }
  posterCoinPut(r) { return Number(this.q.posterCoinPut.run(r.mint, r.handle, r.postId, r.creator ?? null, r.at, r.own ? 1 : 0).changes) > 0; }
  /** A handle's counts from poster_coins: `{ coins, posts, deployers, top (the largest one wallet's coins), own, first, last }`. */
  posterCount(handle) {
    const r = this.q.posterCount.get(handle), t = this.q.posterTop.get(handle);
    return { coins: r.coins, posts: r.posts, deployers: r.deployers, known: r.known, top: t?.n ?? 0, own: r.own, first: r.first, last: r.last };
  }
  /** Up to `limit` counted handles after `after` (by handle), for the role-rules recheck. */
  posterStatsHandlesAfter(after, limit) { return this.q.posterStatsAfter.all(after ?? "", limit).map((r) => r.handle); }
  posterStatsGet(handle) { return this.q.posterStatsGet.get(handle) ?? null; }
  posterStatsPut(r) { this.q.posterStatsPut.run({ handle: r.handle, shown: r.shown, coins: r.coins, posts: r.posts, deployers: r.deployers, top: r.top, own: r.own, role: r.role, firstAt: r.firstAt, lastAt: r.lastAt, updatedAt: r.updatedAt }); }
  posterStatsDel(handle) { return Number(this.q.posterStatsDel.run(handle).changes) > 0; }
  posterCounts() { return { coins: this.q.posterCoinsN.get().n, handles: this.q.posterStatsN.get().n }; }
  /** Up to `limit` recorded coins older than `cutAt`, oldest first, `[{ mint, handle }]`; and one coin's removal. */
  posterCoinsOld(cutAt, limit) { return this.q.posterCoinsOld.all(cutAt, limit); }
  posterCoinDel(mint) { return Number(this.q.posterCoinDel.run(mint).changes) > 0; }
  /** The (lower-case) handle whose post `mint` links, as recorded, or null. */
  posterHandleOf(mint) { return this.q.posterHandleOf.get(mint)?.handle ?? null; }
  /** A handle's history (lib/profiles.mjs): its coins' 24 h peaks (non-partial, filled), the narratives its posts started; and the write. */
  posterPeaks24(handle) { return this.q.posterPeaks24.all(handle).map((r) => r.v); }
  posterNarratives(handle) { return this.q.posterNarratives.get(handle).n; }
  posterHistorySet(handle, { narratives, peak24Median, peak24N }) { return Number(this.q.posterHistorySet.run(narratives, peak24Median ?? null, peak24N, handle).changes) > 0; }

  // ---------------------------------------------------------------- narrative records (lib/profiles.mjs)
  /** A coin's outcome row (false when it already had one). */
  outcomeAdd(r) { return Number(this.q.outcomeAdd.run({ mint: r.mint, launchAt: r.launchAt, supply: r.supply ?? null, nextAt: r.nextAt, done: r.done ?? 0, partial: r.partial ? 1 : 0 }).changes) > 0; }
  outcomeGet(mint) { return this.q.outcomeGet.get(mint) ?? null; }
  /** Up to `limit` rows whose next mark is due at `nowS`, the most overdue first (raw rows). */
  outcomesDue(nowS, limit) { return this.q.outcomesDue.all(nowS, limit); }
  outcomeSet(r) {
    this.q.outcomeSet.run({ mint: r.mint, nextAt: r.next_at, done: r.done, partial: r.partial ? 1 : 0,
      peak1: r.peak1_usd ?? null, buyers1: r.buyers1 ?? null, live1: r.live1 ?? null, peak6: r.peak6_usd ?? null, buyers6: r.buyers6 ?? null, live6: r.live6 ?? null,
      peak24: r.peak24_usd ?? null, buyers24: r.buyers24 ?? null, live24: r.live24 ?? null });
  }
  /** Over `mint`'s stored trades in [from, to]: `{ peak (the highest price of a $1+ trade, USD), buyers (distinct $1+ buyers), n }`. */
  outcomeWindow(mint, from, to) { const r = this.q.outcomeWindow.get(mint, from, to); return { peak: r.peak ?? null, buyers: r.buyers ?? 0, n: r.n ?? 0 }; }
  /** Whether `mint` has a stored trade in (from, to]. */
  outcomeLive(mint, from, to) { return !!this.q.outcomeLive.get(mint, from, to).x; }
  outcomesTrim(cutAt, limit) { return Number(this.q.outcomesTrim.run(cutAt, limit).changes); }
  profileCoinPut(r) { this.q.profileCoinPut.run({ pkey: r.pkey, mint: r.mint, at: r.at, creator: r.creator ?? null }); }
  profilePut(r) { this.q.profilePut.run({ pkey: r.pkey, title: r.title ?? null, cardKey: r.cardKey ?? null, at: r.at }); }
  profileBurst(pkey, since, deployers) { this.q.profileBurst.run({ pkey, since, deployers: deployers ?? 0 }); }
  profileGet(pkey) { return this.q.profileGet.get(pkey) ?? null; }
  profileCounts(pkey) { return this.q.profileCounts.get(pkey); }
  profileFirstHandle(pkey) { return this.q.profileFirstHandle.get(pkey)?.handle ?? null; }
  profilePosters(pkey, limit) { return this.q.profilePosters.all(pkey, limit); }
  profileOutcomes(pkey) { return this.q.profileOutcomes.all(pkey); }
  profileCoinsList(pkey, limit) { return this.q.profileCoinsList.all(pkey, limit); }
  profileSummarySet(pkey, { coins, deployers, firstHandle, summary, builtAt }) { this.q.profileSummarySet.run(coins, deployers, firstHandle ?? null, summary, builtAt, pkey); }
  profileKeysOf(mint) { return this.q.profileKeysOf.all(mint).map((r) => r.pkey); }
  profileCoinsTrim(cutAt, limit) { return Number(this.q.profileCoinsTrim.run(cutAt, limit).changes); }
  profilesTrim(cutAt, limit) { return Number(this.q.profilesTrim.run(cutAt, limit).changes); }
  profileCountsAll() { const o = this.q.outcomesN.get(); return { profiles: this.q.profilesN.get().n, profileCoins: this.q.profileCoinsN.get().n, outcomes: o.n, outcomesOpen: o.open }; }
  /** Whether waves or wave_coins hold any row (the retired wave recording: a rules-version change reset only a non-empty store). */
  wavesAnyRows() { return !!this.q.wavesAnyRows.get().n; }
  /**
   * A rules-version change (the retired wave recording's WAVE_RULES_V): every row of waves, wave_coins, wave_cands and wave_hours goes,
   * in one transaction, so rows of two rule sets are never mixed. wave_tests (it has a v column), wave_launches and the
   * hourly counts stay. Returns the rows deleted per table.
   */
  wavesRulesReset() {
    return this.transaction(() => ({
      waves: Number(this.q.wavesResetWaves.run().changes), coins: Number(this.q.wavesResetCoins.run().changes),
      cands: Number(this.q.wavesResetCands.run().changes), hours: Number(this.q.wavesResetHours.run().changes),
    }));
  }

  /** Folds the WAL into the main file so a shutdown (or a file-level copy) leaves one complete file. */
  checkpoint() { try { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* read-only or already closed */ } }
  /** One passive checkpoint on the main connection: `{ busy, log, done }` frames (busy: another connection was checkpointing; log -1) (lib/checkpointer.mjs, when the log has not started over for long). */
  checkpointPassive() { const r = this.db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get(); return { busy: !!r.busy, log: r.log, done: r.checkpointed }; }
  /** The main connection's automatic checkpoint, in log pages (0: off; lib/checkpointer.mjs runs it in a worker). */
  autoCheckpoint(pages) { this.db.exec(`PRAGMA wal_autocheckpoint = ${Math.max(0, Math.floor(pages))}`); }
  /** The size (bytes) the log file is cut back to when it starts over. */
  journalSizeLimit(bytes) { this.db.exec(`PRAGMA journal_size_limit = ${Math.max(-1, Math.floor(bytes))}`); }
  /** Consistent online copy to `file` (node:sqlite's backup API; safe while the server writes). */
  async backup(file) { return backup(this.db, file); }
  close() { this.checkpoint(); this.db.close(); }
}
