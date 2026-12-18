// HTTP API (DESIGN §7). Every response is JSON with every contract field present; errors are
// `{ error }` with a 4xx/5xx status. Reads come from the in-memory model, so a request never waits
// on the RPC except the explicitly live ones (eligibility, an unknown coin, the proxy, treasury, fees).
// Hardening (headers, CORS, rate limits, body caps, compression, caching) lives in http.mjs and is
// wired here per route: the upload may carry a 3 MB image, everything else is capped at 16 KB.
import express from "express";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { checkEligibility } from "./eligibility.mjs";
import { PublicKey, PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, VersionedTransaction } from "./sdk.mjs";
import { META_NAME_RE, META_TYPES, QuotaError } from "./metahost.mjs";
import { verifySpawnTx } from "./spawned.mjs";
import { shareOf, claimTotals } from "./treasury.mjs";
import { fromBase58 } from "./decode.mjs";
import { AddressLookupTableAccount } from "@solana/web3.js";
import { JUPITER_PROGRAM, SOL_MINT, JupiterError } from "./jupiter.mjs";
import { launchFeeOf, DEFAULT_LAUNCH_FEE_SOL, splitShares, rootShares, ROOT_SPLIT_BPS } from "./pricing.mjs";
import { AGENT_MODELS, DEFAULT_MODEL, modelInfo } from "./agents-live/models.mjs";
import { Wakeups } from "./wakeups.mjs";
import { CoinRows, parseTf } from "./coinrows.mjs";
import { parseStoryKey } from "./stories.mjs";
import { SERIES_KEYS_MAX } from "./attention.mjs";
import { securityHeaders, cors, rateLimit, requestLog, compression, sendCachedJson, sendSpaHtml, prepareJson, prepareJsonText, prepareJsonGen, preparedBytes, sendPrepared, RateLimiter, isEmbedPath, etagOf } from "./http.mjs";
import { runSliced } from "./sliced.mjs";
import { createV1, DEFAULT_PUBLIC_URL } from "./v1.mjs";
import { ApiKeys } from "./apikeys.mjs";
import { uploadFields, imageFromDataUrl, LIMITS } from "./validate.mjs";
import { DEFAULT_RATES } from "./config.mjs";
import { DOMINANCE_CACHE_MS, familySharesGen } from "./dominance.mjs";
import { FAMILY_PAGE, FAMILY_PAGE_MAX } from "./model.mjs";
import { AgentRegistry, agentsBody, agentBody, agentCoinBody, isPublicAgent, IMAGE_FILE_RE } from "./agents/registry.mjs";
import { AgentLedger } from "./agents-live/ledger.mjs";
import { createBriefStore } from "./agents/brief.mjs";
import { readBudget } from "./agents-live/budget.mjs";
import { ogTags, injectOg, cardMintFor } from "./og.mjs";
import { parsePost, postUrl } from "./narrative.mjs";
import { buildTimeline, timelineQuery } from "./timeline.mjs";
import { imageProxyUrl } from "./meta.mjs";
import { createPortfolio } from "./portfolio.mjs";
import { PnlTracker, ACTIVITY_MAX, sinceOf } from "./pnl-tracker.mjs";
import { buildCandles, buildCandlesKeyed, pageNext, HIST_BUCKETS } from "./candles.mjs";

export { RateLimiter };

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Share cards: a minute at the edge, five more served stale while the renderer is asked again. */
export const CARD_CACHE = "public, max-age=60, stale-while-revalidate=300";
/** A card drawn with the lettered placeholder (logo not on disk yet): the renderer retries it after 5 s, so nothing may keep it longer. */
export const CARD_CACHE_PLACEHOLDER = "public, max-age=5";
const CARD_RETRY_MS = 30_000;
export const AGENT_BALANCE_TTL_MS = 60_000;

/**
 * Agent wallet balances for the site (DESIGN §13.2): the live orchestrator's last budget read when it
 * has one for the root, else `readBudget` on the api RPC lane, cached `ttlMs` per address (a failed
 * read keeps the last value and is not retried before the ttl). `prime(entries)` starts the reads a
 * request needs and waits at most `waitMs`, so a slow RPC never stalls a page: the numbers fill in
 * on the next request. `get(root, address)` answers `{ sol, usdc, usd, updatedAt }` or null.
 */
export function createAgentBalances({ rpc, model, live = null, ttlMs = AGENT_BALANCE_TTL_MS, waitMs = 1_500, now = Date.now, read = readBudget, log = console }) {
  const cache = new Map(); // address → { at, value, promise }
  const value = (b) => ({ sol: b.sol ?? null, usdc: b.usdc ?? null, usd: b.usd ?? null, updatedAt: b.readAt ?? Math.floor(now() / 1000) });
  const liveBudget = (root) => { const b = live?.state?.get?.(root)?.budget; return b && b.readAt ? b : null; };
  function start(address) {
    if (typeof rpc?.call !== "function") return null;
    let e = cache.get(address);
    if (!e) { e = { at: -Infinity, value: null, promise: null }; cache.set(address, e); } // never read: always stale
    if (e.promise) return e.promise;
    if (now() - e.at < ttlMs) return null;
    e.promise = Promise.resolve()
      .then(() => read(rpc, address, { solUsd: model.solUsd }))
      .then((b) => { e.value = value(b); }, (err) => { log.warn?.(`agents: balance of ${address}: ${String(err?.message || err?.name || err).slice(0, 120)}`); })
      .finally(() => { e.at = now(); e.promise = null; });
    return e.promise;
  }
  return {
    async prime(entries) {
      const waits = [];
      for (const { root, address } of entries) { if (!address || liveBudget(root)) continue; const p = start(address); if (p) waits.push(p); }
      if (!waits.length) return;
      await Promise.race([Promise.allSettled(waits), new Promise((r) => { const t = setTimeout(r, waitMs); t.unref?.(); })]);
    },
    get(root, address) { const lb = liveBudget(root); if (lb) return value(lb); return cache.get(address)?.value ?? null; },
    snapshot() { return { cached: cache.size, pending: [...cache.values()].filter((e) => e.promise).length }; },
  };
}
const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/; // a base58 ed25519 signature is 87–88 chars; be lenient, the chain decides
const SPAWNED_CACHE_MS = 10 * 60_000;  // a verified (or refused) signature is not fetched again within this
const SPAWNED_NOTFOUND_MS = 2_000;     // a signature the RPC has not seen yet is retried after this
export const RPC_MAX_BATCH = 5;
export const RPC_MAX_KEYS = 32;
const nowS = () => Math.floor(Date.now() / 1000);
export const BODY_LIMIT = "16kb";
export const UPLOAD_BODY_LIMIT = "3mb";

export const RPC_ALLOW = new Set(["getLatestBlockhash", "sendTransaction", "simulateTransaction", "getSignatureStatuses", "getBalance", "getAccountInfo", "getMultipleAccounts",
  "getTokenAccountBalance", "getTokenAccountsByOwner", "getTokenSupply", "getMinimumBalanceForRentExemption", "getTransaction", "getSlot", "getBlockHeight", "getBlockTime",
  "getEpochInfo", "isBlockhashValid", "getRecentPrioritizationFees", "getFeeForMessage", "getHealth", "getVersion", "getAddressLookupTable"]);

export function isMint(s) { if (typeof s !== "string" || !MINT_RE.test(s)) return false; try { new PublicKey(s); return true; } catch { return false; } }
/** If-None-Match against one ETag: a list of validators or `*`, as crawlers and the edge send it. */
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const FORWARD_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip"];
/** A request made straight from this machine: a loopback socket and no proxy's forwarding header (a local tunnel or reverse proxy that serves the public adds one). */
export function directLoopback(req) {
  if (!LOOPBACK.has(req.socket?.remoteAddress ?? "")) return false;
  return !FORWARD_HEADERS.some((h) => req.headers?.[h] != null);
}
export function etagMatches(header, etag) {
  if (typeof header !== "string" || !etag) return false;
  if (header.trim() === "*") return true;
  return header.split(",").some((v) => v.trim() === etag || v.trim() === `W/${etag}` || `W/${v.trim()}` === etag);
}
export function isSig(s) { return typeof s === "string" && SIG_RE.test(s); }

const PUMP_PROGRAMS = new Set([PUMP_PROGRAM_ID.toBase58(), PUMP_AMM_PROGRAM_ID.toBase58(), PUMP_FEE_PROGRAM_ID.toBase58()]);
/// The top-level programs a relayed Jupiter swap may call: Jupiter itself, the compute budget, token-account setup and
/// cleanup. Anything else at the top level is not a swap the quick trade built (web/src/lib/jup.ts).
const JUP_TOP_PROGRAMS = new Set([JUPITER_PROGRAM, "ComputeBudget111111111111111111111111111111", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "11111111111111111111111111111111"]);
const ALT_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
/// A transaction is at most 1,232 bytes: 1,644 characters in base64, 1,683 in base58. Longer strings are refused before
/// any decoding (the base58 decoder's cost grows with the square of the length), and so are bytes past 1,232.
export const TX_MAX_BYTES = 1_232;
const TX_MAX_CHARS = { base64: 1_644, base58: 1_683 };
/// The message of a serialized transaction, or null. One /api/rpc request asks the same strings several times (the
/// parameter rule, the relay kind, the Jupiter checks): the last few answers are kept, so each is decoded once.
const decoded = new Map();
export function txMessage(encoded, encoding = "base64") {
  const enc = encoding === "base58" ? "base58" : "base64";
  if (typeof encoded !== "string" || encoded.length > TX_MAX_CHARS[enc]) return null;
  const memo = `${enc}:${encoded}`;
  if (decoded.has(memo)) return decoded.get(memo);
  let msg = null;
  try {
    const bytes = enc === "base58" ? fromBase58(encoded) : Buffer.from(encoded, "base64");
    if (bytes.length <= TX_MAX_BYTES) msg = VersionedTransaction.deserialize(bytes).message;
  } catch { msg = null; }
  decoded.set(memo, msg);
  while (decoded.size > 32) decoded.delete(decoded.keys().next().value);
  return msg;
}
/// What a serialized transaction is for the relay: "pump" (a pump program at the top level), "jupiter" (a Jupiter swap
/// with nothing but JUP_TOP_PROGRAMS at the top level: relayed once jupiterTouchesPump finds a pump program in its
/// accounts), "transfer" (one or two plain SOL transfers, compute budget aside: the trading wallet's deposits and
/// withdrawals, web/src/lib/trading-wallet.ts), or null.
export function relayKind(encoded, encoding = "base64") {
  try {
    const msg = txMessage(encoded, encoding);
    if (!msg) return null;
    const keys = msg.staticAccountKeys.map((k) => k.toBase58());
    const top = msg.compiledInstructions.map((ix) => keys[ix.programIdIndex]);
    if (top.some((p) => PUMP_PROGRAMS.has(p))) return "pump";
    if (top.includes(JUPITER_PROGRAM) && top.every((p) => JUP_TOP_PROGRAMS.has(p))) return "jupiter";
    const transfers = msg.compiledInstructions.filter((ix) => keys[ix.programIdIndex] === SYSTEM_PROGRAM);
    if (transfers.length >= 1 && transfers.length <= 2 && top.every((p) => p === SYSTEM_PROGRAM || p === COMPUTE_BUDGET_PROGRAM)
      && transfers.every((ix) => ix.data.length === 12 && Buffer.from(ix.data).readUInt32LE(0) === 2)) return "transfer";
    return null;
  } catch { return null; }
}
/// The most address lookup tables a relayed Jupiter swap may use. /build answers carried 1-3 on Nov 13 2026, and 2-5 on
/// Nov 17: a 5-leg route (one in 8 for a coin priced in NVDAx) takes a table per leg, and the old cap of 4 refused it, so
/// the instant buy fell back to the ticket. Each table costs a transaction at least 34 of its 1,232 bytes, so a swap the
/// browser can build stays far below this. The tables /build named are known already (lib/jupiter.mjs answers seed them);
/// unknown ones are read in one call, so the cap still bounds what one request costs the shared proxy lane.
export const JUP_MAX_LOOKUPS = 8;
/**
 * What the relay must read to check a Jupiter swap: `staticPump` when a pump program is among its static keys (nothing to
 * read), else `tables`, the lookup tables it takes accounts from. Null when it names more than JUP_MAX_LOOKUPS tables or
 * does not parse: refused unread.
 */
export function jupiterLookups(encoded, encoding = "base64") {
  try {
    const msg = txMessage(encoded, encoding);
    if (!msg) return null;
    const all = msg.addressTableLookups ?? [];
    if (all.length > JUP_MAX_LOOKUPS) return null;
    if (msg.staticAccountKeys.some((k) => PUMP_PROGRAMS.has(k.toBase58()))) return { staticPump: true, tables: [] };
    return { staticPump: false, tables: all.filter((l) => l.writableIndexes.length + l.readonlyIndexes.length > 0).map((l) => l.accountKey.toBase58()) };
  } catch { return null; }
}
/**
 * Does a Jupiter swap pass through a pump program (a coin's curve or pool)? Its static keys, then the accounts its
 * lookup tables give it: `tablesOf(keys)` answers each table's addresses (null: not a table), for the whole list at once.
 * So the relay carries the quick trade's swaps of pump.fun coins and no other Jupiter swap.
 */
export async function jupiterTouchesPump(encoded, encoding, tablesOf) {
  try {
    const info = jupiterLookups(encoded, encoding);
    if (!info) return false;
    if (info.staticPump) return true;
    if (!info.tables.length) return false;
    const msg = txMessage(encoded, encoding);
    const used = (msg.addressTableLookups ?? []).filter((l) => l.writableIndexes.length + l.readonlyIndexes.length > 0);
    const tables = await tablesOf(used.map((l) => l.accountKey.toBase58()));
    return used.some((l, n) => !!tables[n] && [...l.writableIndexes, ...l.readonlyIndexes].some((i) => PUMP_PROGRAMS.has(tables[n][i])));
  } catch { return false; }
}
/**
 * Does a serialized transaction invoke a pump program? The proxy relays sendTransaction and
 * simulateTransaction only for those, so it cannot be used as a free relay for arbitrary
 * transactions through the server's (keyed) RPC. Program ids are always static keys, lookup
 * tables or not, so the check needs no table lookups.
 */
export function txTouchesPump(encoded, encoding = "base64") {
  try {
    const msg = txMessage(encoded, encoding);
    if (!msg) return false;
    const keys = msg.staticAccountKeys.map((k) => k.toBase58());
    return msg.compiledInstructions.some((ix) => PUMP_PROGRAMS.has(keys[ix.programIdIndex]));
  } catch { return false; }
}
/** Per-method parameter rules for the proxy; returns an error message or null. */
export function rpcParamsError(method, params) {
  const p = Array.isArray(params) ? params : [];
  switch (method) {
    case "getMultipleAccounts":
      if (!Array.isArray(p[0]) || p[0].length > RPC_MAX_KEYS || !p[0].every((k) => typeof k === "string")) return `getMultipleAccounts takes at most ${RPC_MAX_KEYS} keys`;
      return null;
    case "getTokenAccountsByOwner":
      if (p[2]?.encoding === "jsonParsed") return "getTokenAccountsByOwner: jsonParsed is not relayed";
      return null;
    case "sendTransaction":
    case "simulateTransaction":
      if (typeof p[0] !== "string" || p[0].length > TX_MAX_CHARS[p[1]?.encoding === "base58" ? "base58" : "base64"]) return `${method}: transaction missing or too large`;
      if (!relayKind(p[0], p[1]?.encoding === "base58" ? "base58" : "base64")) return `${method}: only pump.fun transactions are relayed`;
      return null;
    default:
      return null;
  }
}

const clampInt = (v, def, min, max) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const byLocked = (a, b) => (b.lockedUsd ?? -1) - (a.lockedUsd ?? -1) || (b.mcapUsd ?? -1) - (a.mcapUsd ?? -1);
const off = (v) => v === "0" || v === "false"; // an opt-out query flag (`?children=0`)
/** A JSON object's text with `"indexed": n` appended as its last key: the same bytes JSON.stringify({ ...body, indexed }) gives. */
export const withIndexed = (text, indexed) => `${text.slice(0, -1)},"indexed":${JSON.stringify(indexed ?? null)}}`;
/**
 * A prepareJson result for a JSON object, with `"indexed": n` appended as its last key, without encoding the
 * 13 MB map text again: the bytes are spliced (one copy, ≈ 1 ms), the ETag is prepareJsonText's sha1 over
 * the new bytes (≈ 4 ms; hashing the text again cost 16 ms and re-encoding it 20 ms), gzip and brotli are
 * made lazily with prepareJsonText's settings. Same fields and bytes as prepareJsonText(withIndexed(text, n)).
 */
export function preparedWithIndexed(prepared, indexed) {
  const end = prepared.bytes.length - 1;
  if (end < 1 || prepared.bytes[end] !== 0x7d) return prepareJsonText(withIndexed(prepared.text, indexed)); // not an object: never for the map bodies
  const tail = `,"indexed":${JSON.stringify(indexed ?? null)}}`;
  const bytes = Buffer.concat([prepared.bytes.subarray(0, end), Buffer.from(tail, "utf8")]);
  return preparedBytes(bytes, etagOf(bytes), { text: prepared.text.slice(0, -1) + tail });
}
/**
 * The /api bytes of a map entry (the full forest or a since= delta): its body with `,"indexed":n` appended (what
 * preparedWithIndexed(prepareJson(body), n) gives), encoded once per entry in slices (prepareJsonGen under
 * runSliced) so the event loop keeps serving while 35 MB of JSON is written; concurrent requests share the job.
 * Sets `entry.encodeMs` (time spent encoding) for the x-map-encode-ms header.
 */
export function mapApiPrepared(entry) {
  if (entry.apiPrepared) return Promise.resolve(entry.apiPrepared);
  entry.apiPreparing ??= runSliced(prepareJsonGen(entry.body, { key: Array.isArray(entry.body?.roots) ? "roots" : "nodes", tail: `,"indexed":${JSON.stringify(entry.indexed ?? null)}}` }))
    .then((run) => { entry.apiPrepared = run.value; entry.encodeMs = Math.round(run.cpuMs); return run.value; })
    .finally(() => { entry.apiPreparing = null; });
  return entry.apiPreparing;
}

// Candles (lib/candles.mjs): re-exported here, where the route and the tests have always found them.
export { buildCandles } from "./candles.mjs";

/**
 * Health: what a load balancer and an operator need in one read. `ok` turns false when the live
 * socket has been down for a while or the refresh loop stalled; `?strict=1` makes that a 503 so a
 * probe can act on it, while the default stays 200 so a glance always gets the numbers.
 */
export function healthOf({ model, indexer, hub, images, meta, metahost, treasury, rpc, startedAt, v1 = null, agents = null }) {
  const snap = indexer?.snapshot?.() ?? {};
  const now = nowS(), uptimeS = now - startedAt;
  const ws = snap.live ?? null;
  const lagS = snap.lastRefreshAt ? now - snap.lastRefreshAt : null;
  const wsDown = ws ? !ws.connected && (ws.lastMessageAgoMs == null ? uptimeS > 120 : ws.lastMessageAgoMs > 120_000) : false;
  const stalled = lagS != null ? lagS > 300 : uptimeS > 300;
  const ok = !wsDown && !stalled;
  const mem = process.memoryUsage();
  return {
    ok, status: ok ? "ok" : "degraded", now, uptimeS, mode: model.mode, coins: model.coins.size, ourCoins: typeof model.ourCount === "function" ? model.ourCount() : model.scope().ours.size,
    indexer: { phase: snap.phase ?? null, lagS, lastRefreshAt: snap.lastRefreshAt ?? null, lastVaultsAt: snap.lastVaultsAt ?? null, pricingPoolsAt: snap.pricingPoolsAt ?? null, lastError: snap.lastError ?? null, backfill: { ...model.backfill }, created: snap.created ?? null, map: snap.map ?? null },
    map: { ...(model.mapStats ?? {}), total: model.mapCache?.total ?? null, cachedVersion: model.mapCache?.version ?? null, dirty: model.dirty?.size ?? 0, family: model.familyStats ? { ...model.familyStats, ...model.familyHeld() } : null },
    ws: ws ? { connected: ws.connected, lastMessageAgoMs: ws.lastMessageAgoMs, connects: ws.connects, errors: ws.errors, backoffMs: ws.backoffMs ?? null, reconnecting: !!ws.reconnecting, bytes: ws.bytes ?? null, ...(ws.metered != null ? { metered: ws.metered, meteredMb: Math.round(ws.meteredBytes / 1e6), budgetMb: Math.round(ws.budgetBytes / 1e6), overBudget: ws.overBudget } : {}) } : null,
    // The pump-amm stream (graduated coins' pool trades): its socket, and Buy/SellEvents seen, of tracked pools, stored.
    launchLog: snap.launchLog ?? null,
    trendGate: snap.trendGate ?? null,
    // TREND_REJUDGE (lib/trend-rejudge.mjs): provisional and dropped launches judged again on the gate's bar (would / let, ages, examples, map, slices); null when off.
    trendRejudge: snap.trendRejudge ?? null,
    // MISSED_COINS (lib/missed-coins.mjs): queued, watched, added / known / skipped / failed / dropped, the caps, the gaps, examples; null when off.
    missedCoins: snap.missedCoins ?? null,
    // READ_ALL (lib/read-all.mjs): every launch's metadata read at sight: counts, errors by kind, lag, per-host answers, pauses; null when off.
    readAll: model.readAll?.snapshot?.() ?? null,
    // HEADER_NOW (lib/header-now.mjs): launches' headers worked out as their reads land: size, rungs, timings, agree / differ with the lists; null when off.
    headerNow: model.headerNow?.snapshot?.() ?? null,
    // STORY_INDEX (lib/story-index.mjs): stories grown from hard links (shadow): joins by rule, bridges, folds, candidates by signs, outcomes, slices, rows; null when off.
    storyIndex: model.storyIndex?.snapshot?.() ?? null,
    storyCards: model.storyCards?.snapshot?.() ?? { mode: "off" },
    // OUTCOME_LOG (lib/outcome-log.mjs): shown coins' outcomes (shadow): open / closed rows, by surface, checkpoints filled / late, dead, migrated, peak p50 / p90, rows, size, slices, drops; null when off.
    outcomeLog: model.outcomeLog?.snapshot?.() ?? null,
    // AGE_PROBE (lib/age-probe.mjs): undated tracked coins queued for a deep creation look-up, outcomes, pages, the shared page budget; null when off.
    ageProbe: snap.ageProbe ?? null,
    // Coins the gate promoted (Discover-only, lib/model.mjs mapHidden): all time, off the map now, parents since (on the map).
    discoverOnly: model.discoverOnlyStats?.() ?? null,
    wordBursts: model.wordBursts?.snapshot?.() ?? null,
    // The launch ring (lib/launch-ring.mjs, always on; the name waves it was part of were retired Dec 18): ring, name counts, writes.
    launchRing: model.waves?.snapshot?.() ?? null,
    // Story events (lib/story-events.mjs, STORY_EVENTS=shadow): window, bursts, event words, sourced lines, writes; mode off when off.
    storyEvents: model.storyEvents?.snapshot?.() ?? { mode: "off" },
    // Poster roles (lib/posters.mjs, POSTER_STATS): queue, recorded coins, handles, catch-up, curated list; null when off.
    posters: model.posters?.snapshot?.() ?? null,
    // Narrative records (lib/profiles.mjs, PROFILES): queue, outcome checks, summaries, tick times, row counts; null when off.
    profiles: model.profiles?.snapshot?.() ?? null,
    wsPools: snap.livePools ? { connected: snap.livePools.connected, subscribed: snap.livePools.subscribed, lastNotificationAgoMs: snap.livePools.lastNotificationAgoMs, lastError: snap.livePools.lastError ?? null, lastMessageAgoMs: snap.livePools.lastMessageAgoMs, connects: snap.livePools.connects, errors: snap.livePools.errors, bytes: snap.livePools.bytes, notifications: snap.livePools.notifications, skipped: snap.livePools.skipped, events: snap.livePools.events, tracked: snap.livePools.tracked, trades: snap.livePools.trades } : null,
    activity: model.activity ? { ...model.activity.size(), seededMs: model.activity.seededMs ?? null } : null,
    rpc: rpc?.snapshot?.() ?? snap.rpc ?? null, rpcLanes: rpc?.laneSnapshot?.() ?? null, rpcUser: rpc?.userSnapshot?.() ?? null, meta: meta?.snapshot?.() ?? meta?.stats ?? snap.meta ?? null, images: images?.snapshot?.() ?? images?.stats ?? null,
    metahost: metahost ? { ...metahost.stats, quota: metahost.quota?.snapshot?.() ?? null } : null, treasury: treasury?.stats ?? null,
    sse: hub?.clients?.size ?? 0, sseStats: hub?.stats ?? null, v1: v1?.snapshot?.() ?? null, agents: agents ? { ...(agents.runner?.snapshot?.() ?? { mode: agents.mode }), live: agents.live?.snapshot?.() ?? null, vault: !!agents.vault, ledger: agents.ledger?.snapshot?.() ?? null } : null, solUsd: model.solUsd, memoryMb: { rss: Math.round(mem.rss / 1e6), heap: Math.round(mem.heapUsed / 1e6) },
  };
}

export function createApp({ model, indexer, rpc, hub, images, meta, metahost = null, treasury = null, metaDir = null, platformWallet, splitBps, launchFeeSol = DEFAULT_LAUNCH_FEE_SOL, distDir, origins = [], log = console,
  rates = null, jupiter = null, trustProxy = "loopback", hsts = "auto", logSample = 0.1, pagesDomain = null, cspConnect = [], apiKeys = null, publicUrl = DEFAULT_PUBLIC_URL, v1Limits = {}, agents = null, card = null, pnl = null, tradeFill = null, chartHistory = null, narrative = null, holders = null, narrTags = null, postLines = null, storyLinks = null, burstLinks = null, newCoins = null, rewards = null, holderBook = null, now = Date.now }) {
  const app = express();
  const startedAt = nowS();
  const launchFee = launchFeeOf(launchFeeSol, platformWallet);
  // Request-driven chain reads run on the RPC's "api" lane so they can never starve the indexer.
  const apiRpc = typeof rpc?.lane === "function" ? rpc.lane("api") : rpc;
  // The address lookup tables of the Jupiter swaps the proxy is asked to relay (jupiterTouchesPump): those this server's
  // own /api/jup/build answers named (Jupiter's copy: enough to tell a pump swap from another), else read from the chain
  // on the proxy lane, every unknown table of a request in one call. Only real tables are kept (10 min, at most 256), so
  // made-up keys cost one read and never push Jupiter's out.
  const proxyRpc = typeof rpc?.lane === "function" ? rpc.lane("proxy") : rpc;
  const tables = new Map();
  const TABLE_TTL_MS = 10 * 60_000, TABLES_MAX = 256;
  const rememberTable = (key, addrs) => {
    tables.delete(key); tables.set(key, { at: now(), addrs });
    while (tables.size > TABLES_MAX) tables.delete(tables.keys().next().value);
  };
  const knownTable = (key) => { const h = tables.get(key); return h && now() - h.at < TABLE_TTL_MS ? h.addrs : undefined; };
  const lookupTables = async (keys) => {
    const read = new Map();
    const miss = [...new Set(keys.filter((k) => knownTable(k) === undefined))];
    if (miss.length) {
      const accs = await proxyRpc.getMultipleAccounts(miss);
      accs.forEach((a, i) => {
        let addrs = null;
        if (a && a.owner === ALT_PROGRAM) { try { addrs = AddressLookupTableAccount.deserialize(a.data).addresses.map((k) => k.toBase58()); } catch { addrs = null; } }
        read.set(miss[i], addrs);
        if (addrs) rememberTable(miss[i], addrs);
      });
    }
    return keys.map((k) => knownTable(k) ?? read.get(k) ?? null);
  };
  const limitOf = (name) => ({ limit: rates?.[name]?.limit ?? DEFAULT_RATES[name][0], windowMs: rates?.[name]?.windowMs ?? DEFAULT_RATES[name][1], name, now });
  const limits = { api: rateLimit(limitOf("api")), img: rateLimit(limitOf("img")), rpc: rateLimit(limitOf("rpc")), upload: rateLimit(limitOf("upload")), spawned: rateLimit(limitOf("spawned")), sse: rateLimit(limitOf("sse")), jup: rateLimit(limitOf("jup")), portfolio: rateLimit(limitOf("portfolio")), pnl: rateLimit(limitOf("pnl")) };
  // New wallets one IP may make tracked per window (each costs a history scan and a place in the set); only /api/pnl of a wallet not tracked yet counts.
  const pnlNew = new RateLimiter({ limit: limitOf("pnlnew").limit, windowMs: limitOf("pnlnew").windowMs, now });
  // Share cards (lib/card.mjs: `cardData`, `renderCard`) load on first use: the renderer carries fonts
  // and a wasm rasterizer no other route needs, and a test injects its own `card`. A failed load is
  // retried after CARD_RETRY_MS; meanwhile the card route answers 503 and pages keep the static tags.
  let cardMod = card, cardFailAt = -Infinity;
  const cardLib = async () => {
    if (cardMod) return cardMod;
    if (now() - cardFailAt < CARD_RETRY_MS) return null;
    try { cardMod = await import("./card.mjs"); } catch (e) { cardFailAt = now(); log.warn?.(`card: renderer unavailable: ${String(e?.message ?? e).slice(0, 200)}`); return null; }
    return cardMod;
  };
  // Wallet P&L (lib/pnl-tracker.mjs): the server's tracker, else the model's, else one that only keeps trades from now on.
  const pnlOf = pnl ?? model.walletTrades ?? new PnlTracker({ model, now, log });
  // The trade gap fill (lib/trade-fill.mjs), when the server runs one: a chart request queues the coin's missed trades.
  const fillOf = tradeFill ?? model.tradeFill ?? null;
  // The chart history (lib/chart-history.mjs), when the server runs one: the coin page's chart (`history=1`) also shows
  // the time before the coin's first stored trade. New history jobs one IP may start per window (each can cost
  // GeckoTerminal requests and chain reads); serving what is stored is not limited, and a refusal is never a 429.
  const histOf = chartHistory ?? null;
  const histNew = new RateLimiter({ limit: limitOf("histnew").limit, windowMs: limitOf("histnew").windowMs, now });
  // Linked posts (lib/narrative.mjs), when the server runs them: the X posts a family's coins link. Post-text fetches one
  // IP may start per window (each is a request to X); serving what is stored is not limited, and a refusal is never a
  // 429: the post is listed without its text (state "idle").
  const narrOf = narrative ?? null;
  const narrNew = new RateLimiter({ limit: limitOf("narrnew").limit, windowMs: limitOf("narrnew").windowMs, now });
  // Wake-ups (lib/wakeups.mjs): families whose existing coins many more wallets are buying than usual. The model feeds
  // them; here they get the hub (the `wake` event) and the linked posts (post texts, copies) when nothing else gave
  // them. They read the model and stored rows only (no chain, no third party): no switch, no per-IP allowance.
  const wake = model.wakeups ?? new Wakeups({ model, now, log });
  wake.attach({ hub: wake.hub ?? hub ?? null, narrative: wake.narrative ?? narrOf });
  // Coin rows (lib/coinrows.mjs): the rows every Discover list shows, over a chosen timeframe, and GET /api/trending.
  // Their holder facts come from lib/holders.mjs when the server runs it (chain reads on their own capped lane);
  // without it a row's `safety.state` is "unknown".
  const rows = model.coinRows ?? (model.coinRows = new CoinRows({ model, now, log }));
  if (holders) rows.attach({ holders });
  // Narrative tags (lib/narrtags.mjs), when the server runs them: the stories body then has narrative cards, and the
  // rows offer their coins to the tagger. Without them `tagging.on` is false and the body is as before.
  if (narrTags) rows.attach({ narr: narrTags });
  // Post lines (lib/post-lines.mjs), when the server runs them: a listed card that shows a post then carries `line`.
  if (postLines) rows.attach({ lines: postLines });
  // Story links (STORY_LINKS=shadow|on, docs/STORY-LINKS-SPEC.md): `{ mode, ids, headers }` from index.mjs. Off: nothing attached.
  if (storyLinks && storyLinks.mode !== "off") rows.attach({ links: storyLinks });
  // Burst links (BURST_LINKS=shadow|on, lib/burst-links.mjs): `{ mode, book, vocab }` from index.mjs. Off: nothing attached.
  if (burstLinks && burstLinks.mode !== "off") rows.attach({ bursts: burstLinks });
  const spawnedCache = new Map(); // sig → { at, result }
  // Root agents (DESIGN §13): read-only views of what the runner stored; the runner itself lives in index.mjs.
  const ag = { registry: agents?.registry ?? new AgentRegistry(model.db), mode: agents?.mode ?? "off", cooldownMin: agents?.cooldownMin ?? 60, dataDir: agents?.dataDir ?? null, runner: agents?.runner ?? null, vault: agents?.vault ?? null, live: agents?.live ?? null };
  // The site's view of the agents (DESIGN §13.2): the ledger tailed per request, wallet balances
  // from the live pass or the RPC (60 s cache), only public agents (Spore roots, or running ones).
  ag.ledger = agents?.ledger ?? (ag.dataDir ? new AgentLedger(join(ag.dataDir, "agents", "ledger.jsonl"), { log, now }) : null);
  ag.balances = agents?.balances ?? createAgentBalances({ rpc: apiRpc, model, live: ag.live, now, log });
  // Owner briefs (DESIGN §13.3): only their presence and mode reach the views.
  ag.briefs = agents?.briefs ?? (ag.dataDir ? createBriefStore(ag.dataDir, { log }) : null);
  /** View options once the ledger caught up and the balances of `roots` (default: every public agent) were read. */
  ag.viewOpts = async ({ base = "", abs } = {}, roots = null) => {
    ag.ledger?.refresh();
    const rows = (roots ?? ag.registry.list().map((r) => r.root_mint)).map((m) => ag.registry.get(m)).filter((r) => r && isPublicAgent(r, model));
    await ag.balances.prime(rows.map((r) => ({ root: r.root_mint, address: ag.registry.walletAddress(r.root_mint, ag.vault) })));
    return { model, registry: ag.registry, mode: ag.mode, cooldownMin: ag.cooldownMin, now: Math.floor(now() / 1000), base, abs, ledger: ag.ledger, vault: ag.vault, wallets: (root, address) => ag.balances.get(root, address), liveState: ag.live?.state ?? null, briefs: ag.briefs };
  };
  app.disable("x-powered-by");
  app.set("etag", false);
  app.set("trust proxy", trustProxy);
  app.use(securityHeaders({ hsts }));
  app.use(requestLog({ log, sample: logSample }));
  app.use(compression());
  app.use(cors(origins));
  // Body caps per route: the upload carries a data-URL image, nothing else needs more than a few KB.
  const smallJson = express.json({ limit: BODY_LIMIT }), uploadJson = express.json({ limit: UPLOAD_BODY_LIMIT });
  app.use((req, res, next) => (req.path === "/api/upload" ? next() : smallJson(req, res, next)));
  // Default no-store for the API; the cached readers below override it per response.
  app.use("/api", (req, res, next) => {
    res.setHeader("cache-control", "no-store");
    if (req.method === "GET" && req.path !== "/img" && req.path !== "/logo-sheet" && req.path !== "/events" && !req.path.startsWith("/agents/img/") && !req.path.startsWith("/card/")) return limits.api(req, res, next);
    next();
  });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const view = (c) => model.view(c);
  const spawns = () => model.visibleSpawns();
  // Partner API (DESIGN §12): read-only, CORS *, keyed tiers, its own rate limits and stream.
  const v1 = createV1({ model, indexer, apiRpc, hub, meta, apiKeys: apiKeys ?? new ApiKeys(model.db, { log }), isMint, publicUrl, limits: v1Limits, log, now, agents: ag });
  app.locals.v1 = v1;

  // Sliced (model.statsAsync): the synchronous pass held the loop ~0.5 s on the local index (Nov 13 2026).
  // While a pass runs, the last counts (under 15 s old, model STATS_STALE_MS) are served at once.
  app.get("/api/stats", wrap(async (req, res) => sendCachedJson(req, res, await model.statsAsync({ stale: true }), { maxAge: 3 })));
  app.get("/api/health", (req, res) => {
    const h = { ...healthOf({ model, indexer, hub, images, meta, metahost, treasury, rpc, startedAt, v1, agents: ag }), jupiter: jupiter ? jupiter.snapshot() : null, pnl: pnlOf.snapshot(), fill: fillOf?.snapshot() ?? null, history: histOf?.snapshot() ?? null, narrative: narrOf?.snapshot() ?? null, wakeups: wake.snapshot(), coinRows: rows.snapshot(), attention: model.attention?.snapshot?.() ?? null, checkpoint: model.db?.checkpointer?.snapshot?.() ?? null, storyGroups: model.storyGroups ? { ...model.storyGroups.stats } : null, narrTags: narrTags?.snapshot?.() ?? { on: false }, postLines: postLines?.snapshot?.() ?? { on: false }, storyLinks: rows.linksSnapshot?.() ?? { mode: "off" }, burstLinks: rows.burstsSnapshot?.() ?? { mode: "off" }, lore: rows.loreSnapshot?.() ?? { mode: "off" },
      ...(newCoins ? { newView: newCoins.snapshot() } : null), ...(rewards ? { rewards: rewards.snapshot() } : null), ...(holderBook ? { holderBook: holderBook.snapshot() } : null) };
    res.status(!h.ok && req.query.strict != null ? 503 : 200).json(h);
  });

  app.get("/api/feed", (req, res) => {
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const before = req.query.before != null ? Number(req.query.before) : null;
    let coins = spawns();
    if (Number.isFinite(before)) coins = coins.filter((c) => c.createdAt != null && c.createdAt < before);
    coins.sort((a, b) => (b.createdAt ?? -1) - (a.createdAt ?? -1) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    sendCachedJson(req, res, { coins: coins.slice(0, limit).map(view) }, { maxAge: 5 });
  });

  app.get("/api/roots", (req, res) => {
    const sort = ["locked", "children", "new", "volume"].includes(req.query.sort) ? req.query.sort : "locked";
    const limit = clampInt(req.query.limit, 50, 1, 200), offset = clampInt(req.query.offset, 0, 0, 100_000);
    const roots = model.visibleRoots().map(view);
    const lastSpawn = (r) => Math.max(0, ...model.visibleChildren(r.mint).map((c) => c.createdAt ?? 0));
    const cmp = { locked: byLocked, children: (a, b) => b.descendants - a.descendants || byLocked(a, b), new: (a, b) => lastSpawn(b) - lastSpawn(a) || byLocked(a, b), volume: (a, b) => b.volume24hUsd - a.volume24hUsd || byLocked(a, b) }[sort];
    roots.sort(cmp);
    sendCachedJson(req, res, { roots: roots.slice(offset, offset + limit), total: roots.length }, { maxAge: 5 });
  });

  app.get("/api/coin/:mint", wrap(async (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    let c = model.get(mint);
    if (!c) { try { c = await indexer.fetchCoin(mint, { rpc: apiRpc }); } catch (e) { log.warn(`coin ${mint}: live lookup failed: ${e.message}`); } }
    if (!c) return res.status(404).json({ error: "unknown mint" });
    model.touch(mint);
    const uri = model.mint(mint)?.uri; if (uri) meta?.request(uri, { front: true });
    // Children: every pump.fun pair under the coin by default (the coin page and partners see the whole
    // tree, like the map); `scope=ours` keeps the listing-mode view (only our children, `otherChildren`
    // says how many pump.fun leaves out). `children=0` / `trades=0` keep the shape but leave those
    // lists empty: the map's side panel needs only the coin, and a big root's children cost a view() each.
    // Counts and locked value follow the same scope: every pump.fun child (scopedAll, as the map) by
    // default, so scopedAll.children == childrenOf().length and otherChildren is 0 (coin-scope.test.mjs).
    const oursOnly = req.query.scope === "ours";
    const vw = (x) => model.view(x, { all: !oursOnly });
    const coin = vw(c);
    const kids = oursOnly ? model.visibleChildren(mint) : model.childrenOf(mint);
    const children = off(req.query.children) ? [] : kids.map(vw).sort(byLocked);
    const trades = off(req.query.trades) ? [] : model.db.tradesFor(mint, 50);
    sendCachedJson(req, res, { coin, children, otherChildren: coin.otherChildren, trades }, { maxAge: 3 });
  }));

  app.get("/api/tree/:mint", (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    const root = model.get(mint);
    if (!root) return res.status(404).json({ error: "unknown mint" });
    const depth = clampInt(req.query.depth, 3, 0, 6), limit = clampInt(req.query.limit, 100, 1, 500);
    const oursOnly = req.query.scope === "ours";   // default: the whole pump.fun tree under the coin (as the map); scope=ours = listing-mode children only
    const vw = (x) => model.view(x, { all: !oursOnly });
    let nodes = 0;
    const node = (c, left) => {
      nodes++;
      const all = oursOnly ? model.visibleChildren(c.mint) : model.childrenOf(c.mint);
      const kids = left > 0 && nodes < 5_000 ? all.map(vw).sort(byLocked).slice(0, limit) : [];
      const coin = vw(c);
      return { coin, children: kids.map((k) => node(model.get(k.mint), left - 1)) };
    };
    sendCachedJson(req, res, node(root, depth), { maxAge: 5 });
  });

  // The indexed forest for the bubble map. `limit=all` (DESIGN §11.5) is the whole thing: every
  // root and every descendant, no fan-out cap, built from mapRef only and cached per model version
  // for 10 s with its encoded bytes; `since=<ms>` returns just the nodes whose `updatedAt` moved
  // after that instant (flat, with `parentMint`), so a client with a cache asks for the new ones.
  // `limit=<n>` keeps the top-n behaviour: top roots by locked value, each with its children and
  // grandchildren, per-node fan-out capped so one root with hundreds of children cannot make the
  // payload (or the client's simulation) explode.
  // `scope=all` draws every pump.fun pair the indexer knows, whatever the listing mode: the map is
  // the one place that shows the whole ecosystem, with our launches flagged by `ours` on each node.
  app.get("/api/map", (req, res, next) => {
    const all = req.query.scope === "all";
    if (req.query.limit === "all") {
      const since = req.query.since != null && req.query.since !== "" ? Number(req.query.since) : null;
      if (since != null && !Number.isFinite(since)) return res.status(400).json({ error: "since must be a millisecond timestamp" });
      const depth = req.query.depth != null && req.query.depth !== "" ? clampInt(req.query.depth, model.mapDepth(), 0, 6) : model.mapDepth();
      // Built, encoded and compressed without holding the event loop: the build and the encoding run in slices
      // (mapAllAsync / mapSinceAsync, mapApiPrepared), brotli and gzip on the thread pool (sendPrepared). On the local
      // index the full map was one 3.4 s block per rebuild. A burst of requests shares one build and one encoding.
      // These bodies carry `indexed` (the map's nodes + the asset-family coins it leaves undrawn, stored on the
      // entry at build time); /v1 encodes the same body without it (DESIGN-FAMILY-ALL §4.5).
      return (since != null ? model.mapSinceAsync({ all, since }) : model.mapAllAsync({ all, depth }))
        .then(async (entry) => {
          const p = await mapApiPrepared(entry);
          if (entry.buildMs != null) res.setHeader("x-map-build-ms", String(entry.buildMs)); // tree walk + mapRef; the JSON encode is x-map-encode-ms
          if (entry.encodeMs != null) res.setHeader("x-map-encode-ms", String(entry.encodeMs));
          return sendPrepared(req, res, p, { maxAge: 10 });
        })
        .catch(next);
    }
    const limit = clampInt(req.query.limit, 60, 1, 200), depth = clampInt(req.query.depth, 2, 0, 4), fanout = clampInt(req.query.fanout, 40, 1, 200);
    const d = model.computed();
    const stat = (c) => (all ? model.scopedAll(c) : model.scoped(c));
    const locked = (c) => stat(c).lockedUsd ?? -1, mcap = (c) => d.get(c.mint)?.priceUsd ?? -1; // same 1B supply everywhere: price orders like mcap
    const cmp = (a, b) => locked(b) - locked(a) || mcap(b) - mcap(a) || stat(b).descendants - stat(a).descendants;
    const roots = (all ? model.allRoots() : model.visibleRoots()).sort(cmp).slice(0, limit);
    const kids = (mint) => (all ? model.childrenOf(mint) : model.visibleChildren(mint));
    const node = (c, left) => ({ coin: model.mapRef(c, all), children: left > 0 ? kids(c.mint).sort(cmp).slice(0, fanout).map((k) => node(k, left - 1)) : [] });
    sendCachedJson(req, res, { roots: roots.map((r) => node(r, depth)), scope: all ? "all" : model.mode }, { maxAge: 10 });
  });

  // Per-mint trade activity for the map (DESIGN §11.5 "Activity (heat)"): trades in the last hour and
  // day, 24 h USD volume, buys in the last hour and the last trade's time, as parallel arrays over
  // every tracked coin with a trade in 24 h, whatever SHOW (the map is the all-scope surface). A
  // sidecar rather than part of /api/map: it decays with the clock without any row changing, so it
  // cannot ride on `since=`. Built from the in-memory counters at most every 15 s.
  app.get("/api/map/heat", (req, res) => {
    const entry = model.heatEntry();
    if (!entry.prepared) { const t0 = performance.now(); entry.prepared = prepareJson(entry.body); entry.encodeMs = Math.round(performance.now() - t0); }
    res.setHeader("x-heat-build-ms", String(entry.buildMs ?? 0));
    if (entry.encodeMs != null) res.setHeader("x-heat-encode-ms", String(entry.encodeMs));
    return sendPrepared(req, res, entry.prepared, { maxAge: 15 });
  });

  // One family's coins, biggest first, in pages (DESIGN-FAMILY-ALL §4): every coin quoted in a listed
  // asset (the full map draws a capped slice of those, ASSET_FAMILY_DRAW; the page fills the rest in from
  // here), or the tracked direct children of any tracked coin ([] for a leaf; 404 for a Discover-only coin, model.mapHidden). Always the all-scope view,
  // whatever SHOW. Rows are positional `[mint, symbol, mcapUsd, lockedUsd, createdAt, migrated, children]`
  // (model.familyEntry); `v` pins the snapshot a client pages through (held 120 s after its last read, an
  // unknown or dropped `v` gets the current one), and each (offset, limit) page is encoded once per snapshot
  // and kept with it (model.familyPagePut); its JSON text is dropped once encoded, only the bytes are sent.
  app.get("/api/map/family/:mint", wrap(async (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    const rawV = typeof req.query.v === "string" && req.query.v !== "" ? Number(req.query.v) : NaN;
    const snap = await model.familyEntryAsync(mint, Number.isFinite(rawV) ? rawV : null); // sliced: PUMP's 31k rows held the loop ~0.12 s
    if (!snap) return res.status(404).json({ error: "unknown family" });
    const limit = clampInt(req.query.limit, FAMILY_PAGE, 1, FAMILY_PAGE_MAX), offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const key = `${offset}:${limit}`;
    let page = snap.pages.get(key);
    if (!page) {
      const total = snap.rows.length, nodes = offset < total ? snap.rows.slice(offset, offset + limit) : [];
      const end = offset + nodes.length;
      page = prepareJson({ mint, v: snap.v, total, offset, next: nodes.length > 0 && end < total ? end : null, nodes });
      page.text = null;
      model.familyPagePut(snap, key, page);
    }
    res.setHeader("x-family-build-ms", String(snap.buildMs));
    return sendPrepared(req, res, page, { maxAge: 10 });
  }));

  // Each family's share of the whole map's value (DESIGN §11.5 "Dominance"), for pages that do not load
  // the map (the coin page): `mode=mcap|locked` (mcap by default, owner 2026-10-21) sizes it as the map's bubbles do,
  // `mint=<top>` answers just that family's row (`families` is then [] or one row; `total` is always
  // the whole map's). Built from the cached all-scope forest, kept 30 s per mode with its encoded bytes.
  const dominance = new Map(); // mode → { at, body, prepared }
  const dominanceJobs = new Map(); // mode → the table being made (it waits on a sliced map build)
  app.get("/api/map/dominance", (req, res, next) => {
    const m = req.query.mode;
    const mode = m == null || m === "" || m === "mcap" ? "mcap" : m === "locked" ? "locked" : null;
    if (!mode) return res.status(400).json({ error: "mode must be locked or mcap" });
    const mint = req.query.mint != null && req.query.mint !== "" ? String(req.query.mint) : null;
    if (mint != null && !isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    const cached = dominance.get(mode);
    let ready;
    if (cached && now() - cached.at < DOMINANCE_CACHE_MS) ready = Promise.resolve(cached);
    else if (!(ready = dominanceJobs.get(mode))) {
      const at = now();
      ready = model.mapAllAsync({ all: true })
        .then((built) => runSliced(familySharesGen(built.body.roots, mode))) // ~60 ms at once over the local forest
        .then((run) => { const e = { at, body: run.value, prepared: null }; dominance.set(mode, e); return e; })
        .finally(() => dominanceJobs.delete(mode));
      dominanceJobs.set(mode, ready);
    }
    return ready.then((entry) => {
      if (mint == null) { entry.prepared ??= prepareJson(entry.body); return sendPrepared(req, res, entry.prepared, { maxAge: 30 }); }
      const row = entry.body.families.find((f) => f.mint === mint);
      sendCachedJson(req, res, { mode, total: entry.body.total, families: row ? [row] : [] }, { maxAge: 30 });
    }).catch(next);
  });

  // `scope=all` opens the chart of any tracked coin to the map's side panel (the map shows every
  // pump.fun pair, DESIGN §11.5); without it, ours mode keeps charts to our coins and their ancestors.
  app.get("/api/candles/:mint", (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    const c = model.get(mint);
    if (!c) return res.status(404).json({ error: "unknown mint" });
    if (req.query.scope === "all") { if (!c.tracked) return res.status(404).json({ error: "not tracked" }); }
    else if (!model.inScope(mint)) return res.status(404).json({ error: "not a Spore coin" }); // ours mode: charts only for our coins and their ancestors
    const resSec = clampInt(req.query.res, 60, 15, 86_400);
    if (req.query.before !== undefined) return candlePage(req, res, c, resSec);
    // The coin page's chart reads its window from a whole bucket, so its first candle meets the older page below it at a
    // bucket boundary (and holds every stored trade of that bucket); every other reader keeps today's unaligned start.
    const hist = req.query.history === "1" && req.query.scope !== "all";
    const since = nowS() - resSec * HIST_BUCKETS;
    const trades = model.db.tradesSince(mint, hist ? Math.floor(since / resSec) * resSec : since);
    const body = buildCandles(trades, resSec);
    // Missed trades of this coin are being read back (a restart, a reconnect): `fill` says so, and the chart asks again
    // until it is gone. Absent when nothing is pending.
    const fill = fillOf?.want(mint) ?? null;
    if (fill) body.fill = fill;
    // `history=1` (the coin page's chart only): the time before the coin's first stored trade, from GeckoTerminal or
    // sampled from the chain; `history` says what is in the answer or still being read. Ignored with scope=all (the
    // map's panel) and wherever it does not apply (ChartHistory.serve answers null): the body is then today's.
    if (histOf && req.query.history === "1" && req.query.scope !== "all") {
      const h = histOf.serve(c, resSec, body, model.db.tradeAfter(mint, -1), { mayQueue: () => histNew.check(req.ip ?? "?").ok });
      if (h) { body.candles = h.candles; body.priceKey = h.priceKey; if (h.history) body.history = h.history; }
    }
    sendCachedJson(req, res, body, { maxAge: 5 });
  });
  /**
   * `before=T&key=usd|quote` (with `history=1` only, never `scope=all`): the next older page of the coin page's chart,
   * the HIST_BUCKETS buckets of `res` below `T` (clamped to now; never below the coin's creation bucket) in the key the
   * client names, `{ candles, priceKey, from, next, state, gecko?, chain? }` (README §API). A "loading" page is never
   * cached; one entirely before our first stored trade is final enough for a minute.
   */
  function candlePage(req, res, c, R) {
    if (req.query.history !== "1" || req.query.scope === "all") return res.status(400).json({ error: "before needs history=1" });
    const T = Number(req.query.before);
    if (!Number.isInteger(T) || T < 1) return res.status(400).json({ error: "invalid before" });
    const key = req.query.key;
    if (key !== "usd" && key !== "quote") return res.status(400).json({ error: "invalid key" });
    const hi = Math.floor(Math.min(T, nowS() + R) / R) * R;
    const cLo = c.createdAt != null ? Math.floor(c.createdAt / R) * R : null;
    const lo = Math.max(hi - HIST_BUCKETS * R, cLo ?? 0);
    if (hi <= lo) return sendCachedJson(req, res, { candles: [], priceKey: key, from: hi, next: null, state: "done" }, { maxAge: 60, swr: 600 });
    const own = buildCandlesKeyed(model.db.tradesRange(c.mint, lo, hi), R, key);
    const oldest = model.db.tradeAfter(c.mint, -1);
    // Without history (CHART_HISTORY=0, another resolution, an untracked coin) the page is our stored trades only.
    const page = histOf?.page(c, R, key, { lo, hi, own, oldest }, { mayQueue: () => histNew.check(req.ip ?? "?").ok })
      ?? { candles: own.candles, priceKey: key, from: lo, next: pageNext({ lo, cLo, ownOlderT: model.db.tradeTimeBefore(c.mint, lo), R }), state: "done" };
    const b0 = oldest ? Math.floor(oldest.time / R) * R : Infinity;
    sendCachedJson(req, res, page, page.state === "loading" ? { cacheControl: "no-store" } : page.state === "done" && hi <= b0 ? { maxAge: 60, swr: 600 } : { maxAge: 5 });
  }

  /**
   * The posts linked by a family's coins (README §API): for a parent the timeline of X posts several of its
   * children's creators link (one event a post, newest launch first), for a coin its own post and the siblings linking the same one. Never cached while a post's text is being
   * fetched (`pending`: the client asks again), 5 s while one is listed without a fetch under way ("idle"), else 30 s.
   * A failure answers an empty body, not an error: the page shows nothing in its place.
   */
  app.get("/api/narrative/:mint", wrap(async (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    let body = null;
    try { body = narrOf ? await narrOf.serve(mint, { mayQueue: () => narrNew.check(req.ip ?? "?").ok }) : null; }
    catch (e) {
      log.warn?.(`narrative ${mint}: ${String(e?.message ?? e).slice(0, 160)}`);
      return res.json({ mint, asOf: Math.floor(now() / 1000), members: 0, linked: 0, events: [], earlier: 0, own: null, under: null, pending: false });
    }
    if (!body) return res.status(404).json({ error: "unknown mint" });
    const idle = [...body.events, body.own, body.under?.event].some((p) => p?.state === "idle");
    sendCachedJson(req, res, body, body.pending ? { cacheControl: "no-store" } : idle ? { maxAge: 5, swr: 5 } : { maxAge: 30 });
  }));

  /**
   * The record of a narrative ("n<id>") or a persisted story ("s<id>") (README §API, lib/profiles.mjs): its coins,
   * deployers, bursts seen, posters, the measured outcomes of its coins and its attention. 400 for any other id, 404
   * when none is recorded (or PROFILES=off). Cached 30 s in memory, header the same.
   */
  app.get("/api/narrative/:id/profile", (req, res) => {
    const id = String(req.params.id ?? "");
    if (!/^[ns][1-9]\d{0,11}$/.test(id)) return res.status(400).json({ error: "id must be n<narrative id> or s<story id>" });
    let body = null;
    try { body = model.profiles?.profile?.(id) ?? null; }
    catch (e) { log.warn?.(`profile ${id}: ${String(e?.code ?? e?.message ?? e).slice(0, 160)}`); return res.status(503).json({ error: "profile not available" }); }
    if (!body) return res.status(404).json({ error: "no record for this id" });
    sendCachedJson(req, res, body, { cacheControl: "public, max-age=30" });
  });

  /**
   * One X post by its link, for the coin page's "Launch a child" fill (README §API): `?url=` must be an x.com /
   * twitter.com status link (lib/narrative.mjs parsePost; only the id's digits go any further). It answers what the
   * post-text fetcher (lib/xposts.mjs) has stored, and otherwise asks for the post at low priority on this IP's
   * RATE_POSTFILL allowance and a server-wide POST_FILL_DAILY. Never cached: the client asks again while the state is "wait". 404 without the fetcher
   * (NARRATIVE=0 or NARRATIVE_POSTS=0).
   */
  const POST_FILL_URL_MAX = 300;
  const POST_FILL_DAILY = 200;
  const postFill = new RateLimiter({ limit: limitOf("postfill").limit, windowMs: limitOf("postfill").windowMs, now });
  const fillDay = { day: "", used: 0 };
  app.get("/api/post-fill", (req, res) => {
    const raw = req.query.url;
    if (typeof raw !== "string" || !raw || raw.length > POST_FILL_URL_MAX) return res.status(400).json({ error: "url must be an x.com or twitter.com post link" });
    const p = parsePost(raw);
    if (!p) return res.status(400).json({ error: "url must be an x.com or twitter.com post link" });
    const posts = narrOf?.posts ?? null;
    if (!posts) return res.status(404).json({ error: "post fill is off" });
    res.set("Cache-Control", "no-store");
    const rec = posts.peek(p.id);
    if (rec && (rec.state === "ok" || rec.state === "none")) {
      const ok = rec.state === "ok";
      return res.json({ id: p.id, state: rec.state, handle: ok ? rec.handle ?? null : null, text: ok ? rec.text ?? "" : null });
    }
    // A fill asks at low priority (never the first half of the fetcher's line or of its day, which the posts coins link
    // keep), on its own per-IP allowance (RATE_POSTFILL, not /api/narrative's) and a server-wide POST_FILL_DAILY a UTC
    // day. Refused: `reason` says why ("busy", "budget", "limit", ...) and the state is what is stored ("idle").
    let reason = posts.canQueue(p.id, { low: true });
    if (reason === "ok") {
      const day = new Date(now()).toISOString().slice(0, 10);
      if (fillDay.day !== day) { fillDay.day = day; fillDay.used = 0; }
      if (fillDay.used >= POST_FILL_DAILY) reason = "budget";
      else if (!postFill.check(req.ip ?? "?").ok) reason = "limit";
      else { reason = posts.want(p.id, { low: true }); if (reason === "ok") fillDay.used++; }
    }
    const state = posts.state(p.id);
    res.json({ id: p.id, state, handle: null, text: null, ...(state === "wait" || reason === "ok" || reason === "queued" ? {} : { reason }) });
  });

  // The families waking up (README §API). One sliced build per coin-row snapshot shared by every asker, at most 5 s old (lib/wakeups.mjs); the
  // header says the same 5 s. No stale-while-revalidate (sendCachedJson would add 20 s): with it a browser answers each
  // poll from its cache and refreshes behind it, so the page would always show the previous poll's list, and the first
  // minutes of a wake-up are the ones that matter.
  const WAKE_CACHE = { cacheControl: "public, max-age=5" };
  // `?tf=1m|5m|30m|1h` (default 5m): the timeframe of the coin rows' numbers; 400 for any other value.
  const tfOf = (req, res) => { const tf = parseTf(req.query.tf); if (!tf) res.status(400).json({ error: "tf must be 1m, 5m, 30m or 1h" }); return tf; };
  app.get("/api/discover", wrap(async (req, res) => {
    const tf = tfOf(req, res);
    if (tf) sendCachedJson(req, res, await wake.serve(tf), WAKE_CACHE);
  }));
  // One parent: its family when it is waking, else "quiet" with the children most wallets bought in the last 15 min
  // (the map panel's "Moving now"). 404 for SOL and for a mint that is neither a tracked coin nor a parent.
  app.get("/api/discover/:mint", wrap(async (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    const tf = tfOf(req, res);
    if (!tf) return;
    const body = await wake.serveOne(mint, tf);
    if (!body) return res.status(404).json({ error: "unknown mint" });
    sendCachedJson(req, res, body, WAKE_CACHE);
  }));
  // Coins ranked by the buyers ($1+) over the timeframe who have not sold since (README §API): a backtest found "people
  // still buying right now" the one fact that marked moves that kept going. One sliced build per timeframe per
  // snapshot, at most 5 s old; while it is rebuilt the last body (under 20 s, coinrows STALE_MS) is served at once.
  app.get("/api/trending", wrap(async (req, res) => {
    const tf = tfOf(req, res);
    if (tf) sendCachedJson(req, res, await rows.trending(tf, { stale: true }), WAKE_CACHE);
  }));
  // The same rows grouped by story (README §API, lib/stories.mjs): an X post coins link, a family waking up, the rest
  // loose, bot dust apart. One sliced build per timeframe per snapshot, at most 5 s old; while it is rebuilt the last
  // body (under 20 s, coinrows STALE_MS) is served at once.
  // The body is encoded once per build (it lists every card and coin: 300-650 KB of JSON on a busy hour) and its
  // gzip / brotli bytes are made once on the thread pool, not per request on the event loop.
  const storyBytes = new WeakMap();
  app.get("/api/stories", wrap(async (req, res) => {
    const tf = tfOf(req, res);
    if (!tf) return;
    const body = await rows.stories(tf, { stale: true });
    let prep = storyBytes.get(body);
    if (!prep) storyBytes.set(body, prep = prepareJson(body));
    return sendPrepared(req, res, prep, WAKE_CACHE);
  }));
  // The last hour's launches (README §API, lib/new-coins.mjs; NEW_VIEW=on, else 404 as any unknown route): one sliced
  // build per coin-row snapshot for everybody, served stale while it is rebuilt and encoded once, as the stories are.
  if (newCoins) app.get("/api/new", wrap(async (req, res) => {
    const body = await newCoins.serve({ stale: true });
    let prep = storyBytes.get(body);
    if (!prep) storyBytes.set(body, prep = prepareJson(body));
    // always asked again (the ETag answers 304): the page reads at once on a `newcoins` event, and a kept copy would be the list from before it
    return sendPrepared(req, res, prep, { cacheControl: "no-cache" });
  }));
  // "Show all" of one of its cards (GROUP_ROWS=on, lib/group-rows.mjs; else 404 as any unknown route): the other coins of the name.
  if (newCoins) app.get("/api/new/group/:key", wrap(async (req, res, next) => {
    if (!newCoins.groups) return next();
    if (!isMint(req.params.key)) return res.status(400).json({ error: "invalid key" });
    const body = await newCoins.groups.open(req.params.key);
    if (!body) return res.status(404).json({ error: "no such card" });
    let prep = storyBytes.get(body);
    if (!prep) storyBytes.set(body, prep = prepareJson(body));
    return sendPrepared(req, res, prep, { cacheControl: "no-cache" });
  }));
  // The inputs of the last stories grouping plus the tagger's texts (docs/STORY-LINKS-SPEC.md P4), for
  // scripts/story-snapshot.mjs and story-replay.mjs: loopback only (a direct local connection with no forwarding header;
  // 404 for anything else, so the public site never has it). Never cached.
  app.get("/api/stories/snapshot", wrap(async (req, res) => {
    if (!directLoopback(req)) return res.status(404).json({ error: "not found" });
    const tf = req.query.tf == null || req.query.tf === "" ? "5m" : tfOf(req, res);
    if (!tf) return;
    const body = await rows.storiesSnapshot(tf);
    if (!body) return res.status(503).json({ error: "no stories yet" });
    res.set("cache-control", "no-store").json(body);
  }));
  // One story's 5-minute series (README §API, lib/attention.mjs): its stored buckets of the last 14 days (or from
  // `since`), its start and its normal. `key` is a stories card's key: "n:<id>" (the client encodes the colon), a post id
  // or a parent mint; 400 for anything else. One indexed read per key, cached 30 s in memory, header the same. A card of
  // several stories (its `keys`) asks for them comma-separated (at most SERIES_KEYS_MAX): their series summed per bucket.
  app.get("/api/story-series/:key", (req, res) => {
    const keys = [...new Set(String(req.params.key ?? "").split(","))];
    if (keys.length > SERIES_KEYS_MAX) return res.status(400).json({ error: "too many story keys" });
    for (const key of keys) {
      const p = parseStoryKey(key);
      if (!p || (p.kind === "family" && !isMint(key))) return res.status(400).json({ error: "invalid story key" });
    }
    let since = null;
    if (req.query.since != null && req.query.since !== "") {
      since = Number(req.query.since);
      if (!Number.isInteger(since) || since < 0 || since > 1e11) return res.status(400).json({ error: "since must be a time in unix seconds" });
    }
    const att = model.attention;
    if (!att) return res.status(404).json({ error: "no story series on this server" });
    sendCachedJson(req, res, att.seriesOfKeys(keys, since), { cacheControl: "public, max-age=30" });
  });

  // The story timeline (README §API, lib/timeline.mjs): every story the 5-minute series stored in a window of up to a day
  // (`from`, `to`: unix s; default the last 24 h, a lone `from` the 24 h after it), newest start first, listed when its busiest
  // 5 minutes had `min` (5, 20 or 100; default 20) buyers, with the site's buyers per 5 min. One grouped pass per window,
  // rows of the listed stories only, cached TIMELINE_TTL_MS (64 windows), header the same.
  const timelineCache = new Map(), TIMELINE_TTL_MS = 60_000, timelineBuilds = [], TIMELINE_BUILDS = 6;
  app.get("/api/timeline", (req, res) => {
    const nowS = Math.floor(Date.now() / 1000), q = timelineQuery(req.query, nowS);
    if (q.error) return res.status(400).json({ error: q.error });
    const ck = `${q.from}|${q.to}|${q.min}`, hit = timelineCache.get(ck);
    if (hit && Date.now() - hit.at < TIMELINE_TTL_MS) return sendCachedJson(req, res, hit.body, { cacheControl: "public, max-age=60" });
    // a cache miss reads ~50-70 ms on this loop: at most TIMELINE_BUILDS of them per 10 s for everyone, the rest wait
    const tNow = Date.now();
    while (timelineBuilds.length && tNow - timelineBuilds[0] > 10_000) timelineBuilds.shift();
    if (timelineBuilds.length >= TIMELINE_BUILDS) { res.set("Retry-After", "10"); return res.status(429).json({ error: "the story history is busy; try again in a few seconds" }); }
    timelineBuilds.push(tNow);
    const db = model.db;
    let peaks = [], siteRows = [];
    try { peaks = db.timelinePeaks(q.from, q.to); siteRows = db.storyRows("*", q.from, 400).filter((r) => r.t < q.to); }
    catch (e) { log.warn(`timeline: ${e.message}`); return res.status(503).json({ error: "the story history could not be read just now" }); }
    const starts = (keys) => { try { return db.timelineStarts(keys); } catch { return new Map(); } };
    const rowsOf = (keys) => { try { return db.timelineRowsOf(keys, q.from, q.to); } catch (e) { log.warn(`timeline rows: ${e.message}`); return []; } };
    const posts = model.wakeups?.narrative?.posts ?? null;
    const describe = (key) => {
      const p = parseStoryKey(key);
      if (p?.kind === "narrative") { const n = db.narrGet(p.id); return { kind: "narrative", title: n?.title ?? "A tagged story", theme: n?.theme ?? null }; }
      if (p?.kind === "post") {
        let r = null; try { r = posts?.peek?.(p.id) ?? null; } catch { r = null; }
        // only a stored, readable post is quoted (the stories cards' rule)
        if (r && r.state === "ok" && r.handle) return { kind: "post", title: String(r.text ?? "").slice(0, 280), handle: r.handle, url: postUrl(p.id) };
        return { kind: "post", title: "An X post", handle: null, url: null };
      }
      if (p?.kind === "family") { const { name, symbol } = model.nameOf(key); return { kind: "family", title: symbol ? `$${symbol} family` : name ? `${name} family` : "A family", mint: key }; }
      return { kind: "unknown", title: key };
    };
    const coinOf = (mint) => { const { name, symbol } = model.nameOf(mint); return { mint, symbol, name, image: imageProxyUrl(model.metaFor({ mint })?.image ?? null) }; };
    // story passes: the story gate's old rows (retired Dec 18: the table story_gate is kept, no longer written)
    let storyPasses = [], coinPasses = [];
    try { storyPasses = db.storyGateIn?.(q.from, q.to) ?? []; coinPasses = db.trendGateIn?.(q.from, q.to) ?? []; } catch (e) { log.warn(`timeline gates: ${e.message}`); }
    const body = buildTimeline({ peaks, starts, rowsOf, siteRows, from: q.from, to: q.to, min: q.min, asOf: nowS, describe, coinOf, storyPasses, coinPasses });
    timelineCache.set(ck, { at: Date.now(), body });
    while (timelineCache.size > 64) timelineCache.delete(timelineCache.keys().next().value);
    sendCachedJson(req, res, body, { cacheControl: "public, max-age=60" });
  });

  // An exact mint that the index does not know (any pump.fun coin: the parent picker and the search
  // box accept all of pump.fun, DESIGN §11.1) is looked up live, like /api/coin/:mint does; the
  // verdict is cached per mint there, so a repeated paste costs no RPC.
  // `onMap`: whether the map draws the coin (model.onMap), so the header search shows its Map action or "Not on the map yet".
  const searchView = (c) => ({ ...model.view(c, { all: true }), onMap: model.onMap?.(c.mint) ?? false });
  app.get("/api/search", wrap(async (req, res) => {
    const q = String(req.query.q ?? "").trim().slice(0, 64);
    if (!q) return res.json({ coins: [] });
    if (isMint(q)) {
      let c = model.get(q);
      if (!c) { try { c = await indexer.fetchCoin(q, { rpc: apiRpc }); } catch (e) { log.warn(`search ${q}: live lookup failed: ${e.message}`); } }
      return res.json({ coins: c ? [searchView(c)] : [] });
    }
    const needle = q.toLowerCase().replace(/^\$/, "");
    const d = model.computed();
    const scored = [];
    for (const c of model.tracked()) {
      const { name, symbol } = model.nameOf(c.mint);
      const sym = (symbol ?? "").toLowerCase(), nm = (name ?? "").toLowerCase();
      const score = sym === needle ? 3 : sym.startsWith(needle) ? 2 : nm.startsWith(needle) ? 1 : 0;
      if (score) scored.push({ c, score, locked: d.get(c.mint)?.lockedUsd ?? -1, children: d.get(c.mint)?.children ?? 0 });
    }
    scored.sort((a, b) => b.score - a.score || b.locked - a.locked || b.children - a.children);
    res.json({ coins: scored.slice(0, 20).map((s) => searchView(s.c)) }); // all-scope numbers, like the coin page
  }));

  app.get("/api/eligibility/:mint", wrap(async (req, res) => {
    const { mint } = req.params;
    const creator = typeof req.query.creator === "string" && isMint(req.query.creator) ? req.query.creator : null;
    // "sol" = a root coin quoted in SOL: the launch tab's default pool. Always admissible; same split.
    // A root's split is three-way (DESIGN §13.1): creator / Spore / the root's agent wallet. The
    // wallet does not exist until POST /api/agents/prepare, so the preview states the agent's bps
    // with no address; the browser pins the same numbers and fills the address in at launch.
    if (mint.toLowerCase() === "sol") {
      const shares = rootShares({ creator, platform: platformWallet });
      return res.json({ ok: true, reason: null, depth: 0, chain: [], parentCreator: null, grandparentCreator: null, shares, platform: platformWallet, launchFee, pool: "sol",
        agent: { bps: ROOT_SPLIT_BPS.agent, address: null, models: AGENT_MODELS.map((m) => m.id), defaultModel: DEFAULT_MODEL, ready: !!ag.vault, seedLamports: 10_000_000 } });
    }
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    res.json({ ...await checkEligibility({ mint, creator, model, indexer, rpc: apiRpc, platformWallet, splitBps }), launchFee, pool: mint });
  }));

  // Read-only treasury (DESIGN §11.4): the platform's pending creator-fee share by quote mint.
  app.get("/api/treasury", wrap(async (req, res) => {
    if (!treasury) return res.json({ platform: platformWallet, ourCoins: 0, pendingByQuote: [], coins: [], updatedAt: nowS() });
    try { sendCachedJson(req, res, await treasury.get(), { maxAge: 30 }); }
    catch (e) { res.status(503).json({ error: `treasury unavailable: ${String(e.message ?? e).slice(0, 200)}` }); }
  }));

  // Pending creator fees of one coin for the coin page's "Creator fees" card (DESIGN §11.6): the fee
  // accounts read live on the api lane and cached 15 s per mint, so the page can show the split and
  // the browser can decide whether the permissionless claim is worth a transaction. A coin the index
  // does not know is looked up live like /api/coin does. Nothing is signed here.
  app.get("/api/fees/:mint", wrap(async (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    let c = model.get(mint);
    if (!c) { try { c = await indexer.fetchCoin(mint, { rpc: apiRpc }); } catch (e) { log.warn(`fees ${mint}: live lookup failed: ${e.message}`); } }
    if (!c) return res.status(404).json({ error: "unknown mint" });
    if (!treasury) return res.status(503).json({ error: "fees unavailable" });
    try { sendCachedJson(req, res, await treasury.fees(c, { rpc: apiRpc }), { maxAge: 5 }); }
    catch (e) { res.status(503).json({ error: `fees unavailable: ${String(e.message ?? e).slice(0, 200)}` }); }
  }));

  // The Claim page (DESIGN §11.7). /api/claims/:wallet lists every indexed coin whose fee-sharing
  // config names the wallet, with its pending fees and the wallet's part; /api/claims lists the Spore
  // launches with the most fees waiting (a payout is permissionless, anyone may trigger it). Both
  // read the fee accounts in batches through the per-mint cache /api/fees uses. Nothing is signed.
  const CLAIMS_MAX = 100, claimsPublic = { at: 0, value: null, inFlight: null }, CLAIMS_PUBLIC_MS = 30_000;
  const claimRow = (c, v) => ({ ...model.ref(c), ...v, migrated: v.migrated });
  app.get("/api/claims/:wallet", wrap(async (req, res) => {
    const { wallet } = req.params;
    if (!isMint(wallet)) return res.status(400).json({ error: "invalid wallet" });
    if (!treasury) return res.status(503).json({ error: "claims unavailable" });
    const coins = model.tracked().filter((c) => c.shares?.some((s) => s.address === wallet)).slice(0, CLAIMS_MAX);
    try {
      const views = await treasury.feesMany(coins, { rpc: apiRpc });
      const byMint = new Map(coins.map((c) => [c.mint, c]));
      const rows = views.map((v) => ({ ...claimRow(byMint.get(v.mint), v), ...shareOf(v, wallet) }))
        .sort((a, b) => (b.yourUsd ?? -1) - (a.yourUsd ?? -1) || Number(BigInt(b.yourAmount) - BigInt(a.yourAmount)));
      sendCachedJson(req, res, { wallet, coins: rows, totals: claimTotals(rows, "yourAmount"), updatedAt: nowS() }, { maxAge: 5 });
    } catch (e) { res.status(503).json({ error: `claims unavailable: ${String(e.message ?? e).slice(0, 200)}` }); }
  }));
  // The Portfolio page: what one wallet holds (its token accounts under both token programs and its SOL,
  // read on the api lane) and the coins it created (the model's creator index), each with its parent so
  // the page can group them (lib/portfolio.mjs). Cached 10 s per wallet, concurrent requests share one
  // read, and the route has its own per-IP limit on top of the api one. A failed chain read answers
  // 200 with holdingsOk false / solLamports null. Nothing is signed. `?after=<slot>` is the page's reload
  // right after a trade landed in that slot: the answer then reflects the chain at that slot or later (an
  // older cached body is passed over, the reads carry minContextSlot) and is not cached by the browser.
  // Anything but a positive whole number is ignored, the request is then an ordinary one; so is a slot far past any
  // the server's reads have seen (lib/portfolio.mjs), and a node that stays behind is asked without it at last.
  const portfolio = createPortfolio({ model, rpc: apiRpc, now, log });
  app.get("/api/portfolio/:wallet", limits.portfolio, wrap(async (req, res) => {
    const { wallet } = req.params;
    if (!isMint(wallet)) return res.status(400).json({ error: "invalid wallet" });
    const q = req.query.after, n = typeof q === "string" && /^\d{1,16}$/.test(q) ? Number(q) : 0;
    const after = Number.isSafeInteger(n) && n > 0 ? n : 0;
    const body = await portfolio.get(wallet, { after });
    sendCachedJson(req, res, body, after ? { cacheControl: "no-store" } : { maxAge: 3 });
  }));
  // Profit and loss, and the activity list, of one wallet (lib/pnl-tracker.mjs): both read the wallet's own table by
  // its index, never the trades table. Asking for the P&L makes the wallet tracked and queues the one-time read of its
  // older history; the answer says how far that is (`history`). One per-IP limit for both routes on top of the api
  // one, and a second one (`pnlnew`) on how many wallets an IP may newly make tracked: past it a wallet nobody asked
  // for before answers 429, wallets already tracked are served as ever. `since` counts in whole minutes. A store that
  // cannot be read answers 200 with `ok: false` and empty lists, never a 500.
  /** `?since=` of the P&L routes: 0 without one, whole minutes, NaN when it is not a unix time (or lies more than a day ahead). */
  const pnlSince = (req, at) => {
    if (req.query.since == null || req.query.since === "") return 0;
    const since = /^\d{1,12}$/.test(String(req.query.since)) ? Number(req.query.since) : NaN;
    return !Number.isInteger(since) || since > at + 86_400 ? NaN : sinceOf(since);
  };
  // The wallet's cumulative realized profit over time for the Portfolio chart (lib/pnl.mjs seriesEnd): at most 240
  // points in USD at today's quote prices, the last one equal to /api/pnl's totals.realizedUsdNow for the same `since`.
  // Reads only what is stored: it does NOT make a wallet tracked (one that is not answers no points), so there is no
  // `pnlnew` count here. Same validation, per-IP limit, short keep and degrade as /api/pnl.
  app.get("/api/pnl/:wallet/series", limits.pnl, wrap(async (req, res) => {
    const { wallet } = req.params;
    if (!isMint(wallet)) return res.status(400).json({ error: "invalid wallet" });
    const at = Math.floor(now() / 1000), since = pnlSince(req, at);
    if (Number.isNaN(since)) return res.status(400).json({ error: "invalid since (unix seconds)" });
    try { sendCachedJson(req, res, await pnlOf.series(wallet, since), { maxAge: 2, swr: 4 }); }
    catch (e) {
      log.warn?.(`pnl series ${wallet}: ${String(e?.message ?? e).slice(0, 160)}`);
      res.json({ ok: false, wallet, at, since: since || null, solUsd: null, points: [], unpriced: 0 });
    }
  }));
  app.get("/api/pnl/:wallet", limits.pnl, wrap(async (req, res) => {
    const { wallet } = req.params;
    if (!isMint(wallet)) return res.status(400).json({ error: "invalid wallet" });
    const at = Math.floor(now() / 1000), since = pnlSince(req, at);
    if (Number.isNaN(since)) return res.status(400).json({ error: "invalid since (unix seconds)" });
    if (pnlOf.tracks && !pnlOf.tracks(wallet)) {
      const r = pnlNew.check(req.ip ?? "?");
      if (!r.ok) {
        const retryAfter = Math.max(1, Math.ceil((r.resetAt - now()) / 1000));
        res.setHeader("retry-after", String(retryAfter));
        return res.status(429).json({ error: `rate limited (pnlnew: ${r.limit} new wallets per ${Math.round(pnlNew.windowMs / 1000)} s), try again in ${retryAfter} s`, retryAfter });
      }
    }
    try { sendCachedJson(req, res, await pnlOf.pnl(wallet, since), { maxAge: 2, swr: 4 }); }
    catch (e) {
      log.warn?.(`pnl ${wallet}: ${String(e?.message ?? e).slice(0, 160)}`);
      res.json({ ok: false, wallet, at, since: since || null, history: null, trades: 0, coins: [], totals: { realizedUsdNow: null, costUsdNow: null, unpriced: 0 } });
    }
  }));
  app.get("/api/activity/:wallet", limits.pnl, (req, res) => {
    const { wallet } = req.params;
    if (!isMint(wallet)) return res.status(400).json({ error: "invalid wallet" });
    const limit = clampInt(req.query.limit, 50, 1, ACTIVITY_MAX);
    // `before`: a unix time (trades strictly older than it), or the `next` cursor of the page before ("time:id").
    let beforeTime = null, beforeId = null;
    if (req.query.before != null && req.query.before !== "") {
      const m = /^(\d{1,12})(?::(\d{1,15}))?$/.exec(String(req.query.before));
      if (!m) return res.status(400).json({ error: "invalid before (unix seconds, or the next cursor)" });
      beforeTime = Number(m[1]); beforeId = m[2] != null ? Number(m[2]) : null;
    }
    try { sendCachedJson(req, res, pnlOf.activity(wallet, { limit, beforeTime, beforeId }), { maxAge: 2, swr: 4 }); }
    catch (e) {
      log.warn?.(`activity ${wallet}: ${String(e?.message ?? e).slice(0, 160)}`);
      res.json({ ok: false, wallet, at: Math.floor(now() / 1000), tracked: false, history: null, trades: [], next: null });
    }
  });
  app.get("/api/claims", wrap(async (req, res) => {
    const limit = clampInt(req.query.limit, 50, 1, CLAIMS_MAX);
    if (!treasury) return res.status(503).json({ error: "claims unavailable" });
    const fresh = claimsPublic.value && now() - claimsPublic.at < CLAIMS_PUBLIC_MS;
    if (!fresh) {
      claimsPublic.inFlight ??= (async () => {
        const coins = model.tracked().filter((c) => model.isOurCoin(c) && c.shares?.length);
        const views = await treasury.feesMany(coins, { rpc: apiRpc });
        const byMint = new Map(coins.map((c) => [c.mint, c]));
        const rows = views.map((v) => claimRow(byMint.get(v.mint), v)).filter((r) => BigInt(r.total) > 0n)
          .sort((a, b) => (b.totalUsd ?? -1) - (a.totalUsd ?? -1));
        claimsPublic.value = { coins: rows, totals: claimTotals(rows, "total") }; claimsPublic.at = now();
      })().finally(() => { claimsPublic.inFlight = null; });
      try { await claimsPublic.inFlight; } catch (e) { if (!claimsPublic.value) return res.status(503).json({ error: `claims unavailable: ${String(e.message ?? e).slice(0, 200)}` }); }
    }
    const v = claimsPublic.value;
    sendCachedJson(req, res, { coins: v.coins.slice(0, limit), totals: v.totals, updatedAt: Math.floor(claimsPublic.at / 1000) }, { maxAge: 10 });
  }));

  // The Spawn page reports a signed spawn so the coin shows as ours at once. Nothing is taken on
  // trust: the transaction is read back from the chain and must carry a pump CreateEvent for the
  // mint, a wallet creator and the launch fee paid to the platform (lib/spawned.mjs) before the
  // coin is flagged pending; the indexer then confirms it from the fee-sharing config (DESIGN
  // §11.1) and the pending flag expires after a few minutes otherwise. Verified signatures are
  // remembered so a retry (the UI sends one) costs no RPC; refused ones too.
  app.post("/api/spawned", limits.spawned, wrap(async (req, res) => {
    const { mint, sig } = req.body || {};
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    if (!isSig(sig)) return res.status(400).json({ error: "the launch transaction signature is required" });
    const known = model.get(mint);
    if (known && model.isOurs(known)) return res.json({ ok: true, mint, ...model.oursOf(known), verified: true, coin: view(known) });
    const pend = model.pending.get(mint);
    if (pend && pend.sig === sig && model.oursOf(known ?? { mint }).oursPending) return res.json({ ok: true, mint, ours: false, oursPending: true, verified: true, coin: known ? view(known) : null });
    let hit = spawnedCache.get(sig);
    if (!hit || now() - hit.at > (hit.result.notFound ? SPAWNED_NOTFOUND_MS : SPAWNED_CACHE_MS)) {
      let tx = null;
      try { tx = await apiRpc.getTransaction(sig); } catch (e) { log.warn(`spawned: ${sig.slice(0, 12)}…: getTransaction failed: ${e.message}`); return res.status(502).json({ error: "could not read the transaction, retry in a few seconds", retryAfter: 3 }); }
      hit = { at: now(), result: verifySpawnTx(tx, { mint, platformWallet, feeLamports: BigInt(launchFee.lamports) }) };
      spawnedCache.set(sig, hit);
      if (spawnedCache.size > 1_000) spawnedCache.delete(spawnedCache.keys().next().value);
    }
    const v = hit.result;
    if (!v.ok) {
      log.info?.(`spawned: ${mint} refused (${sig.slice(0, 12)}…): ${v.reason}`);
      if (v.notFound) { res.setHeader("retry-after", "3"); return res.status(404).json({ error: "transaction not found yet, retry in a few seconds", retryAfter: 3 }); }
      return res.status(400).json({ error: v.reason });
    }
    if (v.create.mint !== mint) return res.status(400).json({ error: "signature belongs to another mint" }); // the cache is per signature; the mint must match it
    // The pending window is anchored to the block time; a transaction the RPC returns without one
    // is still adopted, but not flagged pending (a report-time anchor could be renewed forever).
    if (v.blockTime) model.markPending(mint, sig, { feePaid: v.feePaid.toString(), at: v.blockTime * 1000 });
    const c = indexer.adopt ? await indexer.adopt(mint, { create: v.create, slot: v.slot, feePaid: v.feePaid }) : known;
    const flags = c ? model.oursOf(c) : { ours: false, oursPending: true };
    log.info?.(`spawned: ${mint} verified (${sig.slice(0, 12)}…, fee ${v.feePaid} lamports) → ours=${flags.ours} pending=${flags.oursPending}`);
    // A root launch reports the agent wallet it was prepared with (DESIGN §13.1): the pending wallet
    // is bound to this mint and the agent enabled with the model the creator picked. The id is a
    // 128-bit secret only the launching browser received; a wrong or reused id binds nothing.
    // The report alone never binds: the pending wallet must have been prepared by this launch's
    // creator AND the mint's indexed fee split must name its address at the agent's share. When the
    // split is not indexed yet (it can be the launch's second transaction), the chain reconciler
    // (lib/agents-live/reconcile.mjs) binds it as soon as the config appears.
    let agent = null;
    const a = req.body?.agent;
    if (a && typeof a === "object" && ag.vault && v.create.quoteMint == null) {
      try {
        const pend = ag.vault.pending(String(a.id ?? ""));
        if (pend.creator && pend.creator !== v.create.creator) throw new Error("prepared by another wallet");
        const named = (c ?? known)?.shares?.some((s) => s.address === pend.address && s.bps === ROOT_SPLIT_BPS.agent);
        if (!named) { agent = { root: mint, address: pend.address, model: null, bound: false, note: "split not indexed yet; bound once it is" }; }
        else {
          const mdl = modelInfo(a.model) ? a.model : modelInfo(pend.model) ? pend.model : DEFAULT_MODEL;
          const b = ag.vault.bind(pend.pending, mint);
          ag.registry.enable(mint, { model: mdl, wallet: b.address });
          agent = { root: mint, address: b.address, model: mdl, bound: true };
          log.info?.(`agents: ${mint} agent wallet ${b.address} bound (model ${mdl})`);
        }
      } catch (e) { log.warn?.(`agents: ${mint}: agent not bound: ${String(e.message ?? e).slice(0, 160)}`); }
    }
    res.json({ ok: true, mint, ...flags, verified: true, feePaid: v.feePaid.toString(), coin: c ? view(c) : null, agent });
  }));

  // Root agents (DESIGN §13, §13.2): every public agent with its profile, live momentum, latest
  // proposal, wallet, totals, launched coins and recent activity; one agent with its proposals and
  // its activity page; what the coin page shows; the proposals' logos. Read-only: nothing here starts a run.

  // A root about to launch asks for its agent wallet (DESIGN §13.1): the vault makes a keypair,
  // keeps the key, and only the public address leaves here, to be written into the fee split the
  // creator signs. Bound to the mint by POST /api/spawned; unbound wallets are swept after an hour
  // (they never held funds). Rate-limited like uploads: a wallet per request is cheap but not free.
  app.post("/api/agents/prepare", limits.upload, wrap(async (req, res) => {
    if (!ag.vault) return res.status(503).json({ error: "agent wallets are not configured on this server" });
    const { creator, model: mdl } = req.body || {};
    if (!isMint(creator)) return res.status(400).json({ error: "creator must be the launching wallet" });
    if (!modelInfo(mdl)) return res.status(400).json({ error: `model must be one of ${AGENT_MODELS.map((m) => m.id).join(", ")}` });
    ag.vault.sweepPending();
    // Always a fresh wallet: one address must never sit in two roots' splits (review finding A5). An unused
    // wallet costs a 600-byte file and is never deleted, so a retried launch simply gets another.
    const p = ag.vault.prepare({ creator, model: mdl });
    res.json({ id: p.id, address: p.address, model: mdl, bps: ROOT_SPLIT_BPS.agent, expiresAt: p.createdAt + 3600 });
  }));
  app.get("/api/agents", wrap(async (req, res) => sendCachedJson(req, res, agentsBody(await ag.viewOpts()), { maxAge: 10 })));
  // The coin page's question: is this mint an agent's root, a coin an agent launched, or neither (null role, never 404).
  app.get("/api/agents/coin/:mint", wrap(async (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    const o = await ag.viewOpts({}, [mint, ag.registry.launchOf(mint)?.root_mint].filter(Boolean));
    sendCachedJson(req, res, agentCoinBody(mint, o), { maxAge: 10 });
  }));
  app.get("/api/agents/img/:file", limits.img, (req, res) => {
    const { file } = req.params;
    const path = ag.dataDir && IMAGE_FILE_RE.test(file) && ag.registry.knowsImage(file) ? join(ag.dataDir, "agents", file) : null;
    if (!path || !existsSync(path)) return res.status(404).json({ error: "not found" });
    res.setHeader("content-type", "image/png");
    res.setHeader("cache-control", "public, max-age=31536000, immutable"); // the name is random per proposal and the file never changes
    res.setHeader("cross-origin-resource-policy", "cross-origin"); // /v1 hands these URLs to partner pages
    res.sendFile(path);
  });
  app.get("/api/agents/:root", wrap(async (req, res) => {
    const { root } = req.params;
    if (!isMint(root)) return res.status(400).json({ error: "invalid mint" });
    const body = agentBody(root, await ag.viewOpts({}, [root]));
    if (!body) return res.status(404).json({ error: "no agent for this coin" });
    sendCachedJson(req, res, body, { maxAge: 10 });
  }));

  app.get("/api/events", limits.sse, (req, res) => hub.attach(req, res));
  // The proxy serves only images the API handed out (a known coin's image or our own host).
  app.get("/api/img", limits.img, images.handler({ known: (u) => model.knownImage(u) }));
  // One image of up to 256 mints' 64 px logos for the map (same files as /api/img?w=64, one request instead of 256).
  // Without a sheet-capable cache the route is absent (404), which the map reads as "no sheets here".
  if (typeof images?.sheetHandler === "function") app.get("/api/logo-sheet", limits.img, images.sheetHandler({ imageOf: (m) => model.imageOfMint(m), isMint }));
  // The share card: a 1200×630 PNG of one coin, the og:image of /c/<mint> and /map?focus=<mint>
  // (lib/og.mjs). Crawlers fetch it from their own hosts, hence CORS * and the cross-origin resource
  // policy; the renderer keeps a per-mint cache and its ETag lets a re-check cost nothing. Counted
  // against the image limit. A coin the index has not seen is looked up live once, like /api/coin,
  // and that lookup draws on the API bucket too (it is a chain read, the picture is not), so a scan
  // of made-up mints cannot buy more RPC calls here than it could there. A cold card is drawn on the
  // image worker thread, and only CARD_MAX_INFLIGHT of them wait at once: past that the answer is the
  // site's generic card (302, uncacheable), so a scan of fresh mints costs no drawing at all while a
  // real crawler still gets a picture. A card drawn with the placeholder is cached as briefly as the
  // renderer keeps it (CARD_CACHE_PLACEHOLDER), so the edge never pins a lettered disc for a minute.
  // Served at /card/<mint>.png as well: robots.txt keeps crawlers out of /api/, and X only shows a card whose image
  // its crawler may fetch (it also caches robots.txt for hours), so the og:image lives outside /api/.
  app.get(["/card/:mint.png", "/api/card/:mint.png"], limits.img, wrap(async (req, res) => {
    const { mint } = req.params;
    if (!isMint(mint)) return res.status(400).json({ error: "invalid mint" });
    const lib = await cardLib();
    if (!lib) return res.status(503).json({ error: "share cards unavailable" });
    if (!model.get(mint)) {
      let allowed = false;
      limits.api(req, res, () => { allowed = true; });
      if (!allowed) return; // the API limiter answered 429 itself
      try { await indexer.fetchCoin(mint, { rpc: apiRpc }); } catch (e) { log.warn(`card ${mint}: live lookup failed: ${e.message}`); }
    }
    if (model.get(mint)) {
      // viewed, like a coin page: an untracked coin stays in memory for a while, and a logo the metadata
      // fetcher has not reached yet is asked for first, so the placeholder card's early retry gets it
      model.touch(mint);
      const uri = model.mint(mint)?.uri; if (uri && !model.imageOfMint(mint)) meta?.request(uri, { front: true });
    }
    const t0 = performance.now();
    const out = await lib.renderCard({ model, images, mint, publicUrl, now: now() });
    if (!out) return res.status(404).json({ error: "unknown mint" });
    if (out.busy) {
      res.setHeader("cache-control", "no-store");
      res.setHeader("retry-after", "2");
      return res.redirect(302, `${String(publicUrl).replace(/\/+$/, "")}/og.png`);
    }
    res.setHeader("x-card-ms", String(Math.round(performance.now() - t0)));
    res.setHeader("etag", out.etag);
    res.setHeader("cache-control", out.placeholder ? CARD_CACHE_PLACEHOLDER : CARD_CACHE);
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("cross-origin-resource-policy", "cross-origin");
    if (etagMatches(req.headers["if-none-match"], out.etag)) return res.status(304).end();
    res.setHeader("content-type", "image/png");
    res.setHeader("content-length", String(out.png.length));
    res.end(out.png);
  }));

  // Our published metadata files, same bytes as the Pages host (immutable: names are content hashes).
  if (metaDir) {
    app.get("/m/:name", (req, res) => {
      const { name } = req.params;
      if (!META_NAME_RE.test(name)) return res.status(404).json({ error: "not found" });
      const file = join(metaDir, "m", name);
      if (!existsSync(file)) return res.status(404).json({ error: "not found" });
      res.setHeader("content-type", META_TYPES[name.split(".").pop()]);
      res.setHeader("cache-control", "public, max-age=31536000, immutable");
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("cross-origin-resource-policy", "cross-origin"); // wallets and explorers embed these
      res.sendFile(file);
    });
  }

  // Metadata upload → self-hosted files + Pages deploy (DESIGN §11.3). Image arrives as a data URL
  // (≤ 2 MB, magic bytes checked, EXIF stripped); text fields are plain text with hard caps. The
  // rate limit is taken before the body is parsed (cheapest point to stop a flood) and refunded
  // when validation rejects the request, so a typo never costs one of the five attempts.
  app.post("/api/upload", limits.upload, uploadJson, wrap(async (req, res) => {
    const ip = req.ip;
    let fields, image;
    try { fields = uploadFields(req.body); image = imageFromDataUrl(req.body?.image, { maxBytes: LIMITS.imageBytes }); }
    catch (e) { limits.upload.limiter.refund(ip); return res.status(400).json({ error: e.message }); }
    if (!metahost) { limits.upload.limiter.refund(ip); return res.status(503).json({ error: "metadata host not configured" }); }
    let r;
    try {
      r = await metahost.publish({ ...fields, imageBytes: image.bytes, imageType: image.type }, { ip });
    } catch (e) {
      if (e instanceof QuotaError) { limits.upload.limiter.refund(ip); res.setHeader("retry-after", String(e.retryAfter)); return res.status(429).json({ error: e.message, retryAfter: e.retryAfter }); }
      // The files are on disk and ride along with the next successful deploy, so a retry is cheap.
      res.setHeader("retry-after", "30");
      return res.status(502).json({ error: `metadata publish failed: ${String(e.message ?? e).slice(0, 300)}`, retryAfter: 30, hint: "your files are saved; retry in about 30 s and they will be published with the next deploy" });
    }
    res.json({ metadataUri: r.metadataUri, imageUri: r.imageUri, metadata: r.meta });
  }));

  // JSON-RPC proxy: only what the browser needs to build, simulate, send and confirm its own
  // transactions, on the RPC's own "proxy" lane, with per-method parameter rules (key counts,
  // no parsed token scans, only pump transactions relayed) and a bounded relayed answer.
  app.post("/api/rpc", limits.rpc, wrap(async (req, res) => {
    const body = req.body;
    const calls = Array.isArray(body) ? body : [body];
    if (!calls.length || calls.length > RPC_MAX_BATCH) return res.status(400).json({ error: `bad batch (at most ${RPC_MAX_BATCH} calls)` });
    const denied = calls.find((c) => !c || typeof c.method !== "string" || !RPC_ALLOW.has(c.method));
    if (denied) return res.status(403).json({ error: `method not allowed: ${denied?.method ?? "?"}` });
    for (const c of calls) { const err = rpcParamsError(c.method, c.params); if (err) return res.status(403).json({ error: err }); }
    // a Jupiter swap (the quick trade's route for coins priced in a listed asset) only when Jupiter routing is on and the
    // swap passes through a pump program; the tables every swap of the request needs are read in one call
    const jups = [];
    for (const c of calls) {
      if (c.method !== "sendTransaction" && c.method !== "simulateTransaction") continue;
      const enc = c.params?.[1]?.encoding === "base58" ? "base58" : "base64";
      if (relayKind(c.params[0], enc) !== "jupiter") continue;
      const info = jupiter ? jupiterLookups(c.params[0], enc) : null;
      if (!info) return res.status(403).json({ error: `${c.method}: only pump.fun transactions are relayed` });
      jups.push({ c, enc, info });
    }
    if (jups.length) {
      const keys = [...new Set(jups.flatMap((j) => j.info.tables))];
      let found;
      try { found = new Map(keys.length ? (await lookupTables(keys)).map((a, i) => [keys[i], a]) : []); }
      catch (e) { return res.status(502).json({ error: `rpc unreachable: ${e.message}` }); }
      const tablesOf = async (ks) => ks.map((k) => found.get(k) ?? null);
      for (const { c, enc } of jups) if (!(await jupiterTouchesPump(c.params[0], enc, tablesOf))) return res.status(403).json({ error: `${c.method}: only pump.fun transactions are relayed` });
    }
    try {
      const r = await rpc.proxy(body);
      res.status(r.status === 429 ? 429 : 200).type("application/json").send(r.text);
    } catch (e) { res.status(502).json({ error: `rpc unreachable: ${e.message}` }); }
  }));

  // ---- Jupiter /build for the quick trade (lib/jupiter.mjs): swaps between SOL and a coin this index tracks, nothing else.
  app.get("/api/jup/status", (_req, res) => res.json({ enabled: !!jupiter }));
  // `limits.jup` (on top of the API read every GET counts as): one client cannot keep Jupiter's shared queue full.
  app.get("/api/jup/build", limits.jup, wrap(async (req, res) => {
    if (!jupiter) return res.status(503).json({ error: "Jupiter routing is off on this server (JUPITER=0)" });
    const q = req.query;
    const inputMint = String(q.inputMint ?? ""), outputMint = String(q.outputMint ?? ""), taker = String(q.taker ?? ""), amount = String(q.amount ?? "");
    if (![inputMint, outputMint].every((m) => m === SOL_MINT || isMint(m)) || !isMint(taker) || taker === SOL_MINT) return res.status(400).json({ error: "invalid mint or taker" });
    if ((inputMint === SOL_MINT) === (outputMint === SOL_MINT)) return res.status(400).json({ error: "one side must be SOL" });
    const coin = inputMint === SOL_MINT ? outputMint : inputMint;
    if (!model.get(coin)) return res.status(404).json({ error: "not a coin this index tracks" });
    if (!/^[1-9]\d{0,19}$/.test(amount)) return res.status(400).json({ error: "amount must be a positive integer in base units" });
    const slippageBps = Number.parseInt(String(q.slippageBps ?? ""), 10);
    if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5_000) return res.status(400).json({ error: "slippageBps must be 1..5000" });
    // A browser that dropped the quote (a newer amount, a closed widget) frees its place: Jupiter is not asked for it.
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableFinished) gone.abort(); });
    try {
      const body = await jupiter.build({ inputMint, outputMint, amount, taker, slippageBps }, { signal: gone.signal });
      // its tables, as Jupiter listed them: the relay then needs no chain read for the swap the browser builds from it
      for (const [k, addrs] of Object.entries(body.addressesByLookupTableAddress ?? {})) {
        if (isMint(k) && Array.isArray(addrs) && addrs.length <= 256 && addrs.every((a) => typeof a === "string")) rememberTable(k, addrs);
      }
      res.setHeader("cache-control", "no-store");
      res.json(body);
    } catch (e) {
      if (gone.signal.aborted) return;
      if (e instanceof JupiterError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  }));

  app.use("/v1", v1.router);
  app.use("/api", (_req, res) => res.status(404).json({ error: "not found" }));

  // Production: the built web app from the same origin. Hashed assets are immutable; index.html is
  // revalidated every time and sent with the SPA CSP (and the nonce for its inline theme snippet);
  // /embed/* is the same page with a CSP any site may frame (DESIGN §12), every other path is unframeable.
  const indexFile = distDir ? join(distDir, "index.html") : null;
  if (indexFile && existsSync(indexFile)) {
    let html = { text: null, mtimeMs: 0 };
    const indexHtml = () => { const st = statSync(indexFile); if (st.mtimeMs !== html.mtimeMs) html = { text: readFileSync(indexFile, "utf8"), mtimeMs: st.mtimeMs }; return html.text; };
    // Link previews: a coin link (/c/<mint>, /map?focus=<mint>) carries that coin's own og:/twitter:
    // tags (lib/og.mjs), since crawlers read only this HTML. An unknown mint, a renderer that is not
    // there or a build without the markers keeps the static block. sendSpaHtml's `no-cache` already
    // keeps the edge from storing one coin's page for another.
    const sendIndex = async (req, res) => {
      let html = indexHtml();
      const mint = cardMintFor(req);
      if (mint) {
        try {
          const lib = await cardLib();
          // cardDataAsync (sliced) when the renderer has it; an injected test renderer may only have cardData
          const data = lib ? await (lib.cardDataAsync ?? lib.cardData)(model, mint, { now: now() }) : null;
          if (data) html = injectOg(html, ogTags(data, { publicUrl, path: req.originalUrl, now: now() }));
        } catch (e) { log.warn?.(`og ${mint}: ${String(e?.message ?? e).slice(0, 200)}`); }
      }
      sendSpaHtml(res, html, { pagesDomain, extraConnect: cspConnect, embed: isEmbedPath(req.path) });
    };
    app.get("/", wrap(sendIndex));
    app.use(express.static(distDir, { index: false, fallthrough: true, setHeaders: (res, p) => {
      if (p.includes(`${join(distDir, "assets")}${sep}`)) res.setHeader("cache-control", "public, max-age=31536000, immutable");
      else res.setHeader("cache-control", "public, max-age=3600");
    } }));
    app.get(/^(?!\/(api|v1)(\/|$)).*/, wrap((req, res) => (req.path.includes(".") ? res.status(404).type("text").send("not found") : sendIndex(req, res))));
    log.info?.(`serving ${distDir}`);
  }

  app.use((err, _req, res, _next) => {
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "invalid JSON body" });
    if (err?.type === "entity.too.large") return res.status(413).json({ error: `body too large (limit ${err.limit ? `${Math.round(err.limit / 1024)} KB` : BODY_LIMIT})` });
    if (err?.type === "charset.unsupported" || err?.type === "encoding.unsupported") return res.status(415).json({ error: "unsupported body encoding" });
    log.error?.(`api: ${err?.stack ?? err}`);
    res.status(500).json({ error: String(err?.message ?? err).slice(0, 200) });
  });
  return app;
}
