// The quorum of the narrative tagger (lib/narrtags.mjs NARRATIVE_QUORUM, docs/BURST-BATCH-SPEC.md "Quorum"), and the
// parts the owner's probe (scripts/quorum-probe.mjs) measured it with: what counts as "the same answer" and how the
// second cheap read's requests are made up. One copy here, so the probe and the tagger can never drift apart.
//
// An outcome is what a read filed one coin under, after the tagger's own checks (the empty-coin guard, the title merge
// by titleKey): `{ kind: "existing", id }` (a stored narrative), `{ kind: "new", key, title?, theme? }` (a title no
// narrative has yet; `key` its titleKey), or `{ kind: "none" }`. null: the read gave no usable answer for the coin.
// It says which story a coin's public text points at, nothing about its price.

/** A seeded generator in [0, 1) (mulberry32): the same seed, the same sample and batches. */
export function rng(seed) {
  let a = (Number(seed) >>> 0) || 0x9e3779b9;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** `list` shuffled (Fisher-Yates) with `rand`; a new array. */
export function shuffle(list, rand) { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/** Whether two outcomes are the same answer: both none, the same listed id, or new titles with the same titleKey. Null (no answer) is never the same. */
export function sameOutcome(x, y) {
  if (!x || !y || x.kind !== y.kind) return false;
  if (x.kind === "none") return true;
  if (x.kind === "existing") return x.id === y.id;
  return !!x.key && x.key === y.key;
}

/**
 * An outcome as it stands now: a "new" title that a narrative has meanwhile been made with (`byKey(key)` → `{ id }` or
 * null; the engine would merge such a title into it) is that narrative. Everything else as it is. Two reads made a
 * minute apart are compared this way, so a narrative made between them does not split one answer into two.
 */
export function normOutcome(o, byKey) {
  if (!o || o.kind !== "new" || !o.key || typeof byKey !== "function") return o ?? null;
  let have = null;
  try { have = byKey(o.key); } catch { have = null; }
  return have && Number.isInteger(have.id) ? { kind: "existing", id: have.id } : o;
}

/** The size of a quick (batched) request in production: NARRATIVE_BATCH_SIZE's default (lib/config.mjs). */
export const QUICK_SIZE = 16;

/**
 * The second read's requests for `coins`: never two coins of one card (`keyOf(c)`: its card key, or null) in one request,
 * so there are at least as many requests as the largest card has coins, at least ceil(n / size), and at least 2 for 2+
 * coins (one request would repeat the first read's make-up); cards are placed first (largest first), then the other
 * coins, each into the next request with room round-robin. `mix` deals from a shuffled order; each request's coins are
 * shuffled. Returns `[{ coins }]`, every coin once.
 */
export function dealB(coins, keyOf, rand, { size = QUICK_SIZE, mix = false } = {}) {
  const list = mix ? shuffle(coins, rand) : [...coins], per = new Map();
  for (const c of list) { const k = keyOf(c); if (k) { let a = per.get(k); if (!a) per.set(k, a = []); a.push(c); } }
  const maxCard = Math.max(1, ...[...per.values()].map((a) => a.length)), n = list.length;
  const out = Array.from({ length: Math.max(Math.ceil(n / size), maxCard, n > 1 ? 2 : 1) }, () => ({ coins: [], keys: new Set() }));
  let p = 0;
  const place = (c) => {
    const k = keyOf(c);
    for (let j = 0; j < out.length; j++) { const i = (p + j) % out.length, r = out[i]; if (r.coins.length < size && !(k && r.keys.has(k))) { r.coins.push(c); if (k) r.keys.add(k); p = (i + 1) % out.length; return; } }
    out.push({ coins: [c], keys: new Set(k ? [k] : []) });
  };
  for (const a of [...per.values()].sort((x, y) => y.length - x.length)) for (const c of a) place(c);
  for (const c of list) if (!keyOf(c)) place(c);
  return out.filter((r) => r.coins.length).map((r) => ({ coins: shuffle(r.coins, rand) }));
}

/**
 * The tagger's next second-read request, made up online from the coins waiting (`waiting`, oldest first; each `{ group,
 * aReq }`: its card key or null, and its first-read request `{ n, size }` or null): dealB's rule, one request at a time.
 * At most one coin of a card; of one first-read request at most half a request and never all of its coins (a request of
 * 1 coin excepted), so it never repeats the first read's make-up; up to `size`. Returns the picked entries, shuffled.
 * The rest wait, so a card's other coins fill later requests with coins that come in meanwhile (dealB on a queue of a
 * few cards would send one sparse request per card-mate at once).
 */
export function pickB(waiting, rand, { size = QUICK_SIZE } = {}) {
  const half = Math.ceil(size / 2), pick = [], cards = new Set(), perA = new Map();
  for (const e of waiting) {
    if (pick.length >= size) break;
    if (e.group && cards.has(e.group)) continue;
    if (e.aReq) { const k = perA.get(e.aReq.n) ?? 0; if (k >= Math.max(1, Math.min(half, e.aReq.size - 1))) continue; perA.set(e.aReq.n, k + 1); }
    if (e.group) cards.add(e.group);
    pick.push(e);
  }
  return shuffle(pick, rand);
}

/**
 * The quorum state of a stored answer (coin_tags.quorum): NONE (no quorum: NARRATIVE_QUORUM off, a careful read, or an
 * answer from before), PENDING (the first read is in, the second is not: not linked yet), AGREED (both reads gave the
 * same answer: it stands, confirmed), UNSURE (they disagreed, or the second read gave none: not linked, waiting for the
 * careful read or left so when the careful share is spent), CAREFUL (an unsure coin the careful read decided).
 */
export const Q = Object.freeze({ NONE: 0, PENDING: 1, AGREED: 2, UNSURE: 3, CAREFUL: 4 });
/** Whether a quorum state keeps the coin out of every story link (its first read stands alone). */
export const qUnsure = (qs) => qs === Q.PENDING || qs === Q.UNSURE;
