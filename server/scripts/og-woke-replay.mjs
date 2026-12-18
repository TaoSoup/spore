#!/usr/bin/env node
// OG_WOKE replay (lib/og-woke.mjs): what the "older coin beside its copy" rule would have linked over the stored days, read
// from the server's sqlite file READ-ONLY; writes only into --out (a folder outside the repo). For the owner's pass bars:
// the GiGi case of Dec 18 2026, then every tracked launch of the last --days that reached the New list's floor.
//
//   node scripts/og-woke-replay.mjs --db <DATA_DIR>/spore.sqlite --out <folder> [--days 8] [--until <iso>] [--k 100] [--tk 0] [--tw 300] [--sample 100]
//
// Reads: one sequential read of `mints` and of `coins` (keys, pair, dates; in this process's memory), then only indexed
// reads: coins_created for the launches and trades_mint_time for each coin's trades in a window. Never a write.
// Approximations, said in the report:
// - the copy is "listed" at its first stored trade at the floor ($2,500); the live list adds its build time (<= 5 s);
// - an older coin's "known since" is today's mints.onchain_at (the latest read of its mint: it may be later than it was at
//   the launch, so the replay refuses some the live rule would take), its createdBefore and its first stored trade;
// - "today's path" is the first moment after the launch when the older coin has $5,000 of 24 h volume (older-names
//   ALSO_VOL, group-rows TRADING_VOL); it ignores rule D's other clauses, the counts' cadence and the hold timers, so it is
//   the earliest today's code could have shown it, never later;
// - "doubled": the older coin's market cap reached twice its first-trade cap within 6 h of that trade.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join, sep } from "node:path";
import { pairings, pickMatch, nearKind, keysOfNames, MATCHES, TICK_WORD_K, nameFold, ASLEEP_USD, WOKE_LATE_S, AFTER_S, BEFORE_S, OLDER_S, PER_CARD, TICK_MIN, NAME_MIN } from "../lib/og-woke.mjs";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const FLOOR = 2_500, TODAY_VOL = 5_000, DOUBLE_S = 6 * 3600, CAND_MAX = 5_000;
const GIGI = { copy: "6oGhPx1euDujivgi5WEeh9dLiUVuAHtiwNDdQqeNpump", older: "2CHXByWDhVQvYVvwAhvce6RedatHEaxoJLNi9TJdpump" };

const args = (() => { const a = process.argv.slice(2), o = {}; for (let i = 0; i < a.length; i++) if (a[i].startsWith("--")) { const k = a[i].slice(2); o[k] = a[i + 1] && !a[i + 1].startsWith("--") ? a[++i] : true; } return o; })();
if (!args.db || !args.out) { console.error("usage: og-woke-replay.mjs --db <spore.sqlite> --out <folder outside the repo> [--days 8] [--until iso] [--k 100] [--tk 0] [--tw 300] [--sample 100]"); process.exit(2); }
const out = resolve(args.out), repo = resolve(new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if ((out + sep).toLowerCase().startsWith((repo + sep).toLowerCase())) { console.error(`--out must be outside the repo (${repo})`); process.exit(2); }
mkdirSync(out, { recursive: true });
const DAYS = Number(args.days ?? 8), K = Number(args.k ?? 100), TK = Number(args.tk ?? 0), TW = Number(args.tw ?? TICK_WORD_K), SAMPLE = Number(args.sample ?? 100);
const UNTIL = args.until ? Math.floor(Date.parse(args.until) / 1000) : Math.floor(Date.now() / 1000) - 3600;
const FROM = UNTIL - DAYS * 86_400;
const db = new DatabaseSync(resolve(args.db), { readOnly: true });
const t0 = performance.now(), log = (s) => console.error(`[${((performance.now() - t0) / 1000).toFixed(1)} s] ${s}`);

// ---------------------------------------------------------------- one read of mints and coins
const FOLD = []; // nameFold per coin index, as the live OgWoke keeps it per mint
const idx = new Map(), M = { mint: [], t: [], n: [], on: [], supply: [], dec: [], name: [], sym: [] };
const byKey = new Map(), keyCount = new Map();
for (const r of db.prepare("SELECT mint, name, symbol, onchain_at, supply, decimals FROM mints").iterate()) {
  const i = M.mint.length, k = keysOfNames(r.symbol, r.name);
  idx.set(r.mint, i); M.mint.push(r.mint); M.t.push(k.t); M.n.push(k.n); M.on.push(Number(r.onchain_at) || 0); M.supply.push(r.supply); M.dec.push(r.decimals ?? 6); M.name.push(r.name ?? ""); M.sym.push(r.symbol ?? "");
  for (const key of new Set([k.t, k.n].filter(Boolean))) { let l = byKey.get(key); if (!l) byKey.set(key, l = []); l.push(i); keyCount.set(key, (keyCount.get(key) ?? 0) + 1); }
}
log(`mints: ${M.mint.length}, keys ${byKey.size}`);
const C = new Map(); // mint index → { createdAt, quote, before, tracked }
for (const r of db.prepare("SELECT mint, created_at, quote_mint, created_before, tracked FROM coins").iterate()) {
  const i = idx.get(r.mint);
  if (i !== undefined) C.set(i, { createdAt: r.created_at == null ? null : Number(r.created_at), quote: r.quote_mint && r.quote_mint !== SOL_MINT ? r.quote_mint : "SOL", before: r.created_before == null ? null : Number(r.created_before), tracked: r.tracked === 1 });
}
log(`coins: ${C.size}`);

// ---------------------------------------------------------------- indexed reads
const Q = {
  launches: db.prepare("SELECT mint, created_at FROM coins WHERE created_at > ? AND created_at <= ? AND tracked = 1 ORDER BY created_at"),
  win: db.prepare("SELECT time, is_buy, price_usd, value_usd FROM trades WHERE mint = ? AND time >= ? AND time <= ? ORDER BY time"),
  any: db.prepare("SELECT 1 FROM trades WHERE mint = ? AND time >= ? AND time <= ? AND value_usd >= 1 LIMIT 1"),
  vol: db.prepare("SELECT coalesce(sum(value_usd), 0) AS v FROM trades WHERE mint = ? AND time >= ? AND time < ?"),
  first: db.prepare("SELECT min(time) AS t FROM trades WHERE mint = ?"),
  maxp: db.prepare("SELECT max(price_usd) AS p FROM trades WHERE mint = ? AND time >= ? AND time <= ?"),
};
let reads = 0;
const capOf = (i, p) => { const s = Number(M.supply[i]); const v = p * (s > 0 ? s / 10 ** M.dec[i] : 1e9); return Number.isFinite(v) ? v : null; };
const firstCache = new Map();
const firstTrade = (i) => { if (firstCache.has(i)) return firstCache.get(i); reads++; const t = Q.first.get(M.mint[i])?.t ?? null; firstCache.set(i, t); return t; };
/** As lib/og-woke.mjs knownBy: the launch, else the earliest bound (mint read, createdBefore, first stored trade); `need` lets it stop early. */
function knownBy(i, need) {
  const c = C.get(i);
  if (c?.createdAt != null) return c.createdAt;
  let v = null;
  for (const x of [M.on[i] > 0 ? M.on[i] : null, c?.before > 0 ? c.before : null]) if (x !== null && (v === null || x < v)) v = x;
  if (v !== null && v <= need) return v;
  const f = firstTrade(i);
  if (f > 0 && (v === null || f < v)) v = f;
  return v;
}
/** When the copy (index `i`, launched at `T`) first traded at the floor, or null. */
function listedAt(i, T) {
  reads++;
  for (const r of Q.win.iterate(M.mint[i], T - 5, T + 3600)) { const cap = r.price_usd > 0 ? capOf(i, r.price_usd) : null; if (cap >= FLOOR) return Number(r.time); }
  return null;
}

/**
 * The rule for older coin `o` (index) and copy `c` (`{ i, T, pair, keys }`), from the stored trades: null when it has no
 * counted trade in the window, else `{ state, at, mcap, before, why? }` (why: a refusal).
 */
function judge(c, o, match) {
  const oc = C.get(o);
  if (!oc) return { why: "untracked" };
  if (oc.quote !== c.pair) return { why: "pair" };
  const kb = knownBy(o, c.T - OLDER_S);
  if (kb === null) return { why: "ageUnknown" };
  if (kb > c.T - OLDER_S) return { why: oc.createdAt != null ? "age" : "ageBound" };
  reads++;
  if (!Q.any.get(M.mint[o], c.T - BEFORE_S, c.T + AFTER_S)) return null;
  reads++;
  const win = Q.win.all(M.mint[o], c.T - BEFORE_S, c.T + AFTER_S).filter((r) => r.value_usd >= 1);
  reads++;
  const before = Number(Q.vol.get(M.mint[o], c.T - 86_400, c.T).v) || 0;
  const pre = win.filter((r) => r.time < c.T), post = win.filter((r) => r.time >= c.T);
  const state = before < ASLEEP_USD ? "woke" : "trading";
  let at, p;
  if (state === "trading" && pre.length) { at = c.T; p = pre[pre.length - 1].price_usd; }
  else if (post.length) { at = Number(post[0].time); p = post[0].price_usd; }
  else return { why: "noTradeAfter", state };
  if (state === "woke" && at > c.T + WOKE_LATE_S) return { why: "late", state };
  const buys = post.filter((r) => r.is_buy).reduce((a, r) => a + r.value_usd, 0);
  return { state, at, mcap: p > 0 ? capOf(o, p) : null, before, buys, match, win };
}
/** Today's path (approximation): when the older coin's 24 h volume first reached TODAY_VOL from the launch on, or null within the hour. */
function todayAt(o, c, j) {
  if (j.before >= TODAY_VOL) return c.T;
  let v = j.before;
  for (const r of j.win) { if (r.time < c.T) continue; v += r.value_usd; if (v >= TODAY_VOL) return Number(r.time); }
  return null;
}
function doubled(o, j) {
  if (!(j.mcap > 0)) return null;
  reads++;
  const p = Q.maxp.get(M.mint[o], j.at, j.at + DOUBLE_S)?.p;
  return p > 0 ? capOf(o, p) >= 2 * j.mcap : false;
}

// ---------------------------------------------------------------- the copies
const allowed = new Set(MATCHES), count = (k) => keyCount.get(k) ?? 0;
const res = { copies: 0, listed: 0, links: [], refused: {}, near: { n: 0, ex: [] }, byMatch: Object.fromEntries(MATCHES.map((m) => [m, { links: 0, woke: 0, trading: 0, guarded: 0 }])), perCard: [], truncated: 0, keyBuckets: {}, untrackedWoke: 0, wordEx: [] };
const bucket = (n) => (n <= 5 ? "1-5" : n <= 10 ? "6-10" : n <= 30 ? "11-30" : n <= 100 ? "31-100" : n <= 300 ? "101-300" : ">300");
const refuse = (w) => { res.refused[w] = (res.refused[w] ?? 0) + 1; };
const dormantDoubled = { n: 0, linked5: 0, missedWhy: {} };

function replayCopy(ci, T, { gigi = false } = {}) {
  const cc = C.get(ci), keys = { t: M.t[ci], n: M.n[ci] }, c = { i: ci, T, pair: cc?.quote ?? "SOL", keys };
  if (!keys.t && !keys.n) return null;
  const lAt = listedAt(ci, T);
  res.copies++;
  if (lAt === null && !gigi) return null;
  res.listed++;
  const seen = new Map();
  for (const key of new Set([keys.t, keys.n].filter(Boolean))) for (const o of byKey.get(key) ?? []) if (o !== ci && !seen.has(o)) seen.set(o, true);
  let n = 0;
  const links = [];
  for (const o of seen.keys()) {
    if (++n > CAND_MAX) { res.truncated++; break; }
    const pairs = pairings(keys, { t: M.t[o], n: M.n[o] });
    const pm = pickMatch(pairs, { allowed, count, k: K, tk: TK, tw: TW, names: () => [FOLD[ci] ??= nameFold(M.name[ci]), FOLD[o] ??= nameFold(M.name[o])] });
    if (pm.why === "word" && res.wordEx.length < 40) res.wordEx.push({ copy: `${M.name[ci]} / ${M.sym[ci]}`, older: `${M.name[o]} / ${M.sym[o]}` });
    // dormant older coins that woke with the copy and doubled: the denominator of pass bar 2, whatever stops the rule
    if (!pm.match) {
      if (pm.why) { refuse(pm.why); for (const [m] of pairs) res.byMatch[m].guarded++; }
      if (pairs.length) { const j = judge(c, o, null); if (j && !j.why && j.state === "woke" && doubled(o, j)) { dormantDoubled.n++; dormantDoubled.missedWhy[pm.why] = (dormantDoubled.missedWhy[pm.why] ?? 0) + 1; } }
      continue;
    }
    const j = judge(c, o, pm.match);
    if (!j) continue;
    if (j.why) { refuse(j.why); if (j.why === "untracked") res.untrackedWoke++; continue; }
    const linkAt = Math.max(j.at, lAt ?? T), today = todayAt(o, c, j), dbl = j.state === "woke" ? doubled(o, j) : null;
    const L = { copy: M.mint[ci], copyName: M.name[ci], copySym: M.sym[ci], older: M.mint[o], olderName: M.name[o], olderSym: M.sym[o], match: pm.match, key: pm.key, keyN: count(pm.key), state: j.state, T, firstTrade: j.at, linkAt, lagS: linkAt - j.at, mcap: j.mcap, before: Math.round(j.before), buys: Math.round(j.buys), today, todayLagS: today === null ? null : today - linkAt, doubled: dbl, ageD: Math.round((T - knownBy(o, 0)) / 86_400), dated: C.get(o).createdAt != null };
    links.push(L);
  }
  links.sort((a, b) => b.buys - a.buys);
  links.forEach((L, r) => { L.rank = r + 1; L.shown = r < PER_CARD; });
  res.perCard.push(links.length);
  for (const L of links) {
    res.links.push(L);
    const b = res.byMatch[L.match]; b.links++; b[L.state]++;
    const kb = `${L.match} ${bucket(L.keyN)}`; res.keyBuckets[kb] = (res.keyBuckets[kb] ?? 0) + 1;
    if (L.state === "woke" && L.doubled) { dormantDoubled.n++; if (L.lagS <= 5 && L.shown) dormantDoubled.linked5++; else dormantDoubled.missedWhy[L.shown ? "lag" : "cap"] = (dormantDoubled.missedWhy[L.shown ? "lag" : "cap"] ?? 0) + 1; }
  }
  // near matches (never linked): same pair, old enough, a counted trade in the window
  const nearSeen = new Set();
  for (const key of new Set([keys.t, keys.n].filter((k) => k && k.length >= TICK_MIN))) {
    for (const v of variants(key)) for (const o of byKey.get(v) ?? []) {
      if (o === ci || seen.has(o) || nearSeen.has(o)) continue;
      nearSeen.add(o);
      let kind = null;
      for (const a of [keys.t, keys.n]) for (const b2 of [M.t[o], M.n[o]]) kind ??= nearKind(a, b2);
      if (!kind) continue;
      const j = judge(c, o, "near");
      if (!j || j.why) continue;
      res.near.n++;
      if (res.near.ex.length < 40) res.near.ex.push({ copy: `${M.name[ci]} / ${M.sym[ci]}`, older: `${M.name[o]} / ${M.sym[o]}`, kind, state: j.state, mcap: Math.round(j.mcap ?? 0) });
    }
  }
  return links;
}
/** Keys a near match may have: digits for letters and back, a plural s, one more letter (the older coin's) is not enumerable: its skeletons only. */
function variants(k) {
  const out = new Set([`${k}s`]);
  if (k.endsWith("s") && k.length > 3) out.add(k.slice(0, -1));
  const sub = { o: "0", i: "1", e: "3", a: "4", s: "5", t: "7", b: "8" };
  for (let p = 0; p < k.length; p++) if (sub[k[p]]) out.add(k.slice(0, p) + sub[k[p]] + k.slice(p + 1));
  for (let p = 0; p < k.length; p++) for (const ch of "abcdefghijklmnopqrstuvwxyz0123456789") out.add(k.slice(0, p) + ch + k.slice(p));
  return out;
}

// GiGi first
const gi = idx.get(GIGI.copy), go = idx.get(GIGI.older);
let gigi = null;
if (gi !== undefined && C.get(gi)?.createdAt) {
  const L = replayCopy(gi, C.get(gi).createdAt, { gigi: true }) ?? [];
  const x = L.find((l) => l.older === GIGI.older);
  gigi = { copy: `${M.name[gi]} / ${M.sym[gi]}`, T: new Date(C.get(gi).createdAt * 1000).toISOString(), older: go !== undefined ? `${M.name[go]} / ${M.sym[go]}` : null, link: x ?? null, others: L.filter((l) => l.older !== GIGI.older).length };
  log(`gigi: ${x ? `linked at ${new Date(x.linkAt * 1000).toISOString()} ($${Math.round(x.mcap)})` : "NOT linked"}`);
}
// reset the counters for the 8 days (GiGi is in them too)
for (const k of Object.keys(res.refused)) delete res.refused[k];
Object.assign(res, { copies: 0, listed: 0, links: [], perCard: [], truncated: 0, keyBuckets: {}, untrackedWoke: 0, wordEx: [], near: { n: 0, ex: [] }, byMatch: Object.fromEntries(MATCHES.map((m) => [m, { links: 0, woke: 0, trading: 0, guarded: 0 }])) });
Object.assign(dormantDoubled, { n: 0, linked5: 0, missedWhy: {} });

let ln = 0;
for (const r of Q.launches.iterate(FROM, UNTIL)) {
  const i = idx.get(r.mint);
  if (i === undefined) continue;
  replayCopy(i, Number(r.created_at));
  if (++ln % 5_000 === 0) log(`${ln} launches, ${res.links.length} links, ${reads} reads`);
}
log(`done: ${ln} launches, ${res.listed} listed, ${res.links.length} links, ${reads} indexed reads`);

// ---------------------------------------------------------------- the report
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
const shown = res.links.filter((l) => l.shown);
const already = res.links.filter((l) => l.before >= ASLEEP_USD && l.before < TODAY_VOL);
const alreadyShown = already.filter((l) => l.shown);
const alreadyMissing = alreadyShown.filter((l) => l.today === null || l.today > l.linkAt + 5);
const perCard = res.perCard.filter((n) => n > 0);
// candidates per key (name pairings): how many coins carry the keys that linked, to propose K
const nameLinks = res.links.filter((l) => l.match !== "tt");
const sampleBy = (list, n) => { const s = []; const step = Math.max(1, Math.floor(list.length / Math.max(1, n))); for (let i = 0; i < list.length && s.length < n; i += step) s.push(list[i]); return s; };
const perMatch = Math.ceil(SAMPLE / 4), sample = [];
for (const m of MATCHES) sample.push(...sampleBy(shown.filter((l) => l.match === m), perMatch));
for (const l of sampleBy(shown.filter((x) => !sample.includes(x)), SAMPLE - sample.length)) sample.push(l);
const iso = (s) => (s == null ? "" : new Date(s * 1000).toISOString().replace("T", " ").slice(0, 19));
const md = [];
md.push(`# OG_WOKE replay (read-only, ${new Date().toISOString()})`, "");
md.push(`Window: launches from ${iso(FROM)} to ${iso(UNTIL)} UTC (${DAYS} days), tracked; K (name-match common guard) = ${K}, ticker guard = ${TK || "none"}, shared name word for tickers over ${TW || "off"}. ${reads} indexed reads, ${((performance.now() - t0) / 1000).toFixed(0)} s.`, "");
md.push("Approximations: the copy is listed at its first stored trade at $2,500; known-since uses today's mints.onchain_at (may refuse some the live rule takes); today's path = first $5K of 24 h volume after the launch (the earliest today's code could show it); doubled = 2x the first-trade cap within 6 h.", "");
md.push("## GiGi (Dec 18)", "");
if (gigi?.link) { const x = gigi.link; md.push(`Copy ${gigi.copy}, launched ${gigi.T}. Older ${gigi.older}: ${x.state}, match ${x.match}, first trade ${iso(x.firstTrade)}, linked ${iso(x.linkAt)} (lag ${x.lagS} s after its trade) at $${Math.round(x.mcap)}; today's path ${iso(x.today)}. Pass bar 1 (by 08:22:20 at <= $4K): ${x.linkAt <= Date.parse("2026-12-18T08:22:20Z") / 1000 && x.mcap <= 4000 ? "PASS" : "FAIL"} (the live row adds a build, <= 5 s). ${gigi.others} other older coins linked to the card.`); }
else md.push(`NOT linked (${JSON.stringify(gigi)})`);
md.push("", "## 8 days", "");
md.push(`- Launches read ${res.copies}, listed (reached $2,500) ${res.listed}; cards with an older coin ${perCard.length} (${(perCard.length / DAYS).toFixed(0)} a day); links ${res.links.length}, shown (top ${PER_CARD} by buys) ${shown.length}.`);
md.push(`- Candidates per card (cards with any): p50 ${pct(perCard, 0.5)}, p90 ${pct(perCard, 0.9)}, max ${Math.max(0, ...perCard)}; cards over ${PER_CARD}: ${perCard.filter((n) => n > PER_CARD).length}. Copies cut at ${CAND_MAX} candidates: ${res.truncated}.`);
md.push(`- Lag from the older coin's trade to the link (shown): p50 ${pct(shown.map((l) => l.lagS), 0.5)} s, p90 ${pct(shown.map((l) => l.lagS), 0.9)} s (lag > 0 only when the copy reached the floor after it).`);
md.push(`- Pass bar 2: dormant older coins that woke with the copy and doubled: ${dormantDoubled.n}; linked within 5 s and shown: ${dormantDoubled.linked5} (${dormantDoubled.n ? ((100 * dormantDoubled.linked5) / dormantDoubled.n).toFixed(1) : "-"}%). Missed by: ${JSON.stringify(dormantDoubled.missedWhy)}.`);
md.push(`- Today's path for the shown links: never within the hour ${shown.filter((l) => l.today === null).length}; later than the link by p50 ${pct(shown.filter((l) => l.today !== null && l.todayLagS > 0).map((l) => l.todayLagS), 0.5)} s.`);
md.push(`- Already trading ($500-$5K of 24 h volume before the launch): ${already.length} links, ${alreadyShown.length} shown; missing from today's cards (no $5K within 5 s of the link): ${alreadyMissing.length} (${(alreadyMissing.length / DAYS).toFixed(1)} a day).`);
md.push(`- Refused: ${JSON.stringify(res.refused)}. Older coins of the key not tracked (untracked: slice 2's) with a stored... none are stored: untracked refusals ${res.untrackedWoke}.`);
md.push(`- Near matches (never linked) that traded in the window, same pair, old enough: ${res.near.n}.`, "");
md.push("### Per pairing", "", "| pairing | links | woke | trading | shown | guarded (refused by length/common/off) |", "|---|---|---|---|---|---|");
for (const m of MATCHES) { const b = res.byMatch[m]; md.push(`| ${m} | ${b.links} | ${b.woke} | ${b.trading} | ${shown.filter((l) => l.match === m).length} | ${b.guarded} |`); }
md.push("", "### Links by how many coins carry the key (all coins held)", "", "| pairing and coins of the key | links |", "|---|---|");
for (const [k, v] of Object.entries(res.keyBuckets).sort()) md.push(`| ${k} | ${v} |`);
md.push("", `Name-pairing links (nn, nt, tn): ${nameLinks.length}; key counts p50 ${pct(nameLinks.map((l) => l.keyN), 0.5)}, p90 ${pct(nameLinks.map((l) => l.keyN), 0.9)}.`);
md.push("", "### Refused for no shared name word (examples)", "", ...res.wordEx.slice(0, 20).map((e) => `- ${e.copy} ~ ${e.older}`));
md.push("", "### Near-match examples", "", ...res.near.ex.slice(0, 20).map((e) => `- ${e.copy} ~ ${e.older} (${e.kind}, ${e.state}, $${e.mcap})`));
md.push("", `### Hand sample (${sample.length}, spread over the pairings; judge: is the older coin the same meme as the copy?)`, "", "| # | pairing | copy (name / ticker) | older (name / ticker) | state | age d | mcap at link | wrong? |", "|---|---|---|---|---|---|---|---|");
sample.forEach((l, i) => md.push(`| ${i + 1} | ${l.match} | ${l.copyName.replace(/\|/g, "/")} / ${l.copySym.replace(/\|/g, "/")} | ${l.olderName.replace(/\|/g, "/")} / ${l.olderSym.replace(/\|/g, "/")} | ${l.state} | ${l.ageD} | $${Math.round(l.mcap ?? 0)} | |`));
writeFileSync(join(out, "og-woke-replay.md"), md.join("\n") + "\n");
writeFileSync(join(out, "og-woke-links.json"), JSON.stringify({ gigi, links: res.links.map(({ win, ...l }) => l), sample: sample.map((l) => ({ copy: l.copy, older: l.older, match: l.match, copyName: l.copyName, copySym: l.copySym, olderName: l.olderName, olderSym: l.olderSym, state: l.state })), near: res.near, refused: res.refused, dormantDoubled }, null, 1));
log(`report: ${join(out, "og-woke-replay.md")}`);
db.close();
