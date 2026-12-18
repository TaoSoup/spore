// The local model: the only model the server asks (owner, Dec 18: every Claude API path was deleted). A client in the
// one request shape the engines build (the "messages.create" shape: system, messages, max_tokens, an output schema)
// that asks an Ollama server (/api/chat), or an OpenAI-compatible server (lib/local-openai.mjs, llama-server), and the
// route every engine is handed (LocalRoute): the tagger's coin reads (first, second and careful reads), post lines and
// story headers all go through one route, one request at a time with the openai API (serial). Nothing is priced: no
// request is paid per token. lib/config.mjs takes NARRATIVE_LOCAL_URL on a loopback host only: a server on this machine,
// or the local end of a tunnel to a GPU elsewhere (then coin text does leave the machine, through that tunnel).
import { classifyError, estimateInputTokens } from "./narrtags.mjs";

/** NARRATIVE_LOCAL: "on" (the local model is the only model path); "fallback" is read as "on" (lib/config.mjs warns). */
export const LOCAL_MODES = Object.freeze(["off", "fallback", "on"]);
/** NARRATIVE_LOCAL_API: Ollama's own API (ollamaClientFactory) or an OpenAI-compatible server (lib/local-openai.mjs). */
export const LOCAL_APIS = Object.freeze(["ollama", "openai"]);
export const DEFAULT_LOCAL_URL = "http://127.0.0.1:11434", DEFAULT_LOCAL_MODEL = "gemma4:12b", DEFAULT_LOCAL_CTX = 16_384;
/** Requests queue on one GPU (the quorum's fast lane sends three at once, each 3-13 s): a request's own timeout. */
export const DEFAULT_LOCAL_TIMEOUT_MS = 120_000;
/** How many local request times the health's median is over. */
const LOCAL_TIMES = 200;
/**
 * LOCAL_FAST=on (docs: local/qwen-usage-review-2026-12-18.md changes 1-3): while requests go to the local model, a
 * failure of class LOCAL_DOWN_CLASSES (the server or its tunnel unreachable, or a 5xx) pauses an engine at most
 * LOCAL_FAST_PAUSE_MAX_MS (other failures keep the 30 s .. 15 min backoff), and the route asks GET
 * <url>/props (llama-server; Ollama: /api/version) every LOCAL_PROBE_MS until it answers: the paused engines resume
 * at once then (upAfter). After LOCAL_GUESTS_DOWN_MS with no OK answer, guestsOff() says no story may take a coin by
 * name alone (lib/stories.mjs step 2d). LOCAL_WAITS: serial queue waits kept for the health percentiles.
 */
export const LOCAL_DOWN_CLASSES = Object.freeze(new Set(["network", "server_error"]));
/**
 * LOCAL_FAST=on: post lines and story headers (no minute / hour limit while local) send only while nothing else is with
 * the local model or waiting for it (LocalRoute.inFlight 0), so a coin read waits behind at most one of them; after
 * LOCAL_FAST_YIELD_MAX_MS of waiting so they send anyway (never starved).
 */
export const LOCAL_FAST_YIELD_MAX_MS = 30_000;
export const LOCAL_FAST_PAUSE_MAX_MS = 60_000, LOCAL_PROBE_MS = 15_000, LOCAL_PROBE_TIMEOUT_MS = 5_000, LOCAL_GUESTS_DOWN_MS = 120_000, LOCAL_WAITS = 200;
/** p50 / p90 of the numbers `xs` (nearest rank), `n` how many; nulls when empty. */
export function pcts(xs) {
  const s = [...xs].sort((a, b) => a - b), q = (p) => (s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null);
  return { p50: q(0.5), p90: q(0.9), n: s.length };
}
/** The hosts NARRATIVE_LOCAL_URL may name (WHATWG URL hostnames): this machine (or the local end of a tunnel). */
export const LOOPBACK_HOSTS = Object.freeze(["127.0.0.1", "localhost", "[::1]"]);

/** `raw` as the origin of an http(s) URL on a loopback host (no credentials, path, query or fragment), or null. */
export function loopbackOrigin(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if (!["http:", "https:"].includes(u.protocol) || !LOOPBACK_HOSTS.includes(u.hostname)) return null;
  if (u.username || u.password || (u.pathname && u.pathname !== "/") || u.search || u.hash) return null;
  return u.origin;
}

/**
 * The engines' request as Ollama /api/chat messages: the system text, the coins' text, each picture in its own turn
 * after its "Picture of coin n=" line, the closing line; the reply forced into the request's JSON schema
 * (output_config.format.schema, else plain JSON). Fields Ollama does not read are left out: cache_control marks (the
 * text is kept, the mark dropped), `thinking` and output_config.effort (`think: false` instead), the model id (the
 * local model's name instead). `keepAlive`: how long Ollama keeps the model loaded after it; -1 (the server's default) keeps
 * it until Ollama stops, so it is never read again from a slow drive between requests.
 */
export function toOllama(req, { model, numCtx, keepAlive = -1 }) {
  const system = (Array.isArray(req.system) ? req.system.map((b) => b?.text ?? "").join("") : String(req.system ?? ""));
  const c = req.messages[0].content;
  const messages = [{ role: "system", content: system }];
  if (typeof c === "string") messages.push({ role: "user", content: c });
  else {
    let text = "";
    for (let i = 0; i < c.length; i++) {
      const b = c[i];
      if (b?.type === "image") { messages.push({ role: "user", content: text, images: [b.source.data] }); text = ""; }
      else text += b?.text ?? "";
    }
    if (text) messages.push({ role: "user", content: text });
  }
  return {
    model, messages, stream: false, think: false, keep_alive: keepAlive,
    format: req.output_config?.format?.schema ?? "json",
    options: { temperature: 0, num_ctx: numCtx, num_predict: req.max_tokens },
  };
}

/**
 * A client in the engines' request shape (messages.create) that asks the Ollama server at `host`. Failures are thrown in
 * the shape lib/narrtags.mjs classifyError reads, never with Ollama's own words: unreachable or aborted -> no status
 * ("network"; "timeout" past `timeoutMs`), 404 (the model is not pulled) -> "model_not_found", 5xx -> "server_error",
 * any other refusal -> "bad_request". A body that is not Ollama's JSON comes back as an empty answer, which the tagger
 * counts as a malformed reply. The answer carries `model` (the local model's name), `local: true` and `timing`.
 * `keepAlive`: see toOllama (scripts/local-model-probe.mjs keeps its own "30m").
 */
export const ollamaClientFactory = ({ host = DEFAULT_LOCAL_URL, model = DEFAULT_LOCAL_MODEL, numCtx = DEFAULT_LOCAL_CTX, timeoutMs = DEFAULT_LOCAL_TIMEOUT_MS, keepAlive = -1, fetchFn = fetch }) => async () => ({
  messages: {
    create: async (req, opts = {}) => {
      const base = String(host).replace(/\/+$/, "");
      const signal = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
      let res;
      try {
        res = await fetchFn(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(toOllama(req, { model, numCtx, keepAlive })), signal });
      } catch (e) { throw Object.assign(new Error("ollama unreachable"), { name: e?.name === "TimeoutError" ? "TimeoutError" : "NetworkError" }); }
      if (!res.ok) throw Object.assign(new Error(`ollama ${res.status}`), { status: res.status === 404 ? 404 : res.status >= 500 ? 500 : 400 });
      let j = null;
      try { j = await res.json(); } catch { /* not Ollama's JSON: an empty answer below */ }
      return {
        model, local: true,
        stop_reason: j?.done_reason === "length" ? "max_tokens" : "end_turn",
        usage: { input_tokens: Number(j?.prompt_eval_count) || 0, output_tokens: Number(j?.eval_count) || 0 },
        content: [{ type: "text", text: typeof j?.message?.content === "string" ? j.message.content : "" }],
        timing: { totalMs: (Number(j?.total_duration) || 0) / 1e6 },
      };
    },
  },
});

/**
 * The client every engine is handed (one LocalRoute for all of them: the tagger's engines, post lines, story headers).
 * `factory()` is their clientFactory. Every request goes to the local model; `routesLocal()` is always true (kept for
 * the engines that read it). Every failure of the local model is thrown marked `local: true`. A request whose input
 * (estimateInputTokens, a deliberately high guess) plus max_tokens does not fit `numCtx` (NARRATIVE_LOCAL_CTX) is never
 * sent: the server would silently drop the start of the prompt and answer from what is left. It is thrown marked
 * `tooLarge`, and the engine answers "too_large" (the caller splits the batch).
 */
export class LocalRoute {
  constructor({ model = DEFAULT_LOCAL_MODEL, url = DEFAULT_LOCAL_URL, numCtx = DEFAULT_LOCAL_CTX, localFactory, api = null, serial = api === "openai", clientStats = null, fast = false, fetchFn = null, probeMs = LOCAL_PROBE_MS, now = Date.now, log = console }) {
    this.mode = "on"; this.model = model; this.numCtx = numCtx; this.now = now; this.log = log;
    // LOCAL_FAST=on (LOCAL_DOWN_CLASSES above): the local server's up/down clock, its /props probe and the serial queue's
    // last LOCAL_WAITS waits. Off: null, nothing is kept or probed and every method below answers as without it.
    this.fast = fast === true;
    this.up = this.fast ? { okAt: null, downSince: null, lastCls: null, suspectAt: null, probes: 0, probeOk: 0, probeFailed: 0, timer: null, inFlight: false, waits: [] } : null;
    this.probeMs = probeMs; this.fetchFn = typeof fetchFn === "function" ? fetchFn : (...a) => fetch(...a);
    let base = null;
    try { base = new URL(url).origin; } catch { /* no probe */ }
    this.probeUrl = base ? `${base}${api === "openai" ? "/props" : "/api/version"}` : null;
    // serial (Dec 8, Qwen4 load): llama-server runs one slot (-np 1) and its own queue counted against each request's
    // timeout: a request behind a burst could time out (and pause its engine) without being slow itself. With serial
    // the local model gets one request at a time, in arrival order, from here; the client's timeout starts when the
    // request is really sent. Queued requests count in inFlight (the topics and themes idle gates wait for them too).
    // Ollama's route keeps sending at once (its own scheduling, unchanged).
    this.serial = !!serial; this.queue = []; this.busy = false;
    this.wait = { queued: 0, lastMs: null, maxMs: 0 };
    // NARRATIVE_LOCAL_API (health only); null: not shown (tests, callers without it)
    this.api = api;
    // the local client's own counters (lib/local-openai.mjs openaiClientFactory `stats`: qwenTextMisses,
    // qwenPicturesMisses, thinkingLeaks), shown in health as textMisses / picturesMisses / thinkingLeaks; null: not shown
    this.clientStats = clientStats;
    let hp = null;
    try { hp = new URL(url).host; } catch { /* shown as null */ }
    this.hostPort = hp;
    this.localFactory = localFactory; this.local = null;
    // failedBy: failures by class (classifyError's, and "too_large"), shown in health with `api` (Dec 9, trial counters)
    this.stats = { requests: 0, ok: 0, failed: 0, failedBy: {}, lastError: null, lastMs: null };
    // requests to the local model under way now (any caller; TOPIC_TAGS' tags-only ask waits for 0). Not in health.
    this.inFlight = 0;
    this.times = [];
    this.client = { messages: { create: (req, opts) => this.#create(req, opts) }, routesLocal: () => this.routesLocal(), vision: () => this.vision(),
      // LOCAL_FAST=on only (the engines read them with ?.(): absent, they behave as without the setting)
      ...(this.fast ? { localFast: () => this.fastNow(), fastPauseCap: (cls) => this.fastPauseCap(cls), upAfter: (t) => this.upAfter(t) } : null) };
    this.factory = () => this.#make();
  }
  /** LOCAL_FAST=on and the next request goes to the local model. */
  fastNow() { return this.fast && this.routesLocal(); }
  /** LOCAL_FAST=on: the longest pause a local failure of class `cls` may cause (LOCAL_FAST_PAUSE_MAX_MS), or null (as without it). */
  // A local "timeout" (a black-holed tunnel ends so) is capped too once the /props probe has also failed (downSince set).
  fastPauseCap(cls) { return this.fastNow() && (LOCAL_DOWN_CLASSES.has(cls) || (cls === "timeout" && this.up.downSince != null)) ? LOCAL_FAST_PAUSE_MAX_MS : null; }
  /**
   * LOCAL_FAST=on: whether the local server answered after `t` (ms): a request, or the /props probe when the server was
   * unreachable. A probe answer never ends a pause after a 5xx or a timeout alone (the server is up there; a request
   * that fails again must not be retried every LOCAL_PROBE_MS): only a request's OK does.
   */
  upAfter(t) { return !!this.up && this.up.okAt != null && this.up.okAt > t; }
  /** LOCAL_FAST=on: ms the local route has gone without an OK answer since its first failure (0: up, or no failure seen). */
  downMs() { return this.up?.downSince == null ? 0 : Math.max(0, this.now() - this.up.downSince); }
  /**
   * LOCAL_FAST=on (GUEST_WHEN_DOWN): the coin reads go to the local model and it has not answered OK for
   * LOCAL_GUESTS_DOWN_MS: unread coins are unread because of that, so no story takes one by name alone.
   */
  guestsOff() { return this.fastNow() && this.up.downSince != null && this.downMs() >= LOCAL_GUESTS_DOWN_MS; }
  #upNow() {
    const u = this.up;
    u.okAt = this.now(); u.lastCls = null; u.suspectAt = null;
    if (u.downSince != null) { this.log.info?.(`narrtags: the local model answers again (down ${Math.round((u.okAt - u.downSince) / 1000)} s)`); u.downSince = null; }
    this.#probeStop();
  }
  // network / 5xx: the down clock starts (lastCls the class). A timeout only makes the server suspect (suspectAt): the
  // probe asks, and if it fails too the clock starts from the timeout (probeNow).
  #downNow(cls) {
    const u = this.up;
    if (LOCAL_DOWN_CLASSES.has(cls)) { u.downSince ??= this.now(); if (u.lastCls !== "network") u.lastCls = cls; }
    else if (cls === "timeout") { u.suspectAt ??= this.now(); u.lastCls ??= "timeout"; }
    else return;
    this.#probeStart();
  }
  #probeStart() {
    const u = this.up;
    if (u.timer != null || !this.probeUrl) return;
    u.timer = setInterval(() => { this.probeNow().catch(() => {}); }, this.probeMs); u.timer.unref?.();
  }
  #probeStop() { const u = this.up; if (u?.timer != null) { clearInterval(u.timer); u.timer = null; } }
  /**
   * LOCAL_FAST=on: one GET of the local server's /props (Ollama: /api/version), LOCAL_PROBE_TIMEOUT_MS at most. An
   * answer with a 2xx status counts as up (paused engines resume, the probe stops). Resolves whether it answered. Never throws.
   */
  async probeNow() {
    const u = this.up;
    if (!u || !this.probeUrl || u.inFlight) return false;
    u.inFlight = true; u.probes++;
    try {
      const res = await this.fetchFn(this.probeUrl, { method: "GET", signal: AbortSignal.timeout(LOCAL_PROBE_TIMEOUT_MS) });
      if (res?.ok) { u.probeOk++; this.#probeUp(); return true; }
      this.#probeDown(); return false;
    } catch { this.#probeDown(); return false; }
    finally { u.inFlight = false; }
  }
  // The probe answered: after "network" (unreachable) the server is back (#upNow, paused engines resume). After a 5xx or
  // a timeout alone it is reachable: the probe stops, a suspect timeout is cleared, but okAt waits for a request's OK
  // (a 5xx's down clock too: its reads still fail).
  #probeUp() {
    const u = this.up;
    if (u.lastCls === "network") { this.#upNow(); return; }
    u.suspectAt = null; if (u.lastCls === "timeout" && u.downSince == null) u.lastCls = null;
    this.#probeStop();
  }
  // The probe failed: the server is unreachable ("network"); the down clock runs from the first failure seen.
  #probeDown() { const u = this.up; u.probeFailed++; u.downSince ??= u.suspectAt ?? this.now(); u.suspectAt = null; u.lastCls = "network"; }
  /** Stops the probe timer (LOCAL_FAST=on). */
  stop() { this.#probeStop(); }
  async #make() {
    if (!this.local) this.local = await this.localFactory();
    return this.client;
  }
  /**
   * Whether the local model reads pictures: "yes", "no" or "unknown" (its client's vision(); Ollama's client has none:
   * "unknown", pictures go as always). lib/narrtags.mjs TagEngine leaves pictures out while routesLocal() and "no".
   */
  vision() { const v = this.local?.vision?.(); return v === "yes" || v === "no" ? v : "unknown"; }
  /** Always true: every request goes to the local model (kept for the engines that ask). */
  routesLocal() { return true; }
  /** A request for the local model (TOPIC_TAGS: the topics-only re-ask, lib/narrtags.mjs NarrTags topicsPump). Failures as #toLocal (marked `local`, `tooLarge` before sending). */
  async askLocal(req, opts) { return this.#toLocal(req, opts); }
  async #toLocal(req, opts) {
    if (estimateInputTokens(req) + (Number(req.max_tokens) || 0) > this.numCtx) {
      this.stats.requests++; this.#fail("too_large");
      throw Object.assign(new Error("too large for the local model's context"), { local: true, tooLarge: true });
    }
    this.stats.requests++; this.inFlight++;
    let t0 = this.now(), held = false;
    try {
      if (this.serial) { await this.#turn(opts?.signal); held = true; t0 = this.now(); }
      if (!this.local) this.local = await this.localFactory();
      const res = await this.local.messages.create(req, opts);
      this.stats.ok++; this.#took(this.now() - t0);
      if (this.up) this.#upNow(); // LOCAL_FAST: it answers
      return res;
    } catch (e) {
      const cls = classifyError(e).cls;
      this.#fail(cls); this.#took(this.now() - t0);
      // LOCAL_FAST: unreachable or a 5xx starts the down clock and the /props probe (never a request aborted by our own stop)
      if (this.up && !(e?.aborted === true || opts?.signal?.aborted)) this.#downNow(cls);
      throw Object.assign(e instanceof Error ? e : new Error("local model failed"), { local: true });
    } finally { this.inFlight--; if (held) this.#release(); }
  }
  /**
   * Serial only: wait until no other request is with the local model (arrival order). Resolves holding the turn;
   * rejects (marked `aborted`) when `signal` aborts while waiting, leaving the line. The wait is in `wait` (health).
   */
  #turn(signal) {
    const t0 = this.now();
    const took = () => { const ms = this.now() - t0; this.wait.lastMs = ms; if (ms > this.wait.maxMs) this.wait.maxMs = ms; if (this.up) { this.up.waits.push(ms); if (this.up.waits.length > LOCAL_WAITS) this.up.waits.shift(); } };
    if (!this.busy) { this.busy = true; took(); return Promise.resolve(); }
    if (signal?.aborted) return Promise.reject(Object.assign(new Error("aborted while waiting for the local model"), { name: "AbortError", aborted: true }));
    return new Promise((resolve, reject) => {
      const entry = { go: () => { signal?.removeEventListener?.("abort", onAbort); this.wait.queued--; took(); resolve(); } };
      const onAbort = () => {
        const i = this.queue.indexOf(entry);
        if (i < 0) return;
        this.queue.splice(i, 1); this.wait.queued--;
        reject(Object.assign(new Error("aborted while waiting for the local model"), { name: "AbortError", aborted: true }));
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      this.queue.push(entry); this.wait.queued++;
    });
  }
  /** Serial only: hand the turn to the next waiting request (or free it). */
  #release() {
    const next = this.queue.shift();
    if (next) next.go(); else this.busy = false;
  }
  #fail(cls) { this.stats.failed++; this.stats.lastError = cls; this.stats.failedBy[cls] = (this.stats.failedBy[cls] ?? 0) + 1; }
  #took(ms) { this.stats.lastMs = ms; this.times.push(ms); if (this.times.length > LOCAL_TIMES) this.times.shift(); }
  async #create(req, opts) {
    // `localReq` is an older caller's option (a request built again with the local instructions): never sent
    const { localReq, ...o } = opts ?? {}; // eslint-disable-line no-unused-vars
    return this.#toLocal(req, opts == null ? opts : o);
  }
  /** Health (`/api/health` narrTags.local): class names only, never a provider's words; `url` host:port only. */
  snapshot() {
    const s = [...this.times].sort((a, b) => a - b);
    return { mode: this.mode, model: this.model, url: this.hostPort, ...(this.api ? { api: this.api, vision: this.vision() } : null),
      requests: this.stats.requests, ok: this.stats.ok, failed: this.stats.failed, lastError: this.stats.lastError, lastMs: this.stats.lastMs,
      p50Ms: s.length ? s[Math.floor((s.length - 1) / 2)] : null, ...(this.api ? { p95Ms: s.length ? s[Math.ceil(0.95 * s.length) - 1] : null, failedBy: { ...this.stats.failedBy } } : null),
      ...(this.clientStats ? { textMisses: this.clientStats.qwenTextMisses ?? 0, picturesMisses: this.clientStats.qwenPicturesMisses ?? 0, thinkingLeaks: this.clientStats.thinkingLeaks ?? 0 } : null),
      ...(this.serial ? { queue: { waiting: this.wait.queued, lastWaitMs: this.wait.lastMs, maxWaitMs: this.wait.maxMs } } : null),
      // LOCAL_FAST=on only: when the local route last went without an OK answer (unix ms; null: up), the probe, the serial
      // queue's waits over the last LOCAL_WAITS requests, requests refused as too large for the context
      ...(this.up ? { downSinceMs: this.up.downSince, fast: { on: true, downMs: this.downMs(), guestsOff: this.guestsOff(), probes: this.up.probes, probeOk: this.up.probeOk, probeFailed: this.up.probeFailed, probing: this.up.timer != null,
        queueWaitMs: pcts(this.up.waits), tooLarge: this.stats.failedBy.too_large ?? 0 } } : null) };
  }
}
