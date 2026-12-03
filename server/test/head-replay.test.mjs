// scripts/head-replay.mjs: what STORY_HEAD_FRESH and STORY_POST_UNREAD would change on a frozen build.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, unreadOf, replaySnapshot } from "../scripts/head-replay.mjs";

const NOW_S = 1_770_000_000;
const idAt = (s, n = 0) => String(((BigInt(s) * 1000n - 1288834974657n) << 22n) + BigInt(n));
const row = (mint, o = {}) => ({ mint, name: `${mint} coin`, symbol: mint.toUpperCase(), image: `img-${mint}`, createdAt: NOW_S - 600, firstSeenAt: null, mcapUsd: 50_000, priceUsd: 0.00005, buyers5m: 10, tf: { p0: 0.00004, chg: 25, volUsd: 200, buys: 12, sells: 3, buyers: 10, holding: 8 }, liqUsd: 5_000, spark: null, safety: null, graduated: false, thin: false, parent: null, family: null, ...o });

test("head replay: arguments, the unread posts (the snapshot's list, else no x_posts row), a changed head and an unread group", () => {
  assert.throws(() => parseArgs([]), /--snaps/);
  assert.deepEqual(parseArgs(["--snaps", "d", "--db", "x.sqlite", "--json"]), { snaps: "d", db: "x.sqlite", json: true });
  const OLD = idAt(NOW_S - 19 * 86_400, 1), FRESH = idAt(NOW_S - 3_600, 2), U = idAt(NOW_S - 300, 3);
  const tag = { id: 7, title: "jensen huang", theme: "people" };
  const s = {
    v: 1, at: NOW_S * 1000, nowS: NOW_S, tf: "5m", links: "off", tagging: true,
    rows: [row("a", { mcapUsd: 400_000, liqUsd: 40_000, buyers5m: 30 }), row("b", { buyers5m: 20 }), row("c", { buyers5m: 15 }), row("d", { buyers5m: 9 }), row("e", { buyers5m: 8 })],
    ids: { a: OLD, b: FRESH, d: U, e: U },
    posts: { [OLD]: { handle: "toly", text: "Jensen the White" }, [FRESH]: { handle: "AutismCapital", text: "Jensen Huang notes at the hearing" }, [U]: null },
    wakes: {}, tags: { a: tag, b: tag, c: tag }, answered: {}, subjects: {}, newCoins1h: {}, wide: [],
  };
  assert.throws(() => unreadOf(s), /--db/);
  assert.deepEqual([...unreadOf(s, (id) => id !== U)], [U]);
  assert.deepEqual([...unreadOf({ ...s, unread: [U] })], [U]);
  const r = replaySnapshot(s, new Set([U]));
  assert.equal(r.fresh.length, 1);
  assert.deepEqual([r.fresh[0].before.handle, r.fresh[0].before.age, r.fresh[0].after.handle, r.fresh[0].after.age], ["toly", "19 d", "AutismCapital", "1 h"]);
  assert.deepEqual(r.unread, [{ post: U, age: "5 min", coinsN: 2, coins: ["D", "E"], loose: 2, moved: 0 }]);
  assert.deepEqual([r.stats.fresh, r.stats.unread], [1, { mode: "on", posts: 1, coins: 2, loose: 2 }]);
});
