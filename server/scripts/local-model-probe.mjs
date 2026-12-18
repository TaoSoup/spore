#!/usr/bin/env node
// Local model probe: a measurement tool the owner runs by hand. Question: how close does a model running on this PC
// (through Ollama) come to the careful Claude read on the same coins?
//
//   node scripts/local-model-probe.mjs --db <spore.sqlite> --ref <an earlier quorum.json> --out <dir>
//        [--model qwen3.5:9b] [--img-dir <the image cache directory>] [--host http://127.0.0.1:11434] [--num-ctx 16384]
//
// It re-runs scripts/quorum-probe.mjs on exactly the coins of the earlier run (--ref: its rows' mints, window end and
// length, so the same narratives are offered, rebuilt from the database as that run did), with every read (A, B, C)
// sent to the local model instead of Claude: A is the production quick read (batch prompt), B the plain first read,
// C the careful read with pictures. Each is then compared with the earlier run's C (the Claude careful read, the
// reference) by the same sameness the quorum uses. Nothing leaves the machine and nothing is paid: the local answers
// are marked local, so the engines charge them $0.
// The database is read only.
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runProbe } from "./quorum-probe.mjs";
import { titleKey } from "../lib/narrtags.mjs";
// the Ollama client is the tagger's own (lib/local-model.mjs, NARRATIVE_LOCAL)
import { ollamaClientFactory } from "../lib/local-model.mjs";
import { openaiClientFactory, parseSampling, DEFAULT_OPENAI_URL } from "../lib/local-openai.mjs";

// --api openai: the model behind an OpenAI-compatible server (llama-server, lib/local-openai.mjs) instead of Ollama;
// --sampling: its sampling (parseSampling: "qwen" or key=value,...; default temperature 0, as the Ollama client)
// --dump <file>: every request's coin numbers and the model's raw reply, one JSON line each (to see why coins go unanswered)
//
// Measurement harness (Dec 9, all off by default; without them the probe sends exactly what it sent before):
// --freeze <dump.jsonl> [--freeze-strict on]: each request is matched to the request recorded (by --dump) for the same read
//   and the same coins, and the recorded system, messages and output_config are sent instead of the rebuilt ones, so the
//   narratives, recalls and named things are the same in every run although the live database moves on. Unmatched
//   requests go as rebuilt and are counted (--freeze-strict on: an error).
// --replies-from <dump.jsonl>: no model at all; each request is answered with the recorded reply of its matching record
//   (the reply as the recording client handed it to the tagger: long keys, numbered coins). To check the harness offline.
// --coins <json array of mints>: one more scored coin set; --labels <json {mint: {kind, id?, title?}}>: also scored
//   against these labels (blind judges; "split" labels left out).
// --qwen-text on|off, --order answer|evidence, --keep-none-line on|off, --qwen-pictures on|off: lib/local-openai.mjs toOpenAI's Qwen-only
//   options, passed through. With --tune on, --compact/--lean/--trim/--same-new override TUNE only when given.
// --thinking <tokens>: let Qwen think first, with that many extra max_tokens (toOpenAI thinking; 0 = off, the default).
const FLAGS = { "--thinking": "thinking", "--db": "db", "--ref": "ref", "--out": "out", "--model": "model", "--img-dir": "imgDir", "--host": "host", "--num-ctx": "numCtx", "--api": "api", "--sampling": "sampling", "--dump": "dump", "--compact": "compact", "--lean": "lean", "--trim": "trim", "--ids": "ids", "--same-new": "sameNew", "--tune": "tune", "--shape": "shape", "--freeze": "freeze", "--freeze-strict": "freezeStrict", "--replies-from": "repliesFrom", "--coins": "coins", "--labels": "labels", "--qwen-text": "qwenText", "--order": "order", "--keep-none-line": "keepNoneLine", "--qwen-pictures": "qwenPictures" };

/** The text of a request's first user message (image blocks add nothing). */
export function reqUserText(req) {
  const c = req?.messages?.[0]?.content;
  return typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? "").join("") : "";
}
const reqSystemText = (req) => String(Array.isArray(req?.system) ? req.system.map((b) => b?.text ?? "").join("") : req?.system ?? "");
/** The request's `<coins>...</coins>` block (to the end of the text when it is not closed), or null. */
export function coinsBlock(text) {
  const i = text.lastIndexOf("<coins>");
  if (i < 0) return null;
  const j = text.indexOf("</coins>", i);
  return text.slice(i, j < 0 ? text.length : j + 8);
}
/**
 * The coins of a `<coins>` block, one per coin, in order: `name` its name|symbol (the loose match: a coin's facts may
 * have moved on) and `line` the coin's whole line without its number n (which coin of that name it is).
 */
export function coinEntries(block) {
  const out = [];
  for (const line of String(block ?? "").split("\n")) {
    const t = line.trim().replace(/,$/, "");
    if (!t.startsWith("{")) continue;
    try {
      const { n, ...rest } = JSON.parse(t);
      out.push({ name: `${rest.name ?? ""}|${rest.symbol ?? ""}`, line: JSON.stringify(rest) });
    } catch { out.push({ name: t.slice(0, 120), line: t }); }
  }
  return out;
}
/** The coins of a `<coins>` block as name|symbol, one per coin, in order. */
export function coinNames(block) {
  return coinEntries(block).map((c) => c.name).join("\n");
}
/** What kind of read a request is, without its system text: the model and the blocks its user text carries. */
export function readShape(req) {
  const t = reqUserText(req);
  const tags = [...new Set([...t.matchAll(/^<([a-z_]+)>/gm)].map((m) => m[1]))].join(",");
  return `${req?.model ?? ""}#${tags}#${req?.output_config?.format?.schema?.properties?.group ? "group" : ""}`;
}
/** The lines of a request's `<name>` block (narratives: "id | theme | title [kind]"; things: "id | kind | name"), sorted. */
export function blockLines(req, name) {
  const t = reqUserText(req), i = t.indexOf(`<${name}>`);
  if (i < 0) return "";
  const j = t.indexOf(`</${name}>`, i);
  return t.slice(i + name.length + 2, j < 0 ? t.length : j).split("\n").map((l) => l.trim()).filter(Boolean).sort().join("\n");
}
/** The narrative ids a request offers (its `<narratives>` block, recalled [older] stories included). */
export function narrIds(req) {
  return new Set([...blockLines(req, "narratives").matchAll(/^(\d+) \| /gm)].map((m) => Number(m[1])));
}
/** The records of a --dump file (only those carrying the request). */
export function loadDump(file) {
  return readFileSync(resolve(file), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((r) => r && r.req);
}
/**
 * The recorded requests of a dump, matched to the requests of a run: "exact" (the same system text and the same
 * `<coins>` block), "shape" (the same read by model and blocks, the same `<coins>` block, another system text), or
 * "loose" (the same read, the same coins by name and symbol in the same order). Each record answers once, in order;
 * when all records of a key are used the last is used again (`reused`).
 * A record carries no mints, and copycat coins share a name and symbol, so a loose match is refused (`ambiguous`,
 * then unmatched) when the request names a coin twice, or when a name of it stands in the records of that read for
 * more than one coin (differing coin lines): the record could be another copy's, whose text would go out under this
 * coin's number. A copy that was never recorded beside the recorded one can still match it loosely (no mint to tell).
 */
export class RecordedRequests {
  constructor(records) {
    this.records = records;
    this.used = new Set();
    // narrDrift / thingsDrift: matched requests whose rebuilt <narratives> / <things> differ from the record's (the live
    // database moved on); lostAnswers (freeze only): reply answers naming a recorded story the rebuilt request did not
    // offer, which the tagger's readReply drops (the engine checks against its own rebuilt list): those coins go unanswered
    this.stats = { requests: 0, exact: 0, shape: 0, loose: 0, unmatched: 0, ambiguous: 0, reused: 0, narrDrift: 0, thingsDrift: 0, lostAnswers: 0 };
    this.maps = { exact: new Map(), shape: new Map(), loose: new Map() };
    // read shape + name|symbol -> the distinct coin lines recorded under it (more than one: copies of one name)
    this.nameLines = new Map();
    records.forEach((r, i) => {
      for (const [how, k] of Object.entries(this.keys(r.req))) { const m = this.maps[how]; if (!m.has(k)) m.set(k, []); m.get(k).push(i); }
      const shape = readShape(r.req);
      for (const c of coinEntries(coinsBlock(reqUserText(r.req)) ?? "")) {
        const k = `${shape}\u0000${c.name}`;
        if (!this.nameLines.has(k)) this.nameLines.set(k, new Set());
        this.nameLines.get(k).add(c.line);
      }
    });
  }
  /** Whether a loose match of this request could pick another coin of the same name (see the class note). */
  looseAmbiguous(req) {
    const shape = readShape(req), names = coinEntries(coinsBlock(reqUserText(req)) ?? "").map((c) => c.name);
    if (new Set(names).size !== names.length) return true;
    return names.some((n) => (this.nameLines.get(`${shape}\u0000${n}`)?.size ?? 0) > 1);
  }
  keys(req) {
    const block = coinsBlock(reqUserText(req)) ?? "", shape = readShape(req);
    return { exact: `${reqSystemText(req)}\u0000${block}`, shape: `${shape}\u0000${block}`, loose: `${shape}\u0000${coinNames(block)}` };
  }
  /** The matching record and how it matched, or null (counted). */
  match(req) {
    this.stats.requests++;
    const keys = this.keys(req);
    for (const how of ["exact", "shape", "loose"]) {
      const list = this.maps[how].get(keys[how]);
      if (!list) continue;
      if (how === "loose" && this.looseAmbiguous(req)) { this.stats.ambiguous++; break; }
      let i = list.find((x) => !this.used.has(x));
      if (i == null) { i = list[list.length - 1]; this.stats.reused++; }
      this.used.add(i);
      this.stats[how]++;
      const rec = this.records[i];
      if (blockLines(rec.req, "narratives") !== blockLines(req, "narratives")) this.stats.narrDrift++;
      if (blockLines(rec.req, "things") !== blockLines(req, "things")) this.stats.thingsDrift++;
      return { rec, how, index: i };
    }
    this.stats.unmatched++;
    return null;
  }
  summary() { return { ...this.stats, records: this.records.length, recordsUnused: this.records.length - this.used.size }; }
}
/** A client whose requests go out frozen: the recorded system, messages and output_config of the matching record. */
export function freezeClient(factory, book, { strict = false } = {}) {
  return async () => {
    const c = await factory();
    return { ...c, messages: { ...c.messages, create: async (req, opts) => {
      const m = book.match(req);
      if (!m) {
        if (strict) { const e = new Error("--freeze-strict: a request has no recorded match"); e.status = 400; book.strictFailed = true; throw e; }
        return c.messages.create(req, opts);
      }
      const r = m.rec.req;
      const res = await c.messages.create({ ...req, system: r.system, messages: r.messages, ...(r.output_config ? { output_config: r.output_config } : null) }, opts);
      book.stats.lostAnswers += lostAnswers(res?.content?.[0]?.text, narrIds(req), narrIds(r));
      return res;
    } } };
  };
}
/** How many answers of a reply name a story the sent (recorded) request offered but the rebuilt one did not (the tagger drops them). */
export function lostAnswers(text, offered, sent) {
  let body;
  try { body = JSON.parse(String(text ?? "")); } catch { return 0; }
  return Array.isArray(body?.coins) ? body.coins.filter((e) => e?.kind === "existing" && Number.isInteger(e.id) && sent.has(e.id) && !offered.has(e.id)).length : 0;
}
/** A client that asks no model: each request gets the recorded reply of its matching record (an unmatched one: no coins answered). */
export function repliesClient(book, { model = "replay" } = {}) {
  return async () => ({ messages: { create: async (req) => {
    const m = book.match(req);
    const r = m?.rec;
    return { model, local: true, stop_reason: r?.stop ?? "end_turn", usage: { input_tokens: Number(r?.in) || 0, output_tokens: Number(r?.out) || 0 }, content: [{ type: "text", text: r ? String(r.reply ?? "") : '{"coins":[]}' }], timing: { totalMs: r?.serverMs ?? r?.wallMs ?? 0 } };
  } } });
}
/**
 * The options for lib/local-openai.mjs openaiClientFactory. Without --tune the single switches as before; with it, a
 * single switch only when given (TUNE gives the rest). The Qwen-only options only when given.
 */
export function openaiOptions(o) {
  const given = o.given ?? new Set();
  const tuned = o.tune === "on";
  const opt = {};
  const put = (k, v) => { if (!tuned || given.has(k)) opt[k] = v; };
  put("compact", o.compact === "on");
  put("lean", o.lean === "on");
  put("trim", o.trim === "on" ? true : o.trim === "fields" ? "fields" : false);
  put("sameNew", o.sameNew === "on");
  if (given.has("qwenText")) opt.qwenText = o.qwenText === "on";
  if (given.has("order")) opt.order = o.order;
  if (given.has("keepNoneLine")) opt.keepNoneLine = o.keepNoneLine === "on";
  if (given.has("qwenPictures")) opt.qwenPictures = o.qwenPictures === "on";
  const thinking = Number(o.thinking ?? 0);
  if (!Number.isInteger(thinking) || thinking < 0) throw new Error("--thinking must be a whole number of tokens");
  return { host: o.host, model: o.model, numCtx: o.numCtx, timeoutMs: 15 * 60_000, sampling: parseSampling(o.sampling), tune: tuned, ...opt, ids: o.ids === "on", ...(thinking > 0 ? { thinking } : {}) };
}
export function clientFor(o) {
  const replies = o.repliesFrom ? new RecordedRequests(loadDump(o.repliesFrom)) : null;
  const frozen = o.freeze ? new RecordedRequests(loadDump(o.freeze)) : null;
  const stats = {}; // the OpenAI client counts here (thinkingLeaks, qwenTextMisses)
  const base = replies ? repliesClient(replies, { model: o.model })
    : o.api === "openai"
      ? openaiClientFactory({ ...openaiOptions(o), stats })
      : ollamaClientFactory({ host: o.host, model: o.model, numCtx: o.numCtx, timeoutMs: 15 * 60_000, keepAlive: "30m" });
  const dumped = !o.dump ? base : async () => {
    const c = await base();
    return { messages: { create: async (req, opts) => {
      const t0 = Date.now();
      const res = await c.messages.create(req, opts);
      const wallMs = Date.now() - t0;
      const user = typeof req.messages[0].content === "string" ? req.messages[0].content : req.messages[0].content.map((b) => b?.text ?? "").join("");
      const ns = [...user.matchAll(/"n":\s*(\d+)/g)].map((m) => Number(m[1]));
      appendFileSync(o.dump, JSON.stringify({ system: String(Array.isArray(req.system) ? req.system.map((b) => b.text).join("") : req.system ?? "").slice(0, 80), max_tokens: req.max_tokens, ns, stop: res.stop_reason, in: res.usage?.input_tokens, out: res.usage?.output_tokens, wallMs, serverMs: res.timing?.totalMs ?? null, reply: res.content?.[0]?.text ?? "", req }) + "\n");
      return res;
    } } };
  };
  const f = frozen ? freezeClient(dumped, frozen, { strict: o.freezeStrict === "on" }) : dumped;
  f.harness = { frozen, replies, stats };
  return f;
}
export function parseArgs(argv) {
  const o = { model: "qwen3.5:9b", host: "http://127.0.0.1:11434", numCtx: 16384, api: "ollama", sampling: "", compact: "off", lean: "off", trim: "off", ids: "off", sameNew: "off", tune: "off", shape: "plain", freezeStrict: "off", qwenText: "off", order: "answer", keepNoneLine: "off", qwenPictures: "off" };
  const given = new Set();
  for (let i = 0; i < argv.length; i++) {
    const k = FLAGS[argv[i]];
    if (!k) throw new Error(`unknown option ${String(argv[i]).slice(0, 40)}`);
    const v = argv[++i];
    if (v == null || v === "") throw new Error(`${argv[i - 1]} needs a value`);
    o[k] = k === "numCtx" ? Number(v) : v;
    given.add(k);
  }
  Object.defineProperty(o, "given", { value: given, enumerable: false });
  for (const k of ["db", "ref", "out"]) if (!o[k]) throw new Error(`--${k} is required`);
  if (!["ollama", "openai"].includes(o.api)) throw new Error("--api must be ollama or openai");
  // --tune on: the switch's client settings (lib/local-openai.mjs TUNE, NARRATIVE_LOCAL_TUNE=on), over the single ones
  if (!["on", "off"].includes(o.tune)) throw new Error("--tune must be on or off");
  if (o.tune === "on" && o.api !== "openai") throw new Error("--tune on needs --api openai");
  // --shape live: the requests as the live tagger sends them (recall + kind, topic tags, named things); plain: as before
  if (!["plain", "live"].includes(o.shape)) throw new Error("--shape must be plain or live");
  for (const [k, flag] of [["freezeStrict", "--freeze-strict"], ["qwenText", "--qwen-text"], ["keepNoneLine", "--keep-none-line"], ["qwenPictures", "--qwen-pictures"]]) if (!["on", "off"].includes(o[k])) throw new Error(`${flag} must be on or off`);
  if (!["answer", "evidence"].includes(o.order)) throw new Error("--order must be answer or evidence");
  for (const [k, flag] of [["qwenText", "--qwen-text"], ["order", "--order"], ["keepNoneLine", "--keep-none-line"], ["qwenPictures", "--qwen-pictures"]]) if (given.has(k) && o.api !== "openai") throw new Error(`${flag} needs --api openai`);
  if (given.has("freezeStrict") && !o.freeze) throw new Error("--freeze-strict needs --freeze");
  // the OpenAI-compatible server's own defaults when not given (never Ollama's port: Ollama answers /v1 too and would
  // be measured instead, silently)
  if (o.api === "openai") {
    if (!argv.some((a) => a === "--host" || a.startsWith("--host="))) o.host = DEFAULT_OPENAI_URL;
    if (!argv.some((a) => a === "--model" || a.startsWith("--model="))) o.model = "qwen4-35b-a3b";
  }
  parseSampling(o.sampling);
  return o;
}

/** Whether two report outcomes (`{ kind, id }`, `{ kind, key, title }`, `{ kind: "none" }`) give the same answer. */
export function same(a, b) {
  if (!a || !b) return null;
  if (a.kind !== b.kind) return false;
  if (a.kind === "none") return true;
  if (a.kind === "existing") return a.id === b.id;
  return (a.key ?? titleKey(a.title ?? "")) === (b.key ?? titleKey(b.title ?? ""));
}

/**
 * Each read of a run against the reference rows' C (or `truth`). Per read: `agree`/`n` over the answered coins only
 * (the figure the probe always gave: an unanswered coin is left out, which flatters a model that leaves hard coins out),
 * `strict` over every reference coin (unanswered = wrong: the headline), `unanswered`, and `byRef` the same split by the
 * reference's own answer, "none" against filed (existing or new).
 */
export function compare(refRows, newRows, { truth = (r) => r.C } = {}) {
  const byMint = new Map(newRows.map((r) => [r.mint, r]));
  const read = () => ({ agree: 0, n: 0, coins: 0, unanswered: 0, strict: { agree: 0, n: 0 }, byRef: { none: { agree: 0, answered: 0, coins: 0 }, filed: { agree: 0, answered: 0, coins: 0 } } });
  const out = { coins: 0, refNone: 0, refFiled: 0, A: read(), B: read(), C: read(), haikuA: { agree: 0, n: 0 }, split: {} };
  const bump = (s, ok) => { if (ok == null) return; s.n++; if (ok) s.agree++; };
  const score = (s, ok, side) => {
    s.coins++; s.strict.n++; side.coins++;
    if (ok == null) { s.unanswered++; return; }
    s.n++; side.answered++;
    if (ok) { s.agree++; s.strict.agree++; side.agree++; }
  };
  for (const r of refRows) {
    const t = truth(r);
    if (!t) continue;
    const n = byMint.get(r.mint) ?? null;
    out.coins++;
    const side = t.kind === "none" ? "none" : "filed";
    if (side === "none") out.refNone++; else out.refFiled++;
    for (const k of ["A", "B", "C"]) score(out[k], same(n?.[k], t), out[k].byRef[side]);
    bump(out.haikuA, same(r.A, t));
    if (!n) continue;
    const key = r.stratum ?? "all";
    const s = (out.split[key] ??= { A: { agree: 0, n: 0 }, C: { agree: 0, n: 0 }, haikuA: { agree: 0, n: 0 } });
    bump(s.A, same(n.A, t)); bump(s.C, same(n.C, t)); bump(s.haikuA, same(r.A, t));
  }
  return out;
}

/** A judges' label as a report outcome (`split` and unknown kinds: null, left out). */
export function labelOutcome(l) {
  if (!l || typeof l !== "object") return null;
  if (l.kind === "none") return { kind: "none" };
  if (l.kind === "existing" && Number.isInteger(l.id)) return { kind: "existing", id: l.id };
  if (l.kind === "new" && typeof l.title === "string" && l.title.trim()) return { kind: "new", title: l.title };
  return null;
}

/**
 * The scored coin sets: `fair` (as always: coins whose reference names a narrative this run did not offer are left out),
 * `all` (every reference coin), `coins` (the --coins mints), and with --labels `labels` (every labelled reference coin,
 * against the labels) and `labelsCoins` (those of the --coins mints).
 */
export function scoreSets(ref, report, { coins = null, labels = null } = {}) {
  const offered = new Set(report.offeredIds ?? []);
  const fair = ref.rows.filter((r) => !(r.C?.kind === "existing" && !offered.has(r.C.id)));
  const sets = { fair: compare(fair, report.rows), all: compare(ref.rows, report.rows) };
  sets.fair.leftOutNotOffered = ref.rows.length - fair.length;
  const inCoins = coins ? new Set(coins) : null;
  if (inCoins) { sets.coins = compare(ref.rows.filter((r) => inCoins.has(r.mint)), report.rows); sets.coins.listed = inCoins.size; }
  if (labels) {
    const truth = (r) => labelOutcome(labels[r.mint]);
    sets.labels = compare(ref.rows, report.rows, { truth });
    sets.labels.splitLeftOut = ref.rows.filter((r) => labels[r.mint]?.kind === "split").length;
    if (inCoins) sets.labelsCoins = compare(ref.rows.filter((r) => inCoins.has(r.mint)), report.rows, { truth });
  }
  return sets;
}

const pc = (a, n) => (n ? `${((a / n) * 100).toFixed(1)} (${a}/${n})` : "-");
/** The markdown table of one scored set. */
export function setLines(title, c) {
  return [
    `### ${title}: ${c.coins} coins (reference none ${c.refNone}, filed ${c.refFiled})`,
    "",
    "| read | strict (unanswered = wrong) | answered only | unanswered | ref none, strict | ref filed, strict |",
    "|---|---|---|---|---|---|",
    ...[["A", "quick (batch prompt)"], ["B", "plain first read"], ["C", "careful"]].map(([k, name]) => {
      const s = c[k];
      return `| ${k} ${name} | ${pc(s.strict.agree, s.strict.n)} | ${pc(s.agree, s.n)} | ${s.unanswered} | ${pc(s.byRef.none.agree, s.byRef.none.coins)} | ${pc(s.byRef.filed.agree, s.byRef.filed.coins)} |`;
    }),
    "",
  ];
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const ref = JSON.parse(readFileSync(resolve(o.ref), "utf8"));
  const coins = o.coins ? JSON.parse(readFileSync(resolve(o.coins), "utf8")) : null;
  if (coins && !Array.isArray(coins)) throw new Error("--coins must be a JSON array of mints");
  const labels = o.labels ? JSON.parse(readFileSync(resolve(o.labels), "utf8")) : null;
  if (labels && (typeof labels !== "object" || Array.isArray(labels))) throw new Error("--labels must be a JSON object of mint -> label");
  const mints = ref.rows.map((r) => r.mint);
  const started = Date.now();
  const factory = clientFor(o);
  const report = await runProbe(
    { db: o.db, out: o.out, mints, until: ref.windowEnd, sinceHours: ref.sinceHours, seed: ref.seed, imgDir: o.imgDir, bAngle: "isolated", maxUsd: 1e6, perMin: 1e6, ...(o.shape === "live" ? { live: true, cont: true, topics: true, refs: true } : null), quickModel: "claude-haiku-5-5", carefulModel: "claude-sonnet-5-5" },
    { clientFactory: factory },
  );
  const { frozen, replies, stats } = factory.harness;
  const sets = scoreSets(ref, report, { coins, labels });
  const cmp = sets.fair;
  const pct = (s) => (s.n ? `${((s.agree / s.n) * 100).toFixed(1)} % (${s.agree}/${s.n})` : "-");
  const strictPct = (s) => pct(s.strict);
  const opts = o.api === "openai" && !o.repliesFrom ? openaiOptions(o) : null;
  const shown = opts ? Object.fromEntries(Object.entries(opts).filter(([k]) => !["host", "model", "numCtx", "timeoutMs"].includes(k))) : null;
  const book = (b) => { const s = b.summary(); return `${s.requests} requests: ${s.exact} exact, ${s.shape} same read and coins (other system text), ${s.loose} same coin names only, ${s.unmatched} unmatched (${s.ambiguous} of them refused a loose match: a coin name stands for more than one recorded coin); ${s.reused} reused a record; rebuilt request differs from the record in <narratives> ${s.narrDrift}, in <things> ${s.thingsDrift} (the database moved on; the record's are sent)${b === frozen ? `; ${s.lostAnswers} answers named a recorded story the rebuilt request did not offer (dropped by the tagger: unanswered)` : ""}; ${s.recordsUnused} of ${s.records} records unused`; };
  const lines = [
    `# Local model probe: ${o.model}${o.api === "openai" ? ` (OpenAI-compatible server, sampling ${JSON.stringify(parseSampling(o.sampling))})` : ""}`,
    "",
    ...(shown ? [`- client: ${JSON.stringify(shown)}; shape ${o.shape}; client counts ${JSON.stringify(stats)}`] : [`- shape ${o.shape}`]),
    ...(frozen ? [`- frozen requests (${o.freeze}): ${book(frozen)}`] : []),
    ...(replies ? [`- replies from a dump, no model (${o.repliesFrom}): ${book(replies)}`] : []),
    `- coins: ${cmp.coins} of the earlier run's ${ref.rows.length} (${cmp.leftOutNotOffered} left out: the reference named a narrative this run did not offer); reference: that run's careful Claude read (${ref.reads?.C?.model ?? "C"})`,
    `- run time: ${Math.round((Date.now() - started) / 60000)} min; stopped: ${report.stopped ?? "no"}; requests A ${report.reads.A.requests}, B ${report.reads.B.requests}, C ${report.reads.C.requests}; unusable replies A ${report.reads.A.malformed}, B ${report.reads.B.malformed}, C ${report.reads.C.malformed}; coins without an answer A ${report.reads.A.missed}, C ${report.reads.C.missed}`,
    `- same answer as the Claude careful read, fair set, strict (an unanswered coin counts as wrong):`,
    `  - ${o.model} quick read (production batch prompt): ${strictPct(cmp.A)}; answered only ${pct(cmp.A)}`,
    `  - ${o.model} plain first read: ${strictPct(cmp.B)}; answered only ${pct(cmp.B)}`,
    `  - ${o.model} careful read with pictures: ${strictPct(cmp.C)}; answered only ${pct(cmp.C)}`,
    `  - for comparison, Claude Haiku 5.5 quick read in the earlier run: ${pct(cmp.haikuA)}`,
    ...Object.entries(cmp.split).map(([k, s]) => `- stored ${k} (answered only): local quick ${pct(s.A)}, local careful ${pct(s.C)}, Haiku quick ${pct(s.haikuA)}`),
    "",
    "## Coin sets",
    "",
    ...setLines("fair (reference narrative offered)", sets.fair),
    ...setLines("all reference coins", sets.all),
    ...(sets.coins ? setLines(`--coins ${o.coins} (${sets.coins.listed} listed)`, sets.coins) : []),
    ...(sets.labels ? setLines(`against --labels ${o.labels} (${sets.labels.splitLeftOut} split left out)`, sets.labels) : []),
    ...(sets.labelsCoins ? setLines("against --labels, --coins mints", sets.labelsCoins) : []),
  ];
  mkdirSync(resolve(o.out), { recursive: true });
  writeFileSync(join(resolve(o.out), "local.json"), JSON.stringify({ model: o.model, compare: cmp, sets, client: shown, clientStats: stats, freeze: frozen?.summary() ?? null, replies: replies?.summary() ?? null, reads: report.reads, stopped: report.stopped }, null, 1));
  writeFileSync(join(resolve(o.out), "local.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
  if (frozen?.strictFailed || (o.freezeStrict === "on" && frozen?.stats.unmatched)) throw new Error(`--freeze-strict: ${frozen.stats.unmatched} requests had no recorded match`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(`local-model-probe: ${e.message}`); process.exit(1); });
