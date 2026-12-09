// Health log for the local-model switch (docs/QWEN4-SWITCH-PLAN.md stages 4-5): the server's /api/health counters all
// reset when it restarts and keep no history, so per-hour rates (failed share, coins filed, timeouts, post lines kept,
// headers written) need snapshots over time. Read-only: one HTTP GET to the server on this machine per snapshot; writes
// only its own JSONL file.
//
//   node scripts/health-log.mjs --out <file.jsonl> [--url http://127.0.0.1:8793] [--every 10] [--once]
//   node scripts/health-log.mjs --report <file.jsonl> [--hours 1]
//
// --report: per window of --hours, the changes of each counter between snapshots, summed over restarts (a snapshot whose
// uptime is lower than the one before starts a new run: its counters count from 0), the local failed share and (with
// LocalRoute's failedBy, Dec 9) the timeout share. --out creates its folder when missing.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

const pick = (o, keys) => (o && typeof o === "object" ? Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) : null);

/** The fields kept from one /api/health answer (counters and the few states the trial watches). */
export function snapshotOf(h, at = Date.now()) {
  const n = h?.narrTags ?? {}, pl = h?.postLines ?? {}, hd = h?.storyLinks?.headers ?? {}, th = h?.coinRows?.waveCards?.themes ?? null;
  return {
    at: Math.floor(at / 1000), uptimeS: h?.uptimeS ?? null,
    narr: pick(n, ["tagged", "none", "pending", "requests", "failed", "malformed", "refusals", "cutOff", "forcedNone", "gaveUp", "dropped", "lastError", "lastMs"]),
    local: pick(n.local, ["mode", "api", "model", "routing", "vision", "requests", "ok", "failed", "lastError", "p50Ms", "p95Ms", "sinceFallbackAt", "textMisses", "picturesMisses", "thinkingLeaks"]),
    // failures by class (LocalRoute failedBy: timeout, network, server_error, too_large, ...) and the serial queue's state
    localFailedBy: pick(n.local?.failedBy, Object.keys(n.local?.failedBy ?? {})),
    queue: pick(n.local?.queue, ["waiting", "lastWaitMs", "maxWaitMs"]),
    images: pick(n.images, ["on", "sent", "missing", "reasked", "refused", "noVision", "carefulSent", "carefulNoVision"]),
    quorum: pick(n.quorum, ["bReads", "agree", "disagree", "escalated", "resolvedByCareful", "carefulGaveUp", "pendingNow", "unsureNow", "malformed", "failed"]),
    postLines: pick(pl, ["requests", "ok", "failed", "malformed", "checkFailed", "rejected", "gaveUp", "pending", "lastError", "lines", "dropped"]),
    postLinesLocal: pick(pl.local, ["answered", "lines", "failed"]),
    headers: pick(hd, ["requests", "written", "kept", "dropped", "unsupported", "failed", "malformed", "lastError"]),
    headersLocal: pick(hd.local, ["answered", "written", "failed"]),
    answerChecks: pick(n.answerChecks, ["agedRefused", "copyDropped", "copyPicture"]),
    topics: pick(n.topics, ["stored", "empty", "reasked", "retried", "waiting"]),
    themes: pick(th, ["requests", "failed", "malformed", "asked", "links", "bridges", "pendingAsks"]),
  };
}

// null keys: every key the group has (localFailedBy: one per failure class seen)
const COUNTERS = [
  ["narr", ["tagged", "none", "requests", "failed", "malformed", "forcedNone", "gaveUp", "dropped"]],
  ["local", ["requests", "ok", "failed", "textMisses", "picturesMisses", "thinkingLeaks"]],
  ["localFailedBy", null],
  ["images", ["sent", "refused", "noVision", "carefulSent", "carefulNoVision"]],
  ["quorum", ["bReads", "agree", "disagree", "escalated", "carefulGaveUp"]],
  ["postLines", ["requests", "ok", "failed", "malformed", "checkFailed", "rejected", "gaveUp", "lines", "dropped"]],
  ["postLinesLocal", ["answered", "lines", "failed"]],
  ["headers", ["requests", "written", "dropped", "unsupported", "failed", "malformed"]],
  ["headersLocal", ["answered", "written", "failed"]],
  ["answerChecks", ["agedRefused", "copyDropped", "copyPicture"]],
  ["topics", ["stored", "empty", "reasked", "retried"]],
  // themes asked/links/bridges are the stored verdicts still within their 24 h (read back at start, aging out): states,
  // in the last states below, not counters
  ["themes", ["requests", "failed", "malformed"]],
];
/**
 * Counters that are database totals, read again at start (narrTags tagged/none: db.tagCounts; postLines rejected/gaveUp:
 * db.lineCounts), not counts since the start: always compared with the snapshot before, a restart too.
 */
export const PERSISTENT = new Set(["narr.tagged", "narr.none", "postLines.rejected", "postLines.gaveUp", "postLines.lines"]);

/**
 * Per window of `hours`: each counter's growth (a restart, seen as uptime going down, counts the new run from 0), the
 * local failed share and the last states. `snaps` in time order.
 */
export function rates(snaps, hours = 1) {
  const out = [], win = hours * 3600;
  let cur = null, prev = null;
  for (const s of snaps) {
    // a failed read of the server (`error`, no uptime) is counted and skipped: the next good snapshot is compared with the
    // last good one, so neither an interval nor a restart during an outage is lost
    if (s.error || s.uptimeS == null) { if (cur) cur.errors = (cur.errors ?? 0) + 1; continue; }
    if (!cur || s.at - cur.from >= win) { if (cur) out.push(cur); cur = { from: s.at, to: s.at, restarts: 0, d: {} }; }
    const restarted = prev && s.uptimeS != null && prev.uptimeS != null && s.uptimeS < prev.uptimeS;
    if (restarted) cur.restarts++;
    // the timeout share's own denominator: local requests only over intervals whose server reports failures by class
    // (an older server, or a window across a switch, has requests whose timeouts no snapshot counts)
    const byClass = s.localFailedBy && (restarted || prev?.localFailedBy);
    if (s.localFailedBy) cur.byClass = true;
    if (prev) {
      for (const [g, list] of COUNTERS) for (const k of list ?? [...new Set([...Object.keys(s[g] ?? {}), ...Object.keys(prev[g] ?? {})])]) {
        // a key shown only once it is non-zero (failedBy's classes, images.carefulNoVision): absent while its group was
        // there = 0 then
        const before = prev[g] && !(k in prev[g]) ? 0 : prev[g]?.[k];
        const now = Number(s[g]?.[k]), was = restarted && !PERSISTENT.has(`${g}.${k}`) ? 0 : Number(before);
        if (!Number.isFinite(now)) continue;
        const inc = Number.isFinite(was) ? Math.max(0, now - was) : 0;
        cur.d[`${g}.${k}`] = (cur.d[`${g}.${k}`] ?? 0) + inc;
        if (g === "local" && k === "requests" && byClass) cur.classReq = (cur.classReq ?? 0) + inc;
      }
    }
    cur.to = s.at; cur.last = { routing: s.local?.routing ?? null, api: s.local?.api ?? null, vision: s.local?.vision ?? null, lastError: s.local?.lastError ?? null, p50Ms: s.local?.p50Ms ?? null, p95Ms: s.local?.p95Ms ?? null, pending: s.narr?.pending ?? null, queueWaiting: s.queue?.waiting ?? null, maxWaitMs: s.queue?.maxWaitMs ?? null, themesPending: s.themes?.pendingAsks ?? null, themesAsked: s.themes?.asked ?? null, themesLinks: s.themes?.links ?? null, themesBridges: s.themes?.bridges ?? null };
    prev = s;
  }
  if (cur) out.push(cur);
  for (const w of out) {
    const r = w.d["local.requests"] ?? 0;
    w.localFailedShare = r ? +((w.d["local.failed"] ?? 0) / r).toFixed(3) : null;
    // only where the server reports failures by class (LocalRoute failedBy, Dec 9): null before that
    const cr = w.classReq ?? 0;
    w.timeoutShare = w.byClass && cr ? +((w.d["localFailedBy.timeout"] ?? 0) / cr).toFixed(3) : null;
    delete w.byClass; delete w.classReq;
  }
  return out;
}

function args(argv) {
  const o = { url: "http://127.0.0.1:8793", every: 10, once: false, out: null, report: null, hours: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--once") o.once = true;
    else if (["--url", "--every", "--out", "--report", "--hours"].includes(a)) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown option ${a}`);
  }
  o.every = Number(o.every); o.hours = Number(o.hours);
  const u = new URL(o.url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) throw new Error("--url must be this machine's server");
  return o;
}

async function main() {
  const o = args(process.argv.slice(2));
  if (o.report) {
    const snaps = readFileSync(o.report, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    for (const w of rates(snaps, o.hours)) console.log(JSON.stringify({ from: new Date(w.from * 1000).toISOString(), to: new Date(w.to * 1000).toISOString(), restarts: w.restarts, errors: w.errors ?? 0, localFailedShare: w.localFailedShare, timeoutShare: w.timeoutShare, ...w.last, d: w.d }));
    return;
  }
  if (!o.out) throw new Error("--out <file> is needed");
  mkdirSync(dirname(o.out), { recursive: true });
  const once = async () => {
    try {
      const r = await fetch(new URL("/api/health", o.url), { signal: AbortSignal.timeout(20_000) });
      const h = await r.json();
      appendFileSync(o.out, JSON.stringify(snapshotOf(h)) + "\n");
    } catch (e) { appendFileSync(o.out, JSON.stringify({ at: Math.floor(Date.now() / 1000), error: e?.name ?? "error" }) + "\n"); }
  };
  await once();
  if (o.once) return;
  setInterval(once, o.every * 60_000);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((e) => { console.error(`health-log: ${e.message}`); process.exit(1); });
