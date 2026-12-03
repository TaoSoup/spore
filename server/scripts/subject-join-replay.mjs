// Replays the subject joins (SUBJECT_JOIN, lib/subject-join.mjs; Fable plan step 4, fixes 1 and 4) over a saved
// database, read-only, with no model: every stored read (coin_tags) in filing order, its narrative sent on to its
// subject's one story (fix 4: the first narrative whose about has the same distinctive subject key, through the same
// subjectKeyOf and entity aliases the tagger uses) unless the coin's refs name another person, and a coin filed under
// nothing joined to the story of an identical coin (same full name and ticker) a model filed under 6 h ago (fix 1:
// NameBook, nameJoinable, umbrella stories refused). Prints the pass marks of the Dec 2 replay and writes the hand-check
// sample.
//
//   node --disable-warning=ExperimentalWarning scripts/subject-join-replay.mjs [--copy=<file>] [--live=<file>]
//        [--day=<unix s>] [--sample=<file.md>] [--seed=<n>] [--min-units=1] [--json]
//
// --copy: default C:/Dev/sporepad/local/event-replay/dec2.sqlite (tables coin_tags, narratives, coins); --live: default
// C:/Dev/sporepad/local/data/spore.sqlite, read for entities, entity_aliases and coin_refs (the copy lacks them; light
// indexed reads: every table opened read-only, coin_refs by its primary key per coin). --day: the start of the Buffett
// truth set (default Dec 2 2026 00:00 UTC). --sample: where the 50 joins for the hand check are written (markdown).
//
// Approximation, stated in the output: a narrative's stored about stands for each of its coins' answers (the tagger
// checks each answer's own about), and a coin's model answer is its stored filing (made under the old rules: a story
// the old rules split off is assumed answered as that story). Fix 1's offer to the model cannot be replayed without a model.
// A subject's one story is the first narrative whose about was set (kind_at) by the coin's filing time, not with
// hindsight; the join passes SubjectJoin.fits (no umbrella story; an OLD story, 6 h without a filing, only when the coin's
// description, site or x link carries one of its anchors: descriptions read from the live meta table by uri, posts not
// read, so the replay is stricter there than the tagger). ALIAS_STRICT's refs and the quorum / careful reads are not
// replayed. The truth set built from filings (any coin filed under a Buffett narrative) makes part of fix 4's gain true
// by construction, so the pass mark is also given on a truth set built from coin names only.
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { NarrRecall } from "../lib/narr-recall.mjs";
import { NameBook, SubjectJoin, twoPeople, nameJoinable, nameNamesSubject, subjectKeyOf, NAME_JOIN_MIN_UNITS } from "../lib/subject-join.mjs";
import { aliasDistinctive } from "../lib/alias-rule.mjs";
import { entityKey, umbrellaKey } from "../lib/entities.mjs";

export const DEFAULT_COPY = "C:/Dev/sporepad/local/event-replay/dec2.sqlite", DEFAULT_LIVE = "C:/Dev/sporepad/local/data/spore.sqlite";
export const DAY0 = 1_796_169_600; // 2026-12-02 00:00 UTC
/** The Buffett truth set by name (as the map and design used), and names that only look like it. */
export const BUFF_NAME = /buff?ett|warren\s*buff|warrenbuff|buffet\s*coin|buffetcoin|warren\s*currency|wojren|bft/i, NOT_BUFF = /buffetpad|lazybuffet|memeway/i;
/** Names the hand check also judged to be Buffett coins on Dec 2 (Warren Coin WAC, Warren Inu, WARRENNN, rip buffois). */
export const BUFF_NAME_MORE = /warren\s*(coin|inu)\b|warrennn|buffois/i;
/** Coins that must never join Buffett's story (Jimmy Buffett, Elizabeth Warren, Michael Caine, Nancy Pelosi, crossovers). */
export const NEGATIVE = /jimmy|margarita|elizabeth|pelosi|caine/i;

export function parseArgs(argv) {
  const o = { copy: DEFAULT_COPY, live: DEFAULT_LIVE, day: DAY0, sample: null, seed: 4, minUnits: NAME_JOIN_MIN_UNITS, json: false };
  for (const a of argv) {
    const [k, ...rest] = a.replace(/^--/, "").split("="), v = rest.join("=");
    if (k === "copy") o.copy = v; else if (k === "live") o.live = v; else if (k === "day") o.day = Number(v);
    else if (k === "sample") o.sample = v; else if (k === "seed") o.seed = Number(v); else if (k === "min-units") o.minUnits = Number(v);
    else if (k === "json") o.json = true; else throw new Error(`unknown argument ${a}`);
  }
  return o;
}
const open = (f) => { const d = new DatabaseSync(f, { readOnly: true }); d.exec("PRAGMA busy_timeout=30000"); return d; };
const lineText = (x) => { if (x == null) return ""; try { const j = JSON.parse(x); if (j && typeof j === "object") return j.dropped ? "(line dropped)" : [j.subject, j.happened].filter(Boolean).join(": "); return String(j); } catch { return String(x); } };
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2 ** 32; }; }

/**
 * The replay over plain rows (pure; tests feed it directly): `narratives` `[{ id, title, about, kind, created, kindAt }]`,
 * `tags` `[{ mint, nid, at, name, symbol, creator, ct, line }]` in filing order, `aliasOf(key)` -> entity or null,
 * `refsOf(mint)` -> `[{ name, kind }]`. Rules: `subject` (fix 4), `name` (fix 1). Returns per coin its story and the joins.
 */
export function replay({ narratives, tags, aliasOf = null, refsOf = () => [], coinOf = null, subject = true, name = true, minUnits = NAME_JOIN_MIN_UNITS }) {
  const sj = new SubjectJoin({ mode: "on", entities: null });
  sj.aliasOf = aliasOf ?? (() => null);
  const recall = new NarrRecall({ subjectOf: (about) => sj.subjectOf(about).key }).load(narratives.map((n) => ({ ...n, seen: n.created })));
  sj.recall = recall;
  const book = new NameBook({ minUnits }), info = new Map(tags.map((t) => [t.mint, { creator: t.creator, createdAt: t.ct }]));
  sj.book = book; sj.coinInfo = (m) => info.get(m) ?? null;
  const whyNot = new Map(), story = new Map(), joins = [], refused = { two_people: 0, conflict: 0, weak_name: 0, lone: 0, umbrella: 0, old: 0, gone: 0, later: 0 };
  // a subject's one story as known at `at`: its primary only when its about was set by then (kindAt, else created)
  const setAt = (id) => { const n = recall.narr.get(id); return n ? n.kindAt ?? n.created : Infinity; };
  const primaryAt = (id, at) => { const p = recall.primaryOf(id); return p !== id && setAt(p) <= at ? p : id; };
  for (const t of tags) {
    let s = t.nid == null ? null : Number(t.nid), byCode = false;
    const c = coinOf ? coinOf(t) : null;
    if (subject && s != null) {
      const to = primaryAt(s, t.at);
      if (to === s && recall.primaryOf(s) !== s) refused.later++;
      if (to !== s) {
        const no = sj.fits(to, c, c ? t.at : null);
        if (twoPeople(refsOf(t.mint), recall.subjectOfId(s))) refused.two_people++;
        else if (no) refused[no]++;
        else { joins.push({ rule: "subject", mint: t.mint, from: s, to, t }); s = to; }
      }
    }
    if (name && s == null && t.name) {
      // the tagger's own rule (SubjectJoin.forName: name and ticker, units, umbrella, one-word names only for the story's subject)
      const r = sj.forName({ mint: t.mint, name: t.name, symbol: t.symbol }, t.at);
      if (r.to != null) { const to = primaryAt(r.to, t.at); joins.push({ rule: "name", mint: t.mint, from: null, to, t, units: r.units, sameUnit: r.sameUnit, ev: r.from }); s = to; byCode = true; }
      else { if (r.why in refused) refused[r.why]++; whyNot.set(t.mint, r.why); }
    }
    if (s != null) recall.touch(s, t.at);
    story.set(t.mint, s);
    book.note({ mint: t.mint, name: t.name, symbol: t.symbol, creator: t.creator, createdAt: t.ct, at: t.at, storyId: s, byCode });
  }
  return { story, joins, refused, recall, whyNot };
}

/** Share of `truth` (mints) in its largest story under `story`: `{ n, of, to }`. */
export function largestShare(truth, story) {
  const cnt = new Map();
  for (const m of truth) { const s = story.get(m); if (s != null) cnt.set(s, (cnt.get(s) ?? 0) + 1); }
  const top = [...cnt].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return { n: top[1], of: truth.length, to: top[0] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const o = parseArgs(process.argv.slice(2));
  const copy = open(o.copy), live = open(o.live);
  const pct = (x) => `${x.n}/${x.of} = ${((100 * x.n) / Math.max(1, x.of)).toFixed(1)}%`;
  // the entity aliases (live, read-only): an about's key mapped through a distinctive alias, as the tagger does
  const ents = new Map(live.prepare("SELECT id, name, kind, key FROM entities").all().map((e) => [Number(e.id), { id: Number(e.id), name: e.name, kind: e.kind, key: e.key }]));
  const alias = new Map(live.prepare("SELECT alias, entity_id FROM entity_aliases").all().map((r) => [r.alias, Number(r.entity_id)]));
  const aliasOf = (k) => { const id = alias.get(k); return id == null ? null : ents.get(id) ?? null; };
  const refQ = live.prepare("SELECT entity_id FROM coin_refs WHERE mint = ? AND how = 'ref' AND entity_id > 0");
  const refsMemo = new Map(), refsOf = (m) => { let r = refsMemo.get(m); if (!r) { r = refQ.all(m).map((x) => ents.get(Number(x.entity_id))).filter(Boolean).map((e) => ({ name: e.name, kind: e.kind })); refsMemo.set(m, r); } return r; };
  const narratives = copy.prepare("SELECT id, title, about, kind, created_at, kind_at FROM narratives WHERE merged_into IS NULL").all().map((n) => ({ id: Number(n.id), title: n.title, about: n.about ?? null, kind: n.kind ?? null, created: Number(n.created_at), kindAt: n.kind_at == null ? null : Number(n.kind_at) }));
  const N = new Map(narratives.map((n) => [n.id, n]));
  const tags = copy.prepare("SELECT t.mint, t.narrative_id nid, t.line, COALESCE(t.filed_at, t.tagged_at) at, c.name, c.symbol, c.creator, c.created_at ct FROM coin_tags t LEFT JOIN coins c ON c.mint = t.mint ORDER BY at, t.mint").all()
    .map((t) => ({ mint: t.mint, nid: t.nid == null ? null : Number(t.nid), line: t.line, at: Number(t.at), name: t.name ?? null, symbol: t.symbol ?? null, creator: t.creator ?? null, ct: t.ct == null ? null : Number(t.ct) }));
  for (const t of tags) refsOf(t.mint);
  const byMint = new Map(tags.map((t) => [t.mint, t]));
  // a coin's own text for the age check (SubjectJoin.fits): name and ticker from the copy, description / site / x from
  // the live meta table by its uri (primary key); posts are not read
  const metaQ = live.prepare("SELECT description, website, twitter FROM meta WHERE uri = ?"), uriQ = copy.prepare("SELECT uri FROM coins WHERE mint = ?");
  const coinMemo = new Map(), coinOf = (t) => { let c = coinMemo.get(t.mint); if (!c) { const u = uriQ.get(t.mint)?.uri ?? null, m = u ? metaQ.get(u) : null; c = { mint: t.mint, name: t.name, symbol: t.symbol, description: m?.description ?? null, website: m?.website ?? null, twitter: m?.twitter ?? null, post: null, parent: null }; coinMemo.set(t.mint, c); } return c; };
  const base = replay({ narratives, tags, aliasOf, refsOf, coinOf, subject: false, name: false });
  const subj = replay({ narratives, tags, aliasOf, refsOf, coinOf, subject: true, name: false });
  const both = replay({ narratives, tags, aliasOf, refsOf, coinOf, subject: true, name: true, minUnits: o.minUnits });
  const altUnits = o.minUnits === 1 ? 2 : 1, both2 = replay({ narratives, tags, aliasOf, refsOf, coinOf, subject: true, name: true, minUnits: altUnits });
  // the Buffett truth sets, read on --day or later: (A) filed under a narrative of subject "warren buffett" or named like
  // him; (B) named like him only; (C) B and the names the hand check added
  const B = new Set(narratives.filter((n) => both.recall.subjectOfId(n.id) === "warren buffett").map((n) => n.id));
  const named = (t) => BUFF_NAME.test(`${t.name} ${t.symbol}`) && !NOT_BUFF.test(`${t.name} ${t.symbol}`);
  const truth = tags.filter((t) => t.at >= o.day && ((t.nid != null && B.has(t.nid)) || named(t))).map((t) => t.mint);
  const truthB = tags.filter((t) => t.at >= o.day && named(t)).map((t) => t.mint);
  const truthC = tags.filter((t) => t.at >= o.day && (named(t) || BUFF_NAME_MORE.test(`${t.name} ${t.symbol}`))).map((t) => t.mint);
  const top = largestShare(truth, both.story);
  console.log("Subject join replay (read-only, no model). Approximation: a narrative's stored about stands for each of its coins' answers; a coin's model answer is its stored filing; the one story is the first narrative whose about was set by the coin's filing time; OLD stories need the coin's description/site/x anchors (posts not read); ALIAS_STRICT refs and the quorum/careful reads are not replayed.");
  console.log(`copy ${o.copy}: ${tags.length} reads, ${narratives.length} narratives; Buffett narratives (subject "warren buffett"): ${[...B].join(", ")}`);
  console.log("\nPASS MARK 1: read Buffett coins in one story (>= 90%)");
  for (const [label, set] of [["A: filed under a Buffett narrative or named like him", truth], ["B: named like him only", truthB], ["C: B + the hand check's extra names", truthC]]) {
    const t1 = largestShare(set, both.story);
    console.log(` truth set ${label}`);
    console.log(`  today (as filed):           ${pct(largestShare(set, base.story))}`);
    console.log(`  fix 4 only:                 ${pct(largestShare(set, subj.story))}`);
    console.log(`  fix 4 + fix 1 (units >= ${o.minUnits}):  ${pct(t1)} in #${t1.to} "${N.get(t1.to)?.title}"  ${t1.n / t1.of >= 0.9 ? "PASS" : "FAIL"}`);
    console.log(`  fix 4 + fix 1 (units >= ${altUnits}):  ${pct(largestShare(set, both2.story))}`);
  }
  console.log(`  name joins: units >= ${o.minUnits}: ${both.joins.filter((j) => j.rule === "name").length}, units >= ${altUnits}: ${both2.joins.filter((j) => j.rule === "name").length}`);
  console.log("  Buffett coins (C) still elsewhere:", truthC.filter((m) => both.story.get(m) !== top.to).map((m) => `${JSON.stringify(byMint.get(m).name)} ${byMint.get(m).symbol} -> ${both.story.get(m) ?? `none (${both.whyNot.get(m) ?? "filed none"})`}`).join("; "));
  // joins: story-level subject joins, coin-level name joins
  const subjJoins = both.joins.filter((j) => j.rule === "subject"), nameJoins = both.joins.filter((j) => j.rule === "name");
  const pairs = new Map();
  for (const j of subjJoins) { const k = `${j.from}->${j.to}`; pairs.set(k, (pairs.get(k) ?? 0) + 1); }
  console.log(`\nJOINS: ${subjJoins.length} coins moved by fix 4 (${pairs.size} narrative -> story joins), ${nameJoins.length} coins joined by fix 1`);
  for (const [k, n] of pairs) { const [f, t] = k.split("->").map(Number); console.log(`  subject  #${f} "${N.get(f)?.title}" -> #${t} "${N.get(t)?.title}" [${both.recall.subjectOfId(t)}] ${n} coins`); }
  for (const j of nameJoins) console.log(`  name     ${JSON.stringify(j.t.name)} ${j.t.symbol} -> #${j.to} "${N.get(j.to)?.title}" units ${j.units}${j.sameUnit ? " (same spray)" : ""}`);
  console.log("refused:", JSON.stringify(both.refused));
  // negatives
  const neg = tags.filter((t) => NEGATIVE.test(`${t.name ?? ""} ${t.symbol ?? ""}`));
  const negJoined = neg.filter((t) => { const s = both.story.get(t.mint); return s != null && (B.has(s) || s === top.to) && !(t.nid != null && B.has(t.nid) && s === both.recall.primaryOf(t.nid) && BUFF_NAME.test(t.name ?? "")); });
  const negByJoin = both.joins.filter((j) => NEGATIVE.test(`${j.t.name ?? ""} ${j.t.symbol ?? ""}`) && (B.has(j.to) || j.to === top.to));
  console.log(`\nPASS MARK 3: Jimmy Buffett / Elizabeth Warren / Michael Caine / Nancy Pelosi coins joined to Buffett: ${negByJoin.length} by a join (of ${neg.length} such coins read; ${negJoined.length} in a Buffett story at all) ${negByJoin.length === 0 ? "PASS" : "FAIL"}`);
  for (const t of neg) console.log(`  ${t.mint.slice(0, 8)} ${JSON.stringify(t.name)} ${t.symbol} filed ${t.nid ?? "none"} -> ${both.story.get(t.mint) ?? "none"}`);
  // standing figures and common words
  const groups = new Map();
  for (const n of narratives) { const k = n.about ? entityKey(n.about) : ""; if (k) { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n.id); } }
  const multi = [...groups].filter(([, ids]) => ids.length >= 2), why = new Map();
  for (const [k] of multi) { const w = subjectKeyOf(k, { aliasOf }).why ?? "joins"; why.set(w, (why.get(w) ?? 0) + 1); }
  console.log(`\nRISK: about groups with 2+ narratives: ${multi.length}; by rule: ${JSON.stringify(Object.fromEntries(why))}`);
  console.log("  standing (kept one story per affair):", multi.filter(([k]) => subjectKeyOf(k, { aliasOf }).why === "standing").map(([k, ids]) => `${k} (${ids.length})`).join(", "));
  console.log("  joined by fix 4:", multi.filter(([k]) => !subjectKeyOf(k, { aliasOf }).why).map(([k, ids]) => `${k} (${ids.length})`).join(", "));
  const standingNames = tags.filter((t) => t.name && umbrellaKey(entityKey(t.name)) && t.nid == null && new NameBook().lookup({ mint: t.mint, name: t.name, symbol: t.symbol }, t.at));
  const precedents = (pred) => { const b = new NameBook({ minUnits: 1 }); let k = 0; for (const t of tags) { if (t.nid == null && t.name && pred(t) && b.evidence({ mint: t.mint, name: t.name, symbol: t.symbol }, t.at).length) k++; b.note({ mint: t.mint, name: t.name, symbol: t.symbol, creator: t.creator, createdAt: t.ct, at: t.at, storyId: t.nid }); } return k; };
  console.log(`  unfiled coins with a same name+ticker model filing under 6 h, refused because the name holds a standing word (trump, elon ...): ${precedents((t) => /\b(trump|elon|musk)\b/i.test(t.name) && !nameJoinable(t.name))}; because the name has under 2 strong words: ${precedents((t) => !nameJoinable(t.name) && !umbrellaKey(entityKey(t.name)))}`);
  void standingNames;
  // the negatives as they were launched (most were never read): could any join Buffett if a model named it, by its
  // about (fix 4, through the live aliases) or by its name (fix 1's one-word rule)?
  const negL = copy.prepare("SELECT name, symbol FROM wave_launches").all().filter((l) => NEGATIVE.test(`${l.name ?? ""} ${l.symbol ?? ""}`) || /warren/i.test(l.name ?? "") && /elizabeth|liz/i.test(l.name ?? ""));
  const negHit = negL.filter((l) => subjectKeyOf(l.name ?? "", { aliasOf }).key === "warren buffett" || nameNamesSubject(l.name ?? "", "warren buffett", "person"));
  console.log(`  launched: ${negL.length} Jimmy Buffett / Margaritaville / Elizabeth Warren / Pelosi / Caine names; as an about or a name, ${negHit.length} would map to Warren Buffett${negHit.length ? `: ${negHit.map((l) => JSON.stringify(l.name)).join(", ")}` : ""}`);
  // the Oracle row (d): it can fold into Buffett's row only through a distinctive alias of entity 302
  const buffAliases = [...alias].filter(([, id]) => id === 302).map(([a]) => a).filter((a) => aliasDistinctive(a, ents.get(302) ?? { key: "warren buffett", kind: "person" }).ok);
  const oracle = copy.prepare("SELECT name, symbol FROM wave_launches WHERE lower(name) LIKE '%oracle%' OR lower(symbol) LIKE '%oracle%' OR lower(name) LIKE '%omaha%'").all();
  const viaAlias = oracle.filter((l) => { const k = entityKey(`${l.name ?? ""}`); return buffAliases.some((a) => k === a || k.includes(` ${a} `) || k.startsWith(`${a} `) || k.endsWith(` ${a}`)); });
  const buffWords = oracle.filter((l) => /buff|warren|berkshire/i.test(`${l.name ?? ""} ${l.symbol ?? ""}`)), omaha = oracle.filter((l) => /oracle\s*of\s*omaha/i.test(l.name ?? ""));
  console.log(`
ORACLE (d): ${oracle.length} launches name "oracle" or "omaha" (most are Buffett coins by eye: the hand check counted ~40 of 44); ${omaha.length} say "oracle of omaha", ${buffWords.length} also carry buff / warren / berkshire, ${viaAlias.length} carry a distinctive stored alias of Warren Buffett.`);
  console.log(`  The row's key is the one word "oracle", which no distinctive alias can be (Oracle the company); "oracle of omaha" is a nickname that shares no word with the key, so the strict rule refuses it as it refuses a wrong link, and no such alias is stored (aliases holding oracle/omaha: ${buffAliases.filter((a) => /oracle|omaha/.test(a)).join(", ") || "none"}). Folding it needs an owner-curated nickname list; not folded.`);
  // the hand-check sample: every story-level subject join (one coin each), every name join, then coins moved by fix 4, to 50
  if (o.sample) {
    const rand = rng(o.seed), pick = [], seen = new Set();
    const firstOf = new Map(); for (const j of subjJoins) { const k = `${j.from}->${j.to}`; if (!firstOf.has(k)) firstOf.set(k, j); }
    for (const j of [...firstOf.values(), ...nameJoins]) { if (pick.length < 50) { pick.push(j); seen.add(j.mint); } }
    const rest = subjJoins.filter((j) => !seen.has(j.mint));
    while (pick.length < 50 && rest.length) pick.push(rest.splice(Math.floor(rand() * rest.length), 1)[0]);
    const md = ["# Step 4 hand check: 50 joins (subject-join replay, Dec 2 copy)", "", `Rules: fix 4 (subject) + fix 1 (name, units >= ${o.minUnits}). Every story-level subject join (one coin each), every name join, then coins moved by fix 4 at random (seed ${o.seed}). Mark each row ok / wrong.`, "",
      "| # | coin | ticker | joined story | rule | from | coin line | precedent line | ok? |", "|---|---|---|---|---|---|---|---|---|"];
    const esc = (s) => String(s ?? "").replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 140);
    pick.forEach((j, i) => md.push(`| ${i + 1} | ${esc(j.t.name)} (${j.mint.slice(0, 6)}) | ${esc(j.t.symbol)} | #${j.to} ${esc(N.get(j.to)?.title)} | ${j.rule === "name" ? `name (units ${j.units}${j.sameUnit ? ", same spray" : ""})` : "subject"} | ${j.from != null ? `#${j.from} ${esc(N.get(j.from)?.title)}` : esc(byMint.get(j.ev)?.name)} | ${esc(lineText(j.t.line))} | ${j.ev ? esc(lineText(byMint.get(j.ev)?.line)) : ""} | |`));
    writeFileSync(o.sample, md.join("\n") + "\n");
    console.log(`\n${pick.length} joins for the hand check written to ${o.sample}`);
  }
  copy.close(); live.close();
}
