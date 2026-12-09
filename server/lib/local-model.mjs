// A local model for the narrative tagger (NARRATIVE_LOCAL, README "Narrative tags on a local model"): a client in the
// Anthropic SDK's shape (messages.create) that asks an Ollama server on this machine (/api/chat), and the routing
// client the tagger's engines are handed, which sends every request there ("on"), or to Claude and there only while
// Claude refuses the account for billing or auth ("fallback"). The tagger's engines (lib/narrtags.mjs TagEngine) stay
// as they are: they see answers in the SDK's shape, marked `local: true` with `model` the local model's name, which
// they charge $0 and keep out of the spend ledger and the day's cap. Coin text sent this way never leaves the machine:
// lib/config.mjs refuses a NARRATIVE_LOCAL_URL that is not a loopback host. Post lines and story headers
// (lib/post-lines.mjs, lib/story-headers.mjs) come here only with POST_LINES_LOCAL=on / STORY_HEADERS_LOCAL=on: they
// are handed the same LocalRoute (so all switch together) and read routesLocal() to build the local instructions.
// Measured on the same 150 coins (scripts/local-model-probe.mjs): gemma4:12b's quick read matched the Sonnet careful
// read 61.5% of the time vs Haiku's 52.7%, 3-13 s a request on a 12 GB GPU.
import { classifyError, estimateInputTokens } from "./narrtags.mjs";

export const LOCAL_MODES = Object.freeze(["off", "fallback", "on"]);
/** NARRATIVE_LOCAL_API: Ollama's own API (ollamaClientFactory) or an OpenAI-compatible server (lib/local-openai.mjs). */
export const LOCAL_APIS = Object.freeze(["ollama", "openai"]);
export const DEFAULT_LOCAL_URL = "http://127.0.0.1:11434", DEFAULT_LOCAL_MODEL = "gemma4:12b", DEFAULT_LOCAL_CTX = 16_384;
/**
 * Requests queue on one GPU (the quorum's fast lane sends three at once, each 3-13 s), so a local request gets its own
 * timeout, far longer than Claude's REQUEST_TIMEOUT_MS.
 */
export const DEFAULT_LOCAL_TIMEOUT_MS = 120_000;
/** Fallback: after Claude refused the account (billing, auth), this long every request goes to the local model; then one tries Claude again. */
export const LOCAL_RECHECK_MS = 600_000;
/** The Claude faults that send a request to the local model in fallback: the account's, not the request's. */
const FALLBACK_CLASSES = new Set(["billing", "auth"]);
/** How many local request times the health's median is over. */
const LOCAL_TIMES = 200;
/** The hosts NARRATIVE_LOCAL_URL may name (WHATWG URL hostnames): this machine only. */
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
 * The Anthropic request as Ollama /api/chat messages: the system text, the coins' text, each picture in its own turn
 * after its "Picture of coin n=" line, the closing line; the reply forced into the request's JSON schema
 * (output_config.format.schema, else plain JSON). What only Claude reads is left out: cache_control marks (the text
 * is kept, the mark dropped), `thinking` and output_config.effort (`think: false` instead), the model id (the local
 * model's name instead). `keepAlive`: how long Ollama keeps the model loaded after it; -1 (the server's default) keeps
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
 * A client in the Anthropic SDK's shape (messages.create) that asks the Ollama server at `host`. Failures are thrown in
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
 * The client the tagger's engines are handed with NARRATIVE_LOCAL fallback or on (one LocalRoute for all of them, so
 * they switch together: a billing fault is the account's, not one engine's). `factory()` is their clientFactory.
 *
 * on: every request goes to the local model; `claudeFactory` is never called (no key file needed).
 * fallback: requests go to Claude. When Claude answers a request with a billing or auth fault (classifyError), that
 * request goes to the local model at once and the engine sees the local answer (it is not paused), and for the next
 * `recheckMs` every request goes to the local model; then one request tries Claude again (the others meanwhile stay
 * local): an answer switches back to Claude, a billing or auth fault starts another `recheckMs`. Claude's client is
 * made again after such a fault, so a corrected key file is read. Any other Claude failure (rate limit, overload,
 * timeout, a refused request) is thrown to the engine as without the local model.
 * `routesLocal()`: whether the next request will go to the local model (the engine then reserves nothing for it).
 * Every failure of the local model is thrown marked `local: true`: nobody billed it (TagEngine gives back a Claude
 * reserve made for it). A request whose input (estimateInputTokens, a deliberately high guess) plus max_tokens does not
 * fit `numCtx` (NARRATIVE_LOCAL_CTX) is never sent: Ollama would silently drop the start of the prompt and answer from
 * what is left. It is thrown marked `tooLarge`, and the engine answers "too_large" (the caller splits the batch).
 */
export class LocalRoute {
  constructor({ mode, model = DEFAULT_LOCAL_MODEL, url = DEFAULT_LOCAL_URL, numCtx = DEFAULT_LOCAL_CTX, claudeFactory = null, localFactory, recheckMs = LOCAL_RECHECK_MS, api = null, serial = api === "openai", clientStats = null, now = Date.now, log = console }) {
    this.mode = mode === "on" ? "on" : "fallback"; this.model = model; this.numCtx = numCtx; this.recheckMs = recheckMs; this.now = now; this.log = log;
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
    this.claudeFactory = claudeFactory; this.localFactory = localFactory;
    this.claude = null; this.local = null;
    // fallback: "claude" or "local"; `until` (ms) the local spell's end; `probing` while the one request trying Claude
    // again is out; `since` (ms) when the current local spell began (null while on Claude)
    this.routing = this.mode === "on" ? "local" : "claude"; this.until = 0; this.probing = false; this.since = null;
    // fallback: Claude has answered a request since start-up or since its last billing/auth refusal (claudeAnswers)
    this.claudeOk = false;
    // failedBy: failures by class (classifyError's, and "too_large"), shown in health with `api` (Dec 9, trial counters)
    this.stats = { requests: 0, ok: 0, failed: 0, failedBy: {}, lastError: null, lastMs: null };
    // requests to the local model under way now (any caller; TOPIC_TAGS' tags-only ask waits for 0). Not in health.
    this.inFlight = 0;
    this.times = [];
    this.client = { messages: { create: (req, opts) => this.#create(req, opts) }, routesLocal: () => this.routesLocal(), vision: () => this.vision() };
    this.factory = () => this.#make();
  }
  async #make() {
    if (this.mode === "fallback" && this.routing === "claude" && !this.claude) this.claude = await this.claudeFactory();
    if (!this.local) this.local = await this.localFactory();
    return this.client;
  }
  /**
   * Fallback only: whether Claude has really answered a request since start-up or its last billing/auth refusal. The
   * routing "claude" at start-up is a default, not proof (story headers ask a local header again only on this).
   */
  claudeAnswers() { return this.mode === "fallback" && this.routing === "claude" && this.claudeOk; }
  /**
   * Whether the local model reads pictures: "yes", "no" or "unknown" (its client's vision(); Ollama's client has none:
   * "unknown", pictures go as always). lib/narrtags.mjs TagEngine leaves pictures out while routesLocal() and "no".
   */
  vision() { const v = this.local?.vision?.(); return v === "yes" || v === "no" ? v : "unknown"; }
  routesLocal() {
    if (this.mode === "on") return true;
    return this.routing === "local" && (this.probing || this.now() < this.until);
  }
  /**
   * A request for the local model only (TOPIC_TAGS: the topics-only re-ask, lib/narrtags.mjs NarrTags topicsPump): sent
   * there while routesLocal(), never to Claude whatever the routing; otherwise nothing is sent and it throws marked
   * `notLocal`. Failures as #toLocal (marked `local`, `tooLarge` before sending). It never changes the routing.
   */
  async askLocal(req, opts) {
    if (!this.routesLocal()) throw Object.assign(new Error("the local model is not answering now"), { local: true, notLocal: true });
    return this.#toLocal(req, opts);
  }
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
      return res;
    } catch (e) {
      this.#fail(classifyError(e).cls); this.#took(this.now() - t0);
      throw Object.assign(e instanceof Error ? e : new Error("local model failed"), { local: true });
    } finally { this.inFlight--; if (held) this.#release(); }
  }
  /**
   * Serial only: wait until no other request is with the local model (arrival order). Resolves holding the turn;
   * rejects (marked `aborted`) when `signal` aborts while waiting, leaving the line. The wait is in `wait` (health).
   */
  #turn(signal) {
    const t0 = this.now();
    const took = () => { const ms = this.now() - t0; this.wait.lastMs = ms; if (ms > this.wait.maxMs) this.wait.maxMs = ms; };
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
  /** Claude refused the account (`cls`): the next `recheckMs` go to the local model. */
  #spell(cls) {
    const t = this.now(), was = this.routing;
    this.routing = "local"; this.until = t + this.recheckMs; this.claude = null; this.claudeOk = false;
    if (was !== "local") { this.since = t; this.log.warn?.(`narrtags: Claude refused the tagger's request (${cls}); coins are read by the local model ${this.model} for ${Math.round(this.recheckMs / 60_000)} min, then Claude is tried again`); }
  }
  async #create(req, opts) {
    // `localReq` is ours, never the SDK's: Claude and Ollama get the request options without it
    const { localReq, ...o } = opts ?? {};
    const sendOpts = opts == null ? opts : o;
    if (this.routesLocal()) return this.#toLocal(req, sendOpts);
    const probe = this.routing === "local";
    if (probe) this.probing = true;
    let res;
    try {
      if (!this.claude) this.claude = await this.claudeFactory();
      res = await this.claude.messages.create(req, sendOpts);
    } catch (e) {
      if (probe) this.probing = false;
      // a Claude client that cannot be made again (the key file) is the account's fault too while on the local model
      const cls = probe && !this.claude ? "auth" : classifyError(e).cls;
      if (!FALLBACK_CLASSES.has(cls)) throw e;
      this.#spell(cls);
      // `opts.localReq()` (post lines, story headers): the same request built with the local instructions, since the
      // caller built this one for Claude; the tagger's requests have one form for both
      return this.#toLocal(typeof localReq === "function" ? localReq() : req, sendOpts);
    }
    this.claudeOk = true;
    if (probe) { this.probing = false; this.routing = "claude"; this.since = null; this.log.info?.("narrtags: Claude answers the tagger again; coins are read by Claude"); }
    return res;
  }
  /** Health (`/api/health` narrTags.local): class names only, never a provider's words; `url` host:port only. */
  snapshot() {
    const s = [...this.times].sort((a, b) => a - b);
    return { mode: this.mode, model: this.model, url: this.hostPort, ...(this.api ? { api: this.api, vision: this.vision() } : null), ...(this.mode === "fallback" ? { routing: this.routing } : null),
      requests: this.stats.requests, ok: this.stats.ok, failed: this.stats.failed, lastError: this.stats.lastError, lastMs: this.stats.lastMs,
      p50Ms: s.length ? s[Math.floor((s.length - 1) / 2)] : null, ...(this.api ? { p95Ms: s.length ? s[Math.ceil(0.95 * s.length) - 1] : null, failedBy: { ...this.stats.failedBy } } : null),
      ...(this.clientStats ? { textMisses: this.clientStats.qwenTextMisses ?? 0, picturesMisses: this.clientStats.qwenPicturesMisses ?? 0, thinkingLeaks: this.clientStats.thinkingLeaks ?? 0 } : null),
      ...(this.serial ? { queue: { waiting: this.wait.queued, lastWaitMs: this.wait.lastMs, maxWaitMs: this.wait.maxMs } } : null),
      sinceFallbackAt: this.since == null ? null : Math.floor(this.since / 1000) };
  }
}
