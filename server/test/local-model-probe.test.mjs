// scripts/local-model-probe.mjs options and scripts/quorum-probe.mjs seededEntities (the live-shaped requests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "../scripts/local-model-probe.mjs";
import { seededEntities } from "../scripts/quorum-probe.mjs";

const BASE = ["--db", "d", "--ref", "r.json", "--out", "o"];

test("local-model-probe: --tune and --shape", () => {
  const plain = parseArgs(BASE);
  assert.deepEqual([plain.tune, plain.shape, plain.api], ["off", "plain", "ollama"]);
  const live = parseArgs([...BASE, "--api", "openai", "--tune", "on", "--shape", "live"]);
  assert.deepEqual([live.tune, live.shape, live.host, live.model], ["on", "live", "http://127.0.0.1:8090", "qwen4-35b-a3b"]);
  assert.throws(() => parseArgs([...BASE, "--tune", "on"]), /--tune on needs --api openai/);
  assert.throws(() => parseArgs([...BASE, "--api", "openai", "--tune", "yes"]), /--tune must be on or off/);
  assert.throws(() => parseArgs([...BASE, "--shape", "busy"]), /--shape must be plain or live/);
});

test("quorum-probe seededEntities: the entities known at the window end, most recently seen first, none later", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE entities (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL)");
  const add = db.prepare("INSERT INTO entities (name, kind, key, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)");
  add.run("Elon Musk", "person", "elon musk", 100, 900);
  add.run("Zcash", "asset", "zcash", 200, 300);
  add.run("Later Thing", "product", "later thing", 2000, 2100); // created after the window end: not offered
  const ents = seededEntities(db, 1000);
  assert.deepEqual(ents.db.entRecent(10).map((e) => e.name), ["Elon Musk", "Zcash"]);
  assert.deepEqual(seededEntities(db, 1000, 1).db.entRecent(10).map((e) => e.name), ["Elon Musk"]);
  // a database without the table: an empty list
  assert.equal(seededEntities(new DatabaseSync(":memory:"), 1000).db.entCount(), 0);
});
