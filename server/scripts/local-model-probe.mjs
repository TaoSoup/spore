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
// reference) by the same sameness the quorum uses. Nothing leaves the machine and nothing is paid; the dollar figures
// the probe prints for this run are Claude's prices for the same tokens and mean nothing here.
// The database is read only.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runProbe } from "./quorum-probe.mjs";
import { titleKey } from "../lib/narrtags.mjs";

const FLAGS = { "--db": "db", "--ref": "ref", "--out": "out", "--model": "model", "--img-dir": "imgDir", "--host": "host", "--num-ctx": "numCtx" };
export function parseArgs(argv) {
  const o = { model: "qwen3.5:9b", host: "http://127.0.0.1:11434", numCtx: 16384 };
  for (let i = 0; i < argv.length; i++) {
    const k = FLAGS[argv[i]];
    if (!k) throw new Error(`unknown option ${String(argv[i]).slice(0, 40)}`);
    const v = argv[++i];
    if (v == null || v === "") throw new Error(`${argv[i - 1]} needs a value`);
    o[k] = k === "numCtx" ? Number(v) : v;
  }
  for (const k of ["db", "ref", "out"]) if (!o[k]) throw new Error(`--${k} is required`);
  return o;
}

/** The Anthropic request as Ollama /api/chat messages: the system text, the coins' text, each picture in its own turn after its "Picture of coin n=" line, the closing line. */
export function toOllama(req, { model, numCtx }) {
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
    model, messages, stream: false, think: false, keep_alive: "30m",
    format: req.output_config?.format?.schema ?? "json",
    options: { temperature: 0, num_ctx: numCtx, num_predict: req.max_tokens },
  };
}

/** A client in the Anthropic SDK's shape (messages.create) that asks the local Ollama server. */
export const ollamaClientFactory = ({ host, model, numCtx, fetchFn = fetch }) => async () => ({
  messages: {
    create: async (req, opts = {}) => {
      let res;
      try {
        res = await fetchFn(`${host}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(toOllama(req, { model, numCtx })), signal: opts.signal ?? AbortSignal.timeout(15 * 60_000) });
      } catch (e) { throw Object.assign(new Error("ollama unreachable"), { name: e?.name === "TimeoutError" ? "TimeoutError" : "NetworkError" }); }
      if (!res.ok) throw Object.assign(new Error(`ollama ${res.status}`), { status: res.status === 404 ? 404 : res.status >= 500 ? 500 : 400 });
      const j = await res.json();
      return {
        stop_reason: j.done_reason === "length" ? "max_tokens" : "end_turn",
        usage: { input_tokens: Number(j.prompt_eval_count) || 0, output_tokens: Number(j.eval_count) || 0 },
        content: [{ type: "text", text: j.message?.content ?? "" }],
        timing: { totalMs: (Number(j.total_duration) || 0) / 1e6 },
      };
    },
  },
});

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
    { db: o.db, out: o.out, mints, until: ref.windowEnd, sinceHours: ref.sinceHours, seed: ref.seed, imgDir: o.imgDir, bAngle: "isolated", maxUsd: 1e6, perMin: 1e6, quickModel: "claude-haiku-5-5", carefulModel: "claude-sonnet-5-5" },
    { clientFactory: ollamaClientFactory({ host: o.host, model: o.model, numCtx: o.numCtx }) },
  );
  // fairness: a reference answer naming a narrative this run did not offer cannot be matched; such coins are left out
  const offered = new Set(report.offeredIds ?? []);
  const fair = ref.rows.filter((r) => !(r.C?.kind === "existing" && !offered.has(r.C.id)));
  const cmp = compare(fair, report.rows);
  cmp.leftOutNotOffered = ref.rows.length - fair.length;
  const pct = (s) => (s.n ? `${((s.agree / s.n) * 100).toFixed(1)} % (${s.agree}/${s.n})` : "-");
  const lines = [
    `# Local model probe: ${o.model}`,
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
