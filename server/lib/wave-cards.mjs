// Wave cards (WAVE_CARDS=off|shadow|on, docs/THEME-CARDS-SPEC.md Stage 2): every coin of one wave on one Discover card.
// A pass AFTER the grouping (lib/stories.mjs is not touched): the page's cards and single coins come in as they were
// grouped, each coin's topic tags (lib/narrtags.mjs topicsOf, Stage 1) are counted, and the entries whose coins share a
// tag that runs hot right now go on one card under that tag ("v:<tag key>"). Code compares the tags; no model is asked.
//
// 1. Hot tags. Per tag key (lib/topics.mjs topicKey), the page coins carrying it (copies folded: a copy is its row's
//    coin, dust is not on the page) and their deployers. Hot when: HOT_COINS+ coins from HOT_DEPLOYERS+ deployers,
//    HOT_FRESH+ of them launched in the last FRESH_S; not a standing tag (STANDING, or carried by more than
//    STANDING_SHARE of the page's coins; WAVE_STANDING adds words, WAVE_ALLOW takes seed words out: standingSet); and once HISTORY_MIN_DAYS of history exist (table topic_hours, the same hour
//    of the day on each of the HISTORY_DAYS days before), its share of the page LIFT_MIN times or more its median share
//    then (a tag absent from a recorded hour had a share of 0 there; a median of 0 passes).
// 2. Nesting. A hot tag A whose coins carry hot tag B for NEST_SHARE or more, B having more coins, is a sub-tag of B
//    (of B's own wave when B is a sub-tag too): one wave under B. A coin goes with its first-listed hot tag's wave.
// 3. Joining. Whole entries only: a card joins a wave when its coins (copies folded) carrying the wave's tag or a sub-tag
//    of it outnumber its coins tagged otherwise (a coin with no stored tags counts for neither side; 1+ must carry it; a
//    tie does not join, Dec 5); a single coin when it carries one. Two waves: the one more of its coins carry, then
//    the one more of its coins list first, then the bigger wave. A carrying coin in an entry that did not join stays
//    where it is and is counted (`strays`). A wave forms only with WAVE_MIN_ENTRIES (2) or more entries.
// 4. The card: `{ kind: "narrative", key: "v:<tag key>", wave: { tag, subs: [{ tag, coinsN }], coinsN, deployers,
//    entries }, narrative, keys, parts, coins, buyers, buyers5m, coinsN, line, post, ... }`: the members' coins as rows
//    (each keeps its `why`; a single coin's `head` and `rank` are dropped), `keys` / `parts` the union of the members'
//    (a member of one story gives its own key), so the attention series sums them as for any card of several stories.
// 5. Header (server-written): "<Tag>: <N> coins from <D> deployers: <tags by size>", chip "ai_group"; the post of its
//    most-bought member card that shows one.
// 6. Stability (WaveMemory, memory only): a wave is shown once it was hot in two builds SHOW_AFTER_S or more apart, and
//    kept (as it was last defined) until it was not hot for HOLD_S; a member entry leaves HOLD_S after it last joined,
//    or at once (its hold dropped) when under 1/HOLD_PART of its tagged coins (or none) carry the wave in this build.
// 7. The wave header (WAVE_HEADER=on, docs/THEME-CARDS-SPEC.md Stage 3 Part A; off: the card as rules 4-5 give it, byte
//    for byte): the line is "<N> coins from <D> deployers[, <F> launched in the last 6 hours]" (F 2+), the tags leave it
//    for `wave.also` (what rule 5 named); the card's post is a member's post only when it is about the wave (wavePost:
//    its text or its quoted post's names the tag or a sub-tag, its coin lists one first, or 2+ member entries hang on
//    it), else `post: null` with `wave.lead` (the most-bought coin listing one first, else the most bought) and
//    `wave.firstAt` / `wave.lastAt` (2+ launch times). Health `header { mode, withPost, withLead }` counts what "on" gives
//    in both modes.
// 8. A tag that contains another (WAVE_WORDS=on, docs/THEME-CARDS-SPEC.md Stage 4; off: all as above, byte for byte): a
//    coin storing a tag key of 2+ words also carries, for counting only, each shorter run of its consecutive words (by
//    topicKey: "post quantum" → "quantum") that IMPLY_MIN+ page coins store themselves and that is not standing; it sits
//    right after the stored key it comes from (longest first; pageTopics `all`), a coin counts once per key. It counts
//    wherever rules 1-3 and 6 count carriers (hot test, 12% share, lift, nesting, joining, hold, strays, topicHourRows);
//    a coin whose first stored key implies a wave's key lists that wave first (the join's `first`, wavePost, waveLead).
//    Nesting: at equal counts the shorter key of an implied pair is the parent. A wave not hot now whose key holds the
//    key (or a sub-tag key) of a wave hot now leaves the memory at once with its members. Rows' `topics`, the header's
//    tags and topic_hours' spellings stay stored tags. Health `words { mode, implied }` (coins given 1+ implied key), only on.
//
// Pure apart from the WaveMemory passed in, and the rows' `topics` with `apply` (WAVE_CARDS=on); a single coin's post is
// read through the `postIdOf` / `postOf` callbacks given. One pass over the page's coins and their tags (at most 3 a
// coin): linear in the page.
import { topicKey } from "./topics.mjs";

export const HOT_COINS = 4, HOT_DEPLOYERS = 3, HOT_FRESH = 2, FRESH_S = 21_600;
export const STANDING_SHARE = 0.12, LIFT_MIN = 3, HISTORY_DAYS = 7, HISTORY_MIN_DAYS = 3;
export const NEST_SHARE = 0.8, SHOW_AFTER_S = 60, HOLD_S = 600;
/** Rule 6: a member kept by the hold stays while 1/HOLD_PART or more of its tagged coins carry the wave (rule 3 joins on more than half). */
export const HOLD_PART = 3;
/** A wave needs this many entries: one card whose coins all share the tag is not wrapped on its own (it would only rename it). */
export const WAVE_MIN_ENTRIES = 2;
/** The header names at most LINE_TAGS tags; a tag that is no sub-tag only with LINE_TAG_MIN+ coins. */
export const LINE_TAGS = 3, LINE_TAG_MIN = 2;
/** Health: at most HOT_MAX hot tags and LAST_MAX waves (each with at most LAST_ENTRIES entry keys). */
export const HOT_MAX = 20, LAST_MAX = 10, LAST_ENTRIES = 20;
/** topic_hours keeps a tag of an hour with this many page coins or more (the page itself is the tag ""). */
export const HOUR_MIN_COINS = 2;
/** Rule 8 (WAVE_WORDS=on): a shorter key is implied only when this many page coins or more store it themselves. */
export const IMPLY_MIN = 2;
/**
 * The seed standing tags (by key): always present, never a wave. The spec's first twenty, then (Dec 4, the first live
 * builds: "memecoin" and "doge" gathered unrelated coins) words that name a kind of coin or the market, not a subject.
 */
export const STANDING_SEED = Object.freeze([
  "meme", "crypto", "solana", "bitcoin", "ai", "cat", "dog", "inu", "gaming", "finance", "trading", "tech", "anime", "internet culture", "holiday", "animal", "pump fun", "token", "coin", "community",
  "memecoin", "meme coin", "shitcoin", "altcoin", "doge", "dogecoin", "shiba", "pepe", "frog", "wif", "runner", "pve", "pvp", "degen", "trader", "market",
  "market crash", "bear market", "bull market", "crash", "rug", "scam", "pump", "dump", "moon", "launch", "launchpad", "airdrop", "rewards", "dividend",
  "community coin", "cto", "charity", "fund", "brainrot", "slang", "joke", "parody", "funny", "internet", "viral", "trend", "hype", "money", "cash", "dollar",
  "price", "chart", "wallet", "defi", "nft", "web3", "blockchain", "ethereum", "usdc", "stablecoin", "privacy", "security", "education", "productivity",
  "work", "job", "art", "music", "food", "sport", "game", "love", "hope", "life", "world", "people", "news", "politics",
]);
export const STANDING = new Set(STANDING_SEED.map(topicKey));
/**
 * The standing tags in force: the seed, plus `add` (WAVE_STANDING), less `allow` (WAVE_ALLOW: a seed word that has
 * become a real wave); each compared by topicKey. A Set of keys.
 */
export function standingSet({ add = [], allow = [] } = {}) {
  const s = new Set(STANDING);
  for (const w of add ?? []) { const k = topicKey(String(w)); if (k) s.add(k); }
  for (const w of allow ?? []) { const k = topicKey(String(w)); if (k) s.delete(k); }
  return s;
}

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;
const upper1 = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** A loose row's buyers over the timeframe, with its copies' (a dust copy aside): lib/coinrows.mjs rankOne's measure. */
const rowBuyers = (r) => (Number(r.tf?.buyers) || 0) + (r.copies ?? []).reduce((s, c) => s + (c.dust ? 0 : Number(c.buyers) || 0), 0);
const rowCoins = (r) => 1 + (r.copies ?? []).filter((c) => !c.dust).length;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

/**
 * Stability (rule 6), memory only: per wave (its root tag key) `{ def, since, lastHot, shown }` and per wave its member
 * entries' last join (entry key → unix s).
 */
export class WaveMemory {
  constructor() { this.waves = new Map(); this.members = new Map(); }
  get size() { return this.waves.size; }
}

/** The kind a member card's part takes (lib/stories.mjs `parts`): by what leads it. */
function partKind(c) {
  if (c.subject) return "subject";
  if (c.entity) return "entity";
  if (c.burst) return "burst";
  if (c.twin) return "twin";
  if (typeof c.key === "string" && c.key.startsWith("c:")) return "child";
  return c.kind === "post" || c.kind === "family" ? c.kind : "narrative";
}
const partTitle = (c) => c.subject?.title ?? c.narrative?.title ?? (c.post?.handle ? c.post.handle : null) ?? c.family?.symbol ?? null;

/**
 * Rule 8: the shorter keys a tag key holds, as runs of its consecutive words (each by topicKey), longest first, then the
 * leftmost; [] for a one-word key. Cached per key (a key has a few words).
 */
const runsMemo = new Map();
export function runsOf(key) {
  let out = runsMemo.get(key);
  if (out) return out;
  const w = String(key).split(" ").filter(Boolean), seen = new Set([key]);
  out = [];
  for (let n = w.length - 1; n >= 1; n--) for (let i = 0; i + n <= w.length; i++) { const k = topicKey(w.slice(i, i + n).join(" ")); if (k && !seen.has(k)) { seen.add(k); out.push(k); } }
  if (runsMemo.size > 50_000) runsMemo.clear();
  runsMemo.set(key, out);
  return out;
}
/** Rule 8: whether tag key `long` holds `short` as a run of its words (a key holds nothing of its own length or longer). */
export const holdsKey = (long, short) => long !== short && runsOf(long).includes(short);
/** The keys a coin is counted under (rule 8: its stored keys with the implied ones; off: its stored keys). */
const allOf = (x) => x.all ?? x.keys;
/** Whether a coin lists one of `keys` first: its first stored key, or (rule 8) a key that one implies. */
const firstIn = (x, keys) => !!x?.keys?.length && (x.first ?? [x.keys[0]]).some((k) => keys.has(k));

/**
 * The page's coins and their tags: `{ coins: [{ e (entry index), row, keys, tags, deployer, fresh, all?, first? }],
 * entries: [{ key, card, row, n }], counts: Map key → { key, tag, coins, deps: Set, fresh, idx: [coin index] },
 * pageCoins, pageDeployers, tagged, implied? }`. `words` (WAVE_WORDS=on, rule 8): each coin also carries `all` (its
 * stored keys, each followed by the shorter keys it implies; once per key) and `first` (its first stored key and what
 * that implies), `counts` are by `all`, and `implied` the coins that got 1+ implied key; `standing` the tags in force.
 */
export function pageTopics({ cards = [], loose = [], topicsOf, creatorOf, nowS, words = false, standing = STANDING }) {
  const entries = [], coins = [], counts = new Map(), pageDeps = new Set();
  let tagged = 0, implied = 0;
  const tagsOf = (r) => {
    let t = null;
    try { t = topicsOf(r.mint); } catch { t = null; }
    if (!Array.isArray(t) || !t.length) for (const cp of r.copies ?? []) { let u = null; try { u = topicsOf(cp.mint); } catch { u = null; } if (Array.isArray(u) && u.length) { t = u; break; } }
    return Array.isArray(t) ? t : [];
  };
  const add = (e, r) => {
    const keys = [], spell = [];
    for (const t of tagsOf(r)) { if (typeof t !== "string") continue; const k = topicKey(t); if (k && !keys.includes(k)) { keys.push(k); spell.push(t); } }
    let dep = null;
    try { dep = creatorOf(r) ?? null; } catch { dep = null; }
    const fresh = fin(r.createdAt) && r.createdAt > 0 && nowS - r.createdAt <= FRESH_S;
    const i = coins.length;
    coins.push({ e, row: r, keys, tags: spell, deployer: typeof dep === "string" && dep ? dep : null, fresh });
    if (coins[i].deployer) pageDeps.add(coins[i].deployer);
    if (keys.length) tagged++;
  };
  cards.forEach((c) => { const e = entries.length; entries.push({ key: c.key, card: c, row: null, n: 0 }); for (const r of c.coins ?? []) { add(e, r); entries[e].n++; } });
  loose.forEach((r) => { const e = entries.length; entries.push({ key: r.mint, card: null, row: r, n: 1 }); add(e, r); });
  if (words) {
    // rule 8: a shorter key is implied only when IMPLY_MIN+ page coins store it and it is not standing
    const stored = new Map();
    for (const x of coins) for (const k of x.keys) stored.set(k, (stored.get(k) ?? 0) + 1);
    const ok = (k) => (stored.get(k) ?? 0) >= IMPLY_MIN && !standing.has(k);
    for (const x of coins) {
      if (!x.keys.length) continue;
      const all = [];
      x.keys.forEach((k, j) => {
        if (!all.includes(k)) all.push(k);
        const imp = runsOf(k).filter(ok);
        for (const r of imp) if (!all.includes(r)) all.push(r);
        if (j === 0) x.first = [k, ...imp];
      });
      x.all = all;
      if (all.some((k) => !x.keys.includes(k))) implied++;
    }
  }
  coins.forEach((x, i) => {
    for (const k of allOf(x)) {
      let c = counts.get(k);
      if (!c) counts.set(k, c = { key: k, tag: null, coins: 0, deps: new Set(), fresh: 0, idx: [] });
      // the spelling of the first coin that stores it (an implied key always has IMPLY_MIN+ storing coins)
      if (c.tag == null) { const j = x.keys.indexOf(k); if (j >= 0) c.tag = x.tags[j]; }
      c.coins++; c.idx.push(i);
      if (x.deployer) c.deps.add(x.deployer);
      if (x.fresh) c.fresh++;
    }
  });
  return { entries, coins, counts, pageCoins: coins.length, pageDeployers: pageDeps.size, tagged, ...(words ? { implied } : null) };
}

/**
 * The rows topic_hours keeps for one hour (lib/db.mjs topicHoursPut): the page itself (tag "") and every tag with
 * HOUR_MIN_COINS+ page coins: `[{ tag, coins, deployers }]`, `pageCoins` beside them. Empty when no page coin has tags.
 */
export function topicHourRows(pt) {
  if (!pt?.tagged) return [];
  const out = [{ tag: "", coins: pt.pageCoins, deployers: pt.pageDeployers }];
  for (const c of pt.counts.values()) if (c.coins >= HOUR_MIN_COINS) out.push({ tag: c.key, coins: c.coins, deployers: c.deps.size });
  return out;
}

/**
 * `history`: the recorded hours at this hour of the day over the days before, `[{ pageCoins, tags: Map key → coins }]`
 * (lib/coinrows.mjs reads them from topic_hours). The lift of tag `key` at share `share`, or null with fewer than
 * HISTORY_MIN_DAYS of them; Infinity when its median share was 0.
 */
export function liftOf(key, share, history) {
  const days = Array.isArray(history) ? history.filter((h) => fin(h?.pageCoins) && h.pageCoins > 0) : [];
  if (days.length < HISTORY_MIN_DAYS) return null;
  const m = median(days.slice(0, HISTORY_DAYS).map((h) => (h.tags?.get?.(key) ?? 0) / h.pageCoins));
  return m > 0 ? share / m : Infinity;
}

/** Rule 1: the hot tags, most coins first (then key): `[{ key, tag, coins, deployers, fresh, lift, idx }]`. */
export function hotTags(pt, history = null, standing = STANDING) {
  const out = [];
  for (const c of pt.counts.values()) {
    if (c.coins < HOT_COINS || c.deps.size < HOT_DEPLOYERS || c.fresh < HOT_FRESH) continue;
    if (standing.has(c.key) || c.coins > STANDING_SHARE * pt.pageCoins) continue;
    const lift = liftOf(c.key, c.coins / pt.pageCoins, history);
    if (lift != null && lift < LIFT_MIN) continue;
    out.push({ key: c.key, tag: c.tag, coins: c.coins, deployers: c.deps.size, fresh: c.fresh, lift, idx: c.idx });
  }
  return out.sort((a, b) => b.coins - a.coins || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * Rule 2: the waves of the hot tags (sorted as hotTags gives them): `[{ key, tag, coins, deployers, lift, keys: Set
 * (its tag and its sub-tags), subs: [{ key, tag, coinsN }] }]`, most coins first. `coins`: the page coins (one pass over
 * each hot tag's coins: a coin carries at most 3 tags).
 */
export function nestTags(hot, coins, words = false) {
  const hotSet = new Map(hot.map((h, i) => [h.key, i]));
  const parent = new Array(hot.length).fill(-1);
  for (let i = 0; i < hot.length; i++) {
    const A = hot[i], over = new Map();
    for (const ci of A.idx) for (const k of allOf(coins[ci])) { const j = hotSet.get(k); if (j != null && j !== i) over.set(j, (over.get(j) ?? 0) + 1); }
    let best = -1, bo = 0;
    for (const [j, o] of over) {
      // B must have more coins; rule 8: at equal counts the shorter key of an implied pair is the parent
      if (!(hot[j].coins > A.coins || (words && hot[j].coins === A.coins && holdsKey(A.key, hot[j].key))) || o < NEST_SHARE * A.coins) continue;
      if (o > bo || (o === bo && (hot[j].coins > hot[best].coins || (hot[j].coins === hot[best].coins && j < best)))) { best = j; bo = o; }
    }
    parent[i] = best;
  }
  const root = (i) => { let r = i, guard = 0; while (parent[r] >= 0 && guard++ < hot.length) r = parent[r]; return r; };
  const waves = new Map();
  hot.forEach((h, i) => { if (parent[i] < 0) waves.set(i, { key: h.key, tag: h.tag, coins: h.coins, deployers: h.deployers, lift: h.lift, keys: new Set([h.key]), subs: [] }); });
  hot.forEach((h, i) => { if (parent[i] >= 0) { const w = waves.get(root(i)); w.keys.add(h.key); w.subs.push({ key: h.key, tag: h.tag, coinsN: h.coins }); } });
  for (const w of waves.values()) w.subs.sort((a, b) => b.coinsN - a.coinsN || (a.key < b.key ? -1 : 1));
  return [...waves.values()];
}

/** Rule 6: the waves shown this build, from the waves hot now (`now`, nestTags) and the memory; updates the memory. */
function stableWaves(now, mem, nowS, words = false) {
  if (!mem) return now;
  const subOfNow = new Set(), keysNow = new Set(), hotKeys = new Set(now.map((w) => w.key));
  for (const w of now) for (const k of w.keys) { keysNow.add(k); if (k !== w.key) subOfNow.add(k); }
  // rule 8: a wave not hot now whose key holds the key (or a sub-tag key) of a wave hot now gives way to it
  if (words) for (const k of mem.waves.keys()) if (!hotKeys.has(k) && runsOf(k).some((r) => keysNow.has(r))) subOfNow.add(k);
  for (const w of now) {
    let m = mem.waves.get(w.key);
    if (!m) mem.waves.set(w.key, m = { since: nowS, lastHot: nowS, shown: false, def: w });
    m.lastHot = nowS; m.def = w;
    if (!m.shown && nowS - m.since >= SHOW_AFTER_S) m.shown = true;
  }
  for (const [k, m] of mem.waves) {
    // a tag that is a sub-tag of a wave hot now is part of that wave; a wave not hot for HOLD_S goes
    if (subOfNow.has(k) || nowS - m.lastHot >= HOLD_S) { mem.waves.delete(k); mem.members.delete(k); }
  }
  const out = [];
  for (const w of now) if (mem.waves.get(w.key)?.shown) out.push(w);
  for (const [k, m] of mem.waves) if (m.shown && !hotKeys.has(k)) out.push({ ...m.def, held: true });
  return out;
}

/**
 * Rule 5's tags: its sub-tags and its coins' other tags by size (standing tags left out, a tag that is no sub-tag only
 * with LINE_TAG_MIN+ coins, at most LINE_TAGS): `[{ tag, coinsN }]` (WAVE_HEADER=on: `wave.also`).
 */
export function waveTags(wave, rowsInfo, standing = STANDING) {
  const n = new Map();
  for (const x of rowsInfo) x.keys.forEach((k, j) => { if (k === wave.key || standing.has(k)) return; const e = n.get(k) ?? { tag: x.tags[j], n: 0 }; e.n++; n.set(k, e); });
  const subs = new Set(wave.subs.map((s) => s.key));
  return [...n].filter(([k, e]) => subs.has(k) || e.n >= LINE_TAG_MIN).sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1)).slice(0, LINE_TAGS).map(([, e]) => ({ tag: e.tag, coinsN: e.n }));
}
/**
 * Rule 5: the header line of a wave: its tag, its coins and deployers, its sub-tags and its coins' other tags by size.
 * `header` (WAVE_HEADER=on, rule 7): no tags; `fresh` (its coins launched in the last FRESH_S) said when HOT_FRESH+.
 */
export function waveLine(wave, rowsInfo, { coinsN, deployers, standing = STANDING, header = false, fresh = 0 }) {
  const head = `${plural(coinsN, "coin", "coins")} from ${plural(deployers, "deployer", "deployers")}`;
  const list = header ? [] : waveTags(wave, rowsInfo, standing);
  const happened = header ? (fresh >= HOT_FRESH ? `${head}, ${fresh} launched in the last 6 hours` : head) : list.length ? `${head}: ${list.map((e) => `${e.tag} ${e.coinsN}`).join(", ")}` : head;
  return { subject: upper1(wave.tag), happened, kind: "thin", by: "server", quote: false, chips: ["ai_group"], n: coinsN };
}

/** lib/coin-lines.mjs NO_STORY: a coin's line that says nothing (not imported: this module stays light). */
const NO_STORY = "No story yet";
/** Whether `text` names one of the tag keys `keys` (rule 7): its words, and each two words in a row, compared by topicKey. */
export function namesTag(text, keys) {
  if (typeof text !== "string" || !text || !keys?.size) return false;
  const w = text.normalize("NFKC").toLowerCase().replace(/['’]/g, "").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  for (let i = 0; i < w.length; i++) {
    if (keys.has(topicKey(w[i]))) return true;
    if (i + 1 < w.length && keys.has(topicKey(`${w[i]} ${w[i + 1]}`))) return true;
  }
  return false;
}
/** Post ids are X snowflakes: the earlier the smaller (by length, then as text). */
const idCmp = (a, b) => { const x = String(a), y = String(b); return x.length - y.length || (x < y ? -1 : x > y ? 1 : 0); };
const byBought = (a, b) => (Number(b.tf?.buyers) || 0) - (Number(a.tf?.buyers) || 0) || (Number(b.buyers5m) || 0) - (Number(a.buyers5m) || 0) || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0);

/**
 * Rule 7: the wave's own post, or null. `w`: the wave (its `keys`, its `entries`, its `rowsInfo`). A member card's post
 * is its `post` (its quoted post `quoted`, else postOf's); a single coin's the post it links (postIdOf, then postOf, which
 * gives `{ id, handle, text, at, url, quoted: { id, text } | null }` or null when it cannot be shown). It qualifies when
 * its text or its quoted post's names the tag or a sub-tag, when a coin it belongs to (a card's coins linking it; the
 * single coin) lists the tag or a sub-tag first, or when 2+ member entries hang on it (the same post id, or the same
 * quoted post). Pick: the most entries hanging on it, then their buyers, then the earliest.
 */
export function wavePost(w, { postIdOf = null, postOf = null } = {}) {
  const info = new Map(w.rowsInfo.map((x) => [x.row, x]));
  const lists = (r) => firstIn(info.get(r), w.keys);
  const linkOf = (r) => { if (!postIdOf) return null; for (const m of [r.mint, ...(r.copies ?? []).map((c) => c.mint)]) { let id = null; try { id = postIdOf(m); } catch { id = null; } if (id != null && id !== "") return String(id); } return null; };
  const read = (id) => { if (!postOf) return null; try { return postOf(id) ?? null; } catch { return null; } };
  const cand = [];
  for (const m of w.entries) {
    if (m.card) {
      const c = m.card, p = c.post?.id ? c.post : null;
      if (!p) continue;
      const id = String(p.id), q = c.quoted?.id ? c.quoted : read(id)?.quoted ?? null;
      const b = fin(c.buyers) ? c.buyers : (c.coins ?? []).reduce((s, r) => s + rowBuyers(r), 0);
      cand.push({ post: p, id, qid: q?.id ? String(q.id) : null, qtext: q?.text ?? null, b, rows: (c.coins ?? []).filter((r) => linkOf(r) === id) });
    } else {
      const id = linkOf(m.row), x = id ? read(id) : null;
      if (!x) continue;
      const { quoted: q, ...p } = x;
      cand.push({ post: { ...p, id }, id, qid: q?.id ? String(q.id) : null, qtext: q?.text ?? null, b: rowBuyers(m.row), rows: [m.row] });
    }
  }
  let best = null;
  for (const P of cand) {
    // the member entries hanging on P: its post, a post quoting it, or one with the same quoted post
    const on = cand.filter((E) => E.id === P.id || E.qid === P.id || (P.qid && (E.id === P.qid || E.qid === P.qid)));
    const ok = on.length >= 2 || namesTag(P.post.text, w.keys) || namesTag(P.qtext, w.keys) || P.rows.some(lists);
    if (!ok) continue;
    const s = { P, n: on.length, b: on.reduce((t, E) => t + E.b, 0) };
    const at = (x) => (fin(x.P.post.at) ? x.P.post.at : Infinity);
    if (!best || s.n > best.n || (s.n === best.n && (s.b > best.b || (s.b === best.b && (at(s) < at(best) || (at(s) === at(best) && idCmp(s.P.id, best.P.id) < 0)))))) best = s;
  }
  return best ? best.P.post : null;
}
/**
 * Rule 7, no wave post: `{ lead: { mint, name, symbol, buyers5m, line }, firstAt?, lastAt? }`: the most-bought coin
 * listing the tag or a sub-tag first (none: the most bought), `line` its own story line unless "No story yet"; the
 * oldest and newest launch among its coins with one (left out with fewer than 2).
 */
export function waveLead(w) {
  const rows = w.rowsInfo.map((x) => x.row);
  const first = w.rowsInfo.filter((x) => firstIn(x, w.keys)).map((x) => x.row);
  const r = [...(first.length ? first : rows)].sort(byBought)[0] ?? null;
  const out = {};
  if (r) {
    const h = r.storyLine?.happened;
    out.lead = { mint: r.mint, name: r.name ?? null, symbol: r.symbol ?? null, buyers5m: Number(r.buyers5m) || 0, line: typeof h === "string" && h.trim() && h.trim() !== NO_STORY ? h : null };
  }
  const at = rows.map((x) => x.createdAt).filter((t) => fin(t) && t > 0);
  if (at.length >= 2) { out.firstAt = Math.min(...at); out.lastAt = Math.max(...at); }
  return out;
}

/**
 * The pass. `cards` / `loose`: the grouping's, in rank order. `topicsOf(mint)`: the coin's stored tags or null.
 * `creatorOf(row)`: its launching wallet or null (default the row's `deployer.wallet`). `history`: see liftOf (null:
 * none). `memory`: a WaveMemory (null: no stability, every wave hot now is shown, as the replay script does by default).
 * `standing`: the standing tags in force (standingSet; default the seed).
 * `header`: WAVE_HEADER, "on" or else off (rule 7). `postIdOf(mint)`: the post a coin links, or null; `postOf(id)`: that
 * post as wavePost reads it, or null (both optional: without them only member cards' posts are read).
 * `words`: WAVE_WORDS, true / "on" or else off (rule 8: implied keys counted; stats gain `words`).
 * `apply`: return the page with the wave cards in (their members out, not ranked again: the caller ranks), and every
 * listed row carrying `topics` (its stored tags) when it has some; false: `cards` / `loose` are the ones given, untouched.
 * Returns `{ cards, loose, waves: [{ key, tag, subs, coinsN, deployers, entries: [{ key, card, row, held }], strays: [row] }],
 * wave cards (`waveCards`), stats (health coinRows.waveCards without `mode`), topics (pageTopics, for topic_hours) }`.
 */
export function waveCards({ cards = [], loose = [], topicsOf, creatorOf = (r) => r?.deployer?.wallet ?? null, nowS, history = null, memory = null, apply = false, standing = STANDING, header = "off", postIdOf = null, postOf = null, words = false } = {}) {
  const H = header === "on", W = words === true || words === "on";
  let withPost = 0, withLead = 0;
  const pt = pageTopics({ cards, loose, topicsOf, creatorOf, nowS, words: W, standing });
  const hot = hotTags(pt, history, standing);
  const shown = stableWaves(nestTags(hot, pt.coins, W), memory, nowS, W);
  // each tag key → its shown wave (the first that lists it: those hot now first, by size, then the held ones)
  const waveOf = new Map();
  shown.forEach((w, i) => { for (const k of w.keys) if (!waveOf.has(k)) waveOf.set(k, i); });
  // per entry: how many of its coins carry each wave, and how many list it first
  const carry = pt.entries.map(() => new Map()), first = pt.entries.map(() => new Map());
  const carriesOf = pt.coins.map((x) => {
    const s = new Set();
    let f = -1;
    for (const k of allOf(x)) { const i = waveOf.get(k); if (i == null) continue; if (f < 0) f = i; s.add(i); }
    for (const i of s) carry[x.e].set(i, (carry[x.e].get(i) ?? 0) + 1);
    if (f >= 0) first[x.e].set(f, (first[x.e].get(f) ?? 0) + 1);
    return s;
  });
  const joined = new Array(pt.entries.length).fill(-1), held = new Array(pt.entries.length).fill(false);
  // per entry: its coins with stored tags (an untagged coin is unread: it counts for neither side)
  const taggedN = pt.entries.map(() => 0);
  for (const x of pt.coins) if (x.keys.length) taggedN[x.e]++;
  pt.entries.forEach((e, ei) => {
    let best = -1, bc = 0, bf = 0;
    for (const [i, c] of carry[ei]) {
      // the carriers outnumber the coins tagged otherwise (a tie does not join)
      if (!(c >= 1 && c > taggedN[ei] - c)) continue;
      const f = first[ei].get(i) ?? 0;
      if (c > bc || (c === bc && (f > bf || (f === bf && shown[i].coins > shown[best].coins)))) { best = i; bc = c; bf = f; }
    }
    joined[ei] = best;
  });
  // a member entry leaves HOLD_S after it last joined (rule 6)
  if (memory) {
    const live = new Set(shown.map((w) => w.key));
    for (const k of memory.members.keys()) if (!live.has(k)) memory.members.delete(k);
    const idx = new Map(shown.map((w, i) => [w.key, i]));
    pt.entries.forEach((e, ei) => {
      if (joined[ei] >= 0) { const k = shown[joined[ei]].key; let m = memory.members.get(k); if (!m) memory.members.set(k, m = new Map()); m.set(e.key, nowS); }
    });
    for (const [wk, m] of memory.members) for (const [ek, at] of m) if (nowS - at >= HOLD_S) m.delete(ek);
    // a held member stays only while 1/HOLD_PART or more of its tagged coins (at least one) still carry the wave; else it leaves now
    pt.entries.forEach((e, ei) => {
      if (joined[ei] >= 0) return;
      for (const [wk, m] of memory.members) {
        if (!m.has(e.key)) continue;
        const i = idx.get(wk), c = carry[ei].get(i) ?? 0;
        if (c >= 1 && c * HOLD_PART >= taggedN[ei]) { joined[ei] = i; held[ei] = true; break; }
        m.delete(e.key);
      }
    });
  }
  const waves = shown.map((w) => ({ ...w, entries: [], strays: [], rowsInfo: [] }));
  pt.entries.forEach((e, ei) => { if (joined[ei] >= 0) waves[joined[ei]].entries.push({ key: e.key, card: e.card, row: e.row, held: held[ei], ei }); });
  pt.coins.forEach((x, ci) => {
    const j = joined[x.e];
    if (j >= 0) waves[j].rowsInfo.push(x);
    for (const i of carriesOf[ci]) if (i !== j) waves[i].strays.push(x.row);
  });
  // the members in the one list's order (`rank`, lib/coinrows.mjs rankOne), else as given
  const rankOf = (e) => (fin(e.card?.rank) ? e.card.rank : fin(e.row?.rank) ? e.row.rank : Infinity);
  for (const w of waves) w.entries.sort((a, b) => rankOf(a) - rankOf(b) || a.ei - b.ei);
  const formed = waves.filter((w) => w.entries.length >= WAVE_MIN_ENTRIES);
  // the cards (built in both modes: the replay and health read them; only `apply` puts them on the page)
  const waveCardsOut = formed.map((w) => {
    const coins = [], keys = [], parts = new Map(), deps = new Set(), singles = [];
    let buyers = 0, buyers5m = 0, coinsN = 0, newN = 0, olderN = 0, hasNew = false, best = null, bestB = -1;
    for (const m of w.entries) {
      if (m.card) {
        const c = m.card;
        for (const r of c.coins ?? []) coins.push(r);
        for (const k of Array.isArray(c.keys) && c.keys.length ? c.keys : [c.key]) if (typeof k === "string" && !keys.includes(k)) keys.push(k);
        const ps = Array.isArray(c.parts) && c.parts.length ? c.parts : [{ kind: partKind(c), key: c.key, title: partTitle(c), coinsN: c.coinsN ?? 0, buyers5m: c.buyers5m ?? 0 }];
        for (const p of ps) { const q = parts.get(p.key); if (q) { q.coinsN += p.coinsN ?? 0; q.buyers5m += p.buyers5m ?? 0; } else parts.set(p.key, { ...p }); }
        const b = fin(c.buyers) ? c.buyers : (c.coins ?? []).reduce((s, r) => s + rowBuyers(r), 0);
        buyers += b; buyers5m += c.buyers5m ?? 0; coinsN += c.coinsN ?? (c.coins ?? []).reduce((s, r) => s + rowCoins(r), 0);
        if (fin(c.newN)) { newN += c.newN; hasNew = true; }
        if (fin(c.olderN)) olderN += c.olderN;
        if (c.post?.id && b > bestB) { best = c; bestB = b; }
      } else {
        // a single coin: a row of the card now, no header or place of its own
        const { head: _h, rank: _r, ...r } = m.row;
        coins.push(r);
        buyers += rowBuyers(r); buyers5m += (r.buyers5m ?? 0) + (r.copies ?? []).reduce((s, c) => s + (c.dust ? 0 : c.buyers5m ?? 0), 0); coinsN += rowCoins(r);
        singles.push(r);
      }
    }
    // newN / olderN only when a member card has them (a grouped card's); a single coin counts by its own `isNew`
    if (hasNew) for (const r of singles) { if (r.isNew) newN++; else olderN++; }
    for (const x of w.rowsInfo) if (x.deployer) deps.add(x.deployer);
    const lead = coins.filter((r) => r.narrative && !r.byName).sort((a, b) => (b.buyers5m ?? 0) - (a.buyers5m ?? 0) || (a.mint < b.mint ? -1 : 1))[0]?.narrative ?? null;
    const subs = w.subs.map((s) => ({ tag: s.tag, coinsN: s.coinsN }));
    const card = {
      kind: "narrative", key: `v:${w.key}`,
      narrative: { id: lead?.id ?? 0, title: upper1(w.tag), theme: lead?.theme ?? "other", newCoins1h: 0 },
      wave: { tag: w.tag, subs, coinsN, deployers: deps.size, entries: w.entries.length },
      post: best?.post ?? null, family: null, buyers5m, coinsN,
      ...(hasNew ? { newN, olderN } : null),
      coins, keys, parts: [...parts.values()], buyers,
    };
    // rule 7: the wave's own post (or its lead) is worked out in both modes (health counts it); only "on" shows it
    const own = wavePost(w, { postIdOf, postOf });
    if (own) withPost++; else withLead++;
    if (!H) { card.line = waveLine(w, w.rowsInfo, { coinsN, deployers: deps.size, standing }); return card; }
    card.line = waveLine(w, w.rowsInfo, { coinsN, deployers: deps.size, standing, header: true, fresh: w.rowsInfo.filter((x) => x.fresh).length });
    card.post = own;
    card.wave.also = waveTags(w, w.rowsInfo, standing);
    if (!own) Object.assign(card.wave, waveLead(w));
    return card;
  });
  const stats = {
    hot: hot.slice(0, HOT_MAX).map((h) => ({ tag: h.tag, coins: h.coins, deployers: h.deployers, lift: fin(h.lift) ? r2(h.lift) : null })),
    waves: formed.length,
    entriesWouldJoin: formed.reduce((s, w) => s + w.entries.length, 0),
    coinsWouldJoin: formed.reduce((s, w) => s + w.rowsInfo.length, 0),
    strays: formed.reduce((s, w) => s + w.strays.length, 0),
    last: formed.slice(0, LAST_MAX).map((w) => ({ tag: w.tag, subs: w.subs.map((s) => s.tag), entries: w.entries.slice(0, LAST_ENTRIES).map((e) => e.key) })),
    header: { mode: H ? "on" : "off", withPost, withLead },
    ...(W ? { words: { mode: "on", implied: pt.implied ?? 0 } } : null),
  };
  const report = formed.map((w, i) => ({ key: w.key, tag: w.tag, subs: w.subs.map((s) => ({ tag: s.tag, coinsN: s.coinsN })), held: !!w.held, coinsN: waveCardsOut[i].coinsN, rows: w.rowsInfo.length, deployers: waveCardsOut[i].wave.deployers, entries: w.entries.map(({ key, card, row, held: h }) => ({ key, card, row, held: h })), strays: w.strays, line: waveCardsOut[i].line }));
  if (!apply) return { cards, loose, waves: report, waveCards: waveCardsOut, stats, topics: pt };
  // on: the members leave the page and the wave cards come in; every listed row says its own tags
  const out = new Set();
  for (const w of formed) for (const e of w.entries) out.add(e.ei);
  const outCards = [], outLoose = [];
  pt.entries.forEach((e, ei) => { if (out.has(ei)) return; if (e.card) outCards.push(e.card); else outLoose.push(e.row); });
  const tagsBy = new Map(pt.coins.filter((x) => x.tags.length).map((x) => [x.row.mint, x.tags]));
  for (const c of [...outCards, ...waveCardsOut]) for (const r of c.coins ?? []) { const t = tagsBy.get(r.mint); if (t) r.topics = [...t]; }
  for (const r of outLoose) { const t = tagsBy.get(r.mint); if (t) r.topics = [...t]; }
  return { cards: [...outCards, ...waveCardsOut], loose: outLoose, waves: report, waveCards: waveCardsOut, stats, topics: pt };
}
