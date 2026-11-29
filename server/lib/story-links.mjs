// Story links (docs/STORY-LINKS-SPEC.md P3, STORY_LINKS=shadow|on): two more kinds of label for lib/stories.mjs
// groupStories, read from what the narrative tagger stored per coin (lib/entities.mjs) and from the coins' parents.
// Pure: rows and look-ups in, labels out; no sqlite, no clock, no model call.
//
// - entity, key "e:<id>": a named thing (a person, organisation, product, event or real asset) that two or more coins on
//   the page carry, by a checked ref (its words are in the coin's own text) or by a parody (the coin's name spells out a
//   known ticker of that thing, checked by code), copies folded. Only a SPECIFIC thing makes a label: an umbrella (Trump,
//   Bitcoin, Christmas: lib/entities.mjs df, counted rows, no model judgement) makes none (counter `umbrella`), so a
//   $BTC "Big Titty Coin" parody joins no Bitcoin story and keeps its factual line.
// - child, key "c:<parent mint>": a coin priced in a parent coin that is on the page in a story, launched (its creation
//   time, else when it was first seen) at or after that story began (`startedOf(parent mint)`: the persisted story's
//   first time, else the story memory's; unknown: no label). The parent carries the label too.
// Both go through the chaining guard like narrative labels (lib/stories.mjs head 3): one shared name or one child never
// glues two stories of 2+ coins each together; two independent links do. A child label is anchored at its parent (its
// children belong on the parent's side): only a child that sits in another story is cut from it. Page rows are active now; across
// time a 36 h window is applied by the story ids (lib/story-ids.mjs).
import { createHash } from "node:crypto";

/** The label kinds this module adds. */
export const LINK_KINDS = Object.freeze(["entity", "child"]);

const fin = (x) => typeof x === "number" && Number.isFinite(x);

/**
 * The link labels of `live` (the page's rows after the dust floor, in order). `refsOf(row)`: the coin's stored refs
 * `[{ id, name, kind, how: "ref" | "parody" }]`; `specific(id)`: whether entity `id` may link stories; `startedOf(mint)`:
 * when the story holding that coin began (unix s) or null; `inStory(i)`: whether row i is in a story already (another
 * label, or held by its prior card); `copyKeyOf(i)`: copies are one coin. Returns `{ entity: [{ e: { id, name, kind },
 * idx: Map<index, "ref" | "parody"> }], child: [{ parent: { mint, symbol, image }, pi (the parent's index), idx: [child
 * indices] }], stats: { entity, child, umbrella } }`, each list in a fixed order (entity id, the parent's index).
 */
export function linkLabels({ live = [], refsOf = () => [], specific = () => false, startedOf = () => null, inStory = () => false, copyKeyOf = (i) => i } = {}) {
  const stats = { entity: 0, child: 0, umbrella: 0 };
  const byEnt = new Map();
  live.forEach((row, i) => {
    let refs = [];
    try { refs = refsOf(row) ?? []; } catch { refs = []; }
    const mine = new Map(); // entity id → { r, how }: a plain ref wins over a parody of the same thing
    for (const r of Array.isArray(refs) ? refs : []) {
      if (!r || !Number.isInteger(r.id) || r.id <= 0 || typeof r.name !== "string") continue;
      const how = r.how === "parody" ? "parody" : "ref";
      if (!mine.has(r.id) || how === "ref") mine.set(r.id, { r, how });
    }
    for (const [id, { r, how }] of mine) {
      let b = byEnt.get(id);
      if (!b) byEnt.set(id, b = { e: { id, name: r.name, kind: r.kind ?? null }, idx: new Map() });
      b.idx.set(i, how);
    }
  });
  const entity = [];
  for (const b of [...byEnt.values()].sort((x, y) => x.e.id - y.e.id)) {
    if (new Set([...b.idx.keys()].map((i) => copyKeyOf(i))).size < 2) continue;
    let ok = false;
    try { ok = !!specific(b.e.id); } catch { ok = false; }
    if (!ok) { stats.umbrella++; continue; }
    entity.push(b); stats.entity++;
  }
  const at = new Map();
  live.forEach((r, i) => { if (typeof r?.mint === "string" && !at.has(r.mint)) at.set(r.mint, i); });
  const kids = new Map(); // parent mint → { parent, pi, idx }
  live.forEach((row, i) => {
    const pm = row?.parent?.mint;
    if (typeof pm !== "string") return;
    const pi = at.get(pm);
    if (pi == null || pi === i) return;
    let inside = false;
    try { inside = !!inStory(pi); } catch { inside = false; }
    if (!inside) return;
    let s = null;
    try { s = startedOf(pm); } catch { s = null; }
    if (!fin(s)) return;
    const t = fin(row.createdAt) ? row.createdAt : fin(row.firstSeenAt) ? row.firstSeenAt : null;
    if (t == null || t < s) return;
    let k = kids.get(pm);
    if (!k) { const p = live[pi]; kids.set(pm, k = { parent: { mint: pm, symbol: p.symbol ?? row.parent?.symbol ?? null, image: p.image ?? null }, pi, idx: [] }); }
    k.idx.push(i);
  });
  const child = [...kids.values()].sort((x, y) => x.pi - y.pi);
  stats.child = child.length;
  return { entity, child, stats };
}

/**
 * What changed between two groupings of one page (shadow mode): `a` the page's (no links), `b` with links. Each is a
 * groupStories result (`all` when kept, else `cards`; `loose`). Returns `{ hash, cardsNow, cardsLinks, merges, splits,
 * moved, largestNow, largestLinks, noWhy, detail }`:
 * - `merges`: cards of `b` holding coins of two or more cards of `a`; `splits`: cards of `a` whose coins are in two or
 *   more cards of `b` (loose not counted as a card);
 * - `moved`: coins whose card in `b` is not where most of their `a` card went (or that went from a card to loose, or back);
 * - `largestNow` / `largestLinks`: the largest card's share of the page's coins (cards and loose, copies included);
 * - `detail`: up to 40 `{ mint, symbol, from, to }` moves (card keys, null for loose), for the table row;
 * - `hash`: a digest of the partition of `b` against `a`, so an unchanged diff is not written again.
 */
export function diffGroupings(a, b) {
  const cardsOf = (g) => g?.all ?? g?.cards ?? [];
  const where = (g) => {
    const m = new Map(), sym = new Map();
    for (const c of cardsOf(g)) for (const r of c.coins ?? []) { m.set(r.mint, c.key); sym.set(r.mint, r.symbol ?? null); for (const cp of r.copies ?? []) m.set(cp.mint, c.key); }
    for (const r of g?.looseAll ?? g?.loose ?? []) { if (!m.has(r.mint)) m.set(r.mint, null); sym.set(r.mint, r.symbol ?? null); for (const cp of r.copies ?? []) if (!m.has(cp.mint)) m.set(cp.mint, null); }
    return { m, sym };
  };
  const A = where(a), B = where(b);
  const mints = [...new Set([...A.m.keys(), ...B.m.keys()])].sort();
  // where each card of a mostly went
  const flow = new Map(); // a key → Map<b key, n>
  for (const x of mints) {
    const ka = A.m.get(x) ?? null, kb = B.m.get(x) ?? null;
    if (ka == null) continue;
    let f = flow.get(ka);
    if (!f) flow.set(ka, f = new Map());
    f.set(kb, (f.get(kb) ?? 0) + 1);
  }
  const mostly = new Map();
  for (const [ka, f] of flow) mostly.set(ka, [...f].sort((p, q) => q[1] - p[1] || String(p[0]).localeCompare(String(q[0])))[0][0]);
  let splits = 0;
  for (const f of flow.values()) if ([...f.keys()].filter((k) => k != null).length >= 2) splits++;
  const from = new Map(); // b key → Set of a keys
  for (const x of mints) {
    const ka = A.m.get(x) ?? null, kb = B.m.get(x) ?? null;
    if (kb == null || ka == null) continue;
    let s = from.get(kb);
    if (!s) from.set(kb, s = new Set());
    s.add(ka);
  }
  let merges = 0;
  for (const s of from.values()) if (s.size >= 2) merges++;
  let moved = 0;
  const detail = [];
  for (const x of mints) {
    const ka = A.m.get(x) ?? null, kb = B.m.get(x) ?? null;
    const ok = ka == null ? kb == null : mostly.get(ka) === kb;
    if (ok) continue;
    moved++;
    if (detail.length < 40) detail.push({ mint: x, symbol: B.sym.get(x) ?? A.sym.get(x) ?? null, from: ka, to: kb });
  }
  const largest = (g, all) => {
    let top = 0;
    for (const c of cardsOf(g)) { let n = 0; for (const r of c.coins ?? []) n += 1 + (r.copies?.length ?? 0); if (n > top) top = n; }
    return all ? Math.round((top / all) * 1e4) / 1e4 : 0;
  };
  const total = mints.length;
  const part = mints.map((x) => `${x}>${A.m.get(x) ?? "-"}>${B.m.get(x) ?? "-"}`).join("\n");
  return {
    hash: createHash("sha1").update(part).digest("hex").slice(0, 20),
    cardsNow: cardsOf(a).length, cardsLinks: cardsOf(b).length, merges, splits, moved,
    largestNow: largest(a, total), largestLinks: largest(b, total), noWhy: b?.stats?.noWhy ?? 0, detail,
  };
}
