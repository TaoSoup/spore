#!/usr/bin/env node
// The small local jobs on either runtime (docs/QWEN4-SWITCH-PLAN.md stage 1, item 5): the topics-only re-ask, the
// theme Pick and Pair questions, and a load run that fires a live-like mix at once. A measurement tool the owner runs by
// hand; the database and the theme log are only read, nothing is written but the report.
//
//   node scripts/local-small-replay.mjs --db <spore.sqlite> --out <dir> --job topics|pick|pair|load
//        [--api ollama|openai] [--host <loopback url>] [--model <name>] [--n 36] [--seed 1] [--until <unix s>]
//        [--log <theme-links.log>] [--mix topics=2,pick=6,pair=2] [--dump <a coin probe --dump file>] [--coin-reqs 3]
//        [--route on|off]  (load: on = through a serial LocalRoute as the live server sends to llama-server; rows gain waitMs/serviceMs)
//        [--same-as <an earlier topics-*.json>]  (topics: exactly that run's coins, in its order: coins re-read since
//        move out of a time window, so the seeded draw alone does not repeat once the live tagger has run)
//
// - topics: coins whose topics the live model stored (coin_tags.topics_v 1), tagged in the 24 h before --until (default:
//   the newest tag), rebuilt from the database as quorum-probe rebuilds a coin (name, symbol, description, site, x; no
//   post, no picture: the topics-only ask sends none) and asked in batches of TOPICS_REASK_BATCH. Each answer is
//   compared with the stored tags by topicKey: any tag shared, and the share of tags shared (Jaccard).
// - pick: the theme log's link verdicts (kind "link", one per asked tag, newest first). The live list is not logged, so
//   it is REBUILT: the tags of coins tagged in the 6 h before the verdict, most coins first, at most PICK_LIST_MAX, with
//   the tags the live model picked added when missing. The answer is compared with the live picks (same set; recall).
// - pair: the theme log's bridge verdicts, rebuilt from the logged coin names, each coin with its stored story line
//   (looked up by symbol and name in the database, as the live question shows it; --pair-lines off: none).
//   Compared with the live verdict.
// - load: --mix requests of each kind (rebuilt as above) plus --coin-reqs tagger requests taken from a coin probe dump
//   (scripts/local-model-probe.mjs --dump: its `req`), all sent at once. The report gives each request's wall time and
//   the slowest; the plan's bar is every request answered within 60 s.
// --api openai: llama-server as NARRATIVE_LOCAL_API=openai runs it (lib/local-openai.mjs, tune on: it changes only
// tagger-shaped requests); ollama: the live Ollama client. Nothing leaves this machine (loopback hosts only).
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { ollamaClientFactory, loopbackOrigin, LocalRoute } from "../lib/local-model.mjs";
import { openaiClientFactory, DEFAULT_OPENAI_URL } from "../lib/local-openai.mjs";
import { buildTopicsRequest, readTopicsReply, TOPICS_REASK_BATCH, descText } from "../lib/narrtags.mjs";
import { buildPickRequest, readPickReply, buildPairRequest, readPairReply, PICK_LIST_MAX } from "../lib/themes.mjs";
import { cleanTopics, topicKey } from "../lib/topics.mjs";

export const JOBS = Object.freeze(["topics", "pick", "pair", "load"]);
export const LOAD_BAR_MS = 60_000;
const DEFAULTS = Object.freeze({ api: "ollama", host: null, model: null, n: 36, seed: 1, until: null, log: null, mix: "topics=2,pick=6,pair=2", dump: null, coinReqs: 3, sameAs: null, pairLines: "on", pairNote: "default", route: "off", timeoutMs: 10 * 60_000 });
const FLAGS = { "--db": "db", "--out": "out", "--job": "job", "--api": "api", "--host": "host", "--model": "model", "--n": "n", "--seed": "seed", "--until": "until", "--log": "log", "--mix": "mix", "--dump": "dump", "--coin-reqs": "coinReqs", "--same-as": "sameAs", "--pair-lines": "pairLines", "--pair-note": "pairNote", "--route": "route" };
const NUMERIC = new Set(["n", "seed", "until", "coinReqs"]);

export function parseArgs(argv) {
  const o = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i], v = null;
    const eq = a.indexOf("=");
    if (eq > 0 && a.startsWith("--")) { v = a.slice(eq + 1); a = a.slice(0, eq); }
    if (!Object.hasOwn(FLAGS, a)) throw new Error(`unknown option ${String(a).slice(0, 40)}`);
    if (v == null) v = argv[++i];
    if (v == null || v === "") throw new Error(`${a} needs a value`);
    const k = FLAGS[a];
    if (NUMERIC.has(k)) { const x = Number(v); if (!Number.isInteger(x) || x < 0) throw new Error(`${a} must be a whole number ≥ 0`); o[k] = x; }
    else o[k] = v;
  }
  if (!o.db) throw new Error("--db is required");
  if (!o.out) throw new Error("--out is required");
  if (!JOBS.includes(o.job)) throw new Error(`--job must be one of ${JOBS.join(", ")}`);
  if (!["ollama", "openai"].includes(o.api)) throw new Error("--api must be ollama or openai");
  o.host ??= o.api === "openai" ? DEFAULT_OPENAI_URL : "http://127.0.0.1:11435";
  o.model ??= o.api === "openai" ? "qwen4-35b-a3b" : "gemma4:12b";
  if (!loopbackOrigin(o.host)) throw new Error("--host must be an http(s) address on this machine (127.0.0.1, localhost, [::1])");
  if (!["on", "off"].includes(o.pairLines)) throw new Error("--pair-lines must be on or off");
  if (!["on", "off"].includes(o.route)) throw new Error("--route must be on or off");
  if (o.route === "on" && o.job !== "load") throw new Error("--route applies to --job load only");
  // --pair-note (openai only): "default" = PAIR_NOTE, "off" = none, else a text file whose text is the note (its
  // leading blank lines are kept as written; none given: two newlines are put before it)
  if (o.pairNote !== "default" && o.api !== "openai") throw new Error("--pair-note applies to --api openai only");
  if (o.pairNote === "off") o.pairNoteText = "";
  else if (o.pairNote !== "default") {
    if (!existsSync(o.pairNote)) throw new Error("--pair-note: no such file");
    const t = readFileSync(o.pairNote, "utf8").replace(/\s+$/, "");
    if (!t.trim()) throw new Error("--pair-note: the file is empty");
    o.pairNoteText = /^\n/.test(t) ? t : `\n\n${t}`;
  }
  o.mixCounts = mixOf(o.mix);
  return o;
}

/** "topics=2,pick=6,pair=2" → { topics: 2, pick: 6, pair: 2 } (unknown names refused). */
export function mixOf(s) {
  const out = { topics: 0, pick: 0, pair: 0 };
  for (const part of String(s).split(",").map((x) => x.trim()).filter(Boolean)) {
    const [k, v] = part.split("=");
    if (!Object.hasOwn(out, k) || !/^\d+$/.test(v ?? "")) throw new Error("--mix must look like topics=2,pick=6,pair=2");
    out[k] = Number(v);
  }
  return out;
}

/** A small seeded random (mulberry32), so a sample is the same run to run. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffled = (xs, rand) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Tag agreement of two tag lists by topicKey: `{ any, jaccard }`; null when both are empty. */
export function tagAgreement(a, b) {
  const x = new Set((a ?? []).map(topicKey).filter(Boolean)), y = new Set((b ?? []).map(topicKey).filter(Boolean));
  if (!x.size && !y.size) return null;
  const both = [...x].filter((k) => y.has(k)).length;
  return { any: both > 0, jaccard: both / new Set([...x, ...y]).size };
}

/** Pick agreement: `{ same, recall, extra }` of the run's picks against the live ones (spellings, compared by topicKey). */
export function pickAgreement(ours, live) {
  const o = new Set(ours.map(topicKey)), l = new Set(live.map(topicKey));
  const hit = [...l].filter((k) => o.has(k)).length;
  return { same: o.size === l.size && hit === l.size, recall: l.size ? hit / l.size : null, extra: [...o].filter((k) => !l.has(k)).length };
}

// ---------------------------------------------------------------- rebuilding the requests (read-only)
/** The newest tag time in the database (unix s). */
const newestTag = (db) => Number(db.prepare("SELECT MAX(tagged_at) AS t FROM coin_tags").get()?.t ?? 0);

/** Topics items: `{ mint, d, stored }` for `n` coins with live-stored topics in the 24 h before `until`. */
export function topicItems(db, { n, until, seed, mints = null }) {
  const end = until ?? newestTag(db);
  const rows = mints ? mints.map((m) => db.prepare("SELECT t.mint AS mint, t.topics AS topics, m.name AS name, m.symbol AS symbol, m.uri AS uri FROM coin_tags t JOIN mints m ON m.mint = t.mint WHERE t.mint = ?").get(m)).filter(Boolean) : db.prepare("SELECT t.mint AS mint, t.topics AS topics, m.name AS name, m.symbol AS symbol, m.uri AS uri FROM coin_tags t JOIN mints m ON m.mint = t.mint WHERE t.topics_v = 1 AND t.topics IS NOT NULL AND t.tagged_at > ? AND t.tagged_at <= ?").all(end - 86_400, end);
  const metaQ = db.prepare("SELECT description, twitter, website FROM meta WHERE uri = ?");
  return (mints ? rows : shuffled(rows, rng(seed)).slice(0, n)).map((r) => {
    const meta = r.uri ? metaQ.get(r.uri) : null;
    return { mint: r.mint, stored: cleanTopics(parseJson(r.topics) ?? []), d: { mint: r.mint, name: r.name, symbol: r.symbol, description: descText(meta?.description) || null, website: meta?.website ?? null, twitter: meta?.twitter ?? null } };
  });
}

/** The theme log's lines of `kind` (newest first), unparseable lines skipped. */
export function logLines(file, kind) {
  if (!file || !existsSync(file)) return [];
  return readFileSync(file, "utf8").split(/\r?\n/).map(parseJson).filter((x) => x && x.kind === kind).reverse();
}

/** The page tags around `at` (unix s): the tags of coins tagged in the 6 h before it, most coins first. */
export function pageTags(db, at, cap = PICK_LIST_MAX) {
  const counts = new Map();
  for (const r of db.prepare("SELECT topics FROM coin_tags WHERE topics IS NOT NULL AND tagged_at > ? AND tagged_at <= ?").iterate(at - 6 * 3600, at)) {
    for (const t of cleanTopics(parseJson(r.topics) ?? [])) { const k = topicKey(t); if (!k) continue; const c = counts.get(k) ?? { t, n: 0 }; c.n++; counts.set(k, c); }
  }
  return [...counts.values()].sort((a, b) => b.n - a.n || (a.t < b.t ? -1 : 1)).slice(0, cap).map((c) => c.t);
}

/** Pick items: one per asked tag (newest verdict first): `{ tag, list, live }` (live: the tags the live model picked). */
export function pickItems(db, logFile, { n, seed }) {
  const seen = new Set(), out = [], rand = rng(seed);
  for (const l of logLines(logFile, "link")) {
    if (out.length >= n) break;
    const tag = l.asked; const key = topicKey(tag ?? "");
    if (!key || seen.has(key) || !Array.isArray(l.picked)) continue;
    seen.add(key);
    const full = pageTags(db, l.at, Infinity).filter((t) => topicKey(t) !== key);
    // every live pick is taken out, the rest cut to the room left, then each pick (one spelling a key) put back in
    const picks = [...new Map(l.picked.map((p) => [topicKey(p), full.find((t) => topicKey(t) === topicKey(p)) ?? p])).values()];
    const pk = new Set(picks.map(topicKey));
    const list = full.filter((t) => !pk.has(topicKey(t))).slice(0, Math.max(0, PICK_LIST_MAX - picks.length));
    for (const p of picks) list.splice(Math.floor(rand() * (list.length + 1)), 0, p);
    out.push({ tag, list, live: l.picked });
  }
  return out;
}

/** "Name ($SYM)" or "Name ($SYM) priced in $P" → a Pair coin. */
export function coinOfLabel(s) {
  const m = /^(.*) \(\$([^)]*)\)(?: priced in \$(\S+))?$/.exec(String(s ?? ""));
  return m ? { name: m[1], symbol: m[2], parent: m[3] ?? null, line: null } : { name: String(s ?? ""), symbol: "", parent: null, line: null };
}

/** Pair items from the bridge verdicts: `{ req args, live (true/false) }`. */
export function pairItems(logFile, { n, db = null }) {
  const out = [];
  for (const l of logLines(logFile, "bridge")) {
    if (out.length >= n) break;
    if (!l.shown || !["yes", "no"].includes(l.verdict)) continue;
    const parents = new Map((l.coins ?? []).map((c) => { const x = coinOfLabel(c); return [`${x.name}|${x.symbol}`, x.parent]; }));
    const side = (tag, labels) => ({ tag, coins: l.carry ?? labels.length, shown: labels.map(coinOfLabel).map((c) => ({ ...c, parent: c.parent ?? parents.get(`${c.name}|${c.symbol}`) ?? null })) });
    out.push({ at: l.at, args: { a: side(l.a, l.shown.a ?? []), b: side(l.b, l.shown.b ?? []), together: { coins: l.carry ?? 0, deployers: l.deployers ?? 0 } }, live: l.verdict === "yes" });
  }
  if (db) addPairLines(db, out);
  return out;
}

/** The story line text of a stored coin_tags.line (its "happened", as lib/themes.mjs lineOf shows it), or null. */
export function lineText(v) {
  const o = parseJson(v);
  const h = o?.happened;
  return typeof h === "string" && /[\p{L}\p{N}]/u.test(h) && !/^(No story yet|Not read yet)/i.test(h) ? h.replace(/\s+/g, " ").trim().slice(0, 110) : null;
}

/**
 * The coins' story lines for the Pair items (the live question shows them; the theme log keeps only name and symbol):
 * one pass over mints for the logged symbols, a coin matching when its symbol is the logged one and its name is the
 * logged name (the log cuts names at 36 characters: a cut one matches the first 36 characters); of several matches the one tagged last before the
 * verdict with a line. A coin found with no line, or not found, stays without one. Counts on the items: `lines`.
 */
export function addPairLines(db, items) {
  const want = new Map(); // symbol -> [coin objects]
  for (const it of items) for (const s of [it.args.a, it.args.b]) for (const c of s.shown) if (c.symbol) { const a = want.get(c.symbol) ?? []; a.push({ c, at: it.at ?? Infinity }); want.set(c.symbol, a); }
  if (!want.size) return items;
  const lineQ = db.prepare("SELECT line, tagged_at FROM coin_tags WHERE mint = ?");
  const best = new Map(); // coin object -> { at, line }
  for (const r of db.prepare("SELECT mint, name, symbol FROM mints").iterate()) {
    const sym = typeof r.symbol === "string" ? r.symbol.replace(/\s+/g, " ").trim().slice(0, 10) : "";
    const list = want.get(sym);
    if (!list) continue;
    // cut as the theme log cuts it (lib/themes.mjs cut: 36 characters); a whole name must match whole, a cut one by prefix
    const name = typeof r.name === "string" ? r.name.replace(/\s+/g, " ").trim() : "", shortName = name.slice(0, 36);
    for (const { c, at } of list) {
      if (c.name.length >= 36 ? shortName !== c.name : name !== c.name) continue;
      const t = lineQ.get(r.mint);
      const line = t ? lineText(t.line) : null;
      if (!line || Number(t.tagged_at) > at) continue;
      const had = best.get(c);
      if (!had || Number(t.tagged_at) > had.at) best.set(c, { at: Number(t.tagged_at), line });
    }
  }
  for (const [c, { line }] of best) c.line = line;
  for (const it of items) it.lines = [it.args.a, it.args.b].reduce((s, x) => s + x.shown.filter((c) => c.line).length, 0);
  return items;
}

// ---------------------------------------------------------------- asking
function clientOf(o) {
  return o.api === "openai"
    ? openaiClientFactory({ host: o.host, model: o.model, timeoutMs: o.timeoutMs, tune: true, ...(o.pairNoteText != null ? { pairNote: o.pairNoteText } : null) })
    : ollamaClientFactory({ host: o.host, model: o.model, timeoutMs: o.timeoutMs, keepAlive: "30m" });
}
const textOf = (res) => res?.content?.find?.((b) => b?.type === "text")?.text ?? null;

/** One timed request: `{ ms, text, stop, in, out, error }`. */
export async function timed(client, req, clock = () => performance.now()) {
  const t0 = clock();
  try {
    const res = await client.messages.create(req);
    return { ms: Math.round(clock() - t0), text: textOf(res), stop: res?.stop_reason ?? null, in: res?.usage?.input_tokens ?? null, out: res?.usage?.output_tokens ?? null, error: null };
  } catch (e) {
    return { ms: Math.round(clock() - t0), text: null, stop: null, in: null, out: null, error: String(e?.name ?? "Error") + (e?.status ? ` ${e.status}` : "") };
  }
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export function spread(ms) {
  const s = [...ms].sort((a, b) => a - b);
  if (!s.length) return { n: 0 };
  return { n: s.length, medianMs: s[Math.floor((s.length - 1) / 2)], p95Ms: s[Math.ceil(0.95 * s.length) - 1], maxMs: s[s.length - 1], meanMs: Math.round(mean(s)) };
}

export async function runTopics(client, items) {
  const rows = [], calls = [];
  for (let i = 0; i < items.length; i += TOPICS_REASK_BATCH) {
    const batch = items.slice(i, i + TOPICS_REASK_BATCH);
    const r = await timed(client, buildTopicsRequest({ coins: batch.map((x) => x.d) }));
    calls.push(r);
    const got = r.text != null ? readTopicsReply(r.text, batch.length) : null;
    batch.forEach((x, j) => rows.push({ mint: x.mint, stored: x.stored, got: got ? cleanTopics(got.get(j) ?? []) : null }));
  }
  const ag = rows.filter((r) => r.got).map((r) => tagAgreement(r.got, r.stored)).filter(Boolean);
  return { calls: spread(calls.map((c) => c.ms)), failed: calls.filter((c) => c.error).length, unusable: calls.filter((c) => !c.error && c.text != null && readTopicsReply(c.text, 1) == null).length, coins: rows.length, answered: rows.filter((r) => r.got).length, empty: rows.filter((r) => r.got && !r.got.length).length, anyShared: ag.length ? ag.filter((a) => a.any).length / ag.length : null, jaccard: mean(ag.map((a) => a.jaccard)), rows };
}

export async function runPick(client, items) {
  const rows = [];
  for (const it of items) {
    const r = await timed(client, buildPickRequest({ tag: it.tag, list: it.list }));
    const idx = r.text != null ? readPickReply(r.text, it.list.length) : null;
    rows.push({ tag: it.tag, live: it.live, got: idx ? idx.map((i) => it.list[i]) : null, ms: r.ms, error: r.error });
  }
  const ok = rows.filter((r) => r.got);
  const ag = ok.map((r) => pickAgreement(r.got, r.live));
  return { calls: spread(rows.map((r) => r.ms)), failed: rows.filter((r) => r.error).length, unusable: rows.filter((r) => !r.error && !r.got).length, asked: rows.length, sameSet: ag.length ? ag.filter((a) => a.same).length / ag.length : null, recall: mean(ag.map((a) => a.recall).filter((x) => x != null)), extraPerAsk: mean(ag.map((a) => a.extra)), rows };
}

export async function runPair(client, items) {
  const rows = [];
  for (const it of items) {
    const r = await timed(client, buildPairRequest(it.args));
    const got = r.text != null ? readPairReply(r.text) : null;
    rows.push({ a: it.args.a.tag, b: it.args.b.tag, live: it.live, got: got ? got.same : null, story: got?.story ?? null, ms: r.ms, error: r.error });
  }
  const ok = rows.filter((r) => r.got != null);
  return { calls: spread(rows.map((r) => r.ms)), failed: rows.filter((r) => r.error).length, unusable: rows.filter((r) => !r.error && r.got == null).length, asked: rows.length, agree: ok.length ? ok.filter((r) => r.got === r.live).length / ok.length : null, liveYes: rows.filter((r) => r.live).length, ourYes: ok.filter((r) => r.got).length, rows };
}

/** Coin tagger requests from a coin probe dump (its `req` lines), the first `n`. */
export function dumpRequests(file, n) {
  if (!file || !n) return [];
  return readFileSync(file, "utf8").split(/\r?\n/).map(parseJson).filter((x) => x?.req).slice(0, n).map((x) => x.req);
}

/**
 * --route on: the load run's requests through a LocalRoute as the live server sends them (serial: one at a time from
 * the client, the timeout starting when a request is really sent). `starts` keeps when each request reached the model.
 */
export function routedClient(baseFactory, api, clock = () => performance.now()) {
  const starts = new Map();
  const route = new LocalRoute({ mode: "on", api, serial: true, numCtx: Number.MAX_SAFE_INTEGER, log: { info() {}, warn() {} },
    localFactory: async () => { const c = await baseFactory(); return { ...c, messages: { create: (req, opts) => { starts.set(req, clock()); return c.messages.create(req, opts); } } }; } });
  return { client: route.client, starts, route };
}

/**
 * The load run: every request sent at once; each one's wall time, kind and outcome. With `starts` (--route on) each
 * row also has waitMs (in the client's line) and serviceMs (sent to answered: what the client's timeout measures), and
 * the report the slowest service time and whether every service time is within the bar.
 */
export async function runLoad(client, reqs, clock = () => performance.now(), starts = null) {
  const t0 = clock();
  const res = await Promise.all(reqs.map(async ({ kind, req }) => ({ kind, req, ...(await timed(client, req, clock)) })));
  const rows = res.map(({ kind, req, ms, stop, in: i, out, error }) => {
    const row = { kind, ms, stop, in: i, out, error };
    if (starts) { const s0 = starts.get(req); row.waitMs = s0 == null ? null : Math.round(s0 - t0); row.serviceMs = s0 == null ? null : ms - row.waitMs; }
    return row;
  });
  const all = spread(rows.map((r) => r.ms));
  let svc = null;
  if (starts) { const ok = rows.filter((r) => r.serviceMs != null); svc = { serviceMaxMs: ok.length ? Math.max(...ok.map((r) => r.serviceMs)) : null, serviceWithinBar: rows.every((r) => !r.error && r.serviceMs != null && r.serviceMs <= LOAD_BAR_MS) }; }
  return { requests: rows.length, wallMs: Math.round(clock() - t0), ...all, failed: rows.filter((r) => r.error).length, withinBar: rows.every((r) => !r.error && r.ms <= LOAD_BAR_MS), ...svc, byKind: Object.fromEntries([...new Set(rows.map((r) => r.kind))].map((k) => [k, spread(rows.filter((r) => r.kind === k).map((r) => r.ms))])), rows };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const outDir = resolve(o.out), dbFile = resolve(o.db);
  if (outDir === dbFile) throw new Error("--out must be a directory of its own");
  const db = new DatabaseSync(dbFile, { readOnly: true });
  db.exec("PRAGMA query_only = ON");
  const routed = o.route === "on" ? routedClient(clientOf(o), o.api) : null;
  const client = routed ? routed.client : await clientOf(o)();
  let report;
  try {
    if (o.job === "topics") report = await runTopics(client, topicItems(db, { ...o, mints: o.sameAs ? JSON.parse(readFileSync(o.sameAs, "utf8")).rows.map((r) => r.mint) : null }));
    else if (o.job === "pick") report = await runPick(client, pickItems(db, o.log, o));
    else if (o.job === "pair") report = await runPair(client, pairItems(o.log, { ...o, db: o.pairLines === "off" ? null : db }));
    else {
      const m = o.mixCounts, reqs = [];
      const tItems = topicItems(db, { n: m.topics * TOPICS_REASK_BATCH, until: o.until, seed: o.seed });
      for (let i = 0; i < tItems.length; i += TOPICS_REASK_BATCH) reqs.push({ kind: "topics", req: buildTopicsRequest({ coins: tItems.slice(i, i + TOPICS_REASK_BATCH).map((x) => x.d) }) });
      for (const it of pickItems(db, o.log, { n: m.pick, seed: o.seed })) reqs.push({ kind: "pick", req: buildPickRequest({ tag: it.tag, list: it.list }) });
      for (const it of pairItems(o.log, { n: m.pair, db })) reqs.push({ kind: "pair", req: buildPairRequest(it.args) });
      for (const req of dumpRequests(o.dump, o.coinReqs)) reqs.push({ kind: "coins", req });
      report = await runLoad(client, reqs, undefined, routed?.starts ?? null);
    }
  } finally { db.close(); }
  const head = { at: new Date().toISOString(), job: o.job, api: o.api, model: o.model, host: o.host, n: o.n, seed: o.seed, ...(o.api === "openai" && o.job !== "topics" ? { pairNote: o.pairNote } : null), ...(o.job === "load" ? { mix: o.mixCounts, coinReqs: o.dump ? o.coinReqs : 0, barMs: LOAD_BAR_MS, route: o.route } : null) };
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${o.job}-${o.api}.json`);
  writeFileSync(file, JSON.stringify({ ...head, ...report }, null, 1));
  const { rows, ...summary } = report;
  console.log(JSON.stringify({ ...head, ...summary }, null, 1));
  console.log(`rows: ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((e) => { console.error(`local-small-replay: ${e.message}`); process.exit(1); });
