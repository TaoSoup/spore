// Boot configuration: defaults, every validation message, and the fail-fast aggregate error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, DEFAULT_PLATFORM_WALLET, DEFAULT_RATES, RETIRED_SETTINGS } from "../lib/config.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "spore-cfg-"));
/** The batched first reads' settings by default (NARRATIVE_BATCH off). */
const BATCH_OFF = Object.freeze({ on: false, size: 16, carefulBuyers: 25, carefulAfterS: 1800 });
const LOCAL_OFF = Object.freeze({ mode: "off", api: "ollama", tune: false, url: "http://127.0.0.1:11434", model: "gemma4:12b", numCtx: 16384, timeoutMs: 120000 });
const LOCAL_ON = Object.freeze({ ...LOCAL_OFF, mode: "on" });

test("defaults: public RPC at 4 rps, ours mode, no launch fee, loopback trust, rate table", () => {
  const dir = tmp();
  try {
    const c = loadConfig({ DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") }, { here: dir });
    assert.equal(c.port, 8793); assert.equal(c.rpcRps, 4); assert.equal(c.wsUrl, "wss://api.mainnet-beta.solana.com");
    assert.equal(c.show, "ours"); assert.equal(c.launchFeeSol, 0); assert.equal(c.platformWallet, DEFAULT_PLATFORM_WALLET);
    assert.deepEqual(c.splitBps, [5000, 0, 0, 5000]); assert.equal(c.trustProxy, "loopback"); assert.equal(c.hsts, "auto");
    assert.equal(c.backfillLimit, Infinity); assert.deepEqual(c.origins, []);
    for (const k of Object.keys(DEFAULT_RATES)) assert.deepEqual(c.rates[k], { limit: DEFAULT_RATES[k][0], windowMs: DEFAULT_RATES[k][1] });
    assert.equal(c.rates.sse.limit, 30);
    assert.equal(c.platformMinBps, 5000); assert.equal(c.rpcApiRps, 1); assert.equal(c.rpcProxyRps, 1);
    assert.equal(c.sseMaxClients, 20000); assert.equal(c.ssePerIp, 16);
    assert.deepEqual(c.uploadQuota, { ipPerDay: 500, bytesPerDay: 256 * 1024 * 1024, deploysPerDay: 200 });
    assert.equal(c.metaGcHours, 24); assert.equal(c.imgCacheBytes, 512 * 1024 * 1024); assert.equal(c.imgThumbBytes, 2048 * 1024 * 1024);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("overrides: Helius-style URLs derive the socket, ORIGINS parsed, trust proxy forms, rate overrides", () => {
  const dir = tmp();
  try {
    const c = loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), RPC_URL: "https://mainnet.helius-rpc.com/?api-key=abc", ORIGINS: "http://localhost:5174, https://spore.fun", TRUST_PROXY: "1", RATE_API: "50", SHOW: "all", HSTS: "1", BACKFILL_LIMIT: "150", BACKFILL: "0", LOG_SAMPLE: "0" }, { here: dir });
    assert.equal(c.wsUrl, "wss://mainnet.helius-rpc.com/?api-key=abc"); assert.equal(c.rpcRps, 40);
    assert.deepEqual(c.origins, ["http://localhost:5174", "https://spore.fun"]);
    assert.equal(c.trustProxy, 1); assert.equal(c.rates.api.limit, 50); assert.equal(c.show, "all"); assert.equal(c.hsts, true);
    assert.equal(c.backfillLimit, 150); assert.equal(c.backfill, false); assert.equal(c.logSample, 0);
    assert.equal(loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), TRUST_PROXY: "false" }, { here: dir }).trustProxy, false);
    assert.equal(loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), TRUST_PROXY: "10.0.0.0/8, 127.0.0.1" }, { here: dir }).trustProxy, "10.0.0.0/8, 127.0.0.1");
    assert.equal(loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), ORIGIN: "https://old.example" }, { here: dir }).origins[0], "https://old.example", "legacy ORIGIN still read");
    const h = loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), RPC_URL: "https://mainnet.helius-rpc.com/?api-key=abc", PLATFORM_MIN_BPS: "1500", RPC_API_RPS: "3", RPC_PROXY_RPS: "2.5", RATE_SSE: "5", SSE_PER_IP: "2", UPLOAD_DAILY_IP: "3", UPLOAD_DAILY_MB: "1", UPLOAD_DAILY_DEPLOYS: "4", META_GC_HOURS: "0", IMG_CACHE_MB: "64", IMG_THUMB_MB: "256", SPLIT_BPS: "8500,0,0,1500" }, { here: dir });
    assert.equal(h.platformMinBps, 1500); assert.equal(h.rpcApiRps, 3); assert.equal(h.rpcProxyRps, 2.5); assert.equal(h.rates.sse.limit, 5); assert.equal(h.ssePerIp, 2);
    assert.deepEqual(h.uploadQuota, { ipPerDay: 3, bytesPerDay: 1024 * 1024, deploysPerDay: 4 }); assert.equal(h.metaGcHours, 0); assert.equal(h.imgCacheBytes, 64 * 1024 * 1024); assert.equal(h.imgThumbBytes, 256 * 1024 * 1024);
    assert.equal(loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), RPC_URL: "https://mainnet.helius-rpc.com/?api-key=abc", SPLIT_BPS: "8500,0,0,1500" }, { here: dir }).platformMinBps, 1500, "the floor follows the platform slice");
    assert.equal(loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), RPC_URL: "https://mainnet.helius-rpc.com/?api-key=abc" }, { here: dir }).rpcApiRps, 10, "a quarter of RPC_RPS");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("command-line flags: --backfill-limit=N (npm run dev) sets BACKFILL_LIMIT over the environment; other arguments ignored", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m") };
    assert.equal(loadConfig(base, { here: dir, argv: ["--backfill-limit=150"] }).backfillLimit, 150);
    assert.equal(loadConfig({ ...base, BACKFILL_LIMIT: "9" }, { here: dir, argv: ["--backfill-limit=150"] }).backfillLimit, 150, "the flag wins, as the VAR=value prefix did");
    assert.equal(loadConfig({ ...base, BACKFILL_LIMIT: "9" }, { here: dir, argv: ["extra", "--other=1"] }).backfillLimit, 9);
    assert.equal(loadConfig(base, { here: dir, argv: ["--backfill-limit="] }).backfillLimit, Infinity, "empty = unset");
    const env = { ...base }; loadConfig(env, { here: dir, argv: ["--backfill-limit=150"] });
    assert.equal(env.BACKFILL_LIMIT, undefined, "the caller's env is not modified");
    assert.throws(() => loadConfig(base, { here: dir, argv: ["--backfill-limit"] }), /--backfill-limit needs a value/);
    assert.throws(() => loadConfig(base, { here: dir, argv: ["--backfill-limit=-1"] }), /BACKFILL_LIMIT="-1" must be an integer ≥ 0/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("every bad value is reported at once, by name, with the fix", () => {
  const dir = tmp();
  try {
    const bad = { DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), PORT: "99999", RPC_URL: "ftp://x", WS_URL: "https://not-ws", PLATFORM_WALLET: "nope", SPLIT_BPS: "1,2,3", LAUNCH_FEE_SOL: "99", SHOW: "mine", ORIGINS: "spore.fun", REFRESH_MS: "10", CONCURRENCY: "0", TRUST_PROXY: "loopback", HSTS: "maybe", LOG_SAMPLE: "2", RATE_RPC: "0", PAGES_DOMAIN: "not a host", PLATFORM_MIN_BPS: "0", SSE_PER_IP: "x", UPLOAD_DAILY_MB: "0" };
    assert.throws(() => loadConfig(bad, { here: dir }), (e) => {
      const m = e.message;
      for (const needle of ["invalid configuration", "PORT=\"99999\"", "RPC_URL must be a http/https URL", "WS_URL must be a ws/wss URL", "PLATFORM_WALLET=\"nope\" is not a Solana public key", "SPLIT_BPS", "LAUNCH_FEE_SOL", "SHOW=\"mine\"", "ORIGINS entry \"spore.fun\"", "REFRESH_MS", "CONCURRENCY", "HSTS", "LOG_SAMPLE", "RATE_RPC", "PAGES_DOMAIN", "PLATFORM_MIN_BPS", "SSE_PER_IP", "UPLOAD_DAILY_MB", "deploy/env.example"]) assert.ok(m.includes(needle), `${needle} in:\n${m}`);
      return true;
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("partner API (DESIGN §12): PUBLIC_URL must be an origin; tier limits default to 60/1200 per minute and 2/20 streams", () => {
  const dir = tmp();
  try {
    const env = { DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m") };
    const c = loadConfig(env, { here: dir });
    assert.equal(c.publicUrl, "https://sporepad.com");
    assert.deepEqual(c.v1Limits, { publicPerMin: 60, partnerPerMin: 1200, publicStreams: 2, partnerStreams: 20, maxStreams: 2000 });
    const o = loadConfig({ ...env, PUBLIC_URL: "http://localhost:8796/", V1_RATE_PUBLIC: "5", V1_RATE_PARTNER: "50", V1_STREAMS_PUBLIC: "1", V1_STREAMS_PARTNER: "3", V1_STREAMS_MAX: "10" }, { here: dir });
    assert.equal(o.publicUrl, "http://localhost:8796");
    assert.deepEqual(o.v1Limits, { publicPerMin: 5, partnerPerMin: 50, publicStreams: 1, partnerStreams: 3, maxStreams: 10 });
    assert.throws(() => loadConfig({ ...env, PUBLIC_URL: "https://sporepad.com/app" }, { here: dir }), /PUBLIC_URL="https:\/\/sporepad.com\/app" must be an origin/);
    assert.throws(() => loadConfig({ ...env, PUBLIC_URL: "ftp://x.example" }, { here: dir }), /PUBLIC_URL must be a http\/https URL/);
    assert.throws(() => loadConfig({ ...env, V1_RATE_PUBLIC: "0" }, { here: dir }), /V1_RATE_PUBLIC="0" must be an integer ≥ 1/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("root agents config (DESIGN §13): off by default, gates and tick validated, the model key only from a file and never echoed", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    const c = loadConfig(base, { here: dir });
    assert.deepEqual(c.agents, { mode: "off", tickSec: 300, minScore: 40, cooldownMin: 60, maxPerHour: 12, probe: "dBs75Gf7RXQMAsMLuTLYdH2fHV1ac9zgCEh6zC7TxXs", vaultKeyFile: null, aiRail: "keyed", model: "anthropic/claude-sonnet-5.5", startUsd: 5, reserveSol: 0.005, aiFloorUsd: 0.25, aiTargetUsd: 1, dailyUsdPerAgent: 2, dailyUsdTotal: 10, payoutAddress: null, keepSol: 0.1, launchEveryTicks: 3 });
    assert.deepEqual(c.llm, { url: null, keyFile: null, model: null, imageUrl: null, imageModel: "blackforestlabs/flux-3/klein/text-to-image", imageSize: "768x768", imageUsd: 0.008 });
    writeFileSync(join(dir, "llm.key"), "secret-key-value");
    const d = loadConfig({ ...base, AGENTS: "dry", AGENT_TICK_SEC: "30", AGENT_MIN_SCORE: "55", AGENT_COOLDOWN_MIN: "15", AGENT_MAX_PER_HOUR: "3", LLM_URL: "https://llm.example/v1/chat/completions", LLM_KEY_FILE: join(dir, "llm.key"), LLM_MODEL: "m" }, { here: dir });
    assert.deepEqual([d.agents.mode, d.agents.tickSec, d.agents.minScore, d.agents.cooldownMin, d.agents.maxPerHour], ["dry", 30, 55, 15, 3]);
    assert.deepEqual(d.llm, { url: "https://llm.example/v1/chat/completions", keyFile: join(dir, "llm.key"), model: "m", imageUrl: null, imageModel: "blackforestlabs/flux-3/klein/text-to-image", imageSize: "768x768", imageUsd: 0.008 });
    assert.ok(!JSON.stringify(d).includes("secret-key-value"), "the config holds the path, never the key");
    assert.throws(() => loadConfig({ ...base, AGENTS: "live", AGENT_TICK_SEC: "1", AGENT_MIN_SCORE: "101", LLM_URL: "ftp://x", LLM_KEY_FILE: join(dir, "missing.key"), LLM_KEY: "sk-in-env-1234" }, { here: dir }), (e) => {
      for (const needle of ["AGENTS=live needs AGENT_VAULT_KEY_FILE", "AGENT_TICK_SEC", "AGENT_MIN_SCORE", "LLM_URL must be a http/https URL", "LLM_KEY_FILE", "is not a readable file", "LLM_KEY is not read from the environment"]) assert.ok(e.message.includes(needle), `${needle} in:\n${e.message}`);
      assert.ok(!e.message.includes("sk-in-env-1234"), "a key in the environment is never echoed");
      return true;
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("config: TRADE_FILL, TRADE_FILL_RPS (1 on api.mainnet-beta, 3 elsewhere) and TRADE_FILL_DAILY parse with their bounds", () => {
  const dir = tmp();
  try {
    const env = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(env, { here: dir }).fill, { enabled: true, rps: 1, dailyCalls: 20_000 });
    assert.equal(loadConfig({ ...env, RPC_URL: "https://rpc.example.com" }, { here: dir }).fill.rps, 3);
    assert.deepEqual(loadConfig({ ...env, TRADE_FILL: "0", TRADE_FILL_RPS: "0.5", TRADE_FILL_DAILY: "0" }, { here: dir }).fill, { enabled: false, rps: 0.5, dailyCalls: 0 });
    assert.equal(loadConfig({ ...env, TRADE_FILL_DAILY: "150" }, { here: dir }).fill.dailyCalls, 150, "parsed as given; the filler counts it as 200");
    assert.throws(() => loadConfig({ ...env, TRADE_FILL: "maybe", TRADE_FILL_RPS: "0", TRADE_FILL_DAILY: "-1" }, { here: dir }), (e) => /TRADE_FILL must be 0 or 1/.test(e.message) && /TRADE_FILL_RPS/.test(e.message) && /TRADE_FILL_DAILY/.test(e.message));
    assert.throws(() => loadConfig({ ...env, TRADE_FILL_RPS: "1001", TRADE_FILL_DAILY: "1.5" }, { here: dir }), (e) => /TRADE_FILL_RPS/.test(e.message) && /TRADE_FILL_DAILY/.test(e.message));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("RPC_USER_URL: a metered RPC for the request-driven lanes only, paced for Helius' free plan; its URL never echoed", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m") };
    assert.equal(loadConfig(base, { here: dir }).rpcUser, null, "unset: everything on RPC_URL, as before");
    const c = loadConfig({ ...base, RPC_USER_URL: "https://mainnet.helius-rpc.com/?api-key=SECRET" }, { here: dir });
    assert.deepEqual(c.rpcUser, { url: "https://mainnet.helius-rpc.com/?api-key=SECRET", rps: 5, sendRps: 1, dailyCredits: 15_000 });
    assert.equal(c.rpcUrl, "https://api.mainnet-beta.solana.com", "the indexer stays on the free RPC");
    assert.equal(c.wsUrl, "wss://api.mainnet-beta.solana.com", "and so does the live socket");
    const o = loadConfig({ ...base, RPC_USER_URL: "https://h.example/?api-key=S", RPC_USER_RPS: "3", RPC_USER_SEND_RPS: "0.5", RPC_USER_DAILY_CREDITS: "0" }, { here: dir });
    assert.deepEqual(o.rpcUser, { url: "https://h.example/?api-key=S", rps: 3, sendRps: 0.5, dailyCredits: 0 });
    assert.equal(loadConfig({ ...base, RPC_URL: "https://h.example/?api-key=S", RPC_USER_URL: "https://h.example/?api-key=S" }, { here: dir }).rpcUser, null, "the same URL as RPC_URL is no second endpoint");
    assert.throws(() => loadConfig({ ...base, RPC_USER_URL: "ftp://SECRET-KEY", RPC_USER_DAILY_CREDITS: "-1" }, { here: dir }), (e) => {
      assert.match(e.message, /RPC_USER_URL must be a http\/https URL/);
      assert.ok(!e.message.includes("SECRET-KEY"), "the bad URL (it may hold a key) is not echoed");
      return true;
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("narrative tags config: off by default; on runs on the local model; no key file, model name, price or spend cap is read any more", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    const OFF = { on: false, minBuyers: 10, images: false, imagePx: 256, local: LOCAL_OFF, refs: false, batch: BATCH_OFF, quorum: { on: false, fast: false }, timing: false, kind: false, live: false, continue: false, updates: false, subjectUpdates: false, aliasStrict: "off", subjectJoin: "off", answerChecks: "off", joinOverride: "off", joinOverrideLog: join(dir, "data", "join-override.jsonl"), topics: false };
    assert.deepEqual(loadConfig(base, { here: dir }).narrTags, OFF);
    assert.deepEqual(loadConfig(base, { here: dir }).warnings, []);
    // the agents' LLM_* settings are another feature: they do not switch this on
    writeFileSync(join(dir, "llm.key"), "agents-key-value");
    assert.equal(loadConfig({ ...base, LLM_URL: "https://llm.example/v1/chat/completions", LLM_KEY_FILE: join(dir, "llm.key"), LLM_MODEL: "m" }, { here: dir }).narrTags.on, false);
    const c = loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_MIN_BUYERS: "25" }, { here: dir });
    assert.deepEqual(c.narrTags, { ...OFF, on: true, minBuyers: 25, local: LOCAL_ON }, "NARRATIVES=on: the local model, no key file needed");
    // pictures: off by default; on with 128 or 256 px; any other value fails the boot like other bad settings
    const pic = (o) => loadConfig({ ...base, ...o }, { here: dir }).narrTags;
    assert.deepEqual([pic({ NARRATIVE_IMAGES: "on" }), pic({ NARRATIVE_IMAGES: "on", NARRATIVE_IMAGE_PX: "128" })].map((n) => [n.images, n.imagePx]), [[true, 256], [true, 128]]);
    assert.throws(() => pic({ NARRATIVE_IMAGES: "yes" }), /NARRATIVE_IMAGES="yes" must be one of off, on/);
    assert.throws(() => pic({ NARRATIVE_IMAGE_PX: "64" }), /NARRATIVE_IMAGE_PX="64" must be one of 128, 256/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "yes", NARRATIVE_MIN_BUYERS: "0" }, { here: dir }), (e) => ['NARRATIVES="yes" must be one of off, on', 'NARRATIVE_MIN_BUYERS="0" must be an integer ≥ 1'].every((k) => e.message.includes(k)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("retired settings (owner, Dec 18): an env file that still sets the Claude, story gate or wave settings starts the server, one warning line each", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    // the live env of Dec 18: NARRATIVES=on and NARRATIVE_LOCAL=on beside the old Claude settings (even bad values and a
    // missing key file no longer fail the boot: nothing reads them), the story gate and the wave recording
    const old = { NARRATIVES: "on", NARRATIVE_LOCAL: "on", NARRATIVE_KEY_FILE: join(dir, "missing.key"), NARRATIVE_KEY: "sk-ant-in-env-9876", NARRATIVE_MODEL: "claude-sonnet-5-5", NARRATIVE_DAILY_USD: "-1",
      NARRATIVE_IN_USD_PER_M: "1", NARRATIVE_OUT_USD_PER_M: "x", NARRATIVE_BATCH_MODEL: "claude-haiku-5-5", NARRATIVE_BATCH_IN_USD_PER_M: "1", NARRATIVE_BATCH_OUT_USD_PER_M: "5", NARRATIVE_CAREFUL_SHARE: "2",
      ANTHROPIC_CUSTOM_HEADERS: "x-secret-hdr: v-123", POST_LINES: "on", POST_LINES_LOCAL: "on", STORY_LINKS: "on", STORY_HEADERS_LOCAL: "on",
      STORY_GATE: "shadow", STORY_GATE_BUYERS: "0", STORY_GATE_LIFT: "3", STORY_GATE_SOL: "10", STORY_GATE_WORD_CREATORS: "5", WAVES: "on" };
    const c = loadConfig({ ...base, ...old }, { here: dir });
    assert.equal(c.narrTags.on, true);
    assert.equal(c.narrTags.local.mode, "on");
    for (const k of Object.keys(RETIRED_SETTINGS)) assert.ok(c.warnings.some((w) => w.startsWith(`${k} is no longer read and is ignored: `)), k);
    assert.equal(c.warnings.length, Object.keys(RETIRED_SETTINGS).length, "one line each, nothing else");
    for (const k of ["keyFile", "model", "dailyUsd", "inUsdPerM", "outUsdPerM"]) assert.equal(k in c.narrTags, false, k);
    for (const k of ["model", "inUsdPerM", "outUsdPerM", "carefulShare"]) assert.equal(k in c.narrTags.batch, false, `batch.${k}`);
    for (const k of ["storyGate", "waves"]) assert.equal(k in c, false, k);
    assert.equal("local" in c.postLines, false); assert.equal("local" in c.storyHeaders, false);
    const text = JSON.stringify(c);
    for (const secret of ["sk-ant-in-env-9876", "v-123"]) assert.ok(!text.includes(secret), "a retired value is never echoed");
    // NARRATIVE_LOCAL=fallback (Claude first) and off are read as on, with a warning, while NARRATIVES=on
    for (const v of ["fallback", "off"]) {
      const f = loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_LOCAL: v }, { here: dir });
      assert.equal(f.narrTags.local.mode, "on", v);
      assert.deepEqual(f.warnings, [`NARRATIVE_LOCAL=${v} is read as on (the local model is the only model path since the Claude API paths were deleted)`]);
    }
    // an empty value is no setting: no warning
    assert.deepEqual(loadConfig({ ...base, NARRATIVE_MODEL: "", WAVES: "" }, { here: dir }).warnings, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("name counts config: the launch ring and the name counts always run (WAVES retired); keep days within 7-90; the bootstrap a switch", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).names, { keepDays: 30, bootstrap: true });
    assert.deepEqual(loadConfig({ ...base, WAVES: "shadow", WAVES_KEEP_DAYS: "45", WAVES_BOOTSTRAP: "0" }, { here: dir }).names, { keepDays: 45, bootstrap: false });
    for (const v of ["on", "shadow", "yes"]) assert.match(loadConfig({ ...base, WAVES: v }, { here: dir }).warnings.join("\n"), /^WAVES is no longer read and is ignored/);
    assert.throws(() => loadConfig({ ...base, WAVES_KEEP_DAYS: "6" }, { here: dir }), /WAVES_KEEP_DAYS="6" must be an integer ≥ 7 ≤ 90/);
    assert.throws(() => loadConfig({ ...base, WAVES_KEEP_DAYS: "91" }, { here: dir }), /WAVES_KEEP_DAYS/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("story links config: off by default; shadow and on need NARRATIVES=on and switch the tagger's named-things read on; any other value fails the boot", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    const c0 = loadConfig(base, { here: dir });
    assert.deepEqual([c0.storyLinks, c0.narrTags.refs], [{ mode: "off" }, false]);
    for (const mode of ["shadow", "on"]) {
      const c = loadConfig({ ...base, NARRATIVES: "on", STORY_LINKS: mode }, { here: dir });
      assert.deepEqual([c.storyLinks, c.narrTags.refs], [{ mode }, true]);
    }
    assert.throws(() => loadConfig({ ...base, STORY_LINKS: "shadow" }, { here: dir }), /STORY_LINKS=shadow needs NARRATIVES=on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", STORY_LINKS: "yes" }, { here: dir }), /STORY_LINKS="yes" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("narrative kind config: off by default; on needs NARRATIVES=on; any other value fails the boot", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.equal(loadConfig(base, { here: dir }).narrTags.kind, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on" }, { here: dir }).narrTags.kind, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_KIND: "on" }, { here: dir }).narrTags.kind, true);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_KIND: "on" }, { here: dir }), /NARRATIVE_KIND=on needs NARRATIVES=on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_KIND: "yes" }, { here: dir }), /NARRATIVE_KIND="yes" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("topic tags config (TOPIC_TAGS): off by default; on needs NARRATIVES=on; any other value fails the boot", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.equal(loadConfig(base, { here: dir }).narrTags.topics, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on" }, { here: dir }).narrTags.topics, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", TOPIC_TAGS: "on" }, { here: dir }).narrTags.topics, true);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", TOPIC_TAGS: "off" }, { here: dir }).narrTags.topics, false);
    assert.throws(() => loadConfig({ ...base, TOPIC_TAGS: "on" }, { here: dir }), /TOPIC_TAGS=on needs NARRATIVES=on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", TOPIC_TAGS: "shadow" }, { here: dir }), /TOPIC_TAGS="shadow" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("live stories config (NARRATIVE_LIVE): off by default; on needs NARRATIVES=on; any other value fails the boot", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.equal(loadConfig(base, { here: dir }).narrTags.live, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on" }, { here: dir }).narrTags.live, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_LIVE: "off" }, { here: dir }).narrTags.live, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_LIVE: "on" }, { here: dir }).narrTags.live, true);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_LIVE: "on" }, { here: dir }), /NARRATIVE_LIVE=on needs NARRATIVES=on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_LIVE: "yes" }, { here: dir }), /NARRATIVE_LIVE="yes" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("story continuations config (NARRATIVE_CONTINUE): off by default; on needs NARRATIVES=on, NARRATIVE_KIND=on and NARRATIVE_LIVE=on; any other value fails the boot", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") }, both = { NARRATIVES: "on", NARRATIVE_KIND: "on", NARRATIVE_LIVE: "on" };
    assert.equal(loadConfig(base, { here: dir }).narrTags.continue, false);
    assert.equal(loadConfig({ ...base, ...both }, { here: dir }).narrTags.continue, false);
    assert.equal(loadConfig({ ...base, ...both, NARRATIVE_CONTINUE: "off" }, { here: dir }).narrTags.continue, false);
    assert.equal(loadConfig({ ...base, ...both, NARRATIVE_CONTINUE: "on" }, { here: dir }).narrTags.continue, true);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_CONTINUE: "on" }, { here: dir }), /NARRATIVE_CONTINUE=on needs NARRATIVES=on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_LIVE: "on", NARRATIVE_CONTINUE: "on" }, { here: dir }), /NARRATIVE_CONTINUE=on needs NARRATIVE_KIND=on/);
    // without live stories an OLD story cannot be told from one listed on the page now
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_KIND: "on", NARRATIVE_CONTINUE: "on" }, { here: dir }), /NARRATIVE_CONTINUE=on needs NARRATIVE_LIVE=on/);
    assert.throws(() => loadConfig({ ...base, ...both, NARRATIVE_CONTINUE: "yes" }, { here: dir }), /NARRATIVE_CONTINUE="yes" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("story updates config (NARRATIVE_UPDATES): off by default; on needs NARRATIVES=on; any other value fails the boot", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.equal(loadConfig(base, { here: dir }).narrTags.updates, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on" }, { here: dir }).narrTags.updates, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_UPDATES: "off" }, { here: dir }).narrTags.updates, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_UPDATES: "on" }, { here: dir }).narrTags.updates, true);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_UPDATES: "on" }, { here: dir }), /NARRATIVE_UPDATES=on needs NARRATIVES=on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_UPDATES: "1" }, { here: dir }), /NARRATIVE_UPDATES="1" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("alias clean-up and subject joins config (ALIAS_STRICT, SUBJECT_JOIN): off by default; ALIAS_STRICT needs STORY_LINKS; SUBJECT_JOIN needs NARRATIVE_CONTINUE=on, and on needs ALIAS_STRICT=on; any other value fails the boot", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") }, cont = { NARRATIVES: "on", NARRATIVE_KIND: "on", NARRATIVE_LIVE: "on", NARRATIVE_CONTINUE: "on" };
    const c0 = loadConfig(base, { here: dir }).narrTags;
    assert.equal(c0.aliasStrict, "off"); assert.equal(c0.subjectJoin, "off");
    for (const mode of ["off", "shadow", "on"]) assert.equal(loadConfig({ ...base, NARRATIVES: "on", STORY_LINKS: "shadow", ALIAS_STRICT: mode }, { here: dir }).narrTags.aliasStrict, mode);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", ALIAS_STRICT: "on" }, { here: dir }), /ALIAS_STRICT=on needs STORY_LINKS=shadow or on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", STORY_LINKS: "on", ALIAS_STRICT: "yes" }, { here: dir }), /ALIAS_STRICT="yes" must be one of off, shadow, on/);
    assert.equal(loadConfig({ ...base, ...cont, SUBJECT_JOIN: "shadow" }, { here: dir }).narrTags.subjectJoin, "shadow");
    assert.equal(loadConfig({ ...base, ...cont, STORY_LINKS: "on", ALIAS_STRICT: "on", SUBJECT_JOIN: "on" }, { here: dir }).narrTags.subjectJoin, "on");
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", SUBJECT_JOIN: "shadow" }, { here: dir }), /SUBJECT_JOIN=shadow needs NARRATIVE_CONTINUE=on/);
    assert.throws(() => loadConfig({ ...base, ...cont, SUBJECT_JOIN: "on" }, { here: dir }), /SUBJECT_JOIN=on needs ALIAS_STRICT=on/);
    assert.throws(() => loadConfig({ ...base, ...cont, STORY_LINKS: "on", ALIAS_STRICT: "shadow", SUBJECT_JOIN: "on" }, { here: dir }), /SUBJECT_JOIN=on needs ALIAS_STRICT=on/);
    assert.throws(() => loadConfig({ ...base, ...cont, SUBJECT_JOIN: "1" }, { here: dir }), /SUBJECT_JOIN="1" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("burst links config: off by default; shadow and on need no other setting (the name counts always run); window, creators, share, hold and life parsed with bounds", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).burstLinks, { mode: "off", cfg: { windowS: 600, minCreators: 4, maxShare: 0.001, holdS: 1800, maxLifeS: 21_600 } });
    for (const mode of ["shadow", "on"]) assert.equal(loadConfig({ ...base, BURST_LINKS: mode }, { here: dir }).burstLinks.mode, mode);
    const c = loadConfig({ ...base, BURST_LINKS: "shadow", BURST_WINDOW_S: "300", BURST_MIN_CREATORS: "6", BURST_MAX_SHARE: "0.0005", BURST_HOLD_S: "900", BURST_MAX_LIFE_S: "7200" }, { here: dir });
    assert.deepEqual(c.burstLinks.cfg, { windowS: 300, minCreators: 6, maxShare: 0.0005, holdS: 900, maxLifeS: 7200 });
    assert.throws(() => loadConfig({ ...base, BURST_LINKS: "yes" }, { here: dir }), /BURST_LINKS="yes" must be one of off, shadow, on/);
    assert.throws(() => loadConfig({ ...base, BURST_LINKS: "on", BURST_MIN_CREATORS: "1", BURST_WINDOW_S: "30" }, { here: dir }), (e) => e.message.includes("BURST_MIN_CREATORS") && e.message.includes("BURST_WINDOW_S"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("trend gate config: off by default; TREND_GATE_PER_HOUR defaults to 60 and takes 150; TREND_GATE_HOLD_S defaults to 600, 0 = first come; bounds reported", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    const d = loadConfig(base, { here: dir }).trendGate;
    assert.equal(d.mode, "off"); assert.equal(d.perHour, 60); assert.equal(d.holdS, 600);
    assert.deepEqual([d.perMin, d.releaseMs], [0, 15_000]);
    const fast = loadConfig({ ...base, TREND_GATE_PER_MIN: "20", TREND_GATE_RELEASE_MS: "2000", NEW_NUDGE_GAP_MS: "1000", NEW_NUDGE_SETTLE_MS: "50", NEW_ANNOUNCE_PROMOTED: "on" }, { here: dir });
    assert.deepEqual([fast.trendGate.perMin, fast.trendGate.releaseMs, fast.newView.gapMs, fast.newView.settleMs, fast.newView.announcePromoted], [20, 2000, 1000, 50, true]);
    const on = loadConfig({ ...base, TREND_GATE: "on", TREND_GATE_PER_HOUR: "150", TREND_GATE_HOLD_S: "0" }, { here: dir }).trendGate;
    assert.equal(on.mode, "on"); assert.equal(on.perHour, 150); assert.equal(on.holdS, 0);
    assert.throws(() => loadConfig({ ...base, TREND_GATE_PER_HOUR: "0", TREND_GATE_HOLD_S: "3601" }, { here: dir }), (e) => e.message.includes("TREND_GATE_PER_HOUR") && e.message.includes("TREND_GATE_HOLD_S"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("trend rejudge config (TREND_REJUDGE): off by default; mode, launches remembered, episodes and idle time parsed with bounds", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    const d = loadConfig(base, { here: dir }).trendGate.rejudge;
    assert.deepEqual([d.mode, d.mints, d.episodes, d.idleS, d.maxTrades], ["off", 50_000, 2_000, 120, 500]);
    const s = loadConfig({ ...base, TREND_REJUDGE: "shadow", TREND_REJUDGE_MINTS: "20000", TREND_REJUDGE_EPISODES: "500", TREND_REJUDGE_IDLE_S: "90" }, { here: dir }).trendGate.rejudge;
    assert.deepEqual([s.mode, s.mints, s.episodes, s.idleS], ["shadow", 20_000, 500, 90]);
    assert.equal(loadConfig({ ...base, TREND_REJUDGE: "on" }, { here: dir }).trendGate.rejudge.mode, "on");
    assert.throws(() => loadConfig({ ...base, TREND_REJUDGE: "maybe" }, { here: dir }), (e) => e.message.includes("TREND_REJUDGE"));
    assert.throws(() => loadConfig({ ...base, TREND_REJUDGE_MINTS: "999", TREND_REJUDGE_IDLE_S: "5" }, { here: dir }), (e) => e.message.includes("TREND_REJUDGE_MINTS") && e.message.includes("TREND_REJUDGE_IDLE_S"));
    assert.throws(() => loadConfig({ ...base, TREND_REJUDGE_MINTS: "200001" }, { here: dir }), (e) => e.message.includes("TREND_REJUDGE_MINTS"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("batched first reads config: off by default; the size and the careful-read limits parsed with bounds (no model or price of their own)", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).narrTags.batch, BATCH_OFF);
    const c = loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_BATCH: "on", NARRATIVE_BATCH_SIZE: "12", NARRATIVE_CAREFUL_BUYERS: "40", NARRATIVE_CAREFUL_AFTER_S: "300" }, { here: dir });
    assert.deepEqual(c.narrTags.batch, { on: true, size: 12, carefulBuyers: 40, carefulAfterS: 300 });
    assert.throws(() => loadConfig({ ...base, NARRATIVE_BATCH: "yes" }, { here: dir }), /NARRATIVE_BATCH="yes" must be one of off, on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_BATCH_SIZE: "21", NARRATIVE_CAREFUL_BUYERS: "0" }, { here: dir }), (e) => ["NARRATIVE_BATCH_SIZE", "NARRATIVE_CAREFUL_BUYERS"].every((k) => e.message.includes(k)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("quorum config: NARRATIVE_QUORUM off by default, on only beside NARRATIVE_BATCH=on", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).narrTags.quorum, { on: false, fast: false });
    assert.deepEqual(loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_BATCH: "on", NARRATIVE_QUORUM: "on" }, { here: dir }).narrTags.quorum, { on: true, fast: false });
    assert.throws(() => loadConfig({ ...base, NARRATIVE_QUORUM: "on" }, { here: dir }), /NARRATIVE_QUORUM=on needs NARRATIVE_BATCH=on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_QUORUM: "yes" }, { here: dir }), /NARRATIVE_QUORUM="yes" must be one of off, on/);
    // NARRATIVE_QUORUM_FAST (docs/TAG-SPEED-SPEC.md): off by default, on only beside NARRATIVE_QUORUM=on
    const q = { ...base, NARRATIVES: "on", NARRATIVE_BATCH: "on", NARRATIVE_QUORUM: "on" };
    assert.deepEqual(loadConfig({ ...q, NARRATIVE_QUORUM_FAST: "on" }, { here: dir }).narrTags.quorum, { on: true, fast: true });
    assert.throws(() => loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_BATCH: "on", NARRATIVE_QUORUM_FAST: "on" }, { here: dir }), /NARRATIVE_QUORUM_FAST=on needs NARRATIVE_QUORUM=on/);
    assert.throws(() => loadConfig({ ...q, NARRATIVE_QUORUM_FAST: "yes" }, { here: dir }), /NARRATIVE_QUORUM_FAST="yes" must be one of off, on/);
    // NARRATIVE_TIMING: off by default, independent of the fast setting, needs NARRATIVES=on
    assert.equal(loadConfig(base, { here: dir }).narrTags.timing, false);
    assert.equal(loadConfig({ ...base, NARRATIVES: "on", NARRATIVE_TIMING: "on" }, { here: dir }).narrTags.timing, true);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_TIMING: "on" }, { here: dir }), /NARRATIVE_TIMING=on needs NARRATIVES=on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("local model config: on with NARRATIVES=on (the only model path); fallback and off read as on; a loopback URL only, the context in range", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") }, on = { ...base, NARRATIVES: "on" };
    assert.deepEqual(loadConfig(base, { here: dir }).narrTags.local, LOCAL_OFF);
    assert.deepEqual(loadConfig(on, { here: dir }).narrTags.local, LOCAL_ON);
    for (const mode of ["fallback", "on", "off"]) assert.equal(loadConfig({ ...on, NARRATIVE_LOCAL: mode }, { here: dir }).narrTags.local.mode, "on");
    const c = loadConfig({ ...on, NARRATIVE_LOCAL: "on", NARRATIVE_LOCAL_URL: "http://localhost:11500/", NARRATIVE_LOCAL_MODEL: "qwen3.5:9b", NARRATIVE_LOCAL_CTX: "8192", NARRATIVE_LOCAL_TIMEOUT_MS: "60000" }, { here: dir }).narrTags.local;
    assert.deepEqual(c, { mode: "on", api: "ollama", tune: false, url: "http://localhost:11500", model: "qwen3.5:9b", numCtx: 8192, timeoutMs: 60000 });
    // NARRATIVE_LOCAL_API=openai: llama-server's default URL, tuning on unless NARRATIVE_LOCAL_TUNE=off; ollama never tunes
    const o = loadConfig({ ...on, NARRATIVE_LOCAL: "on", NARRATIVE_LOCAL_API: "openai", NARRATIVE_LOCAL_MODEL: "qwen4-35b-a3b" }, { here: dir }).narrTags.local;
    assert.deepEqual(o, { mode: "on", api: "openai", tune: true, url: "http://127.0.0.1:8090", model: "qwen4-35b-a3b", numCtx: 16384, timeoutMs: 120000 });
    assert.equal(loadConfig({ ...on, NARRATIVE_LOCAL_API: "openai", NARRATIVE_LOCAL_TUNE: "off" }, { here: dir }).narrTags.local.tune, false);
    // the model name defaults to the pinned server's alias with openai (the coin rows name the model that answered)
    assert.equal(loadConfig({ ...on, NARRATIVE_LOCAL: "on", NARRATIVE_LOCAL_API: "openai" }, { here: dir }).narrTags.local.model, "qwen4-35b-a3b");
    assert.equal(loadConfig({ ...on, NARRATIVE_LOCAL: "on" }, { here: dir }).narrTags.local.model, "gemma4:12b");
    assert.equal(loadConfig({ ...on, NARRATIVE_LOCAL_API: "ollama", NARRATIVE_LOCAL_TUNE: "on" }, { here: dir }).narrTags.local.tune, false);
    assert.equal(loadConfig({ ...on, NARRATIVE_LOCAL_API: "openai", NARRATIVE_LOCAL_URL: "http://127.0.0.1:9000" }, { here: dir }).narrTags.local.url, "http://127.0.0.1:9000");
    assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL_API: "vllm" }, { here: dir }), /NARRATIVE_LOCAL_API="vllm" must be one of ollama, openai/);
    assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL_TUNE: "yes" }, { here: dir }), /NARRATIVE_LOCAL_TUNE="yes" must be one of on, off/);
    assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL_API: "openai", NARRATIVE_LOCAL_URL: "http://192.168.1.5:8090" }, { here: dir }), /NARRATIVE_LOCAL_URL must be an http\(s\) URL on a loopback host/);
    assert.equal(loadConfig({ ...on, NARRATIVE_LOCAL_URL: "http://[::1]:11434" }, { here: dir }).narrTags.local.url, "http://[::1]:11434");
    assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL: "yes" }, { here: dir }), /NARRATIVE_LOCAL="yes" must be one of off, fallback, on/);
    assert.throws(() => loadConfig({ ...base, NARRATIVE_LOCAL: "fallback" }, { here: dir }), /NARRATIVE_LOCAL=fallback needs NARRATIVES=on/);
    // a loopback host only (a server on this machine, or a tunnel's local end): any other host, a path, credentials or another scheme are refused
    for (const u of ["http://192.168.1.5:11434", "https://ollama.example.com", "http://127.0.0.2:11434", "http://localhost.example.com", "ftp://127.0.0.1", "http://127.0.0.1:11434/api", "http://user:pw@127.0.0.1:11434", "not a url"]) {
      assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL: "on", NARRATIVE_LOCAL_URL: u }, { here: dir }), /NARRATIVE_LOCAL_URL must be an http\(s\) URL on a loopback host/, u);
    }
    for (const n of ["2047", "131073", "16384.5", "x"]) assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL_CTX: n }, { here: dir }), /NARRATIVE_LOCAL_CTX/, n);
    assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL_TIMEOUT_MS: "10" }, { here: dir }), /NARRATIVE_LOCAL_TIMEOUT_MS/);
    assert.throws(() => loadConfig({ ...on, NARRATIVE_LOCAL_MODEL: "gemma 4; rm" }, { here: dir }), /NARRATIVE_LOCAL_MODEL/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("poster roles config: POSTER_STATS on by default (stored rows only), off when asked", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).posterStats, { on: true });
    assert.deepEqual(loadConfig({ ...base, POSTER_STATS: "off" }, { here: dir }).posterStats, { on: false });
    assert.throws(() => loadConfig({ ...base, POSTER_STATS: "yes" }, { here: dir }), /POSTER_STATS="yes" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("narrative records config: PROFILES on by default (stored rows only), off when asked", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).profiles, { on: true });
    assert.deepEqual(loadConfig({ ...base, PROFILES: "off" }, { here: dir }).profiles, { on: false });
    assert.throws(() => loadConfig({ ...base, PROFILES: "1" }, { here: dir }), /PROFILES="1" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("IMG_DIR: defaults to DATA_DIR/img, can be set apart", () => {
  const dir = mkdtempSync(join(tmpdir(), "spore-cfg-img-"));
  try {
    assert.equal(loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m") }, { here: dir }).imgDir, join(dir, "d", "img"));
    assert.equal(loadConfig({ DATA_DIR: join(dir, "d"), META_DIR: join(dir, "m"), IMG_DIR: join(dir, "elsewhere") }, { here: dir }).imgDir, join(dir, "elsewhere"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("BURST_DATED and STANDING_AFFAIRS: off by default, shadow or on, anything else refused; they ride in storyHeads", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).storyHeads, { fresh: false, unread: "off", dated: "off", affairs: "off" });
    assert.deepEqual(loadConfig({ ...base, BURST_DATED: "shadow", STANDING_AFFAIRS: "on" }, { here: dir }).storyHeads, { fresh: false, unread: "off", dated: "shadow", affairs: "on" });
    assert.throws(() => loadConfig({ ...base, BURST_DATED: "1" }, { here: dir }), /BURST_DATED="1" must be one of off, shadow, on/);
    assert.throws(() => loadConfig({ ...base, STANDING_AFFAIRS: "yes" }, { here: dir }), /STANDING_AFFAIRS="yes" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("SAME_NAME: off by default, shadow or on, anything else refused", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).sameName, { mode: "off" });
    for (const mode of ["shadow", "on", "off"]) assert.deepEqual(loadConfig({ ...base, SAME_NAME: mode }, { here: dir }).sameName, { mode });
    assert.throws(() => loadConfig({ ...base, SAME_NAME: "1" }, { here: dir }), /SAME_NAME="1" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("COIN_LINE_FALLBACK: off by default, on, anything else refused", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).lineFallback, { mode: "off" });
    for (const mode of ["on", "off"]) assert.deepEqual(loadConfig({ ...base, COIN_LINE_FALLBACK: mode }, { here: dir }).lineFallback, { mode });
    assert.throws(() => loadConfig({ ...base, COIN_LINE_FALLBACK: "shadow" }, { here: dir }), /COIN_LINE_FALLBACK="shadow" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("LORE_FALLBACK: off by default, shadow, on, anything else refused", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    const rest = { pair: "off", site: "off", siteDaily: 1500 };
    assert.deepEqual(loadConfig(base, { here: dir }).lore, { mode: "off", ...rest });
    for (const mode of ["shadow", "on", "off"]) assert.deepEqual(loadConfig({ ...base, LORE_FALLBACK: mode }, { here: dir }).lore, { mode, ...rest });
    assert.throws(() => loadConfig({ ...base, LORE_FALLBACK: "yes" }, { here: dir }), /LORE_FALLBACK="yes" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("LORE_PAIR, LORE_SITE: off by default, shadow, on, anything else refused; SITE_DAILY 1500 by default", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig({ ...base, LORE_FALLBACK: "shadow", LORE_PAIR: "shadow", LORE_SITE: "on", SITE_DAILY: "200" }, { here: dir }).lore, { mode: "shadow", pair: "shadow", site: "on", siteDaily: 200 });
    for (const k of ["LORE_PAIR", "LORE_SITE"]) assert.throws(() => loadConfig({ ...base, [k]: "yes" }, { here: dir }), new RegExp(`${k}="yes" must be one of off, shadow, on`));
    assert.throws(() => loadConfig({ ...base, SITE_DAILY: "-1" }, { here: dir }), /SITE_DAILY/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("KIND_NEWS: off by default, on, anything else refused", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).kindNews, { mode: "off" });
    for (const mode of ["on", "off"]) assert.deepEqual(loadConfig({ ...base, KIND_NEWS: mode }, { here: dir }).kindNews, { mode });
    assert.throws(() => loadConfig({ ...base, KIND_NEWS: "shadow" }, { here: dir }), /KIND_NEWS="shadow" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("WAVE_CARDS: off by default, shadow and on, anything else refused", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).waveCards, { mode: "off", standing: [], allow: [] });
    for (const mode of ["shadow", "on", "off"]) assert.deepEqual(loadConfig({ ...base, WAVE_CARDS: mode }, { here: dir }).waveCards, { mode, standing: [], allow: [] });
    // WAVE_STANDING / WAVE_ALLOW: comma-separated words, blanks dropped
    assert.deepEqual(loadConfig({ ...base, WAVE_CARDS: "on", WAVE_STANDING: " sigma, ,Chad ", WAVE_ALLOW: "pepe" }, { here: dir }).waveCards, { mode: "on", standing: ["sigma", "Chad"], allow: ["pepe"] });
    assert.throws(() => loadConfig({ ...base, WAVE_CARDS: "yes" }, { here: dir }), /WAVE_CARDS="yes" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("WAVE_HEADER: off by default, on, anything else refused (as every switch)", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).waveHeader, { mode: "off" });
    for (const mode of ["on", "off"]) assert.deepEqual(loadConfig({ ...base, WAVE_HEADER: mode }, { here: dir }).waveHeader, { mode });
    assert.throws(() => loadConfig({ ...base, WAVE_HEADER: "shadow" }, { here: dir }), /WAVE_HEADER="shadow" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("WAVE_WORDS: off by default, on, anything else refused (as every switch)", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).waveWords, { mode: "off" });
    for (const mode of ["on", "off"]) assert.deepEqual(loadConfig({ ...base, WAVE_WORDS: mode }, { here: dir }).waveWords, { mode });
    assert.throws(() => loadConfig({ ...base, WAVE_WORDS: "shadow" }, { here: dir }), /WAVE_WORDS="shadow" must be one of off, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("WAVE_THEMES: off by default, shadow and on, anything else refused; WAVE_BASES a comma list", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).waveThemes, { mode: "off", bases: [] });
    for (const mode of ["shadow", "on", "off"]) assert.deepEqual(loadConfig({ ...base, WAVE_THEMES: mode }, { here: dir }).waveThemes, { mode, bases: [] });
    // WAVE_BASES: comma-separated symbols, blanks dropped, spelling kept (compared in upper case by lib/themes.mjs)
    assert.deepEqual(loadConfig({ ...base, WAVE_THEMES: "shadow", WAVE_BASES: " jup, ,Bonk " }, { here: dir }).waveThemes, { mode: "shadow", bases: ["jup", "Bonk"] });
    assert.throws(() => loadConfig({ ...base, WAVE_THEMES: "yes" }, { here: dir }), /WAVE_THEMES="yes" must be one of off, shadow, on/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("STORY_INDEX: off by default; shadow and on accepted (on runs as shadow in index.mjs), anything else refused; its limits", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).storyIndex, { mode: "off", keepDays: 7, maxRows: 500_000, recentH: 6, chapterH: 6, borrowedPost: "on" });
    for (const mode of ["shadow", "on", "off"]) assert.equal(loadConfig({ ...base, STORY_INDEX: mode }, { here: dir }).storyIndex.mode, mode);
    assert.deepEqual(loadConfig({ ...base, STORY_INDEX: "shadow", STORY_INDEX_KEEP_DAYS: "3", STORY_INDEX_MAX_ROWS: "100000", STORY_INDEX_RECENT_H: "12", STORY_INDEX_CHAPTER_H: "4" }, { here: dir }).storyIndex, { mode: "shadow", keepDays: 3, maxRows: 100_000, recentH: 12, chapterH: 4, borrowedPost: "on" });
    assert.throws(() => loadConfig({ ...base, STORY_INDEX: "yes" }, { here: dir }), /STORY_INDEX="yes" must be one of off, shadow, on/);
    assert.throws(() => loadConfig({ ...base, STORY_INDEX_KEEP_DAYS: "0" }, { here: dir }), /STORY_INDEX_KEEP_DAYS/);
    assert.throws(() => loadConfig({ ...base, STORY_INDEX_MAX_ROWS: "10" }, { here: dir }), /STORY_INDEX_MAX_ROWS/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("OUTCOME_LOG: off by default; shadow accepted, on refused; close at 24 or 72 h; provisional dead thresholds", () => {
  const dir = tmp();
  try {
    const base = { DATA_DIR: join(dir, "data"), META_DIR: join(dir, "meta") };
    assert.deepEqual(loadConfig(base, { here: dir }).outcomeLog, { mode: "off", keepDays: 90, closeH: 24, maxOpen: 30_000, maxRows: 1_000_000, deadHeldPct: 7, deadQuietMin: 30, deadHolders: 5, selfView: "off", wide: "off" });
    assert.deepEqual(loadConfig({ ...base, OUTCOME_LOG: "shadow", OUTCOME_LOG_KEEP_DAYS: "30", OUTCOME_LOG_CLOSE_H: "72", OUTCOME_LOG_MAX_OPEN: "5000", OUTCOME_LOG_MAX_ROWS: "200000", OUTCOME_LOG_DEAD_HELD_PCT: "5", OUTCOME_LOG_DEAD_QUIET_MIN: "60", OUTCOME_LOG_DEAD_HOLDERS: "3", OUTCOME_LOG_SELF_VIEW: "on", OUTCOME_LOG_WIDE: "on" }, { here: dir }).outcomeLog,
      { mode: "shadow", keepDays: 30, closeH: 72, maxOpen: 5_000, maxRows: 200_000, deadHeldPct: 5, deadQuietMin: 60, deadHolders: 3, selfView: "on", wide: "on" });
    assert.throws(() => loadConfig({ ...base, OUTCOME_LOG: "on" }, { here: dir }), /OUTCOME_LOG="on" must be one of off, shadow/);
    assert.throws(() => loadConfig({ ...base, OUTCOME_LOG_CLOSE_H: "48" }, { here: dir }), /OUTCOME_LOG_CLOSE_H/);
    assert.throws(() => loadConfig({ ...base, OUTCOME_LOG_MAX_OPEN: "10" }, { here: dir }), /OUTCOME_LOG_MAX_OPEN/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
