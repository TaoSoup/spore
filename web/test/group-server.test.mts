// The page against the real server for same-name coins (GROUP_ROWS=on): the bodies of GET /api/new and GET /api/new/group/:key,
// made by server/lib over sqlite in memory and read over http, go through the functions the page reads them with. What each
// side says alone is in test/discover-group.test.mts and server/test/group-rows.test.mjs; here the words must be true of the
// trades behind them. A fake clock, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GroupRow, NewCoins, NewGroup } from "../src/lib/api.ts";
import * as N from "../src/lib/discover-new.ts";
import * as G from "../src/lib/discover-group.ts";
import { D, H, M, MSFTX, WBTC, http, mintN, world } from "../../server/test/helpers/group-world.mjs";

type View = ReturnType<typeof N.mergeNew>;
const label = (kind: string, name: string | null = null) => ({ kind, text: kind, name, pct: null, title: `Title of ${kind}.` });
async function page(fees = {}) {
  const w = world({ fees }), h = await http(w);
  const get = async <T,>(p: string): Promise<T> => { const r = await h.get(p); assert.equal(r.status, 200, p); return await r.json() as T; };
  return {
    w,
    /** The list `s` seconds on, laid over `was`: built first, as the route answers with the one before while it builds. */
    read: async (s: number, was: View | null = null, hold = false): Promise<View> => { await w.body(s); return N.mergeNew(await get<NewCoins>("/api/new"), was, { hold, wait: hold, min: N.DEFAULT_MIN, nowMs: w.clock.t }); },
    open: (key: string) => get<NewGroup>(`/api/new/group/${key}`),
    close: async () => { await h.close(); await w.close(); },
  };
}
const of = (v: View, name: string, nowS: number) => {
  const c = v.cards.find((x) => x.coins[0].name === name)!, g = c.group!, lead = G.leadView(c.coins[0], g, nowS);
  return { c, g, lead, foot: G.groupFoot(g, c.coins[0].mint, c.launch), two: g.second && G.slimView(g.second, lead.coin, c.coins[0].name, nowS) };
};
const cell = (d: G.DetailLine[], k: string) => d.find((x) => x.k === k)?.v;

test("the list: every field the page reads is there, and what it says is so", async () => {
  const p = await page({ [mintN(1)]: label("github", "dev"), [mintN(2)]: label("holders") }), { w } = p;
  // $698K from 3 buyers, last traded 8 s ago, beside one that is the OG without its 3 biggest wallets
  w.put(1, "Quantkid", { age: 10 * M, cap: 5000, v: 9000, t3: 10, b: 90, quote: WBTC }); w.put(2, "Quantkid", { age: D, cap: 50_000, v: 363_000, t3: 5, b: 800 }); w.put(3, "Quantkid", { age: D, cap: 50_000, v: 698_000, t3: 100, b: 3 });
  w.put(11, "Rex", { age: 5 * M, cap: 4060, v: 14_000, t3: 17, b: 201 }); w.put(12, "Rex", { age: 27 * D, cap: 9000, v: 7900, t3: 30, b: 60 }); w.put(13, "Rex", { age: 5.6 * H, cap: 9000, v: 73_500, t3: 20, b: 300, ago: 92 * M });
  // a quiet one between the second row and the lead
  w.put(21, "NEXT STRANGER", { age: 46 * M, cap: 9000, v: 140_900, t3: 4, b: 700 }); w.put(22, "NEXT STRANGER", { age: 3 * D, cap: 8000, v: 18_600, t3: 11, b: 161 }); w.put(23, "NEXT STRANGER", { age: 5 * D, cap: 8000, v: 30_000, t3: 10, b: 200, ago: 3 * H });
  w.put(31, "MoltBunker", { age: 41 * M, cap: 5160, v: 38_700, t3: 10, b: 328, quote: MSFTX }); const u = w.coin(32, "MOLTBUNKER", { cap: 17_800, dated: false }); w.trade(u, 5, { ago: 22 * M, cap: 17_800 }); w.vol(u, 105_000, 7, 910, { cap: 17_800 });
  w.put(41, "Solo", { age: 9 * M, cap: 5000 });
  try {
    const v = await p.read(1), now = w.nowS(), q = of(v, "Quantkid", now), r = of(v, "Rex", now), n = of(v, "NEXT STRANGER", now), m = of(v, "MoltBunker", now), s = of(v, "Solo", now);
    assert.equal(v.cards.length, 5);
    assert.deepEqual(q.foot!.parts.map((x) => x.text), ["most volume $698K: 3 buyers", "pairs differ", "fees differ"]);
    assert.deepEqual([q.two!.mint, q.two!.tag, cell(q.two!.detail, "Not marked OG"), q.two!.line.fee.state, q.two!.line.pair!.state], [mintN(2), "og", undefined, "dif", "dif"]);
    assert.equal(q.lead.line.say, "Fee goes to GitHub account @dev. Priced in BTC. Details");
    assert.deepEqual([r.foot!.parts.map((x) => x.text), cell(r.two!.detail, "Not marked OG")], [["most volume $73.5K, quiet now"], "under $25K in 24 h without its 3 biggest wallets"]);
    assert.deepEqual([n.foot!.n, n.foot!.parts], [3, []], "$30K is less than the lead's own $140.9K");
    assert.deepEqual([m.foot, m.two!.age, m.two!.tag, cell(m.two!.detail, "Not marked OG")], [null, "22m+", "most", "first seen under an hour ago"]);
    assert.deepEqual([s.two, s.foot, cell(s.lead.detail, "24 h"), cell(s.lead.detail, "Shown first")], [null, null, "no trades", undefined]);
    // the rows behind "Show all": the types the page is written against
    for (const x of [q, r, n]) {
      const d = await p.open(x.c.key), o = G.openedView(G.mergeOpened(d, null, false), x.g, x.c.coins[0], now);
      assert.deepEqual([o.rows.length, o.end, o.head], [1, null, "1 older"]);
      assert.deepEqual(d.also!.map((y) => y.mint), [x.c.coins[0].mint, x.g.second!.mint]);
      for (const y of [...d.rows, ...d.also!, x.g.second!] as GroupRow[]) {
        assert.deepEqual([typeof y.mint, typeof y.volume24hUsd, typeof y.live, typeof y.trading, typeof y.createdAt, typeof y.mcapUsd, y.pair === null || typeof y.pair.mint], ["string", "number", "boolean", "boolean", "number", "number", y.pair === null ? true : "string"]);
        assert.ok([y.buyers24h, y.top3Pct].every((z) => z === null || typeof z === "number") && (y.fee === null || typeof y.fee.kind === "string"));
      }
    }
  } finally { await p.close(); }
});

test("the list in use while the server moves on: no tag and no line outlives its figures, and no coin of the name goes missing", async () => {
  const p = await page(), { w } = p, name = "Move", a = w.put(1, name, { age: 20 * M, cap: 9000, v: 20_000, t3: 5, b: 90 }), o1 = w.put(2, name, { age: 2 * D, cap: 90_000, v: 100_000, t3: 5, b: 400 }); w.put(9, name, { age: 4 * D, cap: 9000, v: 400, t3: 5, b: 20 });
  try {
    const v = await p.read(1); let x = of(v, name, w.nowS());
    assert.deepEqual([x.c.coins[0].mint, x.two!.mint, x.two!.tag, x.foot!.n], [a, o1, "og", 3]);
    // the new coin passes it
    w.vol(a, 400_000, 5, 300, { cap: 9000 });
    x = of(await p.read(6, v, true), name, w.nowS());
    assert.deepEqual([x.two!.mint, x.two!.tag, cell(x.two!.detail, "Not marked OG"), cell(x.lead.detail, "24 h")], [o1, "also", "close: the new coin is at $420K", "$420K from 300 buyers"]);
    // a newer launch takes the top and another older coin the second row, after their waits
    const b = w.put(3, name, { age: 1, cap: 20_000, v: 80_000, t3: 5, b: 300 }), o2 = w.put(4, name, { age: 3 * D, cap: 90_000, v: 4_000_000, t3: 5, b: 900 });
    let h = await p.read(6, v, true); for (let i = 0; i < 8; i++) h = await p.read(30, h, true);
    x = of(h, name, w.nowS());
    assert.deepEqual([w.g.views.get(x.c.key).lead, w.g.views.get(x.c.key).second, x.c.coins[0].mint, x.two!.mint], [b, o2, a, o1], "the page keeps its two");
    assert.deepEqual([x.two!.tag, x.g.hourN, x.g.olderN], ["also", 1, 2]);
    const d = await p.open(x.c.key), o = G.mergeOpened(d, null, true), open = G.openedView(o, x.g, x.c.coins[0], w.nowS());
    assert.deepEqual([d.rows.map((r) => r.mint), open.rows.map((r) => r.mint), open.head, open.end], [[a, o1], [b, o2], "1 this hour · 2 older", "1 more: no buyers this hour, or under $5K in 24 h"]);
    // idle: the server's two, and the opened list turns round
    const idle = of(await p.read(6, h), name, w.nowS());
    assert.deepEqual([idle.c.coins[0].mint, idle.two!.mint, idle.two!.tag, G.openedView(o, idle.g, idle.c.coins[0], w.nowS()).rows.map((r) => r.mint)], [b, o2, "og", [a, o1]]);
  } finally { await p.close(); }
});
