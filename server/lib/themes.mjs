// Themes (WAVE_THEMES=off|shadow|on, docs/THEME-CARDS-SPEC.md Stage 5): different tag words, one story. The wave pass
// (lib/wave-cards.mjs) compares topic tags as words; here the local model is asked which page tags name the same subject
// ("job" / "jobcoin" / "employment"), code joins the confirmed links into themes, and two themes that 2+ coins carry
// together are put to the model once more. Built so far: SHADOW only (build order steps 1 and 2). The links are asked,
// stored and reported, the themes worked out and reported in health; the page is never changed. "on" is accepted by
// lib/config.mjs and behaves exactly as shadow until the wave pass counts themes (step 3).
//
// 1. Pricing-token tag (code; shadow: here only, not in the wave pass). A page coin priced in a token other than a base
//    token carries one more key, "$" + the parent's mint, spelled "$SYMBOL", in the Pick list "Name ($SYMBOL)" when the
//    parent's name is known. Base tokens never make one: BASE_SEED (SOL, USDC, USDT, WBTC, BTC, ETH, PUMP) plus WAVE_BASES
//    (symbols, any case). Counted like a stored tag (standing by the 12% share as any tag).
// 2. Links (the Pick question, PICK_TEXT). Each page tag that is not standing (STANDING / WAVE_STANDING / WAVE_ALLOW, or
//    carried by more than STANDING_SHARE of the page) is asked once against the page's other tags as a numbered list
//    (tags only, never a coin's text; at most PICK_LIST_MAX, most coins first), the most fresh coins first. Each tag it
//    picks is asked the other way round with a short list: the first tag among CONFIRM_OTHERS random page tags. A link
//    holds only when both picked each other (either pick may be the full list's: when the second tag's own full ask
//    already picked the first, no short ask is needed). A pick whose two tags both have 0 fresh coins is not confirmed.
//    Each verdict (yes and no) is stored (table tag_links, both keys by topicKey, a < b) and holds LINK_TTL_S; a tag is
//    asked again when its last ask is older than that and it is still on the page. Stored rows younger than the TTL are
//    read at start, so a restart asks nothing again; only rows of the current PICK_VERSION (asks, links and bridges
//    alike), so a new Pick text asks every page tag again (older rows stay in the table for review until trimmed).
// 3. Themes (themesOf, pure). Root = the linked tag with the most page coins (then the shorter key, then the key). In that
//    order each tag not yet in a theme becomes a root and takes the linked tags that are in none yet, at most THEME_TAGS
//    with itself (the most coins first): a tag joins the biggest root it is linked to DIRECTLY (star rule: friends of
//    friends do not come along). A root that takes nobody stays a plain tag. Standing tags are never root or member.
//    A theme over STANDING_SHARE of the page is reported `standing: true`.
// 4. Bridges (bridgesOf, pure; then one Pair question, PAIR_TEXT). Two themes (2+ tags each) that BRIDGE_COINS+ page
//    coins from BRIDGE_DEPLOYERS+ deployers carry both, and those coins are BRIDGE_SHARE+ of EACH theme's page coins
//    (under that share: crossovers, no question, nothing stored, counted in health), are put to the model with up to PAIR_COINS coins a side (name,
//    symbol, pricing token, the coin's story line when it has one; the coins carrying both first). Stored and aged as a
//    link, keyed by the two roots; skipped when both themes have 0 fresh coins. Logged with the coins shown.
// 5. The asker (ThemeLinks): one request at a time, only through the tagger's local route (LocalRoute.askLocal: the
//    local model only, never Claude, no other host), only while the tagger leaves room (`idle`: wired in
//    lib/coinrows.mjs), at most LINK_ASKS_MIN requests in any rolling minute, on its own timer (60 s / LINK_ASKS_MIN).
//    Order: confirmations, then bridges, then tags never asked. The build path only hands it the page (note(): a
//    reference, no work); the snapshot and themes are worked out on the timer once per page. A failed request (the model
//    down, a timeout) leaves its item waiting and holds every ask LINK_RETRY_MS; nothing else changes. An unusable reply
//    is final for its item (a pick asks nothing, a confirmation or bridge is a "no"), so nothing is asked in a loop.
// 6. Log: each new link and bridge verdict is one JSON line in theme-links.log (data dir): { at, v, kind, a, b, verdict,
//    picked?, coins?, story?, why?, keys? }; past LOG_MAX_BYTES it is moved to theme-links.log.1 (one rotation).
//
// No filtering or blocking of crude or offensive text anywhere (the owner's rule, Dec 3): text is only cut to length.
import { appendFileSync, renameSync, statSync } from "node:fs";
import { STANDING, STANDING_SHARE } from "./wave-cards.mjs";

export const THEME_MODES = Object.freeze(["off", "shadow", "on"]);
/** A link or bridge verdict, and a tag's ask, hold this long (s). */
export const LINK_TTL_S = 86_400;
/** At most this many requests to the local model in any rolling minute. */
export const LINK_ASKS_MIN = 20;
/** At most this many tags a theme (the root and the members with most coins). */
export const THEME_TAGS = 12;
/** Rule 4: two themes are a bridge candidate with this many coins carrying both, from this many deployers. */
export const BRIDGE_COINS = 2, BRIDGE_DEPLOYERS = 2;
/**
 * Rule 4 (first tightening, Dec 5): the coins carrying both must also be at least this share of EACH theme's page coins
 * (exactly the share passes); below it they are crossover coins: no question, nothing stored, counted in health.
 */
export const BRIDGE_SHARE = 1 / 3;
/**
 * The Pick question's version (PICK_TEXT). Asks, links and bridges stored under another version are not read at start
 * (they stay in tag_links for review until trimmed), so every page tag is asked again under this one. Rows from before
 * versions are version 1.
 */
export const PICK_VERSION = 2;
/** The confirmation's short list: the first tag among this many random page tags. */
export const CONFIRM_OTHERS = 20;
/** The Pair question shows at most this many coins a side. */
export const PAIR_COINS = 4;
/** Health lists the top THEMES_TOP themes. A Pick reply naming more than PICK_MAX tags is unusable (it picked everything). */
export const THEMES_TOP = 10, PICK_MAX = 12;
/** The Pick list holds at most this many tags (the most coins first), so a request always fits the local context. */
export const PICK_LIST_MAX = 400;
/** After a failed request (the local model down, a timeout) no ask goes for this long (ms). */
export const LINK_RETRY_MS = 60_000;
/** tag_links rows are kept this long (s) for review, then trimmed; only those younger than the TTL count. */
export const LINK_KEEP_S = 7 * 86_400;
/** theme-links.log is rotated once past this size. */
export const LOG_MAX_BYTES = 4 * 1024 * 1024;
/** Output allowances (num_predict): the probe's, with a little room. */
export const PICK_TOKENS = 120, PAIR_TOKENS = 100;
/** Pricing tokens that never make a "$" tag (rule 1); WAVE_BASES adds symbols. */
export const BASE_SEED = Object.freeze(["SOL", "USDC", "USDT", "WBTC", "BTC", "ETH", "PUMP"]);

const cut = (s, n) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");
const klen = (k) => [...k].length;
const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (kind, a, b) => `${kind}\n${a}\n${b}`;
const ordered = (a, b) => (a < b ? [a, b] : [b, a]);

/** The base token symbols in force (upper case): BASE_SEED plus `extra` (WAVE_BASES). */
export function basesOf(extra = []) {
  const s = new Set(BASE_SEED);
  for (const w of extra ?? []) { const t = cut(String(w ?? ""), 24).toUpperCase(); if (t) s.add(t); }
  return s;
}

/**
 * Rule 1: the pricing-token tag of a row's `parent` (`{ mint, symbol }`): `{ key: "$" + mint, tag: "$SYMBOL", label }`
 * (`label`: "Name ($SYMBOL)" when `nameOf(mint).name` is known and is not the symbol), or null (no parent, no symbol,
 * a base token).
 */
export function pricingTag(parent, bases = basesOf(), nameOf = null) {
  const mint = typeof parent?.mint === "string" && parent.mint ? parent.mint : null;
  const sym = cut(parent?.symbol, 16);
  if (!mint || !sym || bases.has(sym.toUpperCase())) return null;
  let name = "";
  try { name = nameOf ? cut(nameOf(mint)?.name, 40) : ""; } catch { name = ""; }
  const tag = `$${sym}`;
  return { key: `$${mint}`, tag, label: name && name.toLowerCase() !== sym.toLowerCase() ? `${name} (${tag})` : tag };
}

/** A row's story line for the Pair question: its `storyLine.happened` when it says something, else "". */
function lineOf(r) {
  const h = r?.storyLine?.happened;
  if (typeof h !== "string" || !/[\p{L}\p{N}]/u.test(h) || /^(No story yet|Not read yet)/i.test(h)) return "";
  return cut(h, 110);
}

/**
 * The page as the themes read it, from the wave pass's pageTopics result `pt` (lib/wave-cards.mjs: its `coins`, each
 * with `row`, stored `keys` / `tags`, `deployer`, `fresh`): `{ pageCoins, tags: Map key → { key, tag, label, coins,
 * fresh, deps: Set, idx: [coin index] }, coins: [{ keys, deployer, fresh, name, symbol, parent, line, b5 }] }`. Every
 * stored key and the pricing-token key (rule 1); standing keys (`standing`, or more than STANDING_SHARE of the page) are
 * left out of `tags` and of each coin's `keys`. One pass over the page: linear.
 */
export function themeSnapshot(pt, { standing = STANDING, bases = basesOf(), nameOf = null } = {}) {
  const tags = new Map(), coins = [], parents = new Map();
  const pageCoins = Number(pt?.pageCoins) || 0;
  const list = Array.isArray(pt?.coins) ? pt.coins : [];
  list.forEach((x, i) => {
    const r = x?.row ?? {}, keys = [];
    const put = (k, tag, label) => {
      if (!k || keys.includes(k)) return;
      keys.push(k);
      let t = tags.get(k);
      if (!t) tags.set(k, t = { key: k, tag, label, coins: 0, fresh: 0, deps: new Set(), idx: [] });
      t.coins++; t.idx.push(i);
      if (x.fresh) t.fresh++;
      if (x.deployer) t.deps.add(x.deployer);
    };
    (x?.keys ?? []).forEach((k, j) => { if (typeof k === "string") { const tag = typeof x.tags?.[j] === "string" ? x.tags[j] : k; put(k, tag, tag); } });
    const pm = r.parent?.mint;
    if (typeof pm === "string") {
      if (!parents.has(pm)) parents.set(pm, pricingTag(r.parent, bases, nameOf));
      const p = parents.get(pm);
      if (p) put(p.key, p.tag, p.label);
    }
    coins.push({ keys, deployer: x?.deployer ?? null, fresh: !!x?.fresh, name: cut(r.name, 36), symbol: cut(r.symbol, 10), parent: cut(r.parent?.symbol, 16), line: lineOf(r), b5: Number(r.buyers5m) || 0 });
  });
  const out = new Set();
  for (const t of tags.values()) if (standing.has(t.key) || (pageCoins > 0 && t.coins > STANDING_SHARE * pageCoins)) out.add(t.key);
  for (const k of out) tags.delete(k);
  if (out.size) for (const c of coins) c.keys = c.keys.filter((k) => !out.has(k));
  return { pageCoins, tags, coins };
}

/**
 * Rule 3 (pure): the themes of `links` (`[[a, b]]` or `[{ a, b }]`, confirmed) over `counts` (Map key → page coins, a
 * number or `{ coins }`). `{ themes: [{ root, tags (root first, then most coins), coins, standing? }], themeOf: Map key
 * → root }`, the most coins first. `coins`: the distinct page coins carrying a member (`idxOf(key)` → coin indexes)
 * when given, else the members' counts summed. A tag with 0 page coins, a standing tag (`standing`) and, with
 * `pageCoins`, one over STANDING_SHARE of the page is in no theme. `cap`: THEME_TAGS.
 */
export function themesOf(links, counts, { standing = STANDING, pageCoins = 0, cap = THEME_TAGS, idxOf = null } = {}) {
  const n = (k) => { const v = counts?.get?.(k); return typeof v === "number" ? v : Number(v?.coins) || 0; };
  const ok = (k) => typeof k === "string" && k && n(k) > 0 && !standing.has(k) && !(pageCoins > 0 && n(k) > STANDING_SHARE * pageCoins);
  const adj = new Map();
  const edge = (a, b) => { let s = adj.get(a); if (!s) adj.set(a, s = new Set()); s.add(b); };
  for (const l of links ?? []) {
    const [a, b] = Array.isArray(l) ? l : [l?.a, l?.b];
    if (a === b || !ok(a) || !ok(b)) continue;
    edge(a, b); edge(b, a);
  }
  const rank = (a, b) => n(b) - n(a) || klen(a) - klen(b) || byKey(a, b);
  const themeOf = new Map(), themes = [];
  for (const r of [...adj.keys()].sort(rank)) {
    if (themeOf.has(r)) continue;
    const mem = [...adj.get(r)].filter((k) => !themeOf.has(k)).sort(rank).slice(0, Math.max(0, cap - 1));
    if (!mem.length) continue;
    themeOf.set(r, r);
    for (const k of mem) themeOf.set(k, r);
    const tags = [r, ...mem];
    let coins;
    if (typeof idxOf === "function") { const s = new Set(); for (const k of tags) for (const i of idxOf(k) ?? []) s.add(i); coins = s.size; }
    else coins = tags.reduce((s, k) => s + n(k), 0);
    themes.push({ root: r, tags, coins, ...(pageCoins > 0 && coins > STANDING_SHARE * pageCoins ? { standing: true } : null) });
  }
  themes.sort((a, b) => b.coins - a.coins || rank(a.root, b.root));
  return { themes, themeOf };
}

/**
 * Rule 4 (pure): the bridge candidates among `themes` (themesOf's; only themes of 2+ tags) over the snapshot's `coins`
 * (`[{ keys, deployer }]`): `[{ a, b (roots, a < b), idx: [coin index carrying both], deployers }]` with `minCoins`+
 * coins from `minDeployers`+ deployers that are also `share`+ of EACH theme's page coins (the coins carrying any of its
 * tags), the most coins first. Pairs passing the first two but under the share are crossovers: pushed to `crossovers`
 * (an array, when given) in the same shape, never returned. One pass over the coins.
 */
export function bridgesOf(themes, coins, { minCoins = BRIDGE_COINS, minDeployers = BRIDGE_DEPLOYERS, share = BRIDGE_SHARE, crossovers = null } = {}) {
  const of = new Map(), size = new Map();
  for (const t of themes ?? []) if (t.tags?.length >= 2) for (const k of t.tags) of.set(k, t.root);
  const pairs = new Map();
  (coins ?? []).forEach((c, i) => {
    const rs = [...new Set((c.keys ?? []).map((k) => of.get(k)).filter(Boolean))].sort(byKey);
    for (const r of rs) size.set(r, (size.get(r) ?? 0) + 1);
    for (let x = 0; x < rs.length; x++) for (let y = x + 1; y < rs.length; y++) {
      const id = `${rs[x]}\n${rs[y]}`;
      let e = pairs.get(id);
      if (!e) pairs.set(id, e = { a: rs[x], b: rs[y], idx: [], deps: new Set() });
      e.idx.push(i);
      if (c.deployer) e.deps.add(c.deployer);
    }
  });
  // the share with a hair of room, so exactly 1/3 (2 of 6) passes whatever the float rounding
  const shareOk = (e, r) => e.idx.length >= share * (size.get(r) ?? 0) - 1e-9;
  const out = [];
  for (const e of [...pairs.values()].sort((p, q) => q.idx.length - p.idx.length || byKey(p.a, q.a) || byKey(p.b, q.b))) {
    if (e.idx.length < minCoins || e.deps.size < minDeployers) continue;
    const c = { a: e.a, b: e.b, idx: e.idx, deployers: e.deps.size };
    if (shareOk(e, e.a) && shareOk(e, e.b)) out.push(c);
    else if (Array.isArray(crossovers)) crossovers.push(c);
  }
  return out;
}

// ---------------------------------------------------------------- the two questions
/**
 * The Pick question, version 2 (PICK_VERSION; docs/THEME-CARDS-SPEC.md Stage 5 first tightening A, probed in scratchpad
 * kind/pick3.mjs): one tag, a numbered list of page tags. The confirmation the other way uses the same text.
 */
export const PICK_TEXT = `You get ONE topic tag from a meme coin and a numbered LIST of other tags from coins trending now.
Pick the tags in the LIST that name the SAME subject as the tag, or a direct part of it: another spelling or language, a synonym, the same person, brand, company, event or occasion, or a thing that belongs to it (a brand's mascot or product, a person's company, an occasion's own symbol or figure).
An entry written as "Name ($TICKER)" is a coin or a stock token: it matches tags that name that same coin, company or brand, not tags about the wider field it is in.
If the TAG is itself a general kind of thing ("mascot", "billionaire", "energy", "animal", "religion", "science"), return []: examples of a kind are not the same subject.
Do not pick: a general kind for one example of it; a neighbouring field or idea ("cryptography" and "math", "death" and "doom"); a mood, activity or quality many subjects share ("gift-giving", "motivation"); a different occasion, person or brand, however alike.
Most tags have no match: then return [].
Return JSON only: {"same":[numbers]}`;
export const PICK_SCHEMA = Object.freeze({
  type: "object",
  properties: { same: { type: "array", items: { type: "integer" } } },
  required: ["same"],
  additionalProperties: false,
});
/** The Pick request: `tag` (its spelling or label) and `list` (spellings, item 1 is list[0]); `model` a name only (the local route sends its own). */
export function buildPickRequest({ tag, list, model = "local" }) {
  return {
    model,
    max_tokens: PICK_TOKENS,
    system: [{ type: "text", text: PICK_TEXT }],
    messages: [{ role: "user", content: `TAG: ${tag}\n\nLIST:\n${list.map((x, i) => `${i + 1}. ${x}`).join("\n")}` }],
    output_config: { format: { type: "json_schema", schema: PICK_SCHEMA } },
  };
}
/**
 * The Pick reply for a list of `n`: the picked indexes (0-based, once each, in the reply's order), or null when it is
 * not that JSON: not an object with a `same` list, an entry that is not an integer 1..n, or more than PICK_MAX picks.
 */
export function readPickReply(text, n) {
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o) || !Array.isArray(o.same) || o.same.length > PICK_MAX) return null;
  const out = [];
  for (const v of o.same) {
    if (!Number.isInteger(v) || v < 1 || v > n) return null;
    if (!out.includes(v - 1)) out.push(v - 1);
  }
  return out;
}

/** The Pair question (the Dec 5 probe's wording, scratchpad kind/link-probe.mjs): two tags, a few coins each. */
export const PAIR_TEXT = `You get two topic tags taken from meme coins that are trending in the same hours, with a few coins for each tag.
Decide whether the two tags belong to ONE shared story: the same joke, event, occasion, person or product that traders are riding together right now. Example of same: "hanukkah" and "rabbi" during Hanukkah; "trump" and "tariff" while a tariff announcement is the news.
NOT the same: tags that only share a broad category (two animals, two politicians, two tech words), tags that share only the launch platform or the coin a token is priced in, and tags where you would have to guess the connection.
Use only the coin lines given. When unsure, answer false.
Return JSON only: {"same":true|false,"story":"2 to 4 plain words naming the shared story, or null","why":"at most 12 words"}`;
export const PAIR_SCHEMA = Object.freeze({
  type: "object",
  properties: { same: { type: "boolean" }, story: { type: "string" }, why: { type: "string" } },
  required: ["same"],
  additionalProperties: false,
});
/** One coin's line in the Pair question: name, symbol, pricing token, its story line when it has one. */
export const pairCoinLine = (c) => `- ${cut(c.name, 36)} ($${cut(c.symbol, 10)})${c.parent ? ` priced in $${cut(c.parent, 16)}` : ""}${c.line ? `: ${cut(c.line, 110)}` : ""}`;
/**
 * The Pair request: sides `a` / `b` `{ tag, coins (the theme's page coins), shown: [coin] (at most PAIR_COINS) }` and
 * `together` `{ coins, deployers }` (the coins carrying both).
 */
export function buildPairRequest({ a, b, together, model = "local" }) {
  const side = (s) => `TAG "${s.tag}" (${s.coins} coins):\n${s.shown.slice(0, PAIR_COINS).map(pairCoinLine).join("\n")}`;
  return {
    model,
    max_tokens: PAIR_TOKENS,
    system: [{ type: "text", text: PAIR_TEXT }],
    messages: [{ role: "user", content: `${side(a)}\n\n${side(b)}\n\nSeen together: ${together.coins} coins carry both tags, from ${together.deployers} deployers` }],
    output_config: { format: { type: "json_schema", schema: PAIR_SCHEMA } },
  };
}
/** The Pair reply: `{ same, story (or null), why }` (cut to length), or null when it is not JSON with a boolean `same`. */
export function readPairReply(text) {
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o) || typeof o.same !== "boolean") return null;
  const story = cut(o.story, 40);
  return { same: o.same, story: story && story.toLowerCase() !== "null" ? story : null, why: cut(o.why, 120) };
}

// ---------------------------------------------------------------- the asker
const replyText = (res) => (res?.stop_reason === "end_turn" || res?.stop_reason == null) && Array.isArray(res?.content) ? res.content.find((b) => b?.type === "text")?.text ?? null : null;
const errClass = (e) => (e?.notLocal ? "not_local" : e?.tooLarge ? "too_large" : e?.name === "TimeoutError" ? "timeout" : e?.name === "AbortError" ? "aborted" : Number.isInteger(e?.status) ? `http_${e.status}` : "network");

/**
 * The asker (rule 5) and the shadow report. `ask(req, { signal })`: the local route's askLocal (Anthropic SDK reply
 * shape); `idle()`: whether the tagger leaves room now; `store`: lib/db.mjs Db (tagLinkPut, tagLinksSince,
 * tagLinksTrim) or null; `logFile`: theme-links.log or null; `bases`: WAVE_BASES; `nameOf(mint)` → `{ name }`;
 * `now` (ms) and `rng` for tests. note() hands it each counted page; tick() (its timer, start()) sends at most one
 * request; health() is GET /api/health coinRows.waveCards.themes.
 */
export class ThemeLinks {
  constructor({ mode = "shadow", ask, idle = () => true, store = null, logFile = null, bases = [], nameOf = null, now = Date.now, rng = Math.random, log = console, ttlS = LINK_TTL_S, perMin = LINK_ASKS_MIN, logMax = LOG_MAX_BYTES, model = "local" } = {}) {
    this.mode = THEME_MODES.includes(mode) && mode !== "off" ? mode : "shadow";
    this.ask = ask; this.idle = idle; this.store = store; this.logFile = logFile; this.nameOf = nameOf; this.now = now; this.rng = rng; this.log = log;
    this.ttlS = ttlS; this.perMin = Math.max(1, perMin); this.logMax = logMax; this.model = model;
    this.bases = basesOf(bases);
    // asks: tag key → { at (unix s), picks: [keys] } (its last full ask); verdicts: kind\na\nb → { kind, a, b, verdict, at }
    this.asks = new Map(); this.verdicts = new Map(); this.ver = 0;
    // the latest page (note) and what was worked out from it (#view), once per page and verdict change
    this.page = null; this.snap = null; this.view = null;
    this.flight = null; this.sent = []; this.holdUntil = 0; this.timer = null; this.stopped = false; this.ac = new AbortController();
    this.logSize = null; this.trimmedAt = 0;
    this.stats = { requests: 0, failed: 0, malformed: 0, lastError: null, lastAskMs: null };
    this.#load();
  }
  #nowS() { return Math.floor(this.now() / 1000); }
  #live(at) { return this.#nowS() - at < this.ttlS; }
  /**
   * The stored asks and verdicts younger than the TTL and of the current PICK_VERSION (a restart asks nothing again; a
   * new version asks everything again); rows past LINK_KEEP_S trimmed, whatever their version.
   */
  #load() {
    if (!this.store) return;
    const t = this.#nowS();
    try { this.store.tagLinksTrim?.(t - LINK_KEEP_S); this.trimmedAt = t; } catch (e) { this.log.warn?.(`themes: tag links not trimmed (${e?.code ?? e?.message ?? "error"})`); }
    let rows = [];
    try { rows = this.store.tagLinksSince?.(t - this.ttlS + 1) ?? []; } catch (e) { this.log.warn?.(`themes: tag links not read (${e?.code ?? e?.message ?? "error"})`); }
    for (const r of rows) {
      if ((r.v ?? 1) !== PICK_VERSION) continue;
      if (r.kind === "ask") {
        let picks = [];
        try { const p = JSON.parse(r.verdict); if (Array.isArray(p)) picks = p.filter((k) => typeof k === "string"); } catch { picks = []; }
        this.asks.set(r.a, { at: r.at, picks });
      } else if (r.kind === "link" || r.kind === "bridge") this.verdicts.set(pairKey(r.kind, r.a, r.b), { kind: r.kind, a: r.a, b: r.b, verdict: r.verdict, at: r.at });
    }
    this.ver++;
  }
  start() {
    if (this.timer || this.stopped) return this;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, Math.ceil(60_000 / this.perMin));
    this.timer.unref?.();
    return this;
  }
  stop() { this.stopped = true; clearInterval(this.timer); this.timer = null; this.ac.abort(); }
  /**
   * The page just counted by the wave pass (lib/wave-cards.mjs pageTopics' result) and the standing tags in force. A
   * reference only, O(1): the snapshot is worked out on the timer.
   */
  note(pt, { standing = STANDING } = {}) { this.page = { pt, standing }; this.snap = null; }
  /** Drops asks and verdicts past the TTL from memory (the table keeps them for review). */
  #expire() {
    let n = 0;
    for (const [k, e] of this.asks) if (!this.#live(e.at)) { this.asks.delete(k); n++; }
    for (const [k, v] of this.verdicts) if (!this.#live(v.at)) { this.verdicts.delete(k); n++; }
    if (n) this.ver++;
  }
  /** The snapshot, the themes and the bridge candidates of the latest page, worked out once per page and verdict change. */
  #view() {
    if (!this.page) return null;
    if (!this.snap) {
      this.#expire();
      this.snap = themeSnapshot(this.page.pt, { standing: this.page.standing, bases: this.bases, nameOf: this.nameOf });
      // the Pick list's order: the most coins first (capped at PICK_LIST_MAX), then by spelling as the probe listed them
      const keep = [...this.snap.tags.values()].sort((a, b) => b.coins - a.coins || byKey(a.key, b.key)).slice(0, PICK_LIST_MAX);
      this.snap.listed = keep.sort((a, b) => byKey(a.label, b.label) || byKey(a.key, b.key)).map((t) => t.key);
      // the full asks' order: the most fresh coins first, then the most coins, then the key
      this.snap.order = [...this.snap.tags.values()].sort((a, b) => b.fresh - a.fresh || b.coins - a.coins || byKey(a.key, b.key)).map((t) => t.key);
      this.view = null;
    }
    if (this.view?.ver === this.ver) return this.view;
    const S = this.snap, links = [];
    for (const v of this.verdicts.values()) if (v.kind === "link" && v.verdict === "yes" && this.#live(v.at) && S.tags.has(v.a) && S.tags.has(v.b)) links.push([v.a, v.b]);
    const counts = new Map([...S.tags].map(([k, t]) => [k, t.coins]));
    const { themes, themeOf } = themesOf(links, counts, { standing: this.page.standing, pageCoins: S.pageCoins, idxOf: (k) => S.tags.get(k)?.idx ?? [] });
    const fresh = new Map();
    for (const t of themes) { let f = 0; const seen = new Set(); for (const k of t.tags) for (const i of S.tags.get(k)?.idx ?? []) if (!seen.has(i)) { seen.add(i); if (S.coins[i].fresh) f++; } fresh.set(t.root, f); }
    const crossovers = [];
    this.view = { ver: this.ver, themes, themeOf, fresh, bridges: bridgesOf(themes, S.coins, { crossovers }), crossovers };
    return this.view;
  }
  #label(k, S = this.snap) { return S?.tags.get(k)?.label ?? k; }
  #verdict(kind, a, b) { const v = this.verdicts.get(pairKey(kind, a, b)); return v && this.#live(v.at) ? v : null; }
  /** Links both sides already picked in a full ask: settled with no request (rule 2). */
  #settleMutual() {
    const S = this.snap;
    for (const [a, e] of this.asks) {
      if (!this.#live(e.at) || !S.tags.has(a)) continue;
      for (const b of e.picks) {
        if (a === b || !S.tags.has(b)) continue;
        const [x, y] = ordered(a, b);
        if (this.#verdict("link", x, y)) continue;
        const eb = this.asks.get(b);
        if (eb && this.#live(eb.at) && eb.picks.includes(a)) this.#put({ kind: "link", a: x, b: y, verdict: "yes" }, { picked: [this.#label(a)], mutual: true });
      }
    }
  }
  /** What waits, in order: confirmations, bridges, tags never asked (or asked more than the TTL ago). `all`: every one, else the first. */
  #pending(v, all = false) {
    const S = this.snap, out = [], fl = this.flight, seen = new Set();
    const busy = (it) => fl && fl.kind === it.kind && fl.a === it.a && fl.b === it.b;
    for (const [a, e] of this.asks) {
      if (!this.#live(e.at) || !S.tags.has(a)) continue;
      for (const b of e.picks) {
        if (a === b || !S.tags.has(b) || (S.tags.get(a).fresh === 0 && S.tags.get(b).fresh === 0)) continue;
        const [x, y] = ordered(a, b);
        if (this.#verdict("link", x, y) || seen.has(`${x}\n${y}`)) continue;
        const it = { kind: "confirm", a, b };
        if (busy(it)) continue;
        seen.add(`${x}\n${y}`);
        out.push(it);
        if (!all) return out;
      }
    }
    for (const c of v.bridges) {
      if ((v.fresh.get(c.a) ?? 0) === 0 && (v.fresh.get(c.b) ?? 0) === 0) continue;
      if (this.#verdict("bridge", c.a, c.b)) continue;
      const it = { kind: "bridge", a: c.a, b: c.b, idx: c.idx, deployers: c.deployers };
      if (busy(it)) continue;
      out.push(it);
      if (!all) return out;
    }
    for (const a of S.order) {
      const e = this.asks.get(a);
      if (e && this.#live(e.at)) continue;
      const it = { kind: "pick", a, b: undefined };
      if (busy(it)) continue;
      out.push(it);
      if (!all) return out;
    }
    return out;
  }
  /** Stores a verdict or an ask (memory, tag_links) and logs a verdict. */
  #put(v, extra = null, S = this.snap) {
    const at = this.#nowS(), row = { ...v, at };
    if (v.kind === "ask") this.asks.set(v.a, { at, picks: extra.picks });
    else this.verdicts.set(pairKey(v.kind, v.a, v.b), row);
    this.ver++;
    try { this.store?.tagLinkPut?.({ a: v.a, b: v.kind === "ask" ? "" : v.b, kind: v.kind, verdict: v.kind === "ask" ? JSON.stringify(extra.picks) : v.verdict, at, v: PICK_VERSION }); }
    catch (e) { this.stats.lastError = "store"; this.log.warn?.(`themes: tag link not stored (${e?.code ?? e?.message ?? "error"})`); }
    if (v.kind !== "ask") {
      const line = { at, v: PICK_VERSION, kind: v.kind, a: this.#label(v.a, S), b: this.#label(v.b, S), verdict: v.verdict, ...extra };
      if (v.a.startsWith("$") || v.b.startsWith("$")) line.keys = [v.a, v.b];
      this.#log(line);
    }
  }
  #log(o) {
    if (!this.logFile) return;
    try {
      const s = JSON.stringify(o) + "\n";
      if (this.logSize == null) { try { this.logSize = statSync(this.logFile).size; } catch { this.logSize = 0; } }
      if (this.logSize + s.length > this.logMax) { try { renameSync(this.logFile, `${this.logFile}.1`); } catch { /* a first file */ } this.logSize = 0; }
      appendFileSync(this.logFile, s);
      this.logSize += Buffer.byteLength(s);
    } catch (e) { this.log.warn?.(`themes: log not written (${e?.code ?? e?.message ?? "error"})`); }
  }
  /** A random sample of `n` keys of `keys` without those in `not` (partial Fisher-Yates over a copy). */
  #sample(keys, n, not) {
    const a = keys.filter((k) => !not.has(k));
    for (let i = 0; i < Math.min(n, a.length); i++) { const j = i + Math.floor(this.rng() * (a.length - i)); [a[i], a[j]] = [a[j], a[i]]; }
    return a.slice(0, n);
  }
  #shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  /** The coins a Pair side shows: those carrying both first, then the theme's most bought (at most PAIR_COINS). */
  #shown(root, both) {
    const S = this.snap, th = this.view.themes.find((t) => t.root === root), idx = new Set();
    for (const k of th?.tags ?? [root]) for (const i of S.tags.get(k)?.idx ?? []) idx.add(i);
    const rest = [...idx].filter((i) => !both.includes(i)).sort((x, y) => S.coins[y].b5 - S.coins[x].b5 || x - y);
    const pick = [...[...both].sort((x, y) => S.coins[y].b5 - S.coins[x].b5 || x - y), ...rest].slice(0, PAIR_COINS);
    return { coins: idx.size, shown: pick.map((i) => S.coins[i]) };
  }
  /**
   * One step of the timer: at most one request, only when none is out, the tagger is idle, the minute's allowance is not
   * spent and no failure hold runs. Resolves whether a request went out. Never throws.
   */
  async tick() {
    if (this.stopped || this.flight) return false;
    const t = this.now();
    if (t < this.holdUntil) return false;
    let idle = false;
    try { idle = !!this.idle(); } catch { idle = false; }
    if (!idle) return false;
    while (this.sent.length && t - this.sent[0] >= 60_000) this.sent.shift();
    if (this.sent.length >= this.perMin) return false;
    const v = this.#view();
    if (!v) return false;
    if (this.store && this.#nowS() - this.trimmedAt >= 3600) { this.trimmedAt = this.#nowS(); try { this.store.tagLinksTrim?.(this.trimmedAt - LINK_KEEP_S); } catch { /* next hour */ } }
    this.#settleMutual();
    const [it] = this.#pending(this.#view());
    if (!it) return false;
    const S = this.snap;
    let req, list = null, shownA = null, shownB = null;
    if (it.kind === "pick") {
      list = S.listed.filter((k) => k !== it.a);
      req = buildPickRequest({ tag: this.#label(it.a), list: list.map((k) => this.#label(k)), model: this.model });
    } else if (it.kind === "confirm") {
      // the other way round: the second tag asked, the first among CONFIRM_OTHERS random page tags
      list = this.#shuffle([it.a, ...this.#sample(S.listed, CONFIRM_OTHERS, new Set([it.a, it.b]))]);
      req = buildPickRequest({ tag: this.#label(it.b), list: list.map((k) => this.#label(k)), model: this.model });
    } else {
      shownA = this.#shown(it.a, it.idx); shownB = this.#shown(it.b, it.idx);
      req = buildPairRequest({ a: { tag: this.#label(it.a), ...shownA }, b: { tag: this.#label(it.b), ...shownB }, together: { coins: it.idx.length, deployers: it.deployers }, model: this.model });
    }
    this.flight = it; this.sent.push(t); this.stats.requests++;
    let res;
    try { res = await this.ask(req, { signal: this.ac.signal }); }
    catch (e) {
      this.stats.failed++; this.stats.lastError = errClass(e);
      // not sent at all (the local model is not answering now): not counted against the minute
      if (e?.notLocal) { this.sent.pop(); this.stats.requests--; }
      // too large is the request's own fault: final for its item, as an unusable reply
      if (e?.tooLarge) this.#settle(S, it, null, list, shownA, shownB);
      else if (!e?.notLocal) this.holdUntil = this.now() + LINK_RETRY_MS;
      return true;
    } finally { this.flight = null; }
    if (this.stopped) return true;
    this.stats.lastAskMs = this.now() - t;
    // the snapshot the request was built from (a page noted meanwhile has its own coin indexes)
    const text = replyText(res);
    if (text == null) this.stats.lastError = res?.stop_reason === "max_tokens" ? "cut_off" : "malformed";
    this.#settle(S, it, text, list, shownA, shownB);
    return true;
  }
  /** An answered item (`text` null: unusable): its ask, link or bridge verdict stored and logged. */
  #settle(S, it, text, list, shownA, shownB) {
    if (it.kind === "bridge") {
      const r = typeof text === "string" ? readPairReply(text) : null;
      if (!r) { this.stats.malformed++; if (text != null) this.stats.lastError = "malformed"; }
      const coins = it.idx.slice(0, PAIR_COINS * 2).map((i) => { const c = S.coins[i]; return `${c.name} ($${c.symbol})${c.parent ? ` priced in $${c.parent}` : ""}`; });
      this.#put({ kind: "bridge", a: it.a, b: it.b, verdict: r?.same ? "yes" : "no" }, { coins, carry: it.idx.length, deployers: it.deployers,
        shown: { a: shownA?.shown.map((c) => `${c.name} ($${c.symbol})`) ?? [], b: shownB?.shown.map((c) => `${c.name} ($${c.symbol})`) ?? [] },
        ...(r ? { story: r.story, why: r.why } : { malformed: true }) }, S);
      return;
    }
    const got = typeof text === "string" ? readPickReply(text, list.length) : null;
    if (!got) { this.stats.malformed++; if (text != null) this.stats.lastError = "malformed"; }
    const picks = (got ?? []).map((i) => list[i]);
    if (it.kind === "pick") { this.#put({ kind: "ask", a: it.a }, { picks }, S); return; }
    const [x, y] = ordered(it.a, it.b);
    this.#put({ kind: "link", a: x, b: y, verdict: picks.includes(it.a) ? "yes" : "no" }, { asked: this.#label(it.b, S), picked: picks.map((k) => this.#label(k, S)), ...(got ? null : { malformed: true }) }, S);
  }
  /**
   * Health (coinRows.waveCards.themes): `{ mode, tags (page tags counted, standing left out), asked (of those, asked
   * within the TTL), links / bridges (confirmed "yes" within the TTL), themes (top THEMES_TOP: root and tags as spelled,
   * distinct coins), pendingAsks, lastAskMs, requests, failed, malformed, lastError, version (PICK_VERSION), crossovers
   * (theme pairs on the latest page whose shared coins pass BRIDGE_COINS / BRIDGE_DEPLOYERS but not BRIDGE_SHARE) }`.
   */
  health() {
    const v = this.#view(), S = this.snap;
    let links = 0, bridges = 0;
    for (const x of this.verdicts.values()) if (x.verdict === "yes" && this.#live(x.at)) { if (x.kind === "link") links++; else if (x.kind === "bridge") bridges++; }
    let asked = 0;
    if (S) for (const k of S.tags.keys()) { const e = this.asks.get(k); if (e && this.#live(e.at)) asked++; }
    return {
      mode: this.mode, tags: S?.tags.size ?? 0, asked, links, bridges,
      themes: (v?.themes ?? []).slice(0, THEMES_TOP).map((t) => ({ root: this.#label(t.root), tags: t.tags.map((k) => this.#label(k)), coins: t.coins, ...(t.standing ? { standing: true } : null) })),
      pendingAsks: v ? this.#pending(v, true).length : 0,
      lastAskMs: this.stats.lastAskMs, requests: this.stats.requests, failed: this.stats.failed, malformed: this.stats.malformed, lastError: this.stats.lastError,
      version: PICK_VERSION, crossovers: v?.crossovers.length ?? 0,
    };
  }
}
