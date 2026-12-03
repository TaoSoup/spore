#!/usr/bin/env node
// The Discover grouping replayed on frozen snapshots and scored against hand-labelled pairs (docs/STORY-LINKS-SPEC.md
// P4). Each snapshot (scripts/story-snapshot.mjs: the exact inputs of one stories build) is grouped again by
// lib/stories.mjs groupStories, in time order with one story memory carried through (sticky groups, as the server does),
// either as the page groups today (`now`: no story links) or with story links (`links`: the named things stored in the
// snapshot, or a --refs sidecar of hand-entered ones for snapshots taken before the tagger read them). Never a model call,
// never the database.
//
//   node scripts/story-replay.mjs --snaps <dir> --pairs <file> [--mode links|now] [--refs <file>] [--json]
//
// Scores per mode: pairwise precision over the labelled pairs (must-link pairs grouped / all labelled pairs grouped, so
// every cannot-link pair grouped costs), must-link recall (must-link pairs grouped / must-link pairs on the page), card
// coins without a `why`, cards joined only by an umbrella thing (every key of the card is a named thing "e:<id>" that is
// not specific, or whose name is on the umbrella list), the largest card's share of the page's coins (copies included;
// the highest over the snapshots), and over 2+ snapshots the churn: coins that changed card (or went to or from the
// loose list) and cards whose key changed from one build to the next. The gated mode (--mode, default links) must pass:
// precision >= 0.95, recall >= 0.7, no coin without a why, no umbrella-only card, and in links mode a largest share no
// higher than today's grouping (`now`, run alongside as the baseline). Exit 1 when a mark fails, 2 on bad input.
//
// pairs file: { "must": [[a, b, note]], "cannot": [[a, b, note]], "soft": [[a, b, note]], "umbrella": ["Bitcoin", ...] }.
// A side is a mint, a list of sides, or a selector over the snapshot's rows (every field given must match):
// { "mint", "name", "symbol" (case-insensitive), "narrative": title | [titles] (its tag), "narrativeHas": word (in its
// tag's title), "parent": parent mint, "not": a side whose coins are left out }. A pair counts on a snapshot when both coins are on the page (a card or the
// loose list; dust is not); a side that resolves to several coins makes one pair per coin. `soft` pairs are reported,
// not scored. `umbrella` (optional) replaces UMBRELLA_NAMES.
// refs sidecar: { "refs": { mint: [{ id, name, kind, how: "ref" | "parody" }] }, "specific": { id: bool },
// "started": { mint: unix s } }: overrides the snapshot's for the coins and ids it lists.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { groupStories } from "../lib/stories.mjs";
import { StoryMemory } from "../lib/story-memory.mjs";
import { entityKey } from "../lib/entities.mjs";

/** The pass marks (docs/STORY-LINKS-SPEC.md P4). */
export const MARKS = Object.freeze({ precision: 0.95, recall: 0.7 });
/** Names that may never join a card on their own, whatever the day counts say (the umbrella-only check). */
export const UMBRELLA_NAMES = Object.freeze(["Bitcoin", "Ethereum", "Solana", "Christmas", "Halloween", "Thanksgiving", "Donald Trump", "Trump", "Elon Musk", "Elon", "Pump.fun"]);

export function parseArgs(argv) {
  const o = { snaps: null, pairs: null, mode: "links", refs: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === "--snaps") { o.snaps = v; i++; }
    else if (a === "--pairs") { o.pairs = v; i++; }
    else if (a === "--mode") { o.mode = v; i++; }
    else if (a === "--refs") { o.refs = v; i++; }
    else if (a === "--json") o.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.snaps || !o.pairs) throw new Error("--snaps <dir> and --pairs <file> are required");
  if (o.mode !== "links" && o.mode !== "now") throw new Error("--mode must be links or now");
  return o;
}

/** The snapshots of `dir` (snap-*.json), oldest first. */
export function loadSnapshots(dir) {
  const files = readdirSync(dir).filter((f) => /^snap-\d+\.json$/.test(f));
  const snaps = files.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
  for (const s of snaps) if (!Array.isArray(s?.rows) || !Number.isFinite(s?.nowS)) throw new Error("a snapshot without rows or nowS");
  return snaps.sort((a, b) => a.nowS - b.nowS);
}

/** Checks a pairs file's shape; returns it with missing lists as []. */
export function checkPairs(p) {
  if (!p || typeof p !== "object") throw new Error("pairs: not an object");
  const out = { must: p.must ?? [], cannot: p.cannot ?? [], soft: p.soft ?? [], umbrella: Array.isArray(p.umbrella) ? p.umbrella : UMBRELLA_NAMES };
  for (const k of ["must", "cannot", "soft"]) {
    if (!Array.isArray(out[k])) throw new Error(`pairs: ${k} is not a list`);
    for (const e of out[k]) if (!Array.isArray(e) || e.length < 2 || e[0] == null || e[1] == null) throw new Error(`pairs: a ${k} entry is not [a, b, note]`);
  }
  return out;
}

const lc = (s) => String(s ?? "").toLowerCase();
const umbrellaNameSet = (names) => new Set(names.map((n) => entityKey(n)).filter(Boolean));

/**
 * The look-ups groupStories takes as `links` for snapshot `s`: its stored named things, its specific flags and story
 * starts, with the sidecar's (`side`) winning for what it lists. An id with no flag anywhere counts as specific unless its
 * name is on the umbrella list.
 */
export function linksOf(s, side = null, umbrella = UMBRELLA_NAMES) {
  const refs = { ...(s.refs ?? {}), ...(side?.refs ?? {}) };
  const flags = { ...(s.specific ?? {}), ...(side?.specific ?? {}) };
  const started = { ...(s.started ?? {}), ...(side?.started ?? {}) };
  const names = new Map();
  for (const list of Object.values(refs)) for (const x of list ?? []) if (Number.isInteger(x?.id) && !names.has(x.id)) names.set(x.id, x.name);
  const um = umbrellaNameSet(umbrella);
  const specific = (id) => (id in flags ? !!flags[id] : !um.has(entityKey(names.get(id) ?? "")));
  return { refsOf: (r) => refs[r.mint] ?? [], specific, startedOf: (m) => started[m] ?? null, names, refsN: Object.keys(refs).length };
}

/** groupStories over snapshot `s` (`links`: linksOf's, or null for the page as today), with `sticky` (a StoryMemory view) or none; `extra`: more groupStories options (scripts/head-replay.mjs: headFresh, unreadPosts, unreadPostOf). */
export function groupSnapshot(s, { links = null, sticky = null, extra = null } = {}) {
  const tags = s.tags ?? {}, tagging = s.tagging ?? Object.keys(tags).length > 0;
  // the wide parents (lib/wakeups.mjs wideParent) the snapshot saw; an older snapshot has none (its wakes may still name one)
  const wide = new Set(Array.isArray(s.wide) ? s.wide : []);
  return groupStories({
    rows: s.rows, postIdOf: (r) => s.ids?.[r.mint] ?? null, postOf: (id) => s.posts?.[id] ?? null,
    wakes: new Map(Object.entries(s.wakes ?? {})), nowMs: Number.isFinite(s.at) ? s.at : s.nowS * 1000,
    tagOf: tagging ? (r) => tags[r.mint] ?? null : null,
    newCoins1hOf: (id) => s.newCoins1h?.[id] ?? 0,
    subjectOf: tagging ? (t) => s.subjects?.[t.id] ?? null : null,
    answeredOf: (r) => !!s.answered?.[r.mint],
    keepAll: true, sticky, wideOf: (m) => wide.has(m), links: links ? { refsOf: links.refsOf, specific: links.specific, startedOf: links.startedOf } : null,
    ...(extra ?? null),
  });
}

const cardsOf = (g) => g?.all ?? g?.cards ?? [];
/** A card's identity across builds: its story id when it has one, else its key. */
export const cardId = (c) => (typeof c?.sid === "string" && c.sid ? c.sid : c?.key ?? null);

/** mint → card identity (null: loose) for every coin on the page, copies included (every loose coin: `looseAll`, the same as `loose` since nothing is cut); dust is not on the page. */
export function placements(g) {
  const m = new Map();
  for (const c of cardsOf(g)) for (const r of c.coins ?? []) { m.set(r.mint, cardId(c)); for (const cp of r.copies ?? []) m.set(cp.mint, cardId(c)); }
  for (const r of g?.looseAll ?? g?.loose ?? []) { if (!m.has(r.mint)) m.set(r.mint, null); for (const cp of r.copies ?? []) if (!m.has(cp.mint)) m.set(cp.mint, null); }
  return m;
}

/** The mints side `sel` names on snapshot `s` (any coin of its rows, page or not). */
export function resolveSide(sel, s) {
  if (typeof sel === "string") return [sel];
  if (Array.isArray(sel)) return [...new Set(sel.flatMap((x) => resolveSide(x, s)))];
  if (!sel || typeof sel !== "object") return [];
  const titles = sel.narrative == null ? null : new Set((Array.isArray(sel.narrative) ? sel.narrative : [sel.narrative]).map(lc));
  const not = sel.not != null ? new Set(resolveSide(sel.not, s)) : null;
  return s.rows.filter((r) => {
    if (not?.has(r.mint)) return false;
    if (sel.mint != null && r.mint !== sel.mint) return false;
    if (sel.name != null && lc(r.name) !== lc(sel.name)) return false;
    if (sel.symbol != null && lc(r.symbol).replace(/^\$/, "") !== lc(sel.symbol).replace(/^\$/, "")) return false;
    if (sel.parent != null && r.parent?.mint !== sel.parent) return false;
    const t = lc(s.tags?.[r.mint]?.title);
    if (titles && !titles.has(t)) return false;
    if (sel.narrativeHas != null && !(t && t.includes(lc(sel.narrativeHas)))) return false;
    return true;
  }).map((r) => r.mint);
}

/** The labelled pairs of one list on one snapshot: `{ n, linked, list: [{ a, b, note, linked, ca, cb }] }` (both coins on the page). */
export function scoreList(entries, s, where) {
  const seen = new Set(), list = [];
  for (const [A, B, note = ""] of entries) {
    for (const a of resolveSide(A, s)) for (const b of resolveSide(B, s)) {
      if (a === b || !where.has(a) || !where.has(b)) continue;
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const ca = where.get(a), cb = where.get(b);
      list.push({ a, b, note, linked: ca != null && ca === cb, ca, cb });
    }
  }
  return { n: list.length, linked: list.filter((x) => x.linked).length, list };
}

/** Card coins with no `why`, plus the grouping's own count of coins sent loose for want of one. */
export function noWhyOf(g) {
  let n = g?.stats?.noWhy ?? 0;
  for (const c of cardsOf(g)) for (const r of c.coins ?? []) if (!r.why || typeof r.why.how !== "string") n++;
  return n;
}

/** Cards every key of which is a named thing that is not specific or whose name is an umbrella: `[{ key, title }]`. */
export function umbrellaOnlyCards(g, links, umbrella = UMBRELLA_NAMES) {
  const um = umbrellaNameSet(umbrella), out = [];
  for (const c of cardsOf(g)) {
    const keys = c.keys ?? [c.key];
    if (!keys.length || !keys.every((k) => /^e:\d+$/.test(k))) continue;
    const bad = keys.every((k) => {
      const id = Number(k.slice(2));
      const name = c.entity?.id === id ? c.entity.name : links?.names?.get(id) ?? "";
      return (links ? !links.specific(id) : false) || um.has(entityKey(name));
    });
    if (bad) out.push({ key: c.key, title: c.entity?.name ?? c.narrative?.title ?? null });
  }
  return out;
}

/** The largest card's share of the page's coins (cards and loose, copies included). */
export function largestShare(g) {
  const where = placements(g), all = where.size;
  let top = 0;
  for (const c of cardsOf(g)) { let n = 0; for (const r of c.coins ?? []) n += 1 + (r.copies?.length ?? 0); if (n > top) top = n; }
  return all ? Math.round((top / all) * 1e4) / 1e4 : 0;
}

/**
 * Churn from one build to the next: `coinsMoved` (coins on both pages whose card changed, loose counted as a place) and
 * `cardsRekeyed` (cards of `cur` whose coins mostly sat in one card of `prev` under another identity).
 */
export function churnOf(prev, cur) {
  let coinsMoved = 0;
  for (const [m, k] of cur) if (prev.has(m) && prev.get(m) !== k) coinsMoved++;
  const byCard = new Map();
  for (const [m, k] of cur) {
    if (k == null) continue;
    const pk = prev.get(m);
    if (pk == null) continue;
    let f = byCard.get(k);
    if (!f) byCard.set(k, f = new Map());
    f.set(pk, (f.get(pk) ?? 0) + 1);
  }
  let cardsRekeyed = 0;
  for (const [k, f] of byCard) {
    const top = [...f].sort((p, q) => q[1] - p[1] || String(p[0]).localeCompare(String(q[0])))[0][0];
    if (top !== k) cardsRekeyed++;
  }
  return { coinsMoved, cardsRekeyed };
}

/** One mode over every snapshot, in time order, one story memory carried through. */
export function replayMode(snaps, pairs, { mode = "now", side = null } = {}) {
  const mem = new StoryMemory(), umbrella = pairs.umbrella ?? UMBRELLA_NAMES;
  const per = [], misses = [], hits = [], umbrellaCards = [], steps = [];
  let mustN = 0, mustLinked = 0, cannotN = 0, cannotLinked = 0, softN = 0, softLinked = 0, noWhy = 0, largest = 0, refsN = 0, prev = null;
  for (const s of snaps) {
    const links = mode === "links" ? linksOf(s, side, umbrella) : null;
    if (links) refsN = Math.max(refsN, links.refsN);
    const g = groupSnapshot(s, { links, sticky: mem.view(s.nowS) });
    mem.record(g, s.nowS);
    const where = placements(g);
    const must = scoreList(pairs.must, s, where), cannot = scoreList(pairs.cannot, s, where), soft = scoreList(pairs.soft, s, where);
    mustN += must.n; mustLinked += must.linked; cannotN += cannot.n; cannotLinked += cannot.linked; softN += soft.n; softLinked += soft.linked;
    for (const x of must.list) if (!x.linked && misses.length < 40) misses.push({ at: s.nowS, ...x });
    for (const x of cannot.list) if (x.linked && hits.length < 40) hits.push({ at: s.nowS, ...x });
    const nw = noWhyOf(g), uo = umbrellaOnlyCards(g, links, umbrella), share = largestShare(g);
    noWhy += nw; largest = Math.max(largest, share);
    for (const u of uo) umbrellaCards.push({ at: s.nowS, ...u });
    if (prev) steps.push({ at: s.nowS, ...churnOf(prev, where) });
    prev = where;
    per.push({ at: s.nowS, cards: cardsOf(g).length, coins: where.size, largest: share, noWhy: nw, umbrellaOnly: uo.length, must: [must.linked, must.n], cannot: [cannot.linked, cannot.n], soft: [soft.linked, soft.n] });
  }
  const grouped = mustLinked + cannotLinked;
  return {
    mode, snapshots: per, refsN,
    precision: grouped ? Math.round((mustLinked / grouped) * 1e4) / 1e4 : 1,
    recall: mustN ? Math.round((mustLinked / mustN) * 1e4) / 1e4 : null,
    must: { n: mustN, linked: mustLinked }, cannot: { n: cannotN, linked: cannotLinked }, soft: { n: softN, linked: softLinked },
    noWhy, umbrellaOnly: umbrellaCards, largest,
    churn: { steps, coinsMoved: steps.reduce((a, x) => a + x.coinsMoved, 0), cardsRekeyed: steps.reduce((a, x) => a + x.cardsRekeyed, 0) },
    misses, violations: hits,
  };
}

/** The pass marks of `r` (a replayMode result); `base`: the `now` run, for the largest-share mark in links mode. */
export function marksOf(r, base = null) {
  const out = [
    { mark: "precision", ok: r.precision >= MARKS.precision, value: r.precision, need: `>= ${MARKS.precision}` },
    { mark: "recall", ok: r.recall != null && r.recall >= MARKS.recall, value: r.recall, need: `>= ${MARKS.recall}${r.recall == null ? " (no must-link pair on these snapshots)" : ""}` },
    { mark: "noWhy", ok: r.noWhy === 0, value: r.noWhy, need: "0" },
    { mark: "umbrellaOnly", ok: r.umbrellaOnly.length === 0, value: r.umbrellaOnly.length, need: "0" },
  ];
  if (r.mode === "links" && base) out.push({ mark: "largest", ok: r.largest <= base.largest, value: r.largest, need: `<= ${base.largest} (today's grouping)` });
  return out;
}

/** The whole replay: the gated mode, and in links mode today's grouping beside it. */
export function replay(snaps, pairs, { mode = "links", side = null } = {}) {
  const p = checkPairs(pairs);
  const now = replayMode(snaps, p, { mode: "now" });
  const gated = mode === "links" ? replayMode(snaps, p, { mode: "links", side }) : now;
  const marks = marksOf(gated, mode === "links" ? now : null);
  return { snapshots: snaps.length, mode, now, ...(mode === "links" ? { links: gated } : null), marks, pass: marks.every((m) => m.ok) };
}

const pct = (x) => (x == null ? "-" : `${(x * 100).toFixed(1)}%`);
function report(r, snaps) {
  const name = new Map();
  for (const s of snaps) for (const row of s.rows) name.set(row.mint, `$${row.symbol} "${row.name}"`);
  const who = (m) => `${name.get(m) ?? m.slice(0, 8)}`;
  const lines = [`${r.snapshots} snapshot(s), gated mode: ${r.mode}`];
  for (const x of [r.now, r.links].filter(Boolean)) {
    lines.push("", `== ${x.mode}${x.mode === "links" && !x.refsN ? "  (no stored or sidecar named things: nothing to link)" : ""}`);
    lines.push(`precision ${pct(x.precision)}  recall ${pct(x.recall)}  must ${x.must.linked}/${x.must.n}  cannot grouped ${x.cannot.linked}/${x.cannot.n}  soft ${x.soft.linked}/${x.soft.n}`);
    lines.push(`no why ${x.noWhy}  umbrella-only cards ${x.umbrellaOnly.length}  largest card ${pct(x.largest)}  churn: ${x.churn.coinsMoved} coins moved, ${x.churn.cardsRekeyed} cards re-keyed over ${x.churn.steps.length} step(s)`);
    for (const m of x.violations) lines.push(`  cannot, grouped: ${who(m.a)} + ${who(m.b)} in ${m.ca}${m.note ? `  (${m.note})` : ""}`);
    for (const m of x.misses) lines.push(`  must, apart: ${who(m.a)} (${m.ca ?? "loose"}) / ${who(m.b)} (${m.cb ?? "loose"})${m.note ? `  (${m.note})` : ""}`);
    for (const u of x.umbrellaOnly) lines.push(`  umbrella-only card ${u.key} ${u.title ?? ""}`);
  }
  lines.push("", ...r.marks.map((m) => `${m.ok ? "pass" : "FAIL"}  ${m.mark} ${m.value ?? "-"} (${m.need})`), r.pass ? "PASS" : "FAIL");
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let o, snaps, pairs, side = null;
  try {
    o = parseArgs(process.argv.slice(2));
    snaps = loadSnapshots(resolve(o.snaps));
    if (!snaps.length) throw new Error(`no snap-*.json in ${o.snaps}`);
    pairs = JSON.parse(readFileSync(resolve(o.pairs), "utf8"));
    if (o.refs) side = JSON.parse(readFileSync(resolve(o.refs), "utf8"));
  } catch (e) { console.error(`story-replay: ${e.message}`); process.exit(2); }
  let r;
  try { r = replay(snaps, pairs, { mode: o.mode, side }); } catch (e) { console.error(`story-replay: ${e.message}`); process.exit(2); }
  console.log(o.json ? JSON.stringify(r, null, 2) : report(r, snaps));
  process.exit(r.pass ? 0 : 1);
}
