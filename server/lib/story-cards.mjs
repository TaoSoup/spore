// STORY_CARDS=off|shadow|on (default off; docs: the README "STORY_CARDS" entry): the story index (lib/story-index.mjs,
// STORY_INDEX shadow + READ_ALL) on Discover's cards. A story is coins joined by a HARD link (the same X post, a post that
// quotes it, the same article, a mint named, a ticker named, the same logo), each join with its reason.
//
// New (lib/new-coins.mjs buildGen): groupNew takes a third key, `x:<sx story id>`, beside the same name (n:) and the same
// linked post (p:). The 8-name cap and the conflict count are read on the FINAL union (a name can chain two stories): a
// group of more than CARD_NAMES_MAX distinct names that the x: key widened is grouped again without x: (counted tooWide);
// a group holding coins of two sx stories is a conflict: kept as it was without x: (a name never chains two stories, as on
// Trending); two linked posts brought together only by x: are counted as a conflict and kept.
// Each card with a story member gets `story: { id, names, n, earlier, earlierN, moreInStory?, header? }`: the card's names (the page says
// "Also: ..." for those other than its lead's, at most 3, then "+N"), the story's earlier coins that are on no line of the
// card ("Earlier: ...", oldest first, `earlierN` of those read; their rows go under "Show all", lib/group-rows.mjs;
// `moreInStory`: members past the MEMBERS_READ read, not on the card, "N more in this story", never called earlier), and, when no coin of the card has
// a line, the post text of the earliest member that has one (`header`, its own words: never a model line).
// No duplicates: a mint shows once. Same-name coins on the card (its copies, its older coins) are the name path's, and so
// are all of them with GROUP_ROWS on (its "Show all" lists every coin of the name); with it off a coin of one of the card's
// names not on it is an earlier coin (counted sameName, never dropped unseen); same-ticker and OG_WOKE rows win over a story row in "Show all".
// Trending (lib/coinrows.mjs, after the grouping): trendingPass joins a story's cards and loose coins into one card (a hard
// link wins over a model split; the chaining guard is not read for it). The card first in rank keeps its key and header,
// the others' coins join it with `why: { how: "story", ref: <rule> }` (a coin with a why keeps it, `story: <rule>` beside); two or more loose coins of one story with no card
// become a card `x:<id>`. The same width cap; a union that would chain two stories through a card is not made (conflict).
// shadow: every count, the page unchanged (no `story`, no merge). off: nothing runs (byte-identical payloads). The index is
// null (STORY_INDEX off or READ_ALL missing): nothing runs, health says why. No fetch and no await: synchronous reads
// from memory or by primary key, MEMBERS_MAX members a story (cached in the index).
// Health `storyCards`: cardsWouldMerge, coinsMoved, cardsWithEarlier, earlierCoins, conflicts, tooWide, headerBorrowed,
// sameName (coins of one of the card's names not on it, shown in Earlier: GROUP_ROWS off), sameNameRows (the same, left to
// the name's rows of "Show all": GROUP_ROWS on), moreInStory,
// maxBuildMs, lag (join to card: builds a listed coin went without its story after its join was decided).
import { performance } from "node:perf_hooks";
import { twinPart, totals, NEW_S } from "./stories.mjs";
import { groupNew } from "./new-coins.mjs";

export const STORY_CARDS_MODES = Object.freeze(["off", "shadow", "on"]);
/** Names on the "Also" line, distinct names a card may hold through x:, earlier coins read a story, sent a card. */
export const LINE_MAX = 3, CARD_NAMES_MAX = 8, MEMBERS_READ = 12, EARLIER_SENT = 12;
/** Lag samples kept, listed coins remembered while they wait for a story. */
export const LAG_SAMPLES = 20, LAG_WAIT_MAX = 4_000;
const nameKey = (r) => twinPart(r?.name) || null;

export class StoryCards {
  /**
   * `mode`: off | shadow | on; `index`: lib/story-index.mjs StoryIndex or null (then nothing runs); `nameOf(mint)`: `{ name,
   * symbol }` of any coin (the model's, else the coin file's) or null.
   */
  constructor({ mode = "off", index = null, nameOf = () => null, now = Date.now, log = console } = {}) {
    this.mode = STORY_CARDS_MODES.includes(mode) ? mode : "off";
    this.index = index; this.nameOf = nameOf; this.now = now; this.log = log;
    this.c = { builds: 0, cardsWouldMerge: 0, coinsMoved: 0, cardsWithEarlier: 0, earlierCoins: 0, conflicts: 0, tooWide: 0, headerBorrowed: 0, sameName: 0, sameNameRows: 0, moreInStory: 0, cards: 0, maxBuildMs: 0, lastBuildMs: 0, errors: 0 };
    this.t = { builds: 0, cardsWouldMerge: 0, coinsMoved: 0, newCards: 0, conflicts: 0, tooWide: 0, maxMs: 0, lastMs: 0, errors: 0 };
    this.lag = { samples: [], maxBuilds: 0, maxMs: 0, over1: 0 };
    this.waiting = new Map(); this.sampled = new Set(); // mint → build times listed without its story; mints sampled
    this.cur = null; // the New build under way: { sx, at, ms }
  }
  /** Whether cards are worked out at all (shadow or on, and an index to read). */
  get active() { return this.mode !== "off" && !!this.index; }
  get on() { return this.mode === "on" && !!this.index; }
  #story(mint) { try { return this.index.storyOf(mint); } catch { this.c.errors++; return null; } }

  // ---------------------------------------------------------------- New
  /**
   * The groups of a New build's `list` (lib/new-coins.mjs groupNew; `postOf(row)` its linked post): on, with the x: key
   * and the width / conflict check on the final union; shadow and off, exactly groupNew's. Counts what x: changes.
   */
  groupNew(list, postOf, { nameRows = false } = {}) {
    const base = groupNew(list, postOf);
    this.cur = null;
    if (!this.active) return base;
    const t0 = performance.now(), at = this.now();
    Object.assign(this.c, { cardsWithEarlier: 0, earlierCoins: 0, headerBorrowed: 0, sameName: 0, sameNameRows: 0, moreInStory: 0, cards: 0 }); // this build's
    try {
      const sx = new Map();
      for (const r of list) { const s = this.#story(r.mint); if (s) sx.set(r.mint, s); }
      this.cur = { sx, at, ms: 0 };
      this.#lagNote(list, sx, at);
      const wide = groupNew(list, postOf, (r) => sx.get(r.mint)?.id ?? null);
      const baseOf = new Map();
      base.forEach((g, i) => { for (const r of g) baseOf.set(r.mint, i); });
      const out = [];
      let merged = 0, moved = 0, conflicts = 0, tooWide = 0;
      for (const g of wide) {
        const parts = [...new Set(g.map((r) => baseOf.get(r.mint)))];
        const ids = new Set(g.map((r) => sx.get(r.mint)?.id).filter((x) => x != null));
        const posts = new Set(g.map((r) => postOf(r)).filter((x) => x != null));
        if (ids.size >= 2 || (parts.length >= 2 && posts.size >= 2)) conflicts++;
        if (parts.length < 2) { out.push(g); continue; }
        // x: brought base groups together and the union holds two stories (a name shared by both): not made, as Trending
        if (ids.size >= 2) { for (const i of parts.sort((a, b) => a - b)) out.push(base[i]); continue; }
        const names = new Set(g.map((r) => nameKey(r) ?? r.mint));
        if (names.size > CARD_NAMES_MAX) { tooWide++; for (const i of parts.sort((a, b) => a - b)) out.push(base[i]); continue; }
        merged++; moved += g.length - Math.max(...parts.map((i) => base[i].length));
        out.push(g);
      }
      Object.assign(this.c, { builds: this.c.builds + 1, cardsWouldMerge: merged, coinsMoved: moved, conflicts, tooWide });
      // shadow: the earlier coins counted over the cards on would make (their headers are counted card by card: cardStory)
      if (!this.on) for (const g of out) this.#make(g, { nameRows, countEarlier: true, countHeader: false });
      return this.on ? out : base;
    } catch (e) { this.#fail(e); this.cur = null; return base; } finally { if (this.cur) this.cur.ms += performance.now() - t0; }
  }
  /** The lag from a join to the card: a listed coin's builds without its story after its join was decided. */
  #lagNote(list, sx, at) {
    for (const r of list) {
      const s = sx.get(r.mint);
      if (!s) { let w = this.waiting.get(r.mint); if (!w) { if (this.waiting.size >= LAG_WAIT_MAX) this.waiting.delete(this.waiting.keys().next().value); this.waiting.set(r.mint, w = []); } w.push(at); if (w.length > 8) w.shift(); continue; }
      if (this.sampled.has(r.mint)) continue;
      this.sampled.add(r.mint); if (this.sampled.size > LAG_WAIT_MAX) this.sampled.delete(this.sampled.values().next().value);
      const d = s.decidedAt, w = this.waiting.get(r.mint) ?? [];
      this.waiting.delete(r.mint);
      if (d == null) continue; // decided before this server started
      const builds = w.filter((x) => x >= d).length, ms = Math.max(0, at - d);
      this.lag.samples.push({ mint: r.mint, builds, ms }); if (this.lag.samples.length > LAG_SAMPLES) this.lag.samples.shift();
      if (builds > this.lag.maxBuilds) this.lag.maxBuilds = builds;
      if (ms > this.lag.maxMs) this.lag.maxMs = ms;
      if (builds > 1) this.lag.over1++;
    }
  }
  /**
   * A New card's `story` (on; null in shadow, or when no coin of the card is in a story). `coins`: the card's rows, lead first;
   * `copies`: the card's coins drawn elsewhere on it (its unlisted launches of its names, its older coins of the name:
   * `[{ mint }]`); `hasLine`: the card has a header of its own; `nameRows`: GROUP_ROWS on (its "Show all" lists every coin of
   * the card's names, so one of them is the name path's, not an earlier coin).
   */
  cardStory(coins, { copies = null, hasLine = true, nameRows = false } = {}) {
    if (!this.cur) return null;
    const t0 = performance.now();
    try {
      const s = this.#make(coins, { copies, hasLine, nameRows, countEarlier: this.on, countHeader: true });
      return this.on ? s : null;
    } finally { this.cur.ms += performance.now() - t0; }
  }
  /** The story payload of a group of rows, counted as asked; null when no coin of it is in a story. */
  #make(coins, { copies = null, hasLine = true, nameRows = false, countEarlier = true, countHeader = true } = {}) {
    try {
      const { sx } = this.cur, n = new Map();
      for (const r of coins) { const s = sx.get(r.mint); if (s) n.set(s.id, (n.get(s.id) ?? 0) + 1); }
      if (!n.size) return null;
      const id = [...n].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      const names = [], seen = new Set();
      for (const r of coins) { const k = nameKey(r) ?? r.mint; if (seen.has(k)) continue; seen.add(k); names.push(r.name ?? r.symbol ?? null); }
      const on = new Set(coins.map((r) => r.mint));
      for (const c of copies ?? []) if (c?.mint) on.add(c.mint);
      const lastMs = Math.max(...coins.map((r) => (Number.isFinite(r.createdAt) ? r.createdAt * 1000 : 0)));
      const members = this.index.membersOfStory(id, MEMBERS_READ), size = sx.get(coins.find((r) => sx.get(r.mint)?.id === id).mint).members ?? members.length;
      const earlier = [], read = new Set(members.map((m) => m.mint));
      for (const m of members) {
        if (on.has(m.mint)) continue; // on the card (its coins, its copies of its names)
        if (!(m.at <= lastMs)) continue; // launched after the card's newest coin: not earlier
        const nm = this.nameOf(m.mint) ?? null;
        // a coin of one of the card's names not on it: with GROUP_ROWS on it is a row of the name in "Show all" (counted
        // sameNameRows); off, nothing else shows it, so it is an earlier coin here (counted sameName), never dropped unseen
        if (nm && twinPart(nm.name) && seen.has(twinPart(nm.name))) {
          if (nameRows) { if (countEarlier) this.c.sameNameRows++; continue; }
          if (countEarlier) this.c.sameName++;
        }
        earlier.push({ mint: m.mint, name: nm?.name ?? null, ticker: nm?.symbol ?? null, rule: m.rule, at: m.at });
      }
      // the members past the ones read: the card's own coins among them left out; when the last one read is already newer
      // than the card's newest coin, every one past it is too (none). Never counted as "earlier": some may be newer.
      const ownPast = coins.filter((r) => sx.get(r.mint)?.id === id && !read.has(r.mint)).length;
      const lastRead = members.length ? members[members.length - 1].at : null;
      const moreInStory = members.length < MEMBERS_READ || !(lastRead <= lastMs) ? 0 : Math.max(0, size - members.length - ownPast);
      const earlierN = earlier.length;
      let header = null;
      if (!hasLine) {
        for (const m of members) { const p = this.index.postTextOf?.(m.mint); if (p) { header = { mint: m.mint, postId: p.postId, text: p.text.slice(0, 600) }; break; } }
        if (header && countHeader) this.c.headerBorrowed++;
      }
      if (countEarlier) { if (earlierN) { this.c.cardsWithEarlier++; this.c.earlierCoins += earlierN; } if (moreInStory) this.c.moreInStory += moreInStory; this.c.cards++; }
      return { id, names, n: names.length, earlier: earlier.slice(0, EARLIER_SENT), earlierN, ...(moreInStory ? { moreInStory } : null), ...(header ? { header } : null) };
    } catch (e) { this.#fail(e); return null; }
  }
  /** After a New build: its time. */
  endBuild() {
    if (!this.cur) return;
    const ms = Math.round(this.cur.ms * 100) / 100;
    this.c.lastBuildMs = ms; if (ms > this.c.maxBuildMs) this.c.maxBuildMs = ms;
    this.cur = null;
  }

  // ---------------------------------------------------------------- Trending
  /**
   * A Trending grouping `g` (lib/stories.mjs groupStories: `cards`, `loose`; `all` / `looseAll` are the same arrays): the
   * cards and loose coins of one sx story joined (on: in place; shadow: counted only). `nowS` for a moved coin's `isNew`.
   */
  trendingPass(g, { nowS = Math.floor(this.now() / 1000), count = true } = {}) {
    if (!this.active || !g || !Array.isArray(g.cards)) return g;
    const t0 = performance.now();
    try {
      const cards = g.cards, loose = Array.isArray(g.loose) ? g.loose : [];
      const units = [...cards.map((c) => ({ card: c, rows: c.coins ?? [] })), ...loose.map((r) => ({ row: r, rows: [r] }))];
      const up = units.map((_, i) => i), first = new Map(), sxOf = new Map();
      const root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
      let conflicts = 0;
      units.forEach((u, i) => {
        const ids = new Set();
        for (const r of u.rows) for (const m of [r.mint, ...(r.copies ?? []).map((c) => c.mint)]) { const s = this.#story(m); if (s) { ids.add(s.id); if (!sxOf.has(m)) sxOf.set(m, s); } }
        u.ids = ids;
        for (const id of ids) { const j = first.get(id); if (j === undefined) first.set(id, i); else up[root(i)] = root(j); }
      });
      const comps = new Map();
      units.forEach((u, i) => { if (!u.ids.size) return; const r = root(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); });
      // a lone card holding two stories: one conflict (a component of several units is counted once below)
      for (const idx of comps.values()) if (idx.length === 1 && units[idx[0]].card && units[idx[0]].ids.size >= 2) conflicts++;
      let merged = 0, moved = 0, newCards = 0, tooWide = 0;
      const drop = new Set(), dropLoose = new Set(), add = [];
      for (const idx of comps.values()) {
        if (idx.length < 2) continue;
        const us = idx.map((i) => units[i]), ids = new Set(us.flatMap((u) => [...u.ids]));
        if (ids.size >= 2) { conflicts++; continue; } // it would chain two stories through a card: not made
        const names = new Set(us.flatMap((u) => u.rows.map((r) => nameKey(r) ?? r.mint)));
        if (names.size > CARD_NAMES_MAX) { tooWide++; continue; }
        const id = [...ids][0], lead = us.find((u) => u.card) ?? null;
        const rest = us.filter((u) => u !== lead), rows = rest.flatMap((u) => u.rows);
        merged++; moved += rows.length;
        if (!lead) newCards++;
        if (this.mode !== "on") continue;
        // a moved coin that had a why (a pair, the same name) keeps it; the story join's rule goes beside it (`story`)
        const why = (r) => { const ref = sxOf.get(r.mint)?.rule ?? (r.copies ?? []).map((c) => sxOf.get(c.mint)?.rule).find(Boolean) ?? null; return r.why && typeof r.why === "object" && r.why.how ? { ...r.why, story: ref } : { how: "story", ref }; };
        if (lead) {
          const c = lead.card, grouped = Array.isArray(c.coins) && c.coins.some((r) => "isNew" in r);
          const add2 = rows.map((r) => ({ ...r, why: why(r), ...(grouped ? { isNew: typeof r.createdAt === "number" && r.createdAt > nowS - NEW_S } : null) }));
          c.coins = [...c.coins, ...add2];
          const t = totals(c.coins); c.buyers5m = t.buyers5m; c.coinsN = t.coinsN;
          if (typeof c.newN === "number") { c.newN = c.coins.filter((r) => r.isNew).length; c.olderN = c.coins.length - c.newN; }
          const keys = [...(c.keys ?? [c.key])];
          for (const u of rest) if (u.card) for (const k of u.card.keys ?? [u.card.key]) if (!keys.includes(k)) keys.push(k);
          if (keys.length > 1) c.keys = keys;
          const parts = [...(c.parts ?? [])];
          for (const u of rest) if (u.card) parts.push(...(u.card.parts ?? []));
          if (parts.length) c.parts = parts;
          c.storyX = { id, coinsN: add2.length };
        } else {
          const rs = rows.map((r) => ({ ...r, why: why(r), isNew: typeof r.createdAt === "number" && r.createdAt > nowS - NEW_S }));
          const top = [...rs].sort((a, b) => (b.buyers5m ?? 0) - (a.buyers5m ?? 0) || (a.mint < b.mint ? -1 : 1))[0], t = totals(rs), newN = rs.filter((r) => r.isNew).length;
          add.push({ kind: "narrative", key: `x:${id}`, narrative: { id: top.narrative?.id ?? 0, title: top.name ?? top.symbol ?? String(id), theme: top.narrative?.theme ?? "other", newCoins1h: 0 }, storyX: { id, coinsN: rs.length }, post: null, family: null, buyers5m: t.buyers5m, coinsN: t.coinsN, newN, olderN: rs.length - newN, coins: rs });
        }
        for (const u of rest) { if (u.card) drop.add(u.card); else dropLoose.add(u.row); }
      }
      if (count) Object.assign(this.t, { builds: this.t.builds + 1, cardsWouldMerge: merged, coinsMoved: moved, newCards, conflicts, tooWide });
      if (this.mode === "on" && (drop.size || dropLoose.size || add.length)) {
        // in place: `all` / `looseAll` are the same arrays
        for (let i = cards.length - 1; i >= 0; i--) if (drop.has(cards[i])) cards.splice(i, 1);
        cards.push(...add);
        for (let i = loose.length - 1; i >= 0; i--) if (dropLoose.has(loose[i])) loose.splice(i, 1);
      }
    } catch (e) { this.t.errors++; this.#fail(e); } finally {
      const ms = Math.round((performance.now() - t0) * 100) / 100;
      if (count) { this.t.lastMs = ms; if (ms > this.t.maxMs) this.t.maxMs = ms; }
    }
    return g;
  }

  #fail(e) { this.c.errors++; if (this.c.errors <= 5 || this.c.errors % 100 === 0) this.log.warn?.(`story cards: ${String(e?.message ?? e).slice(0, 160)}`); }
  /** Health `storyCards`. */
  snapshot() {
    const s = this.lag.samples;
    return {
      mode: this.mode, active: this.active, ...(this.index ? null : { why: "STORY_CARDS needs STORY_INDEX shadow and READ_ALL: nothing runs" }),
      new: { ...this.c }, trending: { ...this.t },
      lag: { samples: s.length, maxBuilds: this.lag.maxBuilds, maxMs: this.lag.maxMs, over1: this.lag.over1, last: s.slice(-5) },
    };
  }
}
