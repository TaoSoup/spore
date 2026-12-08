#!/usr/bin/env node
// Local text probe: a measurement tool the owner runs by hand. Question: can the model running on this PC (Ollama,
// gemma4:12b by default) write the two pieces of reader-facing text that today only Claude writes: the post lines
// (lib/post-lines.mjs PostLines: per post a subject, a "what happened" line and a kind) and the story headers
// (lib/story-headers.mjs StoryHeaders: per story card a name and a one-line claim)?
//
//   node scripts/local-text-probe.mjs --db <spore.sqlite> --out <dir> [--model gemma4:12b] [--host http://127.0.0.1:11435]
//        [--num-ctx 16384] [--lines 60] [--headers 40] [--seed 1] [--variant local|standard] [--line-batch 6]
//        [--checks on|off] [--thin on|off] [--keep on|off] [--api ollama|openai] [--voice on|off]
//        (--voice: with --api openai, the post-lines voice grammar of lib/local-openai.mjs voiceSchema; on by default)
//
// The settings measure exactly what production would do with them: --variant the instructions (local: the local
// texts with few-shot examples, lib/post-lines.mjs and lib/story-headers.mjs LOCAL_SYSTEM_TEXT; standard: Claude's
// own, byte for byte), --line-batch the cards per post-lines request (6 is the server's BATCH), --checks
// STORY_HEADERS_CHECKS, --thin STORY_HEADERS_THIN (a thin story's header is the server's own: it still makes a judge
// pair, the server header as the local side, since that is what a reader would see), --keep POST_LINES_KEEP. The
// settings used are written into text-probe.json (settings) and text-probe.md.
//
// What it does:
// - Opens the server's sqlite file READ-ONLY (read-only connection, query_only; nothing here holds a write statement).
// - Samples --lines posts whose stored line the model wrote (post_lines state 'ok', a kind other than thin, the post's
//   text stored in x_posts) and --headers stories whose stored header the model wrote (stories.header_by 'model', a
//   claim, a stored basis): most recent first, but spread (the --lines x POOL most recent are cut in --lines equal
//   slices and one is picked from each by a seeded draw), so one busy hour does not make the whole sample.
//   A post or story header that a few-shot example of the local instructions carries is left out before the draw
//   (exampleLeaks; report.leaks and text-probe.md count them): the local model must never be shown its judged answer.
// - Lines: each post goes through the server's own PostLines exactly as scripts/post-lines-replay.mjs runs it (the
//   same offer built from the same stored data, the same request and instructions, batches of 6, the same checks, the
//   re-ask alone with the reason, the lines the server writes itself), only with the local model as the client.
// - Headers: each story's input is rebuilt from the database the way lib/coinrows.mjs builds it today (rebuildHeader:
//   the stored basis names the top coins, the specific named things and the update the header was written for) and
//   goes through the server's own StoryHeaders (the same request, readReply, checkHeader) with a store in memory.
// - The model is asked through lib/local-model.mjs ollamaClientFactory (the tagger's own Ollama client): the Anthropic
//   request is turned into an Ollama chat with the same system text, data and JSON schema; only what only Claude reads
//   (cache marks, thinking, effort) is left out. Nothing is paid, nothing leaves this machine (--host must be loopback).
// - No X request at all: a post's link counts as resolved only when the server stored the read (post_links), and the
//   quoted post's text only when x_posts holds it. Each line row says what link state the server had.
//
// Writes <out>/text-probe.json (every item: its source as the request trimmed it, the stored Claude output, the local
// output, the local state and reject reasons, latency), <out>/text-probe.md (the summary), <out>/judge-input.json
// (blinded pairs: { pairId, type, source, a, b }, a and b the stored and the local text in a seeded order, "(no output)"
// where the local model gave nothing usable) and <out>/judge-key.json (pairId -> which side is local). Every sampled
// item is a pair: one never sent to the model (a post the server writes its own line for today, a run stopped early, a
// header whose input could not be rebuilt) shows "(no output)" and its key carries the reason, to be dropped there.
// - Each post is asked as of the time its stored line was written, so its card carries the ages Claude saw.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { PostLines, planOf, postBlock, BATCH, LOCAL_LINE_EXAMPLES, shownKind } from "../lib/post-lines.mjs";
import { StoryHeaders, headerInput, headerHash, readReply as readHeaderReply, LOCAL_HEADER_EXAMPLES } from "../lib/story-headers.mjs";
import { coinStoryLine, storedLine, COIN_LINE_SHOWN } from "../lib/coin-lines.mjs";
import { GAVE_UP, estimateInputTokens } from "../lib/narrtags.mjs";
import { postOf, postTime, flagText } from "../lib/narrative.mjs";
import { XPosts } from "../lib/xposts.mjs";
import { LATEST_SLACK_S } from "../lib/story-updates.mjs";
// the Ollama client is the tagger's own (NARRATIVE_LOCAL); the replay's readers and loop are shared, not copied
import { ollamaClientFactory, loopbackOrigin } from "../lib/local-model.mjs";
import { openaiClientFactory, DEFAULT_OPENAI_URL } from "../lib/local-openai.mjs";
import { RunStore, postSources, offerOf, driveLines } from "./post-lines-replay.mjs";

export const DEFAULTS = Object.freeze({ model: "gemma4:12b", host: "http://127.0.0.1:11435", numCtx: 16_384, lines: 60, headers: 40, seed: 1, variant: "local", lineBatch: BATCH, checks: "on", thin: "on", keep: "on", api: "ollama", voice: "on" });
const FLAGS = { "--db": "db", "--out": "out", "--model": "model", "--host": "host", "--num-ctx": "numCtx", "--lines": "lines", "--headers": "headers", "--seed": "seed", "--variant": "variant", "--line-batch": "lineBatch", "--checks": "checks", "--thin": "thin", "--keep": "keep", "--items": "items", "--api": "api", "--voice": "voice" };
const NUMERIC = new Set(["numCtx", "lines", "headers", "seed", "lineBatch"]);
/** The options that take one of a few words. */
const CHOICES = { variant: ["local", "standard"], checks: ["on", "off"], thin: ["on", "off"], keep: ["on", "off"], api: ["ollama", "openai"], voice: ["on", "off"] };
/** The production settings a run measures (report.settings): the instructions' variant, the post-lines batch and the three switches. */
export const settingsOf = (o) => ({ variant: o.variant, lineBatch: o.lineBatch, checks: o.checks === "on", thin: o.thin === "on", keep: o.keep === "on" });
/** The sample is drawn from the POOL x n most recent candidates (one per slice of them). */
export const POOL = 5;
/** A request to the local model may take this long (one GPU, a batch of 6 posts). */
export const TIMEOUT_MS = 10 * 60_000;
/** A header whose request failed is tried again this many times (after the client's own pause) before it counts as failed. */
const HEADER_TRIES = 3;
export const NO_OUTPUT = "(no output)";
const ID_RE = /^[1-9]\d{0,18}$/;

/** Lowercase words (letters and digits) of a text: what the leak guard compares. */
const leakWords = (t) => String(t ?? "").toLowerCase().replace(/https?:\/\/\S+/g, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
/** A post text shares this many words in a row with a few-shot example's post: it is that post (the examples are cut). */
export const LEAK_RUN = 8;
const runsOf = (ws, n) => { const out = new Set(); for (let i = 0; i + n <= ws.length; i++) out.add(ws.slice(i, i + n).join(" ")); return out; };
/**
 * The leak guard: a sampled item the local instructions already carry as a few-shot example would show the local
 * model the very answer it is judged against (the Dec 2 review: all five first header examples were judged items).
 * `{ line(text), header(title, claim) }`: whether a sampled post's text holds an example post (LEAK_RUN words in a
 * row, or the whole example when shorter), and whether a sampled header's title or claim is an example's name or claim
 * (any case, words only). Such items are left out of the sample before it is drawn (report.leaks counts them).
 */
export function exampleLeaks({ lines = LOCAL_LINE_EXAMPLES, headers = LOCAL_HEADER_EXAMPLES } = {}) {
  const posts = lines.map((e) => leakWords(e.post?.text)).filter((w) => w.length);
  const runs = new Set(posts.flatMap((w) => [...runsOf(w, Math.min(LEAK_RUN, w.length))]));
  const sizes = [...new Set(posts.map((w) => Math.min(LEAK_RUN, w.length)))];
  const heads = new Set(headers.flatMap((e) => [e.name, e.claim]).map((t) => leakWords(t).join(" ")).filter(Boolean));
  return {
    line: (text) => { const w = leakWords(text); return sizes.some((n) => [...runsOf(w, n)].some((r) => runs.has(r))); },
    header: (title, claim) => [title, claim].some((t) => { const k = leakWords(t).join(" "); return !!k && heads.has(k); }),
  };
}

/** The options of a command line; throws with a readable message for a bad one. */
export function parseArgs(argv) {
  const o = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i], v = null;
    const eq = a.indexOf("=");
    if (eq > 0) { v = a.slice(eq + 1); a = a.slice(0, eq); }
    if (!Object.hasOwn(FLAGS, a)) throw new Error(`unknown option ${String(a).slice(0, 40)}`);
    if (v == null) v = argv[++i];
    if (v == null || v === "") throw new Error(`${a} needs a value`);
    const k = FLAGS[a];
    if (NUMERIC.has(k)) { const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new Error(`${a} must be a whole number ≥ 0`); o[k] = n; }
    else if (Object.hasOwn(CHOICES, k)) { if (!CHOICES[k].includes(v)) throw new Error(`${a} must be one of ${CHOICES[k].join(", ")}`); o[k] = v; }
    else o[k] = v;
  }
  if (o.lineBatch < 1) throw new Error("--line-batch must be 1 or more");
  if (!o.db) throw new Error("--db <path to the server's sqlite file> is required");
  if (!o.out) throw new Error("--out <directory> is required");
  // --api openai: llama-server (lib/local-openai.mjs) as NARRATIVE_LOCAL_API=openai runs it, with its own port and model
  // name unless given (never Ollama's port: Ollama answers /v1 too and would be measured instead)
  const given = (f) => argv.some((x) => x === f || x.startsWith(f + "="));
  if (o.api === "openai") { if (!given("--host")) o.host = DEFAULT_OPENAI_URL; if (!given("--model")) o.model = "qwen4-35b-a3b"; }
  // coin and post text goes to this host: this machine only, as lib/config.mjs holds NARRATIVE_LOCAL_URL to
  if (!loopbackOrigin(o.host)) throw new Error("--host must be an http(s) address on this machine (127.0.0.1, localhost, [::1])");
  return o;
}

/** The item ids of an earlier run's judge-key.json (`{ pairId: { type, id } }` or a list of `{ type, id }`), by type; a story id is kept without its "s:". */
export function itemsOf(key) {
  const rows = Array.isArray(key) ? key : Object.values(key?.pairs ?? key ?? {});
  const out = { line: new Set(), header: new Set() };
  for (const r of rows) if (r && out[r.type] && r.id != null) out[r.type].add(String(r.id).replace(/^s:/, ""));
  return out;
}

/** A seeded random number generator (mulberry32): the same seed draws the same sample and the same blinding. */
export function rng(seed) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `n` of `rows` (most recent first), spread: the POOL x n most recent are cut into n equal slices and one row is drawn
 * from each, so the sample keeps the recent end but is not one burst. Fewer rows than n: all of them. Order kept.
 */
export function spreadSample(rows, n, rand) {
  if (n <= 0) return [];
  const pool = rows.slice(0, n * POOL);
  if (pool.length <= n) return pool;
  const out = [];
  for (let k = 0; k < n; k++) {
    const lo = Math.floor((k * pool.length) / n), hi = Math.floor(((k + 1) * pool.length) / n);
    out.push(pool[lo + Math.floor(rand() * (hi - lo))]);
  }
  return out;
}

/** The median and 90th percentile of `xs` (ms), rounded; nulls when empty. */
export function spreadOf(xs) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return { n: 0, median: null, p90: null };
  const at = (q) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
  return { n: s.length, median: Math.round(at(0.5)), p90: Math.round(at(0.9)) };
}

const tally = (m, k) => { m[k] = (m[k] ?? 0) + 1; };
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
/** A post line as a judge reads it: the kind as the page shows it (shownKind: a new "announce" reads "event", as stored lines from before Dec 3 carry it). */
export const lineText = (l) => (l && l.kind !== "thin" && l.subject ? `${l.subject}: ${l.happened ?? ""} [${shownKind(l.kind)}]` : NO_OUTPUT);
/** A story header as a judge reads it. */
export const headerText = (h) => (h && h.title && h.claim ? `${h.title}: ${h.claim}` : NO_OUTPUT);

/**
 * The client the probe hands PostLines and StoryHeaders: `factory()`'s client, every request timed with `clock` and
 * told to `onCall({ req, res, err, ms, overCtx })`. `overCtx`: the request's input (estimateInputTokens, a high guess)
 * plus its output allowance does not fit `numCtx` (lib/local-model.mjs LocalRoute refuses those; here it is sent and
 * marked, since Ollama then answers from a cut prompt).
 */
export function timedFactory(factory, { numCtx, clock = () => performance.now(), onCall }) {
  return async () => {
    const c = await factory();
    return {
      messages: {
        create: async (req, opts) => {
          const overCtx = estimateInputTokens(req) + (Number(req.max_tokens) || 0) > numCtx, t0 = clock();
          try { const res = await c.messages.create(req, opts); onCall({ req, res, err: null, ms: clock() - t0, overCtx }); return res; }
          catch (err) { onCall({ req, res: null, err, ms: clock() - t0, overCtx }); throw err; }
        },
      },
    };
  };
}

/** The cards of a post-lines request (the JSON array inside <posts>), or []. */
export function requestCards(req) {
  const c = req?.messages?.[0]?.content;
  if (typeof c !== "string") return [];
  const i = c.indexOf("<posts>\n"), j = c.lastIndexOf("\n</posts>");
  if (i < 0 || j < i) return [];
  try { const a = JSON.parse(c.slice(i + 8, j)); return Array.isArray(a) ? a : []; } catch { return []; }
}
/** The ages on a card: the post's and the quoted post's age_days (null when not on the card). */
export const agesOf = (block) => ({ post: block?.post?.age_days ?? null, quoted: block?.quoted?.age_days ?? null });
const cardKey = (block) => `${block?.post?.by ?? ""}\u0000${block?.post?.text ?? ""}`;

/**
 * A story header's input, rebuilt from the database the way lib/coinrows.mjs #storyHeader builds it today, from what
 * the stored row keeps (stories.header_basis: `{ ents, nids, mints, upd? }`; the basis is all that is stored, the input
 * itself is not). `row`: `{ id, key, post_id, header_at, header_basis }`. Returns `{ input, card, notes }`; `notes` say
 * where the rebuild could not follow the server:
 * - the card's coins are the basis's top coins only (the card's other coins are not stored with the header); their
 *   order is their distinct buyers in the hour before the header was written (trades), the server's own order being
 *   the page timeframe's buyers at that moment ("order": trades for that hour are gone and the order is by mint);
 * - each coin's line, named things and narrative are today's stored ones (coin_tags, coin_refs, narratives), which a
 *   later read may have changed; a thing is specific when the basis lists it (the server's own answer at the time);
 *   a listed thing no top coin carries is the card's entity;
 * - the card's post is the story's stored post (stories.post_id); the posts after it are the top coins' own;
 * - an update (basis.upd): `earlier` is the update before it (story_updates), the latest coins those filed under the
 *   story's narrative within LATEST_SLACK_S of the update ("update" when its row is gone: earlier null, none latest).
 * `hashMatch` (in the caller's row): headerHash of the rebuilt basis equals the stored header_hash (a hash stored before
 * the basis counted its evidence, `ev`, is compared without it).
 */
export function headerRebuilder(db) {
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const q = (t, sql) => (t.every(has) ? db.prepare(sql) : null);
  const mintQ = q(["mints"], "SELECT name, symbol, uri FROM mints WHERE mint = ?");
  const metaQ = q(["meta"], "SELECT description, twitter, website, image FROM meta WHERE uri = ?");
  const postQ = q(["x_posts"], "SELECT id, state, handle, text, flagged FROM x_posts WHERE id = ?");
  const tagQ = q(["coin_tags"], "SELECT narrative_id, tagged_at, model, had_img, line, line_v FROM coin_tags WHERE mint = ?");
  const narrQ = q(["narratives"], "SELECT id, title, about FROM narratives WHERE id = ?");
  const refsQ = q(["coin_refs", "entities"], "SELECT r.entity_id AS id, e.name AS name, e.kind AS kind, r.how AS how, r.span AS span FROM coin_refs r JOIN entities e ON e.id = r.entity_id WHERE r.mint = ? AND r.entity_id != 0 ORDER BY r.entity_id, r.how");
  const entQ = q(["entities"], "SELECT id, name FROM entities WHERE id = ?");
  const buyersQ = q(["trades"], "SELECT COUNT(DISTINCT user) AS n FROM trades WHERE mint = ? AND is_buy = 1 AND time > ? AND time <= ?");
  const updQ = q(["story_updates"], "SELECT id, story_key, at, happened, post_id FROM story_updates WHERE id = ?");
  const prevQ = q(["story_updates"], "SELECT happened FROM story_updates WHERE story_key = ? AND (at < ? OR (at = ? AND id < ?)) ORDER BY at DESC, id DESC LIMIT 1");
  const get = (st, ...a) => { try { return st ? st.get(...a) ?? null : null; } catch { return null; } };
  const all = (st, ...a) => { try { return st ? st.all(...a) : []; } catch { return []; } };
  const peekPost = (id) => { const p = id ? get(postQ, id) : null; return p && p.state === "ok" && !p.flagged && typeof p.text === "string" ? { id: p.id, handle: p.handle ?? null, text: p.text } : null; };

  return function rebuild(row) {
    const notes = [];
    let basis = null;
    try { basis = JSON.parse(row.header_basis); } catch { basis = null; }
    if (!basis || !Array.isArray(basis.mints)) return { input: null, card: null, notes: ["no_basis"] };
    const at = Number(row.header_at) || 0, ents = new Set(basis.ents ?? []);
    const nid = /^n:(\d+)$/.exec(String(row.key ?? ""))?.[1];
    const postIdOf = new Map(), tags = new Map(), refs = new Map();
    let anyBuyers = false;
    const coins = basis.mints.map((mint) => {
      const m = get(mintQ, mint) ?? {}, meta = m.uri ? get(metaQ, m.uri) : null, tag = get(tagQ, mint);
      tags.set(mint, tag);
      const pid = meta ? postOf({ twitter: meta.twitter, website: meta.website }) : null;
      if (pid) postIdOf.set(mint, pid);
      const rs = all(refsQ, mint).map((x) => ({ id: Number(x.id), name: x.name, kind: x.kind, how: x.how, span: x.span ?? null }));
      refs.set(mint, rs);
      // the coin's own story line as lib/narrtags.mjs storyLineOf and lib/coinrows.mjs #rowStoryLine read it
      let sl = null;
      if (tag && tag.model !== GAVE_UP) {
        const read = (Number(tag.line_v) || 0) >= COIN_LINE_SHOWN; // (Dec 4: a version 3 line shows until re-lined)
        let line = null;
        try { line = tag.line ? JSON.parse(tag.line) : null; } catch { line = null; }
        sl = { read, line: read ? storedLine(line, { visual: false }) : null, hadImg: !!tag.had_img, dropped: read && !!line?.dropped };
      }
      const parody = rs.find((x) => x.how === "parody" && x.span);
      const storyLine = coinStoryLine(sl, { name: m.name ?? null, symbol: m.symbol ?? null, description: meta?.description ?? null, post: peekPost(pid)?.text ?? null, image: !!meta?.image, ...(parody ? { parody: { ticker: parody.span } } : null) });
      const n = tag?.narrative_id != null ? get(narrQ, tag.narrative_id) : null;
      const buyers = Number(get(buyersQ, mint, at - 3_600, at)?.n) || 0;
      if (buyers) anyBuyers = true;
      return { mint, name: m.name ?? null, symbol: m.symbol ?? null, tf: { buyers }, buyers5m: 0, narrative: n ? { id: Number(n.id), title: n.title } : null, storyLine };
    });
    if (!anyBuyers && coins.length > 1) notes.push("order");
    coins.sort((a, b) => b.tf.buyers - a.tf.buyers || String(a.mint).localeCompare(String(b.mint)));
    // the card's entity: a listed specific thing no top coin carries (the card's own leading thing)
    const carried = new Set(coins.flatMap((c) => refs.get(c.mint).map((x) => x.id)));
    const lone = [...ents].find((id) => !carried.has(id));
    const ent = lone != null ? get(entQ, lone) : null;
    const card = { sid: `s:${row.id}`, key: row.key ?? null, coins, post: peekPost(row.post_id), ...(ent ? { entity: { id: Number(ent.id), name: ent.name } } : null), ...(nid ? { narrative: { id: Number(nid) } } : null) };
    // story updates: the update the header was written for, the one before it, and which coins and posts are its own
    let update = null;
    if (basis.upd != null) {
      const u = get(updQ, basis.upd);
      if (!u) { notes.push("update"); update = { id: basis.upd, earlier: null, isLatest: () => false, latestPostId: null }; }
      else {
        const isLatest = (mint) => { const t = tags.get(mint) ?? get(tagQ, mint); return !!t && nid != null && Number(t.narrative_id) === Number(nid) && Number(t.tagged_at) >= u.at - LATEST_SLACK_S; };
        update = { id: u.id, earlier: get(prevQ, u.story_key, u.at, u.at, u.id)?.happened ?? null, isLatest, latestPostId: u.post_id ?? null };
      }
    }
    // the posts, as lib/coinrows.mjs postsOf gives them: the card's own first, then each coin's, once each
    const postsOf = (c) => {
      const out = [], seen = new Set();
      const mark = (o, id, mint) => (update && (id === update.latestPostId || (mint && update.isLatest(mint))) ? { ...o, latest: true } : o);
      if (c.post?.id) { out.push(mark({ handle: c.post.handle, text: c.post.text }, c.post.id, c.coins.find((r) => postIdOf.get(r.mint) === c.post.id)?.mint ?? null)); seen.add(c.post.id); }
      for (const r of c.coins) {
        const id = postIdOf.get(r.mint);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const p = peekPost(id);
        if (p) out.push(mark({ handle: p.handle, text: p.text }, id, r.mint));
      }
      return out;
    };
    const input = headerInput(card, { refsOf: (mint) => refs.get(mint) ?? all(refsQ, mint), specific: (id) => ents.has(id), postsOf, ...(update ? { update: { id: update.id, earlier: update.earlier, isLatest: update.isLatest } } : null) });
    return { input, card, notes };
  };
}

/**
 * A StoryIds stand-in in memory: each story as new (no header yet), its writes kept for the probe. Like lib/story-ids.mjs
 * it takes a story as "s:<id>" or as its number (StoryHeaders writes by the number).
 */
class ProbeIds {
  constructor() { this.s = new Map(); this.written = new Map(); }
  static idOf(sid) { const id = typeof sid === "string" ? Number(sid.replace(/^s:/, "")) : sid; return Number.isInteger(id) ? id : null; }
  open(sid) { const id = ProbeIds.idOf(sid); this.written.delete(id); this.s.set(id, { id, title: null, claim: null, headerHash: null, headerAt: null, headerBy: null, headerBasis: null }); }
  story(sid) { return this.s.get(ProbeIds.idOf(sid)) ?? null; }
  setHeader(sid, h) { const id = ProbeIds.idOf(sid); if (!this.s.has(id)) return false; this.written.set(id, h); return true; }
  writtenOf(sid) { return this.written.get(ProbeIds.idOf(sid)) ?? null; }
}

/**
 * Runs the probe and returns its report (also written to `out`). Injectable: `fetchFn` (what the Ollama client sends
 * with; tests pass a fake), `clientFactory` (instead of the Ollama client, for a test of the wiring), `now`, `clock`
 * (latency), `sleep`, `print`. The database is only ever read; nothing is sent to X.
 */
export async function runProbe(opts, { fetchFn = globalThis.fetch, clientFactory = null, now = Date.now, clock = () => performance.now(), sleep = sleepMs, print = console.log } = {}) {
  const o = { ...DEFAULTS, ...opts };
  const dbFile = resolve(o.db), outDir = resolve(o.out);
  if (outDir === dbFile) throw new Error("--out must be a directory of its own, never the database");
  if (!loopbackOrigin(o.host)) throw new Error("--host must be an http(s) address on this machine");
  const t0 = clock();
  const base = clientFactory ?? (o.api === "openai"
    ? openaiClientFactory({ host: o.host, model: o.model, numCtx: o.numCtx, timeoutMs: TIMEOUT_MS, tune: true, voice: o.voice !== "off", fetchFn })
    : ollamaClientFactory({ host: o.host, model: o.model, numCtx: o.numCtx, timeoutMs: TIMEOUT_MS, keepAlive: "30m", fetchFn }));
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const settings = settingsOf(o);
  if (!CHOICES.variant.includes(settings.variant) || !Number.isInteger(settings.lineBatch) || settings.lineBatch < 1) throw new Error("--variant must be local or standard and --line-batch a whole number of 1 or more");
  const report = { at: new Date(now()).toISOString(), db: dbFile, local: { api: o.api, model: o.model, host: loopbackOrigin(o.host), numCtx: o.numCtx }, settings, askedAs: null, seed: o.seed, runMs: null, stopped: { lines: null, headers: null }, totals: null, lines: [], headers: [], notes: [] };
  const xFetches = [];
  try {
    db.exec("PRAGMA query_only = ON");
    const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const rand = rng(o.seed);
    // ---- the samples (an item a few-shot example of the local instructions carries is left out first: exampleLeaks)
    const leak = exampleLeaks(), leaks = { lines: [], headers: [] };
    report.leaks = leaks;
    // --items <an earlier run's judge-key.json>: the same posts and stories as that run (so two runs compare item for
    // item even after new rows arrived), instead of a fresh seeded sample; --lines / --headers then only switch a part on
    const items = o.items ? itemsOf(JSON.parse(readFileSync(resolve(o.items), "utf8"))) : null;
    const pick = (rows, n, kind, idOf) => (items ? rows.filter((r) => items[kind].has(idOf(r))) : spreadSample(rows, n, rand));
    const lineRows = has("post_lines") && has("x_posts") && o.lines > 0
      ? pick(db.prepare("SELECT l.post_id, l.subject, l.happened, l.kind, l.coin, l.model, l.at, l.quoted_id, x.text AS text FROM post_lines l JOIN x_posts x ON x.id = l.post_id WHERE l.state = 'ok' AND l.kind IS NOT NULL AND l.kind != 'thin' AND l.subject IS NOT NULL AND (l.model IS NULL OR l.model != ?) AND (l.model IS NULL OR l.model LIKE 'claude-%') AND x.state = 'ok' AND x.flagged = 0 AND x.text IS NOT NULL ORDER BY l.at DESC, l.post_id DESC").all(GAVE_UP).filter((r) => ID_RE.test(String(r.post_id))).filter((r) => (leak.line(r.text) ? (leaks.lines.push(String(r.post_id)), false) : true)), o.lines, "line", (r) => String(r.post_id))
      : [];
    const headRows = has("stories") && o.headers > 0
      ? pick(db.prepare("SELECT id, key, post_id, title, claim, header_at, header_hash, header_basis FROM stories WHERE header_by = 'model' AND claim IS NOT NULL AND TRIM(claim) != '' AND header_basis IS NOT NULL ORDER BY header_at DESC, id DESC").all().filter((r) => (leak.header(r.title, r.claim) ? (leaks.headers.push(`s:${r.id}`), false) : true)), o.headers, "header", (r) => String(r.id))
      : [];
    if (leaks.lines.length || leaks.headers.length) print(`  left out as few-shot examples: ${leaks.lines.length} posts, ${leaks.headers.length} story headers`);
    // the Claude model the server asks (its stored lines name it): the request is built for it (thinking and effort,
    // which only Claude reads, are left out on the way to Ollama), so the instructions and data are the production ones
    const models = {};
    for (const r of lineRows) if (typeof r.model === "string" && r.model.startsWith("claude-")) tally(models, r.model);
    const askedAs = Object.entries(models).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "claude-sonnet-5-5";
    report.askedAs = askedAs;
    const cfg = { on: true, keyFile: null, model: askedAs, dailyUsd: Infinity, inUsdPerM: 0, outUsdPerM: 0 };
    print(`local text probe: ${lineRows.length} post lines and ${headRows.length} story headers, local model ${o.model} at ${loopbackOrigin(o.host)} (requests built as for ${askedAs}; ${settings.variant} instructions, batches of ${settings.lineBatch}, checks ${o.checks}, thin ${o.thin}, keep ${o.keep}${o.api === "openai" ? `, voice grammar ${o.voice}` : ""})`);

    // ---- post lines
    const calls = [];
    const overCtx = { lines: 0, headers: 0 };
    if (lineRows.length) {
      const wanted = new Set(lineRows.map((r) => String(r.post_id)));
      const { coinsOf, hintQ, store } = postSources(db, wanted);
      // X in memory, from the file only: a fetch here would be a bug, so it throws and is counted
      const xp = new XPosts({ perMin: 1, daily: 2, db: store, fetch: async (u) => { xFetches.push(String(u).slice(0, 40)); throw new Error("the probe sends nothing to X"); }, now, sleep: () => Promise.resolve(), log: { info() {}, warn() {} }, flag: (t) => flagText(t) });
      const linkRowQ = has("post_links") ? db.prepare("SELECT to_kind, to_post_id, host FROM post_links WHERE post_id = ?") : null;
      const results = new Map(), byKey = new Map(), timing = new Map(), sentAges = new Map();
      const factory = timedFactory(base, { numCtx: o.numCtx, clock, onCall: ({ req, err, ms, overCtx: over }) => {
        const cards = requestCards(req), ids = cards.flatMap((b) => byKey.get(cardKey(b)) ?? []);
        calls.push({ type: "line", ms, ok: !err, cards: ids.length, overCtx: over });
        if (over) overCtx.lines++;
        for (const id of new Set(ids)) { const t = timing.get(id) ?? { ms: 0, requests: 0 }; t.ms += ms; t.requests++; timing.set(id, t); }
        // the ages the local model was told (the first time each card went out), to check them against Claude's
        for (const b of cards) for (const id of byKey.get(cardKey(b)) ?? []) if (!sentAges.has(id)) sentAges.set(id, agesOf(b));
      } });
      // Each post is asked as of the time its stored line was written, not as of today: the card's age_days (and the
      // quoted post's) decide the tense the instructions ask for ("said" once a source is over 7 days old), so a post
      // Claude saw at 0 days must not reach the local model at 40. PostLines reads this clock for the card's age; it
      // stands still while a request runs and moves only by what driveLines waits (lineSleep), so a pause still ends.
      let asOfMs = now();
      const lineSleep = async (ms) => { asOfMs += Math.max(0, ms); await sleep(ms); };
      const lines = new PostLines({ db: new RunStore(), cfg, on: true, clientFactory: factory, now: () => asOfMs, perMin: 1e6, fillMs: 0, log: { info() {}, warn: (m) => print(String(m)) }, onResult: (r) => results.set(r.id, r), keep: settings.keep, variant: settings.variant, batch: settings.lineBatch });
      if (!lines.on) throw new Error("the post lines could not start (see the line above)");
      const items = [];
      for (const r of lineRows) {
        const id = String(r.post_id), x = xp.peek(id), atS = Number(r.at);
        const coins = [...(coinsOf.get(id) ?? [])].sort((a, b) => (b.mint === r.coin) - (a.mint === r.coin) || (a.mint < b.mint ? -1 : 1));
        const p = { id, post: { handle: x?.handle ?? "", text: x?.text ?? "", at: postTime(id, atS * 1000) }, coins, lead: coins[0]?.mint ?? (typeof r.coin === "string" ? r.coin : null) };
        const { q, info, own } = offerOf(p, xp, hintQ);
        // the card as PostLines sends it (its offer keeps the link's kind as linkKind), as of the stored line's time
        const cardAt = (t) => postBlock({ ...info, linkKind: info.link?.kind ?? null }, 1, t);
        const block = cardAt(atS);
        byKey.set(cardKey(block), [...(byKey.get(cardKey(block)) ?? []), id]);
        const lr = linkRowQ?.get(id) ?? null;
        items.push({ r, id, atS, q, info, own, block, cardAt, today: agesOf(cardAt(Math.floor(now() / 1000))), plan: planOf(info), offered: null, link: { stored: !!lr, resolved: !!lr?.to_kind, kind: lr?.to_kind ?? null, host: lr?.host ?? null, state: q.state, quotedRead: !!q.quoted } });
      }
      // Oldest first, in groups that share one clock: a post joins the group when its card as of the group's time is
      // its card as of its own line's time (the same ages), so batches still form as the server forms them.
      const groups = [];
      for (const c of [...items].sort((a, b) => a.atS - b.atS || (a.id < b.id ? -1 : 1))) {
        const g = groups.at(-1);
        if (g && JSON.stringify(c.cardAt(g.atS)) === JSON.stringify(c.block)) g.items.push(c); else groups.push({ atS: c.atS, items: [c] });
      }
      const asked = items.filter((c) => c.plan.ask).length;
      print(`  post lines: ${asked} to the local model in batches of ${settings.lineBatch} (${groups.length} groups by the stored line's time); ${items.length - asked} the server writes itself`);
      for (const g of groups) {
        if (report.stopped.lines) break; // the rest are never offered: not_run
        asOfMs = g.atS * 1000;
        for (const c of g.items) c.offered = lines.offer(c.id, c.info);
        if (g.items.some((c) => c.offered === "queued")) report.stopped.lines = await driveLines(lines, { sleep: lineSleep, progress: (st) => print(`  post lines: ${st.requests} requests, ${results.size} of ${asked} posts settled`) });
      }
      lines.stop(); xp.stop();
      for (const c of items) {
        const res = results.get(c.id) ?? null, t = timing.get(c.id) ?? null;
        const state = res ? res.state : c.offered === "server" ? "server" : "not_run";
        const local = res?.state === "ok" ? { subject: res.line.subject, happened: res.line.happened, kind: res.line.kind } : res?.state === "thin" ? { kind: "thin" } : null;
        const source = { ...c.block }; delete source.n;
        const ages = { claude: agesOf(c.block), sent: sentAges.get(c.id) ?? null, today: c.today };
        report.lines.push({
          id: c.id, at: c.r.at, source, ages, link: c.link, storedQuotedId: c.r.quoted_id ?? null, quotedNow: c.q.quoted?.id ?? null,
          stored: { subject: c.r.subject, happened: c.r.happened, kind: c.r.kind, model: c.r.model ?? null },
          local, state, rejectReasons: res?.reasons ?? [], tries: res?.tries ?? [], asks: res?.asks ?? 0, keepReasked: (res?.tries ?? []).some((t) => t.why === "keep"),
          shown: res?.state === "ok" ? { ...local, by: "model" } : state === "not_run" ? null : (() => { const s = c.own(); return s ? { subject: s.subject, happened: s.happened, kind: s.kind, by: "server" } : null; })(),
          latencyMs: t ? Math.round(t.ms) : null, requests: t?.requests ?? 0,
        });
      }
    }

    // ---- story headers
    if (headRows.length) {
      const rebuild = headerRebuilder(db);
      const ids = new ProbeIds();
      // the current row's requests (a refused answer re-asked with STORY_HEADERS_CHECKS makes two in one pump)
      let last = null, cur = { ms: 0, requests: 0, answers: [] };
      const factory = timedFactory(base, { numCtx: o.numCtx, clock, onCall: ({ res, err, ms, overCtx: over }) => {
        calls.push({ type: "header", ms, ok: !err, cards: 1, overCtx: over });
        if (over) overCtx.headers++;
        const text = res?.content?.find?.((b) => b?.type === "text")?.text;
        last = { ms, err: err ? (err.name ?? "error") : null, ans: typeof text === "string" ? readHeaderReply(text) : null };
        cur.ms += ms; cur.requests++; cur.answers.push(last.ans);
      } });
      const ledger = { spendGet: () => ({ usd: 0, requests: 0 }), spendAdd() {} };
      const H = new StoryHeaders({ db: ledger, ids, cfg, on: true, clientFactory: factory, now, perHour: 1e9, thin: settings.thin, checks: settings.checks, variant: settings.variant, log: { info() {}, warn: (m) => print(String(m)) } });
      if (!H.on) throw new Error("the story headers could not start (see the line above)");
      let failedRun = 0;
      for (const r of headRows) {
        const sid = `s:${r.id}`, { input, card, notes } = rebuild(r);
        const row = { id: sid, at: r.header_at, source: input?.data ?? null, rebuildNotes: notes, hashMatch: input ? (headerHash(input.basis) === r.header_hash || (r.header_hash != null && headerHash({ ...input.basis, ev: undefined }) === r.header_hash)) : false, stored: { title: r.title, claim: r.claim }, local: null, state: null, rejectReasons: [], refused: null, latencyMs: null, requests: 0 };
        report.headers.push(row);
        if (!input) { row.state = "no_input"; continue; }
        if (failedRun >= HEADER_TRIES) { row.state = "not_run"; continue; }
        ids.open(sid);
        cur = { ms: 0, requests: 0, answers: [] };
        for (let k = 0; k < HEADER_TRIES && !ids.writtenOf(sid); k++) {
          if (k > 0) await sleep(Math.max(0, H.pausedUntil - now()) + 50);
          last = null;
          H.headerOf(card, input, { offer: true });
          await H.pump();
        }
        H.queue.clear();
        row.requests = cur.requests; row.answers = cur.answers;
        row.latencyMs = row.requests ? Math.round(cur.ms) : null;
        const w = ids.writtenOf(sid);
        if (!w) { row.state = "failed"; row.rejectReasons = [H.stats.lastError ?? "failed"]; failedRun++; continue; }
        failedRun = 0;
        // "local": the answer came from the local model (lib/story-headers.mjs stores a local answer by "local")
        if (w.by === "model" || w.by === "local") { row.state = "ok"; row.local = { title: w.title, claim: w.claim }; }
        else if (w.by === "server") { row.state = "server"; row.local = { title: w.title, claim: w.claim }; } // STORY_HEADERS_THIN: no model call
        else if (w.by === "refused:malformed" || w.by === "refused:too_large") { row.state = "gave-up"; row.rejectReasons = ["malformed"]; }
        else { row.state = "rejected"; row.rejectReasons = [String(w.by).replace(/^refused:/, "")]; row.refused = last?.ans ?? null; }
      }
      if (failedRun >= HEADER_TRIES) report.stopped.headers = H.stats.lastError ?? "failed";
      H.stop();
    }

    // ---- totals
    const T = { lines: { items: report.lines.length, byState: {}, byRejectReason: {}, kindsStored: {}, kindsLocal: {}, links: { stored: 0, resolved: 0, quotedRead: 0, quotedDiffers: 0 }, ages: { sent: 0, sentDiffers: 0, todayDiffers: 0 }, perRequestMs: null, perItemMs: null, requests: 0, overCtx: overCtx.lines },
      headers: { items: report.headers.length, byState: {}, byRejectReason: {}, hashMatch: 0, rebuildNotes: {}, perRequestMs: null, requests: 0, overCtx: overCtx.headers }, xFetches: xFetches.length };
    for (const l of report.lines) {
      tally(T.lines.byState, l.state); tally(T.lines.kindsStored, l.stored.kind ?? "none");
      if (l.state !== "server" && l.state !== "not_run") tally(T.lines.kindsLocal, l.local?.kind ?? "none");
      for (const w of l.rejectReasons) tally(T.lines.byRejectReason, w);
      if (l.link.stored) T.lines.links.stored++; if (l.link.resolved) T.lines.links.resolved++; if (l.link.quotedRead) T.lines.links.quotedRead++;
      if ((l.storedQuotedId ?? null) !== (l.quotedNow ?? null)) T.lines.links.quotedDiffers++;
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      if (l.ages.sent) { T.lines.ages.sent++; if (!same(l.ages.sent, l.ages.claude)) T.lines.ages.sentDiffers++; }
      if (!same(l.ages.today, l.ages.claude)) T.lines.ages.todayDiffers++;
    }
    for (const h of report.headers) { tally(T.headers.byState, h.state); for (const w of h.rejectReasons) tally(T.headers.byRejectReason, w); if (h.hashMatch) T.headers.hashMatch++; for (const n of h.rebuildNotes) tally(T.headers.rebuildNotes, n); }
    const lc = calls.filter((c) => c.type === "line"), hc = calls.filter((c) => c.type === "header");
    T.lines.requests = lc.length; T.lines.perRequestMs = spreadOf(lc.map((c) => c.ms)); T.lines.perItemMs = spreadOf(report.lines.map((l) => l.latencyMs).filter((x) => x != null));
    T.headers.requests = hc.length; T.headers.perRequestMs = spreadOf(hc.map((c) => c.ms));
    report.totals = T;
    report.notes = [
      "Post lines: each offer is built from stored data only (x_posts, post_links, meta, mints, coins, coin_tags/narratives as the hint); a link the server never read counts as unread, so the post is asked without its quoted post (links.quotedDiffers counts posts whose stored line was written with a different quoted post).",
      "Story headers: the stored row keeps only the basis (top coins, specific named things, narratives, update); the input is rebuilt from today's stored coin lines, named things, narratives and posts (rebuildNotes and hashMatch say where it could not follow the server).",
      "The local model is asked through Ollama with the production system text, data and JSON schema; cache marks, thinking and effort (Claude only) are left out.",
      "Kinds: lines stored before Dec 3 carry \"event\" for both world news and the poster's own announcements, so a local \"announce\" against a stored \"event\" in kindsStored / kindsLocal is no disagreement (the judge pairs show both as the page does, shownKind).",
    ];
  } finally { db.close(); }
  report.runMs = Math.round(clock() - t0);

  // ---- the blinded pairs: the stored (Claude) text and the local text, in a seeded order per pair
  const blind = rng((Number(o.seed) >>> 0) + 7919);
  const pairs = [];
  // Every sampled item is a pair, also those the local model never wrote for: its side then reads "(no output)" and
  // the key says why (reason), so the judged quality is not flattered and such pairs can be dropped after judging.
  const UNASKED = new Set(["server", "not_run", "no_input"]);
  for (const l of report.lines) pairs.push({ type: "line", item: l.id, source: l.source, stored: lineText(l.stored), local: l.local?.kind === "thin" ? NO_OUTPUT : lineText(l.local), reason: UNASKED.has(l.state) ? l.state : null });
  // a header the server writes itself (STORY_HEADERS_THIN) is judged: it is what a reader would see (key: by "server")
  for (const h of report.headers) pairs.push({ type: "header", item: h.id, source: h.source, stored: headerText(h.stored), local: headerText(h.local), reason: h.state !== "server" && UNASKED.has(h.state) ? h.state : null, by: h.state === "server" ? "server" : null });
  for (let i = pairs.length - 1; i > 0; i--) { const j = Math.floor(blind() * (i + 1)); [pairs[i], pairs[j]] = [pairs[j], pairs[i]]; }
  const judge = [], key = {};
  pairs.forEach((p, i) => {
    const pairId = `p${String(i + 1).padStart(3, "0")}`, localA = blind() < 0.5;
    judge.push({ pairId, type: p.type, source: p.source, a: localA ? p.local : p.stored, b: localA ? p.stored : p.local });
    key[pairId] = { local: localA ? "a" : "b", type: p.type, id: p.item, ...(p.reason ? { reason: p.reason } : {}), ...(p.by ? { by: p.by } : {}) };
  });

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "text-probe.json"), JSON.stringify(report, null, 1));
  writeFileSync(join(outDir, "judge-input.json"), JSON.stringify(judge, null, 1));
  writeFileSync(join(outDir, "judge-key.json"), JSON.stringify(key, null, 1));
  writeFileSync(join(outDir, "text-probe.md"), summaryOf(report, judge.length, Object.values(key)));
  print(`written: ${join(outDir, "text-probe.json")}, text-probe.md, judge-input.json (${judge.length} pairs), judge-key.json`);
  return { report, judge, key };
}

/** The Markdown summary of a report. */
export function summaryOf(report, pairs, keys = []) {
  const unasked = {}; for (const k of keys) if (k.reason) tally(unasked, `${k.type} ${k.reason}`);
  const T = report.totals, list = (m) => Object.entries(m ?? {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  const ms = (s) => (s?.n ? `median ${s.median} ms, p90 ${s.p90} ms (${s.n})` : "none");
  const kinds = [...new Set([...Object.keys(T.lines.kindsStored), ...Object.keys(T.lines.kindsLocal)])].sort();
  return [
    `# Local text probe`,
    ``,
    `Run ${report.at}: local model ${report.local.model} (${report.local.host}, num_ctx ${report.local.numCtx}); requests built as for ${report.askedAs}; seed ${report.seed}; run time ${Math.round((report.runMs ?? 0) / 1000)} s.`,
    `Settings: ${report.settings ? `${report.settings.variant} instructions, post-lines batches of ${report.settings.lineBatch}, STORY_HEADERS_CHECKS ${report.settings.checks ? "on" : "off"}, STORY_HEADERS_THIN ${report.settings.thin ? "on" : "off"}, POST_LINES_KEEP ${report.settings.keep ? "on" : "off"}` : "not recorded"}.`,
    `Left out as few-shot examples of the local instructions (exampleLeaks): ${report.leaks ? `${report.leaks.lines.length} posts, ${report.leaks.headers.length} story headers` : "not checked"}.`,
    `Requests to X: ${T.xFetches}.${report.stopped.lines ? ` Post lines stopped early: ${report.stopped.lines}.` : ""}${report.stopped.headers ? ` Headers stopped early: ${report.stopped.headers}.` : ""}`,
    ``,
    `## Post lines (${T.lines.items})`,
    ``,
    `- By state: ${list(T.lines.byState)}`,
    `- Refused by the checks (each try): ${list(T.lines.byRejectReason)}`,
    `- Latency: per request ${ms(T.lines.perRequestMs)}; per post (all its requests) ${ms(T.lines.perItemMs)}; ${T.lines.requests} requests, ${T.lines.overCtx} over num_ctx`,
    `- Ages: asked as of each stored line's time; ${T.lines.ages.sent} posts sent, ${T.lines.ages.sentDiffers} of them with an age_days other than Claude's (a pause across a day's edge); ${T.lines.ages.todayDiffers} posts would have had other ages if asked as of today`,
    `- Links: ${T.lines.links.stored} posts with a stored link read, ${T.lines.links.resolved} resolved, ${T.lines.links.quotedRead} with the quoted post's text; ${T.lines.links.quotedDiffers} asked with a different quoted post than the stored line was`,
    ``,
    `| kind | stored (Claude) | local |`,
    `|---|---|---|`,
    ...kinds.map((k) => `| ${k} | ${T.lines.kindsStored[k] ?? 0} | ${T.lines.kindsLocal[k] ?? 0} |`),
    ``,
    `## Story headers (${T.headers.items})`,
    ``,
    `- By state: ${list(T.headers.byState)}`,
    `- Refused by the checks: ${list(T.headers.byRejectReason)}`,
    `- Latency per request: ${ms(T.headers.perRequestMs)}; ${T.headers.requests} requests, ${T.headers.overCtx} over num_ctx`,
    `- Rebuilt basis equals the stored one (header_hash): ${T.headers.hashMatch} of ${T.headers.items}; rebuild notes: ${list(T.headers.rebuildNotes)}`,
    ``,
    `## Judging`,
    ``,
    `${pairs} blinded pairs in judge-input.json (a/b in a seeded order; the key in judge-key.json). "${NO_OUTPUT}" marks a side with no usable text. Pairs with no local attempt at all (the reason is in judge-key.json; drop them there to judge only what was asked): ${list(unasked)}.`,
    ``,
    ...report.notes.map((n) => `- ${n}`),
    ``,
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`local-text-probe: ${e.message}`); process.exit(2); }
  runProbe(opts).then(() => process.exit(0), (e) => { console.error(`local-text-probe: ${String(e?.message ?? e).slice(0, 300)}`); process.exit(1); });
}
