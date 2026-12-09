// scripts/health-log.mjs: the fields kept from /api/health and per-window rates summed over restarts. Pure functions only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshotOf, rates } from "../scripts/health-log.mjs";

const health = (up, local, tagged) => ({ uptimeS: up, narrTags: { tagged, none: 0, pending: 5, requests: local.requests, failed: local.failed, local: { mode: "fallback", api: "openai", routing: "local", vision: "no", ...local, p50Ms: 900, p95Ms: 4000 }, images: { on: true, sent: 0, noVision: 3 }, quorum: { agree: 1, escalated: 0 } }, postLines: { requests: 2, ok: 2 }, storyLinks: { headers: { requests: 1, written: 1 } } });

test("snapshotOf keeps the counters and states the trial reads, and nothing else", () => {
  const s = snapshotOf(health(100, { requests: 10, ok: 9, failed: 1, lastError: "timeout" }, 7), 1_700_000_000_000);
  assert.equal(s.at, 1_700_000_000);
  assert.deepEqual(s.local, { mode: "fallback", api: "openai", routing: "local", vision: "no", requests: 10, ok: 9, failed: 1, lastError: "timeout", p50Ms: 900, p95Ms: 4000 });
  assert.deepEqual(s.images, { on: true, sent: 0, noVision: 3 });
  assert.deepEqual(s.headers, { requests: 1, written: 1 });
  assert.equal(snapshotOf({}).local, null);
});

test("rates: growth per window; a restart (uptime down) counts the new run from 0; the local failed share", () => {
  const t = 1_700_000_000;
  const snaps = [
    { ...snapshotOf(health(1000, { requests: 100, ok: 95, failed: 5 }, 50)), at: t },
    { ...snapshotOf(health(1600, { requests: 160, ok: 150, failed: 10 }, 80)), at: t + 600 },
    { ...snapshotOf(health(60, { requests: 20, ok: 18, failed: 2 }, 85)), at: t + 1200 }, // restarted (tagged is the database total: it goes on)
    { ...snapshotOf(health(4000, { requests: 400, ok: 380, failed: 20 }, 200)), at: t + 3600 }, // next window
  ];
  const w = rates(snaps, 1);
  assert.equal(w.length, 2);
  assert.equal(w[0].restarts, 1);
  assert.equal(w[0].d["local.requests"], 60 + 20);
  assert.equal(w[0].d["local.failed"], 5 + 2);
  assert.equal(w[0].d["narr.tagged"], 30 + 5, "a database total is compared with the snapshot before, a restart too");
  assert.equal(w[0].localFailedShare, +(7 / 80).toFixed(3));
  assert.equal(w[1].d["local.requests"], 380);
  assert.equal(w[0].last.vision, "no");
  assert.equal(w[1].d["narr.tagged"], 115);
});

test("rates: a failed read is counted and skipped; a restart during the outage still counts", () => {
  const t = 1_700_000_000;
  const w = rates([
    { ...snapshotOf(health(1000, { requests: 100, ok: 95, failed: 5 }, 50)), at: t },
    { at: t + 600, error: "TimeoutError" },
    { ...snapshotOf(health(30, { requests: 4, ok: 4, failed: 0 }, 52)), at: t + 1200 }, // restarted while unreadable
  ], 1);
  assert.equal(w.length, 1);
  assert.equal(w[0].errors, 1);
  assert.equal(w[0].restarts, 1);
  assert.equal(w[0].d["local.requests"], 4);
  assert.equal(w[0].d["narr.tagged"], 2);
  assert.equal(w[0].last.vision, "no");
});

// ---- Dec 9 trial counters (docs/QWEN4-RUNBOOK.md P1) ----
const full = (up, { failedBy, textMisses = 0, lines = 100, queue = { waiting: 1, lastWaitMs: 50, maxWaitMs: 900 } } = {}) => {
  const h = health(up, { requests: 100, ok: 90, failed: 10 }, 5);
  Object.assign(h.narrTags.local, { textMisses, picturesMisses: 0, thinkingLeaks: 0, queue, ...(failedBy ? { failedBy } : null) });
  Object.assign(h.narrTags.images, { carefulSent: 7 });
  h.narrTags.answerChecks = { mode: "on", agedRefused: 3, copyDropped: 1, copyPicture: 2, last: [{ mint: "x" }] };
  h.narrTags.topics = { stored: 10, empty: 2, reasked: 1, retried: 0, waiting: 4, lastMs: 9 };
  Object.assign(h.postLines, { lines, dropped: 2, local: { answered: 5, lines: 3, failed: 1 } });
  Object.assign(h.storyLinks.headers, { unsupported: 4, local: { answered: 6, written: 5, failed: 1 } });
  h.coinRows = { waveCards: { themes: { mode: "shadow", requests: 20, failed: 1, malformed: 2, asked: 9, links: 8, bridges: 1, pendingAsks: 11, themes: [{ root: "x" }] } } };
  return h;
};

test("snapshotOf: the trial counters (failures by class, client fallbacks, queue, careful pictures, post lines and headers kept, answer checks, topics, themes); nothing else from those blocks", () => {
  const s = snapshotOf(full(100, { failedBy: { timeout: 2, network: 1 } }), 1_700_000_000_000);
  assert.deepEqual(s.localFailedBy, { timeout: 2, network: 1 });
  assert.deepEqual([s.local.textMisses, s.local.picturesMisses, s.local.thinkingLeaks], [0, 0, 0]);
  assert.deepEqual(s.queue, { waiting: 1, lastWaitMs: 50, maxWaitMs: 900 });
  assert.equal(s.images.carefulSent, 7);
  assert.deepEqual(s.answerChecks, { agedRefused: 3, copyDropped: 1, copyPicture: 2 });
  assert.deepEqual(s.topics, { stored: 10, empty: 2, reasked: 1, retried: 0, waiting: 4 });
  assert.deepEqual([s.postLines.lines, s.postLines.dropped], [100, 2]);
  assert.deepEqual(s.postLinesLocal, { answered: 5, lines: 3, failed: 1 });
  assert.deepEqual([s.headers.unsupported, s.headersLocal], [4, { answered: 6, written: 5, failed: 1 }]);
  assert.deepEqual(s.themes, { requests: 20, failed: 1, malformed: 2, asked: 9, links: 8, bridges: 1, pendingAsks: 11 });
  // an older server (none of these blocks): null, never a throw
  const old = snapshotOf(health(100, { requests: 1, ok: 1, failed: 0 }, 1));
  assert.deepEqual([old.localFailedBy, old.queue, old.themes, old.answerChecks, old.postLinesLocal], [null, null, null, null, null]);
});

test("rates: failures by class (a class first seen mid-window counts from 0), the timeout share, persistent post lines, the queue in the last states", () => {
  const t = 1_700_000_000;
  const snaps = [
    { ...snapshotOf(full(1000, { failedBy: { network: 1 }, lines: 100 })), at: t },
    { ...snapshotOf(full(1600, { failedBy: { network: 1, timeout: 3 }, textMisses: 2, lines: 110 })), at: t + 600 },
    { ...snapshotOf(full(60, { failedBy: { timeout: 1 }, lines: 115, queue: { waiting: 6, lastWaitMs: 10, maxWaitMs: 4000 } })), at: t + 1200 }, // restarted
  ];
  snaps[1].local.requests = 140; snaps[2].local.requests = 20;
  const [w] = rates(snaps, 1);
  assert.equal(w.d["localFailedBy.timeout"], 3 + 1);
  assert.equal(w.d["localFailedBy.network"], 0);
  assert.equal(w.d["local.textMisses"], 2);
  assert.equal(w.d["postLines.lines"], 15, "a database total, compared across the restart");
  assert.equal(w.timeoutShare, +(4 / (40 + 20)).toFixed(3));
  assert.deepEqual([w.last.queueWaiting, w.last.maxWaitMs, w.last.themesPending], [6, 4000, 11]);
  // a server without failedBy: no timeout share (null), not 0
  const [o] = rates([{ ...snapshotOf(health(10, { requests: 1, ok: 1, failed: 0 }, 1)), at: t }, { ...snapshotOf(health(20, { requests: 5, ok: 5, failed: 0 }, 1)), at: t + 600 }], 1);
  assert.equal(o.timeoutShare, null);
});

test("--out creates its folder; one snapshot line per read (a stub server on this machine)", async () => {
  const { createServer } = await import("node:http");
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFile } = await import("node:child_process");
  const srv = createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify(full(100, { failedBy: { timeout: 1 } }))); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "hl-")), out = join(dir, "a", "b", "h.jsonl");
  try {
    await new Promise((res, rej) => execFile(process.execPath, [new URL("../scripts/health-log.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "--out", out, "--once", "--url", `http://127.0.0.1:${srv.address().port}`], (e, so, se) => (e ? rej(new Error(se || e.message)) : res())));
    const lines = readFileSync(out, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]).localFailedBy, { timeout: 1 });
  } finally { srv.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("rates (review fixes): theme links/bridges/asked are states, not counters; a key first shown when non-zero counts from 0; the timeout share counts only requests whose run reports failures by class", () => {
  const t = 1_700_000_000;
  const a = full(1000, { failedBy: {} }), b = full(1600, { failedBy: { timeout: 6 } });
  b.coinRows.waveCards.themes.links = 836; // reloaded from the database or aged out: no growth meaning
  delete a.narrTags.images.carefulNoVision; b.narrTags.images.carefulNoVision = 3;
  a.narrTags.local.requests = 100; b.narrTags.local.requests = 160;
  const [w] = rates([{ ...snapshotOf(a), at: t }, { ...snapshotOf(b), at: t + 600 }], 1);
  assert.equal(["themes.links", "themes.bridges", "themes.asked"].some((k) => k in w.d), false);
  assert.deepEqual([w.last.themesLinks, w.last.themesBridges, w.last.themesAsked], [836, 1, 9]);
  assert.equal(w.d["images.carefulNoVision"], 3, "absent, then 3: all 3 counted");
  assert.equal(w.timeoutShare, 0.1);
  // a window across a switch: the old run (no failedBy) had 600 requests, the new one 600 with 60 timeouts -> 0.1, not 0.05
  const old = (up, req) => ({ ...snapshotOf(health(up, { requests: req, ok: req, failed: 0 }, 1)) });
  const neu = (up, req, to) => { const h = full(up, { failedBy: { timeout: to } }); h.narrTags.local.requests = req; return snapshotOf(h); };
  const [m] = rates([{ ...old(1000, 0), at: t }, { ...old(1600, 600), at: t + 600 }, { ...neu(30, 0, 0), at: t + 1200 }, { ...neu(630, 600, 60), at: t + 1800 }], 1);
  assert.equal(m.d["local.requests"], 1200);
  assert.equal(m.timeoutShare, 0.1);
});
