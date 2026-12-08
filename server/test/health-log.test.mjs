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
