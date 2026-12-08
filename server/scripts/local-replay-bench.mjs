// Replays captured probe requests (a --dump file with `req`) against llama-server and times them.
// node scripts/local-replay-bench.mjs <dump.jsonl> <label> [--compact] [--lean] [--trim | --trim-fields] [--ids] [--same-new] [--conc N] [--pick quick|careful|mix] [--n N] [--log results.jsonl]
// Prints one JSON line: wall seconds, per-coin seconds, output tokens, gen tok/s, and how many coin answers are the same
// as the dump's own replies (kind, id, title) - the baseline run.
import { readFileSync, appendFileSync } from "node:fs";
import { openaiClientFactory } from "../lib/local-openai.mjs";

const [file, label, ...rest] = process.argv.slice(2);
const flag = (k, d) => { const i = rest.indexOf(k); return i < 0 ? d : rest[i + 1] ?? true; };
const compact = rest.includes("--compact"), lean = rest.includes("--lean"), trim = rest.includes("--trim-fields") ? "fields" : rest.includes("--trim"), ids = rest.includes("--ids"), sameNew = rest.includes("--same-new"), conc = Number(flag("--conc", 1)), pick = flag("--pick", "mix"), n = Number(flag("--n", 12));
const all = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
// the mix: quick (3296) and careful (1664) requests in the run's own proportion, the first n
const want = (x) => (pick === "quick" ? x.max_tokens === 3296 : pick === "careful" ? x.max_tokens === 1664 : x.max_tokens === 3296 || x.max_tokens === 1664);
const items = all.filter(want).slice(0, n);
const stats = {};
const client = await openaiClientFactory({ host: "http://127.0.0.1:8090", model: "qwen4-35b-a3b", compact, lean, trim, ids, sameNew, timeoutMs: 600_000, stats })();
const key = (c) => `${c.kind}|${c.kind === "existing" ? c.id : ""}|${c.kind === "new" ? String(c.title).toLowerCase().trim() : ""}`;
let same = 0, coins = 0, out = 0, genMs = 0, bad = 0, lines = 0, linesBase = 0;
const hasLine = (c) => !!(c?.line && String(c.line.subject ?? "").trim() && String(c.line.happened ?? "").trim());
const t0 = Date.now();
let next = 0;
async function worker() {
  while (next < items.length) {
    const x = items[next++];
    const res = await client.messages.create(x.req);
    out += res.usage.output_tokens; genMs += res.timing.genMs ?? 0;
    let a, b;
    try { a = JSON.parse(res.content[0].text).coins; b = JSON.parse(x.reply).coins; } catch { bad++; continue; }
    const bm = new Map(b.map((c) => [c.n, key(c)]));
    for (const c of a) { coins++; if (bm.get(c.n) === key(c)) same++; if (hasLine(c)) lines++; }
    for (const c of b) if (hasLine(c)) linesBase++;
  }
}
await Promise.all(Array.from({ length: conc }, worker));
const wall = (Date.now() - t0) / 1000, sent = items.reduce((s, x) => s + x.ns.length, 0);
const r = { label, compact, lean, trim, ids, sameNew, conc, pick, requests: items.length, coins: sent, wallS: +wall.toFixed(1), sPerCoin: +(wall / sent).toFixed(3), outTok: out, genTokPerS: genMs ? +(out / (genMs / 1000)).toFixed(1) : null, sameAsBaseline: `${same}/${coins}`, linesWritten: `${lines} (captured run ${linesBase})`, unparsable: bad, thinkingLeaks: stats.thinkingLeaks ?? 0 };
console.log(JSON.stringify(r));
if (typeof flag("--log", null) === "string") appendFileSync(flag("--log"), JSON.stringify(r) + "\n");
