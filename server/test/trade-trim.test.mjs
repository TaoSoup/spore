import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../lib/db.mjs";

const now = Math.floor(Date.now() / 1000);
const t = (mint, i, time) => ({ sig: `${mint}${i}`, mint, idx: 0, slot: i, time, isBuy: true, user: "U", baseAmount: "1", quoteAmount: "1", priceQuote: 1, priceUsd: 1, valueUsd: 1 });
const left = (db, mint) => db.db.prepare("SELECT sig FROM trades WHERE mint = ? ORDER BY time, rowid").all(mint).map((r) => r.sig);

test("trimStep deletes exactly what insertTrade's own trim deletes, a few rows at a time", () => {
  const cases = {
    day: { n: 400, at: (i) => now - 1000 + i },                       // all of today: nothing goes
    old: { n: 400, at: (i) => now - 100_000 + (i >> 2) },             // old, several in a second: the newest `keep` stay
    mixed: { n: 400, at: (i) => (i < 300 ? now - 90_000 : now - 50) }, // the day line falls inside the rows
    max: { n: 600, at: (i) => now - 600 + i },                        // over the ceiling though all of today
    few: { n: 200, at: (i) => now - 200_000 - i },                    // the newest first: rowid and time disagree
  };
  for (const [name, c] of Object.entries(cases)) {
    const lim = { keep: name === "few" ? 190 : 150, max: 500 }, a = new Db(":memory:"), b = new Db(":memory:").trimInSteps();
    const rows = Array.from({ length: c.n }, (_, i) => t(name, i, c.at(i)));
    for (const r of rows) a.insertTrade(r, lim.keep, { max: lim.max });
    for (const r of rows) b.insertTrade(r, lim.keep, { max: lim.max });
    assert.equal(left(b, name).length, c.n, "the insert deletes nothing");
    assert.equal(b.trimQueue.size, 1);
    let n = 0, most = 0; for (let k; b.trimQueue.size; n++) { k = b.trimStep(7, lim); most = Math.max(most, k); assert.ok(n < 1000); }
    assert.ok(most <= 7);
    assert.deepEqual(left(b, name), left(a, name), name);
    assert.equal(b.trimStep(7, lim), 0);
    a.close(); b.close();
  }
});
