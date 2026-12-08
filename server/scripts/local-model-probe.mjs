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
const FLAGS = { "--db": "db", "--ref": "ref", "--out": "out", "--model": "model", "--img-dir": "imgDir", "--host": "host", "--num-ctx": "numCtx", "--api": "api", "--sampling": "sampling", "--dump": "dump", "--compact": "compact", "--lean": "lean", "--trim": "trim", "--ids": "ids", "--same-new": "sameNew", "--tune": "tune", "--shape": "shape" };
export function clientFor(o) {
  const base = o.api === "openai"
    ? openaiClientFactory({ host: o.host, model: o.model, numCtx: o.numCtx, timeoutMs: 15 * 60_000, sampling: parseSampling(o.sampling), tune: o.tune === "on", compact: o.compact === "on", lean: o.lean === "on", trim: o.trim === "on" ? true : o.trim === "fields" ? "fields" : false, ids: o.ids === "on", sameNew: o.sameNew === "on" })
    : ollamaClientFactory({ host: o.host, model: o.model, numCtx: o.numCtx, timeoutMs: 15 * 60_000, keepAlive: "30m" });
  if (!o.dump) return base;
  return async () => {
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
}
export function parseArgs(argv) {
  const o = { model: "qwen3.5:9b", host: "http://127.0.0.1:11434", numCtx: 16384, api: "ollama", sampling: "", compact: "off", lean: "off", trim: "off", ids: "off", sameNew: "off", tune: "off", shape: "plain" };
  for (let i = 0; i < argv.length; i++) {
    const k = FLAGS[argv[i]];
    if (!k) throw new Error(`unknown option ${String(argv[i]).slice(0, 40)}`);
    const v = argv[++i];
    if (v == null || v === "") throw new Error(`${argv[i - 1]} needs a value`);
    o[k] = k === "numCtx" ? Number(v) : v;
  }
  for (const k of ["db", "ref", "out"]) if (!o[k]) throw new Error(`--${k} is required`);
  if (!["ollama", "openai"].includes(o.api)) throw new Error("--api must be ollama or openai");
  // --tune on: the switch's client settings (lib/local-openai.mjs TUNE, NARRATIVE_LOCAL_TUNE=on), over the single ones
  if (!["on", "off"].includes(o.tune)) throw new Error("--tune must be on or off");
  if (o.tune === "on" && o.api !== "openai") throw new Error("--tune on needs --api openai");
  // --shape live: the requests as the live tagger sends them (recall + kind, topic tags, named things); plain: as before
  if (!["plain", "live"].includes(o.shape)) throw new Error("--shape must be plain or live");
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

export function compare(refRows, newRows) {
  const byMint = new Map(newRows.map((r) => [r.mint, r]));
  const out = { coins: 0, A: { agree: 0, n: 0 }, B: { agree: 0, n: 0 }, C: { agree: 0, n: 0 }, haikuA: { agree: 0, n: 0 }, split: {} };
  const bump = (s, ok) => { if (ok == null) return; s.n++; if (ok) s.agree++; };
  for (const r of refRows) {
    const n = byMint.get(r.mint);
    if (!n || !r.C) continue;
    out.coins++;
    bump(out.A, same(n.A, r.C)); bump(out.B, same(n.B, r.C)); bump(out.C, same(n.C, r.C)); bump(out.haikuA, same(r.A, r.C));
    const key = r.stratum ?? "all";
    const s = (out.split[key] ??= { A: { agree: 0, n: 0 }, C: { agree: 0, n: 0 }, haikuA: { agree: 0, n: 0 } });
    bump(s.A, same(n.A, r.C)); bump(s.C, same(n.C, r.C)); bump(s.haikuA, same(r.A, r.C));
  }
  return out;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const ref = JSON.parse(readFileSync(resolve(o.ref), "utf8"));
  const mints = ref.rows.map((r) => r.mint);
  const started = Date.now();
  const report = await runProbe(
    { db: o.db, out: o.out, mints, until: ref.windowEnd, sinceHours: ref.sinceHours, seed: ref.seed, imgDir: o.imgDir, bAngle: "isolated", maxUsd: 1e6, perMin: 1e6, ...(o.shape === "live" ? { live: true, cont: true, topics: true, refs: true } : null), quickModel: "claude-haiku-5-5", carefulModel: "claude-sonnet-5-5" },
    { clientFactory: clientFor(o) },
  );
  // fairness: a reference answer naming a narrative this run did not offer cannot be matched; such coins are left out
  const offered = new Set(report.offeredIds ?? []);
  const fair = ref.rows.filter((r) => !(r.C?.kind === "existing" && !offered.has(r.C.id)));
  const cmp = compare(fair, report.rows);
  cmp.leftOutNotOffered = ref.rows.length - fair.length;
  const pct = (s) => (s.n ? `${((s.agree / s.n) * 100).toFixed(1)} % (${s.agree}/${s.n})` : "-");
  const lines = [
    `# Local model probe: ${o.model}${o.api === "openai" ? ` (OpenAI-compatible server, sampling ${JSON.stringify(parseSampling(o.sampling))})` : ""}`,
    "",
    `- coins: ${cmp.coins} of the earlier run's ${ref.rows.length} (${cmp.leftOutNotOffered} left out: the reference named a narrative this run did not offer); reference: that run's careful Claude read (${ref.reads?.C?.model ?? "C"})`,
    `- run time: ${Math.round((Date.now() - started) / 60000)} min; stopped: ${report.stopped ?? "no"}; requests A ${report.reads.A.requests}, B ${report.reads.B.requests}, C ${report.reads.C.requests}; unusable replies A ${report.reads.A.malformed}, B ${report.reads.B.malformed}, C ${report.reads.C.malformed}; coins without an answer A ${report.reads.A.missed}, C ${report.reads.C.missed}`,
    `- same answer as the Claude careful read:`,
    `  - ${o.model} quick read (production batch prompt): ${pct(cmp.A)}`,
    `  - ${o.model} plain first read: ${pct(cmp.B)}`,
    `  - ${o.model} careful read with pictures: ${pct(cmp.C)}`,
    `  - for comparison, Claude Haiku 5.5 quick read in the earlier run: ${pct(cmp.haikuA)}`,
    ...Object.entries(cmp.split).map(([k, s]) => `- stored ${k}: local quick ${pct(s.A)}, local careful ${pct(s.C)}, Haiku quick ${pct(s.haikuA)}`),
  ];
  mkdirSync(resolve(o.out), { recursive: true });
  writeFileSync(join(resolve(o.out), "local.json"), JSON.stringify({ model: o.model, compare: cmp, reads: report.reads, stopped: report.stopped }, null, 1));
  writeFileSync(join(resolve(o.out), "local.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(`local-model-probe: ${e.message}`); process.exit(1); });
