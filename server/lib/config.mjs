// Boot configuration: every variable read once, validated together, and reported as one readable
// error so a bad deploy fails before it binds a port or touches the chain. The table in
// deploy/env.example and server/README.md mirrors this file.
import { mkdirSync, accessSync, constants as FS } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "./sdk.mjs";
import { parseSplitBps, DEFAULT_SPLIT_BPS, DEFAULT_LAUNCH_FEE_SOL, launchFeeOf } from "./pricing.mjs";
import { deriveWsUrl } from "./rpc.mjs";
import { DEFAULT_PAGES_DOMAIN, DEFAULT_PAGES_PROJECT, DEFAULT_META_DIR, DEFAULT_QUOTA } from "./metahost.mjs";
import { DEFAULT_OPENAI_URL, DEFAULT_OPENAI_MODEL } from "./local-openai.mjs";
import { LOCAL_MODES, LOCAL_APIS, DEFAULT_LOCAL_URL, DEFAULT_LOCAL_MODEL, DEFAULT_LOCAL_CTX, DEFAULT_LOCAL_TIMEOUT_MS, loopbackOrigin } from "./local-model.mjs";

export const DEFAULT_PLATFORM_WALLET = "FcbEAMqBvJVsfcFWDbED7geyBLR88ypcY88BoUSgmeT5";
export const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
// Per-IP rate limits (requests per window) — DEPLOY.md documents each.
export const DEFAULT_RATES = { api: [300, 60_000], img: [6000, 60_000], rpc: [60, 60_000], upload: [120, 10 * 60_000], spawned: [200, 10 * 60_000], sse: [30, 60_000], jup: [20, 60_000], portfolio: [20, 60_000], pnl: [60, 60_000], pnlnew: [20, 60 * 60_000], histnew: [120, 60 * 60_000], narrnew: [120, 60 * 60_000], postfill: [10, 60 * 60_000] };
// Command-line flags that stand in for a variable, so a package.json script needs no POSIX
// `VAR=value node …` prefix (cmd.exe cannot run one): `npm run dev` passes --backfill-limit=150.
// A flag wins over the environment, as that prefix did; other arguments are ignored, as before.
export const FLAG_VARS = { "--backfill-limit": "BACKFILL_LIMIT" };

/**
 * Settings the server no longer reads (owner decisions, Dec 18): still set in an env file, each is ignored with one
 * warning line (returned in `warnings`, logged by index.mjs), never an error, so an older env file keeps starting the
 * server. Name -> why it is gone.
 */
export const RETIRED_SETTINGS = Object.freeze({
  NARRATIVE_KEY_FILE: "the Claude API paths were deleted; the local model (NARRATIVE_LOCAL) is the only model path",
  NARRATIVE_KEY: "the Claude API paths were deleted",
  NARRATIVE_MODEL: "the Claude API paths were deleted; the model is NARRATIVE_LOCAL_MODEL",
  NARRATIVE_DAILY_USD: "the Claude spend cap was deleted with the Claude API paths",
  NARRATIVE_IN_USD_PER_M: "model prices were deleted with the Claude API paths",
  NARRATIVE_OUT_USD_PER_M: "model prices were deleted with the Claude API paths",
  NARRATIVE_BATCH_MODEL: "the Claude API paths were deleted; first reads use NARRATIVE_LOCAL_MODEL",
  NARRATIVE_BATCH_IN_USD_PER_M: "model prices were deleted with the Claude API paths",
  NARRATIVE_BATCH_OUT_USD_PER_M: "model prices were deleted with the Claude API paths",
  NARRATIVE_CAREFUL_SHARE: "the careful reads' share of the Claude spend cap was deleted; careful reads settle every quorum disagreement",
  ANTHROPIC_CUSTOM_HEADERS: "no Anthropic client is made any more",
  POST_LINES_LOCAL: "post lines always go to the local model now",
  STORY_HEADERS_LOCAL: "story headers always go to the local model now",
  STORY_GATE: "the story gate was retired; its table story_gate is kept",
  STORY_GATE_BUYERS: "the story gate was retired",
  STORY_GATE_LIFT: "the story gate was retired",
  STORY_GATE_SOL: "the story gate was retired",
  STORY_GATE_WORD_CREATORS: "the story gate was retired (burst links use BURST_MIN_CREATORS)",
  WAVES: "the name-wave recording was retired; its wave_* tables are kept, and the launch ring and name counts always run",
});

export function loadConfig(env = process.env, { here = process.cwd(), argv = [] } = {}) {
  const errors = [];
  // one line per setting that is set but no longer read (RETIRED_SETTINGS) or read differently now: never an error
  const warnings = [];
  for (const [k, why] of Object.entries(RETIRED_SETTINGS)) if (env[k] !== undefined && env[k] !== "") warnings.push(`${k} is no longer read and is ignored: ${why}`);
  for (const arg of argv) {
    const eq = arg.indexOf("="), flag = eq < 0 ? arg : arg.slice(0, eq);
    if (!Object.hasOwn(FLAG_VARS, flag)) continue;
    if (eq < 0) errors.push(`${flag} needs a value (${flag}=…)`);
    else env = { ...env, [FLAG_VARS[flag]]: arg.slice(eq + 1) };
  }
  const get = (k, d) => (env[k] === undefined || env[k] === "" ? d : String(env[k]));
  const num = (k, d, { min = -Infinity, max = Infinity, integer = false } = {}) => {
    const raw = get(k, d);
    const v = Number(raw);
    if (!Number.isFinite(v) || (integer && !Number.isInteger(v)) || v < min || v > max) { errors.push(`${k}=${JSON.stringify(raw)} must be ${integer ? "an integer" : "a number"}${min > -Infinity ? ` ≥ ${min}` : ""}${max < Infinity ? ` ≤ ${max}` : ""}`); return d; }
    return v;
  };
  const bool = (k, d) => { const v = get(k, d ? "1" : "0").toLowerCase(); if (!["0", "1", "true", "false", "yes", "no"].includes(v)) { errors.push(`${k} must be 0 or 1`); return d; } return ["1", "true", "yes"].includes(v); };
  const oneOf = (k, d, list) => { const v = get(k, d); if (!list.includes(v)) { errors.push(`${k}=${JSON.stringify(v)} must be one of ${list.join(", ")}`); return d; } return v; };
  const url = (k, d, protocols) => { const v = get(k, d); try { const u = new URL(v); if (!protocols.includes(u.protocol)) throw new Error(); return v; } catch { errors.push(`${k} must be a ${protocols.map((p) => p.replace(":", "")).join("/")} URL`); return d; } };
  const pubkey = (k, d) => { const v = get(k, d); try { new PublicKey(v); if (v.length < 32) throw new Error(); return v; } catch { errors.push(`${k}=${JSON.stringify(v)} is not a Solana public key`); return d; } };
  const dir = (k, d) => { const v = get(k, d); try { mkdirSync(v, { recursive: true }); accessSync(v, FS.W_OK); return v; } catch (e) { errors.push(`${k}=${JSON.stringify(v)} is not a writable directory (${e.code ?? e.message})`); return v; } };

  const port = num("PORT", 8793, { min: 1, max: 65535, integer: true });
  const rpcUrl = url("RPC_URL", DEFAULT_RPC_URL, ["http:", "https:"]);
  const wsUrl = url("WS_URL", deriveWsUrl(rpcUrl), ["ws:", "wss:"]);
  const dataDir = dir("DATA_DIR", join(here, "data"));
  // Image cache folder (many small files): default DATA_DIR/img; set apart when DATA_DIR is on a drive with large blocks.
  const imgDir = dir("IMG_DIR", join(dataDir, "img"));
  const platformWallet = pubkey("PLATFORM_WALLET", DEFAULT_PLATFORM_WALLET);
  let splitBps = DEFAULT_SPLIT_BPS;
  try { splitBps = parseSplitBps(get("SPLIT_BPS", DEFAULT_SPLIT_BPS.join(","))); } catch (e) { errors.push(e.message); }
  let launchFeeSol = DEFAULT_LAUNCH_FEE_SOL;
  try { launchFeeSol = launchFeeOf(get("LAUNCH_FEE_SOL", String(DEFAULT_LAUNCH_FEE_SOL)), platformWallet).sol; } catch (e) { errors.push(e.message); }
  // A sharing config counts as ours only when the platform's share is at least this (default: its SPLIT_BPS slice).
  const platformMinBps = num("PLATFORM_MIN_BPS", Math.max(1, splitBps[3]), { min: 1, max: 10_000, integer: true });
  const refreshMs = num("REFRESH_MS", 30_000, { min: 1_000, integer: true });
  const fullRefreshMs = num("FULL_REFRESH_MS", 20 * 60_000, { min: refreshMs, integer: true });
  const backfill = bool("BACKFILL", true);
  const backfillLimit = get("BACKFILL_LIMIT", "") ? num("BACKFILL_LIMIT", 0, { min: 0, integer: true }) : Infinity;
  const concurrency = num("CONCURRENCY", 4, { min: 1, max: 64, integer: true });
  // The public RPC caps each method at ~40 requests per 10 s per IP; 4/s keeps the backfill's
  // getTokenAccountsByOwner stream under it without leaning on 429 backoff.
  const rpcRps = num("RPC_RPS", rpcUrl.includes("api.mainnet-beta.solana.com") ? 4 : 40, { min: 0.1, max: 10_000 });
  // Request-driven lanes (unknown-coin lookups, eligibility, the browser proxy) get their own small budgets.
  const rpcApiRps = num("RPC_API_RPS", Math.max(1, rpcRps / 4), { min: 0.1, max: 10_000 });
  const rpcProxyRps = num("RPC_PROXY_RPS", Math.max(1, rpcRps / 4), { min: 0.1, max: 10_000 });
  // An optional metered RPC (a Helius key) for those request-driven lanes only, while the indexer stays on RPC_URL:
  // at most RPC_USER_RPS requests/s (sends at RPC_USER_SEND_RPS) and RPC_USER_DAILY_CREDITS credits a day (UTC), then
  // RPC_URL again. The defaults fit Helius' free plan (10 requests/s, 1 send/s, 1M credits a month): 15 000 a day is
  // under half of it. The URL itself (it holds the key) is never logged or reported; errors name the variable only.
  const rpcUserUrl = get("RPC_USER_URL", "") ? url("RPC_USER_URL", "", ["http:", "https:"]) : "";
  const rpcUser = rpcUserUrl && rpcUserUrl !== rpcUrl ? {
    url: rpcUserUrl,
    rps: num("RPC_USER_RPS", 5, { min: 0.1, max: 10_000 }),
    sendRps: num("RPC_USER_SEND_RPS", 1, { min: 0.1, max: 10_000 }),
    dailyCredits: num("RPC_USER_DAILY_CREDITS", 15_000, { min: 0, integer: true }),
  } : null;
  // Wallet profit and loss (lib/pnl-tracker.mjs): the wallets whose P&L was asked for keep their trades from then on, and
  // each one's older history is read from the chain once, in the background, on RPC_URL (never the metered endpoint).
  // The public RPC allows about 40 calls of one method per 10 s per IP and the indexer already uses RPC_RPS of it, so
  // the scan defaults to 2 reads a second there and 5 on any other endpoint.
  const pnl = {
    maxWallets: num("PNL_MAX_WALLETS", 5000, { min: 1, max: 1_000_000, integer: true }),
    backfill: bool("PNL_BACKFILL", true),
    backfillTx: num("PNL_BACKFILL_TX", 1000, { min: 1, max: 20_000, integer: true }),
    backfillRps: num("PNL_BACKFILL_RPS", rpcUrl.includes("api.mainnet-beta.solana.com") ? 2 : 5, { min: 0.1, max: 1_000 }),
    maxTrades: num("PNL_MAX_TRADES", 10_000, { min: 100, max: 1_000_000, integer: true }),
    // All wallets together: rows kept (a full table stops the scans and makes a wallet's new trade push out its oldest),
    // scans waiting (the most recently asked-for wallets stay in line), and chain reads a UTC day (0 = no cap).
    maxRows: num("PNL_MAX_ROWS", 2_000_000, { min: 1000, max: 1_000_000_000, integer: true }),
    maxQueue: num("PNL_MAX_QUEUE", 200, { min: 1, max: 100_000, integer: true }),
    dailyCalls: num("PNL_BACKFILL_DAILY", 100_000, { min: 0, integer: true }),
  };
  // Trade gap fill (lib/trade-fill.mjs): the trades the live streams missed (a restart, a reconnect) are read back from the
  // chain when a coin's chart is opened, on their own RPC_URL lane (never the metered endpoint). 1 read/s on the public
  // RPC keeps this IP's getTransaction rate at or under 3/s with the P&L scans.
  const fill = {
    enabled: bool("TRADE_FILL", true),
    rps: num("TRADE_FILL_RPS", rpcUrl.includes("api.mainnet-beta.solana.com") ? 1 : 3, { min: 0.1, max: 1_000 }),
    dailyCalls: num("TRADE_FILL_DAILY", 20_000, { min: 0, integer: true }), // 0 = no cap; under 200 counts as 200
  };
  // Chart history (lib/chart-history.mjs): the coin page's chart also shows the time before the server's first stored
  // trade of a coin, from GeckoTerminal's public candles (keyless: 10 requests a minute per IP, errors included), and
  // where it has none, from a few of the coin's transactions read on the trade fill's RPC_URL lane while the gap fill
  // is idle (CHART_SAMPLE). Both day caps: 0 = no cap.
  const history = {
    enabled: bool("CHART_HISTORY", true),
    sample: bool("CHART_SAMPLE", true),
    geckoPerMin: num("GECKO_PER_MIN", 8, { min: 1, max: 600 }),
    geckoDaily: num("GECKO_DAILY", 5_000, { min: 0, integer: true }),
    sampleDaily: num("CHART_SAMPLE_DAILY", 5_000, { min: 0, integer: true }),
  };
  // Linked posts (lib/narrative.mjs): the X posts a family's coins link in their metadata, grouped per parent. The posts'
  // texts come from X's public embed API (lib/xposts.mjs, keyless), paced and capped per UTC day (0 = no cap);
  // NARRATIVE_POSTS=0 keeps the links and fetches no text.
  const narrative = {
    enabled: bool("NARRATIVE", true),
    posts: bool("NARRATIVE_POSTS", true),
    perMin: num("XPOST_PER_MIN", 20, { min: 1, max: 120 }),
    daily: num("XPOST_DAILY", 3_000, { min: 0, integer: true }),
    newDaily: num("XPOST_NEW_DAILY", 1_000, { min: 0, integer: true }), // of those, at most this many for the New list (0 = no cap of its own)
  };
  // POST_PUSH=off|shadow|on (lib/post-push.mjs, lib/new-coins.mjs `push`; default shadow): every stored post answer is
  // announced on the event stream as `post` (its id's digits, and the listed New coins that link it), and the New list is
  // also built and announced when details, a site text or a post asked between builds arrive (the nudge gap kept), so a
  // page shows a header about 1 s after it is stored instead of at its next poll. shadow: nothing sent, the would-be
  // events counted (health narrative.push, newView.push). off: nothing constructed, nothing counted.
  // POST_RETRY=off|shadow|on (lib/xposts.mjs; default shadow): a post read that failed for a timeout, a network error or a
  // 5xx may be asked again after 30 s, 2 min, then 10 min (per id), and the ids of a breaker run of such failures once
  // after the pause; the New list waits for that time instead of asking every 6 s. shadow: the flat 10 min as before, with
  // what the steps would have saved counted (health narrative.posts.retry). Every retry is an ordinary ask: same line, pace,
  // day caps and breaker.
  const postPush = { mode: oneOf("POST_PUSH", "shadow", ["off", "shadow", "on"]) };
  const postRetry = { mode: oneOf("POST_RETRY", "shadow", ["off", "shadow", "on"]) };
  // HEADER_ONE=off|shadow|on (lib/coin-lines.mjs headerQuote, lib/post-lines.mjs pickQuote; default off): one quote picker
  // and one ladder for a coin's header on the New list and on Trending. No word, capitals, colon, link-cut, picture or
  // promise rule refuses a sentence any more: they only rank it below one without them. shadow: both computed, the old
  // shown, the comparison counted (health coinRows.headerOne). on: the new shown. off: as before, nothing computed.
  const headerOne = { mode: oneOf("HEADER_ONE", "off", ["off", "shadow", "on"]) };
  // READ_ALL=off|shadow|on (lib/read-all.mjs; default off): every launch's metadata JSON (words and links, never its picture)
  // is read once, as soon as the launch is seen, through the meta fetcher's own HostPacer, and kept in table coin_file
  // (READ_ALL_KEEP_DAYS, at most READ_ALL_MAX_ROWS rows). Tracked reads keep priority; the lane pauses itself when gateways
  // refuse it. shadow: read and kept, nothing shown from it (health readAll, wouldSave). on: a coin joining the tree takes
  // its stored words at once instead of a second read. off: nothing constructed.
  const readAll = {
    mode: oneOf("READ_ALL", "off", ["off", "shadow", "on"]),
    keepDays: num("READ_ALL_KEEP_DAYS", 3, { min: 1, max: 30 }),
    maxRows: num("READ_ALL_MAX_ROWS", 200_000, { min: 1_000, max: 10_000_000, integer: true }),
    queue: num("READ_ALL_QUEUE", 2_000, { min: 10, max: 100_000, integer: true }),
    workers: num("READ_ALL_WORKERS", 3, { min: 1, max: 6, integer: true }),
  };
  // X_LINE=off|shadow|on (lib/x-line.mjs; default off; needs READ_ALL shadow or on): one priority line for every post read
  // that is not a page's own (shared posts, coins bought now, pairs, the rest newest first; a link right after its post).
  // shadow: every ask is also noted in the line and a virtual clock takes one per XPOST_PER_MIN gap (health
  // narrative.posts.line); the reads are as before. on: those asks wait in the line (at most X_LINE_MAX; P4 past it are
  // dropped, asks age out after 10 / 30 min) and are read when no page's own ask waits. While more than X_LINE_BACKLOG asks
  // wait, a launch nobody is buying yet is read only from NEW_POST_MCAP on. Same pace, breaker and day caps (lib/xposts.mjs).
  const xLine = {
    mode: oneOf("X_LINE", "off", ["off", "shadow", "on"]),
    max: num("X_LINE_MAX", 5_000, { min: 100, max: 100_000, integer: true }),
    backlog: num("X_LINE_BACKLOG", 20, { min: 0, max: 100_000, integer: true }),
  };
  // HEADER_NOW=off|shadow|on (lib/header-now.mjs; default off; needs READ_ALL shadow or on): every launch's header worked
  // out from stored words the moment its last needed read lands (its words, its post, the quoted post, its site), by
  // HEADER_ONE's own ladder, kept in memory (at most HEADER_NOW_MAX launches). shadow: measured, and the lists compare
  // their own line with it (health headerNow); on: the rows take it, the New list is told at once.
  const headerNow = {
    mode: oneOf("HEADER_NOW", "off", ["off", "shadow", "on"]),
    max: num("HEADER_NOW_MAX", 20_000, { min: 100, max: 200_000, integer: true }),
  };
  // STORY_INDEX=off|shadow (lib/story-index.mjs; default off; needs READ_ALL shadow or on; "on" is slice 5's and runs as
  // shadow): stories grown launch by launch from hard links only (same post, quoted post, same article url, a member's
  // mint or a ticker naming one live story), word links logged as candidates, every join kept with its reason and
  // reversible (scripts/story-undo.mjs), an outcome row per launch; tables sx_* only, nothing shown (health storyIndex).
  // Kept STORY_INDEX_KEEP_DAYS, at most STORY_INDEX_MAX_ROWS rows per table; a ticker joins only a story active in the
  // last STORY_INDEX_RECENT_H; a join after STORY_INDEX_CHAPTER_H quiet starts a chapter.
  const storyIndex = {
    mode: oneOf("STORY_INDEX", "off", ["off", "shadow", "on"]),
    keepDays: num("STORY_INDEX_KEEP_DAYS", 7, { min: 1, max: 30 }),
    maxRows: num("STORY_INDEX_MAX_ROWS", 500_000, { min: 1_000, max: 10_000_000, integer: true }),
    recentH: num("STORY_INDEX_RECENT_H", 6, { min: 1, max: 168 }),
    chapterH: num("STORY_INDEX_CHAPTER_H", 6, { min: 1, max: 168 }),
    // BORROWED_POST=on|off (lib/borrowed-post.mjs; default on): a "post" join of a coin with no shared word and an own
    // separate site is held (a candidate row; health storyIndex.borrowedPost). Inside the shadow index only while
    // STORY_CARDS is off.
    borrowedPost: oneOf("BORROWED_POST", "on", ["on", "off"]),
  };
  // STORY_CARDS=off|shadow|on (lib/story-cards.mjs; default off; needs STORY_INDEX shadow and READ_ALL, else nothing runs):
  // the story index on Discover's cards: New groups by its story (x:) too, a card says "Also: ..." and "Earlier: ...", its
  // earlier coins under "Show all"; Trending joins a story's cards. shadow: counted (health storyCards), the page unchanged.
  const storyCards = { mode: oneOf("STORY_CARDS", "off", ["off", "shadow", "on"]) };
  // STORY_LOGO=off|shadow|on (lib/story-logo.mjs; default off; needs STORY_INDEX): logo links in the story index, after
  // its five rules: logo_url (the logo address names another coin's mint or wraps its logo address) and logo_hash (the
  // 64 px thumbnail's pHash within STORY_LOGO_MAX_DIST bits of an earlier coin's; junk, same-creator, default-picture and
  // chaining guards). shadow: candidate rows only; on: joins (the index itself is still shadow: nothing shown). Health
  // storyIndex.logo. STORY_LOGO_WAIT_S: on, how long a launch that would start a story waits for its hash;
  // STORY_LOGO_HOURS: launches kept for matching (and the one-time seed from coin_file when sx_logos is empty).
  const storyLogo = {
    mode: oneOf("STORY_LOGO", "off", ["off", "shadow", "on"]),
    maxDist: num("STORY_LOGO_MAX_DIST", 0, { min: 0, max: 4, integer: true }),
    waitS: num("STORY_LOGO_WAIT_S", 20, { min: 0, max: 120 }),
    hours: num("STORY_LOGO_HOURS", 72, { min: 1, max: 168 }),
  };
  // OUTCOME_LOG=off|shadow (lib/outcome-log.mjs; smart-filter plan S2 + S3; default off): what became of the coins Spore
  // shows (first on New, Trending or a story card, per surface), from the live trade stream; table outcome_rows only,
  // nothing shown (health outcomeLog). The DEAD_* thresholds are provisional (to be set from the recorded data).
  const outcomeLog = {
    mode: oneOf("OUTCOME_LOG", "off", ["off", "shadow"]),
    keepDays: num("OUTCOME_LOG_KEEP_DAYS", 90, { min: 1, max: 365 }),
    closeH: Number(oneOf("OUTCOME_LOG_CLOSE_H", "24", ["24", "72"])),
    maxOpen: num("OUTCOME_LOG_MAX_OPEN", 30_000, { min: 100, max: 200_000, integer: true }),
    maxRows: num("OUTCOME_LOG_MAX_ROWS", 1_000_000, { min: 1_000, max: 10_000_000, integer: true }),
    deadHeldPct: num("OUTCOME_LOG_DEAD_HELD_PCT", 7, { min: 0, max: 100 }),
    deadQuietMin: num("OUTCOME_LOG_DEAD_QUIET_MIN", 30, { min: 1, max: 1_440 }),
    deadHolders: num("OUTCOME_LOG_DEAD_HOLDERS", 5, { min: 0, max: 100_000, integer: true }),
    selfView: oneOf("OUTCOME_LOG_SELF_VIEW", "off", ["off", "on"]),
    wide: oneOf("OUTCOME_LOG_WIDE", "off", ["off", "on"]),
  };
  // Holder facts of the Discover rows (dev and top-10 shares, lib/holders.mjs): off by default. On the free RPC its
  // getTokenLargestAccounts calls were rate limited for minutes (Nov 20) and compete with the indexer for the same
  // endpoint, so rows show the sniper share (from our own trades) only. HOLDERS=1 turns the reads on.
  const holders = bool("HOLDERS", false);
  // Narrative tags (lib/narrtags.mjs): a language model files coins under short story titles for the Discover story
  // cards. Off by default. It runs only with NARRATIVES=on, on the local model (NARRATIVE_LOCAL below: the only model
  // path since Dec 18, when every Claude API path, key file, price and spend cap was deleted).
  const narrTags = {
    on: oneOf("NARRATIVES", "off", ["off", "on"]) === "on",
    minBuyers: num("NARRATIVE_MIN_BUYERS", 10, { min: 1, max: 100_000, integer: true }),
    // NARRATIVE_IMAGES=on sends each coin's picture (its logo, the PNG thumbnail of NARRATIVE_IMAGE_PX: 128 or 256) with
    // its text; a 256 px picture is about 90 input tokens (pixels / 750). Off: the requests are those without pictures.
    images: oneOf("NARRATIVE_IMAGES", "off", ["off", "on"]) === "on",
    imagePx: Number(oneOf("NARRATIVE_IMAGE_PX", "256", ["128", "256"])),
  };
  // NARRATIVE_LOCAL=on (lib/local-model.mjs; the default with NARRATIVES=on): every model request (the tagger's quick,
  // second and careful reads, post lines, story headers, topics, themes) goes to the local model, the only model path.
  // "fallback" (it meant: only while Claude refused the account) and "off" are read as "on" with a warning while
  // NARRATIVES=on. NARRATIVE_LOCAL_URL must be an http(s) URL on a loopback host: a model server on this machine, or the
  // local end of a tunnel to a GPU elsewhere (then coin text leaves the machine through that tunnel).
  // NARRATIVE_LOCAL_TIMEOUT_MS is its own (requests queue on one GPU). Nothing is priced.
  // NARRATIVE_LOCAL_API=ollama|openai (default ollama): how the local model is asked. openai: an OpenAI-compatible
  // server on this machine (llama.cpp llama-server, lib/local-openai.mjs; default URL http://127.0.0.1:8090), with
  // NARRATIVE_LOCAL_TUNE=on|off (default on): the tagger's coin reads go out in the measured fast shape (one entry per
  // coin, one shape per kind, short keys, no empty fields, the same-new note; docs/LOCAL-OPENAI-RUNTIME.md); every other
  // request (post lines, story headers, topics, themes) as it is. With ollama NARRATIVE_LOCAL_TUNE is not read.
  const narrLocalSet = oneOf("NARRATIVE_LOCAL", narrTags.on ? "on" : "off", LOCAL_MODES);
  if (narrTags.on && narrLocalSet !== "on") warnings.push(`NARRATIVE_LOCAL=${narrLocalSet} is read as on (the local model is the only model path since the Claude API paths were deleted)`);
  const narrLocalRaw = narrTags.on ? "on" : narrLocalSet;
  const narrLocalApi = oneOf("NARRATIVE_LOCAL_API", "ollama", LOCAL_APIS);
  const narrLocalTune = oneOf("NARRATIVE_LOCAL_TUNE", "on", ["on", "off"]);
  if (narrLocalRaw !== "off" && !narrTags.on) errors.push(`NARRATIVE_LOCAL=${narrLocalRaw} needs NARRATIVES=on (the local model reads coins for the narrative tagger)`);
  const narrLocalUrlRaw = get("NARRATIVE_LOCAL_URL", narrLocalApi === "openai" ? DEFAULT_OPENAI_URL : DEFAULT_LOCAL_URL), narrLocalUrl = loopbackOrigin(narrLocalUrlRaw);
  if (!narrLocalUrl) errors.push(`NARRATIVE_LOCAL_URL must be an http(s) URL on a loopback host (127.0.0.1, localhost or [::1], no path): a model server on this machine or the local end of a tunnel`);
  const narrLocalModel = get("NARRATIVE_LOCAL_MODEL", narrLocalApi === "openai" ? DEFAULT_OPENAI_MODEL : DEFAULT_LOCAL_MODEL);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(narrLocalModel)) errors.push("NARRATIVE_LOCAL_MODEL must be a local model name (letters, digits and . _ : / -)");
  narrTags.local = {
    mode: narrTags.on ? narrLocalRaw : "off",
    api: narrLocalApi,
    tune: narrLocalApi === "openai" && narrLocalTune === "on",
    url: narrLocalUrl ?? (narrLocalApi === "openai" ? DEFAULT_OPENAI_URL : DEFAULT_LOCAL_URL),
    model: narrLocalModel,
    numCtx: num("NARRATIVE_LOCAL_CTX", DEFAULT_LOCAL_CTX, { min: 2_048, max: 131_072, integer: true }),
    timeoutMs: num("NARRATIVE_LOCAL_TIMEOUT_MS", DEFAULT_LOCAL_TIMEOUT_MS, { min: 5_000, max: 1_800_000, integer: true }),
  };
  // LOCAL_FAST=off|on (default off; local/qwen-usage-review-2026-12-18.md changes 1-3): while a request goes to the local
  // model, post lines and story headers drop their slow pacing (2 a minute, 20 s fill; 20 headers an hour) for a 2 s fill
  // and no minute or hour limit (the route's serial queue sends one at a time); first reads fill 1 s, careful reads go
  // after 3 s (3 coins) or 30 s at most; a local network / 5xx failure pauses at most 60 s and /props is probed every
  // 15 s (resume when it answers); after 2 minutes with no OK answer no coin joins a story by name alone. It needs
  // NARRATIVES=on (the local model). Off: the object is the one without it.
  const localFastRaw = oneOf("LOCAL_FAST", "off", ["off", "on"]);
  if (localFastRaw === "on" && narrTags.local.mode === "off") errors.push("LOCAL_FAST=on needs NARRATIVES=on (it paces requests to the local model)");
  if (localFastRaw === "on" && narrTags.local.mode !== "off") narrTags.local.fast = true;
  // NARRATIVE_BATCH=off|on (docs/BURST-BATCH-SPEC.md P2, default off): a coin's first read goes with the coins of its
  // Discover card (a burst, a post, a story) in one request, without pictures, which also writes one line for the
  // group; the careful read (with pictures when NARRATIVE_IMAGES=on) then only re-reads a listed card's steady lead coin
  // and a listed coin bought by NARRATIVE_CAREFUL_BUYERS+ wallets in the 30 minutes before a check at least
  // NARRATIVE_CAREFUL_AFTER_S (and 30 minutes) after its first read. Off: the requests and the queue are those without it.
  narrTags.batch = {
    on: oneOf("NARRATIVE_BATCH", "off", ["off", "on"]) === "on",
    size: num("NARRATIVE_BATCH_SIZE", 16, { min: 4, max: 20, integer: true }),
    carefulBuyers: num("NARRATIVE_CAREFUL_BUYERS", 25, { min: 1, max: 100_000, integer: true }),
    carefulAfterS: num("NARRATIVE_CAREFUL_AFTER_S", 1800, { min: 0, max: 86_400, integer: true }),
  };
  // NARRATIVE_QUORUM=off|on (docs/BURST-BATCH-SPEC.md "Quorum", default off): every batched first read is followed by a
  // second read of the same coin (the plain first-read instructions, card-mates in different requests); the answer
  // stands only when both agree, otherwise the coin is unsure (linked to no story) and goes to the careful read, which
  // settles it. It needs NARRATIVE_BATCH=on. Off: exactly the reads without it.
  // NARRATIVE_QUORUM_FAST=off|on (docs/TAG-SPEED-SPEC.md, default off): a coin's second read goes as soon as it waits
  // (no fill wait), in a lane of its own beside the serial pump: up to QUORUM_FAST_INFLIGHT requests in flight, at least
  // QUORUM_FAST_GAP_MS between sends, the same pauses. It needs NARRATIVE_QUORUM=on. Off:
  // every request, stored row and health field is the one without it.
  const quorumFastRaw = oneOf("NARRATIVE_QUORUM_FAST", "off", ["off", "on"]);
  narrTags.quorum = { on: oneOf("NARRATIVE_QUORUM", "off", ["off", "on"]) === "on", fast: false };
  if (narrTags.quorum.on && !narrTags.batch.on) errors.push("NARRATIVE_QUORUM=on needs NARRATIVE_BATCH=on (the quorum checks the batched first reads)");
  if (quorumFastRaw === "on" && !narrTags.quorum.on) errors.push("NARRATIVE_QUORUM_FAST=on needs NARRATIVE_QUORUM=on (it speeds up the quorum's second reads)");
  narrTags.quorum.fast = narrTags.quorum.on && quorumFastRaw === "on";
  // NARRATIVE_TIMING=off|on (docs/TAG-SPEED-SPEC.md, default off): per coin, when each step of its filing happened (5th
  // and 10th buyer, offered, first read sent / answered, second read, careful read, filed, first shown grouped), in the
  // table tag_timing (unix ms, each written once, batched, kept 3 days); scripts/tag-timing.mjs reports it. It needs
  // NARRATIVES=on. Independent of NARRATIVE_QUORUM_FAST. Off: nothing is written and no health field is added.
  const narrTimingRaw = oneOf("NARRATIVE_TIMING", "off", ["off", "on"]);
  if (narrTimingRaw === "on" && !narrTags.on) errors.push("NARRATIVE_TIMING=on needs NARRATIVES=on (the timing log follows the narrative tagger)");
  narrTags.timing = narrTags.on && narrTimingRaw === "on";
  // POST_LINES=off|on (lib/post-lines.mjs, default off): one model-written "subject: what happened" line per starting
  // post on Discover. It runs only when the narrative tags run too (NARRATIVES=on), on the same local model.
  const postLines = { on: oneOf("POST_LINES", "off", ["off", "on"]) === "on" };
  // POST_LINES_KEEP=off|on (lib/post-lines.mjs, default off): a line that passed the checks but kept none of its post's
  // numbers, or none of its 2+ names, is asked once more alone with them named; the second line is used only when it
  // passes the checks, never blocks the first. It needs POST_LINES=on. Off: every request and stored row as without it.
  const keepRaw = oneOf("POST_LINES_KEEP", "off", ["off", "on"]);
  if (keepRaw === "on" && !postLines.on) errors.push("POST_LINES_KEEP=on needs POST_LINES=on (it re-asks post lines)");
  if (postLines.on && keepRaw === "on") postLines.keep = true; // off: the object is the one without the setting
  // STORY_LINKS=off|shadow|on (docs/STORY-LINKS-SPEC.md, default off): the tagger also reads each coin's named things
  // and joke tickers (lib/entities.mjs) in the same request; "shadow" records the linked
  // grouping beside the page's, "on" shows it. It needs NARRATIVES=on. Off: every request is the one without it.
  const storyLinksRaw = oneOf("STORY_LINKS", "off", ["off", "shadow", "on"]);
  if (storyLinksRaw !== "off" && !narrTags.on) errors.push(`STORY_LINKS=${storyLinksRaw} needs NARRATIVES=on (story links read named things with the narrative tagger)`);
  const storyLinks = { mode: narrTags.on ? storyLinksRaw : "off" };
  narrTags.refs = storyLinks.mode !== "off";
  // STORY_HEADERS_THIN=off|on and STORY_HEADERS_CHECKS=off|on (lib/story-headers.mjs, default off; they need
  // STORY_LINKS=on, where story headers are written). THIN: a story of only same-named coins (no coin line, no post of
  // more than 8 words) gets the server's own counted header, no model call. CHECKS: a header describing the data, or
  // saying nothing is said over a story with text, is refused and asked once more with the reason. Off: every request
  // and stored row is the one without them.
  const thinRaw = oneOf("STORY_HEADERS_THIN", "off", ["off", "on"]), checksRaw = oneOf("STORY_HEADERS_CHECKS", "off", ["off", "on"]);
  for (const [k, v] of [["STORY_HEADERS_THIN", thinRaw], ["STORY_HEADERS_CHECKS", checksRaw]]) if (v === "on" && storyLinks.mode !== "on") errors.push(`${k}=on needs STORY_LINKS=on (story headers are written only then)`);
  const storyHeaders = { thin: storyLinks.mode === "on" && thinRaw === "on", checks: storyLinks.mode === "on" && checksRaw === "on" };
  // NARRATIVE_KIND=off|on (docs/NARRATIVE-PROFILES-SPEC.md 2, default off): the tagger also says per narrative what the
  // story is about (person, meme_character, news_event, product_company, crypto_internal, animal, other) and its short
  // name, in the same requests (about +8% output tokens; the cached instructions change once). It needs NARRATIVES=on.
  // Off: every request is the one without it.
  const narrKindRaw = oneOf("NARRATIVE_KIND", "off", ["off", "on"]);
  if (narrKindRaw === "on" && !narrTags.on) errors.push("NARRATIVE_KIND=on needs NARRATIVES=on (the narrative kind is read by the narrative tagger)");
  narrTags.kind = narrTags.on && narrKindRaw === "on";
  // NARRATIVE_LIVE=off|on (docs/STORY-CONTINUE-SPEC.md stage 1, default off): the narratives of the coins Discover lists
  // are marked live (narratives.live_at, at most once a minute) and the tagger offers them first, so a story on the page
  // is never missing from the list the model picks from because no coin was filed under it for a while. It needs
  // NARRATIVES=on. Off: every request, stored row and health field is the one without it.
  const narrLiveRaw = oneOf("NARRATIVE_LIVE", "off", ["off", "on"]);
  if (narrLiveRaw === "on" && !narrTags.on) errors.push("NARRATIVE_LIVE=on needs NARRATIVES=on (live stories are offered by the narrative tagger)");
  narrTags.live = narrTags.on && narrLiveRaw === "on";
  // NARRATIVE_CONTINUE=off|on (docs/STORY-CONTINUE-SPEC.md stage 2, default off): per coin, older stories whose own words
  // (anchor stems of their title and about) the coin's text carries are recalled and offered beside the recent list
  // (lib/narr-recall.mjs), the instructions say when a coin continues a story and when it is another event about the same
  // subject, and a join to an OLD story stands only when the coin's text carries one of its words and it is not an
  // umbrella. It needs NARRATIVES=on and NARRATIVE_KIND=on (the rule leans on a story's `about`), and NARRATIVE_LIVE=on:
  // a story is OLD when it was neither filed nor listed on Discover lately, and without live stories nothing says it is
  // listed, so after a quiet spell or a tagger pause every story on the page would count as old and its joins be checked.
  // Off: every request, stored row and health field is the one without it.
  const narrContRaw = oneOf("NARRATIVE_CONTINUE", "off", ["off", "on"]);
  if (narrContRaw === "on" && !narrTags.on) errors.push("NARRATIVE_CONTINUE=on needs NARRATIVES=on (story continuations are read by the narrative tagger)");
  else if (narrContRaw === "on" && narrKindRaw !== "on") errors.push("NARRATIVE_CONTINUE=on needs NARRATIVE_KIND=on (a continued story is told apart from another event of the same subject by its about)");
  else if (narrContRaw === "on" && narrLiveRaw !== "on") errors.push("NARRATIVE_CONTINUE=on needs NARRATIVE_LIVE=on (a story listed on Discover is not old, and only live stories say which are listed)");
  narrTags.continue = narrTags.on && narrKindRaw === "on" && narrLiveRaw === "on" && narrContRaw === "on";
  // NARRATIVE_UPDATES=off|on (docs/STORY-UPDATES-SPEC.md, default off): every filing of a coin under a narrative is
  // recorded as the story's dated updates (story_updates: an origin, then one row per wave of coins after a 6 h quiet
  // spell; code only, never the model), and a Discover card of a story with two or more updates says what happened
  // most recently, when, how many coins it brought and what was known before (`updates`), shows the latest update's
  // post, and links another story of the same subject (`alsoAbout`); a story header is rewritten once per wave. It
  // needs NARRATIVES=on. Off: every request, stored row, API answer and health field is the one without it.
  const narrUpdRaw = oneOf("NARRATIVE_UPDATES", "off", ["off", "on"]);
  if (narrUpdRaw === "on" && !narrTags.on) errors.push("NARRATIVE_UPDATES=on needs NARRATIVES=on (story updates are recorded from the narrative tagger's filings)");
  narrTags.updates = narrTags.on && narrUpdRaw === "on";
  // SUBJECT_UPDATES=off|on (default off; needs NARRATIVE_UPDATES=on): a subject card (two or more narratives about one
  // subject) shows its narratives' updates as one timeline (lib/story-updates.mjs #merged: the newest first, a story's
  // opening counted), its latest update's post leads it as on a narrative card, and its header is told what was known
  // before. Off: only narrative cards show updates.
  const subjUpdRaw = oneOf("SUBJECT_UPDATES", "off", ["off", "on"]);
  if (subjUpdRaw === "on" && !narrTags.updates) errors.push("SUBJECT_UPDATES=on needs NARRATIVE_UPDATES=on (a subject card shows its narratives' recorded updates)");
  narrTags.subjectUpdates = narrTags.updates && subjUpdRaw === "on";
  // ALIAS_STRICT=off|shadow|on (Fable plan step 4a, default off): entity aliases used as join keys must be distinctive
  // (lib/alias-rule.mjs aliasDistinctive: 2+ words only as a spelling of the entity's own name, glued or as initials,
  // never another name: "elizabeth warren", "hal finney" for Peanut the Squirrel; or one word holding a 5+ letter word of the
  // entity's key, never a pronoun, a common word or a first name alone: "warren", "buffet", "him", "currency" are no
  // aliases of Warren Buffett). on: a loose stored alias is not used (the name gets its own entity), a loose span is not
  // written as an alias, and an offered entity id is taken by its words only when every strong word of the ref is a word
  // of the entity's key ("Elizabeth Warren" is not Warren Buffett). shadow: as off, the loose ones counted in health
  // (`narrTags.refs.aliasStrict`). Stored rows are left as they are (scripts/alias-clean.mjs, dry-run by default). It
  // needs STORY_LINKS shadow or on (the named things).
  const aliasStrictRaw = oneOf("ALIAS_STRICT", "off", ["off", "shadow", "on"]);
  if (aliasStrictRaw !== "off" && !narrTags.refs) errors.push(`ALIAS_STRICT=${aliasStrictRaw} needs STORY_LINKS=shadow or on (aliases belong to the named things)`);
  narrTags.aliasStrict = narrTags.refs ? aliasStrictRaw : "off";
  // SUBJECT_JOIN=off|shadow|on (Fable plan step 4, fixes 1 and 4; lib/subject-join.mjs, default off): a reading whose
  // checked about is an existing distinctive subject (2+ words, not a standing figure) goes into that subject's one story
  // (the first narrative that carried it, never an umbrella title; an OLD one only when the coin's text carries its
  // anchors) instead of making a new one, and an answer for a later narrative of that
  // subject goes there too (a new event becomes an update of the story); a coin every read filed under nothing joins the
  // story of an identical coin (same full name of 2+ strong words, or one word naming the story's subject, and same
  // ticker) a model filed under 6 h ago, when the copies agree (copies launched under 30 s apart are one launch unit; a
  // coin joined by code is never evidence). on also
  // offers that same-name story to the model first. shadow: every would-join is written to story_joins (applied 0) and
  // counted in health (`narrTags.subjectJoin`), nothing is filed differently. It needs NARRATIVE_CONTINUE=on (the subject
  // index and the about); on needs ALIAS_STRICT=on (a loose alias would let "Warren" stand for Warren Buffett).
  const subjectJoinRaw = oneOf("SUBJECT_JOIN", "off", ["off", "shadow", "on"]);
  if (subjectJoinRaw !== "off" && !narrTags.continue) errors.push(`SUBJECT_JOIN=${subjectJoinRaw} needs NARRATIVE_CONTINUE=on (subject joins use the story index and the narrative's about)`);
  else if (subjectJoinRaw === "on" && narrTags.aliasStrict !== "on") errors.push("SUBJECT_JOIN=on needs ALIAS_STRICT=on (a loose alias such as \"warren\" would let another person's coin into a subject's story)");
  narrTags.subjectJoin = narrTags.continue ? subjectJoinRaw : "off";
  // NARRATIVE_ANSWER_CHECKS=off|shadow|on (default off; needs NARRATIVE_CONTINUE=on, whose index it reads): code checks on
  // every reader's answers (lib/narr-recall.mjs continueGuard `aged`, copiesTitle). A join to a story made a day ago or
  // more (JOIN_AGE_S) stands only when the coin's own words carry one of its anchors, even while the story is live; a
  // coin's story line that restates an offered story's title its own words do not carry is dropped (the tag stays).
  // shadow: counted in health (narrTags.answerChecks), nothing changed.
  const answerChecksRaw = oneOf("NARRATIVE_ANSWER_CHECKS", "off", ["off", "shadow", "on"]);
  if (answerChecksRaw !== "off" && !narrTags.continue) errors.push(`NARRATIVE_ANSWER_CHECKS=${answerChecksRaw} needs NARRATIVE_CONTINUE=on (it reads the narratives' recall index)`);
  narrTags.answerChecks = narrTags.continue ? answerChecksRaw : "off";
  // JOIN_OVERRIDE=off|shadow|on (default off; needs NARRATIVE_CONTINUE=on, whose join check it watches; lib/join-override.mjs):
  // for answers the join check refuses for an OLD story, counts the ones a copy rule (same name as 2+ coins filed there) or
  // a picture read (both text reads and a read with the picture pick the story) would let through. shadow: counted in
  // health (narrTags.joinOverride) and listed in DATA_DIR/join-override.jsonl; nothing is filed differently.
  // on: the copy rule lets the answer stand (both reads must still agree); the picture rule is not asked.
  const joinOverrideRaw = oneOf("JOIN_OVERRIDE", "off", ["off", "shadow", "on"]);
  if (joinOverrideRaw !== "off" && !narrTags.continue) errors.push(`JOIN_OVERRIDE=${joinOverrideRaw} needs NARRATIVE_CONTINUE=on (it watches the join check)`);
  narrTags.joinOverride = narrTags.continue ? joinOverrideRaw : "off";
  narrTags.joinOverrideLog = join(dataDir, "join-override.jsonl");
  // TOPIC_TAGS=off|on (docs/THEME-CARDS-SPEC.md Stage 1, lib/topics.mjs; default off): every read of the tagger also
  // asks per coin what it is ABOUT as 1 to 3 topic tags ("hanukkah", "jewish"), also for an answer "none", stored per
  // coin (coin_tags.topics, topics_v); page coins read before it are asked for their topics alone, only on the local
  // model (while it answers), 12 coins a request, at most 20 requests an hour. Nothing on
  // the page changes. It needs NARRATIVES=on. Off: every request, schema and stored row is the one without it.
  const topicTagsRaw = oneOf("TOPIC_TAGS", "off", ["off", "on"]);
  if (topicTagsRaw === "on" && !narrTags.on) errors.push("TOPIC_TAGS=on needs NARRATIVES=on (topic tags are read by the narrative tagger)");
  narrTags.topics = narrTags.on && topicTagsRaw === "on";
  const createdAtProbe = bool("CREATED_AT_PROBE", true);
  // AGE_PROBE=on|off (lib/age-probe.mjs; default on when CREATED_AT_PROBE is on, else off): a tracked coin with no
  // creation time (a busy curve the start-up probe gave up on, an ancestor added after start-up) gets one deep look-up of
  // its curve's oldest signature when it trades or joins the tree: AGE_PROBE_PAGES pages of 1 000 signatures at most, at
  // most AGE_PROBE_PER_MIN look-ups a minute, one at a time, on the indexer's free RPC lane, its pages counted in
  // MISSED_COINS_PAGES_DAILY (shared with the missed-coin look-up), stopping AGE_PROBE_RESERVE pages short of it (default a
  // quarter of it: kept for the missed coins). Not found: the oldest signature read is kept as a lower bound.
  const ageRaw = get("AGE_PROBE", createdAtProbe ? "on" : "off").toLowerCase();
  if (!["on", "off", "1", "0", "true", "false", "yes", "no"].includes(ageRaw)) errors.push(`AGE_PROBE=${JSON.stringify(ageRaw)} must be on or off`);
  const ageProbe = { mode: ["on", "1", "true", "yes"].includes(ageRaw) ? "on" : "off", pages: num("AGE_PROBE_PAGES", 60, { min: 1, max: 1000, integer: true }), perMin: num("AGE_PROBE_PER_MIN", 6, { min: 1, max: 600, integer: true }),
    reserve: get("AGE_PROBE_RESERVE", "") === "" ? null : num("AGE_PROBE_RESERVE", 0, { min: 0, max: 1_000_000, integer: true }) };
  const livePools = bool("LIVE_POOLS", true);
  // WS_HELIUS=1: the curve stream (new launches and curve trades, about 0.3 MB/s) uses RPC_USER_URL's WebSocket instead of
  // WS_URL, because the public socket drops for long stretches. Helius meters sockets by data (2 credits per 0.1 MB), so
  // the stream counts what it receives and goes back to WS_URL for good once WS_HELIUS_MB have arrived (kept across
  // restarts in kv "wsMetered"; delete that row to start a new budget). The pool stream (about 1 MB/s) stays on WS_URL.
  const wsHelius = bool("WS_HELIUS", false) && rpcUser ? { url: deriveWsUrl(rpcUser.url), budgetBytes: num("WS_HELIUS_MB", 20_000, { min: 1 }) * 1e6 } : null;
  // LAUNCH_LOG=<file>: record every curve launch and trade the live stream delivers, tracked or not, in that sqlite file
  // (lib/launch-log.mjs), kept LAUNCH_LOG_HOURS; measurement for the Discover trending gate. Off when empty.
  const launchLog = get("LAUNCH_LOG", "") ? { file: get("LAUNCH_LOG", ""), keepHours: num("LAUNCH_LOG_HOURS", 72, { min: 1 }) } : null;
  // TREND_GATE=off|shadow|on (lib/trend-gate.mjs, default off): watch the plain SOL launches the indexer drops and pass
  // those whose first minutes drew real buyers. "shadow" records each pass (table trend_gate) and changes nothing; "on"
  // also inserts the launch into the tree as a Discover-only coin (Discover, trending, the coin page, trading and the
  // portfolio have it; the map leaves it out until it is a parent: lib/model.mjs mapHidden), at most TREND_GATE_PER_HOUR
  // (default 60) in any rolling hour. When the hour is spent a pass waits up to TREND_GATE_HOLD_S (default 600; 0 = first
  // come, the rest recorded capped) and, as room frees, the waiting passes with the most counted buyers go first; one
  // still waiting after that is recorded capped. The thresholds: TREND_GATE_BUYERS counted buyers and TREND_GATE_SOL capped SOL inflow
  // within TREND_GATE_WINDOW_S of the create; buyers whose first buy is in the create slot or the next TREND_GATE_EARLY_SLOTS
  // slots, or in the first TREND_GATE_EARLY_S seconds, are not counted.
  const trendGate = { mode: oneOf("TREND_GATE", "off", ["off", "shadow", "on"]), perHour: num("TREND_GATE_PER_HOUR", 60, { min: 1, max: 10_000, integer: true }), holdS: num("TREND_GATE_HOLD_S", 600, { min: 0, max: 3600, integer: true }),
    perMin: num("TREND_GATE_PER_MIN", 0, { min: 0, max: 1000, integer: true }), releaseMs: num("TREND_GATE_RELEASE_MS", 15_000, { min: 250, max: 60_000, integer: true }),
    early: { mode: oneOf("TREND_EARLY", "off", ["off", "shadow", "on"]), mcap: num("TREND_EARLY_MCAP", 4000, { min: 0, max: 10_000_000 }), buyers: num("TREND_EARLY_BUYERS", 5, { min: 1, max: 1000, integer: true }),
      perMin: num("TREND_EARLY_PER_MIN", 15, { min: 1, max: 1000, integer: true }), perHour: num("TREND_EARLY_PER_HOUR", 300, { min: 1, max: 10_000, integer: true }) },
    cfg: { minCounted: num("TREND_GATE_BUYERS", 12, { min: 1, max: 1000, integer: true }), minInflowSol: num("TREND_GATE_SOL", 3, { min: 0, max: 10_000 }), windowS: num("TREND_GATE_WINDOW_S", 600, { min: 30, max: 3600, integer: true }), earlyAfterS: num("TREND_GATE_EARLY_S", 0, { min: 0, max: 600, integer: true }), earlySlots: num("TREND_GATE_EARLY_SLOTS", 3, { min: 0, max: 150, integer: true }) } };
  // TREND_REJUDGE=off|shadow|on (lib/trend-rejudge.mjs, default off; needs TREND_GATE=on): a coin let in early and still
  // provisional after the gate's window, and a launch the gate dropped (the last TREND_REJUDGE_MINTS remembered, LRU),
  // judged again on the gate's own bar (TREND_GATE_BUYERS + TREND_GATE_SOL within TREND_GATE_WINDOW_S, the same filters)
  // over an episode that opens at a buy and ends at its window or after TREND_REJUDGE_IDLE_S with no trade; at most
  // TREND_REJUDGE_EPISODES open at once. shadow: counted in health trendRejudge; on: confirmed / promoted (the hourly cap).
  trendGate.rejudge = {
    mode: oneOf("TREND_REJUDGE", "off", ["off", "shadow", "on"]),
    mints: num("TREND_REJUDGE_MINTS", 50_000, { min: 1_000, max: 200_000, integer: true }),
    episodes: num("TREND_REJUDGE_EPISODES", 2_000, { min: 10, max: 20_000, integer: true }),
    idleS: num("TREND_REJUDGE_IDLE_S", 120, { min: 10, max: 3600, integer: true }),
    maxTrades: 500, maxKept: 10_000,
  };
  // MISSED_COINS=off|shadow|on (lib/missed-coins.mjs, default off): coins launched while the curve stream delivered nothing
  // (an outage, a reconnect) were never learned and their trades dropped. With it, a live trade of a mint (or a pump-amm
  // pool) the model does not know is queued once (spawns and coins quoted in a listed asset at their first real trade;
  // plain SOL coins, only with TREND_GATE=on, once MISSED_COINS_BUYERS counted buyers put in MISSED_COINS_SOL SOL within
  // MISSED_COINS_WINDOW_S of first sight, and later only if created in a known stream gap). "shadow" counts and keeps
  // examples (health missedCoins), no RPC; "on" adds them through the existing look-up (fetchCoin) on the indexer's free
  // RPC lane, one at a time, at most MISSED_COINS_PER_MIN look-ups a minute and MISSED_COINS_DAILY a UTC day, the queue
  // held to MISSED_COINS_QUEUE (oldest dropped), a failure retried after MISSED_COINS_BACKOFF_S doubling, MISSED_COINS_TRIES tries.
  // MISSED_COINS_GAPS: known outages beside the ones the streams report, "from/to" ISO times, comma separated.
  // MISSED_COINS_POOL_BUYERS: distinct net-buying wallets an unknown pool needs in the window (its quote mint is not known
  // before the look-up, so no SOL amount test there).
  // MISSED_COINS_PROBE_PAGES: pages (1 000 signatures each) a busy root's creation probe may read; MISSED_COINS_PAGES_DAILY:
  // the deep-probe pages a UTC day, shared with AGE_PROBE (read whatever MISSED_COINS is).
  const missedGaps = [];
  for (const part of get("MISSED_COINS_GAPS", "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [a, b] = part.split("/").map((x) => Date.parse(x));
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) missedGaps.push([Math.floor(a / 1000), Math.ceil(b / 1000)]);
    else errors.push(`MISSED_COINS_GAPS entry ${JSON.stringify(part)} must be <from>/<to> in ISO time, from before to`);
  }
  const missedCoins = { mode: oneOf("MISSED_COINS", "off", ["off", "shadow", "on"]), gaps: missedGaps,
    cfg: { perMin: num("MISSED_COINS_PER_MIN", 20, { min: 1, max: 600, integer: true }), daily: num("MISSED_COINS_DAILY", 3000, { min: 1, max: 100_000, integer: true }),
      queueMax: num("MISSED_COINS_QUEUE", 500, { min: 1, max: 10_000, integer: true }), tries: num("MISSED_COINS_TRIES", 4, { min: 1, max: 20, integer: true }),
      backoffS: num("MISSED_COINS_BACKOFF_S", 60, { min: 1, max: 86_400, integer: true }), buyers: num("MISSED_COINS_BUYERS", 12, { min: 1, max: 1000, integer: true }),
      poolBuyers: num("MISSED_COINS_POOL_BUYERS", 12, { min: 1, max: 1000, integer: true }),
      sol: num("MISSED_COINS_SOL", 3, { min: 0, max: 10_000 }), windowS: num("MISSED_COINS_WINDOW_S", 600, { min: 30, max: 3600, integer: true }) },
    probePages: num("MISSED_COINS_PROBE_PAGES", 60, { min: 4, max: 1000, integer: true }), pagesDaily: num("MISSED_COINS_PAGES_DAILY", 5000, { min: 0, max: 1_000_000, integer: true }) };
  // STORY_GATE and WAVES were retired on Dec 18 (RETIRED_SETTINGS: ignored with a warning; tables story_gate and wave_*
  // kept). The launch ring and the hourly name counts (lib/launch-ring.mjs, lib/name-counts.mjs) always run: the New view,
  // BURST_LINKS, STORY_EVENTS, ALIAS_STRICT and the vocabulary read them. WAVES_KEEP_DAYS (7-90, default 30): how long the
  // hourly name counts are kept (the baseline reads 30 days). WAVES_BOOTSTRAP (default 1): once, seed the counts from the
  // LAUNCH_LOG file's complete hours, if one is set.
  const names = { keepDays: num("WAVES_KEEP_DAYS", 30, { min: 7, max: 90, integer: true }), bootstrap: bool("WAVES_BOOTSTRAP", true) };
  // BURST_LINKS=off|shadow|on (lib/burst-links.mjs, docs/BURST-BATCH-SPEC.md P1; default off): coins several deployers named
  // with one word that is bursting now (beyond its share of the name baseline) join one Discover card, before any model
  // read. "shadow" groups a second time with them once a minute and stores the difference (story_link_diffs, detail
  // src "burst"); "on" shows them. The name baseline (always counted) says which words are rare. BURST_WINDOW_S
  // (60-3600, default 600): the window creators are counted over; BURST_MIN_CREATORS (2-100, default 4); BURST_MAX_SHARE
  // (default 0.001): a word whose forms are more than this share of the baseline's launches never links; BURST_HOLD_S
  // (default 1800): how long a burst stays open after it last passed; BURST_MAX_LIFE_S (default 21600): at most this long.
  const burstRaw = oneOf("BURST_LINKS", "off", ["off", "shadow", "on"]);
  const burstLinks = { mode: burstRaw,
    cfg: { windowS: num("BURST_WINDOW_S", 600, { min: 60, max: 3600, integer: true }), minCreators: num("BURST_MIN_CREATORS", 4, { min: 2, max: 100, integer: true }), maxShare: num("BURST_MAX_SHARE", 0.001, { min: 0, max: 1 }),
      holdS: num("BURST_HOLD_S", 1800, { min: 0, max: 86_400, integer: true }), maxLifeS: num("BURST_MAX_LIFE_S", 21_600, { min: 60, max: 7 * 86_400, integer: true }) } };
  // STORY_EVENTS=off|shadow (lib/story-events.mjs; default off): the event detector in shadow. Code records, per subject
  // named by launches, when many independent launchers named it (against the name baseline), when event words (RIP, a
  // year span) stood beside the name in one coin, and when a post line of an event kind from a curated news account or an
  // independent poster sourced it (table story_events, health storyEvents). Nothing is shown anywhere. It reads the
  // name baseline (always counted). "on" is not available yet: nothing may be shown in this step.
  const eventsRaw = get("STORY_EVENTS", "off");
  if (eventsRaw === "on") errors.push('STORY_EVENTS="on" is not available yet: story events are recorded in shadow only (STORY_EVENTS=shadow)');
  const storyEventsMode = eventsRaw === "on" ? "off" : oneOf("STORY_EVENTS", "off", ["off", "shadow"]);
  // EVENT_TIMES=on|off (lib/event-times.mjs; Fable plan step 7; default on, read only with STORY_EVENTS=shadow): each event
  // row's timing records (first coin of its run, source post times, ties to story keys, buyer peaks read by index from
  // story_buckets) in event_times / event_coins. Records only, like the detector it rides on; off turns its reads off.
  const storyEvents = { mode: storyEventsMode, times: oneOf("EVENT_TIMES", "on", ["on", "off"]) };
  // EVENT_HEADERS=off|shadow|on (lib/story-events.mjs eventHeader, lib/coinrows.mjs cardEvent; Fable plan step 5; default
  // off): a sourced world-news event heads the Discover cards tied to it ("Watcher.Guru reports ..."), built by code from
  // the source post's checked line (no model). shadow: computed and recorded on the story_events row (evidence.header,
  // the cards it would head), no card changes; on: a curated news account's header is shown (an unlisted account's is
  // recorded only). It needs STORY_EVENTS=shadow (the sourced rows) and POST_LINES=on (the lines).
  const eventHeadersRaw = oneOf("EVENT_HEADERS", "off", ["off", "shadow", "on"]);
  if (eventHeadersRaw !== "off" && storyEvents.mode !== "shadow") errors.push(`EVENT_HEADERS=${eventHeadersRaw} needs STORY_EVENTS=shadow (the event rows the headers come from)`);
  else if (eventHeadersRaw !== "off" && !postLines.on) errors.push(`EVENT_HEADERS=${eventHeadersRaw} needs POST_LINES=on (a header is built from the source post's line)`);
  const eventHeaders = { mode: storyEvents.mode === "shadow" && postLines.on ? eventHeadersRaw : "off" };
  // STORY_CUES=off|shadow|on (lib/story-cues.mjs cardCue, lib/coinrows.mjs; Fable plan step 6; default off): at most one
  // quiet "why now" pill per Discover story card: News (the card's header is a curated event header, EVENT_HEADERS=on),
  // Back (7+ days with no coin filed before the story's latest update, under 24 h old), Update (latest update under 24 h
  // old), New (computed and counted, never sent). shadow: computed and counted in health (coinRows.storyCues), no card
  // changes; on: the card carries `cue`. No hard dependency: without NARRATIVE_UPDATES there are no Update / Back cues,
  // and without EVENT_HEADERS=on News is held (counted as newsHeld).
  const storyCues = { mode: oneOf("STORY_CUES", "off", ["off", "shadow", "on"]) };
  // STORY_HEAD_FRESH=off|on and STORY_POST_UNREAD=off|shadow|on (lib/stories.mjs HEAD_OLD_S, UNREAD_POST_MIN; default
  // off). HEAD_FRESH: a grouped card's post is a day old or older only when none of its coins links a younger one that
  // may lead (the card's key, story id and series do not change). POST_UNREAD: coins linking the same X post nothing is
  // stored of yet are one story under that post's key; shadow counts what would be (health coinRows.storyHeads).
  // BURST_DATED=off|shadow|on (lib/stories.mjs; default off): a coin with no launch time joins a name burst but does not
  // count toward making it (2 coins, 2 deployers) or its deployers and span. STANDING_AFFAIRS=off|shadow|on (lib/stories.mjs
  // AFFAIR_GAP_S; default off): a standing figure's curated subject (Jensen Huang, the White House) glues only its newest
  // affair's narratives. shadow: counted (health coinRows.storyHeads), the page unchanged.
  const storyHeads = { fresh: oneOf("STORY_HEAD_FRESH", "off", ["off", "on"]) === "on", unread: oneOf("STORY_POST_UNREAD", "off", ["off", "shadow", "on"]), dated: oneOf("BURST_DATED", "off", ["off", "shadow", "on"]), affairs: oneOf("STANDING_AFFAIRS", "off", ["off", "shadow", "on"]) };
  // SAME_NAME=off|shadow|on (lib/stories.mjs twinKey, docs/SAME-NAME-SPEC.md; default off): coins with the same name and
  // ticker (dust aside) are one Discover card ("w:<name>|<ticker>"), guarded like a narrative so one pair never glues two
  // stories. shadow: each 5m build groups a second time with them and counts what would change (health
  // coinRows.sameName), the page unchanged.
  const sameName = { mode: oneOf("SAME_NAME", "off", ["off", "shadow", "on"]) }; // lib/stories.mjs SAME_NAME_MODES
  // COIN_LINE_FALLBACK=off|on (lib/coin-lines.mjs coinServerLine, docs/HEADER-FALLBACK-SPEC.md; default off): a coin the
  // model read but wrote no line for is headed by its description or post in quote marks (the same quote rules), else
  // "Filed under: <its narrative's title>", before "No story yet". off: the lines as before; health
  // coinRows.lineFallback counts what on would show either way.
  const lineFallback = { mode: oneOf("COIN_LINE_FALLBACK", "off", ["off", "on"]) };
  // LORE_FALLBACK=off|shadow|on (lib/lore.mjs, lib/coin-lines.mjs loreLine; default off): a Discover header with no model
  // line says what the coin is from text already stored (its post, the post that one quotes, its description, the
  // narrative it is filed under; sentences that may not be quoted left out, side facts skipped), else "No story told"
  // with the link as a chip, instead of a link description or "Not read yet". shadow: computed and counted (health `lore`),
  // the page unchanged. No request, no model.
  // LORE_PAIR=off|shadow|on (default off): a coin with nothing of its own (above "Filed under") is headed by its pair's own
  // words, "Priced in $X: “…”" (a launched parent only, never a quote asset; one hop). LORE_SITE=off|shadow|on (default
  // off): the meta description of the site a coin links (lib/site-meta.mjs: https on port 443, public addresses only, a
  // name test, placeholders and sales copy left out), read on its own queue, at most SITE_DAILY pages a UTC day (default
  // 1500). Both are rungs of the LORE_FALLBACK ladder (they need it shadow or on). shadow: computed and counted in health
  // `lore` (LORE_SITE shadow DOES read and store the pages), the page unchanged; on: part of what LORE_FALLBACK=on sends.
  const lore = {
    mode: oneOf("LORE_FALLBACK", "off", ["off", "shadow", "on"]),
    pair: oneOf("LORE_PAIR", "off", ["off", "shadow", "on"]),
    site: oneOf("LORE_SITE", "off", ["off", "shadow", "on"]),
    siteDaily: num("SITE_DAILY", 1_500, { min: 0, integer: true }),
  };
  // KIND_NEWS=off|on (lib/coinrows.mjs newsLine, docs/KIND-TAG-SPEC.md Part A; default off): a Discover headline that is
  // a post line stored as kind "event" under line rules 4 or later, of a post under 24 h old, carries `news: true`, and
  // the page draws "News" from it alone (a narrative's "news_event" kind no longer does). off: the body as before; health
  // coinRows.kindNews counts what on would mark either way.
  const kindNews = { mode: oneOf("KIND_NEWS", "off", ["off", "on"]) };
  // NEW_VIEW=off|on (lib/new-coins.mjs, docs/NEW-VIEW-SPEC.md; default off): GET /api/new, the last hour's launches as
  // Discover rows. REWARDS=off|on (lib/rewards.mjs; default off): each Discover row says where the coin's creator fee goes,
  // read from the chain through REWARDS_RPC_URL only. That is never a metered endpoint: a Helius host, or the endpoint of
  // RPC_USER_URL or of an RPC_URL set to something else than the public default, is refused (`refused` says why, without
  // the URL: it may hold a key) and the reads stay off; nothing is used in its place. REWARD_NAMES=on|off (default on,
  // with REWARDS=on): charity names from donate.gg and logins from GitHub. GROUP_ROWS=off|on (lib/group-rows.mjs; default
  // off): each card of GET /api/new also says how the coins of its name relate (`group`); index.mjs leaves it off, with one log line, unless
  // NEW_VIEW, OG_TAG and REWARDS are on. SAME_TICKER=off|on (lib/same-ticker.mjs; default off; needs GROUP_ROWS on, else one log line and
  // off): coins of another name with the lead's ticker that rule D links to the card fill the second row when no coin of the name trades.
  const newView = { mode: oneOf("NEW_VIEW", "off", ["off", "on"]), ogTag: oneOf("OG_TAG", "off", ["off", "on"]) === "on", groupRows: oneOf("GROUP_ROWS", "off", ["off", "on"]) === "on", sameTicker: oneOf("SAME_TICKER", "off", ["off", "on"]) === "on",
    gapMs: num("NEW_NUDGE_GAP_MS", 2000, { min: 250, max: 60_000, integer: true }), settleMs: num("NEW_NUDGE_SETTLE_MS", 150, { min: 0, max: 5000, integer: true }), announcePromoted: oneOf("NEW_ANNOUNCE_PROMOTED", "off", ["off", "on"]) === "on",
    // NEW_POST_MCAP (default 4000, lib/new-coins.mjs POST_MCAP): a New launch's linked X post is read from this market cap
    // on; under 4000 only while more than 500 of the day's New reads (XPOST_NEW_DAILY) are left (LOW_POST_KEEP)
    postMcap: num("NEW_POST_MCAP", 4000, { min: 0, max: 10_000_000 }) };
  // OG_WOKE=off|shadow|on (lib/og-woke.mjs; default off; needs GROUP_ROWS on, else one log line and off): an older coin whose
  // ticker or name is a new launch's ticker or name (folded), on the same pair, known a day before the launch, goes on the
  // launch's New card as "Older · woke now" / "Older · trading" from its first counted trade ($1+) after the launch (or in the
  // 30 min before it), whatever its volume; 3 a card at most. shadow: computed, counted (health newView.groups.woke) and
  // logged (table og_woke_links), /api/new unchanged. OG_WOKE_MATCH: the pairings linked, comma separated, of tt (ticker =
  // ticker), nn (name = name), nt (the launch's name = the older coin's ticker), tn (the launch's ticker = the older coin's
  // name); default all four. OG_WOKE_COMMON (default 100): a match through a name is refused when more coins carry the key;
  // OG_WOKE_TICK_COMMON (default 0: no guard): the same for a ticker match. OG_WOKE_TICK_WORD (default 300; 0: off): a
  // ticker match whose ticker more coins carry also needs the two names to share a word (lib/og-woke.mjs sharesNameWord).
  const wokeMatch = get("OG_WOKE_MATCH", "tt,nn,nt,tn").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  for (const m of wokeMatch) if (!["tt", "nn", "nt", "tn"].includes(m)) errors.push(`OG_WOKE_MATCH entry ${JSON.stringify(m)} must be one of tt, nn, nt, tn`);
  newView.ogWoke = { mode: oneOf("OG_WOKE", "off", ["off", "shadow", "on"]), match: [...new Set(wokeMatch)].filter((m) => ["tt", "nn", "nt", "tn"].includes(m)), common: num("OG_WOKE_COMMON", 100, { min: 1, max: 1_000_000, integer: true }), tickCommon: num("OG_WOKE_TICK_COMMON", 0, { min: 0, max: 1_000_000, integer: true }), tickWord: num("OG_WOKE_TICK_WORD", 300, { min: 0, max: 1_000_000, integer: true }) };
  const rewards = { mode: oneOf("REWARDS", "off", ["off", "on"]), rpcUrl: url("REWARDS_RPC_URL", DEFAULT_RPC_URL, ["http:", "https:"]), names: oneOf("REWARD_NAMES", "on", ["on", "off"]) === "on", refused: null };
  const rewardHost = new URL(rewards.rpcUrl).hostname.toLowerCase(), hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };
  if (rewardHost.includes("helius")) rewards.refused = "its host is Helius";
  else if (rewardHost === hostOf(rpcUserUrl)) rewards.refused = "it is the endpoint of RPC_USER_URL";
  else if (rewardHost === hostOf(rpcUrl) && rewardHost !== hostOf(DEFAULT_RPC_URL)) rewards.refused = "it is the endpoint of RPC_URL";
  // WAVE_CARDS=off|shadow|on (lib/wave-cards.mjs, docs/THEME-CARDS-SPEC.md Stage 2; default off; reads the topic tags of
  // TOPIC_TAGS, so it needs NARRATIVES=on): after the grouping, the 5m build puts the cards and single coins whose coins
  // share a tag that runs hot now on one card ("v:<tag>"). shadow: counted (health coinRows.waveCards) and the hourly
  // topic_hours written, the page unchanged.
  // WAVE_STANDING / WAVE_ALLOW (comma-separated words, empty by default): tags added to the seed standing list (never a
  // wave), and seed words taken out of it (a seed word that became a real wave); compared by lib/topics.mjs topicKey.
  const words = (k) => get(k, "").split(",").map((s) => s.trim()).filter(Boolean);
  const waveCards = { mode: oneOf("WAVE_CARDS", "off", ["off", "shadow", "on"]), standing: words("WAVE_STANDING"), allow: words("WAVE_ALLOW") };
  // WAVE_HEADER=off|on (lib/wave-cards.mjs rule 7, docs/THEME-CARDS-SPEC.md Stage 3 Part A; default off; only with
  // WAVE_CARDS): a wave card's line is its counts and fresh launches, its post only one about the wave, else its
  // most-bought coin (`wave.lead`) and its first and newest launch; its other tags go to `wave.also`. off: the card as
  // before; health coinRows.waveCards.header counts what on gives either way.
  const waveHeader = { mode: oneOf("WAVE_HEADER", "off", ["off", "on"]) };
  // WAVE_WORDS=off|on (lib/wave-cards.mjs rule 8, docs/THEME-CARDS-SPEC.md Stage 4; default off; only with WAVE_CARDS):
  // a coin tagged "post quantum" also counts for "quantum" when 2+ page coins store "quantum" and it is not standing
  // (counting only: rows, DB and model keep stored tags). off: as before.
  const waveWords = { mode: oneOf("WAVE_WORDS", "off", ["off", "on"]) };
  // WAVE_THEMES=off|shadow|on (lib/themes.mjs, docs/THEME-CARDS-SPEC.md Stage 5; default off; only with WAVE_CARDS and
  // the tagger's local route, NARRATIVE_LOCAL): the local model is asked which page tags name the same subject (tags
  // only), the confirmed links are stored (table tag_links, 24 h) and joined into themes, reported in health
  // coinRows.waveCards.themes and theme-links.log. shadow: the page unchanged. on: accepted, behaves as shadow for now
  // (the wave pass does not count themes yet). WAVE_BASES (comma-separated symbols, empty by default): pricing tokens
  // added to the base list (SOL, USDC, USDT, WBTC, BTC, ETH, PUMP) that never make a "$SYMBOL" tag.
  const waveThemes = { mode: oneOf("WAVE_THEMES", "off", ["off", "shadow", "on"]), bases: words("WAVE_BASES") };
  // POSTER_STATS=on|off (lib/posters.mjs, docs/NARRATIVE-PROFILES-SPEC.md 1; default on): who posted the posts coins link,
  // counted from stored rows only (the coins that link each handle's posts, their deployers): a measured role per handle
  // and the curated labels of data/known-posters.json beside Discover's origin line. No network, no model, no spend.
  const posterStats = { on: oneOf("POSTER_STATS", "on", ["off", "on"]) === "on" };
  // PROFILES=on|off (lib/profiles.mjs, docs/NARRATIVE-PROFILES-SPEC.md 3; default on): records of what Discover showed per
  // narrative and per persisted story (coins, deployers, bursts, posters) and each coin's measured outcome 1 h / 6 h / 24 h
  // after launch (peak cap, buyers, still trading), from stored trades only. No network, no model, no spend.
  const profiles = { on: oneOf("PROFILES", "on", ["off", "on"]) === "on" };
  // Jupiter /build for coins priced in a listed asset with no pump SOL pool (lib/jupiter.mjs). JUP_API_KEY is optional
  // (a free key from developers.jup.ag lifts 0.5 to 1 request/s); it is never logged or sent to the browser.
  const jupApiKey = get("JUP_API_KEY", "");
  const jupiter = { enabled: bool("JUPITER", true), url: url("JUP_URL", "https://api.jup.ag/swap/v2", ["https:", "http:"]), apiKey: jupApiKey, rps: num("JUP_RPS", jupApiKey ? 1 : 0.5, { min: 0.05, max: 1_000 }) };
  // `ORIGINS` is the documented name; `ORIGIN` stays accepted from the first version.
  const origins = get("ORIGINS", get("ORIGIN", "")).split(",").map((s) => s.trim()).filter(Boolean);
  for (const o of origins) { try { if (new URL(o).origin !== o) throw new Error(); } catch { errors.push(`ORIGINS entry ${JSON.stringify(o)} is not an origin (scheme://host[:port], no path)`); } }
  const show = oneOf("SHOW", "ours", ["ours", "all"]);
  const pagesDomain = get("PAGES_DOMAIN", DEFAULT_PAGES_DOMAIN).toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(pagesDomain)) errors.push(`PAGES_DOMAIN=${JSON.stringify(pagesDomain)} must be a hostname`);
  const pagesProject = get("PAGES_PROJECT", DEFAULT_PAGES_PROJECT);
  const metaDir = dir("META_DIR", DEFAULT_META_DIR);
  // express "trust proxy": false (direct), true (any proxy), a hop count, or a list of addresses/subnets.
  const trustRaw = get("TRUST_PROXY", "loopback");
  const trustProxy = /^(true|false)$/i.test(trustRaw) ? trustRaw.toLowerCase() === "true" : /^\d+$/.test(trustRaw) ? Number(trustRaw) : trustRaw;
  const hstsRaw = oneOf("HSTS", "auto", ["auto", "0", "1"]);
  const hsts = hstsRaw === "auto" ? "auto" : hstsRaw === "1";
  const logSample = num("LOG_SAMPLE", 0.1, { min: 0, max: 1 });
  const rates = {};
  for (const [name, [limit, windowMs]] of Object.entries(DEFAULT_RATES)) rates[name] = { limit: num(`RATE_${name.toUpperCase()}`, limit, { min: 1, integer: true }), windowMs };
  const cspConnect = get("CSP_CONNECT", "").split(",").map((s) => s.trim()).filter(Boolean);
  const treasuryTtlMs = num("TREASURY_TTL_MS", 60_000, { min: 5_000, integer: true });
  const sseMaxClients = num("SSE_MAX_CLIENTS", 20_000, { min: 1, integer: true });
  const ssePerIp = num("SSE_PER_IP", 16, { min: 1, integer: true });
  const uploadQuota = { ipPerDay: num("UPLOAD_DAILY_IP", DEFAULT_QUOTA.ipPerDay, { min: 1, integer: true }), bytesPerDay: num("UPLOAD_DAILY_MB", DEFAULT_QUOTA.bytesPerDay / 1024 / 1024, { min: 1 }) * 1024 * 1024, deploysPerDay: num("UPLOAD_DAILY_DEPLOYS", DEFAULT_QUOTA.deploysPerDay, { min: 1, integer: true }) };
  const metaGcHours = num("META_GC_HOURS", 24, { min: 0 }); // 0 = never delete uploaded files
  const imgCacheBytes = num("IMG_CACHE_MB", 512, { min: 1 }) * 1024 * 1024;
  // Disk budget of the map logo thumbnails (64/128/256 px, ~9 KB each at 64: 44k logos took 378 MB on 2026-11-10), kept
  // for good and evicted only past this, least recently served first: 2 GB holds ~230k logos, a full index at 64 px.
  const imgThumbBytes = num("IMG_THUMB_MB", 2048, { min: 1 }) * 1024 * 1024;
  const distDir = get("DIST_DIR", join(here, "../web/dist"));
  // Partner API (DESIGN §12): absolute links and image URLs are built on PUBLIC_URL; tiers per minute.
  const publicUrl = url("PUBLIC_URL", "https://sporepad.com", ["http:", "https:"]).replace(/\/+$/, "");
  try { if (new URL(publicUrl).origin !== publicUrl) errors.push(`PUBLIC_URL=${JSON.stringify(publicUrl)} must be an origin (scheme://host[:port], no path)`); } catch { /* reported by url() */ }
  const v1Limits = {
    publicPerMin: num("V1_RATE_PUBLIC", 60, { min: 1, integer: true }),
    partnerPerMin: num("V1_RATE_PARTNER", 1200, { min: 1, integer: true }),
    publicStreams: num("V1_STREAMS_PUBLIC", 2, { min: 1, integer: true }),
    partnerStreams: num("V1_STREAMS_PARTNER", 20, { min: 1, integer: true }),
    maxStreams: num("V1_STREAMS_MAX", 2_000, { min: 1, integer: true }),
  };

  // Root agents (DESIGN §13). Phase 0 knows only "off" (default, nothing runs) and "dry" (proposals
  // and simulations, never a signature). The language model is optional: without LLM_URL, LLM_MODEL
  // and a readable LLM_KEY_FILE the agents use their deterministic fallback. The key itself is read
  // only by lib/agents/llm.mjs; here the file is checked for existence, and no message carries it.
  // "live" (DESIGN §13.1) adds real wallets: every root launch prepares an agent wallet in the vault
  // (AGENT_VAULT_KEY_FILE, a 32-byte key in a mode-600 file made by scripts/agent-vault.mjs init), so
  // the vault is required for root launches in every mode; launching, paying and claiming only run
  // under AGENTS=live. Live agents launch every tick while their wallet can pay (no momentum gate).
  const mode = oneOf("AGENTS", "off", ["off", "dry", "live"]);
  const vaultKeyFile = get("AGENT_VAULT_KEY_FILE", "") || null;
  if (vaultKeyFile) { try { accessSync(vaultKeyFile, FS.R_OK); } catch (e) { errors.push(`AGENT_VAULT_KEY_FILE=${JSON.stringify(vaultKeyFile)} is not a readable file (${e.code ?? "error"})`); } }
  if (mode === "live" && !vaultKeyFile) errors.push("AGENTS=live needs AGENT_VAULT_KEY_FILE");
  const agents = {
    mode,
    tickSec: num("AGENT_TICK_SEC", 300, { min: 10, max: 86_400, integer: true }),
    minScore: num("AGENT_MIN_SCORE", mode === "live" ? 0 : 40, { min: 0, max: 100 }),
    cooldownMin: num("AGENT_COOLDOWN_MIN", mode === "live" ? 0 : 60, { min: 0, max: 10_080 }),
    // Live cadence (owner 2026-10-19): a launch every N ticks (claims run every tick).
    launchEveryTicks: num("AGENT_LAUNCH_EVERY_TICKS", 3, { min: 1, max: 1_000, integer: true }),
    maxPerHour: num("AGENT_MAX_PER_HOUR", mode === "live" ? 1_000 : 12, { min: 0, max: 1_000, integer: true }),
    probe: pubkey("AGENT_PROBE", "dBs75Gf7RXQMAsMLuTLYdH2fHV1ac9zgCEh6zC7TxXs"),
    vaultKeyFile,
    // "keyed": the server calls the model provider with the owner's key (LLM_URL + LLM_KEY_FILE),
    // costs booked per agent; "solana-x402": each agent pays per request from its own USDC.
    aiRail: oneOf("AGENT_AI_RAIL", "keyed", ["keyed", "solana-x402"]),
    model: get("AGENT_MODEL", "anthropic/claude-sonnet-5.5"),
    startUsd: num("AGENT_START_USD", 5, { min: 0, max: 1_000 }),
    reserveSol: num("AGENT_RESERVE_SOL", 0.005, { min: 0, max: 1 }),
    aiFloorUsd: num("AGENT_AI_FLOOR_USD", 0.25, { min: 0, max: 100 }),
    aiTargetUsd: num("AGENT_AI_TARGET_USD", 1, { min: 0, max: 100 }),
    // Keyed rail: daily USD ceilings on the owner's provider spend, per agent and for all agents.
    dailyUsdPerAgent: num("AGENT_AI_DAILY_USD", 2, { min: 0, max: 1_000 }),
    dailyUsdTotal: num("AGENT_AI_DAILY_TOTAL_USD", 10, { min: 0, max: 10_000 }),
    // Automatic payout (DESIGN §13.1): every agent keeps AGENT_KEEP_SOL (+ reserve) for its next
    // launches and sends the rest, plus idle USDC, to the owner's wallet each pass. Unset = keep all.
    payoutAddress: get("AGENT_PAYOUT_ADDRESS", "") ? pubkey("AGENT_PAYOUT_ADDRESS", "") : null,
    keepSol: num("AGENT_KEEP_SOL", 0.1, { min: 0, max: 100 }),
  };
  if (agents.aiTargetUsd < agents.aiFloorUsd) errors.push("AGENT_AI_TARGET_USD must be at least AGENT_AI_FLOOR_USD");
  const llmUrl = get("LLM_URL", "") ? url("LLM_URL", "", ["http:", "https:"]) : null;
  const llmKeyFile = get("LLM_KEY_FILE", "") || null;
  if (llmKeyFile) { try { accessSync(llmKeyFile, FS.R_OK); } catch (e) { errors.push(`LLM_KEY_FILE=${JSON.stringify(llmKeyFile)} is not a readable file (${e.code ?? "error"})`); } }
  if (env.LLM_KEY !== undefined && env.LLM_KEY !== "") errors.push("LLM_KEY is not read from the environment: put the key in a file and set LLM_KEY_FILE to its path");
  // Image logos for agent coins (DESIGN §13.1): the same key, the provider's image endpoint (derived
  // from LLM_URL's host when IMAGE_URL is unset), a model and a size with a known price per image.
  const llm = {
    url: llmUrl, keyFile: llmKeyFile, model: get("LLM_MODEL", "") || null,
    imageUrl: get("IMAGE_URL", "") ? url("IMAGE_URL", "", ["https:"]) : null,
    imageModel: get("IMAGE_MODEL", "blackforestlabs/flux-3/klein/text-to-image"),
    imageSize: get("IMAGE_SIZE", "768x768"),
    imageUsd: num("IMAGE_USD", 0.008, { min: 0, max: 5 }),
  };

  if (errors.length) throw new Error(`invalid configuration:\n  - ${errors.join("\n  - ")}\nSee deploy/env.example for every variable.`);
  return { warnings, agents, llm, port, rpcUrl, wsUrl, dataDir, imgDir, platformWallet, splitBps, platformMinBps, launchFeeSol, refreshMs, fullRefreshMs, backfill, backfillLimit, concurrency, rpcRps, rpcApiRps, rpcProxyRps, rpcUser, wsHelius, launchLog, trendGate, missedCoins, names, burstLinks, storyEvents, eventHeaders, storyCues, storyHeads, sameName, lineFallback, lore, kindNews, newView, rewards, waveCards, waveHeader, waveWords, waveThemes, createdAtProbe, ageProbe, livePools, origins, show, pagesDomain, pagesProject, metaDir, trustProxy, hsts, logSample, rates, cspConnect, treasuryTtlMs, sseMaxClients, ssePerIp, uploadQuota, metaGcHours, imgCacheBytes, imgThumbBytes, distDir, publicUrl, v1Limits, jupiter, pnl, fill, history, narrative, postPush, postRetry, headerOne, readAll, xLine, headerNow, storyIndex, storyCards, storyLogo, outcomeLog, holders, narrTags, postLines, storyLinks, storyHeaders, posterStats, profiles };
}
