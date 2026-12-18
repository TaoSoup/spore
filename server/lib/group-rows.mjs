// Grouped coins on a New card (GET /api/new `card.group`, GROUP_ROWS=on; docs/NEW-VIEW-SPEC.md 9). A card is one name or one
// linked post, and a name is often launched many times: the page draws one new coin, one second row (the most traded other
// coin of that name) and "Show all". Everything that choice rests on is worked out here: which launch leads, which coin is
// second and what its tag may say, how the coins differ (pair, fee), and the rows of "Show all" (GET /api/new/group/:key).
// Facts about trading only: nothing here may be read as "this is the right one".
//
// The measure is broad volume: a coin's 24 h volume without its three biggest wallets (both directions). Volume alone is
// led by a coin three wallets trade with each other ($698K from 3 buyers, Dec 14 2026).
//
// Where the figures come from:
// - volume, last trade, pair, market cap, fee label, holders: memory (a market cap of a coin with no model price is one
//   indexed read of its newest stored trade, as everywhere; the age of a coin whose launch was not seen is one indexed read of its first
//   stored trade, once per coin and then remembered: lib/coinrows.mjs firstSeenOf);
// - wallets of a coin under an hour old: one stepped pass over the held trades a build (lib/coinrows.mjs spreadGen);
// - wallets of an older coin: lib/wallet-spread.mjs, a worker thread. Never a trades query over a coin on the main thread.
// No request of any kind but one: the free reward reader is told of the second row's coin (lib/rewards.mjs note, capped there).
// All of it only adds `group` to a card: a fault in it drops that field, never the card or the list.
// SAME_TICKER=on (`ticks`, lib/same-ticker.mjs; docs/NEW-VIEW-SPEC.md 9.1) adds coins of another name with the lead's ticker that rule D
// links to the card: the second row only when no coin of the name trades, "Show all" after the coins of the name. A fault in it drops only those.
// STORY_CARDS=on (lib/story-cards.mjs): a card's `story.earlier` coins (the story index's members on no line of the card) are
// "Show all"'s story rows (`group.storyN`, the opened body's `story`, each with tag "story" and its join rule), after every
// other part: a coin that is one of the card's own, a same-ticker or an OG_WOKE row is shown there and not again. They are
// never the lead or the second row, and count in neither `n` nor the "differ" flags. A fault in them drops only those.
import { runSliced } from "./sliced.mjs";
import { twinPart } from "./stories.mjs";
import { imageProxyUrl } from "./meta.mjs";
import { postOf } from "./narrative.mjs";
import { TF_KEYS } from "./coinrows.mjs";
import { SOL_MINT } from "./jupiter.mjs";
import { fold, matchD, postIdOf, cidOf, pairOf, POOL_MAX, OPEN_TICK_MAX } from "./same-ticker.mjs";

const HOUR = 3600, DAY_S = 86_400;
/** A same-ticker candidate launched more than this after the card's first coin is left out (s): the window rule D was judged on. */
const LATE_S = 15 * 60;
/** Trading: a trade in the last LIVE_S, TRADING_VOL of 24 h volume and TRADING_BROAD of it without the three biggest wallets. */
export const LIVE_S = 30 * 60, TRADING_VOL = 5_000, TRADING_BROAD = 1_000;
/** Real buying: this market cap, this many $1+ buyers, at most this share of the volume from three wallets (%). */
export const REAL_MCAP = 4_000, REAL_BUYERS = 12, REAL_TOP3 = 50;
/** The page's default minimums are REAL_MCAP and this many holders (one not counted passes): a launch under them leads only when no other is left. */
export const LEAD_HOLDERS = 5;
/** The coin that leads keeps its place down to this market cap and up to this share; a new one must have qualified this long (ms). */
export const KEEP_MCAP = 2_400, KEEP_TOP3 = 60, LEAD_HOLD_MS = 20_000;
/** A coin whose wallets are not counted waits this long before it may be the second row; a change of that row must hold this long (ms). */
export const UNKNOWN_WAIT_MS = 20_000, SECOND_HOLD_MS = 3 * 60_000;
/** OG: this much broad volume and this many times every other coin's; kept down to the second pair. A coin gains "og" after OG_TAG_HOLD_MS, "most" after TAG_HOLD_MS, and loses either at once. */
export const OG_BROAD = 25_000, OG_AHEAD = 2, OG_KEEP_BROAD = 15_000, OG_KEEP_AHEAD = 1.2, OG_TAG_HOLD_MS = 15 * 60_000, TAG_HOLD_MS = 3 * 60_000;
/** Older coins of the lead's name whose wallets are asked for, per card, and how long a build waits for ones it asked for first (ms). */
export const ASK_PER_CARD = 4, SPREAD_WAIT_MS = 1_500;
/** "Show all": rows at most, spreads asked for a call, an answer's life, answers kept, how long a card that left can still be opened (ms). */
export const OPEN_MAX = 20, OPEN_ASK = 6, OPEN_TTL_MS = 15_000, OPEN_KEPT = 40, VIEW_KEEP_MS = 10 * 60_000;
/** What is remembered of a card that is not listed any more is forgotten after this (ms). */
export const STATE_KEEP_MS = 30 * 60_000;
/** The same fault, or another one within this time, is not logged again (ms); every one is counted. */
export const FAIL_LOG_MS = 60_000;
const SAYS_MAX = 60, NEAR = 3, MIX_MS = 60_000;

const cents = (x) => Math.round(x * 100) / 100;
const byMint = (a, b) => (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0);

// ---------------------------------------------------------------- the rules, pure
/** Volume without the three biggest wallets, or null while their share (whole %) is not known. */
export const broadOf = (usd, top3Pct) => (usd > 0 ? (top3Pct === null ? null : usd * (1 - top3Pct / 100)) : 0);
/** A coin's broad volume as a rival: one not counted may have all of its volume. */
const boundOf = (m) => m.broad ?? m.usd;

/**
 * The order of a card's launches: `cands` `[{ mint, createdAt, mcapUsd, buyers, top3Pct, holders? }]` (`buyers` since launch), `s` what
 * the last call returned (null: first sight). The newest with real buying leads, else the one with the most buyers, the ones
 * the page lists by default before the others (the page draws the first that passes its minimums, and the second row and its tag are worked out beside the first); a new
 * leader must have qualified for LEAD_HOLD_MS, the old one keeps its place within KEEP_MCAP and KEEP_TOP3. Returns
 * `{ order: [mint], why: "real" | "kept" (it has lost it, within those limits) | "buyers", mint, real, qual, next }`; `s` is not changed.
 */
export function leadOrder(cands, s, now) {
  const listed = (c) => c.mcapUsd >= REAL_MCAP && !(c.holders < LEAD_HOLDERS), isReal = (c) => listed(c) && c.buyers >= REAL_BUYERS && c.top3Pct !== null && c.top3Pct <= REAL_TOP3;
  const newest = (a, b) => b.createdAt - a.createdAt || byMint(a, b);
  const real = cands.filter(isReal).sort(newest), qual = new Map(real.map((c) => [c.mint, s?.qual.get(c.mint) ?? now]));
  const cur = s ? cands.find((c) => c.mint === s.mint) ?? null : null;
  const most = (a, b) => listed(b) - listed(a) || b.buyers - a.buyers || (b === cur) - (a === cur) || newest(a, b);
  const kept = !!cur && s.real && cur.mcapUsd >= KEEP_MCAP && !(cur.top3Pct > KEEP_TOP3);
  const held = real.find((c) => now - qual.get(c.mint) >= LEAD_HOLD_MS) ?? null;
  let lead, next = null;
  if (!cur) lead = held ?? real[0] ?? [...cands].sort(most)[0];
  else if (kept || isReal(cur)) lead = held && newest(held, cur) < 0 ? held : cur;
  else if (real.length) lead = held ?? (s.real ? real[0] : cur);
  else {
    const top = [...cands].sort(most)[0];
    if (top === cur || s.real) lead = top; // the one that led on real buying has lost it: no wait
    else { next = s.next?.mint === top.mint ? s.next : { mint: top.mint, at: now }; lead = now - next.at >= LEAD_HOLD_MS ? top : cur; if (lead === top) next = null; }
  }
  const isLeadReal = isReal(lead) || (lead === cur && kept);
  const rest = [...real.filter((c) => c !== lead), ...cands.filter((c) => c !== lead && !isReal(c)).sort(most)];
  return { order: [lead, ...rest].map((c) => c.mint), why: isReal(lead) ? "real" : isLeadReal ? "kept" : "buyers", mint: lead.mint, real: isLeadReal, qual, next };
}

/**
 * The second row among `cands` (trading coins with the lead's name, `[{ mint, usd, broad }]`): the most broad volume. One whose wallets
 * are not counted never takes it from one that is, and alone waits UNKNOWN_WAIT_MS; a change must hold SECOND_HOLD_MS, at
 * once when the shown one is no candidate any more. Returns `{ mint (null: none), next, first }`; `s` is not changed.
 */
export function secondRow(cands, s, now) {
  const first = new Map(cands.filter((c) => c.broad === null).map((c) => [c.mint, s?.first.get(c.mint) ?? now]));
  const known = cands.filter((c) => c.broad !== null).sort((a, b) => b.broad - a.broad || b.usd - a.usd || byMint(a, b));
  const best = known[0] ?? cands.filter((c) => c.broad === null && now - first.get(c.mint) >= UNKNOWN_WAIT_MS).sort((a, b) => b.usd - a.usd || byMint(a, b))[0] ?? null;
  const cur = s?.mint ? cands.find((c) => c.mint === s.mint) ?? null : null;
  if (!cur || !best || best === cur) return { mint: (best ?? cur)?.mint ?? null, next: null, first };
  if (cur.broad === null && best.broad !== null) return { mint: best.mint, next: null, first };
  const next = s.next?.mint === best.mint ? s.next : { mint: best.mint, at: now };
  return now - next.at >= SECOND_HOLD_MS ? { mint: best.mint, next: null, first } : { mint: cur.mint, next, first };
}

/**
 * What the figures say of the second row `x` (`{ mint, usd, broad, ageS (null: not known) }`) beside `lead` and the group's other
 * coins `others`: `{ tag, why?, rivalUsd? }`. `og`: it is tagged "og" now, so the lower limits count.
 */
export function tagOf(x, lead, others, { og = false } = {}) {
  const rival = others.reduce((a, b) => (a === null || boundOf(b) > boundOf(a) ? b : a), null), l = boundOf(lead), r = rival ? boundOf(rival) : 0, top = Math.max(l, r);
  if (x.broad === null) return { tag: "also", why: "unknown" };
  const old = x.ageS !== null && x.ageS > HOUR;
  if (old && x.broad >= (og ? OG_KEEP_BROAD : OG_BROAD) && x.broad >= (og ? OG_KEEP_AHEAD : OG_AHEAD) * top) return { tag: "og" };
  const tag = x.broad > top ? "most" : "also";
  if (!old) return { tag, why: "young" };
  if (x.broad < OG_BROAD) return { tag, why: "small" };
  if (x.broad < OG_AHEAD * l) return { tag, why: "lead", rivalUsd: cents(lead.usd) };
  return { tag, why: "close", rivalUsd: cents(rival.usd) };
}

const CLAIM = { also: 0, most: 1, og: 2 };
/**
 * The tag shown: `t` (tagOf's), `s` the last call's answer for the same row or null (the first is at once, also the first with its wallets
 * counted). One that says more must hold first; one that says less is at once, so no tag outlives the figures beside it.
 */
export function holdTag(t, s, now) {
  const known = t.why !== "unknown";
  if (!s || (!s.known && known)) return { tag: t.tag, known, next: null };
  if (t.tag === s.tag) return { tag: s.tag, known: s.known || known, next: null };
  if (CLAIM[t.tag] < CLAIM[s.tag]) return { tag: t.tag, known: s.known, next: null };
  const next = s.next?.tag === t.tag ? s.next : { tag: t.tag, at: now };
  return now - next.at >= (t.tag === "og" ? OG_TAG_HOLD_MS : TAG_HOLD_MS) ? { tag: t.tag, known, next: null } : { tag: s.tag, known: s.known, next };
}

const FEE = new Set(["fee", "fees"]), GIVE = new Set([...FEE, "donate", "charity", "proceeds"]);
const NOT = new Set(["no", "not", "never", "without", "zero", "cannot", "dont", "don", "doesnt", "doesn", "wont", "won", "isnt", "isn", "arent", "aren"]);
const PLAIN = new Set(["with", "from", "that", "this", "your", "them", "they", "have", "will"]);
/**
 * The words of a coin's own post that name where its fee goes, or null: for a GitHub fee "github" near "fee(s)", for a charity a
 * word of its name (four letters or more, its first five or more count) near fee(s), donate, charity or proceeds; near: at most three words on, in one
 * sentence, and not taken back just before ("no fees to github"). The quote runs from the one to the other, lower case.
 */
export function saysOf(fee, text) {
  if (typeof text !== "string" || !text || (fee?.kind !== "github" && !(fee?.kind === "charity" && fee.name))) return null;
  const t = text.slice(0, 4_000).replace(/https?:\/\/(www\.)?/gi, ""), words = [...t.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((m) => ({ w: m[0].toLowerCase(), i: m.index, e: m.index + m[0].length }));
  const name = fee.kind === "charity" ? [...fee.name.toLowerCase().matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((m) => m[0]).filter((w) => w.length >= 4 && !PLAIN.has(w)) : null;
  const about = name ? (w) => w.length >= 4 && name.some((n) => n === w || n === `${w}s` || w === `${n}s` || (w.length >= 5 && n.startsWith(w))) : (w) => w === "github", near = name ? GIVE : FEE;
  let best = null;
  for (let i = 0; i < words.length; i++) {
    if (!near.has(words[i].w)) continue;
    for (let j = Math.max(0, i - NEAR); j <= Math.min(words.length - 1, i + NEAR); j++) {
      if (j === i || !about(words[j].w) || (best && Math.abs(i - j) >= best.d)) continue;
      const a = Math.min(i, j), b = Math.max(i, j);
      if (/[.!?;…]/.test(t.slice(words[a].e, words[b].i))) continue;
      if (words.slice(Math.max(0, a - NEAR), a).some((x) => NOT.has(x.w) && !/[.!?;…]/.test(t.slice(x.e, words[a].i)))) continue;
      best = { d: b - a, a, b };
    }
  }
  const q = best && t.slice(words[best.a].i, words[best.b].e).replace(/\s+/g, " ").toLowerCase();
  return q && q.length <= SAYS_MAX ? q : null;
}

// ---------------------------------------------------------------- the list's groups
export class GroupRows {
  /** `model`: the index (its coinRows with the rewards and the holder book as `facts`); `older`: the list's OlderNames; `spreads`: lib/wallet-spread.mjs SpreadBook. */
  constructor({ model, rows = model?.coinRows, older, spreads, ticks = null, now = Date.now, log = console } = {}) {
    this.model = model; this.rows = rows; this.older = older; this.spreads = spreads; this.now = now; this.log = log;
    this.ticks = ticks;      // lib/same-ticker.mjs SameTicker (SAME_TICKER=on, index.mjs) or null: nothing of it runs
    this.woke = null;        // lib/og-woke.mjs OgWoke (OG_WOKE=shadow|on, index.mjs) or null: nothing of it runs
    older.keepMints = true;
    this.state = new Map();  // card key → { seen (ms), lead: leadOrder's, second: secondRow's, tag: holdTag's with its mint, tick?: secondRow's over the same-ticker coins }
    this.views = new Map();  // card key → { seen (ms), lead, second, n, members }: what "Show all" opens
    this.opened = new Map(); // card key → { at (ms), lead, second, body }, oldest first
    this.jobs = new Map();   // card key → its answer under way
    this.mixes = new WeakMap(); // a name's count (older-names) → { at, pairs, fees }: what its untraded coins add to the two "differ" flags
    this.ringAt = -Infinity; this.ms = 0; this.failed = null; this.failedAt = -Infinity;
    // the quote's regular expressions are compiled on first use: here, not inside a build's step (lib/new-coins.mjs warmLines)
    for (let i = 0; i < 4; i++) for (const t of ["All fees go to his GitHub, said the “author”", "東京の駅 fees to the red cross 🐈"]) { saysOf({ kind: "github" }, t); saysOf({ kind: "charity", name: "Red Cross 東京" }, t); }
    this.stats = { cards: 0, second: 0, og: 0, most: 0, late: 0, opens: 0, errors: 0, lastError: null, lastMs: 0, waitMs: 0, lastStep: null, maxStepMs: 0 };
  }
  stop() { return this.spreads.stop(); }
  /** A lasting fault comes once a card a build: counted each time, logged when it is a new one. */
  #fail(e, what) {
    const why = String(e?.message ?? e).slice(0, 160), now = this.now();
    this.stats.errors++; this.stats.lastError = why;
    if (why === this.failed || now - this.failedAt < FAIL_LOG_MS) return;
    this.failed = why; this.failedAt = now; this.log.warn?.(`group rows: ${what}: ${why}`);
  }
  async #run(gen) {
    const r = await runSliced(gen);
    if (r.maxStepMs > this.stats.maxStepMs) { this.stats.maxStepMs = cents(r.maxStepMs); this.stats.lastStep = r.maxStepAt ?? null; }
    this.ms += r.cpuMs;
    return r.value;
  }

  /** Puts `group` on the cards of a list build's `body` (not served yet); `launches`: the hour's (lib/launch-ring.mjs) or null, `names`: their name keys kept by launch. */
  // `fast` (OG_WOKE on, an older coin woke for a listed launch): the spread wait is skipped (the spreads are still asked
  // for: the next build has them); `hurry()`: a promise that ends the wait early (a wake during this build); `waitedMs`: the
  // build's holder wait, for OG_WOKE's lag counts
  async add(body, snap, ctx, launches, names = new WeakMap(), { fast = false, hurry = null, waitedMs = 0 } = {}) {
    this.ms = 0;
    try {
      const { sets, first } = await this.#run(this.#gatherGen(body.cards, snap, launches, names)), t = this.now();
      if (first.length && !fast) {
        const w = this.spreads.settled(first, SPREAD_WAIT_MS);
        if (!(await (hurry ? Promise.race([w, hurry()]) : w))) this.stats.late++;
      }
      this.stats.waitMs = this.now() - t;
      this.waited = Math.max(0, waitedMs) + this.stats.waitMs;
      await this.#run(this.#groupsGen(body.cards, sets, snap, ctx));
      this.woke?.bind(body);
    } catch (e) { for (const c of body.cards) delete c.group; this.#fail(e, "list"); }
    this.stats.lastMs = cents(this.ms);
  }

  /** The coins of each card's names, the wallets of the young ones (the held trades), and the older ones asked for. */
  *#gatherGen(cards, snap, launches, names) {
    const now = this.now(), from = snap.nowS - HOUR, keyed = new Map(), young = [];
    for (const [k, s] of this.state) if (now - s.seen > STATE_KEEP_MS) this.state.delete(k);
    for (const [k, v] of this.views) if (now - v.seen > VIEW_KEEP_MS) { this.views.delete(k); this.opened.delete(k); }
    const sets = cards.map((c) => { const keys = new Set(c.coins.map((r) => twinPart(r.name)).filter(Boolean)), x = { keys, all: new Map() }; for (const k of keys) keyed.set(k, x); return x; });
    yield "group names";
    for (const [i, c] of cards.entries()) for (const r of c.coins) { this.#member(sets[i], r.mint, twinPart(r.name), { row: r }); yield "group coin"; }
    let n = 0;
    for (const L of launches ?? []) {
      if ((++n & 255) === 0) yield "group launches";
      let k = names.get(L);
      if (k === undefined) names.set(L, k = twinPart(L.name));
      const x = k ? keyed.get(k) : undefined;
      if (x && L.t > from) this.#member(x, L.mint, k, { launch: L });
    }
    for (const x of sets) for (const k of x.keys) for (const mint of this.older.namesOf(k).traded) if (this.#member(x, mint, k) || (++n & 31) === 0) yield "group traded";
    if (this.ticks) yield* this.#tickPoolsGen(cards, sets);
    for (const x of sets) for (const m of x.all.values()) { if ((++n & 255) === 0) yield "group young"; if (m.born > from && m.c?.tracked) young.push(m); }
    for (const x of sets) for (const m of x.tick ?? []) { if ((++n & 255) === 0) yield "group young"; if (m.born > from && m.c?.tracked) young.push(m); }
    yield* this.#ringGen(young);
    const want = [];
    for (const [i, c] of cards.entries()) {
      yield "group asks";
      for (const m of sets[i].all.values()) { if ((++n & 63) === 0) yield "group asks"; this.#figures(m, snap.nowS); }
      const s = this.state.get(c.key), lead = this.#leads(c, sets[i], snap, s?.lead, now).mint, key = sets[i].all.get(lead).key;
      const old = [...sets[i].all.values()].filter((m) => m.usd >= TRADING_VOL && m.key === key && this.#asks(m, from)).sort((a, b) => b.usd - a.usd || byMint(a, b));
      // a listed coin the held trades do not cover is asked for whatever it trades: its place among the launches rests on it
      want.push(...old.filter((m, j) => j < ASK_PER_CARD || m.mint === s?.second?.mint), ...[...sets[i].all.values()].filter((m) => m.row && m.gap && !old.includes(m)));
      if (sets[i].tick) want.push(...(yield* this.#tickAsksGen(c, sets[i], sets[i].all.get(lead), old, s, snap.nowS, from)));
    }
    this.ticks?.count();
    return { sets, first: this.spreads.want(want) };
  }

  // ---------------------------------------------------------------- SAME_TICKER (lib/same-ticker.mjs)
  /**
   * Each card's coins of another name traded in 24 h with the ticker of one of its coins: the lead is not known yet, and the young
   * ones join the held-trades pass. A launch not seen is dated by its first stored trade only when that was read before: no read here.
   */
  *#tickPoolsGen(cards, sets) {
    const T = this.ticks;
    try {
      yield* T.indexGen();
      let n = 0;
      for (const [i, c] of cards.entries()) {
        const x = sets[i], pool = new Map();
        for (const r of c.coins) {
          const s = fold(this.model.mints.get(r.mint)?.symbol);
          if (!s) continue;
          for (const mint of T.tradedOf(s)) {
            if ((++n & 127) === 0) yield "tick pool";
            if (x.all.has(mint) || pool.has(mint)) continue;
            const k = fold(this.model.mints.get(mint)?.name), cc = this.model.coins.get(mint);
            if (!cc || x.keys.has(k)) continue; // a coin of the card's names is the same-name path's
            const at = cc.createdAt ?? null, seen = at === null ? (this.rows.firstSeenKnown ? this.rows.firstSeenKnown(mint) : this.rows.firstSeen?.get(mint) ?? null) : null;
            pool.set(mint, { mint, key: k, tick: s, c: cc, row: null, at, seen, born: at ?? seen, ring: null, gap: false, usd: 0, last: 0, top3Pct: null, buyers: null, broad: null, live: false, trading: false, d: null, reasons: [] });
          }
        }
        // POOL_MAX per ticker: the lead is not known yet, and a busy ticker of another coin must not push the lead's out
        const vol = (m) => this.model.activity.get(m.mint)?.usd ?? 0, per = new Map();
        for (const m of pool.values()) { const l = per.get(m.tick); if (l) l.push(m); else per.set(m.tick, [m]); }
        x.tick = [...per.values()].flatMap((l) => (l.length > POOL_MAX ? l.sort((a, b) => vol(b) - vol(a) || byMint(a, b)).slice(0, POOL_MAX) : l));
        yield "tick pool";
      }
    } catch (e) { for (const x of sets) x.tick = null; T.fail(e); }
  }
  /** Rule D's fields of the candidates with the lead's ticker; their wallets are asked for within the card's ASK_PER_CARD, only when no coin of the name can be second. */
  *#tickAsksGen(card, x, L, old, s, nowS, from) {
    try {
      yield* this.#tickFieldsGen(card, x, L);
      if (!x.tickC) return [];
      for (const m of x.tick) { this.#figures(m, nowS); m.reasons = matchD({ ...m.d, usd: m.usd }, x.tickC); }
      if ([...x.all.values()].some((m) => m !== L && m.trading && m.key && m.key === L.key && m.c && m.born !== null)) return [];
      const room = ASK_PER_CARD - Math.min(old.length, ASK_PER_CARD);
      return x.tick.filter((m) => m.reasons.length && m.usd >= TRADING_VOL && this.#asks(m, from)).sort((a, b) => b.usd - a.usd || byMint(a, b)).filter((m, j) => j < room || m.mint === s?.tick?.mint);
    } catch (e) { x.tick = null; this.ticks.fail(e, card.key); return []; }
  }
  /**
   * The fields rule D reads (lib/same-ticker.mjs matchD), as the backtest made them: the card's first launch (`first`), the lead's
   * post, picture, launch wallet and pair; `x.tickC` stays null while the lead's ticker, post or picture is not counted yet.
   */
  *#tickFieldsGen(card, x, L) {
    const T = this.ticks, { model } = this;
    x.tickC = null; x.tickLead = L.mint;
    const tick = fold(model.mints.get(L.mint)?.symbol), born = L.c?.createdAt ?? L.born;
    if (!tick || born == null) { x.tick = []; return; }
    const lm = model.metaFor({ mint: L.mint }), post = postIdOf(lm), img = cidOf(lm?.image), wallet = L.c ? L.c.launcher ?? L.c.creator ?? null : null, pair = pairOf(L.c);
    const got = T.need(tick, post, img);
    x.tick = x.tick.filter((m) => m.tick === tick);
    if (!got.tick || got.postFan === null || got.imgFan === null) return;
    let first = null;
    for (const r of card.coins) if (Number.isFinite(r.createdAt) && (first === null || r.createdAt < first)) first = r.createdAt;
    first ??= born;
    // the backtest judged candidates launched up to 15 min after the card's first coin (it looked at T = first + 15 min): later ones are left out
    x.tick = x.tick.filter((m) => m.born === null || m.born <= first + LATE_S);
    // a wallet's launches are walked only when a candidate shares it: a serial launcher's list is long
    const launches = wallet && x.tick.some((m) => (m.c.launcher ?? m.c.creator) === wallet) ? yield* T.launchesGen(wallet, first) : 0;
    x.tickC = { tickLen: tick.length, ...T.oldOf(got.tick, born - DAY_S) };
    let i = 0;
    for (const m of x.tick) {
      if ((++i & 63) === 0) yield "tick fields";
      const mt = model.metaFor({ mint: m.mint }), mp = !!post && postIdOf(mt) === post, mi = !!img && cidOf(mt?.image) === img, mc = !!wallet && (m.c.launcher ?? m.c.creator) === wallet;
      m.d = { tick: true, pair: pairOf(m.c) === pair, post: mp, postFan: mp ? Math.max(1, got.postFan) : 0, img: mi, imgFan: mi ? Math.max(1, got.imgFan) : 0, creator: mc, creatorLaunches: mc ? launches : 0, ageH: m.born === null ? Infinity : (first - m.born) / HOUR, tickIsLeadName: m.tick === L.key };
      // OG_WOKE: a launch not seen but known since a day before the card is that old, not "this hour" (on: D reads that age; shadow: a changed link counted)
      if (this.woke && m.at === null) this.woke.tickAge(m, first, card.key, (d) => matchD({ ...d, usd: this.model.activity.get(m.mint)?.usd ?? 0 }, x.tickC).length > 0);
    }
  }
  /**
   * The candidates D links now (trading, or TRADING_VOL in 24 h) and, when no coin of the name could be second (`named` false; one
   * waiting for its wallets counts), the second row from them: the most broad volume, as secondRow holds it. Never "og".
   */
  *#tickGen(x, L, others, named, row, tag, was, nowS, now, ctx) {
    const list = [];
    let i = 0;
    for (const m of x.tick) {
      if ((++i & 63) === 0) yield "tick figures";
      this.#figures(m, nowS); m.reasons = matchD({ ...m.d, usd: m.usd }, x.tickC);
      if (m.reasons.length && (m.trading || m.usd >= TRADING_VOL)) list.push(m);
    }
    if (named) return { tick: null, list, row, tag };
    const tick = secondRow(list.filter((m) => m.trading && m.born !== null), was?.tick ?? null, now), K = tick.mint ? list.find((m) => m.mint === tick.mint) : null;
    if (!K) return { tick, list, row, tag };
    // "most traded": more broad volume than the lead, every coin of the name and the other linked ones; held as tagOf's "most" is
    const top = [L, ...others, ...list].reduce((a, m) => (m === K ? a : Math.max(a, boundOf(m))), 0);
    const held = { mint: K.mint, ...holdTag(K.broad === null ? { tag: "also", why: "unknown" } : { tag: K.broad > top ? "most" : "also" }, was?.tag?.mint === K.mint ? was.tag : null, now) };
    yield "tick second";
    return { tick, list, tag: held, row: { ...this.#row(K, ctx.px), tag: "tick", reasons: K.reasons, ...(held.tag === "most" ? { most: true } : null) } };
  }
  /** Adds a coin to a card's set; true when that took a read. */
  #member(x, mint, key, { row = null, launch = null } = {}) {
    const was = x.all.get(mint);
    if (was) return false;
    const c = this.model.coins.get(mint) ?? null;
    if (!c && !launch) return false;
    const at = c?.createdAt ?? launch?.t ?? null, reads = this.rows.stats.firstReads, seen = at === null ? this.rows.firstSeenOf(mint) : null;
    x.all.set(mint, { mint, key, c, row, at, seen, born: at ?? seen, ring: null, gap: false, usd: 0, last: 0, top3Pct: null, buyers: null, broad: null, live: false, trading: false });
    return this.rows.stats.firstReads !== reads;
  }
  /** Whether a coin's wallets come from the worker: over an hour old, or its trades are not all held. */
  #asks(m, from) { return !!m.c && (m.gap || !(m.born > from)); }
  /** The wallets of the coins under an hour old, from the trades held in memory; one whose held trades miss a tenth of its volume is `gap`. */
  *#ringGen(young) {
    const got = yield* this.rows.spreadGen(young.map((m) => m.mint));
    this.ringAt = this.now();
    for (const m of young) {
      const r = got.get(m.mint), vol = this.model.activity.get(m.mint)?.usd ?? 0;
      m.gap = r.usd < 0.9 * vol; m.ring = m.gap ? null : r;
      if (m.ring && r.usd > 0) this.spreads.put(m.mint, r); // so it still has them when it passes its first hour
    }
  }
  /**
   * A coin's 24 h figures as of now. A trade stored without passing record() (the ones the trend gate kept of a launch) is in the held trades
   * and not in lib/activity.mjs: a young coin has the larger of the two.
   */
  #figures(m, nowS) {
    const a = this.model.activity.get(m.mint), s = this.spreads.get(m.mint);
    m.usd = cents(Math.max(a?.usd ?? 0, m.ring?.usd ?? 0)); m.last = Math.max(a?.last ?? 0, m.ring?.last ?? 0);
    m.top3Pct = m.usd > 0 && s?.usd > 0 ? Math.min(100, Math.round((s.top3Usd / s.usd) * 100)) : null;
    m.buyers = m.usd > 0 || m.last ? (s ? s.buyers : null) : 0;
    m.broad = broadOf(m.usd, m.top3Pct);
    m.live = m.last >= nowS - LIVE_S; // a fact of time alone; `trading` also asks for volume beyond three wallets
    m.trading = m.live && m.usd >= TRADING_VOL && (m.broad === null || m.broad >= TRADING_BROAD);
  }
  /** leadOrder over a card's rows; while a coin's wallets are not counted its buyers are the ones its row counts. */
  #leads(card, x, snap, s, now) {
    const h1 = TF_KEYS.indexOf("1h");
    return leadOrder(card.coins.map((r) => { const m = x.all.get(r.mint); return { mint: r.mint, createdAt: r.createdAt, mcapUsd: r.mcapUsd, buyers: m.buyers ?? snap.per.get(r.mint)?.tf[h1].buyers ?? 0, top3Pct: m.top3Pct, holders: r.holders?.n }; }), s ?? null, now);
  }

  *#groupsGen(cards, sets, snap, ctx) {
    const now = this.now(), note = [], n = { cards: 0, second: 0, og: 0, most: 0 }, t = { cards: cards.length, ready: 0, tickCards: 0, tickRows: 0 };
    for (const [i, card] of cards.entries()) {
      yield "group card";
      try {
        const g = yield* this.#cardGen(card, sets[i], snap, ctx, now);
        card.group = g; n.cards++;
        // a same-ticker row is not one more coin for the reward reader: SAME_TICKER adds no request
        if (g.second) { if (g.second.tag !== "tick") note.push(g.second.mint); n.second++; if (g.second.tag in n) n[g.second.tag]++; }
        if (g.tickN !== undefined) { t.ready++; if (g.tickN) t.tickCards++; if (g.second?.tag === "tick") t.tickRows++; }
      } catch (e) { this.views.delete(card.key); this.#fail(e, card.key); }
    }
    Object.assign(this.stats, n);
    if (this.ticks) Object.assign(this.ticks.stats, t);
    if (note.length) this.rows.facts?.rewards?.note(note);
  }
  *#cardGen(card, x, snap, ctx, now) {
    const nowS = snap.nowS, from = nowS - HOUR, all = [...x.all.values()];
    let i = 0;
    for (const m of all) { if ((++i & 63) === 0) yield "group figures"; this.#figures(m, nowS); }
    const was = this.state.get(card.key), lead = this.#leads(card, x, snap, was?.lead, now), L = x.all.get(lead.mint), others = all.filter((m) => m !== L);
    const named = others.filter((m) => m.trading && m.key && m.key === L.key && m.c && m.born !== null), second = secondRow(named, was?.second, now), S = second.mint ? x.all.get(second.mint) : null;
    let row = null, tag = null;
    if (S) {
      const rest = others.filter((m) => m !== S), same = was?.tag?.mint === S.mint ? was.tag : null, ageS = nowS - S.born;
      const t = tagOf({ ...S, ageS }, L, rest, { og: same?.tag === "og" });
      tag = { mint: S.mint, ...holdTag(t, same, now) };
      row = { ...this.#row(S, ctx.px), tag: tag.tag, ...(tag.tag !== "og" && t.why ? { why: t.why, ...(t.rivalUsd !== undefined ? { rivalUsd: t.rivalUsd } : null) } : null) };
      yield "group second";
    }
    let tick = null, list = null;
    if (this.ticks && x.tick && x.tickC && x.tickLead === L.mint) {
      try { ({ tick, list, row, tag } = yield* this.#tickGen(x, L, others, named.length > 0, row, tag, was, nowS, now, ctx)); } catch (e) { tick = list = null; this.ticks.fail(e, card.key); }
    }
    // OG_WOKE (lib/og-woke.mjs): older coins of the card's tickers or names that trade since the launch, whatever their volume
    let old = null;
    if (this.woke) {
      const K0 = row?.tag === "tick" ? list?.find((m) => m.mint === row.mint) ?? null : null;
      try { old = yield* this.#oldGen(card, x, L, S, ctx, nowS, now, K0); } catch (e) { old = null; this.woke.fail(e); }
      if (old?.second) { row = old.rows[0]; list = list && list.filter((m) => !old.mints.has(m.mint)); }
    }
    this.state.set(card.key, { seen: now, lead, second, tag, ...(tick ? { tick } : null) });
    // every coin known now: the ones above, and the counted older ones nobody traded in 24 h
    let quiet = 0;
    const mixes = [];
    for (const k of x.keys) {
      const c = this.older.namesOf(k).count;
      if (!c) continue;
      let in24 = 0;
      for (const m of all) if (m.key === k && m.c?.createdAt != null && m.c.createdAt < c.before) in24++;
      quiet += Math.max(0, c.n - in24);
      mixes.push(yield* this.#mixGen(c, now));
    }
    // an older coin drawn as the second row is not one of the rest either (as S is not); one also counted among the card's
    // own coins (x.all, in n) or the same-ticker ones (tickN) is not counted again in oldN
    const O2 = old?.second ? old.rows[0]?.mint ?? null : null;
    const rest = others.filter((m) => m !== S && m.mint !== O2), hourN = rest.filter((m) => m.born > from).length, total = all.length + quiet;
    const oldN = old?.on ? old.ms.filter((o) => !x.all.has(o.m.mint) && !list?.some((m) => m.mint === o.m.mint)).length : 0;
    const pairs = new Set(), fees = new Set();
    for (const m of all) { if ((++i & 63) === 0) yield "group mix"; this.#mix(m.mint, m.c, pairs, fees); }
    for (const x2 of mixes) { for (const p of x2.pairs) pairs.add(p); for (const f of x2.fees) fees.add(f); }
    const T = rest.reduce((a, b) => (b.usd > (a?.usd ?? (S ?? L).usd) ? b : a), null);
    const of = {};
    for (const r of card.coins) { yield "group of"; const m = x.all.get(r.mint); of[r.mint] = { ...this.#facts(m), pair: this.#pair(m.c) }; }
    const K = row?.tag === "tick" ? row.mint : null, O = row?.tag === "old" ? row.mint : null;
    // STORY_CARDS on: the story's earlier coins that no other part of the card shows (a mint shows once)
    let story = null;
    if (Array.isArray(card.story?.earlier) && card.story.earlier.length) {
      // the same set the page leaves out when it opens (lib/discover-group.ts openedView: the card's coins, its older coins
      // drawn on the card (OG_TAG `older`), same-ticker and OG_WOKE rows), so storyN is the number of rows "Show all" draws
      const shown = new Set([...x.all.keys(), ...(list ?? []).map((m) => m.mint), ...(old?.on ? old.ms.map((o) => o.m.mint) : []), ...(Array.isArray(card.older) ? card.older.map((o) => o?.mint).filter(Boolean) : [])]);
      story = card.story.earlier.filter((e) => e && typeof e.mint === "string" && !shown.has(e.mint));
    }
    this.views.set(card.key, { seen: now, lead: L.mint, second: S?.mint ?? K ?? O, n: total, all: x.all, ...(list ? { tick: list, tickC: x.tickC, tickSecond: K !== null } : null), ...(old?.on ? { old: old.ms, oldSecond: O !== null && !x.all.has(O) } : null), ...(story ? { story } : null) });
    return {
      v: 1, leads: lead.order, leadWhy: lead.why, of, second: row, n: total, hourN, olderN: rest.length - hourN + quiet, feesDiffer: fees.size > 1, pairsDiffer: pairs.size > 1,
      top: T && { mint: T.mint, volume24hUsd: T.usd, live: T.live, buyers24h: T.buyers, top3Pct: T.top3Pct }, ...(list ? { tickN: list.length } : null), ...(old?.on ? { oldN } : null),
      ...(story ? { storyN: story.length } : null),
    };
  }
  /**
   * OG_WOKE: the card's older coins (lib/og-woke.mjs forCard), the most bought first; the first with the evidence for it
   * (OgWoke.strong: $25 of buys or two buying wallets since the launch) takes the second row when no coin of the name with
   * TRADING_VOL holds it (`S` null), in place of a same-ticker row `K` unless that coin has more broad volume. No spreads, no
   * waits, no counts: the row stands from the build after its trade. Shadow: placed and counted the same, the card unchanged
   * (`on` false, no rows made).
   */
  *#oldGen(card, x, L, S, ctx, nowS, now, K = null) {
    const W = this.woke, got = W.forCard(card.coins.map((r) => r.mint), now).filter((w) => w.mint !== L.mint && w.mint !== S?.mint);
    if (!got.length) return null;
    const on = W.mode === "on", ms = [], rows = [];
    for (const w of got) {
      yield "old coin";
      let m = x.all.get(w.mint);
      if (!m) {
        const c = this.model.coins.get(w.mint);
        if (!c) continue;
        const at = c.createdAt ?? null, seen = at === null ? (this.rows.firstSeenKnown ? this.rows.firstSeenKnown(w.mint) : null) : null;
        m = { mint: w.mint, key: null, c, row: null, at, seen, born: at ?? seen, ring: null, gap: false, usd: 0, last: 0, top3Pct: null, buyers: null, broad: null, live: false, trading: false };
      }
      this.#figures(m, nowS);
      ms.push({ m, w });
    }
    if (!ms.length) return null;
    let second = false;
    if (!S) {
      const j = ms.findIndex((o) => W.strong(o.w));
      if (j < 0) W.stats.weakSecond++;
      else if (K && K.mint !== ms[j].m.mint && boundOf(K) > boundOf(ms[j].m)) W.stats.tickKept++;
      else { second = true; if (j > 0) ms.unshift(...ms.splice(j, 1)); }
    }
    for (const [i, { m, w }] of ms.entries()) {
      const r = on ? { ...this.#row(m, ctx.px), tag: "old", old: W.oldOf(w) } : null;
      let cap = r ? r.mcapUsd : null;
      if (!r) try { cap = this.rows.mcapUsdOf(m.c, ctx.px); } catch { cap = null; }
      W.placed(w, { second: second && i === 0, mcapUsd: cap, now, waitedMs: this.waited ?? 0 });
      if (r) rows.push(r);
    }
    yield "old rows";
    return { on, second: on && second, rows, ms, mints: new Set(ms.map((o) => o.m.mint)) };
  }
  /** Adds a coin's pair and, when it is known, its fee label to the group's. */
  #mix(mint, c, pairs, fees) {
    pairs.add(c?.quoteMint && c.quoteMint !== SOL_MINT ? c.quoteMint : "SOL");
    const f = c ? this.rows.facts?.rewards?.rewardOf(mint) : null;
    if (f) fees.add(`${f.kind}|${f.name ?? ""}`);
  }
  /** The pairs and fees among a name's counted coins, worked out once a minute at most. */
  *#mixGen(count, now) {
    let x = this.mixes.get(count);
    if (x && now - x.at < MIX_MS) return x;
    x = { at: now, pairs: new Set(), fees: new Set() };
    let i = 0;
    for (const mint of count.mints ?? []) { if ((++i & 63) === 0) yield "group mix"; this.#mix(mint, this.model.coins.get(mint), x.pairs, x.fees); }
    this.mixes.set(count, x);
    return x;
  }

  // ---------------------------------------------------------------- one coin
  #pair(c) { const q = c?.quoteMint; if (!q || q === SOL_MINT) return null; const { name, symbol } = this.model.nameOf(q); return { mint: q, symbol, name, image: imageProxyUrl(this.model.imageOfMint(q)) }; }
  /** The 24 h figures of a coin, and the words of its own post about its fee (a stored post; none is asked for). */
  #facts(m) {
    let says = null;
    try {
      const fee = this.rows.facts?.rewards?.rewardOf(m.mint), id = fee?.kind === "github" || fee?.kind === "charity" ? postOf(this.model.metaFor(m)) : null;
      const p = id ? this.model.wakeups?.narrative?.posts?.peek?.(id) : null;
      if (p?.state === "ok") says = saysOf(fee, p.text);
    } catch { /* nothing to quote */ }
    return { volume24hUsd: m.usd, buyers24h: m.buyers, top3Pct: m.top3Pct, live: m.live, ...(says ? { says } : null) };
  }
  #row(m, px) {
    const { name, symbol } = this.model.nameOf(m.mint), c = this.model.coins.get(m.mint) ?? m.c, cap = m.row ? m.row.mcapUsd : this.rows.mcapUsdOf(c, px), h = this.rows.facts?.book?.of(m.mint);
    return {
      mint: m.mint, name, symbol, image: imageProxyUrl(this.model.imageOfMint(m.mint)), createdAt: m.at, ...(m.at === null ? { firstSeenAt: m.seen } : null), mcapUsd: cap === null ? null : cents(cap),
      ...this.#facts(m), trading: m.trading, pair: this.#pair(c), fee: this.rows.facts?.rewards?.rewardOf(m.mint) ?? null, ...(h ? { holders: h.n, ...(h.approx ? { holdersApprox: true } : null) } : null),
    };
  }

  // ---------------------------------------------------------------- "Show all"
  /**
   * The other coins of card `key` (`{ key, asOf, rows, also, rest, cut }`), or null for a card the list does not know; one answer for everybody,
   * OPEN_TTL_MS old at most. `also`: the first lead and the second row as of now, for a page that still draws the ones before them.
   */
  async open(key) {
    const v = this.views.get(key), now = this.now();
    if (!v || now - v.seen > VIEW_KEEP_MS) return null;
    const hit = this.opened.get(key);
    if (hit && now - hit.at < OPEN_TTL_MS && hit.lead === v.lead && hit.second === v.second) return hit.body;
    let job = this.jobs.get(key);
    if (!job) { job = this.#open(key, v).finally(() => { this.jobs.delete(key); }); this.jobs.set(key, job); }
    return job;
  }
  async #open(key, v) {
    this.stats.opens++;
    const nowS = Math.floor(this.now() / 1000), from = nowS - HOUR, known = [...v.all.values()].filter((m) => m.c).map((m) => ({ ...m, row: null }));
    const own = (m) => m.mint === v.lead || m.mint === v.second, all = known.filter((m) => !own(m)), two = known.filter(own).sort((a, b) => (b.mint === v.lead) - (a.mint === v.lead));
    // SAME_TICKER: the linked coins of another name, the second row among them when it is one (the page leaves out the one it draws)
    const tk = this.ticks && v.tick ? v.tick.map((m) => ({ ...m, row: null })) : null;
    const first = await this.#run(this.#openGen(tk ? [...all, ...tk] : all, two, nowS, from));
    if (first.length) await this.spreads.settled(first, SPREAD_WAIT_MS);
    const picked = await this.#run(this.#pickGen(all, nowS, from)), shown = picked.slice(0, OPEN_MAX);
    let tick = null;
    if (tk) try { this.ticks.stats.opens++; tick = await this.#run(this.#tickOpenGen(tk, v.tickC, nowS, from)); } catch (e) { this.ticks.fail(e, key); }
    const ticked = tick ? tick.slice(0, OPEN_TICK_MAX) : [];
    await this.rows.facts?.rewards?.peek?.([...two, ...shown, ...ticked].map((m) => m.mint));
    const made = await this.#run(this.#rowsGen([...two, ...shown])), also = made.slice(0, two.length), rows = made.slice(two.length);
    const body = { key, asOf: nowS, rows, also, rest: Math.max(0, v.n - 1 - (v.second && !v.tickSecond && !v.oldSecond ? 1 : 0) - rows.length), cut: picked.length > OPEN_MAX };
    // the same-ticker rows apart: a fault in one of them leaves `tick` off the body, the rows of the name stand
    if (tick) try { const tr = await this.#run(this.#rowsGen(ticked)); Object.assign(body, { tick: tr.map((r, i) => ({ ...r, reasons: ticked[i].reasons })), tickCut: tick.length > OPEN_TICK_MAX }); } catch (e) { this.ticks.fail(e, key); }
    // OG_WOKE on: the card's older coins with the figures of now (the second row among them when it is one; the page leaves out the one it draws)
    if (v.old && this.woke) try {
      const ms = v.old.map((o) => ({ ...o.m, row: null })), made2 = await this.#run(this.#oldOpenGen(ms, nowS)), olds = new Set(ms.map((m) => m.mint));
      body.old = made2.map((r, i) => ({ ...r, tag: "old", old: this.woke.oldOf(v.old[i].w) }));
      body.rows = body.rows.filter((r) => !olds.has(r.mint));
      if (body.tick) body.tick = body.tick.filter((r) => !olds.has(r.mint));
    } catch (e) { this.woke.fail(e); }
    // STORY_CARDS on: the story's earlier coins, after every other part, none of them shown twice
    if (v.story?.length) try {
      const made = await this.#run(this.#storyRowsGen(v.story, nowS)), shown = new Set([...body.rows, ...body.also, ...(body.tick ?? []), ...(body.old ?? [])].map((r) => r.mint));
      body.story = made.filter((r) => !shown.has(r.mint));
    } catch (e) { this.#fail(e, key); }
    this.opened.delete(key); this.opened.set(key, { at: this.now(), lead: v.lead, second: v.second, body });
    while (this.opened.size > OPEN_KEPT) this.opened.delete(this.opened.keys().next().value);
    return body;
  }
  *#openGen(all, two, nowS, from) {
    if (this.now() - this.ringAt > OPEN_TTL_MS) yield* this.#ringGen([...two, ...all].filter((m) => m.born > from && m.c.tracked)); // nobody reads the list now
    let n = 0;
    for (const m of two) this.#figures(m, nowS);
    for (const m of all) { if ((++n & 63) === 0) yield "open figures"; this.#figures(m, nowS); }
    // the ones not counted yet first (a figure a few minutes old still orders the rows), of them the ones trading, which come first
    const six = all.filter((m) => m.usd >= TRADING_VOL && this.#asks(m, from)).sort((a, b) => (a.broad !== null) - (b.broad !== null) || b.trading - a.trading || b.usd - a.usd || byMint(a, b)).slice(0, OPEN_ASK);
    this.spreads.want(six);
    return six.filter((m) => m.broad === null).map((m) => m.mint);
  }
  /** The rows in order: this hour's launches somebody bought, the newest first; the ones trading now; the others that traded TRADING_VOL in 24 h. In the last two one whose wallets are not counted comes after the counted ones. */
  *#pickGen(all, nowS, from) {
    let n = 0;
    const tier = new Map();
    for (const m of all) {
      if ((++n & 63) === 0) yield "open figures";
      this.#figures(m, nowS);
      const bought = m.buyers === null ? (this.model.activity.get(m.mint)?.buys1h ?? 0) > 0 : m.buyers > 0;
      const t = m.born > from && bought ? 0 : m.trading ? 1 : m.usd >= TRADING_VOL ? 2 : 3;
      if (t < 3) tier.set(m, t);
    }
    return [...tier.keys()].sort((a, b) => tier.get(a) - tier.get(b) || (tier.get(a) === 0 ? b.born - a.born : (b.broad ?? -1) - (a.broad ?? -1) || b.usd - a.usd) || byMint(a, b));
  }
  /** The linked coins of another name D still links with the figures of now, trading or TRADING_VOL in 24 h, in "Show all"'s order. */
  *#tickOpenGen(tk, c, nowS, from) {
    let n = 0;
    const on = [];
    for (const m of tk) {
      if ((++n & 63) === 0) yield "open tick";
      this.#figures(m, nowS); m.reasons = matchD({ ...m.d, usd: m.usd }, c);
      if (m.reasons.length && (m.trading || m.usd >= TRADING_VOL)) on.push(m);
    }
    return yield* this.#pickGen(on, nowS, from);
  }
  *#oldOpenGen(ms, nowS) {
    for (const m of ms) { this.#figures(m, nowS); yield "open old"; }
    return yield* this.#rowsGen(ms);
  }
  /** STORY_CARDS: an earlier coin of the story as a row (figures when the coin is tracked; else its name and age), tag "story". */
  *#storyRowsGen(list, nowS) {
    const px = new Map(), out = [];
    for (const e of list) {
      const c = this.model.coins.get(e.mint) ?? null, story = { rule: e.rule ?? null, at: Number.isFinite(e.at) ? e.at : null };
      if (c) {
        const at = c.createdAt ?? (Number.isFinite(e.at) ? Math.floor(e.at / 1000) : null);
        const m = { mint: e.mint, key: null, c, row: null, at, seen: null, born: at, ring: null, gap: false, usd: 0, last: 0, top3Pct: null, buyers: null, broad: null, live: false, trading: false };
        this.#figures(m, nowS);
        out.push({ ...this.#row(m, px), tag: "story", story });
      } else {
        let image = null;
        try { image = imageProxyUrl(this.model.imageOfMint?.(e.mint) ?? null) ?? null; } catch { image = null; }
        out.push({ mint: e.mint, name: e.name ?? null, symbol: e.ticker ?? null, image, createdAt: Number.isFinite(e.at) ? Math.floor(e.at / 1000) : null, mcapUsd: null, volume24hUsd: 0, buyers24h: null, top3Pct: null, live: false, trading: false, pair: null, fee: null, tag: "story", story });
      }
      yield "open story";
    }
    return out;
  }
  *#rowsGen(shown) {
    const px = new Map(), out = [];
    for (const m of shown) { out.push(this.#row(m, px)); yield "open row"; }
    return out;
  }

  /** Health `newView.groups`. */
  snapshot() { return { ...this.stats, views: this.views.size, spreads: this.spreads.snapshot(), ...(this.ticks ? { ticks: this.ticks.snapshot() } : null), ...(this.woke ? { woke: this.woke.snapshot() } : null) }; }
}
