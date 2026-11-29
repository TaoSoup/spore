// Story memory (sticky groups, lib/stories.mjs head 6): what the Discover grouping placed where, so the next build keeps
// it. One per timeframe, held by lib/coinrows.mjs, in memory: a restart starts it empty and the first build after it
// groups afresh (the cards then are what the grouping alone makes, and are kept from there), except with
// STORY_LINKS=on, where `load` first fills it from the persisted stories (lib/story-ids.mjs).
//
// - coins: mint → { key, how, ref, nid, postId, parent, nids?, eid?, at, seenAt }: the card key the coin was last placed
//   in, the reason it was placed there (`how`: "post" | "family" | "narrative" | "subject", with story links also
//   "entity" | "parody" | "child"; `ref`: the evidence as a reader knows it; `nid`: its narrative tag then, `postId`:
//   the post it linked, `parent`: its family's parent mint, `nids`: a subject's narratives, `eid`: the named thing), since when (`at`, unix s) and when it was last in a card (`seenAt`). lib/stories.mjs holds a
//   coin in its card only while that reason still stands (its head, 6). A coin placed by name (a guest) is never
//   recorded. A coin not in any card for UNLISTED_S is forgotten: placed afresh when it returns.
// - cards: key → { firstAt, labelAt, seenAt, head, postId, lead }: when the key first led a card (a merge keeps the
//   older one), when a coin last carried that story's own label (`labelAt`), when the card was last built (`seenAt`),
//   its story as it stands (`head`, lib/stories.mjs headOf: lets the card lead again while no coin carries the label),
//   the post it shows (`postId`) and the coin its header line was taken from (`lead`, lib/coin-lines.mjs headerLine
//   `keep`). A card whose key has carried no label for UNLABELLED_S is forgotten, and its coins with it; so is a card
//   not built for UNLISTED_S.
// Both are bounded (COINS_MAX, CARDS_MAX): the least recently refreshed go first. Pure but for the clock it is given.

/** A coin (or card) not listed for this long (s) is forgotten: it is placed afresh. */
export const UNLISTED_S = 3_600;
/** A card whose story key has carried no label for this long (s) is forgotten, and its coins are placed afresh. */
export const UNLABELLED_S = 6 * 3_600;
/** Coins and cards remembered at most, per timeframe. */
export const COINS_MAX = 5_000, CARDS_MAX = 1_000;

export class StoryMemory {
  constructor({ coinsMax = COINS_MAX, cardsMax = CARDS_MAX } = {}) {
    this.coins = new Map(); // least recently refreshed first
    this.cards = new Map();
    this.coinsMax = coinsMax; this.cardsMax = cardsMax;
  }

  /** What lib/stories.mjs groupStories reads as `sticky` at `nowS`: only what has not run out. */
  view(nowS) {
    this.expire(nowS);
    return {
      holdOf: (mint) => {
        const c = this.coins.get(mint);
        return c ? { key: c.key, how: c.how, ref: c.ref, nid: c.nid, postId: c.postId, parent: c.parent, ...(c.nids ? { nids: c.nids } : null), ...(Number.isInteger(c.eid) ? { eid: c.eid } : null) } : null;
      },
      cardOf: (key) => { const c = this.cards.get(key); return c ? { at: c.firstAt, head: c.head, postId: c.postId } : null; },
    };
  }

  /** Stores a grouping's placements (groupStories' `placed`, `kept`, `liveKeys` with `sticky` given) made at `nowS`. */
  record(g, nowS) {
    if (!g?.placed) return;
    for (const [key, k] of g.kept) {
      const c = this.cards.get(key);
      const next = c ? { ...c, seenAt: nowS, head: k.head ?? c.head, postId: k.postId ?? null } : { firstAt: nowS, labelAt: nowS, seenAt: nowS, head: k.head, postId: k.postId ?? null, lead: null };
      if (g.liveKeys?.has(key)) next.labelAt = nowS;
      this.cards.delete(key); this.cards.set(key, next);
    }
    // a coin of a card not in `placed` (a guest, by name) is not refreshed: it runs out as an unlisted one would
    for (const [mint, p] of g.placed) {
      const key = p?.key;
      if (typeof key !== "string") continue;
      const c = this.coins.get(mint);
      this.coins.delete(mint);
      this.coins.set(mint, { key, how: p.how ?? null, ref: p.ref ?? null, nid: p.nid ?? null, postId: p.postId ?? null, parent: p.parent ?? null,
        ...(Array.isArray(p.nids) ? { nids: p.nids } : null), ...(Number.isInteger(p.eid) ? { eid: p.eid } : null), at: c?.key === key ? c.at : nowS, seenAt: nowS });
    }
    this.expire(nowS);
  }

  /**
   * Fills the memory from persisted story rows (lib/story-ids.mjs StoryIds.memoryRows, STORY_LINKS=on) after a restart:
   * `{ cards: [{ key, firstAt, labelAt, seenAt, head, postId, lead }], coins: [{ mint, key, how, ref, nid, postId, parent,
   * nids?, eid?, at, seenAt }] }`. What is already in memory wins; the usual expiry applies at `nowS`. Returns how many
   * cards and coins were taken.
   */
  load(rows, nowS) {
    let cards = 0, coins = 0;
    for (const c of rows?.cards ?? []) {
      if (typeof c?.key !== "string" || !c.head || this.cards.has(c.key)) continue;
      this.cards.set(c.key, { firstAt: c.firstAt, labelAt: c.labelAt ?? c.firstAt, seenAt: c.seenAt ?? c.labelAt ?? c.firstAt, head: c.head, postId: c.postId ?? null, lead: c.lead ?? null });
      cards++;
    }
    for (const m of rows?.coins ?? []) {
      if (typeof m?.mint !== "string" || typeof m.key !== "string" || this.coins.has(m.mint) || !this.cards.has(m.key)) continue;
      this.coins.set(m.mint, { key: m.key, how: m.how ?? null, ref: m.ref ?? null, nid: m.nid ?? null, postId: m.postId ?? null, parent: m.parent ?? null,
        ...(Array.isArray(m.nids) ? { nids: m.nids } : null), ...(Number.isInteger(m.eid) ? { eid: m.eid } : null), at: m.at ?? nowS, seenAt: m.seenAt ?? nowS });
      coins++;
    }
    if (Number.isFinite(nowS)) this.expire(nowS);
    return { cards, coins };
  }

  /** The coin the card `key`'s header line was taken from, or null. */
  leadOf(key) { return this.cards.get(key)?.lead ?? null; }
  /** Keeps `mint` as the coin card `key`'s header line comes from (a card not remembered: nothing). */
  setLead(key, mint) { const c = this.cards.get(key); if (c) c.lead = mint ?? null; }

  /** Forgets what ran out at `nowS` (see the head of the file) and trims to the caps. */
  expire(nowS) {
    for (const [key, c] of this.cards) if (nowS - c.labelAt > UNLABELLED_S || nowS - c.seenAt > UNLISTED_S) this.cards.delete(key);
    while (this.cards.size > this.cardsMax) this.cards.delete(this.cards.keys().next().value);
    for (const [mint, c] of this.coins) {
      if (nowS - c.seenAt > UNLISTED_S || !this.cards.has(c.key)) this.coins.delete(mint);
    }
    while (this.coins.size > this.coinsMax) this.coins.delete(this.coins.keys().next().value);
  }

  get size() { return { coins: this.coins.size, cards: this.cards.size }; }
}
