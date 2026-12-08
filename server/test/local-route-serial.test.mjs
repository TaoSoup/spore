// lib/local-model.mjs LocalRoute `serial` (the OpenAI route to a one-slot llama-server, Dec 8): one request with the
// local model at a time, in arrival order; queued requests count in inFlight; a request aborted while waiting leaves
// the line; lastMs times the model's own work, not the wait; health shows the queue. Ollama's route is unchanged.
// Fakes only: no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LocalRoute } from "../lib/local-model.mjs";
import { quiet } from "./helpers/tree.mjs";

const req = (k) => ({ model: "x", max_tokens: 10, system: "s", messages: [{ role: "user", content: `ask ${k}` }] });
/** A local client whose answers the test releases by hand; `log` records start/end order and the most at once. */
function handLocal() {
  const pending = [], log = [];
  let open = 0, maxOpen = 0;
  const client = {
    messages: {
      create: (r) => new Promise((resolve, reject) => {
        const k = r.messages[0].content;
        open++; maxOpen = Math.max(maxOpen, open); log.push(`start ${k}`);
        pending.push({ k, done: (fail) => { open--; log.push(`end ${k}`); if (fail) reject(Object.assign(new Error("boom"), { status: 500 })); else resolve({ content: [{ type: "text", text: "{}" }], stop_reason: "end_turn", usage: {} }); } });
      }),
    },
  };
  return { client, pending, log, maxOpen: () => maxOpen };
}
const tick = () => new Promise((r) => setImmediate(r));

test("serial: one request at a time in arrival order, queued ones count in inFlight, a failure hands the turn on", async () => {
  const h = handLocal();
  let t = 0;
  const route = new LocalRoute({ mode: "on", api: "openai", localFactory: async () => h.client, now: () => t, log: quiet });
  assert.equal(route.serial, true);
  const c = route.client;
  const p = [c.messages.create(req("a")), c.messages.create(req("b")), c.messages.create(req("c"))];
  await tick(); await tick();
  assert.deepEqual(h.log, ["start ask a"]);
  assert.equal(route.inFlight, 3, "queued requests count");
  assert.equal(route.snapshot().queue.waiting, 2);
  t = 5000; h.pending.shift().done(true); // a fails
  await assert.rejects(p[0], (e) => e.local === true);
  await tick(); await tick();
  assert.deepEqual(h.log, ["start ask a", "end ask a", "start ask b"]);
  t = 7000; h.pending.shift().done();
  await p[1];
  assert.equal(route.stats.lastMs, 2000, "the model's own time, not the wait");
  await tick(); await tick();
  t = 8000; h.pending.shift().done();
  await p[2];
  assert.equal(h.maxOpen(), 1);
  assert.equal(route.inFlight, 0);
  const q = route.snapshot().queue;
  assert.equal(q.waiting, 0);
  assert.equal(q.maxWaitMs, 7000, "c waited from 0 to 7000");
  // free again: the next request goes at once
  const d = c.messages.create(req("d"));
  await tick(); await tick();
  assert.equal(h.log.at(-1), "start ask d");
  h.pending.shift().done(); await d;
});

test("serial: a request aborted while waiting leaves the line and is never sent; the others go on", async () => {
  const h = handLocal();
  const route = new LocalRoute({ mode: "on", api: "openai", localFactory: async () => h.client, log: quiet });
  const c = route.client, ac = new AbortController();
  const a = c.messages.create(req("a")), b = c.messages.create(req("b"), { signal: ac.signal }), cc = c.messages.create(req("c"));
  await tick(); await tick();
  ac.abort();
  await assert.rejects(b, (e) => e.aborted === true && e.local === true);
  assert.equal(route.snapshot().queue.waiting, 1);
  h.pending.shift().done(); await a;
  await tick(); await tick();
  h.pending.shift().done(); await cc;
  assert.deepEqual(h.log, ["start ask a", "end ask a", "start ask c", "end ask c"]);
  assert.equal(route.inFlight, 0);
  // an already aborted signal never waits
  const busy = c.messages.create(req("x"));
  await tick(); await tick();
  const gone = new AbortController(); gone.abort();
  await assert.rejects(c.messages.create(req("y"), { signal: gone.signal }), (e) => e.aborted === true);
  h.pending.shift().done(); await busy;
});

test("not serial (Ollama's route, or no api): requests go at once as before; health has no queue", async () => {
  for (const api of [null, "ollama"]) {
    const h = handLocal();
    const route = new LocalRoute({ mode: "on", api, localFactory: async () => h.client, log: quiet });
    assert.equal(route.serial, false);
    const p = [route.client.messages.create(req("a")), route.client.messages.create(req("b"))];
    await tick(); await tick();
    assert.equal(h.maxOpen(), 2);
    for (const x of h.pending.splice(0)) x.done();
    await Promise.all(p);
    assert.equal("queue" in route.snapshot(), false);
  }
  // serial can be forced either way
  assert.equal(new LocalRoute({ mode: "on", api: "openai", serial: false, localFactory: async () => ({}), log: quiet }).serial, false);
});

test("serial: a too-large request is refused before the line and never waits", async () => {
  const h = handLocal();
  const route = new LocalRoute({ mode: "on", api: "openai", numCtx: 400, localFactory: async () => h.client, log: quiet });
  await assert.rejects(route.client.messages.create({ ...req("big"), max_tokens: 1000 }), (e) => e.tooLarge === true);
  assert.equal(route.inFlight, 0);
  assert.equal(route.snapshot().queue.waiting, 0);
  const a = route.client.messages.create(req("a"));
  await tick(); await tick();
  assert.deepEqual(h.log, ["start ask a"]);
  h.pending.shift().done(); await a;
});
