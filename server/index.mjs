// Spore server: pump.fun family-tree indexer + JSON API + static web app. Boots the sqlite-backed
// model, the RPC budget, the live subscription and the backfill, then serves /api/* (and web/dist in
// production). No keys live here; the browser builds and signs every transaction itself.
// Configuration is validated first (lib/config.mjs) so a bad deploy fails before it binds a port.
import { LaunchLog } from "./lib/launch-log.mjs";
import { WordBursts } from "./lib/word-bursts.mjs";
import { BurstBook } from "./lib/burst-links.mjs";
import { NameCounts } from "./lib/name-counts.mjs";
import { LaunchRing } from "./lib/launch-ring.mjs";
import { StoryEvents, dbPosterReader, lineOfResult } from "./lib/story-events.mjs";
import { dbTimesRefs } from "./lib/event-times.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./lib/config.mjs";
import { Db } from "./lib/db.mjs";
import { Checkpointer } from "./lib/checkpointer.mjs";
import { Model } from "./lib/model.mjs";
import { Rpc, redact } from "./lib/rpc.mjs";
import { EventHub } from "./lib/events.mjs";
import { ImageCache, ImgWork, MetaFetcher, configureLocalMetaHost } from "./lib/meta.mjs";
import { Indexer } from "./lib/indexer.mjs";
import { ReadAll } from "./lib/read-all.mjs";
import { createApp } from "./lib/api.mjs";
import { MetaHost, DailyQuota } from "./lib/metahost.mjs";
import { Treasury } from "./lib/treasury.mjs";
import { ApiKeys } from "./lib/apikeys.mjs";
import { Jupiter } from "./lib/jupiter.mjs";
import { PnlTracker } from "./lib/pnl-tracker.mjs";
import { TradeFiller } from "./lib/trade-fill.mjs";
import { Gecko } from "./lib/gecko.mjs";
import { ChartHistory } from "./lib/chart-history.mjs";
import { Narrative } from "./lib/narrative.mjs";
import { XPosts } from "./lib/xposts.mjs";
import { XLine } from "./lib/x-line.mjs";
import { PostPush } from "./lib/post-push.mjs";
import { SiteMeta } from "./lib/site-meta.mjs";
import { Posters, knownReader } from "./lib/posters.mjs";
import { Profiles } from "./lib/profiles.mjs";
import { Holders } from "./lib/holders.mjs";
import { NarrTags, applyTagRules } from "./lib/narrtags.mjs";
import { commonFromBaseline } from "./lib/alias-rule.mjs";
import { PostLines } from "./lib/post-lines.mjs";
import { StoryIds } from "./lib/story-ids.mjs";
import { StoryHeaders } from "./lib/story-headers.mjs";
import { AgentRegistry } from "./lib/agents/registry.mjs";
import { AgentRunner } from "./lib/agents/runner.mjs";
import { createLlm } from "./lib/agents/llm.mjs";
import { AgentVault, readVaultKey } from "./lib/agents-live/vault.mjs";
import { LiveAgents, routedLlm } from "./lib/agents-live/live.mjs";
import { startReconciler } from "./lib/agents-live/reconcile.mjs";
import { idStyleFor } from "./lib/agents-live/models.mjs";
import { createImageGen, imageUrlFor } from "./lib/agents-live/imagegen.mjs";
import { createBriefStore } from "./lib/agents/brief.mjs";
import { StoryGroups } from "./lib/story-groups-live.mjs";
import { loadSubjects, TABLE_URL } from "./lib/subjects.mjs";
import { HolderBook } from "./lib/holder-book.mjs";
import { Rewards, rewardsRpc } from "./lib/rewards.mjs";
import { GroupRows } from "./lib/group-rows.mjs";
import { OgWoke } from "./lib/og-woke.mjs";
import { SpreadBook, SpreadWorker } from "./lib/wallet-spread.mjs";
import { RewardNames } from "./lib/reward-names.mjs";
import { NewCoins, warmLines } from "./lib/new-coins.mjs";
import { OlderNames } from "./lib/older-names.mjs";
import { SameTicker, fold as sameTickerFold } from "./lib/same-ticker.mjs";
import { HeaderNow, warmHeaderNow } from "./lib/header-now.mjs";
import { StoryIndex } from "./lib/story-index.mjs";
import { StoryCards } from "./lib/story-cards.mjs";
import { readFile as readLogoFile } from "node:fs/promises";
import { isPng } from "./lib/thumbs.mjs";
import { makeOutcomeLog } from "./lib/outcome-log.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const log = {
  info: (m) => console.log(`${new Date().toISOString()} ${m}`),
  warn: (m) => console.warn(`${new Date().toISOString()} WARN ${m}`),
  error: (m) => console.error(`${new Date().toISOString()} ERROR ${m}`),
};

let cfg;
try { cfg = loadConfig(process.env, { here, argv: process.argv.slice(2) }); }
catch (e) { console.error(`spore: ${e.message}`); process.exit(1); }
// settings no longer read (lib/config.mjs RETIRED_SETTINGS) or read differently now: one line each, never a stop
for (const w of cfg.warnings ?? []) log.warn(`config: ${w}`);

const db = new Db(join(cfg.dataDir, "spore.sqlite"));
// The WAL checkpoint runs in a worker thread (lib/checkpointer.mjs): in a commit on the main thread it held the loop 45-81 ms.
const checkpointer = new Checkpointer(db, join(cfg.dataDir, "spore.sqlite"), { log }).start();
db.checkpointer = checkpointer; // health
// Old trades are deleted a few rows at a time, never inside a live trade's insert (lib/db.mjs trimStep).
db.trimInSteps();
setInterval(() => { try { db.trimStep(); } catch (e) { log.warn(`trades: trim: ${e.message}`); } }, 50).unref();
const model = new Model(db, { platformWallet: cfg.platformWallet, splitBps: cfg.splitBps, platformMinBps: cfg.platformMinBps, mode: cfg.show, log });
model.load();
configureLocalMetaHost({ domain: cfg.pagesDomain, dir: join(cfg.metaDir, "m") });
const metahost = new MetaHost({ root: cfg.metaDir, domain: cfg.pagesDomain, project: cfg.pagesProject, log, ledger: db, quota: new DailyQuota(cfg.uploadQuota) });
const rpc = new Rpc({ url: cfg.rpcUrl, rps: cfg.rpcRps, concurrency: cfg.concurrency, apiRps: cfg.rpcApiRps, proxyRps: cfg.rpcProxyRps, pnlRps: cfg.pnl.backfillRps, fillRps: cfg.fill.rps, log,
  user: cfg.rpcUser && { ...cfg.rpcUser, creditsFile: join(cfg.dataDir, "rpc-user-credits.json") } });
if (rpc.user) {
  const c = rpc.user.budget.snapshot();
  log.info(`rpc: user requests (lookups, the browser's /api/rpc) go to ${rpc.user.host} at ${cfg.rpcUser.rps}/s, at most ${c.limit} credits a day (${c.used} used today); the indexer stays on ${new URL(cfg.rpcUrl).host}`);
}
const hub = new EventHub({ maxClients: cfg.sseMaxClients, maxPerIp: cfg.ssePerIp });
const imgWork = new ImgWork({ log }); // thumbnails and logo sheets render on a worker thread, never on this loop
// 8 origin downloads at once (map logos from far), at most half of them for background work (first sight, warm
// pass) so a visitor's /api/img and /api/logo-sheet never queue behind it; failures and the warm cursor live in sqlite.
const images = new ImageCache(cfg.imgDir, { log, maxBytes: cfg.imgCacheBytes, thumbMaxBytes: cfg.imgThumbBytes, concurrency: 8, work: imgWork, store: db });
// First sight: every image url the model learns (a metadata image, an asset icon) gets its 64 px thumbnail queued at once.
model.onImage = (url) => images.enqueueThumb(url);
const meta = new MetaFetcher(model, { log, concurrency: 6 });
model.metaTired = (uri) => meta.tired(uri); // a New card says "could not be read", not "reading" (lib/coinrows.mjs)
// READ_ALL (lib/read-all.mjs): every launch's metadata JSON read once at sight, through the meta fetcher's own pacer, kept in coin_file.
const readAll = cfg.readAll.mode !== "off" ? new ReadAll({ db, model, meta, pacer: meta.pacer, cfg: cfg.readAll, log }) : null;
model.readAll = readAll;
if (readAll) log.info(`read all: ${cfg.readAll.mode} (every launch's words read at sight, ${cfg.readAll.workers} at a time through the meta pacer, queue ${cfg.readAll.queue}, kept ${cfg.readAll.keepDays} days / ${cfg.readAll.maxRows} rows${cfg.readAll.mode === "on" ? "; a coin joining the tree takes its stored words" : "; nothing shown"})`);
// The word counts of every launch (lib/word-bursts.mjs): only with BURST_LINKS, which reads every launch's name stems
// (with the name counts' vocabulary, once their baseline is read) and the launches per minute (lib/burst-links.mjs).
// Only the stems are counted (words:false): the per-word list and its minCreators had one reader, the story gate retired
// on Dec 18. Burst links set their own creator floor (BURST_MIN_CREATORS) when they ask for stem candidates.
const WORD_MIN_CREATORS = 5; // unread with words:false
const burstOn = cfg.burstLinks.mode !== "off";
let nameVocab = () => null; // the name counts' vocabulary, set once they exist below
const wordBursts = burstOn
  ? new WordBursts({ cfg: { minCreators: WORD_MIN_CREATORS, words: false, stems: { windowS: cfg.burstLinks.cfg.windowS, vocab: () => nameVocab() } } })
  : null;
model.wordBursts = wordBursts;
const launchLog = cfg.launchLog ? new LaunchLog({ ...cfg.launchLog, log }) : null;
if (cfg.trendGate.mode !== "off") log.info(`trend gate: ${cfg.trendGate.mode} (${cfg.trendGate.cfg.minCounted} counted buyers + ${cfg.trendGate.cfg.minInflowSol} SOL in ${cfg.trendGate.cfg.windowS} s, first ${cfg.trendGate.cfg.earlyAfterS} s not counted${cfg.trendGate.mode === "on" ? `, at most ${cfg.trendGate.perHour} promoted an hour (${cfg.trendGate.holdS ? `passes over it wait up to ${cfg.trendGate.holdS} s, most counted buyers first` : "first come"}), Discover-only` : ""})`);
if (cfg.trendGate.rejudge.mode !== "off") { const r = cfg.trendGate.rejudge; if (cfg.trendGate.mode !== "on") log.warn("trend rejudge: off, TREND_REJUDGE needs TREND_GATE=on"); else log.info(`trend rejudge: ${r.mode} (provisional and dropped launches judged again on the gate's bar over ${cfg.trendGate.cfg.windowS} s episodes, idle ${r.idleS} s; ${r.mints} launches remembered, ${r.episodes} episodes${r.mode === "on" ? "; passes enter Trending under the gate's hourly cap" : "; counted in health trendRejudge, nothing shown"})`); }
if (launchLog) log.info(`launch log: every curve launch and trade → ${cfg.launchLog.file} (kept ${cfg.launchLog.keepHours} h)`);
// The launch ring (lib/launch-ring.mjs, always on): every launch of the last 24 h (the New view, Discover's deployer
// line, the profiles) and every launch's name features counted per hour (lib/name-counts.mjs, its baseline read in a
// worker) for BURST_LINKS, STORY_EVENTS, ALIAS_STRICT and the vocabulary. The name waves it was part of were retired on
// Dec 18 (WAVES is ignored with a warning; the wave_* tables are kept, no longer written).
const nameCounts = new NameCounts({ db, file: join(cfg.dataDir, "spore.sqlite"), launchLogFile: cfg.names.bootstrap ? cfg.launchLog?.file ?? null : null, keepDays: cfg.names.keepDays, log });
const waves = new LaunchRing({ db, model, counts: nameCounts, log });
model.waves = waves; // the ring (read as model.waves by the New view, the rows and the profiles) and health
nameVocab = () => nameCounts?.vocab?.() ?? null;
// Burst links (lib/burst-links.mjs, BURST_LINKS=shadow|on): the open bursts, memory only, re-tested
// by the stories build (at most every 15 s) against the name baseline. off: nothing is constructed.
const burstBook = burstOn && wordBursts ? new BurstBook({ words: wordBursts, baseline: () => nameCounts?.base ?? null, cfg: cfg.burstLinks.cfg }) : null;
const burstLinks = burstBook ? { mode: cfg.burstLinks.mode, book: burstBook, vocab: () => nameCounts?.vocab?.() ?? null } : null;
if (burstLinks) log.info(`burst links: ${burstLinks.mode} (${cfg.burstLinks.cfg.minCreators}+ creators in ${cfg.burstLinks.cfg.windowS} s, share at most ${cfg.burstLinks.cfg.maxShare})`);
// Story events (lib/story-events.mjs, STORY_EVENTS=shadow): every launch's subject words against the
// name baseline (bursts), event words beside a name, and settled post lines of an event kind (sources), recorded in
// story_events only; nothing is shown. off: nothing is constructed and no timer runs.
const storyEvents = cfg.storyEvents.mode !== "off" && nameCounts
  ? new StoryEvents({ mode: cfg.storyEvents.mode, db, base: () => nameCounts.base ?? null, known: knownReader(), posters: dbPosterReader(db), log, headers: cfg.eventHeaders.mode,
    times: cfg.storyEvents.times !== "off" ? { mode: "on", refs: dbTimesRefs({ db, model }) } : null }).start()
  : null;
model.storyEvents = storyEvents; // health
if (storyEvents) { model.onDescription = (mint, text, creator) => storyEvents.description(mint, text, creator); log.info(`story events: shadow (bursts, event words and sourced post lines recorded in story_events; nothing shown)${storyEvents.times ? "; event times on (event_times / event_coins: first coin, source times, story ties, buyer peaks)" : "; event times off"}`); }
// Event headers (EVENT_HEADERS=shadow|on, needs STORY_EVENTS=shadow and POST_LINES=on): a sourced row's header, built by
// code from its source line, on the Discover cards tied to it (on: curated news accounts only; shadow: recorded only).
if (storyEvents && cfg.eventHeaders.mode !== "off") { model.coinRows?.attach({ events: { mode: cfg.eventHeaders.mode, source: storyEvents } }); log.info(`event headers: ${cfg.eventHeaders.mode}${cfg.eventHeaders.mode === "on" ? " (curated news accounts' headers shown; others recorded only)" : " (recorded on story_events rows; no card changes)"}`); }
// Story cues (STORY_CUES=shadow|on, lib/story-cues.mjs; Fable plan step 6): one quiet "why now" pill per Discover story
// card (News, Back, Update; New counted only). shadow: computed and counted in health; on: sent as `cue`.
if (cfg.storyCues.mode !== "off") { model.coinRows?.attach({ cues: { mode: cfg.storyCues.mode, store: db } }); log.info(`story cues: ${cfg.storyCues.mode}${cfg.storyCues.mode === "on" ? " (pills sent on Discover cards; New counted only)" : " (counted in health; no card changes)"}${cfg.storyCues.mode === "on" && cfg.eventHeaders.mode !== "on" ? "; News held while EVENT_HEADERS is not on" : ""}`); }
// Story heads (STORY_HEAD_FRESH=on, STORY_POST_UNREAD=shadow|on): a young post heads a grouped card over an old one;
// coins linking the same unread post are one story (shadow: counted in health coinRows.storyHeads)
// BURST_DATED, STANDING_AFFAIRS (shadow|on): undated coins don't make a burst; a standing figure's subject card is one affair
if (cfg.storyHeads.fresh || cfg.storyHeads.unread !== "off" || cfg.storyHeads.dated !== "off" || cfg.storyHeads.affairs !== "off") { model.coinRows?.attach({ heads: cfg.storyHeads }); log.info(`story heads: fresh ${cfg.storyHeads.fresh ? "on" : "off"}, unread posts ${cfg.storyHeads.unread}, undated bursts ${cfg.storyHeads.dated}, standing affairs ${cfg.storyHeads.affairs}`); }
// SAME_NAME (shadow|on; docs/SAME-NAME-SPEC.md): coins with the same name and ticker are one Discover card (shadow:
// counted in health coinRows.sameName, the page unchanged)
if (cfg.sameName.mode !== "off") { model.coinRows?.attach({ sameName: cfg.sameName.mode }); log.info(`same name: ${cfg.sameName.mode}${cfg.sameName.mode === "shadow" ? " (5m builds group twice; counted in health, no card changes)" : ""}`); }
// COIN_LINE_FALLBACK=on (docs/HEADER-FALLBACK-SPEC.md): a read coin with no line of its own is quoted, else named by
// the narrative it is filed under, before "No story yet" (health coinRows.lineFallback counts it in both modes)
if (cfg.lineFallback.mode === "on") { model.coinRows?.attach({ lineFallback: "on" }); log.info("coin line fallback: on (read coins with no line: quote, else Filed under)"); }
// LORE_FALLBACK=shadow|on (lib/lore.mjs): headers with no model line say what the coin is from stored text (post, quoted
// post, description, narrative), else "No story told"; shadow counts it in health `lore`, the page unchanged
if (cfg.lore.mode !== "off") { model.coinRows?.setLore(cfg.lore.mode); log.info(`lore fallback: ${cfg.lore.mode}${cfg.lore.mode === "shadow" ? " (counted in health lore; no card changes)" : " (headers from stored post, quoted post, description, narrative)"}`); }
// HEADER_ONE=shadow|on (lib/coin-lines.mjs headerQuote): one quote picker and one ladder for New and Trending headers;
// shadow counts the differences in health coinRows.headerOne, the page unchanged
if (cfg.headerOne.mode !== "off") { model.coinRows?.setHeaderOne(cfg.headerOne.mode); log.info(`header one: ${cfg.headerOne.mode}${cfg.headerOne.mode === "shadow" ? " (counted in health coinRows.headerOne; no card changes)" : " (one picker for New and Trending headers)"}`); }
// LORE_SITE / LORE_PAIR=shadow|on (the lore-headers design 2): rungs of that ladder, so only with LORE_FALLBACK shadow or
// on. The site reader (lib/site-meta.mjs) reads the linked sites of listed coins on its own queue, SITE_DAILY a day; shadow
// reads and stores them and counts what they would head (health lore.site / lore.pair), the page unchanged.
const siteMeta = cfg.lore.mode !== "off" && cfg.lore.site !== "off" ? new SiteMeta({ daily: cfg.lore.siteDaily, db, log }).start() : null;
if (cfg.lore.mode !== "off" && (cfg.lore.pair !== "off" || siteMeta)) {
  model.coinRows?.setLoreRungs({ pair: cfg.lore.pair, site: cfg.lore.site, reader: siteMeta });
  log.info(`lore rungs: pair ${cfg.lore.pair}, site ${siteMeta ? `${cfg.lore.site} (at most ${cfg.lore.siteDaily} pages a day)` : "off"}${cfg.lore.pair === "shadow" || cfg.lore.site === "shadow" ? " (shadow: counted in health lore; no card changes)" : ""}`);
} else if (cfg.lore.mode === "off" && (cfg.lore.pair !== "off" || cfg.lore.site !== "off")) log.info("lore rungs: LORE_PAIR / LORE_SITE need LORE_FALLBACK shadow or on; left off");
// KIND_NEWS=on (docs/KIND-TAG-SPEC.md Part A): a headline that is a fresh post line of kind "event" carries `news`, and
// the page draws "News" from it alone (health coinRows.kindNews counts it in both modes)
if (cfg.kindNews.mode === "on") { model.coinRows?.attach({ kindNews: "on" }); log.info("kind news: on (News from the post line, not the narrative kind)"); }
// WAVE_CARDS=shadow|on (docs/THEME-CARDS-SPEC.md Stage 2, lib/wave-cards.mjs): the cards and single coins whose coins share
// a topic tag running hot now are one Discover card (shadow: counted in health coinRows.waveCards, the page unchanged).
// The tags are the tagger's (TOPIC_TAGS); without the tagger there is nothing to read and the pass does not run.
if (cfg.waveCards.mode !== "off") { model.coinRows?.attach({ waveCards: cfg.waveCards.mode, waveStanding: { add: cfg.waveCards.standing, allow: cfg.waveCards.allow } }); log.info(`wave cards: ${cfg.waveCards.mode}, standing tags ${model.coinRows?.waveStanding?.size ?? "?"} (WAVE_STANDING +${cfg.waveCards.standing.length}, WAVE_ALLOW -${cfg.waveCards.allow.length})${cfg.waveCards.mode === "shadow" ? " (counted in health, topic_hours written hourly; no card changes)" : ""}${cfg.narrTags.on ? "" : " (no tagger: NARRATIVES is off, nothing to read)"}`); }
// WAVE_HEADER=on (docs/THEME-CARDS-SPEC.md Stage 3 Part A, lib/wave-cards.mjs rule 7): a wave card's header is built from
// the wave itself (its counts, a post only when about the wave, else its most-bought coin); off: as before
if (cfg.waveHeader.mode === "on") { model.coinRows?.attach({ waveHeader: "on" }); log.info(`wave header: on${cfg.waveCards.mode === "on" ? "" : ` (WAVE_CARDS is ${cfg.waveCards.mode}: no wave card is shown)`}`); }
// WAVE_WORDS=on (docs/THEME-CARDS-SPEC.md Stage 4, lib/wave-cards.mjs rule 8): a tag that contains another ("post quantum")
// also counts for it ("quantum") when 2+ page coins store that one; counting only, rows keep their stored tags; off: as before
if (cfg.waveWords.mode === "on") { model.coinRows?.attach({ waveWords: "on" }); log.info(`wave words: on${cfg.waveCards.mode === "off" ? " (WAVE_CARDS is off: nothing is counted)" : ""}`); }
// WAVE_THEMES=shadow|on (docs/THEME-CARDS-SPEC.md Stage 5, lib/themes.mjs): the local model is asked which page tags name
// the same subject (tags only; the tagger's local route only), links stored in tag_links and joined into
// themes, reported in health coinRows.waveCards.themes and theme-links.log in the data dir. The page is unchanged in both
// modes: "on" behaves as shadow until the wave pass counts themes.
if (cfg.waveThemes.mode !== "off") {
  model.coinRows?.attach({ waveThemes: { mode: cfg.waveThemes.mode, bases: cfg.waveThemes.bases, logFile: join(cfg.dataDir, "theme-links.log") } });
  const why = [cfg.waveCards.mode === "off" ? "WAVE_CARDS is off: no page is counted, nothing is asked" : null, cfg.narrTags.local?.mode === "off" ? "NARRATIVE_LOCAL is off: no local model, nothing is asked" : null].filter(Boolean);
  log.info(`wave themes: ${cfg.waveThemes.mode}${cfg.waveThemes.mode === "on" ? " (behaves as shadow for now: themes are not counted by the wave pass)" : ""}, links asked of the local model only, page unchanged (WAVE_BASES +${cfg.waveThemes.bases.length}; log ${join(cfg.dataDir, "theme-links.log")})${why.length ? ` (${why.join("; ")})` : ""}`);
}
log.info(`launch ring: on (24 h of launches; name counts kept ${cfg.names.keepDays} days${nameCounts.launchLogFile ? `, bootstrap from ${cfg.launchLog.file} once` : ""})`);
const indexer = new Indexer({ rpc, model, meta, hub, log, opts: { backfill: cfg.backfill, backfillLimit: cfg.backfillLimit, refreshMs: cfg.refreshMs, fullRefreshMs: cfg.fullRefreshMs, wsUrl: cfg.wsUrl, wsHelius: cfg.wsHelius, createdAtProbe: cfg.createdAtProbe, ageProbe: cfg.ageProbe, livePools: cfg.livePools, launchLog, trendGate: cfg.trendGate, missedCoins: cfg.missedCoins, missedProbePages: cfg.missedCoins.probePages, missedPagesDaily: cfg.missedCoins.pagesDaily, wordBursts, waves, storyEvents, readAll } });
// MISSED_COINS (lib/missed-coins.mjs): live trades of coins the index never learned (launched in a stream gap) are queued; "on"
// adds them on the indexer's own free RPC lane under its caps. Its timer is the indexer's (indexer.stop() clears it).
if (cfg.missedCoins.mode !== "off") { const m = cfg.missedCoins.cfg; log.info(`missed coins: ${cfg.missedCoins.mode}${cfg.missedCoins.mode === "on" ? ` (at most ${m.perMin} look-ups a minute, ${m.daily} a day, queue ${m.queueMax}, free RPC lane)` : " (counted in health missedCoins; no RPC)"}; plain SOL coins ${cfg.trendGate.mode === "on" ? `once ${m.buyers} counted buyers put in ${m.sol} SOL within ${m.windowS} s, created in a stream gap` : "left out (TREND_GATE is not on)"}`); }
if (cfg.ageProbe.mode === "on") log.info(`age probe: on (undated coins that trade: up to ${cfg.ageProbe.pages} pages each, ${cfg.ageProbe.perMin} a minute, ${cfg.missedCoins.pagesDaily} pages a day shared with missed coins less ${cfg.ageProbe.reserve ?? Math.floor(cfg.missedCoins.pagesDaily / 4)} kept for them, free RPC lane)`);
// Partner keys for /v1 (DESIGN §12): verified per request, usage counters written every 30 s.
const apiKeys = new ApiKeys(db, { log }).start();
const treasury = new Treasury({ model, rpc, platformWallet: cfg.platformWallet, ttlMs: cfg.treasuryTtlMs, log });
// Root agents (DESIGN §13), phase 0: AGENTS=dry proposes and simulates launches, never signs or sends;
// AGENTS=off (default) runs nothing and the read-only API still serves what is stored. They read and
// simulate on the api RPC lane, so they can never starve the indexer.
const agentRegistry = new AgentRegistry(db);
// The agent wallet vault (DESIGN §13.1) serves root launches in every mode: POST /api/agents/prepare
// makes the wallet whose address goes into the root's three-way split. Without a vault key, root
// launches are refused by the browser's policy check (it needs an agent address).
let agentVault = null;
if (cfg.agents.vaultKeyFile) {
  try { agentVault = new AgentVault({ dir: join(cfg.dataDir, "agents", "wallets"), vaultKey: readVaultKey(cfg.agents.vaultKeyFile) }); }
  catch (e) { console.error(`spore: agent vault: ${e.message}`); process.exit(1); }
}
// AGENTS=live: the dry runner stays the idea engine (its own loop off), every call paid by the agent
// that is running (routedLlm), and LiveAgents adds wallet, budget, launch, claim and top-up.
const live = cfg.agents.mode === "live";
// The owner's keyed provider (LLM_URL + LLM_KEY_FILE): the dry run's model, and under AGENTS=live with
// AGENT_AI_RAIL=keyed the model every agent thinks with, each call booked against its root.
const keyedLlm = createLlm({ url: cfg.llm.url, keyFile: cfg.llm.keyFile, model: cfg.llm.model || "claude-sonnet-5-5", log });
const imageGen = createImageGen({ url: cfg.llm.imageUrl ?? imageUrlFor(cfg.llm.url), keyFile: cfg.llm.keyFile, model: cfg.llm.imageModel, size: cfg.llm.imageSize, usdPerImage: cfg.llm.imageUsd, log });
const router = live ? routedLlm() : null;
const llm = live ? router : keyedLlm;
// Owner briefs (DESIGN §13.3): DATA_DIR/agents/briefs.json, set with scripts/agent-brief.mjs, re-read when it changes.
const agentBriefs = createBriefStore(cfg.dataDir, { log });
const agentRunner = new AgentRunner({ registry: agentRegistry, model, rpc: rpc.lane("api"), hub, llm, log, briefs: agentBriefs,
  cfg: { ...cfg.agents, platformWallet: cfg.platformWallet, splitBps: cfg.splitBps, launchFeeSol: cfg.launchFeeSol, pagesDomain: cfg.pagesDomain, dataDir: cfg.dataDir } });
const liveAgents = live ? new LiveAgents({ runner: agentRunner, router, registry: agentRegistry, model, rpc: rpc.lane("api"), metaHost: metahost, hub, log, keyedLlm, imageGen,
  cfg: { dataDir: cfg.dataDir, vaultKeyFile: cfg.agents.vaultKeyFile, model: cfg.agents.model, aiRail: cfg.agents.aiRail, llmIdStyle: idStyleFor(cfg.llm.url), platformWallet: cfg.platformWallet, splitBps: cfg.splitBps, startUsd: cfg.agents.startUsd, reserveSol: cfg.agents.reserveSol, aiFloorUsd: cfg.agents.aiFloorUsd, aiTargetUsd: cfg.agents.aiTargetUsd, dailyUsdPerAgent: cfg.agents.dailyUsdPerAgent, dailyUsdTotal: cfg.agents.dailyUsdTotal, payoutAddress: cfg.agents.payoutAddress, keepSol: cfg.agents.keepSol, launchEveryTicks: cfg.agents.launchEveryTicks },
  deps: { vault: agentVault } }) : null;
if (live && cfg.agents.aiRail === "keyed" && !keyedLlm.available) log.warn("agents: live with the keyed rail but no model key (LLM_URL + LLM_KEY_FILE): agents will use template names and logos");
// Prepared wallets are bound from the chain in every mode (the browser's report is best effort).
const stopReconciler = agentVault ? startReconciler({ vault: agentVault, model, registry: agentRegistry, log }) : () => {};
const jupiter = cfg.jupiter.enabled ? new Jupiter({ url: cfg.jupiter.url, apiKey: cfg.jupiter.apiKey, rps: cfg.jupiter.rps, log }) : null;
// Wallet profit and loss: tracked wallets keep their trades (the model's live hook), and each one's older history is
// read once on its own RPC lane (RPC_URL only), throttled to PNL_BACKFILL_RPS; started once the indexer is up.
const pnl = new PnlTracker({ model, rpc: rpc.lane("pnl"), cfg: cfg.pnl, log });
// Trade gap fill: the trades the live streams missed (a restart, a reconnect) are read back when a coin's chart is opened,
// on their own RPC lane (RPC_URL only). Made before the indexer starts: its streams report their gaps to model.tradeFill.
const tradeFill = new TradeFiller({ model, rpc: cfg.fill.enabled ? rpc.lane("fill") : null, cfg: cfg.fill, streams: () => [indexer.live, indexer.livePools].filter(Boolean), log });
// Chart history: the coin page's chart also shows the time before a coin's first stored trade, from GeckoTerminal's
// public candles, and where it has none, from a few transactions read on the fill's lane while the fill is idle.
const chartHistory = cfg.history.enabled
  ? new ChartHistory({ model, gecko: new Gecko({ perMin: cfg.history.geckoPerMin, daily: cfg.history.geckoDaily, db, log }),
    rpc: cfg.history.sample ? rpc.lane("fill") : null, fill: tradeFill, cfg: cfg.history, log })
  : null;
// Linked posts: the X posts a family's coins link in their metadata (GET /api/narrative/:mint); their texts come from
// X's public embed API, a few a minute, each stored once (no text is ever withheld for its words).
// X_LINE (lib/x-line.mjs; off by default; needs READ_ALL): one priority line for every post read that is not a page's
// own. Its floor reads a launch's market cap from the trend gate's last trade of it, or the tracked coin's row.
if (cfg.xLine.mode !== "off" && !readAll) log.warn("x line: off, X_LINE needs READ_ALL shadow or on");
const lineCap = (mint) => {
  const e = indexer.gate?.watched?.get(mint)?.last, vt = Number(e?.virtualTokenReserves), sol = model.solUsd;
  if (vt > 0 && sol > 0) { const v = (Number(e.virtualQuoteReserves) / vt) * 1e6 * sol; if (Number.isFinite(v)) return v; } // lamports per base unit x 1 bn tokens
  // a tracked coin: the model's price from reserves only (memory; no stored-trade read on the line's path)
  const c = model.coins.get(mint);
  if (!c?.tracked || !model.coinRows?.capAt) return null;
  try { const usd = Number(model.priceOf(mint)?.priceUsd); return usd > 0 ? model.coinRows.capAt(c, usd) : null; } catch { return null; }
};
const xLine = cfg.xLine.mode !== "off" && readAll && cfg.narrative.enabled && cfg.narrative.posts
  ? new XLine({ mode: cfg.xLine.mode, max: cfg.xLine.max, backlog: cfg.xLine.backlog, floor: cfg.newView.postMcap, capOf: lineCap, fileOf: (mint) => readAll.fileOf(mint) })
  : null;
const narrative = cfg.narrative.enabled
  ? new Narrative({ model, posts: cfg.narrative.posts ? new XPosts({ perMin: cfg.narrative.perMin, daily: cfg.narrative.daily, newDaily: cfg.narrative.newDaily, retry: cfg.postRetry.mode, line: xLine, db, log }) : null, log })
  : null;
// the trend gate's passes and early promotions mark a mint hot (lib/indexer.mjs): its post moves to P2
// and a watched launch crossing the floor (NEW_POST_MCAP) moves its P4 post to the floor lane (cap)
model.xLine = xLine && narrative?.posts ? { hot: (mint) => narrative.posts.lineHot(mint), cap: (mint, usd) => xLine.cap(mint, usd), floor: cfg.newView.postMcap } : null;
if (xLine) log.info(`x line: ${cfg.xLine.mode} (shared posts, coins bought now, pairs, then the rest newest first; at most ${cfg.xLine.max} waiting; floor $${cfg.newView.postMcap} past ${cfg.xLine.backlog} waiting${cfg.xLine.mode === "on" ? "; lane asks wait in the line" : "; counted in health narrative.posts.line, reads as before"})`);
// Poster roles (lib/posters.mjs, POSTER_STATS, default on): the handles of the stored posts coins link, counted from
// stored rows only (no network, no model): a measured role per handle and the curated labels of data/known-posters.json
// on Discover's origin line. Coins are queued by the stories build (model.posters.note) and counted every 30 s.
const posters = cfg.posterStats.on ? new Posters({ db, model, log }).start() : null;
model.posters = posters; // the stories build and health
// Holder facts of the Discover rows (dev and top-10 shares): read only for coins a list shows, one coin at a time, at
// most 30 calls a minute, on the RPC's own "holders" lane (RPC_URL only, never the metered user endpoint), cached 5 min.
// Off unless HOLDERS=1 (lib/config.mjs): without it the rows carry the sniper share only.
const holders = cfg.holders ? new Holders({ model, rpc: rpc.lane("holders"), log }) : null;
// Narrative tags (lib/narrtags.mjs): only with NARRATIVES=on. A language model files coins with enough buyers under
// short story titles for the Discover story cards, on the local model (its route, lib/local-model.mjs). Without
// the switch nothing is constructed: no client, no timer, and /api/stories answers as before.
// Answers made under older tagging rules are deleted once (a few thousand rows at most), with the tagger on or off.
applyTagRules(db, log);
// ALIAS_STRICT: a one-word alias that launch names use commonly (the waves' name baseline, share >= 2e-4) is no join key
const narrTags = cfg.narrTags.on ? new NarrTags({ model, db, cfg: cfg.narrTags.aliasStrict !== "off" ? { ...cfg.narrTags, aliasCommon: commonFromBaseline(() => nameCounts?.base ?? null) } : cfg.narrTags, posts: narrative?.posts ?? null, images, log }) : null;
// TOPIC_TAGS=on (docs/THEME-CARDS-SPEC.md Stage 1, lib/topics.mjs): every read also stores the coin's topic tags; page
// coins read before it are asked for them alone on the local model only (health narrTags.topics); no page change
if (narrTags?.on && cfg.narrTags.topics) log.info(`topic tags: on (asked with every read, stored per coin; older page coins re-asked ${narrTags.localRoute ? `on the local model ${narrTags.localRoute.model} only, while it answers` : "never: no local model (NARRATIVE_LOCAL off)"}; no page change)`);
// Post lines (lib/post-lines.mjs): only with POST_LINES=on beside a running tagger. One model-written "subject: what
// happened" line per starting post on Discover, on the tagger's local model (its route).
const postLines = narrTags?.on && cfg.postLines.on ? new PostLines({ db, cfg: cfg.narrTags, on: true, keep: cfg.postLines.keep === true, route: narrTags.localRoute, log,
  // story events (shadow): every settled line is offered; only event kinds and rumour lines naming a subject are kept
  onResult: storyEvents ? (r) => { const x = lineOfResult(r); if (x) storyEvents.line(x); } : null }) : null;
// Story links (docs/STORY-LINKS-SPEC.md; STORY_LINKS=off|shadow|on, needs NARRATIVES=on): the tagger also reads each
// coin's named things (lib/entities.mjs). shadow: Discover groups as before and a second grouping with links is
// compared once a minute (table story_link_diffs). on: the page groups with links, each story keeps an id in sqlite
// (lib/story-ids.mjs) and a story of 2+ coins gets a checked model header (lib/story-headers.mjs) on the tagger's
// local model (its route). off: nothing is constructed.
const linksMode = narrTags?.on ? cfg.storyLinks.mode : "off";
const storyIds = linksMode === "on" ? new StoryIds({ db, log }) : null;
const storyHeaders = storyIds ? new StoryHeaders({ db, ids: storyIds, cfg: cfg.narrTags, on: true, updates: narrTags?.updates ?? null, thin: cfg.storyHeaders.thin, checks: cfg.storyHeaders.checks, route: narrTags?.localRoute ?? null, log }) : null;
const storyLinks = linksMode !== "off" ? { mode: linksMode, ids: storyIds, headers: storyHeaders } : null;
if (storyLinks) log.info(`story links: ${linksMode}${storyHeaders?.on ? " (story headers on)" : ""}`);
// Narrative records (lib/profiles.mjs, PROFILES, default on): what the 5m stories build showed per narrative and per
// persisted story, and each coin's measured outcome 1 h / 6 h / 24 h after launch, from stored rows only (no network,
// no model), written once a minute; GET /api/narrative/:id/profile serves them.
const profiles = cfg.profiles.on ? new Profiles({ db, model, posters, ids: storyIds, waves, log }).start() : null;
model.profiles = profiles; // the stories build, the profile endpoint and health
// Started before the indexer, so the restored launches are in place for the first create.
waves.start();
// NEW_VIEW / REWARDS (docs/NEW-VIEW-SPEC.md 3; both off by default: nothing is constructed). The holder book counts the
// holders of the last day's listed coins from the stored trades (the model feeds it); the rewards read where a listed
// coin's creator fee goes, on their own public RPC client, never RPC_URL or RPC_USER_URL; the new coins are GET /api/new.
const holderBook = cfg.newView.mode === "on" || cfg.rewards.mode === "on" ? new HolderBook({ model, db, log }) : null;
const rewards = cfg.rewards.mode === "on"
  ? new Rewards({ model, db, log, rpc: cfg.rewards.refused ? null : rewardsRpc({ url: cfg.rewards.rpcUrl, log }), names: cfg.rewards.names ? new RewardNames({ db }) : null })
  : null;
model.holderBook = holderBook;
if (holderBook) model.coinRows?.attach({ facts: { rewards, book: holderBook } });
const newCoins = cfg.newView.mode === "on" ? new NewCoins({ model, gate: () => indexer.gate ?? null, hub, posts: narrative?.posts ?? null, narr: narrTags ?? null, details: meta, older: cfg.newView.ogTag ? new OlderNames({ model, log }) : null, gapMs: cfg.newView.gapMs, settleMs: cfg.newView.settleMs, announcePromoted: cfg.newView.announcePromoted, postMcap: cfg.newView.postMcap, push: cfg.postPush.mode, log }) : null;
model.newCoins = newCoins; // told of each live trade: a new launch crossing a minimum is announced at once (SSE `newcoins`)
if (newCoins) warmLines();
// POST_PUSH (lib/post-push.mjs; default shadow): each stored post answer is announced as SSE `post` (on) or counted
// (shadow, health narrative.push); told first, so the New list's coins waiting on the post are still known
const postPush = narrative?.posts && cfg.postPush.mode !== "off" ? new PostPush({ mode: cfg.postPush.mode, hub, mintsOf: (id) => newCoins?.mintsOfPost(id) ?? null, freshen: (id) => model.coinRows?.postStored?.(id) ?? null, log }) : null;
if (postPush) { narrative.push = postPush; narrative.posts.addStored((id) => postPush.stored(id)); }
if (newCoins && narrative?.posts) narrative.posts.addStored((id) => newCoins.postCame(id));
// READ_ALL's words hook is one slot (lib/read-all.mjs onWords): one function tells every consumer, each in its own try
// (X_LINE here; slice 2c's header pushes its own)
const onWordsHooks = [];
if (xLine && narrative?.posts) onWordsHooks.push((row) => narrative.posts.noteWords(row));
// HEADER_NOW (lib/header-now.mjs; slice 2c): each launch's header worked out from stored words as its reads land (its
// words, its post, the post that one quotes, its site); shadow: measured and compared with the lists (health headerNow);
// on: the rows take it and the New list is told at once
if (cfg.headerNow.mode !== "off" && !readAll) log.warn("header now: off, HEADER_NOW needs READ_ALL shadow or on");
const headerNow = cfg.headerNow.mode !== "off" && readAll
  ? new HeaderNow({ mode: cfg.headerNow.mode, max: cfg.headerNow.max, fileOf: (mint) => readAll.fileOf(mint), posts: narrative?.posts ?? null, sites: siteMeta, siteLive: cfg.lore.mode !== "off" && cfg.lore.site === "on", rows: model.coinRows ?? null, model, filedOf: (mint) => narrTags?.tagOf?.(mint)?.title ?? null, newCoins: () => newCoins, db, log })
  : null;
model.headerNow = headerNow; // health headerNow
if (headerNow) {
  warmHeaderNow(); // at boot: the first calls of the ladder are slow (compiling), never inside a launch's slice
  onWordsHooks.push((row) => headerNow.onWords(row));
  narrative?.posts?.addStored((id) => headerNow.postStored(id));
  narrative?.posts?.addLinked((postId, kind, toId) => headerNow.linked(postId, kind, toId));
  siteMeta?.addStored((url, state) => headerNow.siteStored(url, state));
  model.coinRows?.setHeaderNow(headerNow);
  log.info(`header now: ${cfg.headerNow.mode} (each launch's header worked out as its reads land, at most ${cfg.headerNow.max} kept${cfg.headerNow.mode === "on" ? "; the rows take it, the New list is told at once" : "; measured and compared in health headerNow, nothing changes"})`);
}
// STORY_INDEX (lib/story-index.mjs; slice 4, shadow only: "on" runs as shadow): stories grown launch by launch from hard
// links, every join kept with its reason, word links logged as candidates, an outcome row per launch; tables sx_* only,
// nothing shown (health storyIndex). Reads stored things only: the coin file, stored posts and their links.
if (cfg.storyIndex.mode !== "off" && !readAll) log.warn("story index: off, STORY_INDEX needs READ_ALL shadow or on");
if (cfg.storyIndex.mode === "on") log.warn("story index: STORY_INDEX=on is slice 5's; it runs as shadow (nothing shown)");
if (cfg.storyLogo.mode !== "off" && cfg.storyIndex.mode === "off") log.warn("story logo: off, STORY_LOGO needs STORY_INDEX shadow");
const storyIndex = cfg.storyIndex.mode !== "off" && readAll
  ? new StoryIndex({ db, fileOf: (mint) => readAll.fileOf(mint), posts: narrative?.posts ?? null, model, holders: () => model.holderBook ?? null, cfg: { ...cfg.storyIndex, logo: cfg.storyLogo }, log,
    // STORY_LOGO: the 64 px logo thumbnail already on disk (never fetched for this; the image cache makes them at first sight)
    thumbOf: (url) => { const hit = images.thumbOnDisk(url, 64); return hit ? readLogoFile(hit.file).then((b) => (isPng(b) ? b : null), () => null) : null; },
    // the ticker rule's "no other coin of it trades" check: SAME_TICKER's 24 h traded index when it runs (null: not known)
    tickerTraded: (t) => { const st = model.newCoins?.groups?.ticks; return st?.tradedOf ? st.tradedOf(sameTickerFold(t)) : null; } })
  : null;
model.storyIndex = storyIndex; // the indexer's launch / gate / tree hooks and health storyIndex
if (storyIndex) {
  onWordsHooks.push((row) => storyIndex.onWords(row));
  narrative?.posts?.addStored((id) => storyIndex.postStored(id));
  narrative?.posts?.addLinked((postId, kind, toId, url) => storyIndex.linked(postId, kind, toId, url));
  if (storyIndex.logo) { images.addThumbHook((url, w) => storyIndex.onThumb(url, w)); log.info(`story logo: ${cfg.storyLogo.mode} (logo links: the logo address naming or wrapping another coin's, and pHash within ${cfg.storyLogo.maxDist} bits of an earlier coin's with junk, same-creator, default-picture and no-chain guards; ${cfg.storyLogo.mode === "on" ? "joins inside the shadow index" : "candidate rows only"}; health storyIndex.logo)`); }
  log.info(`story index: shadow (hard links join, word links logged; kept ${cfg.storyIndex.keepDays} days, at most ${cfg.storyIndex.maxRows} rows a table; nothing shown)`);
}
// STORY_CARDS (lib/story-cards.mjs; default off: nothing constructed): the story index on Discover's cards (New: the x: key,
// "Also" / "Earlier", the story rows of "Show all"; Trending: a story's cards joined). shadow counts (health storyCards),
// the page unchanged. Without the index (STORY_INDEX off, READ_ALL missing) it does nothing and health says why.
const storyCards = cfg.storyCards.mode !== "off"
  ? new StoryCards({ mode: cfg.storyCards.mode, index: storyIndex, log,
    // an earlier coin's name and ticker: the model's, else the coin file's (a launch the index saw but the model does not follow)
    nameOf: (mint) => { const m = model.mints.get(mint); if (m?.name || m?.symbol) return { name: m.name ?? null, symbol: m.symbol ?? null }; const f = readAll?.fileOf?.(mint); return f ? { name: f.name ?? null, symbol: f.symbol ?? null } : null; } })
  : null;
model.storyCards = storyCards; // lib/coinrows.mjs (Trending) and health storyCards
if (newCoins && storyCards) newCoins.storyCards = storyCards;
if (storyCards) {
  if (!storyIndex) log.warn("story cards: nothing runs, STORY_CARDS needs STORY_INDEX shadow and READ_ALL");
  else log.info(`story cards: ${cfg.storyCards.mode} (New: x: key, Also / Earlier lines, story rows in Show all; Trending: a story's cards joined${cfg.storyCards.mode === "on" ? "" : "; counted in health storyCards, the page unchanged"})`);
}
// OUTCOME_LOG (lib/outcome-log.mjs; smart-filter S2 + S3, shadow only): what became of the coins the lists show, from
// the hub's trade events; table outcome_rows only, nothing shown (health outcomeLog). off: nothing constructed.
const outcomeLog = makeOutcomeLog({ cfg: cfg.outcomeLog, db, model, livePools: cfg.livePools, log });
model.outcomeLog = outcomeLog;
if (outcomeLog) {
  hub.subscribe((ev, d) => { if (ev === "trade") outcomeLog.trade(d); });
  log.info(`outcome log: shadow (shown coins per surface, closed at ${cfg.outcomeLog.closeH} h, kept ${cfg.outcomeLog.keepDays} days${cfg.outcomeLog.selfView === "on" ? "; SELF_VIEW builds the lists every 30 s" : ""}; nothing shown)`);
}
if (readAll && onWordsHooks.length) readAll.onWords = (row) => { for (const fn of onWordsHooks) { try { fn(row); } catch (e) { log.warn(`read all: words hook: ${String(e?.message ?? e).slice(0, 160)}`); } } };
// X_LINE: the line is memory only and READ_ALL tells a launch's words once: at boot the last 30 min of launches with a
// post are asked again (a stored post is not: cachedAtAsk), each at its own seen time so it still expires on time; at
// most X_LINE_MAX rows, 100 a turn
if (xLine && narrative?.posts && typeof db.coinFileRecentPosts === "function") {
  let rows = [];
  try { rows = db.coinFileRecentPosts(Date.now() - 30 * 60_000, cfg.xLine.max); } catch (e) { log.warn(`x line: replay: ${String(e?.message ?? e).slice(0, 160)}`); }
  let i = 0;
  const step = () => {
    for (const end = Math.min(rows.length, i + 100); i < end; i++) { try { narrative.posts.noteWords(rows[i], { at: Number(rows[i].seen_at) }); } catch { /* the next row */ } }
    if (i < rows.length) setImmediate(step); else log.info(`x line: ${rows.length} launches of the last 30 min asked again at boot`);
  };
  if (rows.length) setImmediate(step);
}
// a listed coin's site text came (LORE_SITE): POST_PUSH builds the list again while it is read
if (newCoins && siteMeta) { newCoins.sites = siteMeta; siteMeta.addStored((url, state) => newCoins.siteCame(url, state)); }
if (postPush || cfg.postRetry.mode !== "off") log.info(`post push: ${cfg.postPush.mode}${cfg.postPush.mode === "on" ? " (SSE `post` on every stored post; New built when details, sites or posts come)" : cfg.postPush.mode === "shadow" ? " (counted in health narrative.push / newView.push; nothing sent)" : ""}; post retry: ${cfg.postRetry.mode}${cfg.postRetry.mode === "on" ? " (30 s, 2 min, 10 min after a timeout, network error or 5xx)" : cfg.postRetry.mode === "shadow" ? " (flat 10 min; savings counted in health narrative.posts.retry)" : ""}`);
if (newCoins && narrTags) narrTags.onLine = (mint) => newCoins.lineCame(mint);
if (rewards) log.info(`rewards: on, ${cfg.rewards.refused ? `chain reads off: REWARDS_RPC_URL refused, ${cfg.rewards.refused}` : `chain reads on ${new URL(cfg.rewards.rpcUrl).host}`}, names ${cfg.rewards.names ? "on" : "off"}`);
if (newCoins) log.info("new view: on (GET /api/new)");
const app = createApp({
  model, indexer, rpc, hub, images, meta, metahost, treasury, metaDir: cfg.metaDir, platformWallet: cfg.platformWallet, splitBps: cfg.splitBps, launchFeeSol: cfg.launchFeeSol,
  distDir: cfg.distDir, origins: cfg.origins, log, rates: cfg.rates, trustProxy: cfg.trustProxy, hsts: cfg.hsts, logSample: cfg.logSample, pagesDomain: cfg.pagesDomain, cspConnect: cfg.cspConnect,
  apiKeys, publicUrl: cfg.publicUrl, v1Limits: cfg.v1Limits, jupiter, pnl, tradeFill, chartHistory, narrative, holders, narrTags, postLines, storyLinks, burstLinks, newCoins, rewards, holderBook,
  agents: { registry: agentRegistry, runner: agentRunner, mode: cfg.agents.mode, cooldownMin: cfg.agents.cooldownMin, dataDir: cfg.dataDir, vault: agentVault, live: liveAgents, briefs: agentBriefs },
});

// GROUP_ROWS=on (docs/NEW-VIEW-SPEC.md 9, lib/group-rows.mjs; off by default: nothing is constructed): each New card also
// carries `group` and GET /api/new/group/:key answers. The wallet spread of older coins is read by a worker thread of its own, started
// with the first question; no request is added but the reward reader's note of one more coin a card.
if (cfg.newView.groupRows) {
  const miss = [cfg.newView.mode !== "on" && "NEW_VIEW", !cfg.newView.ogTag && "OG_TAG", cfg.rewards.mode !== "on" && "REWARDS"].filter(Boolean);
  if (miss.length) log.warn(`group rows: off, GROUP_ROWS needs ${miss.join(", ")} on`);
  else { newCoins.groups = new GroupRows({ model, older: newCoins.older, spreads: new SpreadBook({ reader: new SpreadWorker({ file: join(cfg.dataDir, "spore.sqlite") }), log }), log }); log.info("group rows: on (GET /api/new `group`, /api/new/group/:key)"); }
}
// SAME_TICKER=on (docs/NEW-VIEW-SPEC.md 9.1, lib/same-ticker.mjs; off by default: nothing is constructed): coins of another name with the
// lead's ticker that rule D links fill a card's second row when no coin of its name trades, and follow the name's coins in "Show all".
// Counted from memory in steps; no request of any kind.
if (cfg.newView.sameTicker) {
  if (!newCoins?.groups) log.warn("same ticker: off, SAME_TICKER needs GROUP_ROWS on");
  else { newCoins.groups.ticks = new SameTicker({ model, log }); log.info("same ticker: on (rule D, fills the second row only when no coin of the name trades)"); }
}
// OG_WOKE=shadow|on (lib/og-woke.mjs; off by default: nothing is constructed): older coins of a launch's ticker or name that trade
// from the launch on, whatever their volume, go on its New card ("Older · woke now" / "Older · trading"). Memory only on the
// trade and launch paths; shadow counts and logs (og_woke_links), /api/new unchanged.
if (cfg.newView.ogWoke.mode !== "off") {
  if (!newCoins?.groups) log.warn("og woke: off, OG_WOKE needs GROUP_ROWS on");
  else {
    const w = cfg.newView.ogWoke, woke = new OgWoke({ model, rows: model.coinRows, newCoins, db, mode: w.mode, match: w.match, common: w.common, tickCommon: w.tickCommon, tickWord: w.tickWord, log });
    newCoins.groups.woke = woke; newCoins.woke = woke; indexer.ogWoke = woke;
    woke.start();
    log.info(`og woke: ${w.mode} (pairings ${w.match.join(",") || "none"}, common over ${w.common}${w.tickCommon ? `, tickers over ${w.tickCommon}` : ""}${w.tickWord ? `, a shared name word for tickers over ${w.tickWord}` : ""}${w.mode === "on" ? "; a listed launch's older coin builds the list at once" : "; counted in health newView.groups.woke, /api/new unchanged"})`);
  }
}

const server = app.listen(cfg.port, () => log.info(`spore api on :${cfg.port} → ${redact(cfg.rpcUrl)} (ws ${cfg.wsHelius ? `helius curve stream (budget ${Math.round(cfg.wsHelius.budgetBytes / 1e6)} MB), else ` : ""}${redact(cfg.wsUrl)}) data ${cfg.dataDir}${cfg.backfill ? (Number.isFinite(cfg.backfillLimit) ? ` backfill limit ${cfg.backfillLimit}` : "") : " backfill off"} mode ${cfg.show} agents ${cfg.agents.mode} fee ${cfg.launchFeeSol} SOL meta ${cfg.pagesDomain} trust-proxy ${JSON.stringify(cfg.trustProxy)}`));
server.on("error", (e) => { log.error(`listen :${cfg.port} failed: ${e.message}`); process.exit(1); });
// Longer than a typical proxy's upstream keep-alive (nginx 60 s) so the proxy never reuses a socket we just closed.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;
server.requestTimeout = 120_000; // the upload waits on a wrangler deploy; everything else answers in milliseconds

const imageSweep = setInterval(() => { try { images.sweep(); } catch { /* best effort */ } }, 6 * 3600_000); imageSweep.unref();
// Map logos from far: the 64 px thumbnail of every family top (+ gen-1 of the 60 biggest) made ahead of the
// first visitor, 3 min after boot (the backfill's mints and metadata are loaded by then) and every 30 min.
// (repair 2026-10-22) every tracked coin's logo, tops and big families first; one pass at a time (a pass stops at
// WARM_MAX_MS and the next one, after a restart too, resumes where it stopped: kv imgWarmCursor; failed urls rest
// for their kind's retry time, kept in sqlite img_fail), so the dead upstreams never pile the passes up.
let warmRun = null;
// The list is made in slices (warmImageUrlsAsync: 0.7-0.8 s at once on the local index, Nov 13 2026).
const warmLogos = () => warmRun ?? (warmRun = model.warmImageUrlsAsync(60, true).then((urls) => images.warm(urls, 64, 4, { resume: "imgWarmCursor" })).then((r) => log.info(`img warm: ${r.ok}/${r.n} thumbnails ready from #${r.from}, ${r.failed} failed (${r.skipped} skipped${r.full ? `, ${r.full} over the thumbnail budget` : ""}${r.stopped ? ", stopped at the time budget" : ""}), ${r.ms} ms`)).catch((e) => log.warn(`img warm: ${e.message}`)).finally(() => { warmRun = null; }));
const imageWarmFirst = setTimeout(warmLogos, 3 * 60_000); imageWarmFirst.unref();
const imageWarm = setInterval(warmLogos, 30 * 60_000); imageWarm.unref();
// Uploaded metadata nobody launched with is removed after META_GC_HOURS (0 keeps everything); the
// model decides what is referenced, so a file a coin points at is never touched.
const metaGc = cfg.metaGcHours > 0 ? setInterval(() => { metahost.gc({ referenced: (name) => model.referencesMetaFile(name), maxAgeMs: cfg.metaGcHours * 3600_000 }).catch((e) => log.warn(`metahost gc: ${e.message}`)); }, 3600_000) : null; metaGc?.unref();
// A periodic checkpoint keeps the WAL small so a crash loses little and a backup copies one file: the worker's every
// second (lib/checkpointer.mjs), or, when it is not running, a TRUNCATE on the main thread every 15 minutes.
const checkpoint = setInterval(() => { if (checkpointer.state !== "worker") db.checkpoint(); }, 15 * 60_000); checkpoint.unref();

try { await indexer.start(); } catch (e) { log.error(`indexer failed to start: ${e.stack ?? e}`); process.exitCode = 1; shutdown("indexer"); }
// Declared before the indexer start: a failed start calls shutdown(), which reads it.
let stopping = false;
// Off-chain metadata for every tracked coin (DESIGN §11.5): a background sweep every minute, by
// locked value then recency; HTTP to gateways only, so it never competes with the RPC lanes. The first sweep too runs
// in slices: the server is answering requests by now.
meta.start({ slicedBoot: true });
readAll?.start();
storyIndex?.start();
outcomeLog?.start().catch((e) => log.warn(`outcome log: start: ${e?.message ?? e}`));
(await import("./lib/asset-icons.mjs")).startAssetIcons({ model, log }); // listed-asset logos (token list icons) at boot and every 6 h, unref'd
agentRunner.start();
pnl.start();
tradeFill.start();
chartHistory?.start();
narrative?.start();
narrTags?.start();
postLines?.start();
storyHeaders?.start();
// Wake-ups (GET /api/discover, SSE `wake`): the model feeds them per trade and seeded them at load; createApp gave them
// the hub and the linked posts. The tick closes 5-minute buckets on time when a family's next trade is late.
model.wakeups.attach({ hub, narrative }).start();
// Story attention (lib/attention.mjs): the model feeds it per live trade; a timer closes each 5-minute bucket in one
// sliced job (story rows, calibration, coin days, pre-registered events from prereg/events.json), unref'd.
// Subjects and automatic story groups (lib/subjects.mjs, lib/story-groups-live.mjs), with the narrative tags only: a
// tagged coin is filed under its subject's and its group's t: key too, so they get a 5-minute history (not shown yet).
const storyGroups = narrTags ? new StoryGroups({ file: join(cfg.dataDir, "spore.sqlite"), table: fileURLToPath(TABLE_URL), log }).start() : null;
if (narrTags) model.attention.attachSubjects({ subjectOf: loadSubjects(TABLE_URL, log), groups: storyGroups });
model.storyGroups = storyGroups; // health
model.attention.start();
// Live agents (DESIGN §13.1): one pass every tick, agents in turn; the first pass waits for the
// index to settle. AGENTS=off|dry never constructs this.
let liveTimer = null;
if (liveAgents) {
  const pass = () => liveAgents.tick().catch((e) => log.warn(`agents: live pass failed: ${e?.message ?? e}`));
  setTimeout(pass, 20_000).unref?.();
  liveTimer = setInterval(pass, cfg.agents.tickSec * 1000); liveTimer.unref?.();
  log.info(`agents: LIVE every ${cfg.agents.tickSec} s (model ${cfg.agents.model}, start $${cfg.agents.startUsd}, reserve ${cfg.agents.reserveSol} SOL, pocket $${cfg.agents.aiFloorUsd}→$${cfg.agents.aiTargetUsd}); wallets in ${join(cfg.dataDir, "agents", "wallets")}`);
}

/**
 * Graceful stop: stop accepting, end every SSE stream (clients reconnect to the new process), let
 * in-flight requests finish, then checkpoint and close sqlite. A hard exit after 8 s guards
 * against a stuck socket; PM2/systemd both wait that long (kill_timeout / TimeoutStopSec).
 */
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log.info(`shutting down (${signal})`);
  clearInterval(imageSweep); clearInterval(imageWarm); clearTimeout(imageWarmFirst); clearInterval(checkpoint); if (metaGc) clearInterval(metaGc); images.close();
  indexer.stop(); newCoins?.stop(); siteMeta?.stop(); launchLog?.close(); model.coinRows?.stopTimers?.(); pnl.stop(); tradeFill.stop(); chartHistory?.stop(); narrative?.stop(); narrTags?.stop(); posters?.stop(); profiles?.stop(); postLines?.stop(); storyHeaders?.stop(); try { storyIds?.flush(undefined, { force: true }); } catch { /* written next time */ } storyGroups?.stop(); const wavesDone = Promise.resolve(waves.stop()).catch(() => {}); storyEvents?.stop(); rewards?.stop(); holderBook?.stop(); model.wakeups.stop(); model.attention.stop(); holders?.stop(); readAll?.stop(); headerNow?.stop(); storyIndex?.stop(); outcomeLog?.stop(); meta.stop(); agentRunner.stop(); clearInterval(liveTimer); liveAgents?.stop(); stopReconciler(); hub.close(); app.locals.v1?.close(); apiKeys.stop(); imgWork.close();
  // the name-baseline worker (its read snapshot held through a baseline query) and the checkpoint worker end first, so
  // the closing TRUNCATE runs alone
  server.close(async () => { try { rpc.close(); apiKeys.flush(); await wavesDone; await checkpointer.stop(); db.close(); } catch { /* already closed */ } log.info("bye"); process.exit(process.exitCode ?? 0); });
  server.closeIdleConnections?.();
  setTimeout(() => server.closeAllConnections?.(), 2_000).unref();
  setTimeout(() => { log.warn("forced exit"); try { apiKeys.flush(); checkpointer.stop(); db.close(); } catch { /* ignore */ } process.exit(process.exitCode ?? 0); }, 8_000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => log.error(`unhandled rejection: ${e?.stack ?? e}`));
process.on("uncaughtException", (e) => { log.error(`uncaught exception: ${e?.stack ?? e}`); process.exitCode = 1; shutdown("uncaughtException"); });
