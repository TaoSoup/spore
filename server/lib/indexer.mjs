// The indexer: backfill (once, resumable), live log subscription, refresh loop (DESIGN §6).
//
// Shape of the work:
//   backfill  getProgramAccounts per depth (and per listed quote asset) → resolve each curve's mint → walk ancestors → mint data
//   live      CreateEvent / TradeEvent / CompleteEvent (+ pump-amm Buy/SellEvent for graduated coins)
//   refresh   hot coins every tick, the whole set on a rolling schedule, SOL price every minute
//   gate      TREND_GATE (lib/trend-gate.mjs): plain SOL launches are dropped from the tree, watched, and the ones real
//             buyers bought are promoted (at most TREND_GATE_PER_HOUR an hour, the most counted buyers first when the
//             hour is full) as Discover-only coins: everything but the map has them until they are a parent (model.mapHidden)
// All RPC traffic shares one budget (rpc.mjs), so the backfill never starves the live path.
import { TrendGate } from "./trend-gate.mjs";
import { TrendRejudge } from "./trend-rejudge.mjs";
import { MissedCoins } from "./missed-coins.mjs";
import { AgeProbe } from "./age-probe.mjs";
import { USDC_MINT, PUMP_SDK, PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, GLOBAL_PDA, QUOTE_CONTROL_PDA, PublicKey, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, NATIVE_MINT,
  bondingCurvePda, canonicalPumpPoolPdaWithQuote, normalizeQuoteMint, feeSharingConfigPda, metaplexPda, pk, b58 } from "./sdk.mjs";
import { BONDING_CURVE_DISCRIMINATOR, decodeCurve, decodeEvent, decodeMint, decodeMetaplex, decodePool, decodeShares, decodeTokenAccount, eventsInLogs, plain } from "./decode.mjs";
import { LogsSubscriber } from "./live.mjs";
import { curvePriceQuote, poolPriceQuote, units } from "./pricing.mjs";
import { runSliced } from "./sliced.mjs";

const nowS = () => Math.floor(Date.now() / 1000);
const SOL_MINT = NATIVE_MINT.toBase58(); // encoded once: toBase58() is a base58 encode per call
const USDC_MINT_STR = String(USDC_MINT);
/** Programs whose events the live subscription acts on; a CPI into another program cannot inject events. */
export const LIVE_EVENT_PROGRAMS = new Set([PUMP_PROGRAM_ID.toBase58(), PUMP_AMM_PROGRAM_ID.toBase58()]);
/** What the pool stream acts on: a transaction that also touches a curve reaches the curve stream too, which takes the curve's events. */
export const POOL_EVENT_PROGRAMS = new Set([PUMP_AMM_PROGRAM_ID.toBase58()]);
/** A frame without this carries no event (a failed transaction, or one that emitted nothing): not parsed. */
const EVENT_MARK = "Program data: ";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
const DEPTH_OFFSET = 141; // BondingCurve.depth (DESIGN §2)
const QUOTE_MINT_OFFSET = 83; // BondingCurve.quote_mint (measured on live curves: a coin quoted in $gmonad, $gmonad quoted in MON)
// The slice of a BondingCurve the asset walk reads, from offset 32: real_quote_reserves u64 at 0, `complete` at 16
// (48), quote_mint at 51..83 (83..115), depth at 109 (141). A staged row that holds only this slice (no discriminator
// in front) gets its full account fetched before it is resolved.
const CURVE_SLICE_OFFSET = 32, CURVE_SLICE_LEN = 110;
// A curve created after quote_mint was added and before depth was keeps that shorter account, one size per program
// upgrade in between (the pump SDK's decodeBondingCurve lists them): 115 (quote_mint), 124 (creator_fee_bps and
// can_edit_creator_fee), 125 (is_holder_reward), 141 (creator_fee and protocol_fees); depth (142+) is 0, the decoder's
// default. Its slice ends early, so a slice only has to reach the end of the quote mint. The walk used to drop them
// all (Nov 13 2026: 7,593 coins quoted in PUMP were 125 bytes, $baton among them, and 63k quoted in USDC 115 bytes),
// so a listed asset that is itself a coin quoted in another one was drawn as a root.
const SHORT_CURVE_SIZES = [115, 124, 125, 141];
const QUOTE_SLICE_END = QUOTE_MINT_OFFSET + 32 - CURVE_SLICE_OFFSET;
/** Failed calls in a row after which the short-curve scan leaves the rest to the next start. */
const SHORT_SCAN_FAILS = 5;
/** The longest a staging transaction holds the event loop (#stageCurves). */
const STAGE_SLICE_MS = 8;
const ZERO_KEY_HEX = "0".repeat(64);
const ZERO_KEY = new PublicKey(Buffer.alloc(32)).toBase58(); // an empty whitelist slot reads as this key
const sliceCurve = (buf) => {
  const q = buf.subarray(QUOTE_MINT_OFFSET - CURVE_SLICE_OFFSET, QUOTE_SLICE_END), d = DEPTH_OFFSET - CURVE_SLICE_OFFSET;
  return { rq: Number(buf.readBigUInt64LE(0)), complete: buf[48 - CURVE_SLICE_OFFSET] === 1, quoteMint: q.toString("hex") === ZERO_KEY_HEX ? null : new PublicKey(q).toBase58(), depth: buf.length > d ? buf[d] : 0 };
};
/** Whether a staged row's data is the asset walk's slice rather than a whole account (which starts with the discriminator). */
const isSlice = (data) => !Buffer.from(data, "base64").subarray(0, 8).equals(BONDING_CURVE_DISCRIMINATOR);
/** Full re-scan of a depth (getProgramAccountsV2 on Helius walks the whole pump key space, ~8 min per depth); the live stream covers the rest. */
const BACKFILL_RESCAN_S = 7 * 24 * 3600;
/** Listed-asset scans cost the same full walk each; the live stream adds their new coins, so a month between walks. */
const ASSET_RESCAN_S = 30 * 24 * 3600;
const SHARES_TTL_S = 6 * 3600;
// A quote mint whose bonding-curve PDA the chain answered as no pump curve (no account, another owner, bytes that do
// not decode) is not asked about again by ensureAncestors for this long. Coins quoted in assets that are not in
// QuoteControl (tokenized stocks, TSLA, META, ...: 13 on the local index, Nov 11 2026) keep those mints missing for
// good, and every live spawn under a new parent used to ask for all of them again, in each round.
export const NOT_CURVE_TTL_MS = 30 * 60_000;
// On-demand lookups (/api/coin, eligibility) remember whether a mint is a pump coin for this long,
// so a stream of requests for the same mint costs one RPC round, not one per request.
const FETCH_CACHE_MS = 60_000;
const FETCH_CACHE_MAX = 2_000;
// A coin younger than this gets its fee-sharing config re-read on every refresh: a spawn through
// Spore writes the config in (or right after) the create transaction, and the "ours" flag depends on it.
const YOUNG_S = 30 * 60;
// A migrated pool that prices other coins (the quote mint of tracked children) is re-read once per this
// window instead of once per full pass, so a child's chain price does not trail its parent's pool.
const PRICING_POOL_MS = 4 * 60_000;
// A coin that completed its curve and is not seen migrated yet is watched (#expectPool): re-read every tick for at
// most this long, and at most this many at once (a handful graduate at a time; 5 of 581k coins sat complete and not
// migrated on Nov 19 2026), the oldest dropped first. The rolling pass picks up any it lets go.
export const GRADUATING_MS = 30 * 60_000;
export const GRADUATING_MAX = 200;
// Mint records (name, symbol and the metadata uri that leads to a coin's logo). resolveOne stores only the
// token program, so every resolved backfill batch reads its own mints at once; the catch-up reads the ones
// stored before that (or whose batch read failed): a bounded slice soon after boot and every 10 min after,
// on the main lane like the rest. A mint read without a uri is tried again once a day, not every run.
export const MINT_CATCHUP_FIRST_MS = 60_000;
export const MINT_CATCHUP_MS = 10 * 60_000;
export const MINT_CATCHUP_MAX = 2_000;
const MINT_URI_RETRY_S = 24 * 3600;
// The rolling refresh's place in model.tracked(), kept across restarts (backfill_state): a full pass takes
// hours on a big index, and a cursor back at 0 on every boot left the tail of the list never refreshed.
export const REFRESH_CURSOR_KEY = "refresh:cursor";
// Map stream (DESIGN §11.5): a `pair` is announced at most once per mint within this window (the
// create path and the enrich path both try), and `mapdelta` batches are flushed on this timer with
// at most this many entries each (largest locked value first; the rest carry over).
export const PAIR_DEDUPE_MS = 60_000;
export const MAPDELTA_MS = 3_000;
export const MAPDELTA_MAX = 500;
// Listed quote mints with a CoinGecko id: trees rooted in a coin quoted in one of these get USD
// (and SOL) prices. PUMP is the common case; tokenized stocks have no public price feed here.
const QUOTE_PRICE_IDS = { pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn: "pump-fun" };
// Every other listed quote (tokenized stocks, CARDS, WBTC, ...) is priced from Jupiter's public price
// API, at most 50 mints per call, calls one after another; a price backed by less than this much
// liquidity is ignored (thin pools quote anything). CoinGecko's mints above are never overwritten.
export const JUP_PRICE = "https://lite-api.jup.ag/price/v3?ids=";
export const JUP_BATCH = 50;
export const JUP_MIN_LIQ_USD = 5_000;
export const QUOTE_USD_MS = 120_000;
const COINGECKO = `https://api.coingecko.com/api/v3/simple/price?ids=${["solana", ...Object.values(QUOTE_PRICE_IDS)].join(",")}&vs_currencies=usd&include_market_cap=true`;

/** lib/wakeups.mjs DEAD_SOLD / DEAD_SOLD_S (the launch-flow window and its "sold" share, a recorded fact only; not imported: wakeups -> coinrows -> ... is a cycle; a test keeps them equal). */
export const DEAD_SOLD = 0.9, DEAD_SOLD_S = 600;
/** Held passes promoted by one gateRelease while TREND_GATE_PER_MIN is set. */
const RELEASE_MAX = 3;

export class Indexer {
  // #listedQuotes(): the Set, and the whitelist array and QuoteControl object it was built from.
  #listed = null; #listedFrom = [];
  #rjTiming = false; // TREND_REJUDGE: inside a timed rejudge call (a nested promotion is not timed twice)
  constructor({ rpc, model, meta, hub, log = console, opts = {} }) {
    this.rpc = rpc; this.model = model; this.meta = meta; this.hub = hub; this.log = log;
    this.opts = { backfill: true, backfillLimit: Infinity, refreshMs: 30_000, fullRefreshMs: 20 * 60_000, wsUrl: null, wsHelius: null, createdAtProbe: true,
      livePools: true, mintCatchupFirstMs: MINT_CATCHUP_FIRST_MS, mintCatchupMs: MINT_CATCHUP_MS, mintCatchupMax: MINT_CATCHUP_MAX, stageSliceMs: STAGE_SLICE_MS, ...opts };
    this.live = null; this.livePools = null; this.launchLog = opts.launchLog ?? null; this.timers = [];
    // TREND_GATE (lib/trend-gate.mjs): plain SOL launches onCreate drops are watched for their first minutes; a pass is
    // recorded (table trend_gate) and, with mode "on", the launch is inserted into the tree with the trades it drew.
    const tg = opts.trendGate ?? null;
    this.gateMode = tg?.mode === "on" || tg?.mode === "shadow" ? tg.mode : "off";
    this.gatePerHour = tg?.perHour ?? 60; this.gatePromoted = [];
    // At most `perMin` promotions in any 60 s (TREND_GATE_PER_MIN, 0 = no such rule): what protects the event loop in a
    // burst, so the hour's cap can be high and a pass seldom waits; `releaseMs`: how often the held ones are looked at.
    // TREND_EARLY (#early): a watched launch at `mcap` or more with `buyers` late buyers is let in before it passes, for the New list alone
    const te = tg?.early ?? null;
    this.earlyMode = this.gateMode === "on" && (te?.mode === "on" || te?.mode === "shadow") ? te.mode : "off";
    this.earlyCfg = { mcap: te?.mcap ?? 4000, buyers: te?.buyers ?? 5, perMin: te?.perMin ?? 15, perHour: te?.perHour ?? 300 };
    this.unconfirmed = new Map(); // mint → a confirmation sqlite refused, written again by confirmRetry
    this.earlyAt = []; this.earlyCounts = { let: 0, confirmed: 0, waited: 0 };
    this.gatePerMin = Math.max(0, Number(tg?.perMin ?? 0) || 0); this.gateReleaseMs = Math.max(250, Number(tg?.releaseMs ?? 15_000) || 15_000);
    // When the hour's promotions are spent, a pass waits up to `holdS` (TREND_GATE_HOLD_S; 0 = first come, the rest capped)
    // in `gateHeld` (mint -> { c, why, mcapUsd, heldAt }), its trades still kept; as the hour frees room the passes with the
    // most counted buyers go first, and one still waiting after holdS is recorded capped. Under the cap nothing waits.
    this.gateHoldS = Math.max(0, Number(tg?.holdS ?? 0) || 0); this.gateHeld = new Map(); this.gateHeldMax = 1_000;
    // tree: a pass whose coin had already joined the tree another way (a child launched in it pulls it in): no slot used
    this.gateCounts = { promoted: 0, capped: 0, tree: 0, held: 0, released: 0, expired: 0 }; // since start (health)
    this.gateTotals = null; // all time per outcome, read once from trend_gate then counted on (health)
    this.wordBursts = opts.wordBursts ?? null; // lib/word-bursts.mjs: every launch's name stems, for BURST_LINKS
    this.waves = opts.waves ?? null; // lib/launch-ring.mjs: every launch of 24 h and its name features (the name counts)
    this.storyEvents = opts.storyEvents ?? null; // lib/story-events.mjs (STORY_EVENTS=shadow): every launch's subject words, recorded only
    this.readAll = opts.readAll ?? null; // lib/read-all.mjs (READ_ALL=shadow|on): every launch's metadata JSON read at once, kept in coin_file
    // onExpire: STORY_INDEX's outcome rows (a watch that ended without a pass); nothing when it is off
    this.gate = this.gateMode === "off" ? null : new TrendGate({ cfg: tg?.cfg ?? {}, onPass: (c, why) => this.#gatePass(c, why), onExpire: (c, why) => this.#gateExpired(c, why) }); this.stopped = false;
    // TREND_REJUDGE (lib/trend-rejudge.mjs; needs TREND_GATE=on): a provisional coin past the gate's window, and a launch the
    // gate dropped (remembered, bounded), judged again on the gate's own bar over a rolling episode; shadow counts, on enters
    const rj = tg?.rejudge ?? null;
    this.rejudge = this.gateMode === "on" && (rj?.mode === "shadow" || rj?.mode === "on")
      ? new TrendRejudge({ mode: rj.mode, cfg: this.gate.cfg, mints: rj.mints, episodes: rj.episodes, maxTrades: rj.maxTrades, idleS: rj.idleS, maxKept: rj.maxKept, liveSpray: this.gate.firstBuys, now: opts.rejudgeNow ?? Date.now,
        onPass: (c, why, launch) => this.#rejudgePass(c, why, launch) })
      : null;
    // MISSED_COINS (lib/missed-coins.mjs): trades of coins the model never learned (launched in a stream gap) are queued and,
    // with "on", added through fetchCoin on this indexer's own RPC (the free lane), one at a time on a timer of their own.
    const mc = opts.missedCoins ?? null;
    this.missed = mc && (mc.mode === "on" || mc.mode === "shadow") ? new MissedCoins({ mode: mc.mode, roots: this.gateMode === "on", cfg: mc.cfg ?? {}, log: this.log, now: opts.missedNow ?? Date.now,
      resolve: mc.mode === "on" ? (q) => this.#resolveMissed(q) : null,
      extraGaps: () => [...(mc.gaps ?? []), ...(this.model.tradeFill?.gaps?.gaps ?? []).map((g) => [g.from, g.to])],
      store: { get: () => this.model.db?.kvGet?.("missedCoins", null) ?? null, set: (v) => this.model.db?.kvSet?.("missedCoins", v) },
      verdicts: { get: () => this.model.db?.kvGet?.("missedVerdicts", null) ?? null, set: (v) => this.model.db?.kvSet?.("missedVerdicts", v) } }) : null;
    // AGE_PROBE (lib/age-probe.mjs): a tracked coin with no createdAt that trades, or joins the tree after start-up, gets one
    // deep look-up of its curve's oldest signature on this indexer's own RPC (the free lane), its pages counted in the
    // missed-coin look-up's daily page budget (#deepPages), stopping `opts.ageProbe.reserve` pages short of it (default a
    // quarter: those stay the missed-coin look-up's). Off unless `opts.ageProbe.mode` is "on".
    const ap = opts.ageProbe ?? null;
    this.ages = ap?.mode === "on" ? new AgeProbe({ cfg: { maxPages: ap.pages ?? opts.ageProbePages, perMin: ap.perMin }, log: this.log, now: opts.ageNow ?? Date.now,
      probe: (curve, o) => this.probeCreated(curve, { rpc: this.rpc, ...o }), get: (m) => this.model.get(m),
      budget: () => { const P = this.#deepPages(), daily = this.#deepDaily(), reserve = this.#ageReserve(); return { day: P.day, left: Math.max(0, daily - reserve - P.n), daily, reserve }; }, spend: () => this.#deepSpend(),
      store: (m, r) => this.#ageStore(m, r) }) : null;
    this.globalRaw = null; this.quoteControlRaw = null; this.globalAt = 0;
    // `cursor` comes back from the db on the first refresh with a non-empty list (#restoreCursor).
    this.hot = new Set(); this.cursor = 0; this.cursorRestored = false; this.pricingCursor = 0; this.refreshing = false;
    // A mint run in flight (#mintLane): catchUpMintInfo, or a whole-index read (ensureAllMintInfo) the catch-up would only
    // duplicate; `mintRun` settles when it ends.
    this.mintCatchingUp = false; this.mintRun = null;
    this.fetchCache = new Map(); // mint → { at, found } for fetchCoin
    this.notCurve = new Map();   // quote mint → when the chain said it is no pump curve (ensureAncestors, NOT_CURVE_TTL_MS)
    this.pairSent = new Map();   // mint → when its `pair` event went out (dedupe)
    this.assetScanning = false;  // the asset walk (scanAssetQuotes) in flight
    this.poolStats = { events: 0, tracked: 0, trades: 0 }; // pump-amm Buy/SellEvents seen, of tracked pools, stored as new trades (health)
    // Coins that completed their curve, not seen migrated: mint → { pool, at } (the canonical pool their migration
    // creates), and that pool → mint until a pool event adopts it (#expectPool, #adoptPool).
    this.graduating = new Map(); this.poolsExpected = new Map();
    // Both maps live in memory only: a restart (or a stream gap that took the CompleteEvent) leaves a completed coin
    // unexpected until the rolling pass reaches it, often after its migration. The first tick, and the first after
    // each curve-stream (re)connect, expects every tracked coin complete and not migrated (#expectPool; 5 of 581k).
    this.expectSweep = true;
    this.state = { phase: "idle", backfillStartedAt: null, backfillDoneAt: null, lastRefreshAt: null, lastError: null, created: { probed: 0, found: 0 }, map: { pairs: 0, deltas: 0, deltaEntries: 0 },
      mints: { batchRead: 0, batchFailed: 0, catchUpRuns: 0, catchUpRead: 0, unread: null, lastCatchUpAt: null } };
  }

  // ---------------------------------------------------------------- lifecycle
  async start() {
    await this.loadGlobal();
    // Two streams (live.mjs): the curve program's, and pump-amm's for the pools graduated coins trade on. A pool trade
    // does not mention the curve program, so the first stream alone saw one only inside a transaction that also touched
    // a curve (measured 2026-11-15: $DTC, 519 pool transactions in 24 h, 1 trade stored). The curve stream keeps acting
    // on the pool events it happens to see, whatever the pool stream's state (an open socket proves no delivery): both
    // number a transaction's events the same way, so a trade both deliver is one row (sig, mint, idx) and one
    // announcement. The pool stream leaves the curve's events alone.
    // The trade gap fill (lib/trade-fill.mjs), when the server runs one, hears of every stretch a stream delivered
    // nothing (a reconnect; since the last process was alive, for the first socket) and reads those trades back later.
    const fill = this.model.tradeFill;
    const gaps = fill ? { resumeAt: fill.resumeAt, onGap: (a, b) => fill.addGap(a, b) } : {};
    // WS_HELIUS (cfg.wsHelius): the curve stream on the metered socket within its data budget, kept in kv across restarts.
    const wh = this.opts.wsHelius;
    const metered = wh ? { wsUrl: wh.url, fallbackUrl: this.opts.wsUrl, budgetBytes: wh.budgetBytes, meteredBytes: Number(this.model.db?.kvGet?.("wsMetered", null)?.bytes) || 0 } : { wsUrl: this.opts.wsUrl };
    this.live = new LogsSubscriber({ ...metered, programId: PUMP_PROGRAM_ID.toBase58(), log: this.log, mustInclude: EVENT_MARK, ...this.curveGaps(),
      onLogs: (n) => this.onLogs(n), onConnect: () => { this.expectSweep = true; this.refresh({ reason: "reconnect" }).catch(() => {}); } }).start();
    if (this.opts.livePools) this.livePools = new LogsSubscriber({ wsUrl: this.opts.wsUrl, programId: PUMP_AMM_PROGRAM_ID.toBase58(), name: "live (pools)", log: this.log, mustInclude: EVENT_MARK, ...gaps,
      onLogs: (n) => this.onLogs(n, POOL_EVENT_PROGRAMS) }).start();
    if (wh) this.timers.push(setInterval(() => { try { const m = this.model.db?.kvGet?.("wsMetered", null); this.model.db?.kvSet?.("wsMetered", { since: m?.since ?? Date.now(), bytes: this.live.meteredBytes, at: Date.now() }); } catch (e) { this.log.warn(`wsMetered: ${e.message}`); } }, 60_000));
    this.refreshSolUsd().catch(() => {});
    this.timers.push(setInterval(() => this.refreshSolUsd().catch(() => {}), 60_000));
    if (this.gate) this.timers.push(setInterval(() => { this.gate.sweep(); this.confirmRetry(); this.rejudge?.sweep(); }, 60_000));
    if (this.gate && this.gateMode === "on" && this.gateHoldS > 0) this.timers.push(setInterval(() => { try { this.gateRelease(); } catch (e) { this.log.warn(`trend gate: release: ${e.message}`); } }, this.gateReleaseMs));
    if (this.wordBursts) this.timers.push(setInterval(() => this.wordBursts.sweep(), 60_000));
    if (this.missed) this.timers.push(setInterval(() => { try { this.missed.tick()?.catch?.(() => {}); } catch (e) { this.log.warn(`missed coins: ${e.message}`); } }, this.missed.cfg.drainMs));
    // the age look-up starts once live: the start-up probe (probeCreatedAt) has had the coins it reads by then
    if (this.ages) this.timers.push(setInterval(() => { if (!this.stopped && this.state.phase === "live") this.ages.tick().catch((e) => this.log.warn(`age probe: ${e.message}`)); }, Math.min(10_000, Math.ceil(60_000 / this.ages.cfg.perMin))));
    this.refreshQuoteUsd().catch(() => {});
    this.timers.push(setInterval(() => this.refreshQuoteUsd().catch(() => {}), QUOTE_USD_MS));
    this.backfillPoolVq().then(() => this.refreshPricingPools()).catch(() => {}); // pool virtual quotes never read, then every pool that prices other coins (biggest families first)
    this.timers.push(setInterval(() => this.refresh({ reason: "tick" }).catch((e) => this.log.warn(`refresh: ${e.message}`)), this.opts.refreshMs));
    this.timers.push(setInterval(() => this.loadGlobal().catch(() => {}), 10 * 60_000));
    this.timers.push(setInterval(() => { try { this.flushMapDelta(); } catch (e) { this.log.warn(`mapdelta: ${e.message}`); } }, MAPDELTA_MS));
    // Mint records stored unread (thousands on a full index): a first slice once the live phase is up, then one per interval.
    // Timers, not awaited, so start() and the backfill never wait on it; clearInterval in stop() clears the timeout too.
    const catchUp = () => this.catchUpMintInfo().catch((e) => this.log.warn(`mints: catch-up: ${e.message}`));
    this.timers.push(setTimeout(catchUp, this.opts.mintCatchupFirstMs), setInterval(catchUp, this.opts.mintCatchupMs));
    if (this.opts.backfill) this.runBackfill().catch((e) => { this.state.lastError = e.message; this.log.error(`backfill failed: ${e.stack ?? e}`); });
    else { this.model.setBackfill({ done: true, ...this.model.db.backfillStats() }); this.state.phase = "live"; }
  }
  stop() { this.stopped = true; this.live?.stop(); this.livePools?.stop(); for (const t of this.timers) clearInterval(t); try { this.missed?.flush(); } catch { /* kept verdicts are a saving only */ } this.#deepSave(); }
  /**
   * The curve stream's gap report: the trade fill's (when the server runs one), the launch ring's (lib/launch-ring.mjs: an
   * hour the stream was silent in is partial in their counts) and the story events' (lib/event-times.mjs: a first coin
   * right after a gap is only a lower bound). Launches come only from this stream, so the pool stream
   * keeps the fill's report alone. Without a fill `resumeAt` is 0 and a first socket reports nothing: the waves count the
   * restart hour as partial anyway.
   */
  curveGaps() {
    const fill = this.model.tradeFill;
    if (!fill && !this.waves && !this.storyEvents && !this.missed) return {};
    return { resumeAt: fill?.resumeAt ?? 0, onGap: (a, b) => { fill?.addGap(a, b); this.waves?.gap(a, b); this.storyEvents?.gap?.(a, b); this.missed?.gap(a, b); } };
  }

  snapshot() { return { ...this.state, backfill: this.model.backfill, rpc: this.rpc.snapshot(), live: this.live?.snapshot() ?? null, livePools: this.livePools ? { ...this.livePools.snapshot(), ...this.poolStats } : null, meta: this.meta?.snapshot?.() ?? this.meta?.stats ?? null, launchLog: this.launchLog?.snapshot() ?? null, trendGate: this.gate ? this.#gateSnapshot() : null, missedCoins: this.missed?.snapshot() ?? null, ageProbe: this.ages?.snapshot() ?? null, trendRejudge: this.rejudge?.snapshot() ?? null }; }
  /** Health's trendGate: the gate's counters, the hourly cap and what waits for it, decisions since start and all time. */
  #gateSnapshot() {
    if (!this.gateTotals) { try { this.gateTotals = this.model.db?.trendGateCounts?.() ?? {}; } catch { this.gateTotals = {}; } }
    return { mode: this.gateMode, perHour: this.gatePerHour, perMin: this.gatePerMin, holdS: this.gateHoldS, promotedLastHour: this.gatePromoted.filter((t) => nowS() - t <= 3600).length, holding: this.gateHeld.size,
      ...(this.earlyMode !== "off" ? { early: { mode: this.earlyMode, ...this.earlyCfg, ...this.earlyCounts, lastHour: this.earlyAt.filter((t) => nowS() - t < 3600).length, provisional: this.gateTotals.early ?? 0 } } : null),
      decided: { ...this.gateCounts }, total: { shadow: this.gateTotals.shadow ?? 0, promoted: this.gateTotals.promoted ?? 0, capped: this.gateTotals.capped ?? 0, tree: this.gateTotals.tree ?? 0 }, ...this.gate.snapshot() };
  }

  // ---------------------------------------------------------------- map stream (DESIGN §11.5)
  /**
   * `pair`: a coin with a tracked parent, both as map nodes, so an open map can add the child (and
   * the root when it is not drawn yet). Sent in both listing modes; at most once per mint per
   * `PAIR_DEDUPE_MS`, since the create path tries before and after the parent chain is pulled.
   * Returns true when an event went out.
   */
  announcePair(mint) {
    const c = this.model.get(mint);
    if (!c || !c.tracked || !c.quoteMint) return false;
    if (c.depth < 1 && c.quoteMint === SOL_MINT) return false;
    // A coin quoted in a listed asset (depth 0 on chain): its family top is the asset's bubble, unless the asset is a
    // tracked coin itself ($baton, $pill: quoted in PUMP), which is then the parent node, hung under its own asset.
    const q = this.model.get(c.quoteMint);
    const underAsset = c.depth < 1 && !q?.tracked;
    const p = underAsset ? null : q;
    if (!underAsset && (!p || !p.tracked)) return false;
    const at = this.pairSent.get(mint);
    if (at != null && Date.now() - at < PAIR_DEDUPE_MS) return false;
    this.pairSent.set(mint, Date.now());
    if (this.pairSent.size > 5_000) for (const [m, t] of this.pairSent) { if (Date.now() - t >= PAIR_DEDUPE_MS) this.pairSent.delete(m); if (this.pairSent.size <= 2_500) break; }
    this.state.map.pairs++;
    // `parentMint` on both halves, as on a `since=` node, so a client that does not hold the parent yet can hang it under its own parent instead of drawing it as a root.
    const parent = underAsset ? { ...this.model.assetMapRef(c.quoteMint), parentMint: null } : { ...this.model.mapRef(p, true), parentMint: p.quoteMint && p.quoteMint !== SOL_MINT ? p.quoteMint : null };
    this.hub?.emit("pair", { coin: { ...this.model.mapRef(c, true), parentMint: c.quoteMint }, parent });
    return true;
  }
  /**
   * `mapdelta`: the coins whose map node changed since the last flush (trades, refresh ticks,
   * completes, a resolved name or logo), with the numbers and labels a bubble shows. Only sent when
   * something changed; capped at `MAPDELTA_MAX` entries, largest locked value first, the rest wait
   * for the next flush. Returns the payload (null when nothing changed).
   */
  flushMapDelta() {
    const mints = this.model.takeDirty();
    if (!mints.length) return null;
    const entries = [];
    for (const mint of mints) {
      const c = this.model.get(mint);
      if (!c || !c.tracked || this.model.mapHidden?.(mint)) continue; // a Discover-only coin is no map node
      const r = this.model.mapRef(c, true);
      entries.push({ mint, mcapUsd: r.mcapUsd, mcapCapUsd: r.mcapCapUsd ?? null, lockedUsd: r.lockedUsd, children: r.children, descendants: r.descendants, migrated: r.migrated, name: r.name, symbol: r.symbol, image: r.image });
    }
    if (!entries.length) return null;
    entries.sort((a, b) => (b.lockedUsd ?? -1) - (a.lockedUsd ?? -1));
    if (entries.length > MAPDELTA_MAX) this.model.requeueDirty(entries.splice(MAPDELTA_MAX).map((e) => e.mint));
    const payload = { at: Date.now(), updated: entries };
    this.state.map.deltas++; this.state.map.deltaEntries += entries.length;
    this.hub?.emit("mapdelta", payload);
    return payload;
  }

  /** pump `Global` + `QuoteControl`, kept raw (BN) for the SDK's admission math and plain for the API. */
  async loadGlobal() {
    const [g, qc] = await this.rpc.getMultipleAccounts([GLOBAL_PDA.toBase58(), QUOTE_CONTROL_PDA.toBase58()]);
    if (!g) throw new Error("pump Global account not found");
    this.globalRaw = PUMP_SDK.decodeGlobal({ ...g, owner: pk(g.owner) });
    this.quoteControlRaw = qc ? PUMP_SDK.decodeQuoteControl({ ...qc, owner: pk(qc.owner) }) : null;
    this.globalAt = Date.now();
    const p = plain(this.globalRaw);
    this.model.setGlobal({ maxCurveDepth: p.maxCurveDepth, createV2Enabled: p.createV2Enabled, initialRealTokenReserves: p.initialRealTokenReserves, initialVirtualTokenReserves: p.initialVirtualTokenReserves, initialVirtualSolReserves: p.initialVirtualSolReserves, tokenTotalSupply: p.tokenTotalSupply, whitelistedQuoteMints: p.whitelistedQuoteMints, creatorFeeConfigurable: p.creatorFeeConfigurable, maxConfigurableCreatorFeeBps: p.maxConfigurableCreatorFeeBps, isHolderRewardEnabled: p.isHolderRewardEnabled, quoteControlMints: this.quoteControlRaw ? this.quoteControlRaw.mints.length : 0 });
  }

  async refreshSolUsd() {
    try {
      const r = await fetch(COINGECKO, { signal: AbortSignal.timeout(6_000) });
      if (r.ok) {
        const j = await r.json();
        if (j?.solana?.usd > 0) this.model.setSolUsd(Number(j.solana.usd));
        for (const [mint, id] of Object.entries(QUOTE_PRICE_IDS)) if (j?.[id]?.usd > 0) this.model.setQuoteUsd(mint, Number(j[id].usd));
        // The asset's circulating market cap (its bubble's mcap; on-chain supply overstates PUMP about x2).
        for (const [mint, id] of Object.entries(QUOTE_PRICE_IDS)) if (j?.[id]?.usd_market_cap > 0) this.model.setQuoteMcap(mint, Number(j[id].usd_market_cap));
      }
    } catch { /* keep the last prices (DESIGN §6.3) */ }
  }

  /**
   * USD prices of the listed quote mints CoinGecko does not cover (the keys of assetFamilies() that are
   * not SOL, not USDC, not a coin we track and not a CoinGecko mint), from Jupiter in batches of 50,
   * sequential, 6 s each. Accepted: usdPrice > 0 with liquidity absent or >= JUP_MIN_LIQ_USD. Written
   * with one setQuoteUsdMany (one bump); a failed batch keeps the last values. Returns the accepted map.
   */
  async refreshQuoteUsd({ fetchImpl = this.opts.fetch ?? fetch } = {}) {
    const skip = new Set([SOL_MINT, USDC_MINT_STR, ...Object.keys(QUOTE_PRICE_IDS)]);
    const mints = [...this.model.assetFamilies().keys()].filter((m) => !skip.has(m) && !this.model.get(m)?.tracked);
    const got = {};
    for (const batch of chunks(mints, JUP_BATCH)) {
      try {
        const r = await fetchImpl(JUP_PRICE + batch.join(","), { signal: AbortSignal.timeout(6_000) });
        if (!r.ok) continue;
        const j = await r.json();
        for (const m of batch) {
          // A Token-2022 ScaledUiAmount mint (tokenized stocks, pre-IPO tokens): usdPrice is per scaled UI unit, while every
          // quote price here is per raw amount / 10^decimals, so the prescaled price is the one to use when Jupiter gives it.
          const e = j?.[m]; const pre = Number(e?.scaledUiConfig?.usdPricePrescaled);
          const p = pre > 0 && Number.isFinite(pre) ? pre : Number(e?.usdPrice); const liq = e?.liquidity;
          if (p > 0 && Number.isFinite(p) && (liq == null || Number(liq) >= JUP_MIN_LIQ_USD)) got[m] = p;
        }
      } catch { /* keep the last prices for this batch */ }
    }
    if (Object.keys(got).length) this.model.setQuoteUsdMany(got);
    return got;
  }

  // ---------------------------------------------------------------- backfill
  async runBackfill() {
    const db = this.model.db;
    this.state.phase = "backfill:scan"; this.state.backfillStartedAt = nowS();
    const maxDepth = this.model.global?.maxCurveDepth ?? 0;
    for (let d = 1; d <= maxDepth; d++) {
      const scannedAt = db.backfillGet(`scanned:${d}`, 0);
      if (nowS() - scannedAt < BACKFILL_RESCAN_S) continue;
      const t0 = Date.now();
      const rows = await this.rpc.getProgramAccounts(PUMP_PROGRAM_ID.toBase58(), [
        { memcmp: { offset: 0, bytes: bs58(BONDING_CURVE_DISCRIMINATOR) } },
        { memcmp: { offset: DEPTH_OFFSET, bytes: bs58(Buffer.from([d])) } },
      ]);
      db.transaction(() => {
        for (const { pubkey, account } of rows) {
          let c; try { c = decodeCurve(account.data, pubkey); } catch { continue; }
          db.backfillCurveUpsert({ curve: pubkey, depth: c.depth, quoteMint: c.quoteMint, data: account.data.toString("base64"), graduated: c.complete || c.migrated, rq: Number(BigInt(c.realQuoteReserves)) });
        }
      });
      db.backfillSet(`scanned:${d}`, nowS());
      this.log.info(`backfill: depth ${d}: ${rows.length} curves in ${Date.now() - t0} ms`);
    }
    // Before the resolve: it drains every staged curve first (days on the free RPC with the asset walk's rows).
    await this.scanShortAssetCurves().catch((e) => this.log.warn(`backfill: short curves: ${e.message}`));
    await this.resolveStagedAssets().catch((e) => this.log.warn(`backfill: listed assets: ${e.message}`));
    this.model.setBackfill({ ...db.backfillStats() });

    this.state.phase = "backfill:resolve";
    await this.resolveCurves();
    this.state.phase = "backfill:ancestors";
    await this.ensureAncestors();
    this.state.phase = "backfill:mints";
    await this.ensureAllMintInfo();
    this.model.setBackfill({ done: true, ...db.backfillStats() });
    this.state.backfillDoneAt = nowS();
    this.log.info(`backfill: done (${this.model.backfill.resolved}/${this.model.backfill.total} curves, ${this.model.coins.size} coins)`);
    this.state.phase = "backfill:enrich";
    await this.ensurePools();
    await this.ensureShares();
    if (this.opts.createdAtProbe) await this.probeCreatedAt();
    this.state.phase = "live";
    // Coins quoted in a listed asset (USDC, PUMP, MON, …) are depth 0 on chain, so the depth scans never see
    // them; before this only the ones with a child (found through its ancestor walk) reached the asset's
    // family. One streamed walk of the whole pump key space (~5 min, ASSET_RESCAN_S apart) stages every one of
    // them, after the service is live so the site never waits on it; the live stream adds the new ones between walks.
    await this.scanAssetQuotes().catch((e) => this.log.warn(`backfill: assets: ${e.message}`));
  }

  /**
   * Turns staged curves into coins. A curve stores no mint, so the token accounts the curve owns
   * are listed (Token-2022 first, SPL Token for older coins): the one whose mint is not the quote
   * mint is the coin's mint. Priority: graduated first, then biggest raise, then deepest, so the
   * leaderboard fills with the coins that matter first. `backfillLimit` bounds dev runs. Each batch's
   * coins get their mint records read before the next batch (#readBatchMints), not after the whole
   * backfill drains (days on a full index), so their names and logos show while it runs.
   */
  async resolveCurves() {
    const db = this.model.db;
    const limit = this.opts.backfillLimit;
    const concurrency = Math.max(1, this.rpc.concurrency);
    for (;;) {
      if (this.stopped) return;
      const stats = db.backfillStats();
      if (stats.resolved >= limit) { this.log.info(`backfill: BACKFILL_LIMIT=${limit} reached (${stats.resolved} resolved)`); return; }
      const batch = db.backfillPending(Math.min(50, limit - stats.resolved));
      if (!batch.length) return;
      await this.#fillCurveData(batch);
      let i = 0;
      const stored = [];
      await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, async () => {
        while (i < batch.length && !this.stopped) {
          const row = batch[i++];
          if (!row.data) { db.backfillFail(row.curve, "curve account gone"); continue; }
          try { const mint = await this.resolveOne(row); if (mint) stored.push(mint); } catch (e) { db.backfillFail(row.curve, e.message); this.log.warn(`backfill: ${row.curve}: ${e.message}`); }
        }
      }));
      this.model.setBackfill({ ...db.backfillStats() });
      await this.#readBatchMints(stored);
    }
  }
  /**
   * The mint records of a resolved batch that were never read (and of their quote mints: the parent
   * #resolveByMint just stored for free): one getMultipleAccounts per 100, one Metaplex round for SPL
   * mints, new uris to the metadata fetcher. Never throws: a failed read is logged and left to the
   * catch-up (catchUpMintInfo), so resolveCurves goes on. Returns how many mints were read.
   */
  async #readBatchMints(mints) {
    if (!mints.length || this.stopped) return 0;
    let want = [];
    try {
      want = this.#unreadMints(mints.map((m) => this.model.get(m)).filter(Boolean));
      if (!want.length) return 0;
      await this.#readMints(want, this.rpc);
      this.state.mints.batchRead += want.length;
      return want.length;
    } catch (e) {
      this.state.mints.batchFailed += want.length;
      this.log.warn(`backfill: mint info for ${want.length} mints: ${e.message} (left to the catch-up)`);
      return 0;
    }
  }

  /** Resolves one staged curve into a coin; returns its mint. */
  async resolveOne(row) {
    const db = this.model.db;
    const curve = decodeCurve(Buffer.from(row.data, "base64"), row.curve);
    // Already known (live CreateEvent or a child's quote mint pointed here): no RPC needed.
    const known = this.model.byCurve(row.curve);
    if (known) {
      // A staged curve belongs to the tracked tree: a coin cached untracked (fetchCoin, for /api/coin: one click on
      // a listed asset such as $baton) joins it here, or the row would be resolved while its coin stayed out for good.
      if (!known.tracked) this.model.upsertCoin({ mint: known.mint, tracked: true });
      db.backfillResolve(row.curve, known.mint);
      return known.mint;
    }
    let accounts = await this.rpc.getTokenAccountsByOwner(row.curve, TOKEN_2022_PROGRAM_ID.toBase58());
    if (!accounts.some((a) => a.mint !== curve.quoteMint)) accounts = accounts.concat(await this.rpc.getTokenAccountsByOwner(row.curve, TOKEN_PROGRAM_ID.toBase58()));
    const base = accounts.find((a) => a.mint !== curve.quoteMint);
    if (!base) throw new Error("no base token account on the curve");
    this.model.setMint({ mint: base.mint, tokenProgram: base.tokenProgram });
    this.model.upsertCoin({ mint: base.mint, ...curve, tracked: true });
    db.backfillResolve(row.curve, base.mint);
    // The parent curve is now identified for free: its mint is this coin's quote mint.
    if (curve.quoteMint) this.#resolveByMint(curve.quoteMint);
    return base.mint;
  }
  /** Resolves the staged curve of a known mint (its PDA) without a token-account lookup; false when none is pending. */
  #resolveByMint(mint) {
    const db = this.model.db;
    const key = bondingCurvePda(mint).toBase58();
    const row = db.backfillCurve(key);
    if (!row || row.resolvedAt || row.error) return false;
    // a slice (the asset walk's) has no discriminator to decode: resolveCurves fills it first, resolveOne lands here again
    if (isSlice(row.data)) return false;
    const curve = decodeCurve(Buffer.from(row.data, "base64"), key);
    this.model.upsertCoin({ mint, ...curve, tracked: true });
    db.backfillResolve(key, mint);
    return true;
  }
  /**
   * Listed assets that are pump coins themselves ($baton, quoted in PUMP) and wait as staged curves: their mint is
   * known (the asset's), so each resolves by its PDA at once (#resolveByMint), instead of behind every staged curve
   * (graduated first, then the biggest raise: days on the free RPC). Until it resolves, such an asset is drawn as
   * the top of its own family with no parent, and ensureAncestors never asks for listed mints. A slice is filled
   * first (one call per 100). Then their pools are read when migrated, as ensureAncestors does. Returns the mints.
   */
  async resolveStagedAssets() {
    const db = this.model.db;
    const fam = (await runSliced(this.model.assetFamiliesStep({ shared: true }))).value;
    const want = [];
    let n = 0;
    for (const mint of fam.keys()) {
      if (this.model.get(mint)?.tracked) continue; // an untracked copy (fetchCoin's cache) still resolves: #resolveByMint tracks it
      if ((++n & 15) === 0) await new Promise((r) => setImmediate(r)); // a PDA derivation is ~0.2-0.4 ms
      const row = db.backfillCurve(bondingCurvePda(mint).toBase58());
      if (row && !row.resolvedAt && !row.error) want.push({ mint, row });
    }
    const slices = want.filter((w) => isSlice(w.row.data)).map((w) => w.row);
    if (slices.length) await this.#fillCurveData(slices);
    const out = [];
    for (const { mint } of want) {
      try { if (this.#resolveByMint(mint)) out.push(mint); } catch (e) { this.log.warn(`backfill: listed asset ${mint}: ${e.message}`); }
    }
    if (out.length) {
      this.log.info(`backfill: ${out.length} listed assets resolved by mint (${out.slice(0, 5).map((m) => this.model.nameOf(m).symbol ?? m).join(", ")}${out.length > 5 ? ", …" : ""})`);
      await this.#readBatchMints(out);
      const migrated = out.map((m) => this.model.get(m)).filter((c) => c?.migrated);
      if (migrated.length) await this.ensurePools(migrated);
    }
    return out;
  }
  /**
   * The curves quoted in a listed asset that the asset walk dropped before Nov 13 2026: every account shorter than
   * its slice (SHORT_CURVE_SIZES). One getProgramAccounts per quote mint and size (discriminator, dataSize and
   * quote_mint filters; a few hundred ms each on the public RPC), for the listed mints and the assets coins are
   * quoted in, staged with their whole account. A quote mint whose calls all answered is kept in
   * `scanned:assets-short:quotes`, so a later start asks only for the rest; `scanned:assets-short` ends it for good
   * once every one answered (no new curve is that short, and the walk keeps them now). It stops for this start after
   * SHORT_SCAN_FAILS failed calls in a row. Not needed before the first walk (it keeps them) nor on a provider that
   * refuses plain getProgramAccounts: each call there is a paginated walk of the whole key space (rpc.mjs, ~8 min on
   * Helius), so the walk is made due instead (one walk, at the end of this backfill). Returns how many were new.
   */
  async scanShortAssetCurves() {
    const db = this.model.db, key = "scanned:assets-short", doneKey = "scanned:assets-short:quotes";
    if (db.backfillGet(key, 0)) return 0;
    if (!db.backfillGet("scanned:assets", 0)) { db.backfillSet(key, nowS()); return 0; }
    const fam = (await runSliced(this.model.assetFamiliesStep({ shared: true }))).value;
    const done = new Set(db.backfillGet(doneKey, []));
    const quotes = [...new Set([...this.#listedQuotes(), ...fam.keys()])].filter((m) => m !== SOL_MINT && m !== ZERO_KEY && !done.has(m));
    const t0 = Date.now(), disc = bs58(BONDING_CURVE_DISCRIMINATOR);
    let found = 0, staged = 0, failed = 0, inRow = 0, left = quotes.length;
    for (const q of quotes) {
      let ok = true;
      for (const size of SHORT_CURVE_SIZES) {
        if (this.stopped || inRow >= SHORT_SCAN_FAILS) { ok = false; break; }
        let rows;
        try {
          rows = await this.rpc.getProgramAccounts(PUMP_PROGRAM_ID.toBase58(), [{ memcmp: { offset: 0, bytes: disc } }, { dataSize: size }, { memcmp: { offset: QUOTE_MINT_OFFSET, bytes: q } }]);
          inRow = 0;
        } catch (e) { failed++; inRow++; ok = false; this.log.warn(`backfill: short curves ${q} (${size} bytes): ${e.message}`); continue; }
        if (this.rpc.gpaV2) {
          db.backfillSet("scanned:assets", 0); db.backfillSet(key, nowS());
          this.log.info("backfill: short curves: the provider pages getProgramAccounts (a walk per call), so the asset walk is due again instead");
          return staged;
        }
        found += rows.length;
        // the quote mint is the filter's; rq and `complete` read in place (a base58 encode per row is ~2 µs x 63k)
        staged += await this.#stageCurves(rows.map(({ pubkey, account }) => ({ curve: pubkey, depth: 0, quoteMint: q, data: account.data.toString("base64"), graduated: account.data[48] === 1, rq: Number(account.data.readBigUInt64LE(32)) })));
      }
      if (!ok) continue;
      done.add(q); left--;
      db.backfillSet(doneKey, [...done]);
    }
    if (!left) { db.backfillSet(key, nowS()); db.backfillSet(doneKey, []); }
    this.log.info(`backfill: short curves: ${quotes.length} quote mints, ${found} curves, ${staged} new${left ? `, ${left} quote mints left for the next start (${failed} calls failed)` : ""}, in ${Math.round((Date.now() - t0) / 1000)} s`);
    return staged;
  }
  /**
   * Stages curve rows that are not resolved yet (nor a tracked coin), in transactions of at most ~8 ms with a turn
   * of the event loop between them: a row costs ~0.25 ms on the live index (its lookups and the kept counts), and the
   * walk stages ~400k (minutes as one transaction). Returns how many were staged.
   */
  async #stageCurves(rows) {
    const db = this.model.db;
    let staged = 0, i = 0;
    while (i < rows.length) {
      const t0 = performance.now(), from = i;
      db.transaction(() => {
        for (; i < rows.length; i++) {
          if (i > from && performance.now() - t0 > this.opts.stageSliceMs) break; // at least one row per transaction
          const row = rows[i];
          if (this.model.byCurve(row.curve)?.tracked || db.backfillCurve(row.curve)?.resolvedAt) continue;
          db.backfillCurveUpsert(row); staged++;
        }
      });
      if (i < rows.length) await new Promise((r) => setImmediate(r));
    }
    return staged;
  }
  /**
   * Every bonding curve quoted in a listed asset (depth 0 with a quote mint), staged for `resolveCurves` like
   * the depth scans' rows: one streamed walk of the pump program reading a 110-byte slice of each curve (real
   * quote reserves, `complete`, quote mint, depth), at most once per ASSET_RESCAN_S and one at a time. A staged
   * row holds only that slice; `resolveCurves` fetches the full accounts for such rows in batches. Then the
   * new coins are resolved, their parents, mint data and pools pulled. Returns how many curves were new.
   */
  async scanAssetQuotes() {
    const db = this.model.db, key = "scanned:assets";
    if (this.assetScanning || nowS() - db.backfillGet(key, 0) < ASSET_RESCAN_S) return 0;
    this.assetScanning = true;
    try {
      const t0 = Date.now();
      const rows = [];
      const r = await this.rpc.scanProgramAccounts(PUMP_PROGRAM_ID.toBase58(), { filters: [{ memcmp: { offset: 0, bytes: bs58(BONDING_CURVE_DISCRIMINATOR) } }], dataSlice: { offset: CURVE_SLICE_OFFSET, length: CURVE_SLICE_LEN } }, (pubkey, slice) => {
        if (slice.length < QUOTE_SLICE_END) return; // older than quote_mint: SOL-quoted
        const c = sliceCurve(slice);
        if (!c.quoteMint || c.depth !== 0) return;
        rows.push({ curve: pubkey, depth: 0, quoteMint: c.quoteMint, data: slice.toString("base64"), graduated: c.complete, rq: c.rq });
      });
      const staged = await this.#stageCurves(rows);
      db.backfillSet(key, nowS());
      this.model.setBackfill({ ...db.backfillStats() });
      this.log.info(`backfill: assets: ${r.accounts} curves walked (${r.pages} pages), ${rows.length} quoted in a listed asset, ${staged} new, in ${Math.round((Date.now() - t0) / 1000)} s`);
      if (staged) {
        await this.resolveStagedAssets().catch((e) => this.log.warn(`backfill: listed assets: ${e.message}`));
        await this.resolveCurves();
        await this.ensureAncestors();
        await this.ensureAllMintInfo();
        await this.ensurePools();
        this.model.setBackfill({ ...db.backfillStats() });
      }
      return staged;
    } finally { this.assetScanning = false; }
  }
  /**
   * Rows staged by the asset walk hold a slice of the curve: fetch the full accounts (100 per call) and persist them.
   * A whole account shorter than the slice's end (SHORT_CURVE_SIZES) is not fetched again.
   */
  async #fillCurveData(batch) {
    const short = batch.filter((r) => isSlice(r.data));
    if (!short.length) return;
    const db = this.model.db;
    for (const part of chunks(short, 100)) {
      const infos = await this.rpc.getMultipleAccounts(part.map((r) => r.curve));
      infos.forEach((info, i) => {
        const row = part[i];
        if (!info) { row.data = null; return; }
        try {
          const c = decodeCurve(info.data, row.curve);
          row.data = info.data.toString("base64");
          db.backfillCurveUpsert({ curve: row.curve, depth: c.depth, quoteMint: c.quoteMint, data: row.data, graduated: c.complete || c.migrated, rq: Number(BigInt(c.realQuoteReserves)) });
        } catch { row.data = null; }
      });
    }
  }

  /**
   * Every tracked coin's quote-mint chain down to depth 0 lives in the model (DESIGN §6.1). An ancestor that
   * arrives already migrated gets its pool (vaults + virtual quote) read right away: without it every coin
   * below it has no price until the rolling refresh reaches it (up to FULL_REFRESH_MS).
   *
   * Each round runs on the event loop, so it walks the quote mints in use (the keys of the model's child index:
   * every coin with a quote mint sits in its quote mint's set; ~8k keys for 155k coins) against a Set of the
   * listed quotes, and skips mints the chain said are no pump curve (`notCurve`, NOT_CURVE_TTL_MS). Before that,
   * a round walked every coin and base58-encoded up to 231 QuoteControl keys per coin quoted in an asset:
   * ~20 s of blocked event loop per round on the local index (Nov 11 2026), two rounds per new parent.
   */
  async ensureAncestors({ rpc = this.rpc } = {}) {
    const addedMints = [];
    const now = Date.now();
    for (const [m, at] of this.notCurve) if (now - at >= NOT_CURVE_TTL_MS) this.notCurve.delete(m);
    for (let round = 0; round <= 6; round++) {
      const listed = this.#listedQuotes(), mints = [];
      for (const [q, kids] of this.model.children) if (kids.size && !this.model.coins.has(q) && !listed.has(q) && !this.notCurve.has(q)) mints.push(q);
      if (!mints.length) break;
      const keys = mints.map((m) => bondingCurvePda(m).toBase58());
      const infos = await rpc.getMultipleAccounts(keys);
      let added = 0;
      infos.forEach((info, i) => {
        let cur = null;
        if (info && info.owner === PUMP_PROGRAM_ID.toBase58()) { try { cur = decodeCurve(info.data, keys[i]); } catch { /* not a curve */ } }
        if (!cur) { this.notCurve.set(mints[i], Date.now()); return; }
        try { this.model.upsertCoin({ mint: mints[i], ...cur, tracked: true }); added++; addedMints.push(mints[i]); } catch (e) { this.log.warn(`backfill: ancestor ${mints[i]}: ${e.message}`); }
      });
      this.log.info(`backfill: ancestors round ${round}: ${added}/${mints.length} added`);
      if (!added) break;
    }
    const migrated = addedMints.map((m) => this.model.get(m)).filter((c) => c?.migrated);
    if (migrated.length) await this.ensurePools(migrated, { rpc });
    for (const m of addedMints) this.#ageOffer(this.model.get(m)); // after start-up: an ancestor comes with no createdAt
  }
  /**
   * SOL, the Global's whitelisted quote mints and the QuoteControl mints, as base58 strings in one Set. Rebuilt only
   * when loadGlobal (every 10 min) replaced the whitelist array or the decoded QuoteControl: a toBase58() is a bn.js
   * encode of a few microseconds, which ensureAncestors used to pay per coin and QuoteControl key.
   */
  #listedQuotes() {
    const wl = this.model.global?.whitelistedQuoteMints ?? null, qc = this.quoteControlRaw ?? null;
    if (!this.#listed || this.#listedFrom[0] !== wl || this.#listedFrom[1] !== qc) {
      this.#listed = new Set([SOL_MINT, ...(wl ?? []), ...(qc?.mints ?? []).map((m) => m.mint.toBase58())]);
      this.#listedFrom = [wl, qc];
    }
    return this.#listed;
  }
  #isListedQuote(mint) { return this.#listedQuotes().has(mint); }

  /**
   * Decimals, token program and on-chain name/symbol/uri for every mint we reference (coins and
   * their non-SOL quote mints). Token-2022 mints carry metadata in the mint account itself; SPL
   * mints fall back to the Metaplex PDA. Then the off-chain JSON is queued (lazy, cached).
   */
  async ensureMintInfo(only = null, { rpc = this.rpc } = {}) {
    const mints = this.#unreadMints(only ?? this.model.coins.values());
    const n = await this.#readMints(mints, rpc);
    if (mints.length) this.log.info(`mints: ${mints.length} fetched (${n.metaplex} via Metaplex)`);
  }
  /**
   * ensureMintInfo over the whole index (the backfill's "backfill:mints" phase, the asset walk), on the mint lane: a
   * catch-up already running finishes first (what it read is not read again), and the catch-up timer skips while this
   * runs (it would read a slice of the same mints a second time).
   */
  async ensureAllMintInfo() {
    while (this.mintCatchingUp) await this.mintRun;
    return this.#mintLane(() => this.ensureMintInfo());
  }
  /** Runs `fn` as the one mint run in flight (`mintCatchingUp`, settled `mintRun`); the caller checked that none is. */
  async #mintLane(fn) {
    this.mintCatchingUp = true;
    let settle; this.mintRun = new Promise((r) => { settle = r; });
    try { return await fn(); } finally { this.mintCatchingUp = false; this.mintRun = null; settle(); }
  }
  /** The mints of `coins` and their non-SOL quote mints whose record is missing, has no decimals or was never read on chain. */
  #unreadMints(coins) {
    const wanted = new Set();
    const consider = (m) => { if (!m || m === SOL_MINT) return; const info = this.model.mint(m); if (!info || info.decimals == null || !info.onchainAt) wanted.add(m); };
    for (const c of coins) { consider(c.mint); consider(c.quoteMint); }
    return [...wanted];
  }
  /**
   * Reads the mint accounts of `mints` (100 per call) and, for the ones without Token-2022 metadata, their
   * Metaplex PDA, then hands every uri to the metadata fetcher; that last step also runs when a call
   * failed, so what was stored before it still gets fetched. Returns `{ metaplex }` (Metaplex lookups).
   */
  async #readMints(mints, rpc) {
    const needMetaplex = [];
    try {
      for (const part of chunks(mints, 100)) {
        const infos = await rpc.getMultipleAccounts(part);
        infos.forEach((info, i) => {
          const mint = part[i];
          if (!info) { this.model.setMint({ mint, onchainAt: nowS() }); return; }
          const m = decodeMint(info.data, info.owner);
          if (!m) { this.model.setMint({ mint, onchainAt: nowS() }); return; }
          this.model.setMint({ mint, decimals: m.decimals, tokenProgram: m.tokenProgram, supply: m.supply, ...(m.metadata ?? {}), onchainAt: m.metadata ? nowS() : 0 });
          if (!m.metadata) needMetaplex.push(mint);
        });
      }
      for (const part of chunks(needMetaplex, 100)) {
        const infos = await rpc.getMultipleAccounts(part.map((m) => metaplexPda(m).toBase58()));
        infos.forEach((info, i) => { const md = info ? decodeMetaplex(info.data) : null; this.model.setMint({ mint: part[i], ...(md ?? {}), onchainAt: nowS() }); });
      }
    } finally {
      for (const m of mints) { const uri = this.model.mint(m)?.uri; if (uri) this.meta?.request(uri); }
    }
    return { metaplex: needMetaplex.length };
  }
  /**
   * Mint records the backfill stored unread (resolveOne keeps only the token program, and the whole-index
   * ensureMintInfo runs only once resolveCurves drains, days away on a full index) or whose batch read
   * failed. Up to `max` mints per run (a multiple of the 100 per call keeps the calls full): never-read
   * ones first, then ones read without a uri more than MINT_URI_RETRY_S ago; within each, the biggest
   * families first (direct children of the family top, from the model's child index: no derived numbers
   * needed), a listed asset's own mint (the top of a family) before any coin. One run at a time, on the
   * main lane. Logs one line per run (none while nothing is left and nothing was left last time).
   * Returns `{ unread, noUri, read, withUri, metaplex, ms }`, or null when a run is already going
   * (another catch-up, or the whole-index read: ensureAllMintInfo).
   */
  async catchUpMintInfo({ max = this.opts.mintCatchupMax } = {}) {
    if (this.mintCatchingUp || this.stopped) return null;
    return this.#mintLane(async () => {
      const t0 = Date.now(), retryBefore = nowS() - MINT_URI_RETRY_S, TOP = Number.MAX_SAFE_INTEGER;
      const kids = (m) => this.model.children.get(m)?.size ?? 0;
      const family = (c) => { const anc = this.model.ancestors(c.mint); return kids((anc.length ? anc[anc.length - 1] : c).mint); };
      const unread = [], noUri = [], seen = new Set();
      // The weight is computed only for mints that are picked (thousands), not for every coin.
      const pick = (m, weight) => {
        if (!m || m === SOL_MINT || seen.has(m)) return;
        seen.add(m);
        const info = this.model.mint(m);
        if (!info || !info.onchainAt) unread.push([m, weight()]);
        else if (!info.uri && info.onchainAt < retryBefore) noUri.push([m, weight()]);
      };
      // On the shared scheduler (sliced.mjs): the pass over every coin held the loop ~0.2-0.3 s on the local index (Nov 13 2026).
      const model = this.model;
      await runSliced((function* () {
        let n = 0;
        for (const c of model.coins.values()) {
          if ((++n & 2047) === 0) yield;
          if (!c.tracked) continue;
          pick(c.mint, () => family(c));
          // A quote mint that is not a coin is a listed asset (PUMP, USDC, …): its bubble tops a family.
          if (c.quoteMint && !model.coins.has(c.quoteMint)) pick(c.quoteMint, () => TOP);
        }
      })());
      if (this.stopped) return null;
      const byWeight = (a, b) => b[1] - a[1];
      const todo = [...unread.sort(byWeight), ...noUri.sort(byWeight)].slice(0, Math.max(0, max)).map(([m]) => m);
      const out = { unread: unread.length, noUri: noUri.length, read: 0, withUri: 0, metaplex: 0, ms: 0 };
      const last = this.state.mints.unread;
      this.state.mints.catchUpRuns++; this.state.mints.lastCatchUpAt = nowS(); this.state.mints.unread = unread.length;
      if (!todo.length) {
        if (last !== 0) this.log.info("mints: catch-up: every mint record read");
        return out;
      }
      let error = null;
      try { out.metaplex = (await this.#readMints(todo, this.rpc)).metaplex; } catch (e) { error = e; }
      // Read = stamped by this run (a never-read mint had 0, a uri-less one an older stamp); a failed call leaves its part unstamped.
      for (const m of todo) { const info = this.model.mint(m); if (info?.onchainAt > retryBefore) out.read++; if (info?.uri) out.withUri++; }
      out.ms = Date.now() - t0;
      this.state.mints.catchUpRead += out.read;
      this.state.mints.unread = unread.reduce((n, [m]) => n + (this.model.mint(m)?.onchainAt ? 0 : 1), 0);
      const line = `mints: catch-up: ${out.read}/${todo.length} read (${unread.length} never read, ${noUri.length} without a uri), ${out.withUri} with a uri, ${out.metaplex} via Metaplex, in ${out.ms} ms`;
      if (error) this.log.warn(`${line}; stopped: ${error.message}`); else this.log.info(line);
      return out;
    });
  }

  /**
   * Canonical pool, vault addresses and the pool's signed `virtual_quote_reserves` for migrated coins (the
   * price and locked source after graduation), then their vault balances. A coin whose pool is already
   * known but whose virtual quote was never read (rows written before it priced the pool) is read straight
   * from its pool account. Returns `{ coins, read, vqNonZero, vqNegative }`.
   */
  async ensurePools(only = null, { rpc = this.rpc } = {}) {
    const coins = [...(only ?? this.model.coins.values())].filter((c) => c.migrated && (!c.poolQuoteVault || c.poolVirtualQuote == null));
    const n = { coins: coins.length, read: 0, vqNonZero: 0, vqNegative: 0 };
    for (const part of chunks(coins, 100)) {
      const pools = part.map((c) => c.pool ?? canonicalPumpPoolPdaWithQuote(pk(c.mint), normalizeQuoteMint(c.quoteMint ? pk(c.quoteMint) : null)).toBase58());
      const infos = await rpc.getMultipleAccounts(pools);
      infos.forEach((info, i) => {
        const p = info ? decodePool(info.data) : null;
        if (!p) return;
        n.read++;
        const vq = BigInt(p.virtualQuoteReserves);
        if (vq !== 0n) n.vqNonZero++;
        if (vq < 0n) n.vqNegative++;
        this.model.upsertCoin({ mint: part[i].mint, pool: pools[i], poolBaseVault: p.baseVault, poolQuoteVault: p.quoteVault, poolVirtualQuote: p.virtualQuoteReserves });
      });
    }
    // The pool accounts were just read: only the vault balances are left.
    await this.refreshVaults(coins.map((c) => this.model.get(c.mint)).filter((c) => c?.poolQuoteVault), { rpc, pools: false });
    if (only == null && coins.length) this.log.info(`pools: ${coins.length} migrated coins to read; ${n.read} pools read, vq != 0 ${n.vqNonZero}, vq < 0 ${n.vqNegative}`);
    this.state.pools = n;
    return n;
  }
  /** One pass of ensurePools over every coin (start-up backfill of the pool virtual quote); concurrent calls share it. */
  backfillPoolVq() {
    this.vqBackfill ??= this.ensurePools().catch((e) => { this.log.warn(`pools: ${e.message}`); return null; }).finally(() => { this.vqBackfill = null; });
    return this.vqBackfill;
  }
  /** Migrated coins whose pool prices tracked children (they are those children's quote mint), most children first. */
  pricingPools() {
    const out = [];
    for (const [mint, kids] of this.model.children) {
      if (!kids.size) continue;
      const c = this.model.get(mint);
      if (!c?.migrated || !c.poolBaseVault || !c.poolQuoteVault) continue;
      let n = 0;
      for (const m of kids) if (this.model.get(m)?.tracked) n++;
      if (n) out.push([c, n]);
    }
    return out.sort((a, b) => b[1] - a[1] || (a[0].mint < b[0].mint ? -1 : 1)).map(([c]) => c);
  }
  /** The next slice of pricingPools() for one refresh tick, sized so the whole set is re-read once per PRICING_POOL_MS. */
  pricingSlice() {
    const all = this.pricingPools();
    if (!all.length) return [];
    const n = Math.min(all.length, Math.max(20, Math.ceil(all.length * this.opts.refreshMs / PRICING_POOL_MS)));
    const at = this.pricingCursor % all.length;
    this.pricingCursor = (at + n) % all.length;
    return Array.from({ length: n }, (_, i) => all[(at + i) % all.length]);
  }
  /** One pass of refreshVaults over every pool that prices other coins (start-up, after the virtual-quote backfill). */
  async refreshPricingPools({ rpc = this.rpc } = {}) {
    const pools = this.pricingPools();
    if (!pools.length) return 0;
    await this.refreshVaults(pools, { rpc });
    this.state.pricingPoolsAt = nowS();
    this.log.info(`pools: ${pools.length} pricing pools re-read`);
    return pools.length;
  }
  /**
   * Vault balances of migrated coins and, with `pools` (the default), the pool account itself for its signed
   * `virtual_quote_reserves`, re-read every time (nothing proves it never changes): [pool, base vault, quote
   * vault] per coin, 33 coins (99 accounts) per call. A pool account that does not decode keeps the last value.
   */
  async refreshVaults(coins, { rpc = this.rpc, pools = true } = {}) {
    const withPool = coins.filter((c) => c.poolBaseVault && c.poolQuoteVault);
    for (const part of chunks(withPool, pools ? 33 : 50)) {
      const keys = [], at = [];
      for (const c of part) { at.push(keys.length); if (pools && c.pool) keys.push(c.pool); keys.push(c.poolBaseVault, c.poolQuoteVault); }
      const infos = await rpc.getMultipleAccounts(keys);
      part.forEach((c, i) => {
        let k = at[i];
        let p = null;
        if (pools && c.pool) { p = infos[k] ? decodePool(infos[k].data) : null; k++; }
        const base = infos[k] ? decodeTokenAccount(infos[k].data) : null, quote = infos[k + 1] ? decodeTokenAccount(infos[k + 1].data) : null;
        if (base && quote) this.model.upsertCoin({ mint: c.mint, poolBase: base.amount, poolQuote: quote.amount, ...(p ? { poolVirtualQuote: p.virtualQuoteReserves } : {}), refreshedAt: nowS() });
      });
    }
  }

  /** Fee-sharing configs (pump-fees) for depth ≥ 1 coins; re-read every 6 h, or now with `force`. */
  async ensureShares(only = null, { force = false } = {}) {
    // Children always; a root (depth 0) only when it can be one of ours: reported through /api/spawned
    // (feePaid set), listed or pending, or already carrying a config. Plain pump.fun roots never need it.
    const wants = (c) => c.depth >= 1 || c.feePaid != null || c.shares != null || this.model.isOurCoin(c);
    const coins = [...(only ?? this.model.coins.values())].filter((c) => wants(c) && (force || nowS() - (c.sharesAt ?? 0) > SHARES_TTL_S));
    for (const part of chunks(coins, 100)) {
      // A PDA search is ~0.2-0.4 ms of curve math: 100 in a row held the loop 20-40 ms (Nov 13 2026), so the loop gets a turn every 16.
      const keys = [];
      for (let i = 0; i < part.length; i++) { if (i > 0 && (i & 15) === 0) await new Promise((r) => setImmediate(r)); keys.push(feeSharingConfigPda(pk(part[i].mint)).toBase58()); }
      const infos = await this.rpc.getMultipleAccounts(keys);
      infos.forEach((info, i) => this.model.upsertCoin({ mint: part[i].mint, shares: info ? decodeShares(info.data) : null, sharesAt: nowS() }));
    }
    if (coins.length) this.model.sweepPending(); // a config naming the platform confirms a pending spawn
  }
  isYoung(c) { return c.createdAt != null && nowS() - c.createdAt < YOUNG_S; }

  /**
   * A spawn the API verified on-chain (POST /api/spawned, lib/spawned.mjs): insert it from its own
   * CreateEvent when given (roots included — the launch tab defaults to a SOL-quoted root, which the
   * live path ignores), make sure it is tracked, record the launch fee it paid, read its
   * fee-sharing config right away and keep it hot. Returns the coin, or null when the mint has no
   * bonding curve (yet): the pending flag still holds it in the feed for a few minutes. Only verified
   * spawns reach this method, which is what justifies tracking a coin on the caller's word.
   */
  async adopt(mint, { create = null, slot = null, feePaid = null } = {}) {
    if (create && create.mint === mint) this.#insertCreate(create, slot, feePaid != null ? { feePaid: String(feePaid) } : {});
    let c = this.model.get(mint);
    if (!c) { try { c = await this.fetchCoin(mint); } catch (e) { this.log.warn(`adopt ${mint}: ${e.message}`); } }
    if (!c) return null;
    if (!c.tracked || (feePaid != null && c.feePaid == null)) c = this.model.upsertCoin({ mint, tracked: true, createdAt: c.createdAt ?? nowS(), createdProbe: true, ...(feePaid != null ? { feePaid: String(feePaid) } : {}) });
    try { await this.#enrich(mint, c.quoteMint); } catch (e) { this.log.warn(`adopt ${mint}: ${e.message}`); }
    this.hot.add(mint);
    const fresh = this.model.get(mint);
    if (fresh && this.model.isOurCoin(fresh)) this.hub?.emit("coin", this.model.view(fresh, { all: true }));
    this.announcePair(mint);
    return fresh;
  }

  /**
   * Creation time for backfilled coins: the oldest signature on the curve. One call for a coin with
   * under 1 000 transactions; busier coins get up to three more pages, then give up (null stays).
   */
  async probeCreatedAt() {
    const todo = [...this.model.coins.values()].filter((c) => c.tracked && c.createdAt == null && !c.createdProbe)
      .sort((a, b) => b.depth - a.depth || Number(BigInt(b.realQuoteReserves)) - Number(BigInt(a.realQuoteReserves)));
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(2, todo.length) }, async () => {
      while (i < todo.length && !this.stopped) {
        const c = todo[i++];
        try {
          const found = await this.probeCreated(c.curve);
          this.state.created.probed++;
          if (found) { this.state.created.found++; this.model.upsertCoin({ mint: c.mint, createdAt: found.createdAt, createdSlot: found.createdSlot, createdProbe: true }); }
          else this.model.upsertCoin({ mint: c.mint, createdProbe: true });
        } catch (e) { this.log.warn(`createdAt ${c.mint}: ${e.message}`); }
      }
    }));
    if (todo.length) this.log.info(`createdAt: ${this.state.created.found}/${todo.length} resolved`);
  }

  /**
   * A curve's creation (the oldest signature on it): { createdAt, createdSlot }, or null when it has none or more than
   * four pages (4 000 signatures). Throws on an RPC failure. probeCreatedAt, the missed-coin look-up and the age look-up
   * (AGE_PROBE) share it; `onPage(oldestSig | null, n)` is called after each page read (n signatures on it); it returns
   * false to stop there (the result is then null unless that page was the last).
   */
  async probeCreated(curve, { rpc = this.rpc, maxPages = 4, stopBefore = null, onPage = null } = {}) {
    let before, oldest = null, pages = 0, full = true;
    while (full && pages < maxPages) {
      const sigs = await rpc.getSignaturesForAddress(curve, before ? { before } : {});
      pages++;
      if (sigs.length) { oldest = sigs[sigs.length - 1]; before = oldest.signature; }
      // the page's oldest signature (the age look-up keeps it as a lower bound); false: no further page (a page budget spent)
      const more = onPage?.(sigs.length ? oldest : null, sigs.length) !== false;
      full = sigs.length >= 1000;
      // `stopBefore` (unix s): paging back past it already shows the curve is older than that: no need for its first one
      if (full && stopBefore != null && Number.isFinite(oldest?.blockTime) && oldest.blockTime < stopBefore) return { createdAt: oldest.blockTime, createdSlot: oldest.slot ?? null, olderThan: true };
      if (!more) break; // a full page last: null below, as for maxPages
    }
    return oldest && !full ? { createdAt: oldest.blockTime ?? null, createdSlot: oldest.slot ?? null } : null;
  }

  /**
   * The free lane's daily page budget for deep creation probes (a UTC day, MISSED_COINS_PAGES_DAILY): `{ day, n }`, n the
   * pages read today. The missed-coin look-up and the age look-up (AGE_PROBE) both count into it. Kept in kv `deepPages`
   * (read back at the first use when it is today's; written every 10 pages and at stop): a restart does not refill the day.
   */
  #deepPages() {
    const day = Math.floor(nowS() / 86_400);
    if (!this.missedPages) {
      let saved = null;
      try { saved = this.model.db?.kvGet?.("deepPages", null) ?? null; } catch { saved = null; }
      this.missedPages = { day, n: saved?.day === day && Number.isFinite(saved.n) && saved.n > 0 ? saved.n : 0 };
      this.deepSaved = this.missedPages.n;
    }
    const P = this.missedPages;
    if (P.day !== day) { P.day = day; P.n = 0; this.deepSaved = 0; }
    return P;
  }
  /** One deep-probe page read (either lane): counted, and saved every 10. */
  #deepSpend() {
    const P = this.#deepPages();
    P.n++;
    if (P.n - (this.deepSaved ?? 0) >= 10) this.#deepSave();
    return P;
  }
  #deepSave() {
    const P = this.missedPages;
    if (!P) return;
    try { this.model.db?.kvSet?.("deepPages", { day: P.day, n: P.n }); this.deepSaved = P.n; } catch { /* the count starts again at worst */ }
  }
  #deepDaily() { return this.opts.missedPagesDaily ?? 5000; }
  /** The pages of the day's budget the age look-up leaves to the missed-coin look-up (AGE_PROBE_RESERVE, default a quarter). */
  #ageReserve() {
    const daily = this.#deepDaily(), r = this.opts.ageProbe?.reserve;
    return Math.min(daily, Math.max(0, Number.isFinite(r) ? r : Math.floor(daily / 4)));
  }
  /** AGE_PROBE: a tracked undated coin to look up (queued once; lib/age-probe.mjs). Outside the trade paths, only once live: the start-up probe reads the rest. */
  #ageOffer(c, { trade = false } = {}) {
    if (!this.ages || !c || c.createdAt != null) return;
    if (!trade && this.state.phase !== "live") return;
    this.ages.offer(c, { front: !trade }); // a coin joining the tree goes ahead of the busy traders
  }
  /**
   * An age look-up's outcome: the creation time found, or the oldest signature time read as a lower bound (`createdBefore`,
   * only ever moved older; lib/coinrows.mjs firstSeenOf reads it), and `done`: created_probe 2, never looked up again. The
   * upsert bumps the model, so the next coin-row build has it.
   */
  #ageStore(mint, { createdAt = null, createdSlot = null, createdBefore = null, done = false } = {}) {
    const c = this.model.get(mint);
    if (!c) return;
    const patch = { mint };
    if (createdAt != null && c.createdAt == null) { patch.createdAt = createdAt; patch.createdSlot = createdSlot; }
    if (createdBefore != null && (c.createdBefore == null || createdBefore < c.createdBefore)) patch.createdBefore = createdBefore;
    if (done) patch.createdProbe = 2;
    if (Object.keys(patch).length > 1) this.model.upsertCoin(patch);
    if (patch.createdAt != null) this.log.info(`age probe: ${mint} created ${new Date(createdAt * 1000).toISOString()}`);
  }

  // ---------------------------------------------------------------- live
  /**
   * One transaction's logs. `accept` is the set of programs whose events this call acts on (a stream's share, see
   * start()); `idx` counts every tracked event of the transaction whichever stream delivers it.
   */
  onLogs(n, accept = LIVE_EVENT_PROGRAMS) {
    if (!this.rejudge) return this.#onLogs(n, accept);
    // TREND_REJUDGE: its own work is timed inside (health trendRejudge longestSliceMs / slicesOver50); the whole call,
    // the live gate's own promotions included, apart (callLongestMs)
    const t0 = performance.now();
    try { return this.#onLogs(n, accept); } finally { this.rejudge.call(performance.now() - t0); }
  }
  #onLogs({ slot, signature, err, logs }, accept) {
    if (err) return;
    // The node cut this log: a trade behind the cut is not in it. The tracker of wallet trades notes the signature and
    // reads the transaction itself when a tracked wallet turns out to have signed it (lib/pnl-tracker.mjs onCutLog).
    if (logs[logs.length - 1] === "Log truncated") this.model.walletTrades?.onCutLog?.(signature);
    const events = eventsInLogs(logs, LIVE_EVENT_PROGRAMS);
    if (!events.length) return;
    events.forEach(({ name, data, program, ix }, idx) => {
      if (!accept.has(program)) return;
      try {
        // LAUNCH_LOG (lib/launch-log.mjs): every curve launch and trade, tracked or not, decoded once for both uses.
        const ll = this.launchLog && accept === LIVE_EVENT_PROGRAMS ? this.launchLog : null;
        if (name === "CreateEvent") { const e = decodeEvent(name, data); ll?.create(e, slot); this.#onCreate(e, slot); }
        else if (name === "TradeEvent") {
          // a coin held only as a cached look-up (untracked) still stores its trades as before, and stays watched by the gate
          const mint = peekMint(data), known = this.model.coins.has(mint), watched = !!this.gate?.has(mint) && (!this.model.get(mint)?.tracked || !!this.model.provisional?.has(mint));
          const held = this.gateHeld.size ? this.gateHeld.get(mint) : undefined; // a pass waiting for the hourly cap keeps its trades
          // MISSED_COINS: a mint nobody tracks (not in the model, or only cached untracked by a look-up such as a coin page
          // view or Portfolio; not watched or held by the gate) is handed over, decoded only if wanted
          const missed = !watched && !held && this.missed && !(known && this.model.get(mint)?.tracked) ? this.missed : null;
          // TREND_REJUDGE (curve stream only): a provisional coin the gate no longer watches; a launch the gate dropped,
          // decoded only for a buy or while an episode is open (a sell with no episode is read no further)
          const rj = this.rejudge && accept === LIVE_EVENT_PROGRAMS ? this.rejudge : null;
          const rjCoin = rj && known ? this.model.get(mint) : null;
          const rjProv = !!rj && known && this.model.provisional.size > 0 && this.model.provisional.has(mint) && !this.gate.has(mint);
          const rjDrop = !!rj && !watched && !held && !rjCoin?.tracked && rj.wants(mint) && (rj.open(mint) || peekIsBuy(data));
          if (known || ll || watched || held || rjDrop) {
            // the decode is the rejudge's own work when nothing else wanted the event
            const rjOnly = rjDrop && !(known || ll || watched || held), rt0 = rjOnly ? performance.now() : 0;
            const e = decodeEvent(name, data);
            const rjDecMs = rjOnly ? performance.now() - rt0 : 0;
            if (rjOnly) rj.c.decoded++;
            ll?.trade(e, signature, slot, idx);
            if (known) this.#onTrade(e, signature, slot, idx);
            if (watched && accept === LIVE_EVENT_PROGRAMS) { this.gate.trade(e, signature, slot, idx); if (this.model.xLine?.cap) this.#lineCap(mint, e); if (this.earlyMode !== "off") this.#early(mint, e); }
            if (held && accept === LIVE_EVENT_PROGRAMS) {
              held.c.last = e;
              // a TREND_REJUDGE pass keeps at most its own maxTrades, and none past a cut (no gap mid-replay: the reserves
              // come from the last trade seen, #promote)
              const cap = held.why?.rejudge ? (held.c.keptCut ? 0 : this.rejudge?.maxTrades ?? this.gate.cfg.maxTrades) : this.gate.cfg.maxTrades;
              if (held.c.trades.length < cap) held.c.trades.push({ e, sig: signature, slot: slot ?? null, idx });
            }
            if (missed) missed.curve(mint, () => e, "curve");
            if (rjDrop || (rjProv && rjCoin)) {
              const rt1 = performance.now();
              this.#rjTiming = true;
              try {
                if (rjDrop) rj.trade(e, signature, slot, idx);
                else { const nm = this.model.nameOf?.(mint) ?? null; rj.trade(e, signature, slot, idx, { provisional: true, creator: rjCoin.creator ?? null, symbol: nm?.symbol ?? null, name: nm?.name ?? null, createdAt: rjCoin.createdAt }); }
              } finally { this.#rjTiming = false; rj.slice(rjDecMs + performance.now() - rt1); }
            }
          } else if (missed) missed.curve(mint, () => decodeEvent(name, data), "curve");
        }
        else if (name === "CompleteEvent") { const e = decodeEvent(name, data); if (this.model.coins.has(e.mint)) this.#onComplete(e); }
        else if (name === "BuyEvent" || name === "SellEvent") {
          // Most of pump-amm's trades are pools of coins outside the tree: the pool's key is read in place, the event decoded only for ours.
          const counted = accept === POOL_EVENT_PROGRAMS; // health counts the pool stream's own share
          if (counted) this.poolStats.events++;
          const pool = peekPool(data);
          const mint = this.model.pools.get(pool) ?? (this.poolsExpected.size ? this.#adoptPool(pool) : null);
          // MISSED_COINS: an unknown pool, or one of a coin cached untracked (a look-up maps its pool), from the pool stream
          // alone when it runs (the curve stream sees only some of them)
          const missed = this.missed && pool && (counted || !this.livePools) && !(mint && this.model.get(mint)?.tracked) ? this.missed : null;
          if (mint) {
            if (counted) this.poolStats.tracked++;
            const e = decodeEvent(name, data, ix);
            if (this.#onPoolTrade(mint, e, signature, slot, idx) && counted) this.poolStats.trades++;
            if (missed) missed.pool(pool, () => e, counted ? "pools" : "curve");
          } else if (missed) missed.pool(pool, () => decodeEvent(name, data, ix), counted ? "pools" : "curve");
        }
      } catch (e) { this.state.lastError = `${name}: ${e.message}`; }
    });
  }

  #onCreate(e, slot) { this.onCreate(e, slot); }
  /**
   * A CreateEvent from the live stream. Depth 0 coins are only interesting as parents, except a coin quoted
   * in a listed asset (USDC, MON, …): pump.fun counts it as a root, the map draws it under the asset's bubble
   * (model.assetFamilies), so it joins the tree like a spawn. A depth ≥ 1 coin is a spawn and joins the tree.
   */
  onCreate(e, slot) {
    // STORY_INDEX (lib/story-index.mjs): every launch's outcome row and creator, before READ_ALL may tell its words
    if (this.model.storyIndex) try { this.model.storyIndex.launched(e, e.depth < 1 && !(e.quoteMint && e.quoteMint !== SOL_MINT) ? "sol" : "pair"); } catch (x) { this.log.warn(`story index: ${x.message}`); }
    if (this.readAll) try { this.readAll.note(e, e.depth < 1 && !(e.quoteMint && e.quoteMint !== SOL_MINT) ? "sol" : "pair", slot); } catch (x) { this.log.warn(`read all: ${x.message}`); }
    this.missed?.launched(e.mint); // the launch path (or the gate) has it: never a missed coin
    this.wordBursts?.add(e);
    this.waves?.add(e, slot); // every launch, the dropped SOL ones included; never throws
    this.ogWoke?.launched(e); // OG_WOKE (lib/og-woke.mjs, set by index.mjs): every launch is a copy for an hour; memory only, never throws
    this.storyEvents?.add(e); // the same launches; memory only, never throws
    const assetQuoted = e.depth < 1 && !!e.quoteMint && e.quoteMint !== SOL_MINT;
    if (e.depth < 1 && !assetQuoted) { this.gate?.create(e, slot); return; }
    this.#insertCreate(e, slot);
    // The map hears about the pair at once when the parent is already tracked (both modes), and
    // after the parent chain is pulled otherwise (announcePair dedupes the second try).
    this.announcePair(e.mint);
    // In "ours" mode a spawn is announced only once its sharing config names the platform (or the
    // UI reported it); the config lands in the same transaction, so it is read right away.
    const emit = () => { const c = this.model.get(e.mint); if (c && (this.model.mode === "all" || this.model.isOurCoin(c))) this.hub?.emit("coin", this.model.view(c, { all: true })); this.announcePair(e.mint); };
    this.#enrich(e.mint, e.quoteMint).catch((x) => this.log.warn(`create ${e.mint}: ${x.message}`)).finally(emit);
    this.log.info(`live: spawn ${e.symbol} (${e.mint}) depth ${e.depth} under ${e.quoteMint ?? "SOL"}`);
  }
  /**
   * A launch the trending gate passed (lib/trend-gate.mjs): recorded in trend_gate with what it measured and its market
   * cap at the pass. With mode "on" it is promoted while the rolling hour has room (TREND_GATE_PER_HOUR); past it the pass
   * waits up to gateHoldS (gateRelease: the most counted buyers first as room frees) or, without a hold, is recorded
   * capped. A promoted launch is inserted from its CreateEvent and the trades the gate kept are stored in order. They are
   * stored as read-back rows (model.storeFilled: the coin rows count them, no SSE, no wake-up, no attention bucket), each
   * after its own reserves, so its price is right; live trades from here on take the normal path. It is Discover-only
   * (model.markDiscoverOnly): Discover, trending, the coin page and trading have it, the map does not until it is a parent.
   * A pass whose coin is already in the tree (a coin launched quoted in it pulled it in, ensureAncestors, during the
   * gate's watch or the hold) is recorded "tree": it uses no slot, is not flagged, and the trades kept for it are stored.
   */
  #gatePass(c, why) {
    try { this.model.xLine?.hot(c.mint); } catch { /* X_LINE: its post is read sooner; nothing else depends on it */ }
    const last = c.last ?? null, sol = this.model.solUsd;
    const mcapUsd = last && sol && Number(last.virtualTokenReserves) > 0 ? (Number(last.virtualQuoteReserves) / 1e9) / (Number(last.virtualTokenReserves) / 1e6) * 1e9 * sol : null;
    const pass = { c, why, mcapUsd: mcapUsd != null ? Math.round(mcapUsd) : null };
    if (this.model.provisional?.has(c.mint) && this.#inTree(c.mint)) return this.#confirm(pass);
    if (this.gateMode !== "on") return this.#gateDecide(pass, "shadow");
    return this.#gateAdmit(pass);
  }
  /**
   * The admission of a pass under TREND_GATE=on (a launch's own, or a TREND_REJUDGE dropped launch's): "tree" when it is
   * in the tree already, promoted while the rolling hour (and minute) has room, else held up to gateHoldS or capped.
   */
  #gateAdmit(pass) {
    const { c } = pass;
    this.gateRelease();
    if (this.#inTree(c.mint)) return this.#gateDecide(pass, "tree");
    if (this.#gateRoom() > 0) return this.#gateDecide(pass, "promoted");
    if (this.gateHoldS <= 0) return this.#gateDecide(pass, "capped");
    this.gateHeld.set(c.mint, { ...pass, heldAt: nowS() }); this.#count(pass, "held");
    if (this.gateHeld.size > this.gateHeldMax) { const weak = this.#gateBest(-1); this.gateHeld.delete(weak.c.mint); this.#count(weak, "expired"); this.#gateDecide(weak, "capped"); }
  }
  /**
   * TREND_EARLY: a launch the gate still watches reached the New list's minimum with a few buyers past the launch's own
   * slots. With "on" it is promoted now, flagged provisional (model.provisional): the New list, its coin page and trading
   * have it at once, while Trending and all it reads (lib/trend-gate.mjs inTrending), the tagger and the budget for linked
   * posts do not, until it passes the gate (#confirm). One that never passes stays provisional, and is off the map as any
   * promoted coin. Over its own limits it is looked at again at its next trade. "shadow" only counts.
   */
  /** X_LINE: a watched launch's first trade at or past the line's floor (NEW_POST_MCAP) moves its post to the floor lane; once per launch. */
  #lineCap(mint, e) {
    const x = this.model.xLine, c = this.gate.watched.get(mint), sol = this.model.solUsd, vt = Number(e.virtualTokenReserves);
    if (!c || c.lineCap || !(sol > 0) || !(vt > 0) || !(x.floor > 0)) return;
    const mcapUsd = (Number(e.virtualQuoteReserves) / vt) * 1e6 * sol; // lamports per base unit x 1 bn tokens
    if (!(mcapUsd >= x.floor)) return;
    c.lineCap = true;
    try { x.cap(mint, mcapUsd); } catch { /* X_LINE only */ }
  }
  #early(mint, e) {
    const c = this.gate.watched.get(mint), cfg = this.earlyCfg, sol = this.model.solUsd, vt = Number(e.virtualTokenReserves);
    if (!c || c.early || c.late < cfg.buyers || !(sol > 0) || !(vt > 0)) return;
    const mcapUsd = (Number(e.virtualQuoteReserves) / vt) * 1e6 * sol; // lamports per base unit x 1 bn tokens
    if (!(mcapUsd >= cfg.mcap)) return;
    if (!c.lineHot) { c.lineHot = true; try { this.model.xLine?.hot(mint); } catch { /* X_LINE only */ } } // being bought now (X_LINE P2)
    if (this.earlyMode !== "on") { if (!c.earlySeen) { c.earlySeen = true; this.earlyCounts.let++; } return; }
    const now = nowS();
    while (this.earlyAt.length && now - this.earlyAt[0] >= 3600) this.earlyAt.shift();
    let last = 0;
    for (let i = this.earlyAt.length - 1; i >= 0 && now - this.earlyAt[i] < 60; i--) last++;
    if (this.earlyAt.length >= cfg.perHour || last >= cfg.perMin) { if (!c.earlyWaited) { c.earlyWaited = true; this.earlyCounts.waited++; } return; }
    if (this.#inTree(mint)) return;
    this.earlyAt.push(now); this.earlyCounts.let++;
    const why = { at: now, secs: now - c.t, late: c.late, counted: c.counted, inflowSol: Math.round(c.inflow * 100) / 100, wallets: c.w.size, trades: c.nTrades };
    // the record first: a restart right after knows the coin as provisional, never as passed
    try { this.model.db.trendGatePut({ mint, at: now, createdAt: c.t, outcome: "early", symbol: c.create.symbol || null, name: c.create.name || null, mcapUsd: Math.round(mcapUsd), why }); }
    catch (x) { this.log.warn(`trend gate: early ${mint}: ${x.message}`); return; }
    if (this.gateTotals) this.gateTotals.early = (this.gateTotals.early ?? 0) + 1;
    this.model.provisional.add(mint);
    this.log.info(`trend gate: early ${c.create.symbol ?? "?"} (${mint}) ${c.late} buyers in ${why.secs} s, $${Math.round(mcapUsd / 1000)}k`);
    try { this.#promote(c, why, { early: true }); } catch (x) { this.log.warn(`trend gate: promote early ${mint}: ${x.message}`); return; }
    c.early = true; c.trades = [];
  }
  /** A watch the gate ended without a pass: STORY_INDEX's outcome row; TREND_REJUDGE remembers the launch (not one let in early). */
  #gateExpired(c, why) {
    this.model.storyIndex?.swept(c, why);
    if (this.rejudge && !c.early) this.rejudge.remember(c.create, c.slot, this.#launchFlowOf(c, why === "never"));
  }
  /**
   * TREND_REJUDGE: the launcher's base amounts bought and sold in the launch's first DEAD_SOLD_S, from the trades the gate
   * kept (recorded as the coin's launch_flow fact, which a late entry's stored rows cannot give). `complete`:
   * the watch ran the whole span with every trade kept.
   */
  #launchFlowOf(c, ended) {
    const who = c.create?.creator, t0 = Number(c.create?.timestamp) || c.t;
    if (!who || !Number.isFinite(t0)) return null;
    let bought = 0, sold = 0;
    for (const { e } of c.trades) {
      const t = Number(e.timestamp);
      if (e.user !== who || !(t >= t0 && t < t0 + DEAD_SOLD_S)) continue;
      const a = Number(e.tokenAmount ?? e.baseAmount) || 0;
      if (e.isBuy) bought += a; else sold += a;
    }
    return { bought, sold, complete: !!ended && !c.full && nowS() >= t0 + DEAD_SOLD_S };
  }
  /**
   * TREND_REJUDGE: an episode passed the gate's bar. The candidate takes back the real launch (its CreateEvent, slot and
   * time) for path "dropped"; the pass is recorded in health (age at entry, buyers, inflow, market cap, whether it would
   * have made Trending's list). Shadow stops there. On: a provisional coin is confirmed (no place in the hour: it is in
   * already); a dropped launch goes through the gate's own admission (#gateAdmit: hourly cap, minute rule, hold).
   */
  #rejudgePass(c, why, launch) {
    const rj = this.rejudge, mint = c.mint;
    if (c.path === "dropped") {
      if (!launch?.create) return;
      c.create = launch.create; c.slot = launch.slot ?? null; c.t = Number(launch.create.timestamp) || c.t;
      // a launcher who sold at launch keeps no coin off Trending (owner, Dec 18: dev selling is standard practice)
    }
    const launchT = Number.isFinite(c.launchT) ? c.launchT : (this.model.get(mint)?.createdAt ?? null);
    why.ageS = Number.isFinite(launchT) ? Math.max(0, why.at - launchT) : null;
    const last = c.last ?? null, sol = this.model.solUsd;
    const mcapUsd = last && sol && Number(last.virtualTokenReserves) > 0 ? (Number(last.virtualQuoteReserves) / 1e9) / (Number(last.virtualTokenReserves) / 1e6) * 1e9 * sol : null;
    const pass = { c, why, mcapUsd: mcapUsd != null ? Math.round(mcapUsd) : null };
    let top = null;
    try { const f = this.model.coinRows?.trendFloor?.(); if (f) top = f.n < f.max || why.counted >= f.minBuyers; } catch { top = null; }
    const nm = c.create ?? {};
    rj.entered({ mint, name: nm.name || null, symbol: nm.symbol || null, ageS: why.ageS, buyers: why.counted, inflowSol: why.inflowSol, mcapUsd: pass.mcapUsd, path: c.path, top, at: why.at });
    this.log.info(`trend rejudge: ${rj.mode === "on" ? "pass" : "would"} ${nm.symbol ?? "?"} (${mint}) ${c.path}, ${why.counted} counted buyers, ${why.inflowSol} SOL in ${why.secs} s, age ${why.ageS ?? "?"} s${pass.mcapUsd ? `, $${Math.round(pass.mcapUsd / 1000)}k` : ""}`);
    if (rj.mode !== "on") return;
    if (c.path === "provisional") {
      if (!this.model.provisional.has(mint)) return;
      rj.c.let++;
      return this.#confirm(pass);
    }
    try { this.model.xLine?.hot(mint); } catch { /* X_LINE: its post is read sooner; nothing else depends on it */ }
    // its launch rows will not be stored: the launcher's flow the gate saw is recorded as the coin's launch fact
    const f = launch.flow;
    if (f?.complete) try { this.model.db.launchFlowPut?.(mint, f.bought, f.sold, c.t, null); } catch (x) { this.log.warn(`trend rejudge: launch flow ${mint}: ${x.message}`); }
    return this.#gateAdmit(pass);
  }
  /** A launch let in early passed the gate: from now on it is like any promoted coin. It takes no place in the hour: it is in already. */
  #confirm({ c, why, mcapUsd }) {
    this.model.provisional.delete(c.mint);
    const row = { mint: c.mint, at: why.at, mcapUsd, why };
    try { this.model.db.trendGateConfirm(row); } catch (x) { this.unconfirmed.set(c.mint, row); this.log.warn(`trend gate: confirm ${c.mint}: ${x.message}`); }
    // the early build's one trigger starts again now
    this.model.coinRows?.early?.delete?.(c.mint);
    if (c.trades.length) try { this.#keepTrades(c); } catch (x) { this.log.warn(`trend gate: trades ${c.mint}: ${x.message}`); } // an early promotion that failed half way
    if (this.gateTotals) { this.gateTotals.early = Math.max(0, (this.gateTotals.early ?? 0) - 1); this.gateTotals.promoted = (this.gateTotals.promoted ?? 0) + 1; }
    if (why?.rejudge) this.rejudge.c.confirmed++; else this.earlyCounts.confirmed++;
    this.log.info(`trend gate: confirmed ${c.create.symbol ?? "?"} (${c.mint}) ${why.counted} counted buyers, ${why.inflowSol} SOL in ${why.secs} s`);
    this.#announceIn(c, why);
  }
  /** Writes the confirmations sqlite refused again (every minute): one lost would make the coin provisional for good at the next start. */
  confirmRetry() { for (const [m, row] of this.unconfirmed) { try { this.model.db.trendGateConfirm(row); this.unconfirmed.delete(m); } catch { return; } } }
  /** Promotions the rolling hour still allows, and the last minute when it has a limit of its own. */
  #gateRoom() {
    const now = nowS();
    while (this.gatePromoted.length && now - this.gatePromoted[0] > 3600) this.gatePromoted.shift();
    const hour = this.gatePerHour - this.gatePromoted.length;
    if (!this.gatePerMin || hour <= 0) return hour;
    let last = 0;
    for (let i = this.gatePromoted.length - 1; i >= 0 && now - this.gatePromoted[i] < 60; i--) last++;
    return Math.min(hour, this.gatePerMin - last);
  }
  /** The held pass with the most counted buyers (then the most capped inflow, then the longest waiting); `dir` -1: the weakest. */
  #gateBest(dir = 1) {
    let best = null;
    for (const h of this.gateHeld.values()) {
      if (!best) { best = h; continue; }
      const d = (h.why.counted - best.why.counted) || (h.why.inflowSol - best.why.inflowSol) || (best.heldAt - h.heldAt);
      if (d * dir > 0) best = h;
    }
    return best;
  }
  /**
   * The held passes: one whose coin joined the tree meanwhile is recorded "tree"; one that waited past gateHoldS is
   * recorded capped; then, while there is room (#gateRoom), the strongest is promoted. Called on every pass and every
   * gateReleaseMs (start()).
   */
  gateRelease(now = nowS()) {
    if (!this.gateHeld.size) return;
    // one already in the tree leaves the hold first, before it could take a place or be recorded capped
    for (const [m, h] of this.gateHeld) if (this.#inTree(m)) { this.gateHeld.delete(m); this.#gateDecide(h, "tree"); }
    for (const [m, h] of this.gateHeld) if (now - h.heldAt > this.gateHoldS) { this.gateHeld.delete(m); this.#count(h, "expired"); this.#gateDecide(h, "capped"); }
    // with a minute rule at most a few a call: their places free together a minute after a burst, and each replay is synchronous
    for (let left = this.gatePerMin ? RELEASE_MAX : Infinity; left > 0 && this.gateHeld.size && this.#gateRoom() > 0; left--) { const h = this.#gateBest(1); this.gateHeld.delete(h.c.mint); this.#count(h, "released"); this.#gateDecideTimed(h, "promoted"); }
  }
  /** The live gate's since-start counters (health trendGate.decided); a TREND_REJUDGE pass is counted in trendRejudge alone. */
  #count(pass, k) { if (!pass?.why?.rejudge) this.gateCounts[k]++; else if (this.rejudge && k in this.rejudge.held) this.rejudge.held[k]++; }
  /** gateRelease's promotion of a held TREND_REJUDGE pass, its replay timed as the rejudge's own work (not when inside a timed call). */
  #gateDecideTimed(h, outcome) {
    if (!h.why?.rejudge || !this.rejudge || this.#rjTiming) return this.#gateDecide(h, outcome);
    const t0 = performance.now();
    try { return this.#gateDecide(h, outcome); } finally { this.rejudge.slice(performance.now() - t0); }
  }
  /** Records a pass's outcome (trend_gate; "promoted" is also the Discover-only flag model.load reads) and promotes it. */
  #gateDecide({ c, why, mcapUsd }, outcome) {
    let counted = true;
    try {
      const put = this.model.db.trendGatePut({ mint: c.mint, at: why.at, createdAt: c.t, outcome, symbol: c.create.symbol || null, name: c.create.name || null, mcapUsd, why });
      // TREND_REJUDGE: an earlier shadow / capped row of this launch becomes "promoted" (the Discover-only flag model.load
      // reads); the all-time totals follow the table (one taken off the old outcome), and a row left as it was adds nothing
      if (!put && why?.rejudge) {
        counted = false;
        if (outcome === "promoted") {
          const prior = this.model.db.trendGateOutcome?.(c.mint) ?? null;
          if (this.model.db.trendGateRedo?.({ mint: c.mint, outcome, at: why.at, mcapUsd, why })) {
            counted = true;
            if (this.gateTotals && prior && this.gateTotals[prior] > 0) this.gateTotals[prior]--;
          }
        }
      }
    } catch (x) { this.log.warn(`trend gate: record ${c.mint}: ${x.message}`); }
    if (this.rejudge) {
      // a launch passed but not let in is remembered for a later burst; a re-judged one counted
      if ((outcome === "capped" || outcome === "shadow") && !c.early && !why?.rejudge) this.rejudge.remember(c.create, c.slot, this.#launchFlowOf(c, false));
      if (why?.rejudge && (outcome === "promoted" || outcome === "tree")) this.rejudge.c.let++;
      if (why?.rejudge && outcome === "capped") this.rejudge.cappedLater(c.mint);
    }
    if (this.gateTotals && counted) this.gateTotals[outcome] = (this.gateTotals[outcome] ?? 0) + 1;
    if (outcome !== "shadow") this.#count({ why }, outcome);
    this.log.info(`trend gate: ${outcome} ${c.create.symbol ?? "?"} (${c.mint}) ${why.counted} counted buyers, ${why.inflowSol} SOL in ${why.secs} s${mcapUsd ? `, $${Math.round(mcapUsd / 1000)}k` : ""}`);
    if (outcome === "tree") { try { this.#keepTrades(c); } catch (x) { this.log.warn(`trend gate: trades ${c.mint}: ${x.message}`); } return; }
    if (outcome !== "promoted") return;
    this.gatePromoted.push(nowS());
    try { this.#promote(c, why); } catch (x) { this.log.warn(`trend gate: promote ${c.mint}: ${x.message}`); }
  }
  /** Whether `mint` is in the tree (tracked), so a pass of it has nothing to promote. */
  #inTree(mint) { return !!this.model.get(mint)?.tracked; }
  /**
   * The trades the gate (and the hold) kept for a coin that joined the tree another way, stored as read-back rows so the
   * chart has its start. The coin is tracked, so its reserves stay as the live path left them: each row is priced from
   * its own event (tradeOfEvent) at today's quote price, with no upsert. Rows the live path already stored (same sig,
   * mint, idx) are ignored by insertTrade.
   */
  #keepTrades(c) {
    const coin = this.model.get(c.mint);
    if (!coin || !c.trades?.length) return;
    const quoteUsd = this.#quoteUsd(coin), qd = this.model.quoteDecimals(coin);
    const store = () => { for (const { e, sig, slot, idx } of c.trades) {
      const t = tradeOfEvent(this.model, coin, "TradeEvent", e, { sig, slot: slot ?? 0, idx, time: e.timestamp || nowS() });
      if (!t) continue;
      this.model.storeFilled({ ...t, priceUsd: quoteUsd != null ? t.priceQuote * quoteUsd : null, valueUsd: quoteUsd != null ? units(t.quoteAmount, qd) * quoteUsd : null });
    } };
    if (typeof this.model.db?.transaction === "function") this.model.db.transaction(store); else store();
  }
  #promote(c, why = null, { early = false } = {}) {
    if (this.model.get(c.mint)?.tracked) return;
    // flagged before the insert, so the insert's own map stamp (mapdelta) already leaves it out
    this.model.markDiscoverOnly?.(c.mint);
    this.#insertCreate(c.create, c.slot);
    this.model.storyIndex?.tracked(c.mint); // (said by #insertCreate already; once per launch)
    // stream order is chain order; a stable sort on the slot alone keeps it (idx restarts in every transaction)
    const trades = [...c.trades].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
    const replay = () => { for (const { e, sig, slot, idx } of trades) {
      const coin = this.model.upsertCoin({ mint: e.mint, virtualQuoteReserves: e.virtualQuoteReserves, virtualTokenReserves: e.virtualTokenReserves, realQuoteReserves: e.realQuoteReserves, realTokenReserves: e.realTokenReserves });
      const t = tradeOfEvent(this.model, coin, "TradeEvent", e, { sig, slot: slot ?? 0, idx, time: e.timestamp || nowS() });
      const d = this.model.priceOf(coin.mint), quoteUsd = this.#quoteUsd(coin);
      this.model.storeFilled({ ...t, mint: coin.mint, priceUsd: d?.priceUsd ?? null, valueUsd: quoteUsd != null ? units(t.quoteAmount, this.model.quoteDecimals(coin)) * quoteUsd : null });
    } };
    // one transaction for the whole replay (up to maxTrades rows and coin writes), not one commit per row
    if (typeof this.model.db?.transaction === "function") this.model.db.transaction(replay); else replay();
    // TREND_REJUDGE: an episode past its kept-trades budget stored its first trades only; the reserves are the last seen
    const L = c.keptCut ? c.last : null;
    if (L?.mint === c.mint && L !== trades[trades.length - 1]?.e) this.model.upsertCoin({ mint: L.mint, virtualQuoteReserves: L.virtualQuoteReserves, virtualTokenReserves: L.virtualTokenReserves, realQuoteReserves: L.realQuoteReserves, realTokenReserves: L.realTokenReserves });
    this.hot.add(c.mint);
    this.#announceIn(c, why, { early });
    // no SSE "coin" event: that event feeds the map, which leaves a Discover-only coin out (Discover reads its own lists)
  }
  /** Tells the tagger (not of one let in early) and the New list of a coin the gate let in. */
  #announceIn(c, why, { early = false } = {}) {
    // the narrative tagger (lib/narrtags.mjs), when the server runs it, reads the coin now, at the head of its line, so it
    // lands under its story within minutes; until then lib/stories.mjs places it by name (a story title that names it)
    if (!early) try { this.model.coinRows?.narr?.offer?.(c.mint, why?.counted ?? 0, { hot: true }); } catch (x) { this.log.warn(`trend gate: tag offer ${c.mint}: ${x.message}`); }
    // the New list, when somebody reads it, says the coin now: its kept trades were stored without passing recordTrade
    // (not for a TREND_REJUDGE entry: a late burst is no fresh launch; the New list's own one-hour window still applies)
    if (!why?.rejudge) try { this.model.newCoins?.promoted?.(c.mint); } catch (x) { this.log.warn(`trend gate: new list ${c.mint}: ${x.message}`); }
  }
  /** The coin a CreateEvent describes, straight into the tree (no RPC): curve state at creation, mint data, metadata queued. */
  #insertCreate(e, slot, extra = {}) {
    const quoted = e.virtualQuoteReserves !== "0";
    this.model.upsertCoin({
      mint: e.mint, curve: e.bondingCurve, depth: e.depth, quoteMint: e.quoteMint, creator: e.creator, launcher: e.creator, tracked: true,
      virtualTokenReserves: e.virtualTokenReserves, virtualQuoteReserves: quoted ? e.virtualQuoteReserves : e.virtualSolReserves,
      realTokenReserves: e.realTokenReserves, realQuoteReserves: "0", tokenTotalSupply: e.tokenTotalSupply, initialVirtualQuoteReserves: quoted ? e.virtualQuoteReserves : e.virtualSolReserves,
      complete: false, migrated: false, mayhem: !!e.isMayhemMode, holderReward: !!e.isHolderReward, creatorFeeBps: e.creatorFeeBps,
      createdAt: e.timestamp, createdSlot: slot ?? null, createdProbe: true, ...extra,
    });
    this.model.setMint({ mint: e.mint, decimals: 6, tokenProgram: e.tokenProgram, name: e.name || null, symbol: e.symbol || null, uri: e.uri || null, onchainAt: nowS() });
    // READ_ALL=on: words read at launch are taken at once (no second read); otherwise (and in shadow) the read is as before
    let served = false;
    if (e.uri && this.readAll) try { served = this.readAll.adopt(e.uri, e.mint); } catch (x) { this.log.warn(`read all: ${x.message}`); }
    if (e.uri && !served) this.meta?.request(e.uri, { front: true });
    this.hot.add(e.mint);
    // STORY_INDEX: a launch seen since boot is 'tracked' (its 1 / 6 / 24 h checks); others are left alone
    if (this.model.storyIndex) try { this.model.storyIndex.tracked(e.mint); } catch (x) { this.log.warn(`story index: ${x.message}`); }
  }
  /** Unknown parent (a depth-0 coin that just became one): pull its chain; then mint data and the sharing config of the coin itself. */
  async #enrich(mint, quoteMint) {
    if (quoteMint && !this.model.coins.has(quoteMint) && !this.#isListedQuote(quoteMint)) await this.ensureAncestors();
    // A parent that was only looked at on demand (untracked, memory only) is a parent now: it
    // joins the tree so the map and the leaderboard can draw the pair.
    const parent = quoteMint ? this.model.get(quoteMint) : null;
    if (parent && !parent.tracked) this.#ageOffer(this.model.upsertCoin({ mint: quoteMint, tracked: true }));
    const self = [this.model.get(mint)].filter(Boolean);
    await this.ensureMintInfo(self);
    await this.ensureShares(self, { force: true });
  }

  /**
   * MISSED_COINS look-up of one queued entry (lib/missed-coins.mjs drains them one at a time, under its caps), on this
   * indexer's own RPC (the free lane: never the user lane, never a socket). A pool entry is read for its coin first. Then:
   *  - tracked by now (the launch path, the gate or a child's ancestor walk got there first): "known", nothing done;
   *  - a plain SOL coin (curve trade quoted in SOL, or a pool quoted in WSOL): only with the gate on, never one the gate
   *    already decided (a trend_gate row), and only when its curve's oldest signature lies in a known stream gap: otherwise
   *    the gate watched its launch and it is "skipped". One that qualifies joins as the gate's promotions do: Discover-only
   *    (trend_gate outcome "missed" keeps the flag across restarts), offered to the tagger, told to the New list;
   *  - anything else (a spawn, a coin quoted in a listed asset): the launch path tracks every one, so it joins the tree as
   *    onCreate would have it (the SSE coin event, its pair), with its true creation time when the curve has 4 000
   *    signatures or fewer.
   * The coin itself comes from fetchCoin (curve, mint record, ancestors, pool and vaults: the existing on-demand path). A
   * mint without a pump curve is "skipped" (not-pump). Throws on an RPC failure, so the queue retries it later.
   */
  async #resolveMissed(q) {
    const rpc = this.rpc;
    let mint = q.kind === "mint" ? q.key : null, poolQuote = null;
    if (q.kind === "pool") {
      const pool = q.key.slice(5);
      // a mapped pool is "known" only when its coin is tracked (a look-up caches a coin and maps its pool untracked)
      const mapped = this.model.pools.get(pool);
      if (mapped && this.model.get(mapped)?.tracked) return { outcome: "known", mint: mapped };
      const [info] = await rpc.getMultipleAccounts([pool]);
      const p = info && info.owner === PUMP_AMM_PROGRAM_ID.toBase58() ? decodePool(info.data) : null;
      if (!p) return { outcome: "skipped", why: "not-a-pool" };
      mint = p.baseMint; poolQuote = p.quoteMint;
    }
    const tracked = () => !!this.model.get(mint)?.tracked;
    if (tracked()) return { outcome: "known", mint };
    if (this.missed?.isLaunched(mint)) return { outcome: "skipped", why: "seen-launch", mint };
    const curveKey = bondingCurvePda(mint).toBase58();
    const root = q.cls === "root" || (q.kind === "pool" && poolQuote === SOL_MINT);
    let created = null;
    if (root) {
      if (this.gateMode !== "on") return { outcome: "skipped", why: "gate-off", mint };
      // a "missed" row is this look-up's own, cut off before the insert (a failed upsert retried): go on with the add
      const decided = this.model.db?.trendGateOutcome?.(mint);
      if (decided && decided !== "missed") return { outcome: "skipped", why: "gate-decided", mint };
      if (q.kind === "pool") {
        // a graduated coin: one small read first. Its curve's newest signature older than every gap (less the window)
        // means it was created before all of them; most busy unknown WSOL pools are such old coins, and the full
        // probe below pages up to 4 000 signatures. No gap at all: nothing can be in one.
        const first = this.missed?.earliestGap() ?? null;
        if (first == null) return { outcome: "skipped", why: "launched-while-up", mint, createdAt: nowS(), exact: false };
        const [newest] = await rpc.getSignaturesForAddress(curveKey, { limit: 1 });
        if (newest?.blockTime && newest.blockTime < first) return { outcome: "skipped", why: "launched-while-up", mint, createdAt: newest.blockTime, exact: false };
      }
      // a busy coin (Matrioshka: tens of thousands of trades since an outage) pages further back, on its own daily page
      // budget (MISSED_COINS_PAGES_DAILY), and stops once it is past the earliest known gap (older: launched while up)
      // (shared with the age look-up, #deepPages: a deep probe reads no more pages than the day has left)
      // Each page is checked against the day (the age look-up may spend pages beside it): a deep probe stops once it is spent.
      const daily = this.#deepDaily(), left = daily - this.#deepPages().n;
      const deep = left > 4;
      created = await this.probeCreated(curveKey, { rpc, maxPages: deep ? Math.min(this.opts.missedProbePages ?? 60, left) : 4, stopBefore: deep ? (this.missed?.earliestGap?.({ minS: 600 }) ?? null) : null, onPage: () => { const n = this.#deepSpend().n; return !deep || n < daily; } });
      if (created?.olderThan) return { outcome: "skipped", why: "launched-while-up", mint, createdAt: created.createdAt, exact: false };
      if (!created?.createdAt) return { outcome: "skipped", why: "age-unknown", mint };
      if (!this.missed?.inGap(created.createdAt)) return { outcome: "skipped", why: "launched-while-up", mint, createdAt: created.createdAt, exact: true };
    }
    const c = await this.fetchCoin(mint, { rpc, noteKind: "pool" });
    if (!c) return { outcome: "skipped", why: "not-pump", mint };
    if (tracked()) return { outcome: "known", mint };
    const spawn = c.depth >= 1 || (!!c.quoteMint && c.quoteMint !== SOL_MINT);
    if (root === spawn) return { outcome: "skipped", why: "class-mismatch", mint }; // a WSOL pool of a non-SOL coin, or the reverse
    if (!created) { try { created = await this.probeCreated(c.curve ?? curveKey, { rpc }); } catch (e) { this.log.warn(`missed coins: createdAt ${mint}: ${e.message}`); } }
    if (tracked()) return { outcome: "known", mint };
    const createdAt = created?.createdAt ?? null, m = this.model.mint(mint), at = nowS();
    if (root) {
      // flagged and recorded before the insert, as a gate promotion: the insert's own map stamp already leaves it out
      this.model.markDiscoverOnly?.(mint);
      try { this.model.db?.trendGatePut?.({ mint, at, createdAt, outcome: "missed", symbol: m?.symbol ?? null, name: m?.name ?? null, mcapUsd: null, why: { missed: true, at, stream: q.stream, trades: q.trades, ...(q.why ?? {}) } }); }
      catch (x) { this.log.warn(`missed coins: record ${mint}: ${x.message}`); }
    }
    this.#ageOffer(this.model.upsertCoin({ mint, tracked: true, createdAt, createdSlot: created?.createdSlot ?? null, createdProbe: createdAt != null }));
    try { await this.#enrich(mint, c.quoteMint); } catch (x) { this.log.warn(`missed coins: enrich ${mint}: ${x.message}`); }
    this.hot.add(mint);
    if (root) this.#announceIn({ mint }, { counted: q.why?.counted ?? 0 });
    else {
      const fresh = this.model.get(mint);
      if (fresh && (this.model.mode === "all" || this.model.isOurCoin(fresh))) this.hub?.emit("coin", this.model.view(fresh, { all: true }));
      this.announcePair(mint);
    }
    this.log.info(`missed coins: added ${m?.symbol ?? "?"} (${mint}) depth ${c.depth} under ${c.quoteMint ?? "SOL"}${createdAt ? `, created ${new Date(createdAt * 1000).toISOString()}` : ""}${root ? ", Discover-only" : ""}`);
    return { outcome: "added", mint };
  }

  #onTrade(e, sig, slot, idx) {
    const coin = this.model.get(e.mint);
    if (!coin || coin.migrated) return;
    const c = this.model.upsertCoin({ mint: e.mint, virtualQuoteReserves: e.virtualQuoteReserves, virtualTokenReserves: e.virtualTokenReserves, realQuoteReserves: e.realQuoteReserves, realTokenReserves: e.realTokenReserves });
    this.#recordTrade(c, tradeOfEvent(this.model, c, "TradeEvent", e, { sig, slot: slot ?? 0, idx, time: e.timestamp || nowS() }));
    if (c.createdAt == null) this.#ageOffer(c, { trade: true });
  }
  #onPoolTrade(mint, e, sig, slot, idx) {
    const c = this.model.upsertCoin({ mint, poolBase: e.poolBaseReserves, poolQuote: e.poolQuoteReserves });
    if (c.createdAt == null) this.#ageOffer(c, { trade: true });
    const t = tradeOfEvent(this.model, c, e.isBuy ? "BuyEvent" : "SellEvent", e, { sig, slot: slot ?? 0, idx, time: e.timestamp || nowS() });
    if (!t) return false;
    // Not hot: the event gives the pool's reserves after the trade (decode.mjs), so the next tick has nothing to
    // re-read for it (and the pool stream names hundreds of coins a tick). The pool's virtual quote is not in the event:
    // the rolling pass and the pricing-pool pass re-read it as before.
    return this.#recordTrade(c, t, { hot: false });
  }
  /** Stores and announces a trade; false for one already stored (both streams delivered it). */
  #recordTrade(c, t, { hot = true } = {}) {
    // One coin's chain, not the whole forest: the upsert just bumped the version, and a full
    // recompute per trade (≈ 90 ms at 15k coins) would eat the live path.
    const d = this.model.priceOf(c.mint);
    const quoteUsd = this.#quoteUsd(c);
    const trade = { ...t, mint: c.mint, priceUsd: d?.priceUsd ?? null, valueUsd: quoteUsd != null ? units(t.quoteAmount, this.model.quoteDecimals(c)) * quoteUsd : null };
    if (!this.model.recordTrade(trade)) return false;
    if (hot) this.hot.add(c.mint);
    this.hub?.emit("trade", { sig: trade.sig, mint: trade.mint, slot: trade.slot, time: trade.time, isBuy: trade.isBuy, user: trade.user, baseAmount: trade.baseAmount, quoteAmount: trade.quoteAmount, priceQuote: trade.priceQuote, priceUsd: trade.priceUsd, valueUsd: trade.valueUsd });
    return true;
  }
  #quoteUsd(c) { return this.model.quoteUsdOf(c.quoteMint); }
  #onComplete(e) {
    const c = this.model.upsertCoin({ mint: e.mint, complete: true });
    this.hot.add(e.mint);
    this.#expectPool(c);
    if (!this.model.mapHidden?.(e.mint)) this.hub?.emit("coin", this.model.view(c, { all: true })); // a Discover-only coin: no map event
    this.log.info(`live: ${e.mint} completed its curve`);
  }
  /**
   * A coin that completed its curve trades next on the pool its migration creates, and model.pools learned that pool
   * only once a refresh read the curve as migrated: the hot read right after the CompleteEvent comes before the
   * migration, and the rolling pass reached the coin 0-20 min later (more when it runs behind). Every pool trade in
   * between was dropped, the busiest minutes of a coin (Nov 15-18 2026: 70 of 73 graduated coins whose start is
   * stored go silent right after ~$45K, median 11 min, about 42k trades lost). The canonical pool is a PDA of the
   * mint and its quote (as ensurePools reads it), known before it exists: it is expected here, the first pool
   * event naming it adopts it, and the coin is re-read every tick until its pool's vaults are read. One PDA
   * search per graduation (~1 ms), none per trade.
   */
  #expectPool(c) {
    if (!c || c.migrated || this.graduating.has(c.mint)) return;
    const pool = c.pool ?? canonicalPumpPoolPdaWithQuote(pk(c.mint), normalizeQuoteMint(c.quoteMint ? pk(c.quoteMint) : null)).toBase58();
    this.graduating.set(c.mint, { pool, at: Date.now() });
    if (!this.model.pools.has(pool)) this.poolsExpected.set(pool, c.mint);
    while (this.graduating.size > GRADUATING_MAX) this.#forgetPool(this.graduating.keys().next().value);
  }
  #forgetPool(mint) {
    const g = this.graduating.get(mint);
    if (!g) return;
    this.graduating.delete(mint);
    if (this.poolsExpected.get(g.pool) === mint) this.poolsExpected.delete(g.pool);
  }
  /**
   * The first event of an expected pool: only pump's migration creates a coin's canonical pool (its creator is pump's
   * pool-authority PDA for that mint) and the event comes from pump-amm's own frame, so the coin has migrated. Its
   * trades are priced from the event's reserves with no virtual quote until the next tick reads the pool (expected 0
   * on a fresh pool: the pump-amm events that carry it are the boost's). Returns the mint, or null.
   */
  #adoptPool(pool) {
    const mint = pool ? this.poolsExpected.get(pool) : undefined;
    if (!mint) return null;
    this.poolsExpected.delete(pool);
    if (!this.model.coins.has(mint)) { this.graduating.delete(mint); return null; }
    this.model.upsertCoin({ mint, migrated: true, pool });
    this.hot.add(mint);
    this.state.poolsAdopted = (this.state.poolsAdopted ?? 0) + 1;
    this.log.info(`live: ${mint} trades on its pool ${pool}`);
    return mint;
  }
  /**
   * One tick's watch over graduating coins, given the coins it just read: a coin seen migrated with its vaults read
   * is done, one complete and not migrated is expected (a CompleteEvent the stream missed, read later), and an entry
   * older than GRADUATING_MS is dropped. A restart or a stream gap is covered by refresh's sweep (expectSweep).
   */
  #watchGraduating(fresh) {
    for (const c of fresh) {
      if (c.migrated) { if (c.poolQuoteVault) this.#forgetPool(c.mint); }
      else if (c.complete) this.#expectPool(c);
    }
    const old = Date.now() - GRADUATING_MS;
    for (const [mint, g] of this.graduating) if (g.at < old) this.#forgetPool(mint);
  }

  /**
   * A curve read held against the model's copy as it is now, not as it was when the read went out: a pump curve never
   * un-completes or un-migrates, so a read that says otherwise predates something the stream applied while it was in
   * flight (a pool event adopting the coin's pool, #adoptPool; a CompleteEvent), or a lagging node answered. Spread
   * as it came, it set `migrated` back to false and priced the coin's pool trades from the frozen curve until the next
   * tick (4700x off on the chart, Nov 19 2026 review). Its stale flags and curve reserves are dropped; the rest stays.
   */
  #oneWay(mint, cur) {
    const now = this.model.get(mint);
    if (!now || (!(now.migrated && !cur.migrated) && !(now.complete && !cur.complete))) return cur;
    const out = { ...cur };
    if (now.complete && !cur.complete) delete out.complete;
    if (now.migrated && !cur.migrated) for (const k of ["migrated", "virtualTokenReserves", "virtualQuoteReserves", "realTokenReserves", "realQuoteReserves"]) delete out[k];
    return out;
  }

  // ---------------------------------------------------------------- refresh loop
  /**
   * One tick: hot coins (live activity or API views in the last two minutes) plus a rolling slice
   * of every tracked coin sized so the whole set is re-read once per `fullRefreshMs`. Curves come
   * from one getMultipleAccounts per 100; migrated coins also get their vault balances.
   */
  async refresh({ reason = "tick" } = {}) {
    if (this.refreshing || this.stopped) return;
    this.refreshing = true;
    try {
      const all = this.model.tracked();
      if (!this.cursorRestored && all.length) this.#restoreCursor(all);
      const perTick = Math.max(50, Math.ceil(all.length * this.opts.refreshMs / this.opts.fullRefreshMs));
      const slice = all.length ? Array.from({ length: Math.min(perTick, all.length) }, (_, i) => all[(this.cursor + i) % all.length]) : [];
      this.cursor = all.length ? (this.cursor + slice.length) % all.length : 0;
      if (all.length) this.#saveCursor(all);
      const recent = Date.now() - 120_000;
      // Views older than the hot window are dead weight; on-demand coins nobody looks at any more leave memory.
      this.model.pruneTouched(120_000);
      this.model.evictUntracked();
      // Hot = live activity, recent API views, spawns the UI reported (pending "ours") and young coins:
      // all of them get their curve and sharing config re-read every tick.
      // Graduating coins too (#expectPool): until their pool's vaults are read, whatever adopted the pool.
      const hotMints = new Set([...this.hot, ...[...this.model.touched].filter(([, t]) => t > recent).map(([m]) => m), ...this.model.pendingMints(), ...this.graduating.keys()]);
      this.hot.clear();
      // The sweep rides the loop the young coins need anyway: no extra pass, and a coin it expects is read this tick.
      const sweep = this.expectSweep; this.expectSweep = false;
      for (const c of all) {
        if (this.isYoung(c)) hotMints.add(c.mint);
        if (sweep && c.complete && !c.migrated) { this.#expectPool(c); if (this.graduating.has(c.mint)) hotMints.add(c.mint); }
      }
      const set = new Map(slice.map((c) => [c.mint, c]));
      for (const m of hotMints) { const c = this.model.get(m); if (c) set.set(m, c); }
      const coins = [...set.values()];
      if (!coins.length) return;
      const newlyMigrated = new Set();
      for (const part of chunks(coins, 100)) {
        const infos = await this.rpc.getMultipleAccounts(part.map((c) => c.curve));
        // one transaction per 100 curves, not an autocommit per row (each grew the write-ahead log on its own)
        const apply = () => infos.forEach((info, i) => {
          if (!info) return;
          try {
            const cur = this.#oneWay(part[i].mint, decodeCurve(info.data, part[i].curve));
            const wasMigrated = part[i].migrated;
            this.model.upsertCoin({ mint: part[i].mint, ...cur, refreshedAt: nowS() });
            if (cur.migrated && !wasMigrated) newlyMigrated.add(part[i].mint);
          } catch { /* account changed type; keep the last state */ }
        });
        const db = this.model.db;
        if (typeof db?.transaction === "function" && db.db?.isTransaction !== true) db.transaction(apply); else apply();
      }
      try { await (this.model.flushRefreshedSliced?.() ?? this.model.flushRefreshed?.()); } catch (e) { this.log.warn?.(`refresh: refreshedAt: ${e?.message ?? e}`); }
      // Re-read the model: the objects in `coins` predate the upserts above.
      const fresh = coins.map((c) => this.model.get(c.mint)).filter(Boolean);
      await this.ensurePools(fresh.filter((c) => newlyMigrated.has(c.mint) || (c.migrated && !c.poolQuoteVault)));
      const vaults = new Map(fresh.filter((c) => c.migrated && c.poolQuoteVault && !newlyMigrated.has(c.mint)).map((c) => [c.mint, c]));
      for (const c of this.pricingSlice()) if (!newlyMigrated.has(c.mint)) vaults.set(c.mint, c);
      await this.refreshVaults([...vaults.values()]);
      this.state.lastVaultsAt = nowS();
      this.#watchGraduating(fresh.map((c) => this.model.get(c.mint)).filter(Boolean));
      await this.ensureMintInfo(fresh);
      await this.ensureShares(fresh.filter((c) => hotMints.has(c.mint) || nowS() - (c.sharesAt ?? 0) > SHARES_TTL_S), { force: true });
      for (const c of coins) { const uri = this.model.mint(c.mint)?.uri; if (uri) this.meta?.request(uri, { front: hotMints.has(c.mint) }); }
      this.state.lastRefreshAt = nowS();
      // sliced (~0.4 s of one block on the local index), and not awaited: the next tick is not skipped while it runs
      if (this.hub) this.model.statsAsync().then((s) => this.hub.emit("stats", s), (e) => this.log.warn(`stats: ${e.message}`));
    } finally { this.refreshing = false; }
  }
  /**
   * The cursor the last run saved: the index of the mint it would have refreshed next when that mint is
   * still listed (coins added or evicted before it shift indexes), else the saved index when it is still
   * inside the list, else 0 (the list got shorter: a new pass). model.tracked() keeps the db's row order
   * across restarts, so the index alone is a good fallback. Once per Indexer, on the first non-empty list.
   */
  #restoreCursor(all) {
    this.cursorRestored = true;
    try {
      const saved = this.model.db.backfillGet(REFRESH_CURSOR_KEY, null);
      if (!saved || typeof saved !== "object") return;
      const at = typeof saved.mint === "string" ? all.findIndex((c) => c.mint === saved.mint) : -1;
      this.cursor = at >= 0 ? at : Number.isInteger(saved.i) && saved.i >= 0 && saved.i < all.length ? saved.i : 0;
    } catch (e) { this.log.warn(`refresh: cursor not restored: ${e.message}`); }
  }
  /** One small row per tick (backfill_state, like the scan stamps): the index and the mint the next tick starts at. */
  #saveCursor(all) {
    try { this.model.db.backfillSet(REFRESH_CURSOR_KEY, { i: this.cursor, mint: all[this.cursor]?.mint ?? null }); } catch { /* a lost cursor only means a pass restarts at 0 */ }
  }

  // ---------------------------------------------------------------- on-demand (API)
  /**
   * Live curve state for one mint (used by eligibility and unknown-coin lookups); null when it is
   * not a pump coin. `rpc` lets request-driven callers use the "api" lane. The verdict is remembered
   * for a minute: a positive one serves the model's copy, a negative one answers without the chain.
   */
  async fetchCoin(mint, { rpc = this.rpc, noteKind = null } = {}) {
    const hit = this.fetchCache.get(mint);
    if (hit && Date.now() - hit.at < FETCH_CACHE_MS) {
      if (!hit.found) return null;
      const cached = this.model.get(mint);
      if (cached) return cached;
    }
    const result = await this.#fetchCoin(mint, rpc, noteKind);
    this.fetchCache.set(mint, { at: Date.now(), found: !!result });
    if (this.fetchCache.size > FETCH_CACHE_MAX) this.fetchCache.delete(this.fetchCache.keys().next().value);
    return result;
  }
  async #fetchCoin(mint, rpc, noteKind = null) {
    const curveKey = bondingCurvePda(mint).toBase58();
    const [info, mintInfo] = await rpc.getMultipleAccounts([curveKey, mint]);
    if (!info || info.owner !== PUMP_PROGRAM_ID.toBase58()) return null;
    const cur = this.#oneWay(mint, decodeCurve(info.data, curveKey));
    const m = mintInfo ? decodeMint(mintInfo.data, mintInfo.owner) : null;
    if (m) this.model.setMint({ mint, decimals: m.decimals, tokenProgram: m.tokenProgram, supply: m.supply, ...(m.metadata ?? {}), onchainAt: m.metadata ? nowS() : 0 });
    // READ_ALL: only the missed-coin look-up notes a launch here (noteKind "pool"); page views and searches do not
    if (this.readAll && noteKind && m?.metadata?.uri) try { this.readAll.note({ mint, uri: m.metadata.uri, name: m.metadata.name, symbol: m.metadata.symbol }, noteKind); } catch (x) { this.log.warn(`read all: ${x.message}`); }
    const known = this.model.get(mint);
    // A coin we did not track yet (a depth-0 coin without children) is kept untracked: it shows on its
    // own page and in eligibility but stays out of the feed and the leaderboard until it has a child.
    const c = this.model.upsertCoin({ mint, ...cur, tracked: known ? known.tracked : false, refreshedAt: nowS() });
    if (c.quoteMint && !this.model.coins.has(c.quoteMint) && !this.#isListedQuote(c.quoteMint)) await this.ensureAncestors({ rpc });
    if (!m?.metadata) await this.ensureMintInfo([c], { rpc });
    if (c.migrated && !c.poolQuoteVault) await this.ensurePools([c], { rpc }); else if (c.migrated) await this.refreshVaults([c], { rpc });
    return this.model.get(mint);
  }
}

/** base58 of raw bytes for memcmp filters (bs58 is a transitive dependency; a tiny encoder avoids relying on it). */
export function bs58(buf) {
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const b of buf) n = n * 256n + BigInt(b);
  let out = ""; while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; out = "1" + out; }
  return out;
}
/** The `mint` field of a TradeEvent is its first field: 32 bytes after the discriminator. */
export const peekMint = (data) => new PublicKey(data.subarray(8, 40)).toBase58();
/** A TradeEvent's `is_buy` read in place: byte 56 (discriminator 8, mint 32, sol_amount u64, token_amount u64). */
export const TRADE_IS_BUY_OFFSET = 56;
export const peekIsBuy = (data) => data.length > TRADE_IS_BUY_OFFSET && data[TRADE_IS_BUY_OFFSET] === 1;
/** The pool of a pump-amm BuyEvent / SellEvent without decoding it: both put it after the discriminator and fourteen 8-byte fields. */
export const POOL_EVENT_POOL_OFFSET = 8 + 14 * 8;
export const peekPool = (data) => (data.length >= POOL_EVENT_POOL_OFFSET + 32 ? new PublicKey(data.subarray(POOL_EVENT_POOL_OFFSET, POOL_EVENT_POOL_OFFSET + 32)).toBase58() : null);

/**
 * The `trades` row of one decoded trade event of coin `c`, priced from the event alone: a curve TradeEvent from its own
 * virtual reserves (the reserves after the trade; the quote per token of the swap when the curve has none), a pump-amm
 * Buy/SellEvent from its pool reserves after the trade plus the coin's pool virtual quote (not in the event). Never the
 * coin's current state, so the live path (right after it stored the event's reserves) and the trade gap fill (an event
 * read back hours later, lib/trade-fill.mjs) give the same price for the same event. Null when the pool has no price.
 * USD (`priceUsd`, `valueUsd`) is the caller's: the live path takes today's, the fill the price at the trade's time.
 */
export function tradeOfEvent(model, c, name, e, { sig, slot, idx, time }) {
  const bd = model.decimalsOf(c.mint), qd = model.quoteDecimals(c);
  const priceQuote = name === "TradeEvent"
    ? curvePriceQuote(e, bd, qd) ?? (units(e.quoteAmount, qd) / Math.max(units(e.tokenAmount, bd), 1e-12))
    : poolPriceQuote(e.poolQuoteReserves, e.poolBaseReserves, bd, qd, c.poolVirtualQuote);
  if (priceQuote == null) return null;
  return { sig, mint: c.mint, idx, slot, time, isBuy: !!e.isBuy, user: e.user, baseAmount: e.tokenAmount ?? e.baseAmount, quoteAmount: e.quoteAmount, userQuoteAmount: e.userQuoteAmount, priceQuote };
}
