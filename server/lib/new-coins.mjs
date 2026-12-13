// New launches for Discover (GET /api/new, NEW_VIEW=on; docs/NEW-VIEW-SPEC.md 3.4): the tracked coins created in the last
// hour with a market cap of FLOOR_MCAP or more, as the same coin rows the story cards carry (lib/coinrows.mjs listRow),
// one card per name or linked X post. Built from the coin rows' own snapshot, so at most once every 5 s for everybody,
// in slices (lib/sliced.mjs); while a build runs the last body is served (as /api/stories). Nothing here asks the tagger
// to read a coin, queues a post or reads the chain; the one thing it queues is the reward read of the coins it lists
// (lib/rewards.mjs note, its own public RPC). Nothing is left out for its wording.
// The holder counts are asked for before the rows are made and given HOLDERS_WAIT_MS: after a start, or when nobody read
// the list for a while, the first body would have none, and the page's 5-holder minimum would show an empty list.
import { performance } from "node:perf_hooks";
import { runSliced } from "./sliced.mjs";
import { twinPart } from "./stories.mjs";
import { coinStoryLine, headerLine, nameOnly } from "./coin-lines.mjs";
import { STALE_MS, STALE_SNAP_MAX_MS } from "./coinrows.mjs";
import { PublicKey } from "./sdk.mjs";

export const NEW_TF = "5m", WINDOW_S = 3600, FLOOR_MCAP = 2_500;
/** `missed` (health): launches the trend gate still watches with this market cap and this many holding wallets. */
export const MISSED_MCAP = 4_000, MISSED_HOLDERS = 5;
/** A card that left the list keeps its key and its place for this long (ms). */
export const CARD_KEEP_MS = 10 * 60_000;
/** How long a build waits for the holder counts of its coins (ms); what is not counted by then comes with the next one. */
export const HOLDERS_WAIT_MS = 3_000;
const WHOLE = 1e6; // one token, base units
const r2 = (x) => Math.round(x * 100) / 100;

/** The groups of `rows`: the same normalised name (twinPart) or the same linked post (`postOf(row)`) is one; a name with no letter or digit joins nothing. */
export function groupNew(rows, postOf = () => null) {
  const up = rows.map((_, i) => i), first = new Map();
  const root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  rows.forEach((r, i) => {
    const n = twinPart(r.name), p = postOf(r);
    for (const k of [n && `n:${n}`, p && `p:${p}`]) { if (!k) continue; const j = first.get(k); if (j === undefined) first.set(k, i); else up[root(i)] = root(j); }
  });
  const by = new Map();
  rows.forEach((r, i) => { const k = root(i); if (!by.has(k)) by.set(k, []); by.get(k).push(r); });
  return [...by.values()];
}

/**
 * Keys and places of the cards, kept while they live: a group takes over the card that has its key coin, else one it
 * shares a coin with (its key coin fell below the floor), the oldest first; a new card's key is its oldest coin's mint
 * and its place the time of its newest coin now, which a coin joining later does not change.
 */
export class CardMemory {
  constructor() { this.cards = new Map(); } // key → { key, order, born, seen (ms), mints }
  assign(groups, nowMs) {
    for (const [k, e] of this.cards) if (nowMs - e.seen > CARD_KEEP_MS) this.cards.delete(k);
    const old = [...this.cards.values()].sort((a, b) => a.born - b.born), taken = new Set(), out = new Array(groups.length).fill(null);
    const sets = groups.map((g) => new Set(g.map((r) => r.mint)));
    const claim = (test) => sets.forEach((s, i) => { if (out[i]) return; const e = old.find((x) => !taken.has(x.key) && test(x, s)); if (e) { taken.add(e.key); out[i] = e; } });
    claim((e, s) => s.has(e.key));
    claim((e, s) => [...e.mints].some((m) => s.has(m)));
    groups.forEach((g, i) => {
      const o = g.reduce((a, b) => (b.createdAt < a.createdAt || (b.createdAt === a.createdAt && b.mint < a.mint) ? b : a));
      const e = out[i] ??= { key: o.mint, order: Math.max(...g.map((r) => r.createdAt)), born: nowMs };
      e.seen = nowMs; e.mints = sets[i]; this.cards.set(e.key, e);
    });
    return out.map((e) => ({ key: e.key, order: e.order }));
  }
}

/**
 * Runs the line code a few times on made-up texts, once, before the server answers anything: its regular expressions are
 * compiled on first use (once for Latin text, once for any other, again when they get hot), and met cold inside a build
 * one coin's line took up to 27 ms (measured Dec 13 2026).
 */
export function warmLines() {
  const texts = ["The first dog to walk across Nevada on its own, as told by a ranger in Reno last week", "A cat – the “mayor” of a small town – naps on the city hall desk 🐈 every day https://example.com/a @mayor $CAT", "東京の駅で毎朝電車を待つ犬の話 told by the station staff every single morning"];
  for (let i = 0; i < 4; i++) for (const t of texts) for (const f of [{ description: t }, { post: t }]) coinStoryLine(null, { name: i % 2 ? "Mayor Cat" : "駅の犬 Dog", symbol: "CAT", image: true, ...f }, { fallback: true });
}

export class NewCoins {
  /** `model`: the index; `rows`: its CoinRows (with the rewards and the holder book attached as `facts`); `gate`: () → lib/trend-gate.mjs TrendGate or null. */
  constructor({ model, rows = model?.coinRows, gate = () => null, now = Date.now, log = console } = {}) {
    this.model = model; this.rows = rows; this.gate = gate; this.now = now; this.log = log;
    this.hit = null; this.job = null; this.memory = new CardMemory(); this.names = new WeakMap(); this.q = null;
    this.stats = { builds: 0, lastMs: 0, maxSliceMs: 0, cards: 0, coins: 0, launched: null, missed: null, errors: 0, holdersLate: 0 };
  }

  /** The body, built when the snapshot moved on; with `stale` the last one is served while its rebuild runs (CoinRows.stories). */
  async serve({ stale = false } = {}) {
    const hit = this.hit;
    if (hit && hit.snap === this.rows.current()) return hit.body;
    const job = this.#run(), now = this.now();
    if (stale && hit && now - hit.builtAt < STALE_MS && now - hit.snap.at < STALE_SNAP_MAX_MS) return hit.body;
    return job;
  }
  #run() {
    if (this.job) return this.job;
    this.job = this.rows.snap().then(async (snap) => {
      const ctx = this.rows.listCtx(), found = (await runSliced(this.#candidatesGen(snap, ctx))).value, book = this.rows.facts?.book;
      if (book && found.length) { const mints = found.map((c) => c.mint); book.want(mints); if (!(await book.settled(mints, HOLDERS_WAIT_MS))) this.stats.holdersLate++; }
      const run = await runSliced(this.buildGen(snap, ctx, found));
      this.stats.builds++; this.stats.lastMs = r2(run.cpuMs); this.stats.lastStep = { ms: r2(run.maxStepMs), at: run.maxStepAt ?? null };
      if (run.maxSliceMs > this.stats.maxSliceMs) this.stats.maxSliceMs = r2(run.maxSliceMs);
      this.hit = { snap, body: run.value, builtAt: this.now() };
      return run.value;
    }).finally(() => { this.job = null; });
    this.job.catch((e) => { this.stats.errors++; this.log.warn?.(`new coins: ${e?.message ?? e}`); }); // logged when nobody waits for it
    return this.job;
  }

  /** The mints of the tracked coins created after `from` (unix s): the index on coins.created_at. */
  #createdSince(from) {
    this.q ??= this.model.db.db.prepare("SELECT mint FROM coins WHERE created_at > ? AND tracked = 1");
    return this.q.all(from).map((r) => r.mint);
  }

  /** The tracked coins of the hour before the snapshot with the market cap for it, in steps (a stored price is a read). */
  *#candidatesGen(snap, ctx) {
    const from = snap.nowS - WINDOW_S, mints = this.#createdSince(from), out = [];
    yield "candidates";
    let n = 0;
    for (const mint of mints) {
      if ((++n & 15) === 0) yield "caps";
      const c = this.model.coins.get(mint);
      if (c?.tracked && c.createdAt > from && this.rows.mcapUsdOf(c, ctx.px) >= FLOOR_MCAP) out.push(c);
    }
    return out;
  }
  /** One build over a coin-row snapshot and its candidates (`ctx`: their listCtx), in steps; returns the body. */
  *buildGen(snap, ctx, found) {
    const { model, rows } = this, nowS = snap.nowS, from = nowS - WINDOW_S, list = [];
    for (const c of found) {
      const r = rows.listRow(c, snap, NEW_TF, ctx); // a few stored prices and lines: each its own step
      yield "row";
      if (r.mcapUsd >= FLOOR_MCAP && !r.thin) list.push(r);
    }
    // 5-minute buyers first, as everywhere on Discover; then the cap, then the mint
    list.sort((a, b) => b.buyers5m - a.buyers5m || b.mcapUsd - a.mcapUsd || (a.mint < b.mint ? -1 : 1));
    const groups = groupNew(list, (r) => ctx.ids.get(r.mint) ?? null), places = this.memory.assign(groups, this.now());
    yield "group";
    const launches = model.waves?.launchesSince?.(from) ?? null;
    const counts = launches ? yield* this.#namesGen(groups, launches) : null;
    const cards = [];
    for (const [i, coins] of groups.entries()) {
      yield "card";
      const h = headerLine(coins.filter((r) => !nameOnly(r.storyLine)));
      const at = coins.map((r) => r.createdAt), post = rows.listPost(coins, { lead: h.mint, ids: ctx.ids, nowS });
      cards.push({
        key: places[i].key, kind: "new", coins,
        line: h.mint ? h.line : null, // null: the page says who launched it and when, never "No story yet"
        post, // as a stories card's: the page opens its words, or links to it while it is not read
        origin: rows.listOrigin(coins, { lead: h.mint, post, ids: ctx.ids, nowS }),
        firstAt: Math.min(...at), lastAt: Math.max(...at),
        launch: counts?.[i] ?? null, buyers5m: coins[0].buyers5m, order: places[i].order,
      });
    }
    // a wallet in three coins of a card is one buyer of the card
    const many = cards.filter((c) => c.coins.length > 1);
    if (many.length) { yield* rows.cardBuyersGen(snap, NEW_TF, many); for (const c of many) { c.buyers5m = c.buyers ?? c.buyers5m; delete c.buyers; } }
    cards.sort((a, b) => b.order - a.order || (a.key < b.key ? -1 : 1));
    for (const c of cards) delete c.order;
    yield "facts";
    yield* rows.factsGen(list, snap, NEW_TF);
    const missed = yield* this.#missedGen();
    Object.assign(this.stats, { cards: cards.length, coins: list.length, launched: launches?.length ?? null, missed });
    return { asOf: nowS, tf: NEW_TF, windowS: WINDOW_S, floorMcap: FLOOR_MCAP, launched: launches?.length ?? null, coins: list.length, cards };
  }

  /**
   * Each group's `launch`: how many coins of its name were launched in the hour and from how many wallets, every launch
   * counted (the plain SOL ones the index drops too). A group of several names (one post) gives its most launched one.
   */
  *#namesGen(groups, launches) {
    const by = new Map(); // normalised name → { name (as its first listed coin writes it), mints, wallets }
    const of = (key) => by.get(key);
    const add = (x, mint, wallet) => { if (x.mints.has(mint)) return; x.mints.add(mint); if (wallet) x.wallets.add(wallet); };
    for (const g of groups) for (const r of g) { const k = twinPart(r.name); if (k && !by.has(k)) by.set(k, { name: r.name, mints: new Set(), wallets: new Set() }); }
    let n = 0;
    for (const L of launches) {
      if ((++n & 255) === 0) yield "names";
      let k = this.names.get(L);
      if (k === undefined) this.names.set(L, k = twinPart(L.name));
      const x = k && of(k);
      if (x) add(x, L.mint, this.#launcher(L));
    }
    // a listed coin the ring missed (a gap in the stream) is still one launch
    for (const g of groups) for (const r of g) { const x = of(twinPart(r.name)), c = this.model.coins.get(r.mint); if (x) add(x, r.mint, c?.holderReward ? null : c?.launcher ?? null); }
    return groups.map((g) => {
      let best = null;
      for (const r of g) { const x = of(twinPart(r.name)); if (x && (!best || x.mints.size > best.mints.size)) best = x; }
      return best ? { name: best.name, wallets: Math.max(1, best.wallets.size), coins: best.mints.size } : null;
    });
  }
  /**
   * The wallet that launched `L` (lib/waves.mjs ring), or null. A holder-reward coin's creator is an account of its own,
   * one per coin, so counting it would make one person's five coins five wallets: the ring keeps the signer for those
   * (`by`); one restored from sqlite has only the creator, and an address no wallet can have is left out of the count.
   */
  #launcher(L) {
    if (L.by !== undefined) return L.by;
    if (this.model.coins.get(L.mint)?.holderReward) return (L.by = null);
    try { L.by = PublicKey.isOnCurve(new PublicKey(L.creator).toBytes()) ? L.creator : null; } catch { L.by = null; }
    return L.by;
  }

  /** Launches the trend gate still watches that would be listed if they were tracked: counted for health only, never listed. */
  *#missedGen() {
    const w = this.gate()?.watched, sol = this.model.solUsd;
    if (!w || !(sol > 0)) return null;
    let missed = 0, n = 0;
    for (const c of w.values()) {
      if ((++n & 255) === 0) yield "missed";
      const e = c.last, vt = Number(e?.virtualTokenReserves);
      if (!(vt > 0) || this.model.coins.get(c.mint)?.tracked) continue;
      if (!((Number(e.virtualQuoteReserves) / vt) * 1e6 * sol >= MISSED_MCAP)) continue; // lamports per base unit x 1 bn tokens
      const bal = new Map();
      for (const t of c.trades) bal.set(t.e.user, (bal.get(t.e.user) ?? 0) + (t.e.isBuy ? 1 : -1) * Number(t.e.tokenAmount));
      let h = 0; for (const v of bal.values()) if (v >= WHOLE) h++;
      if (h >= MISSED_HOLDERS) missed++;
      yield "missed coin";
    }
    return missed;
  }

  snapshot() { return { mode: "on", ...this.stats }; }
}
